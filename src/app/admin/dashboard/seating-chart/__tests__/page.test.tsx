import { ComponentProps, memo } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import SeatingChartAdminPage from '../page';

expect.extend(toHaveNoViolations);
import { FloorplanCanvas, resolveSeatAssignments, useSeatingState } from '@/features/seating';
import { matchDietaryCategory } from '@/features/registry';

type FloorplanCanvasPropsSnapshot = ComponentProps<typeof FloorplanCanvas>;
const recordedFloorplanProps: FloorplanCanvasPropsSnapshot[] = [];

// Mock concrete leaf modules while preserving React.memo and public barrel boundaries
jest.mock('@/features/seating/hooks/useSeatingState', () => ({
  useSeatingState: jest.fn(),
}));

jest.mock('@/features/seating/components/FloorplanCanvas', () => {
  const actual = jest.requireActual('@/features/seating/components/FloorplanCanvas');
  const ActualFloorplanCanvas = actual.FloorplanCanvas;
  const SpiedFloorplanCanvas = memo(function SpiedFloorplanCanvas(
    props: ComponentProps<typeof ActualFloorplanCanvas>
  ) {
    recordedFloorplanProps.push(props);
    return <ActualFloorplanCanvas {...props} />;
  });
  return {
    ...actual,
    FloorplanCanvas: SpiedFloorplanCanvas,
  };
});

jest.mock('@/features/seating/seatLayout', () => {
  const actual = jest.requireActual('@/features/seating/seatLayout');
  return {
    ...actual,
    resolveSeatAssignments: jest.fn(actual.resolveSeatAssignments),
  };
});

jest.mock('@/features/registry/utils/invitation', () => {
  const actual = jest.requireActual('@/features/registry/utils/invitation');
  return {
    ...actual,
    matchDietaryCategory: jest.fn(actual.matchDietaryCategory),
  };
});

