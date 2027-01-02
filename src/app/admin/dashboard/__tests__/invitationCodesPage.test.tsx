import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

interface DynamicModalRecord {
  name: string;
  loader: () => Promise<unknown>;
  options?: { ssr?: boolean; loading?: () => React.ReactNode };
  mountCount: number;
}

function getDynamicModalRegistry(): Map<string, DynamicModalRecord> {
  const g = globalThis as typeof globalThis & {
    __invitationCodesDynamicModals?: Map<string, DynamicModalRecord>;
  };
  if (!g.__invitationCodesDynamicModals) {
    g.__invitationCodesDynamicModals = new Map<string, DynamicModalRecord>();
  }
  return g.__invitationCodesDynamicModals;
}

jest.mock('next/dynamic', () => {
  const actualDynamic = jest.requireActual<{
    default: (
      loader: () => Promise<unknown>,
      options?: { ssr?: boolean; loading?: () => React.ReactNode }
    ) => React.ComponentType<Record<string, unknown>>;
  }>('next/dynamic');

  return {
    __esModule: true,
    default: (
      loader: () => Promise<unknown>,
      options?: { ssr?: boolean; loading?: () => React.ReactNode }
    ) => {
      const source = loader.toString();
      const modalNames = [
        'CsvImportWizardModal',
        'BroadcastModal',
        'InvitationQRPreviewModal',
        'InvitationQRPrintLabelsModal',
        'GuestEditorForm',
        'GuestEditorModal',
        'SubEventEditorModal',
        'SubEventDeleteConfirmModal',
      ];
      const matchedName = modalNames.find((name) => source.includes(`.${name}`));
      const DynamicComponent = actualDynamic.default(loader, options);

      if (!matchedName) {
        return DynamicComponent;
      }

      const registry = getDynamicModalRegistry();
      const record: DynamicModalRecord = {
        name: matchedName,
        loader,
        options,
        mountCount: 0,
      };
      registry.set(matchedName, record);

      return function TrackedDynamicModal(props: Record<string, unknown>) {
        record.mountCount += 1;
        return React.createElement(DynamicComponent, props);
      };
    },
  };
});

jest.mock('@/features/registry', () => {
  const actual = jest.requireActual<typeof import('@/features/registry')>('@/features/registry');
  return {
    ...actual,
    buildInvitationSearchText: jest.fn(actual.buildInvitationSearchText),
    deriveHouseholdMembersFromInvitation: jest.fn(actual.deriveHouseholdMembersFromInvitation),
    formatGuestPlusOneNames: jest.fn(actual.formatGuestPlusOneNames),
    formatGuestMealSelections: jest.fn(actual.formatGuestMealSelections),
    formatGuestCustomAnswers: jest.fn(actual.formatGuestCustomAnswers),
    extractHouseholdNotes: jest.fn(actual.extractHouseholdNotes),
  };
});

jest.mock('@/utils/invitationValidation', () => {
  const actual = jest.requireActual<typeof import('@/utils/invitationValidation')>(
    '@/utils/invitationValidation'
  );
  return {
    ...actual,
    computeMergedInvitationPreview: jest.fn(actual.computeMergedInvitationPreview),
  };
});

import InvitationCodesDashboardPage from '../invitation-codes/page';
import {
  buildInvitationSearchText,
  deriveHouseholdMembersFromInvitation,
  extractHouseholdNotes,
  formatGuestCustomAnswers,
  formatGuestMealSelections,
  formatGuestPlusOneNames,
  getAttendanceStatus,
} from '@/features/registry';
import { computeMergedInvitationPreview } from '@/utils/invitationValidation';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { useAdminInvitationCodes } from '@/hooks/admin/useAdminInvitationCodes';

expect.extend(toHaveNoViolations);

// Mock next/navigation
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

// Mock hook
jest.mock('@/hooks/admin/useAdminInvitationCodes');

// Mock CsvImportWizardModal
jest.mock('@/components/admin/CsvImportWizardModal', () => ({
  CsvImportWizardModal: ({
    isOpen,
    onClose,
    existingCodes,
  }: {
    isOpen: boolean;
    onClose: () => void;
    existingCodes?: string[];
  }) =>
    isOpen ? (
      <div data-testid="csv-modal" data-existing-codes={JSON.stringify(existingCodes ?? [])}>
        <p>CSV Import Modal</p>
        <button onClick={onClose}>Close CSV Modal</button>
      </div>
    ) : null,
}));

const mockCodes = [
  {
    id: 'code-1',
    guestName: 'Alice Smith',
    code: 'ALICE123',
    email: 'alice@example.com',
    dietaryNotes: 'Gluten Free, Dairy Free',
    used: false,
  },
  {
    id: 'code-2',
    guestName: 'Bob Jones',
    code: 'BOB456',
    email: 'bob@example.com',
    dietaryNotes: 'Vegan',
    used: true,
  },
  {
    id: 'code-3',
    guestName: 'Charlie Brown',
    code: 'CHARLIE789',
    email: 'charlie@example.com',
    dietaryNotes: 'Vegetarian, Nut allergy',
    used: false,
  },
  {
    id: 'code-4',
    guestName: 'Diana Prince',
    code: 'DIANA101',
    email: 'diana@example.com',
    dietaryNotes: 'Kosher option',
    used: false,
  },
  {
    id: 'code-5',
    guestName: 'Evan Wright',
    code: 'EVAN202',
    email: 'evan@example.com',
    dietaryNotes: '   ',
    used: false,
  },
];

