import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { axe } from 'jest-axe';
import { renderToString } from 'react-dom/server';
import HeartScene from '../components/HeartScene';
import { SceneCustomizerDrawer } from '../components/SceneCustomizerDrawer';
import { Heart3D } from '../components/Heart3D';
import HeartClient, { isWebGLAvailable, resolveInitialPerformanceTier } from '../HeartClient';
import { DemoContext, type DemoContextValue } from '@/components/demo/DemoContext';
import { ThemeProvider } from '@/components/ThemeProvider';
import { projectActiveDataset } from '@/lib/staticDemo/dtoMappers';
import { createDemoStore } from '@/lib/staticDemo/store';
import type { ArchetypeId } from '@/lib/sampleData/archetypes';
import type { PublicAppConfig } from '@/lib/config';
import { resolveHeartFontUrl } from '../constants';

type DynamicCaptureState = {
  loader?: () => Promise<unknown>;
  options?: { ssr?: boolean; loading?: () => React.ReactNode };
  deferLoad: boolean;
  mountCount: number;
  drawerLoader?: () => Promise<unknown>;
  drawerOptions?: { ssr?: boolean; loading?: () => React.ReactNode };
  drawerDeferLoad: boolean;
  drawerMountCount: number;
};

function getMockDynamicState(): DynamicCaptureState {
  const g = globalThis as typeof globalThis & { __heartDynamicTestState?: DynamicCaptureState };
  if (!g.__heartDynamicTestState) {
    g.__heartDynamicTestState = {
      deferLoad: false,
      mountCount: 0,
      drawerDeferLoad: false,
      drawerMountCount: 0,
    };
  }
  return g.__heartDynamicTestState;
}

jest.mock('next/dynamic', () => {
  return {
    __esModule: true,
    default: (
      loader: () => Promise<unknown>,
      options?: { ssr?: boolean; loading?: () => React.ReactNode },
    ) => {
      const state = getMockDynamicState();
      const isDrawer = loader.toString().includes('SceneCustomizerDrawer');
      if (isDrawer) {
        state.drawerLoader = loader;
        state.drawerOptions = options;
        return function MockDynamicDrawer(
          props: React.ComponentProps<typeof SceneCustomizerDrawer>,
        ) {
          const current = getMockDynamicState();
          current.drawerMountCount += 1;
          if (current.drawerDeferLoad) {
            return <>{options?.loading ? options.loading() : null}</>;
          }
          return <SceneCustomizerDrawer {...props} />;
        };
      }
      state.loader = loader;
      state.options = options;
      return function MockDynamic(props: React.ComponentProps<typeof HeartScene>) {
        const current = getMockDynamicState();
        current.mountCount += 1;
        if (current.deferLoad) {
          return <>{options?.loading ? options.loading() : null}</>;
        }
        return <HeartScene {...props} />;
      };
    },
  };
});

const mockCreateRigidBodyApi = () => ({
  setBodyType: jest.fn(),
  setTranslation: jest.fn(),
  setRotation: jest.fn(),
  setLinvel: jest.fn(),
  setAngvel: jest.fn(),
  applyImpulse: jest.fn(),
  applyTorqueImpulse: jest.fn(),
  translation: jest.fn(() => ({ x: 0, y: 0, z: 0 })),
  rotation: jest.fn(() => ({ x: 0, y: 0, z: 0, w: 1 })),
  linvel: jest.fn(() => ({ x: 0, y: 0, z: 0 })),
  angvel: jest.fn(() => ({ x: 0, y: 0, z: 0 })),
  setNextKinematicTranslation: jest.fn(),
  addForce: jest.fn(),
  setEnabled: jest.fn(),
  __triggerContactForce: null as ((payload: any) => void) | null,
});

const mockMainBodyApi = mockCreateRigidBodyApi();
const mockLeftBodyApi = mockCreateRigidBodyApi();
const mockRightBodyApi = mockCreateRigidBodyApi();
const mockSparklesPoints = { rotation: { x: 0, y: 0, z: 0 } };

const frameCallbacks: ((state: any, delta: number) => void)[] = [];
let canvasRenderCount = 0;
let pendingPhysicsPromise: Promise<void> | null = null;
let physicsErrorToThrow: Error | null = null;

jest.mock('@react-three/fiber', () => ({
  Canvas: ({
    children,
    onCreated,
  }: {
    children: React.ReactNode;
    onCreated?: (state: { gl: { domElement: HTMLCanvasElement } }) => void;
  }) => {
    canvasRenderCount += 1;
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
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
  useFrame: (cb: (state: any, delta: number) => void) => {
    const cbRef = React.useRef(cb);
    cbRef.current = cb;
    React.useEffect(() => {
      const runner = (state: any, delta: number) => cbRef.current(state, delta);
      frameCallbacks.push(runner);
      return () => {
        const idx = frameCallbacks.indexOf(runner);
        if (idx !== -1) {
          frameCallbacks.splice(idx, 1);
        }
      };
    }, []);
  },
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
    preset,
  }: {
    children?: React.ReactNode;
    frames?: number;
    resolution?: number;
    preset?: string;
  }) => (
    <div
      data-testid="environment"
      data-frames={frames}
      data-resolution={resolution}
      data-preset={preset}
    >
      {children}
    </div>
  ),
  Lightformer: ({
    form,
    color,
    intensity,
  }: {
    form?: string;
    color?: string;
    intensity?: number;
  }) => (
    <div
      data-testid="lightformer"
      data-form={form}
      data-color={color}
      data-intensity={intensity}
    />
  ),
  Html: ({ children }: { children: React.ReactNode }) => <div data-testid="html-overlay">{children}</div>,
  Text: ({ children, font }: { children: React.ReactNode; font?: string }) => (
    <div data-testid="webgl-text" data-font={font}>
      {children}
    </div>
  ),
  Points: React.forwardRef(function MockPoints(
    { children }: { children: React.ReactNode },
    ref: React.Ref<{ rotation: { x: number; y: number; z: number } }>,
  ) {
    React.useImperativeHandle(ref, () => mockSparklesPoints);
    return <div>{children}</div>;
  }),
  PointMaterial: () => null,
}));

jest.mock('@react-three/postprocessing', () => ({
  EffectComposer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Bloom: () => null,
}));

jest.mock('@react-three/rapier', () => {
  function RigidBodyMock({
    children,
    onContactForce,
    userData,
    ref,
  }: {
    children: React.ReactNode;
    onContactForce?: (payload: any) => void;
    userData?: { id: string };
    ref?: React.Ref<unknown>;
  }) {
    const prevUserDataRef = React.useRef<unknown>(undefined);

    React.useEffect(() => {
      const targetApi =
        userData?.id === 'main'
          ? mockMainBodyApi
          : userData?.id === 'left'
            ? mockLeftBodyApi
            : userData?.id === 'right'
              ? mockRightBodyApi
              : undefined;

      if (ref && targetApi) {
        if (typeof ref === 'function') {
          ref(targetApi);
        } else {
          ref.current = targetApi;
        }
      }
      if (onContactForce && userData?.id === 'main') {
        mockMainBodyApi.__triggerContactForce = onContactForce;
      }

      // Mirror @react-three/rapier useUpdateRigidBodyOptions: if mutable userData changes
      // object identity on re-render, Rapier resets translation/bodyType from Object3D matrix
      if (
        prevUserDataRef.current !== undefined &&
        prevUserDataRef.current !== userData &&
        userData?.id === 'main'
      ) {
        mockMainBodyApi.setTranslation({ x: 0, y: 0, z: 0 }, false);
        mockMainBodyApi.setBodyType(0, true);
      }
      prevUserDataRef.current = userData;
    }, [ref, onContactForce, userData]);

    return <div data-testid="rigidbody">{children}</div>;
  }

  return {
    Physics: ({ children }: { children: React.ReactNode }) => {
      if (physicsErrorToThrow) {
        throw physicsErrorToThrow;
      }
      if (pendingPhysicsPromise) {
        throw pendingPhysicsPromise;
      }
      return <div>{children}</div>;
    },
    RigidBody: RigidBodyMock,
    CuboidCollider: () => <div data-testid="cuboid-collider" />,
    RapierRigidBody: jest.fn(),
    CuboidColliderProps: jest.fn(),
    ActiveCollisionTypes: {
      CONTACT_FORCE_EVENTS: 0,
    },
    RigidBodyType: {
      Dynamic: 0,
      Fixed: 1,
      KinematicPositionBased: 2,
    },
  };
});

