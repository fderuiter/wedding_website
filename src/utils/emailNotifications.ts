import { z } from 'zod';
import {
  isEmailProviderActive as isEmailProviderActiveBase,
  type OutboundMessagingConfigLike,
} from './guestSignInRecovery';
import { isAllowedSmtpPort } from './validationPrimitives';

export type { OutboundMessagingConfigLike };

const VALID_EMAIL_SCHEMA = z.email();
const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

type BroadcastMessagingModule = Pick<
  typeof import('@/features/broadcast'),
  'MultiChannelMessagingProvider' | 'escapeHtmlEntities' | 'sanitizeEmailSubject'
>;

let broadcastMessagingPromise: Promise<BroadcastMessagingModule> | null = null;

export function isEmailProviderActive(
  config: OutboundMessagingConfigLike | null | undefined,
): boolean {
  return isEmailProviderActiveBase(config, { isPortAllowed: isAllowedSmtpPort });
}

export function preloadBroadcastMessagingHelpers(): Promise<BroadcastMessagingModule> {
  if (!broadcastMessagingPromise) {
    broadcastMessagingPromise = import('@/features/broadcast').catch((err) => {
      broadcastMessagingPromise = null;
      throw err;
    });
  }
  return broadcastMessagingPromise;
}

export function isValidEmail(value: string | null | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return VALID_EMAIL_SCHEMA.safeParse(trimmed).success;
}

export function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function sanitizeEmailFailureReason(
  rawReason: unknown,
  sensitiveValues: Array<string | null | undefined>,
  maxLength: number = 300,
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
  return sanitized.slice(0, maxLength);
}
