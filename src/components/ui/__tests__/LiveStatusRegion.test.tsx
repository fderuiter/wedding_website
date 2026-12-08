import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import { LiveStatusRegion } from '../LiveStatusRegion';

describe('LiveStatusRegion', () => {
  it('renders a polite atomic status region hidden visually by default and passes jest-axe', async () => {
    const ref = createRef<HTMLDivElement>();
    const { container } = render(
      <LiveStatusRegion ref={ref} data-testid="live-status">
        Showing 4 attractions.
      </LiveStatusRegion>
    );

    const region = screen.getByRole('status');
    expect(region).toBe(screen.getByTestId('live-status'));
    expect(region.tagName).toBe('DIV');
    expect(ref.current).toBe(region);
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveAttribute('aria-atomic', 'true');
    expect(region).toHaveClass('sr-only');
    expect(region).toHaveTextContent('Showing 4 attractions.');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('supports visible rendering when visuallyHidden is false and passes jest-axe', async () => {
    const { container } = render(
      <LiveStatusRegion visuallyHidden={false} className="text-sm font-medium">
        Saved changes
      </LiveStatusRegion>
    );

    const region = screen.getByRole('status');
    expect(region.tagName).toBe('DIV');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveAttribute('aria-atomic', 'true');
    expect(region).not.toHaveClass('sr-only');
    expect(region).toHaveClass('text-sm', 'font-medium');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('supports assertive politeness with role="alert" and aria-live="assertive" and passes jest-axe', async () => {
    const { container } = render(
      <LiveStatusRegion politeness="assertive" visuallyHidden={false} className="text-red-800">
        Failed to load floorplan data.
      </LiveStatusRegion>
    );

    const alertRegion = screen.getByRole('alert');
    expect(alertRegion.tagName).toBe('DIV');
    expect(alertRegion).toHaveAttribute('aria-live', 'assertive');
    expect(alertRegion).toHaveAttribute('aria-atomic', 'true');
    expect(alertRegion).not.toHaveClass('sr-only');
    expect(alertRegion).toHaveTextContent('Failed to load floorplan data.');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('supports inline span rendering via as="span" and passes jest-axe', async () => {
    const ref = createRef<HTMLSpanElement>();
    const { container } = render(
      <LiveStatusRegion ref={ref} as="span" visuallyHidden={false} className="font-medium">
        Event RSVP saved!
      </LiveStatusRegion>
    );

    const region = screen.getByRole('status');
    expect(region.tagName).toBe('SPAN');
    expect(ref.current).toBe(region);
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveAttribute('aria-atomic', 'true');
    expect(region).not.toHaveClass('sr-only');
    expect(region).toHaveTextContent('Event RSVP saved!');
    expect(await axe(container)).toHaveNoViolations();
  });
});
