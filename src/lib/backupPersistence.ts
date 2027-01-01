import { resolveModuleConfig } from './modules';
import {
  DEFAULT_SCENE3D_CONFIG,
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  stripAll3DThemeTokens,
} from './scene3d';
import {
  qualifyPostgresTable,
  quotePostgresIdentifier,
} from './postgres-url.js';

export const APP_CONFIG_SECRET_KEYS = [
  'smtpPass',
  'resendApiKey',
  'sendgridApiKey',
  'twilioAuthToken',
  'adminPasswordHash',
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
  'adminSessionVersion',
  'guestSessionVersion',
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
  'scene3dConfig',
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
  'rsvpAccessMode',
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

  const rawTokens =
    sanitized.themeTokens &&
    typeof sanitized.themeTokens === 'object' &&
    !Array.isArray(sanitized.themeTokens)
      ? (sanitized.themeTokens as Record<string, unknown>)
      : null;
  const hasLegacy3DTokens = Boolean(
    rawTokens && Object.keys(rawTokens).some((k) => k.startsWith('--3d-')),
  );
  if (hasLegacy3DTokens || 'scene3dConfig' in sanitized) {
    const normalizedExisting =
      sanitized.scene3dConfig !== undefined && sanitized.scene3dConfig !== null
        ? normalizeScene3dConfig(sanitized.scene3dConfig)
        : { ...DEFAULT_SCENE3D_CONFIG };
    const fromTokens = rawTokens
      ? extractScene3dConfigFromTokens(rawTokens)
      : { ...DEFAULT_SCENE3D_CONFIG };
    sanitized.scene3dConfig = mergeScene3dConfigs(normalizedExisting, fromTokens);
    if (rawTokens && hasLegacy3DTokens) {
      sanitized.themeTokens = stripAll3DThemeTokens(rawTokens);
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

/**
 * All 18 exported domain tables cleared on full-site backup restore.
 * Ephemeral `AuthLockout` rows are intentionally excluded.
 */
export const BACKUP_DOMAIN_TABLES = [
  'BroadcastRecipient',
  'BroadcastMessage',
  'SubEventMemberRsvp',
  'SubEventRsvp',
  'SubEventAccess',
  'SubEvent',
  'Contributor',
  'RegistryItem',
  'ExternalRegistry',
  'HouseholdMember',
  'InvitationCode',
  'SeatingTable',
  'Attraction',
  'WeddingPartyMember',
  'Media',
  'ContentNode',
  'AppConfig',
  'SnapshotVersion',
] as const;

export type BackupRestoreRow = Record<string, unknown>;

export interface BackupRestoreCollections {
  appConfig?: readonly BackupRestoreRow[];
  contentNode?: readonly BackupRestoreRow[];
  media?: readonly BackupRestoreRow[];
  seatingTable?: readonly BackupRestoreRow[];
  externalRegistry?: readonly BackupRestoreRow[];
  subEvent?: readonly BackupRestoreRow[];
  broadcastMessage?: readonly BackupRestoreRow[];
  snapshotVersion?: readonly BackupRestoreRow[];
  invitationCode?: readonly BackupRestoreRow[];
  weddingPartyMember?: readonly BackupRestoreRow[];
  attraction?: readonly BackupRestoreRow[];
  registryItem?: readonly BackupRestoreRow[];
  householdMember?: readonly BackupRestoreRow[];
  contributor?: readonly BackupRestoreRow[];
  subEventAccess?: readonly BackupRestoreRow[];
  subEventRsvp?: readonly BackupRestoreRow[];
  broadcastRecipient?: readonly BackupRestoreRow[];
  subEventMemberRsvp?: readonly BackupRestoreRow[];
}

export interface TieredBackupInsertQuery {
  tier: 1 | 2 | 3 | 4;
  tables: string[];
  segments: string[];
  params: string[];
}

type BackupColumnSqlKind =
  | 'text'
  | 'integer'
  | 'double precision'
  | 'boolean'
  | 'timestamp'
  | 'jsonb'
  | 'text[]'
  | 'integer[]'
  | 'enum';

interface BackupColumnSpec {
  name: string;
  kind: BackupColumnSqlKind;
  enumName?: string;
  defaultValue?: unknown;
  alwaysInclude?: boolean;
}

interface BackupTableSpec {
  key: keyof BackupRestoreCollections;
  tableName: (typeof BACKUP_DOMAIN_TABLES)[number];
  tier: 1 | 2 | 3 | 4;
  onConflictDoNothing?: boolean;
  columns: readonly BackupColumnSpec[];
}

const DEFAULT_SEO_KEYWORDS =
  "{{partner1Name}} and {{partner2Name}}'s wedding, wedding website, {{venueName}} wedding, {{venueCity}} {{venueState}} wedding, {{partner1Name}} and {{partner2Name}} registry, wedding details, wedding ceremony, wedding reception";

const BACKUP_TABLE_SPECS: readonly BackupTableSpec[] = [
  // Tier 1: Independent root tables (no outbound foreign keys)
  {
    key: 'appConfig',
    tableName: 'AppConfig',
    tier: 1,
    columns: [
      { name: 'id', kind: 'text', defaultValue: 'global' },
      { name: 'subdomain', kind: 'text' },
      { name: 'partner1Name', kind: 'text', defaultValue: '' },
      { name: 'partner2Name', kind: 'text', defaultValue: '' },
      { name: 'brideName', kind: 'text', defaultValue: '' },
      { name: 'groomName', kind: 'text', defaultValue: '' },
      { name: 'weddingDate', kind: 'timestamp' },
      { name: 'baseUrl', kind: 'text', defaultValue: '' },
      { name: 'venueName', kind: 'text', defaultValue: '' },
      { name: 'venueAddress', kind: 'text', defaultValue: '' },
      { name: 'venueCity', kind: 'text', defaultValue: '' },
      { name: 'venueState', kind: 'text', defaultValue: '' },
      { name: 'venueZip', kind: 'text', defaultValue: '' },
      { name: 'latitude', kind: 'double precision', defaultValue: 0 },
      { name: 'longitude', kind: 'double precision', defaultValue: 0 },
      { name: 'storyText', kind: 'text', defaultValue: '' },
      { name: 'venueDescription', kind: 'text', defaultValue: '' },
      { name: 'travelAdvice', kind: 'text', defaultValue: '' },
      { name: 'heroTitle', kind: 'text', defaultValue: '' },
      { name: 'heroSubtitle', kind: 'text', defaultValue: '' },
      { name: 'seoTitle', kind: 'text', defaultValue: '' },
      { name: 'seoDescription', kind: 'text', defaultValue: '' },
      { name: 'contactEmail', kind: 'text', defaultValue: '' },
      { name: 'photoAlbumUrl', kind: 'text', defaultValue: '' },
      { name: 'autoApproveGuestPhotos', kind: 'boolean', defaultValue: false },
      { name: 'guestPhotoQrTokenVersion', kind: 'integer', defaultValue: 1 },
      { name: 'adminSessionVersion', kind: 'integer', defaultValue: 1 },
      { name: 'guestSessionVersion', kind: 'integer', defaultValue: 1 },
      { name: 'faviconUrl', kind: 'text', defaultValue: '/assets/favicon.png' },
      { name: 'ogImageUrl', kind: 'text', defaultValue: '/images/sunset-embrace.jpg' },
      { name: 'brandMonogram', kind: 'text' },
      { name: 'brandLogoUrl', kind: 'text' },
      { name: 'brandLogoAlt', kind: 'text' },
      { name: 'heroImageUrl', kind: 'text' },
      { name: 'heroImageAlt', kind: 'text' },
      { name: 'brandWatermarkUrl', kind: 'text' },
      { name: 'brandWatermarkAlt', kind: 'text' },
      { name: 'badgeGraphicUrl', kind: 'text' },
      { name: 'badgeGraphicAlt', kind: 'text' },
      { name: 'seoKeywords', kind: 'text', defaultValue: DEFAULT_SEO_KEYWORDS },
      { name: 'colorPrimary', kind: 'text', defaultValue: '#B91C1C' },
      { name: 'colorSecondary', kind: 'text', defaultValue: '#B45309' },
      { name: 'themePreset', kind: 'text', defaultValue: 'classic' },
      { name: 'themeTokens', kind: 'jsonb', defaultValue: {} },
      { name: 'scene3dConfig', kind: 'jsonb', defaultValue: {} },
      { name: 'layoutContainerMaxWidth', kind: 'text', defaultValue: '64rem' },
      { name: 'layoutGridGap', kind: 'text', defaultValue: '1.5rem' },
      { name: 'layoutCardPadding', kind: 'text', defaultValue: '2rem' },
      { name: 'layoutBorderRadius', kind: 'text', defaultValue: '1rem' },
      { name: 'features', kind: 'jsonb', defaultValue: [] },
      { name: 'modules', kind: 'jsonb', defaultValue: {} },
      { name: 'timezone', kind: 'text', defaultValue: 'America/Chicago' },
      { name: 'showCountdown', kind: 'boolean', defaultValue: true },
      { name: 'showAddToCalendar', kind: 'boolean', defaultValue: true },
      { name: 'rsvpOpen', kind: 'boolean', defaultValue: true },
      { name: 'rsvpDeadlineDate', kind: 'text', defaultValue: '' },
      { name: 'rsvpGracePeriodHours', kind: 'integer', defaultValue: 0 },
      { name: 'rsvpClosedMessage', kind: 'text', defaultValue: '' },
      { name: 'rsvpAccessMode', kind: 'text', defaultValue: 'PASSCODE_AND_NAME' },
      { name: 'emailProvider', kind: 'text', defaultValue: 'smtp' },
      { name: 'smtpHost', kind: 'text', defaultValue: '' },
      { name: 'smtpPort', kind: 'integer', defaultValue: 587 },
      { name: 'smtpUser', kind: 'text', defaultValue: '' },
      { name: 'smtpPass', kind: 'text', defaultValue: '' },
      { name: 'smtpFrom', kind: 'text', defaultValue: '' },
      { name: 'smtpSecure', kind: 'boolean', defaultValue: false },
      { name: 'resendApiKey', kind: 'text', defaultValue: '' },
      { name: 'resendFrom', kind: 'text', defaultValue: '' },
      { name: 'sendgridApiKey', kind: 'text', defaultValue: '' },
      { name: 'sendgridFrom', kind: 'text', defaultValue: '' },
      { name: 'smsProvider', kind: 'text', defaultValue: 'none' },
      { name: 'twilioAccountSid', kind: 'text', defaultValue: '' },
      { name: 'twilioAuthToken', kind: 'text', defaultValue: '' },
      { name: 'twilioFromNumber', kind: 'text', defaultValue: '' },
      { name: 'broadcastBatchSize', kind: 'integer', defaultValue: 50 },
      { name: 'broadcastBatchDelayMs', kind: 'integer', defaultValue: 500 },
      { name: 'shippingRecipientName', kind: 'text', defaultValue: '' },
      { name: 'shippingAddressLine1', kind: 'text', defaultValue: '' },
      { name: 'shippingAddressLine2', kind: 'text', defaultValue: '' },
      { name: 'shippingCity', kind: 'text', defaultValue: '' },
      { name: 'shippingState', kind: 'text', defaultValue: '' },
      { name: 'shippingZip', kind: 'text', defaultValue: '' },
      { name: 'shippingCountry', kind: 'text', defaultValue: '' },
      { name: 'shippingPhone', kind: 'text', defaultValue: '' },
      { name: 'shippingDeliveryNotes', kind: 'text', defaultValue: '' },
      { name: 'defaultPaymentHandleType', kind: 'text', defaultValue: '' },
      { name: 'defaultPaymentHandle', kind: 'text', defaultValue: '' },
      { name: 'registryGiftAccessTier', kind: 'text', defaultValue: 'PASSCODE_GUESTS' },
      { name: 'shippingDisclosureTier', kind: 'text', defaultValue: 'PASSCODE_GUESTS' },
      { name: 'maxPendingReservations', kind: 'integer', defaultValue: 5 },
      { name: 'adminPasswordHash', kind: 'text' },
      { name: 'setupCompleted', kind: 'boolean', defaultValue: true },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'contentNode',
    tableName: 'ContentNode',
    tier: 1,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'type', kind: 'text' },
      { name: 'tags', kind: 'text[]', defaultValue: [] },
      { name: 'data', kind: 'jsonb', defaultValue: {} },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'media',
    tableName: 'Media',
    tier: 1,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'url', kind: 'text' },
      { name: 'altText', kind: 'text' },
      { name: 'isDecorative', kind: 'boolean', defaultValue: false },
      { name: 'isSample', kind: 'boolean', defaultValue: false },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'seatingTable',
    tableName: 'SeatingTable',
    tier: 1,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'name', kind: 'text' },
      { name: 'shape', kind: 'text', defaultValue: 'round' },
      { name: 'capacity', kind: 'integer', defaultValue: 8 },
      { name: 'x', kind: 'double precision', defaultValue: 0 },
      { name: 'y', kind: 'double precision', defaultValue: 0 },
      { name: 'width', kind: 'double precision', defaultValue: 120 },
      { name: 'height', kind: 'double precision', defaultValue: 120 },
      { name: 'rotation', kind: 'double precision', defaultValue: 0 },
      { name: 'isSample', kind: 'boolean', defaultValue: false },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'externalRegistry',
    tableName: 'ExternalRegistry',
    tier: 1,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'name', kind: 'text' },
      { name: 'provider', kind: 'text', defaultValue: 'custom' },
      { name: 'url', kind: 'text' },
      { name: 'note', kind: 'text', defaultValue: '' },
      { name: 'displayOrder', kind: 'integer', defaultValue: 0 },
      { name: 'isVisible', kind: 'boolean', defaultValue: true },
      { name: 'isSample', kind: 'boolean', defaultValue: false },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'subEvent',
    tableName: 'SubEvent',
    tier: 1,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'title', kind: 'text' },
      { name: 'description', kind: 'text', defaultValue: '' },
      { name: 'startTime', kind: 'timestamp' },
      { name: 'endTime', kind: 'timestamp' },
      { name: 'locationName', kind: 'text', defaultValue: '' },
      { name: 'location', kind: 'text', defaultValue: '' },
      { name: 'category', kind: 'text', defaultValue: '' },
      { name: 'attireRules', kind: 'text', defaultValue: '' },
      { name: 'isPrivate', kind: 'boolean', defaultValue: false },
      { name: 'mealOptions', kind: 'jsonb', defaultValue: [] },
      { name: 'customQuestions', kind: 'jsonb', defaultValue: [] },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'broadcastMessage',
    tableName: 'BroadcastMessage',
    tier: 1,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'siteId', kind: 'text', defaultValue: 'global' },
      { name: 'channel', kind: 'text' },
      { name: 'subject', kind: 'text' },
      { name: 'body', kind: 'text' },
      { name: 'targetFilters', kind: 'jsonb' },
      { name: 'status', kind: 'text', defaultValue: 'PENDING' },
      { name: 'totalRecipients', kind: 'integer', defaultValue: 0 },
      { name: 'sentCount', kind: 'integer', defaultValue: 0 },
      { name: 'failedCount', kind: 'integer', defaultValue: 0 },
      { name: 'scheduledFor', kind: 'timestamp' },
      { name: 'sentAt', kind: 'timestamp' },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'snapshotVersion',
    tableName: 'SnapshotVersion',
    tier: 1,
    onConflictDoNothing: true,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'entityType', kind: 'text' },
      { name: 'entityId', kind: 'text' },
      { name: 'data', kind: 'jsonb', defaultValue: {} },
      { name: 'author', kind: 'text', defaultValue: 'Admin' },
      { name: 'createdAt', kind: 'timestamp' },
    ],
  },
  // Tier 2: Tables referencing Tier 1 parents (Media, SeatingTable)
  {
    key: 'invitationCode',
    tableName: 'InvitationCode',
    tier: 2,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'code', kind: 'text' },
      { name: 'guestName', kind: 'text' },
      { name: 'email', kind: 'text' },
      { name: 'addressLine1', kind: 'text' },
      { name: 'addressLine2', kind: 'text' },
      { name: 'city', kind: 'text' },
      { name: 'state', kind: 'text' },
      { name: 'zipCode', kind: 'text' },
      { name: 'country', kind: 'text' },
      { name: 'dietaryNotes', kind: 'text' },
      { name: 'plusOneAllocations', kind: 'integer', defaultValue: 0 },
      { name: 'plusOneFirstName', kind: 'text' },
      { name: 'plusOneLastName', kind: 'text' },
      { name: 'householdName', kind: 'text' },
      { name: 'partyGroup', kind: 'text' },
      { name: 'partyTags', kind: 'text[]', defaultValue: [] },
      { name: 'searchNameKeys', kind: 'text[]', defaultValue: [] },
      { name: 'extraFields', kind: 'jsonb' },
      { name: 'used', kind: 'boolean', defaultValue: false },
      { name: 'usedAt', kind: 'timestamp' },
      { name: 'tableId', kind: 'text' },
      { name: 'seatNumber', kind: 'integer' },
      { name: 'plusOneSeatNumbers', kind: 'integer[]', defaultValue: [] },
      { name: 'isSample', kind: 'boolean', defaultValue: false },
      { name: 'sessionVersion', kind: 'integer', defaultValue: 1 },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'weddingPartyMember',
    tableName: 'WeddingPartyMember',
    tier: 2,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'name', kind: 'text' },
      { name: 'role', kind: 'text' },
      { name: 'bio', kind: 'text' },
      { name: 'side', kind: 'enum', enumName: 'WeddingPartySide' },
      { name: 'photoId', kind: 'text' },
      { name: 'link', kind: 'text' },
      { name: 'order', kind: 'integer', defaultValue: 0 },
      { name: 'isSample', kind: 'boolean', defaultValue: false },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'attraction',
    tableName: 'Attraction',
    tier: 2,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'name', kind: 'text' },
      { name: 'description', kind: 'text' },
      { name: 'imageId', kind: 'text' },
      { name: 'category', kind: 'text' },
      { name: 'website', kind: 'text', defaultValue: '' },
      { name: 'directions', kind: 'text' },
      { name: 'latitude', kind: 'double precision' },
      { name: 'longitude', kind: 'double precision' },
      { name: 'isVisible', kind: 'boolean', defaultValue: true },
      { name: 'promoCode', kind: 'text' },
      { name: 'bookingUrl', kind: 'text' },
      { name: 'roomRate', kind: 'text' },
      { name: 'cutoffDate', kind: 'text' },
      { name: 'shuttleInfo', kind: 'text' },
      { name: 'isSample', kind: 'boolean', defaultValue: false },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'registryItem',
    tableName: 'RegistryItem',
    tier: 2,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'itemType', kind: 'text', defaultValue: 'PHYSICAL' },
      { name: 'paymentHandleType', kind: 'text' },
      { name: 'paymentHandle', kind: 'text' },
      { name: 'name', kind: 'text' },
      { name: 'description', kind: 'text', defaultValue: '' },
      { name: 'category', kind: 'text' },
      { name: 'price', kind: 'double precision' },
      { name: 'imageId', kind: 'text' },
      { name: 'vendorUrl', kind: 'text' },
      { name: 'quantity', kind: 'integer', defaultValue: 1 },
      { name: 'isGroupGift', kind: 'boolean', defaultValue: false },
      { name: 'isMostWanted', kind: 'boolean', defaultValue: false },
      { name: 'displayOrder', kind: 'integer', defaultValue: 0 },
      { name: 'purchased', kind: 'boolean', defaultValue: false },
      { name: 'purchaserName', kind: 'text' },
      { name: 'amountContributed', kind: 'double precision', defaultValue: 0 },
      { name: 'isSample', kind: 'boolean', defaultValue: false },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  // Tier 3: Tables referencing Tier 1 and Tier 2 parents
  {
    key: 'householdMember',
    tableName: 'HouseholdMember',
    tier: 3,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'invitationCodeId', kind: 'text' },
      { name: 'fullName', kind: 'text' },
      { name: 'firstName', kind: 'text' },
      { name: 'lastName', kind: 'text' },
      { name: 'role', kind: 'text', defaultValue: 'PRIMARY' },
      { name: 'email', kind: 'text' },
      { name: 'phone', kind: 'text' },
      { name: 'dietaryNotes', kind: 'text' },
      { name: 'tags', kind: 'text[]', defaultValue: [] },
      { name: 'displayOrder', kind: 'integer', defaultValue: 0 },
      { name: 'tableId', kind: 'text' },
      { name: 'seatNumber', kind: 'integer' },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'contributor',
    tableName: 'Contributor',
    tier: 3,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'name', kind: 'text' },
      { name: 'email', kind: 'text' },
      { name: 'addressLine1', kind: 'text' },
      { name: 'addressLine2', kind: 'text' },
      { name: 'city', kind: 'text' },
      { name: 'state', kind: 'text' },
      { name: 'zipCode', kind: 'text' },
      { name: 'country', kind: 'text' },
      { name: 'isPlusOne', kind: 'boolean', defaultValue: false },
      { name: 'amount', kind: 'double precision', defaultValue: 0 },
      { name: 'refundedAmount', kind: 'double precision', defaultValue: 0 },
      { name: 'status', kind: 'text', defaultValue: 'CONFIRMED' },
      { name: 'coverFee', kind: 'boolean', defaultValue: false },
      { name: 'feeAmount', kind: 'double precision', defaultValue: 0 },
      { name: 'message', kind: 'text' },
      { name: 'date', kind: 'timestamp' },
      { name: 'thankYouStatus', kind: 'text', defaultValue: 'Unsent' },
      { name: 'thankYouSentAt', kind: 'timestamp' },
      { name: 'thankYouEmailSentAt', kind: 'timestamp' },
      { name: 'thankYouNote', kind: 'text' },
      { name: 'stripePaymentIntentId', kind: 'text' },
      { name: 'stripeChargeId', kind: 'text' },
      { name: 'transactionTimestamp', kind: 'timestamp' },
      { name: 'confirmationEmailSentAt', kind: 'timestamp' },
      { name: 'alertEmailSentAt', kind: 'timestamp' },
      { name: 'reminderEmailSentAt', kind: 'timestamp' },
      { name: 'retailerOrderNumber', kind: 'text' },
      { name: 'carrier', kind: 'text' },
      { name: 'trackingNumber', kind: 'text' },
      { name: 'registryItemId', kind: 'text' },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
      { name: 'invitationCodeId', kind: 'text' },
    ],
  },
  {
    key: 'subEventAccess',
    tableName: 'SubEventAccess',
    tier: 3,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'subEventId', kind: 'text' },
      { name: 'invitationCodeId', kind: 'text' },
      { name: 'createdAt', kind: 'timestamp' },
    ],
  },
  {
    key: 'subEventRsvp',
    tableName: 'SubEventRsvp',
    tier: 3,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'subEventId', kind: 'text' },
      { name: 'invitationCodeId', kind: 'text' },
      { name: 'status', kind: 'text', defaultValue: 'pending' },
      { name: 'plusOneCount', kind: 'integer', defaultValue: 0 },
      { name: 'dietaryNotes', kind: 'text', defaultValue: '' },
      { name: 'mealSelections', kind: 'jsonb', defaultValue: [] },
      { name: 'customAnswers', kind: 'jsonb', defaultValue: {} },
      { name: 'plusOneNames', kind: 'jsonb', defaultValue: [] },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  {
    key: 'broadcastRecipient',
    tableName: 'BroadcastRecipient',
    tier: 3,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'broadcastId', kind: 'text' },
      { name: 'invitationCodeId', kind: 'text' },
      { name: 'guestName', kind: 'text' },
      { name: 'destination', kind: 'text' },
      { name: 'status', kind: 'text', defaultValue: 'PENDING' },
      { name: 'error', kind: 'text' },
      { name: 'sentAt', kind: 'timestamp' },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
  // Tier 4: Tables referencing Tier 3 parents (SubEventRsvp, HouseholdMember)
  {
    key: 'subEventMemberRsvp',
    tableName: 'SubEventMemberRsvp',
    tier: 4,
    columns: [
      { name: 'id', kind: 'text' },
      { name: 'subEventRsvpId', kind: 'text' },
      { name: 'householdMemberId', kind: 'text' },
      { name: 'status', kind: 'text', defaultValue: 'pending' },
      { name: 'mealOptionId', kind: 'text' },
      { name: 'dietaryNotes', kind: 'text' },
      { name: 'createdAt', kind: 'timestamp' },
      { name: 'updatedAt', kind: 'timestamp', alwaysInclude: true },
    ],
  },
];