describe('SeatingChartAdminPage Dialog integration', () => {
  const mockTable = {
    id: 'table-1',
    name: 'Table 1 - Head Table',
    shape: 'round' as const,
    capacity: 2,
    x: 100,
    y: 100,
    width: 100,
    height: 100,
    rotation: 0,
    assignedGuests: [],
  };

  const mockGuest = {
    id: 'guest-1',
    guestName: 'John Doe',
    code: 'ABC123',
    tableId: null,
    seatNumber: null,
    tier: 'standard',
    attending: true,
  };

  const mockAssignGuestToTable = jest.fn();
  const mockUnassignGuest = jest.fn();
  const mockSaveTable = jest.fn();
  const mockDeleteTable = jest.fn();
  const mockUpdateTablePosition = jest.fn();
  const mockUpdateTableRotation = jest.fn();
  const mockApplyAutoAssignResult = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    recordedFloorplanProps.length = 0;
    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [mockTable],
      allGuests: [mockGuest],
      unassignedGuests: [mockGuest],
      isLoading: false,
      errorMsg: null,
      assignGuestToTable: mockAssignGuestToTable,
      unassignGuest: mockUnassignGuest,
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });
  });

  test('marks all 8 decorative seating toolbar SVGs with aria-hidden="true" and focusable="false"', () => {
    render(<SeatingChartAdminPage />);

    const toolbarControls = [
      screen.getByRole('button', { name: 'Add Table' }),
      screen.getByRole('button', { name: 'Undo' }),
      screen.getByRole('link', { name: 'Export Visual PDF' }),
      screen.getByRole('link', { name: 'Export CSV' }),
      screen.getByRole('link', { name: 'Meal Counts CSV' }),
      screen.getByRole('link', { name: 'Place Cards PDF' }),
      screen.getByRole('link', { name: 'Escort Cards PDF' }),
      screen.getByRole('button', { name: 'Print Floorplan' }),
    ];

    for (const control of toolbarControls) {
      const svg = control.querySelector('svg');
      expect(svg).toBeInTheDocument();
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      expect(svg).toHaveAttribute('focusable', 'false');
    }
  });

  test('renders seat assignment modal using Dialog with role="dialog", aria-modal="true", and dynamic aria-labelledby', () => {
    render(<SeatingChartAdminPage />);

    // Click the empty seat button to trigger the seat assignment modal
    const seatBtn = screen.getByRole('button', { name: 'Seat 1: Empty' });
    fireEvent.click(seatBtn);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();

    const heading = within(dialog).getByRole('heading', { level: 2 });
    expect(heading).toHaveAttribute('id', labelledBy);
    expect(heading).toHaveTextContent('Assign Guest to Table 1 - Head Table (Seat 1)');
  });

  test('traps keyboard Tab navigation inside the Dialog', () => {
    render(<SeatingChartAdminPage />);

    const seatBtn = screen.getByRole('button', { name: 'Seat 1: Empty' });
    fireEvent.click(seatBtn);

    const select = screen.getByLabelText(/select guest/i);
    const cancelBtn = screen.getByRole('button', { name: /cancel/i });
    const assignBtn = screen.getByRole('button', { name: /assign guest/i });

    // Focus starts on the select element (or first focusable element)
    expect(select).toHaveFocus();

    // Tab to cancel button
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    cancelBtn.focus();
    expect(cancelBtn).toHaveFocus();

    // Tab to assign button
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    assignBtn.focus();
    expect(assignBtn).toHaveFocus();

    // Tab from last element wraps to first element
    fireEvent.keyDown(assignBtn, { key: 'Tab' });
    expect(select).toHaveFocus();

    // Shift+Tab from first element wraps to last element
    fireEvent.keyDown(select, { key: 'Tab', shiftKey: true });
    expect(assignBtn).toHaveFocus();
  });

  test('closes active modal when pressing Escape key and restores focus to triggering seat button', async () => {
    render(<SeatingChartAdminPage />);

    const seatBtn = screen.getByRole('button', { name: 'Seat 1: Empty' });
    seatBtn.focus();
    fireEvent.click(seatBtn);

    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Press Escape to dismiss
    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(seatBtn).toHaveFocus();
  });

  test('submits guest assignment and closes dialog upon form submit', async () => {
    render(<SeatingChartAdminPage />);

    const seatBtn = screen.getByRole('button', { name: 'Seat 1: Empty' });
    fireEvent.click(seatBtn);

    const assignBtn = screen.getByRole('button', { name: /assign guest/i });
    fireEvent.click(assignBtn);

    expect(mockAssignGuestToTable).toHaveBeenCalledWith('guest-1', 'table-1', 1);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  test('renders notice and close button when all guests are assigned', async () => {
    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [mockTable],
      allGuests: [mockGuest],
      unassignedGuests: [],
      isLoading: false,
      errorMsg: null,
      assignGuestToTable: mockAssignGuestToTable,
      unassignGuest: mockUnassignGuest,
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    render(<SeatingChartAdminPage />);

    const seatBtn = screen.getByRole('button', { name: 'Seat 1: Empty' });
    fireEvent.click(seatBtn);

    expect(screen.getByText('All guests have already been assigned to tables.')).toBeInTheDocument();

    const closeBtn = screen.getByRole('button', { name: /close/i });
    fireEvent.click(closeBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  test('flags declined seated guests with one-click Release Seat, renders dietary badges, and triggers Clear Seats + Undo', () => {
    const mockClearTableSeats = jest.fn();
    const mockUndoLastBatchAction = jest.fn();
    const mockAssignGuestsToTable = jest.fn();

    const tableWithSeatedGuests = {
      ...mockTable,
      capacity: 4,
      invitationCodes: [
        {
          id: 'g-declined-seated',
          guestName: 'Declined Cousin',
          code: 'DEC99',
          tableId: 'table-1',
          seatNumber: 1,
          used: true,
          extraFields: { attending: false },
          dietaryNotes: null,
        },
        {
          id: 'g-attending-diet',
          guestName: 'Vegan Aunt',
          code: 'VEG01',
          tableId: 'table-1',
          seatNumber: 2,
          used: true,
          extraFields: { attending: true },
          dietaryNotes: 'Strict Vegan',
        },
      ],
    };

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [tableWithSeatedGuests],
      allGuests: tableWithSeatedGuests.invitationCodes,
      unassignedGuests: [],
      isLoading: false,
      errorMsg: null,
      canUndo: true,
      undoLabel: 'Cleared 2 seats from Table 1',
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: mockAssignGuestsToTable,
      unassignGuest: mockUnassignGuest,
      clearTableSeats: mockClearTableSeats,
      undoLastBatchAction: mockUndoLastBatchAction,
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    render(<SeatingChartAdminPage />);

    // Top banner flags declined seated guest
    expect(screen.getByTestId('declined-seated-alert')).toBeInTheDocument();

    // Select Table 1 to inspect seated guests
    fireEvent.click(screen.getByRole('button', { name: /Table 1 - Head Table, shape/i }));

    // Inspector flags declined guest and renders dietary badge for Vegan Aunt
    expect(screen.getByTestId('seated-declined-badge')).toHaveTextContent('RSVP Declined');
    expect(screen.getByTestId('inspector-dietary-badge')).toHaveTextContent('VG');

    // One-click Release Seat in inspector releases declined guest's seat
    const releaseBtn = screen.getByRole('button', {
      name: /Release seat for declined guest Declined Cousin/i,
    });
    fireEvent.click(releaseBtn);
    expect(mockUnassignGuest).toHaveBeenCalledWith('g-declined-seated');

    // Clear Seats empties the table without deleting it
    const clearBtn = screen.getByTestId('clear-table-seats-button');
    fireEvent.click(clearBtn);
    expect(mockClearTableSeats).toHaveBeenCalledWith('table-1');

    // Undo button restores previous seat snapshot
    const undoBtn = screen.getByTestId('seating-undo-button');
    expect(undoBtn).not.toBeDisabled();
    fireEvent.click(undoBtn);
    expect(mockUndoLastBatchAction).toHaveBeenCalledTimes(1);
  });

  test('renders plus-one seats & meal summaries in Selected Table Inspector, landmark inspector state, and caterer/Avery export links', () => {
    const tableWithPlusOneMeals = {
      ...mockTable,
      capacity: 4,
      invitationCodes: [
        {
          id: 'g-party-insp',
          guestName: 'Leslie Knope',
          code: 'WAFFLES99',
          tableId: 'table-1',
          seatNumber: 1,
          plusOneSeatNumbers: [2],
          used: true,
          dietaryNotes: 'Nut-Free',
          extraFields: {
            attending: true,
            plusOneNames: ['Ben Wyatt'],
            mealSelections: [
              { attendeeName: 'Leslie Knope', mealOptionLabel: 'Belgian Waffles' },
              { attendeeName: 'Ben Wyatt', mealOptionLabel: 'Calzone' },
            ],
          },
        },
      ],
    };

    const landmarkDj = {
      id: 'lm-dj',
      name: 'DJ Entertainment',
      shape: 'dj' as const,
      capacity: 0,
      x: 320,
      y: 100,
      width: 120,
      height: 80,
      rotation: 0,
      invitationCodes: [],
    };

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [tableWithPlusOneMeals, landmarkDj],
      allGuests: tableWithPlusOneMeals.invitationCodes,
      unassignedGuests: [],
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    render(<SeatingChartAdminPage />);

    // Verify new caterer & Avery export toolbar links
    expect(screen.getByRole('link', { name: 'Meal Counts CSV' })).toHaveAttribute(
      'href',
      '/api/admin/seating/export?format=meals'
    );
    expect(screen.getByRole('link', { name: 'Place Cards PDF' })).toHaveAttribute(
      'href',
      '/api/admin/seating/export?format=place-cards'
    );
    expect(screen.getByRole('link', { name: 'Escort Cards PDF' })).toHaveAttribute(
      'href',
      '/api/admin/seating/export?format=escort-cards'
    );

    // Select guest table -> shows meal summary & inline plus-one seat row without exposing WAFFLES99
    fireEvent.click(screen.getByRole('button', { name: /Table 1 - Head Table, shape/i }));
    expect(screen.getByTestId('inspector-meal-summary')).toHaveTextContent(
      'Belgian Waffles: 1, Calzone: 1'
    );
    expect(screen.getByTestId('inspector-plus-one-seat')).toHaveTextContent('Ben Wyatt');
    expect(screen.getByTestId('inspector-plus-one-seat')).toHaveTextContent('Seat 2');
    expect(screen.queryByText('WAFFLES99')).not.toBeInTheDocument();

    // Select DJ landmark -> shows zero-capacity landmark inspector state
    fireEvent.click(
      screen.getByRole('button', { name: /DJ Entertainment, landmark DJ Booth, 0 seats/i })
    );
    expect(
      screen.getByText(/Room landmark fixture — drag or rotate to position on floorplan\./i)
    ).toBeInTheDocument();
  });

  test('prefixes all seating export toolbar links with NEXT_PUBLIC_BASE_PATH on subpath deployments', () => {
    const previousBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';
    try {
      render(<SeatingChartAdminPage />);

      expect(screen.getByRole('link', { name: 'Export Visual PDF' })).toHaveAttribute(
        'href',
        '/wedding_website/demo/api/admin/seating/export?format=pdf'
      );
      expect(screen.getByRole('link', { name: 'Export CSV' })).toHaveAttribute(
        'href',
        '/wedding_website/demo/api/admin/seating/export'
      );
      expect(screen.getByRole('link', { name: 'Meal Counts CSV' })).toHaveAttribute(
        'href',
        '/wedding_website/demo/api/admin/seating/export?format=meals'
      );
      expect(screen.getByRole('link', { name: 'Place Cards PDF' })).toHaveAttribute(
        'href',
        '/wedding_website/demo/api/admin/seating/export?format=place-cards'
      );
      expect(screen.getByRole('link', { name: 'Escort Cards PDF' })).toHaveAttribute(
        'href',
        '/wedding_website/demo/api/admin/seating/export?format=escort-cards'
      );
    } finally {
      if (previousBasePath === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = previousBasePath;
      }
    }
  });

  test('renders companion names, entrée selections, KIDS badges, and custom answers in table inspector', () => {
    const tableWithEnrichedGuest = {
      ...mockTable,
      capacity: 4,
      invitationCodes: [
        {
          id: 'g-enriched',
          guestName: 'Elena Gilbert',
          code: 'ELENA01',
          tableId: 'table-1',
          seatNumber: 1,
          used: true,
          dietaryNotes: null,
          extraFields: {
            attendanceStatus: 'attending',
            plusOneNames: ['Damon Salvatore', 'Bonnie Bennett'],
            dietaryTags: ['kids'],
            mealSummary:
              'Reception - Elena Gilbert: Herb Salmon; Bonnie Bennett: Kids Pasta (kids)',
            customAnswersSummary: 'Reception - Need shuttle?: Yes',
          },
        },
      ],
    };

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [tableWithEnrichedGuest],
      allGuests: tableWithEnrichedGuest.invitationCodes,
      unassignedGuests: [],
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    render(<SeatingChartAdminPage />);

    fireEvent.click(screen.getByRole('button', { name: /Table 1 - Head Table, shape/i }));

    expect(screen.getByTestId('inspector-companion-names')).toHaveTextContent(
      '+1: Damon Salvatore, Bonnie Bennett'
    );
    expect(screen.getByTestId('inspector-meal-selections')).toHaveTextContent('Herb Salmon');
    expect(screen.getByTestId('inspector-meal-selections')).toHaveTextContent('Kids Pasta');
    expect(screen.getByTestId('inspector-dietary-badge')).toHaveTextContent('KIDS');
    expect(screen.getByTestId('inspector-custom-answers')).toHaveTextContent(
      'Need shuttle?: Yes'
    );
  });

  it('prompts via alertdialog before deleting an occupied table from the inspector and shows party seat ranges', async () => {
    const mockClearTableSeats = jest.fn();
    const mockUndoLastBatchAction = jest.fn();
    const mockAssignGuestsToTable = jest.fn();

    const occupiedCoupleTable = {
      ...mockTable,
      capacity: 8,
      invitationCodes: [
        {
          id: 'g-couple-seated',
          guestName: 'Jordan Taylor',
          code: 'CPL10',
          tableId: 'table-1',
          seatNumber: 1,
          used: true,
          plusOneAllocations: 1,
          extraFields: {
            attending: true,
            plusOneCount: 1,
            plusOneNames: ['Morgan Taylor'],
          },
        },
      ],
    };

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [occupiedCoupleTable],
      allGuests: occupiedCoupleTable.invitationCodes,
      unassignedGuests: [],
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: mockAssignGuestsToTable,
      unassignGuest: mockUnassignGuest,
      clearTableSeats: mockClearTableSeats,
      undoLastBatchAction: mockUndoLastBatchAction,
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    render(<SeatingChartAdminPage />);

    // Select occupied table via single-click on Seat 1 dot (also opens Manage Seat modal)
    fireEvent.click(screen.getByLabelText('Seat 1: Jordan Taylor'));
    expect(mockUnassignGuest).not.toHaveBeenCalled();
    expect(await screen.findByRole('dialog', { name: /Manage .+ \(Seat 1\)/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /Manage .+ \(Seat 1\)/i })).not.toBeInTheDocument();
    });

    // Inspector shows 2 seated out of 8 capacity and Seats 1, 2 range with companion name
    expect(screen.getByText('(round, 8 capacity, 2 seated)')).toBeInTheDocument();
    expect(screen.getByText('Seats 1, 2: Jordan Taylor (+1: Morgan Taylor)')).toBeInTheDocument();

    // Clicking Delete Table on occupied table prompts for confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Delete Table' }));
    const confirmDialog = await screen.findByRole('alertdialog');
    expect(confirmDialog).toHaveTextContent(/2 seated guests will become unassigned/i);
    expect(mockDeleteTable).not.toHaveBeenCalled();

    // Cancel keeps the table
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(mockDeleteTable).not.toHaveBeenCalled();

    // Click Delete Table again and confirm
    fireEvent.click(screen.getByRole('button', { name: 'Delete Table' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      expect(mockDeleteTable).toHaveBeenCalledWith('table-1');
    });
  });

  test('supports single-pointer nudge controls and Place Table mode in Selected Table Inspector, clear search button, and Seat Household label-in-name', () => {
    const householdGuests = [
      {
        id: 'hh-1',
        guestName: 'Clara Oswald',
        code: 'HH01',
        householdName: 'Oswald Family',
        tableId: null,
        seatNumber: null,
        used: true,
        extraFields: { attending: true },
      },
      {
        id: 'hh-2',
        guestName: 'Danny Pink',
        code: 'HH02',
        householdName: 'Oswald Family',
        tableId: null,
        seatNumber: null,
        used: true,
        extraFields: { attending: true },
      },
    ];

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [mockTable],
      allGuests: householdGuests,
      unassignedGuests: householdGuests,
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    render(<SeatingChartAdminPage />);

    // WCAG 2.5.3 Label in Name: Seat Household accessible name starts with visible text "Seat Household"
    const seatHouseholdBtn = screen.getByRole('button', { name: /^Seat Household/i });
    expect(seatHouseholdBtn).toHaveAccessibleName('Seat Household for Oswald Family (2 guests)');

    // Global guest search input & >=24x24px clear button
    const searchInput = screen.getByLabelText(/Search all guests across floorplan and unassigned list/i);
    fireEvent.change(searchInput, { target: { value: 'Clara' } });
    const clearBtn = screen.getByRole('button', { name: 'Clear search query' });
    expect(clearBtn.className).toContain('!h-7');
    expect(clearBtn.className).toContain('!w-7');
    fireEvent.click(clearBtn);
    expect((searchInput as HTMLInputElement).value).toBe('');

    // Select table to reveal both floating and inspector position controls
    const tableNode = screen.getByRole('button', { name: /Table 1 - Head Table, shape round/i });
    fireEvent.click(tableNode);

    const inspectorControls = screen.getByTestId('inspector-position-controls');
    expect(within(inspectorControls).getByTestId('inspector-coordinates')).toHaveTextContent('X: 100, Y: 100');

    // Single-pointer directional nudges from Inspector summary bar (clamped at seat-safe 36px near border)
    fireEvent.click(within(inspectorControls).getByRole('button', { name: 'Nudge Table 1 - Head Table right' }));
    expect(mockUpdateTablePosition).toHaveBeenCalledWith('table-1', 120, 100);
    fireEvent.click(within(inspectorControls).getByRole('button', { name: 'Nudge Table 1 - Head Table down' }));
    expect(mockUpdateTablePosition).toHaveBeenCalledWith('table-1', 100, 120);

    // Toggle Place Table mode via pressed state and Escape to exit cleanly
    const placeBtn = within(inspectorControls).getByRole('button', { name: /^Place Table/i });
    expect(placeBtn).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(placeBtn);
    expect(placeBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(placeBtn).toHaveAttribute('aria-pressed', 'false');
  });

  test('clamps inspector directional nudges to rotated seat-safe minimum bounds for guest tables and 0px for landmarks', () => {
    const borderGuestTable = {
      ...mockTable,
      id: 'table-border',
      name: 'Border Guest Table',
      x: 42,
      y: 42,
      width: 120,
      height: 120,
      rotation: 0,
    };
    const borderLandmark = {
      id: 'lm-border',
      name: 'Border Stage',
      shape: 'dj' as const,
      capacity: 0,
      x: 8,
      y: 8,
      width: 140,
      height: 80,
      rotation: 0,
      invitationCodes: [],
    };

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [borderGuestTable, borderLandmark],
      allGuests: [],
      unassignedGuests: [],
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    render(<SeatingChartAdminPage />);

    fireEvent.click(screen.getByRole('button', { name: /Border Guest Table, shape round/i }));
    const guestControls = screen.getByTestId('inspector-position-controls');
    fireEvent.click(within(guestControls).getByRole('button', { name: 'Nudge Border Guest Table left' }));
    expect(mockUpdateTablePosition).toHaveBeenCalledWith('table-border', 36, 42);
    fireEvent.click(within(guestControls).getByRole('button', { name: 'Nudge Border Guest Table up' }));
    expect(mockUpdateTablePosition).toHaveBeenCalledWith('table-border', 42, 36);

    fireEvent.click(screen.getByRole('button', { name: /Border Stage, landmark DJ Booth/i }));
    const landmarkControls = screen.getByTestId('inspector-position-controls');
    fireEvent.click(within(landmarkControls).getByRole('button', { name: 'Nudge Border Stage left' }));
    expect(mockUpdateTablePosition).toHaveBeenCalledWith('lm-border', 0, 8);
    fireEvent.click(within(landmarkControls).getByRole('button', { name: 'Nudge Border Stage up' }));
    expect(mockUpdateTablePosition).toHaveBeenCalledWith('lm-border', 8, 0);
  });

  test('preserves FloorplanCanvas callback references across parent renders, skips resolveSeatAssignments when no guest declined, and re-renders 0 PrintableFloorplan cards on selection/search/geometry updates', () => {
    const seatedTables = [
      {
        ...mockTable,
        id: 'table-1',
        name: 'Table 1',
        capacity: 6,
        invitationCodes: [
          {
            id: 'g-attending-1',
            guestName: 'Attending One',
            code: 'ATT01',
            tableId: 'table-1',
            seatNumber: 1,
            used: true,
            dietaryNotes: 'Vegan',
            extraFields: { attending: true },
          },
        ],
      },
      {
        ...mockTable,
        id: 'table-2',
        name: 'Table 2',
        x: 320,
        y: 120,
        capacity: 6,
        invitationCodes: [
          {
            id: 'g-attending-2',
            guestName: 'Attending Two',
            code: 'ATT02',
            tableId: 'table-2',
            seatNumber: 1,
            used: true,
            dietaryNotes: 'Gluten-Free',
            extraFields: { attending: true },
          },
        ],
      },
    ];

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: seatedTables,
      allGuests: [...seatedTables[0].invitationCodes, ...seatedTables[1].invitationCodes],
      unassignedGuests: [mockGuest],
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    const resolveSeatSpy = resolveSeatAssignments as jest.Mock;
    const matchDietarySpy = matchDietaryCategory as jest.Mock;

    const { rerender } = render(<SeatingChartAdminPage />);

    // Guarded declinedSeatedGuests skips resolveSeatAssignments when zero seated guests declined
    expect(resolveSeatSpy).toHaveBeenCalledTimes(0);
    expect(matchDietarySpy.mock.calls.length).toBeGreaterThan(0);
    expect(recordedFloorplanProps.length).toBe(1);
    const initialFloorplanProps = recordedFloorplanProps[0];

    // Opening Add Table modal in SeatingChartClient does NOT re-render memoized FloorplanCanvas or PrintableFloorplan cards
    matchDietarySpy.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Add Table/i }));
    expect(recordedFloorplanProps.length).toBe(1);
    expect(matchDietarySpy).toHaveBeenCalledTimes(0);

    // Close modal via Escape
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(recordedFloorplanProps.length).toBe(1);

    // Selecting Table 1 updates selectedTableId on FloorplanCanvas while keeping all callback props referentially identical
    matchDietarySpy.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /^Table 1, shape round/i }));
    const afterSelectProps = recordedFloorplanProps[recordedFloorplanProps.length - 1];
    expect(afterSelectProps.selectedTableId).toBe('table-1');
    expect(afterSelectProps.onSelectTable).toBe(initialFloorplanProps.onSelectTable);
    expect(afterSelectProps.onOpenSeatAssignModal).toBe(initialFloorplanProps.onOpenSeatAssignModal);
    expect(afterSelectProps.onAddTable).toBe(initialFloorplanProps.onAddTable);
    expect(afterSelectProps.onPlacementModeChange).toBe(initialFloorplanProps.onPlacementModeChange);
    expect(afterSelectProps.onUpdateTablePosition).toBe(initialFloorplanProps.onUpdateTablePosition);
    expect(afterSelectProps.onUpdateTableRotation).toBe(initialFloorplanProps.onUpdateTableRotation);
    expect(afterSelectProps.onDropGuestOnTable).toBe(initialFloorplanProps.onDropGuestOnTable);
    expect(afterSelectProps.onUnassignGuest).toBe(initialFloorplanProps.onUnassignGuest);

    // Typing a search query re-renders 0 PrintableFloorplan table cards and 0 FloorplanCanvas seat assignments
    matchDietarySpy.mockClear();
    const searchInput = screen.getByLabelText(/Search all guests across floorplan and unassigned list/i);
    fireEvent.change(searchInput, { target: { value: 'Attending One' } });
    expect(matchDietarySpy).toHaveBeenCalledTimes(0);

    // Updating table position and rotation re-renders 0 PrintableFloorplan cards and 0 FloorplanTableNode seat maps
    const movedTables = [
      { ...seatedTables[0], x: 240, y: 200, rotation: 90 },
      seatedTables[1],
    ];
    (useSeatingState as jest.Mock).mockReturnValue({
      tables: movedTables,
      allGuests: [...seatedTables[0].invitationCodes, ...seatedTables[1].invitationCodes],
      unassignedGuests: [mockGuest],
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    matchDietarySpy.mockClear();
    rerender(<SeatingChartAdminPage />);
    // Table 1 is selected in Inspector, whose memo is scoped to [selectedTableCodes, selectedTableCapacity, selectedTableIsLandmark]
    // so neither FloorplanCanvas, PrintableFloorplan, nor Selected Table Inspector re-parses any party or dietary badge!
    expect(matchDietarySpy).toHaveBeenCalledTimes(0);
    expect(resolveSeatSpy).toHaveBeenCalledTimes(0);
  });

  it('lists seated guests grouped by table in <select name="guestId"> when unassignedGuests is empty and subtracts moving party size for same-table moves', async () => {
    const sameTableCouple = {
      id: 'g-same-couple',
      guestName: 'Harper Chen',
      code: 'HARPER1',
      tableId: 'table-1',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      plusOneAllocations: 1,
      used: true,
      isSample: false,
      extraFields: {
        attending: true,
        plusOneCount: 1,
        plusOneNames: ['Kai Chen'],
      },
    };
    const otherTableSolo = {
      id: 'g-other-solo',
      guestName: 'Lucas Reed',
      code: 'LUCAS1',
      tableId: 'table-2',
      seatNumber: 1,
      used: true,
      isSample: false,
      extraFields: { attending: true },
    };

    const tablesWithSeated = [
      {
        id: 'table-1',
        name: 'Table 1 - Magnolia',
        shape: 'round' as const,
        capacity: 3,
        x: 100,
        y: 100,
        width: 120,
        height: 120,
        rotation: 0,
        isSample: false,
        invitationCodes: [sameTableCouple],
      },
      {
        id: 'table-2',
        name: 'Table 2 - Cedar',
        shape: 'round' as const,
        capacity: 4,
        x: 320,
        y: 100,
        width: 120,
        height: 120,
        rotation: 0,
        isSample: false,
        invitationCodes: [otherTableSolo],
      },
    ];

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: tablesWithSeated,
      allGuests: [sameTableCouple, otherTableSolo],
      unassignedGuests: [],
      hiddenSampleTableCount: 2,
      hiddenSampleGuestCount: 6,
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: jest.fn(),
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    const { container } = render(<SeatingChartAdminPage />);

    // Compact sample banner is displayed with hidden counts
    const banner = screen.getByTestId('seating-sample-data-banner');
    expect(banner).toHaveTextContent(
      'Sample records hidden: 2 sample tables and 6 sample guests are excluded from live seating, auto-assign, and caterer exports.'
    );
    expect(within(banner).getByRole('button', { name: 'Purge Sample Data' })).toBeInTheDocument();

    // Click empty Seat 3 on Table 1 (where unassignedGuests is empty and raw openSeats is 1, but Harper Chen's 2-person party is on the same table!)
    const emptySeat3Btn = container.querySelector(
      'button[data-table-id="table-1"][data-seat-number="3"]'
    ) as HTMLButtonElement;
    fireEvent.click(emptySeat3Btn);

    const dialog = await screen.findByRole('dialog');
    const selectEl = within(dialog).getByLabelText('Select Guest') as HTMLSelectElement;
    expect(selectEl).toHaveAttribute('name', 'guestId');

    const optgroups = Array.from(selectEl.querySelectorAll('optgroup')).map((og) => og.label);
    expect(optgroups).toEqual(['Table 1 - Magnolia (Same Table)', 'Table 2 - Cedar (Move Seated)']);

    const sameTableOption = Array.from(selectEl.options).find(
      (opt) => opt.value === 'g-same-couple'
    );
    expect(sameTableOption).toBeDefined();
    expect(sameTableOption?.disabled).toBe(false);

    fireEvent.change(selectEl, { target: { value: 'g-other-solo' } });
    fireEvent.submit(selectEl.closest('form')!);

    expect(mockAssignGuestToTable).toHaveBeenCalledWith('g-other-solo', 'table-1', 3);
  });

  test('opens Manage Seat modal on occupied companion chair via keyboard Enter, swaps chairs atomically, announces via LiveStatusRegion, and renders split-household badges in SelectedTableInspector', async () => {
    const mockAssignGuestToTable = jest.fn().mockResolvedValue(true);
    const mockUnassignGuest = jest.fn().mockResolvedValue(true);

    const coupleGuest = {
      id: 'g-couple',
      code: 'CPL01',
      guestName: 'Elena Rostova',
      tableId: 'table-1',
      seatNumber: 1,
      plusOneSeatNumbers: [2],
      plusOneAllocations: 1,
      used: true,
      isSample: false,
      partyTags: [],
      extraFields: { attending: true },
      members: [
        { id: 'm-elena', fullName: 'Elena Rostova', role: 'PRIMARY', displayOrder: 0, seatNumber: 1, tags: [] },
        { id: 'm-claire', fullName: 'Claire Bennett', role: 'PARTNER', displayOrder: 1, seatNumber: 2, dietaryNotes: 'Nut allergy', tags: [] },
      ],
    };

    const marcusGuest = {
      id: 'g-marcus',
      code: 'MC01',
      guestName: 'Marcus Cole',
      tableId: 'table-1',
      seatNumber: 5,
      plusOneSeatNumbers: [],
      plusOneAllocations: 0,
      used: true,
      isSample: false,
      partyTags: [],
      extraFields: { attending: true },
      members: [
        { id: 'm-marcus', fullName: 'Marcus Cole', role: 'PRIMARY', displayOrder: 0, seatNumber: 5, tags: [] },
      ],
    };

    const splitSeatedGuest = {
      id: 'g-split',
      code: 'PATEL1',
      guestName: 'Rohan Patel',
      householdName: 'Patel Family',
      tableId: 'table-1',
      seatNumber: 6,
      plusOneSeatNumbers: [7],
      plusOneAllocations: 2,
      used: true,
      isSample: false,
      partyTags: [],
      extraFields: { attending: true },
      members: [
        { id: 'm-rohan', fullName: 'Rohan Patel', role: 'PRIMARY', displayOrder: 0, seatNumber: null, dietaryNotes: 'Gluten free', tags: [] },
        { id: 'm-maya', fullName: 'Maya Patel', role: 'PARTNER', displayOrder: 1, seatNumber: 6, dietaryNotes: 'Peanut allergy, dairy-free', tags: [] },
        { id: 'm-aarav', fullName: 'Aarav Patel', role: 'CHILD', displayOrder: 2, seatNumber: 7, tags: ['Kids meal'] },
      ],
      subEventRsvps: [
        {
          id: 'rsvp-1',
          subEventId: 'ev-1',
          status: 'attending',
          memberRsvps: [
            { householdMemberId: 'm-rohan', status: 'declined' },
            { householdMemberId: 'm-maya', status: 'attending' },
            { householdMemberId: 'm-aarav', status: 'attending' },
          ],
        },
      ],
    };

    const tables = [
      {
        id: 'table-1',
        name: 'Table 1',
        shape: 'round' as const,
        capacity: 8,
        x: 100,
        y: 100,
        width: 120,
        height: 120,
        rotation: 0,
        isSample: false,
        invitationCodes: [coupleGuest, marcusGuest, splitSeatedGuest],
      },
      {
        id: 'table-2',
        name: 'Table 2',
        shape: 'round' as const,
        capacity: 8,
        x: 340,
        y: 100,
        width: 120,
        height: 120,
        rotation: 0,
        isSample: false,
        invitationCodes: [],
      },
    ];

    (useSeatingState as jest.Mock).mockReturnValue({
      tables,
      allGuests: [coupleGuest, marcusGuest, splitSeatedGuest],
      unassignedGuests: [],
      hiddenSampleTableCount: 0,
      hiddenSampleGuestCount: 0,
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: jest.fn(),
      saveTable: jest.fn(),
      deleteTable: jest.fn(),
      updateTablePosition: jest.fn(),
      updateTableRotation: jest.fn(),
    });

    const { container } = render(<SeatingChartAdminPage />);

    // Select Table 1 to inspect split-household chip
    fireEvent.click(screen.getByRole('button', { name: /Table 1, shape round/i }));
    const chips = screen.getAllByTestId('inspector-guest-chip');
    const patelChip = chips.find((el) => el.textContent?.includes('Maya Patel'));
    expect(patelChip).toBeDefined();
    expect(patelChip?.textContent).not.toContain('Rohan Patel');
    expect(patelChip?.textContent).toContain('NF');
    expect(patelChip?.textContent).toContain('DF');
    expect(patelChip?.textContent).toContain('KIDS');

    // Open Manage Seat modal on occupied companion chair (Seat 2: Claire Bennett) via Enter key
    const seat2Btn = container.querySelector(
      'button[data-table-id="table-1"][data-seat-number="2"]'
    ) as HTMLButtonElement;
    fireEvent.keyDown(seat2Btn, { key: 'Enter' });

    const dialog = await screen.findByRole('dialog', { name: 'Manage Table 1 (Seat 2)' });
    expect(within(dialog).getByTestId('manage-seat-subtitle')).toHaveTextContent(
      /Claire Bennett · Partner · NF/i
    );

    // Select Seat 5 — Swap with Marcus Cole
    const targetSeatSelect = within(dialog).getByLabelText('Target Seat or Swap') as HTMLSelectElement;
    fireEvent.change(targetSeatSelect, { target: { value: '5' } });
    expect(within(dialog).getByTestId('manage-seat-helper-note')).toHaveTextContent(
      /Swapping exchanges Seat 2 \(Claire Bennett\) and Seat 5 \(Marcus Cole\) immediately\./i
    );

    fireEvent.click(within(dialog).getByRole('button', { name: 'Swap Seats' }));

    expect(mockAssignGuestToTable).toHaveBeenCalledWith('g-couple', 'table-1', 5, {
      scope: 'attendee',
      memberId: 'm-claire',
      companionIndex: 0,
      swapWithSeatNumber: 5,
    });

    // LiveStatusRegion announces the swap
    const statusRegions = screen.getAllByRole('status');
    expect(
      statusRegions.some((r) =>
        /Swapped Seat 2 \(Claire Bennett\) with Seat 5 \(Marcus Cole\) at Table 1\./i.test(
          r.textContent || ''
        )
      )
    ).toBe(true);
  });

  test('renders polite role="status" for loading banner and assertive role="alert" for error banner with zero axe violations', async () => {
    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [],
      allGuests: [],
      unassignedGuests: [],
      isLoading: true,
      errorMsg: 'Failed to load floorplan data.',
      assignGuestToTable: mockAssignGuestToTable,
      unassignGuest: mockUnassignGuest,
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    const { container } = render(<SeatingChartAdminPage />);

    const loadingStatus = screen
      .getAllByRole('status')
      .find((el) => /Loading floorplan tables and guest list\.\.\./i.test(el.textContent || ''));
    expect(loadingStatus).toBeDefined();
    expect(loadingStatus).toHaveAttribute('aria-live', 'polite');
    expect(loadingStatus).toHaveAttribute('aria-atomic', 'true');
    expect(loadingStatus).not.toHaveClass('sr-only');

    const errorAlert = screen.getByRole('alert');
    expect(errorAlert).toHaveTextContent('Failed to load floorplan data.');
    expect(errorAlert).toHaveAttribute('aria-live', 'assertive');
    expect(errorAlert).toHaveAttribute('aria-atomic', 'true');
    expect(errorAlert).not.toHaveClass('sr-only');

    expect(await axe(container)).toHaveNoViolations();
  });

  test('unlocks cross-table Target Table selection and Unassign Attendee in Manage Seat dialog for single attendee scope', async () => {
    const riveraGuest = {
      id: 'g-rivera',
      guestName: 'Elena Rivera',
      code: 'RIV26',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2, 3],
      plusOneAllocations: 2,
      members: [
        { id: 'm-elena', firstName: 'Elena', lastName: 'Rivera', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-mateo', firstName: 'Mateo', lastName: 'Rivera', fullName: 'Mateo Rivera', role: 'adult', displayOrder: 1, tableId: 'tbl-4', seatNumber: 2 },
        { id: 'm-lucas', firstName: 'Lucas', lastName: 'Rivera', fullName: 'Lucas Rivera', role: 'child', displayOrder: 2, tableId: 'tbl-4', seatNumber: 3 },
      ],
      subEventRsvps: [
        {
          id: 'rsvp-riv',
          subEventId: 'se-1',
          status: 'attending',
          plusOneCount: 2,
          memberRsvps: [
            { householdMemberId: 'm-elena', status: 'attending' },
            { householdMemberId: 'm-mateo', status: 'attending' },
            { householdMemberId: 'm-lucas', status: 'attending' },
          ],
        },
      ],
    };

    const table4 = {
      id: 'tbl-4',
      name: 'Table 4',
      shape: 'round' as const,
      capacity: 8,
      x: 100,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      invitationCodes: [riveraGuest],
    };
    const kidsTable = {
      id: 'tbl-kids',
      name: 'Kids Table',
      shape: 'round' as const,
      capacity: 2,
      x: 320,
      y: 100,
      width: 100,
      height: 100,
      rotation: 0,
      invitationCodes: [
        {
          id: 'g-mia',
          guestName: 'Mia Chen',
          code: 'MIA01',
          used: true,
          tableId: 'tbl-kids',
          seatNumber: 1,
          members: [
            { id: 'm-mia', firstName: 'Mia', lastName: 'Chen', fullName: 'Mia Chen', role: 'child', displayOrder: 0, tableId: 'tbl-kids', seatNumber: 1 },
          ],
        },
      ],
    };

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [table4, kidsTable],
      allGuests: [riveraGuest, ...kidsTable.invitationCodes],
      unassignedGuests: [],
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    const { container } = render(<SeatingChartAdminPage />);

    // Open Manage Seat modal for Lucas Rivera at Table 4, Seat 3
    const seat3Btn = container.querySelector(
      'button[data-table-id="tbl-4"][data-seat-number="3"]'
    ) as HTMLButtonElement;
    fireEvent.keyDown(seat3Btn, { key: 'Enter' });

    const dialog = await screen.findByRole('dialog', { name: 'Manage Table 4 (Seat 3)' });
    // Attendee-only scope is selected by default for companion seat
    expect(within(dialog).getByRole('button', { name: /Unassign Attendee/i })).toBeInTheDocument();

    // Kids Table (1/2 seated, only 1 open seat) is ENABLED in attendee scope
    const targetTableSelect = within(dialog).getByLabelText(/Target Table/i);
    const kidsOption = within(dialog).getByRole('option', { name: /Kids Table \(1\/2 seated\)/i });
    expect(kidsOption).not.toBeDisabled();

    // Select Kids Table and Seat 2 — Empty
    fireEvent.change(targetTableSelect, { target: { value: 'tbl-kids' } });
    expect(
      within(dialog).getByText(/Other household members keep their current assignments\./i)
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /Move Seat/i }));
    expect(mockAssignGuestToTable).toHaveBeenCalledWith('g-rivera', 'tbl-kids', 2, {
      scope: 'attendee',
      memberId: 'm-lucas',
      companionIndex: 1,
    });

    // Re-open Manage Seat modal and verify Unassign Attendee passes attendee scope
    fireEvent.keyDown(seat3Btn, { key: 'Enter' });
    const dialog2 = await screen.findByRole('dialog', { name: 'Manage Table 4 (Seat 3)' });
    fireEvent.click(within(dialog2).getByRole('button', { name: /Unassign Attendee/i }));
    expect(mockUnassignGuest).toHaveBeenCalledWith('g-rivera', {
      scope: 'attendee',
      memberId: 'm-lucas',
      companionIndex: 1,
    });
  });

  test('keeps full destination table selectable in Manage Seat for cross-table attendee swap and resets when switching to household scope', async () => {
    const riveraGuest = {
      id: 'g-rivera',
      guestName: 'Elena Rivera',
      code: 'RIV26',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [2, 3],
      plusOneAllocations: 2,
      members: [
        { id: 'm-elena', firstName: 'Elena', lastName: 'Rivera', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-mateo', firstName: 'Mateo', lastName: 'Rivera', fullName: 'Mateo Rivera', role: 'adult', displayOrder: 1, tableId: 'tbl-4', seatNumber: 2 },
        { id: 'm-lucas', firstName: 'Lucas', lastName: 'Rivera', fullName: 'Lucas Rivera', role: 'child', displayOrder: 2, tableId: 'tbl-4', seatNumber: 3 },
      ],
      subEventRsvps: [
        {
          id: 'rsvp-riv',
          subEventId: 'se-1',
          status: 'attending',
          plusOneCount: 2,
          memberRsvps: [
            { householdMemberId: 'm-elena', status: 'attending' },
            { householdMemberId: 'm-mateo', status: 'attending' },
            { householdMemberId: 'm-lucas', status: 'attending' },
          ],
        },
      ],
    };

    const miaGuest = {
      id: 'g-mia',
      guestName: 'Mia Chen',
      code: 'MIA01',
      used: true,
      tableId: 'tbl-full',
      seatNumber: 1,
      members: [
        { id: 'm-mia', firstName: 'Mia', lastName: 'Chen', fullName: 'Mia Chen', role: 'child', displayOrder: 0, tableId: 'tbl-full', seatNumber: 1 },
      ],
    };
    const leoGuest = {
      id: 'g-leo',
      guestName: 'Leo Park',
      code: 'LEO01',
      used: true,
      tableId: 'tbl-full',
      seatNumber: 2,
      members: [
        { id: 'm-leo', firstName: 'Leo', lastName: 'Park', fullName: 'Leo Park', role: 'child', displayOrder: 0, tableId: 'tbl-full', seatNumber: 2 },
      ],
    };

    const table4 = {
      id: 'tbl-4',
      name: 'Table 4',
      shape: 'round' as const,
      capacity: 8,
      x: 100,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      invitationCodes: [riveraGuest],
    };
    const fullKidsTable = {
      id: 'tbl-full',
      name: 'Kids Table',
      shape: 'round' as const,
      capacity: 2,
      x: 320,
      y: 100,
      width: 100,
      height: 100,
      rotation: 0,
      invitationCodes: [miaGuest, leoGuest],
    };

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [table4, fullKidsTable],
      allGuests: [riveraGuest, miaGuest, leoGuest],
      unassignedGuests: [],
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    const { container } = render(<SeatingChartAdminPage />);

    // Open Manage Seat modal for Lucas Rivera at Table 4, Seat 3
    const seat3Btn = container.querySelector(
      'button[data-table-id="tbl-4"][data-seat-number="3"]'
    ) as HTMLButtonElement;
    fireEvent.keyDown(seat3Btn, { key: 'Enter' });

    const dialog = await screen.findByRole('dialog', { name: 'Manage Table 4 (Seat 3)' });
    const targetTableSelect = within(dialog).getByLabelText(/Target Table/i) as HTMLSelectElement;

    // Full Kids Table (2/2 seated) remains enabled as swap-only in attendee scope
    const fullKidsOption = within(dialog).getByRole('option', {
      name: /Kids Table \(2\/2 seated\) \(swap only\)/i,
    });
    expect(fullKidsOption).not.toBeDisabled();

    // Select full Kids Table and verify only swap options are offered
    fireEvent.change(targetTableSelect, { target: { value: 'tbl-full' } });
    const targetSeatSelect = within(dialog).getByLabelText(/Target Seat or Swap/i) as HTMLSelectElement;
    const seatOptionLabels = Array.from(targetSeatSelect.options).map((o) => o.textContent);
    expect(seatOptionLabels).toEqual([
      'Seat 1 — Swap with Mia Chen',
      'Seat 2 — Swap with Leo Park',
    ]);

    // Switching to Entire household resets target table back to Table 4 and disables full Kids Table
    fireEvent.click(within(dialog).getByRole('button', { name: /Entire household \(3 seats\)/i }));
    expect(targetTableSelect.value).toBe('tbl-4');
    expect(
      within(dialog).getByRole('option', {
        name: /Kids Table \(2\/2 seated\) \(insufficient open seats\)/i,
      })
    ).toBeDisabled();

    // Switch back to This attendee only, select full Kids Table, choose Seat 2 (Leo Park), and submit swap
    fireEvent.click(within(dialog).getByRole('button', { name: /This attendee only/i }));
    fireEvent.change(targetTableSelect, { target: { value: 'tbl-full' } });
    fireEvent.change(targetSeatSelect, { target: { value: '2' } });
    expect(within(dialog).getByTestId('manage-seat-helper-note')).toHaveTextContent(
      /Swapping exchanges Table 4, Seat 3 \(Lucas Rivera\) and Kids Table, Seat 2 \(Leo Park\) immediately\./i
    );

    fireEvent.click(within(dialog).getByRole('button', { name: /Swap Seats/i }));
    expect(mockAssignGuestToTable).toHaveBeenCalledWith('g-rivera', 'tbl-full', 2, {
      scope: 'attendee',
      memberId: 'm-lucas',
      companionIndex: 1,
      swapWithSeatNumber: 2,
    });
  });

  test('describes only the moved attendee when previewing a cross-table move for a split household with an unassigned member', async () => {
    const splitRiveraGuest = {
      id: 'g-rivera-split',
      guestName: 'Elena Rivera',
      code: 'RIV27',
      used: true,
      tableId: 'tbl-4',
      seatNumber: 1,
      plusOneSeatNumbers: [],
      plusOneAllocations: 2,
      members: [
        { id: 'm-elena', firstName: 'Elena', lastName: 'Rivera', fullName: 'Elena Rivera', role: 'primary', displayOrder: 0, tableId: 'tbl-4', seatNumber: 1 },
        { id: 'm-mateo', firstName: 'Mateo', lastName: 'Rivera', fullName: 'Mateo Rivera', role: 'adult', displayOrder: 1, tableId: 'tbl-5', seatNumber: 1 },
        { id: 'm-lucas', firstName: 'Lucas', lastName: 'Rivera', fullName: 'Lucas Rivera', role: 'child', displayOrder: 2, tableId: null, seatNumber: null },
      ],
      subEventRsvps: [
        {
          id: 'rsvp-riv-split',
          subEventId: 'se-1',
          status: 'attending',
          plusOneCount: 2,
          memberRsvps: [
            { householdMemberId: 'm-elena', status: 'attending' },
            { householdMemberId: 'm-mateo', status: 'attending' },
            { householdMemberId: 'm-lucas', status: 'attending' },
          ],
        },
      ],
    };

    const table4 = {
      id: 'tbl-4',
      name: 'Table 4',
      shape: 'round' as const,
      capacity: 6,
      x: 100,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      invitationCodes: [splitRiveraGuest],
    };
    const table5 = {
      id: 'tbl-5',
      name: 'Table 5',
      shape: 'round' as const,
      capacity: 6,
      x: 260,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      invitationCodes: [splitRiveraGuest],
    };
    const kidsTable = {
      id: 'tbl-kids',
      name: 'Kids Table',
      shape: 'round' as const,
      capacity: 4,
      x: 420,
      y: 100,
      width: 100,
      height: 100,
      rotation: 0,
      invitationCodes: [],
    };

    (useSeatingState as jest.Mock).mockReturnValue({
      tables: [table4, table5, kidsTable],
      allGuests: [splitRiveraGuest],
      unassignedGuests: [splitRiveraGuest],
      isLoading: false,
      errorMsg: null,
      canUndo: false,
      undoLabel: null,
      assignGuestToTable: mockAssignGuestToTable,
      assignGuestsToTable: jest.fn(),
      unassignGuest: mockUnassignGuest,
      clearTableSeats: jest.fn(),
      undoLastBatchAction: jest.fn(),
      applyAutoAssignResult: mockApplyAutoAssignResult,
      saveTable: mockSaveTable,
      deleteTable: mockDeleteTable,
      updateTablePosition: mockUpdateTablePosition,
      updateTableRotation: mockUpdateTableRotation,
    });

    const { container } = render(<SeatingChartAdminPage />);

    // Open Manage Seat for Elena Rivera at Table 4, Seat 1
    const seat1Btn = container.querySelector(
      'button[data-table-id="tbl-4"][data-seat-number="1"]'
    ) as HTMLButtonElement;
    fireEvent.keyDown(seat1Btn, { key: 'Enter' });

    const dialog = await screen.findByRole('dialog', { name: 'Manage Table 4 (Seat 1)' });
    fireEvent.click(within(dialog).getByRole('button', { name: /This attendee only/i }));

    const targetTableSelect = within(dialog).getByLabelText(/Target Table/i) as HTMLSelectElement;
    fireEvent.change(targetTableSelect, { target: { value: 'tbl-kids' } });

    const helperNote = within(dialog).getByTestId('manage-seat-helper-note');
    expect(helperNote).toHaveTextContent(
      'Moves Elena Rivera from Table 4, Seat 1 to Seat 2 at Kids Table. Other household members keep their current assignments.'
    );
    expect(helperNote).not.toHaveTextContent(/stay at Table 4/i);
  });
});
