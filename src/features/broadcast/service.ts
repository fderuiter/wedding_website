import { after } from 'next/server';
import { Prisma } from '@prisma/client';
import {
  ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY,
  ELIGIBLE_GUEST_INVITATION_WHERE,
  buildGuestNameSearchWhere,
} from '@/core/auth/guestSearch.server';
import { prisma } from '@/lib/prisma';
import { getAppConfig } from '@/lib/config';
import { getAdminTenantContext } from '@/lib/requestContext';
import { isMultisiteAuthEnabled } from '@/core/auth/tenantClaims';
import { ApiError } from '@/utils/ApiError';
import { isStaticExportBuild } from '@/lib/staticExport';
import {
  ADDRESS_COLLECTION_TAG,
  hasAddressCollectionTag,
} from '@/utils/addressCollectionTag';
import {
  claimRecoveryCooldown,
  clearClaimedRecoveryCooldown,
  findUnambiguousRecoverableInvitation,
  isEmailProviderActive,
  isHouseholdOnRecoveryCooldown,
  isRecoveryIdentifierOnCooldown,
  isSmsProviderActive,
  type ClaimedRecoveryCooldown,
  type ParsedRecoveryIdentifier,
} from '@/utils/guestSignInRecovery';
import { isHostAllowed } from '@/utils/hostValidation';
import { generateSecureUUID } from '@/utils/uuid';
import { sanitizeUrl } from '@/utils/validationPrimitives';
import { formatVenueWeddingDate } from '@/utils/venueDateTime';
import {
  buildGuestRsvpUrl,
  isStationeryCardBody,
  renderBroadcastTemplate,
  sanitizeEmailSubject,
  stripStationeryCardDirective,
} from './template';
import {
  filterTargetGuestsInMemory,
  getGuestEmail,
  getGuestPhone,
  hasBroadcastChannelContact,
} from './audience';
import {
  buildBroadcastAudienceCountQuery,
  buildBroadcastPreviewAggregateQuery,
} from './audienceSql';

function hasPrismaQueryRaw(): boolean {
  return typeof (prisma as { $queryRaw?: unknown }).$queryRaw === 'function';
}

const RECIPIENT_CHUNK_SIZE = 250;
const BATCH_WRITE_CONCURRENCY = 2;
const RETRY_FALLBACK_WRITE_CONCURRENCY = 8;
const DEFAULT_SCHEDULED_DISPATCH_CONCURRENCY = 3;
const DEFAULT_FALLBACK_ORIGIN = 'http://localhost:3000';

function hasInMemoryOnlyFilters(filters?: BroadcastTargetFilters): boolean {
  if (!filters) {
    return false;
  }
  if (filters.attendanceStatus && filters.attendanceStatus !== 'all') {
    return true;
  }
  const hasSelectedIds = Boolean(filters.selectedIds && filters.selectedIds.length > 0);
  if (hasSelectedIds) {
    return false;
  }
  const rawAddress = filters.addressStatus ?? filters.addressFilter;
  if (rawAddress && rawAddress !== 'all') {
    return true;
  }
  const rawDietary = filters.dietaryCategory ?? filters.dietaryFilter;
  if (rawDietary && rawDietary !== 'all') {
    return true;
  }
  if (filters.searchQuery && filters.searchQuery.trim()) {
    return true;
  }
  return false;
}

function buildPreviewSampleGuestSelect(
  hasHouseholdMembers: boolean
): Prisma.InvitationCodeSelect {
  return {
    id: true,
    code: true,
    guestName: true,
    householdName: true,
    email: true,
    extraFields: true,
    ...(hasHouseholdMembers
      ? {
        members: {
          orderBy: { displayOrder: 'asc' as const },
          select: {
            role: true,
            email: true,
            phone: true,
            displayOrder: true,
          },
        },
      }
      : {}),
  };
}

function buildTargetGuestSelect(
  filters: BroadcastTargetFilters | undefined,
  hasHouseholdMembers: boolean,
  mode: 'dispatch' | 'count' = 'dispatch'
): Prisma.InvitationCodeSelect {
  const hasSelectedIds = Boolean(filters?.selectedIds && filters.selectedIds.length > 0);
  const hasAttendanceFilter = Boolean(
    filters?.attendanceStatus && filters.attendanceStatus !== 'all'
  );
  const hasStatusFilter = Boolean(
    !hasSelectedIds && (filters?.status === 'redeemed' || filters?.status === 'unused')
  );
  const rawAddress = !hasSelectedIds ? (filters?.addressStatus ?? filters?.addressFilter) : undefined;
  const hasAddressFilter = Boolean(rawAddress && rawAddress !== 'all');
  const rawDietary = !hasSelectedIds ? (filters?.dietaryCategory ?? filters?.dietaryFilter) : undefined;
  const hasDietaryFilter = Boolean(rawDietary && rawDietary !== 'all');
  const hasPartyGroupFilter = Boolean(
    !hasSelectedIds && filters?.partyGroup && filters.partyGroup !== 'all'
  );
  const hasSearchQuery = Boolean(!hasSelectedIds && filters?.searchQuery && filters.searchQuery.trim());

  if (mode === 'count') {
    const needsMembersForCount = hasHouseholdMembers && (hasDietaryFilter || hasSearchQuery);
    return {
      id: true,
      partyTags: true,
      isSample: true,
      ...(hasAttendanceFilter || hasStatusFilter ? { used: true } : {}),
      ...(hasAttendanceFilter || hasDietaryFilter ? { extraFields: true } : {}),
      ...(hasPartyGroupFilter || hasSearchQuery ? { partyGroup: true } : {}),
      ...(hasAddressFilter || hasSearchQuery
        ? {
          addressLine1: true,
          city: true,
          state: true,
          zipCode: true,
        }
        : {}),
      ...(hasSearchQuery
        ? {
          guestName: true,
          code: true,
          email: true,
          householdName: true,
          plusOneFirstName: true,
          plusOneLastName: true,
          addressLine2: true,
          country: true,
          dietaryNotes: true,
        }
        : {}),
      ...(hasDietaryFilter ? { dietaryNotes: true } : {}),
      ...(needsMembersForCount
        ? {
          members: {
            orderBy: { displayOrder: 'asc' as const },
            select: {
              role: true,
              displayOrder: true,
              ...(hasDietaryFilter ? { dietaryNotes: true } : {}),
              ...(hasSearchQuery
                ? {
                  fullName: true,
                  firstName: true,
                  lastName: true,
                  email: true,
                  phone: true,
                }
                : {}),
            },
          },
        }
        : {}),
    };
  }

  return {
    id: true,
    code: true,
    guestName: true,
    householdName: true,
    email: true,
    extraFields: true,
    partyTags: true,
    isSample: true,
    ...(hasAttendanceFilter || hasStatusFilter ? { used: true } : {}),
    ...(hasPartyGroupFilter || hasSearchQuery ? { partyGroup: true } : {}),
    ...(hasAddressFilter || hasSearchQuery
      ? {
        addressLine1: true,
        city: true,
        state: true,
        zipCode: true,
      }
      : {}),
    ...(hasSearchQuery
      ? {
        plusOneFirstName: true,
        plusOneLastName: true,
        addressLine2: true,
        country: true,
      }
      : {}),
    ...(hasDietaryFilter || hasSearchQuery ? { dietaryNotes: true } : {}),
    ...(hasHouseholdMembers
      ? {
        members: {
          orderBy: { displayOrder: 'asc' as const },
          select: {
            role: true,
            email: true,
            phone: true,
            displayOrder: true,
            ...(hasDietaryFilter ? { dietaryNotes: true } : {}),
            ...(hasSearchQuery
              ? {
                fullName: true,
                firstName: true,
                lastName: true,
              }
              : {}),
          },
        },
      }
      : {}),
  };
}

function sanitizeBroadcastHttpOrigin(url: string | null | undefined): string {
  const sanitized = sanitizeUrl(url);
  if (!sanitized) {
    return '';
  }
  try {
    const parsed = new URL(sanitized);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      Boolean(parsed.hostname)
    ) {
      return sanitized.replace(/\/+$/, '');
    }
  } catch {
    return '';
  }
  return '';
}

