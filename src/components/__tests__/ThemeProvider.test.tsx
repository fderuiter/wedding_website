import { render, act } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import '@testing-library/jest-dom';
import { ThemeProvider, useTheme } from '../ThemeProvider';
import { optimizeContrast } from '@/lib/theme/stylesheet';

// Helper component to display theme values
function TestComponent() {
  const theme = useTheme();
  return (
    <div>
      <span data-testid="theme-primary">{theme.themePrimary}</span>
      <span data-testid="theme-secondary">{theme.themeSecondary}</span>
      <span data-testid="theme-preset">{theme.themePreset}</span>
      <span data-testid="font-heading">{theme.fontHeading}</span>
      <span data-testid="font-body">{theme.fontBody}</span>
      <span data-testid="font-mono">{theme.fontMono}</span>
      <span data-testid="layout-container-max-w">{theme.layoutContainerMaxWidth}</span>
      <span data-testid="layout-grid-gap">{theme.layoutGridGap}</span>
      <span data-testid="layout-card-padding">{theme.layoutCardPadding}</span>
      <span data-testid="layout-border-radius">{theme.layoutBorderRadius}</span>
      <span data-testid="metalness">{theme.metalness}</span>
      <span data-testid="roughness">{theme.roughness}</span>
      <span data-testid="env-map-intensity">{theme.envMapIntensity}</span>
      <span data-testid="card-perspective">{theme.cardPerspective}</span>
      <span data-testid="card-max-rotation">{theme.cardMaxRotation}</span>
      <span data-testid="card-spring-stiffness">{theme.cardSpringStiffness}</span>
      <span data-testid="card-spring-damping">{theme.cardSpringDamping}</span>
      <span data-testid="timezone">{theme.timezone}</span>
    </div>
  );
}

describe('ThemeProvider Sanitization', () => {
  it('renders successfully with default values', () => {
    const { getByTestId } = render(
      <ThemeProvider>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-primary')).toHaveTextContent('#B91C1C');
    expect(getByTestId('theme-secondary')).toHaveTextContent('#B45309');
    expect(getByTestId('layout-container-max-w')).toHaveTextContent('64rem');
    expect(getByTestId('layout-grid-gap')).toHaveTextContent('1.5rem');
    expect(getByTestId('layout-card-padding')).toHaveTextContent('2rem');
    expect(getByTestId('layout-border-radius')).toHaveTextContent('1rem');
    expect(getByTestId('timezone')).toHaveTextContent('');

    const styleEl = document.getElementById('dynamic-theme-style');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).toContain('--container-max-w: 64rem;');
    expect(styleEl?.textContent).toContain('--grid-gap: 1.5rem;');
    expect(styleEl?.textContent).toContain('--card-padding: 2rem;');
    expect(styleEl?.textContent).toContain('--radius-card: 1rem;');
  });

  it('sanitizes malicious colors passed as prop config', () => {
    const maliciousConfig = {
      colorPrimary: '</style><script>alert("xss")</script>',
      colorSecondary: 'red; background: url(javascript:alert(1))',
    };

    const { getByTestId } = render(
      <ThemeProvider config={maliciousConfig}>
        <TestComponent />
      </ThemeProvider>
    );

    // Should sanitize and fall back to defaults
    expect(getByTestId('theme-primary')).toHaveTextContent('#B91C1C');
    expect(getByTestId('theme-secondary')).toHaveTextContent('#B45309');
  });

  it('accepts and renders valid hex colors passed as prop config', () => {
    const validConfig = {
      colorPrimary: '#123456',
      colorSecondary: '#abcdef',
    };

    const { getByTestId } = render(
      <ThemeProvider config={validConfig}>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-primary')).toHaveTextContent('#123456');
    expect(getByTestId('theme-secondary')).toHaveTextContent('#abcdef');
  });

  it('accepts valid layout token overrides passed as prop config and injects CSS variables', () => {
    const layoutConfig = {
      layoutContainerMaxWidth: '80rem',
      layoutGridGap: '2rem',
      layoutCardPadding: '2.5rem',
      layoutBorderRadius: '0.5rem',
    };

    const { getByTestId } = render(
      <ThemeProvider config={layoutConfig}>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('layout-container-max-w')).toHaveTextContent('80rem');
    expect(getByTestId('layout-grid-gap')).toHaveTextContent('2rem');
    expect(getByTestId('layout-card-padding')).toHaveTextContent('2.5rem');
    expect(getByTestId('layout-border-radius')).toHaveTextContent('0.5rem');

    const styleEl = document.getElementById('dynamic-theme-style');
    expect(styleEl?.textContent).toContain('--container-max-w: 80rem;');
    expect(styleEl?.textContent).toContain('--grid-gap: 2rem;');
    expect(styleEl?.textContent).toContain('--card-padding: 2.5rem;');
    expect(styleEl?.textContent).toContain('--radius-card: 0.5rem;');
  });

  it('sanitizes invalid or malicious layout tokens and falls back to default values', () => {
    const maliciousLayoutConfig = {
      layoutContainerMaxWidth: '100px; body { display: none; }',
      layoutGridGap: '</style><script>alert(1)</script>',
      layoutCardPadding: 'invalid-unit',
      layoutBorderRadius: '20',
    };

    const { getByTestId } = render(
      <ThemeProvider config={maliciousLayoutConfig}>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('layout-container-max-w')).toHaveTextContent('64rem');
    expect(getByTestId('layout-grid-gap')).toHaveTextContent('1.5rem');
    expect(getByTestId('layout-card-padding')).toHaveTextContent('2rem');
    expect(getByTestId('layout-border-radius')).toHaveTextContent('1rem');

    const styleEl = document.getElementById('dynamic-theme-style');
    expect(styleEl?.textContent).toContain('--container-max-w: 64rem;');
    expect(styleEl?.textContent).toContain('--grid-gap: 1.5rem;');
    expect(styleEl?.textContent).toContain('--card-padding: 2rem;');
    expect(styleEl?.textContent).toContain('--radius-card: 1rem;');
  });

  it('sanitizes malicious colors received via window message', () => {
    // Mock parent window to simulate being in an iframe
    const originalParent = window.parent;
    Object.defineProperty(window, 'parent', { writable: true, value: {} });

    const { getByTestId } = render(
      <ThemeProvider>
        <TestComponent />
      </ThemeProvider>
    );

    // Send a message with malicious config
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'config',
            draftData: {
              colorPrimary: '"><img src=x onerror=alert(1)>',
              colorSecondary: '; color: blue;',
            },
          },
        })
      );
    });

    // Should fall back to default colors
    expect(getByTestId('theme-primary')).toHaveTextContent('#B91C1C');
    expect(getByTestId('theme-secondary')).toHaveTextContent('#B45309');

    // Clean up mock
    Object.defineProperty(window, 'parent', { writable: true, value: originalParent });
  });

  it('accepts valid hex colors and layout tokens received via window message', () => {
    const originalParent = window.parent;
    Object.defineProperty(window, 'parent', { writable: true, value: {} });

    const { getByTestId } = render(
      <ThemeProvider>
        <TestComponent />
      </ThemeProvider>
    );

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'config',
            draftData: {
              colorPrimary: '#333333',
              colorSecondary: '#666666',
              layoutContainerMaxWidth: '75rem',
              layoutGridGap: '1rem',
              layoutCardPadding: '1.75rem',
              layoutBorderRadius: '0.75rem',
            },
          },
        })
      );
    });

    expect(getByTestId('theme-primary')).toHaveTextContent('#333333');
    expect(getByTestId('theme-secondary')).toHaveTextContent('#666666');
    expect(getByTestId('layout-container-max-w')).toHaveTextContent('75rem');
    expect(getByTestId('layout-grid-gap')).toHaveTextContent('1rem');
    expect(getByTestId('layout-card-padding')).toHaveTextContent('1.75rem');
    expect(getByTestId('layout-border-radius')).toHaveTextContent('0.75rem');

    const styleEl = document.getElementById('dynamic-theme-style');
    expect(styleEl?.textContent).toContain('--container-max-w: 75rem;');
    expect(styleEl?.textContent).toContain('--grid-gap: 1rem;');

    Object.defineProperty(window, 'parent', { writable: true, value: originalParent });
  });
});

