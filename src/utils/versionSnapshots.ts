const DEMO_REDACTED_APP_CONFIG_KEYS = new Set<string>([
  'autoApproveGuestPhotos',
  'guestPhotoQrTokenVersion',
  'adminSessionVersion',
  'guestSessionVersion',
  'rsvpOpen',
  'rsvpGracePeriodHours',
  'emailProvider',
  'smtpHost',
  'smtpPort',
  'smtpUser',
  'smtpPass',
  'smtpFrom',
  'smtpSecure',
  'resendApiKey',
  'resendFrom',
  'sendgridApiKey',
  'sendgridFrom',
  'smsProvider',
  'twilioAccountSid',
  'twilioAuthToken',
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
  'hasSmtpPass',
  'hasResendApiKey',
  'hasSendgridApiKey',
  'hasTwilioAuthToken',
]);

export const BATCH_SUMMARY_ENTITY_IDS = new Set<string>([
  'batch_import',
  'batch_update_tags',
  'batch_delete',
  'merge_duplicates',
]);

const SUPPORTED_RESTORE_ENTITY_TYPES = new Set<string>([
  'AppConfig',
  'ContentNode',
  'ContentNode:Photo',
  'WeddingPartyMember',
  'Attraction',
  'RegistryItem',
  'ExternalRegistry',
  'Contributor',
  'Media',
  'InvitationCode',
  'SeatingTable',
  'SubEvent',
  'SubEventAccess',
  'SubEventRsvp',
  'BroadcastMessage',
  'BroadcastRecipient',
]);

const BATCH_SUMMARY_LABELS: Record<string, string> = {
  batch_import: 'Batch Guest Import',
  batch_update_tags: 'Batch Tag Update',
  batch_delete: 'Batch Guest Delete',
  merge_duplicates: 'Merge Duplicate Guests',
};

const SEATING_ACTION_LABELS: Record<string, string> = {
  assignSeat: 'Seat Assignment',
  autoAssign: 'Auto-Assigned Seat',
  assignBatch: 'Batch Seat Assignment',
  clearTable: 'Cleared Table Seat',
  undo: 'Undo Seat Assignment',
  repackSeats: 'Repacked Table Seats',
};

const EMAIL_PATTERN = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_PATTERN = /\+?\d[\d\s().-]{6,}\d/g;

export function isBatchSummaryEntityId(entityId: string | null | undefined): boolean {
  return typeof entityId === 'string' && BATCH_SUMMARY_ENTITY_IDS.has(entityId.trim());
}

export function isSnapshotRestorable(
  entityType: string | null | undefined,
  entityId: string | null | undefined
): boolean {
  if (isBatchSummaryEntityId(entityId)) {
    return false;
  }
  return typeof entityType === 'string' && SUPPORTED_RESTORE_ENTITY_TYPES.has(entityType);
}

export function isAppConfigFeatureDelta(value: unknown): value is { current: unknown[]; previous?: unknown } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    'current' in record &&
    Array.isArray(record.current) &&
    !('partner1Name' in record) &&
    !('brideName' in record) &&
    !('venueName' in record)
  );
}

export function shouldIncludeSnapshotData(
  rawIncludeData: string | null | undefined,
  entityId: string | null | undefined
): boolean {
  const normalizedFlag =
    typeof rawIncludeData === 'string' ? rawIncludeData.trim().toLowerCase() : '';
  if (normalizedFlag === 'true' || normalizedFlag === '1') {
    return true;
  }
  if (normalizedFlag === 'false' || normalizedFlag === '0') {
    return false;
  }
  return Boolean(typeof entityId === 'string' && entityId.trim().length > 0);
}

function isDeletedSnapshotPayload(value: unknown, action?: string): boolean {
  if (typeof action === 'string' && action.trim().toUpperCase() === 'DELETE') {
    return true;
  }
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      (value as { deleted?: unknown }).deleted === true
  );
}

export function toSnapshotSummaryData(
  value: unknown,
  action?: string
): { deleted: true } | Record<string, never> {
  return isDeletedSnapshotPayload(value, action) ? { deleted: true } : {};
}

export function maskSnapshotEmail(email: string): string {
  if (!email || typeof email !== 'string') return email;
  if (!email.includes('@')) return '[REDACTED]';
  const [local, domain] = email.split('@');
  if (!local) return '[REDACTED]';
  if (local.length <= 2) {
    return `${local[0] || ''}***@${domain}`;
  }
  return `${local[0]}***${local[local.length - 1]}@${domain}`;
}

