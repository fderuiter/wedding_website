/** @jest-environment node */

import { NextRequest } from 'next/server';
import { GET as getGuestSession } from '../guest/session/route';
import { POST as postValidateCode } from '../registry/validate-code/route';
import { GET as getSchedule } from '../schedule/route';
import {
  GUEST_INVITE_COOKIE,
  signGuestInviteSessionToken,
} from '@/core/auth/guestInviteSession';
import { GUEST_COOKIE, signGuestToken } from '@/core/auth/guest.server';
import { prisma } from '@/lib/prisma';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invitationCode: {
      findUnique: jest.fn(),
    },
    householdMember: {
      findMany: jest.fn(),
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
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  },
}));

const MOCK_INVITATION_ROW = {
  id: 'inv-bootstrap-1',
  code: 'RIVERA26',
  guestName: 'Alex Rivera',
  householdName: 'The Rivera Household',
  email: 'alex@example.com',
  plusOneAllocations: 1,
  plusOneFirstName: 'Jordan',
  plusOneLastName: 'Taylor',
  used: false,
  usedAt: null,
  dietaryNotes: 'Gluten-Free',
  addressLine1: '100 Lake Shore Dr',
  addressLine2: 'Apt 12B',
  city: 'Chicago',
  state: 'IL',
  zipCode: '60611',
  country: 'United States',
  isSample: false,
  partyTags: ['family'],
  extraFields: {
    rsvpDraft: {
      updatedAt: '2026-07-01T12:00:00.000Z',
      address: {
        addressLine1: '200 Draft Michigan Ave',
      },
      events: {
        'se-welcome': {
          status: 'attending',
          plusOneCount: 1,
          dietaryNotes: 'Mocktails preferred',
        },
      },
    },
  },
};

const MOCK_MEMBERS = [
  {
    id: 'm-primary',
    invitationCodeId: 'inv-bootstrap-1',
    fullName: 'Alex Rivera',
    firstName: 'Alex',
    lastName: 'Rivera',
    role: 'PRIMARY',
    email: 'alex@example.com',
    phone: null,
    dietaryNotes: 'Gluten-Free',
    tags: [],
    displayOrder: 0,
    seatNumber: null,
  },
  {
    id: 'm-plusone',
    invitationCodeId: 'inv-bootstrap-1',
    fullName: 'Jordan Taylor',
    firstName: 'Jordan',
    lastName: 'Taylor',
    role: 'PLUS_ONE',
    email: null,
    phone: null,
    dietaryNotes: null,
    tags: [],
    displayOrder: 1,
    seatNumber: null,
  },
];

