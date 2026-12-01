/** @jest-environment node */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { GET } from '../invitation-codes/catalog/route';
import { isAdminRequest } from '@/core/auth/auth.server';
import { resolveAddressCollectionMatches } from '@/utils/invitationValidation';

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

const mockIsAdminRequest = isAdminRequest as jest.MockedFunction<typeof isAdminRequest>;

describe('GET /api/admin/invitation-codes/catalog', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockIsAdminRequest.mockResolvedValue(true);
    await prisma.$transaction([
      prisma.subEventMemberRsvp.deleteMany(),
      prisma.subEventRsvp.deleteMany(),
      prisma.subEventAccess.deleteMany(),
      prisma.householdMember.deleteMany(),
      prisma.invitationCode.deleteMany(),
      prisma.seatingTable.deleteMany(),
      prisma.subEvent.deleteMany(),
    ]);
  });

  afterAll(async () => {
    await prisma.$transaction([
      prisma.subEventMemberRsvp.deleteMany(),
      prisma.subEventRsvp.deleteMany(),
      prisma.subEventAccess.deleteMany(),
      prisma.householdMember.deleteMany(),
      prisma.invitationCode.deleteMany(),
      prisma.seatingTable.deleteMany(),
      prisma.subEvent.deleteMany(),
    ]);
    await prisma.$disconnect();
  });

  it('returns 401 when request is unauthorized', async () => {
    mockIsAdminRequest.mockResolvedValue(false);
    const req = new NextRequest('http://localhost/api/admin/invitation-codes/catalog?limit=1000');
    const res = await GET(req);
    expect(res.status).toBe(401);
  });

  it('returns 400 when limit exceeds INVITATION_MAX_CATALOG_LIMIT (1000)', async () => {
    const req = new NextRequest('http://localhost/api/admin/invitation-codes/catalog?limit=1001');
    const res = await GET(req);
    expect(res.status).toBe(400);
  });

  it('returns all 250 imported invitations with subEventRsvps and pagination headers without 50-row truncation', async () => {
    const ceremony = await prisma.subEvent.create({
      data: {
        title: 'Main Ceremony',
        isPrivate: false,
      },
    });

    await prisma.invitationCode.createMany({
      data: Array.from({ length: 250 }, (_, idx) => {
        const num = String(idx + 1).padStart(3, '0');
        return {
          id: `inv-cat-${num}`,
          code: `CAT${num}`,
          guestName: idx === 249 ? 'Zelda Zorro' : `Guest ${num}`,
          email: `guest${num}@example.com`,
          householdName: `Household ${num}`,
          used: idx % 2 === 0,
        };
      }),
    });

    await prisma.subEventRsvp.create({
      data: {
        subEventId: ceremony.id,
        invitationCodeId: 'inv-cat-250',
        status: 'attending',
        plusOneCount: 2,
        dietaryNotes: 'Nut allergy',
      },
    });

    const req = new NextRequest('http://localhost/api/admin/invitation-codes/catalog?limit=1000');
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Total-Count')).toBe('250');
    expect(res.headers.get('X-Limit')).toBe('1000');
    expect(res.headers.get('X-Page')).toBe('1');
    expect(res.headers.get('X-Total-Pages')).toBe('1');

    const payload = await res.json();
    expect(payload.success).toBe(true);
    const body = payload.data;
    expect(body.total).toBe(250);
    expect(body.items).toHaveLength(250);

    const zelda = body.items.find((item: { id: string }) => item.id === 'inv-cat-250');
    expect(zelda).toBeDefined();
    expect(zelda.guestName).toBe('Zelda Zorro');
    expect(zelda.subEventRsvps).toEqual([
      expect.objectContaining({
        subEventId: ceremony.id,
        status: 'attending',
        plusOneCount: 2,
        dietaryNotes: 'Nut allergy',
      }),
    ]);

    // Search filter across catalog
    const searchReq = new NextRequest(
      'http://localhost/api/admin/invitation-codes/catalog?limit=1000&search=Zelda'
    );
    const searchRes = await GET(searchReq);
    const searchPayload = await searchRes.json();
    expect(searchPayload.success).toBe(true);
    const searchBody = searchPayload.data;
    expect(searchBody.total).toBe(1);
    expect(searchBody.items).toHaveLength(1);
    expect(searchBody.items[0].guestName).toBe('Zelda Zorro');
  });

  it('returns 400 when view, seatingFilter, or orderBy query parameters are invalid', async () => {
    for (const badQuery of [
      'view=invalid',
      'view=',
      'seatingFilter=invalid',
      'seatingFilter=',
      'orderBy=unsupportedField',
      'orderDir=sideways',
    ]) {
      const req = new NextRequest(
        `http://localhost/api/admin/invitation-codes/catalog?${badQuery}`
      );
      const res = await GET(req);
      expect(res.status).toBe(400);
    }
  });

  it('runs narrow projections for view=codes, address, roster, and seating while preserving full view', async () => {
    const reception = await prisma.subEvent.create({
      data: {
        title: 'Reception Dinner',
        isPrivate: false,
      },
    });

    await prisma.invitationCode.create({
      data: {
        id: 'inv-proj-1',
        code: 'PROJ001',
        guestName: 'Elena Gilbert',
        email: 'elena@example.com',
        householdName: 'Gilbert Household',
        partyGroup: 'Mystic Friends',
        partyTags: ['VIP'],
        dietaryNotes: 'Vegetarian',
        addressLine1: '2104 Maple St',
        city: 'Mystic Falls',
        state: 'VA',
        zipCode: '22901',
        country: 'USA',
        used: true,
        isSample: false,
        extraFields: {
          attendanceStatus: 'attending',
          mealSelections: { [reception.id]: ['Wild Mushroom Risotto'] },
        },
        members: {
          create: [
            {
              id: 'mem-elena',
              fullName: 'Elena Gilbert',
              firstName: 'Elena',
              lastName: 'Gilbert',
              role: 'PRIMARY',
              email: 'elena@example.com',
              dietaryNotes: 'Vegetarian',
              displayOrder: 0,
            },
          ],
        },
      },
    });

    // Legacy row where subEventRsvp exists in DB without extraFields.eventRsvps yet
    await prisma.subEventRsvp.create({
      data: {
        subEventId: reception.id,
        invitationCodeId: 'inv-proj-1',
        status: 'attending',
        plusOneCount: 1,
        mealSelections: ['Wild Mushroom Risotto'],
        dietaryNotes: 'Vegetarian',
        customAnswers: { song: 'At Last' },
        memberRsvps: {
          create: [
            {
              householdMemberId: 'mem-elena',
              status: 'attending',
              mealOptionId: 'meal-risotto',
              dietaryNotes: 'Vegetarian',
            },
          ],
        },
      },
    });

    await prisma.invitationCode.create({
      data: {
        id: 'inv-addr-sub',
        code: 'ADDR999',
        guestName: 'Elena Gilbert',
        email: 'elena@example.com',
        addressLine1: '2104 Maple Street',
        city: 'Mystic Falls',
        state: 'VA',
        zipCode: '22901',
        partyTags: ['address-collection'],
        used: false,
      },
    });

    // 1. view=codes
    const codesRes = await GET(
      new NextRequest('http://localhost/api/admin/invitation-codes/catalog?view=codes')
    );
    expect(codesRes.status).toBe(200);
    const codesItems = (await codesRes.json()).data.items;
    expect(Object.keys(codesItems[0]).sort()).toEqual(['code', 'id', 'isSample', 'partyTags']);

    // 2. view=address + resolveAddressCollectionMatches parity against view=full
    const addrRes = await GET(
      new NextRequest('http://localhost/api/admin/invitation-codes/catalog?view=address')
    );
    const fullRes = await GET(
      new NextRequest('http://localhost/api/admin/invitation-codes/catalog')
    );
    const addrItems = (await addrRes.json()).data.items;
    const fullItems = (await fullRes.json()).data.items;

    expect(addrItems[0]).not.toHaveProperty('members');
    expect(addrItems[0]).not.toHaveProperty('subEventRsvps');
    expect(addrItems[0]).not.toHaveProperty('extraFields');
    const addrMatches = resolveAddressCollectionMatches(addrItems);
    const fullMatches = resolveAddressCollectionMatches(fullItems);
    const summarizeMatches = (res: typeof addrMatches) =>
      res.matched.map((m) => ({
        submissionId: m.submission.id,
        matchedHouseholdId: m.matchedHousehold.id,
        matchedBy: m.matchedBy,
      }));
    expect(summarizeMatches(addrMatches)).toEqual(summarizeMatches(fullMatches));
    expect(
      addrMatches.matched.find((m) => m.submission.id === 'inv-addr-sub')?.matchedHousehold.id
    ).toBe('inv-proj-1');

    // 3. view=roster omits subEventRsvps while preserving members and backfilling extraFields.eventRsvps
    const rosterRes = await GET(
      new NextRequest('http://localhost/api/admin/invitation-codes/catalog?view=roster')
    );
    const rosterItems = (await rosterRes.json()).data.items;
    const elenaRoster = rosterItems.find((i: { id: string }) => i.id === 'inv-proj-1');
    expect(elenaRoster).not.toHaveProperty('subEventRsvps');
    expect(elenaRoster.members).toHaveLength(1);
    expect(elenaRoster.extraFields.eventRsvps).toEqual([
      expect.objectContaining({
        subEventId: reception.id,
        subEventTitle: 'Reception Dinner',
        status: 'attending',
        plusOneCount: 1,
      }),
    ]);

    // 4. view=seating includes narrow members and subEventRsvps + memberRsvps without postal addresses
    const seatingRes = await GET(
      new NextRequest('http://localhost/api/admin/invitation-codes/catalog?view=seating')
    );
    const seatingItems = (await seatingRes.json()).data.items;
    const elenaSeating = seatingItems.find((i: { id: string }) => i.id === 'inv-proj-1');
    expect(elenaSeating).not.toHaveProperty('addressLine1');
    expect(elenaSeating).not.toHaveProperty('email');
    expect(elenaSeating.members[0]).not.toHaveProperty('email');
    expect(elenaSeating.subEventRsvps[0]).not.toHaveProperty('customAnswers');
    expect(elenaSeating.subEventRsvps[0].memberRsvps).toHaveLength(1);
  });

  it('filters seatingFilter=unassigned to unseated eligible households and reports hiddenSampleCount', async () => {
    const table = await prisma.seatingTable.create({
      data: { id: 'tbl-cat-1', name: 'Table 1', shape: 'round', capacity: 8 },
    });
    const dinner = await prisma.subEvent.create({
      data: { title: 'Dinner', isPrivate: false },
    });

    // 1. Seated household -> excluded
    await prisma.invitationCode.create({
      data: {
        id: 'inv-seated',
        code: 'SEATED1',
        guestName: 'Seated Guest',
        tableId: table.id,
        seatNumber: 1,
        used: true,
      },
    });
    // 2. Sample unseated + sample seated -> excluded, counted in hiddenSampleCount (= 2)
    await prisma.invitationCode.createMany({
      data: [
        {
          id: 'inv-sample-unseated',
          code: 'SAMP1',
          guestName: 'Sample Unseated',
          isSample: true,
          used: true,
        },
        {
          id: 'inv-sample-seated',
          code: 'SAMP2',
          guestName: 'Sample Seated',
          isSample: true,
          tableId: table.id,
          seatNumber: 2,
          used: true,
        },
      ],
    });
    // 3. Address-collection submission -> excluded
    await prisma.invitationCode.create({
      data: {
        id: 'inv-addr-only',
        code: 'ADDR1',
        guestName: 'Address Only',
        partyTags: ['address-collection'],
        used: false,
      },
    });
    // 4. Overall declined -> excluded
    await prisma.invitationCode.create({
      data: {
        id: 'inv-declined',
        code: 'DECL1',
        guestName: 'Declined Guest',
        used: true,
        extraFields: { attendanceStatus: 'declined' },
      },
    });
    // 5. Relational household where ALL decided members declined -> excluded
    await prisma.invitationCode.create({
      data: {
        id: 'inv-all-members-declined',
        code: 'ALLDEC1',
        guestName: 'Both Declined',
        used: false,
        members: {
          create: [{ id: 'm-dec-1', fullName: 'Both Declined', role: 'PRIMARY', displayOrder: 0 }],
        },
      },
    });
    await prisma.subEventRsvp.create({
      data: {
        subEventId: dinner.id,
        invitationCodeId: 'inv-all-members-declined',
        status: 'declined',
        memberRsvps: {
          create: [{ householdMemberId: 'm-dec-1', status: 'declined' }],
        },
      },
    });

    // 6. Eligible unseated attending + pending -> included
    await prisma.invitationCode.createMany({
      data: [
        {
          id: 'inv-unseated-att',
          code: 'ATT01',
          guestName: 'Attending Unseated',
          used: true,
          extraFields: { attendanceStatus: 'attending' },
        },
        {
          id: 'inv-unseated-pend',
          code: 'PEND01',
          guestName: 'Pending Unseated',
          used: false,
        },
      ],
    });

    // 7. Solo-partner attending relational household where primary declined overall -> INCLUDED!
    await prisma.invitationCode.create({
      data: {
        id: 'inv-solo-partner',
        code: 'SOLO01',
        guestName: 'Primary Declined',
        used: true,
        extraFields: { attendanceStatus: 'declined' },
        members: {
          create: [
            { id: 'm-prim', fullName: 'Primary Declined', role: 'PRIMARY', displayOrder: 0 },
            { id: 'm-part', fullName: 'Partner Attending', role: 'PARTNER', displayOrder: 1 },
          ],
        },
      },
    });
    await prisma.subEventRsvp.create({
      data: {
        subEventId: dinner.id,
        invitationCodeId: 'inv-solo-partner',
        status: 'attending',
        memberRsvps: {
          create: [
            { householdMemberId: 'm-prim', status: 'declined' },
            { householdMemberId: 'm-part', status: 'attending' },
          ],
        },
      },
    });

    const res = await GET(
      new NextRequest(
        'http://localhost/api/admin/invitation-codes/catalog?view=seating&seatingFilter=unassigned&orderBy=code&orderDir=asc'
      )
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Hidden-Sample-Count')).toBe('2');

    const body = (await res.json()).data;
    expect(body.hiddenSampleCount).toBe(2);
    expect(body.total).toBe(3);
    expect(body.items.map((item: { id: string }) => item.id)).toEqual([
      'inv-unseated-att',
      'inv-unseated-pend',
      'inv-solo-partner',
    ]);
  });
});
