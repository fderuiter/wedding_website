import { resolveModuleConfig } from './modules';

export const APP_CONFIG_SECRET_KEYS = [
  'smtpPass',
  'resendApiKey',
  'sendgridApiKey',
  'twilioAuthToken',
] as const;

export type AppConfigSecretKey = (typeof APP_CONFIG_SECRET_KEYS)[number];

export const APP_CONFIG_BACKUP_KEYS = [
  'id',
  'partner1Name',
  'partner2Name',
  'brideName',
  'groomName',
  'subdomain',
  'weddingDate',
  'baseUrl',
  'venueName',
  'venueAddress',
  'venueCity',
  'venueState',
  'venueZip',
  'latitude',
  'longitude',
  'storyText',
  'venueDescription',
  'travelAdvice',
  'heroTitle',
  'heroSubtitle',
  'seoTitle',
  'seoDescription',
  'contactEmail',
  'photoAlbumUrl',
  'autoApproveGuestPhotos',
  'guestPhotoQrTokenVersion',
  'faviconUrl',
  'ogImageUrl',
  'brandMonogram',
  'brandLogoUrl',
  'brandLogoAlt',
  'heroImageUrl',
  'heroImageAlt',
  'brandWatermarkUrl',
  'brandWatermarkAlt',
  'badgeGraphicUrl',
  'badgeGraphicAlt',
  'seoKeywords',
  'colorPrimary',
  'colorSecondary',
  'themePreset',
  'themeTokens',
  'layoutContainerMaxWidth',
  'layoutGridGap',
  'layoutCardPadding',
  'layoutBorderRadius',
  'features',
  'modules',
  'timezone',
  'showCountdown',
  'showAddToCalendar',
  'rsvpOpen',
  'rsvpDeadlineDate',
  'rsvpGracePeriodHours',
  'rsvpClosedMessage',
  'emailProvider',
  'smtpHost',
  'smtpPort',
  'smtpUser',
  'smtpFrom',
  'smtpSecure',
  'resendFrom',
  'sendgridFrom',
  'smsProvider',
  'twilioAccountSid',
  'twilioFromNumber',
  'broadcastBatchSize',
  'broadcastBatchDelayMs',
  'shippingRecipientName',
  'shippingAddressLine1',
  'shippingAddressLine2',
  'shippingCity',
  'shippingState',
  'shippingZip',
  'shippingCountry',
  'shippingPhone',
  'shippingDeliveryNotes',
  'defaultPaymentHandleType',
  'defaultPaymentHandle',
  'registryGiftAccessTier',
  'shippingDisclosureTier',
  'maxPendingReservations',
  'setupCompleted',
  'createdAt',
  'updatedAt',
] as const;

