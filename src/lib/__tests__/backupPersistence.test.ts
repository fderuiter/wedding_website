import {
  APP_CONFIG_SECRET_KEYS,
  BACKUP_DOMAIN_TABLES,
  buildBackupTruncateSql,
  buildTieredBackupInsertQueries,
  hasNonEmptySecret,
  mergeAppConfigSecrets,
  parseOptionalDate,
  sanitizeAppConfigForBackup,
  sanitizeInvitationCodeForBackup,
  sanitizeSnapshotForBackup,
  stripAppConfigSecrets,
} from '../backupPersistence';

describe('backupPersistence helpers', () => {
  it('checks non-empty secret values', () => {
    expect(hasNonEmptySecret('secret-value')).toBe(true);
    expect(hasNonEmptySecret('   ')).toBe(false);
    expect(hasNonEmptySecret('')).toBe(false);
    expect(hasNonEmptySecret(null)).toBe(false);
    expect(hasNonEmptySecret(undefined)).toBe(false);
  });

  it('merges incoming non-empty secrets ahead of existing secrets and ignores blank values', () => {
    const merged = mergeAppConfigSecrets(
      { smtpPass: 'incoming-smtp', resendApiKey: '   ', sendgridApiKey: undefined },
      {
        smtpPass: 'existing-smtp',
        resendApiKey: 'existing-resend',
        sendgridApiKey: '',
        twilioAuthToken: 'existing-twilio',
      },
    );

    expect(merged).toEqual({
      smtpPass: 'incoming-smtp',
      resendApiKey: 'existing-resend',
      twilioAuthToken: 'existing-twilio',
    });
  });

  it('strips AppConfig secret keys cleanly without mutating payloads lacking secrets', () => {
    const cleanPayload = { partner1Name: 'Alex', partner2Name: 'Taylor' };
    expect(stripAppConfigSecrets(cleanPayload)).toBe(cleanPayload);

    const payloadWithSecrets = {
      ...cleanPayload,
      smtpPass: 'smtp-secret',
      twilioAuthToken: '',
    };
    const stripped = stripAppConfigSecrets(payloadWithSecrets);
    expect(stripped).toEqual(cleanPayload);
    for (const secretKey of APP_CONFIG_SECRET_KEYS) {
      expect(secretKey in stripped).toBe(false);
    }
    expect(payloadWithSecrets.smtpPass).toBe('smtp-secret');

    const softDeletedWithSecrets = {
      deleted: true,
      previous: {
        ...cleanPayload,
        resendApiKey: 'resend-secret',
      },
    };
    const strippedSoftDeleted = stripAppConfigSecrets(softDeletedWithSecrets);
    expect(strippedSoftDeleted).toEqual({
      deleted: true,
      previous: cleanPayload,
    });
    expect(softDeletedWithSecrets.previous.resendApiKey).toBe('resend-secret');
  });

  it('parses optional dates across nullish, Date, ISO string, numeric, invalid, and object inputs', () => {
    const now = new Date('2026-09-19T16:00:00.000Z');
    expect(parseOptionalDate(null)).toBeNull();
    expect(parseOptionalDate(undefined)).toBeNull();
    expect(parseOptionalDate('')).toBeNull();
    expect(parseOptionalDate(now)).toBe(now);
    expect(parseOptionalDate(new Date('invalid-date'))).toBeNull();
    expect(parseOptionalDate('2026-09-19T16:00:00.000Z')?.toISOString()).toBe(
      '2026-09-19T16:00:00.000Z',
    );
    expect(parseOptionalDate(now.getTime())?.toISOString()).toBe('2026-09-19T16:00:00.000Z');
    expect(parseOptionalDate('not-a-valid-date')).toBeNull();
    expect(parseOptionalDate({})).toBeNull();
  });

  it('sanitizes AppConfig rows and AppConfig SnapshotVersion records for backup', () => {
    expect(sanitizeAppConfigForBackup(null)).toEqual({});
    expect(sanitizeAppConfigForBackup(undefined)).toEqual({});
    expect(sanitizeAppConfigForBackup([] as unknown as Record<string, unknown>)).toEqual({});

    const nonAppConfigSnap = {
      id: 'snap-media',
      entityType: 'Media',
      data: { url: '/images/photo.jpg', smtpPass: 'untouched-non-appconfig' },
    };
    expect(sanitizeSnapshotForBackup(nonAppConfigSnap)).toBe(nonAppConfigSnap);

    const appConfigSnap = {
      id: 'snap-cfg',
      entityType: 'AppConfig',
      data: {
        id: 'global',
        partner1Name: 'Alex',
        smtpPass: 'redact-me',
        multisiteEnabled: true,
        showCountdown: false,
        showAddToCalendar: true,
        modules: {},
      },
    };
    const sanitized = sanitizeSnapshotForBackup(appConfigSnap);
    expect(sanitized).toEqual({
      id: 'snap-cfg',
      entityType: 'AppConfig',
      data: expect.objectContaining({
        id: 'global',
        partner1Name: 'Alex',
        showCountdown: false,
        showAddToCalendar: true,
        modules: expect.objectContaining({
          countdown: false,
          addToCalendar: true,
        }),
      }),
    });
    expect((sanitized.data as Record<string, unknown>).smtpPass).toBeUndefined();
    expect((sanitized.data as Record<string, unknown>).multisiteEnabled).toBeUndefined();
  });

  it('sanitizes rsvpDraft out of InvitationCode extraFields', () => {
    const invite = {
      id: 'inv-1',
      code: 'ABC123',
      extraFields: { shuttleNeeded: true, rsvpDraft: { step: 2, notes: 'wip' } },
    };
    const sanitized = sanitizeInvitationCodeForBackup(invite);
    expect(sanitized.extraFields).toEqual({ shuttleNeeded: true });
    expect((invite.extraFields as Record<string, unknown>).rsvpDraft).toBeDefined();
  });

  it('builds a single schema-qualified TRUNCATE TABLE statement covering all 18 domain tables without CASCADE or AuthLockout', () => {
    const sql = buildBackupTruncateSql(
      'postgresql://wedding:secret@localhost:5432/wedding_db?schema=tenant_ceremony',
    );
    expect(sql.startsWith('TRUNCATE TABLE ')).toBe(true);
    expect(sql).not.toMatch(/\bCASCADE\b/i);
    expect(sql).not.toContain('AuthLockout');
    expect(BACKUP_DOMAIN_TABLES).toHaveLength(18);
    expect(sql).toContain('"tenant_ceremony"."SnapshotVersion"');
    expect(sql).toContain('"tenant_ceremony"."AppConfig"');
    for (const table of BACKUP_DOMAIN_TABLES) {
      expect(sql).toContain(`"tenant_ceremony"."${table}"`);
    }
  });

  it('builds up to 4 FK-ordered jsonb_to_recordset insert queries with custom schema and enum qualification and explicit column lists', () => {
    const customUrl =
      'postgresql://wedding:secret@localhost:5432/wedding_db?schema=tenant_ceremony';
    const plans = buildTieredBackupInsertQueries(
      {
        appConfig: [
          {
            id: 'global',
            partner1Name: 'Alex',
            smtpHost: null,
            smtpPort: null,
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
            updatedAt: new Date('2026-09-01T00:00:00.000Z'),
          },
        ],
        media: [
          {
            id: 'm1',
            url: '/images/hero.jpg',
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
            updatedAt: new Date('2026-09-01T00:00:00.000Z'),
          },
        ],
        snapshotVersion: [
          {
            id: 'snap-1',
            entityType: 'AppConfig',
            entityId: 'global',
            data: { id: 'global', partner1Name: 'Alex' },
            author: 'Admin',
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
          },
        ],
        weddingPartyMember: [
          {
            id: 'wp1',
            name: 'Morgan',
            role: 'Best Person',
            bio: 'Friend',
            side: 'BRIDE',
            photoId: 'm1',
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
            updatedAt: new Date('2026-09-01T00:00:00.000Z'),
          },
        ],
        invitationCode: [
          {
            id: 'inv1',
            code: 'CODE1',
            guestName: 'Guest 1',
            partyTags: ['family'],
            plusOneSeatNumbers: [1, 2],
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
            updatedAt: new Date('2026-09-01T00:00:00.000Z'),
          },
        ],
        householdMember: [
          {
            id: 'hm1',
            invitationCodeId: 'inv1',
            fullName: 'Guest 1',
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
            updatedAt: new Date('2026-09-01T00:00:00.000Z'),
          },
        ],
        subEventMemberRsvp: [
          {
            id: 'mr1',
            subEventRsvpId: 'rsvp1',
            householdMemberId: 'hm1',
            status: 'attending',
          },
        ],
      },
      customUrl,
    );

    expect(plans.map((p) => p.tier)).toEqual([1, 2, 3, 4]);

    // Tier 1: AppConfig, Media, SnapshotVersion -> 1 CTE query, 3 JSONB bind params
    const tier1Sql = plans[0].segments.join('$PARAM');
    expect(plans[0].tables).toEqual(['AppConfig', 'Media', 'SnapshotVersion']);
    expect(plans[0].params).toHaveLength(3);
    expect(tier1Sql).toContain('WITH "ins_0" AS (INSERT INTO "tenant_ceremony"."AppConfig"');
    expect(tier1Sql).toContain('"tenant_ceremony"."SnapshotVersion"');
    expect(tier1Sql).toContain('ON CONFLICT DO NOTHING');
    // Omitted columns like colorPrimary are excluded so PostgreSQL applies SQL defaults
    expect(tier1Sql).not.toContain('"colorPrimary"');
    // Explicit nulls on smtpHost/smtpPort are preserved in JSONB payload
    const appConfigJson = JSON.parse(plans[0].params[0]);
    expect(appConfigJson[0].smtpHost).toBeNull();
    expect(appConfigJson[0].smtpPort).toBeNull();

    // Tier 2: InvitationCode, WeddingPartyMember -> schema-qualified enum cast
    const tier2Sql = plans[1].segments.join('$PARAM');
    expect(plans[1].tables).toEqual(['InvitationCode', 'WeddingPartyMember']);
    expect(plans[1].params).toHaveLength(2);
    expect(tier2Sql).toContain('r."side"::"tenant_ceremony"."WeddingPartySide"');
    expect(tier2Sql).toContain('"partyTags" text[]');
    expect(tier2Sql).toContain('"plusOneSeatNumbers" integer[]');

    // Tier 3: HouseholdMember (single table -> direct INSERT without CTE wrapper)
    const tier3Sql = plans[2].segments.join('$PARAM');
    expect(plans[2].tables).toEqual(['HouseholdMember']);
    expect(plans[2].params).toHaveLength(1);
    expect(tier3Sql.startsWith('INSERT INTO "tenant_ceremony"."HouseholdMember"')).toBe(true);

    // Tier 4: SubEventMemberRsvp (missing updatedAt auto-populated)
    const tier4Json = JSON.parse(plans[3].params[0]);
    expect(typeof tier4Json[0].updatedAt).toBe('string');
  });

  it('preserves adminPasswordHash in AppConfig restore queries after merging existing secrets', () => {
    const existingHash =
      'scrypt:8R6mvU36W2Cqp3C8vq+r1g==:XlhFCFplIJUauzo9FzPUPVgA5458RRwbTpQtFCRWjoLN4AI6VCH76jOksMQdQX/5f45ALowp67Xxo58mFrcb3g==';
    const mergedSecrets = mergeAppConfigSecrets(
      { smtpPass: undefined, adminPasswordHash: undefined },
      { adminPasswordHash: existingHash },
    );
    expect(mergedSecrets.adminPasswordHash).toBe(existingHash);

    const plans = buildTieredBackupInsertQueries(
      {
        appConfig: [
          {
            id: 'global',
            partner1Name: 'Alex',
            ...mergedSecrets,
            createdAt: new Date('2026-09-01T00:00:00.000Z'),
            updatedAt: new Date('2026-09-01T00:00:00.000Z'),
          },
        ],
      },
      'postgresql://wedding:secret@localhost:5432/wedding_db?schema=public',
    );

    expect(plans).toHaveLength(1);
    const tier1Sql = plans[0].segments.join('$PARAM');
    expect(tier1Sql).toContain('"adminPasswordHash"');
    const appConfigJson = JSON.parse(plans[0].params[0]);
    expect(appConfigJson[0].adminPasswordHash).toBe(existingHash);
  });

  it('includes siteId in BroadcastMessage restore queries with global fallback for legacy rows', () => {
    const now = new Date('2026-09-01T00:00:00.000Z');
    const plans = buildTieredBackupInsertQueries(
      {
        broadcastMessage: [
          {
            id: 'bc-legacy',
            channel: 'EMAIL',
            body: 'Legacy broadcast without siteId',
            status: 'SENT',
            totalRecipients: 1,
            sentCount: 1,
            failedCount: 0,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'bc-tenant',
            siteId: 'tenant-a',
            channel: 'SMS',
            body: 'Tenant broadcast',
            status: 'SCHEDULED',
            totalRecipients: 2,
            sentCount: 0,
            failedCount: 0,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      'postgresql://wedding:secret@localhost:5432/wedding_db?schema=public',
    );

    expect(plans).toHaveLength(1);
    const tier1Sql = plans[0].segments.join('$PARAM');
    expect(tier1Sql).toContain('"siteId"');
    const broadcastJson = JSON.parse(plans[0].params[0]);
    expect(broadcastJson[0].siteId).toBe('global');
    expect(broadcastJson[1].siteId).toBe('tenant-a');
  });
});
