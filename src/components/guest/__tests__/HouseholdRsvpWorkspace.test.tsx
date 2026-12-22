import { Profiler } from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { HouseholdRsvpWorkspace } from '../HouseholdRsvpWorkspace';
import { WorkspaceEventCard } from '../rsvp-workspace/WorkspaceEventCard';
import {
  deriveMemberDietaryBadges,
  formatRoleLabel,
} from '../rsvp-workspace/helpers';
import GuestPortalClient from '@/app/guest/GuestPortalClient';
import { ThemeProvider } from '@/components/ThemeProvider';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { clearAllGuestSurfaceDirty } from '@/utils/guestDraftSync';

expect.extend(toHaveNoViolations);

describe('HouseholdRsvpWorkspace formatting helpers', () => {
  it('formats role labels across adult, child, and plus-one household roles', () => {
    expect(formatRoleLabel('PRIMARY')).toBe('Primary Adult');
    expect(formatRoleLabel('PARTNER')).toBe('Partner');
    expect(formatRoleLabel('CHILD')).toBe('Child');
    expect(formatRoleLabel('PLUS_ONE')).toBe('Plus-One');
  });

  it('derives deduplicated dietary badges across child, adult, and plus-one roles', () => {
    expect(
      deriveMemberDietaryBadges(
        ['Kids Meal', 'Other', 'Nut-Free', ' kids-meal '],
        'Tree nut allergy and lactose intolerance',
        'CHILD'
      )
    ).toEqual(['Nut-Free', 'Dairy-Free']);

    expect(
      deriveMemberDietaryBadges(
        ['Kids Meal', 'Kosher', 'kosher'],
        'Celiac gluten-free, vegan, and shellfish allergy',
        'PRIMARY'
      )
    ).toEqual(['Kids Meal', 'Kosher', 'Gluten-Free', 'Vegan', 'Shellfish-Free']);

    expect(
      deriveMemberDietaryBadges(undefined, 'Vegetarian diet', 'PARTNER')
    ).toEqual(['Vegetarian']);

    expect(deriveMemberDietaryBadges(undefined, null, 'PLUS_ONE')).toEqual([]);
    expect(
      deriveMemberDietaryBadges(['Halal'], 'Peanut allergy', 'PLUS_ONE')
    ).toEqual(['Halal', 'Nut-Free']);
  });
});

const mockFetch = jest.fn();

const BASE_RELATIONAL_SCHEDULE_RESPONSE = {
  success: true,
  guestName: 'Alex Rivera',
  plusOneAllocations: 1,
  rsvpOpen: true,
  rsvpDeadlineDate: '2026-10-01',
  rsvpFormattedDeadline: 'October 1, 2026',
  timezone: 'UTC',
  householdMembers: [
    {
      id: 'm-primary',
      fullName: 'Alex Rivera',
      role: 'PRIMARY' as const,
      email: 'alex@example.com',
      phone: null,
      dietaryNotes: 'Gluten-Free',
      tags: [],
      displayOrder: 0,
    },
    {
      id: 'm-plusone',
      fullName: 'Plus-One #1',
      role: 'PLUS_ONE' as const,
      email: null,
      phone: null,
      dietaryNotes: '',
      tags: [],
      displayOrder: 1,
    },
  ],
  data: [
    {
      id: 'se-welcome',
      title: 'Welcome Drinks',
      startTime: '2026-10-16T22:00:00.000Z',
      endTime: '2026-10-17T00:00:00.000Z',
      category: 'Welcome',
      locationName: 'Harbor Patio',
      location: '100 Pier Way',
      attireRules: 'Smart Casual',
      description: 'Cocktails by the water.',
      isPrivate: true,
      isReadOnly: false,
      mealOptions: [],
      customQuestions: [],
      userRsvp: null,
    },
    {
      id: 'se-reception',
      title: 'Reception Dinner',
      startTime: '2026-10-17T22:00:00.000Z',
      endTime: '2026-10-18T03:00:00.000Z',
      category: 'Reception',
      locationName: 'Grand Ballroom',
      location: '200 Main Ave',
      attireRules: 'Black Tie Optional',
      description: 'Plated dinner & dancing.',
      isPrivate: false,
      isReadOnly: false,
      mealOptions: [
        {
          id: 'meal-salmon',
          label: 'Pan-Seared King Salmon',
          description: 'Wild King salmon with Meyer lemon beurre blanc and charred asparagus.',
          dietaryTags: ['GF'],
        },
        {
          id: 'meal-risotto',
          label: 'Wild Mushroom Risotto',
          description: 'Arborio rice finished with black truffle oil and aged parmesan.',
          dietaryTags: ['V', 'GF'],
        },
      ],
      customQuestions: [],
      userRsvp: null,
    },
  ],
};

