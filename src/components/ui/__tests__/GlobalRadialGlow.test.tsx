import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { GlobalRadialGlow } from '../GlobalRadialGlow';

const mockUsePathname = jest.fn<string | null, []>(() => '/');

jest.mock('next/navigation', () => ({
  usePathname: () => mockUsePathname(),
}));

describe('GlobalRadialGlow', () => {
  beforeEach(() => {
    mockUsePathname.mockReturnValue('/');
  });

  it('renders a calm static radial glow on guest routes without infinite pulse-scale animation', () => {
    const { container } = render(<GlobalRadialGlow />);
    const glowLayer = container.querySelector('.absolute.inset-0') as HTMLElement | null;

    expect(glowLayer).toBeInTheDocument();
    expect(glowLayer?.style.background).toContain('radial-gradient');
    expect(glowLayer).not.toHaveClass('animate-pulse-scale');
    expect(glowLayer).not.toHaveClass('motion-safe:animate-pulse-scale');
    expect(container.querySelector('.animate-pulse-scale')).toBeNull();
  });

  it('does not render on admin routes', () => {
    mockUsePathname.mockReturnValue('/admin/dashboard');
    const { container } = render(<GlobalRadialGlow />);

    expect(container.firstChild).toBeNull();
  });
});
