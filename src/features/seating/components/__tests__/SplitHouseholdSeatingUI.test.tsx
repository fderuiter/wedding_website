import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { renderHook, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { FloorplanCanvas } from '../FloorplanCanvas';
import { PrintableFloorplan } from '../PrintableFloorplan';
import { UnassignedGuestPanel } from '../UnassignedGuestPanel';
import { useSeatingState } from '../../hooks/useSeatingState';
import type { SeatingTableDTO } from '../../schemas';
import type { InvitationCodeDTO } from '@/features/registry';

jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    showToast: jest.fn(),
  }),
  useOptionalToast: () => ({
    showToast: jest.fn(),
  }),
  EnsureToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const makeSplitFamily = (overrides: Partial<InvitationCodeDTO> = {}): InvitationCodeDTO =>
  ({
    id: 'inv-chen',
    code: 'CHEN1',
    guestName: 'Elena Chen',
    used: true,
    isSample: false,
    tableId: 'tbl-main',
    seatNumber: 1,
    plusOneAllocations: 2,
    plusOneSeatNumbers: [2],
    partyTags: ['Family'],
    members: [
      {
        id: 'm-elena',
        firstName: 'Elena',
        lastName: 'Chen',
        fullName: 'Elena Chen',
        role: 'PRIMARY',
        displayOrder: 0,
        tableId: 'tbl-main',
        seatNumber: 1,
        dietaryNotes: 'Gluten-Free',
      },
      {
        id: 'm-david',
        firstName: 'David',
        lastName: 'Chen',
        fullName: 'David Chen',
        role: 'PARTNER',
        displayOrder: 1,
        tableId: 'tbl-main',
        seatNumber: 2,
        dietaryNotes: null,
      },
      {
        id: 'm-leo',
        firstName: 'Leo',
        lastName: 'Chen',
        fullName: 'Leo Chen',
        role: 'CHILD',
        displayOrder: 2,
        tableId: 'tbl-kids',
        seatNumber: 1,
        dietaryNotes: 'Nut-free',
      },
    ],
    ...overrides,
  }) as unknown as InvitationCodeDTO;