const MOCK_SUB_EVENTS = [
  {
    id: 'se-welcome',
    title: 'Welcome Drinks',
    description: 'Harbor cocktails',
    startTime: new Date('2027-06-18T22:00:00.000Z'),
    endTime: new Date('2027-06-19T00:00:00.000Z'),
    locationName: 'Harbor Patio',
    location: '100 Pier Way',
    category: 'Welcome',
    isPrivate: true,
    attireRules: 'Smart Casual',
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
  weddingDate: new Date('2027-06-19T21:00:00.000Z'),
  timezone: 'America/Chicago',
  rsvpOpen: true,
  rsvpDeadlineDate: '2027-05-15',
  rsvpGracePeriodHours: 0,
  rsvpClosedMessage: 'Online RSVPs are closed.',
  showAddToCalendar: true,
  modules: { addToCalendar: true },
  setupCompleted: true,
};

describe('Guest Workspace Bootstrap & Shared RequestContext Query Budget', () => {
  const mockInvitationFindUnique = prisma.invitationCode.findUnique as jest.Mock;
  const mockMemberFindMany = prisma.householdMember.findMany as jest.Mock;
  const mockSubEventFindMany = prisma.subEvent.findMany as jest.Mock;
  const mockAppConfigFindUnique = prisma.appConfig.findUnique as jest.Mock;
  const mockRecipientUpdateMany = prisma.broadcastRecipient.updateMany as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockInvitationFindUnique.mockReset();
    mockMemberFindMany.mockReset();
    mockSubEventFindMany.mockReset();
    mockAppConfigFindUnique.mockReset();
    mockRecipientUpdateMany.mockReset();
    resetRateLimitsForTesting();
    mockInvitationFindUnique.mockResolvedValue(MOCK_INVITATION_ROW);
    mockMemberFindMany.mockResolvedValue(MOCK_MEMBERS);
    mockSubEventFindMany.mockResolvedValue(MOCK_SUB_EVENTS);
    mockAppConfigFindUnique.mockResolvedValue(MOCK_APP_CONFIG);
    mockRecipientUpdateMany.mockResolvedValue({ count: 0 });
  });

  it('hydrates session, postal address, roster, draft, and invited schedule in 1 request and 4 Prisma queries on GET /api/guest/session?bootstrap=1', async () => {
    const inviteToken = await signGuestInviteSessionToken({
      code: 'RIVERA26',
      guestName: 'Alex Rivera',
    });

    const req = new NextRequest('http://localhost:3000/api/guest/session?bootstrap=1', {
      headers: {
        cookie: `${GUEST_INVITE_COOKIE}=${inviteToken}`,
      },
    });

    const res = await getGuestSession(req, {});
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Vary')).toBe('Cookie');
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('invitation');
    expect(body.data.code).toBe('RIVERA26');
    expect(body.data.bootstrap).toEqual({
      address: {
        addressLine1: '100 Lake Shore Dr',
        addressLine2: 'Apt 12B',
        city: 'Chicago',
        state: 'IL',
        zipCode: '60611',
        country: 'United States',
      },
      householdName: 'The Rivera Household',
      members: expect.arrayContaining([
        expect.objectContaining({ id: 'm-primary', fullName: 'Alex Rivera', role: 'PRIMARY' }),
        expect.objectContaining({ id: 'm-plusone', fullName: 'Jordan Taylor', role: 'PLUS_ONE' }),
      ]),
      rsvpDraft: MOCK_INVITATION_ROW.extraFields.rsvpDraft,
      schedule: expect.objectContaining({
        plusOneAllocations: 1,
        savedPlusOneNames: ['Jordan Taylor'],
        rsvpOpen: true,
        rsvpDeadlineDate: '2027-05-15',
        timezone: 'America/Chicago',
        showAddToCalendar: true,
        events: [
          expect.objectContaining({
            id: 'se-welcome',
            title: 'Welcome Drinks',
            isPrivate: true,
          }),
        ],
      }),
    });

    // Exact 4-Prisma-query budget across shared requestContext
    expect(mockInvitationFindUnique).toHaveBeenCalledTimes(1);
    expect(mockMemberFindMany).toHaveBeenCalledTimes(1);
    expect(mockSubEventFindMany).toHaveBeenCalledTimes(1);
    expect(mockAppConfigFindUnique).toHaveBeenCalledTimes(1);
  });

  it('omits bootstrap and avoids HouseholdMember/SubEvent queries when ?bootstrap=1 is not requested or visitor is passcode-only / revoked', async () => {
    const inviteToken = await signGuestInviteSessionToken({
      code: 'RIVERA26',
      guestName: 'Alex Rivera',
    });

    // Standalone GET /api/guest/session (used by Navbar / GuestLoginClient)
    const standaloneRes = await getGuestSession(
      new NextRequest('http://localhost:3000/api/guest/session', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${inviteToken}` },
      }),
      {}
    );
    const standaloneBody = await standaloneRes.json();
    expect(standaloneRes.status).toBe(200);
    expect(standaloneBody.data.status).toBe('invitation');
    expect(standaloneBody.data.bootstrap).toBeUndefined();
    expect(mockInvitationFindUnique).toHaveBeenCalledTimes(1);
    expect(mockMemberFindMany).not.toHaveBeenCalled();
    expect(mockSubEventFindMany).not.toHaveBeenCalled();

    jest.clearAllMocks();

    // Revoked invitation cookie + active passcode cookie on ?bootstrap=1
    const passcodeJwt = await signGuestToken({ guest: true });
    mockInvitationFindUnique.mockResolvedValueOnce(null);
    const revokedRes = await getGuestSession(
      new NextRequest('http://localhost:3000/api/guest/session?bootstrap=1', {
        headers: {
          cookie: `${GUEST_COOKIE}=${passcodeJwt}; ${GUEST_INVITE_COOKIE}=${inviteToken}`,
        },
      }),
      {}
    );
    const revokedBody = await revokedRes.json();
    expect(revokedRes.status).toBe(200);
    expect(revokedBody.data).toEqual({
      status: 'passcode',
      isVerified: false,
      invitationCode: null,
      code: null,
      guestName: null,
      hasPasscodeSession: true,
    });
    expect(revokedBody.data.bootstrap).toBeUndefined();
    expect(revokedRes.cookies.get(GUEST_INVITE_COOKIE)?.value).toBe('');
    expect(mockMemberFindMany).not.toHaveBeenCalled();
    expect(mockSubEventFindMany).not.toHaveBeenCalled();
  });

  it('reuses HydratedGuestInvitation on POST /api/registry/validate-code?bootstrap=1 without re-querying InvitationCode and exposes invitationCode on GET /api/schedule', async () => {
    const validateRes = await postValidateCode(
      new NextRequest('http://localhost:3000/api/registry/validate-code?bootstrap=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'rivera26' }),
      }),
      {}
    );
    const validateBody = await validateRes.json();

    expect(validateRes.status).toBe(200);
    expect(validateRes.headers.get('Cache-Control')).toBe('private, no-store');
    expect(validateRes.headers.get('Vary')).toBe('Cookie');
    expect(validateRes.cookies.get(GUEST_INVITE_COOKIE)?.value).toBeTruthy();
    expect(validateBody.data).toEqual(
      expect.objectContaining({
        valid: true,
        code: 'RIVERA26',
        guestName: 'Alex Rivera',
        email: 'alex@example.com',
        bootstrap: expect.objectContaining({
          householdName: 'The Rivera Household',
          address: expect.objectContaining({ addressLine1: '100 Lake Shore Dr' }),
          rsvpDraft: MOCK_INVITATION_ROW.extraFields.rsvpDraft,
          schedule: expect.objectContaining({
            events: [expect.objectContaining({ id: 'se-welcome' })],
          }),
        }),
      })
    );

    // InvitationCode queried once despite subEventService + householdProfile running afterward
    expect(mockInvitationFindUnique).toHaveBeenCalledTimes(1);
    expect(mockMemberFindMany).toHaveBeenCalledTimes(1);
    expect(mockSubEventFindMany).toHaveBeenCalledTimes(1);
    expect(mockAppConfigFindUnique).toHaveBeenCalledTimes(1);

    // GET /api/schedule includes invitationCode for homepage timeline -> RSVP drawer state forwarding
    const issuedCookie = validateRes.cookies.get(GUEST_INVITE_COOKIE)!.value;
    const schedRes = await getSchedule(
      new NextRequest('http://localhost:3000/api/schedule', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${issuedCookie}` },
      }),
      {}
    );
    const schedBody = await schedRes.json();
    expect(schedBody.isGuest).toBe(true);
    expect(schedBody.invitationCode).toBe('RIVERA26');
  });

  it('parses JSON-string extraFields and supports non-hydrated fallback in buildGuestWorkspaceBootstrap', async () => {
    const { buildGuestWorkspaceBootstrap } = await import('@/lib/guestPortalBootstrap');

    // Direct call outside runWithRequestContext exercises non-hydrated service fallbacks
    const fallbackSnapshot = await buildGuestWorkspaceBootstrap('rivera26');
    expect(fallbackSnapshot.householdName).toBe('The Rivera Household');
    expect(fallbackSnapshot.rsvpDraft).toEqual(MOCK_INVITATION_ROW.extraFields.rsvpDraft);
    expect(fallbackSnapshot.schedule.plusOneAllocations).toBe(1);

    // Hydrated call with stringified JSON extraFields
    mockInvitationFindUnique.mockResolvedValueOnce({
      ...MOCK_INVITATION_ROW,
      extraFields: JSON.stringify(MOCK_INVITATION_ROW.extraFields),
    });
    const inviteToken = await signGuestInviteSessionToken({
      code: 'RIVERA26',
      guestName: 'Alex Rivera',
    });
    const res = await getGuestSession(
      new NextRequest('http://localhost:3000/api/guest/session?bootstrap=true', {
        headers: { cookie: `${GUEST_INVITE_COOKIE}=${inviteToken}` },
      }),
      {}
    );
    const body = await res.json();
    expect(body.data.bootstrap.rsvpDraft).toEqual(MOCK_INVITATION_ROW.extraFields.rsvpDraft);
  });
});
