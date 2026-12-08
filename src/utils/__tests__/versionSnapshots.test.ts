import {
  extractSnapshotSummaryLabel,
  isAppConfigFeatureDelta,
  isBatchSummaryEntityId,
  isSnapshotRestorable,
  maskSnapshotEmail,
  sanitizeDemoVersionData,
  sanitizeSummaryLabel,
  shouldIncludeSnapshotData,
  toSnapshotSummaryData,
} from '../versionSnapshots';

describe('versionSnapshots helpers', () => {
  describe('shouldIncludeSnapshotData', () => {
    it('returns false when both includeData and entityId are omitted or blank', () => {
      expect(shouldIncludeSnapshotData(null, null)).toBe(false);
      expect(shouldIncludeSnapshotData('', '')).toBe(false);
      expect(shouldIncludeSnapshotData('   ', '   ')).toBe(false);
    });

    it('returns true when entityId is provided and includeData is omitted', () => {
      expect(shouldIncludeSnapshotData(null, 'global')).toBe(true);
      expect(shouldIncludeSnapshotData('', 'attr-1')).toBe(true);
    });

    it('honors explicit includeData=true/1 and includeData=false/0 flags', () => {
      expect(shouldIncludeSnapshotData('true', null)).toBe(true);
      expect(shouldIncludeSnapshotData('TRUE', '')).toBe(true);
      expect(shouldIncludeSnapshotData('1', undefined)).toBe(true);
      expect(shouldIncludeSnapshotData('false', 'global')).toBe(false);
      expect(shouldIncludeSnapshotData('FALSE', 'global')).toBe(false);
      expect(shouldIncludeSnapshotData('0', 'global')).toBe(false);
    });
  });

  describe('toSnapshotSummaryData', () => {
    it('returns { deleted: true } only when deleted is strictly boolean true on an object', () => {
      expect(toSnapshotSummaryData({ deleted: true, previous: { id: '1' } })).toEqual({
        deleted: true,
      });
      expect(toSnapshotSummaryData({ deleted: false, name: 'Item' })).toEqual({});
      expect(toSnapshotSummaryData({ deleted: 'true' })).toEqual({});
      expect(toSnapshotSummaryData(null)).toEqual({});
      expect(toSnapshotSummaryData(['deleted'])).toEqual({});
      expect(toSnapshotSummaryData({ action: 'DELETE' }, 'DELETE')).toEqual({
        deleted: true,
      });
      expect(toSnapshotSummaryData({}, 'UPDATE')).toEqual({});
    });
  });

  describe('maskSnapshotEmail', () => {
    it('masks short, standard, and invalid emails consistently', () => {
      expect(maskSnapshotEmail('john.doe@example.com')).toBe('j***e@example.com');
      expect(maskSnapshotEmail('ab@example.com')).toBe('a***@example.com');
      expect(maskSnapshotEmail('a@example.com')).toBe('a***@example.com');
      expect(maskSnapshotEmail('not-an-email')).toBe('[REDACTED]');
      expect(maskSnapshotEmail('@example.com')).toBe('[REDACTED]');
      expect(maskSnapshotEmail('')).toBe('');
    });
  });

  describe('sanitizeDemoVersionData', () => {
    it('strips non-public AppConfig credentials and masks nested personal identifiers', () => {
      const now = new Date('2026-06-20T00:00:00.000Z');
      const sanitized = sanitizeDemoVersionData(
        {
          id: 'global',
          partner1Name: 'Casey',
          contactEmail: 'hosts@example.org',
          smtpHost: 'smtp.example.org',
          smtpPass: 'secret',
          resendApiKey: 're_secret',
          sendgridApiKey: 'SG.secret',
          twilioAccountSid: 'AC_SECRET',
          twilioAuthToken: 'tw_secret',
          createdAt: now,
          nested: [
            {
              guestEmail: 'guest@example.org',
              phone: '555-0100',
              phoneNumber: '555-0101',
              shippingPhone: '555-0102',
              ssn: '123-45-6789',
            },
          ],
        },
        'AppConfig'
      ) as Record<string, unknown>;

      expect(sanitized.partner1Name).toBe('Casey');
      expect(sanitized.contactEmail).toBe('h***s@example.org');
      expect(sanitized.smtpHost).toBeUndefined();
      expect(sanitized.smtpPass).toBeUndefined();
      expect(sanitized.resendApiKey).toBeUndefined();
      expect(sanitized.sendgridApiKey).toBeUndefined();
      expect(sanitized.twilioAccountSid).toBeUndefined();
      expect(sanitized.twilioAuthToken).toBeUndefined();
      expect(sanitized.createdAt).toBe(now);
      expect(sanitized.nested).toEqual([
        {
          guestEmail: 'g***t@example.org',
          phone: '[REDACTED]',
          phoneNumber: '[REDACTED]',
          shippingPhone: '[REDACTED]',
          ssn: '[REDACTED]',
        },
      ]);
    });

    it('maps AppConfig feature deltas ({ previous, current }) to { features } without stripping feature keys', () => {
      const sanitized = sanitizeDemoVersionData(
        {
          previous: [{ id: 'registry', enabled: true }],
          current: [{ id: 'registry', enabled: false }, { id: 'photos', enabled: true }],
        },
        'AppConfig'
      );

      expect(sanitized).toEqual({
        features: [{ id: 'registry', enabled: false }, { id: 'photos', enabled: true }],
      });
    });
  });

  describe('restorable & batch summary helpers', () => {
    it('identifies batch summary entity IDs including merge_duplicates', () => {
      expect(isBatchSummaryEntityId('batch_import')).toBe(true);
      expect(isBatchSummaryEntityId('batch_update_tags')).toBe(true);
      expect(isBatchSummaryEntityId('batch_delete')).toBe(true);
      expect(isBatchSummaryEntityId('merge_duplicates')).toBe(true);
      expect(isBatchSummaryEntityId('attr-1')).toBe(false);
    });

    it('computes isSnapshotRestorable for supported, legacy, batch, and unsupported entity types', () => {
      expect(isSnapshotRestorable('Attraction', 'attr-1')).toBe(true);
      expect(isSnapshotRestorable('ContentNode:Photo', 'photo-1')).toBe(true);
      expect(isSnapshotRestorable('InvitationCode', 'merge_duplicates')).toBe(false);
      expect(isSnapshotRestorable('InvitationCode', 'batch_import')).toBe(false);
      expect(isSnapshotRestorable('UnknownEntity', 'id-1')).toBe(false);
    });

    it('detects AppConfig feature delta payloads', () => {
      expect(
        isAppConfigFeatureDelta({
          previous: [{ id: 'rsvp', enabled: true }],
          current: [{ id: 'rsvp', enabled: false }],
        })
      ).toBe(true);
      expect(isAppConfigFeatureDelta({ partner1Name: 'Alex' })).toBe(false);
      expect(isAppConfigFeatureDelta(null)).toBe(false);
    });
  });

  describe('summaryLabel extraction and PII sanitization', () => {
    it('masks emails and redacts phone numbers in summary labels', () => {
      expect(sanitizeSummaryLabel('Updated john.doe@example.com')).toBe('Updated j***e@example.com');
      expect(sanitizeSummaryLabel('Call 555-867-5309 for details')).toBe('Call [REDACTED] for details');
      expect(sanitizeSummaryLabel('   ')).toBeNull();
    });

    it('extracts labels from direct, previous, and nested data fields with PII masked', () => {
      expect(
        extractSnapshotSummaryLabel('Attraction', 'attr-1', { name: 'Golden Gate Park' })
      ).toBe('Golden Gate Park');
      expect(
        extractSnapshotSummaryLabel('ContentNode', 'faq-1', {
          deleted: true,
          previous: { title: 'FAQ for alice@example.com' },
        })
      ).toBe('FAQ for a***e@example.com');
      expect(
        extractSnapshotSummaryLabel('ContentNode:Photo', 'photo-1', {
          data: { caption: 'Reception (+1 415-555-0199)' },
        })
      ).toBe('Reception ([REDACTED])');
      expect(
        extractSnapshotSummaryLabel('InvitationCode', 'inv-1', { action: 'assignBatch' })
      ).toBe('Batch Seat Assignment');
      expect(
        extractSnapshotSummaryLabel('InvitationCode', 'merge_duplicates', {})
      ).toBe('Merge Duplicate Guests');
    });
  });
});