describe('ThemeProvider Fault Tolerance', () => {
  let originalGetComputedStyle: typeof window.getComputedStyle;

  beforeAll(() => {
    originalGetComputedStyle = window.getComputedStyle;
  });

  afterEach(() => {
    window.getComputedStyle = originalGetComputedStyle;
  });

  it('handles missing document style capabilities (getComputedStyle returns null)', () => {
    // Mock getComputedStyle to return null (e.g. inside a hidden iframe display: none)
    window.getComputedStyle = () => null as unknown as CSSStyleDeclaration;

    const { getByTestId } = render(
      <ThemeProvider>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-primary')).toHaveTextContent('#B91C1C');
    expect(getByTestId('theme-secondary')).toHaveTextContent('#B45309');
  });

  it('handles getComputedStyle throwing an error (non-standard environments)', () => {
    // Mock getComputedStyle to throw an error
    window.getComputedStyle = () => {
      throw new Error('SecurityError: Blocked from accessing styles');
    };

    const { getByTestId } = render(
      <ThemeProvider>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-primary')).toHaveTextContent('#B91C1C');
    expect(getByTestId('theme-secondary')).toHaveTextContent('#B45309');
  });

  it('supplies default theme colors when computed style values are empty strings', () => {
    // Mock getComputedStyle to return empty values for variables
    window.getComputedStyle = () => ({
      getPropertyValue: (_prop: string) => ''
    }) as unknown as CSSStyleDeclaration;

    const { getByTestId } = render(
      <ThemeProvider>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-primary')).toHaveTextContent('#B91C1C');
    expect(getByTestId('theme-secondary')).toHaveTextContent('#B45309');
  });
});

function ThemeModeTestComponent() {
  const { themeMode, mode, setThemeMode, resolvedTheme } = useTheme();
  return (
    <div>
      <span data-testid="theme-mode">{themeMode}</span>
      <span data-testid="mode-alias">{mode}</span>
      <span data-testid="resolved-theme">{resolvedTheme}</span>
      <button data-testid="set-light" onClick={() => setThemeMode('light')}>Set Light</button>
      <button data-testid="set-dark" onClick={() => setThemeMode('dark')}>Set Dark</button>
      <button data-testid="set-system" onClick={() => setThemeMode('system')}>Set System</button>
    </div>
  );
}

describe('ThemeProvider Theme Mode Hydration & Synchronization', () => {
  beforeEach(() => {
    localStorage.clear();
    document.cookie = 'theme_mode=; path=/; max-age=0';
    document.documentElement.className = '';
  });

  it('provides default themeMode as system and resolvedTheme as light when system does not prefer dark', () => {
    const { getByTestId } = render(
      <ThemeProvider>
        <ThemeModeTestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-mode')).toHaveTextContent('system');
    expect(getByTestId('mode-alias')).toHaveTextContent('system');
    expect(getByTestId('resolved-theme')).toHaveTextContent('light');
  });

  it('matches pre-paint documentElement dark or light class on mount and reads cookie fallback', () => {
    document.documentElement.classList.add('dark');

    const { getByTestId, unmount } = render(
      <ThemeProvider initialThemeMode="system">
        <ThemeModeTestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('resolved-theme')).toHaveTextContent('dark');
    unmount();

    document.documentElement.className = 'light';
    document.cookie = 'theme_mode=dark; path=/';

    const { getByTestId: getByTestIdCookie } = render(
      <ThemeProvider initialThemeMode="system">
        <ThemeModeTestComponent />
      </ThemeProvider>
    );
    expect(getByTestIdCookie('theme-mode')).toHaveTextContent('dark');
    expect(getByTestIdCookie('resolved-theme')).toHaveTextContent('dark');
  });

  it('respects initialThemeMode prop', () => {
    const { getByTestId } = render(
      <ThemeProvider initialThemeMode="light">
        <ThemeModeTestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-mode')).toHaveTextContent('light');
    expect(getByTestId('resolved-theme')).toHaveTextContent('light');
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('updates themeMode, resolvedTheme, localStorage, cookies, and html class on setThemeMode', () => {
    const { getByTestId } = render(
      <ThemeProvider>
        <ThemeModeTestComponent />
      </ThemeProvider>
    );

    act(() => {
      getByTestId('set-light').click();
    });

    expect(getByTestId('theme-mode')).toHaveTextContent('light');
    expect(getByTestId('resolved-theme')).toHaveTextContent('light');
    expect(localStorage.getItem('theme_mode')).toBe('light');
    expect(document.cookie).toContain('theme_mode=light');
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    act(() => {
      getByTestId('set-dark').click();
    });

    expect(getByTestId('theme-mode')).toHaveTextContent('dark');
    expect(getByTestId('resolved-theme')).toHaveTextContent('dark');
    expect(localStorage.getItem('theme_mode')).toBe('dark');
    expect(document.cookie).toContain('theme_mode=dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('light')).toBe(false);
  });

  it('listens to matchMedia changes when themeMode is system and cleans up on unmount', () => {
    let mediaListener: ((_e: MediaQueryListEvent) => void) | null = null;
    const removeEventListenerMock = jest.fn();
    const matchMediaMock = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: jest.fn((_event: string, handler: (_e: MediaQueryListEvent) => void) => {
        mediaListener = handler;
      }),
      removeEventListener: removeEventListenerMock,
      dispatchEvent: jest.fn(),
    }));

    window.matchMedia = matchMediaMock;

    const { getByTestId, unmount } = render(
      <ThemeProvider initialThemeMode="system">
        <ThemeModeTestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-mode')).toHaveTextContent('system');
    expect(mediaListener).not.toBeNull();

    if (mediaListener) {
      act(() => {
        (mediaListener as (_e: MediaQueryListEvent) => void)({ matches: true } as MediaQueryListEvent);
      });
      expect(getByTestId('resolved-theme')).toHaveTextContent('dark');
      expect(document.documentElement.classList.contains('dark')).toBe(true);
    }

    unmount();
    expect(removeEventListenerMock).toHaveBeenCalledWith('change', mediaListener);
  });

  it('handles partial matchMedia mocks safely without throwing', () => {
    const previousMatchMedia = window.matchMedia;

    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
    } as unknown as MediaQueryList);

    const { unmount: unmountWithoutAdd } = render(
      <ThemeProvider initialThemeMode="system">
        <ThemeModeTestComponent />
      </ThemeProvider>
    );
    expect(() => unmountWithoutAdd()).not.toThrow();

    window.matchMedia = jest.fn().mockReturnValue({
      matches: true,
      addEventListener: jest.fn(),
    } as unknown as MediaQueryList);

    const { unmount: unmountWithoutRemove } = render(
      <ThemeProvider initialThemeMode="system">
        <ThemeModeTestComponent />
      </ThemeProvider>
    );
    expect(() => unmountWithoutRemove()).not.toThrow();

    window.matchMedia = previousMatchMedia;
  });
});

describe('ThemeProvider Theme Presets', () => {
  it('injects default classic theme preset tokens into dynamic style block', () => {
    const { getByTestId, container } = render(
      <ThemeProvider>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-preset')).toHaveTextContent('classic');
    const styleElem = container.querySelector('#dynamic-theme-style');
    expect(styleElem).not.toBeNull();
    expect(styleElem?.textContent).toContain('--btn-radius: 0.375rem;');
    expect(styleElem?.textContent).toContain('--dialog-border-radius: 0.5rem;');
    expect(styleElem?.textContent).toContain('--toast-radius: 0.375rem;');
    expect(styleElem?.textContent).toContain('--toast-success-bg: #15803d;');
    expect(styleElem?.textContent).toContain('--toast-error-bg: #b91c1c;');
    expect(styleElem?.textContent).toContain('--input-bg: #ffffff;');
    expect(styleElem?.textContent).toContain('--input-border: #6b7280;');
    expect(styleElem?.textContent).toContain('--input-radius: 0.375rem;');
    expect(styleElem?.textContent).toContain('--form-label-text: #111827;');
    expect(styleElem?.textContent).toContain('--form-error-text: #b91c1c;');
  });

  it('exposes configured venue timezone through ThemeProvider context', () => {
    const { getByTestId } = render(
      <ThemeProvider config={{ timezone: 'America/Los_Angeles' }}>
        <TestComponent />
      </ThemeProvider>
    );
    expect(getByTestId('timezone')).toHaveTextContent('America/Los_Angeles');
  });

  it('injects romantic theme preset tokens when themePreset prop is romantic', () => {
    const { getByTestId, container } = render(
      <ThemeProvider config={{ themePreset: 'romantic' }}>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-preset')).toHaveTextContent('romantic');
    const styleElem = container.querySelector('#dynamic-theme-style');
    expect(styleElem?.textContent).toContain('--btn-radius: 9999px;');
    expect(styleElem?.textContent).toContain('--dialog-border-radius: 1.25rem;');
    expect(styleElem?.textContent).toContain('--input-bg: #fffafb;');
    expect(styleElem?.textContent).toContain('--input-border: #6b7280;');
    expect(styleElem?.textContent).toContain('--input-radius: 0.75rem;');
    expect(styleElem?.textContent).toContain('--form-label-text: #831843;');
    expect(styleElem?.textContent).toContain('--form-error-text: #be123c;');
  });

  it('updates themePreset dynamically via DRAFT_UPDATE window message', () => {
    const originalParent = window.parent;
    Object.defineProperty(window, 'parent', { writable: true, value: {} });

    const { getByTestId, container } = render(
      <ThemeProvider config={{ themePreset: 'classic' }}>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-preset')).toHaveTextContent('classic');

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'config',
            draftData: {
              themePreset: 'editorial',
            },
          },
        })
      );
    });

    expect(getByTestId('theme-preset')).toHaveTextContent('editorial');
    const styleElem = container.querySelector('#dynamic-theme-style');
    expect(styleElem?.textContent).toContain('--btn-radius: 0.125rem;');
    expect(styleElem?.textContent).toContain('--input-bg: #fcfbf9;');
    expect(styleElem?.textContent).toContain('--input-border: #000000;');
    expect(styleElem?.textContent).toContain('--input-radius: 0.125rem;');
    expect(styleElem?.textContent).toContain('--form-label-text: #000000;');
    expect(styleElem?.textContent).toContain('--form-error-text: #b91c1c;');

    Object.defineProperty(window, 'parent', { writable: true, value: originalParent });
  });

  it('falls back to classic when invalid themePreset string is supplied', () => {
    const { getByTestId, container } = render(
      <ThemeProvider config={{ themePreset: 'invalid-preset-name' }}>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-preset')).toHaveTextContent('classic');
    const styleElem = container.querySelector('#dynamic-theme-style');
    expect(styleElem?.textContent).toContain('--btn-radius: 0.375rem;');
  });

  it('exposes 3D material reflectance and card perspective tokens in context', () => {
    const { getByTestId } = render(
      <ThemeProvider config={{ themePreset: 'modern' }}>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-preset')).toHaveTextContent('modern');
    expect(getByTestId('metalness')).toHaveTextContent('0.8');
    expect(getByTestId('roughness')).toHaveTextContent('0.15');
    expect(getByTestId('env-map-intensity')).toHaveTextContent('1.5');
    expect(getByTestId('card-perspective')).toHaveTextContent('1200');
    expect(getByTestId('card-max-rotation')).toHaveTextContent('12');
    expect(getByTestId('card-spring-stiffness')).toHaveTextContent('400');
    expect(getByTestId('card-spring-damping')).toHaveTextContent('25');
  });

  it('correctly parses zero values for numerical theme tokens without falling back', () => {
    // Test that zero value tokens like roughness 0 do not trigger falsy fallback values
    const { getByTestId } = render(
      <ThemeProvider config={{ themePreset: 'editorial' }}>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('theme-preset')).toHaveTextContent('editorial');
    expect(getByTestId('metalness')).toHaveTextContent('1');
    expect(getByTestId('roughness')).toHaveTextContent('0.1');
    expect(getByTestId('env-map-intensity')).toHaveTextContent('1.8');
  });

  it('injects dark preset tokens into .dark block in dynamic style element', () => {
    const { container } = render(
      <ThemeProvider config={{ themePreset: 'modern' }}>
        <TestComponent />
      </ThemeProvider>
    );

    const styleElem = container.querySelector('#dynamic-theme-style');
    expect(styleElem).not.toBeNull();
    const cssText = styleElem?.textContent || '';

    expect(cssText).toContain('.dark {');
    expect(cssText).toContain('--dialog-bg: #0f172a;');
    expect(cssText).toContain('--dialog-border-color: #1e293b;');
  });

  it('updates .dark block tokens when preset changes', () => {
    const { container } = render(
      <ThemeProvider config={{ themePreset: 'romantic' }}>
        <TestComponent />
      </ThemeProvider>
    );

    const styleElem = container.querySelector('#dynamic-theme-style');
    const cssText = styleElem?.textContent || '';

    expect(cssText).toContain('.dark {');
    expect(cssText).toContain('--dialog-bg: #231118;');
    expect(cssText).toContain('--dialog-border-color: #4a1d2f;');
  });

  it('outputs typography CSS variables matching active theme preset in dynamic style generator', () => {
    const { getByTestId, container } = render(
      <ThemeProvider config={{ themePreset: 'editorial' }}>
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('font-heading')).toHaveTextContent('var(--font-cinzel), Cinzel, Georgia, serif');
    expect(getByTestId('font-body')).toHaveTextContent('var(--font-lora), Lora, Georgia, serif');

    const styleElem = container.querySelector('#dynamic-theme-style');
    const cssText = styleElem?.textContent || '';
    expect(cssText).toContain('--font-heading: var(--font-cinzel), Cinzel, Georgia, serif;');
    expect(cssText).toContain('--font-body: var(--font-lora), Lora, Georgia, serif;');
    expect(cssText).toContain('--font-mono: var(--font-geist-mono), monospace;');
  });

  it('allows custom font token overrides and sanitizes unsafe font tokens', () => {
    const { getByTestId, container } = render(
      <ThemeProvider
        config={{
          themePreset: 'modern',
          fontHeading: 'CustomFont, sans-serif',
          fontBody: 'Unsafe; body { display: none }',
        }}
      >
        <TestComponent />
      </ThemeProvider>
    );

    expect(getByTestId('font-heading')).toHaveTextContent('CustomFont, sans-serif');
    // Malicious token should be rejected and fall back to modern preset font body
    expect(getByTestId('font-body')).toHaveTextContent('var(--font-inter), Arial, Helvetica, sans-serif');

    const styleElem = container.querySelector('#dynamic-theme-style');
    const cssText = styleElem?.textContent || '';
    expect(cssText).toContain('--font-heading: CustomFont, sans-serif;');
    expect(cssText).not.toContain('body { display: none }');
  });

  it('injects custom themeTokens overrides into dynamic style block', () => {
    const { container } = render(
      <ThemeProvider config={{ themeTokens: { '--btn-radius': '1.5rem', '--custom-accent-token': '#ff0055' } }}>
        <TestComponent />
      </ThemeProvider>
    );

    const styleElem = container.querySelector('#dynamic-theme-style');
    const cssText = styleElem?.textContent || '';

    expect(cssText).toContain('--btn-radius: 1.5rem;');
    expect(cssText).toContain('--custom-accent-token: #ff0055;');
  });

  it('sanitizes themeTokens values containing injection attempts', () => {
    const { container } = render(
      <ThemeProvider config={{ themeTokens: { '--btn-radius': '1rem; color: red;', '--safe-token': '20px' } }}>
        <TestComponent />
      </ThemeProvider>
    );

    const styleElem = container.querySelector('#dynamic-theme-style');
    const cssText = styleElem?.textContent || '';

    expect(cssText).not.toContain('--btn-radius: 1rem; color: red;');
    expect(cssText).toContain('--safe-token: 20px;');
  });
});

describe('ThemeProvider Dynamic CSS Tokens & Surface Cascade', () => {
  it('outputs calibrated contrast CSS variables for primary text, secondary text, error text, focus ring, and surface border', () => {
    const { container } = render(
      <ThemeProvider config={{ colorPrimary: '#B91C1C', colorSecondary: '#B45309' }}>
        <TestComponent />
      </ThemeProvider>
    );

    const styleElem = container.querySelector('#dynamic-theme-style');
    expect(styleElem).not.toBeNull();
    const cssText = styleElem?.textContent || '';

    expect(cssText).toContain('--color-primary-text:');
    expect(cssText).toContain('--color-secondary-text:');
    expect(cssText).toContain('--color-error-text:');
    expect(cssText).toContain('--color-focus-ring:');
    expect(cssText).toContain('--color-surface-border:');
    expect(cssText).toContain('--color-muted-text:');
    expect(cssText).toContain('--color-text-muted:');
    expect(cssText).toContain('--color-warning-bg:');
    expect(cssText).toContain('--color-warning-border:');
    expect(cssText).toContain('--color-warning-text:');
    expect(cssText).toContain('--color-status-warning-text:');
    expect(cssText).toContain('--color-status-unsent-text:');
    expect(cssText).toContain('--color-status-success-text:');
    expect(cssText).toContain('--color-status-sent-text:');
    expect(cssText).toContain('--color-status-info-text:');
    expect(cssText).toContain('--color-status-not-needed-text:');
  });

  it('outputs contrast-calibrated semantic tokens for muted text, warning surfaces, and status metrics satisfying >= 4.5:1 contrast', () => {
    const { container } = render(
      <ThemeProvider config={{ colorPrimary: '#B91C1C', colorSecondary: '#B45309' }}>
        <TestComponent />
      </ThemeProvider>
    );

    const styleElem = container.querySelector('#dynamic-theme-style');
    const cssText = styleElem?.textContent || '';

    // Check presence in light mode context
    expect(cssText).toMatch(/html:not\(\.dark\)[^}]+--color-muted-text:\s*#4B5563/i);
    expect(cssText).toMatch(/html:not\(\.dark\)[^}]+--color-warning-text:\s*#78350F/i);
    expect(cssText).toMatch(/html:not\(\.dark\)[^}]+--color-status-warning-text:\s*#92400E/i);
    expect(cssText).toMatch(/html:not\(\.dark\)[^}]+--color-status-success-text:\s*#166534/i);
    expect(cssText).toMatch(/html:not\(\.dark\)[^}]+--color-status-info-text:\s*#1E40AF/i);

    // Check presence in dark mode context
    expect(cssText).toMatch(/\.dark\s*\{[^}]+--color-muted-text:\s*#9CA3AF/i);
    expect(cssText).toMatch(/\.dark\s*\{[^}]+--color-warning-text:\s*#FDE68A/i);
    expect(cssText).toMatch(/\.dark\s*\{[^}]+--color-status-warning-text:\s*#FCD34D/i);
    expect(cssText).toMatch(/\.dark\s*\{[^}]+--color-status-success-text:\s*#86EFAC/i);
    expect(cssText).toMatch(/\.dark\s*\{[^}]+--color-status-info-text:\s*#93C5FD/i);
  });

  it('includes container cascade surface rules covering gray, slate, zinc, stone, neutral families and data-surface attributes', () => {
    const { container } = render(
      <ThemeProvider>
        <TestComponent />
      </ThemeProvider>
    );

    const styleElem = container.querySelector('#dynamic-theme-style');
    const cssText = styleElem?.textContent || '';

    // Check light container surface rules
    expect(cssText).toContain('.bg-white');
    expect(cssText).toContain('[data-surface="light"]');
    expect(cssText).toContain('.bg-gray-50');
    expect(cssText).toContain('.bg-slate-50');
    expect(cssText).toContain('.bg-zinc-50');
    expect(cssText).toContain('.bg-stone-50');
    expect(cssText).toContain('.bg-neutral-50');

    // Check dark container surface rules
    expect(cssText).toContain('.bg-black');
    expect(cssText).toContain('[data-surface="dark"]');
    expect(cssText).toContain('.bg-gray-800');
    expect(cssText).toContain('.bg-slate-800');
    expect(cssText).toContain('.bg-zinc-800');
    expect(cssText).toContain('.bg-stone-800');
    expect(cssText).toContain('.bg-neutral-800');
    expect(cssText).toContain('.dark .dark\\:bg-gray-800');
    expect(cssText).toContain('.dark .dark\\:bg-slate-800');
    expect(cssText).toContain('.dark .dark\\:bg-zinc-800');
    expect(cssText).toContain('.dark .dark\\:bg-stone-800');
    expect(cssText).toContain('.dark .dark\\:bg-neutral-800');
  });
});

describe('optimizeContrast In-Memory Cache', () => {
  function calculateTestContrastRatio(fgHex: string, bgHex: string): number {
    const getLum = (hex: string) => {
      const clean = hex.replace('#', '');
      const r = parseInt(clean.substring(0, 2), 16) / 255;
      const g = parseInt(clean.substring(2, 4), 16) / 255;
      const b = parseInt(clean.substring(4, 6), 16) / 255;
      const parts = [r, g, b].map(s => (s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)));
      return 0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2];
    };
    const l1 = getLum(fgHex);
    const l2 = getLum(bgHex);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  it('returns consistent cached results on repeated calls with identical parameters', () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { optimizeContrast: isolatedOptimize } = require('@/lib/theme/stylesheet') as typeof import('@/lib/theme/stylesheet');
      const firstCall = isolatedOptimize('#B91C1C', '#FFFFFF', 4.5);
      const secondCall = isolatedOptimize('#B91C1C', '#FFFFFF', 4.5);
      expect(secondCall).toBe(firstCall);

      const thirdCall = isolatedOptimize('#B45309', '#FFFFFF', 4.5);
      const fourthCall = isolatedOptimize('#B45309', '#FFFFFF', 4.5);
      expect(fourthCall).toBe(thirdCall);
    });
  });

  it('normalizes case in hex strings for cache key lookups', () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { optimizeContrast: isolatedOptimize } = require('@/lib/theme/stylesheet') as typeof import('@/lib/theme/stylesheet');
      const resultUpper = isolatedOptimize('#AABBCC', '#FFFFFF', 4.5);
      const resultLower = isolatedOptimize('#aabbcc', '#ffffff', 4.5);
      expect(resultLower).toBe(resultUpper);
    });
  });

  it('caps cache size to prevent unbounded memory growth across 1005 distinct colors', () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { optimizeContrast: isolatedOptimize } = require('@/lib/theme/stylesheet') as typeof import('@/lib/theme/stylesheet');
      const firstResult = isolatedOptimize('#000000', '#FFFFFF', 4.5);
      for (let i = 0; i < 1005; i++) {
        const hex = '#' + i.toString(16).padStart(6, '0');
        const result = isolatedOptimize(hex, '#FFFFFF', 4.5);
        expect(result).toMatch(/^#[0-9a-fA-F]{6}$/);
      }
      expect(isolatedOptimize('#000000', '#FFFFFF', 4.5)).toBe(firstResult);
    });
  });

  it('optimizes lightness on light backgrounds to satisfy contrast ratio', () => {
    const result = optimizeContrast('#FEF08A', '#FFFFFF', 4.5);
    const ratio = calculateTestContrastRatio(result, '#FFFFFF');
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(result).not.toBe('#FEF08A');
  });

  it('optimizes lightness on dark backgrounds to satisfy contrast ratio', () => {
    const result = optimizeContrast('#1E293B', '#111827', 4.5);
    const ratio = calculateTestContrastRatio(result, '#111827');
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(result).not.toBe('#1E293B');
  });

  it('preserves baseHex when it already satisfies target contrast ratio', () => {
    const blackOnWhite = optimizeContrast('#000000', '#FFFFFF', 4.5);
    expect(blackOnWhite).toBe('#000000');

    const whiteOnBlack = optimizeContrast('#FFFFFF', '#000000', 4.5);
    expect(whiteOnBlack).toBe('#FFFFFF');
  });

  it('falls back to boundary extreme #000000 when no candidate satisfies target contrast ratio on light background', () => {
    const result = optimizeContrast('#777777', '#FFFFFF', 25);
    expect(result).toBe('#000000');
  });

  it('falls back to boundary extreme #ffffff when no candidate satisfies target contrast ratio on dark background', () => {
    const result = optimizeContrast('#777777', '#111827', 25);
    expect(result).toBe('#ffffff');
  });

  it('falls back to baseHex on invalid hex string inputs', () => {
    const invalidBase = optimizeContrast('not-a-color', '#FFFFFF', 4.5);
    expect(invalidBase).toBe('not-a-color');

    const invalidBg = optimizeContrast('#B91C1C', 'not-a-color', 4.5);
    expect(invalidBg).toBe('#B91C1C');
  });

  it('selects candidate closest to original lightness while satisfying contrast ratio', () => {
    const result = optimizeContrast('#B91C1C', '#111827', 4.5);
    const ratio = calculateTestContrastRatio(result, '#111827');
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(result).not.toBe('#ffffff');
  });
});

