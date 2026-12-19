import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import HeartClient from '../HeartClient';

expect.extend(toHaveNoViolations);
import HeartScene from '../components/HeartScene';
import { SceneCustomizerDrawer } from '../components/SceneCustomizerDrawer';
import { ThemeProvider } from '@/components/ThemeProvider';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { SCENE_3D_TOKEN_KEYS } from '@/lib/theme/scene3d';

let canvasMountCount = 0;

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: (loader: () => Promise<unknown>) => {
    const isDrawer = loader.toString().includes('SceneCustomizerDrawer');
    if (isDrawer) {
      return function MockDynamicDrawer(
        props: React.ComponentProps<typeof SceneCustomizerDrawer>,
      ) {
        return <SceneCustomizerDrawer {...props} />;
      };
    }
    return function MockDynamicHeartScene(props: React.ComponentProps<typeof HeartScene>) {
      return <HeartScene {...props} />;
    };
  },
}));

jest.mock('@react-three/fiber', () => ({
  Canvas: ({
    children,
    onCreated,
  }: {
    children: React.ReactNode;
    onCreated?: (state: { gl: { domElement: HTMLCanvasElement } }) => void;
  }) => {
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
    React.useEffect(() => {
      canvasMountCount += 1;
    }, []);
    React.useEffect(() => {
      if (canvasRef.current && onCreated) {
        onCreated({ gl: { domElement: canvasRef.current } });
      }
    }, [onCreated]);
    return (
      <div data-testid="canvas">
        <canvas ref={canvasRef} />
        {children}
      </div>
    );
  },
  useFrame: jest.fn(),
  useThree: jest.fn(() => ({
    size: { width: 800, height: 600 },
    viewport: { width: 10, height: 7.5 },
  })),
}));

jest.mock('@react-three/drei', () => ({
  Environment: ({
    children,
    frames,
    resolution,
  }: {
    children?: React.ReactNode;
    frames?: number;
    resolution?: number;
  }) => (
    <div data-testid="environment" data-frames={frames} data-resolution={resolution}>
      {children}
    </div>
  ),
  Lightformer: ({ color }: { color?: string }) => (
    <div data-testid="lightformer" data-color={color} />
  ),
  Html: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Points: ({ children, positions }: { children: React.ReactNode; positions: Float32Array }) => (
    <div data-testid="points" data-positions-length={positions.length}>
      {children}
    </div>
  ),
  PointMaterial: () => null,
}));

jest.mock('@react-three/postprocessing', () => ({
  EffectComposer: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="effect-composer">{children}</div>
  ),
  Bloom: () => null,
}));

jest.mock('@react-three/rapier', () => ({
  Physics: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  RigidBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CuboidCollider: () => null,
  ActiveCollisionTypes: { CONTACT_FORCE_EVENTS: 0 },
  RigidBodyType: { Dynamic: 0, Fixed: 1, KinematicPositionBased: 2 },
}));

jest.mock('next/link', () => {
  const MockLink = React.forwardRef<
    HTMLAnchorElement,
    React.AnchorHTMLAttributes<HTMLAnchorElement> & { children: React.ReactNode; href: string }
  >(({ children, href, ...rest }, ref) => (
    <a ref={ref} href={href} {...rest}>
      {children}
    </a>
  ));
  MockLink.displayName = 'MockLink';
  return MockLink;
});