describe('HouseholdRsvpWorkspace & GuestPortalClient unified draft sync', () => {
  beforeEach(() => {
    global.fetch = mockFetch;
    mockFetch.mockReset();
    window.sessionStorage.clear();
    clearAllGuestSurfaceDirty();
  });

  afterEach(() => {
    jest.useRealTimers();
    act(() => {
      clearAllGuestSurfaceDirty();
    });
  });

  it('mounts 100% of invited sub-events simultaneously, displays selectedMealObj.description beneath chosen entrées, and passes jest-axe', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
    });

    const { container } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="RIVERA26"
          guestName="Alex Rivera"
          householdName="The Rivera Household"
        />
      </ToastProvider>
    );

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '1. Household Party & Standing Allergies' })
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '2. All Invited Events' })).toBeInTheDocument();
    expect(screen.getByText('2 Events')).toBeInTheDocument();

    // Both invited events across different categories are mounted simultaneously
    expect(screen.getByTestId('rsvp-card-se-welcome')).toBeInTheDocument();
    expect(screen.getByTestId('rsvp-card-se-reception')).toBeInTheDocument();

    // Placeholder "Plus-One #1" is scrubbed from the companion full name input
    const companionInput = screen.getByLabelText(/Companion Full Name/i) as HTMLInputElement;
    expect(companionInput.value).toBe('');

    // Mark Alex Rivera as Attending Reception Dinner and select Salmon entrée
    const receptionAlexRow = screen.getByTestId('rsvp-member-row-se-reception-m-primary');
    fireEvent.click(within(receptionAlexRow).getByRole('radio', { name: 'Attending' }));

    const mealSelect = within(receptionAlexRow).getByLabelText(
      /Entrée selection for Alex Rivera at Reception Dinner/i
    );
    fireEvent.change(mealSelect, { target: { value: 'meal-salmon' } });

    // Meal description renders directly beneath the selected entrée
    const mealDesc = screen.getByTestId('rsvp-meal-description-se-reception-m-primary');
    expect(mealDesc).toHaveTextContent(
      'Wild King salmon with Meyer lemon beurre blanc and charred asparagus.'
    );

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();
  });

  it('displays an event-named rose alert banner and focuses the first invalid control when attendance or required entrée is missing', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
    });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="RIVERA26" guestName="Alex Rivera" />
      </ToastProvider>
    );

    await screen.findByTestId('household-rsvp-workspace');

    // Submit immediately while Welcome Drinks & Reception Dinner attendance radios are unanswered
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

    const banner = await screen.findByTestId('rsvp-workspace-error-banner');
    expect(banner).toHaveTextContent(/Welcome Drinks/i);
    expect(banner).toHaveTextContent(/Reception Dinner/i);

    // Focus moves to the first invalid attendance radio inside Welcome Drinks
    const welcomeAlexRow = screen.getByTestId('rsvp-member-row-se-welcome-m-primary');
    const welcomeAlexRadiogroup = within(welcomeAlexRow).getByRole('radiogroup', {
      name: /Attendance for Alex Rivera at Welcome Drinks/i,
    });
    const welcomeAlexErrorId = welcomeAlexRadiogroup.getAttribute('aria-describedby');
    expect(welcomeAlexErrorId).toBeTruthy();
    expect(document.getElementById(welcomeAlexErrorId!)).toHaveTextContent(
      /Please select Attending or Declined/i
    );
    const firstAttendingRadio = within(welcomeAlexRow).getByRole('radio', { name: 'Attending' });
    await waitFor(() => {
      expect(document.activeElement).toBe(firstAttendingRadio);
    });

    // Answer Welcome Drinks (Alex Attending, Plus-One Declined) and Reception Dinner (Alex Attending without meal, Plus-One Declined)
    fireEvent.click(firstAttendingRadio);
    fireEvent.click(
      within(screen.getByTestId('rsvp-member-row-se-welcome-m-plusone')).getByRole('radio', {
        name: 'Declined',
      })
    );
    const receptionAlexRow = screen.getByTestId('rsvp-member-row-se-reception-m-primary');
    fireEvent.click(within(receptionAlexRow).getByRole('radio', { name: 'Attending' }));
    fireEvent.click(
      within(screen.getByTestId('rsvp-member-row-se-reception-m-plusone')).getByRole('radio', {
        name: 'Declined',
      })
    );

    // Submit again -> Reception Dinner entrée select is invalid and receives focus
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

    const updatedBanner = await screen.findByTestId('rsvp-workspace-error-banner');
    expect(updatedBanner).toHaveTextContent(/Reception Dinner/i);

    const mealSelect = within(receptionAlexRow).getByLabelText(
      /Entrée selection for Alex Rivera at Reception Dinner/i
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(mealSelect);
    });
  });

  it('rejects placeholder and blank plus-one names across non-plated events, focuses Companion Full Name, and submits partyMembers + RSVPs once real name is entered', async () => {
    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
        };
      }
      if (url.includes('/api/rsvp/draft')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { rsvpDraft: { updatedAt: new Date().toISOString() } },
          }),
        };
      }
      if (url.includes('/api/rsvp') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: body.rsvps.map((r: any, idx: number) => ({
              id: `saved-${idx}`,
              ...r,
            })),
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="RIVERA26" guestName="Alex Rivera" />
      </ToastProvider>
    );

    await screen.findByTestId('household-rsvp-workspace');

    // Mark everyone Attending on non-plated Welcome Drinks, and Declined on Reception Dinner
    fireEvent.click(
      within(screen.getByTestId('rsvp-member-row-se-welcome-m-primary')).getByRole('radio', {
        name: 'Attending',
      })
    );
    fireEvent.click(
      within(screen.getByTestId('rsvp-member-row-se-welcome-m-plusone')).getByRole('radio', {
        name: 'Attending',
      })
    );
    fireEvent.click(
      within(screen.getByTestId('rsvp-member-row-se-reception-m-primary')).getByRole('radio', {
        name: 'Declined',
      })
    );
    fireEvent.click(
      within(screen.getByTestId('rsvp-member-row-se-reception-m-plusone')).getByRole('radio', {
        name: 'Declined',
      })
    );

    const companionInput = screen.getByLabelText(/Companion Full Name/i);

    // 1. Blank companion name on non-plated Welcome Drinks is blocked and focuses #party-companion-name-m-plusone
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));
    expect(await screen.findByTestId('rsvp-workspace-error-banner')).toHaveTextContent(
      /Welcome Drinks/i
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(companionInput);
    });

    // 2. Placeholder "Plus-One #1" is also blocked
    fireEvent.change(companionInput, { target: { value: 'Plus-One #1' } });
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));
    expect(await screen.findByTestId('rsvp-workspace-error-banner')).toHaveTextContent(
      /Plus-One companion/i
    );

    // 3. Real full name "Jordan Taylor" submits partyMembers + all RSVPs in one POST /api/rsvp call
    fireEvent.change(companionInput, { target: { value: 'Jordan Taylor' } });
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

    await waitFor(() => {
      const postCalls = mockFetch.mock.calls.filter(
        ([u, opts]) => String(u).includes('/api/rsvp') && !String(u).includes('/draft') && opts?.method === 'POST'
      );
      expect(postCalls).toHaveLength(1);
      const sentPayload = JSON.parse(String(postCalls[0][1].body));
      expect(sentPayload.partyMembers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'm-plusone', fullName: 'Jordan Taylor' }),
        ])
      );
      expect(sentPayload.rsvps).toHaveLength(2);
    });
  });

  it('keeps pending events as pending when editing standing allergies or event dietaryNotes', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
    });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="RIVERA26" guestName="Alex Rivera" />
      </ToastProvider>
    );

    await screen.findByTestId('household-rsvp-workspace');

    // Edit primary guest's standing allergies and Welcome Drinks event catering note without choosing Attending/Declined
    const partyRail = screen.getByTestId('household-party-rail');
    const standingDietaryInputs = within(partyRail).getAllByLabelText(
      /Standing Allergies & Dietary Notes/i
    );
    fireEvent.change(standingDietaryInputs[0], { target: { value: 'Severe peanut allergy' } });

    const welcomeCard = screen.getByTestId('rsvp-card-se-welcome');
    const eventNoteInput = within(welcomeCard).getByLabelText(
      /Event-Specific Catering Note/i
    );
    fireEvent.change(eventNoteInput, { target: { value: 'Mocktails preferred' } });

    // Attendance counter remains 0 of 2 Attending and neither Attending nor Declined radio is checked
    expect(screen.getByTestId('rsvp-attending-counter-se-welcome')).toHaveTextContent(
      '0 of 2 Attending'
    );
    const welcomeAlexRow = screen.getByTestId('rsvp-member-row-se-welcome-m-primary');
    expect(within(welcomeAlexRow).getByRole('radio', { name: 'Attending' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(within(welcomeAlexRow).getByRole('radio', { name: 'Declined' })).toHaveAttribute(
      'aria-checked',
      'false'
    );
  });

  it('auto-saves drafts to sessionStorage + PATCH /api/rsvp/draft, hydrates server drafts across sessions, guards dirty Switch Household, and tolerates sessionStorage SecurityError', async () => {
    jest.useFakeTimers();
    let serverSavedDraft: any = null;

    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/guest/session') && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              code: 'RIVERA26',
              guestName: 'Alex Rivera',
            },
          }),
        };
      }
      if (url.includes('/api/guest/address') && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              code: 'RIVERA26',
              guestName: 'Alex Rivera',
              householdName: 'The Rivera Household',
              addressLine1: '100 Lake Shore Dr',
              addressLine2: '',
              city: 'Chicago',
              state: 'IL',
              zipCode: '60611',
              country: 'United States',
              plusOneAllocations: 1,
              plusOneNames: [],
              members: BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers,
              rsvpDraft: serverSavedDraft,
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
            rsvpDraft: serverSavedDraft,
          }),
        };
      }
      if (url.includes('/api/rsvp/draft') && init?.method === 'PATCH') {
        const patch = JSON.parse(String(init.body));
        serverSavedDraft = {
          ...(serverSavedDraft || {}),
          ...patch,
          updatedAt: '2026-07-01T12:00:00.000Z',
        };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { rsvpDraft: serverSavedDraft },
          }),
        };
      }
      if (url.includes('/api/guest/session') && init?.method === 'DELETE') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    const { unmount } = render(
      <ToastProvider>
        <GuestPortalClient />
      </ToastProvider>
    );

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();

    // Save Mailing Address button is disabled when clean (Req 8)
    const saveAddressBtn = screen.getByRole('button', { name: /Save Mailing Address/i });
    expect(saveAddressBtn).toBeDisabled();

    // Select Attending for Alex on Welcome Drinks -> triggers sessionStorage + debounced PATCH /api/rsvp/draft
    const welcomeAlexRow = screen.getByTestId('rsvp-member-row-se-welcome-m-primary');
    fireEvent.click(within(welcomeAlexRow).getByRole('radio', { name: 'Attending' }));

    await act(async () => {
      jest.advanceTimersByTime(750);
    });

    await waitFor(() => {
      expect(serverSavedDraft?.events?.['se-welcome']).toBeDefined();
    });
    expect(await screen.findByTestId('rsvp-draft-sync-badge')).toHaveTextContent(
      /Draft auto-saved/i
    );

    // Clicking Switch Household while dirty opens confirmation modal instead of immediately logging out
    fireEvent.click(screen.getByRole('button', { name: /Switch Household/i }));
    expect(
      await screen.findByText(/Switch households and clear unsubmitted local changes\?/i)
    ).toBeInTheDocument();

    // Cancel keeps the household signed in
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(
        screen.queryByText(/Switch households and clear unsubmitted local changes\?/i)
      ).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('household-rsvp-workspace')).toBeInTheDocument();

    // Simulate opening on a second device / private-browsing window where sessionStorage is empty AND throws SecurityError on setItem
    unmount();
    window.sessionStorage.clear();
    const setItemSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError / Private Browsing', 'SecurityError');
    });

    try {
      render(
        <ToastProvider>
          <GuestPortalClient />
        </ToastProvider>
      );

      expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();

      // Hydrated from serverSavedDraft even with empty/throwing sessionStorage!
      expect(await screen.findByTestId('rsvp-draft-sync-badge')).toHaveTextContent(
        /Draft restored/i
      );
      const restoredWelcomeRow = screen.getByTestId('rsvp-member-row-se-welcome-m-primary');
      expect(within(restoredWelcomeRow).getByRole('radio', { name: 'Attending' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it('hands off focus to the first party rail input and preserves unsaved event RSVP selections when Save Party Details unmounts', async () => {
    let scheduleFetchCount = 0;

    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/guest/session') && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              code: 'RIVERA26',
              guestName: 'Alex Rivera',
            },
          }),
        };
      }
      if (url.includes('/api/guest/address') && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              code: 'RIVERA26',
              guestName: 'Alex Rivera',
              householdName: 'The Rivera Household',
              addressLine1: '100 Lake Shore Dr',
              addressLine2: '',
              city: 'Chicago',
              state: 'IL',
              zipCode: '60611',
              country: 'United States',
              members: BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers,
            },
          }),
        };
      }
      if (url.includes('/api/guest/address') && init?.method === 'PUT') {
        const payload = JSON.parse(String(init.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              code: 'RIVERA26',
              guestName: 'Alex Rivera',
              householdName: 'The Rivera Household',
              members: payload.members ?? BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers,
            },
          }),
        };
      }
      if (url.includes('/api/schedule')) {
        scheduleFetchCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    render(
      <ToastProvider>
        <GuestPortalClient />
      </ToastProvider>
    );

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
    expect(scheduleFetchCount).toBe(1);

    // Toggle an unsaved event RSVP in the right column before saving party details
    const welcomeAlexRow = screen.getByTestId('rsvp-member-row-se-welcome-m-primary');
    fireEvent.click(within(welcomeAlexRow).getByRole('radio', { name: 'Attending' }));

    // Edit primary guest standing allergies in the party rail
    const partyRail = screen.getByTestId('household-party-rail');
    const firstDietaryInput = within(partyRail).getAllByLabelText(
      /Standing Allergies & Dietary Notes/i
    )[0];
    fireEvent.change(firstDietaryInput, { target: { value: 'Vegetarian, Nut-Free' } });

    const saveRosterBtn = await screen.findByTestId('save-party-roster-button');
    saveRosterBtn.focus();
    expect(document.activeElement).toBe(saveRosterBtn);

    fireEvent.click(saveRosterBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('save-party-roster-button')).not.toBeInTheDocument();
    });

    // Focus deterministically transfers to the first party rail input instead of falling to document.body
    expect(document.activeElement).toBe(firstDietaryInput);
    expect(document.activeElement).not.toBe(document.body);

    // Self-triggered notifyGuestSessionChanged did not refetch /api/schedule or wipe unsaved event RSVP toggles
    expect(scheduleFetchCount).toBe(1);
    expect(within(welcomeAlexRow).getByRole('radio', { name: 'Attending' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
  });

  it('hydrates /guest in 1 bootstrap request without rendering rsvp-workspace-loading or calling /api/guest/address or /api/schedule', async () => {
    const bootstrapPayload = {
      address: {
        addressLine1: '450 Magnificent Mile',
        addressLine2: 'Suite 8',
        city: 'Chicago',
        state: 'IL',
        zipCode: '60611',
        country: 'United States',
      },
      householdName: 'The Rivera Household',
      members: BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers,
      rsvpDraft: {
        updatedAt: '2026-07-01T12:00:00.000Z',
        events: {
          'se-welcome': {
            status: 'attending',
            plusOneCount: 0,
            dietaryNotes: '',
            memberRsvps: [
              { householdMemberId: 'm-primary', status: 'attending', mealOptionId: null },
              { householdMemberId: 'm-plusone', status: 'declined', mealOptionId: null },
            ],
          },
        },
      },
      schedule: {
        events: BASE_RELATIONAL_SCHEDULE_RESPONSE.data,
        plusOneAllocations: 1,
        savedPlusOneNames: [],
        rsvpOpen: true,
        rsvpDeadlineDate: '2026-10-01',
        rsvpFormattedDeadline: 'October 1, 2026',
        timezone: 'UTC',
        rsvpClosedMessage: null,
        showAddToCalendar: true,
      },
    };

    mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/guest/session?bootstrap=1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              isVerified: true,
              invitationCode: 'RIVERA26',
              code: 'RIVERA26',
              guestName: 'Alex Rivera',
              hasPasscodeSession: true,
              bootstrap: bootstrapPayload,
            },
          }),
        };
      }
      throw new Error(`Unexpected network request: ${url}`);
    });

    const { queryByTestId } = render(
      <ToastProvider>
        <GuestPortalClient />
      </ToastProvider>
    );

    expect(queryByTestId('rsvp-workspace-loading')).not.toBeInTheDocument();

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
    expect(queryByTestId('rsvp-workspace-loading')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('450 Magnificent Mile')).toBeInTheDocument();
    expect(screen.getByTestId('rsvp-card-se-welcome')).toBeInTheDocument();
    expect(screen.getByTestId('rsvp-card-se-reception')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('rsvp-member-row-se-welcome-m-primary')).getByRole('radio', {
        name: 'Attending',
      })
    ).toHaveAttribute('aria-checked', 'true');

    const calledUrls = mockFetch.mock.calls.map((c) => String(c[0]));
    expect(calledUrls).toEqual(['/api/guest/session?bootstrap=1']);
  });

  it('hydrates /guest?code= in 1 validate-code?bootstrap=1 request and prefers newer sessionStorage draft over older server rsvpDraft', async () => {
    window.history.pushState({}, '', '/guest?code=RIVERA26');
    window.sessionStorage.setItem(
      'wedding_guest_address_draft_RIVERA26',
      JSON.stringify({
        updatedAt: '2026-08-10T10:00:00.000Z',
        address: {
          addressLine1: '999 Newer Local Session Ave',
          city: 'Evanston',
        },
      })
    );

    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/registry/validate-code?bootstrap=1') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              valid: true,
              code: 'RIVERA26',
              guestName: 'Alex Rivera',
              bootstrap: {
                address: {
                  addressLine1: '100 Server Baseline St',
                  addressLine2: '',
                  city: 'Chicago',
                  state: 'IL',
                  zipCode: '60611',
                  country: 'United States',
                },
                householdName: 'The Rivera Household',
                members: BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers,
                rsvpDraft: {
                  updatedAt: '2026-07-01T12:00:00.000Z',
                  address: {
                    addressLine1: '200 Older Server Draft St',
                  },
                },
                schedule: {
                  events: BASE_RELATIONAL_SCHEDULE_RESPONSE.data,
                  plusOneAllocations: 1,
                  savedPlusOneNames: [],
                  rsvpOpen: true,
                  rsvpDeadlineDate: '2026-10-01',
                  rsvpFormattedDeadline: 'October 1, 2026',
                  timezone: 'UTC',
                  rsvpClosedMessage: null,
                  showAddToCalendar: true,
                },
              },
            },
          }),
        };
      }
      throw new Error(`Unexpected network request: ${url}`);
    });

    render(
      <ToastProvider>
        <GuestPortalClient />
      </ToastProvider>
    );

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
    expect(screen.queryByTestId('rsvp-workspace-loading')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('999 Newer Local Session Ave')).toBeInTheDocument();

    const calledUrls = mockFetch.mock.calls.map((c) => String(c[0]));
    expect(calledUrls).toEqual(['/api/registry/validate-code?bootstrap=1']);
    window.history.pushState({}, '', '/guest');
  });

  it('commits once per keystroke with zero render-phase JSON.stringify calls and reuses cached Intl.DateTimeFormat instances across 6x6 events and 20 keystrokes', async () => {
    jest.useFakeTimers();
    const dateTimeFormatSpy = jest.spyOn(Intl, 'DateTimeFormat');

    const sixMembers = Array.from({ length: 6 }, (_, idx) => ({
      id: `m-${idx}`,
      fullName: idx === 5 ? 'Plus-One #1' : `Member ${idx + 1}`,
      firstName: idx === 5 ? '' : 'Member',
      lastName: idx === 5 ? '' : `${idx + 1}`,
      role: (idx === 0 ? 'PRIMARY' : idx === 5 ? 'PLUS_ONE' : 'PARTNER') as
        | 'PRIMARY'
        | 'PLUS_ONE'
        | 'PARTNER',
      email: idx === 0 ? 'member1@example.com' : null,
      phone: null,
      dietaryNotes: '',
      seatNumber: null,
      tags: [],
      displayOrder: idx,
    }));

    const sixEvents = Array.from({ length: 6 }, (_, idx) => ({
      id: `se-${idx}`,
      title: `Event ${idx + 1}`,
      startTime: `2026-10-${String(15 + idx).padStart(2, '0')}T18:00:00.000Z`,
      endTime: `2026-10-${String(15 + idx).padStart(2, '0')}T21:00:00.000Z`,
      category: 'Celebration',
      locationName: `Venue ${idx + 1}`,
      location: `${100 + idx} Harbor Way`,
      attireRules: 'Cocktail',
      description: 'Celebration event.',
      isPrivate: false,
      isReadOnly: false,
      mealOptions: [
        { id: 'meal-a', label: 'Herb Chicken', description: '', dietaryTags: ['GF'] },
        { id: 'meal-b', label: 'Truffle Pasta', description: '', dietaryTags: ['V'] },
      ],
      customQuestions: [],
      userRsvp: null,
    }));

    mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/rsvp/draft')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { rsvpDraft: { updatedAt: '2026-08-01T00:00:00.000Z' } },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    let commitCount = 0;
    const stringifySpy = jest.spyOn(JSON, 'stringify');

    try {
      render(
        <ToastProvider>
          <Profiler
            id="workspace-profiler"
            onRender={() => {
              commitCount += 1;
            }}
          >
            <HouseholdRsvpWorkspace
              invitationCode="PERF26"
              guestName="Member 1"
              householdName="Perf Household"
              initialMembers={sixMembers}
              initialSchedule={{
                events: sixEvents,
                plusOneAllocations: 1,
                savedPlusOneNames: [],
                rsvpOpen: true,
                rsvpDeadlineDate: '2026-10-01',
                rsvpFormattedDeadline: 'October 1, 2026',
                timezone: 'America/New_York',
                rsvpClosedMessage: null,
                showAddToCalendar: true,
              }}
            />
          </Profiler>
        </ToastProvider>
      );

      expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();

      // Formatting 6 events with start + end times allocates at most 2 cached Intl.DateTimeFormat instances
      expect(dateTimeFormatSpy.mock.calls.length).toBeLessThanOrEqual(2);
      dateTimeFormatSpy.mockClear();

      const partyRail = screen.getByTestId('household-party-rail');
      const primaryDietaryInput = within(partyRail).getAllByLabelText(
        /Standing Allergies & Dietary Notes/i
      )[0];
      const companionNameInput = screen.getByLabelText(/Companion Full Name/i);
      const firstEventNoteInput = within(screen.getByTestId('rsvp-card-se-0')).getByLabelText(
        /Event-Specific Catering Note/i
      );

      commitCount = 0;
      stringifySpy.mockClear();

      // 20 rapid keystrokes across standing dietary, companion fullName, and event catering note
      for (let i = 1; i <= 8; i += 1) {
        fireEvent.change(primaryDietaryInput, {
          target: { value: 'Gluten-Free'.slice(0, i) },
        });
      }
      for (let i = 1; i <= 6; i += 1) {
        fireEvent.change(companionNameInput, {
          target: { value: 'Jordan'.slice(0, i) },
        });
      }
      for (let i = 1; i <= 6; i += 1) {
        fireEvent.change(firstEventNoteInput, {
          target: { value: 'No ice'.slice(0, i) },
        });
      }

      // Exactly 1 commit per keystroke, 0 JSON.stringify calls before debounce timers fire, and 0 new formatter allocations
      expect(commitCount).toBe(20);
      expect(stringifySpy).not.toHaveBeenCalled();
      expect(dateTimeFormatSpy).not.toHaveBeenCalled();

      // Advancing past 120ms persists sessionStorage without triggering any React commit
      const commitsBeforeSessionFlush = commitCount;
      act(() => {
        jest.advanceTimersByTime(150);
      });
      expect(commitCount).toBe(commitsBeforeSessionFlush);
      expect(window.sessionStorage.getItem('wedding_rsvp_workspace_draft_PERF26')).toBeTruthy();
    } finally {
      stringifySpy.mockRestore();
      dateTimeFormatSpy.mockRestore();
    }
  });

  it('isolates mailing-address keystrokes in GuestPortalClient so HouseholdRsvpWorkspace skips rendering completely', async () => {
    jest.useFakeTimers();

    const bootstrapPayload = {
      address: {
        addressLine1: '100 Main St',
        addressLine2: '',
        city: 'Chicago',
        state: 'IL',
        zipCode: '60611',
        country: 'United States',
      },
      householdName: 'The Rivera Household',
      members: BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers,
      rsvpDraft: null,
      schedule: {
        events: BASE_RELATIONAL_SCHEDULE_RESPONSE.data,
        plusOneAllocations: 1,
        savedPlusOneNames: [],
        rsvpOpen: true,
        rsvpDeadlineDate: '2026-10-01',
        rsvpFormattedDeadline: 'October 1, 2026',
        timezone: 'UTC',
        rsvpClosedMessage: null,
        showAddToCalendar: true,
      },
    };

    mockFetch.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/guest/session?bootstrap=1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              status: 'invitation',
              isVerified: true,
              invitationCode: 'RIVERA26',
              code: 'RIVERA26',
              guestName: 'Alex Rivera',
              hasPasscodeSession: true,
              bootstrap: bootstrapPayload,
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    let portalCommits = 0;
    const stringifySpy = jest.spyOn(JSON, 'stringify');

    try {
      render(
        <ToastProvider>
          <Profiler
            id="portal-profiler"
            onRender={() => {
              portalCommits += 1;
            }}
          >
            <GuestPortalClient />
          </Profiler>
        </ToastProvider>
      );

      expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();

      const addressLine1 = screen.getByLabelText(/Address Line 1/i);
      const cityInput = screen.getByLabelText(/^City$/i);

      portalCommits = 0;
      stringifySpy.mockClear();

      fireEvent.change(addressLine1, { target: { value: '101 Main St' } });
      fireEvent.change(addressLine1, { target: { value: '102 Main St' } });
      fireEvent.change(addressLine1, { target: { value: '103 Main St' } });
      fireEvent.change(cityInput, { target: { value: 'Evanst' } });
      fireEvent.change(cityInput, { target: { value: 'Evansto' } });
      fireEvent.change(cityInput, { target: { value: 'Evanston' } });

      // Single commit per address keystroke and zero render-phase JSON.stringify calls
      expect(portalCommits).toBe(6);
      expect(stringifySpy).not.toHaveBeenCalled();
    } finally {
      stringifySpy.mockRestore();
    }
  });

  it('returns empty date labels for invalid timezones and cancels pending 120ms/600ms draft timers on submit', async () => {
    jest.useFakeTimers();

    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/rsvp') && !url.includes('/draft') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: body.rsvps.map((r: any, idx: number) => ({ id: `saved-${idx}`, ...r })),
          }),
        };
      }
      if (url.includes('/api/rsvp/draft')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { rsvpDraft: { updatedAt: '2026-08-01T00:00:00.000Z' } },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="TZTEST26"
          guestName="Alex Rivera"
          initialMembers={[
            {
              ...BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers[0],
              firstName: 'Alex',
              lastName: 'Rivera',
              seatNumber: null,
            },
          ]}
          initialSchedule={{
            events: [BASE_RELATIONAL_SCHEDULE_RESPONSE.data[0]],
            plusOneAllocations: 0,
            savedPlusOneNames: [],
            rsvpOpen: true,
            rsvpDeadlineDate: '2026-10-01',
            rsvpFormattedDeadline: 'October 1, 2026',
            timezone: 'Invalid/Not_A_Real_Timezone',
            rsvpClosedMessage: null,
            showAddToCalendar: true,
          }}
        />
      </ToastProvider>
    );

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
    const welcomeCard = screen.getByTestId('rsvp-card-se-welcome');
    expect(welcomeCard).toHaveTextContent('Harbor Patio — 100 Pier Way · Smart Casual');

    // Mark Attending (starts 120ms sessionStorage and 600ms /api/rsvp/draft timers) then immediately submit
    const alexRow = screen.getByTestId('rsvp-member-row-se-welcome-m-primary');
    fireEvent.click(within(alexRow).getByRole('radio', { name: 'Attending' }));
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

    await waitFor(() => {
      expect(screen.getByTestId('rsvp-workspace-success-banner')).toBeInTheDocument();
    });

    // Advance past both 120ms and 600ms windows: cancelled timers must not repopulate sessionStorage or PATCH /api/rsvp/draft
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    expect(window.sessionStorage.getItem('wedding_rsvp_workspace_draft_TZTEST26')).toBeNull();
    const draftCalls = mockFetch.mock.calls.filter(([u]) => String(u).includes('/api/rsvp/draft'));
    expect(draftCalls).toHaveLength(0);
  });

  it('saves one event via Save Event RSVP with one member pending while another event stays pending, and Save Responded RSVPs skips untouched events', async () => {
    const postedPayloads: any[] = [];
    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
        };
      }
      if (url.includes('/api/rsvp') && !url.includes('/draft') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        postedPayloads.push(body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: body.rsvps.map((r: any, idx: number) => ({ id: `saved-${idx}`, ...r })),
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    const { container } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="PARTIAL26" guestName="Alex Rivera" />
      </ToastProvider>
    );

    await screen.findByTestId('household-rsvp-workspace');

    // Event descriptions are visible on open cards
    expect(screen.getByTestId('rsvp-event-description-se-welcome')).toHaveTextContent(
      'Cocktails by the water.'
    );
    expect(screen.getByTestId('rsvp-event-description-se-reception')).toHaveTextContent(
      'Plated dinner & dancing.'
    );

    // Undecided card disables Save Event RSVP until at least one member responds
    const saveReceptionBtn = screen.getByTestId('rsvp-save-event-se-reception');
    expect(saveReceptionBtn).toBeDisabled();

    // Mark only Alex Rivera as Attending Reception Dinner with Salmon; leave Plus-One pending and Welcome Drinks untouched
    const receptionAlexRow = screen.getByTestId('rsvp-member-row-se-reception-m-primary');
    fireEvent.click(within(receptionAlexRow).getByRole('radio', { name: 'Attending' }));
    fireEvent.change(
      within(receptionAlexRow).getByLabelText(/Entrée selection for Alex Rivera at Reception Dinner/i),
      { target: { value: 'meal-salmon' } }
    );

    expect(saveReceptionBtn).toBeEnabled();
    fireEvent.click(saveReceptionBtn);

    await waitFor(() => {
      expect(postedPayloads).toHaveLength(1);
    });

    // Only Reception Dinner is submitted, with Alex attending + Salmon and Plus-One pending
    expect(postedPayloads[0].rsvps).toHaveLength(1);
    expect(postedPayloads[0].rsvps[0]).toMatchObject({
      subEventId: 'se-reception',
      status: 'attending',
      memberRsvps: expect.arrayContaining([
        expect.objectContaining({
          householdMemberId: 'm-primary',
          status: 'attending',
          mealOptionId: 'meal-salmon',
        }),
        expect.objectContaining({
          householdMemberId: 'm-plusone',
          status: 'pending',
        }),
      ]),
    });

    // Save Responded RSVPs also submits only responded events without flagging untouched Welcome Drinks
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));
    await waitFor(() => {
      expect(postedPayloads).toHaveLength(2);
    });
    expect(postedPayloads[1].rsvps).toHaveLength(1);
    expect(postedPayloads[1].rsvps[0].subEventId).toBe('se-reception');
    expect(screen.queryByTestId('rsvp-workspace-error-banner')).not.toBeInTheDocument();

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();
  });

  it('renders event.description, locationDisplay, attireRules, customAnswers, and Household Attendance label on closed non-meal events, plus unavailable choice fallback on open events', async () => {
    const scheduleWithClosedAndStaleChoice = {
      ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
      rsvpOpen: false,
      data: [
        {
          ...BASE_RELATIONAL_SCHEDULE_RESPONSE.data[0],
          customQuestions: [
            {
              id: 'q-shuttle',
              prompt: 'Shuttle preference',
              type: 'choice',
              required: false,
              options: ['5:30 PM Bus', 'Self-drive'],
            },
          ],
          userRsvp: {
            id: 'rsvp-welcome-1',
            status: 'attending',
            plusOneCount: 0,
            plusOneNames: [],
            mealSelections: [],
            dietaryNotes: 'No peanuts',
            customAnswers: { 'q-shuttle': '5:30 PM Bus' },
            memberRsvps: [
              {
                householdMemberId: 'm-primary',
                status: 'attending',
                mealOptionId: null,
                dietaryNotes: null,
              },
              {
                householdMemberId: 'm-plusone',
                status: 'declined',
                mealOptionId: null,
                dietaryNotes: null,
              },
            ],
          },
        },
      ],
    };

    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => scheduleWithClosedAndStaleChoice,
    });

    const { container, unmount } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="CLOSED26" guestName="Alex Rivera" />
      </ToastProvider>
    );

    const closedCard = await screen.findByTestId('rsvp-readonly-se-welcome');
    expect(closedCard).toHaveTextContent('Cocktails by the water.');
    expect(closedCard).toHaveTextContent('Harbor Patio — 100 Pier Way');
    expect(closedCard).toHaveTextContent('Smart Casual');
    expect(closedCard).toHaveTextContent('Household Attendance');
    expect(closedCard).not.toHaveTextContent('Entrée Selections');
    expect(closedCard).toHaveTextContent('Shuttle preference');
    expect(closedCard).toHaveTextContent('5:30 PM Bus');

    const closedAxe = await axe(container);
    expect(closedAxe).toHaveNoViolations();
    unmount();

    // Now test open event with an unavailable choice option fallback
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        ...scheduleWithClosedAndStaleChoice,
        rsvpOpen: true,
        data: [
          {
            ...scheduleWithClosedAndStaleChoice.data[0],
            userRsvp: {
              ...scheduleWithClosedAndStaleChoice.data[0].userRsvp,
              customAnswers: { 'q-shuttle': 'Removed 4:00 PM Bus' },
            },
          },
        ],
      }),
    });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="STALE26" guestName="Alex Rivera" />
      </ToastProvider>
    );

    const openCard = await screen.findByTestId('rsvp-card-se-welcome');
    const shuttleSelect = within(openCard).getByLabelText(/Shuttle preference/i) as HTMLSelectElement;
    expect(shuttleSelect.value).toBe('Removed 4:00 PM Bus');
    expect(
      within(shuttleSelect).getByRole('option', {
        name: /Removed 4:00 PM Bus \(Unavailable — previously selected\)/i,
      })
    ).toBeInTheDocument();
  });

  it('supports per-event All Attending / All Declined bulk toggles, inline receipt card with scroll/focus handoff, Print Receipt, and dirty-state submit buttons', async () => {
    const scrollIntoViewMock = jest.fn();
    const printMock = jest.fn();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const origPrint = window.print;
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;
    Object.defineProperty(window, 'print', {
      configurable: true,
      writable: true,
      value: printMock,
    });

    try {
      mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/schedule')) {
          return {
            ok: true,
            status: 200,
            json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
          };
        }
        if (url.includes('/api/rsvp') && !url.includes('/draft') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: body.rsvps.map((r: any, idx: number) => ({ id: `saved-${idx}`, ...r })),
              emailReceipt: {
                status: 'sent',
                maskedEmail: 'a***x@example.com',
              },
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      });

      const { container } = render(
        <ToastProvider>
          <HouseholdRsvpWorkspace invitationCode="BULK26" guestName="Alex Rivera" />
        </ToastProvider>
      );

      await screen.findByTestId('household-rsvp-workspace');

      const topSubmitBtn = screen.getByTestId('rsvp-workspace-submit-all');
      const bottomSubmitBtn = screen.getByTestId('rsvp-workspace-submit-all-bottom');
      expect(topSubmitBtn).toBeEnabled();
      expect(topSubmitBtn).toHaveTextContent('Submit All RSVPs');
      expect(bottomSubmitBtn).toBeEnabled();
      expect(bottomSubmitBtn).toHaveTextContent('Submit All RSVPs');

      // Click All Attending on Welcome Drinks -> updates counter to 2 of 2 Attending in one click
      fireEvent.click(screen.getByTestId('rsvp-all-attending-se-welcome'));
      expect(screen.getByTestId('rsvp-attending-counter-se-welcome')).toHaveTextContent(
        '2 of 2 Attending'
      );

      // Click All Attending on Reception Dinner, trigger validation error for missing meals, then click All Declined -> clears errors and counter to 0
      fireEvent.click(screen.getByTestId('rsvp-all-attending-se-reception'));
      expect(screen.getByTestId('rsvp-attending-counter-se-reception')).toHaveTextContent(
        '2 of 2 Attending'
      );
      fireEvent.click(bottomSubmitBtn);
      expect(await screen.findByTestId('rsvp-workspace-error-banner')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('rsvp-all-declined-se-reception'));
      expect(screen.getByTestId('rsvp-attending-counter-se-reception')).toHaveTextContent(
        '0 of 2 Attending'
      );
      expect(screen.queryByTestId('rsvp-workspace-error-banner')).not.toBeInTheDocument();

      // Provide real name for attending plus-one on Welcome Drinks
      const plusOneCard = screen.getByTestId('household-member-card-m-plusone');
      fireEvent.change(within(plusOneCard).getByLabelText(/Full Name/i), {
        target: { value: 'Jordan Taylor' },
      });

      // Submit via bottom button
      fireEvent.click(bottomSubmitBtn);

      // Inline confirmation receipt card renders with events, masked email, and Print Receipt button
      const receiptCard = await screen.findByTestId('rsvp-workspace-success-banner');
      expect(receiptCard).toHaveTextContent('RSVP Confirmation Receipt');
      expect(receiptCard).toHaveTextContent('Confirmation email sent to a***x@example.com');
      expect(screen.getByTestId('rsvp-receipt-row-se-welcome')).toHaveTextContent('2 of 2 Attending');
      expect(screen.getByTestId('rsvp-receipt-row-se-reception')).toHaveTextContent('0 of 2 Attending');

      // Scroll and focus handoff ran
      await waitFor(() => {
        expect(scrollIntoViewMock).toHaveBeenCalled();
        expect(screen.getByTestId('rsvp-receipt-heading')).toHaveFocus();
      });

      // Print Receipt button triggers window.print
      fireEvent.click(screen.getByTestId('rsvp-receipt-print-button'));
      expect(printMock).toHaveBeenCalledTimes(1);

      // Collapsible toggle hides and shows receipt details
      fireEvent.click(screen.getByTestId('rsvp-receipt-toggle-button'));
      expect(screen.queryByTestId('rsvp-receipt-details')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('rsvp-receipt-toggle-button'));
      expect(screen.getByTestId('rsvp-receipt-details')).toBeInTheDocument();
      expect(screen.getByRole('table', { name: 'RSVP confirmation summary' })).toBeInTheDocument();

      // Both submit buttons are now disabled with All RSVPs Saved
      expect(topSubmitBtn).toBeDisabled();
      expect(topSubmitBtn).toHaveTextContent('All RSVPs Saved');
      expect(bottomSubmitBtn).toBeDisabled();
      expect(bottomSubmitBtn).toHaveTextContent('All RSVPs Saved');

      // Editing any member attendance immediately re-enables both buttons with Submit All RSVPs
      const receptionAlexRow = screen.getByTestId('rsvp-member-row-se-reception-m-primary');
      fireEvent.click(within(receptionAlexRow).getByRole('radio', { name: 'Attending' }));
      expect(topSubmitBtn).toBeEnabled();
      expect(topSubmitBtn).toHaveTextContent('Submit All RSVPs');
      expect(bottomSubmitBtn).toBeEnabled();
      expect(bottomSubmitBtn).toHaveTextContent('Submit All RSVPs');

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      Object.defineProperty(window, 'print', {
        configurable: true,
        writable: true,
        value: origPrint,
      });
    }
  });

  it('persists contact edits in drafts and RSVP submissions, validates invalid email/phone inline, and shows confirmation receipt email status', async () => {
    const scheduleWithChild = {
      ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
      householdMembers: [
        {
          id: 'm-primary',
          fullName: 'Alex Rivera',
          firstName: 'Alex',
          lastName: 'Rivera',
          role: 'PRIMARY' as const,
          email: null,
          phone: null,
          dietaryNotes: 'Vegetarian',
          tags: [],
          displayOrder: 0,
          seatNumber: null,
        },
        {
          id: 'm-child',
          fullName: 'Sam Rivera',
          firstName: 'Sam',
          lastName: 'Rivera',
          role: 'CHILD' as const,
          email: null,
          phone: null,
          dietaryNotes: '',
          tags: [],
          displayOrder: 1,
          seatNumber: null,
        },
      ],
    };

    const rsvpRequests: Array<Record<string, unknown>> = [];
    const draftRequests: Array<Record<string, unknown>> = [];

    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/rsvp/draft') && init?.method === 'PATCH') {
        const parsed = JSON.parse(String(init.body || '{}'));
        draftRequests.push(parsed);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { rsvpDraft: { updatedAt: new Date().toISOString(), ...parsed } },
          }),
        };
      }
      if (url.includes('/api/rsvp') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body || '{}'));
        rsvpRequests.push(parsed);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: parsed.rsvps.map((r: Record<string, unknown>, idx: number) => ({
              id: `saved-${idx}`,
              ...r,
            })),
            emailReceipt: {
              status: 'sent',
              maskedEmail: 'a***a@example.com',
            },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => scheduleWithChild,
      };
    });

    const { unmount } = render(
      <HouseholdRsvpWorkspace
        invitationCode="RIVERA99"
        guestName="Alex Rivera"
        householdName="Rivera Household"
        initialMembers={scheduleWithChild.householdMembers}
        initialSchedule={{
          events: scheduleWithChild.data,
          plusOneAllocations: 0,
          savedPlusOneNames: [],
          rsvpOpen: true,
          rsvpDeadlineDate: '2026-10-01',
          rsvpFormattedDeadline: 'October 1, 2026',
          rsvpClosedMessage: '',
          showAddToCalendar: true,
          timezone: 'UTC',
        }}
      />
    );

    const primaryCard = screen.getByTestId('household-member-card-m-primary');
    fireEvent.click(within(primaryCard).getByRole('button', { name: /edit contact/i }));

    // Helper copy beneath Email (Optional)
    expect(
      within(primaryCard).getByText(
        /Used for RSVP confirmation emails\. Saved automatically with your RSVPs\./i
      )
    ).toBeInTheDocument();

    const emailInput = within(primaryCard).getByLabelText(/Email \(Optional\)/i);
    const phoneInput = within(primaryCard).getByLabelText(/Phone \(Optional\)/i);

    // Choose attendance on Welcome Drinks so submission attempts are valid except for contact errors
    const welcomeCard = screen.getByTestId('rsvp-card-se-welcome');
    fireEvent.click(within(welcomeCard).getByRole('button', { name: /All Attending/i }));

    // Enter invalid email and collapse card, then attempt Save Event RSVP
    fireEvent.change(emailInput, { target: { value: 'bad-email' } });
    fireEvent.change(phoneInput, { target: { value: '123' } });
    fireEvent.click(within(primaryCard).getByRole('button', { name: /Hide Details/i }));

    fireEvent.click(within(welcomeCard).getByRole('button', { name: /Save Event RSVP/i }));

    // Submission must be blocked, card auto-expanded, inline errors shown, and draft values preserved
    await waitFor(() => {
      expect(within(primaryCard).getByText(/Invalid email address\./i)).toBeInTheDocument();
      expect(within(primaryCard).getByText(/Invalid phone number format\./i)).toBeInTheDocument();
    });
    expect(rsvpRequests).toHaveLength(0);
    expect(within(primaryCard).getByLabelText(/Email \(Optional\)/i)).toHaveValue('bad-email');
    expect(within(primaryCard).getByLabelText(/Phone \(Optional\)/i)).toHaveValue('123');

    // Fix email and phone, wait for auto-saved draft to include email and phone
    fireEvent.change(within(primaryCard).getByLabelText(/Email \(Optional\)/i), {
      target: { value: 'alex.rivera@example.com' },
    });
    fireEvent.change(within(primaryCard).getByLabelText(/Phone \(Optional\)/i), {
      target: { value: '+1 555-0199' },
    });

    await waitFor(() => {
      expect(draftRequests.length).toBeGreaterThan(0);
      const latestDraft = draftRequests[draftRequests.length - 1];
      const partyMembers = latestDraft.partyMembers as Array<Record<string, unknown>>;
      expect(partyMembers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'm-primary',
            email: 'alex.rivera@example.com',
            phone: '+1 555-0199',
          }),
        ])
      );
      const childDraft = partyMembers.find((m) => m.id === 'm-child');
      expect(childDraft).toBeDefined();
      expect('email' in childDraft!).toBe(false);
      expect('phone' in childDraft!).toBe(false);
    });

    // Submit All RSVPs and verify partyMembers includes email/phone and receipt displays sent email status
    const submitAllButtons = screen.getAllByRole('button', { name: /Submit All RSVPs|Save Responded RSVPs/i });
    fireEvent.click(submitAllButtons[0]);

    await waitFor(() => {
      expect(rsvpRequests).toHaveLength(1);
    });
    expect(rsvpRequests[0].partyMembers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'm-primary',
          fullName: 'Alex Rivera',
          email: 'alex.rivera@example.com',
          phone: '+1 555-0199',
        }),
      ])
    );

    await waitFor(() => {
      expect(screen.getByTestId('rsvp-receipt-email-status')).toHaveTextContent(
        /Confirmation email sent to a\*\*\*a@example\.com/i
      );
    });

    unmount();

    // Re-mount with server initialDraft to verify unsaved email & phone restore on reload (and CHILD ignored)
    render(
      <HouseholdRsvpWorkspace
        invitationCode="RIVERA99"
        guestName="Alex Rivera"
        householdName="Rivera Household"
        initialMembers={scheduleWithChild.householdMembers}
        initialDraft={{
          updatedAt: new Date().toISOString(),
          partyMembers: [
            {
              id: 'm-primary',
              fullName: 'Alex Rivera',
              email: 'restored@example.com',
              phone: '+1 555-0188',
              dietaryNotes: 'Vegetarian',
            },
            {
              id: 'm-child',
              fullName: 'Sam Rivera',
              email: 'ignored-child@example.com',
              phone: '+1 555-0111',
            },
          ],
        }}
        initialSchedule={{
          events: scheduleWithChild.data,
          plusOneAllocations: 0,
          savedPlusOneNames: [],
          rsvpOpen: true,
          rsvpDeadlineDate: '2026-10-01',
          rsvpFormattedDeadline: 'October 1, 2026',
          rsvpClosedMessage: '',
          showAddToCalendar: true,
          timezone: 'UTC',
        }}
      />
    );

    const reloadedPrimaryCard = screen.getByTestId('household-member-card-m-primary');
    fireEvent.click(within(reloadedPrimaryCard).getByRole('button', { name: /edit contact/i }));
    const reloadedFullNameInput = within(reloadedPrimaryCard).getByLabelText(/Full Name/i);
    const reloadedEmailInput = within(reloadedPrimaryCard).getByLabelText(/Email \(Optional\)/i);
    const reloadedPhoneInput = within(reloadedPrimaryCard).getByLabelText(/Phone \(Optional\)/i);
    expect(reloadedFullNameInput).toHaveAttribute('autocomplete', 'name');
    expect(reloadedEmailInput).toHaveAttribute('autocomplete', 'email');
    expect(reloadedPhoneInput).toHaveAttribute('autocomplete', 'tel');
    expect(reloadedEmailInput).toHaveValue('restored@example.com');
    expect(reloadedPhoneInput).toHaveValue('+1 555-0188');
  });

  it('links legacy event attendance ToggleButtonGroup to its sibling FormMessage via aria-describedby on error', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'se-legacy-ceremony',
            title: 'Ceremony',
            description: 'Main ceremony',
            date: '2026-10-15T16:00:00.000Z',
            location: 'Garden Chapel',
            address: null,
            attireRules: null,
            allowPlusOne: false,
            rsvpEnabled: true,
            rsvp: {
              status: 'pending',
              plusOneCount: 0,
              plusOneNames: [],
              dietaryRestrictions: '',
              mealChoice: '',
              notes: '',
            },
          },
        ],
        householdMembers: [],
        plusOneAllocations: 0,
        savedPlusOneNames: [],
        rsvpOpen: true,
        rsvpDeadlineDate: '2026-10-01',
        rsvpFormattedDeadline: 'October 1, 2026',
        rsvpClosedMessage: '',
        showAddToCalendar: true,
        timezone: 'UTC',
      }),
    });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="LEGACY26" guestName="Jordan Lee" />
      </ToastProvider>
    );

    await screen.findByTestId('household-rsvp-workspace');
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

    await screen.findByTestId('rsvp-workspace-error-banner');
    const legacyRadiogroup = screen.getByRole('radiogroup', { name: /Ceremony/i });
    expect(legacyRadiogroup).toHaveAttribute('aria-invalid', 'true');
    const describedById = legacyRadiogroup.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    expect(document.getElementById(describedById!)).toHaveTextContent(
      /Please select Attending or Declined before saving/i
    );
  });

  it('renders required text and choice custom questions in legacy mode, validates with aria-invalid/FormMessage/focus handoff, submits customAnswers, and passes jest-axe', async () => {
    const submittedPayloads: Array<Record<string, unknown>> = [];

    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/schedule') && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                id: 'se-legacy-reception',
                title: 'Evening Reception',
                description: 'Dinner and dancing.',
                startTime: '2026-10-17T22:00:00.000Z',
                endTime: '2026-10-18T03:00:00.000Z',
                category: 'Reception',
                locationName: 'Grand Ballroom',
                location: '200 Harbor Ave',
                attireRules: 'Cocktail Attire',
                isPrivate: false,
                isReadOnly: false,
                mealOptions: [
                  {
                    id: 'meal-salmon',
                    label: 'Herb-Crusted Salmon',
                    description: 'With lemon beurre blanc',
                    dietaryTags: ['GF'],
                  },
                ],
                customQuestions: [
                  {
                    id: 'q-song',
                    prompt: 'Song Request',
                    type: 'text',
                    required: true,
                    options: [],
                  },
                  {
                    id: 'q-shuttle',
                    prompt: 'Shuttle Pickup',
                    type: 'choice',
                    required: true,
                    options: ['Downtown Hotel', 'Self-drive'],
                  },
                ],
                userRsvp: {
                  status: 'pending',
                  plusOneCount: 0,
                  plusOneNames: [],
                  mealSelections: [],
                  dietaryNotes: '',
                  customAnswers: {},
                },
              },
            ],
            householdMembers: [],
            plusOneAllocations: 0,
            savedPlusOneNames: [],
            rsvpOpen: true,
            rsvpDeadlineDate: '2026-10-01',
            rsvpFormattedDeadline: 'October 1, 2026',
            rsvpClosedMessage: '',
            showAddToCalendar: true,
            timezone: 'UTC',
          }),
        };
      }

      if (url.includes('/api/rsvp') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        submittedPayloads.push(parsed);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              items: [
                {
                  subEventId: 'se-legacy-reception',
                  status: 'attending',
                  plusOneCount: 0,
                  plusOneNames: [],
                  mealSelections: ['meal-salmon'],
                  dietaryNotes: '',
                  customAnswers: {
                    'q-song': 'September',
                    'q-shuttle': 'Downtown Hotel',
                  },
                },
              ],
            },
          }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      };
    });

    const { container } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="LEGACYQ26" guestName="Jordan Lee" />
      </ToastProvider>
    );

    const card = await screen.findByTestId('rsvp-card-se-legacy-reception');

    // Pending legacy response hides custom questions
    expect(within(card).queryByTestId('rsvp-questions-se-legacy-reception')).not.toBeInTheDocument();

    // Declined legacy response also hides custom questions
    fireEvent.click(within(card).getByRole('radio', { name: /Declined/i }));
    expect(within(card).queryByTestId('rsvp-questions-se-legacy-reception')).not.toBeInTheDocument();

    // Attending reveals custom questions between meal choices and dietary notes
    fireEvent.click(within(card).getByRole('radio', { name: /Attending/i }));
    const questionsSection = within(card).getByTestId('rsvp-questions-se-legacy-reception');
    expect(questionsSection).toBeInTheDocument();

    const mealSelect = within(card).getByLabelText(/Entrée Choice for Jordan Lee/i);
    const dietaryInput = within(card).getByLabelText(/Dietary Notes \(Optional\)/i);
    expect(
      Boolean(mealSelect.compareDocumentPosition(questionsSection) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);
    expect(
      Boolean(questionsSection.compareDocumentPosition(dietaryInput) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);

    // Select entrée so custom questions are the first invalid controls
    fireEvent.change(mealSelect, { target: { value: 'meal-salmon' } });

    const songInput = within(questionsSection).getByLabelText(/Song Request/i);
    const shuttleSelect = within(questionsSection).getByLabelText(/Shuttle Pickup/i);
    expect(songInput).toHaveAttribute('aria-required', 'true');
    expect(shuttleSelect).toHaveAttribute('aria-required', 'true');

    // Submit with missing required custom question answers
    fireEvent.click(within(card).getByTestId('rsvp-save-event-se-legacy-reception'));

    await screen.findByTestId('rsvp-workspace-error-banner');
    expect(songInput).toHaveAttribute('aria-invalid', 'true');
    expect(shuttleSelect).toHaveAttribute('aria-invalid', 'true');

    const songDescribedBy = songInput.getAttribute('aria-describedby');
    expect(songDescribedBy).toBeTruthy();
    const songMessage = document.getElementById(songDescribedBy!);
    expect(songMessage).toHaveTextContent(/Please answer required question: "Song Request"\./i);
    expect(songMessage).not.toHaveAttribute('role');
    expect(songMessage).not.toHaveAttribute('aria-live');

    const shuttleDescribedBy = shuttleSelect.getAttribute('aria-describedby');
    expect(shuttleDescribedBy).toBeTruthy();
    const shuttleMessage = document.getElementById(shuttleDescribedBy!);
    expect(shuttleMessage).toHaveTextContent(/Please answer required question: "Shuttle Pickup"\./i);
    expect(shuttleMessage).not.toHaveAttribute('role');
    expect(shuttleMessage).not.toHaveAttribute('aria-live');

    // focusFirstInvalidControl places focus deterministically on the first invalid custom question
    await waitFor(() => {
      expect(songInput).toHaveFocus();
    });

    expect(await axe(container)).toHaveNoViolations();

    // Answer both required questions and submit successfully
    fireEvent.change(songInput, { target: { value: 'September' } });
    fireEvent.change(shuttleSelect, { target: { value: 'Downtown Hotel' } });
    fireEvent.click(within(card).getByTestId('rsvp-save-event-se-legacy-reception'));

    await waitFor(() => {
      expect(submittedPayloads.length).toBe(1);
    });

    const rsvps = submittedPayloads[0].rsvps as Array<Record<string, unknown>>;
    expect(rsvps).toEqual([
      expect.objectContaining({
        subEventId: 'se-legacy-reception',
        status: 'attending',
        mealSelections: ['meal-salmon'],
        customAnswers: {
          'q-song': 'September',
          'q-shuttle': 'Downtown Hotel',
        },
      }),
    ]);

    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders stale choice option fallback in legacy mode, flags invalid submission with focus handoff, and allows updating to a valid option', async () => {
    const submittedPayloads: Array<Record<string, unknown>> = [];

    mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/schedule') && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                id: 'se-legacy-stale',
                title: 'Welcome Reception',
                description: 'Drinks by the harbor.',
                startTime: '2026-10-16T22:00:00.000Z',
                endTime: '2026-10-17T00:00:00.000Z',
                category: 'Welcome',
                locationName: 'Harbor Patio',
                location: '100 Pier Way',
                attireRules: 'Smart Casual',
                isPrivate: false,
                isReadOnly: false,
                mealOptions: [],
                customQuestions: [
                  {
                    id: 'q-shuttle',
                    prompt: 'Shuttle Pickup',
                    type: 'choice',
                    required: true,
                    options: ['Downtown Hotel', 'Self-drive'],
                  },
                ],
                userRsvp: {
                  status: 'attending',
                  plusOneCount: 0,
                  plusOneNames: [],
                  mealSelections: [],
                  dietaryNotes: '',
                  customAnswers: {
                    'q-shuttle': 'Removed Airport Van',
                  },
                },
              },
            ],
            householdMembers: [],
            plusOneAllocations: 0,
            savedPlusOneNames: [],
            rsvpOpen: true,
            rsvpDeadlineDate: '2026-10-01',
            rsvpFormattedDeadline: 'October 1, 2026',
            rsvpClosedMessage: '',
            showAddToCalendar: true,
            timezone: 'UTC',
          }),
        };
      }

      if (url.includes('/api/rsvp') && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        submittedPayloads.push(parsed);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              items: [
                {
                  subEventId: 'se-legacy-stale',
                  status: 'attending',
                  plusOneCount: 0,
                  plusOneNames: [],
                  mealSelections: [],
                  dietaryNotes: '',
                  customAnswers: {
                    'q-shuttle': 'Downtown Hotel',
                  },
                },
              ],
            },
          }),
        };
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      };
    });

    const { container } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="LEGACYSTALE26" guestName="Jordan Lee" />
      </ToastProvider>
    );

    const card = await screen.findByTestId('rsvp-card-se-legacy-stale');
    const shuttleSelect = within(card).getByLabelText(/Shuttle Pickup/i) as HTMLSelectElement;
    expect(shuttleSelect.value).toBe('Removed Airport Van');
    expect(
      within(shuttleSelect).getByRole('option', {
        name: /Removed Airport Van \(Unavailable — previously selected\)/i,
      })
    ).toBeInTheDocument();

    // Submitting stale choice triggers validation error and focus placement
    fireEvent.click(within(card).getByTestId('rsvp-save-event-se-legacy-stale'));
    await screen.findByTestId('rsvp-workspace-error-banner');
    expect(shuttleSelect).toHaveAttribute('aria-invalid', 'true');
    const describedBy = shuttleSelect.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent(
      /Please choose a valid option for "Shuttle Pickup"\./i
    );
    await waitFor(() => {
      expect(shuttleSelect).toHaveFocus();
    });
    expect(await axe(container)).toHaveNoViolations();

    // Selecting a valid option succeeds
    fireEvent.change(shuttleSelect, { target: { value: 'Downtown Hotel' } });
    fireEvent.click(within(card).getByTestId('rsvp-save-event-se-legacy-stale'));

    await waitFor(() => {
      expect(submittedPayloads.length).toBe(1);
    });
    const rsvps = submittedPayloads[0].rsvps as Array<Record<string, unknown>>;
    expect(rsvps).toEqual([
      expect.objectContaining({
        subEventId: 'se-legacy-stale',
        status: 'attending',
        customAnswers: {
          'q-shuttle': 'Downtown Hotel',
        },
      }),
    ]);
  });

  it('announces standalone WorkspaceEventCard save success via inline role="status" in both relational and legacy modes and passes jest-axe', async () => {
    const baseEvent = {
      id: 'se-welcome',
      title: 'Welcome Drinks',
      startTime: '2026-10-16T22:00:00.000Z',
      endTime: '2026-10-17T00:00:00.000Z',
      category: 'Welcome',
      locationName: 'Harbor Patio',
      location: '100 Pier Way',
      attireRules: 'Smart Casual',
      description: 'Cocktails by the water.',
      isPrivate: true,
      isReadOnly: false,
      mealOptions: [],
      customQuestions: [],
    };
    const savedState = {
      id: 'se-welcome',
      baseline: {
        status: 'attending' as const,
        plusOneCount: 0,
        plusOneNames: [],
        dietaryNotes: '',
        mealChoice: '',
        mealSelections: [],
        customAnswers: {},
        memberRsvps: [{ householdMemberId: 'm-1', status: 'attending' as const, mealOptionId: '', dietaryNotes: '' }],
      },
      current: {
        status: 'attending' as const,
        plusOneCount: 0,
        plusOneNames: [],
        dietaryNotes: '',
        mealChoice: '',
        mealSelections: [],
        customAnswers: {},
        memberRsvps: [{ householdMemberId: 'm-1', status: 'attending' as const, mealOptionId: '', dietaryNotes: '' }],
      },
      state: 'success' as const,
      isDirty: false,
      isSubmitting: false,
      message: 'Event RSVP saved!',
      error: null,
      fieldErrors: {},
    };
    const partyDrafts = [
      {
        id: 'm-1',
        fullName: 'Alex Rivera',
        baselineFullName: 'Alex Rivera',
        role: 'PRIMARY' as const,
        email: 'alex@example.com',
        baselineEmail: 'alex@example.com',
        phone: '',
        baselinePhone: '',
        dietaryNotes: '',
        baselineDietaryNotes: '',
        tags: [],
        displayOrder: 0,
      },
    ];

    const { container: relationalContainer, rerender } = render(
      <WorkspaceEventCard
        surfaceId="standalone"
        event={baseEvent}
        itemState={savedState}
        partyDrafts={partyDrafts}
        isRelationalMode
        effectiveRsvpOpen
        effectiveTimezone="UTC"
        resolvedGuestName="Alex Rivera"
        resolvedMaxPlusOnes={0}
        isControlDisabled={false}
        hasWorkspaceAlert={false}
        onUpdateRsvp={jest.fn()}
        onUpdateMemberRsvp={jest.fn()}
        onSubmitSingle={jest.fn()}
      />
    );

    const relationalStatus = within(relationalContainer).getByRole('status');
    expect(relationalStatus.tagName).toBe('SPAN');
    expect(relationalStatus).toHaveAttribute('aria-live', 'polite');
    expect(relationalStatus).toHaveAttribute('aria-atomic', 'true');
    expect(relationalStatus).not.toHaveClass('sr-only');
    expect(relationalStatus).toHaveTextContent('Event RSVP saved!');
    expect(await axe(relationalContainer)).toHaveNoViolations();

    // Suppresses duplicate status role when workspace already announces liveMessage
    rerender(
      <WorkspaceEventCard
        surfaceId="standalone"
        event={baseEvent}
        itemState={savedState}
        partyDrafts={partyDrafts}
        isRelationalMode
        effectiveRsvpOpen
        effectiveTimezone="UTC"
        resolvedGuestName="Alex Rivera"
        resolvedMaxPlusOnes={0}
        isControlDisabled={false}
        hasWorkspaceAlert={false}
        hasWorkspaceStatus
        onUpdateRsvp={jest.fn()}
        onUpdateMemberRsvp={jest.fn()}
        onSubmitSingle={jest.fn()}
      />
    );
    expect(within(relationalContainer).queryByRole('status')).not.toBeInTheDocument();
    expect(within(relationalContainer).getByText('Event RSVP saved!')).toBeInTheDocument();

    // Legacy non-relational mode standalone
    rerender(
      <WorkspaceEventCard
        surfaceId="standalone-legacy"
        event={baseEvent}
        itemState={savedState}
        partyDrafts={[]}
        isRelationalMode={false}
        effectiveRsvpOpen
        effectiveTimezone="UTC"
        resolvedGuestName="Alex Rivera"
        resolvedMaxPlusOnes={0}
        isControlDisabled={false}
        hasWorkspaceAlert={false}
        onUpdateRsvp={jest.fn()}
        onUpdateMemberRsvp={jest.fn()}
        onSubmitSingle={jest.fn()}
      />
    );
    const legacyStatus = within(relationalContainer).getByRole('status');
    expect(legacyStatus.tagName).toBe('SPAN');
    expect(legacyStatus).toHaveAttribute('aria-live', 'polite');
    expect(legacyStatus).toHaveTextContent('Event RSVP saved!');
    expect(await axe(relationalContainer)).toHaveNoViolations();
  });

  it('announces single-event save once in HouseholdRsvpWorkspace without duplicate role="status" regions', async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            id: 'rsvp-welcome-1',
            subEventId: 'se-welcome',
            status: 'attending',
            plusOneCount: 0,
            plusOneNames: [],
            dietaryNotes: '',
            memberRsvps: [{ householdMemberId: 'm-primary', status: 'attending', mealOptionId: null }],
          },
        }),
      });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="ALEX2026" guestName="Alex Rivera" />
      </ToastProvider>
    );

    const workspace = await screen.findByTestId('household-rsvp-workspace');
    const welcomeRow = screen.getByTestId('rsvp-member-row-se-welcome-m-primary');
    fireEvent.click(within(welcomeRow).getByRole('radio', { name: 'Attending' }));
    fireEvent.click(screen.getByTestId('rsvp-save-event-se-welcome'));

    await waitFor(() => {
      expect(screen.getByText('Event RSVP saved!')).toBeInTheDocument();
    });

    const eventCard = screen.getByTestId('rsvp-save-event-se-welcome').closest('article');
    expect(eventCard).not.toBeNull();
    expect(within(eventCard!).getByText('Event RSVP saved!')).not.toHaveAttribute('role', 'status');
    expect(within(eventCard!).queryByRole('status')).not.toBeInTheDocument();

    const politeLiveRegions = within(workspace)
      .getAllByRole('status')
      .filter((el) => el.getAttribute('aria-live') === 'polite');
    expect(politeLiveRegions).toHaveLength(1);
    expect(politeLiveRegions[0]).toHaveTextContent('Saved RSVP for Welcome Drinks.');
  });

  it('exposes confirmation receipt as a region landmark without role="status", scopes bulk toggle accessible names per event, and hands off focus on Edit Responses with reduced-motion support', async () => {
    const scrollIntoViewMock = jest.fn();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const origMatchMedia = window.matchMedia;
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    let reduceMotionMatches = false;
    let reduceMotionChangeListener: ((event: MediaQueryListEvent) => void) | null = null;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: jest.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)' ? reduceMotionMatches : false,
        media: query,
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn((eventName: string, cb: (event: MediaQueryListEvent) => void) => {
          if (query === '(prefers-reduced-motion: reduce)' && eventName === 'change') {
            reduceMotionChangeListener = cb;
          }
        }),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    });

    try {
      mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/schedule')) {
          return {
            ok: true,
            status: 200,
            json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
          };
        }
        if (url.includes('/api/rsvp') && !url.includes('/draft') && init?.method === 'POST') {
          const body = JSON.parse(String(init.body));
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: body.rsvps.map((r: Record<string, unknown>, idx: number) => ({
                id: `saved-${idx}`,
                ...r,
              })),
              emailReceipt: {
                status: 'sent',
                maskedEmail: 'a***x@example.com',
              },
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      });

      const { container } = render(
        <ToastProvider>
          <HouseholdRsvpWorkspace invitationCode="A11Y26" guestName="Alex Rivera" />
        </ToastProvider>
      );

      await screen.findByTestId('household-rsvp-workspace');

      // Event-scoped accessible names on bulk attendance buttons across multiple events
      const welcomeAttendingBtn = screen.getByRole('button', {
        name: 'All Attending for Welcome Drinks',
      });
      const welcomeDeclinedBtn = screen.getByRole('button', {
        name: 'All Declined for Welcome Drinks',
      });
      const receptionAttendingBtn = screen.getByRole('button', {
        name: 'All Attending for Reception Dinner',
      });
      const receptionDeclinedBtn = screen.getByRole('button', {
        name: 'All Declined for Reception Dinner',
      });

      expect(welcomeAttendingBtn).toHaveTextContent('All Attending');
      expect(welcomeDeclinedBtn).toHaveTextContent('All Declined');
      expect(receptionAttendingBtn).toHaveTextContent('All Attending');
      expect(receptionDeclinedBtn).toHaveTextContent('All Declined');

      // Select responses and submit to render confirmation receipt (default motion -> smooth)
      fireEvent.click(welcomeDeclinedBtn);
      fireEvent.click(receptionDeclinedBtn);
      fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

      const receiptCard = await screen.findByTestId('rsvp-workspace-success-banner');
      expect(receiptCard).not.toHaveAttribute('role', 'status');
      expect(
        screen.getByRole('region', { name: 'RSVP Confirmation Receipt' })
      ).toBe(receiptCard);

      await waitFor(() => {
        expect(scrollIntoViewMock).toHaveBeenCalledWith({
          behavior: 'smooth',
          block: 'nearest',
        });
        expect(screen.getByTestId('rsvp-receipt-heading')).toHaveFocus();
      });

      scrollIntoViewMock.mockClear();

      // Edit Responses scrolls to events checklist with behavior: 'smooth' and transfers focus to events heading
      fireEvent.click(screen.getByTestId('rsvp-receipt-edit-button'));

      const eventsHeading = screen.getByRole('heading', {
        level: 2,
        name: '2. All Invited Events',
      });
      expect(eventsHeading).toHaveAttribute('tabindex', '-1');

      await waitFor(() => {
        expect(scrollIntoViewMock).toHaveBeenCalledWith({
          behavior: 'smooth',
          block: 'start',
        });
        expect(eventsHeading).toHaveFocus();
      });

      // Enable prefers-reduced-motion: reduce and verify behavior: 'auto' on Edit Responses and submit
      reduceMotionMatches = true;
      act(() => {
        reduceMotionChangeListener?.({ matches: true } as MediaQueryListEvent);
      });

      scrollIntoViewMock.mockClear();
      fireEvent.click(screen.getByTestId('rsvp-receipt-edit-button'));
      await waitFor(() => {
        expect(scrollIntoViewMock).toHaveBeenCalledWith({
          behavior: 'auto',
          block: 'start',
        });
        expect(eventsHeading).toHaveFocus();
      });

      scrollIntoViewMock.mockClear();
      const welcomeAlexRow = screen.getByTestId('rsvp-member-row-se-welcome-m-primary');
      fireEvent.click(within(welcomeAlexRow).getByRole('radio', { name: 'Attending' }));
      fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

      await waitFor(() => {
        expect(scrollIntoViewMock).toHaveBeenCalledWith({
          behavior: 'auto',
          block: 'nearest',
        });
        expect(screen.getByTestId('rsvp-receipt-heading')).toHaveFocus();
      });

      expect(await axe(container)).toHaveNoViolations();
    } finally {
      reduceMotionMatches = false;
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
    }
  });

  it('shows Export Schedule on initial load and when RSVPs are closed, gating My Attending Events (.ics) on saved attending responses', async () => {
    // 1) Initial load with no saved attending RSVPs -> Full Schedule (.ics) only
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
    });

    const { unmount } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="RETURN26" guestName="Alex Rivera" />
      </ToastProvider>
    );

    expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();
    const trigger1 = screen.getByTestId('export-schedule-trigger');
    expect(trigger1).toBeInTheDocument();
    fireEvent.click(trigger1);
    expect(screen.getByTestId('export-schedule-all-option')).toHaveTextContent('Full Schedule (.ics)');
    expect(screen.queryByTestId('export-schedule-attending-option')).not.toBeInTheDocument();
    unmount();

    // 2) Closed RSVPs with a saved attending response -> Export Schedule remains visible with both options
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
        rsvpOpen: false,
        data: [
          {
            ...BASE_RELATIONAL_SCHEDULE_RESPONSE.data[0],
            userRsvp: {
              id: 'rsvp-1',
              status: 'attending',
              plusOneCount: 0,
              plusOneNames: [],
              mealSelections: [],
              dietaryNotes: '',
              customAnswers: {},
              memberRsvps: [
                {
                  householdMemberId: 'm-primary',
                  status: 'attending',
                  mealOptionId: null,
                  dietaryNotes: null,
                },
              ],
            },
          },
          BASE_RELATIONAL_SCHEDULE_RESPONSE.data[1],
        ],
      }),
    });

    const { container } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace invitationCode="CLOSEDEXPORT26" guestName="Alex Rivera" />
      </ToastProvider>
    );

    expect(await screen.findByTestId('rsvp-readonly-se-welcome')).toBeInTheDocument();
    expect(screen.queryByTestId('rsvp-workspace-submit-all')).not.toBeInTheDocument();

    const closedTrigger = screen.getByTestId('export-schedule-trigger');
    fireEvent.click(closedTrigger);
    expect(screen.getByTestId('export-schedule-all-option')).toHaveTextContent('Full Schedule (.ics)');
    expect(screen.getByTestId('export-schedule-attending-option')).toHaveTextContent(
      'My Attending Events (.ics)'
    );

    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders Get Directions and Add to Calendar across all four WorkspaceEventCard modes, omits directions for placeholder locations, and re-renders when showAddToCalendar toggles', async () => {
    const mockOpen = jest.fn();
    const origOpen = window.open;
    window.open = mockOpen;

    const baseEvent = {
      id: 'ev-modes',
      title: 'Harbor Dinner',
      startTime: '2026-10-16T22:00:00.000Z',
      endTime: '2026-10-17T00:00:00.000Z',
      category: 'Dinner',
      locationName: 'Harbor Patio',
      location: '100 Pier Way, Seattle, WA',
      attireRules: 'Smart Casual',
      description: 'Waterfront dinner.',
      isPrivate: true,
      isReadOnly: false,
      mealOptions: [],
      customQuestions: [],
      userRsvp: null,
    };

    const baseItemState = {
      id: 'ev-modes',
      current: {
        status: 'attending' as const,
        plusOneCount: 0,
        plusOneNames: [],
        mealSelections: [],
        dietaryNotes: '',
        customAnswers: {},
        memberRsvps: [
          {
            householdMemberId: 'm-1',
            status: 'attending' as const,
            mealOptionId: '',
            dietaryNotes: '',
          },
        ],
      },
      baseline: {
        status: 'attending' as const,
        plusOneCount: 0,
        plusOneNames: [],
        mealSelections: [],
        dietaryNotes: '',
        customAnswers: {},
        memberRsvps: [
          {
            householdMemberId: 'm-1',
            status: 'attending' as const,
            mealOptionId: '',
            dietaryNotes: '',
          },
        ],
      },
      isDirty: false,
      isSubmitting: false,
      state: 'idle' as const,
      error: null,
      message: null,
      fieldErrors: {},
    };

    const partyDrafts = [
      {
        id: 'm-1',
        role: 'PRIMARY' as const,
        fullName: 'Alex Rivera',
        baselineFullName: 'Alex Rivera',
        email: 'alex@example.com',
        baselineEmail: 'alex@example.com',
        phone: '',
        baselinePhone: '',
        dietaryNotes: '',
        baselineDietaryNotes: '',
        tags: [],
        displayOrder: 0,
      },
    ];

    const noopUpdateRsvp = jest.fn();
    const noopUpdateMemberRsvp = jest.fn();

    try {
      // Mode 1: Info-only
      const { rerender, container } = render(
        <ToastProvider>
          <WorkspaceEventCard
            surfaceId="s1"
            event={{ ...baseEvent, isReadOnly: true }}
            itemState={undefined}
            partyDrafts={partyDrafts}
            isRelationalMode={true}
            effectiveRsvpOpen={true}
            effectiveTimezone="America/Los_Angeles"
            showAddToCalendar={true}
            resolvedGuestName="Alex Rivera"
            resolvedMaxPlusOnes={0}
            isControlDisabled={false}
            hasWorkspaceAlert={false}
            onUpdateRsvp={noopUpdateRsvp}
            onUpdateMemberRsvp={noopUpdateMemberRsvp}
          />
        </ToastProvider>
      );

      const infoDirLink = screen.getByTestId('rsvp-event-directions-ev-modes');
      expect(infoDirLink).toHaveAttribute(
        'href',
        expect.stringContaining('https://www.google.com/maps/dir/?api=1&destination=')
      );
      expect(screen.getByTestId('rsvp-event-calendar-ev-modes')).toBeInTheDocument();

      // Mode 2: Closed read-only
      rerender(
        <ToastProvider>
          <WorkspaceEventCard
            surfaceId="s1"
            event={baseEvent}
            itemState={baseItemState}
            partyDrafts={partyDrafts}
            isRelationalMode={true}
            effectiveRsvpOpen={false}
            effectiveTimezone="America/Los_Angeles"
            showAddToCalendar={true}
            resolvedGuestName="Alex Rivera"
            resolvedMaxPlusOnes={0}
            isControlDisabled={false}
            hasWorkspaceAlert={false}
            onUpdateRsvp={noopUpdateRsvp}
            onUpdateMemberRsvp={noopUpdateMemberRsvp}
          />
        </ToastProvider>
      );
      expect(screen.getByTestId('rsvp-readonly-ev-modes')).toBeInTheDocument();
      expect(screen.getByTestId('rsvp-event-directions-ev-modes')).toBeInTheDocument();
      expect(screen.getByTestId('rsvp-event-calendar-ev-modes')).toBeInTheDocument();

      // Mode 3: Relational active + toggle showAddToCalendar to verify memo comparator
      rerender(
        <ToastProvider>
          <WorkspaceEventCard
            surfaceId="s1"
            event={baseEvent}
            itemState={baseItemState}
            partyDrafts={partyDrafts}
            isRelationalMode={true}
            effectiveRsvpOpen={true}
            effectiveTimezone="America/Los_Angeles"
            showAddToCalendar={true}
            resolvedGuestName="Alex Rivera"
            resolvedMaxPlusOnes={0}
            isControlDisabled={false}
            hasWorkspaceAlert={false}
            onUpdateRsvp={noopUpdateRsvp}
            onUpdateMemberRsvp={noopUpdateMemberRsvp}
          />
        </ToastProvider>
      );
      expect(screen.getByTestId('rsvp-card-ev-modes')).toBeInTheDocument();
      expect(screen.getByTestId('rsvp-event-directions-ev-modes')).toBeInTheDocument();
      expect(screen.getByTestId('rsvp-event-calendar-ev-modes')).toBeInTheDocument();

      // Open AddToCalendar menu and verify Google Calendar opens cleanly
      fireEvent.click(
        within(screen.getByTestId('rsvp-event-calendar-ev-modes')).getByRole('button', {
          name: /Add to Calendar: Harbor Dinner/i,
        })
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Google' }));
      expect(mockOpen).toHaveBeenCalledWith(
        expect.stringContaining('https://calendar.google.com/calendar/render'),
        '_blank',
        'noopener,noreferrer'
      );

      // Toggle showAddToCalendar to false -> hides AddToCalendar while keeping Get Directions
      rerender(
        <ToastProvider>
          <WorkspaceEventCard
            surfaceId="s1"
            event={baseEvent}
            itemState={baseItemState}
            partyDrafts={partyDrafts}
            isRelationalMode={true}
            effectiveRsvpOpen={true}
            effectiveTimezone="America/Los_Angeles"
            showAddToCalendar={false}
            resolvedGuestName="Alex Rivera"
            resolvedMaxPlusOnes={0}
            isControlDisabled={false}
            hasWorkspaceAlert={false}
            onUpdateRsvp={noopUpdateRsvp}
            onUpdateMemberRsvp={noopUpdateMemberRsvp}
          />
        </ToastProvider>
      );
      expect(screen.queryByTestId('rsvp-event-calendar-ev-modes')).not.toBeInTheDocument();
      expect(screen.getByTestId('rsvp-event-directions-ev-modes')).toBeInTheDocument();

      // Mode 4: Legacy active + placeholder location omits Get Directions
      rerender(
        <ToastProvider>
          <WorkspaceEventCard
            surfaceId="s1"
            event={{ ...baseEvent, locationName: 'TBD', location: '' }}
            itemState={baseItemState}
            partyDrafts={[]}
            isRelationalMode={false}
            effectiveRsvpOpen={true}
            effectiveTimezone="America/Los_Angeles"
            showAddToCalendar={true}
            resolvedGuestName="Alex Rivera"
            resolvedMaxPlusOnes={0}
            isControlDisabled={false}
            hasWorkspaceAlert={false}
            onUpdateRsvp={noopUpdateRsvp}
            onUpdateMemberRsvp={noopUpdateMemberRsvp}
          />
        </ToastProvider>
      );
      expect(screen.queryByTestId('rsvp-event-directions-ev-modes')).not.toBeInTheDocument();
      expect(screen.getByTestId('rsvp-event-calendar-ev-modes')).toBeInTheDocument();

      expect(await axe(container)).toHaveNoViolations();
    } finally {
      window.open = origOpen;
    }
  });

  it('renders multi-day Jump to wedding day navigation that scrolls to and focuses the target day heading, and respects theme/API showAddToCalendar flags', async () => {
    const scrollIntoViewMock = jest.fn();
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    try {
      // Multi-day schedule with theme.showAddToCalendar = false
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
          showAddToCalendar: true,
        }),
      });

      const { container, unmount } = render(
        <ThemeProvider config={{ showAddToCalendar: false }}>
          <ToastProvider>
            <HouseholdRsvpWorkspace invitationCode="MULTIDAY26" guestName="Alex Rivera" />
          </ToastProvider>
        </ThemeProvider>
      );

      expect(await screen.findByTestId('household-rsvp-workspace')).toBeInTheDocument();

      // Theme flag disables both Export Schedule and per-event Add to Calendar, while Get Directions stays visible
      expect(screen.queryByTestId('export-schedule-trigger')).not.toBeInTheDocument();
      expect(screen.queryByTestId('rsvp-event-calendar-se-welcome')).not.toBeInTheDocument();
      expect(screen.getByTestId('rsvp-event-directions-se-welcome')).toBeInTheDocument();

      // Multi-day jump nav renders for events spanning Oct 16 and Oct 17
      const jumpNav = screen.getByTestId('workspace-day-jump-nav');
      const jumpLinks = within(jumpNav).getAllByRole('link');
      expect(jumpLinks).toHaveLength(2);
      expect(jumpLinks[0]).toHaveTextContent('Fri, Oct 16');
      expect(jumpLinks[1]).toHaveTextContent('Sat, Oct 17');

      // Clicking second day pill scrolls to day group and focuses its heading
      fireEvent.click(jumpLinks[1]);
      expect(scrollIntoViewMock).toHaveBeenCalledWith({
        behavior: 'smooth',
        block: 'start',
      });
      const secondDayGroup = screen.getByTestId('workspace-day-group-2026-10-17');
      const secondDayHeading = within(secondDayGroup).getByRole('heading', {
        level: 3,
        name: /Saturday, October 17, 2026/i,
      });
      expect(secondDayHeading).toHaveFocus();

      expect(await axe(container)).toHaveNoViolations();
      unmount();

      // Single-day schedule omits Jump to wedding day strip, and API showAddToCalendar=false hides calendar controls
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
          showAddToCalendar: false,
          data: [BASE_RELATIONAL_SCHEDULE_RESPONSE.data[0]],
        }),
      });

      render(
        <ToastProvider>
          <HouseholdRsvpWorkspace invitationCode="SINGLEDAY26" guestName="Alex Rivera" />
        </ToastProvider>
      );

      expect(await screen.findByTestId('rsvp-card-se-welcome')).toBeInTheDocument();
      expect(screen.queryByTestId('workspace-day-jump-nav')).not.toBeInTheDocument();
      expect(screen.queryByTestId('export-schedule-trigger')).not.toBeInTheDocument();
      expect(screen.queryByTestId('rsvp-event-calendar-se-welcome')).not.toBeInTheDocument();
      expect(screen.getByTestId('rsvp-event-directions-se-welcome')).toBeInTheDocument();
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('auto-expands collapsed PARTNER card with placeholder name, shows inline error, and focuses Full Name on Save Party Details, Save Event RSVP, and Submit All RSVPs', async () => {
    const onSaveRoster = jest.fn().mockResolvedValue(true);
    const partnerPlaceholderSchedule = {
      ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
      householdMembers: [
        {
          id: 'm-primary',
          fullName: 'Alex Rivera',
          firstName: 'Alex',
          lastName: 'Rivera',
          role: 'PRIMARY' as const,
          email: 'alex@example.com',
          phone: null,
          dietaryNotes: '',
          tags: [],
          displayOrder: 0,
        },
        {
          id: 'm-partner',
          fullName: 'Plus-One #1',
          firstName: 'Plus-One',
          lastName: '#1',
          role: 'PARTNER' as const,
          email: 'sam@example.com',
          phone: null,
          dietaryNotes: '',
          tags: [],
          displayOrder: 1,
        },
      ],
      data: [
        {
          ...BASE_RELATIONAL_SCHEDULE_RESPONSE.data[0],
          userRsvp: {
            status: 'attending' as const,
            plusOneCount: 1,
            dietaryNotes: '',
            memberRsvps: [
              { householdMemberId: 'm-primary', status: 'attending' as const, mealOptionId: null, dietaryNotes: null },
              { householdMemberId: 'm-partner', status: 'attending' as const, mealOptionId: null, dietaryNotes: null },
            ],
          },
        },
      ],
    };

    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => partnerPlaceholderSchedule,
    });

    const { container } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="PARTNER26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
          onSaveRoster={onSaveRoster}
        />
      </ToastProvider>
    );

    const partnerCard = await screen.findByTestId('household-member-card-m-partner');
    // Card starts collapsed (Full Name input unmounted)
    expect(within(partnerCard).queryByLabelText(/^Full Name/i)).not.toBeInTheDocument();

    // Make party dirty by editing partner dietary note while card remains collapsed
    fireEvent.change(within(partnerCard).getByLabelText(/Standing Allergies/i), {
      target: { value: 'Nut-Free' },
    });

    // 1. Save Party Details auto-expands collapsed PARTNER card, displays inline error, and focuses Full Name
    fireEvent.click(screen.getByTestId('save-party-roster-button'));

    await waitFor(() => {
      const fullNameInput = within(partnerCard).getByLabelText(/^Full Name/i);
      expect(fullNameInput).toBeInTheDocument();
      expect(fullNameInput).toHaveFocus();
    });
    expect(
      within(partnerCard).getByText(
        /Please enter a real full name instead of a placeholder like "Plus-One #1"\./i
      )
    ).toBeInTheDocument();
    expect(onSaveRoster).not.toHaveBeenCalled();

    // Collapse card again and test Save Event RSVP
    fireEvent.click(within(partnerCard).getByRole('button', { name: /Hide Details/i }));
    expect(within(partnerCard).queryByLabelText(/^Full Name/i)).not.toBeInTheDocument();

    const welcomeCard = screen.getByTestId('rsvp-card-se-welcome');
    fireEvent.click(within(welcomeCard).getByRole('button', { name: /Save Event RSVP/i }));

    await waitFor(() => {
      const fullNameInput = within(partnerCard).getByLabelText(/^Full Name/i);
      expect(fullNameInput).toBeInTheDocument();
      expect(fullNameInput).toHaveFocus();
    });
    expect(
      within(partnerCard).getByText(
        /Please enter a real full name instead of a placeholder like "Plus-One #1"\./i
      )
    ).toBeInTheDocument();

    // Collapse card again and test Submit All RSVPs
    fireEvent.click(within(partnerCard).getByRole('button', { name: /Hide Details/i }));
    expect(within(partnerCard).queryByLabelText(/^Full Name/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

    await waitFor(() => {
      const fullNameInput = within(partnerCard).getByLabelText(/^Full Name/i);
      expect(fullNameInput).toBeInTheDocument();
      expect(fullNameInput).toHaveFocus();
    });
    expect(
      within(partnerCard).getByText(
        /Please enter a real full name instead of a placeholder like "Plus-One #1"\./i
      )
    ).toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders inline rosterError alert with Retry Save button inside WorkspacePartyRail', async () => {
    const onSaveRoster = jest.fn().mockResolvedValue(false);

    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
    });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="ROSTERERR26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
          onSaveRoster={onSaveRoster}
          rosterError="Server error occurred while updating party roster."
        />
      </ToastProvider>
    );

    const partyRail = await screen.findByTestId('household-party-rail');
    const alert = within(partyRail).getByTestId('household-roster-save-error-alert');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(/Server error occurred while updating party roster\./i);

    const retryBtn = within(alert).getByTestId('retry-save-party-roster-button');
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(onSaveRoster).toHaveBeenCalledTimes(1);
    });
  });

  it('clears server draft with clearWorkspace when edited responses are reverted to baseline', async () => {
    jest.useFakeTimers();
    const draftBodies: Array<Record<string, unknown>> = [];

    mockFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
            data: [
              {
                ...BASE_RELATIONAL_SCHEDULE_RESPONSE.data[0],
                userRsvp: {
                  status: 'attending',
                  plusOneCount: 0,
                  dietaryNotes: '',
                  memberRsvps: [
                    { householdMemberId: 'm-primary', status: 'attending', mealOptionId: null, dietaryNotes: null },
                    { householdMemberId: 'm-partner', status: 'attending', mealOptionId: null, dietaryNotes: null },
                    { householdMemberId: 'm-plus1', status: 'declined', mealOptionId: null, dietaryNotes: null },
                  ],
                },
              },
            ],
          }),
        };
      }
      if (url.includes('/api/rsvp/draft') && init?.method === 'PATCH') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        draftBodies.push(parsed);
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { rsvpDraft: parsed.clearWorkspace ? null : parsed } }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    try {
      render(
        <ToastProvider>
          <HouseholdRsvpWorkspace
            invitationCode="REVERT26"
            guestName="Alex Rivera"
            householdName="Rivera Household"
          />
        </ToastProvider>
      );

      const welcomeCard = await screen.findByTestId('rsvp-card-se-welcome');
      const primaryRow = within(welcomeCard).getByTestId('rsvp-member-row-se-welcome-m-primary');

      // Change Alex from Attending -> Declined and wait for Draft auto-saved
      fireEvent.click(within(primaryRow).getByRole('radio', { name: /Declin/i }));
      await act(async () => {
        jest.advanceTimersByTime(650);
      });

      await waitFor(() => {
        expect(screen.getByTestId('rsvp-draft-sync-badge')).toHaveTextContent(/Draft auto-saved/i);
      });
      expect(draftBodies).toHaveLength(1);
      expect(draftBodies[0].events).toBeDefined();

      // Revert Alex back to Attending -> should send { clearWorkspace: true } and hide draft badge
      fireEvent.click(within(primaryRow).getByRole('radio', { name: /Attend/i }));
      await act(async () => {
        jest.advanceTimersByTime(650);
      });

      await waitFor(() => {
        expect(draftBodies).toHaveLength(2);
      });
      expect(draftBodies[1]).toEqual({ clearWorkspace: true });
      await waitFor(() => {
        expect(screen.queryByTestId('rsvp-draft-sync-badge')).not.toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses responsive-right alignment for header ExportScheduleDropdown and syncs post-mount initialSchedule.showAddToCalendar updates', async () => {
    const initialMembers = [
      {
        ...BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers[0],
        firstName: 'Alex',
        lastName: 'Rivera',
        seatNumber: null,
      },
      {
        ...BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers[1],
        firstName: 'Plus-One',
        lastName: '#1',
        seatNumber: null,
      },
    ];
    const baseInitialSchedule = {
      events: BASE_RELATIONAL_SCHEDULE_RESPONSE.data,
      plusOneAllocations: 1,
      savedPlusOneNames: [] as string[],
      rsvpOpen: true,
      rsvpDeadlineDate: '2026-10-01',
      rsvpFormattedDeadline: 'October 1, 2026',
      timezone: 'UTC',
      rsvpClosedMessage: null,
    };

    const { rerender } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="CALSYNC26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
          initialMembers={initialMembers}
          initialSchedule={{
            ...baseInitialSchedule,
            showAddToCalendar: true,
          }}
        />
      </ToastProvider>
    );

    const exportTrigger = await screen.findByTestId('export-schedule-trigger');
    expect(screen.getByTestId('rsvp-event-calendar-se-welcome')).toBeInTheDocument();

    fireEvent.click(exportTrigger);
    const menuOverlay = screen.getByRole('menu').parentElement;
    expect(menuOverlay).toHaveClass(
      'origin-top-left',
      'left-0',
      'sm:origin-top-right',
      'sm:left-auto',
      'sm:right-0',
      'max-w-[calc(100vw-2rem)]'
    );

    // Post-mount prop update toggling showAddToCalendar to false hides calendar controls
    rerender(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="CALSYNC26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
          initialMembers={initialMembers}
          initialSchedule={{
            ...baseInitialSchedule,
            showAddToCalendar: false,
          }}
        />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.queryByTestId('export-schedule-trigger')).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId('rsvp-event-calendar-se-welcome')).not.toBeInTheDocument();

    // Post-mount prop update omitting showAddToCalendar (undefined) preserves previous false state
    rerender(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="CALSYNC26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
          initialMembers={initialMembers}
          initialSchedule={{
            ...baseInitialSchedule,
            showAddToCalendar: undefined as unknown as boolean,
          }}
        />
      </ToastProvider>
    );

    expect(screen.queryByTestId('export-schedule-trigger')).not.toBeInTheDocument();
    expect(screen.queryByTestId('rsvp-event-calendar-se-welcome')).not.toBeInTheDocument();

    // Post-mount prop update toggling showAddToCalendar back to true restores calendar controls
    rerender(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="CALSYNC26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
          initialMembers={initialMembers}
          initialSchedule={{
            ...baseInitialSchedule,
            showAddToCalendar: true,
          }}
        />
      </ToastProvider>
    );

    expect(await screen.findByTestId('export-schedule-trigger')).toBeInTheDocument();
    expect(screen.getByTestId('rsvp-event-calendar-se-welcome')).toBeInTheDocument();
  });

  it('persists unnamed PLUS_ONE standing dietary notes across roster-only, single-event, and batch-RSVP submits without sending email or phone', async () => {
    const onSaveRoster = jest.fn().mockResolvedValue(true);
    const rsvpRequests: Array<Record<string, unknown>> = [];

    const singleEventSchedule = {
      ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
      data: [
        {
          ...BASE_RELATIONAL_SCHEDULE_RESPONSE.data[0],
          userRsvp: {
            status: 'attending' as const,
            plusOneCount: 0,
            dietaryNotes: '',
            memberRsvps: [
              { householdMemberId: 'm-primary', status: 'attending' as const, mealOptionId: null, dietaryNotes: null },
              { householdMemberId: 'm-plusone', status: 'pending' as const, mealOptionId: null, dietaryNotes: null },
            ],
          },
        },
      ],
    };

    mockFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => singleEventSchedule,
        };
      }
      if (url.includes('/api/rsvp') && !url.includes('/draft')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        rsvpRequests.push(parsed);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [],
            emailReceipt: { status: 'skipped_unconfigured' },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      };
    });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="PLUS1DIET26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
          onSaveRoster={onSaveRoster}
        />
      </ToastProvider>
    );

    const plusOneCard = await screen.findByTestId('household-member-card-m-plusone');
    const dietaryInput = within(plusOneCard).getByLabelText(/Standing Allergies/i);

    // 1. Roster-only save (Save Party Details) with unnamed PLUS_ONE dietary note
    fireEvent.change(dietaryInput, { target: { value: 'Vegetarian, Nut-Free' } });
    fireEvent.click(screen.getByTestId('save-party-roster-button'));

    await waitFor(() => {
      expect(onSaveRoster).toHaveBeenCalledTimes(1);
    });
    const rosterPayload = onSaveRoster.mock.calls[0][0] as Array<Record<string, unknown>>;
    const plusOneRosterEntry = rosterPayload.find((m) => m.id === 'm-plusone');
    expect(plusOneRosterEntry).toEqual({
      id: 'm-plusone',
      fullName: '',
      dietaryNotes: 'Vegetarian, Nut-Free',
    });
    expect(plusOneRosterEntry).not.toHaveProperty('email');
    expect(plusOneRosterEntry).not.toHaveProperty('phone');

    // 2. Single-event submit (Save Event RSVP) with updated unnamed PLUS_ONE dietary note
    fireEvent.change(dietaryInput, { target: { value: 'Vegan, Tree nut allergy' } });
    const welcomeCard = screen.getByTestId('rsvp-card-se-welcome');
    fireEvent.click(within(welcomeCard).getByRole('button', { name: /Save Event RSVP/i }));

    await waitFor(() => {
      expect(rsvpRequests).toHaveLength(1);
    });
    const singlePartyMembers = rsvpRequests[0].partyMembers as Array<Record<string, unknown>>;
    expect(singlePartyMembers).toEqual(
      expect.arrayContaining([
        {
          id: 'm-plusone',
          fullName: '',
          dietaryNotes: 'Vegan, Tree nut allergy',
        },
      ])
    );
    const singlePlusOne = singlePartyMembers.find((m) => m.id === 'm-plusone');
    expect(singlePlusOne).not.toHaveProperty('email');
    expect(singlePlusOne).not.toHaveProperty('phone');

    // 3. Batch submit (Submit All RSVPs) with another updated unnamed PLUS_ONE dietary note
    fireEvent.change(dietaryInput, { target: { value: 'Dairy-Free' } });
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

    await waitFor(() => {
      expect(rsvpRequests).toHaveLength(2);
    });
    const batchPartyMembers = rsvpRequests[1].partyMembers as Array<Record<string, unknown>>;
    expect(batchPartyMembers).toEqual(
      expect.arrayContaining([
        {
          id: 'm-plusone',
          fullName: '',
          dietaryNotes: 'Dairy-Free',
        },
      ])
    );
    const batchPlusOne = batchPartyMembers.find((m) => m.id === 'm-plusone');
    expect(batchPlusOne).not.toHaveProperty('email');
    expect(batchPlusOne).not.toHaveProperty('phone');
  });

  it('bypasses hidden PLUS_ONE email/phone validation and omits PLUS_ONE contact fields across all save paths', async () => {
    const onSaveRoster = jest.fn().mockResolvedValue(true);
    const rsvpRequests: Array<Record<string, unknown>> = [];

    const scheduleWithImportedPlusOneContacts = {
      ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
      householdMembers: BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers.map((m) =>
        m.id === 'm-plusone'
          ? {
            ...m,
            email: 'not-a-valid-email',
            phone: 'bad-phone-###',
          }
          : m
      ),
      data: [
        {
          ...BASE_RELATIONAL_SCHEDULE_RESPONSE.data[0],
          userRsvp: {
            status: 'attending' as const,
            plusOneCount: 0,
            dietaryNotes: '',
            memberRsvps: [
              { householdMemberId: 'm-primary', status: 'attending' as const, mealOptionId: null, dietaryNotes: null },
              { householdMemberId: 'm-plusone', status: 'pending' as const, mealOptionId: null, dietaryNotes: null },
            ],
          },
        },
      ],
    };

    mockFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/schedule')) {
        return {
          ok: true,
          status: 200,
          json: async () => scheduleWithImportedPlusOneContacts,
        };
      }
      if (url.includes('/api/rsvp') && !url.includes('/draft')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        rsvpRequests.push(parsed);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [],
            emailReceipt: { status: 'skipped_unconfigured' },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true }),
      };
    });

    render(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="HIDDENCONTACT26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
          onSaveRoster={onSaveRoster}
        />
      </ToastProvider>
    );

    const plusOneCard = await screen.findByTestId('household-member-card-m-plusone');
    const dietaryInput = within(plusOneCard).getByLabelText(/Standing Allergies/i);

    // 1. Save Party Details succeeds without contact validation deadlock
    fireEvent.change(dietaryInput, { target: { value: 'Gluten-Free' } });
    fireEvent.click(screen.getByTestId('save-party-roster-button'));

    await waitFor(() => {
      expect(onSaveRoster).toHaveBeenCalledTimes(1);
    });
    const rosterPlusOne = (onSaveRoster.mock.calls[0][0] as Array<Record<string, unknown>>).find(
      (m) => m.id === 'm-plusone'
    );
    expect(rosterPlusOne).not.toHaveProperty('email');
    expect(rosterPlusOne).not.toHaveProperty('phone');

    // 2. Save Event RSVP succeeds without contact validation deadlock
    fireEvent.change(dietaryInput, { target: { value: 'Nut-Free' } });
    const welcomeCard = screen.getByTestId('rsvp-card-se-welcome');
    fireEvent.click(within(welcomeCard).getByRole('button', { name: /Save Event RSVP/i }));

    await waitFor(() => {
      expect(rsvpRequests).toHaveLength(1);
    });
    const singlePlusOne = (rsvpRequests[0].partyMembers as Array<Record<string, unknown>>).find(
      (m) => m.id === 'm-plusone'
    );
    expect(singlePlusOne).not.toHaveProperty('email');
    expect(singlePlusOne).not.toHaveProperty('phone');

    // 3. Submit All RSVPs succeeds without contact validation deadlock
    fireEvent.change(dietaryInput, { target: { value: 'Shellfish allergy' } });
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

    await waitFor(() => {
      expect(rsvpRequests).toHaveLength(2);
    });
    const batchPlusOne = (rsvpRequests[1].partyMembers as Array<Record<string, unknown>>).find(
      (m) => m.id === 'm-plusone'
    );
    expect(batchPlusOne).not.toHaveProperty('email');
    expect(batchPlusOne).not.toHaveProperty('phone');
  });

  it('exposes aria-expanded and aria-controls on party toggles, labels CHILD as Edit Name, and renders PLUS_ONE dietary badges and persistence note', async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        ...BASE_RELATIONAL_SCHEDULE_RESPONSE,
        householdMembers: [
          ...BASE_RELATIONAL_SCHEDULE_RESPONSE.householdMembers,
          {
            id: 'm-child',
            fullName: 'Maya Rivera',
            role: 'CHILD' as const,
            email: null,
            phone: null,
            dietaryNotes: 'Tree nut allergy',
            tags: [],
            displayOrder: 2,
          },
        ],
      }),
    });

    const { container } = render(
      <ToastProvider>
        <HouseholdRsvpWorkspace
          invitationCode="A11YRAIL26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
        />
      </ToastProvider>
    );

    const primaryCard = await screen.findByTestId('household-member-card-m-primary');
    const childCard = screen.getByTestId('household-member-card-m-child');
    const plusOneCard = screen.getByTestId('household-member-card-m-plusone');

    // Adult card uses Edit Contact with aria-expanded="false" and aria-controls
    const adultToggle = within(primaryCard).getByRole('button', { name: /^Edit Contact$/i });
    expect(adultToggle).toHaveAttribute('aria-expanded', 'false');
    expect(adultToggle).toHaveAttribute('aria-controls', 'party-member-details-m-primary');
    expect(document.getElementById('party-member-details-m-primary')).toBeNull();

    fireEvent.click(adultToggle);
    expect(adultToggle).toHaveAttribute('aria-expanded', 'true');
    expect(adultToggle).toHaveTextContent('Hide Details');
    expect(document.getElementById('party-member-details-m-primary')).toBeInTheDocument();

    // Child card uses Edit Name with aria-expanded="false" and aria-controls
    const childToggle = within(childCard).getByRole('button', { name: /^Edit Name$/i });
    expect(childToggle).toHaveAttribute('aria-expanded', 'false');
    expect(childToggle).toHaveAttribute('aria-controls', 'party-member-details-m-child');
    expect(within(childCard).queryByRole('button', { name: /^Edit Contact$/i })).not.toBeInTheDocument();

    fireEvent.click(childToggle);
    expect(childToggle).toHaveAttribute('aria-expanded', 'true');
    expect(childToggle).toHaveTextContent('Hide Details');
    expect(document.getElementById('party-member-details-m-child')).toBeInTheDocument();

    // PLUS_ONE card renders persistence note and derived dietaryBadges
    expect(
      within(plusOneCard).getByText(/Saved even before you add a companion name\./i)
    ).toBeInTheDocument();
    fireEvent.change(within(plusOneCard).getByLabelText(/Standing Allergies/i), {
      target: { value: 'Vegetarian, Nut-Free' },
    });
    expect(within(plusOneCard).getByText('Vegetarian')).toBeInTheDocument();
    expect(within(plusOneCard).getByText('Nut-Free')).toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('emits explicit partyMembers: null or events: null on partial revert, clearWorkspace on full revert, and retries transient PATCH failures with bounded backoff', async () => {
    jest.useFakeTimers();
    try {
      const draftRequests: Array<Record<string, unknown>> = [];
      let failNextDraftCount = 0;

      const scheduleData = [
        {
          id: 'se-welcome',
          title: 'Welcome Drinks',
          date: '2026-10-14T18:00:00.000Z',
          location: 'Rooftop Lounge',
          isPrivate: false,
          rsvpEnabled: true,
          mealOptions: [],
          customQuestions: [],
          userRsvp: null,
        },
      ];
      const members = [
        {
          id: 'm-primary',
          fullName: 'Alex Rivera',
          firstName: 'Alex',
          lastName: 'Rivera',
          role: 'PRIMARY' as const,
          email: '',
          phone: '',
          dietaryNotes: '',
          tags: [],
          displayOrder: 0,
          seatNumber: null,
        },
      ];

      mockFetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/rsvp/draft') && init?.method === 'PATCH') {
          const parsed = JSON.parse(String(init.body || '{}'));
          draftRequests.push(parsed);
          if (failNextDraftCount > 0) {
            failNextDraftCount -= 1;
            return {
              ok: false,
              status: 500,
              json: async () => ({ success: false, error: 'Temporary error' }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: { rsvpDraft: { updatedAt: new Date().toISOString(), ...parsed } },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: scheduleData,
            householdMembers: members,
            rsvpOpen: true,
          }),
        };
      });

      render(
        <HouseholdRsvpWorkspace
          invitationCode="PARTIAL26"
          guestName="Alex Rivera"
          householdName="Rivera Household"
          initialMembers={members}
          initialSchedule={{
            events: scheduleData,
            plusOneAllocations: 0,
            savedPlusOneNames: [],
            rsvpOpen: true,
            rsvpDeadlineDate: '2026-10-01',
            rsvpFormattedDeadline: 'October 1, 2026',
            rsvpClosedMessage: '',
            showAddToCalendar: true,
            timezone: 'UTC',
          }}
        />
      );

      // 1. Dirty both party dietary notes and event attendance
      const primaryCard = screen.getByTestId('household-member-card-m-primary');
      const dietaryInput = within(primaryCard).getByLabelText(/Standing Allergies/i);
      fireEvent.change(dietaryInput, { target: { value: 'Vegan' } });

      const welcomeCard = screen.getByTestId('rsvp-card-se-welcome');
      fireEvent.click(within(welcomeCard).getByRole('radio', { name: /^Attending$/i }));

      await act(async () => {
        jest.advanceTimersByTime(700);
        await Promise.resolve();
      });

      expect(draftRequests).toHaveLength(1);
      expect(draftRequests[0].partyMembers).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 'm-primary', dietaryNotes: 'Vegan' })])
      );
      expect(draftRequests[0].events).toEqual(
        expect.objectContaining({ 'se-welcome': expect.objectContaining({ status: 'attending' }) })
      );

      // 2. Revert party dietary notes while event remains dirty -> emits partyMembers: null
      // Simulate 1 transient 500 failure first to verify bounded retry backoff succeeds
      failNextDraftCount = 1;
      fireEvent.change(dietaryInput, { target: { value: '' } });

      await act(async () => {
        jest.advanceTimersByTime(700);
        await Promise.resolve();
      });
      // First attempt failed with 500
      expect(draftRequests).toHaveLength(2);
      expect(draftRequests[1].partyMembers).toBeNull();
      expect(draftRequests[1].events).toEqual(
        expect.objectContaining({ 'se-welcome': expect.objectContaining({ status: 'attending' }) })
      );

      // Bounded backoff (1200ms) retries and succeeds
      await act(async () => {
        jest.advanceTimersByTime(1300);
        await Promise.resolve();
      });
      expect(draftRequests).toHaveLength(3);
      expect(draftRequests[2].partyMembers).toBeNull();
      expect(draftRequests[2].events).toEqual(
        expect.objectContaining({ 'se-welcome': expect.objectContaining({ status: 'attending' }) })
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('expands receipt, hands off focus, lists all saved events, and keeps .ics visible when declining a single event via Save Event RSVP', async () => {
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoViewMock = jest.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    try {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => BASE_RELATIONAL_SCHEDULE_RESPONSE,
        })
        // 1st save: Save Welcome Drinks as Attending via single-event save
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                id: 'rsvp-welcome',
                subEventId: 'se-welcome',
                status: 'attending',
                plusOneCount: 0,
                dietaryNotes: '',
                memberRsvps: [
                  { householdMemberId: 'm-primary', status: 'attending', mealOptionId: '', dietaryNotes: '' },
                  { householdMemberId: 'm-plusone', status: 'declined', mealOptionId: '', dietaryNotes: '' },
                ],
              },
            ],
            emailReceipt: { status: 'sent', maskedEmail: 'a***x@example.com' },
          }),
        })
        // 2nd save: Decline Reception Dinner via single-event save
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                id: 'rsvp-reception',
                subEventId: 'se-reception',
                status: 'declined',
                plusOneCount: 0,
                dietaryNotes: '',
                memberRsvps: [
                  { householdMemberId: 'm-primary', status: 'declined', mealOptionId: '', dietaryNotes: '' },
                  { householdMemberId: 'm-plusone', status: 'declined', mealOptionId: '', dietaryNotes: '' },
                ],
              },
            ],
            emailReceipt: { status: 'sent', maskedEmail: 'a***x@example.com' },
          }),
        });

      render(
        <HouseholdRsvpWorkspace
          mode="inline"
          householdName="Alex Rivera Household"
        />
      );

      const welcomeCard = await screen.findByTestId('rsvp-card-se-welcome');
      const welcomeAlexRow = screen.getByTestId('rsvp-member-row-se-welcome-m-primary');
      fireEvent.click(within(welcomeAlexRow).getByRole('radio', { name: 'Attending' }));
      fireEvent.click(within(welcomeCard).getByRole('button', { name: 'Save Event RSVP' }));

      await screen.findByTestId('rsvp-workspace-success-banner');
      expect(screen.getByTestId('rsvp-receipt-email-status')).toHaveTextContent(
        'Updated Welcome Drinks · Saved RSVPs for 1 event (1 undecided) · Confirmation email sent to a***x@example.com'
      );

      // Collapse the receipt before saving the second event
      const toggleBtn = screen.getByTestId('rsvp-receipt-toggle-button');
      fireEvent.click(toggleBtn);
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('rsvp-receipt-details')).not.toBeInTheDocument();

      scrollIntoViewMock.mockClear();

      // Decline Reception Dinner via Save Event RSVP
      fireEvent.click(screen.getByTestId('rsvp-all-declined-se-reception'));
      const receptionCard = screen.getByTestId('rsvp-card-se-reception');
      fireEvent.click(within(receptionCard).getByRole('button', { name: 'Save Event RSVP' }));

      // Receipt uncollapses, moves focus to receipt heading, shows both saved events, and keeps .ics visible
      await waitFor(() => {
        expect(screen.getByTestId('rsvp-receipt-toggle-button')).toHaveAttribute(
          'aria-expanded',
          'true'
        );
        expect(screen.getByTestId('rsvp-receipt-details')).toBeInTheDocument();
        expect(scrollIntoViewMock).toHaveBeenCalledWith({
          behavior: 'smooth',
          block: 'nearest',
        });
        expect(screen.getByTestId('rsvp-receipt-heading')).toHaveFocus();
      });

      expect(screen.getByTestId('rsvp-receipt-email-status')).toHaveTextContent(
        'Updated Reception Dinner · Saved RSVPs for all 2 events · Confirmation email sent to a***x@example.com'
      );
      expect(screen.getByTestId('rsvp-receipt-row-se-welcome')).toBeInTheDocument();
      expect(screen.getByTestId('rsvp-receipt-row-se-reception')).toHaveAttribute(
        'data-just-updated',
        'true'
      );
      expect(screen.getByTestId('rsvp-receipt-updated-badge-se-reception')).toHaveTextContent(
        'Just updated'
      );
      expect(screen.getByTestId('rsvp-receipt-export-ics-button')).toBeInTheDocument();
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('requires explicit Space/Enter activation on attendance radios and preserves meals and custom answers across Declined -> Attending', async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'se-reception',
            title: 'Reception Dinner',
            description: 'Dinner and dancing.',
            startTime: '2026-10-17T22:00:00.000Z',
            endTime: '2026-10-18T03:00:00.000Z',
            category: 'Reception',
            locationName: 'Grand Ballroom',
            location: '200 Harbor Ave',
            attireRules: 'Cocktail Attire',
            isPrivate: false,
            isReadOnly: false,
            mealOptions: [
              { id: 'meal-salmon', label: 'Herb-Crusted Salmon', dietaryTags: [] },
              { id: 'meal-risotto', label: 'Wild Mushroom Risotto', dietaryTags: [] },
            ],
            customQuestions: [
              {
                id: 'q-song',
                prompt: 'Song Request',
                type: 'text',
                required: false,
                options: [],
              },
            ],
            userRsvp: {
              status: 'attending',
              plusOneCount: 0,
              dietaryNotes: '',
              mealSelections: ['meal-salmon'],
              customAnswers: { 'q-song': 'September' },
              memberRsvps: [
                {
                  householdMemberId: 'm-primary',
                  status: 'attending',
                  mealOptionId: 'meal-salmon',
                  dietaryNotes: '',
                },
              ],
            },
          },
        ],
        householdMembers: [
          {
            id: 'm-primary',
            fullName: 'Alex Rivera',
            role: 'PRIMARY',
            displayOrder: 0,
            email: 'alex@example.com',
            phone: null,
            dietaryNotes: '',
          },
        ],
        plusOneAllocations: 0,
        savedPlusOneNames: [],
        rsvpOpen: true,
        rsvpDeadlineDate: '2026-10-01',
        rsvpFormattedDeadline: 'October 1, 2026',
        rsvpClosedMessage: '',
        showAddToCalendar: true,
        timezone: 'UTC',
      }),
    });

    render(
      <HouseholdRsvpWorkspace
        mode="inline"
        householdName="Alex Rivera Household"
      />
    );

    const memberRow = await screen.findByTestId('rsvp-member-row-se-reception-m-primary');
    const attendingRadio = within(memberRow).getByRole('radio', { name: 'Attending' });
    const declinedRadio = within(memberRow).getByRole('radio', { name: 'Declined' });
    const mealSelect = within(memberRow).getByLabelText(/Entrée selection for Alex Rivera/i);
    const songInput = screen.getByLabelText(/Song Request/i);

    expect(mealSelect).toHaveValue('meal-salmon');
    expect(songInput).toHaveValue('September');

    // ArrowRight moves focus to Declined without changing attendance or hiding selections
    attendingRadio.focus();
    fireEvent.keyDown(attendingRadio, { key: 'ArrowRight' });
    expect(declinedRadio).toHaveFocus();
    expect(declinedRadio).toHaveAttribute('tabIndex', '0');
    expect(attendingRadio).toHaveAttribute('aria-checked', 'true');
    expect(declinedRadio).toHaveAttribute('aria-checked', 'false');
    expect(within(memberRow).getByLabelText(/Entrée selection for Alex Rivera/i)).toHaveValue(
      'meal-salmon'
    );

    // Pressing Space commits Declined and hides meal & custom question inputs
    fireEvent.keyDown(declinedRadio, { key: ' ' });
    expect(declinedRadio).toHaveAttribute('aria-checked', 'true');
    expect(within(memberRow).queryByLabelText(/Entrée selection for Alex Rivera/i)).toBeNull();
    expect(screen.queryByLabelText(/Song Request/i)).toBeNull();

    // Navigating back to Attending and pressing Enter restores meal and custom answer intact
    fireEvent.keyDown(declinedRadio, { key: 'ArrowLeft' });
    expect(attendingRadio).toHaveFocus();
    expect(declinedRadio).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(attendingRadio, { key: 'Enter' });

    expect(attendingRadio).toHaveAttribute('aria-checked', 'true');
    expect(within(memberRow).getByLabelText(/Entrée selection for Alex Rivera/i)).toHaveValue(
      'meal-salmon'
    );
    expect(screen.getByLabelText(/Song Request/i)).toHaveValue('September');
  });

  it('displays server-error heading, populates LiveStatusRegion, focuses Retry RSVP, and re-runs failed RSVP request on 500 error', async () => {
    let rsvpPostAttempts = 0;
    const fetchMock = global.fetch as jest.Mock;
    fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : String((input as { url?: string })?.url ?? '');
      if (url.includes('/api/rsvp/draft')) {
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      if (url.includes('/api/rsvp') && init?.method === 'POST') {
        rsvpPostAttempts += 1;
        if (rsvpPostAttempts === 1) {
          return {
            ok: false,
            status: 500,
            json: async () => ({
              success: false,
              error: 'We ran into a temporary server issue. Your selections are still here.',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [
              {
                subEventId: 'se-ceremony',
                status: 'attending',
                plusOneCount: 0,
                dietaryNotes: '',
                mealSelections: [],
                customAnswers: {},
                plusOneNames: [],
                memberRsvps: [
                  {
                    householdMemberId: 'm-1',
                    status: 'attending',
                    mealOptionId: '',
                    dietaryNotes: '',
                  },
                ],
              },
            ],
          }),
        };
      }
      if (url.includes('/api/rsvp/draft')) {
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });

    const { container } = render(
      <HouseholdRsvpWorkspace
        invitationCode="VANCE26"
        guestName="Eleanor Vance"
        initialMembers={[
          {
            id: 'm-1',
            fullName: 'Eleanor Vance',
            firstName: 'Eleanor',
            lastName: 'Vance',
            role: 'PRIMARY',
            email: 'eleanor@example.org',
            phone: null,
            dietaryNotes: null,
            tags: [],
            displayOrder: 0,
            seatNumber: null,
          },
        ]}
        initialSchedule={{
          events: [
            {
              id: 'se-ceremony',
              title: 'Wedding Ceremony',
              startTime: '2026-09-20T16:30:00.000Z',
              endTime: '2026-09-20T18:00:00.000Z',
              category: 'Ceremony',
              locationName: 'Conservatory Garden',
              location: '',
              attireRules: null,
              description: '',
              isPrivate: false,
              isReadOnly: false,
              mealOptions: [],
              customQuestions: [],
              userRsvp: null,
            },
          ],
          plusOneAllocations: 0,
          savedPlusOneNames: [],
          rsvpOpen: true,
          rsvpDeadlineDate: '2026-09-01',
          rsvpFormattedDeadline: 'September 1, 2026',
          timezone: 'America/Los_Angeles',
          rsvpClosedMessage: null,
          showAddToCalendar: false,
        }}
      />
    );

    const card = await screen.findByTestId('rsvp-card-se-ceremony');
    fireEvent.click(within(card).getByRole('radio', { name: /Attending/i }));
    fireEvent.click(screen.getByTestId('rsvp-workspace-submit-all'));

    const banner = await screen.findByTestId('rsvp-workspace-error-banner');
    expect(banner).toHaveTextContent('Could not save your RSVP');
    expect(banner).toHaveTextContent(/temporary server issue/i);

    const statusRegion = container.querySelector('[role="status"]');
    expect(statusRegion).toHaveTextContent(/temporary server issue/i);

    const retryBtn = within(banner).getByRole('button', { name: /Retry RSVP/i });
    await waitFor(() => {
      expect(document.activeElement).toBe(retryBtn);
    });
    expect(await axe(container)).toHaveNoViolations();

    // Clicking Retry RSVP re-runs the failed request and succeeds
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(screen.queryByTestId('rsvp-workspace-error-banner')).not.toBeInTheDocument();
    });
    expect(rsvpPostAttempts).toBe(2);
  });
});