/**
 * Builds a single schema-qualified `TRUNCATE TABLE` command covering all 18
 * domain tables (including `SnapshotVersion`, excluding `AuthLockout`, without `CASCADE`).
 */
export function buildBackupTruncateSql(rawUrl?: string): string {
  const qualifiedTables = BACKUP_DOMAIN_TABLES.map((tableName) =>
    qualifyPostgresTable(tableName, rawUrl),
  );
  return `TRUNCATE TABLE ${qualifiedTables.join(', ')}`;
}

function serializeValueForJsonb(value: unknown): unknown {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((entry) => serializeValueForJsonb(entry));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = serializeValueForJsonb(v);
      }
    }
    return out;
  }
  return value;
}

function buildTableInsertFragment(
  spec: BackupTableSpec,
  rows: readonly BackupRestoreRow[],
  nowIso: string,
  rawUrl?: string,
): { tableName: string; prefix: string; suffix: string; paramJson: string } {
  const activeColumns = spec.columns.filter(
    (col) =>
      col.alwaysInclude ||
      rows.some(
        (row) =>
          Object.prototype.hasOwnProperty.call(row, col.name) &&
          row[col.name] !== undefined,
      ),
  );

  const normalizedRows = rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const col of activeColumns) {
      const rawVal = row[col.name];
      if (rawVal === undefined) {
        if (col.kind === 'timestamp' && (col.alwaysInclude || col.name === 'createdAt' || col.name === 'date' || col.name === 'weddingDate')) {
          out[col.name] = nowIso;
        } else if (col.defaultValue !== undefined) {
          out[col.name] = col.defaultValue;
        } else {
          out[col.name] = null;
        }
      } else {
        out[col.name] = serializeValueForJsonb(rawVal);
      }
    }
    return out;
  });

  const qualifiedTable = qualifyPostgresTable(spec.tableName, rawUrl);
  const targetCols: string[] = [];
  const selectExprs: string[] = [];
  const recordsetDefs: string[] = [];

  for (const col of activeColumns) {
    const quotedCol = quotePostgresIdentifier(col.name, 'column identifier');
    targetCols.push(quotedCol);
    if (col.kind === 'timestamp') {
      selectExprs.push(`(r.${quotedCol} AT TIME ZONE 'UTC')`);
      recordsetDefs.push(`${quotedCol} timestamptz`);
    } else if (col.kind === 'enum' && col.enumName) {
      const qualifiedEnum = qualifyPostgresTable(col.enumName, rawUrl);
      selectExprs.push(`r.${quotedCol}::${qualifiedEnum}`);
      recordsetDefs.push(`${quotedCol} text`);
    } else {
      selectExprs.push(`r.${quotedCol}`);
      recordsetDefs.push(`${quotedCol} ${col.kind}`);
    }
  }

  const conflictClause = spec.onConflictDoNothing ? ' ON CONFLICT DO NOTHING' : '';

  return {
    tableName: spec.tableName,
    prefix: `INSERT INTO ${qualifiedTable} (${targetCols.join(', ')}) SELECT ${selectExprs.join(', ')} FROM jsonb_to_recordset(`,
    suffix: `::jsonb) AS r(${recordsetDefs.join(', ')})${conflictClause}`,
    paramJson: JSON.stringify(normalizedRows),
  };
}

