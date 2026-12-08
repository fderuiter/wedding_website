import { z } from 'zod';

export const DIETARY_TAG_OPTIONS = [
  'gluten-free',
  'vegetarian',
  'vegan',
  'dairy-free',
  'nut-free',
  'halal',
  'kosher',
  'kids',
] as const;

export const MAX_RSVP_PLUS_ONE_COUNT = 20;
export const OPEN_PLUS_ONE_PLACEHOLDER = 'Open Plus-One Slot';
const MAX_PLUS_ONE_NAME_LENGTH = 120;

const PLACEHOLDER_PLUS_ONE_NAME_PATTERN =
  /^(?:open\s+plus[- ]?one(?:\s+slot)?|unnamed\s+plus[- ]?one|plus[- ]?one(?:\s*#?\s*\d+)?|guest(?:\s*[+#]?\s*\d+)?)$/i;
const DISALLOWED_COMPANION_TEXT_PATTERN = /[<>]|\p{Cc}/u;

export function isPlaceholderPlusOneName(name: string | null | undefined): boolean {
  if (!name) return true;
  const trimmed = name.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_PLUS_ONE_NAME_PATTERN.test(trimmed);
}

export const RealCompanionFullNameSchema = z
  .string({ message: 'Please enter a full name for your plus-one guest.' })
  .refine((val) => !DISALLOWED_COMPANION_TEXT_PATTERN.test(val), {
    message: 'Companion name cannot contain HTML brackets or control characters.',
  })
  .trim()
  .min(1, 'Please enter the full name for each attending plus-one guest.')
  .max(
    MAX_PLUS_ONE_NAME_LENGTH,
    `Plus-one name must be under ${MAX_PLUS_ONE_NAME_LENGTH} characters.`
  )
  .refine((val) => !isPlaceholderPlusOneName(val), {
    message: 'Please enter a real full name instead of a placeholder like "Plus-One #1".',
  });

export const PlusOneNamesSubmissionSchema = z
  .array(RealCompanionFullNameSchema)
  .max(MAX_RSVP_PLUS_ONE_COUNT, `Cannot exceed ${MAX_RSVP_PLUS_ONE_COUNT} plus-one names.`)
  .optional();

export const MealOptionSchema = z.object({
  id: z.string().trim().min(1, 'Meal option ID is required.').max(100),
  label: z.string().trim().min(1, 'Meal option label is required.').max(120),
  description: z.string().trim().max(300).optional(),
  dietaryTags: z.array(z.string().trim().min(1).max(50)).optional().default([]),
});

export type MealOptionDTO = z.infer<typeof MealOptionSchema>;

export const CustomRsvpQuestionSchema = z
  .object({
    id: z.string().trim().min(1, 'Question ID is required.').max(100),
    prompt: z.string().trim().min(1, 'Question prompt is required.').max(300),
    type: z.enum(['text', 'choice']).default('text'),
    required: z.boolean().optional().default(false),
    options: z.array(z.string().trim().min(1).max(150)).optional().default([]),
  })
  .superRefine((question, ctx) => {
    if (question.type === 'choice' && question.options.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'Multiple-choice questions require at least one option.',
      });
    }
  });

export type CustomRsvpQuestionDTO = z.infer<typeof CustomRsvpQuestionSchema>;

export function normalizeMealOptions(raw: unknown): MealOptionDTO[] {
  if (!Array.isArray(raw)) return [];
  const parsed: MealOptionDTO[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const result = MealOptionSchema.safeParse(entry);
    if (!result.success) continue;
    const id = result.data.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const uniqueTags = Array.from(
      new Set(
        result.data.dietaryTags
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean)
      )
    );
    parsed.push({
      id,
      label: result.data.label.trim(),
      description: (result.data.description ?? '').trim(),
      dietaryTags: uniqueTags,
    });
  }
  return parsed;
}

export function normalizeCustomQuestions(raw: unknown): CustomRsvpQuestionDTO[] {
  if (!Array.isArray(raw)) return [];
  const parsed: CustomRsvpQuestionDTO[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const result = CustomRsvpQuestionSchema.safeParse(entry);
    if (!result.success) continue;
    const id = result.data.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const uniqueOptions =
      result.data.type === 'choice'
        ? Array.from(new Set(result.data.options.map((o) => o.trim()).filter(Boolean)))
        : [];
    if (result.data.type === 'choice' && uniqueOptions.length === 0) continue;
    parsed.push({
      id,
      prompt: result.data.prompt.trim(),
      type: result.data.type,
      required: Boolean(result.data.required),
      options: uniqueOptions,
    });
  }
  return parsed;
}

