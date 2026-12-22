/** @jest-environment node */

import { NextRequest } from 'next/server';
import { POST as postGuestLogin } from '../guest/login/route';
import { POST as postValidateCode } from '../registry/validate-code/route';
import { POST as postNameLookup } from '../guest/name-lookup/route';
import { GET as getGuestSession } from '../guest/session/route';
import { GET as getSchedule } from '../schedule/route';
import {
  GUEST_INVITE_COOKIE,
  signGuestInviteSessionToken,
} from '@/core/auth/guestInviteSession';
import { GUEST_COOKIE, signGuestToken } from '@/core/auth/guest.server';
import { subEventService } from '@/features/sub-events';
import { clearAppConfigCache } from '@/lib/config';
import { buildGuestWorkspaceBootstrap } from '@/lib/guestPortalBootstrap';
import { prisma } from '@/lib/prisma';
import {
  buildHydratedGuestInvitation,
  getHydratedGuestInvitation,
  runWithRequestContext,
  setHydratedGuestInvitation,
} from '@/lib/requestContext';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invitationCode: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    householdMember: {
      findMany: jest.fn(),
      createMany: jest.fn(),
    },
    subEvent: {
      findMany: jest.fn(),
    },
    subEventMemberRsvp: {
      findMany: jest.fn(),
    },
    appConfig: {
      findUnique: jest.fn(),
    },
    broadcastRecipient: {
      updateMany: jest.fn(),
    },
    authLockout: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
  },
}));

type AfterScopeRunner = <T>(
  callback: () => Promise<T>
) => Promise<{
  result: T;
  flush: () => Promise<void>;
  pendingCount: () => number;
}>;

const runWithAfterScope = (
  globalThis as unknown as { __runWithAfterScope?: AfterScopeRunner }
).__runWithAfterScope!;

const FULL_MEMBERS = [
  {
    id: 'mem-adult-1',
    invitationCodeId: 'inv-q-1',
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    lastName: 'Rivera',
    role: 'PRIMARY' as const,
    email: 'alex@example.com',
    phone: '555-0100',
    dietaryNotes: 'Gluten-Free',
    tags: ['vip'],
    displayOrder: 0,
    seatNumber: 4,
  },
  {
    id: 'mem-child-1',
    invitationCodeId: 'inv-q-1',
    fullName: 'Maya Rivera',
    firstName: 'Maya',
    lastName: 'Rivera',
    role: 'CHILD' as const,
    email: null,
    phone: null,
    dietaryNotes: 'Nut allergy',
    tags: ['kids-meal'],
    displayOrder: 1,
    seatNumber: 5,
  },
];

// Matches ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY projection (no id, no CHILD)
const PARTIAL_ADULT_SEARCH_MEMBERS = [
  {
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    lastName: 'Rivera',
    role: 'PRIMARY' as const,
    email: 'alex@example.com',
    phone: '555-0100',
    displayOrder: 0,
  },
];

const BASE_INVITATION = {
  id: 'inv-q-1',
  code: 'RIVERA26',
  guestName: 'Alex Rivera',
  householdName: 'The Rivera Household',
  partyGroup: 'Family',
  partyTags: ['family'],
  email: 'alex@example.com',
  plusOneAllocations: 1,
  plusOneFirstName: null,
  plusOneLastName: null,
  used: false,
  usedAt: null,
  dietaryNotes: 'Gluten-Free',
  extraFields: {
    rsvpDraft: {
      updatedAt: '2026-07-01T12:00:00.000Z',
      events: {},
    },
  },
  addressLine1: '100 Lake Shore Dr',
  addressLine2: 'Apt 12B',
  city: 'Chicago',
  state: 'IL',
  zipCode: '60611',
  country: 'United States',
  isSample: false,
};

const MOCK_SUB_EVENTS = [
  {
    id: 'se-ceremony',
    title: 'Garden Ceremony',
    description: 'Outdoor ceremony',
    startTime: new Date('2027-06-20T20:00:00.000Z'),
    endTime: new Date('2027-06-20T21:00:00.000Z'),
    locationName: 'Conservatory Lawn',
    location: '100 Garden Way',
    category: 'Ceremony',
    isPrivate: false,
    attireRules: 'Formal',
    mealOptions: [],
    customQuestions: [],
    rsvps: [],
  },
];