function sanitizeFallbackRequestOrigin(url: string | null | undefined): string {
  const sanitized = sanitizeBroadcastHttpOrigin(url);
  if (!sanitized) {
    return '';
  }
  try {
    const parsed = new URL(sanitized);
    if (parsed.username || parsed.password || !isHostAllowed(parsed.host)) {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

function resolveBroadcastBaseUrl(
  configBaseUrl: string | null | undefined,
  requestOrigin?: string
): { baseUrl: string; baseUrlWarning?: string } {
  const configured = sanitizeBroadcastHttpOrigin(configBaseUrl);
  if (configured) {
    return { baseUrl: configured };
  }

  const fallbackOrigin =
    sanitizeFallbackRequestOrigin(requestOrigin) || DEFAULT_FALLBACK_ORIGIN;

  const rawConfigured = (configBaseUrl || '').trim();
  const baseUrlWarning = rawConfigured
    ? `Site Base URL is invalid or unsafe in Settings; falling back to ${fallbackOrigin} for personalized RSVP links.`
    : `Site Base URL is empty in Settings; falling back to ${fallbackOrigin} for personalized RSVP links.`;
  console.warn(`[BroadcastService] ${baseUrlWarning}`);

  return {
    baseUrl: fallbackOrigin,
    baseUrlWarning,
  };
}
import { MultiChannelMessagingProvider, formatEmailHtmlBody } from './providers';
import {
  SendBroadcastInput,
  PreviewBroadcastInput,
  SendTestBroadcastInput,
  BroadcastTargetFilters,
  BroadcastHistoryItem,
  BroadcastHistoryQueryOptions,
  BroadcastDetailQueryOptions,
  BroadcastRetrySummary,
  DispatchResult,
  BroadcastChannel,
  BroadcastTemplateContext,
} from './types';

const MISSING_CONTACT_PLACEHOLDER = 'Missing Contact Info';

type FinalBroadcastStatus = 'SENT' | 'PARTIALLY_SENT' | 'FAILED';

interface PreparedBroadcastRecipient {
  id: string;
  broadcastId: string;
  invitationCodeId: string | null;
  guestName: string;
  destination: string;
  status: string;
  error: string | null;
}

interface RecipientDispatchTarget {
  recipientId: string;
  destination: string;
  previousDestination?: string;
  guestName: string;
  code?: string | null;
  householdName?: string | null;
}

function getMissingContactError(channel: BroadcastChannel): string {
  return `Missing ${channel === 'EMAIL' ? 'email address' : 'phone number'}`;
}

function buildRetryRecipientSelect(channel: BroadcastChannel): Prisma.BroadcastRecipientSelect {
  const memberSelect: Prisma.HouseholdMemberSelect =
    channel === 'EMAIL'
      ? {
        role: true,
        email: true,
        displayOrder: true,
      }
      : {
        role: true,
        phone: true,
        displayOrder: true,
      };

  const invitationCodeSelect: Prisma.InvitationCodeSelect = {
    code: true,
    householdName: true,
    ...(channel === 'EMAIL' ? { email: true } : { extraFields: true }),
    members: {
      where: { role: { not: 'CHILD' } },
      select: memberSelect,
      orderBy: { displayOrder: 'asc' },
    },
  };

  return {
    id: true,
    invitationCodeId: true,
    destination: true,
    guestName: true,
    status: true,
    invitationCode: {
      select: invitationCodeSelect,
    },
  };
}

function resolveRetryDestination(
  recipient: {
    invitationCodeId?: string | null;
    destination?: string | null;
    invitationCode?: {
      code?: string | null;
      householdName?: string | null;
      email?: string | null;
      extraFields?: unknown;
      members?: unknown;
    } | null;
  },
  channel: BroadcastChannel
): { destination: string; hasValidContact: boolean } {
  const invitationCode = recipient.invitationCode;
  const hasLiveContactFields =
    Boolean(invitationCode) &&
    ('email' in invitationCode! ||
      'extraFields' in invitationCode! ||
      'members' in invitationCode!);

  if (hasLiveContactFields) {
    const liveContact =
      channel === 'EMAIL'
        ? getGuestEmail(invitationCode)
        : getGuestPhone(invitationCode);
    if (liveContact && liveContact !== MISSING_CONTACT_PLACEHOLDER) {
      return { destination: liveContact, hasValidContact: true };
    }
    return { destination: MISSING_CONTACT_PLACEHOLDER, hasValidContact: false };
  }

  const stored = typeof recipient.destination === 'string' ? recipient.destination.trim() : '';
  if (stored && stored !== MISSING_CONTACT_PLACEHOLDER) {
    return { destination: stored, hasValidContact: true };
  }
  return { destination: MISSING_CONTACT_PLACEHOLDER, hasValidContact: false };
}

interface RecipientBatchOutcome {
  target: RecipientDispatchTarget;
  result: DispatchResult;
}

export class BroadcastService {
  private static formatWeddingDate(
    weddingDate?: Date | string | null,
    timezone?: string | null
  ): string {
    return weddingDate ? formatVenueWeddingDate(weddingDate, timezone) : '';
  }

  private static buildTemplateContext(
    guest: {
      guestName?: string | null;
      code?: string | null;
      householdName?: string | null;
    },
    config:
      | {
        weddingDate?: Date | string | null;
        timezone?: string | null;
        venueName?: string | null;
        venueAddress?: string | null;
        venueCity?: string | null;
        venueState?: string | null;
        partner1Name?: string | null;
        partner2Name?: string | null;
        brideName?: string | null;
        groomName?: string | null;
        heroTitle?: string | null;
      }
      | null
      | undefined,
    baseUrl: string
  ): BroadcastTemplateContext {
    const invitationCode = guest.code || '';
    const p1 = (config?.partner1Name || config?.brideName || '').trim();
    const p2 = (config?.partner2Name || config?.groomName || '').trim();
    const coupleNames =
      p1 && p2 ? `${p1} & ${p2}` : p1 || p2 || config?.heroTitle || 'Our Wedding';
    const venueLocation = [
      config?.venueName,
      config?.venueAddress,
      config?.venueCity,
      config?.venueState,
    ]
      .map((part) => (typeof part === 'string' ? part.trim() : ''))
      .filter(Boolean)
      .join(', ');

    return {
      guestName: guest.guestName ?? '',
      invitationCode,
      code: invitationCode,
      rsvpUrl: buildGuestRsvpUrl(baseUrl, invitationCode),
      baseUrl,
      householdName: guest.householdName || '',
      weddingDate: this.formatWeddingDate(config?.weddingDate, config?.timezone),
      venueName: config?.venueName || '',
      venueLocation,
      coupleNames,
    };
  }

  private static renderMessageContent(params: {
    guest: {
      guestName?: string | null;
      code?: string | null;
      householdName?: string | null;
    };
    config: Record<string, any> | null | undefined;
    baseUrl: string;
    channel: BroadcastChannel;
    body: string;
    subject?: string | null;
    escapeEmailBody?: boolean;
    isTest?: boolean;
  }): { body: string; subject: string | undefined } {
    const context = this.buildTemplateContext(params.guest, params.config, params.baseUrl);
    const isEmail = params.channel === 'EMAIL';
    const escapeHtml = isEmail && (params.escapeEmailBody ?? true);
    const effectiveTemplateBody = isEmail
      ? params.body
      : stripStationeryCardDirective(params.body);
    const renderedBody = renderBroadcastTemplate(effectiveTemplateBody, context, { escapeHtml });

    if (params.isTest) {
      if (!isEmail) {
        return { body: renderedBody, subject: undefined };
      }
      const sanitizedSubject = params.subject
        ? sanitizeEmailSubject(renderBroadcastTemplate(params.subject, context))
        : '';
      const baseSubject = sanitizedSubject || 'Broadcast Test';
      const prefixedSubject = baseSubject.startsWith('[TEST]')
        ? baseSubject
        : `[TEST] ${baseSubject}`;
      return { body: renderedBody, subject: prefixedSubject };
    }

    if (!params.subject) {
      return { body: renderedBody, subject: undefined };
    }

    const rawSubject = renderBroadcastTemplate(params.subject, context);
    const renderedSubject = isEmail ? sanitizeEmailSubject(rawSubject) : rawSubject;
    return { body: renderedBody, subject: renderedSubject };
  }

  private static async dispatchChannelMessage(
    provider: MultiChannelMessagingProvider,
    channel: BroadcastChannel,
    to: string,
    body: string,
    subject?: string
  ): Promise<DispatchResult> {
    if (channel === 'EMAIL') {
      return provider.sendEmail({
        to,
        subject: subject ?? '',
        body,
      });
    }
    return provider.sendSms({
      to,
      body,
    });
  }

  private static pendingRecoveryDispatches = new Set<Promise<unknown>>();

  /**
   * Awaits all in-flight background guest sign-in recovery dispatches.
   * Intended for deterministic synchronization in automated tests.
   */
  static async flushPendingRecoveryDispatches(): Promise<void> {
    while (this.pendingRecoveryDispatches.size > 0) {
      const pending = Array.from(this.pendingRecoveryDispatches);
      await Promise.allSettled(pending);
    }
  }

  private static buildGuestRecoveryCandidateWhere(
    parsedIdentifier: ParsedRecoveryIdentifier
  ): Prisma.InvitationCodeWhereInput {
    if (parsedIdentifier.kind === 'email') {
      const targetEmail = parsedIdentifier.email;
      return {
        ...ELIGIBLE_GUEST_INVITATION_WHERE,
        OR: [
          { email: { equals: targetEmail, mode: 'insensitive' } },
          {
            members: {
              some: {
                role: { not: 'CHILD' },
                email: { equals: targetEmail, mode: 'insensitive' },
              },
            },
          },
          { extraFields: { path: ['email'], string_contains: targetEmail, mode: 'insensitive' } },
          { extraFields: { path: ['Email'], string_contains: targetEmail, mode: 'insensitive' } },
          {
            extraFields: {
              path: ['guestEmail'],
              string_contains: targetEmail,
              mode: 'insensitive',
            },
          },
          {
            extraFields: {
              path: ['contactEmail'],
              string_contains: targetEmail,
              mode: 'insensitive',
            },
          },
        ],
      };
    }

    return buildGuestNameSearchWhere(parsedIdentifier);
  }

  /**
   * Dispatches a personalized one-click `/guest?code=` sign-in link to a matched
   * invited household via the active email or SMS provider, enforcing early identifier
   * and per-household send cooldowns, targeted PostgreSQL filtering, narrow column
   * projections, and optional post-response `after()` delivery with cooldown rollback
   * on provider failure.
   */
  static async requestGuestSignInRecoveryLink(params: {
    parsedIdentifier: ParsedRecoveryIdentifier;
    config?: Record<string, any> | null;
    requestOrigin?: string;
    nowMs?: number;
    deliveryMode?: 'after' | 'inline';
    awaitDelivery?: boolean;
  }): Promise<{ dispatched: boolean; channel?: BroadcastChannel }> {
    const config = params.config ?? (await getAppConfig());
    const emailActive = isEmailProviderActive(config);
    const smsActive = isSmsProviderActive(config);
    if (!emailActive && !smsActive) {
      return { dispatched: false };
    }

    const nowMs = params.nowMs ?? Date.now();
    if (isRecoveryIdentifierOnCooldown(params.parsedIdentifier, nowMs)) {
      return { dispatched: false };
    }

    const recoverySelect = {
      id: true,
      code: true,
      guestName: true,
      householdName: true,
      email: true,
      plusOneFirstName: true,
      plusOneLastName: true,
      partyTags: true,
      extraFields: true,
      isSample: true,
      members: ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY,
    };

    const candidates = await prisma.invitationCode.findMany({
      where: this.buildGuestRecoveryCandidateWhere(params.parsedIdentifier),
      select: recoverySelect,
      take: 50,
    });

    const matched = findUnambiguousRecoverableInvitation(candidates, params.parsedIdentifier);
    if (!matched) {
      return { dispatched: false };
    }

    const { invitation, preferredEmail } = matched;
    const cooldownKey = invitation.id || invitation.code.trim().toUpperCase();
    if (isHouseholdOnRecoveryCooldown(cooldownKey, nowMs)) {
      return { dispatched: false };
    }

    const resolvedEmail = preferredEmail || getGuestEmail(invitation);
    const resolvedPhone = getGuestPhone(invitation);

    let channel: BroadcastChannel | null = null;
    let destination: string | null = null;

    if (emailActive && resolvedEmail) {
      channel = 'EMAIL';
      destination = resolvedEmail;
    } else if (smsActive && resolvedPhone) {
      channel = 'SMS';
      destination = resolvedPhone;
    }

    if (!channel || !destination) {
      return { dispatched: false };
    }

    const targetChannel: BroadcastChannel = channel;
    const targetDestination: string = destination;

    const { baseUrl } = resolveBroadcastBaseUrl(config?.baseUrl, params.requestOrigin);
    const emailTemplateBody = [
      'Hello {{guestName}},',
      '',
      'Here is your personal one-click sign-in link to access the Guest Portal, submit or update your RSVPs, and review your household details for {{coupleNames}}:',
      '',
      '{{rsvpUrl}}',
      '',
      'Open the link above on any device to sign in automatically. If you did not request this link, you can safely ignore this message.',
    ].join('\n');
    const smsTemplateBody =
      '{{coupleNames}}: Open your personal one-click Guest Portal & RSVP sign-in link for {{guestName}}: {{rsvpUrl}}';

    const rendered = this.renderMessageContent({
      guest: {
        guestName: invitation.guestName,
        code: invitation.code,
        householdName: invitation.householdName,
      },
      config,
      baseUrl,
      channel: targetChannel,
      body: targetChannel === 'EMAIL' ? emailTemplateBody : smsTemplateBody,
      subject:
        targetChannel === 'EMAIL'
          ? 'Your Guest Portal Sign-In Link — {{coupleNames}}'
          : undefined,
    });

    const claimedCooldown: ClaimedRecoveryCooldown = claimRecoveryCooldown({
      householdKey: cooldownKey,
      parsedIdentifier: params.parsedIdentifier,
      invitation,
      nowMs,
    });

    const provider = new MultiChannelMessagingProvider(config);

    let deliveryPromise: Promise<boolean> | undefined;
    const executeDelivery = (): Promise<boolean> => {
      if (!deliveryPromise) {
        const run = (async (): Promise<boolean> => {
          try {
            const result = await this.dispatchChannelMessage(
              provider,
              targetChannel,
              targetDestination,
              rendered.body,
              rendered.subject
            );
            if (!result.success) {
              clearClaimedRecoveryCooldown(claimedCooldown);
              console.error(
                '[BroadcastService] Guest sign-in link recovery dispatch failed:',
                result.error
              );
              return false;
            }
            return true;
          } catch (err: unknown) {
            clearClaimedRecoveryCooldown(claimedCooldown);
            console.error(
              '[BroadcastService] Unexpected error during guest sign-in link recovery dispatch:',
              err
            );
            return false;
          }
        })();
        const tracked = run.finally(() => {
          this.pendingRecoveryDispatches.delete(tracked);
        });
        this.pendingRecoveryDispatches.add(tracked);
        deliveryPromise = tracked;
      }
      return deliveryPromise;
    };

    if (params.awaitDelivery === true) {
      const succeeded = await executeDelivery();
      return succeeded ? { dispatched: true, channel: targetChannel } : { dispatched: false };
    }

    const effectiveDeliveryMode =
      params.deliveryMode ?? (params.awaitDelivery === false ? 'after' : 'inline');
    if (effectiveDeliveryMode === 'after') {
      if (typeof after === 'function') {
        try {
          after(async () => {
            await executeDelivery();
          });
          return { dispatched: true, channel: targetChannel };
        } catch {
          // Called outside an active Next.js request scope
        }
      }
      if (params.awaitDelivery === false) {
        void executeDelivery();
        return { dispatched: true, channel: targetChannel };
      }
    }

    const succeeded = await executeDelivery();
    if (!succeeded) {
      return { dispatched: false };
    }

    return { dispatched: true, channel: targetChannel };
  }

  private static deriveBroadcastStatus(
    sentCount: number,
    failedCount: number
  ): FinalBroadcastStatus {
    if (failedCount === 0) {
      return 'SENT';
    }
    return sentCount > 0 ? 'PARTIALLY_SENT' : 'FAILED';
  }

  private static async persistOutcomeBatch(
    outcomes: RecipientBatchOutcome[],
    fallbackError: string
  ): Promise<void> {
    if (outcomes.length === 0) {
      return;
    }

    const successfulRecipientIds: string[] = [];
    const failedRecipientIdsByError = new Map<string, string[]>();
    const destinationChangedSuccesses: Array<{ recipientId: string; destination: string }> = [];
    const destinationChangedFailures: Array<{
      recipientId: string;
      destination: string;
      error: string;
    }> = [];

    for (const { target, result } of outcomes) {
      const destinationChanged =
        target.previousDestination !== undefined &&
        target.destination !== target.previousDestination;

      if (result.success) {
        if (destinationChanged) {
          destinationChangedSuccesses.push({
            recipientId: target.recipientId,
            destination: target.destination,
          });
        } else {
          successfulRecipientIds.push(target.recipientId);
        }
      } else {
        const errorText = result.error || fallbackError;
        if (destinationChanged) {
          destinationChangedFailures.push({
            recipientId: target.recipientId,
            destination: target.destination,
            error: errorText,
          });
        } else {
          const group = failedRecipientIdsByError.get(errorText);
          if (group) {
            group.push(target.recipientId);
          } else {
            failedRecipientIdsByError.set(errorText, [target.recipientId]);
          }
        }
      }
    }

    const recipientDelegate = prisma.broadcastRecipient as {
      updateMany?: typeof prisma.broadcastRecipient.updateMany;
    };
    const canUpdateMany = typeof recipientDelegate?.updateMany === 'function';
    const canExecuteRaw =
      typeof (prisma as unknown as { $executeRaw?: unknown }).$executeRaw === 'function';
    const writeOperations: Array<() => Promise<unknown>> = [];
    const sentAt = new Date();

    if (destinationChangedSuccesses.length > 0) {
      if (canExecuteRaw) {
        for (let i = 0; i < destinationChangedSuccesses.length; i += RECIPIENT_CHUNK_SIZE) {
          const chunk = destinationChangedSuccesses.slice(i, i + RECIPIENT_CHUNK_SIZE);
          const valueTuples = chunk.map(
            (item) => Prisma.sql`(${item.recipientId}::text, ${item.destination}::text)`
          );
          writeOperations.push(() =>
            prisma.$executeRaw(
              Prisma.sql`
                UPDATE "BroadcastRecipient" AS br
                SET "destination" = v.destination,
                    "status" = 'SENT',
                    "error" = NULL,
                    "sentAt" = ${sentAt},
                    "updatedAt" = ${sentAt}
                FROM (VALUES ${Prisma.join(valueTuples)}) AS v(id, destination)
                WHERE br."id" = v.id
              `
            )
          );
        }
      } else {
        for (const item of destinationChangedSuccesses) {
          writeOperations.push(() =>
            prisma.broadcastRecipient.update({
              where: { id: item.recipientId },
              data: {
                destination: item.destination,
                status: 'SENT',
                error: null,
                sentAt,
              },
            })
          );
        }
      }
    }

    if (destinationChangedFailures.length > 0) {
      if (canExecuteRaw) {
        for (let i = 0; i < destinationChangedFailures.length; i += RECIPIENT_CHUNK_SIZE) {
          const chunk = destinationChangedFailures.slice(i, i + RECIPIENT_CHUNK_SIZE);
          const valueTuples = chunk.map(
            (item) =>
              Prisma.sql`(${item.recipientId}::text, ${item.destination}::text, ${item.error}::text)`
          );
          writeOperations.push(() =>
            prisma.$executeRaw(
              Prisma.sql`
                UPDATE "BroadcastRecipient" AS br
                SET "destination" = v.destination,
                    "status" = 'FAILED',
                    "error" = v.error,
                    "updatedAt" = ${sentAt}
                FROM (VALUES ${Prisma.join(valueTuples)}) AS v(id, destination, error)
                WHERE br."id" = v.id
              `
            )
          );
        }
      } else {
        for (const item of destinationChangedFailures) {
          writeOperations.push(() =>
            prisma.broadcastRecipient.update({
              where: { id: item.recipientId },
              data: {
                destination: item.destination,
                status: 'FAILED',
                error: item.error,
              },
            })
          );
        }
      }
    }

    if (successfulRecipientIds.length > 0) {
      if (canUpdateMany) {
        writeOperations.push(() =>
          prisma.broadcastRecipient.updateMany({
            where: { id: { in: successfulRecipientIds } },
            data: {
              status: 'SENT',
              error: null,
              sentAt,
            },
          })
        );
      } else {
        for (const recipientId of successfulRecipientIds) {
          writeOperations.push(() =>
            prisma.broadcastRecipient.update({
              where: { id: recipientId },
              data: {
                status: 'SENT',
                error: null,
                sentAt,
              },
            })
          );
        }
      }
    }

    for (const [errorText, failedIds] of failedRecipientIdsByError.entries()) {
      if (canUpdateMany) {
        writeOperations.push(() =>
          prisma.broadcastRecipient.updateMany({
            where: { id: { in: failedIds } },
            data: {
              status: 'FAILED',
              error: errorText,
            },
          })
        );
      } else {
        for (const recipientId of failedIds) {
          writeOperations.push(() =>
            prisma.broadcastRecipient.update({
              where: { id: recipientId },
              data: {
                status: 'FAILED',
                error: errorText,
              },
            })
          );
        }
      }
    }

    if (writeOperations.length === 0) {
      return;
    }

    const usesChangedDestinationFallback =
      !canExecuteRaw &&
      (destinationChangedSuccesses.length > 0 || destinationChangedFailures.length > 0);
    const writeConcurrency = usesChangedDestinationFallback
      ? RETRY_FALLBACK_WRITE_CONCURRENCY
      : BATCH_WRITE_CONCURRENCY;

    let nextIndex = 0;
    const workerCount = Math.min(writeConcurrency, writeOperations.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (nextIndex < writeOperations.length) {
          const currentIndex = nextIndex++;
          await writeOperations[currentIndex]();
        }
      })
    );
  }

  private static async persistDispatchBatch(outcomes: RecipientBatchOutcome[]): Promise<void> {
    await this.persistOutcomeBatch(outcomes, 'Dispatch failed');
  }

  private static async persistRetryBatch(outcomes: RecipientBatchOutcome[]): Promise<void> {
    await this.persistOutcomeBatch(outcomes, 'Retry failed');
  }

  private static async runThrottledRecipientBatches(params: {
    targets: RecipientDispatchTarget[];
    channel: BroadcastChannel;
    subject?: string | null;
    body: string;
    config: any;
    baseUrl: string;
    persistBatch: (_outcomes: RecipientBatchOutcome[]) => Promise<void>;
    provider?: MultiChannelMessagingProvider;
  }): Promise<{ sentCount: number; failedCount: number }> {
    const { targets, channel, subject, body, config, baseUrl, persistBatch } = params;
    const ownsProvider = !params.provider;
    const provider = params.provider ?? new MultiChannelMessagingProvider(config);
    const batchSize = config.broadcastBatchSize ?? 50;
    const batchDelayMs = config.broadcastBatchDelayMs ?? 500;

    let sentCount = 0;
    let failedCount = 0;

    try {
      if (ownsProvider && channel === 'EMAIL') {
        provider.enableSmtpPool();
      }

      for (let i = 0; i < targets.length; i += batchSize) {
        const batch = targets.slice(i, i + batchSize);

        const outcomes: RecipientBatchOutcome[] = await Promise.all(
          batch.map(async (target) => {
            const rendered = this.renderMessageContent({
              guest: target,
              config,
              baseUrl,
              channel,
              body,
              subject,
            });
            const result = await this.dispatchChannelMessage(
              provider,
              channel,
              target.destination,
              rendered.body,
              rendered.subject
            );
            return { target, result };
          })
        );

        for (const { result } of outcomes) {
          if (result.success) {
            sentCount++;
          } else {
            failedCount++;
          }
        }

        await persistBatch(outcomes);

        if (i + batchSize < targets.length && batchDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
        }
      }

      return { sentCount, failedCount };
    } finally {
      if (ownsProvider) {
        await provider.close();
      }
    }
  }
  private static async buildTargetGuestQuery(filters?: BroadcastTargetFilters): Promise<{
    where: Prisma.InvitationCodeWhereInput;
    excludeSampleGuests: boolean;
    isPublicSubEvent: boolean;
    hasHouseholdMembers: boolean;
  }> {
    const excludeSampleGuests = !isStaticExportBuild();
    const hasHouseholdMembers =
      typeof (prisma as unknown as { householdMember?: { findMany?: unknown } }).householdMember
        ?.findMany === 'function';

    const where: Prisma.InvitationCodeWhereInput = {};
    if (excludeSampleGuests) {
      where.isSample = false;
    }

    const hasSelectedIds = Boolean(filters?.selectedIds && filters.selectedIds.length > 0);
    const explicitlyIncludesAddressCollection = hasAddressCollectionTag(filters?.partyTags);
    if (!hasSelectedIds && !explicitlyIncludesAddressCollection) {
      where.NOT = { partyTags: { has: ADDRESS_COLLECTION_TAG } };
    }

    let isPublicSubEvent = false;

    if (!filters) {
      return { where, excludeSampleGuests, isPublicSubEvent, hasHouseholdMembers };
    }

    if (hasSelectedIds) {
      where.id = { in: filters.selectedIds };
      return { where, excludeSampleGuests, isPublicSubEvent, hasHouseholdMembers };
    }

    if (filters.partyTags && filters.partyTags.length > 0) {
      where.partyTags = { hasSome: filters.partyTags };
    }

    if (filters.householdName && filters.householdName.trim()) {
      where.householdName = {
        contains: filters.householdName.trim(),
        mode: 'insensitive',
      };
    }

    if (filters.status === 'redeemed') {
      where.used = true;
    } else if (filters.status === 'unused') {
      where.used = false;
    }

    if (filters.partyGroup && filters.partyGroup !== 'all') {
      where.partyGroup = filters.partyGroup;
    }

    if (filters.subEventId) {
      const subEvent =
        typeof (prisma as any).subEvent?.findUnique === 'function'
          ? await (prisma as any).subEvent.findUnique({
            where: { id: filters.subEventId },
            select: { id: true, isPrivate: true },
          })
          : undefined;

      isPublicSubEvent = Boolean(subEvent && subEvent.isPrivate === false);
      const rsvpStatus = filters.subEventRsvpStatus || 'all';
      const andClauses: Prisma.InvitationCodeWhereInput[] = [];

      if (!isPublicSubEvent) {
        andClauses.push({
          subEventAccesses: {
            some: {
              subEventId: filters.subEventId,
            },
          },
        });
      }

      if (rsvpStatus === 'pending') {
        andClauses.push({
          OR: [
            {
              subEventRsvps: {
                none: {
                  subEventId: filters.subEventId,
                },
              },
            },
            {
              subEventRsvps: {
                some: {
                  subEventId: filters.subEventId,
                  status: 'pending',
                },
              },
            },
          ],
        });
      } else if (rsvpStatus !== 'all') {
        andClauses.push({
          subEventRsvps: {
            some: {
              subEventId: filters.subEventId,
              status: rsvpStatus,
            },
          },
        });
      }

      if (andClauses.length === 1 && !('OR' in andClauses[0])) {
        Object.assign(where, andClauses[0]);
      } else if (andClauses.length > 0) {
        where.AND = andClauses;
      }
    }

    return { where, excludeSampleGuests, isPublicSubEvent, hasHouseholdMembers };
  }

  /**
   * Resolves target invitation code records based on filter criteria using
   * minimal column projections and SQL sample/tag pushdown.
   */
  static async resolveTargetGuests(filters?: BroadcastTargetFilters) {
    const { where, excludeSampleGuests, isPublicSubEvent, hasHouseholdMembers } =
      await this.buildTargetGuestQuery(filters);
    const select = buildTargetGuestSelect(filters, hasHouseholdMembers, 'dispatch');

    const records = await prisma.invitationCode.findMany({
      where,
      select,
    });

    if (!Array.isArray(records)) {
      return records;
    }

    return filterTargetGuestsInMemory(records, filters, {
      applyDbPredicates: false,
      isPublicSubEvent,
      excludeSampleGuests,
    });
  }

  /**
   * Streams matching target guests in deterministic cursor-paginated pages bounded
   * to RECIPIENT_CHUNK_SIZE so dispatch workers hold only one page in memory at a time.
   */
  private static async *streamTargetGuestPages(
    filters?: BroadcastTargetFilters,
    pageSize: number = RECIPIENT_CHUNK_SIZE
  ): AsyncGenerator<Awaited<ReturnType<typeof BroadcastService.resolveTargetGuests>>, void, void> {
    const { where, excludeSampleGuests, isPublicSubEvent, hasHouseholdMembers } =
      await this.buildTargetGuestQuery(filters);
    const select = buildTargetGuestSelect(filters, hasHouseholdMembers, 'dispatch');
    const boundedPageSize = Math.max(1, Math.min(Math.trunc(pageSize), RECIPIENT_CHUNK_SIZE));

    let cursorId: string | undefined;

    while (true) {
      const records = await prisma.invitationCode.findMany({
        where,
        select,
        orderBy: { id: 'asc' },
        take: boundedPageSize,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
      });

      if (!Array.isArray(records) || records.length === 0) {
        break;
      }

      const lastRecordId = records[records.length - 1]?.id;
      if (cursorId !== undefined && typeof lastRecordId === 'string' && lastRecordId === cursorId) {
        break;
      }

      const filtered = filterTargetGuestsInMemory(records, filters, {
        applyDbPredicates: false,
        isPublicSubEvent,
        excludeSampleGuests,
      });

      if (filtered.length > 0) {
        yield filtered;
      }

      if (records.length !== boundedPageSize || typeof lastRecordId !== 'string' || !lastRecordId) {
        break;
      }

      cursorId = lastRecordId;
    }
  }

  /**
   * Computes the matched recipient count for the given target filters without
   * hydrating full guest objects when PostgreSQL `$queryRaw` or SQL-expressible
   * Prisma counts are available.
   */
  private static async countTargetGuests(filters?: BroadcastTargetFilters): Promise<number> {
    const { where, excludeSampleGuests, isPublicSubEvent, hasHouseholdMembers } =
      await this.buildTargetGuestQuery(filters);

    if (hasPrismaQueryRaw()) {
      const rows = await prisma.$queryRaw<Array<{ count: number | bigint | string }>>(
        buildBroadcastAudienceCountQuery({
          filters,
          excludeSampleGuests,
          isPublicSubEvent,
          hasHouseholdMembers,
        })
      );
      if (Array.isArray(rows)) {
        return Number(rows[0]?.count ?? 0);
      }
    }

    if (
      !hasInMemoryOnlyFilters(filters) &&
      typeof (prisma.invitationCode as { count?: unknown })?.count === 'function'
    ) {
      const count = await prisma.invitationCode.count({ where });
      if (typeof count === 'number') {
        return count;
      }
    }

    const select = buildTargetGuestSelect(filters, hasHouseholdMembers, 'count');
    const records = await prisma.invitationCode.findMany({
      where,
      select,
    });

    if (!Array.isArray(records)) {
      return 0;
    }

    return filterTargetGuestsInMemory(records, filters, {
      applyDbPredicates: false,
      isPublicSubEvent,
      excludeSampleGuests,
    }).length;
  }

  /**
   * Resolves preview audience counts and at most one sample guest row using a single
   * PostgreSQL aggregate query when `$queryRaw` is available, falling back to Prisma
   * count / findMany when `$queryRaw` is absent in unit test mocks.
   */
  private static async resolvePreviewAudienceSummary(params: {
    filters?: BroadcastTargetFilters;
    channel: BroadcastChannel;
    needSampleGuest: boolean;
  }): Promise<{
    sampleGuest: any | null;
    matchedCount: number;
    missingContactCount: number;
  } | null> {
    const { filters, channel, needSampleGuest } = params;
    const { where, excludeSampleGuests, isPublicSubEvent, hasHouseholdMembers } =
      await this.buildTargetGuestQuery(filters);

    if (hasPrismaQueryRaw()) {
      const rows = await prisma.$queryRaw<
        Array<{
          matchedCount: number | bigint | string;
          missingContactCount: number | bigint | string;
          sampleGuestId: string | null;
        }>
      >(
        buildBroadcastPreviewAggregateQuery({
          filters,
          channel,
          needSampleGuest,
          excludeSampleGuests,
          isPublicSubEvent,
          hasHouseholdMembers,
        })
      );

      if (Array.isArray(rows)) {
        const aggregate = rows[0];
        const matchedCount = Number(aggregate?.matchedCount ?? 0);
        const missingContactCount = Number(aggregate?.missingContactCount ?? 0);
        const sampleGuestId =
          needSampleGuest && matchedCount > 0 && typeof aggregate?.sampleGuestId === 'string'
            ? aggregate.sampleGuestId
            : null;

        const sampleGuest = sampleGuestId
          ? await prisma.invitationCode.findUnique({
            where: { id: sampleGuestId },
            select: buildPreviewSampleGuestSelect(hasHouseholdMembers),
          })
          : null;

        return {
          sampleGuest,
          matchedCount,
          missingContactCount,
        };
      }
    }

    const canSqlCount =
      !hasInMemoryOnlyFilters(filters) &&
      typeof (prisma.invitationCode as { count?: unknown })?.count === 'function';

    if (canSqlCount) {
      const matchedCount = await prisma.invitationCode.count({ where });
      if (typeof matchedCount === 'number') {
        if (matchedCount === 0) {
          return {
            sampleGuest: null,
            matchedCount: 0,
            missingContactCount: 0,
          };
        }

        const previewSelect = buildPreviewSampleGuestSelect(hasHouseholdMembers);
        const sampleGuestPromise = needSampleGuest
          ? typeof (prisma.invitationCode as { findFirst?: unknown })?.findFirst === 'function'
            ? prisma.invitationCode.findFirst({ where, select: previewSelect })
            : prisma.invitationCode
              .findMany({ where, take: 1, select: previewSelect })
              .then((rows) => (Array.isArray(rows) ? rows[0] ?? null : null))
          : Promise.resolve(null);

        const missingContactCountPromise = (async (): Promise<number> => {
          if (channel === 'EMAIL') {
            const missingEmailWhere: Prisma.InvitationCodeWhereInput = {
              AND: [
                where,
                { OR: [{ email: null }, { email: '' }] },
                ...(hasHouseholdMembers
                  ? [
                    {
                      members: {
                        none: {
                          role: { not: 'CHILD' },
                          AND: [{ email: { not: null } }, { email: { not: '' } }],
                        },
                      },
                    },
                  ]
                  : []),
              ],
            };
            const missingEmailCount = await prisma.invitationCode.count({
              where: missingEmailWhere,
            });
            if (typeof missingEmailCount === 'number') {
              return missingEmailCount;
            }
          }

          const contactSelect: Prisma.InvitationCodeSelect =
            channel === 'EMAIL'
              ? {
                email: true,
                ...(hasHouseholdMembers
                  ? {
                    members: {
                      where: { role: { not: 'CHILD' } },
                      orderBy: { displayOrder: 'asc' as const },
                      select: { role: true, email: true, displayOrder: true },
                    },
                  }
                  : {}),
              }
              : {
                extraFields: true,
                ...(hasHouseholdMembers
                  ? {
                    members: {
                      where: { role: { not: 'CHILD' } },
                      orderBy: { displayOrder: 'asc' as const },
                      select: { role: true, phone: true, displayOrder: true },
                    },
                  }
                  : {}),
              };
          const contactRows = await prisma.invitationCode.findMany({
            where,
            select: contactSelect,
          });
          if (!Array.isArray(contactRows)) {
            return 0;
          }
          return contactRows.filter((g) => !hasBroadcastChannelContact(g, channel)).length;
        })();

        const [sampleGuest, missingContactCount] = await Promise.all([
          sampleGuestPromise,
          missingContactCountPromise,
        ]);

        return {
          sampleGuest,
          matchedCount,
          missingContactCount,
        };
      }
    }

    const select = buildTargetGuestSelect(filters, hasHouseholdMembers, 'dispatch');
    const records = await prisma.invitationCode.findMany({
      where,
      select,
    });
    if (!Array.isArray(records)) {
      return null;
    }

    const matched = filterTargetGuestsInMemory(records, filters, {
      applyDbPredicates: false,
      isPublicSubEvent,
      excludeSampleGuests,
    });

    return {
      sampleGuest: needSampleGuest && matched.length > 0 ? matched[0] : null,
      matchedCount: matched.length,
      missingContactCount: matched.filter((g) => !hasBroadcastChannelContact(g, channel)).length,
    };
  }

  private static resolveBroadcastSiteId(explicitSiteId?: string): string {
    const normalizedExplicit = explicitSiteId?.trim();
    if (normalizedExplicit) {
      return normalizedExplicit;
    }

    const adminContext = getAdminTenantContext();
    if (adminContext?.siteId) {
      return adminContext.siteId;
    }

    if (isMultisiteAuthEnabled()) {
      throw new ApiError(403, 'Forbidden: Missing verified admin tenant context');
    }

    return 'global';
  }

  /**
   * Generates a preview rendered with context from a sample guest or defaults.
   */
  static async renderPreview(input: PreviewBroadcastInput) {
    const config = await getAppConfig(this.resolveBroadcastSiteId(input.siteId));
    const { baseUrl, baseUrlWarning } = resolveBroadcastBaseUrl(
      (config as any)?.baseUrl,
      input.requestOrigin
    );
    let sampleGuest: any = null;
    let audienceSummary: {
      matchedCount: number;
      missingContactCount: number;
    } | null = null;

    if (input.sampleGuestId) {
      const hasHouseholdMembers =
        typeof (prisma as unknown as { householdMember?: { findMany?: unknown } }).householdMember
          ?.findMany === 'function';
      sampleGuest = await prisma.invitationCode.findUnique({
        where: { id: input.sampleGuestId },
        select: buildPreviewSampleGuestSelect(hasHouseholdMembers),
      });
    }

    if (!input.sampleGuestId || input.targetFilters) {
      const summary = await this.resolvePreviewAudienceSummary({
        filters: input.targetFilters,
        channel: input.channel,
        needSampleGuest: !sampleGuest,
      });
      if (summary) {
        audienceSummary = {
          matchedCount: summary.matchedCount,
          missingContactCount: summary.missingContactCount,
        };
        if (!sampleGuest && summary.sampleGuest) {
          sampleGuest = summary.sampleGuest;
        }
      }
    }

    if (!sampleGuest) {
      sampleGuest = {
        guestName: 'Jane Doe',
        code: 'JANE2026',
        householdName: 'Doe Family',
        email: 'jane@example.com',
      };
    }

    const rendered = this.renderMessageContent({
      guest: {
        guestName: sampleGuest.guestName || 'Valued Guest',
        code: sampleGuest.code,
        householdName: sampleGuest.householdName,
      },
      config,
      baseUrl,
      channel: input.channel,
      body: input.body,
      subject: input.subject,
      escapeEmailBody: false,
    });

    const destination = input.channel === 'EMAIL'
      ? (getGuestEmail(sampleGuest) || 'jane@example.com')
      : (getGuestPhone(sampleGuest) || '+15551234567');

    const audienceCounts =
      audienceSummary !== null
        ? {
          recipientCount: audienceSummary.matchedCount,
          matchedCount: audienceSummary.matchedCount,
          missingContactCount: audienceSummary.missingContactCount,
        }
        : {};

    const safeBaseUrl = sanitizeBroadcastHttpOrigin(baseUrl) || DEFAULT_FALLBACK_ORIGIN;
    const safeRsvpUrl =
      sanitizeUrl(buildGuestRsvpUrl(safeBaseUrl, sampleGuest.code || '')) ??
      '/guest';
    const htmlBody =
      input.channel === 'EMAIL' && isStationeryCardBody(rendered.body)
        ? formatEmailHtmlBody(rendered.body, {
          ...(config as Record<string, any>),
          baseUrl: safeBaseUrl,
          rsvpUrl: safeRsvpUrl,
        })
        : undefined;

    return {
      channel: input.channel,
      subject: rendered.subject,
      body: isStationeryCardBody(rendered.body)
        ? stripStationeryCardDirective(rendered.body)
        : rendered.body,
      ...(htmlBody ? { htmlBody } : {}),
      sampleGuestName: sampleGuest.guestName,
      destination,
      ...audienceCounts,
      ...(baseUrlWarning ? { baseUrlWarning } : {}),
    };
  }

  /**
   * Dispatches a single test broadcast message to a host destination.
   * Renders sample context without reading guest records or creating database entries.
   */
  static async sendTestBroadcast(input: SendTestBroadcastInput) {
    const config = await getAppConfig(this.resolveBroadcastSiteId(input.siteId));
    const { baseUrl, baseUrlWarning } = resolveBroadcastBaseUrl(
      (config as any)?.baseUrl,
      input.requestOrigin
    );

    // Resolve destination: custom override or administrator contact details from application configuration
    const destination = (input.destination?.trim()) ||
      (input.channel === 'EMAIL' ? config.contactEmail : config.twilioFromNumber);

    if (!destination) {
      throw new Error(`Recipient ${input.channel === 'EMAIL' ? 'email address' : 'phone number'} is required. No destination specified or configured.`);
    }

    if (input.channel === 'EMAIL') {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(destination)) {
        throw new Error('Invalid email address format for test destination.');
      }
    } else if (input.channel === 'SMS') {
      const e164Regex = /^\+[1-9]\d{1,14}$/;
      if (!e164Regex.test(destination)) {
        throw new Error('Invalid phone number format. Must be in E.164 format (e.g. +15551234567).');
      }
    }

    const rendered = this.renderMessageContent({
      guest: { guestName: 'Jane Doe', code: 'SAMPLE2026', householdName: 'Doe Family' },
      config,
      baseUrl,
      channel: input.channel,
      body: input.body,
      subject: input.subject,
      isTest: true,
    });

    const provider = new MultiChannelMessagingProvider(config);
    const result = await this.dispatchChannelMessage(
      provider,
      input.channel,
      destination,
      rendered.body,
      rendered.subject
    );

    if (!result.success) {
      throw new Error(result.error || `Failed to dispatch test ${input.channel.toLowerCase()}.`);
    }

    return {
      success: true,
      channel: input.channel,
      destination,
      subject: rendered.subject,
      body: rendered.body,
      ...(baseUrlWarning ? { baseUrlWarning } : {}),
    };
  }

  /**
   * Dispatches a broadcast message to target recipients in configurable batches, or schedules it for future dispatch.
   */
  static async sendBroadcast(input: SendBroadcastInput) {
    const siteId = this.resolveBroadcastSiteId(input.siteId);
    const config = await getAppConfig(siteId);
    const scheduledDate = input.scheduledFor ? new Date(input.scheduledFor) : null;
    const isFutureScheduled =
      scheduledDate && !isNaN(scheduledDate.getTime()) && scheduledDate > new Date();

    if (isFutureScheduled) {
      const totalRecipients = await this.countTargetGuests(input.targetFilters);
      if (totalRecipients === 0) {
        throw new Error('No target recipients found matching the filter criteria.');
      }

      const { baseUrlWarning } = resolveBroadcastBaseUrl(
        (config as any)?.baseUrl,
        input.requestOrigin
      );
      const broadcastMessage = await prisma.broadcastMessage.create({
        data: {
          siteId,
          channel: input.channel,
          subject: input.subject || null,
          body: input.body,
          targetFilters: (input.targetFilters as any) || {},
          status: 'SCHEDULED',
          scheduledFor: scheduledDate,
          totalRecipients,
        },
      });
      return baseUrlWarning ? { ...broadcastMessage, baseUrlWarning } : broadcastMessage;
    }

    const guestPages = this.streamTargetGuestPages(input.targetFilters);
    const firstPageResult = await guestPages.next();

    if (firstPageResult.done || firstPageResult.value.length === 0) {
      throw new Error('No target recipients found matching the filter criteria.');
    }

    const firstPage = firstPageResult.value;
    const streamedPages = (async function* () {
      yield firstPage;
      for await (const page of guestPages) {
        yield page;
      }
    })();

    return this.executeDispatch(
      input.channel,
      input.subject,
      input.body,
      input.targetFilters,
      config,
      streamedPages,
      scheduledDate || undefined,
      undefined,
      input.requestOrigin,
      firstPage.length,
      siteId
    );
  }

  private static async persistPreparedRecipients(
    preparedRecipients: PreparedBroadcastRecipient[]
  ): Promise<void> {
    if (preparedRecipients.length === 0) {
      return;
    }

    const chunks: PreparedBroadcastRecipient[][] = [];
    for (let i = 0; i < preparedRecipients.length; i += RECIPIENT_CHUNK_SIZE) {
      chunks.push(preparedRecipients.slice(i, i + RECIPIENT_CHUNK_SIZE));
    }

    const insertChunk = async (client: typeof prisma, chunk: PreparedBroadcastRecipient[]) => {
      const delegate = client.broadcastRecipient as unknown as {
        createMany?: (args: { data: PreparedBroadcastRecipient[] }) => Promise<unknown>;
        create?: (args: { data: PreparedBroadcastRecipient }) => Promise<unknown>;
      };
      if (typeof delegate?.createMany === 'function') {
        await delegate.createMany({ data: chunk });
      } else if (typeof delegate?.create === 'function') {
        for (const item of chunk) {
          await delegate.create({ data: item });
        }
      }
    };

    if (typeof prisma.$transaction === 'function') {
      await prisma.$transaction(async (tx) => {
        for (const chunk of chunks) {
          await insertChunk(tx as unknown as typeof prisma, chunk);
        }
      });
    } else {
      for (const chunk of chunks) {
        await insertChunk(prisma, chunk);
      }
    }
  }

  /**
   * Private helper to execute dispatch for a broadcast message by streaming
   * target guest pages one page at a time through a single messaging provider.
   */
  private static async executeDispatch(
    channel: BroadcastChannel,
    subject: string | undefined | null,
    body: string,
    targetFilters: BroadcastTargetFilters | undefined,
    config: any,
    guestPages: AsyncIterable<any[]>,
    scheduledFor?: Date,
    existingBroadcast?: string | { id: string; [key: string]: unknown },
    requestOrigin?: string,
    initialTotalRecipients: number = 0,
    siteId?: string
  ) {
    const { baseUrl, baseUrlWarning } = resolveBroadcastBaseUrl(config?.baseUrl, requestOrigin);
    let broadcastMessage;
    if (existingBroadcast) {
      broadcastMessage =
        typeof existingBroadcast === 'string'
          ? await prisma.broadcastMessage.findUnique({ where: { id: existingBroadcast } })
          : existingBroadcast;
    } else {
      const resolvedSiteId = siteId?.trim() || this.resolveBroadcastSiteId();
      broadcastMessage = await prisma.broadcastMessage.create({
        data: {
          siteId: resolvedSiteId,
          channel,
          subject: subject || null,
          body,
          targetFilters: (targetFilters as any) || {},
          status: 'SENDING',
          totalRecipients: initialTotalRecipients,
          scheduledFor: scheduledFor || null,
        },
      });
    }

    if (!broadcastMessage) {
      throw new Error('Broadcast message record not found');
    }

    const provider = new MultiChannelMessagingProvider(config);
    const batchDelayMs = config?.broadcastBatchDelayMs ?? 500;
    let totalRecipients = 0;
    let sentCount = 0;
    let failedCount = 0;
    let hasDispatchedAnyBatch = false;

    try {
      if (channel === 'EMAIL') {
        provider.enableSmtpPool();
      }

      for await (const pageGuests of guestPages) {
        if (!Array.isArray(pageGuests) || pageGuests.length === 0) {
          continue;
        }

        const preparedRecipients: PreparedBroadcastRecipient[] = [];
        const targets: RecipientDispatchTarget[] = [];

        for (const guest of pageGuests) {
          const destination = channel === 'EMAIL'
            ? getGuestEmail(guest)
            : getGuestPhone(guest);

          const isValid = Boolean(destination);
          const recipientId = generateSecureUUID();

          preparedRecipients.push({
            id: recipientId,
            broadcastId: broadcastMessage.id,
            invitationCodeId: guest.id || null,
            guestName: guest.guestName,
            destination: destination || 'Missing Contact Info',
            status: isValid ? 'PENDING' : 'FAILED',
            error: isValid ? null : `Missing ${channel === 'EMAIL' ? 'email address' : 'phone number'}`,
          });

          if (isValid) {
            targets.push({
              recipientId,
              destination: destination as string,
              guestName: guest.guestName,
              code: guest.code,
              householdName: guest.householdName,
            });
          } else {
            failedCount++;
          }
        }

        totalRecipients += pageGuests.length;

        await this.persistPreparedRecipients(preparedRecipients);

        if (targets.length > 0) {
          if (hasDispatchedAnyBatch && batchDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
          }

          const batchCounts = await this.runThrottledRecipientBatches({
            targets,
            channel,
            subject,
            body,
            config,
            baseUrl,
            provider,
            persistBatch: (outcomes) => this.persistDispatchBatch(outcomes),
          });

          sentCount += batchCounts.sentCount;
          failedCount += batchCounts.failedCount;
          hasDispatchedAnyBatch = true;
        }
      }
    } finally {
      await provider.close();
    }

    const finalStatus = this.deriveBroadcastStatus(sentCount, failedCount);

    const updatedMessage: any = await prisma.broadcastMessage.update({
      where: { id: broadcastMessage.id },
      data: {
        status: finalStatus,
        sentCount,
        failedCount,
        totalRecipients,
        sentAt: new Date(),
      },
    });

    return baseUrlWarning && updatedMessage
      ? { ...updatedMessage, baseUrlWarning }
      : updatedMessage;
  }

  /**
   * Processes all due scheduled broadcasts whose scheduledFor timestamp is in the past or present.
   * Uses atomic status updates to prevent race conditions across parallel workers, dispatching
   * claimed broadcasts concurrently up to a bounded worker limit with isolated error handling.
   */
  static async processScheduledBroadcasts(
    requestOrigin?: string,
    options?: { concurrency?: number; siteId?: string }
  ) {
    const now = new Date();
    const explicitSiteId = options?.siteId?.trim() || undefined;
    const dueBroadcasts = await prisma.broadcastMessage.findMany({
      where: {
        status: 'SCHEDULED',
        scheduledFor: {
          lte: now,
        },
        ...(explicitSiteId ? { siteId: explicitSiteId } : {}),
      },
    });

    if (!Array.isArray(dueBroadcasts) || dueBroadcasts.length === 0) {
      return [];
    }

    const multisiteEnabled = isMultisiteAuthEnabled();
    const tenantConfigCache = new Map<string, Promise<Awaited<ReturnType<typeof getAppConfig>>>>();
    const getTenantConfig = (tenantSiteId: string) => {
      let cached = tenantConfigCache.get(tenantSiteId);
      if (!cached) {
        cached = getAppConfig(tenantSiteId);
        tenantConfigCache.set(tenantSiteId, cached);
      }
      return cached;
    };

    const rawConcurrency = options?.concurrency ?? DEFAULT_SCHEDULED_DISPATCH_CONCURRENCY;
    const maxConcurrency = Number.isFinite(rawConcurrency)
      ? Math.max(1, Math.trunc(rawConcurrency))
      : DEFAULT_SCHEDULED_DISPATCH_CONCURRENCY;
    const workerCount = Math.min(maxConcurrency, dueBroadcasts.length);
    const processedByIndex: Array<any> = new Array(dueBroadcasts.length);
    let nextIndex = 0;

    const workerTasks = Array.from({ length: workerCount }, async () => {
      while (nextIndex < dueBroadcasts.length) {
        const currentIndex = nextIndex++;
        const broadcast = dueBroadcasts[currentIndex];
        try {
          const rawSiteId =
            typeof (broadcast as { siteId?: unknown }).siteId === 'string'
              ? (broadcast as { siteId: string }).siteId.trim()
              : '';

          if (!rawSiteId && multisiteEnabled) {
            console.error(
              '[BroadcastService] Refusing to dispatch scheduled broadcast without siteId in multi-site mode',
              { broadcastId: broadcast.id }
            );
            await prisma.broadcastMessage.updateMany({
              where: {
                id: broadcast.id,
                status: 'SCHEDULED',
              },
              data: {
                status: 'FAILED',
              },
            });
            continue;
          }

          const tenantSiteId = rawSiteId || 'global';

          // Atomic state update from SCHEDULED to SENDING
          const updateResult = await prisma.broadcastMessage.updateMany({
            where: {
              id: broadcast.id,
              status: 'SCHEDULED',
            },
            data: {
              status: 'SENDING',
            },
          });

          if (updateResult.count === 0) {
            // Concurrently processed by another worker
            continue;
          }

          const config = await getTenantConfig(tenantSiteId);

          // Stream matching guests in bounded pages at execution time
          const guestPages = this.streamTargetGuestPages(
            broadcast.targetFilters as BroadcastTargetFilters
          );

          const result = await this.executeDispatch(
            (broadcast.channel as unknown) as BroadcastChannel,
            broadcast.subject,
            broadcast.body,
            broadcast.targetFilters as BroadcastTargetFilters,
            config,
            guestPages,
            broadcast.scheduledFor || undefined,
            { ...broadcast, status: 'SENDING' },
            requestOrigin,
            0,
            tenantSiteId
          );

          processedByIndex[currentIndex] = result;
        } catch (error) {
          console.error(
            `[BroadcastService] Failed to process scheduled broadcast ${broadcast.id}:`,
            error
          );
        }
      }
    });

    await Promise.allSettled(workerTasks);

    return processedByIndex.filter((item) => item !== undefined);
  }

  /**
   * Cancels a pending scheduled broadcast.
   */
  static async cancelScheduledBroadcast(id: string, siteId?: string) {
    const resolvedSiteId = this.resolveBroadcastSiteId(siteId);
    const broadcast = await prisma.broadcastMessage.findUnique({
      where: { id, siteId: resolvedSiteId },
    });

    if (
      !broadcast ||
      (typeof (broadcast as { siteId?: unknown }).siteId === 'string' &&
        (broadcast as { siteId: string }).siteId !== resolvedSiteId)
    ) {
      throw new ApiError(404, 'Broadcast message not found.');
    }

    if (broadcast.status !== 'SCHEDULED') {
      throw new ApiError(400, 'Only pending scheduled broadcasts can be cancelled.');
    }

    return prisma.broadcastMessage.update({
      where: { id, siteId: resolvedSiteId },
      data: {
        status: 'CANCELLED',
      },
    }) as Promise<any>;
  }

  /**
   * Retrieves bounded broadcast history summary records without recipient rows.
   */
  static async getBroadcastHistory(
    options: BroadcastHistoryQueryOptions = {}
  ): Promise<BroadcastHistoryItem[]> {
    const siteId = this.resolveBroadcastSiteId(options.siteId);
    const rawLimit = options.limit ?? 50;
    const take = Math.min(Math.max(1, Math.trunc(rawLimit)), 100);
    const rawPage = options.page ?? 1;
    const page = Math.max(1, Math.trunc(rawPage));
    const skip =
      options.skip !== undefined
        ? Math.max(0, Math.trunc(options.skip))
        : (page - 1) * take;

    const rows = (await prisma.broadcastMessage.findMany({
      where: { siteId },
      orderBy: { createdAt: 'desc' },
      take,
      skip,
    })) as unknown as BroadcastHistoryItem[];

    if (
      Array.isArray(rows) &&
      rows.length > 0 &&
      typeof (prisma.broadcastRecipient as { groupBy?: unknown })?.groupBy === 'function'
    ) {
      const broadcastIds = rows.map((row) => row.id).filter(Boolean);
      if (broadcastIds.length > 0) {
        const groupedViewed = await prisma.broadcastRecipient.groupBy({
          by: ['broadcastId'],
          where: {
            broadcastId: { in: broadcastIds },
            status: 'VIEWED',
          },
          _count: { _all: true },
        });
        if (Array.isArray(groupedViewed) && groupedViewed.length > 0) {
          const viewedByBroadcast = new Map<string, number>();
          for (const entry of groupedViewed) {
            const count = entry._count?._all ?? 0;
            if (entry.broadcastId && count > 0) {
              viewedByBroadcast.set(entry.broadcastId, count);
            }
          }
          if (viewedByBroadcast.size > 0) {
            return rows.map((row) => {
              const viewedCount = viewedByBroadcast.get(row.id);
              return viewedCount ? { ...row, viewedCount } : row;
            });
          }
        }
      }
    }

    return rows;
  }

  /**
   * Counts total broadcast history records for pagination metadata.
   */
  static async countBroadcastHistory(siteId?: string): Promise<number> {
    const resolvedSiteId = this.resolveBroadcastSiteId(siteId);
    if (typeof prisma.broadcastMessage.count === 'function') {
      return prisma.broadcastMessage.count({ where: { siteId: resolvedSiteId } });
    }
    const rows = await prisma.broadcastMessage.findMany({
      where: { siteId: resolvedSiteId },
      select: { id: true },
    });
    return rows.length;
  }

  /**
   * Retrieves a single broadcast message with its full body and a paginated,
   * projected slice of ordered recipient delivery logs.
   */
  static async getBroadcastById(
    id: string,
    options: BroadcastDetailQueryOptions = {}
  ): Promise<BroadcastHistoryItem | null> {
    const siteId = this.resolveBroadcastSiteId(options.siteId);
    const rawLimit = options.limit ?? 50;
    const take = Math.min(Math.max(1, Math.trunc(rawLimit)), 100);
    const rawPage = options.page ?? 1;
    const page = Math.max(1, Math.trunc(rawPage));
    const skip = (page - 1) * take;
    const statusFilter = options.status;

    const hasGroupBy =
      typeof (prisma.broadcastRecipient as { groupBy?: unknown })?.groupBy === 'function';

    const [broadcast, grouped] = await Promise.all([
      prisma.broadcastMessage.findUnique({
        where: { id, siteId },
        include: {
          recipients: {
            ...(statusFilter ? { where: { status: statusFilter } } : {}),
            select: {
              id: true,
              guestName: true,
              destination: true,
              status: true,
              error: true,
            },
            orderBy: [
              { status: 'asc' },
              { guestName: 'asc' },
              { createdAt: 'asc' },
            ],
            take,
            skip,
          },
        },
      }) as unknown as Promise<BroadcastHistoryItem | null>,
      hasGroupBy
        ? prisma.broadcastRecipient.groupBy({
          by: ['status'],
          where: { broadcastId: id },
          _count: { _all: true },
        })
        : Promise.resolve(undefined),
    ]);

    if (
      !broadcast ||
      (typeof broadcast.siteId === 'string' && broadcast.siteId !== siteId)
    ) {
      return null;
    }

    const recipients = Array.isArray(broadcast.recipients) ? broadcast.recipients : [];
    let viewedCount = 0;
    let pendingCount = 0;
    let failedCount = broadcast.failedCount;
    let totalForPagination = statusFilter
      ? recipients.length
      : Math.max(0, broadcast.totalRecipients ?? recipients.length);
    let hasGroupedCounts = false;

    if (Array.isArray(grouped)) {
      hasGroupedCounts = true;
      let allTotal = 0;
      let filteredTotal = 0;
      let groupedFailedCount = 0;
      for (const entry of grouped) {
        const count = entry._count?._all ?? 0;
        allTotal += count;
        if (entry.status === 'VIEWED') {
          viewedCount += count;
        } else if (entry.status === 'PENDING') {
          pendingCount += count;
        } else if (entry.status === 'FAILED') {
          groupedFailedCount += count;
        }
        if (statusFilter && entry.status === statusFilter) {
          filteredTotal += count;
        }
      }
      if (allTotal > 0) {
        failedCount = groupedFailedCount;
      }
      totalForPagination = statusFilter ? filteredTotal : allTotal;
    }

    if (!hasGroupedCounts) {
      viewedCount = recipients.filter((r) => r.status === 'VIEWED').length;
      pendingCount = recipients.filter((r) => r.status === 'PENDING').length;
    }

    const totalPages = totalForPagination > 0 ? Math.ceil(totalForPagination / take) : 0;

    return {
      ...broadcast,
      failedCount,
      recipients,
      viewedCount,
      pendingCount,
      recipientsPagination: {
        page,
        limit: take,
        total: totalForPagination,
        totalPages,
      },
    };
  }

  /**
   * Streams retryable recipients in bounded keyset-paginated pages (or 250-ID chunks
   * when explicit recipientIds are provided) with channel-scoped contact projections.
   */
  private static async *streamRetryRecipientPages(
    broadcastId: string,
    channel: BroadcastChannel,
    recipientIds?: string[],
    pageSize: number = RECIPIENT_CHUNK_SIZE
  ) {
    const select = buildRetryRecipientSelect(channel);
    const boundedPageSize = Math.max(1, Math.min(Math.trunc(pageSize), RECIPIENT_CHUNK_SIZE));
    const hasExplicitRecipients = Boolean(recipientIds && recipientIds.length > 0);

    if (hasExplicitRecipients) {
      const recipientIdSet = new Set(recipientIds);
      const uniqueRecipientIds = Array.from(recipientIdSet);

      for (let i = 0; i < uniqueRecipientIds.length; i += boundedPageSize) {
        const chunk = uniqueRecipientIds.slice(i, i + boundedPageSize);
        const page = await prisma.broadcastRecipient.findMany({
          where: {
            broadcastId,
            id: { in: chunk },
          },
          select,
          orderBy: { id: 'asc' },
        });

        if (!Array.isArray(page) || page.length === 0) {
          continue;
        }

        const matched = page.filter((r) => recipientIdSet.has(r.id));
        if (matched.length > 0) {
          yield matched;
        }
      }
      return;
    }

    let lastId: string | undefined;

    while (true) {
      const page = await prisma.broadcastRecipient.findMany({
        where: {
          broadcastId,
          status: { in: ['FAILED', 'PENDING'] },
          ...(lastId ? { id: { gt: lastId } } : {}),
        },
        select,
        orderBy: { id: 'asc' },
        take: boundedPageSize,
      });

      if (!Array.isArray(page) || page.length === 0) {
        break;
      }

      const nextLastId = page[page.length - 1]?.id;
      if (lastId !== undefined && typeof nextLastId === 'string' && nextLastId === lastId) {
        break;
      }

      const retryable = page.filter(
        (r) => r.status === 'FAILED' || r.status === 'PENDING'
      );
      if (retryable.length > 0) {
        yield retryable;
      }

      if (page.length < boundedPageSize || typeof nextLastId !== 'string' || !nextLastId) {
        break;
      }

      lastId = nextLastId;
    }
  }

  /**
   * Retries dispatches for failed or pending undelivered recipients in a broadcast,
   * refreshing live guest contact info before dispatch.
   */
  static async retryFailedRecipients(
    broadcastId: string,
    recipientIds?: string[],
    requestOrigin?: string,
    siteId?: string
  ) {
    const resolvedSiteId = this.resolveBroadcastSiteId(siteId);
    const [config, broadcast] = await Promise.all([
      getAppConfig(resolvedSiteId),
      prisma.broadcastMessage.findUnique({
        where: { id: broadcastId, siteId: resolvedSiteId },
      }),
    ]);

    if (
      !broadcast ||
      (typeof (broadcast as { siteId?: unknown }).siteId === 'string' &&
        (broadcast as { siteId: string }).siteId !== resolvedSiteId)
    ) {
      throw new ApiError(404, 'Broadcast message not found.');
    }

    const channel = broadcast.channel as BroadcastChannel;
    const missingContactError = getMissingContactError(channel);
    const batchDelayMs = (config as any)?.broadcastBatchDelayMs ?? 500;

    let resolvedBaseUrl: { baseUrl: string; baseUrlWarning?: string } | null = null;
    let provider: MultiChannelMessagingProvider | null = null;
    let attemptedCount = 0;
    let dispatchedSentCount = 0;
    let dispatchedFailedCount = 0;
    let missingContactCount = 0;
    let hasDispatchedAnyBatch = false;

    try {
      for await (const pageRecipients of this.streamRetryRecipientPages(
        broadcastId,
        channel,
        recipientIds
      )) {
        if (!resolvedBaseUrl) {
          resolvedBaseUrl = resolveBroadcastBaseUrl(
            (config as any)?.baseUrl,
            requestOrigin
          );
        }

        const targets: RecipientDispatchTarget[] = [];
        const missingContactOutcomes: RecipientBatchOutcome[] = [];

        for (const recipient of pageRecipients) {
          const resolved = resolveRetryDestination(recipient, channel);
          const target: RecipientDispatchTarget = {
            recipientId: recipient.id,
            destination: resolved.destination,
            previousDestination: recipient.destination,
            guestName: recipient.guestName,
            code: recipient.invitationCode?.code,
            householdName: recipient.invitationCode?.householdName,
          };

          if (!resolved.hasValidContact) {
            missingContactOutcomes.push({
              target,
              result: {
                success: false,
                error: missingContactError,
              },
            });
          } else {
            targets.push(target);
          }
        }

        attemptedCount += pageRecipients.length;
        missingContactCount += missingContactOutcomes.length;

        if (missingContactOutcomes.length > 0) {
          await this.persistRetryBatch(missingContactOutcomes);
        }

        if (targets.length > 0) {
          if (!provider) {
            provider = new MultiChannelMessagingProvider(config);
            if (channel === 'EMAIL') {
              provider.enableSmtpPool();
            }
          }

          if (hasDispatchedAnyBatch && batchDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, batchDelayMs));
          }

          const batchCounts = await this.runThrottledRecipientBatches({
            targets,
            channel,
            subject: broadcast.subject,
            body: broadcast.body,
            config,
            baseUrl: resolvedBaseUrl.baseUrl,
            provider,
            persistBatch: (outcomes) => this.persistRetryBatch(outcomes),
          });

          dispatchedSentCount += batchCounts.sentCount;
          dispatchedFailedCount += batchCounts.failedCount;
          hasDispatchedAnyBatch = true;
        }
      }
    } finally {
      if (provider) {
        await provider.close();
      }
    }

    if (attemptedCount === 0) {
      return broadcast;
    }

    let sentCount: number | undefined;
    let failedCount: number | undefined;

    if (typeof (prisma.broadcastRecipient as { groupBy?: unknown })?.groupBy === 'function') {
      const grouped = await prisma.broadcastRecipient.groupBy({
        by: ['status'],
        where: { broadcastId },
        _count: { _all: true },
      });

      if (Array.isArray(grouped)) {
        sentCount = 0;
        failedCount = 0;
        for (const entry of grouped) {
          const count = entry._count?._all ?? 0;
          if (entry.status === 'SENT' || entry.status === 'VIEWED') {
            sentCount += count;
          } else if (entry.status === 'FAILED') {
            failedCount += count;
          }
        }
      }
    }

    if (sentCount === undefined || failedCount === undefined) {
      [sentCount, failedCount] = await Promise.all([
        prisma.broadcastRecipient.count({
          where: { broadcastId, status: { in: ['SENT', 'VIEWED'] } },
        }),
        prisma.broadcastRecipient.count({
          where: { broadcastId, status: 'FAILED' },
        }),
      ]);
    }

    const finalStatus = this.deriveBroadcastStatus(sentCount, failedCount);

    const updatedBroadcast = await prisma.broadcastMessage.update({
      where: { id: broadcastId, siteId: resolvedSiteId },
      data: {
        status: finalStatus,
        sentCount,
        failedCount,
      },
    });

    const retrySummary: BroadcastRetrySummary = {
      attemptedCount,
      sentCount: dispatchedSentCount,
      failedCount: missingContactCount + dispatchedFailedCount,
      missingContactCount,
    };
    const baseUrlWarning = resolvedBaseUrl?.baseUrlWarning;

    return {
      ...updatedBroadcast,
      ...(baseUrlWarning ? { baseUrlWarning } : {}),
      retrySummary,
    };
  }
}
