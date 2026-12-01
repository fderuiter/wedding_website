import { render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import { LiveStatusRegion } from '../LiveStatusRegion';

describe('LiveStatusRegion', () => {
  it('renders a polite atomic status region hidden visually by default and passes jest-axe', async () => {
    const { container } = render(
      <LiveStatusRegion data-testid="live-status">Showing 4 attractions.</LiveStatusRegion>
    );

    const region = screen.getByRole('status');
    expect(region).toBe(screen.getByTestId('live-status'));
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveAttribute('aria-atomic', 'true');
    expect(region).toHaveClass('sr-only');
    expect(region).toHaveTextContent('Showing 4 attractions.');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('supports visible rendering when visuallyHidden is false', () => {
    render(
      <LiveStatusRegion visuallyHidden={false} className="text-sm font-medium">
        Saved changes
      </LiveStatusRegion>
    );

    const region = screen.getByRole('status');
    expect(region).not.toHaveClass('sr-only');
    expect(region).toHaveClass('text-sm', 'font-medium');
  });
});
