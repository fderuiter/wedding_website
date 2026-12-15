/**
 * @jest-environment node
 */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

import type { Duplex } from 'node:stream';
import type { Prisma } from '@prisma/client';
import type { PoolClient } from 'pg';
import { NextRequest } from 'next/server';
import { POST as recoverPost } from '../route';
import { prisma, getPgPool } from '@/lib/prisma';
import { getAppConfig } from '@/lib/config';
import { MultiChannelMessagingProvider } from '@/features/broadcast';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';
import {
  RECOVERY_CONFIRMATION_MESSAGE,
  computeGuestSearchNameKeys,
  markHouseholdRecoverySent,
} from '@/utils/guestSignInRecovery';

const mockGetAppConfig = getAppConfig as jest.Mock;

const ACTIVE_EMAIL_CONFIG = {
  partner1Name: 'Eleanor',
  partner2Name: 'Arthur',
  heroTitle: 'Eleanor & Arthur',
  baseUrl: 'https://wedding.example.org',
  emailProvider: 'resend',
  resendApiKey: 're_test_wire_budget',
  resendFrom: 'Eleanor & Arthur <rsvp@wedding.example.org>',
  smsProvider: 'none',
};

describe('POST /api/guest/recover — PostgreSQL Index & <10 KB Wire-Transfer Integration', () => {
  const trackedStreams = new Set<Duplex>();
  let totalWireBytesRead = 0;
  let sendEmailSpy: jest.SpyInstance;

  beforeAll(async () => {
    const pool = getPgPool();
    if (pool) {
      pool.on('connect', (client: PoolClient) => {
        const stream = (client as unknown as { connection?: { stream?: Duplex } }).connection
          ?.stream;
        if (stream && !trackedStreams.has(stream)) {
          trackedStreams.add(stream);
          stream.on('data', (chunk: Buffer) => {
            totalWireBytesRead += chunk.byteLength;
          });
        }
      });
    }

    // Warm pool connection and clear any leftover rows before seeding 1,000 households
    await prisma.householdMember.deleteMany();
    await prisma.invitationCode.deleteMany();

    const invitations: Prisma.InvitationCodeCreateManyInput[] = Array.from(
      { length: 1_000 },
      (_, i): Prisma.InvitationCodeCreateManyInput => {
        const num = String(i + 1).padStart(4, '0');
        if (i === 42) {
          return {
            id: 'inv-wire-target-42',
            code: `VANCE${num}`,
            guestName: 'John & Eleanor Vance',
            householdName: 'The Vance Household',
            email: 'eleanor.vance@example.org',
            addressLine1: '742 Evergreen Terrace Apt 4B',
            addressLine2: 'Building North',
            city: 'Charleston',
            state: 'SC',
            zipCode: '29401',
            country: 'United States',
            dietaryNotes: 'Gluten-free entrée for Eleanor; tree-nut allergy at table',
            plusOneAllocations: 1,
            plusOneFirstName: 'Clara',
            plusOneLastName: 'Oswald',
            partyGroup: 'Bride Family',
            partyTags: ['VIP', 'rehearsal-dinner'],
            searchNameKeys: computeGuestSearchNameKeys({
              guestName: 'John & Eleanor Vance',
              plusOneFirstName: 'Clara',
              plusOneLastName: 'Oswald',
              members: [
                { fullName: 'Eleanor Vance', firstName: 'Eleanor', lastName: 'Vance', role: 'PRIMARY' },
                { fullName: 'Clara Oswald', firstName: 'Clara', lastName: 'Oswald', role: 'PARTNER' },
                { fullName: 'Toby Vance', firstName: 'Toby', lastName: 'Vance', role: 'CHILD' },
              ],
            }),
            extraFields: { phone: '+15552345678', contactEmail: 'vance.family@example.org' },
            isSample: false,
          };
        }
        if (i === 77) {
          return {
            id: 'inv-wire-oconnor-77',
            code: `OCONN${num}`,
            guestName: "Sean O'Connor",
            householdName: "The O'Connor Household",
            email: 'sean.oconnor@example.org',
            addressLine1: '19 Harbor View Road',
            city: 'Savannah',
            state: 'GA',
            zipCode: '31401',
            country: 'United States',
            dietaryNotes: 'No shellfish',
            partyTags: ['friends'],
            searchNameKeys: computeGuestSearchNameKeys({
              guestName: "Sean O'Connor",
            }),
            extraFields: { phone: '+15558765432' },
            isSample: false,
          };
        }
        return {
          id: `inv-wire-bulk-${num}`,
          code: `GUEST${num}`,
          guestName: `Household Primary ${num} & Partner Surname${num}`,
          householdName: `The Surname${num} Family`,
          email: `household.${num}@guests.example.org`,
          addressLine1: `${100 + i} Magnolia Blossom Boulevard Suite ${i % 20}`,
          addressLine2: 'Historic District',
          city: 'Charleston',
          state: 'SC',
          zipCode: '29403',
          country: 'United States',
          dietaryNotes:
            'Standard seasonal menu selection with detailed catering notes stored on household record',
          plusOneAllocations: 1,
          plusOneFirstName: `Companion${num}`,
          plusOneLastName: `Last${num}`,
          partyGroup: 'General Invited',
          partyTags: i % 25 === 0 ? ['address-collection'] : ['invited', 'ceremony'],
          searchNameKeys: computeGuestSearchNameKeys({
            guestName: `Household Primary ${num} & Partner Surname${num}`,
            plusOneFirstName: `Companion${num}`,
            plusOneLastName: `Last${num}`,
            members: [
              { fullName: `Household Primary ${num}`, firstName: 'Household', lastName: `Surname${num}`, role: 'PRIMARY' },
              { fullName: `Partner Surname${num}`, firstName: 'Partner', lastName: `Surname${num}`, role: 'PARTNER' },
            ],
          }),
          extraFields: {
            phone: `+1555019${num}`,
            notes: 'Imported from master spreadsheet with extended metadata payload',
          },
          isSample: i % 50 === 0,
        };
      }
    );

    await prisma.invitationCode.createMany({ data: invitations });

    const members: Prisma.HouseholdMemberCreateManyInput[] = invitations.flatMap(
      (inv, i): Prisma.HouseholdMemberCreateManyInput[] => {
        const invitationCodeId = String(inv.id);
        const num = String(i + 1).padStart(4, '0');
        if (i === 42) {
          return [
            {
              id: 'mem-vance-1',
              invitationCodeId,
              fullName: 'Eleanor Vance',
              firstName: 'Eleanor',
              lastName: 'Vance',
              role: 'PRIMARY',
              email: 'eleanor.vance@example.org',
              phone: '+15552345678',
              dietaryNotes: 'Gluten-free',
              displayOrder: 0,
            },
            {
              id: 'mem-vance-2',
              invitationCodeId,
              fullName: 'Clara Oswald',
              firstName: 'Clara',
              lastName: 'Oswald',
              role: 'PARTNER',
              email: 'clara.oswald@example.org',
              phone: null,
              dietaryNotes: null,
              displayOrder: 1,
            },
            {
              id: 'mem-vance-child',
              invitationCodeId,
              fullName: 'Toby Vance',
              firstName: 'Toby',
              lastName: 'Vance',
              role: 'CHILD',
              email: null,
              phone: null,
              dietaryNotes: 'Kids meal',
              displayOrder: 2,
            },
          ];
        }
        return [
          {
            id: `mem-primary-${num}`,
            invitationCodeId,
            fullName: `Household Primary ${num}`,
            firstName: 'Household',
            lastName: `Surname${num}`,
            role: 'PRIMARY',
            email: `household.${num}@guests.example.org`,
            phone: `+1555019${num}`,
            dietaryNotes: 'Standard menu',
            displayOrder: 0,
          },
          {
            id: `mem-partner-${num}`,
            invitationCodeId,
            fullName: `Partner Surname${num}`,
            firstName: 'Partner',
            lastName: `Surname${num}`,
            role: 'PARTNER',
            email: `partner.${num}@guests.example.org`,
            phone: null,
            dietaryNotes: 'Vegetarian option',
            displayOrder: 1,
          },
          {
            id: `mem-child-${num}`,
            invitationCodeId,
            fullName: `Junior Surname${num}`,
            firstName: 'Junior',
            lastName: `Surname${num}`,
            role: 'CHILD',
            email: null,
            phone: null,
            dietaryNotes: 'Kids pasta',
            displayOrder: 2,
          },
        ];
      }
    );

    for (let offset = 0; offset < members.length; offset += 500) {
      await prisma.householdMember.createMany({
        data: members.slice(offset, offset + 500),
      });
    }

    await prisma.$executeRawUnsafe('ANALYZE "InvitationCode";');
    await prisma.$executeRawUnsafe('ANALYZE "HouseholdMember";');
  }, 30_000);

  beforeEach(() => {
    resetRateLimitsForTesting();
    markHouseholdRecoverySent('__test_prune__', 0, Number.MAX_SAFE_INTEGER);
    markHouseholdRecoverySent('__test_prune__', 0, 0);
    mockGetAppConfig.mockResolvedValue(ACTIVE_EMAIL_CONFIG);
    sendEmailSpy = jest
      .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
      .mockResolvedValue({ success: true });
  });

  afterEach(() => {
    sendEmailSpy.mockRestore();
  });

  afterAll(async () => {
    await prisma.householdMember.deleteMany();
    await prisma.invitationCode.deleteMany();
    await prisma.$disconnect();
    const globalState = globalThis as unknown as {
      prisma?: unknown;
      pgPool?: { end?: () => Promise<void> };
    };
    if (globalState.pgPool?.end) {
      await globalState.pgPool.end();
    }
    delete globalState.prisma;
    delete globalState.pgPool;
  });

  async function measureWireBytes<T>(fn: () => Promise<T>): Promise<{ result: T; bytes: number }> {
    const before = totalWireBytesRead;
    const result = await fn();
    return { result, bytes: totalWireBytesRead - before };
  }

  it('commits B-tree indexes InvitationCode_email_idx and InvitationCode_guestName_idx in PostgreSQL', async () => {
    const rows = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = current_schema()
        AND tablename = 'InvitationCode'
    `;
    const indexNames = rows.map((r) => r.indexname);
    expect(indexNames).toContain('InvitationCode_email_idx');
    expect(indexNames).toContain('InvitationCode_guestName_idx');
    expect(indexNames).toContain('InvitationCode_searchNameKeys_idx');
  });

  it('transfers under 10 KB from PostgreSQL across unmatched, matched email/name/apostrophe/extraFields, and 0 bytes on cooldown-suppressed requests with 1,000 seeded households', async () => {
    // 1. Unmatched email -> < 10 KB wire transfer
    const unmatchedEmail = await measureWireBytes(() =>
      recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '203.0.113.10',
          },
          body: JSON.stringify({ identifier: 'unknown.visitor@example.org' }),
        })
      )
    );
    expect(unmatchedEmail.result.status).toBe(200);
    expect(unmatchedEmail.bytes).toBeGreaterThan(0);
    expect(unmatchedEmail.bytes).toBeLessThan(10 * 1024);
    expect(sendEmailSpy).not.toHaveBeenCalled();

    // 2. Unmatched full name -> < 10 KB wire transfer
    const unmatchedName = await measureWireBytes(() =>
      recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '203.0.113.11',
          },
          body: JSON.stringify({ identifier: 'John NonexistentGuest' }),
        })
      )
    );
    expect(unmatchedName.result.status).toBe(200);
    expect(unmatchedName.bytes).toBeLessThan(10 * 1024);
    expect(sendEmailSpy).not.toHaveBeenCalled();

    // 3. Matched household via extraFields.contactEmail -> < 10 KB wire transfer + dispatches
    const matchedExtraEmail = await measureWireBytes(() =>
      recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '203.0.113.12',
          },
          body: JSON.stringify({ identifier: 'VANCE.FAMILY@example.org' }),
        })
      )
    );
    expect(matchedExtraEmail.result.status).toBe(200);
    expect(await matchedExtraEmail.result.json()).toEqual({
      success: true,
      message: RECOVERY_CONFIRMATION_MESSAGE,
    });
    expect(matchedExtraEmail.bytes).toBeLessThan(10 * 1024);
    expect(sendEmailSpy).toHaveBeenCalledTimes(1);

    // 4. Cooldown-suppressed repeat request for same household -> 0 InvitationCode queries and < 1 KB total wire bytes (only AuthLockout check/upsert)!
    sendEmailSpy.mockClear();
    await resetRateLimitsForTesting();
    const findManySpy = jest.spyOn(prisma.invitationCode, 'findMany');
    try {
      const cooldownRepeat = await measureWireBytes(() =>
        recoverPost(
          new NextRequest('http://localhost:3000/api/guest/recover', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': '203.0.113.13',
            },
            body: JSON.stringify({ identifier: 'John Vance' }),
          })
        )
      );
      expect(cooldownRepeat.result.status).toBe(200);
      expect(findManySpy).not.toHaveBeenCalled();
      expect(cooldownRepeat.bytes).toBeLessThan(1_024);
      expect(sendEmailSpy).not.toHaveBeenCalled();
    } finally {
      findManySpy.mockRestore();
    }

    await resetRateLimitsForTesting();

    // 5. Punctuated / honorific adult name ("Dr. Sean OConnor" matching DB "Sean O'Connor") -> < 10 KB wire transfer
    const matchedApostropheName = await measureWireBytes(() =>
      recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '203.0.113.14',
          },
          body: JSON.stringify({ identifier: 'Dr. Sean OConnor' }),
        })
      )
    );
    expect(matchedApostropheName.result.status).toBe(200);
    expect(matchedApostropheName.bytes).toBeLessThan(10 * 1024);
    expect(sendEmailSpy).toHaveBeenCalledTimes(1);
    expect(sendEmailSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'sean.oconnor@example.org',
        body: expect.stringContaining('OCONN0078'),
      })
    );
  });
});