/**
 * Builds up to four FK-ordered parameterized `jsonb_to_recordset` SQL insert
 * queries (1 wire round-trip per non-empty tier, 1 JSONB bind parameter per
 * non-empty table) with explicit target column lists and schema-qualified
 * table and enum identifiers.
 */
export function buildTieredBackupInsertQueries(
  collections: BackupRestoreCollections,
  rawUrl?: string,
): TieredBackupInsertQuery[] {
  const nowIso = new Date().toISOString();
  const tiers: readonly (1 | 2 | 3 | 4)[] = [1, 2, 3, 4];
  const plans: TieredBackupInsertQuery[] = [];

  for (const tier of tiers) {
    const tierSpecs = BACKUP_TABLE_SPECS.filter((spec) => spec.tier === tier);
    const fragments: Array<{
      tableName: string;
      prefix: string;
      suffix: string;
      paramJson: string;
    }> = [];

    for (const spec of tierSpecs) {
      const rows = collections[spec.key];
      if (!rows || rows.length === 0) {
        continue;
      }
      fragments.push(buildTableInsertFragment(spec, rows, nowIso, rawUrl));
    }

    if (fragments.length === 0) {
      continue;
    }

    if (fragments.length === 1) {
      plans.push({
        tier,
        tables: [fragments[0].tableName],
        segments: [fragments[0].prefix, fragments[0].suffix],
        params: [fragments[0].paramJson],
      });
      continue;
    }

    const segments: string[] = [`WITH "ins_0" AS (${fragments[0].prefix}`];
    const params: string[] = [fragments[0].paramJson];
    const tables: string[] = [fragments[0].tableName];

    for (let i = 1; i < fragments.length; i++) {
      segments.push(`${fragments[i - 1].suffix}), "ins_${i}" AS (${fragments[i].prefix}`);
      params.push(fragments[i].paramJson);
      tables.push(fragments[i].tableName);
    }

    segments.push(`${fragments[fragments.length - 1].suffix}) SELECT 1`);
    plans.push({ tier, tables, segments, params });
  }

  return plans;
}
