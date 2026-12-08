import { z } from 'zod';
import { getAppConfig } from '@/lib/config';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { normalizeMealOptions } from '@/utils/rsvpPrompts';

export type RsvpEmailReceiptStatusCode =
  | 'sent'
  | 'skipped_no_email'
  | 'skipped_unconfigured'
  | 'failed';

export interface RsvpEmailReceipt {
  status: RsvpEmailReceiptStatusCode;
  maskedEmail?: string;
}

const VALID_EMAIL_SCHEMA = z.email();
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

type BroadcastMessagingModule = Pick<
  typeof import('@/features/broadcast'),
  'MultiChannelMessagingProvider' | 'escapeHtmlEntities' | 'sanitizeEmailSubject'
>;

let broadcastMessagingPromise: Promise<BroadcastMessagingModule> | null = null;

function preloadBroadcastMessagingHelpers(): Promise<BroadcastMessagingModule> {
  if (!broadcastMessagingPromise) {
    broadcastMessagingPromise = import('@/features/broadcast').catch((err) => {
      broadcastMessagingPromise = null;
      throw err;
    });
  }
  return broadcastMessagingPromise;
}

function isValidEmail(value: string | null | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return VALID_EMAIL_SCHEMA.safeParse(trimmed).success;
}

function isEmailProviderConfigured(config: Record<string, unknown> | null | undefined): boolean {
  const provider =
    typeof config?.emailProvider === 'string' ? config.emailProvider.trim().toLowerCase() : '';
  if (provider === 'smtp') {
    return typeof config?.smtpHost === 'string' && config.smtpHost.trim().length > 0;
  }
  if (provider === 'resend') {
    return typeof config?.resendApiKey === 'string' && config.resendApiKey.trim().length > 0;
  }
  if (provider === 'sendgrid') {
    return typeof config?.sendgridApiKey === 'string' && config.sendgridApiKey.trim().length > 0;
  }
  return false;
}

export function maskEmailAddress(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) {
    return '***';
  }
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex);
  if (local.length <= 1) {
    return `***${domain}`;
  }
  if (local.length === 2) {
    return `${local[0]}***${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}${domain}`;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeFailureReason(
  rawReason: unknown,
  sensitiveValues: Array<string | null | undefined>
): string {
  const baseMessage =
    rawReason instanceof Error
      ? rawReason.message
      : typeof rawReason === 'string'
        ? rawReason
        : 'Email dispatch failed';

  let sanitized = baseMessage.replace(EMAIL_PATTERN, '[REDACTED_EMAIL]');
  for (const candidate of sensitiveValues) {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    if (trimmed.length >= 2) {
      sanitized = sanitized.replace(new RegExp(escapeRegExp(trimmed), 'gi'), '[REDACTED]');
    }
  }
  return sanitized.slice(0, 240);
}

function formatEventDateForEmail(rawDate: Date | string | null | undefined, timezone: string): string {
  if (!rawDate) return '';
  const parsed = rawDate instanceof Date ? rawDate : new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return '';
  const tz = timezone.trim() || 'UTC';
  try {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: tz,
    }).format(parsed);
  } catch {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
    }).format(parsed);
  }
}

interface SubmittedRsvpSnapshot {
  subEventId?: string;
  status?: string;
  plusOneCount?: number;
  mealSelections?: unknown;
  memberRsvps?: Array<{
    householdMemberId: string;
    status: string;
    mealOptionId?: string | null;
  }>;
}

interface InvitationWithReceiptData {
  id: string;
  code: string;
  guestName: string;
  householdName?: string | null;
  email?: string | null;
  members?: Array<{
    id: string;
    fullName: string;
    role: string;
    email?: string | null;
  }>;
  subEventRsvps?: Array<{
    subEventId: string;
    status: string;
    plusOneCount?: number;
    mealSelections?: unknown;
    subEvent?: {
      id: string;
      title: string;
      startTime?: Date | string | null;
      locationName?: string | null;
      mealOptions?: unknown;
    } | null;
    memberRsvps?: Array<{
      householdMemberId: string;
      status: string;
      mealOptionId?: string | null;
    }>;
  }>;
}

