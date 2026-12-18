import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import HeartClient from '../HeartClient';

expect.extend(toHaveNoViolations);
import HeartScene from '../components/HeartScene';
import { SceneCustomizerDrawer } from '../components/SceneCustomizerDrawer';
import { ThemeProvider } from '@/components/ThemeProvider';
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
  const MockLink = ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  );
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

    // Open drawer and click Reset Defaults -> immediately previews classic defaults
    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset Defaults' }));

    expect(screen.getByText('Reset to theme defaults.')).toBeInTheDocument();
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
});