export function normalizeMealSelections(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => (typeof item === 'string' ? item.trim() : ''));
}

export function normalizeCustomAnswers(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const trimmedKey = key.trim();
    if (!trimmedKey || typeof val !== 'string') continue;
    const trimmedVal = val.trim();
    if (trimmedVal) {
      out[trimmedKey] = trimmedVal;
    }
  }
  return out;
}

export function normalizePlusOneNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => (typeof item === 'string' ? item.trim() : ''));
}

export const RsvpDraftMemberItemSchema = z.object({
  householdMemberId: z.string().trim().min(1).max(100),
  status: z.enum(['attending', 'declined', 'pending']),
  mealOptionId: z.string().trim().max(100).nullable().optional(),
  dietaryNotes: z.string().max(500).nullable().optional(),
});

export const RsvpDraftEventItemSchema = z.object({
  status: z.enum(['attending', 'declined', 'pending']).optional(),
  plusOneCount: z.number().int().min(0).max(MAX_RSVP_PLUS_ONE_COUNT).optional(),
  dietaryNotes: z.string().max(500).optional(),
  mealSelections: z.array(z.string().max(100)).max(MAX_RSVP_PLUS_ONE_COUNT + 1).optional(),
  customAnswers: z.record(z.string().max(100), z.string().max(1000)).optional(),
  plusOneNames: z.array(z.string().max(120)).max(MAX_RSVP_PLUS_ONE_COUNT).optional(),
  memberRsvps: z.array(RsvpDraftMemberItemSchema).max(MAX_RSVP_PLUS_ONE_COUNT + 1).optional(),
});

export const RsvpDraftPartyMemberSchema = z.object({
  id: z.string().trim().min(1).max(100),
  fullName: z.string().max(120),
  dietaryNotes: z.string().max(500).optional(),
});

export const RsvpDraftAddressSchema = z.object({
  addressLine1: z.string().max(150).optional(),
  addressLine2: z.string().max(150).optional(),
  city: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  zipCode: z.string().max(20).optional(),
  country: z.string().max(100).optional(),
});

export const RsvpDraftPatchSchema = z.object({
  partyMembers: z.array(RsvpDraftPartyMemberSchema).max(25).optional(),
  events: z.record(z.string().max(100), RsvpDraftEventItemSchema).optional(),
  address: RsvpDraftAddressSchema.nullable().optional(),
  clear: z.boolean().optional(),
});

export type RsvpDraftPatchInput = z.infer<typeof RsvpDraftPatchSchema>;

export interface RsvpDraftData {
  updatedAt: string;
  partyMembers?: Array<{
    id: string;
    fullName: string;
    dietaryNotes?: string;
  }>;
  events?: Record<string, z.infer<typeof RsvpDraftEventItemSchema>>;
  address?: z.infer<typeof RsvpDraftAddressSchema>;
}

export function extractRsvpDraft(extraFields: unknown): RsvpDraftData | null {
  if (!extraFields || typeof extraFields !== 'object' || Array.isArray(extraFields)) {
    return null;
  }
  const raw = (extraFields as Record<string, unknown>).rsvpDraft;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const draftObj = raw as Record<string, unknown>;
  const parsed = RsvpDraftPatchSchema.safeParse(draftObj);
  if (!parsed.success) {
    return null;
  }
  return {
    updatedAt: typeof draftObj.updatedAt === 'string' ? draftObj.updatedAt : new Date(0).toISOString(),
    ...(parsed.data.partyMembers ? { partyMembers: parsed.data.partyMembers } : {}),
    ...(parsed.data.events ? { events: parsed.data.events } : {}),
    ...(parsed.data.address ? { address: parsed.data.address } : {}),
  };
}

/**
 * Prunes any orphaned HouseholdMember IDs from `extraFields.rsvpDraft`
 * (`partyMembers` and `events[eventId].memberRsvps`) against the set of
 * surviving member IDs. Removes `rsvpDraft` completely if no draft content remains.
 */
