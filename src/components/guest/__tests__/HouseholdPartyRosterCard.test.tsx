import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';
import { HouseholdPartyRosterCard } from '../HouseholdPartyRosterCard';
import type { GuestHouseholdMemberItem } from '@/hooks/useGuestAddressPortal';

const sampleMembers: GuestHouseholdMemberItem[] = [
  {
    id: 'mem-1',
    fullName: 'Eleanor Vance',
    firstName: 'Eleanor',
    lastName: 'Vance',
    role: 'PRIMARY',
    email: 'eleanor@example.org',
    phone: '+1 555-0101',
    dietaryNotes: 'Tree nut allergy',
    tags: [],
    displayOrder: 0,
    seatNumber: null,
  },
  {
    id: 'mem-2',
    fullName: 'Arthur Vance',
    firstName: 'Arthur',
    lastName: 'Vance',
    role: 'PARTNER',
    email: 'arthur@example.org',
    phone: '',
    dietaryNotes: '',
    tags: [],
    displayOrder: 1,
    seatNumber: null,
  },
];

describe('HouseholdPartyRosterCard focus handoff and accessibility', () => {
  it('moves focus to first Full Name input on Edit, focuses invalid input on blank name, and restores focus to Edit Party Roster on Cancel and Save', async () => {
    const onSaveRoster = jest.fn().mockResolvedValue(true);
    const { container } = render(
      <HouseholdPartyRosterCard
        members={sampleMembers}
        householdName="The Vance Family"
        onSaveRoster={onSaveRoster}
      />
    );

    expect(await axe(container)).toHaveNoViolations();

    const editBtn = screen.getByTestId('edit-party-roster-button');
    editBtn.focus();
    fireEvent.click(editBtn);

    const firstNameInput = document.getElementById('roster-member-name-mem-1') as HTMLInputElement;
    expect(firstNameInput).toBeInTheDocument();
    expect(document.activeElement).toBe(firstNameInput);
    expect(await axe(container)).toHaveNoViolations();

    // Cancel restores focus to Edit Party Roster button
    const cancelBtn = screen.getByRole('button', { name: 'Cancel' });
    cancelBtn.focus();
    fireEvent.click(cancelBtn);

    const restoredEditBtnAfterCancel = screen.getByTestId('edit-party-roster-button');
    expect(document.activeElement).toBe(restoredEditBtnAfterCancel);

    // Re-open edit mode, test validation error focus handoff, then save successfully
    fireEvent.click(restoredEditBtnAfterCancel);
    const secondNameInput = document.getElementById('roster-member-name-mem-2') as HTMLInputElement;
    fireEvent.change(secondNameInput, { target: { value: '   ' } });

    const saveBtn = screen.getByTestId('save-party-roster-button');
    saveBtn.focus();
    fireEvent.click(saveBtn);

    expect(screen.getByRole('alert')).toHaveTextContent(
      /please enter a full name for every household member/i
    );
    expect(document.activeElement).toBe(secondNameInput);

    fireEvent.change(secondNameInput, { target: { value: 'Arthur Pendelton Vance' } });
    saveBtn.focus();
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(onSaveRoster).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('edit-party-roster-button')).toHaveFocus();
    });
  });
});