describe('Split-household UI, Hook, Print, and WCAG 2.2 AA regression tests', () => {
  describe('Requirements 2 & 7: FloorplanCanvas attendee unassign and member search highlight', () => {
    it('highlights a table when searchQuery matches a split household member name and passes memberId on seat double-click', () => {
      const splitFamily = makeSplitFamily();
      const onUnassignGuest = jest.fn();
      const tables: SeatingTableDTO[] = [
        {
          id: 'tbl-main',
          name: 'Main Table',
          shape: 'round',
          capacity: 6,
          x: 100,
          y: 100,
          width: 120,
          height: 120,
          rotation: 0,
          isSample: false,
          invitationCodes: [splitFamily],
        },
        {
          id: 'tbl-kids',
          name: 'Kids Table',
          shape: 'round',
          capacity: 4,
          x: 360,
          y: 100,
          width: 120,
          height: 120,
          rotation: 0,
          isSample: false,
          invitationCodes: [splitFamily],
        },
      ];

      render(
        <FloorplanCanvas
          tables={tables}
          selectedTableId={null}
          searchQuery="Leo Chen"
          onSelectTable={jest.fn()}
          onUpdateTablePosition={jest.fn()}
          onDropGuestOnTable={jest.fn()}
          onUnassignGuest={onUnassignGuest}
        />,
      );

      // Searching "Leo Chen" highlights Leo's seat at Kids Table
      const leoSeat = screen.getByLabelText(/Seat 1: Leo Chen/i);
      expect(leoSeat).toBeInTheDocument();

      // Double-click on Leo's seat unassigns only Leo via memberId and announces Leo Chen
      fireEvent.doubleClick(leoSeat);
      expect(onUnassignGuest).toHaveBeenCalledWith('inv-chen', {
        scope: 'attendee',
        memberId: 'm-leo',
        companionIndex: 1,
      });
      expect(screen.getByText('Leo Chen unassigned from Kids Table Seat 1')).toBeInTheDocument();
    });
  });

  describe('Requirement 3: useSeatingState.clearTableSeats sends sourceTableId and preserves split members', () => {
    it('sends sourceTableId for table-scoped clear and matches split households seated at target table', async () => {
      const splitFamily = makeSplitFamily();
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;

      fetchMock
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: [
              {
                id: 'tbl-main',
                name: 'Main Table',
                shape: 'round',
                capacity: 6,
                x: 100,
                y: 100,
                width: 120,
                height: 120,
                rotation: 0,
                isSample: false,
                invitationCodes: [splitFamily],
              },
              {
                id: 'tbl-kids',
                name: 'Kids Table',
                shape: 'round',
                capacity: 4,
                x: 360,
                y: 100,
                width: 120,
                height: 120,
                rotation: 0,
                isSample: false,
                invitationCodes: [splitFamily],
              },
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: [splitFamily],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            data: {
              assignedCount: 1,
              updatedGuests: [
                {
                  ...splitFamily,
                  members: splitFamily.members!.map((m) =>
                    m.id === 'm-leo' ? { ...m, tableId: null, seatNumber: null } : m,
                  ),
                },
              ],
            },
          }),
        });

      const { result } = renderHook(() => useSeatingState());
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        await result.current.clearTableSeats('tbl-kids');
      });

      const assignCall = fetchMock.mock.calls.find(
        ([url]) => typeof url === 'string' && url.includes('/api/admin/seating/assign'),
      );
      expect(assignCall).toBeDefined();
      const body = JSON.parse((assignCall![1] as RequestInit).body as string);
      expect(body).toEqual({
        action: 'clearTable',
        invitationCodeIds: ['inv-chen'],
        tableId: null,
        sourceTableId: 'tbl-kids',
      });

      // Elena & David remain seated at Main Table, Leo is unassigned
      const updatedGuest = result.current.allGuests.find((g) => g.id === 'inv-chen')!;
      expect(updatedGuest.members?.find((m) => m.id === 'm-elena')?.tableId).toBe('tbl-main');
      expect(updatedGuest.members?.find((m) => m.id === 'm-leo')?.tableId).toBeNull();
    });
  });

  describe('Requirement 5: PrintableFloorplan unassigned section scopes to unseated members only', () => {
    it('shows only unseated member Leo Chen and headcount 1 for a partially seated household', () => {
      const partialFamily = makeSplitFamily({
        members: [
          {
            id: 'm-elena',
            firstName: 'Elena',
            lastName: 'Chen',
            fullName: 'Elena Chen',
            role: 'PRIMARY',
            displayOrder: 0,
            tableId: 'tbl-main',
            seatNumber: 1,
            dietaryNotes: null,
            tags: [],
          },
          {
            id: 'm-leo',
            firstName: 'Leo',
            lastName: 'Chen',
            fullName: 'Leo Chen',
            role: 'CHILD',
            displayOrder: 1,
            tableId: null,
            seatNumber: null,
            dietaryNotes: 'Nut-free',
            tags: [],
          },
        ],
      });

      const tables: SeatingTableDTO[] = [
        {
          id: 'tbl-main',
          name: 'Main Table',
          shape: 'round',
          capacity: 4,
          x: 100,
          y: 100,
          width: 120,
          height: 120,
          rotation: 0,
          isSample: false,
          invitationCodes: [partialFamily],
        },
      ];

      render(<PrintableFloorplan tables={tables} unassignedGuests={[partialFamily]} />);

      expect(screen.getByText(/Unassigned Guests \(1\)/i)).toBeInTheDocument();
      expect(screen.getByText('Leo Chen')).toBeInTheDocument();
    });
  });

  describe('Requirement 9: WCAG 2.2 AA fixes in UnassignedGuestPanel', () => {
    it('wires aria-controls on expand button to member list id and uses high-contrast text for seated sub-rows', () => {
      const partialFamily = makeSplitFamily({
        members: [
          {
            id: 'm-elena',
            firstName: 'Elena',
            lastName: 'Chen',
            fullName: 'Elena Chen',
            role: 'PRIMARY',
            displayOrder: 0,
            tableId: 'tbl-main',
            seatNumber: 1,
            dietaryNotes: null,
            tags: [],
          },
          {
            id: 'm-leo',
            firstName: 'Leo',
            lastName: 'Chen',
            fullName: 'Leo Chen',
            role: 'CHILD',
            displayOrder: 1,
            tableId: null,
            seatNumber: null,
            dietaryNotes: null,
            tags: [],
          },
        ],
      });

      const tables: SeatingTableDTO[] = [
        {
          id: 'tbl-main',
          name: 'Main Table',
          shape: 'round',
          capacity: 4,
          x: 100,
          y: 100,
          width: 120,
          height: 120,
          rotation: 0,
          isSample: false,
          invitationCodes: [partialFamily],
        },
      ];

      render(
        <UnassignedGuestPanel
          unassignedGuests={[partialFamily]}
          tables={tables}
          onAssignGuestToTable={jest.fn()}
          onAutoAssignComplete={jest.fn()}
        />,
      );

      const expandBtn = screen.getByTestId('expand-members-btn-inv-chen');
      expect(expandBtn).toHaveAttribute('aria-controls', 'guest-member-rows-inv-chen');

      // Partially seated households are expanded by default (or expand on click if collapsed)
      if (expandBtn.getAttribute('aria-expanded') !== 'true') {
        fireEvent.click(expandBtn);
      }
      const memberList = screen.getByTestId('guest-member-rows-inv-chen');
      expect(memberList).toHaveAttribute('id', 'guest-member-rows-inv-chen');

      const seatedRow = screen.getByTestId('seated-member-subrow');
      expect(seatedRow.className).toContain('text-gray-700');
      expect(seatedRow.className).toContain('dark:text-gray-200');
    });
  });
});
