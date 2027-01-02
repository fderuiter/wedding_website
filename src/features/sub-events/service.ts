import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import { getAppConfig } from '@/lib/config';
import {
  computeSavedPlusOneNames,
  getHydratedGuestInvitation,
  updateHydratedGuestInvitation,
  type HydratedGuestInvitation,
} from '@/lib/requestContext';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';
import { executeInTransaction } from '@/lib/transaction';
import { ApiError } from '@/utils/ApiError';
import { parseExtraFields } from '@/utils/extraFields';
import {
  evaluateRsvpCutoff,
  type RsvpCutoffConfigInput,
  type RsvpCutoffEvaluation,
} from '@/utils/rsvpDeadline';
import { OPEN_PLUS_ONE_PLACEHOLDER, pruneRsvpDraftForMembers } from '@/utils/rsvpPrompts';
import { computeGuestSearchNameKeys } from '@/utils/guestSignInRecovery';
import { isPrivateContentNode } from '@/features/content';
import {
  getAttendanceStatus,
  extractDietaryTags,
  hasAddressCollectionTag,
  deriveHouseholdMembersFromInvitation,
  type HouseholdMemberDTO,
} from '@/features/registry';
import { buildArchetypeSeedData } from '@/lib/sampleData/builder';
import { isStaticExportBuild } from '@/lib/staticExport';
import {
  SubEventRsvpSubmissionItem,
  SubEventMemberRsvpItem,
  SubEventRsvpPartyMemberUpdate,
  RsvpDraftPatchInput,
  RsvpDraftData,
  BatchUpdateSubEventAccessDTO,
  AdminSingleGuestRsvpOverrideDTO,
  AdminBatchAttendanceOverrideDTO,
  MealOptionDTO,
  CustomRsvpQuestionDTO,
  OverviewRsvpSummary,
  RsvpSummaryResponse,
  SubEventRsvpSummaryItem,
  RsvpDietaryBreakdown,
  RsvpMealOptionCount,
  GlobalRsvpMealTotal,
  RsvpQuestionBreakdown,
  AdminInvitationRsvpsDetail,
  AccessMatrixGuestEventRsvp,
  isPlaceholderPlusOneName,
  normalizeMealOptions,
  normalizeCustomQuestions,
  normalizeMealSelections,
  normalizeCustomAnswers,
  normalizePlusOneNames,
} from './schemas';
import type { InvitationWithReceiptData } from './notifications';

const MAX_SUB_EVENT_ACCESS_CREATE_MANY_CHUNK = 15000;

async function createSubEventAccessInChunks(
  tx: {
    subEventAccess: {
      createMany: (args: {
        data: Array<{ subEventId: string; invitationCodeId: string }>;
        skipDuplicates: boolean;
      }) => Promise<{ count: number }>;
    };
  },
  pairs: Array<{ subEventId: string; invitationCodeId: string }>
): Promise<number> {
  let count = 0;
  for (let offset = 0; offset < pairs.length; offset += MAX_SUB_EVENT_ACCESS_CREATE_MANY_CHUNK) {
    const res = await tx.subEventAccess.createMany({
      data: pairs.slice(offset, offset + MAX_SUB_EVENT_ACCESS_CREATE_MANY_CHUNK),
      skipDuplicates: true,
    });
    count += res.count;
  }
  return count;
}

export interface ScheduleEventWithRsvp {
  id: string;
  title: string;
  description?: string | null;
  startTime?: string | Date | null;
  endTime?: string | Date | null;
  locationName?: string | null;
  location?: string | null;
  category?: string | null;
  isPrivate: boolean;
  isReadOnly?: boolean;
  attireRules?: string | null;
  mealOptions?: MealOptionDTO[];
  customQuestions?: CustomRsvpQuestionDTO[];
  userRsvp?: {
    status: 'attending' | 'declined' | 'pending';
    plusOneCount: number;
    dietaryNotes: string;
    mealSelections?: string[];
    customAnswers?: Record<string, string>;
    plusOneNames?: string[];
    memberRsvps?: Array<{
      householdMemberId: string;
      status: 'attending' | 'declined' | 'pending';
      mealOptionId: string | null;
      dietaryNotes: string | null;
    }>;
  } | null;
}

function mapDbMemberRsvps(
  raw: unknown
): Array<{
  householdMemberId: string;
  status: 'attending' | 'declined' | 'pending';
  mealOptionId: string | null;
  dietaryNotes: string | null;
}> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => {
      const status: 'attending' | 'declined' | 'pending' =
        entry.status === 'attending' || entry.status === 'declined' ? entry.status : 'pending';
      return {
        householdMemberId: typeof entry.householdMemberId === 'string' ? entry.householdMemberId : '',
        status,
        mealOptionId:
          typeof entry.mealOptionId === 'string' && entry.mealOptionId.trim()
            ? entry.mealOptionId.trim()
            : null,
        dietaryNotes:
          typeof entry.dietaryNotes === 'string' && entry.dietaryNotes.trim()
            ? entry.dietaryNotes.trim()
            : null,
      };
    })
    .filter((entry) => Boolean(entry.householdMemberId));
}

function splitFullName(fullName: string): { firstName: string | null; lastName: string | null } {
  const trimmed = fullName.trim();
  if (!trimmed) {
    return { firstName: null, lastName: null };
  }
  const parts = trimmed.split(/\s+/);
  const firstName = parts[0] || null;
  const lastName = parts.length > 1 ? parts.slice(1).join(' ') : null;
  return { firstName, lastName };
}

function createEmptyDietaryBreakdown(): RsvpDietaryBreakdown {
  return {
    totalWithRestrictions: 0,
    glutenFree: 0,
    vegetarian: 0,
    vegan: 0,
    dairyFree: 0,
    nutFree: 0,
    halal: 0,
    kosher: 0,
    other: 0,
    kids: 0,
  };
}

function evaluateDietaryEntry(
  notes: string | null | undefined,
  rawTags: string[],
  partyTags?: string[]
): {
  hasRestriction: boolean;
  glutenFree: boolean;
  vegetarian: boolean;
  vegan: boolean;
  dairyFree: boolean;
  nutFree: boolean;
  halal: boolean;
  kosher: boolean;
  other: boolean;
  hasKidsSignal: boolean;
} {
  const trimmedNotes = typeof notes === 'string' ? notes.trim() : '';
  const lower = trimmedNotes.toLowerCase();
  const normalizedTags = Array.from(
    new Set(rawTags.map((t) => t.trim().toLowerCase()).filter(Boolean))
  );
  const normalizedPartyTags = Array.from(
    new Set((partyTags || []).map((t) => t.trim().toLowerCase()).filter(Boolean))
  );

  const hasKidsSignal =
    normalizedTags.includes('kids') ||
    normalizedPartyTags.includes('kids') ||
    /\b(kid|kids|child|children)\b/i.test(lower);

  const restrictionTags = normalizedTags.filter((tag) => tag !== 'kids');
  const notesWithoutKidsOnly = lower
    .replace(/\b(kid|kids|child|children)(\s+(meal|meals|menu|option|options))?\b/gi, '')
    .replace(/[,;|]+/g, ' ')
    .trim();
  const hasRestrictionNotes = Boolean(notesWithoutKidsOnly);

  const glutenFree =
    restrictionTags.includes('gluten-free') ||
    restrictionTags.includes('gf') ||
    (hasRestrictionNotes && /\b(gf|gluten[- ]free|gluten)\b/i.test(lower));
  const vegan =
    restrictionTags.includes('vegan') ||
    (hasRestrictionNotes && /\b(vegan)\b/i.test(lower));
  const vegetarian =
    !vegan &&
    (restrictionTags.includes('vegetarian') ||
      (hasRestrictionNotes && /\b(vegetarian|veg)\b/i.test(lower)));
  const dairyFree =
    restrictionTags.includes('dairy-free') ||
    restrictionTags.includes('df') ||
    (hasRestrictionNotes && /\b(df|dairy[- ]free|dairy|lactose)\b/i.test(lower));
  const nutFree =
    restrictionTags.includes('nut-free') ||
    (hasRestrictionNotes && /\b(nut[- ]free|nut|nuts|peanut|allergy|allergies)\b/i.test(lower));
  const halal =
    restrictionTags.includes('halal') ||
    (hasRestrictionNotes && /\b(halal)\b/i.test(lower));
  const kosher =
    restrictionTags.includes('kosher') ||
    (hasRestrictionNotes && /\b(kosher)\b/i.test(lower));

  const standardRestrictionTags = new Set([
    'gluten-free',
    'gf',
    'vegetarian',
    'vegan',
    'dairy-free',
    'df',
    'nut-free',
  ]);
  const tagOther = restrictionTags.some((tag) => !standardRestrictionTags.has(tag));
  const notesOther =
    hasRestrictionNotes && !glutenFree && !vegan && !vegetarian && !dairyFree && !nutFree;
  const other = tagOther || notesOther;
  const hasRestriction = hasRestrictionNotes || restrictionTags.length > 0;

  return {
    hasRestriction,
    glutenFree,
    vegetarian,
    vegan,
    dairyFree,
    nutFree,
    halal,
    kosher,
    other,
    hasKidsSignal,
  };
}

const SYNCED_RSVP_EXTRA_KEYS = [
  'attendanceStatus',
  'rsvpStatus',
  'attendance',
  'rsvp',
  'attending',
  'status',
  'plusOneCount',
  'plusOneNames',
  'dietaryTags',
  'mealSelections',
  'mealSummary',
  'customAnswers',
  'customAnswersSummary',
  'eventRsvps',
] as const;

const normalizedSubEventPromptCache = new WeakMap<
  object,
  {
    optMap: Map<string, MealOptionDTO>;
    qMap: Map<string, CustomRsvpQuestionDTO>;
  }
>();

function getCachedSubEventPromptMaps(subEvent: unknown): {
  optMap: Map<string, MealOptionDTO>;
  qMap: Map<string, CustomRsvpQuestionDTO>;
} {
  if (subEvent && typeof subEvent === 'object') {
    const cached = normalizedSubEventPromptCache.get(subEvent);
    if (cached) {
      return cached;
    }
    const rawEvent = subEvent as { mealOptions?: unknown; customQuestions?: unknown };
    const evtMealOpts = normalizeMealOptions(rawEvent.mealOptions);
    const evtQuestions = normalizeCustomQuestions(rawEvent.customQuestions);
    const computed = {
      optMap: new Map(evtMealOpts.map((o) => [o.id, o])),
      qMap: new Map(evtQuestions.map((q) => [q.id, q])),
    };
    normalizedSubEventPromptCache.set(subEvent, computed);
    return computed;
  }

  return {
    optMap: new Map(),
    qMap: new Map(),
  };
}

export interface AccessMatrixQueryParams {
  page?: number;
  limit?: number;
  search?: string;
  partyTag?: string;
  partyGroup?: string;
  householdName?: string;
  includeAllAllowedIds?: boolean;
  includeFilterOptions?: boolean;
  includeSubEventMetadata?: boolean;
  invitationCodeIds?: string[];
}

interface AccessMatrixSubEventItem {
  id: string;
  title: string;
  description?: string;
  startTime?: string | null;
  endTime?: string | null;
  locationName?: string;
  location?: string;
  category?: string;
  attireRules?: string;
  isPrivate: boolean;
  mealOptions?: MealOptionDTO[];
  customQuestions?: CustomRsvpQuestionDTO[];
  allowedInvitationCodeIds: string[];
}

interface AccessMatrixInvitationCodeItem {
  id: string;
  code: string;
  guestName: string;
  householdName?: string | null;
  partyGroup?: string | null;
  partyTags?: string[];
  allowedSubEventIds: string[];
  eventRsvps?: Record<string, AccessMatrixGuestEventRsvp>;
}

interface AccessMatrixFilterOptions {
  partyTags: string[];
  partyGroups: string[];
  householdNames: string[];
}

interface AccessMatrixResult {
  subEvents?: AccessMatrixSubEventItem[];
  invitationCodes: AccessMatrixInvitationCodeItem[];
  submittedRsvpCountsByEvent: Record<string, number>;
  pagination: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
  filterOptions?: AccessMatrixFilterOptions;
}

interface AccessMatrixFullResult extends AccessMatrixResult {
  subEvents: AccessMatrixSubEventItem[];
  filterOptions: AccessMatrixFilterOptions;
}

function resolveEffectiveSubEventRsvpStatus(rsvp: {
  status?: string | null;
  memberRsvps?: Array<{ status?: string | null }>;
}): 'attending' | 'declined' | 'pending' {
  if (Array.isArray(rsvp.memberRsvps) && rsvp.memberRsvps.length > 0) {
    if (rsvp.memberRsvps.some((mr) => mr.status === 'attending')) {
      return 'attending';
    }
    if (rsvp.memberRsvps.some((mr) => mr.status === 'pending')) {
      return 'pending';
    }
    return 'declined';
  }
  if (rsvp.status === 'attending') return 'attending';
  if (rsvp.status === 'pending') return 'pending';
  return 'declined';
}

export class SubEventService {
  constructor(private client: any = prisma) {}

  private getHydratedInvitation(code?: string | null): HydratedGuestInvitation | null {
    if (this.client !== prisma) {
      return null;
    }
    return getHydratedGuestInvitation(code);
  }

  /**
   * Loads RSVP cutoff configuration from AppConfig (using getAppConfig for the primary
   * Prisma client or querying an injected test client when available).
   */
  private async loadRsvpConfig(): Promise<RsvpCutoffConfigInput | null> {
    if (this.client === prisma) {
      return getAppConfig();
    }
    if (typeof this.client?.appConfig?.findUnique === 'function') {
      return this.client.appConfig.findUnique({ where: { id: 'global' } });
    }
    return null;
  }

  /**
   * Evaluates whether online RSVPs are currently open using the server clock and
   * the venue IANA timezone configured in AppConfig.
   */
  async getRsvpStatus(now: Date = new Date()): Promise<RsvpCutoffEvaluation> {
    const config = await this.loadRsvpConfig();
    return evaluateRsvpCutoff(config, now);
  }

  /**
   * Throws HTTP 403 with the configured closing message when online RSVPs are closed
   * manually or past the midnight cutoff + silent grace window.
   */
  async assertRsvpsOpen(now: Date = new Date()): Promise<RsvpCutoffEvaluation> {
    const status = await this.getRsvpStatus(now);
    if (!status.isOpen) {
      throw new ApiError(403, status.closedMessage);
    }
    return status;
  }

  /**
   * Retrieves the plus-one allowance assigned to an invitation code, or null if not found.
   */
  async getPlusOneAllowanceForGuest(code?: string | null): Promise<number | null> {
    if (!code || typeof code !== 'string' || !code.trim()) {
      return null;
    }

    if (isStaticExportBuild()) {
      const normalizedCode = code.trim().toUpperCase();
      const guest = buildArchetypeSeedData('classic').guests.find(
        (g) => g.code.toUpperCase() === normalizedCode
      );
      return guest ? Math.max(0, guest.plusOneAllocations ?? 0) : null;
    }

    const hydrated = this.getHydratedInvitation(code);
    if (hydrated) {
      return Math.max(0, hydrated.plusOneAllocations ?? 0);
    }

    const invite = await this.client.invitationCode.findUnique({
      where: { code: code.trim().toUpperCase(), isSample: false },
      select: { plusOneAllocations: true },
    });

    if (!invite || invite.isSample) {
      return null;
    }

    return Math.max(0, invite.plusOneAllocations ?? 0);
  }

  /**
   * Retrieves saved plus-one names from an authenticated guest's InvitationCode record.
   */
  async getSavedPlusOneNamesForGuest(code?: string | null): Promise<string[]> {
    if (!code || typeof code !== 'string' || !code.trim()) {
      return [];
    }

    if (isStaticExportBuild()) {
      const normalizedCode = code.trim().toUpperCase();
      const guest = buildArchetypeSeedData('classic').guests.find(
        (g) => g.code.toUpperCase() === normalizedCode
      );
      return guest ? computeSavedPlusOneNames(guest) : [];
    }

    const hydrated = this.getHydratedInvitation(code);
    if (hydrated) {
      return [...hydrated.savedPlusOneNames];
    }

    const invite = await this.client.invitationCode.findUnique({
      where: { code: code.trim().toUpperCase(), isSample: false },
      select: {
        plusOneFirstName: true,
        plusOneLastName: true,
        extraFields: true,
      },
    });

    if (!invite || invite.isSample) {
      return [];
    }

    return computeSavedPlusOneNames(invite);
  }

  /**
   * Retrieves the household name and ordered relational HouseholdMember roster for an
   * authenticated guest session, lazily materializing initial member rows in PostgreSQL if needed.
   */
  async getHouseholdProfileForGuest(
    code?: string | null
  ): Promise<{ householdName: string | null; members: HouseholdMemberDTO[] } | null> {
    if (!code || typeof code !== 'string' || !code.trim()) {
      return null;
    }

    const normalizedCode = code.trim().toUpperCase();

    if (isStaticExportBuild()) {
      const guest = buildArchetypeSeedData('classic').guests.find(
        (g) => g.code.toUpperCase() === normalizedCode
      );
      if (!guest) return null;
      return {
        householdName: guest.householdName ?? null,
        members: deriveHouseholdMembersFromInvitation(guest),
      };
    }

    const hydrated = this.getHydratedInvitation(code);
    const invite =
      hydrated && hydrated.id
        ? hydrated
        : await this.client.invitationCode.findUnique({
          where: { code: normalizedCode, isSample: false },
        });

    if (!invite || invite.isSample || hasAddressCollectionTag(invite.partyTags)) {
      return null;
    }

    let dbMembers: HouseholdMemberDTO[] | undefined =
      Array.isArray((invite as { members?: HouseholdMemberDTO[] }).members) &&
      (invite as { members?: HouseholdMemberDTO[] }).members!.length > 0
        ? (invite as { members?: HouseholdMemberDTO[] }).members
        : undefined;

    if (
      !dbMembers &&
      invite.id &&
      typeof this.client?.householdMember?.findMany === 'function'
    ) {
      dbMembers = await this.client.householdMember.findMany({
        where: { invitationCodeId: invite.id },
        orderBy: { displayOrder: 'asc' },
      });
    }

    const expectedMinCount = 1 + Math.max(0, invite.plusOneAllocations ?? 0);
    if (
      invite.id &&
      Array.isArray(dbMembers) &&
      dbMembers.length < expectedMinCount &&
      typeof this.client?.householdMember?.createMany === 'function'
    ) {
      const synthesized = deriveHouseholdMembersFromInvitation({
        ...invite,
        members: dbMembers.length > 0 ? dbMembers : undefined,
      });
      const missing = synthesized.slice(dbMembers.length);
      if (missing.length > 0) {
        await this.client.householdMember.createMany({
          data: missing.map((m, idx) => ({
            invitationCodeId: invite.id,
            fullName: m.fullName,
            firstName: m.firstName,
            lastName: m.lastName,
            role: m.role,
            email: m.email,
            phone: m.phone,
            dietaryNotes: m.dietaryNotes,
            tags: m.tags,
            displayOrder: dbMembers!.length + idx,
            seatNumber: m.seatNumber,
          })),
        });
        if (typeof this.client?.householdMember?.findMany === 'function') {
          dbMembers = await this.client.householdMember.findMany({
            where: { invitationCodeId: invite.id },
            orderBy: { displayOrder: 'asc' },
          });
        }
      }
    }

    const resolvedMembers = deriveHouseholdMembersFromInvitation({
      ...invite,
      members: Array.isArray(dbMembers) && dbMembers.length > 0 ? dbMembers : undefined,
    });

    return {
      householdName: typeof invite.householdName === 'string' ? invite.householdName : null,
      members: resolvedMembers,
    };
  }

  /**
   * Retrieves any saved server RSVP/postal draft from InvitationCode.extraFields.rsvpDraft
   * for an authenticated guest invitation session.
   */
  async getRsvpDraftForGuest(code?: string | null): Promise<RsvpDraftData | null> {
    if (!code || typeof code !== 'string' || !code.trim()) {
      return null;
    }

    if (isStaticExportBuild()) {
      return null;
    }

    const normalizedCode = code.trim().toUpperCase();
    const hydrated = this.getHydratedInvitation(code);
    const invite =
      hydrated && hydrated.id
        ? {
          id: hydrated.id,
          isSample: false,
          partyTags: hydrated.partyTags,
          extraFields: hydrated.extraFields,
        }
        : await this.client.invitationCode.findUnique({
          where: { code: normalizedCode, isSample: false },
          select: { id: true, isSample: true, partyTags: true, extraFields: true },
        });

    if (!invite || invite.isSample || hasAddressCollectionTag(invite.partyTags)) {
      return null;
    }

    const extra = parseExtraFields(invite.extraFields);
    if (extra.rsvpDraft && typeof extra.rsvpDraft === 'object' && !Array.isArray(extra.rsvpDraft)) {
      return extra.rsvpDraft as RsvpDraftData;
    }
    return null;
  }

  /**
   * Merges or clears partial RSVP, party roster, and postal drafts in InvitationCode.extraFields.rsvpDraft
   * without marking InvitationCode.used = true or setting InvitationCode.usedAt.
   */
  async saveRsvpDraftForGuest(
    code: string,
    patch: RsvpDraftPatchInput,
    now: Date = new Date()
  ): Promise<RsvpDraftData | null> {
    if (!code || typeof code !== 'string' || !code.trim()) {
      throw new ApiError(401, 'Invitation code is required.');
    }

    const normalizedCode = code.trim().toUpperCase();
    const hydrated = this.getHydratedInvitation(code);
    const invite =
      hydrated && hydrated.id
        ? {
          id: hydrated.id,
          isSample: false,
          partyTags: hydrated.partyTags,
          extraFields: hydrated.extraFields,
        }
        : await this.client.invitationCode.findUnique({
          where: { code: normalizedCode, isSample: false },
          select: { id: true, isSample: true, partyTags: true, extraFields: true },
        });

    if (!invite || invite.isSample || hasAddressCollectionTag(invite.partyTags)) {
      throw new ApiError(401, 'Invalid invitation session.');
    }

    await this.assertRsvpsOpen(now);

    const existingExtra = parseExtraFields(invite.extraFields);
    const nextExtra: Record<string, unknown> = { ...existingExtra };

    if (patch.clear) {
      delete nextExtra.rsvpDraft;
      await this.client.invitationCode.update({
        where: { id: invite.id },
        data: {
          extraFields: nextExtra as Prisma.InputJsonValue,
        },
      });
      updateHydratedGuestInvitation(normalizedCode, { extraFields: nextExtra });
      return null;
    }

    const prevDraft =
      existingExtra.rsvpDraft &&
      typeof existingExtra.rsvpDraft === 'object' &&
      !Array.isArray(existingExtra.rsvpDraft)
        ? (existingExtra.rsvpDraft as Record<string, unknown>)
        : {};

    if (patch.clearWorkspace) {
      const prevAddress =
        prevDraft.address &&
        typeof prevDraft.address === 'object' &&
        !Array.isArray(prevDraft.address) &&
        Object.keys(prevDraft.address as Record<string, unknown>).length > 0
          ? (prevDraft.address as RsvpDraftData['address'])
          : undefined;
      const nextAddress =
        patch.address === null
          ? undefined
          : patch.address !== undefined
            ? patch.address
            : prevAddress;
      const preservedDraft: RsvpDraftData | null =
        nextAddress && Object.keys(nextAddress).length > 0
          ? {
            updatedAt: now.toISOString(),
            address: nextAddress,
          }
          : null;
      if (preservedDraft) {
        nextExtra.rsvpDraft = preservedDraft;
      } else {
        delete nextExtra.rsvpDraft;
      }
      await this.client.invitationCode.update({
        where: { id: invite.id },
        data: {
          extraFields: nextExtra as Prisma.InputJsonValue,
        },
      });
      updateHydratedGuestInvitation(normalizedCode, { extraFields: nextExtra });
      return preservedDraft;
    }

    const mergedDraft: RsvpDraftData = {
      updatedAt: now.toISOString(),
    };

    if (patch.partyMembers === null) {
      // Explicitly clear partyMembers draft
    } else {
      const nextPartyMembers =
        patch.partyMembers !== undefined
          ? patch.partyMembers
          : (prevDraft.partyMembers as RsvpDraftData['partyMembers']);
      if (Array.isArray(nextPartyMembers) && nextPartyMembers.length > 0) {
        mergedDraft.partyMembers = nextPartyMembers;
      }
    }

    if (patch.events === null) {
      // Explicitly clear events draft
    } else {
      const prevEvents =
        prevDraft.events && typeof prevDraft.events === 'object' && !Array.isArray(prevDraft.events)
          ? (prevDraft.events as NonNullable<RsvpDraftData['events']>)
          : undefined;
      const nextEvents = patch.events !== undefined ? patch.events : prevEvents;
      if (nextEvents && Object.keys(nextEvents).length > 0) {
        mergedDraft.events = nextEvents;
      }
    }

    if (patch.address === null) {
      // Explicitly clear address draft
    } else {
      const nextAddress =
        patch.address !== undefined
          ? patch.address
          : (prevDraft.address as RsvpDraftData['address']);
      if (nextAddress && Object.keys(nextAddress).length > 0) {
        mergedDraft.address = nextAddress;
      }
    }

    const hasDraftContent = Boolean(
      mergedDraft.partyMembers || mergedDraft.events || mergedDraft.address
    );

    if (hasDraftContent) {
      nextExtra.rsvpDraft = mergedDraft;
    } else {
      delete nextExtra.rsvpDraft;
    }

    await this.client.invitationCode.update({
      where: { id: invite.id },
      data: {
        extraFields: nextExtra as Prisma.InputJsonValue,
      },
    });
    updateHydratedGuestInvitation(normalizedCode, { extraFields: nextExtra });

    return hasDraftContent ? mergedDraft : null;
  }

  /**
   * Retrieves a single sub-event by ID for a visitor or authenticated guest.
   * Public sub-events are accessible to everyone.
   * Private sub-events require an authenticated guest invitation code session with granted access.
   * Throws ApiError 404 if the sub-event is not found or the visitor is unauthenticated or lacks access to the private sub-event.
   */
  async getSubEventByIdForGuest(id: string, code?: string | null): Promise<ScheduleEventWithRsvp> {
    if (!id || typeof id !== 'string' || !id.trim()) {
      throw new ApiError(404, 'Sub-event ID is required.');
    }

    if (isStaticExportBuild()) {
      const seed = buildArchetypeSeedData('classic');
      const trimmedId = id.trim();
      const normalizedCode = code && typeof code === 'string' ? code.trim().toUpperCase() : '';
      const matchedGuest = normalizedCode
        ? seed.guests.find((g) => g.code.toUpperCase() === normalizedCode)
        : undefined;
      const found = seed.subEvents.find((evt) => evt.id === trimmedId);
      if (!found) {
        throw new ApiError(404, 'Sub-event not found.');
      }
      if (found.isPrivate) {
        const hasAccess =
          matchedGuest &&
          found.accesses.some((acc) => acc.invitationCodeId === matchedGuest.id);
        if (!hasAccess) {
          throw new ApiError(404, 'Sub-event not found.');
        }
      }
      const rsvp = matchedGuest
        ? found.rsvps.find((entry) => entry.invitationCodeId === matchedGuest.id) ?? null
        : null;
      const seedDietaryNotes =
        typeof matchedGuest?.dietaryNotes === 'string' ? matchedGuest.dietaryNotes.trim() : '';

      return {
        id: found.id,
        title: found.title,
        description: found.description || '',
        startTime: found.startTime ? found.startTime.toISOString() : null,
        endTime: found.endTime ? found.endTime.toISOString() : null,
        locationName: found.locationName || '',
        location: found.location || '',
        category: found.category || '',
        isPrivate: found.isPrivate,
        isReadOnly: false,
        attireRules: found.attireRules || null,
        mealOptions: normalizeMealOptions(found.mealOptions),
        customQuestions: normalizeCustomQuestions(found.customQuestions),
        userRsvp: rsvp
          ? {
            status: rsvp.status,
            plusOneCount: rsvp.plusOneCount,
            dietaryNotes: rsvp.dietaryNotes || '',
            mealSelections: normalizeMealSelections(rsvp.mealSelections),
            customAnswers: normalizeCustomAnswers(rsvp.customAnswers),
            plusOneNames: normalizePlusOneNames(rsvp.plusOneNames),
          }
          : seedDietaryNotes
            ? {
              status: 'pending',
              plusOneCount: 0,
              dietaryNotes: seedDietaryNotes,
            }
            : null,
      };
    }

    let invitationCodeId: string | null = null;
    let inviteDietaryNotes = '';
    if (code && typeof code === 'string' && code.trim()) {
      const hydrated = this.getHydratedInvitation(code);
      if (hydrated && hydrated.id) {
        if (!hasAddressCollectionTag(hydrated.partyTags)) {
          invitationCodeId = hydrated.id;
          inviteDietaryNotes = typeof hydrated.dietaryNotes === 'string' ? hydrated.dietaryNotes.trim() : '';
        }
      } else {
        const invite = await this.client.invitationCode.findUnique({
          where: { code: code.trim().toUpperCase(), isSample: false },
          select: { id: true, dietaryNotes: true, partyTags: true },
        });
        if (invite && !invite.isSample && !hasAddressCollectionTag(invite.partyTags)) {
          invitationCodeId = invite.id;
          inviteDietaryNotes = typeof invite.dietaryNotes === 'string' ? invite.dietaryNotes.trim() : '';
        }
      }
    }

    // Try finding in SubEvent table
    const subEvent = await this.client.subEvent.findUnique({
      where: { id: id.trim() },
      include: {
        accesses: invitationCodeId
          ? {
            where: {
              invitationCodeId: invitationCodeId,
            },
          }
          : true,
        rsvps: invitationCodeId
          ? {
            where: {
              invitationCodeId: invitationCodeId,
            },
            ...(typeof this.client?.subEventMemberRsvp?.findMany === 'function'
              ? { include: { memberRsvps: true } }
              : {}),
          }
          : false,
      },
    });

    if (!subEvent) {
      // Fallback: check ContentNode
      let node: any = null;
      if (this.client.contentNode?.findUnique) {
        node = await this.client.contentNode.findUnique({
          where: { id: id.trim() },
        });
      }
      if (!node && this.client.contentNode?.findFirst) {
        node = await this.client.contentNode.findFirst({
          where: { id: id.trim() },
        });
      }

      if (node && (node.type === 'Schedule' || node.type === 'Logistics' || node.tags?.includes('Schedule') || node.tags?.includes('schedule'))) {
        if (isPrivateContentNode(node)) {
          throw new ApiError(404, 'Sub-event not found.');
        }
        return {
          id: node.id,
          title: node.data?.title || node.data?.ceremonyTitle || node.data?.receptionTitle || 'Scheduled Event',
          description: node.data?.description || node.data?.receptionDetails || '',
          startTime: node.data?.startTime || null,
          endTime: node.data?.endTime || null,
          locationName: node.data?.locationName || node.data?.location || '',
          location: node.data?.location || '',
          category: node.data?.category || '',
          isPrivate: false,
          isReadOnly: true,
          attireRules: node.data?.attireRules || node.data?.attire || node.data?.receptionAttire || null,
          userRsvp: null,
        };
      }

      throw new ApiError(404, 'Sub-event not found.');
    }

    // Access control for private events
    if (subEvent.isPrivate) {
      if (!invitationCodeId || !subEvent.accesses || subEvent.accesses.length === 0) {
        throw new ApiError(404, 'Sub-event not found.');
      }
    }

    const rsvp = subEvent.rsvps && subEvent.rsvps.length > 0 ? subEvent.rsvps[0] : null;

    return {
      id: subEvent.id,
      title: subEvent.title,
      description: subEvent.description || '',
      startTime: subEvent.startTime instanceof Date ? subEvent.startTime.toISOString() : (subEvent.startTime || null),
      endTime: subEvent.endTime instanceof Date ? subEvent.endTime.toISOString() : (subEvent.endTime || null),
      locationName: subEvent.locationName || '',
      location: subEvent.location || '',
      category: subEvent.category || '',
      isPrivate: subEvent.isPrivate,
      isReadOnly: false,
      attireRules: (subEvent as any).attireRules || (subEvent as any).attire || null,
      mealOptions: normalizeMealOptions(subEvent.mealOptions),
      customQuestions: normalizeCustomQuestions(subEvent.customQuestions),
      userRsvp: rsvp
        ? {
          status: rsvp.status as 'attending' | 'declined' | 'pending',
          plusOneCount: rsvp.plusOneCount ?? 0,
          dietaryNotes: rsvp.dietaryNotes || '',
          ...(rsvp.mealSelections !== undefined
            ? { mealSelections: normalizeMealSelections(rsvp.mealSelections) }
            : {}),
          ...(rsvp.customAnswers !== undefined
            ? { customAnswers: normalizeCustomAnswers(rsvp.customAnswers) }
            : {}),
          ...(rsvp.plusOneNames !== undefined
            ? { plusOneNames: normalizePlusOneNames(rsvp.plusOneNames) }
            : {}),
          ...(Array.isArray(rsvp.memberRsvps)
            ? { memberRsvps: mapDbMemberRsvps(rsvp.memberRsvps) }
            : {}),
        }
        : invitationCodeId && inviteDietaryNotes
          ? {
            status: 'pending',
            plusOneCount: 0,
            dietaryNotes: inviteDietaryNotes,
          }
          : null,
    };
  }

  /**
   * Retrieves the schedule accessible to a visitor based on their invitation code session.
   * Unauthenticated visitors receive only public sub-events.
   * Authenticated guests receive public sub-events plus private sub-events assigned to their invitation code.
   */
  async getScheduleForGuest(
    code?: string | null,
    options?: { includeContentNodeFallback?: boolean }
  ): Promise<ScheduleEventWithRsvp[]> {
    const includeContentNodeFallback = options?.includeContentNodeFallback ?? true;

    if (isStaticExportBuild()) {
      const seed = buildArchetypeSeedData('classic');
      const normalizedCode = code && typeof code === 'string' ? code.trim().toUpperCase() : '';
      const matchedGuest = normalizedCode
        ? seed.guests.find((g) => g.code.toUpperCase() === normalizedCode)
        : undefined;

      const seedDietaryNotes =
        typeof matchedGuest?.dietaryNotes === 'string' ? matchedGuest.dietaryNotes.trim() : '';

      return seed.subEvents
        .filter((evt) => {
          if (!evt.isPrivate) return true;
          if (!matchedGuest) return false;
          return evt.accesses.some((acc) => acc.invitationCodeId === matchedGuest.id);
        })
        .sort((a, b) => {
          const aTime = a.startTime ? a.startTime.getTime() : Infinity;
          const bTime = b.startTime ? b.startTime.getTime() : Infinity;
          return aTime - bTime;
        })
        .map((evt) => {
          const rsvp = matchedGuest
            ? evt.rsvps.find((entry) => entry.invitationCodeId === matchedGuest.id) ?? null
            : null;
          return {
            id: evt.id,
            title: evt.title,
            description: evt.description || '',
            startTime: evt.startTime ? evt.startTime.toISOString() : null,
            endTime: evt.endTime ? evt.endTime.toISOString() : null,
            locationName: evt.locationName || '',
            location: evt.location || '',
            category: evt.category || '',
            isPrivate: evt.isPrivate,
            isReadOnly: false,
            attireRules: evt.attireRules || null,
            mealOptions: normalizeMealOptions(evt.mealOptions),
            customQuestions: normalizeCustomQuestions(evt.customQuestions),
            userRsvp: rsvp
              ? {
                status: rsvp.status,
                plusOneCount: rsvp.plusOneCount,
                dietaryNotes: rsvp.dietaryNotes || '',
                mealSelections: normalizeMealSelections(rsvp.mealSelections),
                customAnswers: normalizeCustomAnswers(rsvp.customAnswers),
                plusOneNames: normalizePlusOneNames(rsvp.plusOneNames),
              }
              : seedDietaryNotes
                ? {
                  status: 'pending',
                  plusOneCount: 0,
                  dietaryNotes: seedDietaryNotes,
                }
                : null,
          };
        });
    }

    let invitationCodeId: string | null = null;
    let inviteDietaryNotes = '';

    if (code && typeof code === 'string' && code.trim()) {
      const hydrated = this.getHydratedInvitation(code);
      if (hydrated && hydrated.id) {
        if (!hasAddressCollectionTag(hydrated.partyTags)) {
          invitationCodeId = hydrated.id;
          inviteDietaryNotes = typeof hydrated.dietaryNotes === 'string' ? hydrated.dietaryNotes.trim() : '';
        }
      } else {
        const invite = await this.client.invitationCode.findUnique({
          where: { code: code.trim().toUpperCase(), isSample: false },
          select: { id: true, dietaryNotes: true, partyTags: true },
        });
        if (invite && !invite.isSample && !hasAddressCollectionTag(invite.partyTags)) {
          invitationCodeId = invite.id;
          inviteDietaryNotes = typeof invite.dietaryNotes === 'string' ? invite.dietaryNotes.trim() : '';
        }
      }
    }

    // Query SubEvent table
    let subEvents: any[] = [];
    if (invitationCodeId) {
      subEvents = await this.client.subEvent.findMany({
        where: {
          OR: [
            { isPrivate: false },
            {
              accesses: {
                some: {
                  invitationCodeId: invitationCodeId,
                },
              },
            },
          ],
        },
        include: {
          rsvps: {
            where: {
              invitationCodeId: invitationCodeId,
            },
            ...(typeof this.client?.subEventMemberRsvp?.findMany === 'function'
              ? { include: { memberRsvps: true } }
              : {}),
          },
        },
        orderBy: {
          startTime: 'asc',
        },
      });
    } else {
      subEvents = await this.client.subEvent.findMany({
        where: {
          isPrivate: false,
        },
        orderBy: {
          startTime: 'asc',
        },
      });
    }

    // If no records exist in SubEvent table yet, fallback to ContentNode schedule items
    if (subEvents.length === 0) {
      if (!includeContentNodeFallback) {
        return [];
      }

      const nodes = await this.client.contentNode.findMany({
        where: {
          OR: [
            { type: 'Schedule' },
            { type: 'Logistics' },
            { tags: { has: 'Schedule' } },
            { tags: { has: 'schedule' } },
          ],
        },
      });

      return nodes
        .filter((n: any) => {
          if (isPrivateContentNode(n)) return false;
          return (
            n.type === 'Schedule' ||
            n.tags?.includes('Schedule') ||
            n.tags?.includes('schedule') ||
            Boolean(n.data?.startTime)
          );
        })
        .map((n: any) => ({
          id: n.id,
          title: n.data?.title || n.data?.ceremonyTitle || n.data?.receptionTitle || 'Scheduled Event',
          description: n.data?.description || n.data?.receptionDetails || '',
          startTime: n.data?.startTime || null,
          endTime: n.data?.endTime || null,
          locationName: n.data?.locationName || n.data?.location || '',
          location: n.data?.location || '',
          category: n.data?.category || '',
          isPrivate: false,
          isReadOnly: true,
          attireRules: n.data?.attireRules || n.data?.attire || n.data?.receptionAttire || null,
          userRsvp: null,
        }));
    }

    return subEvents.map((evt: any) => {
      const rsvp = evt.rsvps && evt.rsvps.length > 0 ? evt.rsvps[0] : null;
      return {
        id: evt.id,
        title: evt.title,
        description: evt.description || '',
        startTime: evt.startTime instanceof Date ? evt.startTime.toISOString() : (evt.startTime || null),
        endTime: evt.endTime instanceof Date ? evt.endTime.toISOString() : (evt.endTime || null),
        locationName: evt.locationName || '',
        location: evt.location || '',
        category: evt.category || '',
        isPrivate: evt.isPrivate,
        isReadOnly: false,
        attireRules: (evt as any).attireRules || (evt as any).attire || null,
        mealOptions: normalizeMealOptions(evt.mealOptions),
        customQuestions: normalizeCustomQuestions(evt.customQuestions),
        userRsvp: rsvp
          ? {
            status: rsvp.status as 'attending' | 'declined' | 'pending',
            plusOneCount: rsvp.plusOneCount ?? 0,
            dietaryNotes: rsvp.dietaryNotes || '',
            ...(rsvp.mealSelections !== undefined
              ? { mealSelections: normalizeMealSelections(rsvp.mealSelections) }
              : {}),
            ...(rsvp.customAnswers !== undefined
              ? { customAnswers: normalizeCustomAnswers(rsvp.customAnswers) }
              : {}),
            ...(rsvp.plusOneNames !== undefined
              ? { plusOneNames: normalizePlusOneNames(rsvp.plusOneNames) }
              : {}),
            ...(Array.isArray(rsvp.memberRsvps)
              ? { memberRsvps: mapDbMemberRsvps(rsvp.memberRsvps) }
              : {}),
          }
          : invitationCodeId && inviteDietaryNotes
            ? {
              status: 'pending',
              plusOneCount: 0,
              dietaryNotes: inviteDietaryNotes,
            }
            : null,
      };
    });
  }