export function pruneRsvpDraftForMembers(
  extraFields: Record<string, unknown> | null | undefined,
  survivingMemberIds: ReadonlySet<string>
): Record<string, unknown> | null {
  if (!extraFields || typeof extraFields !== 'object' || Array.isArray(extraFields)) {
    return null;
  }

  const nextExtra: Record<string, unknown> = { ...extraFields };
  const rawDraft = nextExtra.rsvpDraft;
  if (!rawDraft || typeof rawDraft !== 'object' || Array.isArray(rawDraft)) {
    return Object.keys(nextExtra).length > 0 ? nextExtra : null;
  }

  const draftObj = rawDraft as Record<string, unknown>;
  const prunedDraft: Record<string, unknown> = {};
  if (typeof draftObj.updatedAt === 'string') {
    prunedDraft.updatedAt = draftObj.updatedAt;
  }

  if (Array.isArray(draftObj.partyMembers)) {
    const filteredParty = draftObj.partyMembers.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof (item as { id?: unknown }).id === 'string' &&
        survivingMemberIds.has((item as { id: string }).id)
    );
    if (filteredParty.length > 0) {
      prunedDraft.partyMembers = filteredParty;
    }
  }

  if (draftObj.events && typeof draftObj.events === 'object' && !Array.isArray(draftObj.events)) {
    const nextEvents: Record<string, unknown> = {};
    for (const [eventId, rawEvent] of Object.entries(draftObj.events as Record<string, unknown>)) {
      if (!rawEvent || typeof rawEvent !== 'object' || Array.isArray(rawEvent)) {
        continue;
      }
      const evtCopy = { ...(rawEvent as Record<string, unknown>) };
      if (Array.isArray(evtCopy.memberRsvps)) {
        const filteredMemberRsvps = evtCopy.memberRsvps.filter(
          (mr) =>
            mr &&
            typeof mr === 'object' &&
            typeof (mr as { householdMemberId?: unknown }).householdMemberId === 'string' &&
            survivingMemberIds.has((mr as { householdMemberId: string }).householdMemberId)
        );
        if (filteredMemberRsvps.length > 0) {
          evtCopy.memberRsvps = filteredMemberRsvps;
        } else {
          delete evtCopy.memberRsvps;
        }
      }
      if (Object.keys(evtCopy).length > 0) {
        nextEvents[eventId] = evtCopy;
      }
    }
    if (Object.keys(nextEvents).length > 0) {
      prunedDraft.events = nextEvents;
    }
  }

  if (
    draftObj.address &&
    typeof draftObj.address === 'object' &&
    !Array.isArray(draftObj.address) &&
    Object.keys(draftObj.address as Record<string, unknown>).length > 0
  ) {
    prunedDraft.address = draftObj.address;
  }

  const hasContent = Boolean(prunedDraft.partyMembers || prunedDraft.events || prunedDraft.address);
  if (hasContent) {
    nextExtra.rsvpDraft = prunedDraft;
  } else {
    delete nextExtra.rsvpDraft;
  }

  return Object.keys(nextExtra).length > 0 ? nextExtra : null;
}

export function applyRsvpDraftPatch(
  extraFields: unknown,
  patch: RsvpDraftPatchInput,
  nowIso: string = new Date().toISOString()
): { nextExtraFields: Record<string, unknown>; draft: RsvpDraftData | null } {
  const baseExtra =
    extraFields && typeof extraFields === 'object' && !Array.isArray(extraFields)
      ? { ...(extraFields as Record<string, unknown>) }
      : {};

  if (patch.clear) {
    delete baseExtra.rsvpDraft;
    return { nextExtraFields: baseExtra, draft: null };
  }

  const prev = extractRsvpDraft(baseExtra);
  const mergedEvents =
    patch.events !== undefined
      ? {
        ...(prev?.events ?? {}),
        ...patch.events,
      }
      : prev?.events;

  const nextAddress =
    patch.address === null
      ? undefined
      : patch.address !== undefined
        ? patch.address
        : prev?.address;

  const nextPartyMembers =
    patch.partyMembers !== undefined ? patch.partyMembers : prev?.partyMembers;

  const hasContent =
    Boolean(nextPartyMembers && nextPartyMembers.length > 0) ||
    Boolean(mergedEvents && Object.keys(mergedEvents).length > 0) ||
    Boolean(nextAddress && Object.keys(nextAddress).length > 0);

  if (!hasContent) {
    delete baseExtra.rsvpDraft;
    return { nextExtraFields: baseExtra, draft: null };
  }

  const nextDraft: RsvpDraftData = {
    updatedAt: nowIso,
    ...(nextPartyMembers && nextPartyMembers.length > 0 ? { partyMembers: nextPartyMembers } : {}),
    ...(mergedEvents && Object.keys(mergedEvents).length > 0 ? { events: mergedEvents } : {}),
    ...(nextAddress ? { address: nextAddress } : {}),
  };
  baseExtra.rsvpDraft = nextDraft;
  return { nextExtraFields: baseExtra, draft: nextDraft };
}

