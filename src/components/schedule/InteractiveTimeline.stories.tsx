import type { Meta, StoryObj } from '@storybook/react';
import { http, HttpResponse } from 'msw';
import InteractiveTimeline from './InteractiveTimeline';
import type { ContentNodeDTO } from '@/features/content';

const fallbackNodes: ContentNodeDTO[] = [
  {
    id: 'node-1',
    pageId: 'page-schedule',
    type: 'schedule_item',
    order: 1,
    data: {
      title: 'Welcome Drinks & Rehearsal Dinner',
      startTime: '2026-09-18T18:00:00Z',
      endTime: '2026-09-18T21:00:00Z',
      category: 'Celebration',
      location: 'Sunset Terrace Lawn',
      description: 'Casual arrival drinks and light dinner for traveling guests.',
    },
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  } as any,
  {
    id: 'node-2',
    pageId: 'page-schedule',
    type: 'schedule_item',
    order: 2,
    data: {
      title: 'Wedding Ceremony',
      startTime: '2026-09-19T15:30:00Z',
      endTime: '2026-09-19T16:30:00Z',
      category: 'Ceremony',
      location: 'Grand Oak Grove',
      description: 'Exchange of vows and ceremonial celebration.',
    },
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  } as any,
];

const meta: Meta<typeof InteractiveTimeline> = {
  title: 'Features/Schedule/InteractiveTimeline',
  component: InteractiveTimeline,
  tags: ['autodocs'],
  args: {
    events: fallbackNodes,
    title: 'Wedding Weekend Timeline',
    timezone: 'America/Los_Angeles',
  },
};

export default meta;
type Story = StoryObj<typeof InteractiveTimeline>;

export const DefaultMockedTimeline: Story = {
  args: {
    events: fallbackNodes,
    title: 'Wedding Weekend Schedule',
    timezone: 'America/Los_Angeles',
  },
};

export const CustomTitle: Story = {
  args: {
    events: fallbackNodes,
    title: 'Celebration Events & Itinerary',
    timezone: 'America/New_York',
  },
};

const savedRsvpNodes: ContentNodeDTO[] = [
  {
    id: 'sub-ceremony',
    pageId: 'page-schedule',
    type: 'Schedule',
    tags: ['Schedule'],
    data: {
      title: 'Garden Ceremony',
      startTime: '2026-09-19T15:30:00Z',
      endTime: '2026-09-19T16:30:00Z',
      category: 'Ceremony',
      locationName: 'Grand Oak Grove',
      attireRules: 'Formal Cocktail',
      description: 'Exchange of vows beneath the oaks.',
      userRsvp: {
        status: 'attending',
        plusOneCount: 1,
        dietaryNotes: '',
      },
    },
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  } as any,
  {
    id: 'sub-reception',
    pageId: 'page-schedule',
    type: 'Schedule',
    tags: ['Schedule'],
    data: {
      title: 'Evening Dinner & Reception',
      startTime: '2026-09-19T18:00:00Z',
      endTime: '2026-09-19T23:00:00Z',
      category: 'Reception',
      locationName: 'Grand Pavilion Ballroom',
      attireRules: 'Black Tie Optional',
      description: 'Plated dinner, celebratory toasts, and dancing.',
      userRsvp: {
        status: 'declined',
        plusOneCount: 0,
        dietaryNotes: '',
      },
    },
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  } as any,
];

export const ReadOnlySavedRsvpBadges: Story = {
  args: {
    events: savedRsvpNodes,
    title: 'Wedding Day Details',
    timezone: 'America/Chicago',
    readOnlyRsvps: true,
  },
  parameters: {
    msw: {
      handlers: [
        http.get('*/api/schedule', () =>
          HttpResponse.json({
            success: true,
            data: savedRsvpNodes.map((node) => ({
              id: node.id,
              ...(node.data as Record<string, unknown>),
            })),
            isGuest: true,
            guestName: 'Alex Rivera',
            householdMembers: [
              {
                id: 'hm-primary',
                fullName: 'Alex Rivera',
                role: 'PRIMARY',
              },
              {
                id: 'hm-partner',
                fullName: 'Jordan Taylor',
                role: 'PARTNER',
              },
            ],
            rsvpOpen: true,
            rsvpDeadlineDate: '2026-08-15',
            rsvpFormattedDeadline: 'August 15, 2026',
            timezone: 'America/Chicago',
            rsvpClosedMessage:
              'Online RSVPs are now closed. Please contact the hosts directly if your plans or dietary needs have changed.',
          })
        ),
      ],
    },
  },
};

export const PasscodeVisitorInvitePrompt: Story = {
  args: {
    events: [],
    title: 'Public Wedding Schedule',
    timezone: 'America/Los_Angeles',
    emptyStateMessage: 'Wedding schedule events will appear here as soon as they are published.',
  },
  parameters: {
    msw: {
      handlers: [
        http.get('*/api/schedule', () =>
          HttpResponse.json({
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
                id: 'sub-public-1',
                title: 'Wedding Ceremony',
                startTime: '2026-09-19T22:30:00Z',
                endTime: '2026-09-19T23:30:00Z',
                category: 'Ceremony',
                locationName: 'Grand Oak Grove',
                attireRules: 'Formal Cocktail',
                description: 'Exchange of vows and ceremonial celebration.',
                isPrivate: false,
                isReadOnly: false,
                userRsvp: null,
              },
            ],
          })
        ),
      ],
    },
  },
};
