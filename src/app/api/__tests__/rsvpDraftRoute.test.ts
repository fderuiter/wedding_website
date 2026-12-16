import { NextRequest } from 'next/server';
import { GET, PATCH } from '../rsvp/draft/route';
import { PUT as putGuestAddress } from '../guest/address/route';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { SubEventService, subEventService } from '@/features/sub-events';
import {
  sanitizeInvitationCodeForBackup,
  sanitizeSnapshotForBackup,
} from '@/lib/backupPersistence';
import { handleRsvpPublicRoutes } from '@/lib/staticDemo/handlers/public/rsvpPublicHandlers';
import { createDemoStore } from '@/lib/staticDemo/store';
import { applyRsvpDraftPatch } from '@/utils/rsvpPrompts';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

jest.mock('@/core/auth/guestInviteSession');

describe('/api/rsvp/draft route, SubEventService draft sync, and backup draft stripping', () => {
  const mockGetGuestInviteSession = getGuestInviteSession as jest.MockedFunction<
    typeof getGuestInviteSession
  >;

  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
  });

  describe('GET & PATCH /api/rsvp/draft route security & cutoff guards', () => {
    it('returns 401 when unauthenticated or using a shared passcode session', async () => {
      mockGetGuestInviteSession.mockResolvedValue(null);

      const getReq = new NextRequest('http://localhost:3000/api/rsvp/draft', {
        method: 'GET',
      });
      const getRes = await GET(getReq, {});
      expect(getRes.status).toBe(401);

      const patchReq = new NextRequest('http://localhost:3000/api/rsvp/draft', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          address: { addressLine1: '742 Evergreen Terrace' },
        }),
      });
      const patchRes = await PATCH(patchReq, {});
      expect(patchRes.status).toBe(401);
    });

    it('rejects cross-origin PATCH requests via CSRF Origin enforcement with 403', async () => {
      mockGetGuestInviteSession.mockResolvedValue({
        code: 'HOUSEHOLD1',
        guestName: 'Alex Rivera',
      });

      const patchReq = new NextRequest('http://localhost:3000/api/rsvp/draft', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://attacker.example',
          Host: 'localhost:3000',
        },
        body: JSON.stringify({
          address: { addressLine1: '100 Main St' },
        }),
      });

      const res = await PATCH(patchReq, {});
      expect(res.status).toBe(403);
    });

    it('returns 403 when RSVPs are closed past the deadline', async () => {
      mockGetGuestInviteSession.mockResolvedValue({
        code: 'HOUSEHOLD1',
        guestName: 'Alex Rivera',
      });
      const statusSpy = jest.spyOn(subEventService, 'getRsvpStatus').mockResolvedValue({
        isOpen: false,
        isManuallyLocked: true,
        isPastDeadline: true,
        isInGraceWindow: false,
        deadlineDate: '2026-05-01',
        formattedDeadline: 'May 1, 2026',
        timezone: 'UTC',
        closedMessage: 'RSVPs have closed for final catering counts.',
      });

      try {
        const req = new NextRequest('http://localhost:3000/api/rsvp/draft', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://localhost:3000',
          },
          body: JSON.stringify({
            events: {
              'se-1': { status: 'attending', plusOneCount: 0, dietaryNotes: 'Vegan' },
            },
          }),
        });

        const res = await PATCH(req, {});
        const json = await res.json();
        expect(res.status).toBe(403);
        expect(json.error).toContain('RSVPs have closed');
      } finally {
        statusSpy.mockRestore();
      }
    });

    it('saves and retrieves household draft payloads for authenticated invitation sessions', async () => {
      mockGetGuestInviteSession.mockResolvedValue({
        code: 'HOUSEHOLD1',
        guestName: 'Alex Rivera',
      });
      const statusSpy = jest.spyOn(subEventService, 'getRsvpStatus').mockResolvedValue({
        isOpen: true,
        isManuallyLocked: false,
        isPastDeadline: false,
        isInGraceWindow: false,
        deadlineDate: null,
        formattedDeadline: null,
        timezone: 'UTC',
        closedMessage: '',
      });
      const saveSpy = jest.spyOn(subEventService, 'saveRsvpDraftForGuest').mockResolvedValue({
        updatedAt: '2026-06-01T12:00:00.000Z',
        events: {
          'se-1': {
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: 'No peanuts',
          },
        },
      });
      const getSpy = jest.spyOn(subEventService, 'getRsvpDraftForGuest').mockResolvedValue({
        updatedAt: '2026-06-01T12:00:00.000Z',
        events: {
          'se-1': {
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: 'No peanuts',
          },
        },
      });

      try {
        const patchReq = new NextRequest('http://localhost:3000/api/rsvp/draft', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://localhost:3000',
          },
          body: JSON.stringify({
            events: {
              'se-1': { status: 'attending', plusOneCount: 0, dietaryNotes: 'No peanuts' },
            },
          }),
        });

        const patchRes = await PATCH(patchReq, {});
        const patchJson = await patchRes.json();
        expect(patchRes.status).toBe(200);
        expect(patchJson.success).toBe(true);
        expect(patchJson.data.rsvpDraft.events['se-1'].dietaryNotes).toBe('No peanuts');
        expect(saveSpy).toHaveBeenCalledWith('HOUSEHOLD1', {
          events: {
            'se-1': { status: 'attending', plusOneCount: 0, dietaryNotes: 'No peanuts' },
          },
        });

        const getReq = new NextRequest('http://localhost:3000/api/rsvp/draft', {
          method: 'GET',
        });
        const getRes = await GET(getReq, {});
        const getJson = await getRes.json();
        expect(getRes.status).toBe(200);
        expect(getJson.data.rsvpDraft.events['se-1'].status).toBe('attending');
      } finally {
        statusSpy.mockRestore();
        saveSpy.mockRestore();
        getSpy.mockRestore();
      }
    });

    it('accepts explicit null clears for partyMembers and events on PATCH /api/rsvp/draft', async () => {
      mockGetGuestInviteSession.mockResolvedValue({
        code: 'HOUSEHOLD1',
        guestName: 'Alex Rivera',
      });
      const statusSpy = jest.spyOn(subEventService, 'getRsvpStatus').mockResolvedValue({
        isOpen: true,
        isManuallyLocked: false,
        isPastDeadline: false,
        isInGraceWindow: false,
        deadlineDate: null,
        formattedDeadline: null,
        timezone: 'UTC',
        closedMessage: '',
      });
      const saveSpy = jest.spyOn(subEventService, 'saveRsvpDraftForGuest').mockResolvedValue({
        updatedAt: '2026-06-01T12:00:00.000Z',
        events: { 'se-1': { status: 'attending' } },
      });

      try {
        const patchReq = new NextRequest('http://localhost:3000/api/rsvp/draft', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://localhost:3000',
          },
          body: JSON.stringify({
            partyMembers: null,
            events: { 'se-1': { status: 'attending' } },
          }),
        });

        const patchRes = await PATCH(patchReq, {});
        expect(patchRes.status).toBe(200);
        expect(saveSpy).toHaveBeenCalledWith('HOUSEHOLD1', {
          partyMembers: null,
          events: { 'se-1': { status: 'attending' } },
        });

        const clearEventsReq = new NextRequest('http://localhost:3000/api/rsvp/draft', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://localhost:3000',
          },
          body: JSON.stringify({
            events: null,
          }),
        });
        const clearEventsRes = await PATCH(clearEventsReq, {});
        expect(clearEventsRes.status).toBe(200);
        expect(saveSpy).toHaveBeenCalledWith('HOUSEHOLD1', { events: null });
      } finally {
        statusSpy.mockRestore();
        saveSpy.mockRestore();
      }
    });
  });

  describe('applyRsvpDraftPatch null clearing and static demo selective post-submit pruning', () => {
    it('deletes sections on explicit null while preserving omitted undefined sections in applyRsvpDraftPatch', () => {
      const initialExtra = {
        keepMe: true,
        rsvpDraft: {
          updatedAt: '2026-06-01T00:00:00.000Z',
          partyMembers: [{ id: 'm-1', fullName: 'Alex Rivera', dietaryNotes: 'Vegan' }],
          events: { 'se-1': { status: 'attending' as const } },
          address: { addressLine1: '100 Main St', city: 'Chicago' },
        },
      };

      // Clearing partyMembers preserves events and address
      const afterPartyClear = applyRsvpDraftPatch(
        initialExtra,
        { partyMembers: null },
        '2026-06-01T01:00:00.000Z'
      );
      expect(afterPartyClear.draft).toEqual({
        updatedAt: '2026-06-01T01:00:00.000Z',
        events: { 'se-1': { status: 'attending' } },
        address: { addressLine1: '100 Main St', city: 'Chicago' },
      });

      // Clearing events preserves address
      const afterEventsClear = applyRsvpDraftPatch(
        afterPartyClear.nextExtraFields,
        { events: null },
        '2026-06-01T02:00:00.000Z'
      );
      expect(afterEventsClear.draft).toEqual({
        updatedAt: '2026-06-01T02:00:00.000Z',
        address: { addressLine1: '100 Main St', city: 'Chicago' },
      });

      // Clearing address removes rsvpDraft entirely while keeping non-draft extraFields
      const afterAddressClear = applyRsvpDraftPatch(
        afterEventsClear.nextExtraFields,
        { address: null },
        '2026-06-01T03:00:00.000Z'
      );
      expect(afterAddressClear.draft).toBeNull();
      expect(afterAddressClear.nextExtraFields).toEqual({ keepMe: true });
    });

    it('selectively prunes only submitted subEventId and preserves unsaved events & partyMembers in static demo POST /api/rsvp', async () => {
      const store = createDemoStore();
      const snapshot = store.getSnapshot();
      const invite = snapshot.invitationCode[0];
      const subEvents = snapshot.subEvent;
      expect(invite).toBeDefined();
      expect(subEvents.length).toBeGreaterThanOrEqual(2);
      const [firstEvent, secondEvent] = subEvents;

      store.mutate((draft) => {
        draft.guestSession = {
          sessionType: 'invite',
          code: invite.code,
          guestName: invite.guestName ?? 'Demo Guest',
        };
        const target = draft.invitationCode.find((inv) => inv.id === invite.id);
        if (target) {
          target.extraFields = {
            ...(target.extraFields ?? {}),
            rsvpDraft: {
              updatedAt: '2026-06-01T00:00:00.000Z',
              partyMembers: [{ id: 'm-draft', fullName: 'Draft Member', dietaryNotes: 'Vegan' }],
              events: {
                [firstEvent.id]: { status: 'attending', dietaryNotes: 'No nuts' },
                [secondEvent.id]: { status: 'declined', dietaryNotes: 'Traveling' },
              },
              address: { addressLine1: '500 Oak Ave', city: 'Chicago' },
            },
          };
        }
      });

      // 1. Submit only the first event without partyMembers -> second event, partyMembers, and address stay
      const req1 = new Request('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rsvps: [{ subEventId: firstEvent.id, status: 'attending', plusOneCount: 0 }],
        }),
      });
      const res1 = await handleRsvpPublicRoutes(
        {
          method: 'POST',
          pathname: '/api/rsvp',
          origin: 'http://localhost:3000',
          searchParams: new URLSearchParams(),
          request: req1,
        },
        store
      );
      expect(res1?.status).toBe(200);

      const afterFirst = store
        .getSnapshot()
        .invitationCode.find((inv) => inv.id === invite.id)?.extraFields?.rsvpDraft as Record<
        string,
        unknown
      >;
      expect(afterFirst).toBeDefined();
      expect(afterFirst.events).toEqual({
        [secondEvent.id]: { status: 'declined', dietaryNotes: 'Traveling' },
      });
      expect(afterFirst.partyMembers).toEqual([
        { id: 'm-draft', fullName: 'Draft Member', dietaryNotes: 'Vegan' },
      ]);
      expect(afterFirst.address).toEqual({ addressLine1: '500 Oak Ave', city: 'Chicago' });

      // 2. Submit second event with partyMembers -> events and partyMembers cleared, address preserved
      const member = store
        .getSnapshot()
        .householdMember.find((m) => m.invitationCodeId === invite.id);
      const req2 = new Request('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partyMembers: member
            ? [{ id: member.id, fullName: member.fullName, dietaryNotes: 'Vegan' }]
            : [{ id: 'm-draft', fullName: 'Draft Member', dietaryNotes: 'Vegan' }],
          rsvps: [{ subEventId: secondEvent.id, status: 'declined', plusOneCount: 0 }],
        }),
      });
      const res2 = await handleRsvpPublicRoutes(
        {
          method: 'POST',
          pathname: '/api/rsvp',
          origin: 'http://localhost:3000',
          searchParams: new URLSearchParams(),
          request: req2,
        },
        store
      );
      expect(res2?.status).toBe(200);

      const afterSecond = store
        .getSnapshot()
        .invitationCode.find((inv) => inv.id === invite.id)?.extraFields?.rsvpDraft as Record<
        string,
        unknown
      >;
      expect(afterSecond).toBeDefined();
      expect(afterSecond.events).toBeUndefined();
      expect(afterSecond.partyMembers).toBeUndefined();
      expect(afterSecond.address).toEqual({ addressLine1: '500 Oak Ave', city: 'Chicago' });
    });
  });

  describe('SubEventService draft persistence, plus-one placeholder rejection, and atomic party updates', () => {
    it('saves rsvpDraft inside InvitationCode.extraFields without setting InvitationCode.used = true', async () => {
      const mockPrisma: any = {
        invitationCode: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'inv-draft-1',
            code: 'DRAFTCODE',
            used: false,
            extraFields: { tableNumber: '7' },
          }),
          update: jest.fn().mockImplementation(async ({ data }) => ({
            id: 'inv-draft-1',
            code: 'DRAFTCODE',
            used: false,
            extraFields: data.extraFields,
          })),
        },
      };

      const service = new SubEventService(mockPrisma);
      const saved = await service.saveRsvpDraftForGuest('DRAFTCODE', {
        partyMembers: [{ id: 'm-1', fullName: 'Jordan Taylor', dietaryNotes: 'Gluten-Free' }],
        address: { addressLine1: '500 Oak Ave', city: 'Chicago' },
      });

      expect(saved).not.toBeNull();
      expect(saved?.partyMembers?.[0]?.fullName).toBe('Jordan Taylor');
      expect(saved?.address?.addressLine1).toBe('500 Oak Ave');

      expect(mockPrisma.invitationCode.update).toHaveBeenCalledTimes(1);
      const updateCall = mockPrisma.invitationCode.update.mock.calls[0][0];
      expect(updateCall.data.used).toBeUndefined();
      expect(updateCall.data.extraFields.tableNumber).toBe('7');
      expect(updateCall.data.extraFields.rsvpDraft).toBeDefined();
    });

    it('rejects placeholder and blank plus-one names on non-plated events and never writes #1 to plusOneLastName', async () => {
      const mockPrisma: any = {
        invitationCode: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'inv-plus-1',
            code: 'PLUSCODE',
            guestName: 'Casey Morgan',
            plusOneAllocations: 1,
            used: false,
            extraFields: {
              rsvpDraft: {
                updatedAt: '2026-06-01T00:00:00.000Z',
                events: { 'se-welcome': { status: 'attending' } },
              },
            },
            members: [
              {
                id: 'm-primary',
                fullName: 'Casey Morgan',
                firstName: 'Casey',
                lastName: 'Morgan',
                role: 'PRIMARY',
                dietaryNotes: null,
              },
              {
                id: 'm-plus',
                fullName: 'Plus-One #1',
                firstName: 'Plus-One',
                lastName: '#1',
                role: 'PLUS_ONE',
                dietaryNotes: null,
              },
            ],
          }),
          update: jest.fn().mockResolvedValue({}),
        },
        subEvent: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'se-welcome',
              title: 'Welcome Drinks',
              isPrivate: false,
              mealOptions: [],
              customQuestions: [],
              accessList: [],
            },
          ]),
        },
        householdMember: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'm-primary',
              fullName: 'Casey Morgan',
              firstName: 'Casey',
              lastName: 'Morgan',
              role: 'PRIMARY',
              dietaryNotes: null,
              displayOrder: 0,
            },
            {
              id: 'm-plus',
              fullName: 'Plus-One #1',
              firstName: 'Plus-One',
              lastName: '#1',
              role: 'PLUS_ONE',
              dietaryNotes: null,
              displayOrder: 1,
            },
          ]),
          update: jest.fn().mockResolvedValue({}),
        },
        subEventRsvp: {
          upsert: jest.fn().mockResolvedValue({
            id: 'rsvp-1',
            subEventId: 'se-welcome',
            invitationCodeId: 'inv-plus-1',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: null,
            mealSelections: [],
            customAnswers: {},
            plusOneNames: ['Jordan Taylor'],
            memberRsvps: [],
          }),
        },
        subEventGuestRsvp: {
          upsert: jest.fn().mockResolvedValue({}),
        },
        $transaction: jest.fn((cb) => cb(mockPrisma)),
      };

      const service = new SubEventService(mockPrisma);

      // 1. Placeholder companion name on non-plated event is rejected
      await expect(
        service.submitSubEventRsvps('PLUSCODE', [
          {
            subEventId: 'se-welcome',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: '',
            memberRsvps: [
              { householdMemberId: 'm-primary', status: 'attending' },
              { householdMemberId: 'm-plus', status: 'attending' },
            ],
          },
        ])
      ).rejects.toThrow(/full name/i);

      // 2. Explicit placeholder string in partyMembers is rejected
      await expect(
        service.submitSubEventRsvps(
          'PLUSCODE',
          [
            {
              subEventId: 'se-welcome',
              status: 'attending',
              plusOneCount: 1,
              dietaryNotes: '',
              memberRsvps: [
                { householdMemberId: 'm-primary', status: 'attending' },
                { householdMemberId: 'm-plus', status: 'attending' },
              ],
            },
          ],
          undefined,
          { partyMembers: [{ id: 'm-plus', fullName: 'Guest +1', dietaryNotes: null }] }
        )
      ).rejects.toThrow(/placeholder/i);

      // 3. Real full name succeeds, updates householdMember, clears rsvpDraft, and writes real last name (never #1)
      await service.submitSubEventRsvps(
        'PLUSCODE',
        [
          {
            subEventId: 'se-welcome',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: '',
            memberRsvps: [
              { householdMemberId: 'm-primary', status: 'attending' },
              { householdMemberId: 'm-plus', status: 'attending' },
            ],
          },
        ],
        undefined,
        { partyMembers: [{ id: 'm-plus', fullName: 'Jordan Taylor', dietaryNotes: 'Shellfish allergy' }] }
      );

      expect(mockPrisma.householdMember.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'm-plus' },
          data: expect.objectContaining({
            fullName: 'Jordan Taylor',
            firstName: 'Jordan',
            lastName: 'Taylor',
            dietaryNotes: 'Shellfish allergy',
          }),
        })
      );

      const invUpdateData = mockPrisma.invitationCode.update.mock.calls[0][0].data;
      expect(invUpdateData.used).toBe(true);
      expect(invUpdateData.plusOneFirstName).toBe('Jordan');
      expect(invUpdateData.plusOneLastName).toBe('Taylor');
      expect(invUpdateData.plusOneLastName).not.toBe('#1');
      expect(invUpdateData.extraFields?.rsvpDraft).toBeUndefined();
    });

    it('preserves email and phone in rsvpDraft and persists non-child contacts atomically to HouseholdMember and InvitationCode', async () => {
      const storedMembers = [
        {
          id: 'm-primary',
          invitationCodeId: 'inv-contact-1',
          fullName: 'Alex Rivera',
          firstName: 'Alex',
          lastName: 'Rivera',
          role: 'PRIMARY',
          email: null,
          phone: null,
          dietaryNotes: null,
          tags: [],
          displayOrder: 0,
        },
        {
          id: 'm-partner',
          invitationCodeId: 'inv-contact-1',
          fullName: 'Jordan Rivera',
          firstName: 'Jordan',
          lastName: 'Rivera',
          role: 'PARTNER',
          email: 'jordan.old@example.com',
          phone: '+15550100',
          dietaryNotes: null,
          tags: [],
          displayOrder: 1,
        },
        {
          id: 'm-child',
          invitationCodeId: 'inv-contact-1',
          fullName: 'Sam Rivera',
          firstName: 'Sam',
          lastName: 'Rivera',
          role: 'CHILD',
          email: null,
          phone: null,
          dietaryNotes: null,
          tags: [],
          displayOrder: 2,
        },
      ];

      const mockPrisma: any = {
        invitationCode: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'inv-contact-1',
            code: 'CONTACT1',
            guestName: 'Alex Rivera',
            email: null,
            plusOneAllocations: 0,
            used: false,
            extraFields: {},
            members: storedMembers,
          }),
          update: jest.fn().mockImplementation(async ({ data }) => ({
            id: 'inv-contact-1',
            code: 'CONTACT1',
            ...data,
          })),
        },
        subEvent: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'se-ceremony',
              title: 'Wedding Ceremony',
              isPrivate: false,
              mealOptions: [],
              customQuestions: [],
              accessList: [],
            },
          ]),
        },
        householdMember: {
          findMany: jest.fn().mockResolvedValue(storedMembers),
          update: jest.fn().mockResolvedValue({}),
        },
        subEventRsvp: {
          findMany: jest.fn().mockResolvedValue([]),
          upsert: jest.fn().mockResolvedValue({
            id: 'rsvp-contact-1',
            subEventId: 'se-ceremony',
            invitationCodeId: 'inv-contact-1',
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: '',
            mealSelections: [],
            customAnswers: {},
            plusOneNames: [],
            createdAt: new Date(),
            updatedAt: new Date(),
          }),
        },
        subEventMemberRsvp: {
          findMany: jest.fn().mockResolvedValue([]),
          upsert: jest.fn().mockResolvedValue({}),
        },
        $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(mockPrisma)),
      };

      const service = new SubEventService(mockPrisma);

      // 1. Draft save preserves email & phone (including partial in-progress input)
      const draft = await service.saveRsvpDraftForGuest('CONTACT1', {
        partyMembers: [
          {
            id: 'm-primary',
            fullName: 'Alex Rivera',
            email: 'alex.rivera@',
            phone: '+1 555-0199',
            dietaryNotes: 'Vegetarian',
          },
        ],
      });
      expect(draft?.partyMembers?.[0]).toEqual({
        id: 'm-primary',
        fullName: 'Alex Rivera',
        email: 'alex.rivera@',
        phone: '+1 555-0199',
        dietaryNotes: 'Vegetarian',
      });

      // 2. Submit persists PRIMARY email/phone, ignores CHILD contact fields, and preserves PARTNER email/phone when omitted
      mockPrisma.invitationCode.update.mockClear();
      await service.submitSubEventRsvps(
        'CONTACT1',
        [
          {
            subEventId: 'se-ceremony',
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: '',
            memberRsvps: [
              { householdMemberId: 'm-primary', status: 'attending' },
              { householdMemberId: 'm-partner', status: 'attending' },
              { householdMemberId: 'm-child', status: 'attending' },
            ],
          },
        ],
        undefined,
        {
          partyMembers: [
            {
              id: 'm-primary',
              fullName: 'Alex Rivera',
              email: 'alex.rivera@example.com',
              phone: '+15550199',
              dietaryNotes: 'Vegetarian',
            },
            {
              id: 'm-partner',
              fullName: 'Jordan Rivera',
              dietaryNotes: 'Dairy-Free',
            },
            {
              id: 'm-child',
              fullName: 'Sam Rivera',
              email: 'should-be-ignored@example.com',
              phone: '+15550111',
              dietaryNotes: 'Nut allergy',
            },
          ],
        }
      );

      expect(mockPrisma.householdMember.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'm-primary' },
          data: expect.objectContaining({
            email: 'alex.rivera@example.com',
            phone: '+15550199',
            dietaryNotes: 'Vegetarian',
          }),
        })
      );

      const partnerUpdateCall = mockPrisma.householdMember.update.mock.calls.find(
        (call: any[]) => call[0]?.where?.id === 'm-partner'
      );
      expect(partnerUpdateCall).toBeDefined();
      expect('email' in partnerUpdateCall[0].data).toBe(false);
      expect('phone' in partnerUpdateCall[0].data).toBe(false);

      const childUpdateCall = mockPrisma.householdMember.update.mock.calls.find(
        (call: any[]) => call[0]?.where?.id === 'm-child'
      );
      expect(childUpdateCall).toBeDefined();
      expect('email' in childUpdateCall[0].data).toBe(false);
      expect('phone' in childUpdateCall[0].data).toBe(false);

      const invUpdateData = mockPrisma.invitationCode.update.mock.calls[0][0].data;
      expect(invUpdateData.email).toBe('alex.rivera@example.com');
      expect(invUpdateData.extraFields.phone).toBe('+15550199');
    });
  });

  describe('PUT /api/guest/address placeholder plus-one guard', () => {
    it('rejects placeholder plus-one names on household address updates with 400', async () => {
      mockGetGuestInviteSession.mockResolvedValue({
        code: 'HOUSEHOLD1',
        guestName: 'Alex Rivera',
      });

      const req = new NextRequest('http://localhost:3000/api/guest/address', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost:3000',
        },
        body: JSON.stringify({
          addressLine1: '123 Maple St',
          city: 'Chicago',
          state: 'IL',
          zipCode: '60601',
          country: 'United States',
          plusOneNames: ['Plus-One #1'],
        }),
      });

      const res = await putGuestAddress(req, {});
      const json = await res.json();
      expect(res.status).toBe(400);
      expect(json.error).toMatch(/placeholder|full name/i);
    });
  });

  describe('Backup persistence strips transient rsvpDraft keys', () => {
    it('omits rsvpDraft from InvitationCode backups and audit snapshots while keeping non-draft extraFields', () => {
      const sanitizedInvite = sanitizeInvitationCodeForBackup({
        id: 'inv-1',
        code: 'INV1',
        used: false,
        extraFields: {
          mealTable: 'Table 4',
          rsvpDraft: {
            updatedAt: '2026-06-01T00:00:00.000Z',
            address: { addressLine1: 'Draft St' },
          },
        },
      });

      expect(sanitizedInvite.extraFields).toEqual({ mealTable: 'Table 4' });

      const sanitizedOnlyDraft = sanitizeInvitationCodeForBackup({
        id: 'inv-2',
        code: 'INV2',
        used: false,
        extraFields: {
          rsvpDraft: { updatedAt: '2026-06-01T00:00:00.000Z' },
        },
      });
      expect(sanitizedOnlyDraft.extraFields).toEqual({});

      const sanitizedSnapshot = sanitizeSnapshotForBackup({
        entityType: 'InvitationCode',
        data: {
          id: 'inv-3',
          extraFields: {
            vip: true,
            rsvpDraft: { updatedAt: '2026-06-01T00:00:00.000Z' },
          },
        },
      });
      expect((sanitizedSnapshot.data as Record<string, unknown>).extraFields).toEqual({
        vip: true,
      });
    });
  });
});
