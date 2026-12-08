import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import ExportScheduleDropdown from '../ExportScheduleDropdown';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { downloadExportBlob } from '@/utils/exportDownload';

jest.mock('@/utils/exportDownload', () => ({
  downloadExportBlob: jest.fn(),
}));

describe('ExportScheduleDropdown', () => {
  const mockDownloadExportBlob = downloadExportBlob as jest.MockedFunction<
    typeof downloadExportBlob
  >;

  beforeEach(() => {
    jest.clearAllMocks();
    mockDownloadExportBlob.mockResolvedValue({
      filename: 'wedding-schedule.ics',
      blob: new Blob(['BEGIN:VCALENDAR']),
    });
  });

  it('renders Full Schedule (.ics) only when showAttendingOption is false', async () => {
    render(
      <ToastProvider>
        <ExportScheduleDropdown totalEventCount={3} showAttendingOption={false} />
      </ToastProvider>
    );

    const trigger = screen.getByTestId('export-schedule-trigger');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('export-schedule-all-option')).toHaveTextContent(
      'Full Schedule (.ics)'
    );
    expect(screen.getByTestId('export-schedule-all-option')).toHaveTextContent(
      'All 3 wedding events'
    );
    expect(screen.queryByTestId('export-schedule-attending-option')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('export-schedule-all-option'));

    await waitFor(() => {
      expect(mockDownloadExportBlob).toHaveBeenCalledWith(
        '/api/schedule/ics?scope=all',
        'wedding-schedule.ics'
      );
    });
    expect(await screen.findByText('Full wedding schedule (.ics) downloaded.')).toBeInTheDocument();
  });

  it('renders both Full Schedule and My Attending Events options when showAttendingOption is true', async () => {
    render(
      <ToastProvider>
        <ExportScheduleDropdown totalEventCount={3} showAttendingOption />
      </ToastProvider>
    );

    const trigger = screen.getByTestId('export-schedule-trigger');
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });

    expect(screen.getByTestId('export-schedule-all-option')).toBeInTheDocument();
    const attendingOption = screen.getByTestId('export-schedule-attending-option');
    expect(attendingOption).toHaveTextContent('My Attending Events (.ics)');
    expect(attendingOption).toHaveTextContent('Confirmed RSVPs only');

    fireEvent.click(attendingOption);

    await waitFor(() => {
      expect(mockDownloadExportBlob).toHaveBeenCalledWith(
        '/api/schedule/ics?scope=attending',
        'my-attending-events.ics'
      );
    });
    expect(await screen.findByText('Your attending events (.ics) downloaded.')).toBeInTheDocument();
  });

  it('displays an error toast when export download fails', async () => {
    mockDownloadExportBlob.mockRejectedValueOnce(new Error('Calendar exports are disabled.'));

    render(
      <ToastProvider>
        <ExportScheduleDropdown totalEventCount={1} showAttendingOption={false} />
      </ToastProvider>
    );

    fireEvent.click(screen.getByTestId('export-schedule-trigger'));
    fireEvent.click(screen.getByTestId('export-schedule-all-option'));

    expect(await screen.findByText('Calendar exports are disabled.')).toBeInTheDocument();
  });
});
