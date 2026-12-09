import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { buildGuestWorkspaceBootstrap } from '@/lib/guestPortalBootstrap';
import type { HomepageScheduleSessionSnapshot } from '@/types/guestBootstrap';

const mockGuestPortalClientSpy = jest.fn(
  (_props?: { preloadedSession?: HomepageScheduleSessionSnapshot | null }) => (
    <div data-testid="guest-portal-client">Guest Portal Client</div>
  )
);

jest.mock('@/core/auth/guest.server', () => ({
  isGuestRequest: jest.fn(),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  getGuestInviteSession: jest.fn(),
}));

jest.mock('@/lib/guestPortalBootstrap', () => ({
  buildGuestWorkspaceBootstrap: jest.fn(),
}));

jest.mock('../GuestPortalClient', () => ({
  __esModule: true,
  default: (props: { preloadedSession?: HomepageScheduleSessionSnapshot | null }) =>
    mockGuestPortalClientSpy(props),
}));

import GuestAddressPage from '../page';

const mockIsGuestRequest = isGuestRequest as jest.Mock;
const mockGetGuestInviteSession = getGuestInviteSession as jest.Mock;
const mockBuildGuestWorkspaceBootstrap = buildGuestWorkspaceBootstrap as jest.Mock;

describe('/guest Server Component SSR hydration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.STATIC_EXPORT;
  });

  it('hydrates authenticated household workspace and address when invitation cookie exists', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'HOUSE2026',
      guestName: 'Alex Morgan',
    });
    mockIsGuestRequest.mockResolvedValue(true);
    mockBuildGuestWorkspaceBootstrap.mockResolvedValue({
      address: {
        addressLine1: '42 Maple Ave',
        addressLine2: 'Apt 3B',
        city: 'Portland',
        state: 'OR',
        zipCode: '97205',
        country: 'United States',
      },
      householdName: 'The Morgan Household',
      members: [
        {
          id: 'm-1',
          fullName: 'Alex Morgan',
          firstName: 'Alex',
          lastName: 'Morgan',
          role: 'PRIMARY',
          email: 'alex@example.com',
          phone: null,
          dietaryNotes: null,
          tags: [],
          displayOrder: 0,
          seatNumber: null,
        },
      ],
      rsvpDraft: null,
      schedule: {
        events: [],
        plusOneAllocations: 1,
        savedPlusOneNames: [],
        rsvpOpen: true,
        rsvpDeadlineDate: '2026-08-01',
        rsvpFormattedDeadline: 'August 1, 2026',
        timezone: 'America/Los_Angeles',
        rsvpClosedMessage: null,
        showAddToCalendar: true,
      },
    });

    const view = await GuestAddressPage();
    render(view);

    expect(screen.getByTestId('guest-portal-client')).toBeInTheDocument();
    expect(mockBuildGuestWorkspaceBootstrap).toHaveBeenCalledWith('HOUSE2026');

    const passedProps = mockGuestPortalClientSpy.mock.calls[0]?.[0];
    expect(passedProps?.preloadedSession).toMatchObject({
      isGuest: true,
      invitationCode: 'HOUSE2026',
      guestName: 'Alex Morgan',
      householdName: 'The Morgan Household',
      hasPasscodeSession: true,
      address: {
        addressLine1: '42 Maple Ave',
        city: 'Portland',
      },
    });
    expect(passedProps?.preloadedSession?.members).toHaveLength(1);
  });

  it('hydrates passcode visitor state without calling buildGuestWorkspaceBootstrap', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockIsGuestRequest.mockResolvedValue(true);

    const view = await GuestAddressPage();
    render(view);

    expect(mockBuildGuestWorkspaceBootstrap).not.toHaveBeenCalled();
    const passedProps = mockGuestPortalClientSpy.mock.calls[0]?.[0];
    expect(passedProps?.preloadedSession).toEqual({
      isGuest: false,
      invitationCode: null,
      guestName: null,
      householdName: null,
      members: [],
      rsvpDraft: null,
      schedule: null,
      hasPasscodeSession: true,
    });
  });

  it('hydrates unauthenticated visitor state without calling buildGuestWorkspaceBootstrap', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);
    mockIsGuestRequest.mockResolvedValue(false);

    const view = await GuestAddressPage();
    render(view);

    expect(mockBuildGuestWorkspaceBootstrap).not.toHaveBeenCalled();
    const passedProps = mockGuestPortalClientSpy.mock.calls[0]?.[0];
    expect(passedProps?.preloadedSession).toEqual({
      isGuest: false,
      invitationCode: null,
      guestName: null,
      householdName: null,
      members: [],
      rsvpDraft: null,
      schedule: null,
      hasPasscodeSession: false,
    });
  });

  it('skips server cookie and bootstrap reads during STATIC_EXPORT builds', async () => {
    const prevStaticExport = process.env.STATIC_EXPORT;
    process.env.STATIC_EXPORT = 'true';
    try {
      const view = await GuestAddressPage();
      render(view);

      expect(screen.getByTestId('guest-portal-client')).toBeInTheDocument();
      expect(mockGetGuestInviteSession).not.toHaveBeenCalled();
      expect(mockIsGuestRequest).not.toHaveBeenCalled();
      expect(mockBuildGuestWorkspaceBootstrap).not.toHaveBeenCalled();

      const passedProps = mockGuestPortalClientSpy.mock.calls[0]?.[0];
      expect(passedProps?.preloadedSession).toBeUndefined();
    } finally {
      if (prevStaticExport === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStaticExport;
      }
    }
  });
});
