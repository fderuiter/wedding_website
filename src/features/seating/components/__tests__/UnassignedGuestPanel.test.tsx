import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { UnassignedGuestPanel } from '../UnassignedGuestPanel';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { SeatingTableDTO } from '../../schemas';
import { InvitationCodeDTO } from '@/features/registry';
import { createMockInvitationCode } from '@/testing/factories/registryFactory';

expect.extend(toHaveNoViolations);

if (typeof window !== 'undefined' && typeof window.PointerEvent === 'undefined') {
  class JSDOMPointerEvent extends MouseEvent {
    pointerId: number;
    pointerType: string;

    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 0;
      this.pointerType = params.pointerType ?? '';
    }
  }
  window.PointerEvent = JSDOMPointerEvent as unknown as typeof PointerEvent;
}

describe('UnassignedGuestPanel quick-assign modal component', () => {
  const mockUnassignedGuests: InvitationCodeDTO[] = [
    createMockInvitationCode({
      id: 'guest-1',
      code: 'GUEST1',
      guestName: 'Jane Doe',
      used: false,
      plusOneAllocations: 1,
    }),
    createMockInvitationCode({
      id: 'guest-2',
      code: 'GUEST2',
      guestName: 'John Smith',
      used: false,
      plusOneAllocations: 0,
    }),
  ];

  const mockTables: SeatingTableDTO[] = [
    {
      id: 'table-1',
      name: 'Table 1',
      shape: 'round',
      capacity: 8,
      x: 0,
      y: 0,
      width: 120,
      height: 120,
      rotation: 0,
      isSample: false,
      invitationCodes: [],
    },
    {
      id: 'table-2',
      name: 'Table 2',
      shape: 'round',
      capacity: 8,
      x: 100,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      isSample: false,
      invitationCodes: [],
    },
  ];

  const defaultProps = {
    unassignedGuests: mockUnassignedGuests,
    tables: mockTables,
    onAssignGuestToTable: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('opens quick-assign modal with role="dialog", aria-modal="true", and matching aria-labelledby when Assign is clicked', () => {
    render(<UnassignedGuestPanel {...defaultProps} />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    const assignBtns = screen.getAllByRole('button', { name: /assign/i });
    fireEvent.click(assignBtns[0]);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();

    const heading = screen.getByText('Assign Jane Doe');
    expect(heading).toHaveAttribute('id', labelledBy);
  });

  test('places focus on the table select dropdown when quick-assign modal opens', () => {
    render(<UnassignedGuestPanel {...defaultProps} />);

    const assignBtns = screen.getAllByRole('button', { name: /assign/i });
    fireEvent.click(assignBtns[0]);

    const tableSelect = screen.getByLabelText(/select reception table/i);
    expect(tableSelect).toHaveFocus();
  });

  test('closes quick-assign modal when pressing Escape key', async () => {
    render(<UnassignedGuestPanel {...defaultProps} />);

    const assignBtns = screen.getAllByRole('button', { name: /assign/i });
    fireEvent.click(assignBtns[0]);

    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  test('restores focus to Assign button when modal closes via Cancel button', async () => {
    render(<UnassignedGuestPanel {...defaultProps} />);

    const assignBtns = screen.getAllByRole('button', { name: /assign/i });
    const firstAssignBtn = assignBtns[0];
    firstAssignBtn.focus();
    fireEvent.click(firstAssignBtn);

    expect(screen.getByRole('dialog')).toBeInTheDocument();

    const cancelBtn = screen.getByRole('button', { name: /cancel/i });
    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(document.activeElement).toBe(firstAssignBtn);
  });

  test('calls onAssignGuestToTable and closes modal when submitting quick-assign form', async () => {
    render(<UnassignedGuestPanel {...defaultProps} />);

    const assignBtns = screen.getAllByRole('button', { name: /assign/i });
    fireEvent.click(assignBtns[0]);

    const confirmBtn = screen.getByRole('button', { name: /confirm assignment/i });
    fireEvent.click(confirmBtn);

    expect(defaultProps.onAssignGuestToTable).toHaveBeenCalledWith('guest-1', 'table-1');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('Auto-Assign All button', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    test('renders "Auto-Assign All" button when unassigned guests exist', () => {
      render(<UnassignedGuestPanel {...defaultProps} />);
      const autoAssignBtn = screen.getByRole('button', { name: /auto-assign all/i });
      expect(autoAssignBtn).toBeInTheDocument();

      const optionsGroup = screen.getByRole('group', { name: /auto-assign options/i });
      expect(optionsGroup).toBeInTheDocument();
      expect(optionsGroup).toContainElement(
        screen.getByLabelText(/Include pending RSVPs in auto-assign/i)
      );
      expect(optionsGroup).toContainElement(
        screen.getByLabelText(/Keep households intact/i)
      );
    });

    test('does not render "Auto-Assign All" button when unassigned guests list is empty', () => {
      render(<UnassignedGuestPanel {...defaultProps} unassignedGuests={[]} />);
      const autoAssignBtn = screen.queryByRole('button', { name: /auto-assign all/i });
      expect(autoAssignBtn).not.toBeInTheDocument();
    });

    test('calls auto-assign API route, shows summary toast, and notifies parent callback', async () => {
      const onAutoAssignComplete = jest.fn();
      const mockResult = {
        assignedCount: 2,
        unassignedCount: 0,
        assignedGuests: [
          { id: 'guest-1', guestName: 'Jane Doe', tableId: 'table-1', seatNumber: 1 },
          { id: 'guest-2', guestName: 'John Smith', tableId: 'table-1', seatNumber: 2 },
        ],
      };

      let resolveAutoAssign!: (res: Response) => void;
      jest.spyOn(global, 'fetch').mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveAutoAssign = resolve;
          })
      );

      const { container, rerender } = render(
        <ToastProvider>
          <UnassignedGuestPanel
            {...defaultProps}
            onAutoAssignComplete={onAutoAssignComplete}
          />
        </ToastProvider>
      );

      // Initially Jane Doe and John Smith are in the unassigned list
      expect(screen.getByText('Jane Doe')).toBeInTheDocument();
      expect(screen.getByText('John Smith')).toBeInTheDocument();

      const autoAssignBtn = screen.getByRole('button', { name: 'Auto-Assign All' });
      fireEvent.click(autoAssignBtn);

      expect(await screen.findByRole('button', { name: 'Auto-Assigning...' })).toBeDisabled();
      expect(
        await axe(container, { rules: { 'label-content-name-mismatch': { enabled: true } } })
      ).toHaveNoViolations();

      resolveAutoAssign({
        ok: true,
        json: async () => ({ success: true, data: mockResult }),
      } as Response);

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith('/api/admin/seating/auto-assign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        });
      });

      // Check summary toast appears
      await waitFor(() => {
        expect(
          screen.getByText(/successfully auto-assigned 2 guests across reception tables/i)
        ).toBeInTheDocument();
      });

      expect(onAutoAssignComplete).toHaveBeenCalledWith(mockResult);

      // Verify that when parent updates unassignedGuests via centralized state, panel displays empty state
      rerender(
        <ToastProvider>
          <UnassignedGuestPanel
            {...defaultProps}
            unassignedGuests={[]}
            onAutoAssignComplete={onAutoAssignComplete}
          />
        </ToastProvider>
      );

      await waitFor(() => {
        expect(screen.getByText(/all guests have been assigned to tables!/i)).toBeInTheDocument();
      });
    });

    test('shows error toast notification when auto-assign API returns an error', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: false,
        json: async () => ({ success: false, error: 'Database constraint violation' }),
      } as Response);

      render(
        <ToastProvider>
          <UnassignedGuestPanel {...defaultProps} />
        </ToastProvider>
      );

      const autoAssignBtn = screen.getByRole('button', { name: /auto-assign all/i });
      fireEvent.click(autoAssignBtn);

      await waitFor(() => {
        expect(
          screen.getByText(/database constraint violation/i)
        ).toBeInTheDocument();
      });

      // Guests should still be present because assignment failed
      expect(screen.getByText('Jane Doe')).toBeInTheDocument();
    });

    test('renders empty state notice with contrast-checked muted text token and passes axe audit', async () => {
      const { container } = render(
        <ToastProvider>
          <UnassignedGuestPanel {...defaultProps} unassignedGuests={[]} />
        </ToastProvider>
      );

      const emptyNotice = screen.getByText('All guests have been assigned to tables!');
      expect(emptyNotice).toBeInTheDocument();
      expect(emptyNotice.className).toContain('var(--color-muted-text');
      expect(emptyNotice.className).not.toContain('text-gray-400');
      expect(emptyNotice.className).not.toContain('text-gray-500');

      const results = await axe(container, {
        rules: { 'label-content-name-mismatch': { enabled: true } },
      });
      expect(results).toHaveNoViolations();
    });

    test('passes includePending: false when "Include pending RSVPs in auto-assign" is unchecked', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { assignedCount: 1, unassignedCount: 0, assignedGuests: [] },
        }),
      } as Response);

      render(
        <ToastProvider>
          <UnassignedGuestPanel {...defaultProps} />
        </ToastProvider>
      );

      const includePendingCheckbox = screen.getByLabelText(/include pending rsvps in auto-assign/i);
      expect(includePendingCheckbox).toBeChecked();

      fireEvent.click(includePendingCheckbox);
      expect(includePendingCheckbox).not.toBeChecked();

      fireEvent.click(screen.getByRole('button', { name: /auto-assign all/i }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith('/api/admin/seating/auto-assign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ includePending: false }),
        });
      });
    });
  });

  describe('RSVP filters, household grouping, dietary badges, and accessibility', () => {
    const richGuests: InvitationCodeDTO[] = [
      createMockInvitationCode({
        id: 'hh-1',
        code: 'VANCE1',
        guestName: 'Eleanor Vance',
        householdName: 'Vance Family',
        partyGroup: 'Bride Family',
        partyTags: ['vip', 'family'],
        dietaryNotes: 'Gluten-Free, Nut Allergy',
        used: true,
        extraFields: { attending: true },
      }),
      createMockInvitationCode({
        id: 'hh-2',
        code: 'VANCE2',
        guestName: 'Arthur Vance',
        householdName: 'Vance Family',
        partyGroup: 'Bride Family',
        partyTags: ['family'],
        dietaryNotes: null,
        used: true,
        extraFields: { attending: true, dietaryTags: ['dairy-free'] },
      }),
      createMockInvitationCode({
        id: 'solo-pending',
        code: 'PEND1',
        guestName: 'Chloe Bennett',
        householdName: null,
        partyGroup: 'College Friends',
        partyTags: ['friends'],
        dietaryNotes: 'Vegan',
        used: false,
        extraFields: null,
      }),
      createMockInvitationCode({
        id: 'declined-1',
        code: 'DECL1',
        guestName: 'Declined Person',
        used: true,
        extraFields: { attending: false },
      }),
      createMockInvitationCode({
        id: 'addr-1',
        code: 'ADDR1',
        guestName: 'Address Only Entry',
        used: false,
        partyTags: ['address-collection'],
      }),
    ];

    test('excludes declined and address-collection guests and filters by RSVP status, partyGroup, and partyTags', () => {
      render(<UnassignedGuestPanel {...defaultProps} unassignedGuests={richGuests} />);

      // Declined and address-collection guests are hidden from panel
      expect(screen.queryByText('Declined Person')).not.toBeInTheDocument();
      expect(screen.queryByText('Address Only Entry')).not.toBeInTheDocument();
      expect(screen.getByText('3 unassigned')).toBeInTheDocument();

      // Filter by RSVP Status = Attending
      const rsvpSelect = screen.getByLabelText(/rsvp status/i);
      fireEvent.change(rsvpSelect, { target: { value: 'attending' } });
      expect(screen.getByText('Eleanor Vance')).toBeInTheDocument();
      expect(screen.queryByText('Chloe Bennett')).not.toBeInTheDocument();

      // Filter by RSVP Status = Pending
      fireEvent.change(rsvpSelect, { target: { value: 'pending' } });
      expect(screen.getByText('Chloe Bennett')).toBeInTheDocument();
      expect(screen.queryByText('Eleanor Vance')).not.toBeInTheDocument();

      // Reset RSVP to All Eligible, filter by Party Group
      fireEvent.change(rsvpSelect, { target: { value: 'all' } });
      const groupSelect = screen.getByLabelText(/party group/i);
      fireEvent.change(groupSelect, { target: { value: 'College Friends' } });
      expect(screen.getByText('Chloe Bennett')).toBeInTheDocument();
      expect(screen.queryByText('Eleanor Vance')).not.toBeInTheDocument();

      // Reset Party Group, filter by Party Tag
      fireEvent.change(groupSelect, { target: { value: 'all' } });
      const tagSelect = screen.getByLabelText(/party tag/i);
      fireEvent.change(tagSelect, { target: { value: 'vip' } });
      expect(screen.getByText('Eleanor Vance')).toBeInTheDocument();
      expect(screen.queryByText('Chloe Bennett')).not.toBeInTheDocument();
    });

    test('groups household members and assigns entire household via Seat Household modal', async () => {
      const onAssignGuestsToTable = jest.fn().mockResolvedValue(true);

      render(
        <UnassignedGuestPanel
          {...defaultProps}
          unassignedGuests={richGuests}
          onAssignGuestsToTable={onAssignGuestsToTable}
        />
      );

      expect(screen.getByTestId('household-group-card')).toBeInTheDocument();

      const seatHouseholdBtn = screen.getByRole('button', {
        name: 'Seat Household for Vance Family (2 guests)',
      });
      fireEvent.click(seatHouseholdBtn);

      const confirmBtn = screen.getByRole('button', { name: /confirm household seating/i });
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(onAssignGuestsToTable).toHaveBeenCalledWith(['hh-1', 'hh-2'], 'table-1');
      });
    });

    test('renders dietary badges and passes jest-axe accessibility audit when populated', async () => {
      const { container } = render(
        <ToastProvider>
          <UnassignedGuestPanel {...defaultProps} unassignedGuests={richGuests} />
        </ToastProvider>
      );

      const dietaryBadges = screen.getAllByTestId('guest-dietary-badge');
      expect(dietaryBadges.length).toBeGreaterThanOrEqual(4); // GF, NF on Eleanor + DF on Arthur + VG on Chloe
      expect(dietaryBadges.map((b) => b.textContent).join(' ')).toContain('GF');
      expect(dietaryBadges.map((b) => b.textContent).join(' ')).toContain('NF');
      expect(dietaryBadges.map((b) => b.textContent).join(' ')).toContain('DF');
      expect(dietaryBadges.map((b) => b.textContent).join(' ')).toContain('VG');
      const dfBadge = dietaryBadges.find((b) => b.textContent?.includes('DF'));
      expect(dfBadge).toHaveAttribute('title', 'Dairy-Free');

      const results = await axe(container, {
        rules: { 'label-content-name-mismatch': { enabled: true } },
      });
      expect(results).toHaveNoViolations();
    });
  });

  describe('Cross-panel pointer drag for solo guests, household members, and household headers', () => {
    const originalElementFromPoint = document.elementFromPoint;

    afterEach(() => {
      document.elementFromPoint = originalElementFromPoint;
    });

    test('drags solo guest card via Pointer Events onto a specific floorplan seat', () => {
      const onAssignGuestToTable = jest.fn();
      const seatTarget = document.createElement('button');
      seatTarget.setAttribute('data-table-id', 'table-2');
      seatTarget.setAttribute('data-seat-number', '4');
      document.body.appendChild(seatTarget);
      document.elementFromPoint = jest.fn().mockReturnValue(seatTarget);

      render(
        <UnassignedGuestPanel
          {...defaultProps}
          onAssignGuestToTable={onAssignGuestToTable}
        />
      );

      const guestCard = screen.getByText('Jane Doe').closest('[role="listitem"]') as HTMLElement;
      expect(guestCard).toHaveAttribute('draggable', 'true');
      expect(guestCard.className).toContain('touch-none');

      fireEvent.pointerDown(guestCard, { button: 0, pointerId: 3, pointerType: 'touch', clientX: 50, clientY: 80 });
      expect(screen.queryByTestId('guest-drag-chip')).not.toBeInTheDocument();

      fireEvent.pointerMove(guestCard, { pointerId: 3, pointerType: 'touch', clientX: 220, clientY: 180 });
      const dragChip = screen.getByTestId('guest-drag-chip');
      expect(dragChip).toBeInTheDocument();
      expect(dragChip).toHaveTextContent('Jane Doe');

      fireEvent.pointerUp(guestCard, { pointerId: 3, pointerType: 'touch', clientX: 220, clientY: 180 });
      expect(onAssignGuestToTable).toHaveBeenCalledWith('guest-1', 'table-2', 4);
      expect(screen.queryByTestId('guest-drag-chip')).not.toBeInTheDocument();

      seatTarget.remove();
    });

    test('drags household group header and individual household member via Pointer Events with capacity checks', async () => {
      const onAssignGuestToTable = jest.fn();
      const onAssignGuestsToTable = jest.fn().mockResolvedValue(true);
      const householdGuests: InvitationCodeDTO[] = [
        createMockInvitationCode({
          id: 'hh-1',
          code: 'VANCE1',
          guestName: 'Eleanor Vance',
          householdName: 'Vance Family',
          used: true,
          extraFields: { attending: true },
        }),
        createMockInvitationCode({
          id: 'hh-2',
          code: 'VANCE2',
          guestName: 'Arthur Vance',
          householdName: 'Vance Family',
          used: true,
          extraFields: { attending: true },
        }),
      ];

      const tablesWithTightTable: SeatingTableDTO[] = [
        {
          ...mockTables[0],
          capacity: 2,
          invitationCodes: [
            createMockInvitationCode({ id: 'seated-1', guestName: 'Already Seated', seatNumber: 1 }),
          ],
        },
        mockTables[1],
      ];

      const table1Target = document.createElement('div');
      table1Target.setAttribute('data-table-id', 'table-1');
      const table2Target = document.createElement('div');
      table2Target.setAttribute('data-table-id', 'table-2');
      document.body.appendChild(table1Target);
      document.body.appendChild(table2Target);

      render(
        <ToastProvider>
          <UnassignedGuestPanel
            unassignedGuests={householdGuests}
            tables={tablesWithTightTable}
            onAssignGuestToTable={onAssignGuestToTable}
            onAssignGuestsToTable={onAssignGuestsToTable}
          />
        </ToastProvider>
      );

      const householdHeader = screen.getByTestId('unassigned-household-badge').closest('[draggable="true"]') as HTMLElement;
      expect(householdHeader.className).toContain('touch-none');

      // 1. Drop 2-guest household onto Table 1 (only 1 open seat) -> rejected with toast error
      document.elementFromPoint = jest.fn().mockReturnValue(table1Target);
      fireEvent.pointerDown(householdHeader, { button: 0, pointerId: 10, pointerType: 'touch', clientX: 40, clientY: 60 });
      fireEvent.pointerMove(householdHeader, { pointerId: 10, pointerType: 'touch', clientX: 200, clientY: 160 });
      expect(screen.getByTestId('guest-drag-chip')).toHaveTextContent('Vance Family (2)');
      fireEvent.pointerUp(householdHeader, { pointerId: 10, pointerType: 'touch', clientX: 200, clientY: 160 });

      expect(onAssignGuestsToTable).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(screen.getByText(/only has 1 open seat for 2 household members/i)).toBeInTheDocument();
      });

      // 2. Drop 2-guest household onto Table 2 (8 open seats) -> batch assigns household
      document.elementFromPoint = jest.fn().mockReturnValue(table2Target);
      fireEvent.pointerDown(householdHeader, { button: 0, pointerId: 11, pointerType: 'touch', clientX: 40, clientY: 60 });
      fireEvent.pointerMove(householdHeader, { pointerId: 11, pointerType: 'touch', clientX: 260, clientY: 200 });
      fireEvent.pointerUp(householdHeader, { pointerId: 11, pointerType: 'touch', clientX: 260, clientY: 200 });

      expect(onAssignGuestsToTable).toHaveBeenCalledWith(['hh-1', 'hh-2'], 'table-2');

      // 3. Individual household member card can also be pointer-dragged solo
      const memberCard = screen.getByText('Eleanor Vance').closest('[role="listitem"]') as HTMLElement;
      expect(memberCard.className).toContain('touch-none');
      fireEvent.pointerDown(memberCard, { button: 0, pointerId: 12, pointerType: 'touch', clientX: 45, clientY: 95 });
      fireEvent.pointerMove(memberCard, { pointerId: 12, pointerType: 'touch', clientX: 260, clientY: 200 });
      fireEvent.pointerUp(memberCard, { pointerId: 12, pointerType: 'touch', clientX: 260, clientY: 200 });

      expect(onAssignGuestToTable).toHaveBeenCalledWith('hh-1', 'table-2');

      // 4. Seat Household and Assign buttons inside touch-none cards ignore pointer drag start and open modals
      const seatHouseholdBtn = screen.getByRole('button', { name: /^Seat Household/i });
      fireEvent.pointerDown(seatHouseholdBtn, { button: 0, pointerId: 13, pointerType: 'touch', clientX: 90, clientY: 60 });
      fireEvent.pointerMove(seatHouseholdBtn, { pointerId: 13, pointerType: 'touch', clientX: 140, clientY: 100 });
      expect(screen.queryByTestId('guest-drag-chip')).not.toBeInTheDocument();
      fireEvent.click(seatHouseholdBtn);
      expect(screen.getByRole('dialog', { name: /Seat Vance Family Household/i })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      const memberAssignBtn = screen.getByRole('button', { name: /Assign Eleanor Vance to table/i });
      fireEvent.pointerDown(memberAssignBtn, { button: 0, pointerId: 14, pointerType: 'touch', clientX: 95, clientY: 95 });
      fireEvent.pointerMove(memberAssignBtn, { pointerId: 14, pointerType: 'touch', clientX: 150, clientY: 130 });
      expect(screen.queryByTestId('guest-drag-chip')).not.toBeInTheDocument();
      fireEvent.click(memberAssignBtn);
      expect(screen.getByRole('dialog', { name: /Assign Eleanor Vance/i })).toBeInTheDocument();

      table1Target.remove();
      table2Target.remove();
    });

    test('does not start pointer drag below 8px movement threshold and cleans up on pointerCancel', () => {
      const onAssignGuestToTable = jest.fn();
      const tableTarget = document.createElement('div');
      tableTarget.setAttribute('data-table-id', 'table-1');
      document.body.appendChild(tableTarget);
      document.elementFromPoint = jest.fn().mockReturnValue(tableTarget);

      render(
        <UnassignedGuestPanel
          {...defaultProps}
          onAssignGuestToTable={onAssignGuestToTable}
        />
      );

      const guestCard = screen.getByText('Jane Doe').closest('[role="listitem"]') as HTMLElement;

      // Movement of 4px (< 8px threshold) should NOT trigger drag or drop
      fireEvent.pointerDown(guestCard, { button: 0, pointerId: 5, pointerType: 'touch', clientX: 50, clientY: 80 });
      fireEvent.pointerMove(guestCard, { pointerId: 5, pointerType: 'touch', clientX: 52, clientY: 83 });
      expect(screen.queryByTestId('guest-drag-chip')).not.toBeInTheDocument();
      fireEvent.pointerUp(guestCard, { pointerId: 5, pointerType: 'touch', clientX: 52, clientY: 83 });
      expect(onAssignGuestToTable).not.toHaveBeenCalled();

      // Drag past threshold then cancel -> cleans up chip without assigning
      fireEvent.pointerDown(guestCard, { button: 0, pointerId: 6, pointerType: 'touch', clientX: 50, clientY: 80 });
      fireEvent.pointerMove(guestCard, { pointerId: 6, pointerType: 'touch', clientX: 160, clientY: 140 });
      expect(screen.getByTestId('guest-drag-chip')).toBeInTheDocument();
      fireEvent.pointerCancel(guestCard, { pointerId: 6, pointerType: 'touch' });
      expect(screen.queryByTestId('guest-drag-chip')).not.toBeInTheDocument();
      expect(onAssignGuestToTable).not.toHaveBeenCalled();

      tableTarget.remove();
    });

    test('shows unnumbered seated guests in quick-assign seat dropdown via resolveSeatAssignments', () => {
      const tablesWithUnnumberedOccupant: SeatingTableDTO[] = [
        {
          ...mockTables[0],
          capacity: 3,
          invitationCodes: [
            createMockInvitationCode({
              id: 'seated-unnumbered',
              guestName: 'Seated Unnumbered',
              seatNumber: null,
            }),
          ],
        },
      ];

      render(
        <UnassignedGuestPanel
          {...defaultProps}
          tables={tablesWithUnnumberedOccupant}
        />
      );

      const assignBtns = screen.getAllByRole('button', { name: /assign/i });
      fireEvent.click(assignBtns[0]);

      expect(screen.getByRole('option', { name: 'Seat 1 (Seated Unnumbered)' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'Seat 2 (Empty)' })).toBeInTheDocument();
    });

    test('displays plus-one names & chair count badges, omits landmarks from table dropdowns, and sends keepHouseholdsIntact', async () => {
      const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          data: { assignedCount: 1, unassignedCount: 0, assignedGuests: [] },
        }),
      } as Response);

      const partyGuest = createMockInvitationCode({
        id: 'g-party-card',
        code: 'PARTYCARD',
        guestName: 'Hannah Abbott',
        used: true,
        extraFields: {
          attending: true,
          plusOneNames: ['Neville Longbottom', 'Luna Lovegood'],
        },
      });

      const landmarkBar: SeatingTableDTO = {
        id: 'lm-bar',
        name: 'Champagne Bar',
        shape: 'bar',
        capacity: 0,
        x: 0,
        y: 0,
        width: 160,
        height: 75,
        rotation: 0,
        isSample: false,
        invitationCodes: [],
      };

      render(
        <ToastProvider>
          <UnassignedGuestPanel
            {...defaultProps}
            unassignedGuests={[partyGuest]}
            tables={[...mockTables, landmarkBar]}
          />
        </ToastProvider>
      );

      expect(screen.getByTestId('guest-chair-count-badge')).toHaveTextContent('3 chairs');
      expect(screen.getByTestId('guest-plus-one-names')).toHaveTextContent(
        '+1: Neville Longbottom, Luna Lovegood'
      );

      // Quick-assign modal should exclude Champagne Bar landmark
      fireEvent.click(screen.getByRole('button', { name: /assign hannah abbott/i }));
      expect(screen.queryByRole('option', { name: /Champagne Bar/i })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

      // Toggle keepHouseholdsIntact checkbox and trigger Auto-Assign All
      const intactCheckbox = screen.getByLabelText(/keep households intact/i);
      expect(intactCheckbox).not.toBeChecked();
      fireEvent.click(intactCheckbox);
      expect(intactCheckbox).toBeChecked();

      fireEvent.click(screen.getByRole('button', { name: /auto-assign all/i }));
      await waitFor(() => {
        expect(fetchSpy).toHaveBeenCalledWith('/api/admin/seating/auto-assign', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ keepHouseholdsIntact: true }),
        });
      });

      fetchSpy.mockRestore();
    });

    test('displays party headcount badge (+1 (2 seats)) and disables tables lacking enough open seats in quick-assign modal', () => {
      const coupleGuest = createMockInvitationCode({
        id: 'u-couple',
        code: 'CPL77',
        guestName: 'Jordan Taylor',
        used: true,
        plusOneAllocations: 1,
        extraFields: {
          attending: true,
          plusOneCount: 1,
          plusOneNames: ['Morgan Taylor'],
        },
      });

      const tightAndOpenTables: SeatingTableDTO[] = [
        {
          ...mockTables[0],
          id: 'tbl-1-open',
          name: 'Nearly Full Table',
          capacity: 2,
          invitationCodes: [
            createMockInvitationCode({ id: 'occ-1', guestName: 'Solo Seated', seatNumber: 1 }),
          ],
        },
        {
          ...mockTables[1],
          id: 'tbl-4-open',
          name: 'Spacious Table',
          capacity: 4,
          invitationCodes: [],
        },
      ];

      render(
        <UnassignedGuestPanel
          {...defaultProps}
          tables={tightAndOpenTables}
          unassignedGuests={[coupleGuest]}
        />
      );

      expect(screen.getByText('2 unassigned')).toBeInTheDocument();
      expect(screen.getByTestId('guest-party-size-badge')).toHaveTextContent('+1 (2 seats)');

      fireEvent.click(screen.getByRole('button', { name: /Assign Jordan Taylor/i }));
      const tightOption = screen.getByRole('option', { name: /Nearly Full Table/i });
      const spaciousOption = screen.getByRole('option', { name: /Spacious Table/i });
      expect(tightOption).toBeDisabled();
      expect(spaciousOption).not.toBeDisabled();
    });

    test('composes Seat Household accessible name with party headcount via srContext and passes label-content-name-mismatch', async () => {
      const householdWithPlusOne: InvitationCodeDTO[] = [
        createMockInvitationCode({
          id: 'hh-plus-1',
          code: 'REED1',
          guestName: 'Clara Reed',
          householdName: 'Reed Household',
          used: true,
          plusOneAllocations: 1,
          extraFields: { attending: true, plusOneCount: 1, plusOneNames: ['Sam Reed'] },
        }),
        createMockInvitationCode({
          id: 'hh-solo-2',
          code: 'REED2',
          guestName: 'Nora Reed',
          householdName: 'Reed Household',
          used: true,
          extraFields: { attending: true },
        }),
      ];

      const { container } = render(
        <ToastProvider>
          <UnassignedGuestPanel
            {...defaultProps}
            unassignedGuests={householdWithPlusOne}
          />
        </ToastProvider>
      );

      expect(
        screen.getByRole('button', { name: 'Seat Household for Reed Household (3 guests)' })
      ).toBeInTheDocument();

      const results = await axe(container, {
        rules: { 'label-content-name-mismatch': { enabled: true } },
      });
      expect(results).toHaveNoViolations();
    });

    test('disables occupied primary and companion seat options in quick-assign dropdown and renders split-household lead name with NF/DF/KIDS badges', () => {
      const splitUnassigned = createMockInvitationCode({
        id: 'u-split-patel',
        code: 'PATEL99',
        guestName: 'Rohan Patel',
        householdName: 'Split Household',
        used: true,
        plusOneAllocations: 2,
        members: [
          {
            id: 'm-rohan',
            fullName: 'Rohan Patel',
            role: 'PRIMARY',
            displayOrder: 0,
            dietaryNotes: 'Gluten free',
            tags: [],
            seatNumber: null,
          },
          {
            id: 'm-maya',
            fullName: 'Maya Patel',
            role: 'PARTNER',
            displayOrder: 1,
            dietaryNotes: 'Peanut allergy, dairy-free',
            tags: [],
            seatNumber: null,
          },
          {
            id: 'm-aarav',
            fullName: 'Aarav Patel',
            role: 'CHILD',
            displayOrder: 2,
            dietaryNotes: null,
            tags: ['Kids meal'],
            seatNumber: null,
          },
        ],
        subEventRsvps: [
          {
            id: 'sr-1',
            subEventId: 'ev-1',
            status: 'attending',
            memberRsvps: [
              { householdMemberId: 'm-rohan', status: 'declined' },
              { householdMemberId: 'm-maya', status: 'attending' },
              { householdMemberId: 'm-aarav', status: 'attending' },
            ],
          },
        ],
      } as Partial<InvitationCodeDTO>);

      const tableWithCouple: SeatingTableDTO = {
        ...mockTables[0],
        id: 'tbl-occ-check',
        name: 'Table 1',
        capacity: 6,
        invitationCodes: [
          createMockInvitationCode({
            id: 'seated-couple',
            guestName: 'Elena Rostova',
            tableId: 'tbl-occ-check',
            seatNumber: 1,
            plusOneSeatNumbers: [2],
            plusOneAllocations: 1,
            used: true,
            extraFields: { attending: true, plusOneCount: 1, plusOneNames: ['Claire Bennett'] },
          }),
        ],
      };

      render(
        <UnassignedGuestPanel
          {...defaultProps}
          tables={[tableWithCouple]}
          unassignedGuests={[splitUnassigned]}
        />
      );

      // Lead name omits declined primary host Rohan Patel and surfaces member dietary badges
      expect(screen.getByText('Maya Patel')).toBeInTheDocument();
      expect(screen.queryByText('Rohan Patel')).not.toBeInTheDocument();
      const badgeTexts = screen
        .getAllByTestId('guest-dietary-badge')
        .map((el) => el.textContent || '');
      expect(badgeTexts.some((t) => t.includes('NF'))).toBe(true);
      expect(badgeTexts.some((t) => t.includes('DF'))).toBe(true);
      expect(badgeTexts.some((t) => t.includes('KIDS'))).toBe(true);

      // Open quick-assign dialog and verify both Seat 1 (primary) and Seat 2 (companion) are disabled
      fireEvent.click(screen.getByRole('button', { name: /Assign Maya Patel/i }));
      const seat1Opt = screen.getByRole('option', { name: /Seat 1 \(Elena Rostova\)/i });
      const seat2Opt = screen.getByRole('option', { name: /Seat 2 \(Claire Bennett/i });
      const seat3Opt = screen.getByRole('option', { name: 'Seat 3 (Empty)' });
      expect(seat1Opt).toBeDisabled();
      expect(seat2Opt).toBeDisabled();
      expect(seat3Opt).not.toBeDisabled();
    });

    it('renders partial-seating badge, auto-expanded seated/unseated member rows, and single-member quick-assign for partially seated households', () => {
      const onAssignGuestToTable = jest.fn();
      const partiallySeatedFamily = createMockInvitationCode({
        id: 'inv-rivera',
        guestName: 'The Rivera Family',
        code: 'RIVERA26',
        tableId: 'tbl-4',
        seatNumber: 1,
        plusOneSeatNumbers: [2],
        plusOneAllocations: 3,
        used: true,
        members: [
          {
            id: 'm-elena',
            firstName: 'Elena',
            lastName: 'Rivera',
            fullName: 'Elena Rivera',
            role: 'PRIMARY',
            tags: [],
            displayOrder: 0,
            tableId: 'tbl-4',
            seatNumber: 1,
          },
          {
            id: 'm-mateo',
            firstName: 'Mateo',
            lastName: 'Rivera',
            fullName: 'Mateo Rivera',
            role: 'PARTNER',
            tags: [],
            displayOrder: 1,
            tableId: 'tbl-4',
            seatNumber: 2,
          },
          {
            id: 'm-lucas',
            firstName: 'Lucas',
            lastName: 'Rivera',
            fullName: 'Lucas Rivera',
            role: 'CHILD',
            tags: [],
            displayOrder: 2,
            tableId: null,
            seatNumber: null,
          },
          {
            id: 'm-sofia',
            firstName: 'Sofia',
            lastName: 'Rivera',
            fullName: 'Sofia Rivera',
            role: 'CHILD',
            tags: [],
            displayOrder: 3,
            tableId: null,
            seatNumber: null,
          },
        ],
      });

      const table4 = {
        ...mockTables[0],
        id: 'tbl-4',
        name: 'Table 4',
        capacity: 8,
        invitationCodes: [partiallySeatedFamily],
      };
      const kidsTableWithOneOpenSeat = {
        ...mockTables[1],
        id: 'tbl-kids',
        name: 'Kids Table',
        capacity: 2,
        invitationCodes: [
          createMockInvitationCode({
            id: 'g-other-kid',
            guestName: 'Mia Chen',
            tableId: 'tbl-kids',
            seatNumber: 1,
          }),
        ],
      };

      render(
        <UnassignedGuestPanel
          {...defaultProps}
          tables={[table4, kidsTableWithOneOpenSeat]}
          unassignedGuests={[partiallySeatedFamily]}
          onAssignGuestToTable={onAssignGuestToTable}
        />
      );

      // Header counts only the 2 remaining unseated attendees, not all 4
      expect(screen.getByText('2 unassigned')).toBeInTheDocument();
      expect(screen.getByTestId('guest-partial-seating-badge')).toHaveTextContent('2 of 4 seated');

      // Partially seated household auto-expands seated & unseated member sub-rows
      expect(screen.getAllByTestId('seated-member-subrow')).toHaveLength(2);
      expect(screen.getAllByTestId('unseated-member-subrow')).toHaveLength(2);
      expect(screen.getByText('Table 4, Seat 1')).toBeInTheDocument();
      expect(screen.getByText('Table 4, Seat 2')).toBeInTheDocument();
      expect(screen.getByText('Lucas Rivera (Child)')).toBeInTheDocument();

      // Quick-assigning Lucas opens member-scoped dialog where Kids Table (1 open seat) is enabled
      fireEvent.click(screen.getByRole('button', { name: /Assign Lucas Rivera to table/i }));
      expect(screen.getByRole('heading', { name: /Assign Lucas Rivera/i })).toBeInTheDocument();
      const tableSelect = screen.getByLabelText(/Select Reception Table/i);
      const kidsOption = screen.getByRole('option', { name: /Kids Table \(1\/2 seats\)/i });
      expect(kidsOption).not.toBeDisabled();

      fireEvent.change(tableSelect, { target: { value: 'tbl-kids' } });
      fireEvent.change(screen.getByLabelText(/Select Seat/i), { target: { value: '2' } });
      fireEvent.click(screen.getByRole('button', { name: /Confirm Assignment/i }));

      expect(onAssignGuestToTable).toHaveBeenCalledWith('inv-rivera', 'tbl-kids', 2, {
        scope: 'attendee',
        memberId: 'm-lucas',
      });
    });

    it('collapses fully unseated multi-person households by default and expands member rows on toggle', () => {
      const chenFamily = createMockInvitationCode({
        id: 'inv-chen',
        guestName: 'The Chen Family',
        code: 'CHEN26',
        tableId: null,
        plusOneAllocations: 1,
        used: true,
        members: [
          {
            id: 'm-wei',
            firstName: 'Wei',
            lastName: 'Chen',
            fullName: 'Wei Chen',
            role: 'PRIMARY',
            tags: [],
            displayOrder: 0,
            tableId: null,
            seatNumber: null,
          },
          {
            id: 'm-lin',
            firstName: 'Lin',
            lastName: 'Chen',
            fullName: 'Lin Chen',
            role: 'PARTNER',
            tags: [],
            displayOrder: 1,
            tableId: null,
            seatNumber: null,
          },
        ],
      });

      render(
        <UnassignedGuestPanel
          {...defaultProps}
          tables={mockTables}
          unassignedGuests={[chenFamily]}
        />
      );

      expect(screen.queryByTestId('guest-member-rows-inv-chen')).not.toBeInTheDocument();
      const expandBtn = screen.getByTestId('expand-members-btn-inv-chen');
      expect(expandBtn).toHaveAttribute('aria-expanded', 'false');

      fireEvent.click(expandBtn);
      expect(expandBtn).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByTestId('guest-member-rows-inv-chen')).toBeInTheDocument();
      expect(screen.getAllByTestId('unseated-member-subrow')).toHaveLength(2);
    });

    it('supports pointer drag of an unseated member row onto a seat, table, and rejects full tables with toast', () => {
      const onAssignGuestToTable = jest.fn();
      const riveraFamily = createMockInvitationCode({
        id: 'inv-riv-drag',
        guestName: 'The Rivera Family',
        code: 'RIVDRAG',
        tableId: 'tbl-4',
        plusOneAllocations: 1,
        used: true,
        members: [
          {
            id: 'm-elena',
            firstName: 'Elena',
            lastName: 'Rivera',
            fullName: 'Elena Rivera',
            role: 'PRIMARY',
            tags: [],
            displayOrder: 0,
            tableId: 'tbl-4',
            seatNumber: 1,
          },
          {
            id: 'm-lucas',
            firstName: 'Lucas',
            lastName: 'Rivera',
            fullName: 'Lucas Rivera',
            role: 'CHILD',
            tags: [],
            displayOrder: 1,
            tableId: null,
            seatNumber: null,
          },
        ],
      });

      const tablesForDrag: SeatingTableDTO[] = [
        {
          ...mockTables[0],
          id: 'tbl-kids-open',
          name: 'Kids Open',
          capacity: 4,
          invitationCodes: [],
        },
        {
          ...mockTables[1],
          id: 'tbl-kids-full',
          name: 'Kids Full',
          capacity: 1,
          invitationCodes: [
            createMockInvitationCode({ id: 'occ-kid', guestName: 'Mia', seatNumber: 1 }),
          ],
        },
      ];

      const tableEl = document.createElement('div');
      tableEl.setAttribute('data-table-id', 'tbl-kids-open');
      const seatEl = document.createElement('button');
      seatEl.setAttribute('data-table-id', 'tbl-kids-open');
      seatEl.setAttribute('data-seat-number', '3');
      tableEl.appendChild(seatEl);
      document.body.appendChild(tableEl);

      const fullTableEl = document.createElement('div');
      fullTableEl.setAttribute('data-table-id', 'tbl-kids-full');
      document.body.appendChild(fullTableEl);

      render(
        <ToastProvider>
          <UnassignedGuestPanel
            {...defaultProps}
            tables={tablesForDrag}
            unassignedGuests={[riveraFamily]}
            onAssignGuestToTable={onAssignGuestToTable}
          />
        </ToastProvider>
      );

      const lucasRow = screen.getByTestId('unseated-member-subrow');

      // 1. Pointer drop onto specific seat (Seat 3)
      document.elementFromPoint = jest.fn().mockReturnValue(seatEl);
      fireEvent.pointerDown(lucasRow, { button: 0, pointerId: 10, pointerType: 'touch', clientX: 20, clientY: 20 });
      fireEvent.pointerMove(lucasRow, { pointerId: 10, pointerType: 'touch', clientX: 120, clientY: 120 });
      fireEvent.pointerUp(lucasRow, { pointerId: 10, pointerType: 'touch', clientX: 120, clientY: 120 });

      expect(onAssignGuestToTable).toHaveBeenCalledWith('inv-riv-drag', 'tbl-kids-open', 3, {
        scope: 'attendee',
        memberId: 'm-lucas',
      });

      // 2. Pointer drop onto table body (no specific seat)
      onAssignGuestToTable.mockClear();
      document.elementFromPoint = jest.fn().mockReturnValue(tableEl);
      fireEvent.pointerDown(lucasRow, { button: 0, pointerId: 11, pointerType: 'touch', clientX: 20, clientY: 20 });
      fireEvent.pointerMove(lucasRow, { pointerId: 11, pointerType: 'touch', clientX: 120, clientY: 120 });
      fireEvent.pointerUp(lucasRow, { pointerId: 11, pointerType: 'touch', clientX: 120, clientY: 120 });

      expect(onAssignGuestToTable).toHaveBeenCalledWith('inv-riv-drag', 'tbl-kids-open', undefined, {
        scope: 'attendee',
        memberId: 'm-lucas',
      });

      // 3. Pointer drop onto full table -> rejected without calling onAssignGuestToTable
      onAssignGuestToTable.mockClear();
      document.elementFromPoint = jest.fn().mockReturnValue(fullTableEl);
      fireEvent.pointerDown(lucasRow, { button: 0, pointerId: 12, pointerType: 'touch', clientX: 20, clientY: 20 });
      fireEvent.pointerMove(lucasRow, { pointerId: 12, pointerType: 'touch', clientX: 120, clientY: 120 });
      fireEvent.pointerUp(lucasRow, { pointerId: 12, pointerType: 'touch', clientX: 120, clientY: 120 });

      expect(onAssignGuestToTable).not.toHaveBeenCalled();

      tableEl.remove();
      fullTableEl.remove();
    });
  });
});
