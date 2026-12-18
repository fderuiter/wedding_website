import { useRef, useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { BulkRevokeConfirmDialog } from '@/components/admin/BulkRevokeConfirmDialog';
import type { PendingBulkRevoke } from '@/hooks/admin/useBulkSubEventRevokeConfirm';

expect.extend(toHaveNoViolations);

const basePending: PendingBulkRevoke = {
  title: 'Confirm Bulk Revocation',
  summary: 'Revoke Rehearsal Dinner and Welcome Brunch access (2 events) for 3 selected guests?',
  warning:
    '2 guests have submitted RSVPs for these events. Revoking access removes their permission to view and manage these private events.',
  guestCount: 3,
  eventCount: 2,
  submittedRsvpCount: 2,
  execute: jest.fn().mockResolvedValue(undefined),
};

describe('BulkRevokeConfirmDialog', () => {
  it('renders alertdialog with aria-labelledby, aria-describedby, warning callout, and zero axe violations', async () => {
    const onCancel = jest.fn();
    const onConfirm = jest.fn();

    const { container } = render(
      <BulkRevokeConfirmDialog
        pendingRevoke={basePending}
        isConfirming={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />
    );

    const dialog = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby');
    const describedById = dialog.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();

    const descriptionRegion = document.getElementById(describedById!);
    expect(descriptionRegion).toHaveTextContent(basePending.summary);
    expect(descriptionRegion).toHaveTextContent(basePending.warning!);

    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(cancelBtn).toHaveFocus();

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('locks Cancel and Confirm Revoke buttons and blocks Escape dismissal while isConfirming is true', () => {
    const onCancel = jest.fn();
    const onConfirm = jest.fn();

    render(
      <BulkRevokeConfirmDialog
        pendingRevoke={basePending}
        isConfirming={true}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />
    );

    const dialog = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel' });
    const confirmBtn = within(dialog).getByRole('button', { name: 'Revoking...' });

    expect(cancelBtn).toBeDisabled();
    expect(confirmBtn).toBeDisabled();
    expect(confirmBtn).toHaveAttribute('aria-busy', 'true');

    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(cancelBtn);
    fireEvent.click(confirmBtn);

    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('restores focus to returnFocusRef when cancelled', async () => {
    function Harness() {
      const triggerRef = useRef<HTMLButtonElement | null>(null);
      const [pending, setPending] = useState<PendingBulkRevoke | null>(null);

      return (
        <div>
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setPending(basePending)}
          >
            Sub-Event Access
          </button>
          <BulkRevokeConfirmDialog
            pendingRevoke={pending}
            isConfirming={false}
            onCancel={() => setPending(null)}
            onConfirm={jest.fn()}
            returnFocusRef={triggerRef}
          />
        </div>
      );
    }

    render(<Harness />);
    const triggerBtn = screen.getByRole('button', { name: 'Sub-Event Access' });
    triggerBtn.focus();
    fireEvent.click(triggerBtn);

    const dialog = screen.getByRole('alertdialog', { name: 'Confirm Bulk Revocation' });
    const cancelBtn = within(dialog).getByRole('button', { name: 'Cancel' });
    expect(cancelBtn).toHaveFocus();

    fireEvent.click(cancelBtn);
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(triggerBtn).toHaveFocus();
  });

  it('renders custom confirmLabel and confirmingLabel when provided', () => {
    const customPending: PendingBulkRevoke = {
      ...basePending,
      title: 'Confirm Replace Sub-Event Access',
      confirmLabel: 'Confirm Replace',
      confirmingLabel: 'Replacing...',
    };

    const { rerender } = render(
      <BulkRevokeConfirmDialog
        pendingRevoke={customPending}
        isConfirming={false}
        onCancel={jest.fn()}
        onConfirm={jest.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Confirm Replace' })).toBeInTheDocument();

    rerender(
      <BulkRevokeConfirmDialog
        pendingRevoke={customPending}
        isConfirming={true}
        onCancel={jest.fn()}
        onConfirm={jest.fn()}
      />
    );

    expect(screen.getByRole('button', { name: 'Replacing...' })).toBeDisabled();
  });
});
