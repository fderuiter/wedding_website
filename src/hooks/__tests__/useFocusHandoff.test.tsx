import { useRef, useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useFocusHandoff } from '../useFocusHandoff';

function SyncHandoffHarness() {
  const [editing, setEditing] = useState(false);
  const statusRef = useRef<HTMLSpanElement | null>(null);
  const { requestFocusHandoff } = useFocusHandoff();

  return (
    <div>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            requestFocusHandoff(() => statusRef.current);
            setEditing(false);
          }}
        >
          <input id="edit-name-input" aria-label="Full Name" defaultValue="Alex" />
          <button type="submit">Save</button>
        </form>
      ) : (
        <div>
          <span ref={statusRef} data-testid="saved-status">
            Saved
          </span>
          <button
            type="button"
            onClick={() => {
              requestFocusHandoff('#edit-name-input');
              setEditing(true);
            }}
          >
            Edit
          </button>
        </div>
      )}
    </div>
  );
}

function AsyncHandoffHarness({
  mountTarget,
  timeoutMs = 500,
}: {
  mountTarget: boolean;
  timeoutMs?: number;
}) {
  const [showAsync, setShowAsync] = useState(false);
  const { requestFocusHandoff, cancelFocusHandoff } = useFocusHandoff();

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          requestFocusHandoff('#async-target', {
            fallback: '#fallback-target',
            timeoutMs,
          });
          if (mountTarget) {
            window.setTimeout(() => setShowAsync(true), 15);
          }
        }}
      >
        Trigger Async
      </button>
      <button type="button" onClick={cancelFocusHandoff}>
        Cancel Handoff
      </button>
      <button id="fallback-target" type="button">
        Fallback Button
      </button>
      {showAsync && <input id="async-target" aria-label="Async Input" />}
    </div>
  );
}

describe('useFocusHandoff', () => {
  it('moves focus synchronously after commit to inputs and non-tabbable summaries without dropping to document.body', () => {
    render(<SyncHandoffHarness />);

    const editBtn = screen.getByRole('button', { name: 'Edit' });
    editBtn.focus();
    fireEvent.click(editBtn);

    const nameInput = screen.getByLabelText('Full Name');
    expect(document.activeElement).toBe(nameInput);

    const saveBtn = screen.getByRole('button', { name: 'Save' });
    saveBtn.focus();
    fireEvent.click(saveBtn);

    const statusEl = screen.getByTestId('saved-status');
    expect(statusEl).toHaveAttribute('tabindex', '-1');
    expect(document.activeElement).toBe(statusEl);
  });

  it('observes asynchronously mounted targets and focuses them once connected', async () => {
    render(<AsyncHandoffHarness mountTarget={true} />);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger Async' }));

    const asyncInput = await screen.findByLabelText('Async Input');
    await waitFor(() => {
      expect(document.activeElement).toBe(asyncInput);
    });
  });

  it('focuses fallback target when primary target does not mount within timeoutMs', async () => {
    jest.useFakeTimers();
    try {
      render(<AsyncHandoffHarness mountTarget={false} timeoutMs={60} />);

      fireEvent.click(screen.getByRole('button', { name: 'Trigger Async' }));
      act(() => {
        jest.advanceTimersByTime(100);
      });

      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fallback Button' }));
    } finally {
      jest.useRealTimers();
    }
  });
});
