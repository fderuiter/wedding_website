import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import {
  HouseholdRsvpWorkspace,
  deriveMemberDietaryBadges,
  formatRoleLabel,
} from '../HouseholdRsvpWorkspace';
import GuestPortalClient from '@/app/guest/GuestPortalClient';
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
});