const MOCK_APP_CONFIG = {
  id: 'global',
  partner1Name: 'Clara',
  partner2Name: 'Devon',
  brideName: 'Clara',
  groomName: 'Devon',
  baseUrl: 'https://wedding.example',
  weddingDate: new Date('2027-06-20T20:00:00.000Z'),
  timezone: 'America/Chicago',
  rsvpOpen: true,
  rsvpAccessMode: 'PASSCODE_AND_NAME',
  rsvpDeadlineDate: '2027-05-15',
  rsvpGracePeriodHours: 0,
  rsvpClosedMessage: 'Online RSVPs are closed.',
  showAddToCalendar: true,
  modules: { addToCalendar: true },
  setupCompleted: true,
};

describe('Guest session & bootstrap query/wave budgets and household hydration', () => {
  const mockInvitationFindUnique = prisma.invitationCode.findUnique as jest.Mock;
  const mockInvitationFindFirst = prisma.invitationCode.findFirst as jest.Mock;
  const mockInvitationFindMany = prisma.invitationCode.findMany as jest.Mock;
  const mockMemberFindMany = prisma.householdMember.findMany as jest.Mock;
  const mockMemberCreateMany = prisma.householdMember.createMany as jest.Mock;
  const mockSubEventFindMany = prisma.subEvent.findMany as jest.Mock;
  const mockAppConfigFindUnique = prisma.appConfig.findUnique as jest.Mock;
  const mockBroadcastUpdateMany = prisma.broadcastRecipient.updateMany as jest.Mock;

  let activeInWave = 0;
  let waveCount = 0;
  let recordedOps: Array<{ op: string; wave: number }> = [];

  function resetWaveTracker() {
    activeInWave = 0;
    waveCount = 0;
    recordedOps = [];
  }

  function trackOp<T>(op: string, resolver: () => T): Promise<T> {
    if (activeInWave === 0) {
      waveCount += 1;
    }
    const currentWave = waveCount;
    activeInWave += 1;
    recordedOps.push({ op, wave: currentWave });
    return new Promise<T>((resolve) => {
      setTimeout(() => {
        activeInWave -= 1;
        resolve(resolver());
      }, 10);
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
    clearAppConfigCache();
    resetWaveTracker();

    mockInvitationFindUnique.mockImplementation((args?: { include?: { members?: unknown } }) =>
      trackOp('invitationCode.findUnique', () =>
        args?.include?.members
          ? { ...BASE_INVITATION, members: FULL_MEMBERS }
          : { ...BASE_INVITATION }
      )
    );
    mockInvitationFindFirst.mockImplementation((args?: { include?: { members?: unknown } }) =>
      trackOp('invitationCode.findFirst', () =>
        args?.include?.members
          ? { ...BASE_INVITATION, members: FULL_MEMBERS }
          : { ...BASE_INVITATION }
      )
    );
    mockInvitationFindMany.mockImplementation(() =>
      trackOp('invitationCode.findMany', () => [
        { ...BASE_INVITATION, members: PARTIAL_ADULT_SEARCH_MEMBERS },
      ])
    );
    mockMemberFindMany.mockImplementation(() =>
      trackOp('householdMember.findMany', () => FULL_MEMBERS)
    );
    mockMemberCreateMany.mockImplementation(() =>
      trackOp('householdMember.createMany', () => ({ count: 1 }))
    );
    mockSubEventFindMany.mockImplementation(() =>
      trackOp('subEvent.findMany', () => MOCK_SUB_EVENTS)
    );
    mockAppConfigFindUnique.mockImplementation(() =>
      trackOp('appConfig.findUnique', () => MOCK_APP_CONFIG)
    );
    mockBroadcastUpdateMany.mockImplementation(() =>
      trackOp('broadcastRecipient.updateMany', () => ({ count: 1 }))
    );
  });

  it('Scenario A: POST /api/guest/login executes 1 blocking op in 1 wave and defers broadcastRecipient.updateMany to after()', async () => {
    const req = new NextRequest('http://localhost:3000/api/guest/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'RIVERA26' }),
    });

    const { result: res, flush, pendingCount } = await runWithAfterScope(() =>
      postGuestLogin(req, {})
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      sessionType: 'invitation',
      guestName: 'Alex Rivera',
    });

    // Blocking response phase: 1 op / 1 wave
    expect(recordedOps).toHaveLength(1);
    expect(waveCount).toBe(1);
    expect(mockBroadcastUpdateMany).not.toHaveBeenCalled();
    expect(pendingCount()).toBe(1);

    // Post-response after() flush runs broadcastRecipient.updateMany
    await flush();
    expect(mockBroadcastUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('Scenario B: POST /api/registry/validate-code?bootstrap=true executes 3 blocking ops in 2 waves with 0 householdMember.findMany queries', async () => {
    const req = new NextRequest('http://localhost:3000/api/registry/validate-code?bootstrap=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'rivera26' }),
    });

    const { result: res, flush, pendingCount } = await runWithAfterScope(() =>
      postValidateCode(req, {})
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.valid).toBe(true);
    expect(body.data.bootstrap.members).toHaveLength(2);
    expect(body.data.bootstrap.members.map((m: { id: string }) => m.id)).toEqual([
      'mem-adult-1',
      'mem-child-1',
    ]);

    expect(recordedOps).toHaveLength(3);
    expect(waveCount).toBe(2);
    expect(mockInvitationFindUnique).toHaveBeenCalledWith({
      where: { code: 'RIVERA26' },
      include: { members: { orderBy: { displayOrder: 'asc' } } },
    });
    expect(mockMemberFindMany).not.toHaveBeenCalled();
    expect(mockBroadcastUpdateMany).not.toHaveBeenCalled();
    expect(pendingCount()).toBe(1);

    await flush();
    expect(mockBroadcastUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('Scenario C: POST /api/guest/name-lookup?bootstrap=true executes 4 blocking ops in 3 waves and returns full adult + CHILD members', async () => {
    const passcodeToken = await signGuestToken({ guest: true });
    const req = new NextRequest('http://localhost:3000/api/guest/name-lookup?bootstrap=true', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: `${GUEST_COOKIE}=${passcodeToken}`,
      },
      body: JSON.stringify({ fullName: 'Alex Rivera' }),
    });

    const { result: res, flush, pendingCount } = await runWithAfterScope(() =>
      postNameLookup(req, {})
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.bootstrap.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'mem-adult-1', fullName: 'Alex Rivera', role: 'PRIMARY' }),
        expect.objectContaining({ id: 'mem-child-1', fullName: 'Maya Rivera', role: 'CHILD' }),
      ])
    );

    expect(recordedOps).toHaveLength(4);
    expect(waveCount).toBe(3);
    expect(mockMemberFindMany).toHaveBeenCalledTimes(1);
    expect(mockBroadcastUpdateMany).not.toHaveBeenCalled();
    expect(pendingCount()).toBe(1);

    await flush();
    expect(mockBroadcastUpdateMany).toHaveBeenCalledTimes(1);
  });

  it('Scenario D: GET /api/guest/session?bootstrap=true executes 3 ops in 2 waves with 0 householdMember.findMany queries', async () => {
    const inviteToken = await signGuestInviteSessionToken({
      code: 'RIVERA26',
      guestName: 'Alex Rivera',
    });
    const req = new NextRequest('http://localhost:3000/api/guest/session?bootstrap=true', {
      headers: { cookie: `${GUEST_INVITE_COOKIE}=${inviteToken}` },
    });

    const { result: res } = await runWithAfterScope(() => getGuestSession(req, {}));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe('invitation');
    expect(body.data.bootstrap.members).toHaveLength(2);

    expect(recordedOps).toHaveLength(3);
    expect(waveCount).toBe(2);
    expect(mockInvitationFindUnique).toHaveBeenCalledTimes(1);
    expect(mockMemberFindMany).not.toHaveBeenCalled();
  });

  it('Scenario E: GET /api/schedule executes 3 ops in 2 waves with 0 householdMember.findMany queries', async () => {
    const inviteToken = await signGuestInviteSessionToken({
      code: 'RIVERA26',
      guestName: 'Alex Rivera',
    });
    const req = new NextRequest('http://localhost:3000/api/schedule', {
      headers: { cookie: `${GUEST_INVITE_COOKIE}=${inviteToken}` },
    });

    const { result: res } = await runWithAfterScope(() => getSchedule(req, {}));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.householdMembers).toHaveLength(2);

    expect(recordedOps).toHaveLength(3);
    expect(waveCount).toBe(2);
    expect(mockInvitationFindUnique).toHaveBeenCalledTimes(1);
    expect(mockMemberFindMany).not.toHaveBeenCalled();
  });

  it('Scenario F: direct unhydrated buildGuestWorkspaceBootstrap executes 3 ops (1 invitationCode.findUnique, 0 householdMember.findMany) in 2 waves', async () => {
    const { result: snapshot } = await runWithAfterScope(() =>
      runWithRequestContext(undefined, () => buildGuestWorkspaceBootstrap('rivera26'))
    );

    expect(snapshot.householdName).toBe('The Rivera Household');
    expect(snapshot.members).toHaveLength(2);
    expect(snapshot.schedule.events).toHaveLength(1);

    expect(recordedOps).toHaveLength(3);
    expect(waveCount).toBe(2);
    expect(mockInvitationFindUnique).toHaveBeenCalledTimes(1);
    expect(mockMemberFindMany).not.toHaveBeenCalled();
  });

  it('buildHydratedGuestInvitation ignores partial adult-only members and empty arrays, populating members only from complete relational rows', () => {
    const fromPartialSearch = buildHydratedGuestInvitation(
      { ...BASE_INVITATION, members: PARTIAL_ADULT_SEARCH_MEMBERS },
      'RIVERA26',
      'Alex Rivera'
    );
    expect(fromPartialSearch.members).toBeUndefined();

    const fromEmptyMembers = buildHydratedGuestInvitation(
      { ...BASE_INVITATION, members: [] },
      'RIVERA26',
      'Alex Rivera'
    );
    expect(fromEmptyMembers.members).toBeUndefined();

    const fromMixedMissingId = buildHydratedGuestInvitation(
      { ...BASE_INVITATION, members: [FULL_MEMBERS[0], { fullName: 'Missing Id', role: 'PARTNER' }] },
      'RIVERA26',
      'Alex Rivera'
    );
    expect(fromMixedMissingId.members).toBeUndefined();

    const fromCompleteRoster = buildHydratedGuestInvitation(
      { ...BASE_INVITATION, members: FULL_MEMBERS },
      'RIVERA26',
      'Alex Rivera'
    );
    expect(fromCompleteRoster.members).toEqual(FULL_MEMBERS);
  });

  it('getHouseholdProfileForGuest reuses hydrated members and still lazily materializes missing plus-one rows when hydrated members < 1 + plusOneAllocations', async () => {
    const hydratedWithMissingPlusOne = buildHydratedGuestInvitation(
      {
        ...BASE_INVITATION,
        plusOneAllocations: 2,
        members: [FULL_MEMBERS[0]],
      },
      'RIVERA26',
      'Alex Rivera'
    );

    const materializedRows = [
      FULL_MEMBERS[0],
      {
        id: 'mem-po-1',
        invitationCodeId: 'inv-q-1',
        fullName: 'Guest Plus One 1',
        firstName: 'Guest',
        lastName: 'Plus One 1',
        role: 'PLUS_ONE' as const,
        email: null,
        phone: null,
        dietaryNotes: null,
        tags: [],
        displayOrder: 1,
        seatNumber: null,
      },
      {
        id: 'mem-po-2',
        invitationCodeId: 'inv-q-1',
        fullName: 'Guest Plus One 2',
        firstName: 'Guest',
        lastName: 'Plus One 2',
        role: 'PLUS_ONE' as const,
        email: null,
        phone: null,
        dietaryNotes: null,
        tags: [],
        displayOrder: 2,
        seatNumber: null,
      },
    ];
    mockMemberFindMany.mockResolvedValueOnce(materializedRows);

    const profile = await runWithRequestContext(undefined, async () => {
      setHydratedGuestInvitation(hydratedWithMissingPlusOne);
      return subEventService.getHouseholdProfileForGuest('RIVERA26');
    });

    expect(mockInvitationFindUnique).not.toHaveBeenCalled();
    expect(mockMemberCreateMany).toHaveBeenCalledTimes(1);
    expect(mockMemberCreateMany.mock.calls[0][0].data).toHaveLength(2);
    expect(mockMemberFindMany).toHaveBeenCalledTimes(1);
    expect(profile?.members).toHaveLength(3);
  });

  it('buildGuestWorkspaceBootstrap does not hydrate isSample or address-collection invitations into request context', async () => {
    mockInvitationFindUnique.mockResolvedValue({
      ...BASE_INVITATION,
      code: 'SAMPLE26',
      isSample: true,
      members: FULL_MEMBERS,
    });

    await runWithRequestContext(undefined, async () => {
      await buildGuestWorkspaceBootstrap('SAMPLE26');
      expect(getHydratedGuestInvitation('SAMPLE26')).toBeNull();
    });

    mockInvitationFindUnique.mockResolvedValue({
      ...BASE_INVITATION,
      code: 'COLLECT26',
      isSample: false,
      partyTags: ['address-collection'],
      members: FULL_MEMBERS,
    });

    await runWithRequestContext(undefined, async () => {
      await buildGuestWorkspaceBootstrap('COLLECT26');
      expect(getHydratedGuestInvitation('COLLECT26')).toBeNull();
    });
  });
});
