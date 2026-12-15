/**
 * @jest-environment node
 */

jest.unmock('@prisma/client');
jest.unmock('@prisma/adapter-pg');
jest.unmock('pg');
jest.unmock('@/lib/prisma');

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({
    weddingDate: new Date('2026-10-25'),
    venueName: 'Grand Hall',
    baseUrl: 'https://wedding.example.org',
    emailProvider: 'none',
    smsProvider: 'none',
    broadcastBatchSize: 50,
    broadcastBatchDelayMs: 0,
  }),
}));

import { Prisma } from '@prisma/client';
import { prisma, getPgPool } from '@/lib/prisma';
import { BroadcastService } from '../service';
import { summarizeBroadcastAudience } from '../audience';
import type { BroadcastChannel, BroadcastTargetFilters } from '../types';

describe('BroadcastService PostgreSQL Audience Aggregates (Integration)', () => {
  let privateSubEventId: string;
  let publicSubEventId: string;
  let seededInvitations: Array<Record<string, unknown>> = [];

  const cleanDatabase = async () => {
    await prisma.broadcastRecipient.deleteMany({});
    await prisma.broadcastMessage.deleteMany({});
    await prisma.subEventMemberRsvp.deleteMany({});
    await prisma.subEventRsvp.deleteMany({});
    await prisma.subEventAccess.deleteMany({});
    await prisma.householdMember.deleteMany({});
    await prisma.contributor.deleteMany({});
    await prisma.invitationCode.deleteMany({});
    await prisma.subEvent.deleteMany({});
  };

  beforeAll(async () => {
    await cleanDatabase();

    const privateSubEvent = await prisma.subEvent.create({
      data: {
        title: 'Rehearsal Dinner',
        isPrivate: true,
      },
    });
    privateSubEventId = privateSubEvent.id;

    const publicSubEvent = await prisma.subEvent.create({
      data: {
        title: 'Welcome Brunch',
        isPrivate: false,
      },
    });
    publicSubEventId = publicSubEvent.id;

    const fixtureSpecs = [
      {
        id: 'inv-attending-full',
        code: 'ATTEND01',
        guestName: 'Alice Rivera',
        email: 'alice@example.com',
        addressLine1: '100 Main St',
        addressLine2: 'Apt 4B',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        country: 'USA',
        dietaryNotes: 'Gluten-free and vegan',
        plusOneFirstName: 'Carlos',
        plusOneLastName: 'Mendez',
        householdName: 'Rivera Household',
        partyGroup: 'Bride Side',
        partyTags: ['VIP', 'Family'],
        extraFields: {
          attendanceStatus: 'attending',
          phone: '+15551000001',
          dietaryTags: ['GF'],
        },
        used: true,
        isSample: false,
        members: [
          {
            fullName: 'Alice Rivera',
            firstName: 'Alice',
            lastName: 'Rivera',
            role: 'PRIMARY',
            email: 'alice@example.com',
            phone: '+15551000001',
            displayOrder: 0,
          },
          {
            fullName: 'Sofia Rivera',
            firstName: 'Sofia',
            lastName: 'Rivera',
            role: 'CHILD',
            email: 'child-only@example.com',
            phone: '+15559999999',
            dietaryNotes: 'Dairy allergy',
            displayOrder: 1,
          },
        ],
      },
      {
        id: 'inv-secondary-adult-contact',
        code: 'SECOND02',
        guestName: 'Elena Brooks',
        email: '   ',
        addressLine1: '200 Oak Ave',
        city: 'Austin',
        state: 'TX',
        zipCode: '   ',
        dietaryNotes: 'Vegetarian',
        householdName: 'Brooks Family',
        partyGroup: 'Groom Side',
        partyTags: ['Friends'],
        extraFields: {
          attendanceStatus: null,
          rsvpStatus: 'YES',
          phone: '   ',
        },
        used: false,
        isSample: false,
        members: [
          {
            fullName: 'Elena Brooks',
            firstName: 'Elena',
            lastName: 'Brooks',
            role: 'PRIMARY',
            email: '',
            phone: '',
            displayOrder: 0,
          },
          {
            fullName: 'Marcus Brooks',
            firstName: 'Marcus',
            lastName: 'Brooks',
            role: 'PARTNER',
            email: 'marcus.partner@example.com',
            phone: '+15552000002',
            dietaryNotes: 'Severe peanut allergy',
            displayOrder: 1,
          },
        ],
      },
      {
        id: 'inv-child-only-contact',
        code: 'CHILD03',
        guestName: 'Nora Kim',
        email: null,
        addressLine1: '300 Pine Rd',
        city: 'Denver',
        state: 'CO',
        zipCode: '80202',
        dietaryNotes: null,
        householdName: 'Kim Family 100%_Match',
        partyGroup: 'Bride Side',
        partyTags: ['Family'],
        extraFields: {
          rsvp: 'no',
          mealSelections: [
            {
              dietaryTags: ['kids'],
              selections: [{ dietaryTags: ['halal'] }],
            },
          ],
        },
        used: true,
        isSample: false,
        members: [
          {
            fullName: 'Leo Kim',
            firstName: 'Leo',
            lastName: 'Kim',
            role: 'CHILD',
            email: 'leo.child@example.com',
            phone: '+15553000003',
            displayOrder: 0,
          },
        ],
      },
      {
        id: 'inv-declined-bool',
        code: 'DECL04',
        guestName: 'David Chen',
        email: 'david@example.com',
        addressLine1: null,
        city: 'Seattle',
        state: 'WA',
        zipCode: '98101',
        dietaryNotes: 'Kosher only',
        householdName: 'Chen Household',
        partyGroup: 'Groom Side',
        partyTags: ['VIP'],
        extraFields: {
          attending: false,
          mobile: "'+15554000004",
        },
        used: true,
        isSample: false,
        members: [],
      },
      {
        id: 'inv-pending-explicit',
        code: 'PEND05',
        guestName: 'Grace Patel',
        email: null,
        addressLine1: '500 Cedar Ln',
        city: 'Chicago',
        state: 'IL',
        zipCode: '60601',
        dietaryNotes: 'Kids meal please',
        householdName: 'Patel Family',
        partyGroup: 'Friends',
        partyTags: ['Work'],
        extraFields: {
          status: 'pending',
          phoneNumber: 15555000005,
        },
        used: true,
        isSample: false,
        members: [],
      },
      {
        id: 'inv-pending-fallback',
        code: 'PEND06',
        guestName: 'Henry Morales',
        email: 'henry@example.com',
        addressLine1: '600 Birch Blvd',
        city: 'Miami',
        state: 'FL',
        zipCode: '33101',
        dietaryNotes: null,
        householdName: 'Morales Household',
        partyGroup: 'Friends',
        partyTags: [],
        extraFields: {
          attendanceStatus: 'maybe-later',
          'Phone Number': '+15556000006',
        },
        used: false,
        isSample: false,
        members: [],
      },
      {
        id: 'inv-attending-used-fallback',
        code: 'USED07',
        guestName: 'Isabella Rossi',
        email: null,
        addressLine1: '700 Maple Dr',
        city: 'Boston',
        state: 'MA',
        zipCode: '02108',
        dietaryNotes: 'Vegetarian and vegan',
        householdName: 'Rossi Household',
        partyGroup: 'Bride Side',
        partyTags: ['VIP'],
        extraFields: Prisma.DbNull,
        used: true,
        isSample: false,
        members: [],
      },
      {
        id: 'inv-address-collection',
        code: 'ADDR08',
        guestName: 'Public Respondent',
        email: 'public@example.com',
        addressLine1: '800 Elm St',
        city: 'Portland',
        state: 'OR',
        zipCode: '97201',
        dietaryNotes: 'Nut-free',
        householdName: 'Public Household',
        partyGroup: 'Public',
        partyTags: ['address-collection', 'VIP'],
        extraFields: {
          attendanceStatus: 'pending',
          phone: '+15558000008',
        },
        used: false,
        isSample: false,
        members: [],
      },
      {
        id: 'inv-sample-guest',
        code: 'SAMPLE09',
        guestName: 'Sample Guest',
        email: 'sample@example.com',
        addressLine1: '900 Demo Way',
        city: 'Demo',
        state: 'CA',
        zipCode: '90001',
        dietaryNotes: 'Vegan',
        householdName: 'Sample Household',
        partyGroup: 'Bride Side',
        partyTags: ['VIP'],
        extraFields: {
          attendanceStatus: 'attending',
          phone: '+15559000009',
        },
        used: true,
        isSample: true,
        members: [],
      },
    ];

    for (const spec of fixtureSpecs) {
      const { members, ...invData } = spec;
      await prisma.invitationCode.create({
        data: {
          ...invData,
          members: members.length > 0 ? { create: members } : undefined,
        },
      });
    }

    // Sub-event accesses (private event: Alice, Elena, Nora)
    await prisma.subEventAccess.createMany({
      data: [
        { subEventId: privateSubEventId, invitationCodeId: 'inv-attending-full' },
        { subEventId: privateSubEventId, invitationCodeId: 'inv-secondary-adult-contact' },
        { subEventId: privateSubEventId, invitationCodeId: 'inv-child-only-contact' },
      ],
    });

    // Sub-event RSVPs
    await prisma.subEventRsvp.createMany({
      data: [
        {
          subEventId: privateSubEventId,
          invitationCodeId: 'inv-attending-full',
          status: 'attending',
        },
        {
          subEventId: privateSubEventId,
          invitationCodeId: 'inv-secondary-adult-contact',
          status: 'pending',
        },
        {
          subEventId: publicSubEventId,
          invitationCodeId: 'inv-attending-full',
          status: 'attending',
        },
        {
          subEventId: publicSubEventId,
          invitationCodeId: 'inv-declined-bool',
          status: 'declined',
        },
      ],
    });

    seededInvitations = await prisma.invitationCode.findMany({
      include: {
        members: { orderBy: { displayOrder: 'asc' } },
        subEventAccesses: true,
        subEventRsvps: true,
      },
    });
  });

  afterAll(async () => {
    await cleanDatabase();
    await prisma.$disconnect();
    const pool = getPgPool();
    if (pool) {
      await pool.end();
    }
  });

  it('matches summarizeBroadcastAudience exactly across EMAIL and SMS for all filter combinations', async () => {
    const liveRecords = seededInvitations.filter((r) => r.isSample !== true);

    const filterCases: Array<{
      label: string;
      filters?: BroadcastTargetFilters;
      isPublicSubEvent?: boolean;
    }> = [
      { label: 'unfiltered (undefined)', filters: undefined },
      { label: 'empty filters', filters: {} },
      { label: 'attendance: attending', filters: { attendanceStatus: 'attending' } },
      { label: 'attendance: declined', filters: { attendanceStatus: 'declined' } },
      { label: 'attendance: pending', filters: { attendanceStatus: 'pending' } },
      { label: 'attendance: all', filters: { attendanceStatus: 'all' } },
      { label: 'addressStatus: complete', filters: { addressStatus: 'complete' } },
      { label: 'addressStatus: missing', filters: { addressStatus: 'missing' } },
      { label: 'addressFilter alias: complete', filters: { addressFilter: 'complete' } },
      { label: 'dietaryCategory: gluten-free', filters: { dietaryCategory: 'gluten-free' } },
      { label: 'dietaryCategory: vegetarian (excludes vegan)', filters: { dietaryCategory: 'vegetarian' } },
      { label: 'dietaryCategory: vegan', filters: { dietaryCategory: 'vegan' } },
      { label: 'dietaryCategory: dairy-free (via child member)', filters: { dietaryCategory: 'dairy-free' } },
      { label: 'dietaryCategory: nut-free (via partner member)', filters: { dietaryCategory: 'nut-free' } },
      { label: 'dietaryCategory: kids (notes + structured tag)', filters: { dietaryCategory: 'kids' } },
      { label: 'dietaryCategory: other (kosher + halal tag + kids note)', filters: { dietaryCategory: 'other' } },
      { label: 'dietaryCategory: has_restriction', filters: { dietaryCategory: 'has_restriction' } },
      { label: 'dietaryCategory: custom tag halal', filters: { dietaryCategory: 'halal' } },
      { label: 'dietaryFilter alias: vegan', filters: { dietaryFilter: 'vegan' } },
      { label: 'searchQuery: primary guest name', filters: { searchQuery: 'alice' } },
      { label: 'searchQuery: plus-one name', filters: { searchQuery: 'mendez' } },
      { label: 'searchQuery: concatenated address', filters: { searchQuery: 'austin tx 78701' } },
      { label: 'searchQuery: partyTag', filters: { searchQuery: 'work' } },
      { label: 'searchQuery: adult member email', filters: { searchQuery: 'marcus.partner@example.com' } },
      { label: 'searchQuery: adult member phone', filters: { searchQuery: '2000002' } },
      { label: 'searchQuery: excludes CHILD member email', filters: { searchQuery: 'leo.child@example.com' } },
      { label: 'searchQuery: excludes CHILD member name', filters: { searchQuery: 'sofia rivera' } },
      { label: 'searchQuery: literal SQL wildcard chars %_', filters: { searchQuery: '100%_match' } },
      { label: 'partyGroup: Bride Side', filters: { partyGroup: 'Bride Side' } },
      { label: 'partyTags: VIP (excludes address-collection)', filters: { partyTags: ['VIP'] } },
      { label: 'partyTags: address-collection explicit', filters: { partyTags: ['address-collection'] } },
      { label: 'householdName: substring', filters: { householdName: 'brooks' } },
      { label: 'status: redeemed', filters: { status: 'redeemed' } },
      { label: 'status: unused', filters: { status: 'unused' } },
      {
        label: 'private sub-event: all',
        filters: { subEventId: privateSubEventId, subEventRsvpStatus: 'all' },
      },
      {
        label: 'private sub-event: attending',
        filters: { subEventId: privateSubEventId, subEventRsvpStatus: 'attending' },
      },
      {
        label: 'private sub-event: pending (none or explicit pending)',
        filters: { subEventId: privateSubEventId, subEventRsvpStatus: 'pending' },
      },
      {
        label: 'public sub-event: attending',
        filters: { subEventId: publicSubEventId, subEventRsvpStatus: 'attending' },
        isPublicSubEvent: true,
      },
      {
        label: 'public sub-event: declined',
        filters: { subEventId: publicSubEventId, subEventRsvpStatus: 'declined' },
        isPublicSubEvent: true,
      },
      {
        label: 'public sub-event: pending',
        filters: { subEventId: publicSubEventId, subEventRsvpStatus: 'pending' },
        isPublicSubEvent: true,
      },
      {
        label: 'selectedIds including address-collection and sample (sample excluded)',
        filters: {
          selectedIds: ['inv-attending-full', 'inv-address-collection', 'inv-sample-guest'],
          dietaryCategory: 'vegan', // ignored when selectedIds is set
        },
      },
      {
        label: 'selectedIds combined with attendanceStatus',
        filters: {
          selectedIds: ['inv-attending-full', 'inv-declined-bool', 'inv-pending-explicit'],
          attendanceStatus: 'pending',
        },
      },
      {
        label: 'combined multi-filter',
        filters: {
          attendanceStatus: 'attending',
          addressStatus: 'complete',
          dietaryCategory: 'gluten-free',
          searchQuery: 'rivera',
          subEventId: privateSubEventId,
          subEventRsvpStatus: 'attending',
        },
      },
    ];

    const channels: BroadcastChannel[] = ['EMAIL', 'SMS'];

    for (const testCase of filterCases) {
      for (const channel of channels) {
        const expected = summarizeBroadcastAudience(
          liveRecords,
          testCase.filters,
          channel
        );

        // For public sub-event, summarizeBroadcastAudience defaults isPublicSubEvent to false,
        // so compute expected with filterTargetGuestsInMemory when isPublicSubEvent is true.
        let expectedSummary = expected;
        if (testCase.isPublicSubEvent) {
          const { filterTargetGuestsInMemory, hasBroadcastChannelContact } = await import(
            '../audience'
          );
          const matched = filterTargetGuestsInMemory(liveRecords, testCase.filters, {
            applyDbPredicates: true,
            isPublicSubEvent: true,
            excludeSampleGuests: true,
          });
          const missingContactCount = matched.filter(
            (g) => !hasBroadcastChannelContact(g, channel)
          ).length;
          expectedSummary = {
            matchedCount: matched.length,
            missingContactCount,
            reachableCount: matched.length - missingContactCount,
          };
        }

        const findManySpy = jest.spyOn(prisma.invitationCode, 'findMany');
        const preview = await BroadcastService.renderPreview({
          channel,
          subject: channel === 'EMAIL' ? 'Test' : undefined,
          body: 'Hi {{guestName}}',
          targetFilters: testCase.filters,
        });
        expect(findManySpy).not.toHaveBeenCalled();
        findManySpy.mockRestore();

        expect({
          case: `${testCase.label} [${channel}]`,
          matchedCount: preview.matchedCount,
          missingContactCount: preview.missingContactCount,
        }).toEqual({
          case: `${testCase.label} [${channel}]`,
          matchedCount: expectedSummary.matchedCount,
          missingContactCount: expectedSummary.missingContactCount,
        });
      }
    }
  });

  it('uses $queryRaw count without findMany when scheduling a filtered broadcast', async () => {
    const findManySpy = jest.spyOn(prisma.invitationCode, 'findMany');
    const queryRawSpy = jest.spyOn(prisma, '$queryRaw');
    const futureDate = new Date(Date.now() + 86_400_000).toISOString();

    const scheduledFilters: BroadcastTargetFilters = {
      attendanceStatus: 'attending',
      dietaryCategory: 'nut-free',
    };
    const expectedScheduled = summarizeBroadcastAudience(
      seededInvitations.filter((r) => r.isSample !== true),
      scheduledFilters,
      'SMS'
    );

    try {
      const scheduled = await BroadcastService.sendBroadcast({
        channel: 'SMS',
        body: 'Reminder for {{guestName}}',
        scheduledFor: futureDate,
        targetFilters: scheduledFilters,
      });

      expect(scheduled.status).toBe('SCHEDULED');
      expect(scheduled.totalRecipients).toBe(expectedScheduled.matchedCount);
      expect(scheduled.totalRecipients).toBeGreaterThan(0);
      expect(queryRawSpy).toHaveBeenCalledTimes(1);
      expect(findManySpy).not.toHaveBeenCalled();
    } finally {
      findManySpy.mockRestore();
      queryRawSpy.mockRestore();
    }
  });
});