jest.mock('next/link', () => {
  const MockLink = ({
    children,
    href,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  );
  MockLink.displayName = 'MockLink';
  return MockLink;
});

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

const mockThreeTracking = {
  extrudeGeometries: [] as { options: Record<string, unknown>; dispose: jest.Mock }[],
  bufferGeometries: [] as { dispose: jest.Mock }[],
  materials: [] as { options: Record<string, unknown>; dispose: jest.Mock }[],
};

jest.mock('three', () => {
  const THREE = jest.requireActual('three');
  class TrackedBufferGeometry extends THREE.BufferGeometry {
    constructor() {
      super();
      const disposeSpy = jest.fn(() => {
        THREE.BufferGeometry.prototype.dispose.call(this);
      });
      this.dispose = disposeSpy;
      mockThreeTracking.bufferGeometries.push({ dispose: disposeSpy });
    }
  }
  return {
    ...THREE,
    BufferGeometry: TrackedBufferGeometry,
    Shape: class {
      moveTo() {}
      lineTo() {}
      bezierCurveTo() {}
      quadraticCurveTo() {}
      absarc() {}
      closePath() {}
    },
    ExtrudeGeometry: class {
      dispose = jest.fn();
      constructor(_shape: unknown, options: Record<string, unknown> = {}) {
        mockThreeTracking.extrudeGeometries.push({ options, dispose: this.dispose });
      }
      center() {}
    },
    Plane: class {},
    MeshPhysicalMaterial: class {
      dispose = jest.fn();
      constructor(options: Record<string, unknown> = {}) {
        mockThreeTracking.materials.push({ options, dispose: this.dispose });
      }
    },
    Euler: class {
      setFromQuaternion() {
        return this;
      }
    },
    Quaternion: class {
      setFromEuler() {}
    },
  };
});

describe('HeartClient Easter Egg Accessibility and Live Region', () => {
  const mockState = {
    clock: {
      getElapsedTime: () => 1.0,
    },
  };

  const advancePhysicsFrame = () => {
    act(() => {
      frameCallbacks.forEach((cb) => {
        try {
          cb(mockState, 0.016);
        } catch {
          // ignore any unrelated errors
        }
      });
    });
  };

  beforeEach(() => {
    jest.clearAllMocks();
    canvasRenderCount = 0;
    mockThreeTracking.extrudeGeometries.length = 0;
    mockThreeTracking.bufferGeometries.length = 0;
    mockThreeTracking.materials.length = 0;
    global.innerWidth = 1024;
    getMockDynamicState().mountCount = 0;
    getMockDynamicState().deferLoad = false;
    getMockDynamicState().drawerMountCount = 0;
    getMockDynamicState().drawerDeferLoad = false;
    pendingPhysicsPromise = null;
    physicsErrorToThrow = null;
    delete (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport;
    delete (window as Window & { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext;
    frameCallbacks.length = 0;
    mockMainBodyApi.__triggerContactForce = null;
    mockMainBodyApi.translation.mockReturnValue({ x: 0, y: 0, z: 0 });
    mockMainBodyApi.rotation.mockReturnValue({ x: 0, y: 0, z: 0, w: 1 });
    mockSparklesPoints.rotation = { x: 0, y: 0, z: 0 };
  });

  it('renders initial live region with "Heart is whole." and does not render easter egg DOM node', () => {
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    expect(
      screen.getByRole('heading', { level: 1, name: /Interactive 3D Heart — Abbi & Fred/i })
    ).toBeInTheDocument();

    const liveRegion = screen.getByRole('status');
    expect(liveRegion).toBeInTheDocument();
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');
    expect(liveRegion).toHaveTextContent('Heart is whole.');

    // Easter egg DOM text node should not be present
    const htmlOverlay = screen.getAllByTestId('html-overlay')[0];
    const secretDomNodes = htmlOverlay.querySelectorAll('.sr-only');
    const hasSecretText = Array.from(secretDomNodes).some((node) => node.textContent === 'I love you!');
    expect(hasSecretText).toBe(false);
  });

  it('renders accessible DOM text node in Drei Html wrapper and updates live region when secret state triggers (WCAG 1.1.1 & 4.1.3)', () => {
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const liveRegion = screen.getByRole('status');
    expect(liveRegion).toHaveTextContent('Heart is whole.');

    // Move heart into secret spot: viewportWidth=10, viewportHeight=7.5
    // threshold: x > 10/2 - 2 = 3, y > 7.5/2 - 2 = 1.75
    mockMainBodyApi.translation.mockReturnValue({ x: 4, y: 2.5, z: 0 });
    advancePhysicsFrame();

    // 1. Live region announces secret message politely
    expect(liveRegion).toHaveTextContent('I love you!');
    expect(liveRegion).toHaveAttribute('aria-live', 'polite');

    // 2. Accessible DOM node is rendered inside Drei Html overlay for screen readers
    const htmlOverlay = screen.getAllByTestId('html-overlay')[0];
    const secretDomNode = Array.from(htmlOverlay.querySelectorAll('.sr-only')).find(
      (node) => node.textContent === 'I love you!' && node !== liveRegion
    );
    expect(secretDomNode).toBeDefined();
    expect(secretDomNode).toBeInTheDocument();
  });

  it('does not move or hijack focus when the secret state triggers', () => {
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const resetButton = screen.getByText('Reset');
    act(() => {
      resetButton.focus();
    });
    expect(document.activeElement).toBe(resetButton);

    // Trigger secret spot
    mockMainBodyApi.translation.mockReturnValue({ x: 4, y: 2.5, z: 0 });
    advancePhysicsFrame();

    // Focus must remain on the Reset button without moving
    expect(document.activeElement).toBe(resetButton);
  });

  it('unmounts the DOM text node and restores live region to "Heart is whole." when heart leaves secret coordinates', () => {
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);
    const liveRegion = screen.getByRole('status');

    // Trigger secret spot
    mockMainBodyApi.translation.mockReturnValue({ x: 4, y: 2.5, z: 0 });
    advancePhysicsFrame();

    expect(liveRegion).toHaveTextContent('I love you!');
    const htmlOverlay = screen.getAllByTestId('html-overlay')[0];
    let secretDomNode = Array.from(htmlOverlay.querySelectorAll('.sr-only')).find(
      (node) => node.textContent === 'I love you!' && node !== liveRegion
    );
    expect(secretDomNode).toBeDefined();

    // Leave secret spot
    mockMainBodyApi.translation.mockReturnValue({ x: 0, y: 0, z: 0 });
    advancePhysicsFrame();

    // DOM text node must be unmounted cleanly
    secretDomNode = Array.from(htmlOverlay.querySelectorAll('.sr-only')).find(
      (node) => node.textContent === 'I love you!' && node !== liveRegion
    );
    expect(secretDomNode).toBeUndefined();

    // Live region status restored
    expect(liveRegion).toHaveTextContent('Heart is whole.');
  });

  it('prioritizes broken heart announcement in live region if heart breaks while secret message displays', () => {
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);
    const liveRegion = screen.getByRole('status');

    // Reveal easter egg
    mockMainBodyApi.translation.mockReturnValue({ x: 4, y: 2.5, z: 0 });
    advancePhysicsFrame();

    expect(liveRegion).toHaveTextContent('I love you!');

    // Heart shatters while secret is displayed
    act(() => {
      if (mockMainBodyApi.__triggerContactForce) {
        mockMainBodyApi.__triggerContactForce({ totalForceMagnitude: 300 } as any);
      }
    });

    // Broken announcement takes precedence over secret message
    expect(liveRegion).toHaveTextContent('Heart is broken.');
  });

  it('passes local bundled WOFF font URL to partner and easter egg Text meshes and normalizes NEXT_PUBLIC_BASE_PATH', () => {
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const expectedFontUrl = resolveHeartFontUrl();
    expect(expectedFontUrl).toMatch(/\.woff$/);
    expect(expectedFontUrl).not.toMatch(/https?:\/\//);

    const fontDiskPath = path.join(
      process.cwd(),
      'public',
      expectedFontUrl.replace(/^\/+/, ''),
    );
    expect(fs.existsSync(fontDiskPath)).toBe(true);
    const header = fs.readFileSync(fontDiskPath).subarray(0, 4).toString('ascii');
    expect(header).toBe('wOFF');

    const partnerTexts = screen.getAllByTestId('webgl-text');
    expect(partnerTexts.length).toBeGreaterThanOrEqual(2);
    for (const node of partnerTexts) {
      expect(node).toHaveAttribute('data-font', expectedFontUrl);
    }

    // Reveal easter egg and check its Text font prop
    mockMainBodyApi.translation.mockReturnValue({ x: 4, y: 2.5, z: 0 });
    advancePhysicsFrame();

    const easterEggMesh = screen
      .getAllByTestId('webgl-text')
      .find((node) => node.textContent?.includes('I love you!'));
    expect(easterEggMesh).toBeDefined();
    expect(easterEggMesh).toHaveAttribute('data-font', expectedFontUrl);

    // Verify subpath normalization parity with next.config.ts
    expect(resolveHeartFontUrl(undefined)).toBe('/fonts/noto-sans-latin-400-normal.woff');
    expect(resolveHeartFontUrl('')).toBe('/fonts/noto-sans-latin-400-normal.woff');
    expect(resolveHeartFontUrl('/')).toBe('/fonts/noto-sans-latin-400-normal.woff');
    expect(resolveHeartFontUrl('/wedding_website/demo')).toBe(
      '/wedding_website/demo/fonts/noto-sans-latin-400-normal.woff',
    );
    expect(resolveHeartFontUrl('wedding_website/demo/')).toBe(
      '/wedding_website/demo/fonts/noto-sans-latin-400-normal.woff',
    );
    expect(resolveHeartFontUrl(undefined, '/wedding_website/storybook/iframe.html')).toBe(
      '/wedding_website/storybook/fonts/noto-sans-latin-400-normal.woff',
    );
    expect(resolveHeartFontUrl(undefined, '/storybook/iframe.html')).toBe(
      '/storybook/fonts/noto-sans-latin-400-normal.woff',
    );
    expect(resolveHeartFontUrl(undefined, '/iframe.html')).toBe(
      '/fonts/noto-sans-latin-400-normal.woff',
    );
    expect(resolveHeartFontUrl(undefined, '/wedding_website/storybook/')).toBe(
      '/wedding_website/storybook/fonts/noto-sans-latin-400-normal.woff',
    );
    expect(resolveHeartFontUrl(undefined, '/wedding_website/demo/heart/')).toBe(
      '/wedding_website/demo/fonts/noto-sans-latin-400-normal.woff',
    );
    expect(resolveHeartFontUrl(undefined, '/heart')).toBe(
      '/fonts/noto-sans-latin-400-normal.woff',
    );
  });

  it('resolves local WOFF font URL dynamically from window.location.pathname under Storybook subpaths', () => {
    const initialPath = window.location.pathname;
    window.history.pushState({}, '', '/wedding_website/storybook/iframe.html?id=visual-graphical-heart3d--full-heart');
    try {
      render(<HeartClient partner1Name="Alex" partner2Name="Jordan" />);
      const partnerTexts = screen.getAllByTestId('webgl-text');
      expect(partnerTexts.length).toBeGreaterThanOrEqual(2);
      for (const node of partnerTexts) {
        expect(node).toHaveAttribute(
          'data-font',
          '/wedding_website/storybook/fonts/noto-sans-latin-400-normal.woff',
        );
      }
    } finally {
      window.history.pushState({}, '', initialPath);
    }
  });

  it('uses procedural Lightformer Environment without remote HDRI preset', () => {
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const env = screen.getByTestId('environment');
    expect(env).toHaveAttribute('data-frames', '1');
    expect(env).toHaveAttribute('data-resolution', '256');
    expect(env).not.toHaveAttribute('data-preset');

    const lightformers = screen.getAllByTestId('lightformer');
    expect(lightformers.length).toBeGreaterThanOrEqual(3);
  });

  it('renders plain DOM Loading… overlay outside Canvas without role="status" while Suspense is pending', async () => {
    let resolvePhysics!: () => void;
    pendingPhysicsPromise = new Promise<void>((resolve) => {
      resolvePhysics = () => {
        pendingPhysicsPromise = null;
        resolve();
      };
    });

    await act(async () => {
      render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);
    });

    const loader = screen.getByTestId('heart-loading-overlay');
    const canvas = screen.getByTestId('canvas');
    expect(loader).toHaveTextContent('Loading…');
    expect(canvas.contains(loader)).toBe(false);
    expect(loader).not.toHaveAttribute('role');
    expect(screen.queryAllByRole('status')).toHaveLength(0);

    await act(async () => {
      resolvePhysics();
      await Promise.resolve();
    });

    expect(screen.queryByTestId('heart-loading-overlay')).not.toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('gates Canvas mounting synchronously on WebGL 2 and falls back when only WebGL 1 is available', () => {
    const getContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockImplementation(((contextId: string) => {
        if (contextId === 'webgl') {
          return {} as WebGLRenderingContext;
        }
        return null;
      }) as typeof HTMLCanvasElement.prototype.getContext);

    Object.defineProperty(window, 'WebGL2RenderingContext', {
      value: class MockWebGL2RenderingContext {},
      configurable: true,
      writable: true,
    });

    expect(isWebGLAvailable()).toBe(false);

    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    expect(getMockDynamicState().mountCount).toBe(0);
    expect(canvasRenderCount).toBe(0);
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    expect(screen.getByTestId('webgl-fallback-container')).toBeInTheDocument();

    const loseContext = jest.fn();
    getContextSpy.mockImplementation(((contextId: string) => {
      if (contextId === 'webgl2') {
        return {
          getExtension: (name: string) =>
            name === 'WEBGL_lose_context' ? { loseContext } : null,
        } as unknown as WebGL2RenderingContext;
      }
      return null;
    }) as typeof HTMLCanvasElement.prototype.getContext);

    expect(isWebGLAvailable()).toBe(true);
    expect(loseContext).toHaveBeenCalledTimes(1);

    getContextSpy.mockRestore();
    delete (window as Window & { WebGL2RenderingContext?: unknown }).WebGL2RenderingContext;
  });

  it('renders calibrated inverse Button and Link overlay controls without raw bg-white/80 or nested button-inside-anchor markup in both WebGL and fallback views', () => {
    const { unmount } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const resetBtn = screen.getByRole('button', { name: 'Reset heart' });
    const backHomeLink = screen.getByRole('link', { name: 'Back Home' });

    expect(resetBtn).toHaveClass('bg-[var(--toast-action-bg,#ffffff)]');
    expect(resetBtn).toHaveClass('text-[var(--toast-action-text,#111827)]');
    expect(resetBtn).toHaveClass('focus-visible:ring-[var(--toast-action-bg,#ffffff)]');
    expect(resetBtn).not.toHaveClass('bg-white/80');
    expect(backHomeLink).toHaveClass('bg-[var(--toast-action-bg,#ffffff)]');
    expect(backHomeLink).toHaveClass('text-[var(--toast-action-text,#111827)]');
    expect(backHomeLink).toHaveClass('focus-visible:ring-[var(--toast-action-bg,#ffffff)]');
    expect(backHomeLink).not.toHaveClass('bg-white/80');
    expect(backHomeLink.querySelector('button')).toBeNull();

    unmount();

    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    expect(screen.getByTestId('webgl-fallback-container')).toBeInTheDocument();
    const fallbackBackLink = screen.getByRole('link', { name: 'Back Home' });
    expect(fallbackBackLink).toHaveClass('bg-[var(--toast-action-bg,#ffffff)]');
    expect(fallbackBackLink).toHaveClass('text-[var(--toast-action-text,#111827)]');
    expect(fallbackBackLink).toHaveClass('focus-visible:ring-[var(--toast-action-bg,#ffffff)]');
    expect(fallbackBackLink).not.toHaveClass('bg-white/80');
    expect(fallbackBackLink.querySelector('button')).toBeNull();
  });

  it('marks WebGL <canvas> aria-hidden="true" via onCreated while keeping <Html> controls exposed (WCAG 1.1.1)', () => {
    const { container } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const canvasEl = container.querySelector('canvas');
    expect(canvasEl).toBeInTheDocument();
    expect(canvasEl).toHaveAttribute('aria-hidden', 'true');

    const canvasWrapper = screen.getByTestId('canvas');
    expect(canvasWrapper).not.toHaveAttribute('aria-hidden');

    const wholeHeartBtn = screen.getByRole('button', {
      name: /Interactive 3D Heart: Abbi and Fred\. Status: Whole\./,
    });
    expect(wholeHeartBtn).toBeInTheDocument();
    expect(canvasEl?.contains(wholeHeartBtn)).toBe(false);
    expect(screen.getByRole('status')).toHaveTextContent('Heart is whole.');
  });

  it('toggles Pause Animation / Resume Animation with aria-pressed, announces state via polite LiveStatusRegion, halts WebGL and fallback motion, and renders keyboard hint (WCAG 2.2.2 & 4.1.2)', () => {
    const { unmount } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    expect(screen.getByTestId('heart-keyboard-hint')).toHaveTextContent(
      'Use arrow keys, buttons, or drag to move the heart; Space, Enter, or center button to break it',
    );

    const pauseBtn = screen.getByRole('button', { name: 'Pause Animation' });
    expect(pauseBtn).toHaveAttribute('aria-pressed', 'false');
    expect(pauseBtn).not.toHaveAttribute('aria-disabled');

    // Unpaused frame rotates Sparkles and idle heart
    advancePhysicsFrame();
    expect(mockSparklesPoints.rotation.y).toBeGreaterThan(0);
    expect(mockMainBodyApi.setRotation).toHaveBeenCalled();

    // Pause animation
    fireEvent.click(pauseBtn);
    const resumeBtn = screen.getByRole('button', { name: 'Resume Animation' });
    expect(resumeBtn).toHaveAttribute('aria-pressed', 'true');
    const animationStatus = screen.getByTestId('heart-animation-status');
    expect(animationStatus).toHaveAttribute('role', 'status');
    expect(animationStatus).toHaveAttribute('aria-live', 'polite');
    expect(animationStatus).toHaveTextContent('Animation paused.');

    mockMainBodyApi.setRotation.mockClear();
    const pausedSparklesY = mockSparklesPoints.rotation.y;
    advancePhysicsFrame();
    expect(mockSparklesPoints.rotation.y).toBe(pausedSparklesY);
    expect(mockMainBodyApi.setRotation).not.toHaveBeenCalled();

    // Resume animation
    fireEvent.click(resumeBtn);
    expect(screen.getByRole('button', { name: 'Pause Animation' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByTestId('heart-animation-status')).toHaveTextContent('Animation resumed.');
    advancePhysicsFrame();
    expect(mockSparklesPoints.rotation.y).toBeGreaterThan(pausedSparklesY);
    expect(mockMainBodyApi.setRotation).toHaveBeenCalled();

    unmount();

    // Verify 2D WebGLFallback also respects Pause Animation
    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    expect(screen.getByTestId('heart-keyboard-hint')).toHaveTextContent(
      'Use arrow keys, buttons, or drag to move the heart',
    );
    const fallbackSvg = screen.getByTestId('webgl-fallback-heart').querySelector('svg');
    expect(fallbackSvg).toHaveClass('animate-pulse');

    fireEvent.click(screen.getByRole('button', { name: 'Pause Animation' }));
    expect(screen.getByRole('button', { name: 'Resume Animation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('heart-animation-status')).toHaveTextContent('Animation paused.');
    expect(fallbackSvg).toHaveClass('animate-none');
    expect(fallbackSvg).not.toHaveClass('animate-pulse');
  });

  it('preserves natural focus order without trapping Tab away from .skip-link (WCAG 2.4.3)', () => {
    render(
      <>
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        <main id="main-content" tabIndex={-1}>
          <HeartClient partner1Name="Abbi" partner2Name="Fred" />
        </main>
      </>,
    );

    // Mount must not hijack focus onto overlay buttons before user tabs
    expect(document.activeElement).toBe(document.body);

    const skipLink = screen.getByRole('link', { name: 'Skip to main content' });
    const pauseBtn = screen.getByRole('button', { name: 'Pause Animation' });
    const backHomeLink = screen.getByRole('link', { name: 'Back Home' });
    const wholeHeartBtn = screen.getByRole('button', {
      name: /Interactive 3D Heart: Abbi and Fred/,
    });

    expect(
      Boolean(skipLink.compareDocumentPosition(pauseBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    // Tabbing from the last control inside /heart must NOT be prevented/wrapped by an overlay trap
    act(() => {
      wholeHeartBtn.focus();
    });
    const tabFromLast = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(tabFromLast);
    expect(tabFromLast.defaultPrevented).toBe(false);

    // Focusing .skip-link outside HeartClient and pressing Tab must NOT be intercepted
    act(() => {
      skipLink.focus();
    });
    expect(document.activeElement).toBe(skipLink);
    const tabFromSkip = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(tabFromSkip);
    expect(tabFromSkip.defaultPrevented).toBe(false);
    expect(backHomeLink).toHaveAttribute('href', '/');
  });

  it('cancels pending shard focus requestAnimationFrame callbacks on unmount and matches partner-named shard labels', () => {
    const queuedFrames = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const rafSpy = jest
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        const id = nextRafId++;
        queuedFrames.set(id, cb);
        return id;
      });
    const cancelRafSpy = jest
      .spyOn(window, 'cancelAnimationFrame')
      .mockImplementation((id: number) => {
        queuedFrames.delete(id);
      });

    try {
      const { unmount } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

      const wholeHeartBtn = screen.getByRole('button', {
        name: /Interactive 3D Heart: Abbi and Fred/,
      });
      act(() => {
        wholeHeartBtn.focus();
      });
      expect(document.activeElement).toBe(wholeHeartBtn);

      act(() => {
        fireEvent.click(wholeHeartBtn);
      });

      expect(queuedFrames.size).toBeGreaterThan(0);

      // Unmounting before frame callback executes cancels the scheduled animation frame
      unmount();
      expect(cancelRafSpy).toHaveBeenCalled();
      expect(queuedFrames.size).toBe(0);
    } finally {
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
    }
  });

  it('reaches the top-right Easter egg via ArrowRight and ArrowUp without Rapier RigidBody re-render resets even when paused (WCAG 2.1.1)', () => {
    let currentPos = { x: 0, y: 0, z: 0 };
    mockMainBodyApi.translation.mockImplementation(() => currentPos);
    mockMainBodyApi.setTranslation.mockImplementation(
      (nextPos: { x: number; y: number; z: number }) => {
        currentPos = { ...nextPos };
      },
    );
    mockMainBodyApi.setNextKinematicTranslation.mockImplementation(
      (nextPos: { x: number; y: number; z: number }) => {
        currentPos = { ...nextPos };
      },
    );

    try {
      render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

      fireEvent.click(screen.getByRole('button', { name: 'Pause Animation' }));

      const wholeHeartBtn = screen.getByRole('button', {
        name: /Interactive 3D Heart: Abbi and Fred\. Status: Whole\./,
      });

      for (let i = 0; i < 6; i++) {
        fireEvent.keyDown(wholeHeartBtn, { key: 'ArrowRight' });
        fireEvent.keyDown(wholeHeartBtn, { key: 'ArrowUp' });
      }

      advancePhysicsFrame();

      const statusRegions = screen.getAllByRole('status');
      expect(statusRegions.some((el) => el.textContent?.includes('I love you!'))).toBe(true);
      expect(
        screen.getByRole('button', {
          name: /Secret message revealed: I love you!/,
        }),
      ).toBeInTheDocument();
    } finally {
      mockMainBodyApi.setTranslation.mockReset();
      mockMainBodyApi.setNextKinematicTranslation.mockReset();
      mockMainBodyApi.translation.mockReset();
    }
  });

  it('loads HeartScene dynamically with ssr: false, removes heart-loading-overlay after onReady, and keeps sceneReady across Reset clicks', async () => {
    const dynamicState = getMockDynamicState();
    expect(dynamicState.options?.ssr).toBe(false);
    expect(dynamicState.options?.loading?.()).toBeNull();
    const loadedModule = (await dynamicState.loader?.()) as { default?: unknown } | undefined;
    expect(loadedModule?.default).toBe(HeartScene);

    dynamicState.deferLoad = true;
    let resolvePhysics!: () => void;
    pendingPhysicsPromise = new Promise<void>((resolve) => {
      resolvePhysics = () => {
        pendingPhysicsPromise = null;
        resolve();
      };
    });

    const { rerender } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    // While HeartScene chunk is still downloading, Canvas is unmounted and Loading… overlay shows without role="status"
    expect(screen.getByTestId('heart-loading-overlay')).toHaveTextContent('Loading…');
    expect(screen.getByTestId('heart-loading-overlay')).not.toHaveAttribute('role');
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    expect(canvasRenderCount).toBe(0);
    expect(screen.queryAllByRole('status')).toHaveLength(0);

    // Once HeartScene chunk arrives, Suspense still holds heart-loading-overlay until Physics + SceneReadyNotifier complete
    dynamicState.deferLoad = false;
    await act(async () => {
      rerender(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);
    });

    expect(screen.getByTestId('canvas')).toBeInTheDocument();
    expect(screen.getByTestId('heart-loading-overlay')).toBeInTheDocument();

    await act(async () => {
      resolvePhysics();
      await Promise.resolve();
    });

    expect(screen.queryByTestId('heart-loading-overlay')).not.toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(1);

    // Clicking Reset remounts Physics without re-displaying heart-loading-overlay
    fireEvent.click(screen.getByRole('button', { name: 'Reset heart' }));
    expect(screen.queryByTestId('heart-loading-overlay')).not.toBeInTheDocument();
  });

  it('lazy-loads SceneCustomizerDrawer with ssr: false and mounts it only after clicking Customize Scene', async () => {
    const dynamicState = getMockDynamicState();
    expect(dynamicState.drawerOptions?.ssr).toBe(false);
    expect(dynamicState.drawerOptions?.loading?.()).toBeNull();
    const loadedDrawer = await dynamicState.drawerLoader?.();
    expect(loadedDrawer).toBe(SceneCustomizerDrawer);

    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    expect(dynamicState.drawerMountCount).toBe(0);
    expect(screen.queryByTestId('scene-customizer-drawer')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));

    expect(dynamicState.drawerMountCount).toBe(1);
    expect(screen.getByTestId('scene-customizer-drawer')).toBeInTheDocument();
  });

  it('keeps HeartClient.tsx and SceneCustomizerDrawer.tsx transitively free of static 3D imports and shares one hoisted @dimforge/rapier3d-compat 0.19.2 binary', () => {
    const rootDir = process.cwd();
    const heartClientPath = path.join(rootDir, 'src/app/heart/HeartClient.tsx');
    const drawerPath = path.join(rootDir, 'src/app/heart/components/SceneCustomizerDrawer.tsx');
    const heartClientSource = fs.readFileSync(heartClientPath, 'utf8');

    expect(heartClientSource).toContain("import dynamic from 'next/dynamic'");
    expect(heartClientSource).toMatch(/ssr:\s*false/);

    const extractRuntimeSpecifiers = (source: string): string[] => {
      const specifiers: string[] = [];
      const importRegex = /^\s*import\s+(?!type\b)[\s\S]*?\sfrom\s+['"]([^'"]+)['"]/gm;
      const exportRegex = /^\s*export\s+(?!type\b)[\s\S]*?\sfrom\s+['"]([^'"]+)['"]/gm;
      for (const regex of [importRegex, exportRegex]) {
        for (const match of source.matchAll(regex)) {
          specifiers.push(match[1]);
        }
      }
      return specifiers;
    };

    const resolveLocalModule = (fromFile: string, specifier: string): string | null => {
      let basePath: string;
      if (specifier.startsWith('.')) {
        basePath = path.resolve(path.dirname(fromFile), specifier);
      } else if (specifier.startsWith('@/')) {
        basePath = path.join(rootDir, 'src', specifier.slice(2));
      } else {
        return null;
      }

      const candidates = [
        basePath,
        `${basePath}.ts`,
        `${basePath}.tsx`,
        `${basePath}.js`,
        `${basePath}.jsx`,
        path.join(basePath, 'index.ts'),
        path.join(basePath, 'index.tsx'),
        path.join(basePath, 'index.js'),
        path.join(basePath, 'index.jsx'),
      ];

      for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      }
      return null;
    };

    const directHeartClientSpecifiers = extractRuntimeSpecifiers(heartClientSource);
    for (const specifier of directHeartClientSpecifiers) {
      expect(specifier).not.toContain('SceneCustomizerDrawer');
      expect(specifier).not.toContain('HeartScene');
      expect(specifier).not.toContain('useUnified3DInput');
    }

    const walkRuntimeImports = (entryFile: string): Array<{ file: string; specifier: string }> => {
      const visited = new Set<string>();
      const queue = [entryFile];
      const edges: Array<{ file: string; specifier: string }> = [];

      while (queue.length > 0) {
        const currentFile = queue.shift()!;
        if (visited.has(currentFile)) continue;
        visited.add(currentFile);

        const source = fs.readFileSync(currentFile, 'utf8');
        const specifiers = extractRuntimeSpecifiers(source);
        for (const specifier of specifiers) {
          edges.push({ file: path.relative(rootDir, currentFile), specifier });
          const resolved = resolveLocalModule(currentFile, specifier);
          if (resolved && !visited.has(resolved)) {
            queue.push(resolved);
          }
        }
      }

      return edges;
    };

    for (const entryFile of [heartClientPath, drawerPath]) {
      const edges = walkRuntimeImports(entryFile);
      for (const { specifier } of edges) {
        expect(specifier).not.toBe('three');
        expect(specifier).not.toMatch(/^@react-three\//);
        expect(specifier).not.toBe('@dimforge/rapier3d-compat');
        expect(specifier).not.toContain('Heart3D');
        expect(specifier).not.toContain('Sparkles');
        expect(specifier).not.toContain('ScreenBounds');
        expect(specifier).not.toContain('useHeartPhysics');
        expect(specifier).not.toContain('HeartScene');
        expect(specifier).not.toMatch(/(?:^|\/)registry\/assets(?:\.ts)?$/);
        expect(specifier).not.toMatch(/^\.\/assets(?:\.ts)?$/);
      }
    }

    const packageJson = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };
    expect(packageJson.dependencies['@dimforge/rapier3d-compat']).toBe('0.19.2');

    const packageLock = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'package-lock.json'), 'utf8'),
    ) as { packages: Record<string, { version?: string }> };
    expect(packageLock.packages['node_modules/@dimforge/rapier3d-compat']?.version).toBe('0.19.2');
    expect(
      packageLock.packages['node_modules/@react-three/rapier/node_modules/@dimforge/rapier3d-compat'],
    ).toBeUndefined();

    const rootRequire = createRequire(path.join(rootDir, 'package.json'));
    const rapierPkgPath = rootRequire.resolve('@react-three/rapier/package.json');
    const rapierRequire = createRequire(rapierPkgPath);
    expect(rootRequire.resolve('@dimforge/rapier3d-compat')).toBe(
      rapierRequire.resolve('@dimforge/rapier3d-compat'),
    );
  });

  it('switches to WebGLFallback with status notice on webglcontextlost, recovers on webglcontextrestored or Reset, and detaches listeners on unmount', () => {
    const { container, unmount } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const canvasEl = container.querySelector('canvas');
    expect(canvasEl).not.toBeNull();
    const removeListenerSpy = jest.spyOn(canvasEl as HTMLCanvasElement, 'removeEventListener');

    // Simulate runtime WebGL context loss
    const lostEvent = new Event('webglcontextlost', { cancelable: true });
    act(() => {
      canvasEl?.dispatchEvent(lostEvent);
    });

    expect(lostEvent.defaultPrevented).toBe(true);
    expect(screen.getByTestId('webgl-fallback-container')).toBeInTheDocument();
    expect(screen.getByTestId('webgl-fallback-heart')).toBeInTheDocument();
    expect(screen.getByTestId('heart-keyboard-hint')).toHaveTextContent(
      'Switched to 2D heart after 3D graphics reset · Use arrow keys, buttons, or drag to move, or press Reset to retry 3D',
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Switched to 2D heart after 3D graphics reset.',
    );

    // Automatic recovery when browser fires webglcontextrestored on the same canvas
    act(() => {
      canvasEl?.dispatchEvent(new Event('webglcontextrestored'));
    });

    expect(screen.queryByTestId('webgl-fallback-heart')).not.toBeInTheDocument();
    expect(screen.getByTestId('heart-keyboard-hint')).toHaveTextContent(
      'Use arrow keys, buttons, or drag to move the heart; Space, Enter, or center button to break it',
    );
    expect(screen.getByRole('status')).toHaveTextContent('Heart is whole.');

    // Lose context again and verify manual Reset remounts 3D scene and detaches old listeners
    act(() => {
      canvasEl?.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    });
    expect(screen.getByTestId('webgl-fallback-heart')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset heart' }));
    expect(removeListenerSpy).toHaveBeenCalledWith('webglcontextlost', expect.any(Function));
    expect(removeListenerSpy).toHaveBeenCalledWith('webglcontextrestored', expect.any(Function));
    expect(screen.queryByTestId('webgl-fallback-heart')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Heart is whole.');

    // Verify the newly mounted canvas also detaches listeners on unmount
    const nextCanvasEl = container.querySelector('canvas') as HTMLCanvasElement;
    const nextRemoveSpy = jest.spyOn(nextCanvasEl, 'removeEventListener');
    unmount();
    expect(nextRemoveSpy).toHaveBeenCalledWith('webglcontextlost', expect.any(Function));
    expect(nextRemoveSpy).toHaveBeenCalledWith('webglcontextrestored', expect.any(Function));
  });

  it('catches runtime 3D crashes via ErrorBoundary, renders WebGLFallback without stuck Loading overlay, and recovers on Reset', () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    physicsErrorToThrow = new Error('Rapier WASM runtime failure');

    try {
      render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

      expect(screen.getByTestId('webgl-fallback-container')).toBeInTheDocument();
      expect(screen.getByTestId('webgl-fallback-heart')).toBeInTheDocument();
      expect(screen.queryByTestId('heart-loading-overlay')).not.toBeInTheDocument();
      expect(screen.getByTestId('heart-keyboard-hint')).toHaveTextContent(
        'Switched to 2D heart after 3D graphics reset · Use arrow keys, buttons, or drag to move, or press Reset to retry 3D',
      );
      expect(screen.getByRole('status')).toHaveTextContent(
        'Switched to 2D heart after 3D graphics reset.',
      );

      // Clear fault and click Reset to retry 3D rendering
      physicsErrorToThrow = null;
      fireEvent.click(screen.getByRole('button', { name: 'Reset heart' }));

      expect(screen.queryByTestId('webgl-fallback-heart')).not.toBeInTheDocument();
      expect(screen.getByTestId('canvas')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Heart is whole.');
      expect(screen.getByTestId('heart-keyboard-hint')).toHaveTextContent(
        'Use arrow keys, buttons, or drag to move the heart; Space, Enter, or center button to break it',
      );
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('moves the 2D WebGLFallback heart by 20px and announces direction via single-pointer buttons even when paused (WCAG 2.5.7)', () => {
    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const controlsGroup = screen.getByRole('group', { name: 'Heart movement controls' });
    expect(controlsGroup).toBeInTheDocument();

    const heartEl = screen.getByTestId('webgl-fallback-heart');
    const liveRegion = screen.getByRole('status');
    const upButton = screen.getByRole('button', { name: 'Move heart up' });
    const downButton = screen.getByRole('button', { name: 'Move heart down' });
    const leftButton = screen.getByRole('button', { name: 'Move heart left' });
    const rightButton = screen.getByRole('button', { name: 'Move heart right' });

    for (const button of [upButton, downButton, leftButton, rightButton]) {
      expect(button).toHaveAttribute('type', 'button');
      expect(button).toHaveClass('h-11', 'w-11');
    }

    expect(heartEl).toHaveStyle({ transform: 'translate(0px, 0px)' });

    fireEvent.click(upButton);
    expect(heartEl).toHaveStyle({ transform: 'translate(0px, -20px)' });
    expect(liveRegion).toHaveTextContent('Moved up');

    fireEvent.click(rightButton);
    expect(heartEl).toHaveStyle({ transform: 'translate(20px, -20px)' });
    expect(liveRegion).toHaveTextContent('Moved right');

    // Pause idle animation and verify directional buttons still work
    fireEvent.click(screen.getByRole('button', { name: 'Pause Animation' }));
    expect(screen.getByRole('button', { name: 'Resume Animation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    fireEvent.click(downButton);
    expect(heartEl).toHaveStyle({ transform: 'translate(20px, 0px)' });
    expect(liveRegion).toHaveTextContent('Moved down');

    fireEvent.click(leftButton);
    expect(heartEl).toHaveStyle({ transform: 'translate(0px, 0px)' });
    expect(liveRegion).toHaveTextContent('Moved left');
  });

  it('shifts the 2D directional pad left when Customize Scene drawer opens so it is not occluded', () => {
    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const controlsGroup = screen.getByRole('group', { name: 'Heart movement controls' });
    expect(controlsGroup).toHaveClass('right-4');
    expect(controlsGroup).not.toHaveClass('sm:right-[376px]');

    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    expect(screen.getByTestId('scene-customizer-drawer')).toBeInTheDocument();
    expect(controlsGroup).toHaveClass('sm:right-[376px]');

    fireEvent.click(screen.getByRole('button', { name: 'Close customize scene drawer' }));
    expect(controlsGroup).not.toHaveClass('sm:right-[376px]');
  });

  it('resolves initial performance tier safely across desktop, mobile, coarse pointer, low memory, and low core counts', () => {
    const originalMatchMedia = window.matchMedia;
    const originalDeviceMemoryDesc = Object.getOwnPropertyDescriptor(navigator, 'deviceMemory');
    const originalHardwareDesc = Object.getOwnPropertyDescriptor(navigator, 'hardwareConcurrency');

    const setCapability = ({
      innerWidth = 1280,
      coarsePointer = false,
      deviceMemory,
      hardwareConcurrency,
    }: {
      innerWidth?: number;
      coarsePointer?: boolean;
      deviceMemory?: number;
      hardwareConcurrency?: number;
    }) => {
      global.innerWidth = innerWidth;
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: jest.fn((query: string) => ({
          matches: query === '(pointer: coarse)' ? coarsePointer : false,
          media: query,
          onchange: null,
          addListener: jest.fn(),
          removeListener: jest.fn(),
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
          dispatchEvent: jest.fn(),
        })),
      });
      Object.defineProperty(navigator, 'deviceMemory', {
        configurable: true,
        value: deviceMemory,
      });
      Object.defineProperty(navigator, 'hardwareConcurrency', {
        configurable: true,
        value: hardwareConcurrency,
      });
    };

    try {
      // Desktop capable defaults
      setCapability({ innerWidth: 1280, coarsePointer: false, deviceMemory: 8, hardwareConcurrency: 8 });
      expect(resolveInitialPerformanceTier()).toBe('high');

      // Missing optional browser APIs default safely to high
      setCapability({ innerWidth: 1024, deviceMemory: undefined, hardwareConcurrency: undefined });
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      expect(resolveInitialPerformanceTier()).toBe('high');

      // Mobile narrow viewport -> medium
      setCapability({ innerWidth: 390, coarsePointer: false, deviceMemory: 8, hardwareConcurrency: 8 });
      expect(resolveInitialPerformanceTier()).toBe('medium');

      // Coarse pointer (touch tablet) -> medium
      setCapability({ innerWidth: 1024, coarsePointer: true, deviceMemory: 8, hardwareConcurrency: 8 });
      expect(resolveInitialPerformanceTier()).toBe('medium');

      // Constrained memory (4GB) -> medium; very low memory (2GB) -> low
      setCapability({ innerWidth: 1280, coarsePointer: false, deviceMemory: 4, hardwareConcurrency: 8 });
      expect(resolveInitialPerformanceTier()).toBe('medium');
      setCapability({ innerWidth: 1280, coarsePointer: false, deviceMemory: 2, hardwareConcurrency: 8 });
      expect(resolveInitialPerformanceTier()).toBe('low');

      // Constrained CPU (3 cores) -> medium; very low CPU (2 cores) -> low
      setCapability({ innerWidth: 1280, coarsePointer: false, deviceMemory: 8, hardwareConcurrency: 3 });
      expect(resolveInitialPerformanceTier()).toBe('medium');
      setCapability({ innerWidth: 1280, coarsePointer: false, deviceMemory: 8, hardwareConcurrency: 2 });
      expect(resolveInitialPerformanceTier()).toBe('low');
    } finally {
      global.innerWidth = 1024;
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
      if (originalDeviceMemoryDesc) {
        Object.defineProperty(navigator, 'deviceMemory', originalDeviceMemoryDesc);
      } else {
        delete (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
      }
      if (originalHardwareDesc) {
        Object.defineProperty(navigator, 'hardwareConcurrency', originalHardwareDesc);
      } else {
        delete (navigator as { hardwareConcurrency?: number }).hardwareConcurrency;
      }
    }
  });

  it('shares split left/right geometries and two materials across PhysicsHeart shards and disposes replaced resources on prop updates and unmount', () => {
    const baseProps: React.ComponentProps<typeof HeartScene> = {
      scale: 0.6,
      interacted: false,
      onInteract: jest.fn(),
      performanceTier: 'high',
      onTierChange: jest.fn(),
      resetKey: 0,
      onReady: jest.fn(),
      primaryColor: '#ff0000',
      secondaryColor: '#00ff00',
      accentColor: '#0000ff',
      partner1Name: 'Abbi',
      partner2Name: 'Fred',
    };

    const { rerender, unmount } = render(<HeartScene {...baseProps} />);

    // PhysicsHeart mounts 3 Heart3D instances (whole, left, right), builds and immediately disposes
    // 1 temporary ExtrudeGeometry, and shares 2 split BufferGeometry halves + 2 unclipped materials
    expect(mockThreeTracking.extrudeGeometries).toHaveLength(1);
    expect(mockThreeTracking.bufferGeometries).toHaveLength(2);
    expect(mockThreeTracking.materials).toHaveLength(2);
    const [initialExtrude] = mockThreeTracking.extrudeGeometries;
    const [initialLeftGeom, initialRightGeom] = mockThreeTracking.bufferGeometries;
    const [initialGold, initialSilver] = mockThreeTracking.materials;
    expect(initialExtrude.dispose).toHaveBeenCalledTimes(1);
    expect(initialLeftGeom.dispose).not.toHaveBeenCalled();
    expect(initialRightGeom.dispose).not.toHaveBeenCalled();
    expect(initialGold.dispose).not.toHaveBeenCalled();
    expect(initialSilver.dispose).not.toHaveBeenCalled();
    expect(initialGold.options).not.toHaveProperty('clippingPlanes');
    expect(initialSilver.options).not.toHaveProperty('clippingPlanes');

    // Changing primaryColor replaces and disposes ONLY gold material
    rerender(<HeartScene {...baseProps} primaryColor="#aa1122" />);
    expect(mockThreeTracking.extrudeGeometries).toHaveLength(1);
    expect(mockThreeTracking.bufferGeometries).toHaveLength(2);
    expect(mockThreeTracking.materials).toHaveLength(3);
    expect(initialLeftGeom.dispose).not.toHaveBeenCalled();
    expect(initialRightGeom.dispose).not.toHaveBeenCalled();
    expect(initialGold.dispose).toHaveBeenCalledTimes(1);
    expect(initialSilver.dispose).not.toHaveBeenCalled();

    // Changing performanceTier replaces and disposes ONLY the split half geometries
    rerender(<HeartScene {...baseProps} primaryColor="#aa1122" performanceTier="medium" />);
    expect(mockThreeTracking.extrudeGeometries).toHaveLength(2);
    expect(mockThreeTracking.extrudeGeometries[1].dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.bufferGeometries).toHaveLength(4);
    expect(initialLeftGeom.dispose).toHaveBeenCalledTimes(1);
    expect(initialRightGeom.dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.extrudeGeometries[1].options).toMatchObject({
      bevelSegments: 2,
      curveSegments: 8,
    });

    // Unmounting disposes both active split geometries and both active materials once each
    unmount();
    expect(mockThreeTracking.bufferGeometries[2].dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.bufferGeometries[3].dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.materials[1].dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.materials[2].dispose).toHaveBeenCalledTimes(1);
  });

  it('allocates and disposes owned GPU resources when Heart3D is rendered standalone without sharedResources', () => {
    const { rerender, unmount } = render(
      <Heart3D
        scale={1}
        primaryColor="#B91C1C"
        secondaryColor="#D4AF37"
        partner1Name="Alex"
        partner2Name="Jordan"
      />,
    );

    expect(mockThreeTracking.extrudeGeometries).toHaveLength(1);
    expect(mockThreeTracking.extrudeGeometries[0].dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.bufferGeometries).toHaveLength(2);
    expect(mockThreeTracking.materials).toHaveLength(2);

    rerender(
      <Heart3D
        scale={1}
        primaryColor="#B91C1C"
        secondaryColor="#2563EB"
        partner1Name="Alex"
        partner2Name="Jordan"
      />,
    );

    expect(mockThreeTracking.materials).toHaveLength(3);
    expect(mockThreeTracking.materials[1].dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.materials[0].dispose).not.toHaveBeenCalled();

    unmount();
    expect(mockThreeTracking.bufferGeometries[0].dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.bufferGeometries[1].dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.materials[0].dispose).toHaveBeenCalledTimes(1);
    expect(mockThreeTracking.materials[2].dispose).toHaveBeenCalledTimes(1);
  });

  it('keeps extruded-heart Text labels outside the rotated mesh group in whole and shard modes', () => {
    const expectedRotation = [0, Math.PI, Math.PI].join(',');

    const assertLabelIsolation = (
      container: HTMLElement,
      expectedLabels: string[],
      expectedMeshCount: number,
    ) => {
      const groups = container.querySelectorAll('group');
      expect(groups).toHaveLength(2);
      const [outerGroup, rotatedMeshGroup] = Array.from(groups);

      expect(outerGroup).not.toHaveAttribute('rotation');
      expect(rotatedMeshGroup).toHaveAttribute('rotation', expectedRotation);
      expect(outerGroup.contains(rotatedMeshGroup)).toBe(true);
      expect(rotatedMeshGroup.querySelectorAll('mesh')).toHaveLength(expectedMeshCount);

      const textNodes = Array.from(outerGroup.querySelectorAll('[data-testid="webgl-text"]'));
      expect(textNodes.map((node) => node.textContent)).toEqual(expectedLabels);
      for (const textNode of textNodes) {
        expect(textNode.parentElement).toBe(outerGroup);
        expect(rotatedMeshGroup.contains(textNode)).toBe(false);
      }
    };

    const { container, rerender } = render(
      <Heart3D
        scale={1}
        primaryColor="#B91C1C"
        secondaryColor="#D4AF37"
        partner1Name="Alex"
        partner2Name="Jordan"
        assetPreset="extruded-heart"
      />,
    );
    assertLabelIsolation(container, ['Alex', 'Jordan'], 2);

    rerender(
      <Heart3D
        scale={1}
        primaryColor="#B91C1C"
        secondaryColor="#D4AF37"
        partner1Name="Alex"
        partner2Name="Jordan"
        assetPreset="extruded-heart"
        shardSide="left"
      />,
    );
    assertLabelIsolation(container, ['Alex'], 1);

    rerender(
      <Heart3D
        scale={1}
        primaryColor="#B91C1C"
        secondaryColor="#D4AF37"
        partner1Name="Alex"
        partner2Name="Jordan"
        assetPreset="extruded-heart"
        shardSide="right"
      />,
    );
    assertLabelIsolation(container, ['Jordan'], 1);
  });

  it('derives headings, Reset label, keyboard hints, and non-breakable ARIA instructions for floral-crest preset', () => {
    render(
      <ThemeProvider config={{ themePreset: 'romantic' }}>
        <HeartClient partner1Name="Abbi" partner2Name="Fred" />
      </ThemeProvider>,
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Interactive 3D Floral Crest — Abbi & Fred' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reset floral crest' })).toBeInTheDocument();

    const wholeBtn = screen.getByRole('button', {
      name: 'Interactive 3D Floral Crest: Abbi and Fred. Status: Whole.',
    });
    expect(wholeBtn).toHaveAttribute('data-focus-target', 'whole-asset');

    const describedById = wholeBtn.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    const instructionsEl = document.getElementById(describedById!);
    expect(instructionsEl).toHaveTextContent('Use arrow keys to move the floral crest.');
    expect(instructionsEl?.textContent).not.toMatch(/Space or Enter to break/i);

    expect(screen.getByRole('status')).toHaveTextContent('Floral Crest is whole.');
    expect(screen.getByTestId('heart-keyboard-hint')).toHaveTextContent(
      'Use arrow keys, buttons, or drag to move the floral crest',
    );

    // Pressing Enter or clicking a non-breakable asset must not break it
    fireEvent.keyDown(wholeBtn, { key: 'Enter' });
    expect(screen.getByRole('status')).toHaveTextContent('Floral Crest is whole.');
    expect(screen.queryByRole('button', { name: /Broken floral crest/i })).not.toBeInTheDocument();
  });

  it('derives 2D WebGL fallback ARIA labels and movement controls from the active non-heart preset', () => {
    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    try {
      render(
        <ThemeProvider config={{ themePreset: 'romantic' }}>
          <HeartClient partner1Name="Abbi" partner2Name="Fred" />
        </ThemeProvider>,
      );

      expect(
        screen.getByRole('button', {
          name: 'Interactive 2D Floral Crest: Abbi and Fred. Use arrow keys to move, or drag with mouse/touch.',
        }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('group', { name: 'Floral Crest movement controls' }),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Move floral crest up' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Move floral crest down' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Move floral crest left' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Move floral crest right' })).toBeInTheDocument();
      expect(screen.getByTestId('heart-keyboard-hint')).toHaveTextContent(
        'Use arrow keys, buttons, or drag to move the floral crest',
      );
    } finally {
      delete (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport;
    }
  });

  it('halts 2D WebGLFallback sparkle and artwork CSS animations when still-monument is active', () => {
    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    try {
      // Case 1: Default extruded-heart (SculptedHeartSvg) with still-monument
      const { unmount } = render(
        <ThemeProvider
          config={{
            themePreset: 'classic',
            scene3dConfig: {
              schemaVersion: 1,
              asset: 'extruded-heart',
              animation: 'still-monument',
            },
          }}
        >
          <HeartClient partner1Name="Abbi" partner2Name="Fred" />
        </ThemeProvider>,
      );

      const heartSvg = screen.getByTestId('webgl-fallback-heart').querySelector('svg');
      expect(heartSvg).toHaveClass('animate-none');
      expect(heartSvg).not.toHaveClass('animate-pulse');

      const sparkles = screen.getAllByTestId('heart-ambient-sparkle');
      expect(sparkles.length).toBeGreaterThan(0);
      for (const sparkle of sparkles) {
        expect(sparkle).toHaveClass('animate-none');
      }
      unmount();

      // Case 2: Non-heart asset (AssetFallbackSvg) with still-monument
      const { unmount: unmountFloral } = render(
        <ThemeProvider
          config={{
            themePreset: 'romantic',
            scene3dConfig: {
              schemaVersion: 1,
              asset: 'floral-crest',
              animation: 'still-monument',
            },
          }}
        >
          <HeartClient partner1Name="Abbi" partner2Name="Fred" />
        </ThemeProvider>,
      );

      const floralSvg = screen.getByTestId('webgl-fallback-heart').querySelector('svg');
      expect(floralSvg).toHaveAttribute('data-asset-preset', 'floral-crest');
      expect(floralSvg).toHaveClass('animate-none');
      expect(floralSvg).not.toHaveClass('animate-pulse');

      for (const sparkle of screen.getAllByTestId('heart-ambient-sparkle')) {
        expect(sparkle).toHaveClass('animate-none');
      }
      unmountFloral();

      // Case 3: Animated preset keeps pulse/float classes active when not paused
      render(
        <ThemeProvider
          config={{
            themePreset: 'classic',
            scene3dConfig: {
              schemaVersion: 1,
              asset: 'floral-crest',
              animation: 'classic-spin',
            },
          }}
        >
          <HeartClient partner1Name="Abbi" partner2Name="Fred" />
        </ThemeProvider>,
      );

      const animatedSvg = screen.getByTestId('webgl-fallback-heart').querySelector('svg');
      expect(animatedSvg).toHaveClass('animate-pulse');
      expect(animatedSvg).not.toHaveClass('animate-none');
    } finally {
      delete (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport;
    }
  });

  it('locks the toolbar control under prefers-reduced-motion: reduce, keeps 3D/2D paused, and shows a visible Motion tab notice (WCAG 4.1.2 & 4.1.3)', () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: jest.fn((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    });

    try {
      const { unmount } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

      const reducedBtn = screen.getByRole('button', { name: /Reduced Motion Active/ });
      expect(reducedBtn).toHaveAttribute('aria-pressed', 'true');
      expect(reducedBtn).toHaveAttribute('aria-disabled', 'true');
      expect(reducedBtn).not.toBeDisabled();
      expect(reducedBtn).toHaveTextContent(
        'Motion is paused because reduced motion is active in your browser settings.',
      );

      // No initial announcement on page load
      const statusRegion = screen.getByTestId('heart-animation-status');
      expect(statusRegion).toHaveTextContent('');
      expect(statusRegion).not.toHaveAttribute('role');

      // Clicking or pressing Enter/Space must not toggle or announce resumed motion
      fireEvent.click(reducedBtn);
      fireEvent.keyDown(reducedBtn, { key: 'Enter' });
      fireEvent.keyDown(reducedBtn, { key: ' ' });
      expect(statusRegion).toHaveTextContent('');
      expect(statusRegion).not.toHaveTextContent('Animation resumed.');
      expect(reducedBtn).toHaveAttribute('aria-pressed', 'true');

      // 3D physics and Sparkles stay paused
      advancePhysicsFrame();
      expect(mockSparklesPoints.rotation.y).toBe(0);
      expect(mockMainBodyApi.setRotation).not.toHaveBeenCalled();

      // Opening the Motion tab displays the visible role="status" notice
      fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
      fireEvent.click(screen.getByRole('tab', { name: 'Motion' }));
      const drawerNotice = screen.getByTestId('scene-customizer-reduced-motion-notice');
      expect(drawerNotice).toHaveAttribute('role', 'status');
      expect(drawerNotice).not.toHaveClass('sr-only');
      expect(drawerNotice).toHaveTextContent(
        'Reduced motion is active in your browser. Scene motion stays paused to respect your preference.',
      );

      unmount();

      // 2D fallback also receives effectivePaused = true under reduced motion
      (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
      render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

      const fallbackSvg = screen.getByTestId('webgl-fallback-heart').querySelector('svg');
      expect(fallbackSvg).toHaveClass('animate-none');
      expect(fallbackSvg).not.toHaveClass('animate-pulse');
      for (const sparkle of screen.getAllByTestId('heart-ambient-sparkle')) {
        expect(sparkle).toHaveClass('animate-none');
      }
    } finally {
      delete (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport;
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('announces live prefers-reduced-motion media-query changes without announcing initial page load', () => {
    const originalMatchMedia = window.matchMedia;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    let reducedMatches = false;

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: jest.fn((query: string) => ({
        get matches() {
          return query === '(prefers-reduced-motion: reduce)' ? reducedMatches : false;
        },
        media: query,
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn((event: string, handler: (e: MediaQueryListEvent) => void) => {
          if (query === '(prefers-reduced-motion: reduce)' && event === 'change') {
            listeners.add(handler);
          }
        }),
        removeEventListener: jest.fn((event: string, handler: (e: MediaQueryListEvent) => void) => {
          if (query === '(prefers-reduced-motion: reduce)' && event === 'change') {
            listeners.delete(handler);
          }
        }),
        dispatchEvent: jest.fn(),
      })),
    });

    try {
      render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

      const statusRegion = screen.getByTestId('heart-animation-status');
      expect(statusRegion).toHaveTextContent('');
      expect(screen.getByRole('button', { name: 'Pause Animation' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );

      // Simulate OS enabling reduced motion live
      act(() => {
        reducedMatches = true;
        listeners.forEach((handler) => handler({ matches: true } as MediaQueryListEvent));
      });

      const lockedBtn = screen.getByRole('button', { name: /Reduced Motion Active/ });
      expect(lockedBtn).toHaveAttribute('aria-pressed', 'true');
      expect(lockedBtn).toHaveAttribute('aria-disabled', 'true');
      expect(statusRegion).toHaveAttribute('role', 'status');
      expect(statusRegion).toHaveTextContent('Reduced motion enabled. Animation paused.');

      // Simulate OS disabling reduced motion live
      act(() => {
        reducedMatches = false;
        listeners.forEach((handler) => handler({ matches: false } as MediaQueryListEvent));
      });

      const activeBtn = screen.getByRole('button', { name: 'Pause Animation' });
      expect(activeBtn).toHaveAttribute('aria-pressed', 'false');
      expect(activeBtn).not.toHaveAttribute('aria-disabled');
      expect(statusRegion).toHaveTextContent('Reduced motion disabled. Animation resumed.');
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('locks the toolbar toggle for Still Monument and restores accurate pause state when switching back to Classic Spin', () => {
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const statusRegion = screen.getByTestId('heart-animation-status');
    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Motion' }));

    // Select Still Monument -> toolbar locks to Still Preset Active
    fireEvent.click(screen.getByRole('button', { name: 'Still Monument' }));
    const stillBtn = screen.getByRole('button', { name: /Still Preset Active/ });
    expect(stillBtn).toHaveAttribute('aria-pressed', 'true');
    expect(stillBtn).toHaveAttribute('aria-disabled', 'true');
    expect(stillBtn).toHaveTextContent(
      'Motion is paused while the Still Monument preset is selected.',
    );
    expect(statusRegion).toHaveAttribute('role', 'status');
    expect(statusRegion).toHaveTextContent('Still Monument selected. Animation stays paused.');

    // Clicking locked button must not announce Animation resumed.
    fireEvent.click(stillBtn);
    expect(statusRegion).toHaveTextContent('Still Monument selected. Animation stays paused.');

    // 3D motion stays paused for Still Monument
    mockMainBodyApi.setRotation.mockClear();
    const pausedSparklesY = mockSparklesPoints.rotation.y;
    advancePhysicsFrame();
    expect(mockSparklesPoints.rotation.y).toBe(pausedSparklesY);
    expect(mockMainBodyApi.setRotation).not.toHaveBeenCalled();

    // Switch back to Classic Spin -> re-enables toggle and resumes unpaused motion
    fireEvent.click(screen.getByRole('button', { name: 'Classic Spin' }));
    const pauseBtn = screen.getByRole('button', { name: 'Pause Animation' });
    expect(pauseBtn).toHaveAttribute('aria-pressed', 'false');
    expect(pauseBtn).not.toHaveAttribute('aria-disabled');
    expect(statusRegion).toHaveTextContent('Classic Spin selected. Animation resumed.');

    advancePhysicsFrame();
    expect(mockSparklesPoints.rotation.y).toBeGreaterThan(pausedSparklesY);
    expect(mockMainBodyApi.setRotation).toHaveBeenCalled();

    // Manually pause, switch to Still Monument, then back to Classic Spin -> remains paused
    fireEvent.click(pauseBtn);
    expect(screen.getByRole('button', { name: 'Resume Animation' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(statusRegion).toHaveTextContent('Animation paused.');

    fireEvent.click(screen.getByRole('button', { name: 'Still Monument' }));
    expect(screen.getByRole('button', { name: /Still Preset Active/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Classic Spin' }));
    const resumeBtn = screen.getByRole('button', { name: 'Resume Animation' });
    expect(resumeBtn).toHaveAttribute('aria-pressed', 'true');
    expect(resumeBtn).not.toHaveAttribute('aria-disabled');
    expect(statusRegion).toHaveTextContent('Classic Spin selected. Animation remains paused.');
  });

  it('hydrates SSR markup cleanly under prefers-reduced-motion: reduce without mismatch or initial announcement', () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: jest.fn((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addListener: jest.fn(),
        removeListener: jest.fn(),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
        dispatchEvent: jest.fn(),
      })),
    });

    const ssrHtml = renderToString(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);
    expect(ssrHtml).toContain('Pause Animation');

    const container = document.createElement('div');
    container.innerHTML = ssrHtml;
    document.body.appendChild(container);

    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { unmount } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />, {
        container,
        hydrate: true,
      });

      const hydrationErrors = consoleErrorSpy.mock.calls
        .map((args) => args.map(String).join(' '))
        .filter((msg) => /hydrat|did not match|mismatch|#418|#425/i.test(msg));
      expect(hydrationErrors).toEqual([]);

      const reducedBtn = screen.getByRole('button', { name: /Reduced Motion Active/ });
      expect(reducedBtn).toHaveAttribute('aria-pressed', 'true');
      expect(reducedBtn).toHaveAttribute('aria-disabled', 'true');

      const statusRegion = screen.getByTestId('heart-animation-status');
      expect(statusRegion).toHaveTextContent('');
      expect(statusRegion).not.toHaveAttribute('role');

      unmount();
    } finally {
      consoleErrorSpy.mockRestore();
      container.remove();
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it('moves the 3D centerpiece in all four directions via single-pointer control pad even when paused and reaches the Easter egg zone (WCAG 2.5.7 & 2.5.8)', () => {
    let trackedPos = { x: 0, y: 0, z: 0 };
    mockMainBodyApi.setTranslation.mockImplementation((next: { x: number; y: number; z: number }) => {
      trackedPos = { ...next };
    });
    mockMainBodyApi.setNextKinematicTranslation.mockImplementation(
      (next: { x: number; y: number; z: number }) => {
        trackedPos = { ...next };
      },
    );
    mockMainBodyApi.translation.mockImplementation(() => trackedPos);

    try {
      render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

      const controlsGroup = screen.getByRole('group', { name: 'Heart movement controls' });
      expect(controlsGroup).toBeInTheDocument();

      const upBtn = screen.getByRole('button', { name: 'Move heart up' });
      const downBtn = screen.getByRole('button', { name: 'Move heart down' });
      const leftBtn = screen.getByRole('button', { name: 'Move heart left' });
      const rightBtn = screen.getByRole('button', { name: 'Move heart right' });
      const breakBtn = screen.getByRole('button', { name: 'Break heart' });

      for (const button of [upBtn, downBtn, leftBtn, rightBtn, breakBtn]) {
        expect(button).toHaveAttribute('type', 'button');
        expect(button).toHaveClass('h-11', 'w-11', 'touch-manipulation');
      }

      // Control status region emits no noise on initial load
      const controlStatus = screen.getByTestId('heart-control-status');
      expect(controlStatus).toHaveTextContent('');
      expect(controlStatus).not.toHaveAttribute('role');

      // Pause animation and verify all four directional buttons still step kinematically
      fireEvent.click(screen.getByRole('button', { name: 'Pause Animation' }));

      fireEvent.click(upBtn);
      expect(trackedPos.y).toBeGreaterThan(0);
      expect(controlStatus).toHaveAttribute('role', 'status');
      expect(controlStatus).toHaveTextContent('Moved up');

      fireEvent.click(downBtn);
      expect(trackedPos.y).toBeCloseTo(0);
      expect(controlStatus).toHaveTextContent('Moved down');

      fireEvent.click(leftBtn);
      expect(trackedPos.x).toBeLessThan(0);
      expect(controlStatus).toHaveTextContent('Moved left');

      fireEvent.click(rightBtn);
      expect(trackedPos.x).toBeCloseTo(0);
      expect(controlStatus).toHaveTextContent('Moved right');

      // Repeated single-pointer clicks reach the top-right zone and reveal "I love you!"
      for (let i = 0; i < 6; i++) {
        fireEvent.click(rightBtn);
        fireEvent.click(upBtn);
      }

      advancePhysicsFrame();

      expect(
        screen.getByRole('button', {
          name: /Secret message revealed: I love you!/,
        }),
      ).toBeInTheDocument();
      const statusRegions = screen.getAllByRole('status');
      expect(statusRegions.some((el) => el.textContent?.includes('I love you!'))).toBe(true);
    } finally {
      mockMainBodyApi.setTranslation.mockReset();
      mockMainBodyApi.setNextKinematicTranslation.mockReset();
      mockMainBodyApi.translation.mockReset();
    }
  });

  it('breaks and reconstructs a breakable 3D asset via the center control pad button and hides it for non-breakable assets or 2D fallback', () => {
    const { unmount } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const breakBtn = screen.getByRole('button', { name: 'Break heart' });
    fireEvent.click(breakBtn);

    expect(screen.getByRole('button', { name: 'Reconstruct heart' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Break heart' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Heart is broken.');

    fireEvent.click(screen.getByRole('button', { name: 'Reconstruct heart' }));

    expect(screen.getByRole('button', { name: 'Break heart' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reconstruct heart' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Heart is whole.');

    unmount();

    // Non-breakable 3D preset (floral-crest) hides the center break button
    const { unmount: unmountCrest } = render(
      <ThemeProvider config={{ themePreset: 'romantic' }}>
        <HeartClient partner1Name="Abbi" partner2Name="Fred" />
      </ThemeProvider>,
    );
    expect(screen.getByRole('group', { name: 'Floral Crest movement controls' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Break floral crest|Reconstruct floral crest/i }),
    ).not.toBeInTheDocument();
    unmountCrest();

    // 2D fallback hides the center break button even for a breakable asset
    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);
    expect(screen.getByRole('group', { name: 'Heart movement controls' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Break heart|Reconstruct heart/i })).not.toBeInTheDocument();
  });

  it('shifts SceneControlPad left when Customize Scene drawer opens in WebGL2 mode and passes jest-axe checks in both WebGL2 and 2D fallback modes', async () => {
    const { container, unmount } = render(<HeartClient partner1Name="Abbi" partner2Name="Fred" />);

    const controlsGroup = screen.getByRole('group', { name: 'Heart movement controls' });
    expect(controlsGroup).toHaveClass('right-4');
    expect(controlsGroup).not.toHaveClass('sm:right-[376px]');

    fireEvent.click(screen.getByRole('button', { name: 'Customize Scene' }));
    expect(screen.getByTestId('scene-customizer-drawer')).toBeInTheDocument();
    expect(controlsGroup).toHaveClass('sm:right-[376px]');

    fireEvent.click(screen.getByRole('button', { name: 'Close customize scene drawer' }));
    expect(controlsGroup).not.toHaveClass('sm:right-[376px]');

    const webglAxeResults = await axe(container);
    expect(webglAxeResults).toHaveNoViolations();

    unmount();

    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    const { container: fallbackContainer } = render(
      <HeartClient partner1Name="Abbi" partner2Name="Fred" />,
    );
    const fallbackAxeResults = await axe(fallbackContainer);
    expect(fallbackAxeResults).toHaveNoViolations();
  });

  it('updates couple names across demo archetypes in both 3D HeartScene and 2D WebGLFallback while respecting configOverrides', () => {
    const buildDemoValue = (
      archetype: ArchetypeId,
      configOverrides: Partial<PublicAppConfig> = {},
    ): DemoContextValue => {
      const store = createDemoStore({ storage: null, initialArchetype: archetype });
      if (Object.keys(configOverrides).length > 0) {
        store.updateConfigOverrides(configOverrides);
      }
      const snapshot = store.getSnapshot();
      return {
        isDemoMode: true,
        persona: snapshot.persona,
        archetype: snapshot.activeArchetype,
        themePreset: snapshot.themePreset,
        isToolbarCollapsed: snapshot.isToolbarCollapsed,
        setupAuthenticated: snapshot.setupAuthenticated,
        configOverrides: snapshot.configOverrides,
        activeModules: snapshot.activeModules,
        activeDataset: projectActiveDataset(snapshot),
        shippingAddress: {} as DemoContextValue['shippingAddress'],
        resetCounter: snapshot.resetCounter,
        setPersona: jest.fn(),
        setArchetype: jest.fn(),
        setThemePreset: jest.fn(),
        setToolbarCollapsed: jest.fn(),
        setSetupAuthenticated: jest.fn(),
        updateConfigOverrides: jest.fn(),
        applySampleSelection: jest.fn(),
        validateInviteCode: jest.fn(),
        resetDemo: jest.fn(),
      };
    };

    // 1. 3D WebGL mode
    const { rerender, unmount } = render(
      <DemoContext.Provider value={buildDemoValue('classic')}>
        <HeartClient partner1Name="Alex Morgan" partner2Name="Taylor Jordan" />
      </DemoContext.Provider>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Alex Morgan & Taylor Jordan',
    );

    rerender(
      <DemoContext.Provider value={buildDemoValue('destination')}>
        <HeartClient partner1Name="Alex Morgan" partner2Name="Taylor Jordan" />
      </DemoContext.Provider>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Elena Morales & Julian Brooks',
    );

    rerender(
      <DemoContext.Provider value={buildDemoValue('romantic')}>
        <HeartClient partner1Name="Alex Morgan" partner2Name="Taylor Jordan" />
      </DemoContext.Provider>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Clara Bennett & Oliver Wright',
    );

    rerender(
      <DemoContext.Provider
        value={buildDemoValue('romantic', { partner1Name: 'Custom Bride' })}
      >
        <HeartClient partner1Name="Alex Morgan" partner2Name="Taylor Jordan" />
      </DemoContext.Provider>,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Custom Bride & Oliver Wright',
    );
    unmount();

    // 2. 2D WebGLFallback mode
    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
    const { rerender: rerenderFallback } = render(
      <DemoContext.Provider value={buildDemoValue('destination')}>
        <HeartClient partner1Name="Alex Morgan" partner2Name="Taylor Jordan" />
      </DemoContext.Provider>,
    );
    expect(screen.getByTestId('webgl-fallback-heart')).toHaveTextContent('Elena Morales');
    expect(screen.getByTestId('webgl-fallback-heart')).toHaveTextContent('Julian Brooks');

    rerenderFallback(
      <DemoContext.Provider value={buildDemoValue('romantic')}>
        <HeartClient partner1Name="Alex Morgan" partner2Name="Taylor Jordan" />
      </DemoContext.Provider>,
    );
    expect(screen.getByTestId('webgl-fallback-heart')).toHaveTextContent('Clara Bennett');
    expect(screen.getByTestId('webgl-fallback-heart')).toHaveTextContent('Oliver Wright');
  });
});
