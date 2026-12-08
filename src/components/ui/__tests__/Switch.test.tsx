import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { Switch } from '../Switch';

expect.extend(toHaveNoViolations);

describe('Switch', () => {
  it('renders with role="switch", aria-checked, and calibrated OFF track classes', () => {
    render(<Switch checked={false} aria-label="Auto-Approve Uploads" />);

    const toggle = screen.getByRole('switch', { name: 'Auto-Approve Uploads' });
    expect(toggle).toHaveAttribute('type', 'button');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveClass('bg-stone-500');
  });

  it('calls onCheckedChange with toggled state and supports onClick', () => {
    const onCheckedChange = jest.fn();
    const onClick = jest.fn();

    const { rerender } = render(
      <Switch
        checked={false}
        onCheckedChange={onCheckedChange}
        onClick={onClick}
        aria-label="Confirmed gifts only"
      />
    );

    const toggle = screen.getByRole('switch', { name: 'Confirmed gifts only' });
    fireEvent.click(toggle);

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).toHaveBeenCalledWith(true);

    rerender(
      <Switch
        checked={true}
        onCheckedChange={onCheckedChange}
        onClick={onClick}
        aria-label="Confirmed gifts only"
      />
    );

    fireEvent.click(toggle);
    expect(onCheckedChange).toHaveBeenCalledWith(false);
  });

  it('does not toggle when disabled', () => {
    const onCheckedChange = jest.fn();
    render(
      <Switch
        checked={false}
        disabled
        onCheckedChange={onCheckedChange}
        aria-label="Disabled switch"
      />
    );

    const toggle = screen.getByRole('switch', { name: 'Disabled switch' });
    expect(toggle).toBeDisabled();
    fireEvent.click(toggle);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('supports size, tone, className merging, and ref forwarding', () => {
    const ref = React.createRef<HTMLButtonElement>();
    render(
      <Switch
        ref={ref}
        checked={true}
        size="sm"
        tone="success"
        className="custom-switch-class"
        aria-label="Compact success switch"
      />
    );

    const toggle = screen.getByRole('switch', { name: 'Compact success switch' });
    expect(ref.current).toBe(toggle);
    expect(toggle).toHaveClass('h-4', 'w-7', 'bg-[var(--btn-success-bg,#15803d)]', 'custom-switch-class');
  });

  it('has no axe accessibility violations in checked or unchecked states', async () => {
    const { container } = render(
      <div>
        <span id="switch-label">Auto-Approve Uploads</span>
        <Switch checked={false} aria-labelledby="switch-label" />
        <Switch checked={true} aria-label="Confirmed gifts only" size="sm" />
      </div>
    );

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });
});
