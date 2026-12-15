import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import InteractiveTimeline from '../InteractiveTimeline';
import { DemoContext, type DemoContextValue } from '@/components/demo/DemoContext';
import type { ContentNodeDTO } from '@/features/content';
import type { InitialScheduleMeta } from '@/types/guestBootstrap';
import { notifyGuestSessionChanged } from '@/utils/guestSessionEvents';

expect.extend(toHaveNoViolations);

describe('InteractiveTimeline Component', () => {
  const sampleEvents: ContentNodeDTO[] = [
    {
      id: 'event-1',
      type: 'Schedule',
      tags: ['Schedule'],
      data: {
        title: 'Rehearsal Dinner',
        startTime: '2026-06-19T18:00:00.000Z',
        endTime: '2026-06-19T21:00:00.000Z',
        categoryTags: ['Rehearsal'],
        locationName: 'The Oak Room',
        attireRules: 'Smart Casual',
        description: 'Welcome dinner for family and wedding party.',
      },
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    },
    {
      id: 'event-2',
      type: 'Schedule',
      tags: ['Schedule'],
      data: {
        title: 'Wedding Ceremony',
        startTime: '2026-06-20T15:00:00.000Z',
        endTime: '2026-06-20T16:00:00.000Z',
        categoryTags: ['Ceremony'],
        locationName: 'St. Mary Church',
        attireRules: 'Formal Black Tie Optional',
        description: 'Exchange of vows.',
      },
      createdAt: new Date('2026-01-02'),
      updatedAt: new Date('2026-01-02'),
    },
    {
      id: 'event-3',
      type: 'Schedule',
      tags: ['Schedule'],
      data: {
        title: 'Evening Reception',
        startTime: '2026-06-20T18:00:00.000Z',
        endTime: '2026-06-20T23:00:00.000Z',
        categoryTags: ['Reception'],
        locationName: 'Grand Crystal Ballroom',
        attireRules: 'Cocktail Attire',
        description: 'Dinner, drinks, and dancing.',
      },
      createdAt: new Date('2026-01-03'),
      updatedAt: new Date('2026-01-03'),
    },
  ];

  it('renders interactive timeline header and filter tabs', () => {
    render(<InteractiveTimeline events={sampleEvents} timezone="UTC" title="Wedding Weekend Schedule" />);

    expect(screen.getByText('Wedding Weekend Schedule')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'All' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Rehearsal' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Ceremony' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Reception' })).toBeInTheDocument();
  });

  it('renders day section headings and event cards in ascending chronological order', () => {
    render(<InteractiveTimeline events={sampleEvents} timezone="UTC" />);

    const dayHeadings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(dayHeadings).toEqual(['Friday, June 19, 2026', 'Saturday, June 20, 2026']);

    const titles = screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent);
    expect(titles).toEqual(['Rehearsal Dinner', 'Wedding Ceremony', 'Evening Reception']);
  });

  it('filters events when category filter button is clicked', () => {
    render(<InteractiveTimeline events={sampleEvents} timezone="UTC" />);

    // Click Ceremony tab
    const ceremonyTab = screen.getByRole('tab', { name: 'Ceremony' });
    fireEvent.click(ceremonyTab);

    expect(screen.getByText('Wedding Ceremony')).toBeInTheDocument();
    expect(screen.queryByText('Rehearsal Dinner')).not.toBeInTheDocument();
    expect(screen.queryByText('Evening Reception')).not.toBeInTheDocument();

    // Click All tab
    const allTab = screen.getByRole('tab', { name: 'All' });
    fireEvent.click(allTab);

    expect(screen.getByText('Rehearsal Dinner')).toBeInTheDocument();
    expect(screen.getByText('Wedding Ceremony')).toBeInTheDocument();
    expect(screen.getByText('Evening Reception')).toBeInTheDocument();
  });

  it('displays location, attire rules, and per-event calendar export button with unique menu IDs', () => {
    render(<InteractiveTimeline events={sampleEvents} timezone="UTC" />);

    expect(screen.getByText('The Oak Room')).toBeInTheDocument();
    expect(screen.getByText('Smart Casual')).toBeInTheDocument();

    const calendarButtons = screen.getAllByRole('button', { name: /add to calendar/i });
    expect(calendarButtons.length).toBe(3);

    const triggerIds = calendarButtons.map((btn) => btn.getAttribute('id'));
    expect(new Set(triggerIds).size).toBe(3);
    for (const btn of calendarButtons) {
      expect(btn).not.toHaveAttribute('aria-controls');
    }

    const menuIds: Array<string | null> = [];
    for (let i = 0; i < calendarButtons.length; i += 1) {
      fireEvent.click(calendarButtons[i]);
      const openMenu = screen.getByRole('menu');
      const controlledId = calendarButtons[i].getAttribute('aria-controls');
      expect(controlledId).toBeTruthy();
      expect(openMenu).toHaveAttribute('id', controlledId);
      expect(openMenu).toHaveAttribute('aria-labelledby', triggerIds[i]);
      menuIds.push(controlledId);
      fireEvent.keyDown(document, { key: 'Escape' });
    }
    expect(new Set(menuIds).size).toBe(3);
  });

  it('returns null when no structured events exist', () => {
    const { container } = render(<InteractiveTimeline events={[]} timezone="UTC" />);
    expect(container.firstChild).toBeNull();
  });

  it('assigns roving tabIndex to category tabs', () => {
    render(<InteractiveTimeline events={sampleEvents} timezone="UTC" />);

    const allTab = screen.getByRole('tab', { name: 'All' });
    const rehearsalTab = screen.getByRole('tab', { name: 'Rehearsal' });
    const ceremonyTab = screen.getByRole('tab', { name: 'Ceremony' });
    const receptionTab = screen.getByRole('tab', { name: 'Reception' });

    expect(allTab).toHaveAttribute('tabindex', '0');
    expect(rehearsalTab).toHaveAttribute('tabindex', '-1');
    expect(ceremonyTab).toHaveAttribute('tabindex', '-1');
    expect(receptionTab).toHaveAttribute('tabindex', '-1');

    fireEvent.click(ceremonyTab);

    expect(allTab).toHaveAttribute('tabindex', '-1');
    expect(ceremonyTab).toHaveAttribute('tabindex', '0');
  });

  it('handles arrow, Home, and End key navigation across category tabs', () => {
    render(<InteractiveTimeline events={sampleEvents} timezone="UTC" />);

    const allTab = screen.getByRole('tab', { name: 'All' });
    const rehearsalTab = screen.getByRole('tab', { name: 'Rehearsal' });
    const ceremonyTab = screen.getByRole('tab', { name: 'Ceremony' });
    const receptionTab = screen.getByRole('tab', { name: 'Reception' });

    // ArrowRight: All -> Rehearsal
    fireEvent.keyDown(allTab, { key: 'ArrowRight' });
    expect(rehearsalTab).toHaveFocus();
    expect(rehearsalTab).toHaveAttribute('tabindex', '0');
    expect(screen.getByText('Rehearsal Dinner')).toBeInTheDocument();
    expect(screen.queryByText('Wedding Ceremony')).not.toBeInTheDocument();

    // ArrowDown: Rehearsal -> Ceremony
    fireEvent.keyDown(rehearsalTab, { key: 'ArrowDown' });
    expect(ceremonyTab).toHaveFocus();
    expect(ceremonyTab).toHaveAttribute('tabindex', '0');

    // End: Ceremony -> Reception
    fireEvent.keyDown(ceremonyTab, { key: 'End' });
    expect(receptionTab).toHaveFocus();
    expect(receptionTab).toHaveAttribute('tabindex', '0');

    // ArrowRight (wrapping): Reception -> All
    fireEvent.keyDown(receptionTab, { key: 'ArrowRight' });
    expect(allTab).toHaveFocus();
    expect(allTab).toHaveAttribute('tabindex', '0');

    // ArrowLeft (wrapping): All -> Reception
    fireEvent.keyDown(allTab, { key: 'ArrowLeft' });
    expect(receptionTab).toHaveFocus();

    // Home: Reception -> All
    fireEvent.keyDown(receptionTab, { key: 'Home' });
    expect(allTab).toHaveFocus();
    expect(allTab).toHaveAttribute('tabindex', '0');
  });

  it('maintains ARIA controls and labelledby linkages between tab buttons and tabpanel', () => {
    render(<InteractiveTimeline events={sampleEvents} timezone="UTC" />);

    const allTab = screen.getByRole('tab', { name: 'All' });
    const ceremonyTab = screen.getByRole('tab', { name: 'Ceremony' });

    expect(allTab).toHaveAttribute('id', 'timeline-tab-all');
    expect(allTab).toHaveAttribute('aria-controls', 'timeline-events-panel');
    expect(ceremonyTab).toHaveAttribute('id', 'timeline-tab-ceremony');
    expect(ceremonyTab).toHaveAttribute('aria-controls', 'timeline-events-panel');

    const tabPanel = screen.getByRole('tabpanel');
    expect(tabPanel).toHaveAttribute('id', 'timeline-events-panel');
    expect(tabPanel).toHaveAttribute('aria-labelledby', 'timeline-tab-all');
    expect(tabPanel).toHaveAttribute('tabindex', '0');

    fireEvent.click(ceremonyTab);
    expect(tabPanel).toHaveAttribute('aria-labelledby', 'timeline-tab-ceremony');
  });

  it('announces live status updates for filter changes', () => {
    render(<InteractiveTimeline events={sampleEvents} timezone="UTC" />);

    const statusRegion = screen.getByRole('status');
    expect(statusRegion).toHaveAttribute('aria-live', 'polite');
    expect(statusRegion).toHaveTextContent('Showing 3 events for All categories');

    const ceremonyTab = screen.getByRole('tab', { name: 'Ceremony' });
    fireEvent.click(ceremonyTab);

    expect(statusRegion).toHaveTextContent('Showing 1 event for Ceremony');
  });

  it('omits filter tabs, status region, and tabpanel semantics when only one category exists and passes axe', async () => {
    const singleCategoryEvents: ContentNodeDTO[] = [sampleEvents[0]];
    const { container } = render(<InteractiveTimeline events={singleCategoryEvents} timezone="UTC" />);

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('tabpanel')).not.toBeInTheDocument();

    const panel = container.querySelector('#timeline-events-panel');
    expect(panel).toBeInTheDocument();
    expect(panel).not.toHaveAttribute('role');
    expect(panel).not.toHaveAttribute('aria-labelledby');
    expect(panel).not.toHaveAttribute('tabIndex');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('applies custom category accent colors when provided in event categoryColors or structured tags', () => {
    const eventsWithCategoryColors: ContentNodeDTO[] = [
      {
        id: 'event-accent-1',
        type: 'Schedule',
        tags: ['Schedule'],
        data: {
          title: 'Ceremony Event',
          startTime: '2026-06-20T14:00:00.000Z',
          categoryTags: ['Ceremony'],
          categoryColors: {
            Ceremony: { bg: 'rgb(254, 243, 199)', text: 'rgb(146, 64, 14)' },
          },
        },
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      },
      {
        id: 'event-accent-2',
        type: 'Schedule',
        tags: ['Schedule'],
        data: {
          title: 'Reception Party',
          startTime: '2026-06-20T18:00:00.000Z',
          categoryTags: [
            { name: 'Reception', bg: 'rgb(254, 226, 226)', text: 'rgb(153, 27, 27)' },
          ],
        },
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      },
    ];

    render(<InteractiveTimeline events={eventsWithCategoryColors} timezone="UTC" />);

    // Click Ceremony tab to activate it
    const ceremonyTab = screen.getByRole('tab', { name: 'Ceremony' });
    fireEvent.click(ceremonyTab);

    // Active Ceremony tab should have custom background
    expect(ceremonyTab).toHaveStyle({ backgroundColor: 'rgb(254, 243, 199)', color: 'rgb(146, 64, 14)' });

    // Category tag badge for Ceremony should also have custom styles
    const ceremonyBadge = screen.getByText('Ceremony', { selector: 'span' });
    expect(ceremonyBadge).toHaveStyle({ backgroundColor: 'rgb(254, 243, 199)', color: 'rgb(146, 64, 14)' });

    // Click Reception tab
    const receptionTab = screen.getByRole('tab', { name: 'Reception' });
    fireEvent.click(receptionTab);

    expect(receptionTab).toHaveStyle({ backgroundColor: 'rgb(254, 226, 226)', color: 'rgb(153, 27, 27)' });
    const receptionBadge = screen.getByText('Reception', { selector: 'span' });
    expect(receptionBadge).toHaveStyle({ backgroundColor: 'rgb(254, 226, 226)', color: 'rgb(153, 27, 27)' });
  });

  it('renders EmptyState and hides timeline border when active category has no matching events', () => {
    const { rerender, container } = render(<InteractiveTimeline events={sampleEvents} timezone="UTC" />);

    // Select Rehearsal category
    const rehearsalTab = screen.getByRole('tab', { name: 'Rehearsal' });
    fireEvent.click(rehearsalTab);
    expect(screen.getByText('Rehearsal Dinner')).toBeInTheDocument();

    // Rerender with events omitting Rehearsal category
    const eventsWithoutRehearsal = [sampleEvents[1], sampleEvents[2]];
    rerender(<InteractiveTimeline events={eventsWithoutRehearsal} timezone="UTC" />);

    // EmptyState should be displayed
    expect(screen.getByText('No items found')).toBeInTheDocument();
    expect(screen.getByText('No schedule events found for "Rehearsal".')).toBeInTheDocument();

    // Clear filter button should be rendered
    const clearButton = screen.getByRole('button', { name: 'Clear filter' });
    expect(clearButton).toBeInTheDocument();

    // Vertical timeline border container should not be rendered
    const timelineBorderContainer = container.querySelector('.border-l-2');
    expect(timelineBorderContainer).toBeNull();

    // Category tabs should remain visible
    expect(screen.getByRole('tab', { name: 'All' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Ceremony' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Reception' })).toBeInTheDocument();

    // Click "Clear filter" to reset category filter to "All"
    fireEvent.click(clearButton);

    // Schedule cards should reappear and EmptyState should disappear
    expect(screen.queryByText('No items found')).not.toBeInTheDocument();
    expect(screen.getByText('Wedding Ceremony')).toBeInTheDocument();
    expect(screen.getByText('Evening Reception')).toBeInTheDocument();
  });

  describe('Read-only RSVP badges, invite prompts, and schedule notices', () => {
    beforeEach(() => {
      global.fetch = jest.fn().mockImplementation((url) => {
        if (url === '/api/schedule') {
          return Promise.resolve({
            ok: false,
            json: async () => ({}),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: [] }),
        });
      });
    });

    afterEach(() => {
      jest.resetAllMocks();
    });

    it('derives readOnlyRsvps badges from scalar userRsvp and relational householdMembers while hiding open pending items', async () => {
      (global.fetch as jest.Mock).mockImplementation(async (url) => {
        if (url === '/api/schedule') {
          return {
            ok: true,
            json: async () => ({
              success: true,
              isGuest: true,
              guestName: 'Eleanor Vance',
              rsvpOpen: true,
              rsvpDeadlineDate: '2026-08-15',
              rsvpFormattedDeadline: 'August 15, 2026',
              timezone: 'America/Chicago',
              householdMembers: [
                { id: 'hm-1', fullName: 'Eleanor Vance', role: 'PRIMARY' },
                { id: 'hm-2', fullName: 'Arthur Vance', role: 'PARTNER' },
              ],
              data: [
                {
                  id: 'se-attending',
                  title: 'Welcome Drinks',
                  startTime: '2026-09-18T18:00:00.000Z',
                  category: 'Welcome',
                  isPrivate: true,
                  isReadOnly: false,
                  userRsvp: {
                    status: 'pending',
                    plusOneCount: 0,
                    dietaryNotes: '',
                    memberRsvps: [
                      { householdMemberId: 'hm-1', status: 'attending', mealOptionId: null, dietaryNotes: null },
                      { householdMemberId: 'hm-2', status: 'pending', mealOptionId: null, dietaryNotes: null },
                    ],
                  },
                },
                {
                  id: 'se-declined',
                  title: 'Garden Ceremony',
                  startTime: '2026-09-19T15:00:00.000Z',
                  category: 'Ceremony',
                  isPrivate: false,
                  isReadOnly: false,
                  userRsvp: {
                    status: 'declined',
                    plusOneCount: 0,
                    dietaryNotes: '',
                    memberRsvps: [
                      { memberId: 'hm-1', status: 'declined', mealOptionId: null, dietaryNotes: null },
                    ],
                  },
                },
                {
                  id: 'se-pending',
                  title: 'Evening Reception',
                  startTime: '2026-09-19T18:00:00.000Z',
                  category: 'Reception',
                  isPrivate: false,
                  isReadOnly: false,
                  userRsvp: {
                    status: 'pending',
                    plusOneCount: 0,
                    dietaryNotes: '',
                    memberRsvps: [
                      { householdMemberId: 'hm-1', status: 'declined', mealOptionId: null, dietaryNotes: null },
                      { householdMemberId: 'hm-2', status: 'pending', mealOptionId: null, dietaryNotes: null },
                    ],
                  },
                },
              ],
            }),
          };
        }
        return { ok: false, json: async () => ({}) };
      });

      const { container } = render(
        <InteractiveTimeline
          events={[]}
          timezone="America/Chicago"
          emptyStateMessage="No events"
          readOnlyRsvps
        />
      );

      const attendingBadge = await screen.findByTestId('rsvp-readonly-summary-se-attending');
      expect(attendingBadge).toHaveTextContent('Saved RSVP:');
      expect(attendingBadge).toHaveTextContent('Attending');

      const declinedBadge = screen.getByTestId('rsvp-readonly-summary-se-declined');
      expect(declinedBadge).toHaveTextContent('Declined');

      // Pending RSVP badge is omitted while RSVPs remain open
      expect(screen.queryByTestId('rsvp-readonly-summary-se-pending')).not.toBeInTheDocument();

      // Inline RSVP forms and batch bars are never mounted
      expect(screen.queryByTestId('rsvp-card-se-attending')).not.toBeInTheDocument();
      expect(screen.queryByTestId('rsvp-batch-bar')).not.toBeInTheDocument();

      expect(await axe(container)).toHaveNoViolations();
    });

    it('displays closed banner and renders Pending, Attending, and Declined readOnlyRsvps badges when RSVPs are closed', async () => {
      (global.fetch as jest.Mock).mockImplementation((url) => {
        if (url === '/api/schedule') {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              isGuest: true,
              guestName: 'Taylor Swift',
              rsvpOpen: false,
              rsvpDeadlineDate: '2026-08-15',
              rsvpFormattedDeadline: 'August 15, 2026',
              timezone: 'America/Chicago',
              rsvpClosedMessage: 'RSVPs are closed. Contact hosts@example.com.',
              data: [
                {
                  id: 'se-closed-attending',
                  title: 'Evening Reception',
                  startTime: '2026-09-19T18:00:00.000Z',
                  category: 'Reception',
                  isPrivate: false,
                  isReadOnly: false,
                  userRsvp: { status: 'attending', plusOneCount: 1, dietaryNotes: 'Gluten-free' },
                },
                {
                  id: 'se-closed-pending',
                  title: 'Farewell Brunch',
                  startTime: '2026-09-20T10:00:00.000Z',
                  category: 'Brunch',
                  isPrivate: false,
                  isReadOnly: false,
                  userRsvp: { status: 'pending', plusOneCount: 0, dietaryNotes: '' },
                },
              ],
            }),
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({ success: true, data: [] }) });
      });

      const { container } = render(
        <InteractiveTimeline
          events={[]}
          timezone="America/Chicago"
          emptyStateMessage="No events"
          readOnlyRsvps
        />
      );

      expect(await screen.findByTestId('schedule-rsvp-closed-banner')).toHaveTextContent(
        'RSVPs are closed. Contact hosts@example.com.'
      );

      expect(screen.getByTestId('rsvp-readonly-summary-se-closed-attending')).toHaveTextContent(
        'Attending'
      );
      expect(screen.getByTestId('rsvp-readonly-summary-se-closed-pending')).toHaveTextContent(
        'Pending'
      );

      // Calendar export remains available
      expect(screen.getAllByRole('button', { name: /add to calendar/i })).toHaveLength(2);

      expect(await axe(container)).toHaveNoViolations();
    });

    it('hides RSVP badges and prompts on read-only ContentNode fallback schedule items even when guest is signed in', async () => {
      (global.fetch as jest.Mock).mockImplementation((url) => {
        if (url === '/api/schedule') {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              isGuest: true,
              guestName: 'Jane Bennet',
              plusOneAllocations: 1,
              data: [
                {
                  id: 'cn-fallback-1',
                  title: 'Fallback Ceremony',
                  startTime: '2026-06-20T15:00:00.000Z',
                  category: 'Ceremony',
                  isPrivate: false,
                  isReadOnly: true,
                  userRsvp: null,
                },
              ],
            }),
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({ success: true, data: [] }) });
      });

      render(
        <InteractiveTimeline
          events={[]}
          timezone="UTC"
          emptyStateMessage="No events yet"
          readOnlyRsvps
        />
      );

      expect(await screen.findByText('Fallback Ceremony')).toBeInTheDocument();
      expect(screen.queryByTestId('rsvp-readonly-summary-cn-fallback-1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('rsvp-invite-prompt-cn-fallback-1')).not.toBeInTheDocument();
      expect(screen.queryByTestId('rsvp-card-cn-fallback-1')).not.toBeInTheDocument();
    });

    it('shows inline invite prompt with /guest link or onRequestInvitationCode callback when isGuest is false', async () => {
      const onRequestInvitationCode = jest.fn();
      (global.fetch as jest.Mock).mockImplementation(async (url) => {
        if (url === '/api/schedule') {
          return {
            ok: true,
            json: async () => ({
              success: true,
              isGuest: false,
              guestName: null,
              plusOneAllocations: null,
              rsvpOpen: true,
              rsvpDeadlineDate: '2026-08-15',
              rsvpFormattedDeadline: 'August 15, 2026',
              timezone: 'America/Los_Angeles',
              data: [
                {
                  id: 'se-public',
                  title: 'Wedding Ceremony',
                  startTime: '2026-09-19T22:00:00.000Z',
                  endTime: '2026-09-19T23:00:00.000Z',
                  category: 'Ceremony',
                  isPrivate: false,
                  isReadOnly: false,
                  userRsvp: null,
                },
              ],
            }),
          };
        }
        return { ok: false, json: async () => ({}) };
      });

      const { rerender, container } = render(
        <InteractiveTimeline events={[]} timezone="America/Los_Angeles" emptyStateMessage="No events" />
      );

      const prompt = await screen.findByTestId('rsvp-invite-prompt-se-public');
      expect(prompt).toHaveTextContent(/Have a household invitation code\?/i);
      expect(within(prompt).getByRole('link', { name: /Enter Invitation Code/i })).toHaveAttribute(
        'href',
        '/guest'
      );
      expect(screen.queryByTestId('rsvp-card-se-public')).not.toBeInTheDocument();

      // Deadline banner renders friendly timezone label
      const deadlineBanner = screen.getByTestId('schedule-rsvp-deadline-banner');
      expect(deadlineBanner).toHaveTextContent('Pacific Time (PT)');

      // Calendar export menu passes ctz=America%2FLos_Angeles to Google Calendar URL
      const openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);
      try {
        fireEvent.click(screen.getByRole('button', { name: /add to calendar/i }));
        fireEvent.click(screen.getByRole('menuitem', { name: /^Google$/i }));
        expect(openSpy).toHaveBeenCalledWith(
          expect.stringContaining('ctz=America%2FLos_Angeles'),
          expect.any(String),
          expect.any(String)
        );
      } finally {
        openSpy.mockRestore();
      }

      // Rerendering with onRequestInvitationCode switches link to action button
      rerender(
        <InteractiveTimeline
          events={[]}
          timezone="America/Los_Angeles"
          emptyStateMessage="No events"
          onRequestInvitationCode={onRequestInvitationCode}
        />
      );
      const actionBtn = within(screen.getByTestId('rsvp-invite-prompt-se-public')).getByRole(
        'button',
        { name: /Enter Invitation Code/i }
      );
      fireEvent.click(actionBtn);
      expect(onRequestInvitationCode).toHaveBeenCalledTimes(1);
      expect(await axe(container)).toHaveNoViolations();
    });

    it('renders joined locationName and street location with an accessible Get Directions link', async () => {
      (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
        if (url === '/api/schedule') {
          return {
            ok: true,
            json: async () => ({
              success: true,
              isGuest: false,
              timezone: 'America/Chicago',
              data: [
                {
                  id: 'se-dir-1',
                  title: 'Garden Ceremony',
                  startTime: '2026-06-20T16:00:00.000Z',
                  locationName: 'Rose Pavilion',
                  location: '1000 Lake Cook Rd, Glencoe, IL 60022',
                  category: 'Ceremony',
                  isPrivate: false,
                },
              ],
            }),
          };
        }
        return { ok: false, json: async () => ({}) };
      });

      const { container } = render(
        <InteractiveTimeline events={[]} timezone="America/Chicago" emptyStateMessage="No events" />
      );

      expect(
        await screen.findByText('Rose Pavilion, 1000 Lake Cook Rd, Glencoe, IL 60022')
      ).toBeInTheDocument();

      const dirLink = screen.getByRole('link', {
        name: /Get directions to Rose Pavilion, 1000 Lake Cook Rd, Glencoe, IL 60022/i,
      });
      expect(dirLink).toHaveClass('min-h-11', 'min-w-11');
      expect(dirLink).toHaveAttribute(
        'href',
        'https://www.google.com/maps/dir/?api=1&destination=Rose%20Pavilion%2C%201000%20Lake%20Cook%20Rd%2C%20Glencoe%2C%20IL%2060022'
      );
      expect(dirLink).toHaveAttribute('target', '_blank');
      expect(dirLink).toHaveAttribute('rel', 'noopener noreferrer');

      expect(
        await axe(container, { rules: { 'label-content-name-mismatch': { enabled: true } } })
      ).toHaveNoViolations();
    });

    it('renders unscheduled sub-events with attire guidance while hiding AddToCalendar until startTime is set', () => {
      const mixedEvents: ContentNodeDTO[] = [
        sampleEvents[0],
        {
          id: 'event-brunch-tbd',
          type: 'Schedule',
          tags: ['Schedule'],
          data: {
            title: 'Farewell Brunch',
            startTime: '',
            endTime: '',
            categoryTags: ['Dining'],
            locationName: 'Harbor Patio',
            attireRules: 'Casual Resort Wear',
            description: 'Drop-in coffee and pastries before departures.',
          },
          createdAt: new Date('2026-01-04'),
          updatedAt: new Date('2026-01-04'),
        },
      ];

      render(<InteractiveTimeline events={mixedEvents} timezone="UTC" />);

      expect(screen.getByText('Rehearsal Dinner')).toBeInTheDocument();
      expect(screen.getByText('Farewell Brunch')).toBeInTheDocument();
      expect(screen.getByText('Casual Resort Wear')).toBeInTheDocument();

      // Only the scheduled Rehearsal Dinner card renders Add to Calendar
      const calendarButtons = screen.getAllByRole('button', { name: /add to calendar/i });
      expect(calendarButtons).toHaveLength(1);
    });

    it('hides every AddToCalendar button when showAddToCalendar is disabled via prop or /api/schedule response', async () => {
      const { unmount } = render(
        <InteractiveTimeline events={sampleEvents} timezone="UTC" showAddToCalendar={false} />
      );
      expect(screen.getByText('Wedding Ceremony')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /add to calendar/i })).not.toBeInTheDocument();
      unmount();

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          isGuest: false,
          rsvpOpen: true,
          timezone: 'UTC',
          showAddToCalendar: false,
          data: [
            {
              id: 'se-1',
              title: 'Main Ceremony',
              startTime: '2026-06-20T15:00:00.000Z',
              endTime: '2026-06-20T16:00:00.000Z',
              attireRules: 'Black Tie Optional',
              isPrivate: false,
              isReadOnly: false,
              userRsvp: null,
            },
          ],
        }),
      });

      render(<InteractiveTimeline events={[]} timezone="UTC" />);
      expect(await screen.findByText('Main Ceremony')).toBeInTheDocument();
      expect(screen.getByText('Black Tie Optional')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /add to calendar/i })).not.toBeInTheDocument();
    });

    it('hides attending ICS export option when invitationCode is null and shows it for authenticated guests', async () => {
      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          isGuest: true,
          invitationCode: null,
          guestName: 'Preview Guest',
          rsvpOpen: true,
          timezone: 'UTC',
          showAddToCalendar: true,
          data: [
            {
              id: 'se-unauth-1',
              title: 'Wedding Ceremony',
              startTime: '2026-06-20T15:00:00.000Z',
              endTime: '2026-06-20T16:00:00.000Z',
              category: 'Ceremony',
              isPrivate: false,
              isReadOnly: false,
              userRsvp: { status: 'attending', plusOneCount: 0, dietaryNotes: '' },
            },
          ],
        }),
      });

      const { unmount } = render(<InteractiveTimeline events={[]} timezone="UTC" />);
      expect(await screen.findByText('Wedding Ceremony')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('export-schedule-trigger'));
      expect(screen.getByTestId('export-schedule-all-option')).toBeInTheDocument();
      expect(screen.queryByTestId('export-schedule-attending-option')).not.toBeInTheDocument();
      unmount();

      (global.fetch as jest.Mock).mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          isGuest: true,
          invitationCode: 'SMITH2026',
          guestName: 'Jane Smith',
          rsvpOpen: true,
          timezone: 'UTC',
          showAddToCalendar: true,
          data: [
            {
              id: 'se-auth-1',
              title: 'Wedding Ceremony',
              startTime: '2026-06-20T15:00:00.000Z',
              endTime: '2026-06-20T16:00:00.000Z',
              category: 'Ceremony',
              isPrivate: false,
              isReadOnly: false,
              userRsvp: { status: 'attending', plusOneCount: 0, dietaryNotes: '' },
            },
          ],
        }),
      });

      render(<InteractiveTimeline events={[]} timezone="UTC" />);
      expect(await screen.findByText('Wedding Ceremony')).toBeInTheDocument();

      fireEvent.click(screen.getByTestId('export-schedule-trigger'));
      expect(screen.getByTestId('export-schedule-all-option')).toBeInTheDocument();
      expect(screen.getByTestId('export-schedule-attending-option')).toBeInTheDocument();
    });
  });

  describe('Day grouping, day jump navigation, and persistent timezone context', () => {
    it('groups multi-day events under unique day headings in effectiveTimezone and omits repeated per-card dates', async () => {
      const multiDayEvents: ContentNodeDTO[] = [
        {
          id: 'ev-fri',
          type: 'Schedule',
          tags: ['Schedule'],
          data: {
            title: 'Welcome Cocktails',
            // 2026-09-19T00:30:00Z is Friday, September 18, 2026 at 7:30 PM CDT in America/Chicago
            startTime: '2026-09-19T00:30:00.000Z',
            endTime: '2026-09-19T02:30:00.000Z',
            categoryTags: ['Welcome'],
          },
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        },
        {
          id: 'ev-sat-1',
          type: 'Schedule',
          tags: ['Schedule'],
          data: {
            title: 'Wedding Ceremony',
            // 2026-09-19T21:00:00Z is Saturday, September 19, 2026 at 4:00 PM CDT
            startTime: '2026-09-19T21:00:00.000Z',
            endTime: '2026-09-19T22:00:00.000Z',
            categoryTags: ['Ceremony'],
          },
          createdAt: new Date('2026-01-02'),
          updatedAt: new Date('2026-01-02'),
        },
        {
          id: 'ev-sat-2',
          type: 'Schedule',
          tags: ['Schedule'],
          data: {
            title: 'Reception Dinner',
            // 2026-09-20T00:00:00Z is Saturday, September 19, 2026 at 7:00 PM CDT
            startTime: '2026-09-20T00:00:00.000Z',
            endTime: '2026-09-20T04:00:00.000Z',
            categoryTags: ['Reception'],
          },
          createdAt: new Date('2026-01-03'),
          updatedAt: new Date('2026-01-03'),
        },
      ];

      const { container } = render(
        <InteractiveTimeline events={multiDayEvents} timezone="America/Chicago" />
      );

      // Unique day headings in America/Chicago (both Saturday events grouped under one heading)
      const dayHeadings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
      expect(dayHeadings).toEqual([
        'Friday, September 18, 2026',
        'Saturday, September 19, 2026',
      ]);

      // Each date string appears only once (no repeated per-card date headers)
      expect(screen.getAllByText('Saturday, September 19, 2026')).toHaveLength(1);
      expect(screen.getAllByText('Friday, September 18, 2026')).toHaveLength(1);

      // Saturday group contains both Wedding Ceremony and Reception Dinner
      const saturdayGroup = screen.getByTestId('timeline-day-group-2026-09-19');
      expect(within(saturdayGroup).getByRole('heading', { level: 4, name: 'Wedding Ceremony' })).toBeInTheDocument();
      expect(within(saturdayGroup).getByRole('heading', { level: 4, name: 'Reception Dinner' })).toBeInTheDocument();

      // Day jump nav renders links to each day anchor and smoothly scrolls on click
      const jumpNav = screen.getByTestId('timeline-day-jump-nav');
      const jumpLinks = within(jumpNav).getAllByRole('link');
      expect(jumpLinks).toHaveLength(2);
      expect(jumpLinks[0]).toHaveAttribute('href', '#timeline-day-2026-09-18');
      expect(jumpLinks[1]).toHaveAttribute('href', '#timeline-day-2026-09-19');

      const scrollIntoViewMock = jest.fn();
      saturdayGroup.scrollIntoView = scrollIntoViewMock;
      fireEvent.click(jumpLinks[1]);
      expect(scrollIntoViewMock).toHaveBeenCalledWith({
        behavior: 'smooth',
        block: 'start',
      });

      // Category filtering hides empty day groups and hides the jump bar when only 1 day remains
      fireEvent.click(screen.getByRole('tab', { name: 'Ceremony' }));
      expect(screen.queryByTestId('timeline-day-group-2026-09-18')).not.toBeInTheDocument();
      expect(screen.getByTestId('timeline-day-group-2026-09-19')).toBeInTheDocument();
      expect(screen.queryByTestId('timeline-day-jump-nav')).not.toBeInTheDocument();

      expect(await axe(container)).toHaveNoViolations();
    });

    it('hides multi-day jump bar for single-day schedules while displaying the day heading once', async () => {
      const singleDayEvents: ContentNodeDTO[] = [sampleEvents[1], sampleEvents[2]];
      const { container } = render(
        <InteractiveTimeline events={singleDayEvents} timezone="UTC" />
      );

      expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
        'Saturday, June 20, 2026',
      ]);
      expect(screen.queryByTestId('timeline-day-jump-nav')).not.toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('places events missing a valid startTime into a trailing Date To Be Announced group', async () => {
      const mixedEvents: ContentNodeDTO[] = [
        {
          id: 'ev-tba-1',
          type: 'Schedule',
          tags: ['Schedule'],
          data: {
            title: 'Farewell Brunch',
            startTime: '',
            categoryTags: ['Dining'],
          },
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        },
        sampleEvents[0],
      ];

      const { container } = render(
        <InteractiveTimeline events={mixedEvents} timezone="UTC" />
      );

      const dayHeadings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
      expect(dayHeadings).toEqual(['Friday, June 19, 2026', 'Date To Be Announced']);

      const tbaGroup = screen.getByTestId('timeline-day-group-tba');
      expect(within(tbaGroup).getByRole('heading', { level: 4, name: 'Farewell Brunch' })).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('appends a single DST-accurate short timezone abbreviation to time badges without duplicating on ranges', () => {
      const dstEvents: ContentNodeDTO[] = [
        {
          id: 'ev-summer-range',
          type: 'Schedule',
          tags: ['Schedule'],
          data: {
            title: 'Summer Ceremony',
            startTime: '2026-09-19T21:00:00.000Z',
            endTime: '2026-09-19T22:00:00.000Z',
            categoryTags: ['Ceremony'],
          },
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        },
        {
          id: 'ev-winter-single',
          type: 'Schedule',
          tags: ['Schedule'],
          data: {
            title: 'Winter Brunch',
            startTime: '2026-12-20T16:00:00.000Z',
            categoryTags: ['Dining'],
          },
          createdAt: new Date('2026-01-02'),
          updatedAt: new Date('2026-01-02'),
        },
      ];

      render(<InteractiveTimeline events={dstEvents} timezone="America/Chicago" />);

      const summerTimeEl = screen.getByText('4:00 PM – 5:00 PM CDT');
      expect(summerTimeEl.tagName).toBe('TIME');
      expect(summerTimeEl.textContent?.match(/CDT/g)).toHaveLength(1);

      const winterTimeEl = screen.getByText('10:00 AM CST');
      expect(winterTimeEl.tagName).toBe('TIME');
      expect(winterTimeEl.textContent?.match(/CST/g)).toHaveLength(1);
    });

    it('renders unconditional venue timezone context even when hideStatusBanner is true and no RSVP deadline is active', async () => {
      const { container } = render(
        <InteractiveTimeline
          events={sampleEvents}
          timezone="America/Chicago"
          hideStatusBanner
        />
      );

      const tzBar = screen.getByTestId('timeline-timezone-context');
      expect(tzBar).toHaveTextContent('All times in Central Time (CT)');
      expect(screen.queryByTestId('schedule-rsvp-deadline-banner')).not.toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();
    });

    it('moves keyboard focus to the target day heading and updates the URL hash on day jump activation', async () => {
      const replaceStateSpy = jest.spyOn(window.history, 'replaceState');
      const originalMatchMedia = window.matchMedia;
      try {
        const { container } = render(
          <InteractiveTimeline events={sampleEvents} timezone="UTC" />
        );

        const jumpNav = screen.getByTestId('timeline-day-jump-nav');
        const jumpLinks = within(jumpNav).getAllByRole('link');
        const saturdayGroup = screen.getByTestId('timeline-day-group-2026-06-20');
        const saturdayHeading = within(saturdayGroup).getByRole('heading', {
          level: 3,
          name: 'Saturday, June 20, 2026',
        });

        expect(saturdayHeading).toHaveAttribute('tabindex', '-1');

        const scrollIntoViewMock = jest.fn();
        saturdayGroup.scrollIntoView = scrollIntoViewMock;

        fireEvent.click(jumpLinks[1]);

        expect(scrollIntoViewMock).toHaveBeenCalledWith({
          behavior: 'smooth',
          block: 'start',
        });
        expect(saturdayHeading).toHaveFocus();
        expect(replaceStateSpy).toHaveBeenCalledWith(null, '', '#timeline-day-2026-06-20');
        expect(window.location.hash).toBe('#timeline-day-2026-06-20');

        // Reduced-motion preference preserves instant scroll while still moving focus
        window.matchMedia = jest.fn().mockImplementation((query: string) => ({
          matches: query === '(prefers-reduced-motion: reduce)',
          media: query,
          onchange: null,
          addListener: jest.fn(),
          removeListener: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
          dispatchEvent: jest.fn(),
        }));

        const fridayGroup = screen.getByTestId('timeline-day-group-2026-06-19');
        const fridayHeading = within(fridayGroup).getByRole('heading', {
          level: 3,
          name: 'Friday, June 19, 2026',
        });
        const fridayScrollMock = jest.fn();
        fridayGroup.scrollIntoView = fridayScrollMock;

        fireEvent.click(jumpLinks[0]);

        expect(fridayScrollMock).toHaveBeenCalledWith({
          behavior: 'auto',
          block: 'start',
        });
        expect(fridayHeading).toHaveFocus();
        expect(window.location.hash).toBe('#timeline-day-2026-06-19');
        expect(await axe(container)).toHaveNoViolations();
      } finally {
        window.matchMedia = originalMatchMedia;
        replaceStateSpy.mockRestore();
        window.history.replaceState(null, '', window.location.pathname);
      }
    });
  });

  describe('SSR initialScheduleMeta hydration and live session updates', () => {
    const hydratedMeta: InitialScheduleMeta = {
      isGuest: true,
      rsvpOpen: true,
      rsvpDeadlineDate: '2099-08-15',
      rsvpFormattedDeadline: 'August 15, 2099',
      timezone: 'America/New_York',
      rsvpClosedMessage: 'Online RSVPs are closed.',
      showAddToCalendar: true,
    };

    it('skips mount /api/schedule fetch when initialScheduleMeta is supplied, hydrates metadata immediately, and refetches on guest-session-changed', async () => {
      const originalFetch = global.fetch;
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          isGuest: true,
          invitationCode: 'FAM2026',
          guestName: 'Alice',
          rsvpOpen: true,
          rsvpDeadlineDate: '2099-08-15',
          rsvpFormattedDeadline: 'August 15, 2099',
          timezone: 'America/New_York',
          rsvpClosedMessage: 'Online RSVPs are closed.',
          showAddToCalendar: true,
          data: [
            {
              id: 'event-2',
              title: 'Wedding Ceremony',
              startTime: '2026-06-20T15:00:00.000Z',
              endTime: '2026-06-20T16:00:00.000Z',
              category: 'Ceremony',
              locationName: 'St. Mary Church',
              userRsvp: { status: 'attending' },
            },
          ],
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      try {
        render(
          <InteractiveTimeline
            events={sampleEvents}
            readOnlyRsvps
            initialScheduleMeta={hydratedMeta}
          />
        );

        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
        });

        // 0 mount fetches when SSR initialScheduleMeta is provided
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByTestId('schedule-rsvp-deadline-banner')).toHaveTextContent(
          'August 15, 2099'
        );

        // Live refresh when RSVP is submitted or household switches
        act(() => {
          notifyGuestSessionChanged();
        });

        await waitFor(() => {
          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(fetchMock).toHaveBeenCalledWith('/api/schedule');
        });
        expect(await screen.findByTestId('rsvp-readonly-summary-event-2')).toHaveTextContent(
          'Attending'
        );
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('falls back to mount /api/schedule fetch when initialScheduleMeta is absent', async () => {
      const originalFetch = global.fetch;
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          isGuest: false,
          rsvpOpen: true,
          data: [],
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      try {
        render(<InteractiveTimeline events={sampleEvents} timezone="UTC" />);

        await waitFor(() => {
          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(fetchMock).toHaveBeenCalledWith('/api/schedule');
        });
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('still fetches /api/schedule on mount in demo mode even if initialScheduleMeta is passed', async () => {
      const originalFetch = global.fetch;
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          isGuest: false,
          rsvpOpen: true,
          data: [],
        }),
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      try {
        const mockDemoValue = { isDemoMode: true } as DemoContextValue;
        render(
          <DemoContext.Provider value={mockDemoValue}>
            <InteractiveTimeline
              events={sampleEvents}
              initialScheduleMeta={hydratedMeta}
            />
          </DemoContext.Provider>
        );

        await waitFor(() => {
          expect(fetchMock).toHaveBeenCalledTimes(1);
        });
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('skips both mount and guest-session-changed /api/schedule fetches when isPreview is true', async () => {
      const originalFetch = global.fetch;
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;

      try {
        render(<InteractiveTimeline events={sampleEvents} isPreview />);

        await act(async () => {
          await Promise.resolve();
          notifyGuestSessionChanged();
          await Promise.resolve();
        });

        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByText('Wedding Ceremony')).toBeInTheDocument();
      } finally {
        global.fetch = originalFetch;
      }
    });
  });
});
