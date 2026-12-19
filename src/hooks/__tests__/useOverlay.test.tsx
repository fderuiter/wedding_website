import { useRef, useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useOverlay } from '../useOverlay';
import { Dialog } from '@/components/ui/Dialog';
import { ToastProvider, useToast } from '@/components/ui/ToastProvider';

function ToggleDropdownFixture({ excludeTrigger = true }: { excludeTrigger?: boolean }) {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { overlayRef } = useOverlay(
    isOpen,
    () => setIsOpen(false),
    excludeTrigger ? { triggerRef } : undefined
  );

  return (
    <div>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
      >
        <span>Toggle Menu</span>
      </button>
      {isOpen && (
        <div ref={overlayRef} role="menu">
          <button type="button" role="menuitem">
            First Action
          </button>
          <button type="button" role="menuitem">
            Second Action
          </button>
        </div>
      )}
    </div>
  );
}

describe('useOverlay', () => {
  it('closes cleanly on first pointer click (mousedown + mouseup + click) when triggerRef is provided', () => {
    render(<ToggleDropdownFixture excludeTrigger={true} />);

    const trigger = screen.getByRole('button', { name: 'Toggle Menu' });
    const triggerLabel = screen.getByText('Toggle Menu');

    // Open via pointer sequence
    fireEvent.mouseDown(trigger);
    fireEvent.mouseUp(trigger);
    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu')).toBeInTheDocument();

    // Click open trigger (including nested child target) -> closes cleanly without reopening
    fireEvent.mouseDown(triggerLabel);
    fireEvent.mouseUp(triggerLabel);
    fireEvent.click(triggerLabel);

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('still dismisses on outside mousedown when clicking outside both overlayRef and triggerRef', () => {
    render(<ToggleDropdownFixture excludeTrigger={true} />);

    const trigger = screen.getByRole('button', { name: 'Toggle Menu' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.mouseDown(document.body);
    fireEvent.mouseUp(document.body);

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('wraps Tab and Shift+Tab focus within overlayRef and closes on Escape', () => {
    render(<ToggleDropdownFixture excludeTrigger={true} />);

    const trigger = screen.getByRole('button', { name: 'Toggle Menu' });
    trigger.focus();
    fireEvent.click(trigger);

    const first = screen.getByRole('menuitem', { name: 'First Action' });
    const second = screen.getByRole('menuitem', { name: 'Second Action' });
    expect(first).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(second).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Tab' });
    expect(first).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('keeps an open Dialog mounted when clicking, tabbing through, and pressing Escape on [data-toast-container]', () => {
    function DialogWithToastFixture() {
      const [isDialogOpen, setIsDialogOpen] = useState(true);
      const [isToastVisible, setIsToastVisible] = useState(true);
      const { overlayRef } = useOverlay(isDialogOpen, () => setIsDialogOpen(false));

      return (
        <div>
          <button type="button">Background Button</button>
          {isDialogOpen && (
            <div ref={overlayRef} role="dialog" aria-modal="true" aria-label="Compose Broadcast">
              <input aria-label="Subject" defaultValue="RSVP Reminder" />
              <button type="button">Send Test</button>
            </div>
          )}
          {isToastVisible && (
            <div data-toast-container role="region" aria-label="Notifications">
              <div data-toast-item tabIndex={-1}>
                <span role="alert">Failed to dispatch test broadcast</span>
                <button type="button">Retry</button>
                <button
                  type="button"
                  aria-label="Close notification"
                  onClick={() => setIsToastVisible(false)}
                >
                  ×
                </button>
              </div>
            </div>
          )}
        </div>
      );
    }

    render(<DialogWithToastFixture />);

    const dialog = screen.getByRole('dialog', { name: 'Compose Broadcast' });
    const subjectInput = screen.getByLabelText('Subject');
    const sendTestBtn = screen.getByRole('button', { name: 'Send Test' });
    const retryBtn = screen.getByRole('button', { name: 'Retry' });
    const closeToastBtn = screen.getByRole('button', { name: 'Close notification' });

    expect(subjectInput).toHaveFocus();

    // 1. Pointer click inside [data-toast-container] keeps Dialog open
    fireEvent.mouseDown(retryBtn);
    fireEvent.mouseUp(retryBtn);
    fireEvent.click(retryBtn);
    expect(dialog).toBeInTheDocument();

    // 2. Tab cycling bridges Dialog <-> [data-toast-container] without escaping to Background Button
    sendTestBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(retryBtn).toHaveFocus();

    // Shift+Tab from first toast control returns to last Dialog control
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(sendTestBtn).toHaveFocus();

    // Shift+Tab from first Dialog control wraps to last toast control
    subjectInput.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(closeToastBtn).toHaveFocus();

    // Tab from last toast control wraps back to first Dialog control
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(subjectInput).toHaveFocus();
    expect(dialog).toBeInTheDocument();

    // 3. Pressing Escape while focused inside [data-toast-container] skips closing Dialog
    retryBtn.focus();
    fireEvent.keyDown(retryBtn, { key: 'Escape' });
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(dialog).toBeInTheDocument();

    // Pressing Escape when focus returns to Dialog closes Dialog normally
    subjectInput.focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Compose Broadcast' })).not.toBeInTheDocument();
  });

  it('isolates real Dialog overlays from ToastProvider clicks, Tab cycling, and Escape toast dismissal', () => {
    const onClose = jest.fn();
    const onRetry = jest.fn();

    function RealDialogWithToast() {
      const { addToast } = useToast();
      return (
        <Dialog isOpen={true} onClose={onClose} title="Compose Multi-Channel Broadcast">
          <input aria-label="Subject" defaultValue="RSVP Reminder" />
          <button
            type="button"
            onClick={() =>
              addToast('Failed to dispatch test broadcast', 'error', undefined, undefined, {
                label: 'Retry',
                onClick: onRetry,
              })
            }
          >
            Send Test to Me
          </button>
        </Dialog>
      );
    }

    render(
      <ToastProvider>
        <RealDialogWithToast />
      </ToastProvider>
    );

    const subjectInput = screen.getByLabelText('Subject');
    const sendTestBtn = screen.getByRole('button', { name: 'Send Test to Me' });

    fireEvent.click(sendTestBtn);
    const retryBtn = screen.getByRole('button', { name: 'Retry' });
    const closeToastBtn = screen.getByRole('button', { name: /close notification/i });

    // Clicking inside [data-toast-container] does not close Dialog
    const toastRegion = screen.getByRole('region', { name: 'Notifications' });
    fireEvent.mouseDown(toastRegion);
    fireEvent.mouseUp(toastRegion);
    expect(onClose).not.toHaveBeenCalled();

    // Tabbing from last Dialog control enters [data-toast-container]
    sendTestBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(retryBtn).toHaveFocus();

    // Tabbing from last toast control wraps back to first Dialog control
    closeToastBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(subjectInput).toHaveFocus();

    // Escape on focused toast dismisses toast without closing Dialog
    retryBtn.focus();
    fireEvent.keyDown(retryBtn, { key: 'Escape' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(subjectInput).toHaveFocus();
  });

  test('includes trailing aria-disabled="true" busy controls in Tab wrapping so focus never escapes modal', () => {
    render(
      <Dialog isOpen={true} onClose={jest.fn()} title="Busy Action Modal">
        <input aria-label="Passcode" defaultValue="WED2026" />
        <button type="button" aria-disabled="true" aria-busy="true">
          Access Portal
        </button>
      </Dialog>
    );

    const passcodeInput = screen.getByLabelText('Passcode');
    const busySubmitBtn = screen.getByRole('button', { name: 'Access Portal' });

    expect(passcodeInput).toHaveFocus();

    // Shift+Tab from first element wraps to trailing aria-disabled button
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(busySubmitBtn).toHaveFocus();

    // Tab from trailing aria-disabled button wraps back to first element inside modal
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: false });
    expect(passcodeInput).toHaveFocus();
  });

  test('recovers focus inside the active dialog when the currently focused control unmounts', () => {
    function StepModal() {
      const [step, setStep] = useState<'one' | 'two'>('one');
      return (
        <Dialog isOpen={true} onClose={jest.fn()} title="Multi-Step Dialog">
          {step === 'one' ? (
            <button type="button" onClick={() => setStep('two')}>
              Continue to Step 2
            </button>
          ) : (
            <div>
              <button type="button" onClick={() => setStep('one')}>
                Back to Step 1
              </button>
              <button type="button">Finish</button>
            </div>
          )}
        </Dialog>
      );
    }

    render(<StepModal />);
    const dialog = screen.getByRole('dialog', { name: 'Multi-Step Dialog' });
    const continueBtn = screen.getByRole('button', { name: 'Continue to Step 2' });
    continueBtn.focus();
    expect(continueBtn).toHaveFocus();

    fireEvent.click(continueBtn);

    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(screen.getByRole('button', { name: 'Back to Step 1' })).toHaveFocus();
  });

  test('recovers focus inside the active dialog when the focused control becomes disabled, hidden, inert, or non-tabbable', async () => {
    function DisablingControlsModal() {
      const [isActionDisabled, setIsActionDisabled] = useState(false);
      const [isSecondaryHidden, setIsSecondaryHidden] = useState(false);
      const [isGroupInert, setIsGroupInert] = useState(false);
      const [isNonTabbable, setIsNonTabbable] = useState(false);

      return (
        <Dialog isOpen={true} onClose={jest.fn()} title="State Transition Dialog">
          <button type="button">Fallback Action</button>
          <button
            type="button"
            disabled={isActionDisabled}
            onClick={() => setIsActionDisabled(true)}
          >
            Disable Self
          </button>
          <button
            type="button"
            hidden={isSecondaryHidden}
            onClick={() => setIsSecondaryHidden(true)}
          >
            Hide Self
          </button>
          <div inert={isGroupInert}>
            <button type="button" onClick={() => setIsGroupInert(true)}>
              Inert Self
            </button>
          </div>
          <button
            type="button"
            tabIndex={isNonTabbable ? -1 : 0}
            onClick={() => setIsNonTabbable(true)}
          >
            Make Non-Tabbable
          </button>
        </Dialog>
      );
    }

    render(<DisablingControlsModal />);
    const dialog = screen.getByRole('dialog', { name: 'State Transition Dialog' });
    const fallbackBtn = screen.getByRole('button', { name: 'Fallback Action' });

    // 1. Focused control becomes disabled
    const disableSelfBtn = screen.getByRole('button', { name: 'Disable Self' });
    disableSelfBtn.focus();
    expect(disableSelfBtn).toHaveFocus();
    fireEvent.click(disableSelfBtn);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(fallbackBtn).toHaveFocus();

    // 2. Focused control becomes hidden
    const hideSelfBtn = screen.getByRole('button', { name: 'Hide Self' });
    hideSelfBtn.focus();
    expect(hideSelfBtn).toHaveFocus();
    fireEvent.click(hideSelfBtn);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(fallbackBtn).toHaveFocus();

    // 3. Focused control's wrapper becomes inert
    const inertSelfBtn = screen.getByRole('button', { name: 'Inert Self' });
    inertSelfBtn.focus();
    expect(inertSelfBtn).toHaveFocus();
    fireEvent.click(inertSelfBtn);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(fallbackBtn).toHaveFocus();

    // 4. Focused control becomes non-tabbable (tabindex="-1")
    const nonTabbableBtn = screen.getByRole('button', { name: 'Make Non-Tabbable' });
    nonTabbableBtn.focus();
    expect(nonTabbableBtn).toHaveFocus();
    fireEvent.click(nonTabbableBtn);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(fallbackBtn).toHaveFocus();

    // 5. Imperative DOM attribute mutation (aria-hidden="true") recovered by MutationObserver
    const extraBtn = document.createElement('button');
    extraBtn.type = 'button';
    extraBtn.textContent = 'Imperative Control';
    dialog.appendChild(extraBtn);
    extraBtn.focus();
    expect(extraBtn).toHaveFocus();
    extraBtn.setAttribute('aria-hidden', 'true');
    await Promise.resolve();
    await Promise.resolve();
    expect(fallbackBtn).toHaveFocus();
  });

  test('falls back to modal container with tabindex="-1" without looping when no tabbable controls remain', async () => {
    function AllDisabledModal() {
      const [isDisabled, setIsDisabled] = useState(false);
      const { overlayRef } = useOverlay(true, jest.fn());

      return (
        <div ref={overlayRef} role="dialog" aria-modal="true" aria-label="Empty Fallback Dialog">
          <button type="button" disabled={isDisabled} onClick={() => setIsDisabled(true)}>
            Only Control
          </button>
        </div>
      );
    }

    render(<AllDisabledModal />);
    const dialog = screen.getByRole('dialog', { name: 'Empty Fallback Dialog' });
    const onlyBtn = screen.getByRole('button', { name: 'Only Control' });
    const focusSpy = jest.spyOn(dialog, 'focus');

    onlyBtn.focus();
    expect(onlyBtn).toHaveFocus();

    fireEvent.click(onlyBtn);

    expect(dialog).toHaveAttribute('tabindex', '-1');
    expect(dialog).toHaveFocus();
    const callsAfterRecovery = focusSpy.mock.calls.length;
    expect(callsAfterRecovery).toBe(1);

    // Flush microtasks so MutationObserver callback from setting tabindex="-1" runs
    await Promise.resolve();
    await Promise.resolve();

    expect(dialog).toHaveFocus();
    expect(focusSpy.mock.calls.length).toBe(callsAfterRecovery);
    focusSpy.mockRestore();
  });
});