  /**
   * Submits RSVP decision(s) for sub-events on behalf of an authenticated guest.
   */
  async submitSubEventRsvps(
    code: string,
    submissions: SubEventRsvpSubmissionItem[],
    now: Date = new Date(),
    options?: {
      partyMembers?: SubEventRsvpPartyMemberUpdate[];
      onReceiptSnapshot?: (snapshot: InvitationWithReceiptData) => void;
    }
  ) {
    if (!code || typeof code !== 'string') {
      throw new ApiError(401, 'Invitation code is required.');
    }

    const normalizedCode = code.trim().toUpperCase();
    const hydrated = this.getHydratedInvitation(code);
    const invite =
      hydrated && hydrated.id
        ? {
          id: hydrated.id,
          code: hydrated.code,
          guestName: hydrated.guestName,
          householdName: hydrated.householdName,
          email: hydrated.email,
          plusOneAllocations: hydrated.plusOneAllocations,
          partyTags: hydrated.partyTags,
          used: hydrated.used,
          usedAt: hydrated.usedAt,
          plusOneFirstName: hydrated.plusOneFirstName,
          plusOneLastName: hydrated.plusOneLastName,
          dietaryNotes: hydrated.dietaryNotes,
          extraFields: hydrated.extraFields,
          isSample: false,
        }
        : await this.client.invitationCode.findUnique({
          where: { code: normalizedCode, isSample: false },
          select: {
            id: true,
            code: true,
            guestName: true,
            householdName: true,
            email: true,
            plusOneAllocations: true,
            partyTags: true,
            used: true,
            usedAt: true,
            plusOneFirstName: true,
            plusOneLastName: true,
            dietaryNotes: true,
            extraFields: true,
          },
        });

    if (!invite || invite.isSample || hasAddressCollectionTag(invite.partyTags)) {
      throw new ApiError(401, 'Invalid invitation session.');
    }

    if (!submissions || submissions.length === 0) {
      await this.assertRsvpsOpen(now);
      return [];
    }

    const maxPlusOnes = Math.max(0, invite.plusOneAllocations ?? 0);

    // Collect all unique identifiers from the submissions array before query execution
    const subEventIds = Array.from(new Set(submissions.map((s) => s.subEventId)));

    const loadSubEvents = async (): Promise<any[]> => {
      if (typeof this.client?.$queryRaw === 'function') {
        const subEventTable = Prisma.raw(qualifyPostgresTable('SubEvent'));
        const subEventAccessTable = Prisma.raw(qualifyPostgresTable('SubEventAccess'));
        return this.client.$queryRaw(Prisma.sql`
          SELECT
            se."id",
            se."title",
            se."startTime",
            se."locationName",
            se."isPrivate",
            se."mealOptions",
            se."customQuestions",
            COALESCE(
              json_agg(
                json_build_object(
                  'id', sa."id",
                  'subEventId', sa."subEventId",
                  'invitationCodeId', sa."invitationCodeId"
                )
              ) FILTER (WHERE sa."id" IS NOT NULL),
              '[]'::json
            ) AS "accesses"
          FROM ${subEventTable} AS se
          LEFT JOIN ${subEventAccessTable} AS sa
            ON sa."subEventId" = se."id"
            AND sa."invitationCodeId" = ${invite.id}::text
          WHERE se."id" = ANY(${subEventIds}::text[])
          GROUP BY se."id"
        `);
      }

      return this.client.subEvent.findMany({
        where: {
          id: { in: subEventIds },
        },
        include: {
          accesses: {
            where: {
              invitationCodeId: invite.id,
            },
          },
        },
      });
    };

    const [, dbMembers, subEvents] = await Promise.all([
      this.assertRsvpsOpen(now),
      typeof this.client?.householdMember?.findMany === 'function'
        ? this.client.householdMember.findMany({
          where: { invitationCodeId: invite.id },
          orderBy: { displayOrder: 'asc' },
        })
        : Promise.resolve(undefined),
      loadSubEvents(),
    ]);

    let householdMembers: HouseholdMemberDTO[] = [];
    if (typeof this.client?.householdMember?.findMany === 'function') {
      const expectedMinCount = 1 + maxPlusOnes;
      const hasRelationalPayload = submissions.some(
        (s) => Array.isArray(s.memberRsvps) && s.memberRsvps.length > 0
      );
      if (
        Array.isArray(dbMembers) &&
        dbMembers.length > 0 &&
        dbMembers.length < expectedMinCount &&
        typeof this.client?.householdMember?.createMany === 'function'
      ) {
        const fullInvite =
          hydrated && hydrated.id === invite.id
            ? hydrated
            : await this.client.invitationCode.findUnique({ where: { id: invite.id } });
        const synthesized = deriveHouseholdMembersFromInvitation({
          ...(fullInvite ?? invite),
          members: dbMembers,
        });
        const missing = synthesized.slice(dbMembers.length);
        if (missing.length > 0) {
          await this.client.householdMember.createMany({
            data: missing.map((m, idx) => ({
              invitationCodeId: invite.id,
              fullName: m.fullName,
              firstName: m.firstName,
              lastName: m.lastName,
              role: m.role,
              email: m.email,
              phone: m.phone,
              dietaryNotes: m.dietaryNotes,
              tags: m.tags,
              displayOrder: dbMembers.length + idx,
              seatNumber: m.seatNumber,
            })),
          });
        }
        const reloaded = await this.client.householdMember.findMany({
          where: { invitationCodeId: invite.id },
          orderBy: { displayOrder: 'asc' },
        });
        householdMembers = deriveHouseholdMembersFromInvitation({
          ...(fullInvite ?? invite),
          members: reloaded,
        });
      } else if (Array.isArray(dbMembers) && dbMembers.length > 0) {
        householdMembers = deriveHouseholdMembersFromInvitation({
          ...invite,
          members: dbMembers,
        });
      } else if (hasRelationalPayload) {
        const fullInvite =
          hydrated && hydrated.id === invite.id
            ? hydrated
            : await this.client.invitationCode.findUnique({ where: { id: invite.id } });
        const synthesized = deriveHouseholdMembersFromInvitation(fullInvite ?? invite);
        if (typeof this.client?.householdMember?.createMany === 'function') {
          await this.client.householdMember.createMany({
            data: synthesized.map((m, idx) => ({
              invitationCodeId: invite.id,
              fullName: m.fullName,
              firstName: m.firstName,
              lastName: m.lastName,
              role: m.role,
              email: m.email,
              phone: m.phone,
              dietaryNotes: m.dietaryNotes,
              tags: m.tags,
              displayOrder: idx,
              seatNumber: m.seatNumber,
            })),
          });
          const reloaded = await this.client.householdMember.findMany({
            where: { invitationCodeId: invite.id },
            orderBy: { displayOrder: 'asc' },
          });
          householdMembers = deriveHouseholdMembersFromInvitation({
            ...(fullInvite ?? invite),
            members: reloaded,
          });
        } else {
          householdMembers = synthesized;
        }
      }
    } else if (
      submissions.some((s) => Array.isArray(s.memberRsvps) && s.memberRsvps.length > 0) ||
      Boolean(options?.partyMembers && options.partyMembers.length > 0)
    ) {
      householdMembers = deriveHouseholdMembersFromInvitation(hydrated ?? invite);
    }

    const pendingPartyMemberDbUpdates: Array<{
      id: string;
      fullName: string;
      firstName: string | null;
      lastName: string | null;
      email?: string | null;
      phone?: string | null;
      dietaryNotes: string | null;
    }> = [];
    let primaryNameUpdated = false;
    let primaryEmailUpdated = false;
    let primaryPhoneUpdated = false;

    if (options?.partyMembers && options.partyMembers.length > 0 && householdMembers.length > 0) {
      const updateById = new Map(options.partyMembers.map((pm) => [pm.id, pm]));
      householdMembers = householdMembers.map((member) => {
        const incoming = updateById.get(member.id);
        if (!incoming) return member;
        const trimmedName = incoming.fullName.trim();
        const isExplicitOpenSlot =
          !trimmedName || trimmedName === OPEN_PLUS_ONE_PLACEHOLDER;
        if (!isExplicitOpenSlot && isPlaceholderPlusOneName(trimmedName)) {
          throw new ApiError(
            400,
            'Please enter a real full name instead of a placeholder like "Plus-One #1".'
          );
        }
        const isUnclaimedOpenPlusOne = member.role === 'PLUS_ONE' && isExplicitOpenSlot;
        if (!trimmedName && !isUnclaimedOpenPlusOne) {
          throw new ApiError(
            400,
            'Guest name is required and must be under 120 characters.'
          );
        }
        if (trimmedName === OPEN_PLUS_ONE_PLACEHOLDER && member.role !== 'PLUS_ONE') {
          throw new ApiError(
            400,
            'Please enter a real full name instead of a placeholder like "Plus-One #1".'
          );
        }
        let nextFullName = member.fullName;
        let nextFirstName = member.firstName;
        let nextLastName = member.lastName;
        if (isUnclaimedOpenPlusOne) {
          nextFullName = OPEN_PLUS_ONE_PLACEHOLDER;
          nextFirstName = null;
          nextLastName = null;
        } else if (trimmedName) {
          const parts = splitFullName(trimmedName);
          nextFullName = trimmedName;
          nextFirstName = parts.firstName;
          nextLastName = parts.lastName;
        }
        const isChildMember = member.role === 'CHILD';
        const hasEmailUpdate = !isChildMember && incoming.email !== undefined;
        const nextEmail: string | null = hasEmailUpdate
          ? (incoming.email?.trim() ? incoming.email.trim() : null)
          : (member.email ?? null);
        const hasPhoneUpdate = !isChildMember && incoming.phone !== undefined;
        const nextPhone: string | null = hasPhoneUpdate
          ? (incoming.phone?.trim() ? incoming.phone.trim() : null)
          : (member.phone ?? null);
        const nextDietary: string | null =
          incoming.dietaryNotes !== undefined
            ? (incoming.dietaryNotes?.trim() ? incoming.dietaryNotes.trim() : null)
            : (member.dietaryNotes ?? null);
        if (
          !member.id.includes(':member:') &&
          !member.id.startsWith(`${invite.id}-member-`) &&
          (trimmedName ||
            isUnclaimedOpenPlusOne ||
            incoming.dietaryNotes !== undefined ||
            hasEmailUpdate ||
            hasPhoneUpdate)
        ) {
          pendingPartyMemberDbUpdates.push({
            id: member.id,
            fullName: nextFullName,
            firstName: isUnclaimedOpenPlusOne ? null : (nextFirstName || nextFullName),
            lastName: isUnclaimedOpenPlusOne ? null : (nextLastName || ''),
            ...(hasEmailUpdate ? { email: nextEmail } : {}),
            ...(hasPhoneUpdate ? { phone: nextPhone } : {}),
            dietaryNotes: nextDietary,
          });
        }
        return {
          ...member,
          fullName: nextFullName,
          firstName: nextFirstName,
          lastName: nextLastName,
          email: nextEmail,
          phone: nextPhone,
          dietaryNotes: nextDietary,
        };
      });

      const resolvedPrimary =
        householdMembers.find((m) => m.role === 'PRIMARY') ?? householdMembers[0] ?? null;
      if (resolvedPrimary && resolvedPrimary.role !== 'CHILD') {
        const primaryIncoming = updateById.get(resolvedPrimary.id);
        if (primaryIncoming) {
          primaryNameUpdated = Boolean(primaryIncoming.fullName?.trim());
          primaryEmailUpdated = primaryIncoming.email !== undefined;
          primaryPhoneUpdated = primaryIncoming.phone !== undefined;
        }
      }
    }

    const memberById = new Map<string, HouseholdMemberDTO>(
      householdMembers.map((m) => [m.id, m])
    );

    const subEventMap = new Map<string, any>(subEvents.map((se: any) => [se.id, se]));

    // Check if any missing IDs correspond to read-only fallback ContentNode items
    const missingIds = subEventIds.filter((id) => !subEventMap.has(id));
    let fallbackNodeIds = new Set<string>();
    if (missingIds.length > 0 && this.client.contentNode?.findMany) {
      const fallbackNodes = await this.client.contentNode.findMany({
        where: {
          id: { in: missingIds },
          OR: [
            { type: 'Schedule' },
            { type: 'Logistics' },
            { tags: { has: 'Schedule' } },
            { tags: { has: 'schedule' } },
          ],
        },
        select: { id: true },
      });
      if (Array.isArray(fallbackNodes)) {
        fallbackNodeIds = new Set(fallbackNodes.map((n: any) => n.id));
      }
    }

    interface NormalizedMemberRsvpWrite {
      householdMemberId: string;
      status: 'attending' | 'declined' | 'pending';
      mealOptionId: string | null;
      dietaryNotes: string | null;
    }

    interface NormalizedRsvpWrite {
      subEventId: string;
      status: 'attending' | 'declined';
      plusOneCount: number;
      dietaryNotes: string;
      clearDietaryNotes: boolean;
      mealSelections: string[];
      customAnswers: Record<string, string>;
      plusOneNames: string[];
      hadExplicitPlusOneNames: boolean;
      memberRsvps?: NormalizedMemberRsvpWrite[];
    }

    const normalizedSubmissions: NormalizedRsvpWrite[] = [];
    const claimedMemberNames = new Map<string, string>();

    // Validate event existence, read-only status, private permissions, plus-one limits, meal options, and custom questions
    for (const sub of submissions) {
      const hasMemberRsvps = Array.isArray(sub.memberRsvps) && sub.memberRsvps.length > 0;
      if (
        !hasMemberRsvps &&
        (sub.status as string) !== 'attending' &&
        (sub.status as string) !== 'declined'
      ) {
        throw new ApiError(400, 'Please select Attending or Declined before saving.');
      }

      if (fallbackNodeIds.has(sub.subEventId)) {
        throw new ApiError(400, 'RSVPs cannot be submitted for read-only schedule items.');
      }

      const subEvent = subEventMap.get(sub.subEventId);

      if (!subEvent) {
        throw new ApiError(404, 'Sub-event not found.');
      }

      // Check access permission for private sub-events
      if (subEvent.isPrivate && (!subEvent.accesses || subEvent.accesses.length === 0)) {
        throw new ApiError(404, 'Sub-event not found.');
      }

      const activeMeals = normalizeMealOptions(subEvent.mealOptions);
      const activeQuestions = normalizeCustomQuestions(subEvent.customQuestions);

      if (hasMemberRsvps) {
        const submittedMap = new Map<string, SubEventMemberRsvpItem>();
        let respondedMemberCount = 0;
        for (const item of sub.memberRsvps!) {
          const memberId = item.householdMemberId.trim();
          if (!memberById.has(memberId)) {
            throw new ApiError(
              400,
              `Household member "${memberId}" does not belong to your invitation.`
            );
          }
          if (
            item.status !== 'attending' &&
            item.status !== 'declined' &&
            item.status !== 'pending'
          ) {
            throw new ApiError(
              400,
              'Please select Attending, Declined, or Pending for each household member.'
            );
          }
          if (item.status === 'attending' || item.status === 'declined') {
            respondedMemberCount += 1;
          }
          submittedMap.set(memberId, item);
        }

        if (respondedMemberCount === 0) {
          throw new ApiError(
            400,
            'Please select Attending or Declined for at least one household member before saving.'
          );
        }

        const validMealIds = new Set(activeMeals.map((opt) => opt.id));
        const resolvedMemberWrites: NormalizedMemberRsvpWrite[] = [];

        for (const member of householdMembers) {
          const submitted = submittedMap.get(member.id);
          const memberStatus: 'attending' | 'declined' | 'pending' = submitted
            ? submitted.status
            : 'pending';

          if (typeof submitted?.fullName === 'string' && member.role !== 'PRIMARY') {
            const candidateName = submitted.fullName.trim();
            if (candidateName && !isPlaceholderPlusOneName(candidateName)) {
              claimedMemberNames.set(member.id, candidateName);
              const split = splitFullName(candidateName);
              member.fullName = candidateName;
              member.firstName = split.firstName;
              member.lastName = split.lastName;
            }
          }

          if (
            memberStatus === 'attending' &&
            member.role === 'PLUS_ONE' &&
            isPlaceholderPlusOneName(member.fullName)
          ) {
            throw new ApiError(
              400,
              `Please provide full names for all plus-one guests attending "${subEvent.title}".`
            );
          }

          const rawMealId =
            submitted?.mealOptionId && submitted.mealOptionId.trim()
              ? submitted.mealOptionId.trim()
              : null;
          const rawMemberDietary =
            submitted?.dietaryNotes && submitted.dietaryNotes.trim()
              ? submitted.dietaryNotes.trim()
              : null;

          if (memberStatus === 'attending') {
            if (!member.fullName.trim() || isPlaceholderPlusOneName(member.fullName)) {
              throw new ApiError(
                400,
                `Please enter a real full name for your attending plus-one guest before saving "${subEvent.title}".`
              );
            }
          }

          if (activeMeals.length === 0) {
            if (rawMealId) {
              throw new ApiError(
                400,
                `Event "${subEvent.title}" does not accept meal selections.`
              );
            }
          } else if (memberStatus === 'attending') {
            if (!rawMealId) {
              throw new ApiError(
                400,
                `Please select a meal option for ${member.fullName} for "${subEvent.title}".`
              );
            }
            if (!validMealIds.has(rawMealId)) {
              throw new ApiError(
                400,
                `Invalid meal option "${rawMealId}" for event "${subEvent.title}".`
              );
            }
          }

          resolvedMemberWrites.push({
            householdMemberId: member.id,
            status: memberStatus,
            mealOptionId: memberStatus === 'attending' ? rawMealId : null,
            dietaryNotes: memberStatus === 'attending' ? rawMemberDietary : null,
          });
        }

        const attendingMemberWrites = resolvedMemberWrites.filter(
          (mr) => mr.status === 'attending'
        );
        const derivedStatus: 'attending' | 'declined' =
          attendingMemberWrites.length > 0 ? 'attending' : 'declined';
        const derivedPlusOneCount =
          attendingMemberWrites.length > 0 ? Math.max(0, attendingMemberWrites.length - 1) : 0;
        const derivedMeals =
          activeMeals.length > 0
            ? attendingMemberWrites.map((mr) => mr.mealOptionId || '').filter(Boolean)
            : [];
        const derivedPlusOneNames = attendingMemberWrites
          .map((mr) => memberById.get(mr.householdMemberId))
          .filter(
            (m): m is HouseholdMemberDTO =>
              Boolean(m && m.role !== 'PRIMARY' && !isPlaceholderPlusOneName(m.fullName))
          )
          .map((m) => m.fullName);

        const rawAnswers =
          sub.customAnswers && typeof sub.customAnswers === 'object' ? sub.customAnswers : {};
        const questionMap = new Map(activeQuestions.map((q) => [q.id, q]));
        const cleanedAnswers: Record<string, string> = {};

        if (derivedStatus === 'attending') {
          for (const [qId, rawVal] of Object.entries(rawAnswers)) {
            const question = questionMap.get(qId);
            if (!question) {
              throw new ApiError(
                400,
                `Invalid custom question "${qId}" for event "${subEvent.title}".`
              );
            }
            const trimmedVal = typeof rawVal === 'string' ? rawVal.trim() : '';
            if (trimmedVal) {
              if (question.type === 'choice' && !question.options.includes(trimmedVal)) {
                throw new ApiError(
                  400,
                  `Invalid choice "${trimmedVal}" for question "${question.prompt}" in "${subEvent.title}".`
                );
              }
              cleanedAnswers[qId] = trimmedVal;
            }
          }

          for (const question of activeQuestions) {
            if (question.required && !cleanedAnswers[question.id]) {
              throw new ApiError(
                400,
                `Please answer required question "${question.prompt}" for "${subEvent.title}".`
              );
            }
          }
        }

        normalizedSubmissions.push({
          subEventId: sub.subEventId,
          status: derivedStatus,
          plusOneCount: derivedPlusOneCount,
          dietaryNotes: sub.dietaryNotes || '',
          clearDietaryNotes: Boolean(sub.clearDietaryNotes),
          mealSelections: derivedMeals,
          customAnswers: derivedStatus === 'attending' ? cleanedAnswers : {},
          plusOneNames: derivedPlusOneNames,
          hadExplicitPlusOneNames: false,
          memberRsvps: resolvedMemberWrites,
        });
        continue;
      }

      const effectiveStatus = sub.status as 'attending' | 'declined';
      const requestedPlusOnes = effectiveStatus === 'declined' ? 0 : (sub.plusOneCount ?? 0);
      if (requestedPlusOnes > maxPlusOnes) {
        if (maxPlusOnes === 0) {
          throw new ApiError(400, 'Plus-one guests are not allocated for your invitation.');
        }
        throw new ApiError(
          400,
          `Plus-one count (${requestedPlusOnes}) exceeds your allocated limit of ${maxPlusOnes}.`
        );
      }

      if (effectiveStatus === 'declined') {
        normalizedSubmissions.push({
          subEventId: sub.subEventId,
          status: 'declined',
          plusOneCount: 0,
          dietaryNotes: sub.dietaryNotes || '',
          clearDietaryNotes: Boolean(sub.clearDietaryNotes),
          mealSelections: [],
          customAnswers: {},
          plusOneNames: [],
          hadExplicitPlusOneNames: true,
        });
        continue;
      }

      if (Array.isArray(sub.plusOneNames)) {
        for (const rawName of sub.plusOneNames) {
          const candidate = typeof rawName === 'string' ? rawName.trim() : '';
          if (!candidate || isPlaceholderPlusOneName(candidate)) {
            throw new ApiError(
              400,
              `Please enter a real full name instead of a placeholder like "Plus-One #1" for "${subEvent.title}".`
            );
          }
        }
        if (effectiveStatus === 'attending' && requestedPlusOnes > 0 && sub.plusOneNames.length < requestedPlusOnes) {
          throw new ApiError(
            400,
            `Please provide full names for all plus-one guests attending "${subEvent.title}".`
          );
        }
      }

      const normalizedPlusOneNames =
        requestedPlusOnes === 0
          ? []
          : normalizePlusOneNames(sub.plusOneNames)
            .slice(0, requestedPlusOnes)
            .filter((n) => !isPlaceholderPlusOneName(n));

      const rawMeals = normalizeMealSelections(sub.mealSelections);
      let normalizedMeals: string[] = [];

      if (activeMeals.length === 0) {
        if (rawMeals.some(Boolean)) {
          throw new ApiError(
            400,
            `Event "${subEvent.title}" does not accept meal selections.`
          );
        }
      } else {
        const validMealIds = new Set(activeMeals.map((opt) => opt.id));
        for (const selectedId of rawMeals) {
          if (selectedId && !validMealIds.has(selectedId)) {
            throw new ApiError(
              400,
              `Invalid meal option "${selectedId}" for event "${subEvent.title}".`
            );
          }
        }

        const expectedPartySize = 1 + requestedPlusOnes;
        if (effectiveStatus === 'attending') {
          const partyMeals = rawMeals.slice(0, expectedPartySize);
          if (partyMeals.length < expectedPartySize || partyMeals.some((id) => !id)) {
            throw new ApiError(
              400,
              `Please select a meal option for all ${expectedPartySize} attending guest${expectedPartySize === 1 ? '' : 's'} for "${subEvent.title}".`
            );
          }
          normalizedMeals = partyMeals;
        } else {
          normalizedMeals = rawMeals.slice(0, expectedPartySize);
        }
      }

      if (
        effectiveStatus === 'attending' &&
        requestedPlusOnes > 0 &&
        (normalizedPlusOneNames.length < requestedPlusOnes ||
          normalizedPlusOneNames.some((n) => !n.trim() || isPlaceholderPlusOneName(n)))
      ) {
        throw new ApiError(
          400,
          `Please provide full names for all plus-one guests attending "${subEvent.title}".`
        );
      }

      if (effectiveStatus === 'attending' && requestedPlusOnes > 0 && householdMembers.length > 1) {
        for (let idx = 1; idx <= requestedPlusOnes && idx < householdMembers.length; idx++) {
          const slotMember = householdMembers[idx];
          const companionName = normalizedPlusOneNames[idx - 1];
          if (
            slotMember &&
            companionName &&
            isPlaceholderPlusOneName(slotMember.fullName) &&
            !isPlaceholderPlusOneName(companionName)
          ) {
            const parts = splitFullName(companionName);
            slotMember.fullName = companionName;
            slotMember.firstName = parts.firstName;
            slotMember.lastName = parts.lastName;
            if (
              !slotMember.id.includes(':member:') &&
              !slotMember.id.startsWith(`${invite.id}-member-`)
            ) {
              claimedMemberNames.set(slotMember.id, companionName);
            }
          }
        }
      }

      const rawAnswers =
        sub.customAnswers && typeof sub.customAnswers === 'object' ? sub.customAnswers : {};
      const questionMap = new Map(activeQuestions.map((q) => [q.id, q]));
      const cleanedAnswers: Record<string, string> = {};

      for (const [qId, rawVal] of Object.entries(rawAnswers)) {
        const question = questionMap.get(qId);
        if (!question) {
          throw new ApiError(
            400,
            `Invalid custom question "${qId}" for event "${subEvent.title}".`
          );
        }
        const trimmedVal = typeof rawVal === 'string' ? rawVal.trim() : '';
        if (trimmedVal) {
          if (question.type === 'choice' && !question.options.includes(trimmedVal)) {
            throw new ApiError(
              400,
              `Invalid choice "${trimmedVal}" for question "${question.prompt}" in "${subEvent.title}".`
            );
          }
          cleanedAnswers[qId] = trimmedVal;
        }
      }

      if (effectiveStatus === 'attending') {
        for (const question of activeQuestions) {
          if (question.required && !cleanedAnswers[question.id]) {
            throw new ApiError(
              400,
              `Please answer required question "${question.prompt}" for "${subEvent.title}".`
            );
          }
        }
      }

      normalizedSubmissions.push({
        subEventId: sub.subEventId,
        status: effectiveStatus,
        plusOneCount: requestedPlusOnes,
        dietaryNotes: sub.dietaryNotes || '',
        clearDietaryNotes: Boolean(sub.clearDietaryNotes),
        mealSelections: normalizedMeals,
        customAnswers: cleanedAnswers,
        plusOneNames: normalizedPlusOneNames,
        hadExplicitPlusOneNames: sub.plusOneNames !== undefined,
      });
    }

    let syncedHydrationPatch: Partial<HydratedGuestInvitation> | null = null;
    let receiptSnapshot: InvitationWithReceiptData | null = null;

    // Execute all upsert operations and InvitationCode sync within a single Prisma transaction
    const hasRelationalSubmission = normalizedSubmissions.some((s) => Array.isArray(s.memberRsvps));
    const results = await this.client.$transaction(async (tx: any) => {
      const mergedMemberUpdates = new Map<
        string,
        {
          fullName: string;
          firstName: string | null;
          lastName: string | null;
          email?: string | null;
          phone?: string | null;
          dietaryNotes?: string | null;
        }
      >();
      if (
        typeof tx.$queryRaw === 'function' ||
        typeof tx.$executeRaw === 'function' ||
        typeof tx.householdMember?.update === 'function'
      ) {
        for (const pmUpdate of pendingPartyMemberDbUpdates) {
          mergedMemberUpdates.set(pmUpdate.id, {
            fullName: pmUpdate.fullName,
            firstName: pmUpdate.firstName,
            lastName: pmUpdate.lastName,
            ...('email' in pmUpdate ? { email: pmUpdate.email } : {}),
            ...('phone' in pmUpdate ? { phone: pmUpdate.phone } : {}),
            dietaryNotes: pmUpdate.dietaryNotes,
          });
        }
        for (const [memberId, claimedName] of claimedMemberNames.entries()) {
          const split = splitFullName(claimedName);
          const prev = mergedMemberUpdates.get(memberId);
          mergedMemberUpdates.set(memberId, {
            fullName: claimedName,
            firstName: split.firstName,
            lastName: split.lastName,
            ...(prev && 'email' in prev ? { email: prev.email } : {}),
            ...(prev && 'phone' in prev ? { phone: prev.phone } : {}),
            ...(prev && 'dietaryNotes' in prev ? { dietaryNotes: prev.dietaryNotes } : {}),
          });
        }
      }

      const deduplicatedBySubEvent = new Map<string, NormalizedRsvpWrite>();
      for (const item of normalizedSubmissions) {
        deduplicatedBySubEvent.set(item.subEventId, item);
      }
      const uniqueSubmissions = Array.from(deduplicatedBySubEvent.values());

      const priorByEvent = new Map<string, any>();
      let upserted: any[] = [];

      if (typeof tx.$queryRaw === 'function') {
        const hmTable = Prisma.raw(qualifyPostgresTable('HouseholdMember'));
        const subEventTable = Prisma.raw(qualifyPostgresTable('SubEvent'));
        const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
        const subEventMemberRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventMemberRsvp'));
        const nowIso = now.toISOString();

        const memberUpdateEntries = Array.from(mergedMemberUpdates.entries());
        const memberUpdateCte =
          memberUpdateEntries.length > 0
            ? Prisma.sql`
              updated_members AS (
                UPDATE ${hmTable} AS hm
                SET
                  "fullName" = v."fullName",
                  "firstName" = v."firstName",
                  "lastName" = v."lastName",
                  "email" = CASE WHEN v."hasEmail" THEN v."email" ELSE hm."email" END,
                  "phone" = CASE WHEN v."hasPhone" THEN v."phone" ELSE hm."phone" END,
                  "dietaryNotes" = CASE WHEN v."hasDietaryNotes" THEN v."dietaryNotes" ELSE hm."dietaryNotes" END,
                  "updatedAt" = NOW()
                FROM (
                  VALUES ${Prisma.join(
                    memberUpdateEntries.map(
                      ([memberId, payload]) => Prisma.sql`(
                        ${memberId}::text,
                        ${payload.fullName}::text,
                        ${payload.firstName}::text,
                        ${payload.lastName}::text,
                        ${'email' in payload}::boolean,
                        ${payload.email ?? null}::text,
                        ${'phone' in payload}::boolean,
                        ${payload.phone ?? null}::text,
                        ${'dietaryNotes' in payload}::boolean,
                        ${payload.dietaryNotes ?? null}::text
                      )`
                    ),
                    ', '
                  )}
                ) AS v("id", "fullName", "firstName", "lastName", "hasEmail", "email", "hasPhone", "phone", "hasDietaryNotes", "dietaryNotes")
                WHERE hm."id" = v."id"
                  AND hm."invitationCodeId" = ${invite.id}::text
              ),
            `
            : Prisma.empty;

        const upsertSubEventIds = uniqueSubmissions.map((item) => item.subEventId);
        const upsertStatuses = uniqueSubmissions.map((item) => item.status);
        const upsertPlusOneCounts = uniqueSubmissions.map((item) => item.plusOneCount);
        const upsertDietaryNotes = uniqueSubmissions.map((item) => item.dietaryNotes);
        const upsertMealSelections = uniqueSubmissions.map((item) =>
          JSON.stringify(item.mealSelections)
        );
        const upsertCustomAnswers = uniqueSubmissions.map((item) =>
          JSON.stringify(item.customAnswers)
        );
        const upsertPlusOneNames = uniqueSubmissions.map((item) =>
          JSON.stringify(item.plusOneNames)
        );

        const cteRows = (await tx.$queryRaw(Prisma.sql`
          WITH
          ${memberUpdateCte}
          prior_rsvps AS (
            SELECT
              r."id",
              r."subEventId",
              r."invitationCodeId",
              r."status",
              r."plusOneCount",
              r."dietaryNotes",
              r."mealSelections",
              r."customAnswers",
              r."plusOneNames",
              (r."createdAt" AT TIME ZONE 'UTC') AS "createdAt",
              (r."updatedAt" AT TIME ZONE 'UTC') AS "updatedAt",
              CASE
                WHEN se."id" IS NOT NULL THEN json_build_object(
                  'id', se."id",
                  'title', se."title",
                  'startTime', se."startTime",
                  'locationName', se."locationName",
                  'mealOptions', se."mealOptions",
                  'customQuestions', se."customQuestions"
                )
                ELSE NULL
              END AS "subEvent",
              COALESCE(mr_agg."memberRsvps", '[]'::json) AS "memberRsvps"
            FROM ${subEventRsvpTable} AS r
            LEFT JOIN ${subEventTable} AS se
              ON se."id" = r."subEventId"
            LEFT JOIN LATERAL (
              SELECT COALESCE(
                json_agg(
                  json_build_object(
                    'id', mr."id",
                    'subEventRsvpId', mr."subEventRsvpId",
                    'householdMemberId', mr."householdMemberId",
                    'status', mr."status",
                    'mealOptionId', mr."mealOptionId",
                    'dietaryNotes', mr."dietaryNotes"
                  )
                ),
                '[]'::json
              ) AS "memberRsvps"
              FROM ${subEventMemberRsvpTable} AS mr
              WHERE mr."subEventRsvpId" = r."id"
            ) AS mr_agg ON TRUE
            WHERE r."invitationCodeId" = ${invite.id}::text
          ),
          upserted_rsvps AS (
            INSERT INTO ${subEventRsvpTable} (
              "id",
              "subEventId",
              "invitationCodeId",
              "status",
              "plusOneCount",
              "dietaryNotes",
              "mealSelections",
              "customAnswers",
              "plusOneNames",
              "createdAt",
              "updatedAt"
            )
            SELECT
              gen_random_uuid()::text,
              u."subEventId",
              ${invite.id}::text,
              u."status",
              u."plusOneCount",
              u."dietaryNotes",
              u."mealSelections"::jsonb,
              u."customAnswers"::jsonb,
              u."plusOneNames"::jsonb,
              (${nowIso}::timestamptz AT TIME ZONE 'UTC'),
              (${nowIso}::timestamptz AT TIME ZONE 'UTC')
            FROM UNNEST(
              ${upsertSubEventIds}::text[],
              ${upsertStatuses}::text[],
              ${upsertPlusOneCounts}::integer[],
              ${upsertDietaryNotes}::text[],
              ${upsertMealSelections}::text[],
              ${upsertCustomAnswers}::text[],
              ${upsertPlusOneNames}::text[]
            ) AS u(
              "subEventId",
              "status",
              "plusOneCount",
              "dietaryNotes",
              "mealSelections",
              "customAnswers",
              "plusOneNames"
            )
            ON CONFLICT ("subEventId", "invitationCodeId") DO UPDATE SET
              "status" = EXCLUDED."status",
              "plusOneCount" = EXCLUDED."plusOneCount",
              "dietaryNotes" = EXCLUDED."dietaryNotes",
              "mealSelections" = EXCLUDED."mealSelections",
              "customAnswers" = EXCLUDED."customAnswers",
              "plusOneNames" = EXCLUDED."plusOneNames",
              "updatedAt" = EXCLUDED."updatedAt"
            RETURNING
              "id",
              "subEventId",
              "invitationCodeId",
              "status",
              "plusOneCount",
              "dietaryNotes",
              "mealSelections",
              "customAnswers",
              "plusOneNames",
              ("createdAt" AT TIME ZONE 'UTC') AS "createdAt",
              ("updatedAt" AT TIME ZONE 'UTC') AS "updatedAt"
          )
          SELECT
            (SELECT COALESCE(json_agg(to_jsonb(p) ORDER BY p."createdAt" ASC), '[]'::json) FROM prior_rsvps AS p) AS "priorRsvps",
            (SELECT COALESCE(json_agg(to_jsonb(u)), '[]'::json) FROM upserted_rsvps AS u) AS "upsertedRsvps"
        `)) as Array<{ priorRsvps?: any[]; upsertedRsvps?: any[] }>;

        const ctePayload = Array.isArray(cteRows) ? cteRows[0] : undefined;
        const priorRsvpRows = Array.isArray(ctePayload?.priorRsvps) ? ctePayload.priorRsvps : [];
        for (const row of priorRsvpRows) {
          if (row && row.subEventId) {
            priorByEvent.set(row.subEventId, row);
          }
        }

        const upsertedBySubEventId = new Map<string, any>();
        const rawUpserted = Array.isArray(ctePayload?.upsertedRsvps)
          ? ctePayload.upsertedRsvps
          : [];
        for (const row of rawUpserted) {
          if (row && row.subEventId) {
            upsertedBySubEventId.set(row.subEventId, {
              ...row,
              createdAt: row.createdAt ? new Date(row.createdAt) : now,
              updatedAt: row.updatedAt ? new Date(row.updatedAt) : now,
            });
          }
        }

        upserted = normalizedSubmissions
          .map((item) => upsertedBySubEventId.get(item.subEventId))
          .filter(Boolean);
      } else {
        if (mergedMemberUpdates.size > 0) {
          if (typeof tx.$executeRaw === 'function') {
            const hmTable = Prisma.raw(qualifyPostgresTable('HouseholdMember'));
            const valueRows = Array.from(mergedMemberUpdates.entries()).map(
              ([memberId, payload]) => Prisma.sql`(
                ${memberId}::text,
                ${payload.fullName}::text,
                ${payload.firstName}::text,
                ${payload.lastName}::text,
                ${'email' in payload}::boolean,
                ${payload.email ?? null}::text,
                ${'phone' in payload}::boolean,
                ${payload.phone ?? null}::text,
                ${'dietaryNotes' in payload}::boolean,
                ${payload.dietaryNotes ?? null}::text
              )`
            );
            await tx.$executeRaw(Prisma.sql`
              UPDATE ${hmTable} AS hm
              SET
                "fullName" = v."fullName",
                "firstName" = v."firstName",
                "lastName" = v."lastName",
                "email" = CASE WHEN v."hasEmail" THEN v."email" ELSE hm."email" END,
                "phone" = CASE WHEN v."hasPhone" THEN v."phone" ELSE hm."phone" END,
                "dietaryNotes" = CASE WHEN v."hasDietaryNotes" THEN v."dietaryNotes" ELSE hm."dietaryNotes" END,
                "updatedAt" = NOW()
              FROM (VALUES ${Prisma.join(valueRows, ', ')}) AS v(
                "id", "fullName", "firstName", "lastName", "hasEmail", "email", "hasPhone", "phone", "hasDietaryNotes", "dietaryNotes"
              )
              WHERE hm."id" = v."id"
                AND hm."invitationCodeId" = ${invite.id}::text
            `);
          } else if (typeof tx.householdMember?.update === 'function') {
            for (const [memberId, updatePayload] of mergedMemberUpdates.entries()) {
              await tx.householdMember.update({
                where: { id: memberId },
                data: updatePayload,
              });
            }
          }
        }

        const priorRsvpRows =
          typeof tx.subEventRsvp?.findMany === 'function'
            ? await tx.subEventRsvp.findMany({
              where: { invitationCodeId: invite.id },
              include: {
                subEvent: true,
                ...(typeof tx.subEventMemberRsvp?.findMany === 'function'
                  ? { memberRsvps: true }
                  : {}),
              },
              orderBy: { createdAt: 'asc' },
            })
            : [];
        if (Array.isArray(priorRsvpRows)) {
          for (const row of priorRsvpRows) {
            if (row && row.subEventId) {
              priorByEvent.set(row.subEventId, row);
            }
          }
        }

        upserted = await Promise.all(
          normalizedSubmissions.map((item) =>
            tx.subEventRsvp.upsert({
              where: {
                subEventId_invitationCodeId: {
                  subEventId: item.subEventId,
                  invitationCodeId: invite.id,
                },
              },
              create: {
                subEventId: item.subEventId,
                invitationCodeId: invite.id,
                status: item.status,
                plusOneCount: item.plusOneCount,
                dietaryNotes: item.dietaryNotes,
                mealSelections: item.mealSelections,
                customAnswers: item.customAnswers,
                plusOneNames: item.plusOneNames,
              },
              update: {
                status: item.status,
                plusOneCount: item.plusOneCount,
                dietaryNotes: item.dietaryNotes,
                mealSelections: item.mealSelections,
                customAnswers: item.customAnswers,
                plusOneNames: item.plusOneNames,
              },
            })
          )
        );
      }

      if (
        typeof tx.subEventMemberRsvp?.deleteMany === 'function' &&
        typeof tx.subEventMemberRsvp?.createMany === 'function'
      ) {
        const upsertedBySubEventId = new Map<string, any>();
        for (const rec of upserted) {
          if (rec?.subEventId) {
            upsertedBySubEventId.set(rec.subEventId, rec);
          }
        }

        const rsvpIdsToReplace: string[] = [];
        const allMemberRsvpRows: Array<{
          subEventRsvpId: string;
          householdMemberId: string;
          status: 'attending' | 'declined' | 'pending';
          mealOptionId: string | null;
          dietaryNotes: string | null;
        }> = [];

        for (const item of uniqueSubmissions) {
          const rsvpRecord = upsertedBySubEventId.get(item.subEventId);
          if (!rsvpRecord?.id) continue;

          let memberWrites = item.memberRsvps;
          if (!memberWrites && householdMembers.length > 0) {
            memberWrites = householdMembers.map((m, idx) => {
              const hasRealMemberName =
                Boolean(m.fullName?.trim()) && !isPlaceholderPlusOneName(m.fullName);
              const isAttending =
                item.status === 'attending' &&
                idx <= item.plusOneCount &&
                (idx === 0 || hasRealMemberName);
              return {
                householdMemberId: m.id,
                status: isAttending ? 'attending' : 'declined',
                mealOptionId:
                  isAttending && item.mealSelections[idx] ? item.mealSelections[idx] : null,
                dietaryNotes: null,
              };
            });
          }
          if (memberWrites && memberWrites.length > 0) {
            rsvpIdsToReplace.push(rsvpRecord.id);
            for (const mw of memberWrites) {
              allMemberRsvpRows.push({
                subEventRsvpId: rsvpRecord.id,
                householdMemberId: mw.householdMemberId,
                status: mw.status,
                mealOptionId: mw.mealOptionId,
                dietaryNotes: mw.dietaryNotes,
              });
            }
            rsvpRecord.memberRsvps = memberWrites;
          }
        }

        if (rsvpIdsToReplace.length > 0) {
          await tx.subEventMemberRsvp.deleteMany({
            where: { subEventRsvpId: { in: rsvpIdsToReplace } },
          });
          await tx.subEventMemberRsvp.createMany({
            data: allMemberRsvpRows,
          });
        }
      }

      const upsertedBySubEventForReceipt = new Map<string, any>();
      for (const rec of upserted) {
        if (rec?.subEventId) {
          upsertedBySubEventForReceipt.set(rec.subEventId, rec);
        }
      }

      const mergedByEvent = new Map<string, any>(priorByEvent);
      for (const item of normalizedSubmissions) {
        const prevRow = mergedByEvent.get(item.subEventId);
        const resolvedMemberRsvps =
          item.memberRsvps ?? upsertedBySubEventForReceipt.get(item.subEventId)?.memberRsvps;
        mergedByEvent.set(item.subEventId, {
          ...(prevRow || {}),
          subEventId: item.subEventId,
          status: item.status,
          plusOneCount: item.plusOneCount,
          dietaryNotes: item.dietaryNotes,
          mealSelections: item.mealSelections,
          customAnswers: item.customAnswers,
          plusOneNames: item.plusOneNames,
          ...(resolvedMemberRsvps ? { memberRsvps: resolvedMemberRsvps } : {}),
          subEvent: prevRow?.subEvent ?? subEventMap.get(item.subEventId),
        });
      }

      const effectiveRsvps = Array.from(mergedByEvent.values()).sort((a, b) => {
        const aEvt = a.subEvent ?? subEventMap.get(a.subEventId);
        const bEvt = b.subEvent ?? subEventMap.get(b.subEventId);
        const aTime = aEvt?.startTime ? new Date(aEvt.startTime).getTime() : Number.MAX_SAFE_INTEGER;
        const bTime = bEvt?.startTime ? new Date(bEvt.startTime).getTime() : Number.MAX_SAFE_INTEGER;
        if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
          return aTime - bTime;
        }
        const aTitle = typeof aEvt?.title === 'string' ? aEvt.title : '';
        const bTitle = typeof bEvt?.title === 'string' ? bEvt.title : '';
        if (aTitle !== bTitle) return aTitle.localeCompare(bTitle);
        return String(a.subEventId ?? '').localeCompare(String(b.subEventId ?? ''));
      });

      const primaryMember =
        householdMembers.find((m) => m.role === 'PRIMARY') ?? householdMembers[0] ?? null;

      if (typeof options?.onReceiptSnapshot === 'function') {
        const resolvedInviteCode =
          'code' in invite && typeof invite.code === 'string' && invite.code
            ? invite.code
            : normalizedCode;
        receiptSnapshot = {
          id: invite.id,
          code: resolvedInviteCode,
          guestName:
            options?.partyMembers && primaryMember?.fullName
              ? primaryMember.fullName
              : invite.guestName,
          householdName: 'householdName' in invite ? (invite.householdName ?? null) : null,
          email:
            primaryEmailUpdated && primaryMember
              ? (primaryMember.email ?? null)
              : ('email' in invite ? (invite.email ?? null) : null),
          members: householdMembers.map((m) => ({
            id: m.id,
            fullName: m.fullName,
            role: m.role,
            email: m.email ?? null,
          })),
          subEventRsvps: effectiveRsvps.map((r) => {
            const evtObj = r.subEvent ?? subEventMap.get(r.subEventId) ?? null;
            return {
              subEventId: r.subEventId,
              status: r.status,
              plusOneCount: r.plusOneCount,
              mealSelections: r.mealSelections,
              subEvent: evtObj
                ? {
                  id: evtObj.id,
                  title: evtObj.title,
                  startTime: evtObj.startTime ?? null,
                  locationName: evtObj.locationName ?? null,
                  mealOptions: evtObj.mealOptions,
                }
                : null,
              memberRsvps: Array.isArray(r.memberRsvps)
                ? r.memberRsvps.map((mr: any) => ({
                  householdMemberId: mr.householdMemberId,
                  status: mr.status,
                  mealOptionId: mr.mealOptionId ?? null,
                }))
                : [],
            };
          }),
        };
      }

      if (typeof tx.invitationCode?.update === 'function') {
        const hasProjectedInviteFields =
          'used' in invite ||
          'usedAt' in invite ||
          'plusOneFirstName' in invite ||
          'plusOneLastName' in invite ||
          'dietaryNotes' in invite ||
          'extraFields' in invite;
        const existingInvite =
          hydrated && hydrated.id === invite.id
            ? {
              used: hydrated.used,
              usedAt: hydrated.usedAt,
              plusOneFirstName: hydrated.plusOneFirstName,
              plusOneLastName: hydrated.plusOneLastName,
              dietaryNotes: hydrated.dietaryNotes,
              extraFields: hydrated.extraFields,
            }
            : hasProjectedInviteFields
              ? {
                used: invite.used,
                usedAt: invite.usedAt,
                plusOneFirstName: invite.plusOneFirstName,
                plusOneLastName: invite.plusOneLastName,
                dietaryNotes: invite.dietaryNotes,
                extraFields: invite.extraFields,
              }
              : typeof tx.invitationCode?.findUnique === 'function'
                ? await tx.invitationCode.findUnique({
                  where: { id: invite.id },
                  select: {
                    used: true,
                    usedAt: true,
                    plusOneFirstName: true,
                    plusOneLastName: true,
                    dietaryNotes: true,
                    extraFields: true,
                  },
                })
                : null;

        const hasAttending = effectiveRsvps.some((r) => r.status === 'attending');
        const hasDeclined = effectiveRsvps.some((r) => r.status === 'declined');
        const attendanceStatus: 'attending' | 'declined' | 'pending' = hasAttending
          ? 'attending'
          : hasDeclined
            ? 'declined'
            : 'pending';
        const hasResponded = hasAttending || hasDeclined;

        const nextUsed = hasResponded ? true : Boolean(existingInvite?.used);
        const nextUsedAt = hasResponded
          ? (existingInvite?.usedAt ?? now)
          : (existingInvite?.usedAt ?? null);

        const maxAttendingPlusOnes = effectiveRsvps.reduce(
          (max, r) => (r.status === 'attending' ? Math.max(max, r.plusOneCount ?? 0) : max),
          0
        );

        const collectedPlusOneNames: string[] = [];
        for (const r of effectiveRsvps) {
          if (r.status !== 'attending' || (r.plusOneCount ?? 0) <= 0) continue;
          const names = normalizePlusOneNames(r.plusOneNames).slice(0, r.plusOneCount);
          for (const name of names) {
            if (name && !isPlaceholderPlusOneName(name) && !collectedPlusOneNames.includes(name)) {
              collectedPlusOneNames.push(name);
            }
          }
        }

        const existingCombinedName = [
          existingInvite?.plusOneFirstName,
          existingInvite?.plusOneLastName,
        ]
          .filter(Boolean)
          .join(' ')
          .trim();
        const hasPlaceholderExistingName =
          Boolean(existingCombinedName) && isPlaceholderPlusOneName(existingCombinedName);

        let nextFirstName: string | null = hasPlaceholderExistingName
          ? null
          : (existingInvite?.plusOneFirstName ?? null);
        let nextLastName: string | null = hasPlaceholderExistingName
          ? null
          : (existingInvite?.plusOneLastName ?? null);
        let syncedPlusOneNames: string[] = collectedPlusOneNames;

        const namedRosterCompanions = householdMembers.filter(
          (m) => m.role !== 'PRIMARY' && !isPlaceholderPlusOneName(m.fullName)
        );

        if (maxAttendingPlusOnes === 0) {
          if (hasRelationalSubmission && namedRosterCompanions.length > 0) {
            nextFirstName = namedRosterCompanions[0].firstName ?? nextFirstName;
            nextLastName = namedRosterCompanions[0].lastName ?? nextLastName;
            syncedPlusOneNames = namedRosterCompanions.map((c) => c.fullName);
          } else {
            nextFirstName = null;
            nextLastName = null;
            syncedPlusOneNames = [];
          }
        } else if (collectedPlusOneNames.length > 0) {
          const split = splitFullName(collectedPlusOneNames[0]);
          nextFirstName = split.firstName;
          nextLastName = split.lastName;
        } else if (normalizedSubmissions.some((s) => s.hadExplicitPlusOneNames)) {
          nextFirstName = null;
          nextLastName = null;
          syncedPlusOneNames = [];
        } else {
          const fallbackExistingName = [nextFirstName, nextLastName]
            .filter(Boolean)
            .join(' ')
            .trim();
          if (fallbackExistingName && !isPlaceholderPlusOneName(fallbackExistingName)) {
            syncedPlusOneNames = [fallbackExistingName];
          }
        }

        const activeNotesList: string[] = [];
        const seenNotesLower = new Set<string>();
        const noteCandidates = effectiveRsvps.filter((r) => r.status !== 'declined');
        const notesSource = noteCandidates.length > 0 ? noteCandidates : effectiveRsvps;
        for (const r of notesSource) {
          const note = typeof r.dietaryNotes === 'string' ? r.dietaryNotes.trim() : '';
          if (note && !seenNotesLower.has(note.toLowerCase())) {
            seenNotesLower.add(note.toLowerCase());
            activeNotesList.push(note);
          }
        }
        const intentionallyClearedNotes = normalizedSubmissions.some((item) => {
          if (item.status === 'declined') return false;
          if (item.dietaryNotes.trim().length > 0) return false;
          if (item.clearDietaryNotes) return true;
          const prev = priorByEvent.get(item.subEventId);
          return Boolean(prev && typeof prev.dietaryNotes === 'string' && prev.dietaryNotes.trim().length > 0);
        });

        const existingInviteNotes =
          typeof existingInvite?.dietaryNotes === 'string' && existingInvite.dietaryNotes.trim().length > 0
            ? existingInvite.dietaryNotes.trim()
            : null;

        const nextDietaryNotes =
          activeNotesList.length > 0
            ? activeNotesList.join('; ')
            : intentionallyClearedNotes
              ? null
              : existingInviteNotes;

        const dietaryTagSet = new Set<string>();
        const structuredMeals: Array<{
          subEventId: string;
          subEventTitle: string;
          selections: Array<{
            attendee: string;
            optionId: string;
            label: string;
            dietaryTags: string[];
          }>;
        }> = [];
        const structuredAnswers: Array<{
          subEventId: string;
          subEventTitle: string;
          answers: Array<{
            questionId: string;
            prompt: string;
            answer: string;
          }>;
        }> = [];
        const eventRsvps: Array<{
          subEventId: string;
          subEventTitle: string;
          status: 'attending' | 'declined' | 'pending';
          plusOneCount: number;
        }> = [];

        for (const r of effectiveRsvps) {
          const evtObj = r.subEvent ?? subEventMap.get(r.subEventId);
          const evtTitle = evtObj?.title || 'Event';
          eventRsvps.push({
            subEventId: r.subEventId,
            subEventTitle: evtTitle,
            status: r.status,
            plusOneCount: r.plusOneCount ?? 0,
          });
          if (r.status !== 'attending') continue;
          const evtMealOpts = normalizeMealOptions(evtObj?.mealOptions);
          const evtQuestions = normalizeCustomQuestions(evtObj?.customQuestions);
          const rMeals = normalizeMealSelections(r.mealSelections);
          const rNames = normalizePlusOneNames(r.plusOneNames);
          const rAnswers = normalizeCustomAnswers(r.customAnswers);

          const rMemberRsvps = Array.isArray(r.memberRsvps)
            ? [...r.memberRsvps].sort((a, b) => {
              const aOrder =
                memberById.get(a.householdMemberId)?.displayOrder ?? Number.MAX_SAFE_INTEGER;
              const bOrder =
                memberById.get(b.householdMemberId)?.displayOrder ?? Number.MAX_SAFE_INTEGER;
              if (aOrder !== bOrder) return aOrder - bOrder;
              return String(a.householdMemberId ?? '').localeCompare(
                String(b.householdMemberId ?? '')
              );
            })
            : null;

          if (evtMealOpts.length > 0 && rMemberRsvps && rMemberRsvps.length > 0) {
            const optMap = new Map(evtMealOpts.map((o) => [o.id, o]));
            const resolvedSelections: Array<{
              attendee: string;
              optionId: string;
              label: string;
              dietaryTags: string[];
            }> = [];

            for (const mr of rMemberRsvps) {
              if (mr.status !== 'attending' || !mr.mealOptionId) continue;
              const opt = optMap.get(mr.mealOptionId);
              const label = opt?.label || mr.mealOptionId;
              const tags = opt?.dietaryTags ?? [];
              tags.forEach((tag) => dietaryTagSet.add(tag));
              const attendee =
                memberById.get(mr.householdMemberId)?.fullName || invite.guestName || 'Guest';
              resolvedSelections.push({
                attendee,
                optionId: mr.mealOptionId,
                label,
                dietaryTags: tags,
              });
            }

            if (resolvedSelections.length > 0) {
              structuredMeals.push({
                subEventId: r.subEventId,
                subEventTitle: evtTitle,
                selections: resolvedSelections,
              });
            }
          } else if (evtMealOpts.length > 0 && rMeals.some(Boolean)) {
            const optMap = new Map(evtMealOpts.map((o) => [o.id, o]));
            const resolvedSelections: Array<{
              attendee: string;
              optionId: string;
              label: string;
              dietaryTags: string[];
            }> = [];

            rMeals.forEach((optId, idx) => {
              if (!optId) return;
              const opt = optMap.get(optId);
              const label = opt?.label || optId;
              const tags = opt?.dietaryTags ?? [];
              tags.forEach((tag) => dietaryTagSet.add(tag));
              const attendee =
                idx === 0
                  ? invite.guestName || 'Primary Guest'
                  : rNames[idx - 1] || syncedPlusOneNames[idx - 1] || `Plus-One #${idx}`;
              resolvedSelections.push({
                attendee,
                optionId: optId,
                label,
                dietaryTags: tags,
              });
            });

            if (resolvedSelections.length > 0) {
              structuredMeals.push({
                subEventId: r.subEventId,
                subEventTitle: evtTitle,
                selections: resolvedSelections,
              });
            }
          }

          if (evtQuestions.length > 0 && Object.keys(rAnswers).length > 0) {
            const qMap = new Map(evtQuestions.map((q) => [q.id, q]));
            const resolvedAnswers: Array<{
              questionId: string;
              prompt: string;
              answer: string;
            }> = [];

            for (const [qId, ans] of Object.entries(rAnswers)) {
              if (!ans) continue;
              const q = qMap.get(qId);
              resolvedAnswers.push({
                questionId: qId,
                prompt: q?.prompt || qId,
                answer: ans,
              });
            }

            if (resolvedAnswers.length > 0) {
              structuredAnswers.push({
                subEventId: r.subEventId,
                subEventTitle: evtTitle,
                answers: resolvedAnswers,
              });
            }
          }
        }

        const mealSummary = structuredMeals
          .map((entry) => {
            const inner = entry.selections
              .map((sel) =>
                sel.dietaryTags.length > 0
                  ? `${sel.attendee}: ${sel.label} (${sel.dietaryTags.join(', ')})`
                  : `${sel.attendee}: ${sel.label}`
              )
              .join('; ');
            return structuredMeals.length > 1 ? `${entry.subEventTitle} — ${inner}` : inner;
          })
          .join(' | ');

        const customAnswersSummary = structuredAnswers
          .map((entry) => {
            const inner = entry.answers
              .map((ans) => `${ans.prompt}: ${ans.answer}`)
              .join('; ');
            return structuredAnswers.length > 1 ? `${entry.subEventTitle} — ${inner}` : inner;
          })
          .join(' | ');

        const existingExtra = parseExtraFields(existingInvite?.extraFields);
        const cleanedExtra = { ...existingExtra };
        if (
          cleanedExtra.rsvpDraft &&
          typeof cleanedExtra.rsvpDraft === 'object' &&
          !Array.isArray(cleanedExtra.rsvpDraft)
        ) {
          const draftCopy = { ...(cleanedExtra.rsvpDraft as Record<string, unknown>) };
          if (
            draftCopy.events &&
            typeof draftCopy.events === 'object' &&
            !Array.isArray(draftCopy.events)
          ) {
            const eventsCopy = { ...(draftCopy.events as Record<string, unknown>) };
            for (const submittedSubEventId of deduplicatedBySubEvent.keys()) {
              delete eventsCopy[submittedSubEventId];
            }
            if (Object.keys(eventsCopy).length > 0) {
              draftCopy.events = eventsCopy;
            } else {
              delete draftCopy.events;
            }
          }
          if (options?.partyMembers && options.partyMembers.length > 0) {
            delete draftCopy.partyMembers;
          }
          const remainingKeys = Object.keys(draftCopy).filter((k) => k !== 'updatedAt');
          if (remainingKeys.length > 0) {
            draftCopy.updatedAt = now.toISOString();
            cleanedExtra.rsvpDraft = draftCopy;
          } else {
            delete cleanedExtra.rsvpDraft;
          }
        }

        if (primaryPhoneUpdated && primaryMember) {
          if (primaryMember.phone) {
            cleanedExtra.phone = primaryMember.phone;
          } else {
            delete cleanedExtra.phone;
          }
        }

        const nextExtraFields = {
          ...cleanedExtra,
          attendanceStatus,
          plusOneCount: maxAttendingPlusOnes,
          plusOneNames: syncedPlusOneNames,
          dietaryTags: Array.from(dietaryTagSet),
          mealSelections: structuredMeals,
          mealSummary,
          customAnswers: structuredAnswers,
          customAnswersSummary,
          eventRsvps,
        };

        const nextGuestName =
          options?.partyMembers && primaryMember?.fullName
            ? primaryMember.fullName
            : invite.guestName;
        const nextSearchNameKeys = computeGuestSearchNameKeys({
          guestName: nextGuestName,
          plusOneFirstName: nextFirstName,
          plusOneLastName: nextLastName,
          members: householdMembers,
        });

        await tx.invitationCode.update({
          where: { id: invite.id },
          data: {
            ...(options?.partyMembers && primaryMember?.fullName
              ? { guestName: primaryMember.fullName }
              : {}),
            ...(primaryEmailUpdated && primaryMember
              ? { email: primaryMember.email ?? null }
              : {}),
            used: nextUsed,
            usedAt: nextUsedAt,
            plusOneFirstName: nextFirstName,
            plusOneLastName: nextLastName,
            searchNameKeys: nextSearchNameKeys,
            dietaryNotes: nextDietaryNotes,
            extraFields: nextExtraFields,
          },
        });

        syncedHydrationPatch = {
          ...(primaryNameUpdated && primaryMember?.fullName
            ? { guestName: primaryMember.fullName }
            : {}),
          ...(primaryEmailUpdated && primaryMember
            ? { email: primaryMember.email ?? null }
            : {}),
          used: nextUsed,
          usedAt: nextUsedAt,
          plusOneFirstName: nextFirstName,
          plusOneLastName: nextLastName,
          dietaryNotes: nextDietaryNotes,
          extraFields: nextExtraFields,
          savedPlusOneNames: syncedPlusOneNames,
          ...(claimedMemberNames.size > 0 || pendingPartyMemberDbUpdates.length > 0
            ? {
              members: householdMembers.map((m) => ({
                id: m.id,
                invitationCodeId: m.invitationCodeId ?? invite.id,
                fullName: m.fullName,
                firstName: m.firstName ?? null,
                lastName: m.lastName ?? null,
                role: m.role,
                email: m.email ?? null,
                phone: m.phone ?? null,
                dietaryNotes: m.dietaryNotes ?? null,
                tags: Array.isArray(m.tags) ? m.tags : [],
                displayOrder: m.displayOrder,
                seatNumber: m.seatNumber ?? null,
              })),
            }
            : {}),
        };
      }

      return upserted;
    });