export function sanitizeSummaryLabel(rawLabel: string | null | undefined): string | null {
  if (typeof rawLabel !== 'string') return null;
  const trimmed = rawLabel.trim();
  if (!trimmed) return null;

  const maskedEmails = trimmed.replace(EMAIL_PATTERN, (match) => maskSnapshotEmail(match));
  const redactedPhones = maskedEmails.replace(PHONE_PATTERN, (match) => {
    const digitCount = match.replace(/\D/g, '').length;
    return digitCount >= 7 ? '[REDACTED]' : match;
  });

  const normalized = redactedPhones.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  return normalized.length > 120 ? `${normalized.slice(0, 117)}...` : normalized;
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function extractSnapshotSummaryLabel(
  entityType: string | null | undefined,
  entityId: string | null | undefined,
  data: unknown,
  fallbackLabel?: string | null
): string | null {
  const trimmedEntityId = typeof entityId === 'string' ? entityId.trim() : '';
  if (trimmedEntityId && BATCH_SUMMARY_LABELS[trimmedEntityId]) {
    return BATCH_SUMMARY_LABELS[trimmedEntityId];
  }

  let rawCandidate: string | null = null;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const rawRecord = data as Record<string, unknown>;
    const record =
      rawRecord.deleted === true &&
      rawRecord.previous &&
      typeof rawRecord.previous === 'object' &&
      !Array.isArray(rawRecord.previous)
        ? (rawRecord.previous as Record<string, unknown>)
        : rawRecord;

    if (entityType === 'AppConfig') {
      if (isAppConfigFeatureDelta(record)) {
        rawCandidate = 'Homepage Sections';
      } else {
        const partner1 = readNonEmptyString(record.partner1Name ?? record.brideName);
        const partner2 = readNonEmptyString(record.partner2Name ?? record.groomName);
        rawCandidate =
          readNonEmptyString(record.venueName) ||
          readNonEmptyString(record.heroTitle) ||
          (partner1 && partner2 ? `${partner1} & ${partner2}` : null);
      }
    } else if (entityType === 'ContentNode' || entityType === 'ContentNode:Photo') {
      const nested =
        record.data && typeof record.data === 'object' && !Array.isArray(record.data)
          ? (record.data as Record<string, unknown>)
          : null;
      rawCandidate =
        readNonEmptyString(nested?.title) ||
        readNonEmptyString(nested?.question) ||
        readNonEmptyString(nested?.caption) ||
        readNonEmptyString(nested?.altText) ||
        readNonEmptyString(record.title) ||
        readNonEmptyString(record.type);
    } else if (entityType === 'InvitationCode') {
      const action = readNonEmptyString(record.action);
      rawCandidate =
        readNonEmptyString(record.guestName) ||
        readNonEmptyString(record.householdName) ||
        readNonEmptyString(record.code) ||
        (action && SEATING_ACTION_LABELS[action] ? SEATING_ACTION_LABELS[action] : action);
    } else if (entityType === 'Media') {
      const url = readNonEmptyString(record.url);
      rawCandidate =
        readNonEmptyString(record.altText) ||
        readNonEmptyString(record.caption) ||
        (url ? (url.startsWith('data:') ? 'Uploaded Image' : url) : null);
    } else if (entityType === 'BroadcastMessage') {
      const channel = readNonEmptyString(record.channel);
      rawCandidate =
        readNonEmptyString(record.subject) || (channel ? `${channel} Broadcast` : null);
    } else if (entityType === 'BroadcastRecipient') {
      rawCandidate =
        readNonEmptyString(record.guestName) || readNonEmptyString(record.destination);
    } else {
      rawCandidate =
        readNonEmptyString(record.name) ||
        readNonEmptyString(record.title) ||
        readNonEmptyString(record.guestName) ||
        readNonEmptyString(record.subject) ||
        readNonEmptyString(record.altText);
    }
  }

  if (!rawCandidate) {
    const fallback = readNonEmptyString(fallbackLabel);
    if (fallback && SEATING_ACTION_LABELS[fallback]) {
      rawCandidate = SEATING_ACTION_LABELS[fallback];
    } else {
      rawCandidate = fallback;
    }
  }

  return sanitizeSummaryLabel(rawCandidate);
}

export function sanitizeDemoVersionData(
  value: unknown,
  entityType?: string
): unknown {
  if (!value || typeof value !== 'object' || value instanceof Date) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDemoVersionData(item, entityType));
  }

  const record = value as Record<string, unknown>;
  if (entityType === 'AppConfig' && isAppConfigFeatureDelta(record)) {
    return {
      features: sanitizeDemoVersionData(record.current, undefined),
    };
  }

  const nestedEntityType = entityType === 'AppConfig' ? undefined : entityType;
  const out: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(record)) {
    if (entityType === 'AppConfig' && DEMO_REDACTED_APP_CONFIG_KEYS.has(key)) {
      continue;
    }

    const lowerKey = key.toLowerCase();
    if (lowerKey.includes('email') && typeof val === 'string' && val.length > 0) {
      out[key] = maskSnapshotEmail(val);
    } else if (
      (lowerKey === 'ssn' ||
        lowerKey === 'phone' ||
        lowerKey === 'phonenumber' ||
        lowerKey === 'shippingphone') &&
      typeof val === 'string' &&
      val.length > 0
    ) {
      out[key] = '[REDACTED]';
    } else if (val && typeof val === 'object') {
      out[key] = sanitizeDemoVersionData(val, nestedEntityType);
    } else {
      out[key] = val;
    }
  }

  return out;
}