describe('InvitationCodesDashboardPage', () => {
  const mockCreate = jest.fn();
  const mockUpdate = jest.fn();
  const mockRemove = jest.fn();
  const mockRemoveBatch = jest.fn();
  const mockUpdateBatch = jest.fn();
  const mockBatchUpdateTags = jest.fn();
  const mockMergeDuplicates = jest.fn();
  const mockFetchAll = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    for (const record of getDynamicModalRegistry().values()) {
      record.mountCount = 0;
    }
    (useAdminInvitationCodes as jest.Mock).mockReturnValue({
      data: mockCodes,
      isLoading: false,
      error: null,
      create: mockCreate,
      update: mockUpdate,
      remove: mockRemove,
      removeBatch: mockRemoveBatch,
      updateBatch: mockUpdateBatch,
      batchUpdateTags: mockBatchUpdateTags,
      mergeDuplicates: mockMergeDuplicates,
      fetchAll: mockFetchAll,
    });
  });

  const createTestQueryClient = () =>
    new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

  const renderComponent = () => {
    const queryClient = createTestQueryClient();
    return render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <InvitationCodesDashboardPage />
        </ToastProvider>
      </QueryClientProvider>
    );
  };

  it('renders loading state', () => {
    (useAdminInvitationCodes as jest.Mock).mockReturnValue({
      data: [],
      isLoading: true,
      error: null,
      create: mockCreate,
      remove: mockRemove,
      removeBatch: mockRemoveBatch,
      updateBatch: mockUpdateBatch,
      fetchAll: mockFetchAll,
    });

    renderComponent();
    expect(screen.getByText('Loading...')).toBeInTheDocument();
  });

  it('renders error state', () => {
    (useAdminInvitationCodes as jest.Mock).mockReturnValue({
      data: [],
      isLoading: false,
      error: new Error('Failed to fetch codes'),
      create: mockCreate,
      remove: mockRemove,
      removeBatch: mockRemoveBatch,
      updateBatch: mockUpdateBatch,
      fetchAll: mockFetchAll,
    });

    renderComponent();
    expect(screen.getByText('Error: Failed to fetch codes')).toBeInTheDocument();
  });

  it('renders invitation codes list and correct status counts', () => {
    renderComponent();

    expect(screen.getByText('Pre-Authorized Guest Invitation Codes')).toBeInTheDocument();
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.getByText('Charlie Brown')).toBeInTheDocument();

    const tabList = screen.getByRole('tablist', { name: 'Filter invitation codes by status' });
    expect(tabList).toBeInTheDocument();

    const allTab = screen.getByRole('tab', { name: 'All (5)' });
    const redeemedTab = screen.getByRole('tab', { name: 'Redeemed (1)' });
    const unusedTab = screen.getByRole('tab', { name: 'Unused (4)' });

    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(redeemedTab).toHaveAttribute('aria-selected', 'false');
    expect(unusedTab).toHaveAttribute('aria-selected', 'false');
  });

  it('filters codes by text search query (guest name, code, email) with trim and case-insensitivity', () => {
    renderComponent();

    const searchInput = screen.getByRole('textbox', { name: 'Search invitation codes' });

    // Search by guest name with whitespace and uppercase
    fireEvent.change(searchInput, { target: { value: '  ALICE ' } });
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    expect(screen.queryByText('Charlie Brown')).not.toBeInTheDocument();

    // Search by code
    fireEvent.change(searchInput, { target: { value: 'bob456' } });
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.queryByText('Charlie Brown')).not.toBeInTheDocument();

    // Search by email
    fireEvent.change(searchInput, { target: { value: 'charlie@example.com' } });
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    expect(screen.getByText('Charlie Brown')).toBeInTheDocument();
  });

  it('filters codes by status filter tabs (All, Redeemed, Unused)', () => {
    renderComponent();

    expect(screen.getByRole('tablist', { name: 'Filter invitation codes by status' })).toBeInTheDocument();

    const redeemedTab = screen.getByRole('tab', { name: 'Redeemed (1)' });
    const unusedTab = screen.getByRole('tab', { name: 'Unused (4)' });
    const allTab = screen.getByRole('tab', { name: 'All (5)' });

    // Initial state
    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(redeemedTab).toHaveAttribute('aria-selected', 'false');
    expect(unusedTab).toHaveAttribute('aria-selected', 'false');

    // Click Redeemed tab
    fireEvent.click(redeemedTab);
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.queryByText('Charlie Brown')).not.toBeInTheDocument();
    expect(allTab).toHaveAttribute('aria-selected', 'false');
    expect(redeemedTab).toHaveAttribute('aria-selected', 'true');
    expect(unusedTab).toHaveAttribute('aria-selected', 'false');

    // Click Unused tab
    fireEvent.click(unusedTab);
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    expect(screen.getByText('Charlie Brown')).toBeInTheDocument();
    expect(allTab).toHaveAttribute('aria-selected', 'false');
    expect(redeemedTab).toHaveAttribute('aria-selected', 'false');
    expect(unusedTab).toHaveAttribute('aria-selected', 'true');

    // Click All tab
    fireEvent.click(allTab);
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.getByText('Charlie Brown')).toBeInTheDocument();
    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(redeemedTab).toHaveAttribute('aria-selected', 'false');
    expect(unusedTab).toHaveAttribute('aria-selected', 'false');
  });

  it('combines text search and status filter tab', () => {
    renderComponent();

    const searchInput = screen.getByRole('textbox', { name: 'Search invitation codes' });
    const unusedTab = screen.getByRole('tab', { name: 'Unused (4)' });

    // Switch to Unused tab
    fireEvent.click(unusedTab);

    // Search for "Alice" while on Unused tab
    fireEvent.change(searchInput, { target: { value: 'Alice' } });
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    expect(screen.queryByText('Charlie Brown')).not.toBeInTheDocument();

    // Search for "Bob" (who is redeemed) while on Unused tab -> should show empty filter state
    fireEvent.change(searchInput, { target: { value: 'Bob' } });
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    expect(screen.getByText('No invitation codes match your search or filter criteria.')).toBeInTheDocument();
  });

  it('renders catering summary header widget with aggregated totals', () => {
    renderComponent();

    const widget = screen.getByTestId('catering-summary-widget');
    expect(widget).toBeInTheDocument();
    expect(screen.getByText('Catering & Dietary Summary')).toBeInTheDocument();

    // 4 guests have non-whitespace dietary notes (Alice, Bob, Charlie, Diana)
    expect(screen.getByText('4 Guests with Dietary Notes')).toBeInTheDocument();
  });

  it('filters codes by dietary category select dropdown', () => {
    renderComponent();

    const select = screen.getByRole('combobox', { name: 'Filter by dietary category' });

    // Filter by Gluten-Free
    fireEvent.change(select, { target: { value: 'gluten-free' } });
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    expect(screen.queryByText('Charlie Brown')).not.toBeInTheDocument();

    // Filter by Vegan
    fireEvent.change(select, { target: { value: 'vegan' } });
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();

    // Filter by Vegetarian
    fireEvent.change(select, { target: { value: 'vegetarian' } });
    expect(screen.getByText('Charlie Brown')).toBeInTheDocument();

    // Filter by Dairy-Free
    fireEvent.change(select, { target: { value: 'dairy-free' } });
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();

    // Filter by Nut-Free / Allergy
    fireEvent.change(select, { target: { value: 'nut-free' } });
    expect(screen.getByText('Charlie Brown')).toBeInTheDocument();

    // Filter by Other
    fireEvent.change(select, { target: { value: 'other' } });
    expect(screen.getByText('Diana Prince')).toBeInTheDocument();
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();

    // Filter by Has Dietary Restriction
    fireEvent.change(select, { target: { value: 'has_restriction' } });
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.getByText('Charlie Brown')).toBeInTheDocument();
    expect(screen.getByText('Diana Prince')).toBeInTheDocument();
    expect(screen.queryByText('Evan Wright')).not.toBeInTheDocument();
  });

  it('filters codes by text search in dietary notes', () => {
    renderComponent();

    const searchInput = screen.getByRole('textbox', { name: 'Search invitation codes' });

    fireEvent.change(searchInput, { target: { value: 'Kosher' } });
    expect(screen.getByText('Diana Prince')).toBeInTheDocument();
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'Dairy' } });
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
  });

  it('renders dietary badge on guest cards with non-empty dietary notes and omits empty/whitespace notes', () => {
    renderComponent();

    const badges = screen.getAllByTestId('dietary-badge');
    expect(badges).toHaveLength(4); // Alice, Bob, Charlie, Diana
    expect(badges[0]).toHaveTextContent('Dietary: Gluten Free, Dairy Free');
    expect(badges[1]).toHaveTextContent('Dietary: Vegan');

    // Evan Wright has whitespace dietary notes, so no badge should be rendered on Evan's card
    const evanCard = screen.getByText('Evan Wright').closest('div');
    expect(evanCard?.querySelector('[data-testid="dietary-badge"]')).toBeNull();
  });

  it('correctly derives guest RSVP attendance status via getAttendanceStatus', () => {
    // Explicit extraFields values
    expect(getAttendanceStatus({ used: true, extraFields: { attendanceStatus: 'attending' } })).toBe('attending');
    expect(getAttendanceStatus({ used: true, extraFields: { rsvpStatus: 'accepted' } })).toBe('attending');
    expect(getAttendanceStatus({ used: true, extraFields: { attending: true } })).toBe('attending');
    expect(getAttendanceStatus({ used: false, extraFields: { attendance: 'declined' } })).toBe('declined');
    expect(getAttendanceStatus({ used: true, extraFields: { status: 'rejected' } })).toBe('declined');
    expect(getAttendanceStatus({ used: false, extraFields: { attending: false } })).toBe('declined');
    expect(getAttendanceStatus({ used: false, extraFields: { rsvpStatus: 'pending' } })).toBe('pending');

    // Legacy fallback behavior (undefined or empty extraFields)
    expect(getAttendanceStatus({ used: true, extraFields: undefined })).toBe('attending');
    expect(getAttendanceStatus({ used: true, extraFields: null })).toBe('attending');
    expect(getAttendanceStatus({ used: true, extraFields: {} })).toBe('attending');
    expect(getAttendanceStatus({ used: false, extraFields: undefined })).toBe('pending');
    expect(getAttendanceStatus({ used: false, extraFields: null })).toBe('pending');
  });

  it('filters codes by RSVP attendance filter tabs (All, Attending, Declined, Pending)', () => {
    const rsvpMockCodes = [
      { id: '1', guestName: 'Alice Smith', code: 'A1', used: false }, // pending
      { id: '2', guestName: 'Bob Jones', code: 'B2', used: true, extraFields: { attendanceStatus: 'attending' } }, // attending
      { id: '3', guestName: 'Charlie Brown', code: 'C3', used: true, extraFields: { attendanceStatus: 'declined' } }, // declined
      { id: '4', guestName: 'Diana Prince', code: 'D4', used: false, extraFields: { rsvpStatus: 'pending' } }, // pending
    ];

    (useAdminInvitationCodes as jest.Mock).mockReturnValue({
      data: rsvpMockCodes,
      isLoading: false,
      error: null,
      create: mockCreate,
      remove: mockRemove,
      fetchAll: mockFetchAll,
    });

    renderComponent();

    const allAttendanceTab = screen.getByRole('button', { name: 'All attendance (4)' });
    const attendingTab = screen.getByRole('button', { name: 'Attending (1)' });
    const declinedTab = screen.getByRole('button', { name: 'Declined (1)' });
    const pendingTab = screen.getByRole('button', { name: 'Pending (2)' });

    // Click Attending tab
    fireEvent.click(attendingTab);
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.queryByText('Charlie Brown')).not.toBeInTheDocument();
    expect(screen.queryByText('Diana Prince')).not.toBeInTheDocument();

    // Click Declined tab
    fireEvent.click(declinedTab);
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    expect(screen.getByText('Charlie Brown')).toBeInTheDocument();
    expect(screen.queryByText('Diana Prince')).not.toBeInTheDocument();

    // Click Pending tab
    fireEvent.click(pendingTab);
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    expect(screen.queryByText('Charlie Brown')).not.toBeInTheDocument();
    expect(screen.getByText('Diana Prince')).toBeInTheDocument();

    // Click All Attendance tab
    fireEvent.click(allAttendanceTab);
    expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.getByText('Charlie Brown')).toBeInTheDocument();
    expect(screen.getByText('Diana Prince')).toBeInTheDocument();
  });

  it('combines redemption status filter, attendance filter, and search query', () => {
    const mixedMockCodes = [
      { id: '1', guestName: 'Alice Smith', code: 'A1', used: true, extraFields: { attendanceStatus: 'attending' } },
      { id: '2', guestName: 'Bob Jones', code: 'B2', used: true, extraFields: { attendanceStatus: 'declined' } },
      { id: '3', guestName: 'Charlie Brown', code: 'C3', used: false },
    ];

    (useAdminInvitationCodes as jest.Mock).mockReturnValue({
      data: mixedMockCodes,
      isLoading: false,
      error: null,
      create: mockCreate,
      remove: mockRemove,
      fetchAll: mockFetchAll,
    });

    renderComponent();

    const searchInput = screen.getByRole('textbox', { name: 'Search invitation codes' });
    const redeemedTab = screen.getByRole('tab', { name: 'Redeemed (2)' });
    const declinedTab = screen.getByRole('button', { name: 'Declined (1)' });

    // Select Redeemed filter and Declined filter -> Bob Jones
    fireEvent.click(redeemedTab);
    fireEvent.click(declinedTab);
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.getByText('Bob Jones')).toBeInTheDocument();
    expect(screen.queryByText('Charlie Brown')).not.toBeInTheDocument();

    // Search for "Alice" while on Redeemed + Declined -> empty state
    fireEvent.change(searchInput, { target: { value: 'Alice' } });
    expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
    expect(screen.getByText('No invitation codes match your search or filter criteria.')).toBeInTheDocument();
  });

  it('shows appropriate empty states when codes array is empty vs when filter produces no matches', () => {
    // Case 1: Database has codes, but search matches nothing
    renderComponent();
    const searchInput = screen.getByRole('textbox', { name: 'Search invitation codes' });
    fireEvent.change(searchInput, { target: { value: 'nonexistent' } });
    expect(screen.getByText('No invitation codes match your search or filter criteria.')).toBeInTheDocument();

    // Case 2: Database has 0 codes
    (useAdminInvitationCodes as jest.Mock).mockReturnValue({
      data: [],
      isLoading: false,
      error: null,
      create: mockCreate,
      remove: mockRemove,
      removeBatch: mockRemoveBatch,
      updateBatch: mockUpdateBatch,
      fetchAll: mockFetchAll,
    });

    renderComponent();
    expect(screen.getByText('No invitation codes found.')).toBeInTheDocument();
  });

  it('handles generating a new invitation code', async () => {
    mockCreate.mockResolvedValueOnce({
      id: 'code-4',
      guestName: 'David Miller',
      code: 'DAVID123',
      used: false,
    });

    renderComponent();

    fireEvent.click(screen.getByRole('button', { name: 'Generate New Code' }));
    expect(screen.getByRole('heading', { name: 'Generate Invitation Code' })).toBeInTheDocument();

    // Guest Name and Code inputs
    const guestNameInput = await screen.findByPlaceholderText('e.g. John Doe');
    const codeInput = screen.getByPlaceholderText('e.g. JOHN123');

    fireEvent.change(guestNameInput, { target: { value: 'David Miller' } });
    fireEvent.change(codeInput, { target: { value: 'david123' } });

    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));

    await waitFor(() => {
      expect(mockCreate).toHaveBeenCalledWith({
        guestName: 'David Miller',
        code: 'DAVID123',
        used: false,
      });
      expect(screen.getByText('Invitation code created successfully.')).toBeInTheDocument();
    });
  });

  it('supports shared 17-field inline creation with whitespace code omission, tag deduplication, maxLength attributes, row validation alerts, and dirty-close confirmation', async () => {
    mockCreate.mockResolvedValueOnce({
      id: 'code-new',
      guestName: 'Nora Valkyrie',
      code: 'AUTO999',
      used: false,
    });

    const { container } = renderComponent();

    fireEvent.click(screen.getByRole('button', { name: 'Generate New Code' }));
    expect(screen.getByRole('heading', { name: 'Generate Invitation Code' })).toBeInTheDocument();

    // Clean Cancel closes immediately without confirmation prompt
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(
      screen.queryByRole('heading', { name: 'Generate Invitation Code' })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // Reopen inline form
    fireEvent.click(screen.getByRole('button', { name: 'Generate New Code' }));
    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();

    // Verify validation alert when guest name is blank
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Guest name is required.');
    expect(mockCreate).not.toHaveBeenCalled();

    // Populate fields including whitespace code, duplicate tags, two open plus-ones, and dietaryNotes
    fireEvent.change(screen.getByPlaceholderText('e.g. John Doe'), {
      target: { value: '  Nora Valkyrie  ' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. JOHN123'), {
      target: { value: '    ' },
    });
    fireEvent.click(screen.getByRole('button', { name: '+ Grant Open Plus-One' }));
    fireEvent.click(screen.getByRole('button', { name: '+ Grant Open Plus-One' }));
    fireEvent.change(screen.getByLabelText('Dietary Notes'), {
      target: { value: '  Nut allergy  ' },
    });
    fireEvent.change(screen.getByLabelText('Party Tags (Comma-Separated)'), {
      target: { value: ' VIP , Family , VIP ' },
    });

    // Dirty Cancel opens confirmation alertdialog; dismissing keeps draft intact
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const discardDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(discardDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByPlaceholderText('e.g. John Doe')).toHaveValue('  Nora Valkyrie  ');

    // Submit inline creation; whitespace code is omitted and duplicate tags are deduplicated
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));

    await waitFor(() => {
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          guestName: 'Nora Valkyrie',
          used: false,
          plusOneAllocations: 2,
          dietaryNotes: 'Nut allergy',
          partyTags: ['VIP', 'Family'],
          members: [
            expect.objectContaining({ fullName: 'Nora Valkyrie', role: 'PRIMARY' }),
            expect.objectContaining({ fullName: 'Open Plus-One Slot', role: 'PLUS_ONE' }),
            expect.objectContaining({ fullName: 'Open Plus-One Slot', role: 'PLUS_ONE' }),
          ],
        })
      );
      expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('code');
      expect(screen.getByText('Invitation code created successfully.')).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Generate Invitation Code' })
      ).not.toBeInTheDocument();
    });

    // Reopening starts with a clean reset draft
    fireEvent.click(screen.getByRole('button', { name: 'Generate New Code' }));
    expect(screen.getByPlaceholderText('e.g. John Doe')).toHaveValue('');
    expect(screen.getByText('Canonical Party Roster (1 Seat)')).toBeInTheDocument();
    expect(screen.getByLabelText('Dietary Notes')).toHaveValue('');
  });

  it('handles deleting an invitation code after confirmation', async () => {
    mockRemove.mockResolvedValueOnce(true);

    renderComponent();

    const deleteBtn = screen.getByRole('button', { name: 'Delete code for Alice Smith' });
    fireEvent.click(deleteBtn);

    // Confirm dialog
    const confirmBtn = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockRemove).toHaveBeenCalledWith('code-1');
    });
  });

  it('opens and closes CSV import wizard modal', async () => {
    renderComponent();

    fireEvent.click(screen.getByRole('button', { name: 'Import CSV' }));
    expect(await screen.findByTestId('csv-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close CSV Modal' }));
    expect(screen.queryByTestId('csv-modal')).not.toBeInTheDocument();
  });

  it('navigates back to dashboard when Back to Dashboard button is clicked', () => {
    renderComponent();

    fireEvent.click(screen.getByRole('button', { name: 'Back to Dashboard' }));
    expect(mockPush).toHaveBeenCalledWith('/admin/dashboard');
  });

  it('exports CSV file via fetch-backed blob download when Export CSV button is clicked', async () => {
    const mockAnchorClick = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/admin/invitation-codes/export')) {
        return Promise.resolve(
          new Response('id,code\ncode-1,ALICE123\n', {
            status: 200,
            headers: {
              'Content-Type': 'text/csv',
              'Content-Disposition': 'attachment; filename="invitation-codes.csv"',
            },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    renderComponent();

    const exportBtn = screen.getByRole('button', { name: 'Export CSV' });
    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith('/api/admin/invitation-codes/export');
      expect(mockAnchorClick).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Invitation codes exported successfully.')).toBeInTheDocument();
    });

    fetchSpy.mockRestore();
    mockAnchorClick.mockRestore();
  });

  it('shows error toast without false success toast when CSV export fails', async () => {
    const mockAnchorClick = jest
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/admin/invitation-codes/export')) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: 'CSV export backend failed' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    });

    renderComponent();

    fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));

    expect(await screen.findByText('CSV export backend failed')).toBeInTheDocument();
    expect(
      screen.queryByText('Invitation codes exported successfully.')
    ).not.toBeInTheDocument();
    expect(mockAnchorClick).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
    mockAnchorClick.mockRestore();
  });

  describe('Bulk Selection and Floating Action Bar', () => {
    it('updates selection count in floating toolbar as individual checkboxes are toggled', () => {
      renderComponent();

      expect(screen.queryByRole('region', { name: 'Batch actions toolbar' })).not.toBeInTheDocument();

      const aliceCheckbox = screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' });
      const bobCheckbox = screen.getByRole('checkbox', { name: 'Select invitation code for Bob Jones' });

      fireEvent.click(aliceCheckbox);
      expect(screen.getByRole('region', { name: 'Batch actions toolbar' })).toBeInTheDocument();
      expect(screen.getByText('1 Selected')).toBeInTheDocument();

      fireEvent.click(bobCheckbox);
      expect(screen.getByText('2 Selected')).toBeInTheDocument();

      fireEvent.click(aliceCheckbox);
      expect(screen.getByText('1 Selected')).toBeInTheDocument();

      fireEvent.click(bobCheckbox);
      expect(screen.queryByRole('region', { name: 'Batch actions toolbar' })).not.toBeInTheDocument();
    });

    it('toggles Select All Filtered to check/uncheck all visible items and sets indeterminate state', () => {
      renderComponent();

      const selectAllCheckbox = screen.getByRole('checkbox', { name: 'Select all filtered invitation codes' }) as HTMLInputElement;

      // Select All
      fireEvent.click(selectAllCheckbox);
      expect(screen.getByText('5 Selected')).toBeInTheDocument();

      // Deselect All via header checkbox
      fireEvent.click(selectAllCheckbox);
      expect(screen.queryByRole('region', { name: 'Batch actions toolbar' })).not.toBeInTheDocument();

      // Check one item -> indeterminate state check
      const aliceCheckbox = screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' });
      fireEvent.click(aliceCheckbox);
      expect(selectAllCheckbox.indeterminate).toBe(true);

      // Filter to Unused tab and select all filtered
      const unusedTab = screen.getByRole('tab', { name: /Unused/i });
      fireEvent.click(unusedTab);

      const selectAllFiltered = screen.getByRole('checkbox', { name: 'Select all filtered invitation codes' });
      fireEvent.click(selectAllFiltered);
      expect(screen.getByText('4 Selected')).toBeInTheDocument();
    });

    it('resets selection state when search filter or status tab changes', () => {
      renderComponent();

      const aliceCheckbox = screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' });
      fireEvent.click(aliceCheckbox);
      expect(screen.getByText('1 Selected')).toBeInTheDocument();

      // Change search query
      const searchInput = screen.getByRole('textbox', { name: 'Search invitation codes' });
      fireEvent.change(searchInput, { target: { value: 'Alice' } });
      expect(screen.queryByRole('region', { name: 'Batch actions toolbar' })).not.toBeInTheDocument();

      // Select again and switch status filter tab
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      expect(screen.getByText('1 Selected')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: /Redeemed/i }));
      expect(screen.queryByRole('region', { name: 'Batch actions toolbar' })).not.toBeInTheDocument();
    });

    it('opens batch delete confirmation modal listing selected guest names preview and executes batch deletion', async () => {
      mockRemoveBatch.mockResolvedValueOnce(true);
      renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Bob Jones' }));

      // Click "Delete Selected" on toolbar
      const deleteSelectedBtn = screen.getByRole('button', { name: 'Delete Selected' });
      fireEvent.click(deleteSelectedBtn);

      // Modal open
      const modal = screen.getByRole('alertdialog', { name: 'Confirm Batch Deletion' });
      expect(modal).toBeInTheDocument();
      expect(modal).toHaveAttribute('aria-modal', 'true');
      expect(within(modal).getByText('Alice Smith')).toBeInTheDocument();
      expect(within(modal).getByText('Bob Jones')).toBeInTheDocument();

      // Click Confirm Delete in modal
      const confirmDeleteBtn = screen.getByRole('button', { name: 'Delete 2 Code(s)' });
      fireEvent.click(confirmDeleteBtn);

      await waitFor(() => {
        expect(mockRemoveBatch).toHaveBeenCalledWith(['code-1', 'code-2']);
        expect(screen.getByText('Successfully deleted 2 invitation code(s).')).toBeInTheDocument();
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });

      expect(screen.queryByRole('region', { name: 'Batch actions toolbar' })).not.toBeInTheDocument();
    });

    it('supports batch status updates (Mark as Redeemed / Mark as Unused)', async () => {
      mockUpdateBatch.mockResolvedValue(true);
      renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Charlie Brown' }));

      // Mark as Redeemed
      fireEvent.click(screen.getByRole('button', { name: 'Mark as Redeemed' }));

      await waitFor(() => {
        expect(mockUpdateBatch).toHaveBeenCalledWith(['code-1', 'code-3'], { used: true });
        expect(screen.getByText('Marked 2 invitation code(s) as redeemed.')).toBeInTheDocument();
      });

      // Mark as Unused
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Bob Jones' }));
      fireEvent.click(screen.getByRole('button', { name: 'Mark as Unused' }));

      await waitFor(() => {
        expect(mockUpdateBatch).toHaveBeenCalledWith(['code-2'], { used: false });
        expect(screen.getByText('Marked 1 invitation code(s) as unused.')).toBeInTheDocument();
      });
    });

    it('exports selected invitation codes to CSV via fetch-backed blob download', async () => {
      const mockAnchorClick = jest
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => {});
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation((input: RequestInfo | URL) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url.includes('/api/admin/invitation-codes/export')) {
            return Promise.resolve(
              new Response('id,code\ncode-1,ALICE123\ncode-3,CHARLIE789\n', {
                status: 200,
                headers: { 'Content-Type': 'text/csv' },
              })
            );
          }
          return Promise.resolve(
            new Response(JSON.stringify({ data: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          );
        });

      renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Charlie Brown' }));

      fireEvent.click(screen.getByRole('button', { name: 'Export Selected CSV' }));

      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith(
          '/api/admin/invitation-codes/export?ids=code-1%2Ccode-3'
        );
        expect(mockAnchorClick).toHaveBeenCalledTimes(1);
        expect(
          screen.getByText('Exported 2 selected invitation code(s) to CSV.')
        ).toBeInTheDocument();
      });

      fetchSpy.mockRestore();
      mockAnchorClick.mockRestore();
    });

    it('opens QR preview modal when View QR is clicked on a guest entry', async () => {
      renderComponent();

      const viewQrButtons = screen.getAllByRole('button', { name: /View QR code for/i });
      expect(viewQrButtons.length).toBeGreaterThan(0);

      fireEvent.click(viewQrButtons[0]);

      expect(await screen.findByRole('dialog', { name: 'Guest Invitation QR Preview' })).toBeInTheDocument();
      expect(screen.getByTestId('qr-modal-guest-name')).toHaveTextContent('Alice Smith');
      expect(screen.getByRole('button', { name: /Download PNG QR code image/i })).toBeInTheDocument();
    });

    it('opens print labels modal from the global header and batch toolbar', async () => {
      renderComponent();

      // From global header
      const globalPrintButton = screen.getByRole('button', { name: 'Print QR Labels' });
      fireEvent.click(globalPrintButton);

      expect(await screen.findByRole('dialog', { name: 'Printable Invitation QR Labels' })).toBeInTheDocument();
      expect(screen.getByTestId('qr-print-sheet')).toBeInTheDocument();

      // Close modal
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));

      // Select 1 guest and open from batch toolbar
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      const batchToolbar = screen.getByRole('region', { name: 'Batch actions toolbar' });
      const batchPrintButton = within(batchToolbar).getByRole('button', { name: 'Print QR Labels' });
      fireEvent.click(batchPrintButton);

      expect(await screen.findByRole('dialog', { name: 'Printable Invitation QR Labels' })).toBeInTheDocument();
      const labels = screen.getAllByTestId('qr-label-card');
      expect(labels.length).toBe(1);
      expect(within(labels[0]).getByText('Alice Smith')).toBeInTheDocument();
    });

    it('correctly transitions indeterminate state and updates row checkboxes during toggles and deselect all', () => {
      renderComponent();

      const selectAllCheckbox = screen.getByRole('checkbox', { name: 'Select all filtered invitation codes' }) as HTMLInputElement;
      const aliceCheckbox = screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }) as HTMLInputElement;
      const bobCheckbox = screen.getByRole('checkbox', { name: 'Select invitation code for Bob Jones' }) as HTMLInputElement;

      // Initially none selected
      expect(selectAllCheckbox.checked).toBe(false);
      expect(selectAllCheckbox.indeterminate).toBe(false);
      expect(aliceCheckbox.checked).toBe(false);
      expect(bobCheckbox.checked).toBe(false);

      // Select Alice -> partial selection (indeterminate)
      fireEvent.click(aliceCheckbox);
      expect(aliceCheckbox.checked).toBe(true);
      expect(bobCheckbox.checked).toBe(false);
      expect(selectAllCheckbox.indeterminate).toBe(true);
      expect(selectAllCheckbox.checked).toBe(false);

      // Select All Filtered -> all selected
      fireEvent.click(selectAllCheckbox);
      expect(selectAllCheckbox.checked).toBe(true);
      expect(selectAllCheckbox.indeterminate).toBe(false);
      expect(aliceCheckbox.checked).toBe(true);
      expect(bobCheckbox.checked).toBe(true);

      // Deselect Alice -> partial selection (indeterminate)
      fireEvent.click(aliceCheckbox);
      expect(aliceCheckbox.checked).toBe(false);
      expect(bobCheckbox.checked).toBe(true);
      expect(selectAllCheckbox.indeterminate).toBe(true);
      expect(selectAllCheckbox.checked).toBe(false);

      // Click Deselect All button
      const deselectBtn = screen.getByRole('button', { name: 'Deselect All' });
      fireEvent.click(deselectBtn);
      expect(selectAllCheckbox.checked).toBe(false);
      expect(selectAllCheckbox.indeterminate).toBe(false);
      expect(aliceCheckbox.checked).toBe(false);
      expect(bobCheckbox.checked).toBe(false);
    });

    it('manages party tags in bulk for selected invitation codes in a single batchUpdateTags call', async () => {
      mockBatchUpdateTags.mockResolvedValue({ success: true, count: 2 });
      renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Diana Prince' }));

      // Open Manage Tags modal
      fireEvent.click(screen.getByRole('button', { name: 'Manage Tags' }));
      expect(screen.getByText('Manage Party Tags (2 Selected)')).toBeInTheDocument();

      // Enter tag name and apply
      const tagInput = screen.getByPlaceholderText('e.g. VIP');
      fireEvent.change(tagInput, { target: { value: 'VIP' } });
      fireEvent.click(screen.getByRole('button', { name: 'Apply Tag Changes' }));

      await waitFor(() => {
        expect(mockBatchUpdateTags).toHaveBeenCalledTimes(1);
        expect(mockBatchUpdateTags).toHaveBeenCalledWith(['code-1', 'code-4'], ['VIP'], 'add');
        expect(mockUpdateBatch).not.toHaveBeenCalled();
        expect(screen.getByText('Updated tags for 2 code(s).')).toBeInTheDocument();
      });
    });

    it('tags 120 selected guests in a single batchUpdateTags request with one toast', async () => {
      const manyGuests = Array.from({ length: 120 }, (_, i) => ({
        id: `guest-${i + 1}`,
        guestName: `Guest ${i + 1}`,
        code: `CODE${i + 1}`,
        used: false,
        partyTags: ['Legacy'],
      }));
      mockBatchUpdateTags.mockResolvedValue({ success: true, count: 120 });

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: manyGuests,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        fetchAll: mockFetchAll,
      });

      renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select all filtered invitation codes' }));
      fireEvent.click(screen.getByRole('button', { name: 'Manage Tags' }));
      expect(screen.getByText('Manage Party Tags (120 Selected)')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('radio', { name: 'Remove Tag' }));
      fireEvent.change(screen.getByPlaceholderText('e.g. VIP'), { target: { value: '  Legacy  ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Apply Tag Changes' }));

      await waitFor(() => {
        expect(mockBatchUpdateTags).toHaveBeenCalledTimes(1);
        expect(mockBatchUpdateTags).toHaveBeenCalledWith(
          manyGuests.map((g) => g.id),
          ['Legacy'],
          'remove'
        );
        expect(mockUpdateBatch).not.toHaveBeenCalled();
        expect(screen.getAllByText('Updated tags for 120 code(s).')).toHaveLength(1);
      });
    });

    it('sets household name in bulk for selected codes', async () => {
      mockUpdateBatch.mockResolvedValue(true);
      renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      fireEvent.click(screen.getByRole('button', { name: 'Set Household' }));

      expect(screen.getByText('Set Household Name (1 Selected)')).toBeInTheDocument();

      const householdInput = screen.getByPlaceholderText('e.g. Smith Household');
      fireEvent.change(householdInput, { target: { value: 'Smith-Jones Household' } });
      fireEvent.click(screen.getByRole('button', { name: 'Apply Household Name' }));

      await waitFor(() => {
        expect(mockUpdateBatch).toHaveBeenCalledWith(['code-1'], { householdName: 'Smith-Jones Household' });
        expect(screen.getByText('Updated household name for 1 code(s).')).toBeInTheDocument();
      });
    });
  });

  describe('Modal Editors and Full Permission Sync', () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('opens GuestEditorModal pre-filled with guest profile & address fields, warns on code edit, and saves without altering seating or redemption fields', async () => {
      const richGuest = {
        id: 'code-rich',
        guestName: 'Alice Smith',
        code: 'ALICE123',
        email: 'alice@example.com',
        householdName: 'Smith Family',
        partyGroup: 'Bridal Party',
        partyTags: ['VIP', 'Out of Town'],
        plusOneAllocations: 1,
        plusOneFirstName: 'Jordan',
        plusOneLastName: 'Smith',
        dietaryNotes: 'Gluten Free',
        addressLine1: '123 Maple St',
        addressLine2: 'Apt 2B',
        city: 'Seattle',
        state: 'WA',
        zipCode: '98101',
        country: 'USA',
        used: true,
        tableId: 'table-9',
        seatNumber: 5,
        extraFields: { attendanceStatus: 'attending' },
      };

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: [richGuest],
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate.mockResolvedValueOnce({ ...richGuest, guestName: 'Alice M. Smith', code: 'ALICE999' }),
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        fetchAll: mockFetchAll,
      });

      renderComponent();

      fireEvent.click(screen.getByRole('button', { name: 'Edit guest Alice Smith' }));

      const dialog = await screen.findByRole('dialog', { name: 'Edit Guest Details' });
      expect(dialog).toBeInTheDocument();

      // Verify pre-filled values across profile, address, and canonical party roster
      expect(within(dialog).getByLabelText('Guest Name *')).toHaveValue('Alice Smith');
      expect(within(dialog).getByLabelText('Invitation Code *')).toHaveValue('ALICE123');
      expect(within(dialog).getByLabelText('Email')).toHaveValue('alice@example.com');
      expect(within(dialog).getByLabelText('Household Name')).toHaveValue('Smith Family');
      expect(within(dialog).getByLabelText('Party Group')).toHaveValue('Bridal Party');
      expect(within(dialog).getByLabelText('Party Tags (Comma-Separated)')).toHaveValue('VIP, Out of Town');
      expect(within(dialog).queryByLabelText('Plus-One Allocations')).not.toBeInTheDocument();
      expect(within(dialog).queryByLabelText('Plus-One First Name')).not.toBeInTheDocument();
      expect(within(dialog).queryByLabelText('Plus-One Last Name')).not.toBeInTheDocument();
      expect(within(dialog).getByText('Canonical Party Roster (2 Seats)')).toBeInTheDocument();
      expect(within(dialog).getByText('Jordan Smith')).toBeInTheDocument();
      expect(within(dialog).getByLabelText('Dietary Notes')).toHaveValue('Gluten Free');
      expect(within(dialog).getByLabelText('Address Line 1')).toHaveValue('123 Maple St');
      expect(within(dialog).getByLabelText('Address Line 2')).toHaveValue('Apt 2B');
      expect(within(dialog).getByLabelText('City')).toHaveValue('Seattle');
      expect(within(dialog).getByLabelText('State / Province')).toHaveValue('WA');
      expect(within(dialog).getByLabelText('Zip / Postal Code')).toHaveValue('98101');
      expect(within(dialog).getByLabelText('Country')).toHaveValue('USA');

      // Warning is hidden when code matches original
      expect(within(dialog).queryByTestId('code-change-warning')).not.toBeInTheDocument();

      // Changing code triggers QR invalidation warning
      fireEvent.change(within(dialog).getByLabelText('Invitation Code *'), {
        target: { value: 'alice999' },
      });
      const warning = within(dialog).getByTestId('code-change-warning');
      expect(warning).toHaveTextContent('printed QR links');
      expect(warning).toHaveTextContent('ALICE123');

      // Edit guest name and city, clear address line 2
      fireEvent.change(within(dialog).getByLabelText('Guest Name *'), {
        target: { value: 'Alice M. Smith' },
      });
      fireEvent.change(within(dialog).getByLabelText('Address Line 2'), {
        target: { value: '' },
      });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Save Guest Changes' }));

      await waitFor(() => {
        expect(mockUpdate).toHaveBeenCalledWith(
          'code-rich',
          expect.objectContaining({
            guestName: 'Alice M. Smith',
            code: 'ALICE999',
            email: 'alice@example.com',
            householdName: 'Smith Family',
            partyGroup: 'Bridal Party',
            partyTags: ['VIP', 'Out of Town'],
            plusOneAllocations: 1,
            plusOneFirstName: 'Jordan',
            plusOneLastName: 'Smith',
            dietaryNotes: 'Gluten Free',
            addressLine1: '123 Maple St',
            addressLine2: null,
            city: 'Seattle',
            state: 'WA',
            zipCode: '98101',
            country: 'USA',
            members: [
              expect.objectContaining({ fullName: 'Alice M. Smith', role: 'PRIMARY' }),
              expect.objectContaining({ fullName: 'Jordan Smith', role: 'PARTNER' }),
            ],
          })
        );
        expect(screen.getByText('Guest details updated successfully.')).toBeInTheDocument();
      });

      // Verify payload does NOT touch tableId, seatNumber, used, or extraFields
      const savedPayload = mockUpdate.mock.calls[0][1];
      expect(savedPayload).not.toHaveProperty('tableId');
      expect(savedPayload).not.toHaveProperty('seatNumber');
      expect(savedPayload).not.toHaveProperty('used');
      expect(savedPayload).not.toHaveProperty('extraFields');
    });

    it('validates startTime and endTime in Manage Sub-Events modal and saves schedule times', async () => {
      global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
        if (url.startsWith('/api/admin/sub-events/access')) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  subEvents: [
                    {
                      id: 'se-1',
                      title: 'Welcome Drinks',
                      startTime: '2026-09-18T17:00:00.000Z',
                      endTime: '2026-09-18T19:00:00.000Z',
                      isPrivate: true,
                      allowedInvitationCodeIds: [],
                    },
                  ],
                  invitationCodes: [],
                },
              }),
          });
        }
        if (url === '/api/admin/sub-events' && options?.method === 'POST') {
          return Promise.resolve({
            ok: true,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: () =>
              Promise.resolve({
                id: 'se-2',
                title: 'Farewell Brunch',
                isPrivate: true,
              }),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      }) as any;

      renderComponent();

      fireEvent.click(screen.getByRole('button', { name: 'Manage Sub-Events' }));

      const dialog = await screen.findByRole('dialog', { name: 'Create New Sub-Event' });
      fireEvent.change(within(dialog).getByLabelText('Title *'), {
        target: { value: 'Farewell Brunch' },
      });
      fireEvent.change(within(dialog).getByLabelText('Start Time (Optional)'), {
        target: { value: '2026-09-20T12:00' },
      });
      fireEvent.change(within(dialog).getByLabelText('End Time (Optional)'), {
        target: { value: '2026-09-20T10:00' },
      });

      // Inline validation blocks saving when endTime precedes startTime
      expect(within(dialog).getByRole('alert')).toHaveTextContent(
        'End time cannot precede start time.'
      );
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create Sub-Event' }));
      expect(global.fetch).not.toHaveBeenCalledWith('/api/admin/sub-events', expect.anything());

      // Fix endTime so it follows startTime and submit
      fireEvent.change(within(dialog).getByLabelText('End Time (Optional)'), {
        target: { value: '2026-09-20T14:00' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create Sub-Event' }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/admin/sub-events',
          expect.objectContaining({
            method: 'POST',
            body: expect.stringContaining('"title":"Farewell Brunch"'),
          })
        );
      });
    });

    it('loads complete private event permissions for >100 alphabetical guests and updates only the toggled event via batch endpoint', async () => {
      const largeGuestList = Array.from({ length: 105 }, (_, idx) => {
        const num = String(idx + 1).padStart(3, '0');
        return {
          id: `code-${num}`,
          guestName: idx === 104 ? 'Zoe Zimmerman' : `Guest ${num}`,
          code: `CODE${num}`,
          used: false,
        };
      });

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: largeGuestList,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        fetchAll: mockFetchAll,
      });

      global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
        if (
          (url === '/api/admin/sub-events/access' ||
            url.startsWith('/api/admin/sub-events/access?')) &&
          (!options?.method || options.method === 'GET')
        ) {
          // Simulate backend returning paginated invitationCodes (first 25 only, NOT including code-105),
          // while subEvents carry uncapped allowedInvitationCodeIds including code-105!
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  subEvents: [
                    {
                      id: 'se-rehearsal',
                      title: 'Rehearsal Dinner',
                      isPrivate: true,
                      allowedInvitationCodeIds: ['code-001', 'code-105'],
                    },
                    {
                      id: 'se-welcome',
                      title: 'Welcome Party',
                      isPrivate: true,
                      allowedInvitationCodeIds: ['code-105'],
                    },
                  ],
                  invitationCodes: [
                    {
                      id: 'code-001',
                      code: 'CODE001',
                      guestName: 'Guest 001',
                      allowedSubEventIds: ['se-rehearsal'],
                    },
                  ],
                  pagination: { total: 105, page: 1, limit: 25, totalPages: 5 },
                },
              }),
          });
        }
        if (url === '/api/admin/sub-events/access/batch' && options?.method === 'POST') {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ success: true, data: { count: 1 } }),
          });
        }
        return Promise.resolve({ ok: false });
      }) as any;

      renderComponent();

      // Navigate to last page (page 3 of 3) to inspect the 105th alphabetical guest (Zoe Zimmerman)
      fireEvent.click(screen.getByRole('button', { name: 'Last page' }));

      // Wait for sub-event permissions on the 105th alphabetical guest (Zoe Zimmerman)
      const zoeRehearsalCheckbox = (await screen.findByRole('checkbox', {
        name: 'Toggle access for Rehearsal Dinner on Zoe Zimmerman',
      })) as HTMLInputElement;
      const zoeWelcomeCheckbox = screen.getByRole('checkbox', {
        name: 'Toggle access for Welcome Party on Zoe Zimmerman',
      }) as HTMLInputElement;

      expect(zoeRehearsalCheckbox).toBeChecked();
      expect(zoeWelcomeCheckbox).toBeChecked();

      // Uncheck Rehearsal Dinner on Zoe Zimmerman -> must call batch revoke ONLY for se-rehearsal and keep Welcome Party checked
      fireEvent.click(zoeRehearsalCheckbox);

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/admin/sub-events/access/batch',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({
              invitationCodeIds: ['code-105'],
              subEventIds: ['se-rehearsal'],
              action: 'revoke',
            }),
          })
        );
      });

      expect(zoeRehearsalCheckbox).not.toBeChecked();
      expect(zoeWelcomeCheckbox).toBeChecked();
    });
  });

  describe('Central Dialog Accessibility, Focus Containment, and Dismissal', () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('Set Household modal exposes accessible Dialog semantics, traps Tab focus, passes jest-axe, and closes on Escape/backdrop restoring focus', async () => {
      const { container } = renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      const triggerBtn = screen.getByRole('button', { name: 'Set Household' });
      triggerBtn.focus();
      fireEvent.click(triggerBtn);

      const dialog = screen.getByRole('dialog', { name: 'Set Household Name (1 Selected)' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      const labelledBy = dialog.getAttribute('aria-labelledby');
      expect(labelledBy).toBeTruthy();
      expect(within(dialog).getByRole('heading', { level: 2 })).toHaveAttribute('id', labelledBy);

      const householdInput = within(dialog).getByLabelText('Household Name');
      const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel' });
      const applyBtn = within(dialog).getByRole('button', { name: 'Apply Household Name' });

      // Initial focus moves immediately into input field
      expect(householdInput).toHaveFocus();

      // Tab wraps from last element to first, Shift+Tab wraps from first to last
      applyBtn.focus();
      fireEvent.keyDown(applyBtn, { key: 'Tab' });
      expect(householdInput).toHaveFocus();

      fireEvent.keyDown(householdInput, { key: 'Tab', shiftKey: true });
      expect(applyBtn).toHaveFocus();
      expect(cancelBtn).toBeInTheDocument();

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();

      // Escape closes modal and restores focus to initiating control
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Set Household Name/i })).not.toBeInTheDocument();
      });
      expect(triggerBtn).toHaveFocus();

      // Re-open and dismiss via backdrop click
      fireEvent.click(triggerBtn);
      const reopenedDialog = screen.getByRole('dialog', { name: 'Set Household Name (1 Selected)' });
      const backdrop = reopenedDialog.parentElement?.parentElement as HTMLElement;
      fireEvent.click(backdrop);
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Set Household Name/i })).not.toBeInTheDocument();
      });
      expect(mockUpdateBatch).not.toHaveBeenCalled();
    });

    it('Manage Party Tags modal exposes accessible Dialog semantics, traps Tab focus, passes jest-axe, and closes on Escape/backdrop', async () => {
      const { container } = renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      const triggerBtn = screen.getByRole('button', { name: 'Manage Tags' });
      triggerBtn.focus();
      fireEvent.click(triggerBtn);

      const dialog = screen.getByRole('dialog', { name: 'Manage Party Tags (1 Selected)' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      const labelledBy = dialog.getAttribute('aria-labelledby');
      expect(within(dialog).getByRole('heading', { level: 2 })).toHaveAttribute('id', labelledBy);

      const addRadio = within(dialog).getByRole('radio', { name: 'Add Tag' });
      const applyBtn = within(dialog).getByRole('button', { name: 'Apply Tag Changes' });

      expect(addRadio).toHaveFocus();
      applyBtn.focus();
      fireEvent.keyDown(applyBtn, { key: 'Tab' });
      expect(addRadio).toHaveFocus();
      fireEvent.keyDown(addRadio, { key: 'Tab', shiftKey: true });
      expect(applyBtn).toHaveFocus();

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();

      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Manage Party Tags/i })).not.toBeInTheDocument();
      });
      expect(triggerBtn).toHaveFocus();

      // Re-open and dismiss via backdrop click
      fireEvent.click(triggerBtn);
      const reopenedDialog = screen.getByRole('dialog', { name: 'Manage Party Tags (1 Selected)' });
      fireEvent.click(reopenedDialog.parentElement?.parentElement as HTMLElement);
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Manage Party Tags/i })).not.toBeInTheDocument();
      });
    });

    it('Batch Sub-Event Access modal exposes accessible Dialog semantics, traps Tab focus, passes jest-axe, submits batch update, and supports Escape/backdrop dismissal', async () => {
      global.fetch = jest.fn().mockImplementation((url: string, options?: any) => {
        if (
          (url === '/api/admin/sub-events/access' ||
            url.startsWith('/api/admin/sub-events/access?')) &&
          (!options?.method || options.method === 'GET')
        ) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  subEvents: [
                    { id: 'se-1', title: 'Rehearsal Dinner', isPrivate: true, allowedInvitationCodeIds: [] },
                  ],
                  invitationCodes: [],
                },
              }),
          });
        }
        if (url === '/api/admin/sub-events/access/batch' && options?.method === 'POST') {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ success: true, data: { count: 1 } }),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      }) as any;

      const { container } = renderComponent();
      const aliceRehearsalCheckbox = await screen.findByRole('checkbox', {
        name: 'Toggle access for Rehearsal Dinner on Alice Smith',
      });
      const permissionsGroups = screen.getAllByRole('group', {
        name: /Private Sub-Event Permissions:/i,
      });
      expect(permissionsGroups.some((group) => group.contains(aliceRehearsalCheckbox))).toBe(true);

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      const triggerBtn = screen.getByRole('button', { name: 'Sub-Event Access' });
      triggerBtn.focus();
      fireEvent.click(triggerBtn);

      const dialog = screen.getByRole('dialog', { name: 'Batch Sub-Event Access (1 Guests Selected)' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');

      const actionSelect = within(dialog).getByLabelText('Batch sub-event action');
      const applyBtn = within(dialog).getByRole('button', { name: 'Apply Batch Access' });
      expect(actionSelect).toHaveFocus();

      applyBtn.focus();
      fireEvent.keyDown(applyBtn, { key: 'Tab' });
      expect(actionSelect).toHaveFocus();

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();

      // Dismiss via Escape and restore focus
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Batch Sub-Event Access/i })).not.toBeInTheDocument();
      });
      expect(triggerBtn).toHaveFocus();

      // Re-open, select event, and submit revoke -> dryRun preview -> Confirm Bulk Revocation alertdialog -> confirm
      fireEvent.click(triggerBtn);
      const reopened = screen.getByRole('dialog', { name: 'Batch Sub-Event Access (1 Guests Selected)' });
      fireEvent.change(within(reopened).getByLabelText('Batch sub-event action'), {
        target: { value: 'revoke' },
      });
      fireEvent.click(within(reopened).getByRole('checkbox', { name: /Rehearsal Dinner/i }));
      fireEvent.click(within(reopened).getByRole('button', { name: 'Apply Batch Access' }));

      const confirmDialog = await screen.findByRole('alertdialog', {
        name: 'Confirm Bulk Revocation',
      });
      expect(
        screen.queryByRole('dialog', { name: /Batch Sub-Event Access/i })
      ).not.toBeInTheDocument();
      expect(confirmDialog).toHaveAttribute('aria-modal', 'true');
      expect(confirmDialog).toHaveAttribute('aria-describedby');
      expect(confirmDialog).toHaveTextContent(/Rehearsal Dinner/i);
      expect(confirmDialog).toHaveTextContent(/1 selected guest/i);

      const confirmAxeResults = await axe(container);
      expect(confirmAxeResults).toHaveNoViolations();

      fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Confirm Revoke' }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/admin/sub-events/access/batch',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({
              invitationCodeIds: ['code-1'],
              subEventIds: ['se-1'],
              action: 'revoke',
              dryRun: true,
            }),
          })
        );
        expect(global.fetch).toHaveBeenCalledWith(
          '/api/admin/sub-events/access/batch',
          expect.objectContaining({
            method: 'POST',
            body: JSON.stringify({
              invitationCodeIds: ['code-1'],
              subEventIds: ['se-1'],
              action: 'revoke',
            }),
          })
        );
        expect(screen.queryByRole('alertdialog', { name: 'Confirm Bulk Revocation' })).not.toBeInTheDocument();
      });
    });

    it('gates bulk revoke behind dryRun preview and alertdialog with in-flight locking, fallback notice, focus restore, modal reset, and RSVP summary invalidation', async () => {
      let resolveDryRun: ((value: unknown) => void) | null = null;
      let resolveConfirm: ((value: unknown) => void) | null = null;
      let previewShouldFail = false;

      global.fetch = jest.fn().mockImplementation((url: string, options?: RequestInit) => {
        if (
          url === '/api/admin/sub-events/access' ||
          url.startsWith('/api/admin/sub-events/access?')
        ) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  subEvents: [
                    { id: 'se-1', title: 'Rehearsal Dinner', isPrivate: true },
                    { id: 'se-2', title: 'Welcome Brunch', isPrivate: true },
                  ],
                  invitationCodes: [
                    { id: 'code-1', allowedSubEventIds: ['se-1', 'se-2'] },
                    { id: 'code-2', allowedSubEventIds: ['se-1', 'se-2'] },
                  ],
                },
              }),
          });
        }
        if (url === '/api/admin/sub-events/rsvp-summary') {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ success: true, data: { subEvents: [] } }),
          });
        }
        if (url === '/api/admin/sub-events/access/batch' && options?.method === 'POST') {
          const parsed = JSON.parse(String(options.body));
          if (parsed.dryRun) {
            if (previewShouldFail) {
              return Promise.resolve({
                ok: false,
                status: 500,
                json: () => Promise.resolve({ error: 'Preview failed' }),
              });
            }
            return new Promise((resolve) => {
              resolveDryRun = resolve;
            });
          }
          if (parsed.action === 'revoke' && parsed.invitationCodeIds.length > 1) {
            return new Promise((resolve) => {
              resolveConfirm = resolve;
            });
          }
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ success: true, data: { count: 2 } }),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      }) as unknown as typeof fetch;

      const queryClient = createTestQueryClient();
      const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

      const { container } = render(
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <InvitationCodesDashboardPage />
          </ToastProvider>
        </QueryClientProvider>
      );

      await screen.findByRole('checkbox', {
        name: 'Toggle access for Rehearsal Dinner on Alice Smith',
      });

      // Select two guests and open Batch Sub-Event Access modal
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Bob Jones' }));
      const triggerBtn = screen.getByRole('button', { name: 'Sub-Event Access' });
      triggerBtn.focus();
      fireEvent.click(triggerBtn);

      const modal = screen.getByRole('dialog', { name: 'Batch Sub-Event Access (2 Guests Selected)' });
      fireEvent.change(within(modal).getByLabelText('Batch sub-event action'), {
        target: { value: 'revoke' },
      });
      fireEvent.click(within(modal).getByRole('checkbox', { name: /Rehearsal Dinner/i }));
      fireEvent.click(within(modal).getByRole('checkbox', { name: /Welcome Brunch/i }));

      // Submit revoke -> locks Apply Batch Access while dryRun is in flight
      const applyBtn = within(modal).getByRole('button', { name: 'Apply Batch Access' });
      fireEvent.click(applyBtn);

      await waitFor(() => {
        expect(applyBtn).toBeDisabled();
        expect(applyBtn).toHaveAttribute('aria-busy', 'true');
      });

      // Clicking again while in-flight does not trigger a duplicate dryRun request
      fireEvent.click(applyBtn);
      const dryRunCallsWhilePending = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) =>
          url === '/api/admin/sub-events/access/batch' &&
          opts?.method === 'POST' &&
          JSON.parse(opts.body).dryRun === true
      );
      expect(dryRunCallsWhilePending).toHaveLength(1);

      // Resolve dryRun with 2 submitted RSVPs
      resolveDryRun!({
        ok: true,
        json: () => Promise.resolve({ success: true, data: { submittedRsvpCount: 2 } }),
      });

      const alertDialog = await screen.findByRole('alertdialog', {
        name: 'Confirm Bulk Revocation',
      });
      expect(
        screen.queryByRole('dialog', { name: /Batch Sub-Event Access/i })
      ).not.toBeInTheDocument();
      expect(alertDialog).toHaveTextContent(/Rehearsal Dinner and Welcome Brunch/i);
      expect(alertDialog).toHaveTextContent(/2 events/i);
      expect(alertDialog).toHaveTextContent(/2 selected guests/i);
      expect(alertDialog).toHaveTextContent(/2 guests have submitted RSVPs for these events/i);

      expect(await axe(container)).toHaveNoViolations();

      // Cancel via Escape -> aborts without destructive POST and restores focus to trigger
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(triggerBtn).toHaveFocus();

      const destructiveCallsAfterCancel = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) =>
          url === '/api/admin/sub-events/access/batch' &&
          opts?.method === 'POST' &&
          !JSON.parse(opts.body).dryRun
      );
      expect(destructiveCallsAfterCancel).toHaveLength(0);

      // Reopen modal -> verify action reset to 'grant' and checkboxes cleared
      fireEvent.click(triggerBtn);
      const reopenedModal = screen.getByRole('dialog', {
        name: 'Batch Sub-Event Access (2 Guests Selected)',
      });
      expect(within(reopenedModal).getByLabelText('Batch sub-event action')).toHaveValue('grant');
      expect(
        within(reopenedModal).getByRole('checkbox', { name: /Rehearsal Dinner/i })
      ).not.toBeChecked();

      // Select revoke + event, then cancel modal -> verify reset on cancel
      fireEvent.change(within(reopenedModal).getByLabelText('Batch sub-event action'), {
        target: { value: 'revoke' },
      });
      fireEvent.click(within(reopenedModal).getByRole('checkbox', { name: /Rehearsal Dinner/i }));
      fireEvent.click(within(reopenedModal).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Batch Sub-Event Access/i })).not.toBeInTheDocument();
      });

      // Reopen and verify reset again, then trigger failed dryRun preview -> fallback notice
      fireEvent.click(triggerBtn);
      const thirdModal = screen.getByRole('dialog', {
        name: 'Batch Sub-Event Access (2 Guests Selected)',
      });
      expect(within(thirdModal).getByLabelText('Batch sub-event action')).toHaveValue('grant');
      expect(
        within(thirdModal).getByRole('checkbox', { name: /Rehearsal Dinner/i })
      ).not.toBeChecked();

      previewShouldFail = true;
      fireEvent.change(within(thirdModal).getByLabelText('Batch sub-event action'), {
        target: { value: 'revoke' },
      });
      fireEvent.click(within(thirdModal).getByRole('checkbox', { name: /Rehearsal Dinner/i }));
      fireEvent.click(within(thirdModal).getByRole('button', { name: 'Apply Batch Access' }));

      const fallbackAlertDialog = await screen.findByRole('alertdialog', {
        name: 'Confirm Bulk Revocation',
      });
      expect(fallbackAlertDialog).toHaveTextContent(
        /Submitted RSVP count across selected guests is currently unavailable/i
      );

      // Confirm revoke -> locks both buttons, blocks Escape, executes mutation, invalidates RSVP summary
      const confirmBtn = within(fallbackAlertDialog).getByRole('button', {
        name: 'Confirm Revoke',
      });
      const cancelBtn = within(fallbackAlertDialog).getByRole('button', { name: 'Cancel' });
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(cancelBtn).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Revoking...' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Revoking...' })).toHaveAttribute(
          'aria-busy',
          'true'
        );
      });

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' })).toBeInTheDocument();

      resolveConfirm!({
        ok: true,
        json: () => Promise.resolve({ success: true, data: { count: 2 } }),
      });

      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });

      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-rsvp-summary'] });

      // Single-guest checkbox toggle submits directly without alertdialog and invalidates RSVP summary
      invalidateSpy.mockClear();
      const singleToggleCheckbox = screen.getByRole('checkbox', {
        name: 'Toggle access for Rehearsal Dinner on Alice Smith',
      });
      fireEvent.click(singleToggleCheckbox);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

      await waitFor(() => {
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-rsvp-summary'] });
      });

      // Grant submits directly without alertdialog and invalidates RSVP summary
      invalidateSpy.mockClear();
      fireEvent.click(triggerBtn);
      const grantModal = screen.getByRole('dialog', {
        name: 'Batch Sub-Event Access (2 Guests Selected)',
      });
      fireEvent.click(within(grantModal).getByRole('checkbox', { name: /Welcome Brunch/i }));
      fireEvent.click(within(grantModal).getByRole('button', { name: 'Apply Batch Access' }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Batch Sub-Event Access/i })).not.toBeInTheDocument();
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-rsvp-summary'] });
      });
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });

    it('Confirm Batch Deletion modal uses alertdialog role, traps focus, passes jest-axe, and dismisses via Escape or backdrop without deleting', async () => {
      const { container } = renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      const triggerBtn = screen.getByRole('button', { name: 'Delete Selected' });
      triggerBtn.focus();
      fireEvent.click(triggerBtn);

      const alertDialog = screen.getByRole('alertdialog', { name: 'Confirm Batch Deletion' });
      expect(alertDialog).toHaveAttribute('aria-modal', 'true');
      expect(alertDialog).toHaveAttribute('aria-describedby', 'batch-delete-modal-desc');

      const cancelBtn = within(alertDialog).getByRole('button', { name: 'Cancel' });
      const deleteBtn = within(alertDialog).getByRole('button', { name: 'Delete 1 Code(s)' });
      expect(cancelBtn).toHaveFocus();

      deleteBtn.focus();
      fireEvent.keyDown(deleteBtn, { key: 'Tab' });
      expect(cancelBtn).toHaveFocus();
      fireEvent.keyDown(cancelBtn, { key: 'Tab', shiftKey: true });
      expect(deleteBtn).toHaveFocus();

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();

      // Backdrop click dismisses without deleting
      fireEvent.click(alertDialog.parentElement?.parentElement as HTMLElement);
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(mockRemoveBatch).not.toHaveBeenCalled();

      // Re-open and dismiss via Escape restoring focus
      triggerBtn.focus();
      fireEvent.click(triggerBtn);
      expect(screen.getByRole('alertdialog', { name: 'Confirm Batch Deletion' })).toBeInTheDocument();
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(triggerBtn).toHaveFocus();
      expect(mockRemoveBatch).not.toHaveBeenCalled();
    });

    it('Timeline Sub-Event modal traps focus, passes jest-axe, and restores focus to Manage Sub-Events on Escape and backdrop click', async () => {
      const { container } = renderComponent();

      const triggerBtn = screen.getByRole('button', { name: 'Manage Sub-Events' });
      triggerBtn.focus();
      fireEvent.click(triggerBtn);

      const dialog = await screen.findByRole('dialog', { name: 'Create New Sub-Event' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');

      const titleInput = within(dialog).getByLabelText('Title *');
      const submitBtn = within(dialog).getByRole('button', { name: 'Create Sub-Event' });
      expect(titleInput).toHaveFocus();

      submitBtn.focus();
      fireEvent.keyDown(submitBtn, { key: 'Tab' });
      expect(titleInput).toHaveFocus();

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();

      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Create New Sub-Event' })).not.toBeInTheDocument();
      });
      expect(triggerBtn).toHaveFocus();

      // Backdrop dismissal
      fireEvent.click(triggerBtn);
      const reopened = screen.getByRole('dialog', { name: 'Create New Sub-Event' });
      fireEvent.click(reopened.parentElement?.parentElement as HTMLElement);
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Create New Sub-Event' })).not.toBeInTheDocument();
      });
    });
  });

  describe('Accessible Filter Primitives (ToggleButtonGroup and SegmentedTabs)', () => {
    it('exposes labelled group roles, aria-pressed states, SegmentedTabs keyboard navigation, and passes jest-axe', async () => {
      const taggedCodes = [
        {
          id: 'c1',
          guestName: 'Alice Smith',
          code: 'ALICE1',
          used: true,
          partyTags: ['VIP', 'Family'],
          addressLine1: '100 Main St',
          city: 'Chicago',
          state: 'IL',
          zipCode: '60601',
          country: 'USA',
          extraFields: { attendanceStatus: 'attending' },
        },
        {
          id: 'c2',
          guestName: 'Bob Jones',
          code: 'BOB2',
          used: false,
          partyTags: ['Friends'],
          extraFields: { attendanceStatus: 'pending' },
        },
      ];

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: taggedCodes,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        fetchAll: mockFetchAll,
      });

      const { container } = renderComponent();

      // 1. Party Tags group
      const tagsGroup = screen.getByRole('group', { name: /Party Tags/i });
      const allTagsBtn = within(tagsGroup).getByRole('button', { name: 'All Tags' });
      const vipTagBtn = within(tagsGroup).getByRole('button', { name: '#VIP' });

      expect(allTagsBtn).toHaveAttribute('aria-pressed', 'true');
      expect(vipTagBtn).toHaveAttribute('aria-pressed', 'false');

      fireEvent.click(vipTagBtn);
      expect(vipTagBtn).toHaveAttribute('aria-pressed', 'true');
      expect(allTagsBtn).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
      expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();

      // Clicking active tag again toggles back to All Tags
      fireEvent.click(vipTagBtn);
      expect(allTagsBtn).toHaveAttribute('aria-pressed', 'true');
      expect(vipTagBtn).toHaveAttribute('aria-pressed', 'false');

      // 2. Address filter group
      const addressGroup = screen.getByRole('group', { name: /Address/i });
      const allAddrBtn = within(addressGroup).getByRole('button', { name: 'All Addresses' });
      const completeAddrBtn = within(addressGroup).getByRole('button', { name: /Address Complete/i });
      expect(allAddrBtn).toHaveAttribute('aria-pressed', 'true');
      expect(completeAddrBtn).toHaveAttribute('aria-pressed', 'false');

      fireEvent.click(completeAddrBtn);
      expect(completeAddrBtn).toHaveAttribute('aria-pressed', 'true');
      expect(allAddrBtn).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(allAddrBtn);

      // 3. Attendance filter group
      const attendanceGroup = screen.getByRole('group', { name: /Attendance/i });
      const allAttendBtn = within(attendanceGroup).getByRole('button', { name: /All attendance/i });
      const attendingBtn = within(attendanceGroup).getByRole('button', { name: /Attending/i });
      expect(allAttendBtn).toHaveAttribute('aria-pressed', 'true');
      expect(attendingBtn).toHaveAttribute('aria-pressed', 'false');

      // 4. Redemption SegmentedTabs + tabpanel linkage & keyboard navigation
      const allStatusTab = screen.getByRole('tab', { name: 'All (2)' });
      const redeemedStatusTab = screen.getByRole('tab', { name: 'Redeemed (1)' });
      const resultsPanel = screen.getByRole('tabpanel');

      expect(allStatusTab).toHaveAttribute('aria-controls', 'invitation-codes-results-panel');
      expect(resultsPanel).toHaveAttribute('id', 'invitation-codes-results-panel');
      expect(resultsPanel).toHaveAttribute('aria-labelledby', 'redemption-status-tab-all');

      allStatusTab.focus();
      fireEvent.keyDown(allStatusTab, { key: 'ArrowRight' });
      expect(redeemedStatusTab).toHaveFocus();
      expect(redeemedStatusTab).toHaveAttribute('aria-selected', 'true');
      expect(resultsPanel).toHaveAttribute('aria-labelledby', 'redemption-status-tab-redeemed');

      const results = await axe(container);
      expect(results).toHaveNoViolations();
    });

    it('forwards searchQuery, partyGroup, status, addressStatus, dietaryCategory, attendanceStatus, and partyTags into BroadcastModal without mapping searchQuery onto householdName', async () => {
      const originalFetch = global.fetch;
      const previewBodies: Array<Record<string, unknown>> = [];
      const fetchSpy = jest.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.includes('/api/admin/broadcast/preview')) {
          const rawBody =
            typeof init?.body === 'string'
              ? init.body
              : input instanceof Request
                ? await input.clone().text()
                : '';
          if (rawBody) {
            previewBodies.push(JSON.parse(rawBody) as Record<string, unknown>);
          }
          return new Response(
            JSON.stringify({
              subject: 'RSVP Reminder for Alice Smith',
              body: 'Hi Alice Smith, RSVP at https://wedding.example.com/guest?code=ALICE1',
              sampleGuestName: 'Alice Smith',
              destination: 'alice@example.com',
              recipientCount: 1,
              matchedCount: 1,
              missingContactCount: 0,
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });
      global.fetch = fetchSpy as typeof fetch;

      try {
        const richCodes = [
          {
            id: 'c1',
            guestName: 'Alice Smith',
            householdName: 'The Smith Household',
            partyGroup: 'Bride',
            partyTags: ['VIP'],
            code: 'ALICE1',
            email: 'alice@example.com',
            dietaryNotes: 'Vegan',
            used: false,
            extraFields: { attendanceStatus: 'pending' },
          },
          {
            id: 'c2',
            guestName: 'Bob Jones',
            householdName: 'The Jones Household',
            partyGroup: 'Groom',
            partyTags: ['Friends'],
            code: 'BOB2',
            email: 'bob@example.com',
            dietaryNotes: 'Gluten Free',
            used: true,
            addressLine1: '100 Main St',
            city: 'Chicago',
            state: 'IL',
            zipCode: '60601',
            country: 'USA',
            extraFields: { attendanceStatus: 'attending' },
          },
        ];

        (useAdminInvitationCodes as jest.Mock).mockReturnValue({
          data: richCodes,
          isLoading: false,
          error: null,
          create: mockCreate,
          update: mockUpdate,
          remove: mockRemove,
          removeBatch: mockRemoveBatch,
          updateBatch: mockUpdateBatch,
          fetchAll: mockFetchAll,
        });

        renderComponent();

        // Activate all 7 dashboard filters
        fireEvent.change(screen.getByRole('textbox', { name: 'Search invitation codes' }), {
          target: { value: 'alice@example.com' },
        });
        fireEvent.change(screen.getByRole('combobox', { name: 'Filter by party side or group' }), {
          target: { value: 'Bride' },
        });
        fireEvent.change(screen.getByRole('combobox', { name: 'Filter by dietary category' }), {
          target: { value: 'vegan' },
        });

        const tagsGroup = screen.getByRole('group', { name: /Party Tags/i });
        fireEvent.click(within(tagsGroup).getByRole('button', { name: '#VIP' }));

        fireEvent.click(screen.getByRole('tab', { name: /Unused/i }));

        const addressGroup = screen.getByRole('group', { name: /Address/i });
        fireEvent.click(within(addressGroup).getByRole('button', { name: /Address Missing/i }));

        const attendanceGroup = screen.getByRole('group', { name: /Attendance/i });
        fireEvent.click(within(attendanceGroup).getByRole('button', { name: /Pending/i }));

        // Open BroadcastModal
        fireEvent.click(screen.getByRole('button', { name: 'Send Broadcast' }));

        const dialog = await screen.findByRole('dialog', { name: 'Compose Multi-Channel Broadcast' });
        expect(dialog).toBeInTheDocument();

        // Target Audience summary reflects all 7 forwarded filters and does NOT map searchQuery onto Household
        const banner = within(dialog).getByTestId('broadcast-audience-banner');
        expect(banner).toHaveTextContent('Search: "alice@example.com"');
        expect(banner).toHaveTextContent('Group: Bride');
        expect(banner).toHaveTextContent('Tags: [VIP]');
        expect(banner).toHaveTextContent('Redemption: unused');
        expect(banner).toHaveTextContent('Status: pending');
        expect(banner).toHaveTextContent('Address: missing');
        expect(banner).toHaveTextContent('Dietary: vegan');
        expect(within(dialog).queryByText(/Household:/i)).not.toBeInTheDocument();
        expect(within(dialog).getByTestId('broadcast-recipient-count')).toHaveTextContent(
          '1 matching recipient'
        );

        // Apply starter template with {{rsvpUrl}} to trigger preview/baseUrl check and verify API payload
        fireEvent.click(within(dialog).getByRole('button', { name: 'RSVP Reminder' }));

        await waitFor(() => {
          expect(previewBodies.length).toBeGreaterThan(0);
        });

        const latestPreviewBody = previewBodies[previewBodies.length - 1] as {
          targetFilters?: Record<string, unknown>;
        };
        expect(latestPreviewBody.targetFilters).toEqual({
          searchQuery: 'alice@example.com',
          partyGroup: 'Bride',
          status: 'unused',
          addressStatus: 'missing',
          dietaryCategory: 'vegan',
          attendanceStatus: 'pending',
          partyTags: ['VIP'],
        });
        expect(latestPreviewBody.targetFilters?.householdName).toBeUndefined();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('saves phone in extraFields on manual code creation, passes all 7 active filters to BroadcastModal, and links to Broadcast Delivery Logs', async () => {
      mockCreate.mockResolvedValueOnce({ id: 'new-sms-guest' });
      const richCodes = [
        {
          id: 'g-match',
          guestName: 'Hannah Abbott',
          code: 'HANNAH1',
          email: 'hannah@example.com',
          used: false,
          addressLine1: '',
          city: '',
          state: '',
          zipCode: '',
          dietaryNotes: 'Gluten-free',
          partyGroup: 'Bride',
          partyTags: ['VIP'],
          extraFields: { attendanceStatus: 'pending' },
        },
        {
          id: 'g-other',
          guestName: 'Ian Other',
          code: 'IAN1',
          email: 'ian@example.com',
          used: true,
          addressLine1: '1 Main St',
          city: 'Boston',
          state: 'MA',
          zipCode: '02108',
          dietaryNotes: 'Vegan',
          partyGroup: 'Groom',
          partyTags: ['Friends'],
          extraFields: { attendanceStatus: 'attending', phone: '+15558889999' },
        },
      ];

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: richCodes,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        fetchAll: mockFetchAll,
      });

      renderComponent();

      // Verify direct Broadcast Delivery Logs link
      const logsLink = screen.getByRole('link', { name: /Broadcast Delivery Logs/i });
      expect(logsLink).toHaveAttribute('href', '/admin/dashboard/history?tab=broadcasts');

      // Manual create form validates and saves phone inside extraFields.phone
      fireEvent.click(screen.getByRole('button', { name: 'Generate New Code' }));
      fireEvent.change(await screen.findByPlaceholderText('e.g. John Doe'), {
        target: { value: 'Manual SMS Guest' },
      });
      fireEvent.change(screen.getByPlaceholderText('e.g. +15551234567'), {
        target: { value: 'bad-phone' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
      expect(mockCreate).not.toHaveBeenCalled();

      fireEvent.change(screen.getByPlaceholderText('e.g. +15551234567'), {
        target: { value: '+1 (555) 777-8888' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Generate' }));

      await waitFor(() => {
        expect(mockCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            guestName: 'Manual SMS Guest',
            extraFields: { phone: '+15557778888' },
          })
        );
      });

      // Set all 7 active guest list filters
      fireEvent.change(screen.getByLabelText('Search invitation codes'), {
        target: { value: 'Hannah' },
      });
      fireEvent.change(screen.getByLabelText('Filter by party side or group'), {
        target: { value: 'Bride' },
      });
      fireEvent.change(screen.getByLabelText('Filter by dietary category'), {
        target: { value: 'gluten-free' },
      });
      fireEvent.click(
        within(screen.getByRole('group', { name: /Party Tags/i })).getByRole('button', {
          name: '#VIP',
        })
      );
      fireEvent.click(screen.getByRole('tab', { name: /Unused/i }));
      fireEvent.click(
        within(screen.getByRole('group', { name: /Address/i })).getByRole('button', {
          name: /Address Missing/i,
        })
      );
      fireEvent.click(
        within(screen.getByRole('group', { name: /Attendance/i })).getByRole('button', {
          name: /Pending/i,
        })
      );

      // Open Send Broadcast modal and verify all 7 filters + live audience counts
      fireEvent.click(screen.getByRole('button', { name: 'Send Broadcast' }));

      const modal = await screen.findByRole('dialog', { name: 'Compose Multi-Channel Broadcast' });
      const banner = within(modal).getByTestId('broadcast-audience-banner');
      expect(banner).toHaveTextContent('Search: "Hannah"');
      expect(banner).toHaveTextContent('Redemption: unused');
      expect(banner).toHaveTextContent('Address: missing');
      expect(banner).toHaveTextContent('Status: pending');
      expect(banner).toHaveTextContent('Dietary: gluten-free');
      expect(banner).toHaveTextContent('Group: Bride');
      expect(banner).toHaveTextContent('Tags: [VIP]');
      expect(within(modal).getByTestId('broadcast-audience-counts')).toHaveTextContent(
        '1 matched guest'
      );
      expect(within(modal).getByTestId('broadcast-audience-counts')).toHaveTextContent(
        '0 missing email'
      );
    });

    it('exposes Merge Duplicates when >= 2 guests are selected, previews combined fields dynamically, submits mergeDuplicates, and passes jest-axe', async () => {
      mockMergeDuplicates.mockResolvedValueOnce({
        success: true,
        mergedCount: 1,
        record: mockCodes[1],
        transferredCounts: {
          contributors: 1,
          subEventAccesses: 1,
          subEventRsvps: 1,
          broadcastRecipients: 0,
          seatTransferred: false,
        },
      });

      const { container } = renderComponent();

      // Selecting 1 guest does not show Merge Duplicates
      const aliceCheckbox = screen.getByRole('checkbox', {
        name: 'Select invitation code for Alice Smith',
      });
      fireEvent.click(aliceCheckbox);
      expect(screen.queryByRole('button', { name: 'Merge Duplicates' })).not.toBeInTheDocument();

      // Selecting a 2nd guest exposes Merge Duplicates in the batch toolbar
      const bobCheckbox = screen.getByRole('checkbox', {
        name: 'Select invitation code for Bob Jones',
      });
      fireEvent.click(bobCheckbox);

      const mergeToolbarBtn = screen.getByRole('button', { name: 'Merge Duplicates' });
      expect(mergeToolbarBtn).toBeInTheDocument();

      fireEvent.click(mergeToolbarBtn);

      const dialog = screen.getByRole('dialog', {
        name: /Merge Duplicate Guests \(2 Selected\)/i,
      });
      expect(dialog).toBeInTheDocument();

      const previewCard = within(dialog).getByTestId('merge-preview-card');
      expect(previewCard).toHaveTextContent('ALICE123');
      expect(previewCard).toHaveTextContent('Alice Smith');
      expect(previewCard).toHaveTextContent('Gluten Free, Dairy Free; Vegan');

      // Switch primary guest radio button to Bob Jones
      const radios = within(dialog).getAllByRole('radio');
      expect(radios).toHaveLength(2);
      fireEvent.click(radios[1]);

      expect(previewCard).toHaveTextContent('BOB456');
      expect(previewCard).toHaveTextContent('Bob Jones');
      expect(previewCard).toHaveTextContent('Vegan; Gluten Free, Dairy Free');

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();

      fireEvent.click(within(dialog).getByRole('button', { name: 'Merge 2 Guests' }));

      await waitFor(() => {
        expect(mockMergeDuplicates).toHaveBeenCalledWith(
          'code-2',
          ['code-1'],
          expect.objectContaining({
            memberResolutions: expect.arrayContaining([
              expect.objectContaining({
                action: 'keep',
                role: 'PARTNER',
              }),
            ]),
          })
        );
      });
    });

    it('supports drop controls, three-way pairing onto kept secondaries, per-event conflict selectors, source selectors, placeholder promotion preview, dirty Escape guard, and passes jest-axe', async () => {
      const mockPreviewMerge = jest.fn().mockResolvedValue({
        success: true,
        dryRun: true,
        primaryId: 'inv-davis',
        secondaryIds: ['inv-rivera', 'inv-rivera-dup'],
        resolvedTableId: null,
        resolvedTableName: null,
        resolvedTableCapacity: null,
        availableTables: [],
        members: [
          {
            id: 'pm-jessica',
            invitationCodeId: 'inv-davis',
            invitationCode: 'DAVIS2026',
            isFromPrimary: true,
            fullName: 'Jessica Davis',
            firstName: 'Jessica',
            lastName: 'Davis',
            role: 'PRIMARY',
            suggestedAction: 'keep',
            suggestedTargetMemberId: null,
            suggestedRole: 'PRIMARY',
            email: 'jessica.davis@example.com',
            phone: null,
            dietaryNotes: null,
            sourceTableId: null,
            sourceTableName: null,
            sourceSeatNumber: null,
            resolvedSeatNumber: null,
            seatRemapped: false,
            crossTableCleared: false,
            rsvps: [],
          },
          {
            id: 'pm-open-slot',
            invitationCodeId: 'inv-davis',
            invitationCode: 'DAVIS2026',
            isFromPrimary: true,
            fullName: 'Open Plus-One Slot',
            firstName: null,
            lastName: null,
            role: 'PLUS_ONE',
            suggestedAction: 'keep',
            suggestedTargetMemberId: null,
            suggestedRole: 'PLUS_ONE',
            email: null,
            phone: null,
            dietaryNotes: null,
            sourceTableId: null,
            sourceTableName: null,
            sourceSeatNumber: null,
            resolvedSeatNumber: null,
            seatRemapped: false,
            crossTableCleared: false,
            rsvps: [
              {
                subEventId: 'se-ceremony',
                subEventTitle: 'Wedding Ceremony',
                status: 'declined',
                mealOptionId: null,
                mealLabel: null,
                dietaryNotes: null,
                sourceMemberId: 'pm-open-slot',
              },
              {
                subEventId: 'se-reception',
                subEventTitle: 'Evening Reception',
                status: 'attending',
                mealOptionId: 'meal-salmon',
                mealLabel: 'Roasted Salmon',
                dietaryNotes: null,
                sourceMemberId: 'pm-open-slot',
              },
            ],
          },
          {
            id: 'sm-alex',
            invitationCodeId: 'inv-rivera',
            invitationCode: 'RIVERA2026',
            isFromPrimary: false,
            fullName: 'Alex Rivera',
            firstName: 'Alex',
            lastName: 'Rivera',
            role: 'PRIMARY',
            suggestedAction: 'pair',
            suggestedTargetMemberId: 'pm-open-slot',
            suggestedRole: 'PARTNER',
            email: 'alex.rivera@example.com',
            phone: null,
            dietaryNotes: null,
            sourceTableId: null,
            sourceTableName: null,
            sourceSeatNumber: null,
            resolvedSeatNumber: null,
            seatRemapped: false,
            crossTableCleared: false,
            rsvps: [
              {
                subEventId: 'se-ceremony',
                subEventTitle: 'Wedding Ceremony',
                status: 'attending',
                mealOptionId: 'meal-chicken',
                mealLabel: 'Herb Chicken',
                dietaryNotes: null,
                sourceMemberId: 'sm-alex',
              },
              {
                subEventId: 'se-reception',
                subEventTitle: 'Evening Reception',
                status: 'attending',
                mealOptionId: 'meal-risotto',
                mealLabel: 'Wild Risotto',
                dietaryNotes: null,
                sourceMemberId: 'sm-alex',
              },
            ],
          },
          {
            id: 'sm-sam',
            invitationCodeId: 'inv-rivera',
            invitationCode: 'RIVERA2026',
            isFromPrimary: false,
            fullName: 'Sam Rivera',
            firstName: 'Sam',
            lastName: 'Rivera',
            role: 'CHILD',
            suggestedAction: 'keep',
            suggestedTargetMemberId: null,
            suggestedRole: 'CHILD',
            email: null,
            phone: null,
            dietaryNotes: null,
            sourceTableId: null,
            sourceTableName: null,
            sourceSeatNumber: null,
            resolvedSeatNumber: null,
            seatRemapped: false,
            crossTableCleared: false,
            rsvps: [],
          },
          {
            id: 'sm-sam-dup',
            invitationCodeId: 'inv-rivera-dup',
            invitationCode: 'RIVERA-DUP',
            isFromPrimary: false,
            fullName: 'Sam Rivera',
            firstName: 'Sam',
            lastName: 'Rivera',
            role: 'PRIMARY',
            suggestedAction: 'pair',
            suggestedTargetMemberId: 'sm-sam',
            suggestedRole: 'CHILD',
            email: null,
            phone: null,
            dietaryNotes: null,
            sourceTableId: null,
            sourceTableName: null,
            sourceSeatNumber: null,
            resolvedSeatNumber: null,
            seatRemapped: false,
            crossTableCleared: false,
            rsvps: [],
          },
        ],
        rsvpConflicts: [
          {
            subEventId: 'se-ceremony',
            subEventTitle: 'Wedding Ceremony',
            primaryMemberId: 'pm-open-slot',
            primaryMemberName: 'Open Plus-One Slot',
            secondaryMemberId: 'sm-alex',
            secondaryMemberName: 'Alex Rivera',
            primaryStatus: 'declined',
            secondaryStatus: 'attending',
            primaryMealLabel: null,
            secondaryMealLabel: 'Herb Chicken',
            defaultWinnerMemberId: 'sm-alex',
          },
          {
            subEventId: 'se-reception',
            subEventTitle: 'Evening Reception',
            primaryMemberId: 'pm-open-slot',
            primaryMemberName: 'Open Plus-One Slot',
            secondaryMemberId: 'sm-alex',
            secondaryMemberName: 'Alex Rivera',
            primaryStatus: 'attending',
            secondaryStatus: 'attending',
            primaryMealLabel: 'Roasted Salmon',
            secondaryMealLabel: 'Wild Risotto',
            defaultWinnerMemberId: 'pm-open-slot',
          },
        ],
      });

      mockMergeDuplicates.mockResolvedValueOnce({
        success: true,
        mergedCount: 2,
        record: { id: 'inv-davis', guestName: 'Jessica Davis', code: 'DAVIS2026', used: true },
      });

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: [
          {
            id: 'inv-davis',
            guestName: 'Jessica Davis',
            code: 'DAVIS2026',
            email: 'jessica.davis@example.com',
            householdName: 'Davis Household',
            addressLine1: '123 Oak St',
            city: 'Toronto',
            state: 'ON',
            zipCode: 'M5V 1A1',
            plusOneAllocations: 1,
            used: true,
          },
          {
            id: 'inv-rivera',
            guestName: 'Alex Rivera',
            code: 'RIVERA2026',
            email: 'alex.rivera@example.com',
            householdName: 'Rivera Household',
            addressLine1: '456 Maple Ave',
            addressLine2: 'Apt 4B',
            city: 'Toronto',
            state: 'ON',
            zipCode: 'M5V 2T6',
            country: 'Canada',
            plusOneAllocations: 1,
            used: true,
          },
          {
            id: 'inv-rivera-dup',
            guestName: 'Sam Rivera',
            code: 'RIVERA-DUP',
            email: null,
            householdName: 'Rivera Household',
            used: false,
          },
        ],
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        previewMergeDuplicates: mockPreviewMerge,
        fetchAll: mockFetchAll,
      });

      const { container } = renderComponent();

      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select invitation code for Jessica Davis' })
      );
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select invitation code for Alex Rivera' })
      );
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select invitation code for Sam Rivera' })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Merge Duplicates' }));

      const dialog = await screen.findByRole('dialog', {
        name: /Merge Duplicate Guests \(3 Selected\)/i,
      });
      const matrix = await within(dialog).findByTestId('merge-member-resolution-matrix');

      // 1. Primary host has static badge; non-primary Open Plus-One Slot has Select with drop option
      expect(within(matrix).getByText('Retained Primary Host')).toBeInTheDocument();
      const openSlotSelect = (await within(matrix).findByLabelText(
        /Action for Open Plus-One Slot on primary roster/i
      )) as HTMLSelectElement;
      expect(
        Array.from(openSlotSelect.options).some((opt) => opt.value === 'drop')
      ).toBe(true);

      // 2. Three-way pairing: Sam Rivera (RIVERA-DUP) pairs onto kept earlier secondary Sam Rivera (RIVERA2026)
      const samDupSelect = (await within(matrix).findByLabelText(
        /Resolution for Sam Rivera \(RIVERA-DUP\)/i
      )) as HTMLSelectElement;
      expect(samDupSelect.value).toBe('pair:sm-sam');
      expect(
        Array.from(samDupSelect.options).some((opt) => opt.value === 'pair:sm-sam')
      ).toBe(true);
      expect(
        Array.from(samDupSelect.options).some((opt) => opt.value === 'drop')
      ).toBe(true);

      // 3. Per-event conflict selects initialized to defaultWinnerMemberId (Ceremony -> sm-alex, Reception -> pm-open-slot)
      const ceremonySelect = (await within(matrix).findByLabelText(
        /Wedding Ceremony winning RSVP for Alex Rivera/i
      )) as HTMLSelectElement;
      const receptionSelect = (await within(matrix).findByLabelText(
        /Evening Reception winning RSVP for Alex Rivera/i
      )) as HTMLSelectElement;
      expect(ceremonySelect.value).toBe('sm-alex');
      expect(receptionSelect.value).toBe('pm-open-slot');

      // 4. Placeholder promotion preview displays Alex Rivera (PARTNER) in combined preview card
      const previewCard = within(dialog).getByTestId('merge-preview-card');
      expect(previewCard).toHaveTextContent('Alex Rivera (PARTNER)');

      // 5. Atomic address & contact source selectors update preview cleanly
      const addressSelect = within(dialog).getByLabelText(/Mailing Address Block/i);
      fireEvent.change(addressSelect, { target: { value: 'inv-rivera' } });
      expect(previewCard).toHaveTextContent('456 Maple Ave, Apt 4B, Toronto, ON, M5V 2T6, Canada');

      // 6. WCAG 2.2 SC 4.1.2 / G108: jest-axe passes with zero violations
      expect(await axe(container)).toHaveNoViolations();

      // 7. WCAG 2.2 SC 3.3.4 / G168: pressing Escape after editing triggers discard confirmation alertdialog
      fireEvent.keyDown(document, { key: 'Escape' });
      const discardAlert = await screen.findByRole('alertdialog');
      expect(discardAlert).toHaveTextContent(/unsaved changes/i);
      // Dismiss discard confirmation and keep merge dialog open
      fireEvent.click(within(discardAlert).getByRole('button', { name: /Cancel/i }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(
        screen.getByRole('dialog', { name: /Merge Duplicate Guests \(3 Selected\)/i })
      ).toBeInTheDocument();

      // 8. Submit sends exact per-event rsvpWinners (never '*') and addressSourceId
      fireEvent.click(within(dialog).getByRole('button', { name: 'Merge 3 Guests' }));
      await waitFor(() => {
        expect(mockMergeDuplicates).toHaveBeenCalledWith(
          'inv-davis',
          ['inv-rivera', 'inv-rivera-dup'],
          expect.objectContaining({
            addressSourceId: 'inv-rivera',
            memberResolutions: expect.arrayContaining([
              expect.objectContaining({
                sourceMemberId: 'sm-alex',
                action: 'pair',
                targetMemberId: 'pm-open-slot',
                rsvpWinners: {
                  'se-ceremony': 'sm-alex',
                  'se-reception': 'pm-open-slot',
                },
              }),
              expect.objectContaining({
                sourceMemberId: 'sm-sam-dup',
                action: 'pair',
                targetMemberId: 'sm-sam',
              }),
            ]),
          })
        );
      });
    });

    it('renders interactive Merge Resolution Matrix with dry-run preview, role promotion, and table conflict selector', async () => {
      const mockPreviewMerge = jest.fn().mockResolvedValue({
        primaryId: 'm-1',
        secondaryIds: ['m-2'],
        resolvedTableId: 'tbl-1',
        resolvedTableName: 'Head Table',
        availableTables: [
          { id: 'tbl-1', name: 'Head Table', capacity: 8 },
          { id: 'tbl-2', name: 'Garden Table', capacity: 8 },
        ],
        members: [
          {
            id: 'pm-1',
            invitationCodeId: 'm-1',
            invitationCode: 'MARCUS01',
            isFromPrimary: true,
            fullName: 'Marcus Vance',
            firstName: 'Marcus',
            lastName: 'Vance',
            role: 'PRIMARY',
            email: 'marcus@example.com',
            phone: null,
            dietaryNotes: null,
            sourceTableId: 'tbl-1',
            sourceTableName: 'Head Table',
            sourceSeatNumber: 1,
            rsvps: [
              {
                subEventId: 'se-1',
                subEventTitle: 'Reception',
                status: 'attending',
                mealOptionId: 'salmon',
                mealLabel: 'Herb Salmon',
                dietaryNotes: null,
              },
            ],
            suggestedAction: 'keep',
            suggestedRole: 'PRIMARY',
            resolvedSeatNumber: 1,
            seatRemapped: false,
            crossTableCleared: false,
          },
          {
            id: 'sm-1',
            invitationCodeId: 'm-2',
            invitationCode: 'ELENA02',
            isFromPrimary: false,
            fullName: 'Elena Vance',
            firstName: 'Elena',
            lastName: 'Vance',
            role: 'PRIMARY',
            email: 'elena@example.com',
            phone: null,
            dietaryNotes: 'Vegetarian',
            sourceTableId: 'tbl-2',
            sourceTableName: 'Garden Table',
            sourceSeatNumber: 2,
            rsvps: [
              {
                subEventId: 'se-1',
                subEventTitle: 'Reception',
                status: 'attending',
                mealOptionId: 'risotto',
                mealLabel: 'Wild Mushroom Risotto',
                dietaryNotes: 'Vegetarian',
              },
            ],
            suggestedAction: 'keep',
            suggestedRole: 'PARTNER',
            resolvedSeatNumber: null,
            seatRemapped: false,
            crossTableCleared: true,
          },
        ],
        rsvpConflicts: [],
      });

      mockMergeDuplicates.mockResolvedValueOnce({
        success: true,
        mergedCount: 1,
        record: { id: 'm-1', guestName: 'Marcus Vance', code: 'MARCUS01', used: true },
      });

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: [
          {
            id: 'm-1',
            guestName: 'Marcus Vance',
            code: 'MARCUS01',
            tableId: 'tbl-1',
            seatNumber: 1,
            used: true,
          },
          {
            id: 'm-2',
            guestName: 'Elena Vance',
            code: 'ELENA02',
            tableId: 'tbl-2',
            seatNumber: 2,
            used: true,
          },
        ],
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        previewMergeDuplicates: mockPreviewMerge,
        fetchAll: mockFetchAll,
      });

      const { container } = renderComponent();

      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select invitation code for Marcus Vance' })
      );
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select invitation code for Elena Vance' })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Merge Duplicates' }));

      const dialog = await screen.findByRole('dialog', {
        name: /Merge Duplicate Guests \(2 Selected\)/i,
      });
      const matrix = await within(dialog).findByTestId('merge-member-resolution-matrix');
      expect(matrix).toHaveTextContent('Elena Vance');
      expect(
        await within(matrix).findByText('Reception: attending (Wild Mushroom Risotto)')
      ).toBeInTheDocument();

      // Table conflict selector appears when records sit at different tables
      const tableSelect = within(dialog).getByLabelText(/Target Seating Table/i);
      fireEvent.change(tableSelect, { target: { value: 'tbl-2' } });

      // Change resolution role for secondary member
      const resolutionSelect = within(matrix).getByLabelText(/Resolution for Elena Vance/i);
      fireEvent.change(resolutionSelect, { target: { value: 'keep:PARTNER' } });

      expect(await axe(container)).toHaveNoViolations();

      fireEvent.click(within(dialog).getByRole('button', { name: 'Merge 2 Guests' }));

      await waitFor(() => {
        expect(mockMergeDuplicates).toHaveBeenCalledWith('m-1', ['m-2'], {
          memberResolutions: [{ sourceMemberId: 'sm-1', action: 'keep', role: 'PARTNER' }],
          targetTableId: 'tbl-2',
        });
      });
    });

    it('paginates 250 imported invitations across 5 pages, searches across all 250 guests, and applies batch attendance overrides', async () => {
      const mockBatchAttendance = jest.fn().mockResolvedValue({
        success: true,
        data: { updatedCount: 250, status: 'attending' },
      });

      const imported250 = Array.from({ length: 250 }, (_, idx) => {
        const num = String(idx + 1).padStart(3, '0');
        return {
          id: `inv-${num}`,
          guestName: idx === 249 ? 'Zahara Zenith' : `Imported Guest ${num}`,
          code: `IMP${num}`,
          email: `guest${num}@example.com`,
          used: false,
        };
      });

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: imported250,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        batchUpdateAttendance: mockBatchAttendance,
        mergeDuplicates: mockMergeDuplicates,
        fetchAll: mockFetchAll,
      });

      const { container } = renderComponent();

      // Page 1 shows first 50 of 250
      expect(screen.getByTestId('invitation-pagination-range')).toHaveTextContent(
        'Showing 1–50 of 250'
      );
      expect(screen.getByTestId('invitation-pagination-page-indicator')).toHaveTextContent(
        'Page 1 of 5'
      );
      expect(screen.getByText('Imported Guest 001')).toBeInTheDocument();
      expect(screen.queryByText('Zahara Zenith')).not.toBeInTheDocument();

      // Navigate to last page -> Zahara Zenith (#250) visible
      fireEvent.click(screen.getByRole('button', { name: 'Last page' }));
      expect(screen.getByTestId('invitation-pagination-range')).toHaveTextContent(
        'Showing 201–250 of 250'
      );
      expect(screen.getByText('Zahara Zenith')).toBeInTheDocument();

      // Search finds guest #250 from any page and resets to Page 1 of 1
      fireEvent.change(screen.getByLabelText('Search invitation codes'), {
        target: { value: 'Zahara' },
      });
      expect(screen.getByTestId('invitation-pagination-range')).toHaveTextContent(
        'Showing 1–1 of 1'
      );
      expect(screen.getByText('Zahara Zenith')).toBeInTheDocument();

      // Clear search and select all 250 filtered guests across pages for batch attendance
      fireEvent.change(screen.getByLabelText('Search invitation codes'), {
        target: { value: '' },
      });
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select all filtered invitation codes' })
      );
      expect(screen.getByText('250 Selected')).toBeInTheDocument();

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();

      fireEvent.click(screen.getByRole('button', { name: 'Mark Attending' }));

      await waitFor(() => {
        expect(mockBatchAttendance).toHaveBeenCalledWith(
          imported250.map((g) => g.id),
          'attending'
        );
        expect(screen.getByText('Marked 250 guest(s) as attending.')).toBeInTheDocument();
      });
    }, 20000);

    it('displays headcounts alongside household counts, skips declined rows in catering, counts kids tags & meal totals, and enriches guest cards', async () => {
      const enrichedCodes = [
        {
          id: 'g-attending-1',
          guestName: 'Elena Gilbert',
          code: 'ELENA01',
          used: true,
          dietaryNotes: 'Gluten-Free',
          extraFields: {
            attendanceStatus: 'attending',
            attendingPlusOneCount: 2,
            plusOneNames: ['Damon Salvatore', 'Bonnie Bennett'],
            dietaryTags: ['gluten-free', 'kids'],
            mealSummary: 'Reception - Elena Gilbert: Herb Salmon (gluten-free); Damon Salvatore: Filet Mignon; Bonnie Bennett: Kids Pasta (kids)',
            customAnswersSummary: 'Reception - Need shuttle?: Yes',
            eventRsvps: [
              {
                subEventId: 'se-rec',
                subEventTitle: 'Reception',
                status: 'attending',
                plusOneCount: 2,
              },
            ],
          },
        },
        {
          id: 'g-declined-1',
          guestName: 'Stefan Declined',
          code: 'STEFAN02',
          used: true,
          dietaryNotes: 'Vegan, Peanut Allergy',
          extraFields: {
            attendanceStatus: 'declined',
            dietaryTags: ['vegan', 'nut-free'],
          },
        },
      ];

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: enrichedCodes,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        fetchAll: mockFetchAll,
      });

      global.fetch = jest.fn().mockImplementation((url: string) => {
        if (url === '/api/admin/sub-events/rsvp-summary') {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  global: {
                    totalInvitations: 2,
                    attendingHouseholds: 1,
                    declinedHouseholds: 1,
                    pendingHouseholds: 0,
                    attendingHeadcount: 3,
                    attendingPlusOnes: 2,
                    declinedHeadcount: 1,
                    pendingHeadcount: 0,
                    dietary: {
                      totalWithRestrictions: 1,
                      glutenFree: 1,
                      vegetarian: 0,
                      vegan: 0,
                      dairyFree: 0,
                      nutFree: 0,
                      halal: 0,
                      kosher: 0,
                      kids: 1,
                      other: 0,
                    },
                    mealTotals: [
                      {
                        optionId: 'meal-salmon',
                        label: 'Herb Salmon',
                        count: 1,
                        subEventId: 'se-rec',
                        subEventTitle: 'Reception',
                        dietaryTags: ['gluten-free'],
                      },
                      {
                        optionId: 'meal-steak',
                        label: 'Filet Mignon',
                        count: 1,
                        subEventId: 'se-rec',
                        subEventTitle: 'Reception',
                        dietaryTags: [],
                      },
                      {
                        optionId: 'meal-kids',
                        label: 'Kids Pasta',
                        count: 1,
                        subEventId: 'se-rec',
                        subEventTitle: 'Reception',
                        dietaryTags: ['kids'],
                      },
                    ],
                    questionBreakdowns: [
                      {
                        subEventId: 'se-rec',
                        subEventTitle: 'Reception',
                        questionId: 'q-shuttle',
                        prompt: 'Need shuttle?',
                        type: 'choice',
                        totalResponses: 1,
                        optionCounts: [
                          { option: 'Yes', count: 1 },
                          { option: 'No', count: 0 },
                        ],
                        textResponses: [],
                      },
                    ],
                  },
                  subEvents: [],
                },
              }),
          });
        }
        return Promise.resolve({ ok: false });
      }) as any;

      const { container } = renderComponent();

      // Headcount alongside household count
      await waitFor(() => {
        expect(screen.getByTestId('rsvp-headcount-summary')).toHaveTextContent(
          'Attending: 3 Guests (1 Household, +2 Plus-Ones)'
        );
      });

      // Declined Stefan's Vegan & Nut allergy notes skipped -> only 1 Guest with Dietary Notes, Kids = 1
      const cateringWidget = screen.getByTestId('catering-summary-widget');
      const mealTotalsEl = await within(cateringWidget).findByTestId('catering-meal-totals');
      expect(mealTotalsEl).toHaveTextContent('Herb Salmon:');
      expect(within(cateringWidget).getByText('1 Guest with Dietary Notes')).toBeInTheDocument();
      expect(within(cateringWidget).getByTestId('catering-kids-tile')).toHaveTextContent('1');
      expect(within(cateringWidget).getByTestId('catering-question-totals')).toHaveTextContent(
        'Reception: Need shuttle?'
      );

      // Enriched guest card details
      expect(screen.getByTestId('attending-plus-one-badge')).toHaveTextContent(
        '+2 Plus-Ones Attending'
      );
      expect(screen.getByTestId('plus-one-names')).toHaveTextContent(
        'Plus-One: Damon Salvatore, Bonnie Bennett'
      );
      expect(screen.getByTestId('guest-event-rsvp-pills')).toHaveTextContent(
        'Reception: Attending (+2)'
      );
      expect(screen.getByTestId('guest-meal-selections')).toHaveTextContent('Herb Salmon');
      expect(screen.getByTestId('guest-custom-answers')).toHaveTextContent('Need shuttle?: Yes');

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();
    }, 20000);

    it('matches meals, custom answers, and extra companions in search and excludes sample/declined rows while counting per-plate kids meals in client fallback', () => {
      const fallbackCodes = [
        {
          id: 'g-real-1',
          guestName: 'Caroline Forbes',
          code: 'CAROLINE01',
          used: true,
          isSample: false,
          extraFields: {
            attendanceStatus: 'attending',
            attendingPlusOneCount: 2,
            plusOneNames: ['Klaus Mikaelson', 'Lizzie Saltzman'],
            mealSelections: [
              {
                subEventId: 'se-rec',
                subEventTitle: 'Reception',
                attendeeIndex: 0,
                attendee: 'Caroline Forbes',
                optionId: 'meal-herb-chicken',
                label: 'Roasted Herb Chicken',
                dietaryTags: ['gluten-free'],
              },
              {
                subEventId: 'se-rec',
                subEventTitle: 'Reception',
                attendeeIndex: 1,
                attendee: 'Klaus Mikaelson',
                optionId: 'meal-kids',
                label: 'Mac & Cheese',
                dietaryTags: ['kids'],
              },
              {
                subEventId: 'se-rec',
                subEventTitle: 'Reception',
                attendeeIndex: 2,
                attendee: 'Lizzie Saltzman',
                optionId: 'meal-kids',
                label: 'Mac & Cheese',
                dietaryTags: ['kids'],
              },
            ],
            customAnswers: [
              {
                subEventId: 'se-rec',
                subEventTitle: 'Reception',
                questionId: 'q-song',
                prompt: 'Song request',
                answer: 'Dancing Queen',
              },
            ],
          },
        },
        {
          id: 'g-sample-1',
          guestName: 'Sample Guest',
          code: 'SAMPLE99',
          used: true,
          isSample: true,
          dietaryNotes: 'Vegan, Halal',
          extraFields: {
            attendanceStatus: 'attending',
            attendingPlusOneCount: 3,
            dietaryTags: ['vegan', 'halal', 'kids'],
            mealSelections: [
              {
                subEventId: 'se-rec',
                subEventTitle: 'Reception',
                attendeeIndex: 0,
                attendee: 'Sample Guest',
                optionId: 'meal-vegan',
                label: 'Sample Vegan Bowl',
                dietaryTags: ['vegan'],
              },
            ],
          },
        },
        {
          id: 'g-declined-2',
          guestName: 'Tyler Lockwood',
          code: 'TYLER02',
          used: true,
          isSample: false,
          dietaryNotes: 'Kosher',
          extraFields: {
            attendanceStatus: 'declined',
            dietaryTags: ['kosher'],
          },
        },
      ];

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: fallbackCodes,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        fetchAll: mockFetchAll,
      });

      // Force client fallback by returning ok: false for rsvp-summary
      global.fetch = jest.fn().mockResolvedValue({ ok: false });

      renderComponent();

      // Sample guest excluded from attendanceCounts -> Attending (1) household, 3 headcount (+2 plus-ones)
      expect(screen.getByTestId('rsvp-headcount-summary')).toHaveTextContent(
        'Attending: 3 Guests (1 Household, +2 Plus-Ones)'
      );

      // Client fallback catering summary counts 2 kids meals from per-plate selections and excludes sample/declined rows
      const cateringWidget = screen.getByTestId('catering-summary-widget');
      expect(within(cateringWidget).getByTestId('catering-kids-tile')).toHaveTextContent('2');
      expect(within(cateringWidget).getByTestId('catering-meal-totals')).toHaveTextContent(
        'Mac & Cheese:'
      );
      expect(within(cateringWidget).getByTestId('catering-meal-totals')).not.toHaveTextContent(
        'Sample Vegan Bowl'
      );

      const searchInput = screen.getByLabelText('Search invitation codes');

      // Search matches extra companion #2 name
      fireEvent.change(searchInput, { target: { value: 'Lizzie Saltzman' } });
      expect(screen.getByText('Caroline Forbes')).toBeInTheDocument();
      expect(screen.queryByText('Tyler Lockwood')).not.toBeInTheDocument();

      // Search matches meal label
      fireEvent.change(searchInput, { target: { value: 'Roasted Herb Chicken' } });
      expect(screen.getByText('Caroline Forbes')).toBeInTheDocument();

      // Search matches custom answer
      fireEvent.change(searchInput, { target: { value: 'Dancing Queen' } });
      expect(screen.getByText('Caroline Forbes')).toBeInTheDocument();
    });
  });

  describe('Full-catalog 122-household search, tag isolation, private sub-events, and QR label sample exclusion', () => {
    it('searches across all 122 households (finding household 50), paginates locally, and passes all 122 codes to CSV duplicate checker', async () => {
      const catalog122 = Array.from({ length: 122 }, (_, idx) => ({
        id: `hh-${idx + 1}`,
        guestName: `Household ${idx + 1}`,
        code: `CODE${String(idx + 1).padStart(4, '0')}`,
        email: `hh${idx + 1}@example.com`,
        used: false,
      }));

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: catalog122,
        totalCount: 122,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        fetchAll: mockFetchAll,
      });

      renderComponent();

      // Default page size is 50 -> Household 1..50 are on page 1 and Household 75 is on page 2
      expect(screen.getByText('Household 1')).toBeInTheDocument();
      expect(screen.queryByText('Household 75')).not.toBeInTheDocument();

      // Search finds Household 50 and Household 75 across the full 122-household catalog
      const searchInput = screen.getByRole('textbox', { name: 'Search invitation codes' });
      fireEvent.change(searchInput, { target: { value: 'Household 50' } });
      expect(screen.getByText('Household 50')).toBeInTheDocument();
      expect(screen.queryByText('Household 1')).not.toBeInTheDocument();

      fireEvent.change(searchInput, { target: { value: 'Household 75' } });
      expect(screen.getByText('Household 75')).toBeInTheDocument();

      // CSV Import receives all 122 existing codes for duplicate detection
      fireEvent.click(screen.getByRole('button', { name: /Import CSV/i }));
      const csvModal = await screen.findByTestId('csv-modal');
      const passedCodes = JSON.parse(csvModal.getAttribute('data-existing-codes') || '[]');
      expect(passedCodes).toHaveLength(122);
      expect(passedCodes).toContain('CODE0050');
      expect(passedCodes).toContain('CODE0122');
    });

    it('isolates householdNotes from catering summaries and promotes address-collection cards via Promote to Invited', async () => {
      mockBatchUpdateTags.mockResolvedValueOnce({ updatedCount: 1 });

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: [
          {
            id: 'prospect-1',
            guestName: 'Prospect Household',
            code: 'PROSPECT1',
            addressLine1: '100 Main St',
            city: 'Austin',
            state: 'TX',
            zipCode: '78701',
            dietaryNotes: null,
            extraFields: { householdNotes: 'Vegan note in mailing form; ring bell twice' },
            partyTags: ['address-collection'],
            used: false,
          },
        ],
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        fetchAll: mockFetchAll,
      });

      renderComponent();

      // Household notes badge is shown, while Catering Summary widget records 0 dietary restrictions
      expect(screen.getByTestId('household-notes-badge')).toHaveTextContent(
        'Vegan note in mailing form; ring bell twice'
      );
      const cateringWidget = screen.getByTestId('catering-summary-widget');
      expect(within(cateringWidget).getByText('0 Guests with Dietary Notes')).toBeInTheDocument();
      expect(within(cateringWidget).getByTestId('rsvp-headcount-summary')).toHaveTextContent(
        'Attending: 0 Guests (0 Households)'
      );

      const promoteBtn = screen.getByTestId('promote-guest-prospect-1');
      expect(promoteBtn).toHaveTextContent('Promote to Invited');
      fireEvent.click(promoteBtn);

      await waitFor(() => {
        expect(mockBatchUpdateTags).toHaveBeenCalledWith(
          ['prospect-1'],
          ['address-collection'],
          'remove'
        );
      });
    });

    it('lists only private sub-events on guest cards and Batch Sub-Event Access modal, and shows clear message when none exist', async () => {
      const originalFetch = global.fetch;
      global.fetch = jest.fn().mockImplementation((url: string) => {
        if (typeof url === 'string' && url.includes('/api/admin/sub-events/access')) {
          const payload = {
            success: true,
            data: {
              subEvents: [
                { id: 'pub-ceremony', title: 'Public Ceremony', isPrivate: false },
              ],
              invitationCodes: [],
            },
          };
          return Promise.resolve({
            ok: true,
            headers: new Headers({ 'Content-Type': 'application/json' }),
            json: () => Promise.resolve(payload),
            text: () => Promise.resolve(JSON.stringify(payload)),
          });
        }
        return Promise.resolve({
          ok: true,
          headers: new Headers({ 'Content-Type': 'application/json' }),
          text: () => Promise.resolve(JSON.stringify({ success: true, data: {} })),
          json: () => Promise.resolve({ success: true, data: {} }),
        });
      }) as unknown as typeof fetch;

      try {
        renderComponent();

        const emptyNotices = await screen.findAllByText(
          'No private sub-events configured. Public sub-events are accessible to all invited guests.'
        );
        expect(emptyNotices.length).toBeGreaterThan(0);
        expect(screen.queryByLabelText(/Public Ceremony/i)).not.toBeInTheDocument();

        // Select a guest card and open Batch Sub-Event Access modal
        fireEvent.click(
          screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' })
        );
        fireEvent.click(screen.getByRole('button', { name: /Sub-Event Access/i }));

        const modal = await screen.findByRole('dialog', { name: /Batch Sub-Event Access/i });
        expect(
          within(modal).getByText(
            'No private sub-events configured. Public sub-events are accessible to all invited guests.'
          )
        ).toBeInTheDocument();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('excludes sample rows (isSample: true) when opening Printable QR Labels', async () => {
      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: [
          {
            id: 'real-1',
            guestName: 'Real Household',
            code: 'REAL0001',
            isSample: false,
            used: false,
          },
          {
            id: 'sample-1',
            guestName: 'Sample Household',
            code: 'SMPL0001',
            isSample: true,
            used: false,
          },
        ],
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        fetchAll: mockFetchAll,
      });

      renderComponent();

      fireEvent.click(screen.getByRole('button', { name: /Print QR Labels/i }));

      expect(await screen.findByText(/Print QR Code Labels \(1 guest\)/i)).toBeInTheDocument();
      const printSheet = screen.getByTestId('qr-print-sheet');
      expect(within(printSheet).getByText('REAL0001')).toBeInTheDocument();
      expect(within(printSheet).queryByText('SMPL0001')).not.toBeInTheDocument();
    });
  });

  describe('Household Notes separation & per-guest Send Invite action', () => {
    it('renders Household Note badge outside Dietary badges, excludes householdNotes from catering dietary counts, and opens BroadcastModal preselected to formal-invitation on Send Invite', async () => {
      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: [
          {
            id: 'code-hh-1',
            guestName: 'Clara Oswald',
            code: 'CLARA2026',
            email: 'clara@example.com',
            dietaryNotes: null,
            used: true,
            extraFields: {
              attendanceStatus: 'attending',
              householdNotes: 'Staying at Grand Hotel Room 402',
            },
          },
        ],
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        fetchAll: mockFetchAll,
      });

      renderComponent();

      const hhBadge = screen.getByTestId('household-notes-badge');
      expect(hhBadge).toHaveTextContent('Household Note: Staying at Grand Hotel Room 402');
      expect(screen.queryByText(/Dietary:/i)).not.toBeInTheDocument();

      // Catering widget must NOT count householdNotes as Dietary Notes
      const cateringWidget = screen.getByTestId('catering-summary-widget');
      expect(within(cateringWidget).getByText('0 Guests with Dietary Notes')).toBeInTheDocument();

      // Per-row Send Invite opens BroadcastModal targeted to Clara Oswald with Formal Invitation preselected
      const sendInviteBtn = screen.getByRole('button', { name: 'Send invite to Clara Oswald' });
      fireEvent.click(sendInviteBtn);

      const broadcastDialog = await screen.findByRole('dialog');
      expect(within(broadcastDialog).getByTestId('broadcast-recipient-count')).toHaveTextContent(
        '1 matching recipient'
      );
      expect(
        (within(broadcastDialog).getByLabelText('Message Body') as HTMLTextAreaElement).value
      ).toContain('[CARD:formal-invitation]');
    });
  });

  describe('WCAG 2.2 AA contrast tokens across light and dark themes', () => {
    it('renders calibrated high-contrast badges, status labels, filter labels, catering tiles, and empty placeholders with zero axe violations', async () => {
      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: [
          {
            id: 'contrast-1',
            guestName: 'Arthur Pendragon',
            code: 'CAMELOT26',
            email: null,
            dietaryNotes: 'Vegetarian',
            partyTags: ['Royal Court'],
            used: true,
            extraFields: { attendanceStatus: 'attending' },
          },
          {
            id: 'contrast-2',
            guestName: 'Morgana Le Fay',
            code: 'AVALON26',
            email: 'morgana@example.com',
            dietaryNotes: null,
            partyTags: [],
            used: false,
            extraFields: { attendanceStatus: 'declined' },
          },
          {
            id: 'contrast-3',
            guestName: 'Merlin Ambrosius',
            code: 'TOWER26',
            email: null,
            dietaryNotes: null,
            partyTags: [],
            used: false,
            extraFields: { rsvpStatus: 'pending' },
          },
        ],
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        fetchAll: mockFetchAll,
      });

      const { container } = renderComponent();

      const codeBadge = screen.getByText('CAMELOT26');
      expect(codeBadge.className).toContain('text-red-800');
      expect(codeBadge.className).toContain('dark:text-red-200');

      expect(screen.getByText('Redeemed/Used', { selector: 'span' }).className).toContain('text-red-800');
      expect(screen.getAllByText('Active/Unused', { selector: 'span' })[0].className).toContain('text-emerald-800');

      expect(screen.getByText('Attending', { selector: 'span' }).className).toContain('text-emerald-800');
      expect(screen.getByText('Declined', { selector: 'span' }).className).toContain('text-red-800');
      expect(screen.getByText('Pending', { selector: 'span' }).className).toContain('text-amber-800');

      expect(screen.getAllByText('No address provided')[0].className).toContain('text-gray-700');

      for (const labelText of ['Redemption:', 'Address:', 'Attendance:']) {
        const label = screen.getByText(labelText);
        expect(label.className).toContain('text-gray-700');
        expect(label.className).toContain('dark:text-gray-200');
      }

      expect(await axe(container)).toHaveNoViolations();
      document.documentElement.classList.add('dark');
      try {
        expect(await axe(container)).toHaveNoViolations();
      } finally {
        document.documentElement.classList.remove('dark');
      }
    });
  });

  describe('Quarantined address-collection household reconciliation', () => {
    it('surfaces Merge into <Household> and reconciliation banner for matched address-collection rows while preserving Promote to Invited for unmatched rows', async () => {
      mockMergeDuplicates.mockResolvedValue({ id: 'inv-primary' });
      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: [
          {
            id: 'inv-primary',
            guestName: 'Elena Gilbert',
            householdName: 'Gilbert Household',
            code: 'GILBERT26',
            email: 'elena@example.com',
            partyTags: ['Bride'],
            used: true,
          },
          {
            id: 'addr-matched',
            guestName: 'Elena Gilbert',
            code: 'ADDR1111',
            email: 'elena@example.com',
            addressLine1: '2104 Maple St',
            city: 'Mystic Falls',
            state: 'VA',
            zipCode: '22901',
            partyTags: ['address-collection'],
            used: false,
          },
          {
            id: 'addr-unmatched',
            guestName: 'Distant Cousin',
            code: 'ADDR2222',
            email: 'cousin@example.com',
            addressLine1: '99 Oak Ln',
            city: 'Richmond',
            state: 'VA',
            zipCode: '23220',
            partyTags: ['address-collection'],
            used: false,
          },
        ],
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        fetchAll: mockFetchAll,
      });

      const { container } = renderComponent();

      const banner = screen.getByTestId('matched-address-submissions-banner');
      expect(banner).toHaveTextContent('1 guest address submission matched invited households');

      // Matched address-collection row renders Merge into Gilbert Household as primary action
      const mergeRowBtn = screen.getByTestId('merge-address-guest-addr-matched');
      expect(mergeRowBtn).toHaveTextContent('Merge into Gilbert Household');

      // Unmatched address-collection row keeps Promote to Invited as primary action without Merge button
      expect(screen.queryByTestId('merge-address-guest-addr-unmatched')).not.toBeInTheDocument();
      expect(screen.getByTestId('promote-guest-addr-unmatched')).toBeInTheDocument();

      expect(await axe(container)).toHaveNoViolations();

      fireEvent.click(mergeRowBtn);
      // Confirm dialog before merge
      const confirmBtn = await screen.findByRole('button', { name: /Merge into Household/i });
      fireEvent.click(confirmBtn);
      await waitFor(() => {
        expect(mockMergeDuplicates).toHaveBeenCalledWith('inv-primary', ['addr-matched']);
      });
    });
  });

  describe('Deferred admin modal dynamic boundaries and preloading', () => {
    const EXPECTED_DYNAMIC_MODALS = [
      'CsvImportWizardModal',
      'BroadcastModal',
      'InvitationQRPreviewModal',
      'InvitationQRPrintLabelsModal',
      'GuestEditorForm',
      'GuestEditorModal',
      'SubEventEditorModal',
      'SubEventDeleteConfirmModal',
    ] as const;

    it('registers all six modal modules behind next/dynamic with ssr: false and keeps static imports free of modal code and qrcode.react', () => {
      const registry = getDynamicModalRegistry();
      for (const modalName of EXPECTED_DYNAMIC_MODALS) {
        const record = registry.get(modalName);
        expect(record).toBeDefined();
        expect(record?.options?.ssr).toBe(false);
        expect(record?.options?.loading?.()).toBeNull();
      }

      const clientSource = fs.readFileSync(
        path.join(
          process.cwd(),
          'src/app/admin/dashboard/invitation-codes/InvitationCodesClient.tsx'
        ),
        'utf8'
      );

      expect(clientSource).toContain("import dynamic from 'next/dynamic'");

      const staticRuntimeImportSpecifiers = Array.from(
        clientSource.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?\sfrom\s+['"]([^'"]+)['"]/gm),
        (match) => match[1]
      );

      const forbiddenSpecifiers = [
        'CsvImportWizardModal',
        'BroadcastModal',
        'InvitationQRPreviewModal',
        'InvitationQRPrintLabelsModal',
        'GuestEditorModal',
        'SubEventEditorModal',
        'ThemedQRCode',
        'qrcode.react',
      ];
      for (const specifier of staticRuntimeImportSpecifiers) {
        for (const forbidden of forbiddenSpecifiers) {
          expect(specifier).not.toContain(forbidden);
        }
      }

      // Verify idempotent hover/focus preload helpers reset their guard flags in .catch()
      const preloadHelpers = [
        'preloadCsvImportWizardModal',
        'preloadBroadcastModal',
        'preloadInvitationQRPreviewModal',
        'preloadInvitationQRPrintLabelsModal',
        'preloadGuestEditorModal',
        'preloadSubEventEditorModal',
      ];
      for (const helperName of preloadHelpers) {
        expect(clientSource).toContain(`function ${helperName}()`);
      }
      expect((clientSource.match(/\.catch\(\(\) => \{\s*hasPrefetched\w+ = false;\s*\}\)/g) || []).length).toBe(6);
    });

    it('mounts zero deferred modals on initial render and keeps them unmounted during hover/focus preloading', () => {
      renderComponent();

      const registry = getDynamicModalRegistry();
      for (const modalName of EXPECTED_DYNAMIC_MODALS) {
        expect(registry.get(modalName)?.mountCount).toBe(0);
      }

      // Exercise hover and focus preloading on header buttons
      const headerTriggers = [
        screen.getByRole('button', { name: 'Manage Sub-Events' }),
        screen.getByRole('button', { name: 'Import CSV' }),
        screen.getByRole('button', { name: 'Print QR Labels' }),
        screen.getByRole('button', { name: 'Send Broadcast' }),
        screen.getByRole('button', { name: 'Generate New Code' }),
      ];
      for (const trigger of headerTriggers) {
        fireEvent.pointerEnter(trigger);
        fireEvent.mouseEnter(trigger);
        fireEvent.focus(trigger);
      }

      // Exercise hover and focus preloading on row edit, QR, and invite triggers
      const rowTriggers = [
        screen.getByRole('button', { name: 'View QR code for Alice Smith' }),
        screen.getByRole('button', { name: 'Edit guest Alice Smith' }),
        screen.getByRole('button', { name: 'Send invite to Alice Smith' }),
      ];
      for (const trigger of rowTriggers) {
        fireEvent.pointerEnter(trigger);
        fireEvent.mouseEnter(trigger);
        fireEvent.focus(trigger);
      }

      // Select a row and exercise hover/focus preloading on batch print & broadcast buttons
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      const batchToolbar = screen.getByRole('region', { name: 'Batch actions toolbar' });
      const batchPrintBtn = within(batchToolbar).getByRole('button', { name: 'Print QR Labels' });
      const batchBroadcastBtn = within(batchToolbar).getByRole('button', { name: /Send Broadcast/i });
      for (const trigger of [batchPrintBtn, batchBroadcastBtn]) {
        fireEvent.pointerEnter(trigger);
        fireEvent.mouseEnter(trigger);
        fireEvent.focus(trigger);
      }

      // Hovering/focusing only prefetches chunks and must not mount any modal
      for (const modalName of EXPECTED_DYNAMIC_MODALS) {
        expect(registry.get(modalName)?.mountCount).toBe(0);
      }
    });

    it('lazily mounts each deferred dialog only when opened and unmounts it on close', async () => {
      renderComponent();

      const registry = getDynamicModalRegistry();
      for (const modalName of EXPECTED_DYNAMIC_MODALS) {
        expect(registry.get(modalName)?.mountCount).toBe(0);
      }

      // 1. CsvImportWizardModal
      fireEvent.click(screen.getByRole('button', { name: 'Import CSV' }));
      expect(await screen.findByTestId('csv-modal')).toBeInTheDocument();
      expect(registry.get('CsvImportWizardModal')?.mountCount).toBeGreaterThan(0);
      fireEvent.click(screen.getByRole('button', { name: 'Close CSV Modal' }));
      expect(screen.queryByTestId('csv-modal')).not.toBeInTheDocument();

      // 2. GuestEditorForm (inline create)
      fireEvent.click(screen.getByRole('button', { name: 'Generate New Code' }));
      expect(await screen.findByPlaceholderText('e.g. John Doe')).toBeInTheDocument();
      expect(registry.get('GuestEditorForm')?.mountCount).toBeGreaterThan(0);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByPlaceholderText('e.g. John Doe')).not.toBeInTheDocument();
      });

      // 3. GuestEditorModal
      fireEvent.click(screen.getByRole('button', { name: 'Edit guest Alice Smith' }));
      const editDialog = await screen.findByRole('dialog', { name: 'Edit Guest Details' });
      expect(editDialog).toBeInTheDocument();
      expect(registry.get('GuestEditorModal')?.mountCount).toBeGreaterThan(0);
      fireEvent.click(within(editDialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Edit Guest Details' })).not.toBeInTheDocument();
      });

      // 4. SubEventEditorModal
      fireEvent.click(screen.getByRole('button', { name: 'Manage Sub-Events' }));
      const subEventDialog = await screen.findByRole('dialog', { name: 'Create New Sub-Event' });
      expect(subEventDialog).toBeInTheDocument();
      expect(registry.get('SubEventEditorModal')?.mountCount).toBeGreaterThan(0);
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Create New Sub-Event' })).not.toBeInTheDocument();
      });

      // 5. BroadcastModal
      fireEvent.click(screen.getByRole('button', { name: 'Send Broadcast' }));
      const broadcastDialog = await screen.findByRole('dialog', {
        name: 'Compose Multi-Channel Broadcast',
      });
      expect(broadcastDialog).toBeInTheDocument();
      expect(registry.get('BroadcastModal')?.mountCount).toBeGreaterThan(0);
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(
          screen.queryByRole('dialog', { name: 'Compose Multi-Channel Broadcast' })
        ).not.toBeInTheDocument();
      });

      // 6. InvitationQRPreviewModal
      fireEvent.click(screen.getByRole('button', { name: 'View QR code for Alice Smith' }));
      const qrPreviewDialog = await screen.findByRole('dialog', {
        name: 'Guest Invitation QR Preview',
      });
      expect(qrPreviewDialog).toBeInTheDocument();
      expect(registry.get('InvitationQRPreviewModal')?.mountCount).toBeGreaterThan(0);
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(
          screen.queryByRole('dialog', { name: 'Guest Invitation QR Preview' })
        ).not.toBeInTheDocument();
      });

      // 7. InvitationQRPrintLabelsModal
      fireEvent.click(screen.getByRole('button', { name: 'Print QR Labels' }));
      const printDialog = await screen.findByRole('dialog', {
        name: 'Printable Invitation QR Labels',
      });
      expect(printDialog).toBeInTheDocument();
      expect(registry.get('InvitationQRPrintLabelsModal')?.mountCount).toBeGreaterThan(0);
      fireEvent.click(within(printDialog).getByRole('button', { name: 'Done' }));
      await waitFor(() => {
        expect(
          screen.queryByRole('dialog', { name: 'Printable Invitation QR Labels' })
        ).not.toBeInTheDocument();
      });
    });
  });

  describe('Bulk RSVP Confirmations, Busy Locks, and Set Access Replacement', () => {
    it('routes Clear RSVPs through an accessible alertdialog, focuses Cancel, restores focus on dismiss, and executes with busy locks on confirm', async () => {
      let resolveClear!: () => void;
      const batchUpdateAttendanceMock = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveClear = resolve;
          })
      );
      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: mockCodes,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        batchUpdateAttendance: batchUpdateAttendanceMock,
        fetchAll: mockFetchAll,
      });

      const { container } = renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Bob Jones' }));

      const clearBtn = screen.getByRole('button', { name: 'Clear RSVPs' });
      expect(clearBtn.className).toContain('--btn-danger-bg');
      clearBtn.focus();
      fireEvent.click(clearBtn);

      expect(batchUpdateAttendanceMock).not.toHaveBeenCalled();

      const alertDialog = await screen.findByRole('alertdialog', { name: 'Confirm Clear RSVPs' });
      expect(alertDialog).toHaveAttribute('aria-modal', 'true');
      const describedById = alertDialog.getAttribute('aria-describedby');
      expect(describedById).toBeTruthy();
      expect(document.getElementById(describedById!)).toHaveTextContent(
        /Clear all RSVP responses for 2 selected guests/i
      );
      expect(document.getElementById(describedById!)).toHaveTextContent(
        /permanently deletes meal selections, dietary notes, plus-one details, and custom answers/i
      );
      expect(alertDialog).toHaveTextContent('Alice Smith');
      expect(alertDialog).toHaveTextContent('ALICE123');
      expect(alertDialog).toHaveTextContent('Bob Jones');
      expect(alertDialog).toHaveTextContent('BOB456');

      const cancelBtn = within(alertDialog).getByRole('button', { name: 'Cancel' });
      expect(cancelBtn).toHaveFocus();

      expect(await axe(container)).toHaveNoViolations();

      // Dismiss via Escape -> no mutation, focus restored to Clear RSVPs trigger
      fireEvent.keyDown(document, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(clearBtn).toHaveFocus();
      expect(batchUpdateAttendanceMock).not.toHaveBeenCalled();

      // Reopen and confirm -> locks buttons while in-flight, executes mutation
      fireEvent.click(clearBtn);
      const reopenedDialog = await screen.findByRole('alertdialog', { name: 'Confirm Clear RSVPs' });
      const confirmBtn = within(reopenedDialog).getByRole('button', { name: 'Clear 2 RSVPs' });
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(within(reopenedDialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
        const busyConfirm = within(reopenedDialog).getByRole('button', { name: 'Clearing...' });
        expect(busyConfirm).toBeDisabled();
        expect(busyConfirm).toHaveAttribute('aria-busy', 'true');
      });

      expect(batchUpdateAttendanceMock).toHaveBeenCalledTimes(1);
      expect(batchUpdateAttendanceMock).toHaveBeenCalledWith(['code-1', 'code-2'], 'clear');

      resolveClear();
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
    });

    it('routes Mark Declined through an accessible alertdialog, passes axe, and executes on confirm', async () => {
      const batchUpdateAttendanceMock = jest.fn().mockResolvedValue(undefined);
      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: mockCodes,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        batchUpdateAttendance: batchUpdateAttendanceMock,
        fetchAll: mockFetchAll,
      });

      const { container } = renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));

      const declineBtn = screen.getByRole('button', { name: 'Mark Declined' });
      declineBtn.focus();
      fireEvent.click(declineBtn);

      expect(batchUpdateAttendanceMock).not.toHaveBeenCalled();

      const alertDialog = await screen.findByRole('alertdialog', { name: 'Confirm Mark Declined' });
      const cancelBtn = within(alertDialog).getByRole('button', { name: 'Cancel' });
      expect(cancelBtn).toHaveFocus();
      expect(alertDialog).toHaveTextContent(
        /wipes their plus-one count, plus-one names, meal selections, and custom answers/i
      );
      expect(alertDialog).toHaveTextContent('Alice Smith');

      expect(await axe(container)).toHaveNoViolations();

      fireEvent.click(within(alertDialog).getByRole('button', { name: 'Mark 1 Declined' }));

      await waitFor(() => {
        expect(batchUpdateAttendanceMock).toHaveBeenCalledWith(['code-1'], 'declined');
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
    });

    it('locks batch toolbar attendance and redemption buttons while an action is in flight', async () => {
      let resolveAttending!: () => void;
      const batchUpdateAttendanceMock = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveAttending = resolve;
          })
      );
      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: mockCodes,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        batchUpdateTags: mockBatchUpdateTags,
        mergeDuplicates: mockMergeDuplicates,
        batchUpdateAttendance: batchUpdateAttendanceMock,
        fetchAll: mockFetchAll,
      });

      renderComponent();

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));

      const attendingBtn = screen.getByRole('button', { name: 'Mark Attending' });
      const declinedBtn = screen.getByRole('button', { name: 'Mark Declined' });
      const clearBtn = screen.getByRole('button', { name: 'Clear RSVPs' });
      const redeemedBtn = screen.getByRole('button', { name: 'Mark as Redeemed' });
      const unusedBtn = screen.getByRole('button', { name: 'Mark as Unused' });

      fireEvent.click(attendingBtn);

      await waitFor(() => {
        expect(attendingBtn).toHaveAttribute('aria-busy', 'true');
        expect(attendingBtn).toBeDisabled();
        expect(declinedBtn).toBeDisabled();
        expect(clearBtn).toBeDisabled();
        expect(redeemedBtn).toBeDisabled();
        expect(unusedBtn).toBeDisabled();
      });

      // Clicking other toolbar buttons while busy is ignored
      fireEvent.click(attendingBtn);
      fireEvent.click(redeemedBtn);
      fireEvent.click(unusedBtn);
      expect(batchUpdateAttendanceMock).toHaveBeenCalledTimes(1);
      expect(mockUpdateBatch).not.toHaveBeenCalled();

      resolveAttending();
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: 'Mark Attending' })).not.toBeInTheDocument();
      });
    });

    it('gates Set Access (Replace) behind dry-run BulkRevokeConfirmDialog when private sub-events are unchecked, and executes directly when all private sub-events are checked', async () => {
      let previewShouldFail = false;

      global.fetch = jest.fn().mockImplementation((url: string, options?: RequestInit) => {
        if (
          url === '/api/admin/sub-events/access' ||
          url.startsWith('/api/admin/sub-events/access?')
        ) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  subEvents: [
                    { id: 'se-1', title: 'Rehearsal Dinner', isPrivate: true, allowedInvitationCodeIds: ['code-1'] },
                    { id: 'se-2', title: 'Welcome Brunch', isPrivate: true, allowedInvitationCodeIds: ['code-1'] },
                  ],
                  invitationCodes: [],
                },
              }),
          });
        }
        if (url === '/api/admin/sub-events/access/batch' && options?.method === 'POST') {
          const parsed = JSON.parse(String(options.body));
          if (parsed.dryRun) {
            if (previewShouldFail) {
              return Promise.resolve({
                ok: false,
                status: 500,
                json: () => Promise.resolve({ error: 'Preview failed' }),
              });
            }
            return Promise.resolve({
              ok: true,
              json: () => Promise.resolve({ success: true, data: { submittedRsvpCount: 1 } }),
            });
          }
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({ success: true, data: { count: 1 } }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ success: true, data: {} }),
        });
      });

      const { container } = renderComponent();

      await screen.findByRole('checkbox', { name: 'Toggle access for Rehearsal Dinner on Alice Smith' });

      fireEvent.click(screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' }));
      const triggerBtn = screen.getByRole('button', { name: 'Sub-Event Access' });
      fireEvent.click(triggerBtn);

      const modal = screen.getByRole('dialog', { name: 'Batch Sub-Event Access (1 Guests Selected)' });
      fireEvent.change(within(modal).getByLabelText('Batch sub-event action'), {
        target: { value: 'set' },
      });
      fireEvent.click(within(modal).getByRole('checkbox', { name: /Rehearsal Dinner/i }));
      fireEvent.click(within(modal).getByRole('button', { name: 'Apply Batch Access' }));

      const alertDialog = await screen.findByRole('alertdialog', {
        name: 'Confirm Replace Sub-Event Access',
      });
      expect(alertDialog).toHaveTextContent(/Rehearsal Dinner/i);
      expect(alertDialog).toHaveTextContent(/Welcome Brunch/i);
      expect(alertDialog).toHaveTextContent(/1 guest has submitted RSVPs for this event/i);
      expect(within(alertDialog).getByRole('button', { name: 'Confirm Replace' })).toBeInTheDocument();
      expect(await axe(container)).toHaveNoViolations();

      // Verify dryRun POST sent action: 'set'
      const dryRunCalls = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) =>
          url === '/api/admin/sub-events/access/batch' &&
          opts?.method === 'POST' &&
          JSON.parse(opts.body).dryRun === true
      );
      expect(dryRunCalls).toHaveLength(1);
      expect(JSON.parse(dryRunCalls[0][1].body)).toMatchObject({
        action: 'set',
        subEventIds: ['se-1'],
        dryRun: true,
      });

      // Confirm replace -> executes set mutation
      fireEvent.click(within(alertDialog).getByRole('button', { name: 'Confirm Replace' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });

      const execCalls = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) =>
          url === '/api/admin/sub-events/access/batch' &&
          opts?.method === 'POST' &&
          !JSON.parse(opts.body).dryRun
      );
      expect(execCalls).toHaveLength(1);
      expect(JSON.parse(execCalls[0][1].body)).toMatchObject({
        action: 'set',
        subEventIds: ['se-1'],
      });

      // Dry-run failure still opens BulkRevokeConfirmDialog with fallback warning
      previewShouldFail = true;
      fireEvent.click(triggerBtn);
      const secondModal = screen.getByRole('dialog', { name: 'Batch Sub-Event Access (1 Guests Selected)' });
      fireEvent.change(within(secondModal).getByLabelText('Batch sub-event action'), {
        target: { value: 'set' },
      });
      fireEvent.click(within(secondModal).getByRole('checkbox', { name: /Rehearsal Dinner/i }));
      fireEvent.click(within(secondModal).getByRole('button', { name: 'Apply Batch Access' }));

      const fallbackDialog = await screen.findByRole('alertdialog', {
        name: 'Confirm Replace Sub-Event Access',
      });
      expect(fallbackDialog).toHaveTextContent(
        /Submitted RSVP count across selected guests is currently unavailable/i
      );
      fireEvent.click(within(fallbackDialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });

      // When ALL private sub-events are checked (0 revoked), Set Access executes directly without alertdialog
      previewShouldFail = false;
      fireEvent.click(triggerBtn);
      const thirdModal = screen.getByRole('dialog', { name: 'Batch Sub-Event Access (1 Guests Selected)' });
      fireEvent.change(within(thirdModal).getByLabelText('Batch sub-event action'), {
        target: { value: 'set' },
      });
      fireEvent.click(within(thirdModal).getByRole('checkbox', { name: /Rehearsal Dinner/i }));
      fireEvent.click(within(thirdModal).getByRole('checkbox', { name: /Welcome Brunch/i }));
      fireEvent.click(within(thirdModal).getByRole('button', { name: 'Apply Batch Access' }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: /Batch Sub-Event Access/i })).not.toBeInTheDocument();
      });
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

      const allExecCalls = (global.fetch as jest.Mock).mock.calls.filter(
        ([url, opts]) =>
          url === '/api/admin/sub-events/access/batch' &&
          opts?.method === 'POST' &&
          !JSON.parse(opts.body).dryRun
      );
      expect(allExecCalls).toHaveLength(2);
      expect(JSON.parse(allExecCalls[1][1].body)).toMatchObject({
        action: 'set',
        subEventIds: ['se-1', 'se-2'],
      });
    });
  });

  describe('Search indexing performance regression', () => {
    it('does not re-invoke formatting helpers across multiple search queries when codes have not changed', async () => {
      const mockedBuildSearchText = buildInvitationSearchText as jest.Mock;
      const mockedPlusOneNames = formatGuestPlusOneNames as jest.Mock;
      const mockedMealSelections = formatGuestMealSelections as jest.Mock;
      const mockedCustomAnswers = formatGuestCustomAnswers as jest.Mock;
      const mockedHouseholdNotes = extractHouseholdNotes as jest.Mock;

      renderComponent();

      expect(await screen.findByText('Alice Smith')).toBeInTheDocument();
      expect(screen.getByText('Bob Jones')).toBeInTheDocument();
      expect(mockedBuildSearchText).toHaveBeenCalledTimes(mockCodes.length);

      mockedBuildSearchText.mockClear();
      mockedPlusOneNames.mockClear();
      mockedMealSelections.mockClear();
      mockedCustomAnswers.mockClear();
      mockedHouseholdNotes.mockClear();

      const searchInput = screen.getByLabelText('Search invitation codes');

      fireEvent.change(searchInput, { target: { value: 'a' } });
      fireEvent.change(searchInput, { target: { value: 'al' } });
      fireEvent.change(searchInput, { target: { value: 'ali' } });
      fireEvent.change(searchInput, { target: { value: 'alice' } });

      await waitFor(() => {
        expect(screen.getByText('Alice Smith')).toBeInTheDocument();
        expect(screen.queryByText('Bob Jones')).not.toBeInTheDocument();
      });

      fireEvent.change(searchInput, { target: { value: 'zzzz-no-match-1' } });
      fireEvent.change(searchInput, { target: { value: 'zzzz-no-match-2' } });

      await waitFor(() => {
        expect(screen.queryByText('Alice Smith')).not.toBeInTheDocument();
      });

      expect(mockedBuildSearchText).not.toHaveBeenCalled();
      expect(mockedPlusOneNames).not.toHaveBeenCalled();
      expect(mockedMealSelections).not.toHaveBeenCalled();
      expect(mockedCustomAnswers).not.toHaveBeenCalled();
      expect(mockedHouseholdNotes).not.toHaveBeenCalled();
    });
  });

  describe('Closed-modal merge memo guard regression', () => {
    it('skips deriveHouseholdMembersFromInvitation and computeMergedInvitationPreview during row selection and Select All while the merge modal is closed', async () => {
      const mockedDeriveMembers = deriveHouseholdMembersFromInvitation as jest.Mock;
      const mockedComputePreview = computeMergedInvitationPreview as jest.Mock;

      mockedDeriveMembers.mockClear();
      mockedComputePreview.mockClear();

      renderComponent();

      expect(await screen.findByText('Alice Smith')).toBeInTheDocument();
      expect(screen.getByText('Bob Jones')).toBeInTheDocument();

      // Toggle individual row checkboxes while merge modal remains closed
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select invitation code for Alice Smith' })
      );
      fireEvent.click(
        screen.getByRole('checkbox', { name: 'Select invitation code for Bob Jones' })
      );

      expect(mockedDeriveMembers).not.toHaveBeenCalled();
      expect(mockedComputePreview).not.toHaveBeenCalled();

      // Toggle Select All Filtered (select all, deselect all, select all) while merge modal remains closed
      const selectAllCheckbox = screen.getByRole('checkbox', {
        name: /Select all/i,
      });
      fireEvent.click(selectAllCheckbox);
      fireEvent.click(selectAllCheckbox);
      fireEvent.click(selectAllCheckbox);

      expect(mockedDeriveMembers).not.toHaveBeenCalled();
      expect(mockedComputePreview).not.toHaveBeenCalled();

      // Opening the Merge Duplicates modal triggers merge computation
      fireEvent.click(screen.getByRole('button', { name: 'Merge Duplicates' }));
      expect(
        await screen.findByRole('dialog', { name: /Merge Duplicate Guests/i })
      ).toBeInTheDocument();
      expect(mockedDeriveMembers).toHaveBeenCalled();
      expect(mockedComputePreview).toHaveBeenCalled();
    });

    it('loads subEvents metadata once on mount and fetches page-scoped grants as paginatedCodes changes', async () => {
      const manyCodes = Array.from({ length: 60 }, (_, idx) => {
        const num = String(idx + 1).padStart(3, '0');
        return {
          id: `code-${num}`,
          code: `CODE${num}`,
          guestName: `Guest ${num}`,
          email: `guest${num}@example.com`,
          used: false,
          maxGuests: 2,
          partyTags: [],
        };
      });

      (useAdminInvitationCodes as jest.Mock).mockReturnValue({
        data: manyCodes,
        isLoading: false,
        error: null,
        create: mockCreate,
        update: mockUpdate,
        remove: mockRemove,
        removeBatch: mockRemoveBatch,
        updateBatch: mockUpdateBatch,
        fetchAll: mockFetchAll,
      });

      const grantsByCodeId: Record<string, string[]> = {
        'code-001': ['se-rehearsal'],
        'code-051': ['se-rehearsal'],
      };

      global.fetch = jest.fn().mockImplementation((url: string, options?: RequestInit) => {
        if (
          typeof url === 'string' &&
          url.startsWith('/api/admin/sub-events/access?') &&
          (!options?.method || options.method === 'GET')
        ) {
          const parsed = new URL(url, 'http://localhost:3000');
          const includeSubEventMetadata = parsed.searchParams.get('includeSubEventMetadata') !== 'false';
          const requestedIds = (parsed.searchParams.get('invitationCodeIds') || '')
            .split(',')
            .filter(Boolean);
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve({
                success: true,
                data: {
                  ...(includeSubEventMetadata
                    ? {
                      subEvents: [
                        {
                          id: 'se-rehearsal',
                          title: 'Rehearsal Dinner',
                          isPrivate: true,
                          allowedInvitationCodeIds: requestedIds.filter((id) =>
                            (grantsByCodeId[id] || []).includes('se-rehearsal')
                          ),
                        },
                      ],
                    }
                    : {}),
                  invitationCodes: requestedIds.map((id) => ({
                    id,
                    allowedSubEventIds: grantsByCodeId[id] || [],
                  })),
                },
              }),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, data: {} }) });
      }) as typeof fetch;

      renderComponent();

      expect(await screen.findByText('Guest 001')).toBeInTheDocument();

      const getAccessCalls = () =>
        (global.fetch as jest.Mock).mock.calls
          .filter(
            ([url, opts]) =>
              typeof url === 'string' &&
              url.startsWith('/api/admin/sub-events/access?') &&
              (!opts?.method || opts.method === 'GET')
          )
          .map(([url]) => url as string);

      await waitFor(() => {
        expect(getAccessCalls()).toHaveLength(1);
      });

      const mountUrl = new URL(getAccessCalls()[0], 'http://localhost:3000');
      expect(mountUrl.searchParams.get('includeAllAllowedIds')).toBe('false');
      expect(mountUrl.searchParams.get('includeFilterOptions')).toBe('false');
      expect(mountUrl.searchParams.get('includeSubEventMetadata')).toBe('true');
      const mountIds = (mountUrl.searchParams.get('invitationCodeIds') || '').split(',');
      expect(mountIds).toHaveLength(50);
      expect(mountIds).toContain('code-001');
      expect(mountIds).not.toContain('code-051');

      // Turn to page 2 -> fetches only page 2 IDs without re-fetching subEvents metadata
      fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
      expect(await screen.findByText('Guest 051')).toBeInTheDocument();

      await waitFor(() => {
        expect(getAccessCalls()).toHaveLength(2);
      });
      const page2Url = new URL(getAccessCalls()[1], 'http://localhost:3000');
      expect(page2Url.searchParams.get('includeAllAllowedIds')).toBe('false');
      expect(page2Url.searchParams.get('includeFilterOptions')).toBe('false');
      expect(page2Url.searchParams.get('includeSubEventMetadata')).toBe('false');
      const page2Ids = (page2Url.searchParams.get('invitationCodeIds') || '').split(',');
      expect(page2Ids).toHaveLength(10);
      expect(page2Ids[0]).toBe('code-051');
      expect(page2Ids[9]).toBe('code-060');
    });
  });
});