describe('SceneCustomizerDrawer & Live /heart Personalization', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    canvasMountCount = 0;
    delete (window as { __mockWebGLSupport?: boolean }).__mockWebGLSupport;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete (window as { __mockWebGLSupport?: boolean }).__mockWebGLSupport;
  });

  it('switches tabs via keyboard and updates 3D presets live without remounting Canvas', () => {
    render(<HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={false} />);

    expect(canvasMountCount).toBe(1);
    const trigger = screen.getByRole('button', { name: 'Customize Scene' });
    fireEvent.click(trigger);

    expect(screen.getByTestId('scene-customizer-drawer')).toBeInTheDocument();

    // Select Interlocked Rings asset
    const ringsBtn = screen.getByRole('button', { name: 'Interlocked Rings' });
    fireEvent.click(ringsBtn);
    expect(ringsBtn).toHaveAttribute('aria-pressed', 'true');

    // Keyboard navigate tabs: Asset -> Motion -> Lighting -> Backdrop
    const assetTab = screen.getByRole('tab', { name: 'Asset' });
    fireEvent.keyDown(assetTab, { key: 'ArrowRight' });
    const motionTab = screen.getByRole('tab', { name: 'Motion' });
    expect(motionTab).toHaveAttribute('aria-selected', 'true');

    const floatBtn = screen.getByRole('button', { name: 'Gentle Float' });
    fireEvent.click(floatBtn);
    expect(floatBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.keyDown(motionTab, { key: 'ArrowRight' });
    const lightingTab = screen.getByRole('tab', { name: 'Lighting' });
    expect(lightingTab).toHaveAttribute('aria-selected', 'true');

    const moonlitBtn = screen.getByRole('button', { name: 'Moonlit Ballroom' });
    fireEvent.click(moonlitBtn);
    expect(moonlitBtn).toHaveAttribute('aria-pressed', 'true');
    const lightformers = screen.getAllByTestId('lightformer');
    expect(lightformers[0]).toHaveAttribute('data-color', '#c8e7ff');

    fireEvent.keyDown(lightingTab, { key: 'ArrowRight' });
    const backdropTab = screen.getByRole('tab', { name: 'Backdrop' });
    expect(backdropTab).toHaveAttribute('aria-selected', 'true');

    const blushBtn = screen.getByRole('button', { name: 'Blush Velvet' });
    fireEvent.click(blushBtn);
    expect(blushBtn).toHaveAttribute('aria-pressed', 'true');

    // Canvas must NOT have remounted (no WebGL context loss)
    expect(canvasMountCount).toBe(1);

    // Non-admin sees hint instead of Save for Guests
    expect(screen.queryByRole('button', { name: 'Save for Guests' })).not.toBeInTheDocument();
    expect(screen.getByText('Admin login required to save')).toBeInTheDocument();

    // Escape closes the drawer
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('scene-customizer-drawer')).not.toBeInTheDocument();
  });

  it('updates WebGLFallback 2D SVG silhouette and backdrop gradient while preserving keyboard movement', () => {
    (window as { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;

    render(<HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={false} />);

    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    fireEvent.click(screen.getByRole('button', { name: 'Champagne Flutes' }));

    const fallback = screen.getByTestId('webgl-fallback-heart');
    expect(fallback.querySelector('svg')).toHaveAttribute('data-asset-preset', 'champagne-flutes');

    fireEvent.click(screen.getByRole('tab', { name: 'Backdrop' }));
    fireEvent.click(screen.getByRole('button', { name: 'Midnight Petals' }));

    const fallbackContainer = screen.getByTestId('webgl-fallback-container');
    expect(fallbackContainer).toHaveAttribute('data-backdrop-preset', 'midnight-petals');

    // Keyboard movement remains intact
    fireEvent.keyDown(fallback, { key: 'ArrowRight' });
    expect(fallback.style.transform).toBe('translate(20px, 0px)');
  });

  it('safely falls back to active ThemeProvider preset defaults when themeTokens are tampered', () => {
    (window as { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;

    render(
      <ThemeProvider
        config={{
          themePreset: 'romantic',
          themeTokens: {
            [SCENE_3D_TOKEN_KEYS.asset]: 'invalid-asset-url',
            [SCENE_3D_TOKEN_KEYS.backdrop]: 'tampered-backdrop',
          },
        }}
      >
        <HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={false} />
      </ThemeProvider>,
    );

    // Romantic preset defaults to floral-crest + blush-velvet
    const fallback = screen.getByTestId('webgl-fallback-heart');
    expect(fallback.querySelector('svg')).toHaveAttribute('data-asset-preset', 'floral-crest');
    expect(screen.getByTestId('webgl-fallback-container')).toHaveAttribute(
      'data-backdrop-preset',
      'blush-velvet',
    );
  });

  it('persists canonical scene3dConfig overrides and strips --3d-* tokens on Save for Guests', async () => {
    const mockFetch = jest.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (!init || init.method !== 'PUT') {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              id: 'global',
              themePreset: 'classic',
              themeTokens: { '--existing-token': '#fff' },
            }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ id: 'global' }),
      });
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    render(<HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={true} />);

    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    fireEvent.click(screen.getByRole('button', { name: 'Monogram Medallion' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save for Guests' }));

    await waitFor(() => {
      expect(screen.getByText('Scene presets saved for guests.')).toBeInTheDocument();
    });

    const putCall = mockFetch.mock.calls.find(
      (call) => call[1] && (call[1] as RequestInit).method === 'PUT',
    );
    expect(putCall).toBeDefined();
    const sentBody = JSON.parse((putCall![1] as RequestInit).body as string);
    expect(sentBody.themeTokens).toEqual({
      '--existing-token': '#fff',
    });
    // Untouched presets matching active 'classic' theme defaults are omitted so future theme switches update them
    expect(sentBody.scene3dConfig).toEqual({
      schemaVersion: 1,
      asset: 'monogram-medallion',
    });
  });

  it('renders a modal dialog with inert isolation, Tab trap, and focus restoration on mobile (<640px)', async () => {
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390,
    });
    (window as { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;

    try {
      const { container } = render(
        <HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={true} />,
      );

      const trigger = screen.getByRole('button', { name: 'Customize Scene' });
      trigger.focus();
      fireEvent.click(trigger);

      // Modal dialog attributes & dismissal hint
      const dialog = screen.getByRole('dialog', { name: 'Customize Scene' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(
        screen.getByText('Press Escape or tap outside to return to the 3D scene'),
      ).toBeInTheDocument();

      // Background container is marked inert so toolbar & fallback controls cannot be focused
      expect(container).toHaveAttribute('inert');

      // Initial focus moves to the close button inside the dialog
      const closeBtn = screen.getByRole('button', { name: 'Close customize scene drawer' });
      expect(closeBtn).toHaveFocus();

      // Shift+Tab on first focusable element wraps to last focusable element (Save for Guests)
      const saveBtn = screen.getByRole('button', { name: 'Save for Guests' });
      fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
      expect(saveBtn).toHaveFocus();

      // Tab on last focusable element wraps back to first focusable element (Close button)
      fireEvent.keyDown(document, { key: 'Tab' });
      expect(closeBtn).toHaveFocus();

      // Escape dismisses modal, clears inert, and restores focus to Customize Scene
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: 'Customize Scene' })).not.toBeInTheDocument();
      expect(container).not.toHaveAttribute('inert');
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Customize Scene' })).toHaveFocus();
      });

      // Re-open and verify backdrop click dismissal restores focus
      fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
      const reopenedDialog = screen.getByRole('dialog', { name: 'Customize Scene' });
      expect(container).toHaveAttribute('inert');
      fireEvent.mouseDown(reopenedDialog);
      fireEvent.click(reopenedDialog);
      expect(screen.queryByRole('dialog', { name: 'Customize Scene' })).not.toBeInTheDocument();
      expect(container).not.toHaveAttribute('inert');
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Customize Scene' })).toHaveFocus();
      });
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: prevWidth,
      });
    }
  });

  it('cleans up inert and switches to non-modal docked aside when resizing across 640px while open', () => {
    const prevWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390,
    });

    try {
      const { container } = render(
        <HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={false} />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
      expect(screen.getByRole('dialog', { name: 'Customize Scene' })).toHaveAttribute(
        'aria-modal',
        'true',
      );
      expect(container).toHaveAttribute('inert');

      // Resize across 640px to desktop width while open
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: 1280,
      });
      fireEvent(window, new Event('resize'));

      expect(screen.queryByRole('dialog', { name: 'Customize Scene' })).not.toBeInTheDocument();
      expect(screen.getByTestId('scene-customizer-drawer').tagName).toBe('ASIDE');
      expect(container).not.toHaveAttribute('inert');
      expect(
        screen.queryByText('Press Escape or tap outside to return to the 3D scene'),
      ).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: prevWidth,
      });
    }
  });

  it('previews theme defaults on Reset Defaults and strips persisted --3d-scene-* overrides on Save for Guests', async () => {
    (window as { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;

    const persistedTokens = {
      '--existing-token': '#fff',
      '--3d-metalness': '0.45',
      [SCENE_3D_TOKEN_KEYS.asset]: 'interlocked-rings',
      [SCENE_3D_TOKEN_KEYS.animation]: 'gentle-float',
      [SCENE_3D_TOKEN_KEYS.lighting]: 'moonlit-ballroom',
      [SCENE_3D_TOKEN_KEYS.backdrop]: 'blush-velvet',
    };

    const mockFetch = jest.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (!init || init.method !== 'PUT') {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              id: 'global',
              themePreset: 'classic',
              themeTokens: persistedTokens,
            }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ id: 'global' }),
      });
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    render(
      <ThemeProvider
        config={{
          themePreset: 'classic',
          themeTokens: persistedTokens,
        }}
      >
        <HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={true} />
      </ThemeProvider>,
    );

    // Initially renders persisted overrides
    expect(screen.getByTestId('webgl-fallback-heart').querySelector('svg')).toHaveAttribute(
      'data-asset-preset',
      'interlocked-rings',
    );
    expect(screen.getByTestId('webgl-fallback-container')).toHaveAttribute(
      'data-backdrop-preset',
      'blush-velvet',
    );

    // Open drawer and click Reset Defaults -> immediately previews classic defaults with neutral info copy
    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Defaults' }));

    expect(screen.getByTestId('scene-unsaved-badge')).toHaveTextContent('Unsaved changes');
    const resetStatus = screen.getByTestId('scene-save-status');
    expect(resetStatus).toHaveTextContent(
      'Previewing theme defaults. Click Save for Guests to apply.',
    );
    expect(resetStatus).toHaveClass('text-[#d0c5af]');
    expect(resetStatus).not.toHaveClass('text-[#f2ca50]');
    expect(screen.getByTestId('webgl-fallback-container')).toHaveAttribute(
      'data-backdrop-preset',
      'starlight-noir',
    );
    expect(screen.getByRole('button', { name: 'Extruded Heart' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Save for Guests clears scene presets, preserves appearance in scene3dConfig, and strips --3d-* from themeTokens
    fireEvent.click(screen.getByRole('button', { name: 'Save for Guests' }));
    await waitFor(() => {
      expect(screen.getByText('Scene presets saved for guests.')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('scene-unsaved-badge')).not.toBeInTheDocument();
    expect(screen.getByTestId('scene-save-status')).toHaveClass('text-[#f2ca50]');

    const putCall = mockFetch.mock.calls.find(
      (call) => call[1] && (call[1] as RequestInit).method === 'PUT',
    );
    expect(putCall).toBeDefined();
    const sentBody = JSON.parse((putCall![1] as RequestInit).body as string);
    expect(sentBody.themeTokens).toEqual({
      '--existing-token': '#fff',
    });
    expect(sentBody.scene3dConfig).toEqual({
      schemaVersion: 1,
      material: { metalness: 0.45 },
    });
  });

  it('prefixes /api/admin/me and /api/admin/settings with NEXT_PUBLIC_BASE_PATH on subpath deployments', async () => {
    const previousBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    const mockFetch = jest.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === '/wedding_website/demo/api/admin/me') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ isAdmin: true }),
        });
      }
      if (url === '/wedding_website/demo/api/admin/settings' && (!init || init.method !== 'PUT')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              id: 'global',
              themePreset: 'classic',
              themeTokens: {},
            }),
        });
      }
      if (url === '/wedding_website/demo/api/admin/settings' && init?.method === 'PUT') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ id: 'global' }),
        });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    try {
      render(<HeartClient partner1Name="Clara" partner2Name="Daniel" />);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledWith(
          '/wedding_website/demo/api/admin/me',
          expect.objectContaining({ signal: expect.any(AbortSignal) }),
        );
      });

      fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Save for Guests' })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Interlocked Rings' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save for Guests' }));

      await waitFor(() => {
        expect(screen.getByText('Scene presets saved for guests.')).toBeInTheDocument();
      });

      expect(mockFetch).toHaveBeenCalledWith('/wedding_website/demo/api/admin/settings');
      expect(mockFetch).toHaveBeenCalledWith(
        '/wedding_website/demo/api/admin/settings',
        expect.objectContaining({ method: 'PUT' }),
      );
    } finally {
      if (previousBasePath === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = previousBasePath;
      }
    }
  });

  it('links every tab aria-controls to the mounted focusable scene-customizer-panel and passes axe', async () => {
    const { container } = render(
      <SceneCustomizerDrawer
        isOpen={true}
        onClose={jest.fn()}
        activeScene={{
          asset: 'extruded-heart',
          animation: 'classic-spin',
          lighting: 'candlelight-studio',
          backdrop: 'starlight-noir',
        }}
        primaryColor="#B91C1C"
        secondaryColor="#F2CA50"
        onSelectAsset={jest.fn()}
        onSelectAnimation={jest.fn()}
        onSelectLighting={jest.fn()}
        onSelectBackdrop={jest.fn()}
        onResetDefaults={jest.fn()}
        isAdmin={false}
      />,
    );

    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('id', 'scene-customizer-panel');
    expect(panel).toHaveAttribute('aria-labelledby', 'scene-tab-asset');
    expect(panel).toHaveAttribute('tabIndex', '0');
    expect(panel).toHaveClass('overflow-y-auto', 'focus-visible:ring-2');

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    for (const tab of tabs) {
      const controlsId = tab.getAttribute('aria-controls');
      expect(controlsId).toBe('scene-customizer-panel');
      expect(document.getElementById(controlsId!)).toBe(panel);
    }

    // Switching tabs updates aria-labelledby while keeping the shared panel mounted
    fireEvent.click(screen.getByRole('tab', { name: 'Motion' }));
    expect(panel).toHaveAttribute('aria-labelledby', 'scene-tab-motion');
    expect(screen.queryByTestId('scene-customizer-reduced-motion-notice')).not.toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders a visible role="status" notice in the Motion tab when prefersReducedMotion is active and passes axe', async () => {
    const { container } = render(
      <SceneCustomizerDrawer
        isOpen={true}
        onClose={jest.fn()}
        activeScene={{
          asset: 'extruded-heart',
          animation: 'classic-spin',
          lighting: 'candlelight-studio',
          backdrop: 'starlight-noir',
        }}
        primaryColor="#B91C1C"
        secondaryColor="#F2CA50"
        onSelectAsset={jest.fn()}
        onSelectAnimation={jest.fn()}
        onSelectLighting={jest.fn()}
        onSelectBackdrop={jest.fn()}
        onResetDefaults={jest.fn()}
        isAdmin={false}
        prefersReducedMotion={true}
      />,
    );

    // Notice is scoped to the Motion tab
    expect(screen.queryByTestId('scene-customizer-reduced-motion-notice')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Motion' }));

    const notice = screen.getByTestId('scene-customizer-reduced-motion-notice');
    expect(notice).toBeInTheDocument();
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveAttribute('aria-live', 'polite');
    expect(notice).toHaveAttribute('aria-atomic', 'true');
    expect(notice).not.toHaveClass('sr-only');
    expect(notice).toHaveTextContent(
      'Reduced motion is active in your browser. Scene motion stays paused to respect your preference.',
    );

    expect(await axe(container)).toHaveNoViolations();
  });

  it('tracks dirty admin edits, attaches beforeunload guard, and clears dirty state on Save for Guests', async () => {
    const mockFetch = jest.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (!init || init.method !== 'PUT') {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              id: 'global',
              themePreset: 'classic',
              themeTokens: {},
            }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ id: 'global' }),
      });
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    render(
      <ToastProvider>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={true} />
        </ThemeProvider>
      </ToastProvider>,
    );

    // Initially clean: beforeunload is not prevented
    const cleanUnloadEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(cleanUnloadEvent);
    expect(cleanUnloadEvent.defaultPrevented).toBe(false);

    // Open drawer and select a different asset preset
    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    expect(screen.queryByTestId('scene-unsaved-badge')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Interlocked Rings' }));

    // Unsaved changes pill and neutral info status appear
    expect(screen.getByTestId('scene-unsaved-badge')).toHaveTextContent('Unsaved changes');
    const status = screen.getByTestId('scene-save-status');
    expect(status).toHaveTextContent('Unsaved changes. Click Save for Guests to apply.');
    expect(status).toHaveClass('text-[#d0c5af]');
    expect(status).not.toHaveClass('text-[#f2ca50]');

    // beforeunload is now prevented
    const dirtyUnloadEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(dirtyUnloadEvent);
    expect(dirtyUnloadEvent.defaultPrevented).toBe(true);

    // Save for Guests clears dirty state, removes beforeunload listener, and displays gold confirmation
    fireEvent.click(screen.getByRole('button', { name: 'Save for Guests' }));
    await waitFor(() => {
      expect(screen.getByText('Scene presets saved for guests.')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('scene-unsaved-badge')).not.toBeInTheDocument();
    expect(screen.getByTestId('scene-save-status')).toHaveClass('text-[#f2ca50]');

    const postSaveUnloadEvent = new Event('beforeunload', {
      cancelable: true,
    }) as BeforeUnloadEvent;
    window.dispatchEvent(postSaveUnloadEvent);
    expect(postSaveUnloadEvent.defaultPrevented).toBe(false);
  });

  it('confirms before discarding unsaved admin changes when clicking Back Home', async () => {
    render(
      <ToastProvider>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={true} />
        </ThemeProvider>
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    fireEvent.click(screen.getByRole('button', { name: 'Champagne Flutes' }));
    expect(screen.getByTestId('scene-unsaved-badge')).toBeInTheDocument();

    const backHomeLink = screen.getByRole('link', { name: 'Back Home' });
    const clickEvents: boolean[] = [];
    const recordClick = (event: MouseEvent) => {
      if (event.target === backHomeLink) {
        clickEvents.push(event.defaultPrevented);
        // Prevent JSDOM "Not implemented: navigation" error when un-prevented click proceeds
        event.preventDefault();
      }
    };
    window.addEventListener('click', recordClick);

    try {
      // Clicking Back Home with unsaved edits blocks navigation and opens confirm dialog
      fireEvent.click(backHomeLink);
      expect(clickEvents).toEqual([true]);

      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent(
        'Discard unsaved scene changes? Your 3D preset edits are not saved for guests yet.',
      );

      // Canceling keeps the admin in Studio with edits intact
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(screen.getByRole('button', { name: 'Champagne Flutes' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      expect(screen.getByTestId('scene-unsaved-badge')).toBeInTheDocument();

      // Confirming clears dirty state and re-dispatches an un-prevented navigation click
      fireEvent.click(backHomeLink);
      await screen.findByRole('alertdialog');
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(screen.queryByTestId('scene-unsaved-badge')).not.toBeInTheDocument();
      // 1st click: prevented (Cancel), 2nd click: prevented (Confirm), 3rd click: un-prevented navigation
      expect(clickEvents).toEqual([true, true, false]);
    } finally {
      window.removeEventListener('click', recordClick);
    }
  });

  it('preserves local preset preview for non-admin guests without unsaved badges or exit guards', () => {
    render(
      <ToastProvider>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <HeartClient partner1Name="Clara" partner2Name="Daniel" isAdmin={false} />
        </ThemeProvider>
      </ToastProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    fireEvent.click(screen.getByRole('button', { name: 'Interlocked Rings' }));
    expect(screen.queryByTestId('scene-unsaved-badge')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset Defaults' }));
    const status = screen.getByTestId('scene-save-status');
    expect(status).toHaveTextContent('Previewing theme defaults.');
    expect(status).not.toHaveTextContent('Save for Guests');

    const unloadEvent = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(unloadEvent);
    expect(unloadEvent.defaultPrevented).toBe(false);

    const backHomeLink = screen.getByRole('link', { name: 'Back Home' });
    let wasPrevented = false;
    backHomeLink.addEventListener('click', (event) => {
      wasPrevented = event.defaultPrevented;
      event.preventDefault();
    });
    fireEvent.click(backHomeLink);
    expect(wasPrevented).toBe(false);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('locks embedded preview mode to read-only, skips /api/admin/me, shows Live Preview badge, and renders DRAFT_UPDATE directly', () => {
    (window as { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    const mockFetch = jest.fn();
    global.fetch = mockFetch as unknown as typeof fetch;

    const { unmount } = render(
      <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
        <HeartClient partner1Name="Clara" partner2Name="Daniel" isPreview={true} />
      </ThemeProvider>,
    );

    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Customize Scene' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back Home' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('scene-customizer-drawer')).not.toBeInTheDocument();

    const badge = screen.getByTestId('heart-live-preview-badge');
    expect(badge).toHaveTextContent('Live Preview');
    expect(badge.tagName).toBe('SPAN');
    expect(screen.getByRole('button', { name: 'Pause Animation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset heart' })).toBeInTheDocument();

    unmount();

    // Also verify iframe detection (window !== window.parent) and live DRAFT_UPDATE rendering
    const originalParentDescriptor = Object.getOwnPropertyDescriptor(window, 'parent');
    Object.defineProperty(window, 'parent', {
      configurable: true,
      value: {},
    });

    try {
      render(
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <HeartClient partner1Name="Clara" partner2Name="Daniel" />
        </ThemeProvider>,
      );

      expect(mockFetch).not.toHaveBeenCalled();
      expect(screen.getByTestId('heart-live-preview-badge')).toHaveTextContent('Live Preview');
      expect(screen.queryByRole('button', { name: 'Customize Scene' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Back Home' })).not.toBeInTheDocument();

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: {
              type: 'DRAFT_UPDATE',
              draftType: 'config',
              draftData: {
                scene3dConfig: {
                  schemaVersion: 1,
                  asset: 'champagne-flutes',
                  backdrop: 'midnight-petals',
                },
              },
            },
          }),
        );
      });

      expect(screen.getByTestId('webgl-fallback-heart').querySelector('svg')).toHaveAttribute(
        'data-asset-preset',
        'champagne-flutes',
      );
      expect(screen.getByTestId('webgl-fallback-container')).toHaveAttribute(
        'data-backdrop-preset',
        'midnight-petals',
      );

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: {
              type: 'DRAFT_UPDATE',
              draftType: 'config',
              draftData: {
                scene3dConfig: {
                  schemaVersion: 1,
                  asset: 'floral-crest',
                  backdrop: 'blush-velvet',
                },
              },
            },
          }),
        );
      });

      expect(screen.getByTestId('webgl-fallback-heart').querySelector('svg')).toHaveAttribute(
        'data-asset-preset',
        'floral-crest',
      );
      expect(screen.getByTestId('webgl-fallback-container')).toHaveAttribute(
        'data-backdrop-preset',
        'blush-velvet',
      );
    } finally {
      if (originalParentDescriptor) {
        Object.defineProperty(window, 'parent', originalParentDescriptor);
      }
    }
  });

  it('passes axe with Unsaved changes badge and neutral info status in admin drawer', async () => {
    const { container } = render(
      <SceneCustomizerDrawer
        isOpen={true}
        onClose={jest.fn()}
        activeScene={{
          asset: 'interlocked-rings',
          animation: 'classic-spin',
          lighting: 'candlelight-studio',
          backdrop: 'starlight-noir',
        }}
        primaryColor="#B91C1C"
        secondaryColor="#F2CA50"
        onSelectAsset={jest.fn()}
        onSelectAnimation={jest.fn()}
        onSelectLighting={jest.fn()}
        onSelectBackdrop={jest.fn()}
        onResetDefaults={jest.fn()}
        isAdmin={true}
        hasUnsavedChanges={true}
        saveStatus={{
          type: 'info',
          message: 'Previewing theme defaults. Click Save for Guests to apply.',
        }}
        onSaveForGuests={jest.fn()}
      />,
    );

    expect(screen.getByTestId('scene-unsaved-badge')).toHaveTextContent('Unsaved changes');
    expect(screen.getByTestId('scene-save-status')).toHaveClass('text-[#d0c5af]');
    expect(await axe(container)).toHaveNoViolations();
  });
});