    if (syncedHydrationPatch && this.client === prisma) {
      updateHydratedGuestInvitation(code, syncedHydrationPatch);
    }

    if (receiptSnapshot && typeof options?.onReceiptSnapshot === 'function') {
      options.onReceiptSnapshot(receiptSnapshot);
    }

    return results;
  }

  /**
   * Updates assigned private sub-events for a given invitation code.
   */
  async updateInvitationSubEventAccess(invitationCodeId: string, allowedSubEventIds: string[]) {
    // Verify invitation code exists
    const invite = await this.client.invitationCode.findUnique({
      where: { id: invitationCodeId },
    });
    if (!invite) {
      throw new ApiError(404, 'Invitation code not found.');
    }

    // Delete existing access records and insert new ones
    await this.client.$transaction(async (tx: any) => {
      await tx.subEventAccess.deleteMany({
        where: { invitationCodeId },
      });

      if (allowedSubEventIds.length > 0) {
        await tx.subEventAccess.createMany({
          data: allowedSubEventIds.map((subEventId) => ({
            subEventId,
            invitationCodeId,
          })),
        });
      }
    });

    return { success: true, invitationCodeId, allowedSubEventIds };
  }

  /**
   * Executes batch update for sub-event access based on target selectors and specified action.
   */
  async batchUpdateSubEventAccess(dto: BatchUpdateSubEventAccessDTO) {
    const conditions: any[] = [];

    if (dto.invitationCodeIds && dto.invitationCodeIds.length > 0) {
      conditions.push({ id: { in: dto.invitationCodeIds } });
    }

    if (dto.partyTags && dto.partyTags.length > 0) {
      conditions.push({ partyTags: { hasSome: dto.partyTags } });
    }

    if (dto.partyGroups && dto.partyGroups.length > 0) {
      conditions.push({ partyGroup: { in: dto.partyGroups } });
    }

    if (dto.householdName) {
      let names: string[] = [];
      if (Array.isArray(dto.householdName)) {
        names = dto.householdName.filter((n) => typeof n === 'string' && n.trim().length > 0);
      } else if (typeof dto.householdName === 'string' && dto.householdName.trim()) {
        names = [dto.householdName.trim()];
      }
      if (names.length > 0) {
        conditions.push({ householdName: { in: names } });
      }
    }

    if (dto.search && typeof dto.search === 'string' && dto.search.trim()) {
      const q = dto.search.trim();
      conditions.push({
        OR: [
          { guestName: { contains: q, mode: 'insensitive' } },
          { code: { contains: q, mode: 'insensitive' } },
          { householdName: { contains: q, mode: 'insensitive' } },
        ],
      });
    }

    let targetCodes: { id: string }[] = [];
    if (conditions.length > 0) {
      targetCodes = await this.client.invitationCode.findMany({
        where: { AND: conditions },
        select: { id: true },
      });
    } else if (!dto.invitationCodeIds) {
      targetCodes = await this.client.invitationCode.findMany({
        select: { id: true },
      });
    }

    const targetIds = Array.from(new Set(targetCodes.map((c: any) => c.id)));

    if (targetIds.length === 0 || dto.subEventIds.length === 0) {
      if (dto.dryRun) {
        return {
          success: true,
          dryRun: true,
          count: 0,
          updatedCount: 0,
          targetCodeCount: 0,
          submittedRsvpCount: 0,
          subEventIds: dto.subEventIds,
          action: dto.action,
        };
      }
      return {
        success: true,
        count: 0,
        updatedCount: 0,
        targetCodeCount: 0,
        subEventIds: dto.subEventIds,
        action: dto.action,
      };
    }

    const { subEventIds, action } = dto;

    if (dto.dryRun) {
      let submittedRsvpCount = 0;
      if (typeof this.client.$queryRaw === 'function') {
        const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
        const query =
          action === 'set'
            ? (() => {
              const subEventTable = Prisma.raw(qualifyPostgresTable('SubEvent'));
              return Prisma.sql`
                  SELECT COUNT(DISTINCT sr."invitationCodeId")::integer AS "submittedRsvpCount"
                  FROM ${subEventRsvpTable} sr
                  INNER JOIN ${subEventTable} se ON se."id" = sr."subEventId"
                  WHERE sr."invitationCodeId" = ANY(${targetIds}::text[])
                    AND sr."status" IN ('attending', 'declined')
                    AND se."isPrivate" = true
                    AND NOT (sr."subEventId" = ANY(${subEventIds}::text[]))
                `;
            })()
            : Prisma.sql`
                SELECT COUNT(DISTINCT sr."invitationCodeId")::integer AS "submittedRsvpCount"
                FROM ${subEventRsvpTable} sr
                WHERE sr."invitationCodeId" = ANY(${targetIds}::text[])
                  AND sr."status" IN ('attending', 'declined')
                  AND sr."subEventId" = ANY(${subEventIds}::text[])
              `;
        const rows = (await this.client.$queryRaw(query)) as Array<{
          submittedRsvpCount?: number | bigint | string | null;
        }>;
        submittedRsvpCount = Number(rows?.[0]?.submittedRsvpCount ?? 0);
      } else {
        const submittedRsvps = await this.client.subEventRsvp.findMany({
          where:
            action === 'set'
              ? {
                invitationCodeId: { in: targetIds },
                subEventId: { notIn: subEventIds },
                subEvent: { isPrivate: true },
                status: { in: ['attending', 'declined'] },
              }
              : {
                invitationCodeId: { in: targetIds },
                subEventId: { in: subEventIds },
                status: { in: ['attending', 'declined'] },
              },
          select: { invitationCodeId: true },
          distinct: ['invitationCodeId'],
        });
        const distinctGuestIds = new Set(
          submittedRsvps.map((r: { invitationCodeId: string }) => r.invitationCodeId)
        );
        submittedRsvpCount = distinctGuestIds.size;
      }
      return {
        success: true,
        dryRun: true,
        count: 0,
        updatedCount: 0,
        targetCodeCount: targetIds.length,
        submittedRsvpCount,
        subEventIds,
        action,
      };
    }

    const uniqueSubEventIds = Array.from(new Set(subEventIds));

    const result = await this.client.$transaction(async (tx: any) => {
      let count = 0;

      if (action === 'grant') {
        const pairs = uniqueSubEventIds.flatMap((subEventId) =>
          targetIds.map((invitationCodeId) => ({ subEventId, invitationCodeId }))
        );
        count = await createSubEventAccessInChunks(tx, pairs);
      } else if (action === 'revoke') {
        const res = await tx.subEventAccess.deleteMany({
          where: {
            invitationCodeId: { in: targetIds },
            subEventId: { in: subEventIds },
          },
        });
        count = res.count;
      } else if (action === 'set') {
        await tx.subEventAccess.deleteMany({
          where: {
            invitationCodeId: { in: targetIds },
            subEventId: { notIn: subEventIds },
          },
        });
        const pairs = uniqueSubEventIds.flatMap((subEventId) =>
          targetIds.map((invitationCodeId) => ({ subEventId, invitationCodeId }))
        );
        count = await createSubEventAccessInChunks(tx, pairs);
      }

      return { count };
    });

    return {
      success: true,
      count: result.count,
      updatedCount: result.count,
      targetCodeCount: targetIds.length,
      subEventIds,
      action,
    };
  }

  /**
   * Retrieves the access matrix mapping between sub-events and invitation codes.
   */
  async getAccessMatrix(
    params?: Omit<AccessMatrixQueryParams, 'includeFilterOptions' | 'includeSubEventMetadata'> & {
      includeFilterOptions?: true;
      includeSubEventMetadata?: true;
    }
  ): Promise<AccessMatrixFullResult>;
  async getAccessMatrix(params: AccessMatrixQueryParams): Promise<AccessMatrixResult>;
  async getAccessMatrix(params?: AccessMatrixQueryParams): Promise<AccessMatrixResult> {
    const page = Math.max(1, params?.page ?? 1);
    const rawLimit = params?.limit ?? 25;
    const limit = Math.min(100, Math.max(1, rawLimit));
    const skip = (page - 1) * limit;
    const includeAllAllowedIds = params?.includeAllAllowedIds ?? true;
    const includeFilterOptions = params?.includeFilterOptions ?? true;
    const includeSubEventMetadata = params?.includeSubEventMetadata ?? true;
    const requestedInvitationCodeIds = Array.isArray(params?.invitationCodeIds)
      ? Array.from(
        new Set(
          params.invitationCodeIds
            .map((id) => (typeof id === 'string' ? id.trim() : ''))
            .filter(Boolean)
        )
      ).slice(0, 100)
      : undefined;
    const hasRequestedInvitationCodeIds =
      Array.isArray(requestedInvitationCodeIds) && requestedInvitationCodeIds.length > 0;

    let rawSubEvents: any = [];
    let invitationCodes: any = [];
    let rawPartyGroups: string[] = [];
    let rawHouseholdNames: string[] = [];
    let rawPartyTags: string[] = [];
    let rawRsvpsByInvitationCodeId: Record<string, any[]> = {};
    let rawExtraFieldsByInvitationCodeId: Record<string, unknown> = {};
    const submittedRsvpCountsByEvent: Record<string, number> = {};
    let total = 0;

    if (isStaticExportBuild()) {
      const seed = buildArchetypeSeedData('classic');
      let filteredGuests = [...seed.guests];

      if (hasRequestedInvitationCodeIds) {
        const requestedIdSet = new Set(requestedInvitationCodeIds);
        filteredGuests = filteredGuests.filter((g) => requestedIdSet.has(g.id));
      }
      if (params?.search && params.search.trim()) {
        const q = params.search.trim().toLowerCase();
        filteredGuests = filteredGuests.filter(
          (g) =>
            g.guestName.toLowerCase().includes(q) ||
            g.code.toLowerCase().includes(q) ||
            (g.householdName || '').toLowerCase().includes(q)
        );
      }
      if (params?.partyTag && params.partyTag !== 'all' && params.partyTag.trim()) {
        const targetTag = params.partyTag.trim();
        filteredGuests = filteredGuests.filter((g) => (g.partyTags || []).includes(targetTag));
      }
      if (params?.partyGroup && params.partyGroup !== 'all' && params.partyGroup.trim()) {
        const targetGroup = params.partyGroup.trim();
        filteredGuests = filteredGuests.filter((g) => g.partyGroup === targetGroup);
      }
      if (params?.householdName && params.householdName !== 'all' && params.householdName.trim()) {
        const targetHousehold = params.householdName.trim();
        filteredGuests = filteredGuests.filter((g) => g.householdName === targetHousehold);
      }

      filteredGuests.sort((a, b) => a.guestName.localeCompare(b.guestName));
      total = filteredGuests.length;
      invitationCodes = filteredGuests.slice(skip, skip + limit);
      rawSubEvents = seed.subEvents;
      if (includeFilterOptions) {
        rawPartyGroups = seed.guests.map((g) => g.partyGroup || '');
        rawHouseholdNames = seed.guests.map((g) => g.householdName || '');
        rawPartyTags = seed.guests.flatMap((g) => g.partyTags || []);
      }
      const filteredGuestIdSet = new Set(filteredGuests.map((g) => g.id));
      for (const se of seed.subEvents) {
        const seenSubmittedIds = new Set<string>();
        for (const r of se.rsvps) {
          const existing = rawRsvpsByInvitationCodeId[r.invitationCodeId] ?? [];
          existing.push(r);
          rawRsvpsByInvitationCodeId[r.invitationCodeId] = existing;
          if (
            filteredGuestIdSet.has(r.invitationCodeId) &&
            (r.status === 'attending' || r.status === 'declined') &&
            !seenSubmittedIds.has(r.invitationCodeId)
          ) {
            seenSubmittedIds.add(r.invitationCodeId);
          }
        }
        if (seenSubmittedIds.size > 0) {
          submittedRsvpCountsByEvent[se.id] = seenSubmittedIds.size;
        }
      }
    } else if (typeof this.client.$queryRaw === 'function') {
      const where: Record<string, unknown> = {};
      const filteredSqlConditions: Prisma.Sql[] = [];

      if (hasRequestedInvitationCodeIds) {
        where.id = { in: requestedInvitationCodeIds };
        filteredSqlConditions.push(Prisma.sql`ic."id" = ANY(${requestedInvitationCodeIds}::text[])`);
      }

      if (params?.search && params.search.trim()) {
        const q = params.search.trim();
        where.OR = [
          { guestName: { contains: q, mode: 'insensitive' } },
          { code: { contains: q, mode: 'insensitive' } },
          { householdName: { contains: q, mode: 'insensitive' } },
        ];
        filteredSqlConditions.push(Prisma.sql`(
          POSITION(LOWER(${q}) IN LOWER(COALESCE(ic."guestName", ''))) > 0
          OR POSITION(LOWER(${q}) IN LOWER(COALESCE(ic."code", ''))) > 0
          OR POSITION(LOWER(${q}) IN LOWER(COALESCE(ic."householdName", ''))) > 0
        )`);
      }

      if (params?.partyTag && params.partyTag !== 'all' && params.partyTag.trim()) {
        const targetTag = params.partyTag.trim();
        where.partyTags = { has: targetTag };
        filteredSqlConditions.push(Prisma.sql`${targetTag} = ANY(ic."partyTags")`);
      }

      if (params?.partyGroup && params.partyGroup !== 'all' && params.partyGroup.trim()) {
        const targetGroup = params.partyGroup.trim();
        where.partyGroup = targetGroup;
        filteredSqlConditions.push(Prisma.sql`ic."partyGroup" = ${targetGroup}`);
      }

      if (params?.householdName && params.householdName !== 'all' && params.householdName.trim()) {
        const targetHousehold = params.householdName.trim();
        where.householdName = targetHousehold;
        filteredSqlConditions.push(Prisma.sql`ic."householdName" = ${targetHousehold}`);
      }

      const filteredSubmittedWhereClause =
        filteredSqlConditions.length > 0
          ? Prisma.sql`AND ${Prisma.join(filteredSqlConditions, ' AND ')}`
          : Prisma.empty;

      const countPromise: Promise<number> = this.client.invitationCode.count
        ? this.client.invitationCode.count({ where })
        : this.client.invitationCode.findMany({ where }).then((rows: unknown[]) => rows.length);

      const [resolvedTotal, resolvedCodes] = await Promise.all([
        countPromise,
        this.client.invitationCode.findMany({
          where,
          skip,
          take: limit,
          select: {
            id: true,
            code: true,
            guestName: true,
            householdName: true,
            partyGroup: true,
            partyTags: true,
            used: true,
            plusOneFirstName: true,
            plusOneLastName: true,
            dietaryNotes: true,
          },
          orderBy: {
            guestName: 'asc',
          },
        }),
      ]);

      total = Number(resolvedTotal ?? 0);
      invitationCodes = resolvedCodes || [];
      const pageInvitationCodeIds: string[] = (invitationCodes as Array<{ id?: unknown }>)
        .map((c) => c?.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0);
      const scopedGrantCodeIds = hasRequestedInvitationCodeIds
        ? requestedInvitationCodeIds
        : pageInvitationCodeIds;

      const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));
      const subEventAccessTable = Prisma.raw(qualifyPostgresTable('SubEventAccess'));
      const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
      const subEventTable = Prisma.raw(qualifyPostgresTable('SubEvent'));

      const filterOptionsCtes = includeFilterOptions
        ? Prisma.sql`
        code_filters AS MATERIALIZED (
          SELECT "partyGroup", "householdName", "partyTags"
          FROM ${invitationCodeTable}
        ),
        distinct_groups AS (
          SELECT DISTINCT "partyGroup" AS val
          FROM code_filters
          WHERE "partyGroup" IS NOT NULL AND "partyGroup" <> ''
        ),
        distinct_households AS (
          SELECT DISTINCT "householdName" AS val
          FROM code_filters
          WHERE "householdName" IS NOT NULL AND "householdName" <> ''
        ),
        distinct_tags AS (
          SELECT DISTINCT btrim(tag) AS val
          FROM code_filters,
          LATERAL unnest("partyTags") AS tag
          WHERE tag IS NOT NULL AND btrim(tag) <> ''
        ),`
        : Prisma.empty;

      const filterOptionsSelectCols = includeFilterOptions
        ? Prisma.sql`
          COALESCE((SELECT ARRAY_AGG(val) FROM distinct_groups), ARRAY[]::text[]) AS "partyGroups",
          COALESCE((SELECT ARRAY_AGG(val) FROM distinct_households), ARRAY[]::text[]) AS "householdNames",
          COALESCE((SELECT ARRAY_AGG(val) FROM distinct_tags), ARRAY[]::text[]) AS "partyTags",`
        : Prisma.empty;

      const subEventGrantsCte = includeAllAllowedIds
        ? Prisma.sql`
        sub_event_grants AS (
          SELECT
            sa."subEventId",
            ARRAY_AGG(sa."invitationCodeId" ORDER BY sa."id" ASC) AS "allowedInvitationCodeIds"
          FROM ${subEventAccessTable} sa
          GROUP BY sa."subEventId"
        )`
        : scopedGrantCodeIds.length > 0
          ? Prisma.sql`
        sub_event_grants AS (
          SELECT
            sa."subEventId",
            ARRAY_AGG(sa."invitationCodeId" ORDER BY sa."id" ASC) AS "allowedInvitationCodeIds"
          FROM ${subEventAccessTable} sa
          WHERE sa."invitationCodeId" = ANY(${scopedGrantCodeIds}::text[])
          GROUP BY sa."subEventId"
        )`
          : Prisma.sql`
        sub_event_grants AS (
          SELECT
            NULL::text AS "subEventId",
            ARRAY[]::text[] AS "allowedInvitationCodeIds"
          WHERE FALSE
        )`;

      const subEventRsvpsCte =
        pageInvitationCodeIds.length > 0
          ? Prisma.sql`,
        sub_event_rsvps AS (
          SELECT
            sr."invitationCodeId",
            json_agg(
              json_build_object(
                'subEventId', sr."subEventId",
                'status', sr."status",
                'plusOneCount', sr."plusOneCount",
                'plusOneNames', sr."plusOneNames",
                'mealSelections', sr."mealSelections",
                'customAnswers', sr."customAnswers",
                'dietaryNotes', sr."dietaryNotes"
              )
              ORDER BY sr."createdAt" ASC, sr."id" ASC
            ) AS "rsvps"
          FROM ${subEventRsvpTable} sr
          WHERE sr."invitationCodeId" = ANY(${pageInvitationCodeIds}::text[])
          GROUP BY sr."invitationCodeId"
        )`
          : Prisma.empty;

      const pageExtraFieldsCte =
        pageInvitationCodeIds.length > 0
          ? Prisma.sql`,
        page_extra_fields AS (
          SELECT
            ic."id",
            jsonb_strip_nulls(
              jsonb_build_object(
                'plusOneNames', CASE WHEN jsonb_typeof(ic."extraFields") = 'object' THEN ic."extraFields"->'plusOneNames' ELSE NULL END,
                'eventRsvps', CASE WHEN jsonb_typeof(ic."extraFields") = 'object' THEN ic."extraFields"->'eventRsvps' ELSE NULL END,
                'mealSelections', CASE WHEN jsonb_typeof(ic."extraFields") = 'object' THEN ic."extraFields"->'mealSelections' ELSE NULL END,
                'customAnswers', CASE WHEN jsonb_typeof(ic."extraFields") = 'object' THEN ic."extraFields"->'customAnswers' ELSE NULL END
              )
            ) AS "extraFields"
          FROM ${invitationCodeTable} ic
          WHERE ic."id" = ANY(${pageInvitationCodeIds}::text[])
            AND ic."extraFields" IS NOT NULL
        )`
          : Prisma.empty;

      const rsvpsSelectExpr =
        pageInvitationCodeIds.length > 0
          ? Prisma.sql`COALESCE(
            (
              SELECT json_object_agg(ser."invitationCodeId", ser."rsvps")
              FROM sub_event_rsvps ser
            ),
            '{}'::json
          )`
          : Prisma.sql`'{}'::json`;

      const extraFieldsSelectExpr =
        pageInvitationCodeIds.length > 0
          ? Prisma.sql`COALESCE(
            (
              SELECT json_object_agg(pef."id", pef."extraFields")
              FROM page_extra_fields pef
              WHERE pef."extraFields" <> '{}'::jsonb
            ),
            '{}'::json
          )`
          : Prisma.sql`'{}'::json`;

      const subEventJsonObjectExpr = includeSubEventMetadata
        ? Prisma.sql`json_build_object(
                  'id', s."id",
                  'title', s."title",
                  'description', s."description",
                  'startTime', CASE
                    WHEN s."startTime" IS NULL THEN NULL
                    ELSE to_char(s."startTime", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                  END,
                  'endTime', CASE
                    WHEN s."endTime" IS NULL THEN NULL
                    ELSE to_char(s."endTime", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
                  END,
                  'locationName', s."locationName",
                  'location', s."location",
                  'category', s."category",
                  'attireRules', s."attireRules",
                  'isPrivate', s."isPrivate",
                  'mealOptions', s."mealOptions",
                  'customQuestions', s."customQuestions",
                  'allowedInvitationCodeIds', COALESCE(seg."allowedInvitationCodeIds", ARRAY[]::text[])
                )`
        : Prisma.sql`json_build_object(
                  'id', s."id",
                  'mealOptions', s."mealOptions",
                  'customQuestions', s."customQuestions",
                  'allowedInvitationCodeIds', COALESCE(seg."allowedInvitationCodeIds", ARRAY[]::text[])
                )`;

      const metadataRows = await this.client.$queryRaw(Prisma.sql`
        WITH ${filterOptionsCtes}
        ${subEventGrantsCte},
        filtered_submitted_rsvps AS (
          SELECT
            sr."subEventId",
            COUNT(DISTINCT sr."invitationCodeId")::integer AS "submittedCount"
          FROM ${subEventRsvpTable} sr
          INNER JOIN ${invitationCodeTable} ic ON ic."id" = sr."invitationCodeId"
          WHERE sr."status" IN ('attending', 'declined')
            ${filteredSubmittedWhereClause}
          GROUP BY sr."subEventId"
        )
        ${subEventRsvpsCte}
        ${pageExtraFieldsCte}
        SELECT
          COALESCE(
            (
              SELECT json_agg(
                ${subEventJsonObjectExpr}
                ORDER BY s."startTime" ASC, s."id" ASC
              )
              FROM ${subEventTable} s
              LEFT JOIN sub_event_grants seg ON seg."subEventId" = s."id"
            ),
            '[]'::json
          ) AS "subEvents",
          ${filterOptionsSelectCols}
          ${rsvpsSelectExpr} AS "rsvpsByInvitationCodeId",
          ${extraFieldsSelectExpr} AS "extraFieldsByInvitationCodeId",
          COALESCE(
            (
              SELECT json_object_agg(fsr."subEventId", fsr."submittedCount")
              FROM filtered_submitted_rsvps fsr
            ),
            '{}'::json
          ) AS "submittedRsvpCountsByEvent"
      `);

      const metaRow = Array.isArray(metadataRows) && metadataRows.length > 0 ? metadataRows[0] : null;
      if (metaRow) {
        if (Array.isArray(metaRow.subEvents)) {
          rawSubEvents = metaRow.subEvents;
        } else if (typeof metaRow.subEvents === 'string') {
          try {
            const parsed = JSON.parse(metaRow.subEvents);
            if (Array.isArray(parsed)) rawSubEvents = parsed;
          } catch {
            rawSubEvents = [];
          }
        }
        if (includeFilterOptions) {
          rawPartyGroups = Array.isArray(metaRow.partyGroups) ? metaRow.partyGroups : [];
          rawHouseholdNames = Array.isArray(metaRow.householdNames) ? metaRow.householdNames : [];
          rawPartyTags = Array.isArray(metaRow.partyTags) ? metaRow.partyTags : [];
        }
        if (
          metaRow.rsvpsByInvitationCodeId &&
          typeof metaRow.rsvpsByInvitationCodeId === 'object' &&
          !Array.isArray(metaRow.rsvpsByInvitationCodeId)
        ) {
          rawRsvpsByInvitationCodeId = metaRow.rsvpsByInvitationCodeId as Record<string, any[]>;
        } else if (typeof metaRow.rsvpsByInvitationCodeId === 'string') {
          try {
            const parsed = JSON.parse(metaRow.rsvpsByInvitationCodeId);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              rawRsvpsByInvitationCodeId = parsed as Record<string, any[]>;
            }
          } catch {
            rawRsvpsByInvitationCodeId = {};
          }
        }
        if (
          metaRow.extraFieldsByInvitationCodeId &&
          typeof metaRow.extraFieldsByInvitationCodeId === 'object' &&
          !Array.isArray(metaRow.extraFieldsByInvitationCodeId)
        ) {
          rawExtraFieldsByInvitationCodeId = metaRow.extraFieldsByInvitationCodeId as Record<
            string,
            unknown
          >;
        } else if (typeof metaRow.extraFieldsByInvitationCodeId === 'string') {
          try {
            const parsed = JSON.parse(metaRow.extraFieldsByInvitationCodeId);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              rawExtraFieldsByInvitationCodeId = parsed as Record<string, unknown>;
            }
          } catch {
            rawExtraFieldsByInvitationCodeId = {};
          }
        }
        const rawSubmittedCounts =
          typeof metaRow.submittedRsvpCountsByEvent === 'string'
            ? (() => {
              try {
                return JSON.parse(metaRow.submittedRsvpCountsByEvent);
              } catch {
                return {};
              }
            })()
            : metaRow.submittedRsvpCountsByEvent;
        if (rawSubmittedCounts && typeof rawSubmittedCounts === 'object' && !Array.isArray(rawSubmittedCounts)) {
          for (const [evtId, countVal] of Object.entries(rawSubmittedCounts as Record<string, unknown>)) {
            const parsedCount = Number(countVal);
            if (evtId && Number.isFinite(parsedCount) && parsedCount > 0) {
              submittedRsvpCountsByEvent[evtId] = parsedCount;
            }
          }
        }
      }
    } else {
      const where: Record<string, unknown> = {};

      if (hasRequestedInvitationCodeIds) {
        where.id = { in: requestedInvitationCodeIds };
      }

      if (params?.search && params.search.trim()) {
        const q = params.search.trim();
        where.OR = [
          { guestName: { contains: q, mode: 'insensitive' } },
          { code: { contains: q, mode: 'insensitive' } },
          { householdName: { contains: q, mode: 'insensitive' } },
        ];
      }

      if (params?.partyTag && params.partyTag !== 'all' && params.partyTag.trim()) {
        where.partyTags = { has: params.partyTag.trim() };
      }

      if (params?.partyGroup && params.partyGroup !== 'all' && params.partyGroup.trim()) {
        where.partyGroup = params.partyGroup.trim();
      }

      if (params?.householdName && params.householdName !== 'all' && params.householdName.trim()) {
        where.householdName = params.householdName.trim();
      }

      const countPromise: Promise<number> = this.client.invitationCode.count
        ? this.client.invitationCode.count({ where })
        : this.client.invitationCode.findMany({ where }).then((rows: unknown[]) => rows.length);

      const canFindCodes = Boolean(this.client.invitationCode.findMany);
      const paginatedCodesPromise = this.client.invitationCode.findMany({
        where,
        skip,
        take: limit,
        select: {
          id: true,
          code: true,
          guestName: true,
          householdName: true,
          partyGroup: true,
          partyTags: true,
          used: true,
          plusOneFirstName: true,
          plusOneLastName: true,
          dietaryNotes: true,
          extraFields: true,
          subEventAccesses: {
            select: {
              subEventId: true,
            },
          },
          subEventRsvps: {
            select: {
              subEventId: true,
              status: true,
              plusOneCount: true,
              plusOneNames: true,
              mealSelections: true,
              customAnswers: true,
              dietaryNotes: true,
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
        },
        orderBy: {
          guestName: 'asc',
        },
      });
      const groupsPromise =
        includeFilterOptions && canFindCodes
          ? this.client.invitationCode.findMany({
            where: { partyGroup: { not: null } },
            select: { partyGroup: true },
            distinct: ['partyGroup'],
          })
          : Promise.resolve([]);
      const householdsPromise =
        includeFilterOptions && canFindCodes
          ? this.client.invitationCode.findMany({
            where: { householdName: { not: null } },
            select: { householdName: true },
            distinct: ['householdName'],
          })
          : Promise.resolve([]);
      const tagsPromise =
        includeFilterOptions && canFindCodes
          ? this.client.invitationCode.findMany({
            select: { partyTags: true },
          })
          : Promise.resolve([]);
      const submittedRsvpRowsPromise = canFindCodes
        ? this.client.invitationCode.findMany({
          where,
          select: {
            id: true,
            subEventRsvps: {
              where: { status: { in: ['attending', 'declined'] } },
              select: { subEventId: true },
            },
          },
        })
        : Promise.resolve([]);

      let resolvedSubEvents: unknown[];
      let resolvedTotal: number;
      let resolvedCodes: unknown[];
      let groupsRaw: unknown[];
      let householdsRaw: unknown[];
      let tagsRaw: unknown[];
      let submittedRsvpRowsRaw: unknown[];

      if (includeAllAllowedIds) {
        const subEventQuery = includeSubEventMetadata
          ? {
            include: {
              accesses: {
                select: {
                  invitationCodeId: true,
                },
                orderBy: {
                  id: 'asc',
                },
              },
            },
            orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
          }
          : {
            select: {
              id: true,
              mealOptions: true,
              customQuestions: true,
              accesses: {
                select: {
                  invitationCodeId: true,
                },
                orderBy: {
                  id: 'asc',
                },
              },
            },
            orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
          };
        [
          resolvedSubEvents,
          resolvedTotal,
          resolvedCodes,
          groupsRaw,
          householdsRaw,
          tagsRaw,
          submittedRsvpRowsRaw,
        ] = await Promise.all([
          this.client.subEvent.findMany(subEventQuery),
          countPromise,
          paginatedCodesPromise,
          groupsPromise,
          householdsPromise,
          tagsPromise,
          submittedRsvpRowsPromise,
        ]);
      } else {
        [
          resolvedTotal,
          resolvedCodes,
          groupsRaw,
          householdsRaw,
          tagsRaw,
          submittedRsvpRowsRaw,
        ] = await Promise.all([
          countPromise,
          paginatedCodesPromise,
          groupsPromise,
          householdsPromise,
          tagsPromise,
          submittedRsvpRowsPromise,
        ]);

        const pageInvitationCodeIds = ((resolvedCodes || []) as Array<{ id?: unknown }>)
          .map((c) => c?.id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        const scopedGrantCodeIds = hasRequestedInvitationCodeIds
          ? requestedInvitationCodeIds
          : pageInvitationCodeIds;

        const scopedAccessesConfig =
          scopedGrantCodeIds.length > 0
            ? {
              where: {
                invitationCodeId: {
                  in: scopedGrantCodeIds,
                },
              },
              select: {
                invitationCodeId: true,
              },
              orderBy: {
                id: 'asc',
              },
            }
            : undefined;

        resolvedSubEvents = await this.client.subEvent.findMany(
          includeSubEventMetadata
            ? {
              ...(scopedAccessesConfig ? { include: { accesses: scopedAccessesConfig } } : {}),
              orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
            }
            : {
              select: {
                id: true,
                mealOptions: true,
                customQuestions: true,
                ...(scopedAccessesConfig ? { accesses: scopedAccessesConfig } : {}),
              },
              orderBy: [{ startTime: 'asc' }, { id: 'asc' }],
            }
        );
      }

      rawSubEvents = resolvedSubEvents || [];
      total = Number(resolvedTotal ?? 0);
      invitationCodes = resolvedCodes || [];
      if (includeFilterOptions) {
        rawPartyGroups = (groupsRaw || []).map((g: any) => g.partyGroup);
        rawHouseholdNames = (householdsRaw || []).map((h: any) => h.householdName);
        (tagsRaw || []).forEach((t: any) => {
          (t.partyTags || []).forEach((tag: string) => {
            if (tag && tag.trim()) rawPartyTags.push(tag.trim());
          });
        });
      }
      for (const row of (submittedRsvpRowsRaw || []) as Array<{
        subEventRsvps?: Array<{ subEventId?: string; status?: string }>;
      }>) {
        const seenEventIds = new Set<string>();
        for (const r of Array.isArray(row?.subEventRsvps) ? row.subEventRsvps : []) {
          if (
            typeof r?.subEventId === 'string' &&
            r.subEventId &&
            (!r.status || r.status === 'attending' || r.status === 'declined') &&
            !seenEventIds.has(r.subEventId)
          ) {
            seenEventIds.add(r.subEventId);
            submittedRsvpCountsByEvent[r.subEventId] =
              (submittedRsvpCountsByEvent[r.subEventId] ?? 0) + 1;
          }
        }
      }
    }

    const partyGroups = includeFilterOptions
      ? Array.from<string>(
        new Set(rawPartyGroups.filter((g): g is string => typeof g === 'string' && g.length > 0))
      ).sort()
      : [];

    const householdNames = includeFilterOptions
      ? Array.from<string>(
        new Set(rawHouseholdNames.filter((h): h is string => typeof h === 'string' && h.length > 0))
      ).sort()
      : [];

    const partyTags = includeFilterOptions
      ? Array.from<string>(
        new Set(
          rawPartyTags
            .map((tag) => (typeof tag === 'string' ? tag.trim() : ''))
            .filter(Boolean)
        )
      ).sort()
      : [];

    const pageInvitationCodeIdSet = new Set<string>(
      ((invitationCodes || []) as Array<{ id?: unknown }>)
        .map((c) => c?.id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0)
    );
    const allowedIdScopeSet = hasRequestedInvitationCodeIds
      ? new Set<string>(requestedInvitationCodeIds)
      : pageInvitationCodeIdSet;

    const normalizedSubEvents: AccessMatrixSubEventItem[] = (rawSubEvents || []).map((e: any) => {
      const rawAllowedIds: string[] = Array.isArray(e.allowedInvitationCodeIds)
        ? e.allowedInvitationCodeIds
        : e.accesses
          ? e.accesses.map((a: any) => a.invitationCodeId)
          : [];
      const allowedInvitationCodeIds = includeAllAllowedIds
        ? rawAllowedIds
        : rawAllowedIds.filter((id) => allowedIdScopeSet.has(id));

      return {
        id: e.id,
        title: e.title,
        description: e.description || '',
        startTime: e.startTime instanceof Date ? e.startTime.toISOString() : (e.startTime || null),
        endTime: e.endTime instanceof Date ? e.endTime.toISOString() : (e.endTime || null),
        locationName: e.locationName || '',
        location: e.location || '',
        category: e.category || '',
        attireRules: e.attireRules || '',
        isPrivate: e.isPrivate,
        ...(e.mealOptions !== undefined ? { mealOptions: normalizeMealOptions(e.mealOptions) } : {}),
        ...(e.customQuestions !== undefined
          ? { customQuestions: normalizeCustomQuestions(e.customQuestions) }
          : {}),
        allowedInvitationCodeIds,
      };
    });

    const subEventById = new Map<string, AccessMatrixSubEventItem>(
      normalizedSubEvents.map((se) => [se.id, se])
    );

    const allowedSubEventsByCodeId = new Map<string, string[]>();
    for (const evt of normalizedSubEvents) {
      for (const codeId of evt.allowedInvitationCodeIds) {
        let list = allowedSubEventsByCodeId.get(codeId);
        if (!list) {
          list = [];
          allowedSubEventsByCodeId.set(codeId, list);
        }
        list.push(evt.id);
      }
    }

    const totalPages = Math.max(1, Math.ceil(total / limit));

    const normalizedInvitationCodes: Array<{
      id: string;
      code: string;
      guestName: string;
      householdName?: string | null;
      partyGroup?: string | null;
      partyTags?: string[];
      allowedSubEventIds: string[];
      eventRsvps?: Record<string, AccessMatrixGuestEventRsvp>;
    }> = (invitationCodes || []).map((c: any) => {
      const mappedFromEvents = allowedSubEventsByCodeId.get(c.id) ?? [];
      let allowedSubEventIds = mappedFromEvents;
      if (Array.isArray(c.subEventAccesses) && c.subEventAccesses.length > 0) {
        const merged = new Set<string>(mappedFromEvents);
        for (const a of c.subEventAccesses) {
          if (a?.subEventId) {
            merged.add(a.subEventId);
          }
        }
        allowedSubEventIds = Array.from(merged);
      }

      const eventRsvps: Record<string, AccessMatrixGuestEventRsvp> = {};
      const fallbackLegacyPlusOne = [c.plusOneFirstName, c.plusOneLastName]
        .filter(Boolean)
        .join(' ')
        .trim();
      const extra = parseExtraFields(
        c.extraFields !== undefined ? c.extraFields : rawExtraFieldsByInvitationCodeId[c.id]
      );
      const extraPlusOneNames = Array.isArray(extra.plusOneNames)
        ? extra.plusOneNames
          .filter((v): v is string => typeof v === 'string')
          .map((v) => v.trim())
          .filter(Boolean)
        : [];

      const guestRsvps = Array.isArray(c.subEventRsvps)
        ? c.subEventRsvps
        : rawRsvpsByInvitationCodeId[c.id];

      if (Array.isArray(guestRsvps)) {
        for (const r of guestRsvps) {
          if (!r || !r.subEventId) continue;
          const se = subEventById.get(r.subEventId);
          const mealOpts = normalizeMealOptions(se?.mealOptions);
          const optMap = new Map(mealOpts.map((o) => [o.id, o]));
          const questions = normalizeCustomQuestions(se?.customQuestions);
          const qMap = new Map(questions.map((q) => [q.id, q]));

          const plusOneCount =
            r.status === 'attending' ? Math.max(0, Number(r.plusOneCount ?? 0) || 0) : 0;
          let plusOneNames =
            plusOneCount > 0
              ? normalizePlusOneNames(r.plusOneNames)
                .slice(0, plusOneCount)
                .filter(Boolean)
              : [];
          if (plusOneCount > 0 && plusOneNames.length === 0) {
            if (extraPlusOneNames.length > 0) {
              plusOneNames = extraPlusOneNames.slice(0, plusOneCount);
            } else if (fallbackLegacyPlusOne) {
              plusOneNames = [fallbackLegacyPlusOne];
            }
          }

          const meals: AccessMatrixGuestEventRsvp['meals'] = [];
          if (r.status === 'attending') {
            const rawMeals = normalizeMealSelections(r.mealSelections);
            rawMeals.forEach((optId, idx) => {
              if (!optId) return;
              const opt = optMap.get(optId);
              const attendee =
                idx === 0
                  ? c.guestName || 'Primary Guest'
                  : plusOneNames[idx - 1] || `Plus-One #${idx}`;
              meals.push({
                attendee,
                optionId: optId,
                label: opt?.label || optId,
                dietaryTags: opt?.dietaryTags ?? [],
              });
            });
          }

          const answers: AccessMatrixGuestEventRsvp['answers'] = [];
          if (r.status !== 'declined') {
            const rawAnswers = normalizeCustomAnswers(r.customAnswers);
            for (const [qId, ans] of Object.entries(rawAnswers)) {
              if (!ans) continue;
              answers.push({
                questionId: qId,
                prompt: qMap.get(qId)?.prompt || qId,
                answer: ans,
              });
            }
          }

          eventRsvps[r.subEventId] = {
            status: (r.status || 'pending') as 'attending' | 'declined' | 'pending',
            plusOneCount,
            plusOneNames,
            dietaryNotes:
              typeof r.dietaryNotes === 'string' && r.dietaryNotes.trim()
                ? r.dietaryNotes.trim()
                : null,
            meals,
            answers,
          };
        }
      }

      if (Array.isArray(extra.eventRsvps)) {
        for (const er of extra.eventRsvps) {
          if (!er || typeof er !== 'object') continue;
          const erObj = er as Record<string, unknown>;
          const seId = typeof erObj.subEventId === 'string' ? erObj.subEventId : '';
          if (!seId || eventRsvps[seId]) continue;
          const status =
            erObj.status === 'attending' || erObj.status === 'declined'
              ? erObj.status
              : 'pending';
          const plusOneCount =
            status === 'attending' ? Math.max(0, Number(erObj.plusOneCount ?? 0) || 0) : 0;
          const plusOneNames =
            plusOneCount > 0
              ? extraPlusOneNames.length > 0
                ? extraPlusOneNames.slice(0, plusOneCount)
                : fallbackLegacyPlusOne
                  ? [fallbackLegacyPlusOne]
                  : []
              : [];
          const mealEntry = Array.isArray(extra.mealSelections)
            ? (extra.mealSelections as Array<Record<string, unknown>>).find(
              (m) => m && m.subEventId === seId
            )
            : undefined;
          const meals: AccessMatrixGuestEventRsvp['meals'] = Array.isArray(mealEntry?.selections)
            ? (mealEntry!.selections as Array<Record<string, unknown>>)
              .filter((s) => s && typeof s.label === 'string' && s.label.trim())
              .map((s) => ({
                attendee: typeof s.attendee === 'string' ? s.attendee : c.guestName || 'Guest',
                optionId: typeof s.optionId === 'string' ? s.optionId : String(s.label),
                label: String(s.label),
                dietaryTags: Array.isArray(s.dietaryTags)
                  ? s.dietaryTags.filter((t): t is string => typeof t === 'string')
                  : [],
              }))
            : [];
          const answerEntry = Array.isArray(extra.customAnswers)
            ? (extra.customAnswers as Array<Record<string, unknown>>).find(
              (a) => a && a.subEventId === seId
            )
            : undefined;
          const answers: AccessMatrixGuestEventRsvp['answers'] = Array.isArray(
            answerEntry?.answers
          )
            ? (answerEntry!.answers as Array<Record<string, unknown>>)
              .filter((a) => a && typeof a.answer === 'string' && a.answer.trim())
              .map((a) => ({
                questionId: typeof a.questionId === 'string' ? a.questionId : '',
                prompt: typeof a.prompt === 'string' ? a.prompt : '',
                answer: String(a.answer),
              }))
            : [];

          eventRsvps[seId] = {
            status,
            plusOneCount,
            plusOneNames,
            dietaryNotes:
              typeof c.dietaryNotes === 'string' && c.dietaryNotes.trim()
                ? c.dietaryNotes.trim()
                : null,
            meals,
            answers,
          };
        }
      }

      return {
        id: c.id,
        code: c.code,
        guestName: c.guestName,
        householdName: c.householdName || null,
        partyGroup: c.partyGroup || null,
        partyTags: c.partyTags || [],
        allowedSubEventIds,
        ...(Object.keys(eventRsvps).length > 0 ? { eventRsvps } : {}),
      };
    });

    return {
      ...(includeSubEventMetadata ? { subEvents: normalizedSubEvents } : {}),
      invitationCodes: normalizedInvitationCodes,
      submittedRsvpCountsByEvent,
      pagination: {
        total,
        page,
        limit,
        totalPages,
      },
      ...(includeFilterOptions
        ? {
          filterOptions: {
            partyTags,
            partyGroups,
            householdNames,
          },
        }
        : {}),
    };
  }

  /**
   * Computes only the seven global RSVP overview counts needed by the Admin Overview
   * dashboard without loading dietary, meal, or custom question graphs.
   */
  async getRsvpOverviewCounts(): Promise<OverviewRsvpSummary> {
    const isStatic = isStaticExportBuild();

    if (!isStatic && typeof this.client?.$queryRaw === 'function') {
      const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));
      const householdMemberTable = Prisma.raw(qualifyPostgresTable('HouseholdMember'));
      const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
      const subEventMemberRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventMemberRsvp'));

      const rows = (await this.client.$queryRaw(Prisma.sql`
        WITH filtered_invites AS (
          SELECT
            ic."id",
            ic."used",
            ic."plusOneAllocations",
            ic."plusOneFirstName",
            ic."plusOneLastName",
            CASE
              WHEN jsonb_typeof(ic."extraFields") = 'object' THEN ic."extraFields"
              ELSE NULL
            END AS extra
          FROM ${invitationCodeTable} ic
          WHERE ic."isSample" = false
            AND NOT EXISTS (
              SELECT 1
              FROM unnest(COALESCE(ic."partyTags", ARRAY[]::text[])) AS tag
              WHERE LOWER(BTRIM(tag)) = 'address-collection'
            )
        ),
        member_counts AS (
          SELECT
            hm."invitationCodeId",
            COUNT(*)::bigint AS member_count
          FROM ${householdMemberTable} hm
          INNER JOIN filtered_invites fi ON fi."id" = hm."invitationCodeId"
          GROUP BY hm."invitationCodeId"
        ),
        rsvp_per_event AS (
          SELECT
            r."invitationCodeId",
            r."status",
            r."plusOneCount",
            COUNT(mr."id")::bigint AS member_rsvp_total,
            COUNT(mr."id") FILTER (WHERE mr."status" = 'attending')::bigint AS member_rsvp_attending,
            COUNT(mr."id") FILTER (WHERE mr."status" = 'pending')::bigint AS member_rsvp_pending
          FROM ${subEventRsvpTable} r
          INNER JOIN filtered_invites fi ON fi."id" = r."invitationCodeId"
          LEFT JOIN ${subEventMemberRsvpTable} mr ON mr."subEventRsvpId" = r."id"
          GROUP BY r."id", r."invitationCodeId", r."status", r."plusOneCount"
        ),
        rsvp_summary AS (
          SELECT
            "invitationCodeId",
            COUNT(*)::bigint AS rsvp_count,
            BOOL_OR(
              (member_rsvp_total > 0 AND member_rsvp_attending = 0 AND member_rsvp_pending > 0)
              OR (member_rsvp_total = 0 AND "status" = 'pending')
            ) AS has_pending,
            COUNT(*) FILTER (
              WHERE (member_rsvp_total > 0 AND member_rsvp_attending > 0)
                 OR (member_rsvp_total = 0 AND "status" = 'attending')
            )::bigint AS attending_event_rsvp_count,
            COALESCE(
              MAX(
                CASE
                  WHEN member_rsvp_total > 0 THEN GREATEST(0, member_rsvp_attending - 1)
                  ELSE GREATEST(0, COALESCE("plusOneCount", 0)::bigint)
                END
              ) FILTER (
                WHERE (member_rsvp_total > 0 AND member_rsvp_attending > 0)
                   OR (member_rsvp_total = 0 AND "status" = 'attending')
              ),
              0
            )::bigint AS max_rsvp_plus_ones
          FROM rsvp_per_event
          GROUP BY "invitationCodeId"
        ),
        invite_raw_status AS (
          SELECT
            fi."id",
            fi."used",
            fi."plusOneAllocations",
            fi."plusOneFirstName",
            fi."plusOneLastName",
            fi.extra,
            COALESCE(mc.member_count, 0)::bigint AS member_count,
            COALESCE(rs.rsvp_count, 0)::bigint AS rsvp_count,
            COALESCE(rs.has_pending, false) AS has_pending,
            COALESCE(rs.attending_event_rsvp_count, 0)::bigint AS attending_event_rsvp_count,
            COALESCE(rs.max_rsvp_plus_ones, 0)::bigint AS max_rsvp_plus_ones,
            COALESCE(
              NULLIF(fi.extra -> 'attendanceStatus', 'null'::jsonb),
              NULLIF(fi.extra -> 'rsvpStatus', 'null'::jsonb),
              NULLIF(fi.extra -> 'attendance', 'null'::jsonb),
              NULLIF(fi.extra -> 'rsvp', 'null'::jsonb),
              NULLIF(fi.extra -> 'attending', 'null'::jsonb),
              NULLIF(fi.extra -> 'status', 'null'::jsonb)
            ) AS raw_attendance_val
          FROM filtered_invites fi
          LEFT JOIN member_counts mc ON mc."invitationCodeId" = fi."id"
          LEFT JOIN rsvp_summary rs ON rs."invitationCodeId" = fi."id"
        ),
        per_invite AS (
          SELECT
            CASE
              WHEN rsvp_count > 0 THEN
                CASE
                  WHEN attending_event_rsvp_count > 0 THEN 'attending'
                  WHEN has_pending THEN 'pending'
                  ELSE 'declined'
                END
              WHEN jsonb_typeof(raw_attendance_val) = 'boolean' THEN
                CASE WHEN raw_attendance_val = 'true'::jsonb THEN 'attending' ELSE 'declined' END
              WHEN jsonb_typeof(raw_attendance_val) = 'string'
                AND LOWER(BTRIM(raw_attendance_val #>> '{}')) IN ('attending', 'accepted', 'yes', 'confirmed', 'true')
                THEN 'attending'
              WHEN jsonb_typeof(raw_attendance_val) = 'string'
                AND LOWER(BTRIM(raw_attendance_val #>> '{}')) IN ('declined', 'no', 'rejected', 'false')
                THEN 'declined'
              WHEN jsonb_typeof(raw_attendance_val) = 'string'
                AND LOWER(BTRIM(raw_attendance_val #>> '{}')) = 'pending'
                THEN 'pending'
              WHEN "used" IS TRUE THEN 'attending'
              ELSE 'pending'
            END AS status,
            GREATEST(0, member_count - 1, COALESCE("plusOneAllocations", 0)::bigint) AS allocated_plus_ones,
            CASE
              WHEN attending_event_rsvp_count > 0 THEN max_rsvp_plus_ones
              WHEN jsonb_typeof(extra -> 'plusOneCount') = 'number'
                AND (extra ->> 'plusOneCount')::numeric >= 0
                THEN FLOOR((extra ->> 'plusOneCount')::numeric)::bigint
              WHEN jsonb_typeof(extra -> 'attendingPlusOneCount') = 'number'
                AND (extra ->> 'attendingPlusOneCount')::numeric >= 0
                THEN FLOOR((extra ->> 'attendingPlusOneCount')::numeric)::bigint
              WHEN jsonb_typeof(extra -> 'plusOneNames') = 'array' THEN
                COALESCE(
                  (
                    SELECT COUNT(*)::bigint
                    FROM jsonb_array_elements(extra -> 'plusOneNames') AS elem
                    WHERE jsonb_typeof(elem) = 'string'
                      AND BTRIM(elem #>> '{}') <> ''
                  ),
                  0
                )
              WHEN BTRIM(COALESCE("plusOneFirstName", '')) <> ''
                OR BTRIM(COALESCE("plusOneLastName", '')) <> ''
                THEN 1::bigint
              ELSE 0::bigint
            END AS attending_plus_ones
          FROM invite_raw_status
        )
        SELECT
          COUNT(*)::int AS "totalInvitations",
          COUNT(*) FILTER (WHERE status = 'attending')::int AS "attendingHouseholds",
          COUNT(*) FILTER (WHERE status = 'declined')::int AS "declinedHouseholds",
          COUNT(*) FILTER (WHERE status = 'pending')::int AS "pendingHouseholds",
          COALESCE(SUM(1 + attending_plus_ones) FILTER (WHERE status = 'attending'), 0)::int AS "attendingHeadcount",
          COALESCE(SUM(1 + allocated_plus_ones) FILTER (WHERE status = 'declined'), 0)::int AS "declinedHeadcount",
          COALESCE(SUM(1 + allocated_plus_ones) FILTER (WHERE status = 'pending'), 0)::int AS "pendingHeadcount"
        FROM per_invite
      `)) as Array<Record<string, unknown>>;

      const row = rows[0];
      return {
        totalInvitations: Number(row?.totalInvitations ?? 0),
        attendingHouseholds: Number(row?.attendingHouseholds ?? 0),
        declinedHouseholds: Number(row?.declinedHouseholds ?? 0),
        pendingHouseholds: Number(row?.pendingHouseholds ?? 0),
        attendingHeadcount: Number(row?.attendingHeadcount ?? 0),
        declinedHeadcount: Number(row?.declinedHeadcount ?? 0),
        pendingHeadcount: Number(row?.pendingHeadcount ?? 0),
      };
    }

    const hasRelationalDelegate = typeof this.client?.householdMember?.findMany === 'function';
    let invitations: any[];
    let rsvps: any[];

    if (isStatic) {
      const seed = buildArchetypeSeedData('classic');
      invitations = seed.guests;
      rsvps = (seed.subEvents || []).flatMap((se: any) => se.rsvps || []);
    } else {
      const [fetchedInvitations, fetchedRsvps] = await Promise.all([
        this.client.invitationCode.findMany({
          where: { isSample: false },
          select: {
            id: true,
            used: true,
            isSample: true,
            plusOneAllocations: true,
            plusOneFirstName: true,
            plusOneLastName: true,
            partyTags: true,
            extraFields: true,
            ...(hasRelationalDelegate
              ? { _count: { select: { members: true } } }
              : {}),
          },
        }),
        typeof this.client?.subEventRsvp?.findMany === 'function'
          ? this.client.subEventRsvp.findMany({
            where: { invitationCode: { isSample: false } },
            select: {
              invitationCodeId: true,
              status: true,
              plusOneCount: true,
              ...(hasRelationalDelegate
                ? {
                  memberRsvps: {
                    select: {
                      status: true,
                    },
                  },
                }
                : {}),
            },
          })
          : Promise.resolve([]),
      ]);
      invitations = fetchedInvitations;
      rsvps = fetchedRsvps;
    }

    const inviteList: any[] = Array.isArray(invitations)
      ? invitations.filter(
        (inv: any) => (isStatic || !inv?.isSample) && !hasAddressCollectionTag(inv?.partyTags)
      )
      : [];
    const allInviteIds = new Set<string>(inviteList.map((inv) => inv.id));

    const rsvpsByInviteId = new Map<string, any[]>();
    for (const rsvp of Array.isArray(rsvps) ? rsvps : []) {
      if (!allInviteIds.has(rsvp.invitationCodeId)) continue;
      const list = rsvpsByInviteId.get(rsvp.invitationCodeId) || [];
      list.push(rsvp);
      rsvpsByInviteId.set(rsvp.invitationCodeId, list);
    }

    let attendingHouseholds = 0;
    let declinedHouseholds = 0;
    let pendingHouseholds = 0;
    let attendingHeadcount = 0;
    let declinedHeadcount = 0;
    let pendingHeadcount = 0;

    for (const inv of inviteList) {
      const guestRsvps = rsvpsByInviteId.get(inv.id) || [];
      let status: 'attending' | 'declined' | 'pending';
      if (guestRsvps.length > 0) {
        const effectiveStatuses = guestRsvps.map((r) => resolveEffectiveSubEventRsvpStatus(r));
        if (effectiveStatuses.includes('attending')) {
          status = 'attending';
        } else if (effectiveStatuses.includes('pending')) {
          status = 'pending';
        } else {
          status = 'declined';
        }
      } else {
        status = getAttendanceStatus(inv);
      }

      const extra = parseExtraFields(inv.extraFields);
      const memberCount =
        typeof inv._count?.members === 'number'
          ? inv._count.members
          : Array.isArray(inv.members)
            ? inv.members.length
            : 0;
      const allocatedPlusOnes =
        memberCount > 0
          ? Math.max(0, memberCount - 1, Number(inv.plusOneAllocations ?? 0) || 0)
          : Math.max(0, Number(inv.plusOneAllocations ?? 0) || 0);

      if (status === 'attending') {
        attendingHouseholds += 1;
        let guestAttendingPlusOnes = 0;
        const attendingEventRsvps = guestRsvps.filter((r) => {
          if (Array.isArray(r.memberRsvps) && r.memberRsvps.length > 0) {
            return r.memberRsvps.some((mr: any) => mr.status === 'attending');
          }
          return r.status === 'attending';
        });
        if (attendingEventRsvps.length > 0) {
          guestAttendingPlusOnes = attendingEventRsvps.reduce((max, r) => {
            if (Array.isArray(r.memberRsvps) && r.memberRsvps.length > 0) {
              const attendingMembersCount = r.memberRsvps.filter(
                (mr: any) => mr.status === 'attending'
              ).length;
              return Math.max(max, Math.max(0, attendingMembersCount - 1));
            }
            return Math.max(max, Math.max(0, Number(r.plusOneCount ?? 0) || 0));
          }, 0);
        } else if (typeof extra.plusOneCount === 'number' && extra.plusOneCount >= 0) {
          guestAttendingPlusOnes = Math.floor(extra.plusOneCount);
        } else if (
          typeof extra.attendingPlusOneCount === 'number' &&
          extra.attendingPlusOneCount >= 0
        ) {
          guestAttendingPlusOnes = Math.floor(extra.attendingPlusOneCount);
        } else if (Array.isArray(extra.plusOneNames)) {
          const validNames = extra.plusOneNames.filter(
            (n): n is string => typeof n === 'string' && Boolean(n.trim())
          );
          if (validNames.length > 0) {
            guestAttendingPlusOnes = validNames.length;
          }
        } else if (
          (typeof inv.plusOneFirstName === 'string' && inv.plusOneFirstName.trim()) ||
          (typeof inv.plusOneLastName === 'string' && inv.plusOneLastName.trim())
        ) {
          guestAttendingPlusOnes = 1;
        }
        attendingHeadcount += 1 + guestAttendingPlusOnes;
      } else if (status === 'declined') {
        declinedHouseholds += 1;
        declinedHeadcount += 1 + allocatedPlusOnes;
      } else {
        pendingHouseholds += 1;
        pendingHeadcount += 1 + allocatedPlusOnes;
      }
    }

    return {
      totalInvitations: inviteList.length,
      attendingHouseholds,
      declinedHouseholds,
      pendingHouseholds,
      attendingHeadcount,
      declinedHeadcount,
      pendingHeadcount,
    };
  }

  /**
   * Executes bounded PostgreSQL CTE aggregate queries for `getRsvpSummary()` so
   * full invitation, member, access, and RSVP tables are never hydrated into Node memory.
   */
  private async getRsvpSummaryFromPostgres(): Promise<RsvpSummaryResponse> {
    const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));
    const householdMemberTable = Prisma.raw(qualifyPostgresTable('HouseholdMember'));
    const subEventTable = Prisma.raw(qualifyPostgresTable('SubEvent'));
    const subEventAccessTable = Prisma.raw(qualifyPostgresTable('SubEventAccess'));
    const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
    const subEventMemberRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventMemberRsvp'));

    const filteredInvitesCte = Prisma.sql`
      filtered_invites AS MATERIALIZED (
        SELECT
          ic."id",
          ic."guestName",
          ic."used",
          ic."plusOneAllocations",
          ic."plusOneFirstName",
          ic."plusOneLastName",
          ic."dietaryNotes",
          COALESCE(ic."partyTags", ARRAY[]::text[]) AS "partyTags",
          CASE
            WHEN jsonb_typeof(ic."extraFields") = 'object' THEN ic."extraFields"
            ELSE NULL
          END AS extra
        FROM ${invitationCodeTable} ic
        WHERE ic."isSample" = false
          AND NOT EXISTS (
            SELECT 1
            FROM unnest(COALESCE(ic."partyTags", ARRAY[]::text[])) AS tag
            WHERE LOWER(BTRIM(tag)) = 'address-collection'
          )
      )
    `;

    const subEventMealOptionsCte = Prisma.sql`
      sub_event_meal_options AS MATERIALIZED (
        SELECT DISTINCT ON (se."id", BTRIM(m.elem ->> 'id'))
          se."id" AS "subEventId",
          BTRIM(m.elem ->> 'id') AS option_id,
          COALESCE(
            ARRAY(
              SELECT DISTINCT LOWER(BTRIM(t #>> '{}'))
              FROM jsonb_array_elements(
                CASE
                  WHEN jsonb_typeof(m.elem -> 'dietaryTags') = 'array' THEN m.elem -> 'dietaryTags'
                  ELSE '[]'::jsonb
                END
              ) AS t
              WHERE jsonb_typeof(t) = 'string'
                AND BTRIM(t #>> '{}') <> ''
            ),
            ARRAY[]::text[]
          ) AS dietary_tags
        FROM ${subEventTable} se
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE
            WHEN jsonb_typeof(se."mealOptions") = 'array' THEN se."mealOptions"
            ELSE '[]'::jsonb
          END
        ) WITH ORDINALITY AS m(elem, ord)
        WHERE jsonb_typeof(m.elem) = 'object'
          AND jsonb_typeof(m.elem -> 'id') = 'string'
          AND BTRIM(m.elem ->> 'id') <> ''
          AND jsonb_typeof(m.elem -> 'label') = 'string'
          AND BTRIM(m.elem ->> 'label') <> ''
        ORDER BY se."id", BTRIM(m.elem ->> 'id'), m.ord
      )
    `;

    const [globalRows, subEventRows, mealCountRows, questionRows] = (await Promise.all([
      // Query 1: Global household counts, headcounts, and global dietary breakdown (1 row)
      this.client.$queryRaw(Prisma.sql`
        WITH ${filteredInvitesCte},
        ${subEventMealOptionsCte},
        member_counts AS MATERIALIZED (
          SELECT
            hm."invitationCodeId",
            COUNT(*)::bigint AS member_count
          FROM ${householdMemberTable} hm
          INNER JOIN filtered_invites fi ON fi."id" = hm."invitationCodeId"
          GROUP BY hm."invitationCodeId"
        ),
        rsvp_member_agg AS MATERIALIZED (
          SELECT
            r."id" AS rsvp_id,
            r."invitationCodeId",
            r."subEventId",
            r."status",
            r."plusOneCount",
            r."dietaryNotes",
            r."mealSelections",
            COUNT(mr."id")::bigint AS member_rsvp_total,
            COUNT(mr."id") FILTER (WHERE mr."status" = 'attending')::bigint AS member_rsvp_attending,
            COUNT(mr."id") FILTER (WHERE mr."status" = 'pending')::bigint AS member_rsvp_pending,
            COUNT(mr."id") FILTER (
              WHERE mr."status" = 'attending'
                AND (
                  hm."role" = 'CHILD'
                  OR EXISTS (
                    SELECT 1
                    FROM unnest(COALESCE(hm."tags", ARRAY[]::text[])) AS mt
                    WHERE LOWER(BTRIM(mt)) = 'kids'
                  )
                  OR ('kids' = ANY(COALESCE(smo.dietary_tags, ARRAY[]::text[])))
                )
            )::bigint AS relational_event_kids
          FROM ${subEventRsvpTable} r
          INNER JOIN filtered_invites fi ON fi."id" = r."invitationCodeId"
          LEFT JOIN ${subEventMemberRsvpTable} mr ON mr."subEventRsvpId" = r."id"
          LEFT JOIN ${householdMemberTable} hm
            ON hm."id" = mr."householdMemberId"
           AND hm."invitationCodeId" = r."invitationCodeId"
          LEFT JOIN sub_event_meal_options smo
            ON smo."subEventId" = r."subEventId"
           AND smo.option_id = mr."mealOptionId"
          GROUP BY
            r."id",
            r."invitationCodeId",
            r."subEventId",
            r."status",
            r."plusOneCount",
            r."dietaryNotes",
            r."mealSelections"
        ),
        legacy_rsvp_kids_per_event AS MATERIALIZED (
          SELECT
            rma.rsvp_id,
            rma."invitationCodeId",
            COUNT(*) FILTER (WHERE 'kids' = ANY(smo.dietary_tags))::bigint AS legacy_event_kids
          FROM rsvp_member_agg rma
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN rma."status" = 'attending' AND jsonb_typeof(rma."mealSelections") = 'array'
                THEN rma."mealSelections"
              ELSE '[]'::jsonb
            END
          ) AS sel
          INNER JOIN sub_event_meal_options smo
            ON smo."subEventId" = rma."subEventId"
           AND jsonb_typeof(sel) = 'string'
           AND smo.option_id = BTRIM(sel #>> '{}')
          GROUP BY rma.rsvp_id, rma."invitationCodeId"
        ),
        rsvp_summary AS MATERIALIZED (
          SELECT
            rma."invitationCodeId",
            COUNT(*)::bigint AS rsvp_count,
            BOOL_OR(
              (rma.member_rsvp_total > 0 AND rma.member_rsvp_attending = 0 AND rma.member_rsvp_pending > 0)
              OR (rma.member_rsvp_total = 0 AND rma."status" = 'pending')
            ) AS has_pending,
            BOOL_OR(rma.member_rsvp_total > 0) AS has_relational_rsvps,
            COUNT(*) FILTER (
              WHERE (rma.member_rsvp_total > 0 AND rma.member_rsvp_attending > 0)
                 OR (rma.member_rsvp_total = 0 AND rma."status" = 'attending')
            )::bigint AS attending_event_rsvp_count,
            COALESCE(
              MAX(
                CASE
                  WHEN rma.member_rsvp_total > 0 THEN GREATEST(0, rma.member_rsvp_attending - 1)
                  ELSE GREATEST(0, COALESCE(rma."plusOneCount", 0)::bigint)
                END
              ) FILTER (
                WHERE (rma.member_rsvp_total > 0 AND rma.member_rsvp_attending > 0)
                   OR (rma.member_rsvp_total = 0 AND rma."status" = 'attending')
              ),
              0
            )::bigint AS max_rsvp_plus_ones,
            COALESCE(MAX(rma.relational_event_kids), 0)::bigint AS max_relational_kids,
            COALESCE(MAX(COALESCE(lk.legacy_event_kids, 0)), 0)::bigint AS max_legacy_rsvp_kids,
            STRING_AGG(BTRIM(rma."dietaryNotes"), '; ') FILTER (
              WHERE rma."status" <> 'declined'
                AND BTRIM(COALESCE(rma."dietaryNotes", '')) <> ''
            ) AS non_declined_rsvp_notes
          FROM rsvp_member_agg rma
          LEFT JOIN legacy_rsvp_kids_per_event lk ON lk.rsvp_id = rma.rsvp_id
          GROUP BY rma."invitationCodeId"
        ),
        relational_dietary_by_invite AS MATERIALIZED (
          SELECT
            r."invitationCodeId",
            ARRAY_REMOVE(
              ARRAY_AGG(DISTINCT tag_val) FILTER (WHERE tag_val IS NOT NULL),
              NULL
            ) AS rel_tags,
            CONCAT_WS(
              '; ',
              STRING_AGG(DISTINCT BTRIM(hm."dietaryNotes"), '; ') FILTER (
                WHERE BTRIM(COALESCE(hm."dietaryNotes", '')) <> ''
              ),
              STRING_AGG(BTRIM(mr."dietaryNotes"), '; ') FILTER (
                WHERE BTRIM(COALESCE(mr."dietaryNotes", '')) <> ''
              )
            ) AS rel_member_notes
          FROM ${subEventRsvpTable} r
          INNER JOIN filtered_invites fi ON fi."id" = r."invitationCodeId"
          INNER JOIN ${subEventMemberRsvpTable} mr
            ON mr."subEventRsvpId" = r."id"
           AND mr."status" = 'attending'
          LEFT JOIN ${householdMemberTable} hm
            ON hm."id" = mr."householdMemberId"
           AND hm."invitationCodeId" = r."invitationCodeId"
          LEFT JOIN sub_event_meal_options smo
            ON smo."subEventId" = r."subEventId"
           AND smo.option_id = mr."mealOptionId"
          LEFT JOIN LATERAL unnest(COALESCE(smo.dietary_tags, ARRAY[]::text[])) AS tag_val ON true
          GROUP BY r."invitationCodeId"
        ),
        legacy_rsvp_tags_by_invite AS MATERIALIZED (
          SELECT
            rma."invitationCodeId",
            ARRAY_AGG(DISTINCT tag_val) AS legacy_rsvp_tags
          FROM rsvp_member_agg rma
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN rma."status" = 'attending' AND jsonb_typeof(rma."mealSelections") = 'array'
                THEN rma."mealSelections"
              ELSE '[]'::jsonb
            END
          ) AS sel
          INNER JOIN sub_event_meal_options smo
            ON smo."subEventId" = rma."subEventId"
           AND jsonb_typeof(sel) = 'string'
           AND smo.option_id = BTRIM(sel #>> '{}')
          CROSS JOIN LATERAL unnest(smo.dietary_tags) AS tag_val
          GROUP BY rma."invitationCodeId"
        ),
        invite_raw_status AS MATERIALIZED (
          SELECT
            fi."id",
            fi."used",
            fi."plusOneAllocations",
            fi."plusOneFirstName",
            fi."plusOneLastName",
            fi."dietaryNotes",
            fi."partyTags",
            fi.extra,
            COALESCE(mc.member_count, 0)::bigint AS member_count,
            COALESCE(rs.rsvp_count, 0)::bigint AS rsvp_count,
            COALESCE(rs.has_pending, false) AS has_pending,
            COALESCE(rs.has_relational_rsvps, false) AS has_relational_rsvps,
            COALESCE(rs.attending_event_rsvp_count, 0)::bigint AS attending_event_rsvp_count,
            COALESCE(rs.max_rsvp_plus_ones, 0)::bigint AS max_rsvp_plus_ones,
            COALESCE(rs.max_relational_kids, 0)::bigint AS max_relational_kids,
            COALESCE(rs.max_legacy_rsvp_kids, 0)::bigint AS max_legacy_rsvp_kids,
            rs.non_declined_rsvp_notes,
            rd.rel_tags,
            rd.rel_member_notes,
            lrt.legacy_rsvp_tags,
            COALESCE(
              NULLIF(fi.extra -> 'attendanceStatus', 'null'::jsonb),
              NULLIF(fi.extra -> 'rsvpStatus', 'null'::jsonb),
              NULLIF(fi.extra -> 'attendance', 'null'::jsonb),
              NULLIF(fi.extra -> 'rsvp', 'null'::jsonb),
              NULLIF(fi.extra -> 'attending', 'null'::jsonb),
              NULLIF(fi.extra -> 'status', 'null'::jsonb)
            ) AS raw_attendance_val
          FROM filtered_invites fi
          LEFT JOIN member_counts mc ON mc."invitationCodeId" = fi."id"
          LEFT JOIN rsvp_summary rs ON rs."invitationCodeId" = fi."id"
          LEFT JOIN relational_dietary_by_invite rd ON rd."invitationCodeId" = fi."id"
          LEFT JOIN legacy_rsvp_tags_by_invite lrt ON lrt."invitationCodeId" = fi."id"
        ),
        per_invite AS MATERIALIZED (
          SELECT
            irs."id",
            irs."partyTags",
            irs.extra,
            (irs.has_relational_rsvps AND irs.member_count > 0) AS use_relational_dietary,
            irs.max_relational_kids,
            irs.max_legacy_rsvp_kids,
            CASE
              WHEN irs.rsvp_count > 0 THEN
                CASE
                  WHEN irs.attending_event_rsvp_count > 0 THEN 'attending'
                  WHEN irs.has_pending THEN 'pending'
                  ELSE 'declined'
                END
              WHEN jsonb_typeof(irs.raw_attendance_val) = 'boolean' THEN
                CASE WHEN irs.raw_attendance_val = 'true'::jsonb THEN 'attending' ELSE 'declined' END
              WHEN jsonb_typeof(irs.raw_attendance_val) = 'string'
                AND LOWER(BTRIM(irs.raw_attendance_val #>> '{}')) IN ('attending', 'accepted', 'yes', 'confirmed', 'true')
                THEN 'attending'
              WHEN jsonb_typeof(irs.raw_attendance_val) = 'string'
                AND LOWER(BTRIM(irs.raw_attendance_val #>> '{}')) IN ('declined', 'no', 'rejected', 'false')
                THEN 'declined'
              WHEN jsonb_typeof(irs.raw_attendance_val) = 'string'
                AND LOWER(BTRIM(irs.raw_attendance_val #>> '{}')) = 'pending'
                THEN 'pending'
              WHEN irs."used" IS TRUE THEN 'attending'
              ELSE 'pending'
            END AS status,
            GREATEST(0, irs.member_count - 1, COALESCE(irs."plusOneAllocations", 0)::bigint) AS allocated_plus_ones,
            CASE
              WHEN irs.attending_event_rsvp_count > 0 THEN irs.max_rsvp_plus_ones
              WHEN jsonb_typeof(irs.extra -> 'plusOneCount') = 'number'
                AND (irs.extra ->> 'plusOneCount')::numeric >= 0
                THEN FLOOR((irs.extra ->> 'plusOneCount')::numeric)::bigint
              WHEN jsonb_typeof(irs.extra -> 'attendingPlusOneCount') = 'number'
                AND (irs.extra ->> 'attendingPlusOneCount')::numeric >= 0
                THEN FLOOR((irs.extra ->> 'attendingPlusOneCount')::numeric)::bigint
              WHEN jsonb_typeof(irs.extra -> 'plusOneNames') = 'array' THEN
                COALESCE(
                  (
                    SELECT COUNT(*)::bigint
                    FROM jsonb_array_elements(irs.extra -> 'plusOneNames') AS elem
                    WHERE jsonb_typeof(elem) = 'string'
                      AND BTRIM(elem #>> '{}') <> ''
                  ),
                  0
                )
              WHEN BTRIM(COALESCE(irs."plusOneFirstName", '')) <> ''
                OR BTRIM(COALESCE(irs."plusOneLastName", '')) <> ''
                THEN 1::bigint
              ELSE 0::bigint
            END AS attending_plus_ones,
            CASE
              WHEN irs.has_relational_rsvps AND irs.member_count > 0 THEN
                LOWER(BTRIM(CONCAT_WS('; ', NULLIF(irs.rel_member_notes, ''), NULLIF(irs.non_declined_rsvp_notes, ''))))
              ELSE
                LOWER(BTRIM(CONCAT_WS('; ', NULLIF(BTRIM(COALESCE(irs."dietaryNotes", '')), ''), NULLIF(irs.non_declined_rsvp_notes, ''))))
            END AS lower_notes,
            CASE
              WHEN irs.has_relational_rsvps AND irs.member_count > 0 THEN
                COALESCE(
                  ARRAY(
                    SELECT DISTINCT LOWER(BTRIM(t))
                    FROM unnest(COALESCE(irs.rel_tags, ARRAY[]::text[])) AS t
                    WHERE BTRIM(t) <> ''
                  ),
                  ARRAY[]::text[]
                )
              ELSE
                COALESCE(
                  ARRAY(
                    SELECT DISTINCT tag_norm
                    FROM (
                      SELECT LOWER(BTRIM(t)) AS tag_norm
                      FROM unnest(COALESCE(irs.legacy_rsvp_tags, ARRAY[]::text[])) AS t
                      UNION ALL
                      SELECT LOWER(BTRIM(e #>> '{}')) AS tag_norm
                      FROM jsonb_array_elements(
                        CASE
                          WHEN jsonb_typeof(irs.extra -> 'dietaryTags') = 'array' THEN irs.extra -> 'dietaryTags'
                          ELSE '[]'::jsonb
                        END
                      ) AS e
                      WHERE jsonb_typeof(e) = 'string'
                      UNION ALL
                      SELECT LOWER(BTRIM(dt #>> '{}')) AS tag_norm
                      FROM jsonb_array_elements(
                        CASE
                          WHEN jsonb_typeof(irs.extra -> 'mealSelections') = 'array' THEN irs.extra -> 'mealSelections'
                          ELSE '[]'::jsonb
                        END
                      ) AS entry
                      CROSS JOIN LATERAL jsonb_array_elements(
                        CASE
                          WHEN jsonb_typeof(entry) = 'object' AND jsonb_typeof(entry -> 'dietaryTags') = 'array'
                            THEN entry -> 'dietaryTags'
                          ELSE '[]'::jsonb
                        END
                      ) AS dt
                      WHERE jsonb_typeof(dt) = 'string'
                      UNION ALL
                      SELECT LOWER(BTRIM(sdt #>> '{}')) AS tag_norm
                      FROM jsonb_array_elements(
                        CASE
                          WHEN jsonb_typeof(irs.extra -> 'mealSelections') = 'array' THEN irs.extra -> 'mealSelections'
                          ELSE '[]'::jsonb
                        END
                      ) AS entry
                      CROSS JOIN LATERAL jsonb_array_elements(
                        CASE
                          WHEN jsonb_typeof(entry) = 'object' AND jsonb_typeof(entry -> 'selections') = 'array'
                            THEN entry -> 'selections'
                          ELSE '[]'::jsonb
                        END
                      ) AS sel
                      CROSS JOIN LATERAL jsonb_array_elements(
                        CASE
                          WHEN jsonb_typeof(sel) = 'object' AND jsonb_typeof(sel -> 'dietaryTags') = 'array'
                            THEN sel -> 'dietaryTags'
                          ELSE '[]'::jsonb
                        END
                      ) AS sdt
                      WHERE jsonb_typeof(sdt) = 'string'
                    ) all_tags
                    WHERE tag_norm IS NOT NULL AND tag_norm <> ''
                  ),
                  ARRAY[]::text[]
                )
            END AS norm_tags,
            COALESCE(
              ARRAY(
                SELECT DISTINCT LOWER(BTRIM(pt))
                FROM unnest(irs."partyTags") AS pt
                WHERE BTRIM(pt) <> ''
              ),
              ARRAY[]::text[]
            ) AS norm_party_tags,
            CASE
              WHEN NOT (irs.has_relational_rsvps AND irs.member_count > 0)
                AND irs.max_legacy_rsvp_kids = 0
                AND jsonb_typeof(irs.extra -> 'mealSelections') = 'array' THEN
                COALESCE(
                  (
                    SELECT MAX(entry_kids)::bigint
                    FROM (
                      SELECT
                        (
                          SELECT COUNT(*)::bigint
                          FROM jsonb_array_elements(
                            CASE
                              WHEN jsonb_typeof(entry) = 'object' AND jsonb_typeof(entry -> 'selections') = 'array'
                                THEN entry -> 'selections'
                              ELSE '[]'::jsonb
                            END
                          ) AS sel
                          WHERE jsonb_typeof(sel) = 'object'
                            AND jsonb_typeof(sel -> 'dietaryTags') = 'array'
                            AND EXISTS (
                              SELECT 1
                              FROM jsonb_array_elements(sel -> 'dietaryTags') AS dt
                              WHERE jsonb_typeof(dt) = 'string'
                                AND LOWER(BTRIM(dt #>> '{}')) = 'kids'
                            )
                        ) AS entry_kids
                      FROM jsonb_array_elements(irs.extra -> 'mealSelections') AS entry
                      WHERE jsonb_typeof(entry) = 'object'
                    ) sub
                  ),
                  0
                )
              ELSE 0::bigint
            END AS extra_meal_kids
          FROM invite_raw_status irs
        ),
        per_invite_dietary_prep AS MATERIALIZED (
          SELECT
            pi.*,
            ARRAY(SELECT t FROM unnest(pi.norm_tags) AS t WHERE t <> 'kids') AS restriction_tags,
            (
              'kids' = ANY(pi.norm_tags)
              OR 'kids' = ANY(pi.norm_party_tags)
              OR pi.lower_notes ~* '\\m(kid|kids|child|children)\\M'
            ) AS has_kids_signal,
            (
              BTRIM(
                REGEXP_REPLACE(
                  REGEXP_REPLACE(
                    pi.lower_notes,
                    '\\m(kid|kids|child|children)(\\s+(meal|meals|menu|option|options))?\\M',
                    '',
                    'gi'
                  ),
                  '[,;|]+',
                  ' ',
                  'g'
                )
              ) <> ''
            ) AS has_restriction_notes
          FROM per_invite pi
        ),
        per_invite_flags AS MATERIALIZED (
          SELECT
            p.status,
            p.allocated_plus_ones,
            p.attending_plus_ones,
            p.use_relational_dietary,
            p.max_relational_kids,
            GREATEST(p.max_legacy_rsvp_kids, p.extra_meal_kids) AS legacy_kids_meals,
            p.has_kids_signal,
            p.has_restriction_notes,
            (p.has_restriction_notes OR COALESCE(array_length(p.restriction_tags, 1), 0) > 0) AS has_restriction,
            (
              'gluten-free' = ANY(p.restriction_tags)
              OR 'gf' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(gf|gluten[- ]free|gluten)\\M')
            ) AS gluten_free,
            (
              'vegan' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(vegan)\\M')
            ) AS vegan,
            (
              'vegetarian' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(vegetarian|veg)\\M')
            ) AS raw_vegetarian,
            (
              'dairy-free' = ANY(p.restriction_tags)
              OR 'df' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(df|dairy[- ]free|dairy|lactose)\\M')
            ) AS dairy_free,
            (
              'nut-free' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(nut[- ]free|nut|nuts|peanut|allergy|allergies)\\M')
            ) AS nut_free,
            (
              'halal' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(halal)\\M')
            ) AS halal,
            (
              'kosher' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(kosher)\\M')
            ) AS kosher,
            EXISTS (
              SELECT 1
              FROM unnest(p.restriction_tags) AS t
              WHERE t NOT IN ('gluten-free', 'gf', 'vegetarian', 'vegan', 'dairy-free', 'df', 'nut-free')
            ) AS tag_other
          FROM per_invite_dietary_prep p
        ),
        per_invite_eval AS (
          SELECT
            f.status,
            f.allocated_plus_ones,
            f.attending_plus_ones,
            f.use_relational_dietary,
            f.max_relational_kids,
            f.legacy_kids_meals,
            f.has_kids_signal,
            f.has_restriction,
            f.gluten_free,
            f.vegan,
            (NOT f.vegan AND f.raw_vegetarian) AS vegetarian,
            f.dairy_free,
            f.nut_free,
            f.halal,
            f.kosher,
            (
              f.tag_other
              OR (
                f.has_restriction_notes
                AND NOT f.gluten_free
                AND NOT f.vegan
                AND NOT f.raw_vegetarian
                AND NOT f.dairy_free
                AND NOT f.nut_free
              )
            ) AS other
          FROM per_invite_flags f
        )
        SELECT
          COUNT(*)::int AS "totalInvitations",
          COUNT(*) FILTER (WHERE status = 'attending')::int AS "attendingHouseholds",
          COUNT(*) FILTER (WHERE status = 'declined')::int AS "declinedHouseholds",
          COUNT(*) FILTER (WHERE status = 'pending')::int AS "pendingHouseholds",
          COALESCE(SUM(1 + attending_plus_ones) FILTER (WHERE status = 'attending'), 0)::int AS "attendingHeadcount",
          COALESCE(SUM(attending_plus_ones) FILTER (WHERE status = 'attending'), 0)::int AS "attendingPlusOnes",
          COALESCE(SUM(1 + allocated_plus_ones) FILTER (WHERE status = 'declined'), 0)::int AS "declinedHeadcount",
          COALESCE(SUM(1 + allocated_plus_ones) FILTER (WHERE status = 'pending'), 0)::int AS "pendingHeadcount",
          COUNT(*) FILTER (WHERE status <> 'declined' AND has_restriction)::int AS "totalWithRestrictions",
          COUNT(*) FILTER (WHERE status <> 'declined' AND gluten_free)::int AS "glutenFree",
          COUNT(*) FILTER (WHERE status <> 'declined' AND vegetarian)::int AS "vegetarian",
          COUNT(*) FILTER (WHERE status <> 'declined' AND vegan)::int AS "vegan",
          COUNT(*) FILTER (WHERE status <> 'declined' AND dairy_free)::int AS "dairyFree",
          COUNT(*) FILTER (WHERE status <> 'declined' AND nut_free)::int AS "nutFree",
          COUNT(*) FILTER (WHERE status <> 'declined' AND halal)::int AS "halal",
          COUNT(*) FILTER (WHERE status <> 'declined' AND kosher)::int AS "kosher",
          COUNT(*) FILTER (WHERE status <> 'declined' AND other)::int AS "other",
          COALESCE(
            SUM(
              CASE
                WHEN use_relational_dietary THEN max_relational_kids
                WHEN legacy_kids_meals > 0 THEN legacy_kids_meals
                WHEN has_kids_signal THEN 1
                ELSE 0
              END
            ) FILTER (WHERE status <> 'declined'),
            0
          )::int AS "kids"
        FROM per_invite_eval
      `),

      // Query 2: Per-sub-event metadata, attendance, kids, and dietary breakdown (1 row per SubEvent)
      this.client.$queryRaw(Prisma.sql`
        WITH ${filteredInvitesCte},
        ${subEventMealOptionsCte},
        total_invites AS (
          SELECT COUNT(*)::int AS cnt FROM filtered_invites
        ),
        private_invited AS (
          SELECT
            sub_id AS "subEventId",
            COUNT(DISTINCT inv_id)::int AS invited_count
          FROM (
            SELECT a."subEventId" AS sub_id, a."invitationCodeId" AS inv_id
            FROM ${subEventAccessTable} a
            INNER JOIN filtered_invites fi ON fi."id" = a."invitationCodeId"
            UNION
            SELECT r."subEventId" AS sub_id, r."invitationCodeId" AS inv_id
            FROM ${subEventRsvpTable} r
            INNER JOIN filtered_invites fi ON fi."id" = r."invitationCodeId"
          ) u
          GROUP BY sub_id
        ),
        rsvp_member_stats AS MATERIALIZED (
          SELECT
            r."id" AS rsvp_id,
            r."subEventId",
            r."invitationCodeId",
            r."status",
            r."plusOneCount",
            r."dietaryNotes",
            r."mealSelections",
            fi."dietaryNotes" AS inv_dietary_notes,
            fi."partyTags" AS inv_party_tags,
            COUNT(mr."id")::bigint AS member_rsvp_total,
            COUNT(mr."id") FILTER (WHERE mr."status" = 'attending')::bigint AS member_rsvp_attending,
            COUNT(mr."id") FILTER (WHERE mr."status" = 'declined')::bigint AS member_rsvp_declined,
            COUNT(mr."id") FILTER (
              WHERE mr."status" = 'attending'
                AND (
                  hm."role" = 'CHILD'
                  OR EXISTS (
                    SELECT 1
                    FROM unnest(COALESCE(hm."tags", ARRAY[]::text[])) AS mt
                    WHERE LOWER(BTRIM(mt)) = 'kids'
                  )
                  OR ('kids' = ANY(COALESCE(smo.dietary_tags, ARRAY[]::text[])))
                )
            )::bigint AS rel_kids_count,
            CONCAT_WS(
              '; ',
              STRING_AGG(BTRIM(hm."dietaryNotes"), '; ') FILTER (
                WHERE mr."status" = 'attending'
                  AND BTRIM(COALESCE(hm."dietaryNotes", '')) <> ''
              ),
              STRING_AGG(BTRIM(mr."dietaryNotes"), '; ') FILTER (
                WHERE mr."status" = 'attending'
                  AND BTRIM(COALESCE(mr."dietaryNotes", '')) <> ''
              ),
              NULLIF(BTRIM(COALESCE(r."dietaryNotes", '')), '')
            ) AS rel_notes
          FROM ${subEventRsvpTable} r
          INNER JOIN filtered_invites fi ON fi."id" = r."invitationCodeId"
          LEFT JOIN ${subEventMemberRsvpTable} mr ON mr."subEventRsvpId" = r."id"
          LEFT JOIN ${householdMemberTable} hm
            ON hm."id" = mr."householdMemberId"
           AND hm."invitationCodeId" = r."invitationCodeId"
          LEFT JOIN sub_event_meal_options smo
            ON smo."subEventId" = r."subEventId"
           AND smo.option_id = mr."mealOptionId"
          GROUP BY
            r."id",
            r."subEventId",
            r."invitationCodeId",
            r."status",
            r."plusOneCount",
            r."dietaryNotes",
            r."mealSelections",
            fi."dietaryNotes",
            fi."partyTags"
        ),
        rel_rsvp_tags AS (
          SELECT
            mr."subEventRsvpId" AS rsvp_id,
            ARRAY_AGG(DISTINCT tag_val) AS tags
          FROM ${subEventMemberRsvpTable} mr
          INNER JOIN ${subEventRsvpTable} r ON r."id" = mr."subEventRsvpId"
          INNER JOIN filtered_invites fi ON fi."id" = r."invitationCodeId"
          INNER JOIN sub_event_meal_options smo
            ON smo."subEventId" = r."subEventId"
           AND smo.option_id = mr."mealOptionId"
          CROSS JOIN LATERAL unnest(smo.dietary_tags) AS tag_val
          WHERE mr."status" = 'attending'
          GROUP BY mr."subEventRsvpId"
        ),
        legacy_rsvp_meal_stats AS (
          SELECT
            rms.rsvp_id,
            COUNT(*) FILTER (WHERE 'kids' = ANY(smo.dietary_tags))::bigint AS legacy_kids_meals
          FROM rsvp_member_stats rms
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN rms.member_rsvp_total = 0
                AND rms."status" = 'attending'
                AND jsonb_typeof(rms."mealSelections") = 'array'
                THEN rms."mealSelections"
              ELSE '[]'::jsonb
            END
          ) AS sel
          INNER JOIN sub_event_meal_options smo
            ON smo."subEventId" = rms."subEventId"
           AND jsonb_typeof(sel) = 'string'
           AND smo.option_id = BTRIM(sel #>> '{}')
          GROUP BY rms.rsvp_id
        ),
        legacy_rsvp_tags AS (
          SELECT
            rms.rsvp_id,
            ARRAY_AGG(DISTINCT tag_val) AS tags
          FROM rsvp_member_stats rms
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN rms.member_rsvp_total = 0
                AND rms."status" = 'attending'
                AND jsonb_typeof(rms."mealSelections") = 'array'
                THEN rms."mealSelections"
              ELSE '[]'::jsonb
            END
          ) AS sel
          INNER JOIN sub_event_meal_options smo
            ON smo."subEventId" = rms."subEventId"
           AND jsonb_typeof(sel) = 'string'
           AND smo.option_id = BTRIM(sel #>> '{}')
          CROSS JOIN LATERAL unnest(smo.dietary_tags) AS tag_val
          GROUP BY rms.rsvp_id
        ),
        per_rsvp_prep AS MATERIALIZED (
          SELECT
            rms."subEventId",
            CASE
              WHEN rms.member_rsvp_total > 0 AND rms.member_rsvp_attending > 0 THEN 'attending'
              WHEN rms.member_rsvp_total > 0
                AND (rms.member_rsvp_declined = rms.member_rsvp_total OR rms."status" = 'declined')
                THEN 'declined'
              WHEN rms.member_rsvp_total = 0 AND rms."status" = 'attending' THEN 'attending'
              WHEN rms.member_rsvp_total = 0 AND rms."status" = 'declined' THEN 'declined'
              ELSE 'pending'
            END AS effective_status,
            (rms.member_rsvp_total > 0) AS is_relational,
            CASE
              WHEN rms.member_rsvp_total > 0 AND rms.member_rsvp_attending > 0
                THEN GREATEST(0, rms.member_rsvp_attending - 1)
              WHEN rms.member_rsvp_total = 0 AND rms."status" = 'attending'
                THEN GREATEST(0, COALESCE(rms."plusOneCount", 0)::bigint)
              ELSE 0::bigint
            END AS plus_ones,
            rms.rel_kids_count,
            COALESCE(lms.legacy_kids_meals, 0)::bigint AS legacy_kids_meals,
            CASE
              WHEN rms.member_rsvp_total > 0 THEN LOWER(BTRIM(COALESCE(rms.rel_notes, '')))
              ELSE LOWER(BTRIM(CONCAT_WS(
                '; ',
                NULLIF(BTRIM(COALESCE(rms."dietaryNotes", '')), ''),
                NULLIF(BTRIM(COALESCE(rms.inv_dietary_notes, '')), '')
              )))
            END AS lower_notes,
            CASE
              WHEN rms.member_rsvp_total > 0 THEN COALESCE(rt.tags, ARRAY[]::text[])
              ELSE COALESCE(lt.tags, ARRAY[]::text[])
            END AS norm_tags,
            COALESCE(
              ARRAY(
                SELECT DISTINCT LOWER(BTRIM(pt))
                FROM unnest(rms.inv_party_tags) AS pt
                WHERE BTRIM(pt) <> ''
              ),
              ARRAY[]::text[]
            ) AS norm_party_tags
          FROM rsvp_member_stats rms
          LEFT JOIN rel_rsvp_tags rt ON rt.rsvp_id = rms.rsvp_id
          LEFT JOIN legacy_rsvp_meal_stats lms ON lms.rsvp_id = rms.rsvp_id
          LEFT JOIN legacy_rsvp_tags lt ON lt.rsvp_id = rms.rsvp_id
        ),
        per_rsvp_dietary_prep AS MATERIALIZED (
          SELECT
            pr.*,
            ARRAY(SELECT t FROM unnest(pr.norm_tags) AS t WHERE t <> 'kids') AS restriction_tags,
            (
              'kids' = ANY(pr.norm_tags)
              OR 'kids' = ANY(pr.norm_party_tags)
              OR pr.lower_notes ~* '\\m(kid|kids|child|children)\\M'
            ) AS has_kids_signal,
            (
              BTRIM(
                REGEXP_REPLACE(
                  REGEXP_REPLACE(
                    pr.lower_notes,
                    '\\m(kid|kids|child|children)(\\s+(meal|meals|menu|option|options))?\\M',
                    '',
                    'gi'
                  ),
                  '[,;|]+',
                  ' ',
                  'g'
                )
              ) <> ''
            ) AS has_restriction_notes
          FROM per_rsvp_prep pr
        ),
        per_rsvp_flags AS MATERIALIZED (
          SELECT
            p."subEventId",
            p.effective_status,
            p.plus_ones,
            p.has_restriction_notes,
            CASE
              WHEN p.effective_status <> 'attending' THEN 0::bigint
              WHEN p.is_relational THEN p.rel_kids_count
              WHEN p.legacy_kids_meals > 0 THEN p.legacy_kids_meals
              WHEN p.has_kids_signal THEN 1::bigint
              ELSE 0::bigint
            END AS rsvp_kids,
            (p.has_restriction_notes OR COALESCE(array_length(p.restriction_tags, 1), 0) > 0) AS has_restriction,
            (
              'gluten-free' = ANY(p.restriction_tags)
              OR 'gf' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(gf|gluten[- ]free|gluten)\\M')
            ) AS gluten_free,
            (
              'vegan' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(vegan)\\M')
            ) AS vegan,
            (
              'vegetarian' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(vegetarian|veg)\\M')
            ) AS raw_vegetarian,
            (
              'dairy-free' = ANY(p.restriction_tags)
              OR 'df' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(df|dairy[- ]free|dairy|lactose)\\M')
            ) AS dairy_free,
            (
              'nut-free' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(nut[- ]free|nut|nuts|peanut|allergy|allergies)\\M')
            ) AS nut_free,
            (
              'halal' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(halal)\\M')
            ) AS halal,
            (
              'kosher' = ANY(p.restriction_tags)
              OR (p.has_restriction_notes AND p.lower_notes ~* '\\m(kosher)\\M')
            ) AS kosher,
            EXISTS (
              SELECT 1
              FROM unnest(p.restriction_tags) AS t
              WHERE t NOT IN ('gluten-free', 'gf', 'vegetarian', 'vegan', 'dairy-free', 'df', 'nut-free')
            ) AS tag_other
          FROM per_rsvp_dietary_prep p
        ),
        per_rsvp_eval AS (
          SELECT
            f."subEventId",
            f.effective_status,
            f.plus_ones,
            f.rsvp_kids,
            f.has_restriction,
            f.gluten_free,
            f.vegan,
            (NOT f.vegan AND f.raw_vegetarian) AS vegetarian,
            f.dairy_free,
            f.nut_free,
            f.halal,
            f.kosher,
            (
              f.tag_other
              OR (
                f.has_restriction_notes
                AND NOT f.gluten_free
                AND NOT f.vegan
                AND NOT f.raw_vegetarian
                AND NOT f.dairy_free
                AND NOT f.nut_free
              )
            ) AS other
          FROM per_rsvp_flags f
        ),
        sub_event_agg AS (
          SELECT
            "subEventId",
            COUNT(*) FILTER (WHERE effective_status = 'attending')::int AS attending_count,
            COALESCE(SUM(plus_ones) FILTER (WHERE effective_status = 'attending'), 0)::int AS attending_plus_ones,
            COUNT(*) FILTER (WHERE effective_status = 'declined')::int AS declined_count,
            COALESCE(SUM(rsvp_kids), 0)::int AS kids_count,
            COUNT(*) FILTER (WHERE effective_status = 'attending' AND has_restriction)::int AS total_with_restrictions,
            COUNT(*) FILTER (WHERE effective_status = 'attending' AND gluten_free)::int AS gluten_free,
            COUNT(*) FILTER (WHERE effective_status = 'attending' AND vegetarian)::int AS vegetarian,
            COUNT(*) FILTER (WHERE effective_status = 'attending' AND vegan)::int AS vegan,
            COUNT(*) FILTER (WHERE effective_status = 'attending' AND dairy_free)::int AS dairy_free,
            COUNT(*) FILTER (WHERE effective_status = 'attending' AND nut_free)::int AS nut_free,
            COUNT(*) FILTER (WHERE effective_status = 'attending' AND halal)::int AS halal,
            COUNT(*) FILTER (WHERE effective_status = 'attending' AND kosher)::int AS kosher,
            COUNT(*) FILTER (WHERE effective_status = 'attending' AND other)::int AS other
          FROM per_rsvp_eval
          GROUP BY "subEventId"
        )
        SELECT
          se."id" AS "subEventId",
          se."title",
          se."isPrivate",
          se."mealOptions",
          se."customQuestions",
          CASE
            WHEN se."isPrivate" THEN COALESCE(pi.invited_count, 0)
            ELSE (SELECT cnt FROM total_invites)
          END::int AS "invitedCount",
          COALESCE(sa.attending_count, 0)::int AS "attendingCount",
          COALESCE(sa.attending_plus_ones, 0)::int AS "attendingPlusOnes",
          COALESCE(sa.declined_count, 0)::int AS "declinedCount",
          COALESCE(sa.kids_count, 0)::int AS "kidsCount",
          COALESCE(sa.total_with_restrictions, 0)::int AS "totalWithRestrictions",
          COALESCE(sa.gluten_free, 0)::int AS "glutenFree",
          COALESCE(sa.vegetarian, 0)::int AS "vegetarian",
          COALESCE(sa.vegan, 0)::int AS "vegan",
          COALESCE(sa.dairy_free, 0)::int AS "dairyFree",
          COALESCE(sa.nut_free, 0)::int AS "nutFree",
          COALESCE(sa.halal, 0)::int AS "halal",
          COALESCE(sa.kosher, 0)::int AS "kosher",
          COALESCE(sa.other, 0)::int AS "other"
        FROM ${subEventTable} se
        LEFT JOIN private_invited pi ON pi."subEventId" = se."id"
        LEFT JOIN sub_event_agg sa ON sa."subEventId" = se."id"
        ORDER BY se."startTime" ASC NULLS LAST, se."createdAt" ASC, se."id" ASC
      `),

      // Query 3: Aggregated meal option counts across relational and legacy RSVPs
      this.client.$queryRaw(Prisma.sql`
        WITH ${filteredInvitesCte},
        rsvp_with_member_flag AS (
          SELECT
            r."id",
            r."subEventId",
            r."status",
            r."mealSelections",
            r."createdAt",
            EXISTS (
              SELECT 1
              FROM ${subEventMemberRsvpTable} mr
              WHERE mr."subEventRsvpId" = r."id"
            ) AS has_member_rsvps
          FROM ${subEventRsvpTable} r
          INNER JOIN filtered_invites fi ON fi."id" = r."invitationCodeId"
        ),
        meal_selections_union AS (
          SELECT
            r."subEventId",
            mr."mealOptionId" AS option_id,
            r."createdAt",
            r."id" AS rsvp_id
          FROM rsvp_with_member_flag r
          INNER JOIN ${subEventMemberRsvpTable} mr
            ON mr."subEventRsvpId" = r."id"
           AND mr."status" = 'attending'
          WHERE r.has_member_rsvps
            AND mr."mealOptionId" IS NOT NULL
            AND mr."mealOptionId" <> ''
          UNION ALL
          SELECT
            r."subEventId",
            BTRIM(sel #>> '{}') AS option_id,
            r."createdAt",
            r."id" AS rsvp_id
          FROM rsvp_with_member_flag r
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(r."mealSelections") = 'array' THEN r."mealSelections"
              ELSE '[]'::jsonb
            END
          ) AS sel
          WHERE NOT r.has_member_rsvps
            AND r."status" = 'attending'
            AND jsonb_typeof(sel) = 'string'
            AND BTRIM(sel #>> '{}') <> ''
        )
        SELECT
          "subEventId",
          option_id AS "optionId",
          COUNT(*)::int AS "count"
        FROM meal_selections_union
        GROUP BY "subEventId", option_id
        ORDER BY "subEventId", MIN("createdAt"), MIN(rsvp_id), option_id
      `),

      // Query 4: Aggregated custom question counts & top-50 text responses per question
      this.client.$queryRaw(Prisma.sql`
        WITH ${filteredInvitesCte},
        sub_event_questions AS (
          SELECT DISTINCT ON (se."id", BTRIM(q.elem ->> 'id'))
            se."id" AS "subEventId",
            BTRIM(q.elem ->> 'id') AS question_id,
            CASE
              WHEN q.elem ->> 'type' = 'choice'
                AND jsonb_typeof(q.elem -> 'options') = 'array'
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(q.elem -> 'options') AS opt
                  WHERE jsonb_typeof(opt) = 'string'
                    AND BTRIM(opt #>> '{}') <> ''
                )
                THEN 'choice'
              ELSE 'text'
            END AS question_type
          FROM ${subEventTable} se
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(se."customQuestions") = 'array' THEN se."customQuestions"
              ELSE '[]'::jsonb
            END
          ) WITH ORDINALITY AS q(elem, ord)
          WHERE jsonb_typeof(q.elem) = 'object'
            AND jsonb_typeof(q.elem -> 'id') = 'string'
            AND BTRIM(q.elem ->> 'id') <> ''
            AND jsonb_typeof(q.elem -> 'prompt') = 'string'
            AND BTRIM(q.elem ->> 'prompt') <> ''
          ORDER BY se."id", BTRIM(q.elem ->> 'id'), q.ord
        ),
        expanded_answers AS (
          SELECT
            r."subEventId",
            r."id" AS rsvp_id,
            r."createdAt",
            r."invitationCodeId",
            COALESCE(NULLIF(fi."guestName", ''), 'Guest') AS guest_name,
            BTRIM(kv.key) AS question_id,
            BTRIM(kv.val #>> '{}') AS answer,
            COALESCE(sq.question_type, 'text') AS question_type
          FROM ${subEventRsvpTable} r
          INNER JOIN filtered_invites fi ON fi."id" = r."invitationCodeId"
          CROSS JOIN LATERAL jsonb_each(
            CASE
              WHEN jsonb_typeof(r."customAnswers") = 'object' THEN r."customAnswers"
              ELSE '{}'::jsonb
            END
          ) AS kv(key, val)
          LEFT JOIN sub_event_questions sq
            ON sq."subEventId" = r."subEventId"
           AND sq.question_id = BTRIM(kv.key)
          WHERE r."status" <> 'declined'
            AND BTRIM(kv.key) <> ''
            AND jsonb_typeof(kv.val) = 'string'
            AND BTRIM(kv.val #>> '{}') <> ''
        ),
        choice_agg AS (
          SELECT
            'choice'::text AS row_type,
            "subEventId",
            question_id AS "questionId",
            answer AS "choiceOption",
            COUNT(*)::int AS "count",
            NULL::jsonb AS "textResponses",
            MIN("createdAt") AS first_seen_at,
            MIN(rsvp_id) AS first_seen_id
          FROM expanded_answers
          WHERE question_type = 'choice'
          GROUP BY "subEventId", question_id, answer
        ),
        ranked_text AS (
          SELECT
            "subEventId",
            question_id,
            "invitationCodeId",
            guest_name,
            answer,
            "createdAt",
            rsvp_id,
            ROW_NUMBER() OVER (
              PARTITION BY "subEventId", question_id
              ORDER BY "createdAt" ASC, rsvp_id ASC
            ) AS rn
          FROM expanded_answers
          WHERE question_type = 'text'
        ),
        text_agg AS (
          SELECT
            'text'::text AS row_type,
            "subEventId",
            question_id AS "questionId",
            NULL::text AS "choiceOption",
            COUNT(*)::int AS "count",
            COALESCE(
              JSONB_AGG(
                JSONB_BUILD_OBJECT(
                  'invitationCodeId', "invitationCodeId",
                  'guestName', guest_name,
                  'answer', answer
                )
                ORDER BY "createdAt" ASC, rsvp_id ASC
              ) FILTER (WHERE rn <= 50),
              '[]'::jsonb
            ) AS "textResponses",
            MIN("createdAt") AS first_seen_at,
            MIN(rsvp_id) AS first_seen_id
          FROM ranked_text
          GROUP BY "subEventId", question_id
        )
        SELECT
          row_type AS "rowType",
          "subEventId",
          "questionId",
          "choiceOption",
          "count",
          "textResponses"
        FROM (
          SELECT * FROM choice_agg
          UNION ALL
          SELECT * FROM text_agg
        ) combined
        ORDER BY "subEventId", first_seen_at ASC, first_seen_id ASC, "questionId" ASC
      `),
    ])) as [
      Array<Record<string, unknown>>,
      Array<Record<string, unknown>>,
      Array<Record<string, unknown>>,
      Array<Record<string, unknown>>,
    ];

    const gRow = globalRows[0] ?? {};
    const globalDietary: RsvpDietaryBreakdown = {
      totalWithRestrictions: Number(gRow.totalWithRestrictions ?? 0),
      glutenFree: Number(gRow.glutenFree ?? 0),
      vegetarian: Number(gRow.vegetarian ?? 0),
      vegan: Number(gRow.vegan ?? 0),
      dairyFree: Number(gRow.dairyFree ?? 0),
      nutFree: Number(gRow.nutFree ?? 0),
      halal: Number(gRow.halal ?? 0),
      kosher: Number(gRow.kosher ?? 0),
      other: Number(gRow.other ?? 0),
      kids: Number(gRow.kids ?? 0),
    };

    const mealCountsBySubEvent = new Map<string, Array<{ optionId: string; count: number }>>();
    for (const row of mealCountRows) {
      const seId = String(row.subEventId ?? '');
      const optionId = String(row.optionId ?? '');
      const count = Number(row.count ?? 0);
      if (!seId || !optionId || count <= 0) continue;
      const list = mealCountsBySubEvent.get(seId) ?? [];
      list.push({ optionId, count });
      mealCountsBySubEvent.set(seId, list);
    }

    const questionRowsBySubEvent = new Map<string, Array<Record<string, unknown>>>();
    for (const row of questionRows) {
      const seId = String(row.subEventId ?? '');
      if (!seId) continue;
      const list = questionRowsBySubEvent.get(seId) ?? [];
      list.push(row);
      questionRowsBySubEvent.set(seId, list);
    }

    const globalMealTotals: GlobalRsvpMealTotal[] = [];
    const globalQuestionBreakdowns: RsvpQuestionBreakdown[] = [];
    const subEventSummaries: SubEventRsvpSummaryItem[] = [];

    for (const seRow of subEventRows) {
      const seId = String(seRow.subEventId ?? '');
      const seTitle = String(seRow.title ?? '');
      const isPrivate = Boolean(seRow.isPrivate);
      const mealOpts = normalizeMealOptions(seRow.mealOptions);
      const customQuestions = normalizeCustomQuestions(seRow.customQuestions);

      const mealCountMap = new Map<string, RsvpMealOptionCount>();
      for (const opt of mealOpts) {
        mealCountMap.set(opt.id, {
          optionId: opt.id,
          label: opt.label,
          dietaryTags: opt.dietaryTags,
          count: 0,
        });
      }
      for (const mc of mealCountsBySubEvent.get(seId) ?? []) {
        const existing = mealCountMap.get(mc.optionId);
        if (existing) {
          existing.count += mc.count;
        } else {
          mealCountMap.set(mc.optionId, {
            optionId: mc.optionId,
            label: mc.optionId,
            dietaryTags: [],
            count: mc.count,
          });
        }
      }

      const questionBreakdownMap = new Map<string, RsvpQuestionBreakdown>();
      for (const q of customQuestions) {
        questionBreakdownMap.set(q.id, {
          subEventId: seId,
          subEventTitle: seTitle,
          questionId: q.id,
          prompt: q.prompt,
          type: q.type,
          totalResponses: 0,
          optionCounts: q.type === 'choice' ? q.options.map((opt) => ({ option: opt, count: 0 })) : [],
          textResponses: [],
        });
      }

      for (const qRow of questionRowsBySubEvent.get(seId) ?? []) {
        const qId = String(qRow.questionId ?? '');
        const count = Number(qRow.count ?? 0);
        if (!qId || count <= 0) continue;

        let qEntry = questionBreakdownMap.get(qId);
        if (!qEntry) {
          qEntry = {
            subEventId: seId,
            subEventTitle: seTitle,
            questionId: qId,
            prompt: qId,
            type: 'text',
            totalResponses: 0,
            optionCounts: [],
            textResponses: [],
          };
          questionBreakdownMap.set(qId, qEntry);
        }

        if (qRow.rowType === 'choice' && qEntry.type === 'choice') {
          const choiceOption = String(qRow.choiceOption ?? '');
          qEntry.totalResponses += count;
          const existingChoice = qEntry.optionCounts.find((c) => c.option === choiceOption);
          if (existingChoice) {
            existingChoice.count += count;
          } else {
            qEntry.optionCounts.push({ option: choiceOption, count });
          }
        } else {
          qEntry.totalResponses += count;
          const rawTextResponses = Array.isArray(qRow.textResponses) ? qRow.textResponses : [];
          for (const item of rawTextResponses) {
            if (!item || typeof item !== 'object') continue;
            const obj = item as Record<string, unknown>;
            if (qEntry.textResponses.length < 50) {
              qEntry.textResponses.push({
                invitationCodeId: String(obj.invitationCodeId ?? ''),
                guestName: String(obj.guestName ?? 'Guest'),
                answer: String(obj.answer ?? ''),
              });
            }
          }
        }
      }

      const invitedCount = Number(seRow.invitedCount ?? 0);
      const attendingCount = Number(seRow.attendingCount ?? 0);
      const attendingPlusOnes = Number(seRow.attendingPlusOnes ?? 0);
      const declinedCount = Number(seRow.declinedCount ?? 0);
      const kidsCount = Number(seRow.kidsCount ?? 0);
      const pendingCount = Math.max(0, invitedCount - attendingCount - declinedCount);
      const attendingHeadcount = attendingCount + attendingPlusOnes;
      const mealCounts = Array.from(mealCountMap.values());
      const questionBreakdowns = Array.from(questionBreakdownMap.values());

      for (const mc of mealCounts) {
        if (mc.count > 0) {
          globalMealTotals.push({
            ...mc,
            subEventId: seId,
            subEventTitle: seTitle,
          });
        }
      }

      for (const qb of questionBreakdowns) {
        if (qb.totalResponses > 0) {
          globalQuestionBreakdowns.push(qb);
        }
      }

      subEventSummaries.push({
        subEventId: seId,
        title: seTitle,
        isPrivate,
        invitedCount,
        attendingCount,
        attendingPlusOnes,
        attendingHeadcount,
        declinedCount,
        pendingCount,
        kidsCount,
        mealCounts,
        dietaryCounts: {
          totalWithRestrictions: Number(seRow.totalWithRestrictions ?? 0),
          glutenFree: Number(seRow.glutenFree ?? 0),
          vegetarian: Number(seRow.vegetarian ?? 0),
          vegan: Number(seRow.vegan ?? 0),
          dairyFree: Number(seRow.dairyFree ?? 0),
          nutFree: Number(seRow.nutFree ?? 0),
          halal: Number(seRow.halal ?? 0),
          kosher: Number(seRow.kosher ?? 0),
          other: Number(seRow.other ?? 0),
          kids: kidsCount,
        },
        questionBreakdowns,
      });
    }

    // Fallback: if no SubEventRsvp meal totals exist, aggregate legacy extraFields.mealSelections in SQL
    if (globalMealTotals.length === 0) {
      const legacyMealRows = (await this.client.$queryRaw(Prisma.sql`
        WITH ${filteredInvitesCte},
        eligible_invites AS (
          SELECT
            fi."id",
            fi."used",
            fi.extra,
            COALESCE(
              NULLIF(fi.extra -> 'attendanceStatus', 'null'::jsonb),
              NULLIF(fi.extra -> 'rsvpStatus', 'null'::jsonb),
              NULLIF(fi.extra -> 'attendance', 'null'::jsonb),
              NULLIF(fi.extra -> 'rsvp', 'null'::jsonb),
              NULLIF(fi.extra -> 'attending', 'null'::jsonb),
              NULLIF(fi.extra -> 'status', 'null'::jsonb)
            ) AS raw_attendance_val
          FROM filtered_invites fi
          WHERE jsonb_typeof(fi.extra -> 'mealSelections') = 'array'
            AND NOT EXISTS (
              SELECT 1
              FROM ${subEventRsvpTable} r
              WHERE r."invitationCodeId" = fi."id"
            )
        ),
        non_declined_invites AS (
          SELECT "id", extra
          FROM eligible_invites
          WHERE NOT (
            (jsonb_typeof(raw_attendance_val) = 'boolean' AND raw_attendance_val = 'false'::jsonb)
            OR (
              jsonb_typeof(raw_attendance_val) = 'string'
              AND LOWER(BTRIM(raw_attendance_val #>> '{}')) IN ('declined', 'no', 'rejected', 'false')
            )
          )
        ),
        expanded_legacy_meals AS (
          SELECT
            ndi."id" AS invite_id,
            e.ord AS entry_ord,
            s.ord AS sel_ord,
            CASE
              WHEN jsonb_typeof(e.entry -> 'subEventId') = 'string' THEN e.entry ->> 'subEventId'
              ELSE 'general'
            END AS sub_event_id,
            CASE
              WHEN jsonb_typeof(e.entry -> 'subEventTitle') = 'string' THEN e.entry ->> 'subEventTitle'
              ELSE 'Reception'
            END AS sub_event_title,
            CASE
              WHEN jsonb_typeof(s.sel -> 'optionId') = 'string' THEN s.sel ->> 'optionId'
              ELSE ''
            END AS raw_option_id,
            CASE
              WHEN jsonb_typeof(s.sel -> 'label') = 'string' THEN s.sel ->> 'label'
              WHEN jsonb_typeof(s.sel -> 'optionId') = 'string' THEN s.sel ->> 'optionId'
              ELSE ''
            END AS label,
            COALESCE(
              ARRAY(
                SELECT dt #>> '{}'
                FROM jsonb_array_elements(
                  CASE
                    WHEN jsonb_typeof(s.sel -> 'dietaryTags') = 'array' THEN s.sel -> 'dietaryTags'
                    ELSE '[]'::jsonb
                  END
                ) WITH ORDINALITY AS t(dt, t_ord)
                WHERE jsonb_typeof(dt) = 'string'
                ORDER BY t.t_ord
              ),
              ARRAY[]::text[]
            ) AS dietary_tags
          FROM non_declined_invites ndi
          CROSS JOIN LATERAL jsonb_array_elements(ndi.extra -> 'mealSelections') WITH ORDINALITY AS e(entry, ord)
          CROSS JOIN LATERAL jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(e.entry) = 'object' AND jsonb_typeof(e.entry -> 'selections') = 'array'
                THEN e.entry -> 'selections'
              ELSE '[]'::jsonb
            END
          ) WITH ORDINALITY AS s(sel, ord)
          WHERE jsonb_typeof(e.entry) = 'object'
            AND jsonb_typeof(s.sel) = 'object'
        ),
        keyed_legacy_meals AS (
          SELECT
            invite_id,
            entry_ord,
            sel_ord,
            sub_event_id,
            sub_event_title,
            COALESCE(NULLIF(raw_option_id, ''), label) AS option_id,
            label,
            dietary_tags
          FROM expanded_legacy_meals
          WHERE label <> ''
        ),
        ranked_legacy_meals AS (
          SELECT
            sub_event_id,
            option_id,
            sub_event_title,
            label,
            dietary_tags,
            COUNT(*) OVER (PARTITION BY sub_event_id, option_id)::int AS meal_count,
            ROW_NUMBER() OVER (
              PARTITION BY sub_event_id, option_id
              ORDER BY invite_id ASC, entry_ord ASC, sel_ord ASC
            ) AS rn,
            MIN(invite_id) OVER (PARTITION BY sub_event_id, option_id) AS first_invite_id,
            MIN(entry_ord) OVER (PARTITION BY sub_event_id, option_id) AS first_entry_ord,
            MIN(sel_ord) OVER (PARTITION BY sub_event_id, option_id) AS first_sel_ord
          FROM keyed_legacy_meals
        )
        SELECT
          sub_event_id AS "subEventId",
          sub_event_title AS "subEventTitle",
          option_id AS "optionId",
          label AS "label",
          dietary_tags AS "dietaryTags",
          meal_count AS "count"
        FROM ranked_legacy_meals
        WHERE rn = 1
        ORDER BY first_invite_id ASC, first_entry_ord ASC, first_sel_ord ASC
      `)) as Array<Record<string, unknown>>;

      for (const row of legacyMealRows) {
        globalMealTotals.push({
          subEventId: String(row.subEventId ?? 'general'),
          subEventTitle: String(row.subEventTitle ?? 'Reception'),
          optionId: String(row.optionId ?? ''),
          label: String(row.label ?? ''),
          dietaryTags: Array.isArray(row.dietaryTags)
            ? row.dietaryTags.filter((t): t is string => typeof t === 'string')
            : [],
          count: Number(row.count ?? 0),
        });
      }
    }

    return {
      global: {
        totalInvitations: Number(gRow.totalInvitations ?? 0),
        attendingHouseholds: Number(gRow.attendingHouseholds ?? 0),
        declinedHouseholds: Number(gRow.declinedHouseholds ?? 0),
        pendingHouseholds: Number(gRow.pendingHouseholds ?? 0),
        attendingHeadcount: Number(gRow.attendingHeadcount ?? 0),
        attendingPlusOnes: Number(gRow.attendingPlusOnes ?? 0),
        declinedHeadcount: Number(gRow.declinedHeadcount ?? 0),
        pendingHeadcount: Number(gRow.pendingHeadcount ?? 0),
        dietary: globalDietary,
        mealTotals: globalMealTotals,
        questionBreakdowns: globalQuestionBreakdowns,
      },
      subEvents: subEventSummaries,
    };
  }

  /**
   * Aggregates global and per-sub-event RSVP headcounts, meal option counts,
   * dietary & kids totals (skipping declined rows), and custom question breakdowns.
   */
  async getRsvpSummary(): Promise<RsvpSummaryResponse> {
    const isStatic = isStaticExportBuild();

    if (!isStatic && typeof this.client?.$queryRaw === 'function') {
      return this.getRsvpSummaryFromPostgres();
    }

    const hasRelationalDelegate = typeof this.client?.householdMember?.findMany === 'function';
    const [invitations, subEvents] = isStatic
      ? (() => {
        const seed = buildArchetypeSeedData('classic');
        return [seed.guests, seed.subEvents] as const;
      })()
      : await Promise.all([
        this.client.invitationCode.findMany({
          where: { isSample: false },
          select: {
            id: true,
            guestName: true,
            used: true,
            isSample: true,
            plusOneAllocations: true,
            plusOneFirstName: true,
            plusOneLastName: true,
            dietaryNotes: true,
            partyTags: true,
            extraFields: true,
            ...(hasRelationalDelegate
              ? {
                members: {
                  orderBy: { displayOrder: 'asc' },
                  select: {
                    id: true,
                    role: true,
                    dietaryNotes: true,
                    tags: true,
                  },
                },
              }
              : {}),
          },
        }),
        this.client.subEvent.findMany({
          orderBy: [{ startTime: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            title: true,
            isPrivate: true,
            mealOptions: true,
            customQuestions: true,
            accesses: {
              where: { invitationCode: { isSample: false } },
              select: { invitationCodeId: true },
            },
            rsvps: {
              where: { invitationCode: { isSample: false } },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              select: {
                id: true,
                invitationCodeId: true,
                status: true,
                plusOneCount: true,
                mealSelections: true,
                dietaryNotes: true,
                customAnswers: true,
                ...(hasRelationalDelegate
                  ? {
                    memberRsvps: {
                      select: {
                        id: true,
                        householdMemberId: true,
                        status: true,
                        mealOptionId: true,
                        dietaryNotes: true,
                      },
                    },
                  }
                  : {}),
              },
            },
          },
        }),
      ]);

    const inviteList: any[] = Array.isArray(invitations)
      ? invitations.filter(
        (inv: any) => (isStatic || !inv?.isSample) && !hasAddressCollectionTag(inv?.partyTags)
      )
      : [];
    const subEventList: any[] = Array.isArray(subEvents) ? subEvents : [];
    const inviteById = new Map<string, any>(inviteList.map((inv) => [inv.id, inv]));
    const allInviteIds = new Set<string>(inviteList.map((inv) => inv.id));

    const rsvpsByInviteId = new Map<string, any[]>();
    for (const se of subEventList) {
      for (const rsvp of se.rsvps || []) {
        if (!allInviteIds.has(rsvp.invitationCodeId)) continue;
        const list = rsvpsByInviteId.get(rsvp.invitationCodeId) || [];
        list.push({ ...rsvp, subEvent: se });
        rsvpsByInviteId.set(rsvp.invitationCodeId, list);
      }
    }

    let attendingHouseholds = 0;
    let declinedHouseholds = 0;
    let pendingHouseholds = 0;
    let attendingHeadcount = 0;
    let attendingPlusOnes = 0;
    let declinedHeadcount = 0;
    let pendingHeadcount = 0;

    const globalDietary = createEmptyDietaryBreakdown();

    for (const inv of inviteList) {
      const guestRsvps = rsvpsByInviteId.get(inv.id) || [];
      let status: 'attending' | 'declined' | 'pending';
      if (guestRsvps.length > 0) {
        const effectiveStatuses = guestRsvps.map((r) => resolveEffectiveSubEventRsvpStatus(r));
        if (effectiveStatuses.includes('attending')) {
          status = 'attending';
        } else if (effectiveStatuses.includes('pending')) {
          status = 'pending';
        } else {
          status = 'declined';
        }
      } else {
        status = getAttendanceStatus(inv);
      }

      const extra = parseExtraFields(inv.extraFields);
      const invMembers: HouseholdMemberDTO[] = Array.isArray(inv.members) ? inv.members : [];
      const invMemberById = new Map<string, HouseholdMemberDTO>(invMembers.map((m) => [m.id, m]));
      const allocatedPlusOnes =
        invMembers.length > 0
          ? Math.max(0, invMembers.length - 1, Number(inv.plusOneAllocations ?? 0) || 0)
          : Math.max(0, Number(inv.plusOneAllocations ?? 0) || 0);

      if (status === 'attending') {
        attendingHouseholds += 1;
        let guestAttendingPlusOnes = 0;
        const attendingEventRsvps = guestRsvps.filter((r) => {
          if (Array.isArray(r.memberRsvps) && r.memberRsvps.length > 0) {
            return r.memberRsvps.some((mr: any) => mr.status === 'attending');
          }
          return r.status === 'attending';
        });
        if (attendingEventRsvps.length > 0) {
          guestAttendingPlusOnes = attendingEventRsvps.reduce((max, r) => {
            if (Array.isArray(r.memberRsvps) && r.memberRsvps.length > 0) {
              const attendingMembersCount = r.memberRsvps.filter(
                (mr: any) => mr.status === 'attending'
              ).length;
              return Math.max(max, Math.max(0, attendingMembersCount - 1));
            }
            return Math.max(max, Math.max(0, Number(r.plusOneCount ?? 0) || 0));
          }, 0);
        } else if (typeof extra.plusOneCount === 'number' && extra.plusOneCount >= 0) {
          guestAttendingPlusOnes = Math.floor(extra.plusOneCount);
        } else if (
          typeof extra.attendingPlusOneCount === 'number' &&
          extra.attendingPlusOneCount >= 0
        ) {
          guestAttendingPlusOnes = Math.floor(extra.attendingPlusOneCount);
        } else if (Array.isArray(extra.plusOneNames)) {
          const validNames = extra.plusOneNames.filter(
            (n): n is string => typeof n === 'string' && Boolean(n.trim())
          );
          if (validNames.length > 0) {
            guestAttendingPlusOnes = validNames.length;
          }
        } else if (
          (typeof inv.plusOneFirstName === 'string' && inv.plusOneFirstName.trim()) ||
          (typeof inv.plusOneLastName === 'string' && inv.plusOneLastName.trim())
        ) {
          guestAttendingPlusOnes = 1;
        }
        attendingPlusOnes += guestAttendingPlusOnes;
        attendingHeadcount += 1 + guestAttendingPlusOnes;
      } else if (status === 'declined') {
        declinedHouseholds += 1;
        declinedHeadcount += 1 + allocatedPlusOnes;
      } else {
        pendingHouseholds += 1;
        pendingHeadcount += 1 + allocatedPlusOnes;
      }

      // Skip declined invitations in global catering & dietary summary
      if (status === 'declined') {
        continue;
      }

      const hasRelationalGuestRsvps = guestRsvps.some(
        (r) => Array.isArray(r.memberRsvps) && r.memberRsvps.length > 0
      );

      if (hasRelationalGuestRsvps && invMembers.length > 0) {
        const attendingMemberIdsAcrossEvents = new Set<string>();
        const memberExtraTags = new Map<string, Set<string>>();
        const memberExtraNotes = new Map<string, string[]>();
        let maxKidsForGuest = 0;

        for (const rsvp of guestRsvps) {
          const mrs: any[] = Array.isArray(rsvp.memberRsvps) ? rsvp.memberRsvps : [];
          const opts = normalizeMealOptions(rsvp.subEvent?.mealOptions);
          const optMap = new Map(opts.map((o) => [o.id, o]));
          let eventKids = 0;

          for (const mr of mrs) {
            if (mr.status !== 'attending') continue;
            attendingMemberIdsAcrossEvents.add(mr.householdMemberId);
            const member = invMemberById.get(mr.householdMemberId);
            const opt = mr.mealOptionId ? optMap.get(mr.mealOptionId) : undefined;
            const isKid =
              member?.role === 'CHILD' ||
              (Array.isArray(member?.tags) &&
                member!.tags.some((t) => t.trim().toLowerCase() === 'kids')) ||
              Boolean(opt && opt.dietaryTags.some((t) => t.trim().toLowerCase() === 'kids'));
            if (isKid) {
              eventKids += 1;
            }
            if (opt) {
              const set = memberExtraTags.get(mr.householdMemberId) ?? new Set<string>();
              opt.dietaryTags.forEach((t) => set.add(t));
              memberExtraTags.set(mr.householdMemberId, set);
            }
            if (typeof mr.dietaryNotes === 'string' && mr.dietaryNotes.trim()) {
              const list = memberExtraNotes.get(mr.householdMemberId) ?? [];
              list.push(mr.dietaryNotes.trim());
              memberExtraNotes.set(mr.householdMemberId, list);
            }
          }
          maxKidsForGuest = Math.max(maxKidsForGuest, eventKids);
        }

        const householdCollectedTags = new Set<string>();
        const householdNotesParts: string[] = [];
        for (const memberId of attendingMemberIdsAcrossEvents) {
          const member = invMemberById.get(memberId);
          if (member?.dietaryNotes && member.dietaryNotes.trim()) {
            householdNotesParts.push(member.dietaryNotes.trim());
          }
          for (const note of memberExtraNotes.get(memberId) ?? []) {
            householdNotesParts.push(note);
          }
          for (const tag of memberExtraTags.get(memberId) ?? []) {
            householdCollectedTags.add(tag.trim().toLowerCase());
          }
        }
        for (const rsvp of guestRsvps) {
          if (rsvp.status === 'declined') continue;
          if (typeof rsvp.dietaryNotes === 'string' && rsvp.dietaryNotes.trim()) {
            householdNotesParts.push(rsvp.dietaryNotes.trim());
          }
        }

        const evalResult = evaluateDietaryEntry(
          householdNotesParts.join('; '),
          Array.from(householdCollectedTags),
          Array.isArray(inv.partyTags) ? inv.partyTags : []
        );

        if (evalResult.hasRestriction) globalDietary.totalWithRestrictions += 1;
        if (evalResult.glutenFree) globalDietary.glutenFree += 1;
        if (evalResult.vegetarian) globalDietary.vegetarian += 1;
        if (evalResult.vegan) globalDietary.vegan += 1;
        if (evalResult.dairyFree) globalDietary.dairyFree += 1;
        if (evalResult.nutFree) globalDietary.nutFree += 1;
        if (evalResult.halal) globalDietary.halal += 1;
        if (evalResult.kosher) globalDietary.kosher += 1;
        if (evalResult.other) globalDietary.other += 1;
        globalDietary.kids += maxKidsForGuest;
        continue;
      }

      const collectedTags = new Set<string>(extractDietaryTags(inv));
      let kidsMealsForGuest = 0;

      for (const rsvp of guestRsvps) {
        if (rsvp.status !== 'attending') continue;
        const opts = normalizeMealOptions(rsvp.subEvent?.mealOptions);
        const optMap = new Map(opts.map((o) => [o.id, o]));
        const selectedMealIds = normalizeMealSelections(rsvp.mealSelections);
        let eventKidsSelections = 0;
        for (const optId of selectedMealIds) {
          const opt = optMap.get(optId);
          if (!opt) continue;
          for (const tag of opt.dietaryTags) {
            const normTag = tag.trim().toLowerCase();
            if (normTag) collectedTags.add(normTag);
          }
          if (opt.dietaryTags.some((t) => t.trim().toLowerCase() === 'kids')) {
            eventKidsSelections += 1;
          }
        }
        kidsMealsForGuest = Math.max(kidsMealsForGuest, eventKidsSelections);
      }

      if (kidsMealsForGuest === 0 && Array.isArray(extra.mealSelections)) {
        for (const entry of extra.mealSelections) {
          if (!entry || typeof entry !== 'object') continue;
          const selections = Array.isArray((entry as Record<string, unknown>).selections)
            ? ((entry as Record<string, unknown>).selections as Array<Record<string, unknown>>)
            : [];
          let eventKids = 0;
          for (const sel of selections) {
            const tags = Array.isArray(sel?.dietaryTags) ? sel.dietaryTags : [];
            if (tags.some((t) => typeof t === 'string' && t.trim().toLowerCase() === 'kids')) {
              eventKids += 1;
            }
          }
          kidsMealsForGuest = Math.max(kidsMealsForGuest, eventKids);
        }
      }

      const combinedNotesParts: string[] = [];
      if (typeof inv.dietaryNotes === 'string' && inv.dietaryNotes.trim()) {
        combinedNotesParts.push(inv.dietaryNotes.trim());
      }
      for (const rsvp of guestRsvps) {
        if (rsvp.status === 'declined') continue;
        if (typeof rsvp.dietaryNotes === 'string' && rsvp.dietaryNotes.trim()) {
          combinedNotesParts.push(rsvp.dietaryNotes.trim());
        }
      }

      const evalResult = evaluateDietaryEntry(
        combinedNotesParts.join('; '),
        Array.from(collectedTags),
        Array.isArray(inv.partyTags) ? inv.partyTags : []
      );

      if (evalResult.hasRestriction) globalDietary.totalWithRestrictions += 1;
      if (evalResult.glutenFree) globalDietary.glutenFree += 1;
      if (evalResult.vegetarian) globalDietary.vegetarian += 1;
      if (evalResult.vegan) globalDietary.vegan += 1;
      if (evalResult.dairyFree) globalDietary.dairyFree += 1;
      if (evalResult.nutFree) globalDietary.nutFree += 1;
      if (evalResult.halal) globalDietary.halal += 1;
      if (evalResult.kosher) globalDietary.kosher += 1;
      if (evalResult.other) globalDietary.other += 1;

      if (kidsMealsForGuest > 0) {
        globalDietary.kids += kidsMealsForGuest;
      } else if (evalResult.hasKidsSignal) {
        globalDietary.kids += 1;
      }
    }

    const globalMealTotals: GlobalRsvpMealTotal[] = [];
    const globalQuestionBreakdowns: RsvpQuestionBreakdown[] = [];
    const subEventSummaries: SubEventRsvpSummaryItem[] = [];

    for (const se of subEventList) {
      const mealOpts = normalizeMealOptions(se.mealOptions);
      const customQuestions = normalizeCustomQuestions(se.customQuestions);
      const rsvps: any[] = (se.rsvps || []).filter((r: any) => allInviteIds.has(r.invitationCodeId));

      const invitedIds = new Set<string>();
      if (se.isPrivate) {
        for (const acc of se.accesses || []) {
          if (allInviteIds.has(acc.invitationCodeId)) {
            invitedIds.add(acc.invitationCodeId);
          }
        }
        for (const rsvp of rsvps) {
          invitedIds.add(rsvp.invitationCodeId);
        }
      } else {
        for (const id of allInviteIds) {
          invitedIds.add(id);
        }
      }

      let seAttendingCount = 0;
      let seAttendingPlusOnes = 0;
      let seDeclinedCount = 0;
      let seKidsCount = 0;
      const seDietary = createEmptyDietaryBreakdown();

      const mealCountMap = new Map<string, RsvpMealOptionCount>();
      for (const opt of mealOpts) {
        mealCountMap.set(opt.id, {
          optionId: opt.id,
          label: opt.label,
          dietaryTags: opt.dietaryTags,
          count: 0,
        });
      }

      const questionBreakdownMap = new Map<string, RsvpQuestionBreakdown>();
      for (const q of customQuestions) {
        questionBreakdownMap.set(q.id, {
          subEventId: se.id,
          subEventTitle: se.title,
          questionId: q.id,
          prompt: q.prompt,
          type: q.type,
          totalResponses: 0,
          optionCounts: q.type === 'choice' ? q.options.map((opt) => ({ option: opt, count: 0 })) : [],
          textResponses: [],
        });
      }

      for (const rsvp of rsvps) {
        const guest = inviteById.get(rsvp.invitationCodeId);
        const guestMembers: HouseholdMemberDTO[] = Array.isArray(guest?.members)
          ? guest.members
          : [];
        const guestMemberById = new Map<string, HouseholdMemberDTO>(
          guestMembers.map((m) => [m.id, m])
        );
        const memberRsvpsList: any[] = Array.isArray(rsvp.memberRsvps) ? rsvp.memberRsvps : [];

        if (memberRsvpsList.length > 0) {
          const attendingMembers = memberRsvpsList.filter((mr) => mr.status === 'attending');
          const allMembersDeclined =
            memberRsvpsList.length > 0 && memberRsvpsList.every((mr) => mr.status === 'declined');

          if (attendingMembers.length > 0) {
            seAttendingCount += 1;
            seAttendingPlusOnes += Math.max(0, attendingMembers.length - 1);

            const rsvpTags: string[] = [];
            const notesParts: string[] = [];
            let rsvpKidsCount = 0;

            for (const mr of attendingMembers) {
              const member = guestMemberById.get(mr.householdMemberId);
              if (member?.dietaryNotes && member.dietaryNotes.trim()) {
                notesParts.push(member.dietaryNotes.trim());
              }
              if (typeof mr.dietaryNotes === 'string' && mr.dietaryNotes.trim()) {
                notesParts.push(mr.dietaryNotes.trim());
              }
              let mealIsKid = false;
              if (mr.mealOptionId) {
                let entry = mealCountMap.get(mr.mealOptionId);
                if (!entry) {
                  entry = {
                    optionId: mr.mealOptionId,
                    label: mr.mealOptionId,
                    dietaryTags: [],
                    count: 0,
                  };
                  mealCountMap.set(mr.mealOptionId, entry);
                }
                entry.count += 1;
                for (const tag of entry.dietaryTags) {
                  rsvpTags.push(tag);
                }
                mealIsKid = entry.dietaryTags.some((t) => t.trim().toLowerCase() === 'kids');
              }
              const memberIsKid =
                member?.role === 'CHILD' ||
                Boolean(
                  Array.isArray(member?.tags) &&
                  member!.tags.some((t) => t.trim().toLowerCase() === 'kids')
                );
              if (mealIsKid || memberIsKid) {
                rsvpKidsCount += 1;
              }
            }

            if (typeof rsvp.dietaryNotes === 'string' && rsvp.dietaryNotes.trim()) {
              notesParts.push(rsvp.dietaryNotes.trim());
            }

            const evalDietary = evaluateDietaryEntry(
              notesParts.join('; '),
              rsvpTags,
              Array.isArray(guest?.partyTags) ? guest.partyTags : []
            );

            if (evalDietary.hasRestriction) seDietary.totalWithRestrictions += 1;
            if (evalDietary.glutenFree) seDietary.glutenFree += 1;
            if (evalDietary.vegetarian) seDietary.vegetarian += 1;
            if (evalDietary.vegan) seDietary.vegan += 1;
            if (evalDietary.dairyFree) seDietary.dairyFree += 1;
            if (evalDietary.nutFree) seDietary.nutFree += 1;
            if (evalDietary.halal) seDietary.halal += 1;
            if (evalDietary.kosher) seDietary.kosher += 1;
            if (evalDietary.other) seDietary.other += 1;
            seDietary.kids += rsvpKidsCount;
            seKidsCount += rsvpKidsCount;
          } else if (allMembersDeclined || rsvp.status === 'declined') {
            seDeclinedCount += 1;
          }
        } else if (rsvp.status === 'attending') {
          seAttendingCount += 1;
          const plusOnes = Math.max(0, Number(rsvp.plusOneCount ?? 0) || 0);
          seAttendingPlusOnes += plusOnes;

          const selectedMeals = normalizeMealSelections(rsvp.mealSelections);
          const rsvpTags: string[] = [];
          let rsvpKidsMeals = 0;

          for (const optId of selectedMeals) {
            if (!optId) continue;
            let entry = mealCountMap.get(optId);
            if (!entry) {
              entry = {
                optionId: optId,
                label: optId,
                dietaryTags: [],
                count: 0,
              };
              mealCountMap.set(optId, entry);
            }
            entry.count += 1;
            for (const tag of entry.dietaryTags) {
              rsvpTags.push(tag);
            }
            if (entry.dietaryTags.some((t) => t.trim().toLowerCase() === 'kids')) {
              rsvpKidsMeals += 1;
            }
          }

          const combinedNotes = [rsvp.dietaryNotes, guest?.dietaryNotes]
            .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()))
            .join('; ');
          const evalDietary = evaluateDietaryEntry(
            combinedNotes,
            rsvpTags,
            Array.isArray(guest?.partyTags) ? guest.partyTags : []
          );

          if (evalDietary.hasRestriction) seDietary.totalWithRestrictions += 1;
          if (evalDietary.glutenFree) seDietary.glutenFree += 1;
          if (evalDietary.vegetarian) seDietary.vegetarian += 1;
          if (evalDietary.vegan) seDietary.vegan += 1;
          if (evalDietary.dairyFree) seDietary.dairyFree += 1;
          if (evalDietary.nutFree) seDietary.nutFree += 1;
          if (evalDietary.halal) seDietary.halal += 1;
          if (evalDietary.kosher) seDietary.kosher += 1;
          if (evalDietary.other) seDietary.other += 1;

          if (rsvpKidsMeals > 0) {
            seDietary.kids += rsvpKidsMeals;
            seKidsCount += rsvpKidsMeals;
          } else if (evalDietary.hasKidsSignal) {
            seDietary.kids += 1;
            seKidsCount += 1;
          }
        } else if (rsvp.status === 'declined') {
          seDeclinedCount += 1;
        }

        if (rsvp.status !== 'declined') {
          const answers = normalizeCustomAnswers(rsvp.customAnswers);
          for (const [qId, ans] of Object.entries(answers)) {
            if (!ans) continue;
            let qEntry = questionBreakdownMap.get(qId);
            if (!qEntry) {
              qEntry = {
                subEventId: se.id,
                subEventTitle: se.title,
                questionId: qId,
                prompt: qId,
                type: 'text',
                totalResponses: 0,
                optionCounts: [],
                textResponses: [],
              };
              questionBreakdownMap.set(qId, qEntry);
            }
            qEntry.totalResponses += 1;
            if (qEntry.type === 'choice') {
              const choiceObj = qEntry.optionCounts.find((c) => c.option === ans);
              if (choiceObj) {
                choiceObj.count += 1;
              } else {
                qEntry.optionCounts.push({ option: ans, count: 1 });
              }
            } else if (qEntry.textResponses.length < 50) {
              qEntry.textResponses.push({
                invitationCodeId: rsvp.invitationCodeId,
                guestName: guest?.guestName || 'Guest',
                answer: ans,
              });
            }
          }
        }
      }

      const invitedCount = invitedIds.size;
      const sePendingCount = Math.max(0, invitedCount - seAttendingCount - seDeclinedCount);
      const seAttendingHeadcount = seAttendingCount + seAttendingPlusOnes;
      const mealCounts = Array.from(mealCountMap.values());
      const questionBreakdowns = Array.from(questionBreakdownMap.values());

      for (const mc of mealCounts) {
        if (mc.count > 0) {
          globalMealTotals.push({
            ...mc,
            subEventId: se.id,
            subEventTitle: se.title,
          });
        }
      }

      for (const qb of questionBreakdowns) {
        if (qb.totalResponses > 0) {
          globalQuestionBreakdowns.push(qb);
        }
      }

      subEventSummaries.push({
        subEventId: se.id,
        title: se.title,
        isPrivate: Boolean(se.isPrivate),
        invitedCount,
        attendingCount: seAttendingCount,
        attendingPlusOnes: seAttendingPlusOnes,
        attendingHeadcount: seAttendingHeadcount,
        declinedCount: seDeclinedCount,
        pendingCount: sePendingCount,
        kidsCount: seKidsCount,
        mealCounts,
        dietaryCounts: seDietary,
        questionBreakdowns,
      });
    }

    // Fallback: if invitations have synced extraFields.mealSelections without SubEventRsvp rows
    if (globalMealTotals.length === 0) {
      const fallbackMeals = new Map<string, GlobalRsvpMealTotal>();
      for (const inv of inviteList) {
        const guestRsvps = rsvpsByInviteId.get(inv.id) || [];
        if (guestRsvps.length > 0) continue;
        if (getAttendanceStatus(inv) === 'declined') continue;
        const extra = parseExtraFields(inv.extraFields);
        if (!Array.isArray(extra.mealSelections)) continue;
        for (const entry of extra.mealSelections) {
          if (!entry || typeof entry !== 'object') continue;
          const eObj = entry as Record<string, unknown>;
          const subEventId = typeof eObj.subEventId === 'string' ? eObj.subEventId : 'general';
          const subEventTitle =
            typeof eObj.subEventTitle === 'string' ? eObj.subEventTitle : 'Reception';
          const selections = Array.isArray(eObj.selections) ? eObj.selections : [];
          for (const sel of selections) {
            if (!sel || typeof sel !== 'object') continue;
            const sObj = sel as Record<string, unknown>;
            const optionId = typeof sObj.optionId === 'string' ? sObj.optionId : '';
            const label = typeof sObj.label === 'string' ? sObj.label : optionId;
            if (!label) continue;
            const tags = Array.isArray(sObj.dietaryTags)
              ? sObj.dietaryTags.filter((t): t is string => typeof t === 'string')
              : [];
            const key = `${subEventId}::${optionId || label}`;
            const existing = fallbackMeals.get(key);
            if (existing) {
              existing.count += 1;
            } else {
              fallbackMeals.set(key, {
                subEventId,
                subEventTitle,
                optionId: optionId || label,
                label,
                dietaryTags: tags,
                count: 1,
              });
            }
          }
        }
      }
      globalMealTotals.push(...fallbackMeals.values());
    }

    return {
      global: {
        totalInvitations: inviteList.length,
        attendingHouseholds,
        declinedHouseholds,
        pendingHouseholds,
        attendingHeadcount,
        attendingPlusOnes,
        declinedHeadcount,
        pendingHeadcount,
        dietary: globalDietary,
        mealTotals: globalMealTotals,
        questionBreakdowns: globalQuestionBreakdowns,
      },
      subEvents: subEventSummaries,
    };
  }

  /**
   * Fetches a single guest's InvitationCode metadata, all SubEvents (with meal options & custom questions),
   * and current SubEventRsvp rows for admin inspection/editing.
   */
  async getAdminInvitationRsvps(invitationCodeId: string): Promise<AdminInvitationRsvpsDetail> {
    if (isStaticExportBuild()) {
      const seed = buildArchetypeSeedData('classic');
      const invite = seed.guests.find((g) => g.id === invitationCodeId);
      if (!invite) {
        throw new ApiError(404, 'Invitation code not found.');
      }
      return {
        invitationCode: {
          id: invite.id,
          code: invite.code,
          guestName: invite.guestName,
          used: Boolean(invite.used),
          plusOneAllocations: invite.plusOneAllocations ?? 0,
          plusOneFirstName: invite.plusOneFirstName ?? null,
          plusOneLastName: invite.plusOneLastName ?? null,
          dietaryNotes: invite.dietaryNotes ?? null,
          extraFields: parseExtraFields(invite.extraFields),
        },
        subEvents: seed.subEvents.map((se) => ({
          id: se.id,
          title: se.title,
          isPrivate: Boolean(se.isPrivate),
          hasAccess:
            !se.isPrivate ||
            se.accesses.some((acc) => acc.invitationCodeId === invitationCodeId),
          mealOptions: normalizeMealOptions(se.mealOptions),
          customQuestions: normalizeCustomQuestions(se.customQuestions),
        })),
        rsvps: seed.subEvents
          .flatMap((se) => se.rsvps)
          .filter((r) => r.invitationCodeId === invitationCodeId)
          .map((r) => ({
            id: r.id,
            subEventId: r.subEventId,
            status: r.status,
            plusOneCount: r.plusOneCount ?? 0,
            plusOneNames: normalizePlusOneNames(r.plusOneNames),
            mealSelections: normalizeMealSelections(r.mealSelections),
            dietaryNotes: r.dietaryNotes ?? null,
            customAnswers: normalizeCustomAnswers(r.customAnswers),
          })),
      };
    }

    const invite = await this.client.invitationCode.findUnique({
      where: { id: invitationCodeId },
    });
    if (!invite) {
      throw new ApiError(404, 'Invitation code not found.');
    }

    const [subEvents, rsvps, dbMembers] = await Promise.all([
      this.client.subEvent.findMany({
        orderBy: [{ startTime: 'asc' }, { createdAt: 'asc' }],
        include: {
          accesses: {
            where: { invitationCodeId },
            select: { id: true },
          },
        },
      }),
      this.client.subEventRsvp.findMany({
        where: { invitationCodeId },
        ...(typeof this.client?.subEventMemberRsvp?.findMany === 'function'
          ? { include: { memberRsvps: true } }
          : {}),
        orderBy: { createdAt: 'asc' },
      }),
      typeof this.client?.householdMember?.findMany === 'function'
        ? this.client.householdMember.findMany({
          where: { invitationCodeId },
          orderBy: { displayOrder: 'asc' },
        })
        : Promise.resolve(undefined),
    ]);

    return {
      invitationCode: {
        id: invite.id,
        code: invite.code,
        guestName: invite.guestName,
        used: Boolean(invite.used),
        plusOneAllocations: invite.plusOneAllocations ?? 0,
        plusOneFirstName: invite.plusOneFirstName ?? null,
        plusOneLastName: invite.plusOneLastName ?? null,
        dietaryNotes: invite.dietaryNotes ?? null,
        extraFields: parseExtraFields(invite.extraFields),
      },
      members: deriveHouseholdMembersFromInvitation({
        ...invite,
        members: Array.isArray(dbMembers) && dbMembers.length > 0 ? dbMembers : undefined,
      }),
      subEvents: (subEvents || []).map((se: any) => ({
        id: se.id,
        title: se.title,
        isPrivate: Boolean(se.isPrivate),
        hasAccess: !se.isPrivate || Boolean(se.accesses && se.accesses.length > 0),
        mealOptions: normalizeMealOptions(se.mealOptions),
        customQuestions: normalizeCustomQuestions(se.customQuestions),
      })),
      rsvps: (rsvps || []).map((r: any) => ({
        id: r.id,
        subEventId: r.subEventId,
        status: r.status,
        plusOneCount: r.plusOneCount ?? 0,
        plusOneNames: normalizePlusOneNames(r.plusOneNames),
        mealSelections: normalizeMealSelections(r.mealSelections),
        dietaryNotes: r.dietaryNotes ?? null,
        customAnswers: normalizeCustomAnswers(r.customAnswers),
        ...(Array.isArray(r.memberRsvps)
          ? { memberRsvps: mapDbMemberRsvps(r.memberRsvps) }
          : {}),
      })),
    };
  }

  /**
   * Computes projected InvitationCode scalar fields and extraFields from an invitation's
   * remaining SubEventRsvp rows without issuing database queries.
   */
  private computeInvitationCodeProjection(
    invite: any,
    dbRsvps: any[],
    options: {
      clearedAll?: boolean;
      overallAttendanceStatus?: 'attending' | 'declined' | 'pending';
      directPlusOneCount?: number;
      directPlusOneNames?: string[];
      preserveInviteDietaryNotes?: boolean;
    },
    now: Date
  ): {
    id: string;
    invite: any;
    prismaData: Record<string, any>;
    used: boolean;
    usedAt: Date | null;
    plusOneAllocations: number | null;
    plusOneFirstName: string | null;
    plusOneLastName: string | null;
    searchNameKeys: string[];
    dietaryNotes: string | null;
    extraFields: Record<string, unknown>;
  } {
    const existingExtra = parseExtraFields(invite.extraFields);
    const existingUsedAt =
      invite.usedAt instanceof Date && !Number.isNaN(invite.usedAt.getTime())
        ? invite.usedAt
        : typeof invite.usedAt === 'string' && invite.usedAt.trim()
          ? (() => {
            const parsed = new Date(invite.usedAt);
            return Number.isNaN(parsed.getTime()) ? null : parsed;
          })()
          : null;

    if (!Array.isArray(dbRsvps) || dbRsvps.length === 0) {
      const cleanedExtraBase: Record<string, unknown> = { ...existingExtra };
      for (const key of SYNCED_RSVP_EXTRA_KEYS) {
        delete cleanedExtraBase[key];
      }
      const emptyBranchMembers: HouseholdMemberDTO[] | null =
        Array.isArray(invite.members) && invite.members.length > 0 ? invite.members : null;
      const cleanedExtra: Record<string, unknown> = emptyBranchMembers
        ? (pruneRsvpDraftForMembers(
          cleanedExtraBase,
          new Set(emptyBranchMembers.map((m) => m.id))
        ) ?? {})
        : cleanedExtraBase;

      if (options.clearedAll || !options.overallAttendanceStatus) {
        const clearedSearchNameKeys = computeGuestSearchNameKeys({
          guestName: invite.guestName,
          plusOneFirstName: null,
          plusOneLastName: null,
          members: emptyBranchMembers,
        });
        const prismaData = {
          used: false,
          usedAt: null,
          plusOneFirstName: null,
          plusOneLastName: null,
          searchNameKeys: clearedSearchNameKeys,
          extraFields: cleanedExtra,
        };
        return {
          id: invite.id,
          invite,
          prismaData,
          used: false,
          usedAt: null,
          plusOneAllocations: invite.plusOneAllocations ?? null,
          plusOneFirstName: null,
          plusOneLastName: null,
          searchNameKeys: clearedSearchNameKeys,
          dietaryNotes: invite.dietaryNotes ?? null,
          extraFields: cleanedExtra,
        };
      }

      const directStatus = options.overallAttendanceStatus;
      const directPlusOnes =
        directStatus === 'attending' ? Math.max(0, options.directPlusOneCount ?? 0) : 0;
      const directNames =
        directPlusOnes > 0
          ? normalizePlusOneNames(options.directPlusOneNames).slice(0, directPlusOnes)
          : [];
      let nextFirst = invite.plusOneFirstName ?? null;
      let nextLast = invite.plusOneLastName ?? null;
      if (directStatus !== 'attending' || directPlusOnes === 0) {
        nextFirst = null;
        nextLast = null;
      } else if (directNames.length > 0) {
        const split = splitFullName(directNames[0]);
        nextFirst = split.firstName;
        nextLast = split.lastName;
      }

      const isResponded = directStatus === 'attending' || directStatus === 'declined';
      const nextUsedAt = isResponded ? (existingUsedAt ?? now) : null;
      const nextPlusOneAllocations = Math.max(invite.plusOneAllocations ?? 0, directPlusOnes);
      const nextExtraFields: Record<string, unknown> = {
        ...cleanedExtra,
        attendanceStatus: directStatus,
        plusOneCount: directPlusOnes,
        plusOneNames: directNames,
      };
      const directSearchNameKeys = computeGuestSearchNameKeys({
        guestName: invite.guestName,
        plusOneFirstName: nextFirst,
        plusOneLastName: nextLast,
        members: emptyBranchMembers,
      });
      const prismaData = {
        used: isResponded,
        usedAt: nextUsedAt,
        plusOneAllocations: nextPlusOneAllocations,
        plusOneFirstName: nextFirst,
        plusOneLastName: nextLast,
        searchNameKeys: directSearchNameKeys,
        extraFields: nextExtraFields,
      };
      return {
        id: invite.id,
        invite,
        prismaData,
        used: isResponded,
        usedAt: nextUsedAt,
        plusOneAllocations: nextPlusOneAllocations,
        plusOneFirstName: nextFirst,
        plusOneLastName: nextLast,
        searchNameKeys: directSearchNameKeys,
        dietaryNotes: invite.dietaryNotes ?? null,
        extraFields: nextExtraFields,
      };
    }

    const hasAttending = dbRsvps.some((r: any) => r.status === 'attending');
    const hasPending = dbRsvps.some((r: any) => r.status === 'pending');
    const attendanceStatus: 'attending' | 'declined' | 'pending' = hasAttending
      ? 'attending'
      : hasPending
        ? 'pending'
        : 'declined';
    const hasResponded = attendanceStatus === 'attending' || attendanceStatus === 'declined';

    const maxAttendingPlusOnes = dbRsvps.reduce(
      (max: number, r: any) =>
        r.status === 'attending' ? Math.max(max, Math.max(0, r.plusOneCount ?? 0)) : max,
      0
    );

    const collectedPlusOneNames: string[] = [];
    for (const r of dbRsvps) {
      if (r.status !== 'attending' || (r.plusOneCount ?? 0) <= 0) continue;
      const names = normalizePlusOneNames(r.plusOneNames).slice(0, r.plusOneCount);
      for (const name of names) {
        if (name && !collectedPlusOneNames.includes(name)) {
          collectedPlusOneNames.push(name);
        }
      }
    }

    const inviteMembers: HouseholdMemberDTO[] | null =
      Array.isArray(invite.members) && invite.members.length > 0 ? invite.members : null;
    const rosterCompanions = inviteMembers
      ? inviteMembers.filter((m) => m.role !== 'PRIMARY')
      : [];
    const namedRosterCompanions = rosterCompanions.filter(
      (c) => !isPlaceholderPlusOneName(c.fullName)
    );
    const memberById = inviteMembers
      ? new Map<string, HouseholdMemberDTO>(inviteMembers.map((m) => [m.id, m]))
      : null;

    let nextFirstName: string | null = invite.plusOneFirstName ?? null;
    let nextLastName: string | null = invite.plusOneLastName ?? null;
    let syncedPlusOneNames: string[] = collectedPlusOneNames;

    if (maxAttendingPlusOnes === 0) {
      if (namedRosterCompanions.length > 0) {
        nextFirstName = namedRosterCompanions[0].firstName ?? null;
        nextLastName = namedRosterCompanions[0].lastName ?? null;
        syncedPlusOneNames = namedRosterCompanions.map((c) => c.fullName);
      } else {
        nextFirstName = null;
        nextLastName = null;
        syncedPlusOneNames = [];
      }
    } else if (collectedPlusOneNames.length > 0) {
      const split = splitFullName(collectedPlusOneNames[0]);
      nextFirstName = split.firstName;
      nextLastName = split.lastName;
    } else if (namedRosterCompanions.length > 0) {
      nextFirstName = namedRosterCompanions[0].firstName ?? null;
      nextLastName = namedRosterCompanions[0].lastName ?? null;
      syncedPlusOneNames = namedRosterCompanions.map((c) => c.fullName);
    } else {
      const fallbackExisting = [nextFirstName, nextLastName].filter(Boolean).join(' ').trim();
      if (fallbackExisting) {
        syncedPlusOneNames = [fallbackExisting];
      }
    }

    const activeNotesList: string[] = [];
    const seenNotesLower = new Set<string>();
    for (const r of dbRsvps) {
      if (r.status === 'declined') continue;
      const rawNote: string = typeof r.dietaryNotes === 'string' ? r.dietaryNotes.trim() : '';
      if (!rawNote) continue;
      for (const seg of rawNote.split(';').map((s: string) => s.trim()).filter(Boolean)) {
        if (!seenNotesLower.has(seg.toLowerCase())) {
          seenNotesLower.add(seg.toLowerCase());
          activeNotesList.push(seg);
        }
      }
    }
    let nextDietaryNotes: string | null = invite.dietaryNotes ?? null;
    if (!options.preserveInviteDietaryNotes && activeNotesList.length > 0) {
      const existingSegments =
        typeof invite.dietaryNotes === 'string'
          ? invite.dietaryNotes
            .split(';')
            .map((s: string) => s.trim())
            .filter(Boolean)
          : [];
      const existingLowerSet = new Set(existingSegments.map((s: string) => s.toLowerCase()));
      const sameTokenSet =
        existingLowerSet.size === seenNotesLower.size &&
        Array.from(seenNotesLower).every((tok) => existingLowerSet.has(tok));
      nextDietaryNotes = sameTokenSet ? existingSegments.join('; ') : activeNotesList.join('; ');
    }

    const dietaryTagSet = new Set<string>();
    const structuredMeals: Array<{
      subEventId: string;
      subEventTitle: string;
      selections: Array<{
        attendee: string;
        optionId: string;
        label: string;
        dietaryTags: string[];
      }>;
    }> = [];
    const structuredAnswers: Array<{
      subEventId: string;
      subEventTitle: string;
      answers: Array<{
        questionId: string;
        prompt: string;
        answer: string;
      }>;
    }> = [];
    const eventRsvps: Array<{
      subEventId: string;
      subEventTitle: string;
      status: 'attending' | 'declined' | 'pending';
      plusOneCount: number;
    }> = [];

    for (const r of dbRsvps) {
      const evtTitle = r.subEvent?.title || 'Event';
      eventRsvps.push({
        subEventId: r.subEventId,
        subEventTitle: evtTitle,
        status: r.status,
        plusOneCount: r.plusOneCount ?? 0,
      });

      if (r.status !== 'attending') continue;

      const rMeals = normalizeMealSelections(r.mealSelections);
      const rAnswers = normalizeCustomAnswers(r.customAnswers);
      const rMemberRsvps = Array.isArray(r.memberRsvps) ? r.memberRsvps : null;
      const hasMemberMeals =
        Boolean(rMemberRsvps) &&
        rMemberRsvps!.some((mr: any) => mr.status === 'attending' && Boolean(mr.mealOptionId));
      const hasMeals = rMeals.some(Boolean) || hasMemberMeals;
      const answerEntries = Object.entries(rAnswers);

      if (!hasMeals && answerEntries.length === 0) {
        continue;
      }

      const { optMap, qMap } = getCachedSubEventPromptMaps(r.subEvent);
      const rNames = hasMeals ? normalizePlusOneNames(r.plusOneNames) : [];

      if (hasMemberMeals && memberById && rMemberRsvps) {
        const resolvedSelections: Array<{
          attendee: string;
          optionId: string;
          label: string;
          dietaryTags: string[];
        }> = [];
        for (const mr of rMemberRsvps) {
          if (mr.status !== 'attending' || !mr.mealOptionId) continue;
          const opt = optMap.get(mr.mealOptionId);
          const label = opt?.label || mr.mealOptionId;
          const tags = opt?.dietaryTags ?? [];
          tags.forEach((tag) => dietaryTagSet.add(tag));
          const m = memberById.get(mr.householdMemberId);
          const attendee =
            m && !isPlaceholderPlusOneName(m.fullName)
              ? m.fullName
              : invite.guestName || 'Guest';
          resolvedSelections.push({
            attendee,
            optionId: mr.mealOptionId,
            label,
            dietaryTags: tags,
          });
        }
        if (resolvedSelections.length > 0) {
          structuredMeals.push({
            subEventId: r.subEventId,
            subEventTitle: evtTitle,
            selections: resolvedSelections,
          });
        }
      } else if (hasMeals) {
        const resolvedSelections: Array<{
          attendee: string;
          optionId: string;
          label: string;
          dietaryTags: string[];
        }> = [];

        rMeals.forEach((optId, idx) => {
          if (!optId) return;
          const opt = optMap.get(optId);
          const label = opt?.label || optId;
          const tags = opt?.dietaryTags ?? [];
          tags.forEach((tag) => dietaryTagSet.add(tag));
          const attendee =
            idx === 0
              ? invite.guestName || 'Primary Guest'
              : rNames[idx - 1] || syncedPlusOneNames[idx - 1] || `Plus-One #${idx}`;
          resolvedSelections.push({
            attendee,
            optionId: optId,
            label,
            dietaryTags: tags,
          });
        });

        if (resolvedSelections.length > 0) {
          structuredMeals.push({
            subEventId: r.subEventId,
            subEventTitle: evtTitle,
            selections: resolvedSelections,
          });
        }
      }

      if (answerEntries.length > 0) {
        const resolvedAnswers: Array<{
          questionId: string;
          prompt: string;
          answer: string;
        }> = [];

        for (const [qId, ans] of answerEntries) {
          if (!ans) continue;
          const q = qMap.get(qId);
          resolvedAnswers.push({
            questionId: qId,
            prompt: q?.prompt || qId,
            answer: ans,
          });
        }

        if (resolvedAnswers.length > 0) {
          structuredAnswers.push({
            subEventId: r.subEventId,
            subEventTitle: evtTitle,
            answers: resolvedAnswers,
          });
        }
      }
    }

    const mealSummary = structuredMeals
      .map((entry) => {
        const inner = entry.selections
          .map((sel) =>
            sel.dietaryTags.length > 0
              ? `${sel.attendee}: ${sel.label} (${sel.dietaryTags.join(', ')})`
              : `${sel.attendee}: ${sel.label}`
          )
          .join('; ');
        return structuredMeals.length > 1 ? `${entry.subEventTitle} — ${inner}` : inner;
      })
      .join(' | ');

    const customAnswersSummary = structuredAnswers
      .map((entry) => {
        const inner = entry.answers
          .map((ans) => `${ans.prompt}: ${ans.answer}`)
          .join('; ');
        return structuredAnswers.length > 1 ? `${entry.subEventTitle} — ${inner}` : inner;
      })
      .join(' | ');

    const cleanedExtraBase: Record<string, unknown> = { ...existingExtra };
    for (const key of SYNCED_RSVP_EXTRA_KEYS) {
      delete cleanedExtraBase[key];
    }
    const cleanedExtra: Record<string, unknown> = inviteMembers
      ? (pruneRsvpDraftForMembers(
        cleanedExtraBase,
        new Set(inviteMembers.map((m) => m.id))
      ) ?? {})
      : cleanedExtraBase;

    const nextUsedAt = hasResponded ? (existingUsedAt ?? now) : null;
    const nextPlusOneAllocations = inviteMembers
      ? rosterCompanions.length
      : Math.max(invite.plusOneAllocations ?? 0, maxAttendingPlusOnes);
    const nextExtraFields: Record<string, unknown> = {
      ...cleanedExtra,
      attendanceStatus,
      plusOneCount: maxAttendingPlusOnes,
      plusOneNames: syncedPlusOneNames,
      dietaryTags: Array.from(dietaryTagSet),
      mealSelections: structuredMeals,
      mealSummary,
      customAnswers: structuredAnswers,
      customAnswersSummary,
      eventRsvps,
    };
    const nextSearchNameKeys = computeGuestSearchNameKeys({
      guestName: invite.guestName,
      plusOneFirstName: nextFirstName,
      plusOneLastName: nextLastName,
      members: inviteMembers,
    });
    const prismaData = {
      used: hasResponded,
      usedAt: nextUsedAt,
      plusOneAllocations: nextPlusOneAllocations,
      plusOneFirstName: nextFirstName,
      plusOneLastName: nextLastName,
      searchNameKeys: nextSearchNameKeys,
      dietaryNotes: nextDietaryNotes,
      extraFields: nextExtraFields,
    };

    return {
      id: invite.id,
      invite,
      prismaData,
      used: hasResponded,
      usedAt: nextUsedAt,
      plusOneAllocations: nextPlusOneAllocations,
      plusOneFirstName: nextFirstName,
      plusOneLastName: nextLastName,
      searchNameKeys: nextSearchNameKeys,
      dietaryNotes: nextDietaryNotes,
      extraFields: nextExtraFields,
    };
  }

  /**
   * Applies computed InvitationCode RSVP projections via a single-statement parameterized
   * VALUES update on PostgreSQL, falling back to per-record Prisma updates on mocked clients.
   */
  private async applyBulkInvitationCodeProjections(
    tx: any,
    planned: Array<ReturnType<SubEventService['computeInvitationCodeProjection']>>,
    now: Date
  ): Promise<any[]> {
    if (planned.length === 0) {
      return [];
    }

    if (typeof tx?.$executeRaw === 'function' && typeof tx?.$queryRaw === 'function') {
      const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));
      const updatedAtIso = now.toISOString();
      const maxRowsPerStatement = 5000;

      for (let offset = 0; offset < planned.length; offset += maxRowsPerStatement) {
        const chunk = planned.slice(offset, offset + maxRowsPerStatement);
        const rows = chunk.map((u) => {
          const usedAtIso = u.usedAt ? u.usedAt.toISOString() : null;
          const extraFieldsJson = JSON.stringify(u.extraFields ?? {});
          return Prisma.sql`(
            ${u.id}::text,
            ${u.used}::boolean,
            ${usedAtIso}::text,
            ${u.plusOneAllocations}::integer,
            ${u.plusOneFirstName}::text,
            ${u.plusOneLastName}::text,
            ${u.searchNameKeys}::text[],
            ${u.dietaryNotes}::text,
            ${extraFieldsJson}::jsonb
          )`;
        });
        const values = Prisma.join(rows, ', ');

        await tx.$executeRaw(Prisma.sql`
          UPDATE ${invitationCodeTable} AS t
          SET
            "used" = v."used",
            "usedAt" = CASE
              WHEN v."usedAtIso" IS NULL THEN NULL
              ELSE (v."usedAtIso"::timestamptz AT TIME ZONE 'UTC')
            END,
            "plusOneAllocations" = v."plusOneAllocations",
            "plusOneFirstName" = v."plusOneFirstName",
            "plusOneLastName" = v."plusOneLastName",
            "searchNameKeys" = v."searchNameKeys",
            "dietaryNotes" = v."dietaryNotes",
            "extraFields" = v."extraFields",
            "updatedAt" = (${updatedAtIso}::timestamptz AT TIME ZONE 'UTC')
          FROM (VALUES ${values}) AS v(
            "id",
            "used",
            "usedAtIso",
            "plusOneAllocations",
            "plusOneFirstName",
            "plusOneLastName",
            "searchNameKeys",
            "dietaryNotes",
            "extraFields"
          )
          WHERE t."id" = v."id"
        `);
      }

      return planned.map((u) => ({
        ...u.invite,
        ...u.prismaData,
        updatedAt: now,
      }));
    }

    const updatedRecords: any[] = [];
    for (const u of planned) {
      const updated = await tx.invitationCode.update({
        where: { id: u.id },
        data: u.prismaData,
      });
      updatedRecords.push(updated);
    }
    return updatedRecords;
  }

  /**
   * Recomputes and updates InvitationCode fields + extraFields from remaining SubEventRsvp rows
   * inside an active Prisma transaction, and writes a SnapshotVersion audit record.
   */
  private async syncInvitationCodeFromDbRsvps(
    tx: any,
    invite: any,
    options: {
      clearedAll?: boolean;
      overallAttendanceStatus?: 'attending' | 'declined' | 'pending';
      directPlusOneCount?: number;
      directPlusOneNames?: string[];
      author: string;
      skipIndividualAudit?: boolean;
    },
    prefetchedDbRsvps?: any[]
  ) {
    const now = new Date();
    const dbRsvps =
      prefetchedDbRsvps !== undefined
        ? prefetchedDbRsvps
        : await tx.subEventRsvp.findMany({
          where: { invitationCodeId: invite.id },
          include: { subEvent: true },
          orderBy: { createdAt: 'asc' },
        });

    const projection = this.computeInvitationCodeProjection(invite, dbRsvps, options, now);
    const updated = await tx.invitationCode.update({
      where: { id: invite.id },
      data: projection.prismaData,
    });

    if (!options.skipIndividualAudit) {
      await createAuditSnapshot('InvitationCode', updated.id, updated, options.author, tx);
    }

    return updated;
  }

  /**
   * Resynchronizes InvitationCode RSVP projections (extraFields, plusOne columns, dietaryNotes)
   * for a set of invitation IDs inside an active Prisma transaction after SubEvent menu/question
   * updates or SubEvent deletion.
   */
  async resyncInvitationCodesByIds(
    invitationCodeIds: string[],
    author: string = 'Admin',
    options?: { preserveInviteDietaryNotes?: boolean }
  ) {
    const uniqueIds = Array.from(new Set(invitationCodeIds.filter(Boolean)));
    const hasRawProjectionSupport =
      typeof this.client?.$executeRaw === 'function' &&
      typeof this.client?.$queryRaw === 'function';

    const canLoadInvites =
      typeof this.client?.invitationCode?.findMany === 'function' ||
      (uniqueIds.length === 1 && typeof this.client?.invitationCode?.findUnique === 'function');

    if (
      uniqueIds.length === 0 ||
      !canLoadInvites ||
      (!hasRawProjectionSupport &&
        (typeof this.client?.invitationCode?.update !== 'function' ||
          typeof this.client?.subEventRsvp?.findMany !== 'function'))
    ) {
      return [];
    }

    const invites =
      typeof this.client?.invitationCode?.findMany === 'function'
        ? await this.client.invitationCode.findMany({
          where: { id: { in: uniqueIds } },
        })
        : await this.client.invitationCode
          .findUnique({ where: { id: uniqueIds[0] } })
          .then((row: any) => (row ? [row] : []));
    if (!Array.isArray(invites) || invites.length === 0) {
      return [];
    }

    const rsvpsByInviteId = new Map<string, any[]>();
    const allLoadedRsvps: any[] = [];

    if (hasRawProjectionSupport) {
      const householdMemberTable = Prisma.raw(qualifyPostgresTable('HouseholdMember'));
      const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
      const subEventMemberRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventMemberRsvp'));
      const subEventTable = Prisma.raw(qualifyPostgresTable('SubEvent'));
      const inviteById = new Map<string, any>(invites.map((inv: any) => [inv.id, inv]));

      const joinedPayloads = await this.client.$queryRaw(Prisma.sql`
        WITH members_by_inv AS (
          SELECT
            hm."invitationCodeId",
            jsonb_agg(
              jsonb_build_object(
                'id', hm."id",
                'invitationCodeId', hm."invitationCodeId",
                'fullName', hm."fullName",
                'firstName', hm."firstName",
                'lastName', hm."lastName",
                'role', hm."role",
                'email', hm."email",
                'phone', hm."phone",
                'dietaryNotes', hm."dietaryNotes",
                'tags', hm."tags",
                'displayOrder', hm."displayOrder",
                'seatNumber', hm."seatNumber"
              )
              ORDER BY hm."displayOrder" ASC, hm."id" ASC
            ) AS "membersJson"
          FROM ${householdMemberTable} hm
          WHERE hm."invitationCodeId" = ANY(${uniqueIds}::text[])
          GROUP BY hm."invitationCodeId"
        ),
        rsvps_by_inv AS (
          SELECT
            r."invitationCodeId",
            jsonb_agg(
              jsonb_build_object(
                'id', r."id",
                'subEventId', r."subEventId",
                'invitationCodeId', r."invitationCodeId",
                'status', r."status",
                'plusOneCount', r."plusOneCount",
                'dietaryNotes', r."dietaryNotes",
                'mealSelections', r."mealSelections",
                'customAnswers', r."customAnswers",
                'plusOneNames', r."plusOneNames",
                'createdAt', r."createdAt",
                'subEventTitle', s."title",
                'subEventMealOptions', s."mealOptions",
                'subEventCustomQuestions', s."customQuestions",
                'memberRsvps', COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      'id', mr."id",
                      'subEventRsvpId', mr."subEventRsvpId",
                      'householdMemberId', mr."householdMemberId",
                      'status', mr."status",
                      'mealOptionId', mr."mealOptionId",
                      'dietaryNotes', mr."dietaryNotes"
                    )
                    ORDER BY mr."createdAt" ASC, mr."id" ASC
                  )
                  FROM ${subEventMemberRsvpTable} mr
                  WHERE mr."subEventRsvpId" = r."id"
                ), '[]'::jsonb)
              )
              ORDER BY r."createdAt" ASC, r."id" ASC
            ) AS "rsvpsJson"
          FROM ${subEventRsvpTable} r
          LEFT JOIN ${subEventTable} s ON s."id" = r."subEventId"
          WHERE r."invitationCodeId" = ANY(${uniqueIds}::text[])
          GROUP BY r."invitationCodeId"
        )
        SELECT
          u.inv_id AS "invitationCodeId",
          m."membersJson",
          rv."rsvpsJson"
        FROM unnest(${uniqueIds}::text[]) AS u(inv_id)
        LEFT JOIN members_by_inv m ON m."invitationCodeId" = u.inv_id
        LEFT JOIN rsvps_by_inv rv ON rv."invitationCodeId" = u.inv_id
        WHERE m."membersJson" IS NOT NULL OR rv."rsvpsJson" IS NOT NULL
      `);

      const subEventRefById = new Map<string, Record<string, unknown>>();
      for (const payload of Array.isArray(joinedPayloads) ? joinedPayloads : []) {
        const inv = inviteById.get(payload.invitationCodeId);
        if (inv && Array.isArray(payload.membersJson) && payload.membersJson.length > 0) {
          inv.members = payload.membersJson;
        }
        if (Array.isArray(payload.rsvpsJson) && payload.rsvpsJson.length > 0) {
          const list: any[] = [];
          for (const row of payload.rsvpsJson) {
            let subEventRef = subEventRefById.get(row.subEventId);
            if (!subEventRef) {
              subEventRef = {
                id: row.subEventId,
                title: row.subEventTitle,
                mealOptions: row.subEventMealOptions,
                customQuestions: row.subEventCustomQuestions,
              };
              subEventRefById.set(row.subEventId, subEventRef);
            }
            const rsvpObj: Record<string, unknown> = {
              id: row.id,
              subEventId: row.subEventId,
              invitationCodeId: row.invitationCodeId,
              status: row.status,
              plusOneCount: row.plusOneCount,
              dietaryNotes: row.dietaryNotes,
              mealSelections: row.mealSelections,
              customAnswers: row.customAnswers,
              plusOneNames: row.plusOneNames,
              createdAt: row.createdAt,
              subEvent: subEventRef,
            };
            if (Array.isArray(row.memberRsvps) && row.memberRsvps.length > 0) {
              rsvpObj.memberRsvps = row.memberRsvps;
            }
            list.push(rsvpObj);
            allLoadedRsvps.push(rsvpObj);
          }
          rsvpsByInviteId.set(payload.invitationCodeId, list);
        }
      }
    } else {
      if (typeof this.client?.householdMember?.findMany === 'function') {
        const allMembers = await this.client.householdMember.findMany({
          where: { invitationCodeId: { in: uniqueIds } },
          orderBy: { displayOrder: 'asc' },
        });
        if (Array.isArray(allMembers) && allMembers.length > 0) {
          const membersByInv = new Map<string, HouseholdMemberDTO[]>();
          for (const m of allMembers) {
            if (!m.invitationCodeId) continue;
            const list = membersByInv.get(m.invitationCodeId) ?? [];
            list.push(m);
            membersByInv.set(m.invitationCodeId, list);
          }
          for (const inv of invites) {
            const mList = membersByInv.get(inv.id);
            if (mList && mList.length > 0) {
              inv.members = mList;
            }
          }
        }
      }

      const allRsvps = await this.client.subEventRsvp.findMany({
        where: { invitationCodeId: { in: uniqueIds } },
        include: { subEvent: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });

      for (const rsvp of Array.isArray(allRsvps) ? allRsvps : []) {
        const invId =
          rsvp.invitationCodeId ?? (uniqueIds.length === 1 ? uniqueIds[0] : undefined);
        if (!invId) continue;
        const list = rsvpsByInviteId.get(invId) ?? [];
        list.push(rsvp);
        allLoadedRsvps.push(rsvp);
        rsvpsByInviteId.set(invId, list);
      }

      if (
        allLoadedRsvps.length > 0 &&
        typeof this.client?.subEventMemberRsvp?.findMany === 'function'
      ) {
        const rsvpIds = allLoadedRsvps.map((r) => r.id).filter(Boolean);
        if (rsvpIds.length > 0) {
          const memberRows = await this.client.subEventMemberRsvp.findMany({
            where: { subEventRsvpId: { in: rsvpIds } },
          });
          if (Array.isArray(memberRows) && memberRows.length > 0) {
            const mrByRsvp = new Map<string, any[]>();
            for (const mr of memberRows) {
              const list = mrByRsvp.get(mr.subEventRsvpId) ?? [];
              list.push(mr);
              mrByRsvp.set(mr.subEventRsvpId, list);
            }
            for (const r of allLoadedRsvps) {
              const mrs = mrByRsvp.get(r.id);
              if (mrs && mrs.length > 0) {
                r.memberRsvps = mrs;
              }
            }
          }
        }
      }
    }

    const now = new Date();
    const planned = invites.map((invite: any) =>
      this.computeInvitationCodeProjection(
        invite,
        rsvpsByInviteId.get(invite.id) ?? [],
        {
          clearedAll: false,
          preserveInviteDietaryNotes: options?.preserveInviteDietaryNotes,
        },
        now
      )
    );

    const updatedRecords = await this.applyBulkInvitationCodeProjections(
      this.client,
      planned,
      now
    );

    if (updatedRecords.length > 0) {
      if (typeof this.client?.snapshotVersion?.createMany === 'function') {
        await createBatchAuditSnapshots('InvitationCode', updatedRecords, author, this.client);
      } else if (typeof this.client?.snapshotVersion?.create === 'function') {
        for (const rec of updatedRecords) {
          await createAuditSnapshot('InvitationCode', rec.id, rec, author, this.client);
        }
      }
    }

    return updatedRecords;
  }

  /**
   * Admin override to upsert or clear per-event RSVPs for a single guest without
   * guest cookies or public RSVP deadline restrictions. Syncs InvitationCode and SnapshotVersion.
   */
  async adminUpdateInvitationRsvps(
    input: AdminSingleGuestRsvpOverrideDTO,
    author: string = 'Admin'
  ) {
    const invite = await this.client.invitationCode.findUnique({
      where: { id: input.invitationCodeId },
    });
    if (!invite) {
      throw new ApiError(404, 'Invitation code not found.');
    }

    const [subEvents, dbMembers] = await Promise.all([
      this.client.subEvent.findMany({
        orderBy: [{ startTime: 'asc' }, { createdAt: 'asc' }],
        include: {
          accesses: {
            where: { invitationCodeId: invite.id },
            select: { id: true },
          },
        },
      }),
      typeof this.client?.householdMember?.findMany === 'function'
        ? this.client.householdMember.findMany({
          where: { invitationCodeId: invite.id },
          orderBy: { displayOrder: 'asc' },
        })
        : Promise.resolve(undefined),
    ]);
    const subEventMap = new Map<string, any>((subEvents || []).map((se: any) => [se.id, se]));
    const householdMembers = deriveHouseholdMembersFromInvitation({
      ...invite,
      members: Array.isArray(dbMembers) && dbMembers.length > 0 ? dbMembers : undefined,
    });
    const memberById = new Map<string, HouseholdMemberDTO>(
      householdMembers.map((m) => [m.id, m])
    );

    const items = input.rsvps ?? [];
    for (const item of items) {
      const se = subEventMap.get(item.subEventId);
      if (!se) {
        throw new ApiError(404, `Sub-event with ID ${item.subEventId} not found.`);
      }
      if (item.status !== 'clear' && item.status !== 'declined') {
        const mealOpts = normalizeMealOptions(se.mealOptions);
        const validMealIds = new Set(mealOpts.map((m) => m.id));
        const rawMeals = normalizeMealSelections(item.mealSelections);
        for (const selectedId of rawMeals) {
          if (selectedId && !validMealIds.has(selectedId)) {
            throw new ApiError(
              400,
              `Invalid meal option "${selectedId}" for event "${se.title}".`
            );
          }
        }
        if (Array.isArray(item.memberRsvps)) {
          for (const mr of item.memberRsvps) {
            if (!memberById.has(mr.householdMemberId)) {
              throw new ApiError(
                400,
                `Household member "${mr.householdMemberId}" does not belong to invitation.`
              );
            }
            if (mr.mealOptionId && mr.mealOptionId.trim() && !validMealIds.has(mr.mealOptionId.trim())) {
              throw new ApiError(
                400,
                `Invalid meal option "${mr.mealOptionId.trim()}" for event "${se.title}".`
              );
            }
          }
        }

        const questions = normalizeCustomQuestions(se.customQuestions);
        const questionMap = new Map(questions.map((q) => [q.id, q]));
        if (item.customAnswers && typeof item.customAnswers === 'object') {
          for (const [qId, val] of Object.entries(item.customAnswers)) {
            const q = questionMap.get(qId);
            if (!q) {
              throw new ApiError(
                400,
                `Invalid custom question "${qId}" for event "${se.title}".`
              );
            }
            const trimmed = typeof val === 'string' ? val.trim() : '';
            if (trimmed && q.type === 'choice' && !q.options.includes(trimmed)) {
              throw new ApiError(
                400,
                `Invalid choice "${trimmed}" for question "${q.prompt}" in "${se.title}".`
              );
            }
          }
        }
      }
    }

    return executeInTransaction(this.client, async (tx: any) => {
      if (input.clearAll) {
        await tx.subEventRsvp.deleteMany({
          where: { invitationCodeId: invite.id },
        });
      } else if (items.length > 0) {
        const dedupedItemsMap = new Map<string, (typeof items)[number]>();
        for (const item of items) {
          if (dedupedItemsMap.has(item.subEventId)) {
            dedupedItemsMap.delete(item.subEventId);
          }
          dedupedItemsMap.set(item.subEventId, item);
        }
        const dedupedItems = Array.from(dedupedItemsMap.values());

        const clearSubEventIds: string[] = [];
        const accessGrants: Array<{ subEventId: string; invitationCodeId: string }> = [];
        const upsertItems: Array<{
          subEventId: string;
          status: 'attending' | 'declined' | 'pending';
          plusOneCount: number;
          plusOneNames: string[];
          mealSelections: string[];
          customAnswers: Record<string, string>;
          dietaryNotes: string;
          memberRsvps?: NonNullable<(typeof items)[number]['memberRsvps']>;
        }> = [];

        for (const item of dedupedItems) {
          if (item.status === 'clear') {
            clearSubEventIds.push(item.subEventId);
            continue;
          }

          const se = subEventMap.get(item.subEventId);
          if (se?.isPrivate && (!se.accesses || se.accesses.length === 0) && item.status !== 'pending') {
            accessGrants.push({
              subEventId: se.id,
              invitationCodeId: invite.id,
            });
          }

          let resolvedStatus = item.status as 'attending' | 'declined' | 'pending';
          let effectivePlusOnes =
            resolvedStatus === 'attending' ? Math.max(0, item.plusOneCount ?? 0) : 0;
          let plusOneNames =
            effectivePlusOnes > 0
              ? normalizePlusOneNames(item.plusOneNames).slice(0, effectivePlusOnes)
              : [];
          let mealSelections =
            resolvedStatus === 'attending'
              ? normalizeMealSelections(item.mealSelections).slice(0, 1 + effectivePlusOnes)
              : [];

          if (Array.isArray(item.memberRsvps) && item.memberRsvps.length > 0) {
            const attendingMrs = item.memberRsvps.filter((mr) => mr.status === 'attending');
            const anyPending = item.memberRsvps.some((mr) => mr.status === 'pending');
            resolvedStatus =
              attendingMrs.length > 0
                ? 'attending'
                : anyPending
                  ? 'pending'
                  : 'declined';
            effectivePlusOnes =
              attendingMrs.length > 0 ? Math.max(0, attendingMrs.length - 1) : 0;
            mealSelections = attendingMrs
              .map((mr) => (mr.mealOptionId ? mr.mealOptionId.trim() : ''))
              .filter(Boolean);
            plusOneNames = attendingMrs
              .map((mr) => memberById.get(mr.householdMemberId))
              .filter((m): m is HouseholdMemberDTO => Boolean(m && m.role !== 'PRIMARY'))
              .map((m) => m.fullName);
          }

          const customAnswers =
            resolvedStatus !== 'declined' ? normalizeCustomAnswers(item.customAnswers) : {};
          const dietaryNotes =
            item.dietaryNotes !== undefined && item.dietaryNotes !== null
              ? item.dietaryNotes.trim()
              : '';

          upsertItems.push({
            subEventId: item.subEventId,
            status: resolvedStatus,
            plusOneCount: effectivePlusOnes,
            plusOneNames,
            mealSelections,
            customAnswers,
            dietaryNotes,
            memberRsvps:
              Array.isArray(item.memberRsvps) && item.memberRsvps.length > 0
                ? item.memberRsvps
                : undefined,
          });
        }

        if (clearSubEventIds.length > 0) {
          await tx.subEventRsvp.deleteMany({
            where: {
              invitationCodeId: invite.id,
              subEventId: { in: clearSubEventIds },
            },
          });
        }

        if (accessGrants.length > 0) {
          if (typeof tx.subEventAccess?.createMany === 'function') {
            await tx.subEventAccess.createMany({
              data: accessGrants,
              skipDuplicates: true,
            });
          } else if (typeof tx.subEventAccess?.upsert === 'function') {
            for (const grant of accessGrants) {
              await tx.subEventAccess.upsert({
                where: {
                  subEventId_invitationCodeId: {
                    subEventId: grant.subEventId,
                    invitationCodeId: grant.invitationCodeId,
                  },
                },
                create: grant,
                update: {},
              });
            }
          }
        }

        if (upsertItems.length > 0) {
          const upsertedIdBySubEventId = new Map<string, string>();

          if (typeof tx.$queryRaw === 'function') {
            const now = new Date();
            const nowIso = now.toISOString();
            const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
            const upsertSubEventIds = upsertItems.map((u) => u.subEventId);
            const upsertStatuses = upsertItems.map((u) => u.status);
            const upsertPlusOneCounts = upsertItems.map((u) => u.plusOneCount);
            const upsertDietaryNotes = upsertItems.map((u) => u.dietaryNotes);
            const upsertMealSelections = upsertItems.map((u) => JSON.stringify(u.mealSelections));
            const upsertCustomAnswers = upsertItems.map((u) => JSON.stringify(u.customAnswers));
            const upsertPlusOneNames = upsertItems.map((u) => JSON.stringify(u.plusOneNames));
            const upsertCreatedAtIsos = upsertItems.map((_, idx) =>
              new Date(now.getTime() + idx).toISOString()
            );

            const returnedRows = (await tx.$queryRaw(Prisma.sql`
              INSERT INTO ${subEventRsvpTable} (
                "id",
                "subEventId",
                "invitationCodeId",
                "status",
                "plusOneCount",
                "dietaryNotes",
                "mealSelections",
                "customAnswers",
                "plusOneNames",
                "createdAt",
                "updatedAt"
              )
              SELECT
                gen_random_uuid()::text,
                u."subEventId",
                ${invite.id}::text,
                u."status",
                u."plusOneCount",
                u."dietaryNotes",
                u."mealSelections"::jsonb,
                u."customAnswers"::jsonb,
                u."plusOneNames"::jsonb,
                (u."createdAtIso"::timestamptz AT TIME ZONE 'UTC'),
                (${nowIso}::timestamptz AT TIME ZONE 'UTC')
              FROM UNNEST(
                ${upsertSubEventIds}::text[],
                ${upsertStatuses}::text[],
                ${upsertPlusOneCounts}::integer[],
                ${upsertDietaryNotes}::text[],
                ${upsertMealSelections}::text[],
                ${upsertCustomAnswers}::text[],
                ${upsertPlusOneNames}::text[],
                ${upsertCreatedAtIsos}::text[]
              ) AS u(
                "subEventId",
                "status",
                "plusOneCount",
                "dietaryNotes",
                "mealSelections",
                "customAnswers",
                "plusOneNames",
                "createdAtIso"
              )
              ON CONFLICT ("subEventId", "invitationCodeId") DO UPDATE SET
                "status" = EXCLUDED."status",
                "plusOneCount" = EXCLUDED."plusOneCount",
                "dietaryNotes" = EXCLUDED."dietaryNotes",
                "mealSelections" = EXCLUDED."mealSelections",
                "customAnswers" = EXCLUDED."customAnswers",
                "plusOneNames" = EXCLUDED."plusOneNames",
                "updatedAt" = EXCLUDED."updatedAt"
              RETURNING "id", "subEventId"
            `)) as Array<{ id?: string; subEventId?: string }>;

            for (const row of Array.isArray(returnedRows) ? returnedRows : []) {
              if (row?.id && row?.subEventId) {
                upsertedIdBySubEventId.set(row.subEventId, row.id);
              }
            }
          } else {
            for (const item of upsertItems) {
              const upsertedRsvp = await tx.subEventRsvp.upsert({
                where: {
                  subEventId_invitationCodeId: {
                    subEventId: item.subEventId,
                    invitationCodeId: invite.id,
                  },
                },
                create: {
                  subEventId: item.subEventId,
                  invitationCodeId: invite.id,
                  status: item.status,
                  plusOneCount: item.plusOneCount,
                  plusOneNames: item.plusOneNames,
                  mealSelections: item.mealSelections,
                  customAnswers: item.customAnswers,
                  dietaryNotes: item.dietaryNotes,
                },
                update: {
                  status: item.status,
                  plusOneCount: item.plusOneCount,
                  plusOneNames: item.plusOneNames,
                  mealSelections: item.mealSelections,
                  customAnswers: item.customAnswers,
                  dietaryNotes: item.dietaryNotes,
                },
              });
              if (upsertedRsvp?.id) {
                upsertedIdBySubEventId.set(item.subEventId, upsertedRsvp.id);
              }
            }
          }

          if (
            typeof tx.subEventMemberRsvp?.deleteMany === 'function' &&
            typeof tx.subEventMemberRsvp?.createMany === 'function'
          ) {
            const rsvpIdsToReplace: string[] = [];
            const allMemberRsvpRows: Array<{
              subEventRsvpId: string;
              householdMemberId: string;
              status: 'attending' | 'declined' | 'pending';
              mealOptionId: string | null;
              dietaryNotes: string | null;
            }> = [];

            for (const item of upsertItems) {
              if (!item.memberRsvps || item.memberRsvps.length === 0) continue;
              const rsvpId = upsertedIdBySubEventId.get(item.subEventId);
              if (!rsvpId) continue;

              rsvpIdsToReplace.push(rsvpId);
              for (const mr of item.memberRsvps) {
                allMemberRsvpRows.push({
                  subEventRsvpId: rsvpId,
                  householdMemberId: mr.householdMemberId,
                  status: mr.status,
                  mealOptionId:
                    mr.status === 'attending' && mr.mealOptionId && mr.mealOptionId.trim()
                      ? mr.mealOptionId.trim()
                      : null,
                  dietaryNotes:
                    mr.dietaryNotes && mr.dietaryNotes.trim() ? mr.dietaryNotes.trim() : null,
                });
              }
            }

            if (rsvpIdsToReplace.length > 0) {
              await tx.subEventMemberRsvp.deleteMany({
                where: { subEventRsvpId: { in: rsvpIdsToReplace } },
              });
              await tx.subEventMemberRsvp.createMany({
                data: allMemberRsvpRows,
              });
            }
          }
        }
      } else if (input.overallAttendanceStatus && subEventMap.size > 0) {
        // Apply overall status across accessible sub-events when no per-event items were specified
        const accessibleEvents = (subEvents || []).filter(
          (se: any) => !se.isPrivate || Boolean(se.accesses && se.accesses.length > 0)
        );
        const plusOnes =
          input.overallAttendanceStatus === 'attending'
            ? Math.max(0, input.plusOneCount ?? 0)
            : 0;
        const plusOneNames =
          plusOnes > 0 ? normalizePlusOneNames(input.plusOneNames).slice(0, plusOnes) : [];

        if (accessibleEvents.length > 0) {
          if (typeof tx.$executeRaw === 'function') {
            const now = new Date();
            const updatedAtIso = now.toISOString();
            const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
            const eventIds = accessibleEvents.map((se: any) => se.id);
            const createdAtIsos = accessibleEvents.map((_: any, idx: number) =>
              new Date(now.getTime() + idx).toISOString()
            );
            const plusOneNamesJson = JSON.stringify(plusOneNames);

            const onConflictUpdateSql =
              input.overallAttendanceStatus === 'declined'
                ? Prisma.sql`
                    "status" = EXCLUDED."status",
                    "plusOneCount" = EXCLUDED."plusOneCount",
                    "plusOneNames" = EXCLUDED."plusOneNames",
                    "mealSelections" = '[]'::jsonb,
                    "customAnswers" = '{}'::jsonb,
                    "updatedAt" = EXCLUDED."updatedAt"
                  `
                : Prisma.sql`
                    "status" = EXCLUDED."status",
                    "plusOneCount" = EXCLUDED."plusOneCount",
                    "plusOneNames" = EXCLUDED."plusOneNames",
                    "updatedAt" = EXCLUDED."updatedAt"
                  `;

            await tx.$executeRaw(Prisma.sql`
              INSERT INTO ${subEventRsvpTable} (
                "id",
                "subEventId",
                "invitationCodeId",
                "status",
                "plusOneCount",
                "dietaryNotes",
                "mealSelections",
                "customAnswers",
                "plusOneNames",
                "createdAt",
                "updatedAt"
              )
              SELECT
                gen_random_uuid()::text,
                u."subEventId",
                ${invite.id}::text,
                ${input.overallAttendanceStatus}::text,
                ${plusOnes}::integer,
                '',
                '[]'::jsonb,
                '{}'::jsonb,
                ${plusOneNamesJson}::jsonb,
                (u."createdAtIso"::timestamptz AT TIME ZONE 'UTC'),
                (${updatedAtIso}::timestamptz AT TIME ZONE 'UTC')
              FROM UNNEST(
                ${eventIds}::text[],
                ${createdAtIsos}::text[]
              ) AS u("subEventId", "createdAtIso")
              ON CONFLICT ("subEventId", "invitationCodeId") DO UPDATE SET
                ${onConflictUpdateSql}
            `);
          } else {
            for (const se of accessibleEvents) {
              await tx.subEventRsvp.upsert({
                where: {
                  subEventId_invitationCodeId: {
                    subEventId: se.id,
                    invitationCodeId: invite.id,
                  },
                },
                create: {
                  subEventId: se.id,
                  invitationCodeId: invite.id,
                  status: input.overallAttendanceStatus,
                  plusOneCount: plusOnes,
                  plusOneNames,
                  mealSelections: [],
                  customAnswers: {},
                  dietaryNotes: '',
                },
                update: {
                  status: input.overallAttendanceStatus,
                  plusOneCount: plusOnes,
                  plusOneNames,
                  ...(input.overallAttendanceStatus === 'declined'
                    ? { mealSelections: [], customAnswers: {} }
                    : {}),
                },
              });
            }
          }
        }
      }

      const currentRsvps =
        typeof tx.$queryRaw === 'function' && typeof tx.subEventMemberRsvp?.findMany === 'function'
          ? await (async () => {
            const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
            const subEventMemberRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventMemberRsvp'));
            const rows = (await tx.$queryRaw(Prisma.sql`
              SELECT
                r."id",
                r."subEventId",
                r."invitationCodeId",
                r."status",
                r."plusOneCount",
                r."dietaryNotes",
                r."mealSelections",
                r."customAnswers",
                r."plusOneNames",
                r."createdAt",
                r."updatedAt",
                COALESCE(mr_agg."memberRsvps", '[]'::json) AS "memberRsvps"
              FROM ${subEventRsvpTable} AS r
              LEFT JOIN LATERAL (
                SELECT COALESCE(
                  json_agg(
                    json_build_object(
                      'id', mr."id",
                      'subEventRsvpId', mr."subEventRsvpId",
                      'householdMemberId', mr."householdMemberId",
                      'status', mr."status",
                      'mealOptionId', mr."mealOptionId",
                      'dietaryNotes', mr."dietaryNotes",
                      'createdAt', (mr."createdAt" AT TIME ZONE 'UTC'),
                      'updatedAt', (mr."updatedAt" AT TIME ZONE 'UTC')
                    )
                  ),
                  '[]'::json
                ) AS "memberRsvps"
                FROM ${subEventMemberRsvpTable} AS mr
                WHERE mr."subEventRsvpId" = r."id"
              ) AS mr_agg ON TRUE
              WHERE r."invitationCodeId" = ${invite.id}::text
              ORDER BY r."createdAt" ASC
            `)) as any[];
            return (Array.isArray(rows) ? rows : []).map((row) => ({
              ...row,
              memberRsvps: Array.isArray(row.memberRsvps)
                ? row.memberRsvps.map((mr: any) => ({
                  ...mr,
                  createdAt: mr.createdAt ? new Date(mr.createdAt) : undefined,
                  updatedAt: mr.updatedAt ? new Date(mr.updatedAt) : undefined,
                }))
                : [],
            }));
          })()
          : await tx.subEventRsvp.findMany({
            where: { invitationCodeId: invite.id },
            ...(typeof tx.subEventMemberRsvp?.findMany === 'function'
              ? { include: { memberRsvps: true } }
              : {}),
            orderBy: { createdAt: 'asc' },
          });

      const rsvpsWithSubEvent = (Array.isArray(currentRsvps) ? currentRsvps : []).map(
        (rsvp: any) => ({
          ...rsvp,
          subEvent: rsvp.subEvent ?? subEventMap.get(rsvp.subEventId) ?? null,
        })
      );

      const updatedInvite = await this.syncInvitationCodeFromDbRsvps(
        tx,
        invite,
        {
          clearedAll: Boolean(input.clearAll),
          overallAttendanceStatus: input.overallAttendanceStatus,
          directPlusOneCount: input.plusOneCount,
          directPlusOneNames: input.plusOneNames,
          author,
        },
        rsvpsWithSubEvent
      );

      return {
        invitationCode: updatedInvite,
        rsvps: currentRsvps,
      };
    });
  }

  /**
   * Batch admin override to mark selected invitations attending, declined, pending, or cleared
   * across accessible (or specified) sub-events, syncing InvitationCode and SnapshotVersion rows.
   */
  async adminBatchUpdateAttendance(
    input: AdminBatchAttendanceOverrideDTO,
    author: string = 'Admin'
  ) {
    const uniqueIds = Array.from(new Set(input.invitationCodeIds));
    const invites = await this.client.invitationCode.findMany({
      where: { id: { in: uniqueIds } },
    });
    if (!Array.isArray(invites) || invites.length === 0) {
      throw new ApiError(404, 'No matching invitation codes found.');
    }

    const subEvents = await this.client.subEvent.findMany({
      orderBy: [{ startTime: 'asc' }, { createdAt: 'asc' }],
      include: {
        accesses: {
          where: { invitationCodeId: { in: uniqueIds } },
          select: { invitationCodeId: true },
        },
      },
    });

    const orderedSubEvents: any[] = Array.isArray(subEvents) ? subEvents : [];
    const subEventMap = new Map<string, any>(orderedSubEvents.map((se: any) => [se.id, se]));
    const accessSetByEventId = new Map<string, Set<string>>();
    for (const se of orderedSubEvents) {
      const granted = new Set<string>();
      for (const acc of Array.isArray(se.accesses) ? se.accesses : []) {
        if (typeof acc?.invitationCodeId === 'string') {
          granted.add(acc.invitationCodeId);
        }
      }
      accessSetByEventId.set(se.id, granted);
    }

    const requestedEventIds = input.subEventIds ? new Set(input.subEventIds) : null;
    if (requestedEventIds) {
      for (const reqId of requestedEventIds) {
        if (!subEventMap.has(reqId)) {
          throw new ApiError(404, `Sub-event with ID ${reqId} not found.`);
        }
      }
    }

    return executeInTransaction(this.client, async (tx: any) => {
      const now = new Date();
      const inviteIds = invites.map((inv: any) => inv.id);
      let updatedRecords: any[];

      if (input.status === 'clear' && !requestedEventIds) {
        if (typeof tx.subEventRsvp?.deleteMany === 'function') {
          await tx.subEventRsvp.deleteMany({
            where: { invitationCodeId: { in: inviteIds } },
          });
        }

        const planned = invites.map((invite: any) =>
          this.computeInvitationCodeProjection(invite, [], { clearedAll: true }, now)
        );
        updatedRecords = await this.applyBulkInvitationCodeProjections(tx, planned, now);
      } else {
        if (input.status === 'clear') {
          const targetEventIds = orderedSubEvents
            .filter((se: any) => requestedEventIds!.has(se.id))
            .map((se: any) => se.id);
          if (targetEventIds.length > 0 && typeof tx.subEventRsvp?.deleteMany === 'function') {
            await tx.subEventRsvp.deleteMany({
              where: {
                invitationCodeId: { in: inviteIds },
                subEventId: { in: targetEventIds },
              },
            });
          }
        } else {
          const accessGrants: Array<{ subEventId: string; invitationCodeId: string }> = [];
          const rsvpTargets: Array<{
            subEventId: string;
            invitationCodeId: string;
            createdAtIso: string;
          }> = [];
          const createdAtIsoByOffset = orderedSubEvents.map((_, idx) =>
            new Date(now.getTime() + idx).toISOString()
          );

          for (const invite of invites) {
            const targetEvents = orderedSubEvents.filter((se: any) => {
              if (requestedEventIds) {
                return requestedEventIds.has(se.id);
              }
              if (!se.isPrivate) return true;
              return Boolean(accessSetByEventId.get(se.id)?.has(invite.id));
            });

            targetEvents.forEach((se: any, eventIdx: number) => {
              if (
                se.isPrivate &&
                !accessSetByEventId.get(se.id)?.has(invite.id) &&
                input.status !== 'pending'
              ) {
                accessGrants.push({
                  subEventId: se.id,
                  invitationCodeId: invite.id,
                });
              }

              rsvpTargets.push({
                subEventId: se.id,
                invitationCodeId: invite.id,
                createdAtIso: createdAtIsoByOffset[eventIdx] ?? now.toISOString(),
              });
            });
          }

          if (accessGrants.length > 0) {
            if (typeof tx.subEventAccess?.createMany === 'function') {
              for (
                let offset = 0;
                offset < accessGrants.length;
                offset += MAX_SUB_EVENT_ACCESS_CREATE_MANY_CHUNK
              ) {
                await tx.subEventAccess.createMany({
                  data: accessGrants.slice(
                    offset,
                    offset + MAX_SUB_EVENT_ACCESS_CREATE_MANY_CHUNK
                  ),
                  skipDuplicates: true,
                });
              }
            } else if (typeof tx.subEventAccess?.upsert === 'function') {
              for (const grant of accessGrants) {
                await tx.subEventAccess.upsert({
                  where: {
                    subEventId_invitationCodeId: {
                      subEventId: grant.subEventId,
                      invitationCodeId: grant.invitationCodeId,
                    },
                  },
                  create: grant,
                  update: {},
                });
              }
            }
          }

          if (rsvpTargets.length > 0) {
            if (typeof tx.$executeRaw === 'function') {
              const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
              const pairSubEventIds = rsvpTargets.map((t) => t.subEventId);
              const pairInviteIds = rsvpTargets.map((t) => t.invitationCodeId);
              const pairCreatedAtIsos = rsvpTargets.map((t) => t.createdAtIso);
              const updatedAtIso = now.toISOString();

              const onConflictUpdateSql =
                input.status === 'declined'
                  ? Prisma.sql`
                      "status" = EXCLUDED."status",
                      "plusOneCount" = 0,
                      "plusOneNames" = '[]'::jsonb,
                      "mealSelections" = '[]'::jsonb,
                      "customAnswers" = '{}'::jsonb,
                      "updatedAt" = EXCLUDED."updatedAt"
                    `
                  : Prisma.sql`
                      "status" = EXCLUDED."status",
                      "updatedAt" = EXCLUDED."updatedAt"
                    `;

              await tx.$executeRaw(Prisma.sql`
                INSERT INTO ${subEventRsvpTable} (
                  "id",
                  "subEventId",
                  "invitationCodeId",
                  "status",
                  "plusOneCount",
                  "dietaryNotes",
                  "mealSelections",
                  "customAnswers",
                  "plusOneNames",
                  "createdAt",
                  "updatedAt"
                )
                SELECT
                  gen_random_uuid()::text,
                  u."subEventId",
                  u."invitationCodeId",
                  ${input.status}::text,
                  0,
                  '',
                  '[]'::jsonb,
                  '{}'::jsonb,
                  '[]'::jsonb,
                  (u."createdAtIso"::timestamptz AT TIME ZONE 'UTC'),
                  (${updatedAtIso}::timestamptz AT TIME ZONE 'UTC')
                FROM UNNEST(
                  ${pairSubEventIds}::text[],
                  ${pairInviteIds}::text[],
                  ${pairCreatedAtIsos}::text[]
                ) AS u("subEventId", "invitationCodeId", "createdAtIso")
                ON CONFLICT ("subEventId", "invitationCodeId") DO UPDATE SET
                  ${onConflictUpdateSql}
              `);
            } else if (typeof tx.subEventRsvp?.upsert === 'function') {
              for (const target of rsvpTargets) {
                await tx.subEventRsvp.upsert({
                  where: {
                    subEventId_invitationCodeId: {
                      subEventId: target.subEventId,
                      invitationCodeId: target.invitationCodeId,
                    },
                  },
                  create: {
                    subEventId: target.subEventId,
                    invitationCodeId: target.invitationCodeId,
                    status: input.status,
                    plusOneCount: 0,
                    plusOneNames: [],
                    mealSelections: [],
                    customAnswers: {},
                    dietaryNotes: '',
                    createdAt: new Date(target.createdAtIso),
                  },
                  update: {
                    status: input.status,
                    ...(input.status === 'declined'
                      ? { plusOneCount: 0, plusOneNames: [], mealSelections: [], customAnswers: {} }
                      : {}),
                  },
                });
              }
            }
          }
        }

        const rsvpsByInviteId = new Map<string, any[]>();
        if (typeof tx.$queryRaw === 'function') {
          const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
          const rawRsvps = await tx.$queryRaw(Prisma.sql`
            SELECT
              "subEventId",
              "invitationCodeId",
              "status",
              "plusOneCount",
              "dietaryNotes",
              "mealSelections",
              "customAnswers",
              "plusOneNames"
            FROM ${subEventRsvpTable}
            WHERE "invitationCodeId" = ANY(${inviteIds}::text[])
            ORDER BY "createdAt" ASC, "id" ASC
          `);
          for (const rsvp of Array.isArray(rawRsvps) ? rawRsvps : []) {
            const list = rsvpsByInviteId.get(rsvp.invitationCodeId) ?? [];
            list.push({
              subEventId: rsvp.subEventId,
              invitationCodeId: rsvp.invitationCodeId,
              status: rsvp.status,
              plusOneCount: rsvp.plusOneCount,
              dietaryNotes: rsvp.dietaryNotes,
              mealSelections: rsvp.mealSelections,
              customAnswers: rsvp.customAnswers,
              plusOneNames: rsvp.plusOneNames,
              subEvent: subEventMap.get(rsvp.subEventId),
            });
            rsvpsByInviteId.set(rsvp.invitationCodeId, list);
          }
        } else if (typeof tx.subEventRsvp?.findMany === 'function') {
          const allRsvps = await tx.subEventRsvp.findMany({
            where: { invitationCodeId: { in: inviteIds } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          });
          for (const rsvp of Array.isArray(allRsvps) ? allRsvps : []) {
            const invId =
              rsvp.invitationCodeId ?? (inviteIds.length === 1 ? inviteIds[0] : undefined);
            if (!invId) continue;
            const list = rsvpsByInviteId.get(invId) ?? [];
            list.push({
              ...rsvp,
              subEvent: rsvp.subEvent ?? subEventMap.get(rsvp.subEventId),
            });
            rsvpsByInviteId.set(invId, list);
          }
        }

        const planned = invites.map((invite: any) =>
          this.computeInvitationCodeProjection(
            invite,
            rsvpsByInviteId.get(invite.id) ?? [],
            {
              clearedAll: false,
              overallAttendanceStatus: input.status === 'clear' ? undefined : input.status,
            },
            now
          )
        );
        updatedRecords = await this.applyBulkInvitationCodeProjections(tx, planned, now);
      }

      if (updatedRecords.length > 0) {
        if (typeof tx?.snapshotVersion?.createMany === 'function') {
          await createBatchAuditSnapshots('InvitationCode', updatedRecords, author, tx);
        } else if (typeof tx?.snapshotVersion?.create === 'function') {
          for (const rec of updatedRecords) {
            await createAuditSnapshot('InvitationCode', rec.id, rec, author, tx);
          }
        }
      }

      return {
        updatedCount: updatedRecords.length,
        records: updatedRecords,
      };
    });
  }
}

export const subEventService = new SubEventService();