export function hasNonEmptySecret(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function mergeAppConfigSecrets(
  incoming: Partial<Record<AppConfigSecretKey, unknown>>,
  existing?: Partial<Record<AppConfigSecretKey, unknown>> | null,
): Partial<Record<AppConfigSecretKey, string>> {
  const merged: Partial<Record<AppConfigSecretKey, string>> = {};
  for (const secretKey of APP_CONFIG_SECRET_KEYS) {
    const incomingSecret = incoming[secretKey];
    if (hasNonEmptySecret(incomingSecret)) {
      merged[secretKey] = incomingSecret;
    } else if (existing && hasNonEmptySecret(existing[secretKey])) {
      merged[secretKey] = existing[secretKey];
    }
  }
  return merged;
}

export function stripAppConfigSecrets<T extends Record<string, unknown>>(payload: T): T {
  const hasTopLevelSecrets = APP_CONFIG_SECRET_KEYS.some((secretKey) => secretKey in payload);
  const rawPrevious = payload.previous;
  const hasPreviousSecrets =
    rawPrevious &&
    typeof rawPrevious === 'object' &&
    !Array.isArray(rawPrevious) &&
    APP_CONFIG_SECRET_KEYS.some(
      (secretKey) => secretKey in (rawPrevious as Record<string, unknown>),
    );
  if (!hasTopLevelSecrets && !hasPreviousSecrets) {
    return payload;
  }
  const copy: Record<string, unknown> = { ...payload };
  for (const secretKey of APP_CONFIG_SECRET_KEYS) {
    delete copy[secretKey];
  }
  if (hasPreviousSecrets) {
    const sanitizedPrevious: Record<string, unknown> = {
      ...(rawPrevious as Record<string, unknown>),
    };
    for (const secretKey of APP_CONFIG_SECRET_KEYS) {
      delete sanitizedPrevious[secretKey];
    }
    copy.previous = sanitizedPrevious;
  }
  return copy as T;
}

export function parseOptionalDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

/**
 * Sanitize an `AppConfig` database row or snapshot payload for backup export by
 * retaining only persisted non-secret database columns (excluding raw provider
 * credentials and virtual DTO keys).
 */
export function sanitizeAppConfigForBackup(
  config: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return {};
  }

  const sanitized: Record<string, unknown> = {};
  for (const key of APP_CONFIG_BACKUP_KEYS) {
    if (key in config && config[key] !== undefined) {
      if (key === 'modules') {
        const rawModules =
          config.modules && typeof config.modules === 'object' && !Array.isArray(config.modules)
            ? (config.modules as Record<string, unknown>)
            : {};
        sanitized.modules = resolveModuleConfig({
          ...(typeof config.showCountdown === 'boolean' && rawModules.countdown === undefined
            ? { countdown: config.showCountdown }
            : {}),
          ...(typeof config.showAddToCalendar === 'boolean' && rawModules.addToCalendar === undefined
            ? { addToCalendar: config.showAddToCalendar }
            : {}),
          ...rawModules,
        });
      } else {
        sanitized[key] = config[key];
      }
    }
  }
  return sanitized;
}

const UNSUBMITTED_INVITATION_DRAFT_KEYS = ['rsvpDraft'] as const;

function sanitizeInvitationExtraFieldsForBackup(extraFields: unknown): unknown {
  if (extraFields === null || extraFields === undefined) {
    return extraFields;
  }
  if (typeof extraFields === 'string') {
    try {
      const parsed = JSON.parse(extraFields);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        if (!UNSUBMITTED_INVITATION_DRAFT_KEYS.some((key) => key in record)) {
          return extraFields;
        }
        const cleaned: Record<string, unknown> = { ...record };
        for (const key of UNSUBMITTED_INVITATION_DRAFT_KEYS) {
          delete cleaned[key];
        }
        return JSON.stringify(cleaned);
      }
    } catch {
      return extraFields;
    }
    return extraFields;
  }
  if (typeof extraFields === 'object' && !Array.isArray(extraFields)) {
    const record = extraFields as Record<string, unknown>;
    if (!UNSUBMITTED_INVITATION_DRAFT_KEYS.some((key) => key in record)) {
      return extraFields;
    }
    const cleaned: Record<string, unknown> = { ...record };
    for (const key of UNSUBMITTED_INVITATION_DRAFT_KEYS) {
      delete cleaned[key];
    }
    return cleaned;
  }
  return extraFields;
}

export function sanitizeInvitationCodeForBackup<T extends Record<string, unknown>>(
  invitation: T,
): T {
  if (!invitation || typeof invitation !== 'object' || Array.isArray(invitation)) {
    return invitation;
  }
  if (!('extraFields' in invitation)) {
    return invitation;
  }
  const nextExtra = sanitizeInvitationExtraFieldsForBackup(invitation.extraFields);
  if (nextExtra === invitation.extraFields) {
    return invitation;
  }
  return {
    ...invitation,
    extraFields: nextExtra,
  };
}

export function sanitizeSnapshotForBackup<T extends { entityType?: unknown; data?: unknown }>(
  snapshot: T,
): T {
  if (
    snapshot?.entityType === 'AppConfig' &&
    snapshot.data &&
    typeof snapshot.data === 'object' &&
    !Array.isArray(snapshot.data)
  ) {
    return {
      ...snapshot,
      data: sanitizeAppConfigForBackup(snapshot.data as Record<string, unknown>),
    };
  }
  if (
    snapshot?.entityType === 'InvitationCode' &&
    snapshot.data &&
    typeof snapshot.data === 'object' &&
    !Array.isArray(snapshot.data)
  ) {
    return {
      ...snapshot,
      data: sanitizeInvitationCodeForBackup(snapshot.data as Record<string, unknown>),
    };
  }
  return snapshot;
}
