import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';
import { HouseholdPartyRosterCard } from '../HouseholdPartyRosterCard';
import { OPEN_PLUS_ONE_PLACEHOLDER } from '@/features/registry';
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

  it('allows inline claiming and clearing of an open PLUS_ONE slot without offering any add-member button', async () => {
    const onSaveRoster = jest.fn().mockResolvedValue(true);
    const membersWithOpenPlusOne: GuestHouseholdMemberItem[] = [
      sampleMembers[0]!,
      {
        id: 'mem-plus-1',
        fullName: OPEN_PLUS_ONE_PLACEHOLDER,
        firstName: '',
        lastName: '',
        role: 'PLUS_ONE',
        email: '',
        phone: '',
        dietaryNotes: '',
        tags: [],
        displayOrder: 1,
        seatNumber: null,
      },
    ];

    const { container } = render(
      <HouseholdPartyRosterCard
        members={membersWithOpenPlusOne}
        householdName="The Vance Household"
        onSaveRoster={onSaveRoster}
      />
    );

    expect(await axe(container)).toHaveNoViolations();
    expect(screen.getByText('Ready to name')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add .*guest|add .*member/i })).not.toBeInTheDocument();

    const claimBtn = screen.getByTestId('claim-plus-one-button-mem-plus-1');
    claimBtn.focus();
    fireEvent.click(claimBtn);

    const plusOneEditInput = document.getElementById(
      'roster-member-name-mem-plus-1'
    ) as HTMLInputElement;
    expect(plusOneEditInput).toBeInTheDocument();
    expect(document.activeElement).toBe(plusOneEditInput);
    expect(plusOneEditInput.value).toBe('');

    fireEvent.change(plusOneEditInput, { target: { value: 'Riley Morgan' } });
    fireEvent.click(screen.getByTestId('save-party-roster-button'));

    await waitFor(() => {
      expect(onSaveRoster).toHaveBeenCalledWith([
        expect.objectContaining({ id: 'mem-1', fullName: 'Eleanor Vance' }),
        expect.objectContaining({
          id: 'mem-plus-1',
          fullName: 'Riley Morgan',
        }),
      ]);
    });

    // In full edit mode, clearing an open PLUS_ONE name reverts cleanly to OPEN_PLUS_ONE_PLACEHOLDER instead of blocking
    fireEvent.click(screen.getByTestId('edit-party-roster-button'));
    const reopenedPlusOneInput = document.getElementById(
      'roster-member-name-mem-plus-1'
    ) as HTMLInputElement;
    expect(reopenedPlusOneInput.value).toBe('');
    fireEvent.click(screen.getByTestId('save-party-roster-button'));

    await waitFor(() => {
      expect(onSaveRoster).toHaveBeenCalledTimes(2);
      expect(onSaveRoster).toHaveBeenLastCalledWith([
        expect.objectContaining({ id: 'mem-1', fullName: 'Eleanor Vance' }),
        expect.objectContaining({
          id: 'mem-plus-1',
          fullName: OPEN_PLUS_ONE_PLACEHOLDER,
        }),
      ]);
    });
  });
});
