import { render, fireEvent, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import { MotionToggle } from '../MotionToggle';
import { ThemeProvider } from '@/components/ThemeProvider';

describe('MotionToggle', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    localStorage.clear();
    document.cookie = 'motion_preference=; path=/; max-age=0';
    document.documentElement.removeAttribute('data-motion');
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
  });

  it('toggles motion preference, updates aria-pressed, persists to storage/cookie, and announces status', async () => {
    const { container } = render(
      <ThemeProvider>
        <MotionToggle />
      </ThemeProvider>
    );

    const button = screen.getByRole('button', { name: 'Pause motion' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement.getAttribute('data-motion')).toBeNull();

    fireEvent.click(button);

    expect(button).toHaveTextContent('Resume motion');
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduced');
    expect(localStorage.getItem('motion_preference')).toBe('reduced');
    expect(document.cookie).toContain('motion_preference=reduced');
    expect(screen.getByTestId('motion-toggle-live-status')).toHaveTextContent(
      'Animations paused site-wide'
    );

    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(button);

    expect(button).toHaveTextContent('Pause motion');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement.getAttribute('data-motion')).toBe('full');
    expect(localStorage.getItem('motion_preference')).toBe('full');
    expect(document.cookie).toContain('motion_preference=full');
    expect(screen.getByTestId('motion-toggle-live-status')).toHaveTextContent(
      'Animations resumed site-wide'
    );
  });

  it('defaults to paused state when OS prefers-reduced-motion is enabled and allows manual override', () => {
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    render(
      <ThemeProvider>
        <MotionToggle />
      </ThemeProvider>
    );

    const button = screen.getByRole('button', { name: 'Resume motion' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduced');

    fireEvent.click(button);

    expect(button).toHaveTextContent('Pause motion');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement.getAttribute('data-motion')).toBe('full');
    expect(localStorage.getItem('motion_preference')).toBe('full');
  });

  it('delegates status announcements when onToggle is provided', () => {
    const onToggle = jest.fn();

    render(
      <ThemeProvider>
        <MotionToggle onToggle={onToggle} />
      </ThemeProvider>
    );

    expect(screen.queryByTestId('motion-toggle-live-status')).not.toBeInTheDocument();

    const button = screen.getByRole('button', { name: 'Pause motion' });
    fireEvent.click(button);

    expect(onToggle).toHaveBeenCalledWith(true, 'Animations paused site-wide');
  });
});
