import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import MaintenanceHubPage from '../page';
import { useAdminMaintenance } from '@/hooks/admin/useAdminMaintenance';
import { useToast } from '@/components/ui/ToastProvider';

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: jest.fn(),
  }),
}));

jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: jest.fn(),
}));

jest.mock('@/hooks/admin/useAdminMaintenance', () => ({
  useAdminMaintenance: jest.fn(),
}));

describe('MaintenanceHubPage Pre-flight Validation & Progress Tracking', () => {
  const mockValidateFile = jest.fn();
  const mockResetPreflight = jest.fn();
  const mockImportData = jest.fn();
  const mockResetImport = jest.fn();
  const mockExportData = jest.fn();
  const mockConfirm = jest.fn();
  const mockAddToast = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (useToast as jest.Mock).mockReturnValue({
      confirm: mockConfirm,
      addToast: mockAddToast,
    });

    (useAdminMaintenance as jest.Mock).mockReturnValue({
      preflightState: 'idle',
      preflightSummary: null,
      diagnostics: [],
      validateFile: mockValidateFile,
      resetPreflight: mockResetPreflight,

      importStage: 'idle',
      importing: false,
      importError: null,
      importData: mockImportData,
      resetImport: mockResetImport,

      exportData: mockExportData,
    });
  });

  test('renders Maintenance Hub heading and export/import sections', () => {
    render(<MaintenanceHubPage />);
    expect(screen.getByRole('heading', { level: 1, name: /Maintenance Hub/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /Export Data/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /Import Data/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export All Data/i })).toBeInTheDocument();
  });

  test('selecting a file triggers pre-flight validation', async () => {
    render(<MaintenanceHubPage />);
    const fileInput = screen.getByLabelText(/Select JSON Backup File/i);

    const testFile = new File(['{"appConfig": []}'], 'backup.json', { type: 'application/json' });
    fireEvent.change(fileInput, { target: { files: [testFile] } });

    expect(mockResetImport).toHaveBeenCalled();
    expect(mockValidateFile).toHaveBeenCalledWith(testFile);
  });

  test('displays Pre-flight Summary Card when validation succeeds', () => {
    (useAdminMaintenance as jest.Mock).mockReturnValue({
      preflightState: 'valid',
      preflightSummary: {
        fileName: 'backup-2026.json',
        fileSize: 2048,
        exportedAt: '10/16/2026, 12:00:00 PM',
        version: '1.0',
        schemaVersion: '1.0',
        counts: {
          appConfig: 1,
          media: 5,
          registryItem: 12,
          contributor: 3,
          weddingPartyMember: 4,
          attraction: 2,
          contentNode: 8,
          seatingTable: 6,
        },
        totalRecords: 41,
      },
      diagnostics: [],
      validateFile: mockValidateFile,
      resetPreflight: mockResetPreflight,

      importStage: 'idle',
      importing: false,
      importError: null,
      importData: mockImportData,
      resetImport: mockResetImport,

      exportData: mockExportData,
    });

    render(<MaintenanceHubPage />);

    expect(screen.getByText(/Pre-flight Inspection Passed/i)).toBeInTheDocument();
    expect(screen.getByText('backup-2026.json')).toBeInTheDocument();
    expect(screen.getByText('2.0 KB')).toBeInTheDocument();
    expect(screen.getByText('Site Settings:')).toBeInTheDocument();
    expect(screen.getByText('Registry Items:')).toBeInTheDocument();
    expect(screen.getByText('Website Content:')).toBeInTheDocument();
    expect(screen.queryByText('AppConfig:')).not.toBeInTheDocument();
    expect(screen.queryByText('RegistryItems:')).not.toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  test('displays Inline Diagnostic Error Report Panel when schema validation fails', () => {
    (useAdminMaintenance as jest.Mock).mockReturnValue({
      preflightState: 'invalid',
      preflightSummary: null,
      diagnostics: [
        { path: 'registryItem.0.price', message: 'Number must be greater than 0' },
        { path: 'appConfig.0.baseUrl', message: 'Invalid url' },
      ],
      validateFile: mockValidateFile,
      resetPreflight: mockResetPreflight,

      importStage: 'idle',
      importing: false,
      importError: null,
      importData: mockImportData,
      resetImport: mockResetImport,

      exportData: mockExportData,
    });

    render(<MaintenanceHubPage />);

    expect(screen.getByText(/Pre-flight Validation Failed/i)).toBeInTheDocument();
    expect(screen.getByText('Registry Items (Entry 1) — Price')).toBeInTheDocument();
    expect(screen.getByText('Number must be greater than 0')).toBeInTheDocument();
    expect(screen.getByText('Site Settings (Entry 1) — Website URL')).toBeInTheDocument();
    expect(screen.getByText('Invalid url')).toBeInTheDocument();
    expect(screen.queryByText('registryItem.0.price')).not.toBeInTheDocument();
    expect(screen.queryByText('appConfig.0.baseUrl')).not.toBeInTheDocument();
  });

  test('displays multi-stage progress tracking panel during restoration execution', () => {
    (useAdminMaintenance as jest.Mock).mockReturnValue({
      preflightState: 'valid',
      preflightSummary: {
        fileName: 'backup.json',
        fileSize: 1024,
        exportedAt: null,
        version: null,
        schemaVersion: null,
        counts: { appConfig: 1, media: 0, registryItem: 0, contributor: 0, weddingPartyMember: 0, attraction: 0, contentNode: 0, seatingTable: 0 },
        totalRecords: 1,
      },
      diagnostics: [],
      validateFile: mockValidateFile,
      resetPreflight: mockResetPreflight,

      importStage: 'restoring_database',
      importing: true,
      importError: null,
      importData: mockImportData,
      resetImport: mockResetImport,

      exportData: mockExportData,
    });

    render(<MaintenanceHubPage />);

    expect(screen.getByText(/Restoration Stage Progress/i)).toBeInTheDocument();
    expect(screen.getByText(/70%/i)).toBeInTheDocument();
    expect(screen.getByText(/3. Restoring your wedding data.../i)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '70');
  });

  test('disables import button when preflight validation fails or is invalid', () => {
    (useAdminMaintenance as jest.Mock).mockReturnValue({
      preflightState: 'invalid',
      preflightSummary: null,
      diagnostics: [{ path: 'root', message: 'Invalid JSON' }],
      validateFile: mockValidateFile,
      resetPreflight: mockResetPreflight,

      importStage: 'idle',
      importing: false,
      importError: null,
      importData: mockImportData,
      resetImport: mockResetImport,

      exportData: mockExportData,
    });

    render(<MaintenanceHubPage />);

    const submitBtn = screen.getByRole('button', { name: /Import Data/i });
    expect(submitBtn).toBeDisabled();
  });

  test('renders accurate non-zero pre-flight counts across all 15 backup domains', () => {
    (useAdminMaintenance as jest.Mock).mockReturnValue({
      preflightState: 'valid',
      preflightSummary: {
        fileName: 'full-v2-backup.json',
        fileSize: 8192,
        exportedAt: '10/16/2026, 12:00:00 PM',
        version: '2.0',
        schemaVersion: '2.0',
        counts: {
          appConfig: 1,
          media: 11,
          registryItem: 14,
          contributor: 17,
          weddingPartyMember: 6,
          attraction: 5,
          contentNode: 9,
          seatingTable: 8,
          invitationCode: 45,
          subEvent: 3,
          subEventAccess: 30,
          subEventRsvp: 28,
          broadcastMessage: 4,
          broadcastRecipient: 42,
          snapshotVersion: 19,
        },
        totalRecords: 242,
      },
      diagnostics: [],
      validateFile: mockValidateFile,
      resetPreflight: mockResetPreflight,

      importStage: 'idle',
      importing: false,
      importError: null,
      importData: mockImportData,
      resetImport: mockResetImport,

      exportData: mockExportData,
    });

    render(<MaintenanceHubPage />);

    expect(screen.getByText('Seating Tables:').nextSibling).toHaveTextContent('8');
    expect(screen.getByText('Guests:').nextSibling).toHaveTextContent('45');
    expect(screen.getByText('Sub-Events:').nextSibling).toHaveTextContent('3');
    expect(screen.getByText('Event Access:').nextSibling).toHaveTextContent('30');
    expect(screen.getByText('RSVPs:').nextSibling).toHaveTextContent('28');
    expect(screen.getByText('Broadcasts:').nextSibling).toHaveTextContent('4');
    expect(screen.getByText('Broadcast Recipients:').nextSibling).toHaveTextContent('42');
    expect(screen.getByText('Snapshots:').nextSibling).toHaveTextContent('19');
  });

  test('shows success toast on Export All Data and error toast when export fails', async () => {
    mockExportData
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Backup export unavailable'));

    render(<MaintenanceHubPage />);
    const exportBtn = screen.getByRole('button', { name: /Export All Data/i });

    fireEvent.click(exportBtn);
    await waitFor(() => {
      expect(mockExportData).toHaveBeenCalledTimes(1);
      expect(mockAddToast).toHaveBeenCalledWith(
        'Database backup exported successfully.',
        'success'
      );
    });

    fireEvent.click(exportBtn);
    await waitFor(() => {
      expect(mockExportData).toHaveBeenCalledTimes(2);
      expect(mockAddToast).toHaveBeenCalledWith('Backup export unavailable', 'error');
    });
  });

  test('renders failed stage badge, prior green checkmarks, accurate progress, and alert banner on restore error', () => {
    (useAdminMaintenance as jest.Mock).mockReturnValue({
      preflightState: 'valid',
      preflightSummary: {
        fileName: 'wedding-backup-2026.json',
        fileSize: 2048,
        exportedAt: null,
        version: '2.0',
        schemaVersion: '2.0',
        counts: {
          appConfig: 1,
          media: 0,
          registryItem: 0,
          contributor: 0,
          weddingPartyMember: 0,
          attraction: 0,
          contentNode: 0,
          seatingTable: 0,
        },
        totalRecords: 1,
      },
      diagnostics: [],
      validateFile: mockValidateFile,
      resetPreflight: mockResetPreflight,

      importStage: 'error',
      failedStage: 'restoring_database',
      importing: false,
      importError: 'Failed to restore backup snapshot records.',
      importData: mockImportData,
      resetImport: mockResetImport,

      exportData: mockExportData,
    });

    render(<MaintenanceHubPage />);

    expect(screen.getByText('70%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '70');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Current Phase: Restoration failed during Data Restoration.'
    );

    const fileReadingRow = screen.getByText('File Reading').parentElement;
    const verificationRow = screen.getByText('Backup Verification').parentElement;
    const restorationRow = screen.getByText('Data Restoration').parentElement;
    const refreshRow = screen.getByText('Dashboard Refresh').parentElement;
    const completeRow = screen.getByText('Complete').parentElement;

    expect(fileReadingRow).toHaveTextContent('✓File Reading');
    expect(verificationRow).toHaveTextContent('✓Backup Verification');
    expect(restorationRow).toHaveTextContent('✕Data Restoration');
    expect(refreshRow).toHaveTextContent('4Dashboard Refresh');
    expect(completeRow).toHaveTextContent('5Complete');

    const alertBanner = screen.getByRole('alert');
    expect(alertBanner).toHaveTextContent(
      'Error during restoration: Failed to restore backup snapshot records.'
    );
  });

  test('falls back to 0% progress and renders alert banner when importStage is error with null failedStage', () => {
    (useAdminMaintenance as jest.Mock).mockReturnValue({
      preflightState: 'valid',
      preflightSummary: null,
      diagnostics: [],
      validateFile: mockValidateFile,
      resetPreflight: mockResetPreflight,

      importStage: 'error',
      failedStage: null,
      importing: false,
      importError: 'Unexpected failure',
      importData: mockImportData,
      resetImport: mockResetImport,

      exportData: mockExportData,
    });

    render(<MaintenanceHubPage />);

    expect(screen.getByText('0%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Current Phase: Restoration failed due to an error.'
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Error during restoration: Unexpected failure'
    );
  });
});