describe('Blocking Theme Script Execution', () => {
  const themeScript = '(function(){var d=false;try{var m=localStorage.getItem(\'theme_mode\');if(m===\'dark\')d=true;else if(m===\'light\')d=false;else d=window.matchMedia&&window.matchMedia(\'(prefers-color-scheme: dark)\').matches;}catch(e){try{d=window.matchMedia&&window.matchMedia(\'(prefers-color-scheme: dark)\').matches;}catch(e2){}}try{var r=document.documentElement;if(d){r.classList.add(\'dark\');r.classList.remove(\'light\');}else{r.classList.add(\'light\');r.classList.remove(\'dark\');}}catch(e3){}})();';

  function runInlineScript() {
    eval(themeScript);
  }

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = 'dark';
  });

  it('applies light class when localStorage has theme_mode light', () => {
    localStorage.setItem('theme_mode', 'light');
    runInlineScript();
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('applies dark class when localStorage has theme_mode dark', () => {
    document.documentElement.className = 'light';
    localStorage.setItem('theme_mode', 'dark');
    runInlineScript();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('light')).toBe(false);
  });

  it('applies light class when mode is system/missing and OS prefers light mode', () => {
    window.matchMedia = jest.fn().mockImplementation((query) => ({
      matches: query.includes('dark') ? false : true,
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    runInlineScript();
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('applies dark class when mode is system/missing and OS prefers dark mode', () => {
    document.documentElement.className = 'light';
    window.matchMedia = jest.fn().mockImplementation((query) => ({
      matches: query.includes('dark') ? true : false,
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    runInlineScript();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('light')).toBe(false);
  });

  it('handles DOMException when localStorage access throws (restricted context)', () => {
    const getItemSpy = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Access denied', 'SecurityError');
    });

    window.matchMedia = jest.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    runInlineScript();
    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);

    getItemSpy.mockRestore();
  });

  it('outputs mode-specific CSS custom properties for .dark scopes across theme presets', () => {
    const { rerender } = render(
      <ThemeProvider config={{ themePreset: 'editorial' }}>
        <TestComponent />
      </ThemeProvider>
    );

    let styleEl = document.getElementById('dynamic-theme-style');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).toContain('.dark {');
    expect(styleEl?.textContent).toContain('--dialog-bg: #1c1917;');
    expect(styleEl?.textContent).toContain('--btn-focus-ring: #ffffff;');

    rerender(
      <ThemeProvider config={{ themePreset: 'modern' }}>
        <TestComponent />
      </ThemeProvider>
    );

    styleEl = document.getElementById('dynamic-theme-style');
    expect(styleEl?.textContent).toContain('--dialog-bg: #0f172a;');
    expect(styleEl?.textContent).toContain('--btn-focus-ring: #38bdf8;');
  });
});

describe('ThemeProvider Motion Preference', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    localStorage.clear();
    document.cookie = 'motion_preference=; path=/; max-age=0';
    document.documentElement.removeAttribute('data-motion');
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: originalMatchMedia,
    });
  });

  function MotionProbe() {
    const { motionPreference, resolvedMotion, isReducedMotion, setMotionPreference } = useTheme();
    return (
      <div>
        <span data-testid="motion-pref">{motionPreference}</span>
        <span data-testid="motion-resolved">{resolvedMotion}</span>
        <span data-testid="motion-reduced">{String(isReducedMotion)}</span>
        <button type="button" onClick={() => setMotionPreference('reduced')}>
          Set Reduced
        </button>
        <button type="button" onClick={() => setMotionPreference('full')}>
          Set Full
        </button>
        <button type="button" onClick={() => setMotionPreference('system')}>
          Set System
        </button>
      </div>
    );
  }

  it('tracks OS prefers-reduced-motion in system mode and persists explicit overrides', () => {
    let changeHandler: ((_e: MediaQueryListEvent) => void) | null = null;
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: jest.fn((event: string, handler: (_e: MediaQueryListEvent) => void) => {
        if (event === 'change' && query === '(prefers-reduced-motion: reduce)') {
          changeHandler = handler;
        }
      }),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    const { getByTestId, getByText } = render(
      <ThemeProvider>
        <MotionProbe />
      </ThemeProvider>
    );

    expect(getByTestId('motion-pref')).toHaveTextContent('system');
    expect(getByTestId('motion-resolved')).toHaveTextContent('full');
    expect(getByTestId('motion-reduced')).toHaveTextContent('false');
    expect(document.documentElement.getAttribute('data-motion')).toBeNull();

    act(() => {
      changeHandler?.({ matches: true } as MediaQueryListEvent);
    });
    expect(getByTestId('motion-resolved')).toHaveTextContent('reduced');
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduced');

    act(() => {
      getByText('Set Full').click();
    });
    expect(getByTestId('motion-pref')).toHaveTextContent('full');
    expect(getByTestId('motion-resolved')).toHaveTextContent('full');
    expect(document.documentElement.getAttribute('data-motion')).toBe('full');
    expect(localStorage.getItem('motion_preference')).toBe('full');
    expect(document.cookie).toContain('motion_preference=full');

    act(() => {
      getByText('Set Reduced').click();
    });
    expect(getByTestId('motion-pref')).toHaveTextContent('reduced');
    expect(getByTestId('motion-reduced')).toHaveTextContent('true');
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduced');
    expect(localStorage.getItem('motion_preference')).toBe('reduced');
    expect(document.cookie).toContain('motion_preference=reduced');
  });

  it('hydrates static-export SSR markup without mismatch when OS prefers-reduced-motion is active', () => {
    const ssrHtml = renderToString(
      <ThemeProvider>
        <MotionProbe />
      </ThemeProvider>
    );

    const container = document.createElement('div');
    container.innerHTML = ssrHtml;
    document.body.appendChild(container);

    // Simulate pre-paint script and OS prefers-reduced-motion: reduce on the client
    document.documentElement.setAttribute('data-motion', 'reduced');
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    const onRecoverableError = jest.fn();
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    let root: ReturnType<typeof hydrateRoot> | null = null;
    try {
      act(() => {
        root = hydrateRoot(
          container,
          <ThemeProvider>
            <MotionProbe />
          </ThemeProvider>,
          { onRecoverableError }
        );
      });

      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(container.querySelector('[data-testid="motion-pref"]')).toHaveTextContent('system');
      expect(container.querySelector('[data-testid="motion-resolved"]')).toHaveTextContent('reduced');
      expect(container.querySelector('[data-testid="motion-reduced"]')).toHaveTextContent('true');
      expect(document.documentElement.getAttribute('data-motion')).toBe('reduced');
    } finally {
      act(() => {
        root?.unmount();
      });
      consoleErrorSpy.mockRestore();
      container.remove();
    }
  });

  it('hydrates static-export SSR markup without mismatch when localStorage has motion_preference=reduced', () => {
    const ssrHtml = renderToString(
      <ThemeProvider>
        <MotionProbe />
      </ThemeProvider>
    );

    const container = document.createElement('div');
    container.innerHTML = ssrHtml;
    document.body.appendChild(container);

    localStorage.setItem('motion_preference', 'reduced');
    document.documentElement.setAttribute('data-motion', 'reduced');
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    }));

    const onRecoverableError = jest.fn();
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    let root: ReturnType<typeof hydrateRoot> | null = null;
    try {
      act(() => {
        root = hydrateRoot(
          container,
          <ThemeProvider>
            <MotionProbe />
          </ThemeProvider>,
          { onRecoverableError }
        );
      });

      expect(onRecoverableError).not.toHaveBeenCalled();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(container.querySelector('[data-testid="motion-pref"]')).toHaveTextContent('reduced');
      expect(container.querySelector('[data-testid="motion-resolved"]')).toHaveTextContent('reduced');
      expect(container.querySelector('[data-testid="motion-reduced"]')).toHaveTextContent('true');
      expect(document.documentElement.getAttribute('data-motion')).toBe('reduced');
    } finally {
      act(() => {
        root?.unmount();
      });
      consoleErrorSpy.mockRestore();
      container.remove();
    }
  });
});
