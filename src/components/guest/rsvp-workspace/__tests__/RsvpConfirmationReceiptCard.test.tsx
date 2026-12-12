import { createRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { RsvpConfirmationReceiptCard } from '../RsvpConfirmationReceiptCard';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { downloadExportBlob } from '@/utils/exportDownload';
import type { RsvpSubmissionReceipt } from '@/hooks/useScheduleRsvpManager';
import type { WorkspaceEventItem } from '../types';

jest.mock('@/utils/exportDownload', () => ({
  downloadExportBlob: jest.fn(),
}));

const baseEvents: WorkspaceEventItem[] = [
  {
    id: 'se-ceremony',
    title: 'Wedding Ceremony',
    startTime: '2026-09-19T21:00:00.000Z',
    endTime: '2026-09-19T22:00:00.000Z',
    category: 'Ceremony',
    locationName: 'Conservatory',
    location: '123 Meadow Ln',
    attireRules: 'Formal',
    description: '',
    isPrivate: false,
    isReadOnly: false,
    mealOptions: [],
    customQuestions: [],
  },
  {
    id: 'se-tbd',
    title: 'Unscheduled Brunch',
    startTime: '',
    endTime: '',
    category: 'Brunch',
    locationName: '',
    location: '',
    attireRules: '',
    description: '',
    isPrivate: false,
    isReadOnly: false,
    mealOptions: [],
    customQuestions: [],
  },
];

const attendingReceipt: RsvpSubmissionReceipt = {
  savedAt: '2026-06-01T12:00:00.000Z',
  savedEventCount: 1,
  skippedEventCount: 0,
  emailReceipt: null,
  events: [
    {
      subEventId: 'se-ceremony',
      title: 'Wedding Ceremony',
      status: 'attending',
      attendingCount: 2,
      totalMembers: 2,
      mealLabels: [],
      members: [
        { name: 'Alex', status: 'attending', mealLabel: null },
        { name: 'Jordan', status: 'attending', mealLabel: null },
      ],
    },
  ],
};

describe('RsvpConfirmationReceiptCard calendar export', () => {
  const mockDownloadExportBlob = downloadExportBlob as jest.MockedFunction<
    typeof downloadExportBlob
  >;

  beforeEach(() => {
    jest.clearAllMocks();
    mockDownloadExportBlob.mockResolvedValue({
      filename: 'my-attending-events.ics',
      blob: new Blob(['BEGIN:VCALENDAR']),
    });
  });

  it('shows Add Attending Events (.ics) when a confirmed attending event has a valid start time', async () => {
    render(
      <ToastProvider>
        <RsvpConfirmationReceiptCard
          surfaceId="test"
          receipt={attendingReceipt}
          events={baseEvents}
          effectiveTimezone="America/Chicago"
          showAddToCalendar
          isCollapsed={false}
          onToggleCollapse={jest.fn()}
          onEditResponses={jest.fn()}
          cardRef={createRef()}
          headingRef={createRef()}
        />
      </ToastProvider>
    );

    const button = screen.getByTestId('rsvp-receipt-export-ics-button');
    expect(button).toHaveTextContent('Add Attending Events (.ics)');
    fireEvent.click(button);

    await waitFor(() => {
      expect(mockDownloadExportBlob).toHaveBeenCalledWith(
        '/api/schedule/ics?scope=attending',
        'my-attending-events.ics'
      );
    });
  });

  it('hides Add Attending Events (.ics) when all events are declined', () => {
    const declinedReceipt: RsvpSubmissionReceipt = {
      ...attendingReceipt,
      events: [
        {
          subEventId: 'se-ceremony',
          title: 'Wedding Ceremony',
          status: 'declined',
          attendingCount: 0,
          totalMembers: 2,
          mealLabels: [],
          members: [
            { name: 'Alex', status: 'declined', mealLabel: null },
            { name: 'Jordan', status: 'declined', mealLabel: null },
          ],
        },
      ],
    };

    render(
      <RsvpConfirmationReceiptCard
        surfaceId="test"
        receipt={declinedReceipt}
        events={baseEvents}
        effectiveTimezone="America/Chicago"
        showAddToCalendar
        isCollapsed={false}
        onToggleCollapse={jest.fn()}
        onEditResponses={jest.fn()}
        cardRef={createRef()}
        headingRef={createRef()}
      />
    );

    expect(screen.queryByTestId('rsvp-receipt-export-ics-button')).not.toBeInTheDocument();
  });

  it('hides Add Attending Events (.ics) when calendar exports are disabled or attending events lack startTime', () => {
    const { rerender } = render(
      <RsvpConfirmationReceiptCard
        surfaceId="test"
        receipt={attendingReceipt}
        events={baseEvents}
        effectiveTimezone="America/Chicago"
        showAddToCalendar={false}
        isCollapsed={false}
        onToggleCollapse={jest.fn()}
        onEditResponses={jest.fn()}
        cardRef={createRef()}
        headingRef={createRef()}
      />
    );
    expect(screen.queryByTestId('rsvp-receipt-export-ics-button')).not.toBeInTheDocument();

    const tbdReceipt: RsvpSubmissionReceipt = {
      ...attendingReceipt,
      events: [
        {
          subEventId: 'se-tbd',
          title: 'Unscheduled Brunch',
          status: 'attending',
          attendingCount: 1,
          totalMembers: 1,
          mealLabels: [],
          members: [{ name: 'Alex', status: 'attending', mealLabel: null }],
        },
      ],
    };

    rerender(
      <RsvpConfirmationReceiptCard
        surfaceId="test"
        receipt={tbdReceipt}
        events={baseEvents}
        effectiveTimezone="America/Chicago"
        showAddToCalendar
        isCollapsed={false}
        onToggleCollapse={jest.fn()}
        onEditResponses={jest.fn()}
        cardRef={createRef()}
        headingRef={createRef()}
      />
    );
    expect(screen.queryByTestId('rsvp-receipt-export-ics-button')).not.toBeInTheDocument();
  });

  it('renders queued confirmation email subtitle with and without maskedEmail', () => {
    const queuedWithEmail: RsvpSubmissionReceipt = {
      ...attendingReceipt,
      emailReceipt: {
        status: 'queued',
        maskedEmail: 'e***a@example.com',
      },
    };

    const { rerender } = render(
      <RsvpConfirmationReceiptCard
        surfaceId="test"
        receipt={queuedWithEmail}
        events={baseEvents}
        effectiveTimezone="America/Chicago"
        showAddToCalendar
        isCollapsed={false}
        onToggleCollapse={jest.fn()}
        onEditResponses={jest.fn()}
        cardRef={createRef()}
        headingRef={createRef()}
      />
    );

    expect(screen.getByTestId('rsvp-receipt-email-status')).toHaveTextContent(
      'Confirmation email is being sent to e***a@example.com'
    );

    const queuedWithoutEmail: RsvpSubmissionReceipt = {
      ...attendingReceipt,
      emailReceipt: {
        status: 'queued',
      },
    };

    rerender(
      <RsvpConfirmationReceiptCard
        surfaceId="test"
        receipt={queuedWithoutEmail}
        events={baseEvents}
        effectiveTimezone="America/Chicago"
        showAddToCalendar
        isCollapsed={false}
        onToggleCollapse={jest.fn()}
        onEditResponses={jest.fn()}
        cardRef={createRef()}
        headingRef={createRef()}
      />
    );

    expect(screen.getByTestId('rsvp-receipt-email-status')).toHaveTextContent(
      'Confirmation email is being sent'
    );
  });
});
