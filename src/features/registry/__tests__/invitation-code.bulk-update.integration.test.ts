/**
 * @jest-environment node
 */

import { InvitationCodeAdminService } from '../invitation-code.admin.service';
import { getAttendanceStatus } from '../utils/invitation';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';

// Unmock @prisma/client for this integration test file
jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');

const { PrismaClient } = jest.requireActual('@prisma/client');

const connectionString =
  process.env.DATABASE_URL ||
  'postgresql://wedding:wedding123@localhost:5432/wedding_test?schema=public';

const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const realPrisma = new PrismaClient({ adapter });

describe('InvitationCodeAdminService Bulk SQL Update Integration', () => {
  let service: InvitationCodeAdminService;

  beforeAll(async () => {
    try {
      await realPrisma.invitationCode.findFirst();
    } catch {
      const { execSync } = await import('node:child_process');
      execSync('npx prisma db push', { stdio: 'pipe' });
    }
  });

  beforeEach(async () => {
    await realPrisma.snapshotVersion.deleteMany();
    await realPrisma.broadcastRecipient.deleteMany();
    await realPrisma.broadcastMessage.deleteMany();
    await realPrisma.subEventRsvp.deleteMany();
    await realPrisma.subEventAccess.deleteMany();
    await realPrisma.subEvent.deleteMany();
    await realPrisma.contributor.deleteMany();
    await realPrisma.invitationCode.deleteMany();
    await realPrisma.seatingTable.deleteMany();

    service = new InvitationCodeAdminService();
    // Inject real PrismaClient
    service.repo.client = realPrisma;
  });

  afterAll(async () => {
    await realPrisma.snapshotVersion.deleteMany();
    await realPrisma.broadcastRecipient.deleteMany();
    await realPrisma.broadcastMessage.deleteMany();
    await realPrisma.subEventRsvp.deleteMany();
    await realPrisma.subEventAccess.deleteMany();
    await realPrisma.subEvent.deleteMany();
    await realPrisma.contributor.deleteMany();
    await realPrisma.invitationCode.deleteMany();
    await realPrisma.seatingTable.deleteMany();
    await realPrisma.$disconnect();
    await pool.end();
  });

  it('updates records in bulk using parameterized executeRaw while preserving untouched fields', async () => {
    // Seed initial records
    const initialRecords = await Promise.all([
      realPrisma.invitationCode.create({
        data: {
          code: 'GUEST01',
          guestName: 'Original Guest 1',
          email: 'g1@example.com',
          city: 'Chicago',
          state: 'IL',
          plusOneAllocations: 1,
          partyTags: ['family'],
          extraFields: { dietary: 'gluten-free' },
        },
      }),
      realPrisma.invitationCode.create({
        data: {
          code: 'GUEST02',
          guestName: 'Original Guest 2',
          email: 'g2@example.com',
          city: 'New York',
          state: 'NY',
          plusOneAllocations: 0,
          partyTags: ['friends'],
          extraFields: { tablePreference: 'outdoors' },
        },
      }),
    ]);

    // Batch update:
    // GUEST01: updates guestName and city; leaves email, state, partyTags, extraFields untouched
    // GUEST02: updates guestName, sets email to null, sets partyTags to ['vip', 'wedding-party'], sets extraFields to { tablePreference: 'head-table' }
    // NEWGUEST: creates a new record
    const batchInput = [
      {
        guestName: 'Guest 1 Updated',
        code: 'GUEST01',
        city: 'Evanston',
      },
      {
        guestName: 'Guest 2 Updated',
        code: 'GUEST02',
        email: null,
        partyTags: ['vip', 'wedding-party'],
        extraFields: { tablePreference: 'head-table' },
      },
      {
        guestName: 'New Guest 3',
        code: 'GUEST03',
        email: 'g3@example.com',
      },
    ];

    const result = await service.importBatch(batchInput, 'update', 'TestAdmin');

    expect(result).toEqual({
      success: true,
      count: 3,
      imported: 1,
      skipped: 0,
      updated: 2,
    });

    // Verify database state for GUEST01
    const updated1 = await realPrisma.invitationCode.findUnique({
      where: { code: 'GUEST01' },
    });
    expect(updated1).not.toBeNull();
    expect(updated1!.guestName).toBe('Guest 1 Updated');
    expect(updated1!.city).toBe('Evanston');
    // Untouched fields must preserve original values
    expect(updated1!.email).toBe('g1@example.com');
    expect(updated1!.state).toBe('IL');
    expect(updated1!.plusOneAllocations).toBe(1);
    expect(updated1!.partyTags).toEqual(['family']);
    expect(updated1!.extraFields).toEqual({ dietary: 'gluten-free' });
    expect(updated1!.updatedAt.getTime()).toBeGreaterThanOrEqual(initialRecords[0].updatedAt.getTime());

    // Verify database state for GUEST02
    const updated2 = await realPrisma.invitationCode.findUnique({
      where: { code: 'GUEST02' },
    });
    expect(updated2).not.toBeNull();
    expect(updated2!.guestName).toBe('Guest 2 Updated');
    expect(updated2!.email).toBeNull(); // explicitly cleared
    expect(updated2!.city).toBe('New York'); // untouched
    expect(updated2!.state).toBe('NY'); // untouched
    expect(updated2!.partyTags).toEqual(['vip', 'wedding-party']);
    expect(updated2!.extraFields).toEqual({ tablePreference: 'head-table' });

    // Verify database state for GUEST03 (created)
    const created3 = await realPrisma.invitationCode.findUnique({
      where: { code: 'GUEST03' },
    });
    expect(created3).not.toBeNull();
    expect(created3!.guestName).toBe('New Guest 3');
    expect(created3!.email).toBe('g3@example.com');

    // Verify audit snapshot was created
    const snapshots = await realPrisma.snapshotVersion.findMany();
    expect(snapshots.length).toBe(1);
    expect(snapshots[0].entityType).toBe('InvitationCode');
    expect(snapshots[0].entityId).toBe('batch_import');
  });

  it('rolls back all changes when batch execution encounters an error', async () => {
    await realPrisma.invitationCode.create({
      data: {
        code: 'GUEST10',
        guestName: 'Stable Guest',
      },
    });

    // Mock tx.$executeRaw to fail inside transaction without mutating the shared Prisma client
    const originalExecuteInTransaction = realPrisma.$transaction.bind(realPrisma);
    const txSpy = jest.spyOn(realPrisma, '$transaction').mockImplementation(async (fn: any) => {
      return originalExecuteInTransaction(async (tx: any) => {
        const failingExecuteRaw = jest
          .fn()
          .mockRejectedValue(new Error('Simulated executeRaw DB failure'));
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === '$executeRaw') return failingExecuteRaw;
            return Reflect.get(target, prop, receiver);
          },
        });
        return fn(wrappedTx);
      });
    });

    try {
      const batchInput = [
        {
          guestName: 'Should Not Persist',
          code: 'GUEST10',
        },
      ];

      await expect(service.importBatch(batchInput, 'update')).rejects.toThrow('Simulated executeRaw DB failure');
    } finally {
      txSpy.mockRestore();
    }

    // Confirm that GUEST10 was not updated
    const record = await realPrisma.invitationCode.findUnique({
      where: { code: 'GUEST10' },
    });
    expect(record!.guestName).toBe('Stable Guest');

    // Confirm no audit snapshot was persisted
    const snapshots = await realPrisma.snapshotVersion.findMany();
    expect(snapshots.length).toBe(0);
  });

  it('updates guest profile and address in place while preserving seating assignments, redemption state, and event responses', async () => {
    const seatingTable = await realPrisma.seatingTable.create({
      data: { name: 'Head Table', capacity: 8 },
    });

    const subEvent = await realPrisma.subEvent.create({
      data: {
        title: 'Rehearsal Dinner',
        isPrivate: true,
        startTime: new Date('2026-09-18T18:00:00.000Z'),
        endTime: new Date('2026-09-18T21:00:00.000Z'),
      },
    });

    const usedTimestamp = new Date('2026-05-01T12:30:00.000Z');
    const guest = await realPrisma.invitationCode.create({
      data: {
        code: 'ORIG100',
        guestName: 'Original Guest',
        email: 'orig@example.com',
        householdName: 'Original Household',
        partyGroup: 'Bridal Party',
        partyTags: ['VIP'],
        plusOneAllocations: 1,
        plusOneFirstName: 'Jordan',
        plusOneLastName: 'Original',
        dietaryNotes: 'Vegetarian',
        addressLine1: '100 Old Rd',
        city: 'Chicago',
        state: 'IL',
        zipCode: '60601',
        country: 'USA',
        used: true,
        usedAt: usedTimestamp,
        tableId: seatingTable.id,
        seatNumber: 4,
        extraFields: { attendanceStatus: 'attending', mealChoice: 'pasta' },
      },
    });

    await realPrisma.subEventAccess.create({
      data: {
        subEventId: subEvent.id,
        invitationCodeId: guest.id,
      },
    });

    await realPrisma.subEventRsvp.create({
      data: {
        subEventId: subEvent.id,
        invitationCodeId: guest.id,
        status: 'attending',
        plusOneCount: 1,
        dietaryNotes: 'Vegetarian',
      },
    });

    await realPrisma.contributor.create({
      data: {
        name: 'Original Guest',
        amount: 150,
        invitationCodeId: guest.id,
      },
    });

    await service.update(
      guest.id,
      {
        guestName: 'Edited Guest Name',
        code: 'newcode200',
        email: 'edited@example.com',
        householdName: '',
        partyGroup: 'Family',
        partyTags: ['VIP', 'Family'],
        plusOneAllocations: 2,
        plusOneFirstName: 'Taylor',
        plusOneLastName: 'Edited',
        dietaryNotes: 'Gluten-Free',
        addressLine1: '742 Evergreen Terrace',
        addressLine2: 'Suite 2',
        city: 'Springfield',
        state: 'OR',
        zipCode: '97477',
        country: 'USA',
      },
      'TestAdmin'
    );

    const reloaded = await realPrisma.invitationCode.findUnique({
      where: { id: guest.id },
      include: {
        subEventAccesses: true,
        subEventRsvps: true,
        contributors: true,
      },
    });

    expect(reloaded).not.toBeNull();
    expect(reloaded!.guestName).toBe('Edited Guest Name');
    expect(reloaded!.code).toBe('NEWCODE200');
    expect(reloaded!.email).toBe('edited@example.com');
    expect(reloaded!.householdName).toBeNull();
    expect(reloaded!.partyGroup).toBe('Family');
    expect(reloaded!.partyTags).toEqual(['VIP', 'Family']);
    expect(reloaded!.plusOneAllocations).toBe(2);
    expect(reloaded!.plusOneFirstName).toBe('Taylor');
    expect(reloaded!.plusOneLastName).toBe('Edited');
    expect(reloaded!.dietaryNotes).toBe('Gluten-Free');
    expect(reloaded!.addressLine1).toBe('742 Evergreen Terrace');
    expect(reloaded!.addressLine2).toBe('Suite 2');
    expect(reloaded!.city).toBe('Springfield');
    expect(reloaded!.state).toBe('OR');
    expect(reloaded!.zipCode).toBe('97477');
    expect(reloaded!.country).toBe('USA');

    // Preserved seating, redemption, extraFields, and related records
    expect(reloaded!.tableId).toBe(seatingTable.id);
    expect(reloaded!.seatNumber).toBe(4);
    expect(reloaded!.used).toBe(true);
    expect(reloaded!.usedAt?.toISOString()).toBe(usedTimestamp.toISOString());
    expect(reloaded!.extraFields).toEqual({ attendanceStatus: 'attending', mealChoice: 'pasta' });
    expect(reloaded!.subEventAccesses).toHaveLength(1);
    expect(reloaded!.subEventAccesses[0].subEventId).toBe(subEvent.id);
    expect(reloaded!.subEventRsvps).toHaveLength(1);
    expect(reloaded!.subEventRsvps[0].status).toBe('attending');
    expect(reloaded!.subEventRsvps[0].plusOneCount).toBe(1);
    expect(reloaded!.contributors).toHaveLength(1);
    expect(reloaded!.contributors[0].amount).toBe(150);
  });

  describe('batchUpdateTags SQL Integration', () => {
    const cleanPrisma = new PrismaClient({ adapter });

    beforeEach(() => {
      service.repo.client = cleanPrisma;
    });

    afterAll(async () => {
      await cleanPrisma.$disconnect();
      const { prisma } = await import('@/lib/prisma');
      await prisma.$disconnect();
    });

    it('updates partyTags across 120 guests in one SQL UPDATE while preserving other columns and writing per-guest snapshots', async () => {
      const seedData = Array.from({ length: 120 }, (_, i) => {
        const idx = String(i + 1).padStart(3, '0');
        return {
          code: `BULKTAG${idx}`,
          guestName: `Bulk Guest ${idx}`,
          email: `guest${idx}@example.com`,
          city: 'Seattle',
          used: i % 3 === 0,
          partyTags: i % 2 === 0 ? ['Family'] : ['Friends'],
          extraFields: { seatNote: `note-${idx}` },
        };
      });
      await cleanPrisma.invitationCode.createMany({ data: seedData });

      const seededRows = await cleanPrisma.invitationCode.findMany({
        orderBy: { code: 'asc' },
      });
      expect(seededRows).toHaveLength(120);
      const allIds = seededRows.map((r: { id: string }) => r.id);

      let executeRawCalls = 0;
      service.repo.client = new Proxy(cleanPrisma, {
        get(target, prop, receiver) {
          if (prop === '$transaction') {
            return (fn: any, options?: any) =>
              target.$transaction((tx: any) => {
                const wrappedTx = new Proxy(tx, {
                  get(txTarget, txProp, txReceiver) {
                    if (txProp === '$executeRaw') {
                      return (...args: any[]) => {
                        executeRawCalls++;
                        return txTarget.$executeRaw(...args);
                      };
                    }
                    return Reflect.get(txTarget, txProp, txReceiver);
                  },
                });
                return fn(wrappedTx);
              }, options);
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const updatedAdd = await service.batchUpdateTags(
        [...allIds, allIds[0]],
        [' VIP ', 'Rehearsal', 'VIP'],
        'add',
        'TagAdmin'
      );

      expect(executeRawCalls).toBe(1);
      expect(updatedAdd).toHaveLength(120);

      const reloadedAfterAdd = await cleanPrisma.invitationCode.findMany({
        orderBy: { code: 'asc' },
      });
      expect(reloadedAfterAdd[0].partyTags).toEqual(['Family', 'VIP', 'Rehearsal']);
      expect(reloadedAfterAdd[1].partyTags).toEqual(['Friends', 'VIP', 'Rehearsal']);
      expect(reloadedAfterAdd[0].email).toBe('guest001@example.com');
      expect(reloadedAfterAdd[0].city).toBe('Seattle');
      expect(reloadedAfterAdd[0].used).toBe(true);
      expect(reloadedAfterAdd[0].extraFields).toEqual({ seatNote: 'note-001' });

      const snapshotsAfterAdd = await cleanPrisma.snapshotVersion.findMany({
        where: { entityType: 'InvitationCode' },
      });
      expect(snapshotsAfterAdd).toHaveLength(120);
      expect(
        snapshotsAfterAdd.every((s: { entityId: string }) => s.entityId !== 'batch_update_tags')
      ).toBe(true);

      // Remove a tag across all 120 guests in a single SQL UPDATE
      executeRawCalls = 0;
      await service.batchUpdateTags(allIds, ['Rehearsal'], 'remove', 'TagAdmin');
      expect(executeRawCalls).toBe(1);

      const sampleAfterRemove = await cleanPrisma.invitationCode.findUnique({
        where: { code: 'BULKTAG001' },
      });
      expect(sampleAfterRemove!.partyTags).toEqual(['Family', 'VIP']);

      // Replace with empty array to clear tags on first 10 guests
      executeRawCalls = 0;
      await service.batchUpdateTags(allIds.slice(0, 10), [], 'replace', 'TagAdmin');
      expect(executeRawCalls).toBe(1);

      const clearedSample = await cleanPrisma.invitationCode.findUnique({
        where: { code: 'BULKTAG001' },
      });
      const untouchedSample = await cleanPrisma.invitationCode.findUnique({
        where: { code: 'BULKTAG011' },
      });
      expect(clearedSample!.partyTags).toEqual([]);
      expect(untouchedSample!.partyTags).toEqual(['Family', 'VIP']);
    });

    it('returns empty array and skips SQL UPDATE and snapshots when zero rows match', async () => {
      let executeRawCalls = 0;
      service.repo.client = new Proxy(cleanPrisma, {
        get(target, prop, receiver) {
          if (prop === '$transaction') {
            return (fn: any, options?: any) =>
              target.$transaction((tx: any) => {
                const wrappedTx = new Proxy(tx, {
                  get(txTarget, txProp, txReceiver) {
                    if (txProp === '$executeRaw') {
                      return (...args: any[]) => {
                        executeRawCalls++;
                        return txTarget.$executeRaw(...args);
                      };
                    }
                    return Reflect.get(txTarget, txProp, txReceiver);
                  },
                });
                return fn(wrappedTx);
              }, options);
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const result = await service.batchUpdateTags(
        ['non-existent-id-1', 'non-existent-id-2'],
        ['VIP'],
        'add',
        'TagAdmin'
      );

      expect(result).toEqual([]);
      expect(executeRawCalls).toBe(0);
      const snapshots = await cleanPrisma.snapshotVersion.findMany();
      expect(snapshots).toHaveLength(0);
    });

    it('rolls back tag updates when snapshot persistence fails inside transaction', async () => {
      const guest = await cleanPrisma.invitationCode.create({
        data: {
          code: 'ROLLBACKTAG1',
          guestName: 'Rollback Guest',
          partyTags: ['Original'],
        },
      });

      service.repo.client = new Proxy(cleanPrisma, {
        get(target, prop, receiver) {
          if (prop === '$transaction') {
            return (fn: any, options?: any) =>
              target.$transaction((tx: any) => {
                const wrappedTx = new Proxy(tx, {
                  get(txTarget, txProp, txReceiver) {
                    if (txProp === 'snapshotVersion') {
                      return {
                        ...txTarget.snapshotVersion,
                        createMany: jest
                          .fn()
                          .mockRejectedValue(new Error('Simulated snapshot failure')),
                      };
                    }
                    return Reflect.get(txTarget, txProp, txReceiver);
                  },
                });
                return fn(wrappedTx);
              }, options);
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      await expect(
        service.batchUpdateTags([guest.id], ['VIP'], 'add', 'TagAdmin')
      ).rejects.toThrow('Simulated snapshot failure');

      const reloaded = await cleanPrisma.invitationCode.findUnique({
        where: { id: guest.id },
      });
      expect(reloaded!.partyTags).toEqual(['Original']);

      const snapshots = await cleanPrisma.snapshotVersion.findMany();
      expect(snapshots).toHaveLength(0);
    });
  });

  describe('Composite Blank-Code Re-Import & Duplicate Merge SQL Integration', () => {
    const cleanCompositePrisma = new PrismaClient({ adapter });

    beforeEach(() => {
      service.repo.client = cleanCompositePrisma;
    });

    afterAll(async () => {
      await cleanCompositePrisma.$disconnect();
    });

    it('re-imports blank-code CSV rows matching existing guests by email, name+household, and unique name without creating duplicate random codes', async () => {
      await realPrisma.invitationCode.createMany({
        data: [
          {
            code: 'SEEDMAIL',
            guestName: 'Elena Gilbert',
            email: 'elena@example.com',
            city: 'Mystic Falls',
          },
          {
            code: 'SEEDHH01',
            guestName: 'Alex Chen',
            householdName: 'Chen Uptown',
          },
          {
            code: 'SEEDHH02',
            guestName: 'Alex Chen',
            householdName: 'Chen Downtown',
          },
          {
            code: 'SEEDUNIQ',
            guestName: 'Damon Salvatore',
          },
        ],
      });

      const dryRun = await service.dryRunValidateBatch(
        [
          { guestName: 'Elena Gilbert', code: '', email: 'ELENA@example.com', addressLine1: '2104 Maple St' },
          { guestName: 'Alex Chen', code: '', householdName: 'Chen Downtown', dietaryNotes: 'Nut Free' },
          { guestName: 'Damon Salvatore', code: '', partyGroup: 'Groom' },
        ],
        'update'
      );

      expect(dryRun.summary.updatedCount).toBe(3);
      expect(dryRun.summary.createdCount).toBe(0);
      expect(dryRun.rows.map((r) => r.code)).toEqual(['SEEDMAIL', 'SEEDHH02', 'SEEDUNIQ']);

      const result = await service.importBatch(
        [
          { guestName: 'Elena Gilbert', code: '', email: 'ELENA@example.com', addressLine1: '2104 Maple St' },
          { guestName: 'Alex Chen', code: '', householdName: 'Chen Downtown', dietaryNotes: 'Nut Free' },
          { guestName: 'Damon Salvatore', code: '', partyGroup: 'Groom' },
        ],
        'update',
        'ReimportAdmin'
      );

      expect(result).toEqual({
        success: true,
        count: 3,
        imported: 0,
        skipped: 0,
        updated: 3,
      });

      const allGuests = await realPrisma.invitationCode.findMany({ orderBy: { code: 'asc' } });
      expect(allGuests).toHaveLength(4);

      const elena = allGuests.find((g: { code: string }) => g.code === 'SEEDMAIL');
      expect(elena!.addressLine1).toBe('2104 Maple St');
      expect(elena!.city).toBe('Mystic Falls');

      const alexDowntown = allGuests.find((g: { code: string }) => g.code === 'SEEDHH02');
      expect(alexDowntown!.dietaryNotes).toBe('Nut Free');

      const alexUptown = allGuests.find((g: { code: string }) => g.code === 'SEEDHH01');
      expect(alexUptown!.dietaryNotes).toBeNull();

      const damon = allGuests.find((g: { code: string }) => g.code === 'SEEDUNIQ');
      expect(damon!.partyGroup).toBe('Groom');
    });

    it('filters batch lookup by candidate keys in PostgreSQL, excluding unrelated households while preserving match results and ambiguity warnings', async () => {
      const unrelatedHouseholds = Array.from({ length: 40 }, (_, i) => {
        const idx = String(i + 1).padStart(3, '0');
        return {
          code: `UNREL${idx}`,
          guestName: `Unrelated Guest ${idx}`,
          email: `unrelated${idx}@example.com`,
          householdName: `Unrelated Family ${idx}`,
        };
      });

      await realPrisma.invitationCode.createMany({
        data: [
          ...unrelatedHouseholds,
          {
            code: 'EXPLICIT1',
            guestName: 'Explicit Target',
            email: 'explicit@example.com',
          },
          {
            code: 'SEEDMAIL',
            guestName: 'Elena Gilbert',
            email: 'elena@example.com',
            city: 'Mystic Falls',
          },
          {
            code: 'SEEDHH01',
            guestName: 'Alex Chen',
            householdName: 'Chen Uptown',
          },
          {
            code: 'SEEDHH02',
            guestName: 'Alex Chen',
            householdName: 'Chen Downtown',
          },
          {
            code: 'AMBIG001',
            guestName: 'Jordan Lee',
            householdName: 'Lee North',
          },
          {
            code: 'AMBIG002',
            guestName: 'Jordan Lee',
            householdName: 'Lee South',
          },
        ],
      });

      const recordedFindManyCalls: Array<{ args: any; rowCount: number }> = [];
      const wrapInvitationCodeDelegate = (delegate: any) =>
        new Proxy(delegate, {
          get(target, prop, receiver) {
            if (prop === 'findMany') {
              return async (args?: any) => {
                const rows = await target.findMany(args);
                recordedFindManyCalls.push({ args, rowCount: rows.length });
                return rows;
              };
            }
            return Reflect.get(target, prop, receiver);
          },
        });

      const instrumentedClient = new Proxy(cleanCompositePrisma, {
        get(target, prop, receiver) {
          if (prop === 'invitationCode') {
            return wrapInvitationCodeDelegate(target.invitationCode);
          }
          if (prop === '$transaction') {
            return (fn: any, options?: any) =>
              target.$transaction((tx: any) => {
                const wrappedTx = new Proxy(tx, {
                  get(txTarget, txProp, txReceiver) {
                    if (txProp === 'invitationCode') {
                      return wrapInvitationCodeDelegate(txTarget.invitationCode);
                    }
                    return Reflect.get(txTarget, txProp, txReceiver);
                  },
                });
                return fn(wrappedTx);
              }, options);
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      service.repo.client = instrumentedClient;

      const batchRecords = [
        {
          guestName: 'Explicit Target Updated',
          code: ' explicit1 ',
          email: 'unrelated001@example.com',
        },
        {
          guestName: 'Elena Gilbert',
          code: '',
          email: 'ELENA@EXAMPLE.COM',
          addressLine1: '100 Main St',
        },
        {
          guestName: 'alex chen',
          code: '',
          householdName: 'Chen Downtown',
          dietaryNotes: 'Nut Free',
        },
        {
          guestName: 'Jordan Lee',
          code: '',
        },
      ];

      const dryRun = await service.dryRunValidateBatch(batchRecords, 'update');

      expect(dryRun.summary).toEqual({
        total: 4,
        validCount: 4,
        invalidCount: 0,
        duplicateCount: 3,
        updatedCount: 3,
        skippedCount: 0,
        createdCount: 1,
      });
      expect(dryRun.rows[0]).toMatchObject({
        code: 'EXPLICIT1',
        isDuplicate: true,
        actionOutcome: 'update',
      });
      expect(dryRun.rows[1]).toMatchObject({
        code: 'SEEDMAIL',
        isDuplicate: true,
        actionOutcome: 'update',
      });
      expect(dryRun.rows[2]).toMatchObject({
        code: 'SEEDHH02',
        isDuplicate: true,
        actionOutcome: 'update',
      });
      expect(dryRun.rows[3]).toMatchObject({
        code: '',
        isDuplicate: false,
        actionOutcome: 'create',
      });
      expect(dryRun.rows[3].warnings[0]).toContain(
        'Multiple existing guests named "Jordan Lee"'
      );

      // Filtered lookup fetched only the 6 candidate households out of 46 total seeded rows
      expect(recordedFindManyCalls).toHaveLength(1);
      expect(recordedFindManyCalls[0].args?.where?.OR).toEqual([
        { code: { in: ['EXPLICIT1'] } },
        { email: { in: ['elena@example.com'], mode: 'insensitive' } },
        { guestName: { in: ['Elena Gilbert', 'alex chen', 'Jordan Lee'], mode: 'insensitive' } },
      ]);
      expect(recordedFindManyCalls[0].rowCount).toBe(6);

      recordedFindManyCalls.length = 0;

      const importResult = await service.importBatch(batchRecords, 'update', 'FilterTestAdmin');
      expect(importResult).toEqual({
        success: true,
        count: 4,
        imported: 1,
        skipped: 0,
        updated: 3,
      });

      // Call 0: filtered candidate fetch (6 rows instead of 46)
      expect(recordedFindManyCalls.length).toBeGreaterThanOrEqual(2);
      expect(recordedFindManyCalls[0].args?.where?.OR).toEqual([
        { code: { in: ['EXPLICIT1'] } },
        { email: { in: ['elena@example.com'], mode: 'insensitive' } },
        { guestName: { in: ['Elena Gilbert', 'alex chen', 'Jordan Lee'], mode: 'insensitive' } },
      ]);
      expect(recordedFindManyCalls[0].rowCount).toBe(6);

      // Call 1: generated random code collision check for the newly created Jordan Lee row
      expect(recordedFindManyCalls[1].args?.select).toEqual({ code: true });
      expect(recordedFindManyCalls[1].args?.where?.code?.in).toHaveLength(1);
      expect(recordedFindManyCalls[1].rowCount).toBe(0);

      const totalCount = await realPrisma.invitationCode.count();
      expect(totalCount).toBe(47);

      const updatedElena = await realPrisma.invitationCode.findUnique({
        where: { code: 'SEEDMAIL' },
      });
      expect(updatedElena!.addressLine1).toBe('100 Main St');
      expect(updatedElena!.city).toBe('Mystic Falls');

      const updatedAlex = await realPrisma.invitationCode.findUnique({
        where: { code: 'SEEDHH02' },
      });
      expect(updatedAlex!.dietaryNotes).toBe('Nut Free');
    });

    it('atomically merges duplicate InvitationCode records, transferring gifts, sub-event accesses/RSVPs, broadcast logs, and seating while writing an audit snapshot', async () => {
      const table = await realPrisma.seatingTable.create({
        data: { name: 'Garden Table 3', capacity: 8 },
      });

      const [rehearsalEvent, brunchEvent] = await Promise.all([
        realPrisma.subEvent.create({
          data: { title: 'Rehearsal Dinner', isPrivate: true },
        }),
        realPrisma.subEvent.create({
          data: { title: 'Farewell Brunch', isPrivate: true },
        }),
      ]);

      const primary = await realPrisma.invitationCode.create({
        data: {
          code: 'PRIMARY1',
          guestName: 'Sophia Martinez',
          email: null,
          partyTags: ['Bride Side'],
          dietaryNotes: 'Vegetarian',
          plusOneAllocations: 0,
          used: false,
          extraFields: { note: 'from-knot' },
        },
      });

      const secondary = await realPrisma.invitationCode.create({
        data: {
          code: 'DUPSEC02',
          guestName: 'Sophia M.',
          email: 'sophia@example.com',
          householdName: 'Martinez Household',
          partyGroup: 'Family',
          partyTags: ['Bride Side', 'VIP'],
          dietaryNotes: 'Vegetarian; Gluten-Free',
          plusOneAllocations: 1,
          plusOneFirstName: 'Lucas',
          plusOneLastName: 'Martinez',
          addressLine1: '88 Harbor Way',
          city: 'Miami',
          state: 'FL',
          zipCode: '33101',
          country: 'USA',
          used: true,
          usedAt: new Date('2026-07-10T15:00:00.000Z'),
          tableId: table.id,
          seatNumber: 5,
          extraFields: { phone: '+13055550199', note: 'from-zola' },
        },
      });

      // Overlapping SubEventAccess on rehearsalEvent + unique access on brunchEvent
      await realPrisma.subEventAccess.createMany({
        data: [
          { subEventId: rehearsalEvent.id, invitationCodeId: primary.id },
          { subEventId: rehearsalEvent.id, invitationCodeId: secondary.id },
          { subEventId: brunchEvent.id, invitationCodeId: secondary.id },
        ],
      });

      // Overlapping SubEventRsvp on rehearsalEvent (primary pending, secondary attending) + unique RSVP on brunchEvent
      await realPrisma.subEventRsvp.createMany({
        data: [
          {
            subEventId: rehearsalEvent.id,
            invitationCodeId: primary.id,
            status: 'pending',
            plusOneCount: 0,
            dietaryNotes: 'Vegetarian',
          },
          {
            subEventId: rehearsalEvent.id,
            invitationCodeId: secondary.id,
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: 'Gluten-Free',
          },
          {
            subEventId: brunchEvent.id,
            invitationCodeId: secondary.id,
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: 'Gluten-Free',
          },
        ],
      });

      // Contributor gift linked to secondary (including #1103 transactional email timestamps)
      const confirmationSentAt = new Date('2026-07-11T10:00:00.000Z');
      const alertSentAt = new Date('2026-07-11T10:00:05.000Z');
      const gift = await realPrisma.contributor.create({
        data: {
          name: 'Sophia & Lucas',
          amount: 250,
          invitationCodeId: secondary.id,
          confirmationEmailSentAt: confirmationSentAt,
          alertEmailSentAt: alertSentAt,
        },
      });

      // BroadcastRecipient linked to secondary + future SCHEDULED BroadcastMessage targeting secondary
      const broadcast = await realPrisma.broadcastMessage.create({
        data: {
          channel: 'EMAIL',
          subject: 'Save the Date',
          body: 'See you in Miami!',
          status: 'SENT',
        },
      });
      const scheduledBroadcast = await realPrisma.broadcastMessage.create({
        data: {
          channel: 'SMS',
          body: 'Shuttle departs at 4pm!',
          status: 'SCHEDULED',
          scheduledFor: new Date('2027-06-01T16:00:00.000Z'),
          targetFilters: { selectedIds: [secondary.id, primary.id] },
        },
      });
      const recipientLog = await realPrisma.broadcastRecipient.create({
        data: {
          broadcastId: broadcast.id,
          invitationCodeId: secondary.id,
          guestName: 'Sophia M.',
          destination: 'sophia@example.com',
          status: 'SENT',
        },
      });

      const mergeResult = await service.mergeDuplicates(
        primary.id,
        [secondary.id],
        'MergeAdmin'
      );

      expect(mergeResult.success).toBe(true);
      expect(mergeResult.mergedCount).toBe(1);
      expect(mergeResult.record.id).toBe(primary.id);
      expect(mergeResult.transferredCounts).toEqual({
        contributors: 1,
        subEventAccesses: 1,
        subEventRsvps: 2,
        broadcastRecipients: 1,
        seatTransferred: true,
      });

      // Secondary record must be deleted
      const deletedSecondary = await realPrisma.invitationCode.findUnique({
        where: { id: secondary.id },
      });
      expect(deletedSecondary).toBeNull();

      // Primary record must retain code PRIMARY1 and consolidate profile + seating + child relations
      const reloadedPrimary = await realPrisma.invitationCode.findUnique({
        where: { id: primary.id },
        include: {
          contributors: true,
          subEventAccesses: true,
          subEventRsvps: true,
          broadcastRecipients: true,
        },
      });
      expect(reloadedPrimary).not.toBeNull();
      expect(reloadedPrimary!.code).toBe('PRIMARY1');
      expect(reloadedPrimary!.guestName).toBe('Sophia Martinez');
      expect(reloadedPrimary!.email).toBe('sophia@example.com');
      expect(reloadedPrimary!.householdName).toBe('Martinez Household');
      expect(reloadedPrimary!.partyGroup).toBe('Family');
      expect(reloadedPrimary!.partyTags).toEqual(['Bride Side', 'VIP']);
      expect(reloadedPrimary!.dietaryNotes).toBe('Vegetarian; Gluten-Free');
      expect(reloadedPrimary!.plusOneAllocations).toBe(1);
      expect(reloadedPrimary!.plusOneFirstName).toBe('Lucas');
      expect(reloadedPrimary!.plusOneLastName).toBe('Martinez');
      expect(reloadedPrimary!.addressLine1).toBe('88 Harbor Way');
      expect(reloadedPrimary!.city).toBe('Miami');
      expect(reloadedPrimary!.used).toBe(true);
      expect(reloadedPrimary!.tableId).toBe(table.id);
      expect(reloadedPrimary!.seatNumber).toBe(5);
      expect(reloadedPrimary!.extraFields).toEqual({
        phone: '+13055550199',
        note: 'from-knot',
        attendanceStatus: 'attending',
        plusOneCount: 1,
        plusOneNames: ['Lucas Martinez'],
        dietaryTags: [],
        mealSelections: [],
        mealSummary: '',
        customAnswers: [],
        customAnswersSummary: '',
        eventRsvps: expect.arrayContaining([
          {
            subEventId: rehearsalEvent.id,
            subEventTitle: 'Rehearsal Dinner',
            status: 'attending',
            plusOneCount: 1,
          },
          {
            subEventId: brunchEvent.id,
            subEventTitle: 'Farewell Brunch',
            status: 'attending',
            plusOneCount: 1,
          },
        ]),
      });

      // Child relations transferred without orphaned records or unique violations
      expect(reloadedPrimary!.contributors.map((c: { id: string }) => c.id)).toEqual([gift.id]);
      expect(reloadedPrimary!.contributors[0].confirmationEmailSentAt).toEqual(confirmationSentAt);
      expect(reloadedPrimary!.contributors[0].alertEmailSentAt).toEqual(alertSentAt);
      expect(reloadedPrimary!.broadcastRecipients.map((b: { id: string }) => b.id)).toEqual([
        recipientLog.id,
      ]);
      const reloadedScheduled = await realPrisma.broadcastMessage.findUnique({
        where: { id: scheduledBroadcast.id },
      });
      expect(reloadedScheduled!.targetFilters).toEqual({
        selectedIds: [primary.id],
      });
      expect(reloadedPrimary!.subEventAccesses).toHaveLength(2);
      expect(reloadedPrimary!.subEventRsvps).toHaveLength(2);

      const mergedRehearsalRsvp = reloadedPrimary!.subEventRsvps.find(
        (r: { subEventId: string }) => r.subEventId === rehearsalEvent.id
      );
      expect(mergedRehearsalRsvp!.status).toBe('attending');
      expect(mergedRehearsalRsvp!.plusOneCount).toBe(1);
      expect(mergedRehearsalRsvp!.dietaryNotes).toBe('Vegetarian; Gluten-Free');

      // Audit snapshot written inside transaction
      const snapshots = await realPrisma.snapshotVersion.findMany({
        where: { entityType: 'InvitationCode', entityId: 'merge_duplicates' },
      });
      expect(snapshots).toHaveLength(1);
      expect(snapshots[0].author).toBe('MergeAdmin');
    });

    it('strips public address-collection tag when merging into an invited guest on a head table and clears seating when merging a declined RSVP', async () => {
      const headTable = await realPrisma.seatingTable.create({
        data: { name: 'Head Table', shape: 'head', capacity: 6 },
      });

      const invitedGuest = await realPrisma.invitationCode.create({
        data: {
          code: 'HEADINV1',
          guestName: 'Jordan Lee',
          partyTags: ['Wedding Party'],
          tableId: headTable.id,
          seatNumber: 1,
        },
      });
      const addressSubmission = await realPrisma.invitationCode.create({
        data: {
          code: 'ADDRCOL1',
          guestName: 'Jordan Lee',
          email: 'jordan@example.com',
          addressLine1: '500 Palm Way',
          city: 'Austin',
          partyTags: ['address-collection'],
        },
      });

      const mergedInvited = await service.mergeDuplicates(
        invitedGuest.id,
        [addressSubmission.id],
        'MergeAdmin'
      );
      expect(mergedInvited.record.partyTags).toEqual(['Wedding Party']);
      expect(mergedInvited.record.addressLine1).toBe('500 Palm Way');
      expect(mergedInvited.record.tableId).toBe(headTable.id);
      expect(mergedInvited.record.seatNumber).toBe(1);

      const seatedPending = await realPrisma.invitationCode.create({
        data: {
          code: 'PENDSEAT',
          guestName: 'Casey Morgan',
          partyTags: ['Friends'],
          tableId: headTable.id,
          seatNumber: 2,
          extraFields: { attendanceStatus: 'pending' },
        },
      });
      const declinedDuplicate = await realPrisma.invitationCode.create({
        data: {
          code: 'DECLDUP1',
          guestName: 'Casey Morgan',
          used: true,
          extraFields: { attendanceStatus: 'declined' },
        },
      });

      const mergedDeclined = await service.mergeDuplicates(
        seatedPending.id,
        [declinedDuplicate.id],
        'MergeAdmin'
      );
      expect(mergedDeclined.record.tableId).toBeNull();
      expect(mergedDeclined.record.seatNumber).toBeNull();
      expect(mergedDeclined.record.extraFields).toEqual({ attendanceStatus: 'declined' });
    });

    it('merges JSONB extraFields without overwriting live RSVP keys or unmapped plusOneAllocations in PostgreSQL', async () => {
      await Promise.all([
        realPrisma.invitationCode.create({
          data: {
            code: 'RSVPATT1',
            guestName: 'Attending Guest',
            email: 'attending@example.com',
            used: true,
            plusOneAllocations: 2,
            extraFields: {
              attendanceStatus: 'attending',
              plusOneCount: 1,
              plusOneNames: ['Submitted Companion'],
              dietaryTags: ['vegan'],
              mealSelections: [{ attendeeIndex: 0, guestName: 'Attending Guest', optionId: 'gnocchi' }],
              mealSummary: 'Attending Guest: Truffle Gnocchi (vegan)',
              customAnswers: [{ questionId: 'shuttle', answer: 'Yes' }],
              customAnswersSummary: 'Shuttle?: Yes',
              phone: '+15551112222',
            },
          },
        }),
        realPrisma.invitationCode.create({
          data: {
            code: 'RSVPDEC1',
            guestName: 'Declined Guest',
            email: 'declined@example.com',
            used: true,
            plusOneAllocations: 1,
            extraFields: {
              attendanceStatus: 'declined',
              plusOneCount: 0,
              plusOneNames: [],
              phone: '+15553334444',
            },
          },
        }),
        realPrisma.invitationCode.create({
          data: {
            code: 'PENDING1',
            guestName: 'Pending Guest',
            used: false,
            plusOneAllocations: 1,
            extraFields: {
              tableNote: 'Window seat',
            },
          },
        }),
      ]);

      const result = await service.importBatch(
        [
          {
            code: 'RSVPATT1',
            guestName: 'Attending Guest',
            addressLine1: '742 Evergreen Terrace',
            city: 'Springfield',
            state: 'IL',
            zipCode: '62704',
            country: 'USA',
            // Omitted plusOneAllocations (undefined) must preserve existing 2
            extraFields: {
              hotelBlock: 'Marriott',
              // Attempted reserved RSVP overwrites from unmapped CSV columns or pre-populated companion names
              attendanceStatus: 'pending',
              mealSelections: 'Overwritten',
              customAnswers: 'Overwritten',
              plusOneCount: 0,
              plusOneNames: ['Spreadsheet Companion'],
            },
          },
          {
            code: 'RSVPDEC1',
            guestName: 'Declined Guest',
            addressLine1: '10 Downing St',
            city: 'London',
            country: 'UK',
            extraFields: {
              giftSent: 'Thank you card queued',
              attendanceStatus: 'attending',
              plusOneNames: ['Should Not Apply'],
            },
          },
          {
            code: 'PENDING1',
            guestName: 'Pending Guest',
            extraFields: {
              plusOneNames: ['Pre-Populated Companion'],
              hotelBlock: 'Hilton',
            },
          },
          {
            code: 'NEWUNMAP',
            guestName: 'Brand New Guest',
          // Omitted plusOneAllocations on create should default to 0
          },
        ],
        'update',
        'TestAdmin'
      );

      expect(result).toEqual({
        success: true,
        count: 4,
        imported: 1,
        skipped: 0,
        updated: 3,
      });

      const attendingAfter = await realPrisma.invitationCode.findUnique({ where: { code: 'RSVPATT1' } });
      expect(attendingAfter).not.toBeNull();
      expect(attendingAfter!.plusOneAllocations).toBe(2);
      expect(attendingAfter!.addressLine1).toBe('742 Evergreen Terrace');
      expect(getAttendanceStatus(attendingAfter!)).toBe('attending');
      expect(attendingAfter!.extraFields).toEqual({
        attendanceStatus: 'attending',
        plusOneCount: 1,
        plusOneNames: ['Submitted Companion'],
        dietaryTags: ['vegan'],
        mealSelections: [{ attendeeIndex: 0, guestName: 'Attending Guest', optionId: 'gnocchi' }],
        mealSummary: 'Attending Guest: Truffle Gnocchi (vegan)',
        customAnswers: [{ questionId: 'shuttle', answer: 'Yes' }],
        customAnswersSummary: 'Shuttle?: Yes',
        phone: '+15551112222',
        hotelBlock: 'Marriott',
      });

      const declinedAfter = await realPrisma.invitationCode.findUnique({ where: { code: 'RSVPDEC1' } });
      expect(declinedAfter).not.toBeNull();
      expect(declinedAfter!.used).toBe(true);
      expect(declinedAfter!.plusOneAllocations).toBe(1);
      // Constraint 2: getAttendanceStatus must still return 'declined' (not 'attending' from used=true)
      expect(getAttendanceStatus(declinedAfter!)).toBe('declined');
      expect(declinedAfter!.extraFields).toEqual({
        attendanceStatus: 'declined',
        plusOneCount: 0,
        plusOneNames: [],
        phone: '+15553334444',
        giftSent: 'Thank you card queued',
      });

      const pendingAfter = await realPrisma.invitationCode.findUnique({ where: { code: 'PENDING1' } });
      expect(pendingAfter).not.toBeNull();
      expect(pendingAfter!.plusOneAllocations).toBe(1);
      expect(pendingAfter!.extraFields).toEqual({
        tableNote: 'Window seat',
        plusOneNames: ['Pre-Populated Companion'],
        hotelBlock: 'Hilton',
      });

      const createdNew = await realPrisma.invitationCode.findUnique({ where: { code: 'NEWUNMAP' } });
      expect(createdNew).not.toBeNull();
      expect(createdNew!.plusOneAllocations).toBe(0);
    });
  });

  describe('Set-Based Bulk Reconciliation & Scalar Projection SQL Budgets', () => {
    const budgetPrisma = new PrismaClient({ adapter });

    afterAll(async () => {
      await budgetPrisma.$disconnect();
    });

    function createTxSqlCounterProxy(baseClient: any) {
      const counts = {
        totalTxSqlCalls: 0,
        byOperation: {} as Record<string, number>,
      };
      const recordOp = (op: string) => {
        counts.totalTxSqlCalls++;
        counts.byOperation[op] = (counts.byOperation[op] ?? 0) + 1;
      };

      const wrapDelegate = (delegateName: string, delegate: any) =>
        new Proxy(delegate, {
          get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (typeof value === 'function') {
              return (...args: any[]) => {
                recordOp(`${delegateName}.${String(prop)}`);
                return value.apply(target, args);
              };
            }
            return value;
          },
        });

      const wrappedClient = new Proxy(baseClient, {
        get(target, prop, receiver) {
          if (prop === '$transaction') {
            return (fn: any, options?: any) =>
              target.$transaction((tx: any) => {
                const wrappedTx = new Proxy(tx, {
                  get(txTarget, txProp, txReceiver) {
                    if (txProp === '$executeRaw' || txProp === '$queryRaw') {
                      return (...args: any[]) => {
                        recordOp(String(txProp));
                        return txTarget[txProp](...args);
                      };
                    }
                    const txVal = Reflect.get(txTarget, txProp, txReceiver);
                    if (
                      txVal &&
                      typeof txVal === 'object' &&
                      typeof txProp === 'string' &&
                      !txProp.startsWith('$') &&
                      !txProp.startsWith('_')
                    ) {
                      return wrapDelegate(txProp, txVal);
                    }
                    return txVal;
                  },
                });
                return fn(wrappedTx);
              }, options);
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      return { wrappedClient, counts };
    }

    it('updates 50 two-member households via importBatch in 15 or fewer SQL statements inside the transaction', async () => {
      // Seed 50 two-member households
      const seedInvites = Array.from({ length: 50 }, (_, idx) => {
        const n = String(idx + 1).padStart(2, '0');
        return {
          code: `BENCH${n}`,
          guestName: `Primary Guest ${n}`,
          email: `primary${n}@example.com`,
          dietaryNotes: 'None',
          plusOneAllocations: 1,
          plusOneFirstName: `Partner${n}`,
          plusOneLastName: 'Original',
        };
      });
      await realPrisma.invitationCode.createMany({ data: seedInvites });
      const createdInvites = await realPrisma.invitationCode.findMany({
        orderBy: { code: 'asc' },
      });
      expect(createdInvites).toHaveLength(50);

      const seedMembers = createdInvites.flatMap((inv: any, idx: number) => {
        const n = String(idx + 1).padStart(2, '0');
        return [
          {
            invitationCodeId: inv.id,
            fullName: `Primary Guest ${n}`,
            firstName: 'Primary',
            lastName: `Guest ${n}`,
            role: 'PRIMARY',
            email: `primary${n}@example.com`,
            dietaryNotes: 'None',
            tags: [],
            displayOrder: 0,
          },
          {
            invitationCodeId: inv.id,
            fullName: `Partner${n} Original`,
            firstName: `Partner${n}`,
            lastName: 'Original',
            role: 'PARTNER',
            email: null,
            dietaryNotes: null,
            tags: [],
            displayOrder: 1,
          },
        ];
      });
      await realPrisma.householdMember.createMany({ data: seedMembers });

      const { wrappedClient, counts } = createTxSqlCounterProxy(budgetPrisma);
      service.repo.client = wrappedClient;

      const batchUpdates = createdInvites.map((inv: any, idx: number) => {
        const n = String(idx + 1).padStart(2, '0');
        return {
          code: inv.code,
          guestName: `Refreshed Primary ${n}`,
          email: `refreshed${n}@example.com`,
          plusOneAllocations: 1,
          plusOneFirstName: `RefreshedPartner${n}`,
          plusOneLastName: 'Updated',
        };
      });

      const result = await service.importBatch(batchUpdates, 'update', 'BenchAdmin');
      expect(result).toEqual({
        success: true,
        count: 50,
        imported: 0,
        skipped: 0,
        updated: 50,
      });

      // Acceptance criterion: <= 15 total SQL calls inside the transaction (down from 454)
      expect(counts.totalTxSqlCalls).toBeLessThanOrEqual(15);
      expect(counts.byOperation['householdMember.update'] ?? 0).toBe(0);
      expect(counts.byOperation['invitationCode.update'] ?? 0).toBe(0);
      expect(counts.byOperation['invitationCode.findUnique'] ?? 0).toBe(0);

      // Verify DB parity for updated households and members
      const refreshedInvites = await realPrisma.invitationCode.findMany({
        orderBy: { code: 'asc' },
        include: { members: { orderBy: { displayOrder: 'asc' } } },
      });
      expect(refreshedInvites).toHaveLength(50);
      expect(refreshedInvites[0].guestName).toBe('Refreshed Primary 01');
      expect(refreshedInvites[0].email).toBe('refreshed01@example.com');
      expect(refreshedInvites[0].plusOneFirstName).toBe('RefreshedPartner01');
      expect(refreshedInvites[0].plusOneLastName).toBe('Updated');
      expect(refreshedInvites[0].members).toHaveLength(2);
      expect(refreshedInvites[0].members[0].fullName).toBe('Refreshed Primary 01');
      expect(refreshedInvites[0].members[0].email).toBe('refreshed01@example.com');
      expect(refreshedInvites[0].members[1].fullName).toBe('RefreshedPartner01 Updated');
      expect(refreshedInvites[49].guestName).toBe('Refreshed Primary 50');
      expect(refreshedInvites[49].members[1].fullName).toBe('RefreshedPartner50 Updated');
    });

    it('updates 20 households in updateBatch using set-based SQL and returns hydrated members', async () => {
      const seedInvites = Array.from({ length: 20 }, (_, idx) => {
        const n = String(idx + 1).padStart(2, '0');
        return {
          code: `UPDBATCH${n}`,
          guestName: `Batch Edit Guest ${n}`,
          email: `batch${n}@example.com`,
          plusOneAllocations: 1,
          plusOneFirstName: `Comp${n}`,
          plusOneLastName: 'Smith',
        };
      });
      await realPrisma.invitationCode.createMany({ data: seedInvites });
      const createdInvites = await realPrisma.invitationCode.findMany({
        orderBy: { code: 'asc' },
      });
      const seedMembers = createdInvites.flatMap((inv: any, idx: number) => {
        const n = String(idx + 1).padStart(2, '0');
        return [
          {
            invitationCodeId: inv.id,
            fullName: `Batch Edit Guest ${n}`,
            firstName: 'Batch Edit',
            lastName: `Guest ${n}`,
            role: 'PRIMARY',
            email: `batch${n}@example.com`,
            tags: [],
            displayOrder: 0,
          },
          {
            invitationCodeId: inv.id,
            fullName: `Comp${n} Smith`,
            firstName: `Comp${n}`,
            lastName: 'Smith',
            role: 'PARTNER',
            tags: [],
            displayOrder: 1,
          },
        ];
      });
      await realPrisma.householdMember.createMany({ data: seedMembers });

      const { wrappedClient, counts } = createTxSqlCounterProxy(budgetPrisma);
      service.repo.client = wrappedClient;

      const ids = createdInvites.map((inv: any) => inv.id);
      const updated = await service.updateBatch(ids, { plusOneAllocations: 2 }, 'BatchAdmin');

      expect(updated).toHaveLength(20);
      expect(counts.byOperation['householdMember.update'] ?? 0).toBe(0);
      expect(counts.byOperation['invitationCode.update'] ?? 0).toBe(0);
      expect(counts.totalTxSqlCalls).toBeLessThanOrEqual(15);

      for (const rec of updated) {
        expect(rec.plusOneAllocations).toBe(2);
        expect(rec.members).toHaveLength(3);
      }

      const snapshots = await realPrisma.snapshotVersion.findMany({
        where: { entityType: 'InvitationCode' },
      });
      expect(snapshots).toHaveLength(20);
    });

    it('batches member, RSVP, and scheduled broadcast writes in mergeDuplicates without per-row loops', async () => {
      const table = await realPrisma.seatingTable.create({
        data: { name: 'Merge Table', capacity: 8 },
      });
      const subEvent1 = await realPrisma.subEvent.create({
        data: { title: 'Ceremony', isPrivate: false },
      });
      const subEvent2 = await realPrisma.subEvent.create({
        data: { title: 'Reception', isPrivate: false },
      });

      const primary = await realPrisma.invitationCode.create({
        data: {
          code: 'MERGEPRI',
          guestName: 'Alex Mercer',
          email: 'alex@example.com',
          plusOneAllocations: 1,
          plusOneFirstName: 'Jordan',
          plusOneLastName: 'Mercer',
          tableId: table.id,
          seatNumber: 1,
          plusOneSeatNumbers: [2],
        },
      });
      const sec1 = await realPrisma.invitationCode.create({
        data: {
          code: 'MERGESEC1',
          guestName: 'Alex Mercer',
          email: 'alex.alt@example.com',
          plusOneAllocations: 1,
          plusOneFirstName: 'Sam',
          plusOneLastName: 'Mercer',
          tableId: table.id,
          seatNumber: 1,
          plusOneSeatNumbers: [3],
        },
      });
      const sec2 = await realPrisma.invitationCode.create({
        data: {
          code: 'MERGESEC2',
          guestName: 'Taylor Mercer',
          email: 'taylor@example.com',
          plusOneAllocations: 0,
        },
      });

      const priM1 = await realPrisma.householdMember.create({
        data: {
          invitationCodeId: primary.id,
          fullName: 'Alex Mercer',
          firstName: 'Alex',
          lastName: 'Mercer',
          role: 'PRIMARY',
          email: 'alex@example.com',
          displayOrder: 0,
          seatNumber: 1,
        },
      });
      const priM2 = await realPrisma.householdMember.create({
        data: {
          invitationCodeId: primary.id,
          fullName: 'Jordan Mercer',
          firstName: 'Jordan',
          lastName: 'Mercer',
          role: 'PARTNER',
          displayOrder: 1,
          seatNumber: 2,
        },
      });
      const sec1M1 = await realPrisma.householdMember.create({
        data: {
          invitationCodeId: sec1.id,
          fullName: 'Alex Mercer',
          firstName: 'Alex',
          lastName: 'Mercer',
          role: 'PRIMARY',
          dietaryNotes: 'Gluten-Free',
          displayOrder: 0,
          seatNumber: 1,
        },
      });
      const sec1M2 = await realPrisma.householdMember.create({
        data: {
          invitationCodeId: sec1.id,
          fullName: 'Sam Mercer',
          firstName: 'Sam',
          lastName: 'Mercer',
          role: 'CHILD',
          displayOrder: 1,
          seatNumber: 3,
        },
      });
      // Leave sec2 without HouseholdMember rows to exercise batched legacy materialization!

      const priRsvp1 = await realPrisma.subEventRsvp.create({
        data: {
          subEventId: subEvent1.id,
          invitationCodeId: primary.id,
          status: 'attending',
          plusOneCount: 1,
        },
      });
      const sec1Rsvp1 = await realPrisma.subEventRsvp.create({
        data: {
          subEventId: subEvent1.id,
          invitationCodeId: sec1.id,
          status: 'attending',
          plusOneCount: 1,
        },
      });
      const sec1Rsvp2 = await realPrisma.subEventRsvp.create({
        data: {
          subEventId: subEvent2.id,
          invitationCodeId: sec1.id,
          status: 'attending',
          plusOneCount: 1,
        },
      });

      await realPrisma.subEventMemberRsvp.createMany({
        data: [
          {
            subEventRsvpId: priRsvp1.id,
            householdMemberId: priM1.id,
            status: 'attending',
            mealOptionId: 'salmon',
          },
          {
            subEventRsvpId: priRsvp1.id,
            householdMemberId: priM2.id,
            status: 'attending',
            mealOptionId: 'pasta',
          },
          {
            subEventRsvpId: sec1Rsvp1.id,
            householdMemberId: sec1M1.id,
            status: 'attending',
            dietaryNotes: 'No nuts',
          },
          {
            subEventRsvpId: sec1Rsvp1.id,
            householdMemberId: sec1M2.id,
            status: 'attending',
            mealOptionId: 'kids',
          },
          {
            subEventRsvpId: sec1Rsvp2.id,
            householdMemberId: sec1M2.id,
            status: 'attending',
            mealOptionId: 'kids',
          },
        ],
      });

      const bm1 = await realPrisma.broadcastMessage.create({
        data: {
          channel: 'EMAIL',
          subject: 'Reminder 1',
          body: 'See you soon!',
          status: 'SCHEDULED',
          targetFilters: { selectedIds: [sec1.id, sec2.id] },
        },
      });
      const bm2 = await realPrisma.broadcastMessage.create({
        data: {
          channel: 'EMAIL',
          subject: 'Reminder 2',
          body: 'Shuttle info',
          status: 'PENDING',
          targetFilters: { selectedIds: [primary.id, sec2.id] },
        },
      });

      const { wrappedClient, counts } = createTxSqlCounterProxy(budgetPrisma);
      service.repo.client = wrappedClient;

      const mergedResult = await service.mergeDuplicates(primary.id, [sec1.id, sec2.id], 'MergeAdmin');
      expect(mergedResult.success).toBe(true);
      expect(mergedResult.mergedCount).toBe(2);

      // No sequential per-row update loops
      expect(counts.byOperation['householdMember.update'] ?? 0).toBe(0);
      expect(counts.byOperation['householdMember.create'] ?? 0).toBe(0);
      expect(counts.byOperation['subEventMemberRsvp.update'] ?? 0).toBe(0);
      expect(counts.byOperation['subEventRsvp.update'] ?? 0).toBe(0);
      expect(counts.byOperation['broadcastMessage.update'] ?? 0).toBe(0);

      // Verify resulting DB state
      const reloadedPrimary = await realPrisma.invitationCode.findUniqueOrThrow({
        where: { id: primary.id },
        include: {
          members: { orderBy: { displayOrder: 'asc' } },
          subEventRsvps: {
            include: { memberRsvps: true },
            orderBy: { subEventId: 'asc' },
          },
        },
      });
      // Alex (paired), Jordan, Sam (transferred), Taylor (materialized & transferred)
      expect(reloadedPrimary.members.map((m: any) => m.fullName)).toEqual([
        'Alex Mercer',
        'Jordan Mercer',
        'Sam Mercer',
        'Taylor Mercer',
      ]);
      expect(reloadedPrimary.members[0].dietaryNotes).toBe('Gluten-Free');
      expect(reloadedPrimary.plusOneAllocations).toBe(3);
      expect(reloadedPrimary.subEventRsvps).toHaveLength(2);

      const updatedBroadcasts = await realPrisma.broadcastMessage.findMany({
        where: { id: { in: [bm1.id, bm2.id] } },
        orderBy: { subject: 'asc' },
      });
      expect((updatedBroadcasts[0].targetFilters as any).selectedIds).toEqual([primary.id]);
      expect((updatedBroadcasts[1].targetFilters as any).selectedIds).toEqual([primary.id]);
    });
  });
});