export interface SendRsvpConfirmationEmailParams {
  invitationCode: string;
  submittedRsvps?: SubmittedRsvpSnapshot[];
  config?: Record<string, unknown> | null;
}

/**
 * Best-effort confirmation email sender invoked after RSVP persistence commits.
 * Never throws or rolls back database state.
 */
export async function sendRsvpConfirmationEmail(
  params: SendRsvpConfirmationEmailParams
): Promise<RsvpEmailReceipt> {
  const { invitationCode, submittedRsvps = [] } = params;

  try {
    const activeConfig =
      (params.config as Record<string, unknown> | null | undefined) ??
      ((await getAppConfig()) as Record<string, unknown> | null | undefined);

    if (!isEmailProviderConfigured(activeConfig)) {
      return { status: 'skipped_unconfigured' };
    }

    const normalizedCode = invitationCode.trim().toUpperCase();
    const invite = (await prisma.invitationCode.findFirst({
      where: { code: normalizedCode },
      include: {
        members: {
          orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
        },
        subEventRsvps: {
          include: {
            subEvent: true,
            memberRsvps: true,
          },
        },
      },
    })) as InvitationWithReceiptData | null;

    if (!invite) {
      return { status: 'skipped_no_email' };
    }

    const orderedMembers = Array.isArray(invite.members) ? invite.members : [];
    const primaryMember =
      orderedMembers.find((m) => m.role === 'PRIMARY') ?? orderedMembers[0] ?? null;
    const candidateEmail = (primaryMember?.email ?? invite.email ?? '').trim();

    if (!isValidEmail(candidateEmail)) {
      return { status: 'skipped_no_email' };
    }

    const { MultiChannelMessagingProvider, escapeHtmlEntities, sanitizeEmailSubject } =
      await preloadBroadcastMessagingHelpers();

    const coupleNames =
      typeof activeConfig?.coupleNames === 'string' && activeConfig.coupleNames.trim()
        ? activeConfig.coupleNames.trim()
        : 'Wedding';
    const timezone =
      typeof activeConfig?.timezone === 'string' && activeConfig.timezone.trim()
        ? activeConfig.timezone.trim()
        : 'UTC';
    const householdLabel = (invite.householdName || invite.guestName || 'Guest').trim();

    const memberNameById = new Map(orderedMembers.map((m) => [m.id, m.fullName.trim() || 'Guest']));
    const submittedByEventId = new Map(
      submittedRsvps
        .filter((r) => typeof r?.subEventId === 'string')
        .map((r) => [r.subEventId as string, r])
    );

    const savedEventRsvps = Array.isArray(invite.subEventRsvps)
      ? invite.subEventRsvps
        .filter((r) => r.status === 'attending' || r.status === 'declined' || submittedByEventId.has(r.subEventId))
        .sort((a, b) => {
          const aTime = a.subEvent?.startTime ? new Date(a.subEvent.startTime).getTime() : Number.MAX_SAFE_INTEGER;
          const bTime = b.subEvent?.startTime ? new Date(b.subEvent.startTime).getTime() : Number.MAX_SAFE_INTEGER;
          return aTime - bTime;
        })
      : [];

    const eventRowsHtml = savedEventRsvps
      .map((evRsvp) => {
        const title = escapeHtmlEntities(evRsvp.subEvent?.title || 'Wedding Event');
        const dateText = formatEventDateForEmail(evRsvp.subEvent?.startTime, timezone);
        const locationText = evRsvp.subEvent?.locationName?.trim() || '';
        const metaText = escapeHtmlEntities([dateText, locationText].filter(Boolean).join(' · '));
        const mealOptions = normalizeMealOptions(evRsvp.subEvent?.mealOptions);
        const mealMap = new Map(mealOptions.map((m) => [m.id, m.label]));

        const memberRows =
          Array.isArray(evRsvp.memberRsvps) && evRsvp.memberRsvps.length > 0
            ? evRsvp.memberRsvps
            : submittedByEventId.get(evRsvp.subEventId)?.memberRsvps ?? [];

        let summaryHtml = '';
        if (memberRows.length > 0) {
          const items = memberRows
            .map((mr) => {
              const memberName = escapeHtmlEntities(
                memberNameById.get(mr.householdMemberId) || 'Household Member'
              );
              const statusLabel =
                mr.status === 'attending'
                  ? 'Attending'
                  : mr.status === 'declined'
                    ? 'Declined'
                    : 'Pending';
              const mealLabel =
                mr.status === 'attending' && mr.mealOptionId
                  ? mealMap.get(mr.mealOptionId) || mr.mealOptionId
                  : null;
              const mealSuffix = mealLabel ? ` — ${escapeHtmlEntities(mealLabel)}` : '';
              return `<li style="margin:2px 0;"><strong>${memberName}:</strong> ${statusLabel}${mealSuffix}</li>`;
            })
            .join('');
          summaryHtml = `<ul style="margin:6px 0 0 18px;padding:0;color:#374151;font-size:14px;">${items}</ul>`;
        } else {
          const statusLabel = evRsvp.status === 'attending' ? 'Attending' : 'Declined';
          const legacyMeals = Array.isArray(evRsvp.mealSelections)
            ? evRsvp.mealSelections
              .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
              .map((id) => mealMap.get(id) || id)
            : [];
          const mealSuffix =
            evRsvp.status === 'attending' && legacyMeals.length > 0
              ? ` — ${escapeHtmlEntities(legacyMeals.join(', '))}`
              : '';
          summaryHtml = `<p style="margin:6px 0 0;color:#374151;font-size:14px;">${statusLabel}${mealSuffix}</p>`;
        }

        return `
          <tr>
            <td style="padding:12px 0;border-bottom:1px solid #e5e7eb;">
              <div style="font-weight:600;font-size:15px;color:#111827;">${title}</div>
              ${metaText ? `<div style="font-size:13px;color:#6b7280;margin-top:2px;">${metaText}</div>` : ''}
              ${summaryHtml}
            </td>
          </tr>
        `;
      })
      .join('');

    const subject = sanitizeEmailSubject(`${coupleNames} — RSVP Confirmation Receipt`);
    const body = `<!doctype html>
<html lang="en">
  <body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#faf9f6;color:#111827;margin:0;padding:24px;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;padding:24px;">
      <h1 style="margin:0 0 8px;font-size:20px;color:#065f46;">RSVP Confirmation Receipt</h1>
      <p style="margin:0 0 16px;font-size:14px;color:#374151;">
        Thank you, ${escapeHtmlEntities(householdLabel)}. Here is a summary of your saved RSVP responses for ${escapeHtmlEntities(coupleNames)}.
      </p>
      <table role="presentation" style="width:100%;border-collapse:collapse;">
        <tbody>
          ${eventRowsHtml || '<tr><td style="padding:12px 0;color:#374151;">Your RSVP responses have been saved.</td></tr>'}
        </tbody>
      </table>
      <p style="margin:18px 0 0;font-size:12px;color:#6b7280;">
        You can return to your guest portal at any time before the RSVP deadline to review or update your responses.
      </p>
    </div>
  </body>
</html>`;

    const messagingProvider = new MultiChannelMessagingProvider(activeConfig);
    const result = await messagingProvider.sendEmail({
      to: candidateEmail,
      subject,
      body,
      isHtml: true,
      format: 'html',
    });

    if (!result.success) {
      logger.warn('Failed to send RSVP confirmation receipt email', {
        invitationCodeId: invite.id,
        provider: String(activeConfig?.emailProvider || 'smtp').toLowerCase(),
        reason: sanitizeFailureReason(result.error, [candidateEmail, invite.guestName, invite.code]),
      });
      return { status: 'failed' };
    }

    return {
      status: 'sent',
      maskedEmail: maskEmailAddress(candidateEmail),
    };
  } catch (err: unknown) {
    logger.warn('Unexpected error sending RSVP confirmation receipt email', {
      reason: sanitizeFailureReason(err, [invitationCode]),
    });
    return { status: 'failed' };
  }
}
