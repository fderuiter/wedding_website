import React, { useRef, useState } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { Overlay } from '../Overlay';

expect.extend(toHaveNoViolations);

describe('Overlay', () => {
  test('Overlay renders without crashing', () => {
    render(<Overlay isOpen={true} onClose={() => {}}>Content</Overlay>);
  });

  test('forwards ref to inner panel and merges custom className via cn()', () => {
    const ref = React.createRef<HTMLDivElement>();
    render(
      <Overlay ref={ref} isOpen={true} onClose={() => {}} className="custom-overlay-content">
        <div>Content</div>
      </Overlay>
    );

    expect(ref.current).toBeInstanceOf(HTMLDivElement);
    expect(ref.current).toHaveClass('custom-overlay-content');
  });

  test('does not default to dialog role or aria-modal', () => {
    const { queryAllByRole, container } = render(
      <Overlay isOpen={true} onClose={() => {}}>
        <div>Content</div>
      </Overlay>
    );

    expect(queryAllByRole('dialog')).toHaveLength(0);
    const outerElement = container.firstChild as HTMLElement;
    expect(outerElement).not.toHaveAttribute('role');
    expect(outerElement).not.toHaveAttribute('aria-modal');
  });

  test('correctly forwards optional role and aria-modal props when provided', () => {
    const { getByRole } = render(
      <Overlay isOpen={true} onClose={() => {}} role="alertdialog" aria-modal="true">
        <div>Content</div>
      </Overlay>
    );

    const alertDialog = getByRole('alertdialog');
    expect(alertDialog).toBeInTheDocument();
    expect(alertDialog).toHaveAttribute('aria-modal', 'true');
  });

  test('renders standalone dialog role without duplicate dialog roles', () => {
    const { getAllByRole } = render(
      <Overlay isOpen={true} onClose={() => {}} role="dialog" aria-modal="true">
        <div>Content</div>
      </Overlay>
    );

    const dialogs = getAllByRole('dialog');
    expect(dialogs).toHaveLength(1);
  });

  test('passes automated axe accessibility audits when open as a dialog', async () => {
    const { container } = render(
      <Overlay isOpen={true} onClose={() => {}} role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h2 id="dialog-title">Dialog Title</h2>
        <p>Dialog body content</p>
      </Overlay>
    );

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  test('forwards aria-label (ARIA14) for standalone modal dialogs and passes axe', async () => {
    const { container } = render(
      <Overlay isOpen={true} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Mobile navigation menu">
        <button type="button">Close navigation menu</button>
      </Overlay>
    );

    const dialog = screen.getByRole('dialog', { name: 'Mobile navigation menu' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(await axe(container)).toHaveNoViolations();
  });

  test('excludes optional triggerRef from outside mousedown so toggle button closes cleanly', async () => {
    function TriggeredOverlayFixture() {
      const [open, setOpen] = useState(false);
      const triggerRef = useRef<HTMLButtonElement>(null);

      return (
        <div>
          <button
            ref={triggerRef}
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((prev) => !prev)}
          >
            Toggle Drawer
          </button>
          <Overlay
            isOpen={open}
            onClose={() => setOpen(false)}
            triggerRef={triggerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Test Drawer"
          >
            <button type="button" onClick={() => setOpen(false)}>
              Close Drawer
            </button>
          </Overlay>
        </div>
      );
    }

    render(<TriggeredOverlayFixture />);
    const trigger = screen.getByRole('button', { name: 'Toggle Drawer' });

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('dialog', { name: 'Test Drawer' })).toBeInTheDocument();

    fireEvent.mouseDown(trigger);
    fireEvent.mouseUp(trigger);
    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  test.each(['scale', 'slide-down', 'fade'] as const)(
    'applies CSS transition classes, data-animation="%s", and theme --overlay-duration token',
    (animationType) => {
      const panelRef = React.createRef<HTMLDivElement>();
      render(
        <Overlay
          ref={panelRef}
          isOpen={true}
          onClose={() => {}}
          animationType={animationType}
          role="dialog"
          aria-modal="true"
          aria-label={`Test ${animationType} dialog`}
        >
          <div>Panel content</div>
        </Overlay>
      );

      const backdrop = screen.getByRole('dialog', { name: `Test ${animationType} dialog` });
      expect(backdrop).toHaveClass('overlay-backdrop');
      expect(backdrop).toHaveAttribute('data-state', 'open');
      expect(backdrop.style.getPropertyValue('--overlay-duration')).toMatch(/^\d+(\.\d+)?s$/);

      expect(panelRef.current).toHaveClass('overlay-panel');
      expect(panelRef.current).toHaveAttribute('data-animation', animationType);
      expect(panelRef.current).toHaveAttribute('data-state', 'open');
    }
  );

  describe('exit transition lifecycle and reduced-motion guards', () => {
    const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      'userAgent'
    );
    const originalWebdriverDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      'webdriver'
    );
    const originalMatchMedia = window.matchMedia;

    function mockBrowserEnvironment({
      userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
      webdriver = false,
      reducedMotion = false,
    }: {
      userAgent?: string;
      webdriver?: boolean;
      reducedMotion?: boolean;
    } = {}) {
      Object.defineProperty(window.navigator, 'userAgent', {
        configurable: true,
        value: userAgent,
      });
      Object.defineProperty(window.navigator, 'webdriver', {
        configurable: true,
        value: webdriver,
      });
      window.matchMedia = jest.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
        media: query,
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(),
      }));
    }

    afterEach(() => {
      jest.useRealTimers();
      if (originalUserAgentDescriptor) {
        Object.defineProperty(window.navigator, 'userAgent', originalUserAgentDescriptor);
      }
      if (originalWebdriverDescriptor) {
        Object.defineProperty(window.navigator, 'webdriver', originalWebdriverDescriptor);
      }
      window.matchMedia = originalMatchMedia;
    });

    test('unmounts immediately without waiting for timers when prefers-reduced-motion: reduce matches', () => {
      jest.useFakeTimers();
      mockBrowserEnvironment({ reducedMotion: true });

      const { rerender } = render(
        <Overlay isOpen={true} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Reduced motion modal">
          <div>Reduced motion content</div>
        </Overlay>
      );

      expect(screen.getByRole('dialog', { name: 'Reduced motion modal' })).toHaveAttribute(
        'data-state',
        'open'
      );

      rerender(
        <Overlay isOpen={false} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Reduced motion modal">
          <div>Reduced motion content</div>
        </Overlay>
      );

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.queryByText('Reduced motion content')).not.toBeInTheDocument();
    });

    test.each([
      { label: 'navigator.webdriver is true', env: { webdriver: true } },
      { label: 'HeadlessChrome userAgent', env: { userAgent: 'Mozilla/5.0 HeadlessChrome/120.0.0.0' } },
    ])('skips exit delay when $label', ({ env }) => {
      jest.useFakeTimers();
      mockBrowserEnvironment(env);

      const { rerender } = render(
        <Overlay isOpen={true} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Automation modal">
          <div>Automation content</div>
        </Overlay>
      );

      rerender(
        <Overlay isOpen={false} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Automation modal">
          <div>Automation content</div>
        </Overlay>
      );

      expect(screen.queryByText('Automation content')).not.toBeInTheDocument();
    });

    test('unmounts cleanly on backdrop transitionEnd and ignores bubbled child transitionEnd', () => {
      jest.useFakeTimers();
      mockBrowserEnvironment();

      const { rerender } = render(
        <Overlay isOpen={true} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Animated modal">
          <div data-testid="inner-child">Animated content</div>
        </Overlay>
      );

      // Promote entering -> open across double rAF
      act(() => {
        jest.advanceTimersByTime(50);
      });
      const backdrop = screen.getByRole('dialog', { name: 'Animated modal' });
      expect(backdrop).toHaveAttribute('data-state', 'open');

      // Begin exit
      rerender(
        <Overlay isOpen={false} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Animated modal">
          <div data-testid="inner-child">Animated content</div>
        </Overlay>
      );

      expect(backdrop).toHaveAttribute('data-state', 'exiting');
      expect(backdrop).toHaveAttribute('aria-hidden', 'true');

      // Bubbled child transitionEnd should NOT unmount the overlay
      fireEvent.transitionEnd(screen.getByTestId('inner-child'));
      expect(screen.getByTestId('inner-child')).toBeInTheDocument();

      // Backdrop transitionEnd completes the exit and unmounts
      fireEvent.transitionEnd(backdrop);
      expect(screen.queryByTestId('inner-child')).not.toBeInTheDocument();
    });

    test('unmounts via deterministic fallback timeout if transitionEnd does not fire', () => {
      jest.useFakeTimers();
      mockBrowserEnvironment();

      const { rerender } = render(
        <Overlay isOpen={true} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Fallback modal">
          <div>Fallback content</div>
        </Overlay>
      );

      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(screen.getByRole('dialog', { name: 'Fallback modal' })).toHaveAttribute(
        'data-state',
        'open'
      );

      rerender(
        <Overlay isOpen={false} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Fallback modal">
          <div>Fallback content</div>
        </Overlay>
      );

      expect(screen.getByText('Fallback content')).toBeInTheDocument();

      // Advance past duration + 50ms fallback buffer
      act(() => {
        jest.advanceTimersByTime(400);
      });
      expect(screen.queryByText('Fallback content')).not.toBeInTheDocument();
    });

    test('handles rapid open, close, and reopen cycles without stale unmount timers or orphaned portals', () => {
      jest.useFakeTimers();
      mockBrowserEnvironment();

      const { rerender } = render(
        <Overlay isOpen={false} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Rapid modal">
          <div>Rapid content</div>
        </Overlay>
      );

      // Open
      rerender(
        <Overlay isOpen={true} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Rapid modal">
          <div>Rapid content</div>
        </Overlay>
      );
      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(screen.getByRole('dialog', { name: 'Rapid modal' })).toHaveAttribute(
        'data-state',
        'open'
      );

      // Close (starts exiting timer)
      rerender(
        <Overlay isOpen={false} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Rapid modal">
          <div>Rapid content</div>
        </Overlay>
      );
      expect(screen.getByText('Rapid content')).toBeInTheDocument();

      // Reopen before exit timer fires
      act(() => {
        jest.advanceTimersByTime(100);
      });
      rerender(
        <Overlay isOpen={true} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Rapid modal">
          <div>Rapid content</div>
        </Overlay>
      );

      // Advance well past original fallback timeout — overlay must remain mounted and open
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      const dialogs = screen.getAllByRole('dialog', { name: 'Rapid modal' });
      expect(dialogs).toHaveLength(1);
      expect(dialogs[0]).toHaveAttribute('data-state', 'open');

      // Final close unmounts cleanly with zero orphaned portals
      rerender(
        <Overlay isOpen={false} onClose={() => {}} role="dialog" aria-modal="true" aria-label="Rapid modal">
          <div>Rapid content</div>
        </Overlay>
      );
      act(() => {
        jest.advanceTimersByTime(400);
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(document.body.querySelectorAll('.overlay-backdrop')).toHaveLength(0);
    });
  });
});

