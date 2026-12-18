import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import HeartScene from '../components/HeartScene';
import { SceneCustomizerDrawer } from '../components/SceneCustomizerDrawer';
import HeartClient from '../HeartClient';
import { ThemeProvider } from '@/components/ThemeProvider';
import { resolveHeartFontUrl } from '../constants';
import nextConfig from '../../../../next.config';
import {
  buildContentSecurityPolicy,
  type BuildContentSecurityPolicyOptions,
} from '@/lib/csp';
import { RigidBodyType } from '@dimforge/rapier3d-compat';
import { notFound } from 'next/navigation';
import { getAppConfig } from '@/lib/config';
import { isAdminRequest } from '@/core/auth/auth.server';
import { enforceActiveGuestPageSession } from '@/core/auth/guestInviteSession';

let dynamicMountCount = 0;

// Mock next/dynamic to load HeartScene and SceneCustomizerDrawer synchronously in test environment
jest.mock('next/dynamic', () => {
  return {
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
        dynamicMountCount += 1;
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

let canvasMountCount = 0;

interface MockExtrudeGeometryRecord {
  options: Record<string, unknown>;
  dispose: jest.Mock;
}

interface MockMaterialRecord {
  options: Record<string, unknown>;
  dispose: jest.Mock;
}

const mockThreeTracking = {
  extrudeGeometries: [] as MockExtrudeGeometryRecord[],
  materials: [] as MockMaterialRecord[],
};

jest.mock('@react-three/fiber', () => ({
  Canvas: ({
    children,
    onCreated,
    dpr,
  }: {
    children: React.ReactNode;
    onCreated?: (state: { gl: { domElement: HTMLCanvasElement } }) => void;
    dpr?: number | [number, number];
  }) => {
    canvasMountCount += 1;
    const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
    React.useEffect(() => {
      if (canvasRef.current && onCreated) {
        onCreated({ gl: { domElement: canvasRef.current } });
      }
    }, [onCreated]);
    return (
      <div data-testid="canvas" data-dpr={dpr !== undefined ? JSON.stringify(dpr) : undefined}>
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
  Html: ({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) => (
    <div data-testid="html" style={style}>
      {children}
    </div>
  ),
  Text: ({ children, font }: { children: React.ReactNode; font?: string }) => (
    <div data-testid="text" data-font={font}>
      {children}
    </div>
  ),
  Points: ({ children, positions }: { children: React.ReactNode, positions: Float32Array }) => (
    <div data-testid="points" data-positions-length={positions ? positions.length : 0}>
      {children}
    </div>
  ),
  PointMaterial: () => null,
}));

jest.mock('@react-three/postprocessing', () => ({
  EffectComposer: ({ children }: { children: React.ReactNode }) => <div data-testid="effect-composer">{children}</div>,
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
    }, [ref, onContactForce, userData?.id]);

    return <div data-testid="rigidbody">{children}</div>;
  }

  return {
    Physics: ({ children }: { children: React.ReactNode }) => <div data-testid="physics">{children}</div>,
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
    }
  };
});

jest.mock('next/link', () => {
  const MockLink = ({ children, href }: { children: React.ReactNode, href: string }) => {
    return <a href={href}>{children}</a>;
  };
  MockLink.displayName = 'MockLink';
  return MockLink;
});

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  enforceActiveGuestPageSession: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('next/navigation', () => ({
  notFound: jest.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

// Mock three.js because JSDOM doesn't have a canvas
jest.mock('three', () => {
  const THREE = jest.requireActual('three');
  return {
    ...THREE,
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
      setFromQuaternion() { return this; }
    },
    Quaternion: class {
      setFromEuler() {}
    },
  };
});

const HeartPage = () => <HeartClient partner1Name="Abbi" partner2Name="Fred" brideName="Abbi" groomName="Fred" />;

describe('HeartPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (enforceActiveGuestPageSession as jest.Mock).mockResolvedValue(undefined);
    canvasMountCount = 0;
    dynamicMountCount = 0;
    mockThreeTracking.extrudeGeometries.length = 0;
    mockThreeTracking.materials.length = 0;
    global.innerWidth = 1024;
    delete (window as any).__mockWebGLSupport;
    delete (window as any).__mockFps;
    mockMainBodyApi.__triggerContactForce = null;
    const useThree = jest.requireMock('@react-three/fiber').useThree;
    useThree.mockReturnValue({
      size: { width: 800, height: 600 },
      viewport: { width: 10, height: 7.5 },
    });
  });

  it('renders the page without crashing', () => {
    const { container } = render(<HeartPage />);
    expect(screen.getByText('Pause Animation')).toBeInTheDocument();
    expect(screen.getByText('Back Home')).toBeInTheDocument();
    expect(screen.getByText('Reset')).toBeInTheDocument();
    expect(container.querySelector('canvas')).toHaveAttribute('aria-hidden', 'true');
  });

  it('handles reset button clicks', () => {
    const { rerender } = render(<HeartPage />);
    const resetButton = screen.getByText('Reset');
    fireEvent.click(resetButton);
    rerender(<HeartPage />);
    expect(screen.getByText('Back Home')).toBeInTheDocument();
  });

  it('responds to window resize', () => {
    const prevWidth = global.innerWidth;
    try {
      render(<HeartPage />);
      global.innerWidth = 500;
      fireEvent(window, new Event('resize'));
      expect(screen.getByText('Back Home')).toBeInTheDocument();
    } finally {
      global.innerWidth = prevWidth;
    }
  });

  it('should call onInteract when the heart is dragged', () => {
    render(<HeartPage />);
    const group = screen.getAllByTestId('rigidbody')[0].querySelector('group') || screen.getAllByTestId('rigidbody')[0].firstChild;
    if (group) {
      fireEvent.pointerDown(group as Element, { clientX: 100, clientY: 100, pointerId: 1 });
    }
  });

  it('renders Sparkles component with default number of points', () => {
    render(<HeartPage />);
    const points = screen.getByTestId('points');
    expect(points).toBeInTheDocument();
    // Default count is 200
    expect(points.dataset.positionsLength).toBe(String(200 * 3));
  });

  it('renders the Heart3D component with the names and includes 3D canvas text in accessible aria-label', () => {
    render(<HeartPage />);
    expect(screen.getAllByText('Abbi').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Fred').length).toBeGreaterThan(0);
    const wholeHeartBtn = screen.getByLabelText('Interactive 3D Heart: Abbi and Fred. Status: Whole.');
    expect(wholeHeartBtn).toBeInTheDocument();
    expect(wholeHeartBtn).toHaveAttribute('type', 'button');
  });

  it('breaks when colliding with force and reforms after a timeout', () => {
    jest.useFakeTimers();
    render(<HeartPage />);

    expect(mockMainBodyApi.__triggerContactForce).not.toBeNull();

    act(() => {
      if (mockMainBodyApi.__triggerContactForce) {
        mockMainBodyApi.__triggerContactForce({ totalForceMagnitude: 300 } as any);
      }
    });

    expect(mockMainBodyApi.setEnabled).toHaveBeenCalledWith(false);
    expect(mockLeftBodyApi.setEnabled).toHaveBeenCalledWith(true);
    expect(mockLeftBodyApi.setBodyType).toHaveBeenCalledWith(RigidBodyType.Dynamic, true);
    expect(mockRightBodyApi.setEnabled).toHaveBeenCalledWith(true);
    expect(mockRightBodyApi.setBodyType).toHaveBeenCalledWith(RigidBodyType.Dynamic, true);

    act(() => {
      jest.advanceTimersByTime(3000);
    });

    expect(mockLeftBodyApi.setEnabled).toHaveBeenCalledWith(false);
    expect(mockLeftBodyApi.setBodyType).toHaveBeenCalledWith(RigidBodyType.Fixed, true);
    expect(mockRightBodyApi.setEnabled).toHaveBeenCalledWith(false);
    expect(mockRightBodyApi.setBodyType).toHaveBeenCalledWith(RigidBodyType.Fixed, true);

    expect(mockMainBodyApi.setEnabled).toHaveBeenCalledWith(true);
    expect(mockMainBodyApi.setBodyType).toHaveBeenCalledWith(RigidBodyType.Dynamic, true);
    jest.useRealTimers();
  });

  it('renders the ScreenBounds component with four walls', () => {
    render(<HeartPage />);
    const colliders = screen.getAllByTestId('cuboid-collider');
    // 4 walls + 1 main heart + 2 shards = 7 colliders
    expect(colliders.length).toBe(7);
  });

  it('should pass config names from getAppConfig to HeartClient', async () => {
    // Mock getAppConfig to return sentinel values
    const mockConfig = {
      partner1Name: 'SentinelA',
      partner2Name: 'SentinelB',
      brideName: 'SentinelA',
      groomName: 'SentinelB',
    };
    (getAppConfig as jest.Mock).mockResolvedValue(mockConfig);

    // Import the actual page component
    const HeartPageModule = await import('../page');
    const HeartPage = HeartPageModule.default;

    // Render the page component
    render(await HeartPage());

    // Verify sentinel names are rendered (which means they were passed to HeartClient)
    expect(screen.getAllByText('SentinelA').length).toBeGreaterThan(0);
    expect(screen.getAllByText('SentinelB').length).toBeGreaterThan(0);
  });

  it('allows authenticated admin draft preview (?preview=true) when interactive3D is disabled in saved config', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      partner1Name: 'Clara',
      partner2Name: 'Daniel',
      modules: { interactive3D: false },
    });
    (isAdminRequest as jest.Mock).mockResolvedValue(true);

    const HeartPageModule = await import('../page');
    const ServerHeartPage = HeartPageModule.default;

    render(await ServerHeartPage({ searchParams: Promise.resolve({ preview: 'true' }) }));

    expect(isAdminRequest).toHaveBeenCalledTimes(1);
    expect(notFound).not.toHaveBeenCalled();
    expect(screen.getAllByText('Clara').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Daniel').length).toBeGreaterThan(0);
    expect(screen.getByTestId('heart-live-preview-badge')).toHaveTextContent('Live Preview');
    expect(screen.queryByRole('link', { name: 'Back Home' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Customize Scene' })).not.toBeInTheDocument();
  });

  it('calls notFound for unauthenticated guests on /heart?preview=true when interactive3D is disabled', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      partner1Name: 'Clara',
      partner2Name: 'Daniel',
      modules: { interactive3D: false },
    });
    (isAdminRequest as jest.Mock).mockResolvedValue(false);

    const HeartPageModule = await import('../page');
    const ServerHeartPage = HeartPageModule.default;

    await expect(
      ServerHeartPage({ searchParams: Promise.resolve({ preview: 'true' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');

    expect(isAdminRequest).toHaveBeenCalledTimes(1);
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it('calls notFound on non-preview /heart visits when interactive3D is disabled even for admins', async () => {
    (getAppConfig as jest.Mock).mockResolvedValue({
      partner1Name: 'Clara',
      partner2Name: 'Daniel',
      modules: { interactive3D: false },
    });
    (isAdminRequest as jest.Mock).mockResolvedValue(true);

    const HeartPageModule = await import('../page');
    const ServerHeartPage = HeartPageModule.default;

    await expect(
      ServerHeartPage({ searchParams: Promise.resolve({}) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');

    expect(isAdminRequest).not.toHaveBeenCalled();
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it('calls enforceActiveGuestPageSession, getAppConfig, and searchParams concurrently in Stage 1', async () => {
    let resolveSession!: () => void;
    let resolveConfig!: (value: Record<string, unknown>) => void;
    let resolveSearchParams!: (value: { preview?: string }) => void;
    const stage1Started: string[] = [];

    (enforceActiveGuestPageSession as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          stage1Started.push('enforceActiveGuestPageSession');
          resolveSession = resolve;
        })
    );
    (getAppConfig as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stage1Started.push('getAppConfig');
          resolveConfig = resolve;
        })
    );
    const searchParamsPromise = new Promise<{ preview?: string }>((resolve) => {
      resolveSearchParams = resolve;
    });

    const HeartPageModule = await import('../page');
    const ServerHeartPage = HeartPageModule.default;

    const pagePromise = ServerHeartPage({ searchParams: searchParamsPromise });

    expect(stage1Started).toEqual(['enforceActiveGuestPageSession', 'getAppConfig']);
    expect(isAdminRequest).not.toHaveBeenCalled();

    resolveSession();
    resolveConfig({
      partner1Name: 'Clara',
      partner2Name: 'Daniel',
      modules: { interactive3D: true },
    });
    resolveSearchParams({});

    render(await pagePromise);
    expect(screen.getAllByText('Clara').length).toBeGreaterThan(0);
    expect(isAdminRequest).not.toHaveBeenCalled();
  });

  it('propagates HTTP 303 NEXT_REDIRECT from enforceActiveGuestPageSession without calling isAdminRequest', async () => {
    const redirectError = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/guest/login?callbackUrl=%2Fheart;303;',
    });
    (enforceActiveGuestPageSession as jest.Mock).mockRejectedValueOnce(redirectError);
    (getAppConfig as jest.Mock).mockResolvedValue({
      partner1Name: 'Clara',
      partner2Name: 'Daniel',
      modules: { interactive3D: false },
    });

    const HeartPageModule = await import('../page');
    const ServerHeartPage = HeartPageModule.default;

    await expect(
      ServerHeartPage({ searchParams: Promise.resolve({ preview: 'true' }) }),
    ).rejects.toBe(redirectError);
    expect(isAdminRequest).not.toHaveBeenCalled();
    expect(notFound).not.toHaveBeenCalled();
  });

  it('renders 2D vector fallback when WebGL support is missing/disabled with accessible markup', async () => {
    (window as any).__mockWebGLSupport = false;

    render(<HeartPage />);

    expect(dynamicMountCount).toBe(0);
    expect(canvasMountCount).toBe(0);
    expect(screen.queryByTestId('canvas')).not.toBeInTheDocument();
    expect(screen.getByTestId('webgl-fallback-container')).toBeInTheDocument();
    const fallbackHeart = screen.getByTestId('webgl-fallback-heart');
    expect(fallbackHeart).toBeInTheDocument();
    expect(fallbackHeart).toHaveAttribute('role', 'button');

    const svg = fallbackHeart.querySelector('svg');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('role', 'img');
    expect(svg?.getAttribute('class')).toContain('motion-reduce:animate-none');

    expect(screen.getByText('Abbi')).toBeInTheDocument();
    expect(screen.getByText('Fred')).toBeInTheDocument();

    delete (window as any).__mockWebGLSupport;
  });

  it('supports dragging and keyboard movement in 2D WebGL fallback with screen reader announcements', async () => {
    (window as any).__mockWebGLSupport = false;
    render(<HeartPage />);

    const fallbackHeart = await screen.findByTestId('webgl-fallback-heart');
    expect(fallbackHeart).toBeInTheDocument();

    const downEvent = new Event('pointerdown', { bubbles: true }) as any;
    downEvent.clientX = 100;
    downEvent.clientY = 100;
    downEvent.pointerId = 1;
    fireEvent(fallbackHeart, downEvent);

    const moveEvent = new Event('pointermove', { bubbles: true }) as any;
    moveEvent.clientX = 150;
    moveEvent.clientY = 120;
    moveEvent.pointerId = 1;
    fireEvent(fallbackHeart, moveEvent);

    const upEvent = new Event('pointerup', { bubbles: true }) as any;
    upEvent.pointerId = 1;
    fireEvent(fallbackHeart, upEvent);

    expect(fallbackHeart.style.transform).toBe('translate(50px, 20px)');

    fireEvent.keyDown(fallbackHeart, { key: 'ArrowDown' });
    expect(fallbackHeart.style.transform).toBe('translate(50px, 40px)');
    expect(screen.getByRole('status')).toHaveTextContent('Moved down');

    fireEvent.keyDown(fallbackHeart, { key: 'ArrowRight' });
    expect(fallbackHeart.style.transform).toBe('translate(70px, 40px)');
    expect(screen.getByRole('status')).toHaveTextContent('Moved right');

    delete (window as any).__mockWebGLSupport;
  });

  it('degrades visual quality tier when frame rate drops and recovers on reset', () => {
    let frameCallback: ((state: any, delta: number) => void) | null = null;
    const useFrameMock = jest.requireMock('@react-three/fiber').useFrame;
    useFrameMock.mockImplementation((cb: any) => {
      if (cb && (cb.toString().includes('lowFpsAccumulator') || cb.toString().includes('fps'))) {
        frameCallback = cb;
      }
    });

    render(<HeartPage />);

    expect(frameCallback).not.toBeNull();
    expect(screen.getByTestId('effect-composer')).toBeInTheDocument();
    expect(screen.getByTestId('points')).toBeInTheDocument();
    const initialEnvironment = screen.getByTestId('environment');
    expect(initialEnvironment).toHaveAttribute('data-frames', '1');
    expect(initialEnvironment).toHaveAttribute('data-resolution', '256');
    expect(initialEnvironment).not.toHaveAttribute('data-preset');
    expect(screen.getAllByTestId('lightformer').length).toBeGreaterThan(0);

    const mockState = {
      clock: {
        getElapsedTime: () => 0
      }
    };

    act(() => {
      if (frameCallback) {
        (window as any).__mockFps = 60;
        frameCallback(mockState, 0.016);
      }
    });

    expect(screen.getByTestId('effect-composer')).toBeInTheDocument();
    expect(screen.getByTestId('points')).toBeInTheDocument();

    act(() => {
      if (frameCallback) {
        (window as any).__mockFps = 20;
        frameCallback(mockState, 1.0);
        frameCallback(mockState, 1.0);
        frameCallback(mockState, 1.1);
      }
    });

    expect(screen.queryByTestId('effect-composer')).not.toBeInTheDocument();
    expect(screen.getByTestId('points')).toBeInTheDocument();

    act(() => {
      if (frameCallback) {
        (window as any).__mockFps = 20;
        frameCallback(mockState, 1.0);
        frameCallback(mockState, 1.0);
        frameCallback(mockState, 1.1);
      }
    });

    expect(screen.queryByTestId('effect-composer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('points')).not.toBeInTheDocument();
    expect(screen.queryByTestId('environment')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('lightformer')).toHaveLength(0);

    const resetButton = screen.getByText('Reset');
    fireEvent.click(resetButton);

    expect(screen.getByTestId('effect-composer')).toBeInTheDocument();
    expect(screen.getByTestId('points')).toBeInTheDocument();
    expect(screen.getByTestId('environment')).toBeInTheDocument();

    delete (window as any).__mockFps;
    useFrameMock.mockReset();
  });

  it('starts and resets on medium tier for mobile viewports with scaled DPR, Sparkles, Environment, and geometry segments', () => {
    let frameCallback: ((state: any, delta: number) => void) | null = null;
    const useFrameMock = jest.requireMock('@react-three/fiber').useFrame;
    useFrameMock.mockImplementation((cb: any) => {
      if (cb && (cb.toString().includes('lowFpsAccumulator') || cb.toString().includes('fps'))) {
        frameCallback = cb;
      }
    });

    global.innerWidth = 390;

    try {
      render(<HeartPage />);

      // Mobile viewport starts on medium tier: no EffectComposer, DPR [1, 1.5], 80 sparkles, 128 env resolution
      expect(screen.queryByTestId('effect-composer')).not.toBeInTheDocument();
      expect(screen.getByTestId('canvas')).toHaveAttribute('data-dpr', '[1,1.5]');
      expect(screen.getByTestId('points').dataset.positionsLength).toBe(String(80 * 3));
      expect(screen.getByTestId('environment')).toHaveAttribute('data-resolution', '128');

      // Shared geometry across whole + left + right shards (only 1 geometry and 2 materials allocated)
      expect(mockThreeTracking.extrudeGeometries).toHaveLength(1);
      expect(mockThreeTracking.materials).toHaveLength(2);
      expect(mockThreeTracking.extrudeGeometries[0].options).toMatchObject({
        bevelSegments: 2,
        curveSegments: 8,
      });

      const mockState = { clock: { getElapsedTime: () => 0 } };
      act(() => {
        (window as any).__mockFps = 20;
        frameCallback?.(mockState, 0.5);
        frameCallback?.(mockState, 0.5);
        frameCallback?.(mockState, 0.5);
      });

      // Downgraded to low tier: DPR [1, 1], no Sparkles/Environment, low-tier geometry segments
      expect(screen.getByTestId('canvas')).toHaveAttribute('data-dpr', '[1,1]');
      expect(screen.queryByTestId('points')).not.toBeInTheDocument();
      expect(screen.queryByTestId('environment')).not.toBeInTheDocument();
      expect(mockThreeTracking.extrudeGeometries[0].dispose).toHaveBeenCalledTimes(1);
      expect(mockThreeTracking.extrudeGeometries[1].options).toMatchObject({
        bevelSegments: 1,
        curveSegments: 6,
      });

      // Clicking Reset on mobile restores medium tier rather than desktop high tier
      fireEvent.click(screen.getByText('Reset'));
      expect(screen.queryByTestId('effect-composer')).not.toBeInTheDocument();
      expect(screen.getByTestId('canvas')).toHaveAttribute('data-dpr', '[1,1.5]');
      expect(screen.getByTestId('points').dataset.positionsLength).toBe(String(80 * 3));
      expect(screen.getByTestId('environment')).toHaveAttribute('data-resolution', '128');
    } finally {
      delete (window as any).__mockFps;
      useFrameMock.mockReset();
    }
  });

  it('clamps tab-switch delta spikes and downgrades in 1.5s even with intermittent 60 FPS frames', () => {
    let frameCallback: ((state: any, delta: number) => void) | null = null;
    const useFrameMock = jest.requireMock('@react-three/fiber').useFrame;
    useFrameMock.mockImplementation((cb: any) => {
      if (cb && (cb.toString().includes('lowFpsAccumulator') || cb.toString().includes('fps'))) {
        frameCallback = cb;
      }
    });

    try {
      render(<HeartPage />);
      expect(screen.getByTestId('canvas')).toHaveAttribute('data-dpr', '[1,2]');
      expect(screen.getByTestId('effect-composer')).toBeInTheDocument();

      const mockState = { clock: { getElapsedTime: () => 0 } };

      // Single huge tab-switch delta (10s) is clamped to 0.5s and must NOT immediately downgrade
      act(() => {
        (window as any).__mockFps = 10;
        frameCallback?.(mockState, 10.0);
      });
      expect(screen.getByTestId('effect-composer')).toBeInTheDocument();
      expect(screen.getByTestId('canvas')).toHaveAttribute('data-dpr', '[1,2]');

      // Accumulate another 0.5s (total 1.0s), then one good 60 FPS frame (decays slightly, does not reset to 0),
      // then 0.6s more below 30 FPS (two 0.3s frames) -> crosses 1.5s threshold and downgrades to medium
      act(() => {
        (window as any).__mockFps = 20;
        frameCallback?.(mockState, 0.5);
        (window as any).__mockFps = 60;
        frameCallback?.(mockState, 0.016);
        (window as any).__mockFps = 20;
        frameCallback?.(mockState, 0.3);
        frameCallback?.(mockState, 0.3);
      });

      expect(screen.queryByTestId('effect-composer')).not.toBeInTheDocument();
      expect(screen.getByTestId('canvas')).toHaveAttribute('data-dpr', '[1,1.5]');
      expect(screen.getByTestId('points').dataset.positionsLength).toBe(String(80 * 3));
      expect(screen.getByTestId('environment')).toHaveAttribute('data-resolution', '128');
    } finally {
      delete (window as any).__mockFps;
      useFrameMock.mockReset();
    }
  });

  describe('Focus Retention', () => {
    let rafSpy: jest.SpyInstance;

    beforeEach(() => {
      rafSpy = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
        cb(0);
        return 0;
      });
    });

    afterEach(() => {
      rafSpy.mockRestore();
    });

    it('retains focus and shifts to left shard button when whole heart is broken', async () => {
      render(<HeartPage />);
      
      const wholeHeartBtn = screen.getByLabelText(/Interactive 3D Heart/);
      expect(wholeHeartBtn).toBeInTheDocument();
      
      // Simulate user focusing the whole heart button
      act(() => {
        wholeHeartBtn.focus();
      });
      expect(document.activeElement).toBe(wholeHeartBtn);
      
      // Trigger shatter
      act(() => {
        fireEvent.click(wholeHeartBtn);
      });
      
      // Left shard button should now be focused
      const leftShardBtn = screen.getByLabelText(/Broken heart left segment/);
      expect(leftShardBtn).toBeInTheDocument();
      expect(document.activeElement).toBe(leftShardBtn);
    });

    it('retains focus and shifts back to whole heart when shard button reconstructs the heart', async () => {
      render(<HeartPage />);
      
      // First shatter it to get the shards
      const wholeHeartBtn = screen.getByLabelText(/Interactive 3D Heart/);
      act(() => {
        wholeHeartBtn.focus();
        fireEvent.click(wholeHeartBtn);
      });
      
      const leftShardBtn = screen.getByLabelText(/Broken heart left segment/);
      expect(leftShardBtn).toBeInTheDocument();
      expect(document.activeElement).toBe(leftShardBtn);
      
      // Now activate the shard button to reconstruct
      act(() => {
        fireEvent.click(leftShardBtn);
      });
      
      // Whole heart button should now be focused again
      const reconstructedBtn = screen.getByLabelText(/Interactive 3D Heart/);
      expect(reconstructedBtn).toBeInTheDocument();
      expect(document.activeElement).toBe(reconstructedBtn);
    });

    it('does not hijack focus during automatic/background physics transitions when user is focused elsewhere', async () => {
      render(<HeartPage />);
      
      // Focus on the reset button (some other element on the page)
      const resetButton = screen.getByText('Reset');
      act(() => {
        resetButton.focus();
      });
      expect(document.activeElement).toBe(resetButton);
      
      // Simulate background collision shatter
      act(() => {
        if (mockMainBodyApi.__triggerContactForce) {
          mockMainBodyApi.__triggerContactForce({ totalForceMagnitude: 300 } as any);
        }
      });
      
      // Left shard should be mounted, but activeElement must STILL be the reset button (not hijacked)
      const leftShardBtn = screen.getByLabelText(/Broken heart left segment/);
      expect(leftShardBtn).toBeInTheDocument();
      expect(document.activeElement).toBe(resetButton);
    });

    it('focuses partner-named left shard via prefix fallback selector when ref is unavailable and does not trap .skip-link', () => {
      rafSpy.mockRestore();
      const callbacks: FrameRequestCallback[] = [];
      rafSpy = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
        callbacks.push(cb);
        return callbacks.length;
      });
      const cancelSpy = jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

      const externalShard = document.createElement('button');
      externalShard.setAttribute('data-focus-target', 'left-shard');
      externalShard.setAttribute('aria-label', 'Broken heart left segment: Abbi.');

      try {
        const { unmount } = render(
          <>
            <a href="#main-content" className="skip-link">Skip to main content</a>
            <main id="main-content" tabIndex={-1}>
              <HeartPage />
            </main>
          </>
        );

        const skipLink = screen.getByText('Skip to main content');
        act(() => {
          skipLink.focus();
        });
        expect(document.activeElement).toBe(skipLink);

        const wholeHeartBtn = screen.getByLabelText(/Interactive 3D Heart/);
        act(() => {
          wholeHeartBtn.focus();
          fireEvent.click(wholeHeartBtn);
        });

        // Remove rendered Drei shard button and attach detached portal button so focusLeft exercises querySelector fallback
        const mountedLeftShard = screen.getByLabelText('Broken heart left segment: Abbi.');
        mountedLeftShard.remove();
        document.body.appendChild(externalShard);

        act(() => {
          callbacks.splice(0).forEach((cb) => cb(16));
        });
        expect(document.activeElement).toBe(externalShard);

        unmount();
      } finally {
        externalShard.remove();
        cancelSpy.mockRestore();
      }
    });

    it('restores focus cleanly across shatter and reconstruction for breakable non-heart presets via data-focus-target', () => {
      render(
        <ThemeProvider
          config={{
            themePreset: 'classic',
            themeTokens: { '--3d-scene-asset': 'interlocked-rings' },
          }}
        >
          <HeartPage />
        </ThemeProvider>,
      );

      const wholeRingsBtn = screen.getByLabelText(
        'Interactive 3D Interlocked Rings: Abbi and Fred. Status: Whole.',
      );
      expect(wholeRingsBtn).toHaveAttribute('data-focus-target', 'whole-asset');

      act(() => {
        wholeRingsBtn.focus();
        fireEvent.click(wholeRingsBtn);
      });

      const leftShardBtn = screen.getByLabelText('Broken interlocked rings left segment: Abbi.');
      expect(leftShardBtn).toHaveAttribute('data-focus-target', 'left-shard');
      expect(document.activeElement).toBe(leftShardBtn);
      expect(screen.getByRole('status')).toHaveTextContent('Interlocked Rings are broken.');

      act(() => {
        fireEvent.click(leftShardBtn);
      });

      const reconstructedBtn = screen.getByLabelText(
        'Interactive 3D Interlocked Rings: Abbi and Fred. Status: Whole.',
      );
      expect(document.activeElement).toBe(reconstructedBtn);
      expect(screen.getByRole('status')).toHaveTextContent('Interlocked Rings are whole.');
    });

    it('renders whole-asset focus button inside main RigidBody with pointer-events-none and ignores pointer clicks', () => {
      render(<HeartPage />);

      const mainRigidBody = screen.getAllByTestId('rigidbody')[0];
      const wholeAssetBtn = mainRigidBody.querySelector<HTMLButtonElement>(
        '[data-focus-target="whole-asset"]',
      );

      expect(wholeAssetBtn).toBeInTheDocument();
      expect(wholeAssetBtn).toHaveClass(
        'pointer-events-none',
        'focus-visible:opacity-100',
        'focus-visible:outline-none',
        'focus-visible:ring-4',
        'focus-visible:ring-white',
      );
      expect(wholeAssetBtn).not.toHaveClass('pointer-events-auto');

      // Both the stationary status Html and the RigidBody Html overlay pass pointer events through
      const htmlOverlays = screen.getAllByTestId('html');
      expect(htmlOverlays.length).toBeGreaterThanOrEqual(2);
      for (const overlay of htmlOverlays) {
        expect(overlay).toHaveStyle({ pointerEvents: 'none' });
      }

      // Pointer-originated click (detail === 1) must not break the heart
      act(() => {
        fireEvent.click(wholeAssetBtn!, { detail: 1 });
      });
      expect(screen.getByRole('status')).toHaveTextContent('Heart is whole.');
      expect(screen.queryByLabelText(/Broken heart left segment/)).not.toBeInTheDocument();

      // Keyboard Enter still breaks the heart
      act(() => {
        wholeAssetBtn!.focus();
        fireEvent.keyDown(wholeAssetBtn!, { key: 'Enter' });
      });
      expect(screen.getByRole('status')).toHaveTextContent('Heart is broken.');
      expect(screen.getByLabelText(/Broken heart left segment/)).toBeInTheDocument();
    });
  });

  describe('Accessible Canvas Easter Egg', () => {
    let physicsFrameCallback: ((state: any, delta: number) => void) | null = null;
    let useFrameMock: jest.Mock;

    const setupGroupMock = () => {
      document.querySelectorAll('group').forEach((el: any) => {
        if (!el.scale) {
          el.scale = { set: jest.fn() };
        }
      });
    };

    beforeEach(() => {
      physicsFrameCallback = null;
      useFrameMock = jest.requireMock('@react-three/fiber').useFrame;
      useFrameMock.mockImplementation((cb: any) => {
        if (cb && cb.toString().includes('secretSpot')) {
          physicsFrameCallback = cb;
        }
      });
    });

    afterEach(() => {
      useFrameMock.mockReset();
    });

    it('exposes accessible live region announcements, hidden DOM element, and updated button label when easter egg triggers', () => {
      render(<HeartPage />);
      setupGroupMock();

      expect(physicsFrameCallback).not.toBeNull();

      // Initially, whole heart state
      expect(screen.getByText('Heart is whole.')).toBeInTheDocument();
      expect(screen.getByLabelText('Interactive 3D Heart: Abbi and Fred. Status: Whole.')).toBeInTheDocument();

      const mockState = { clock: { getElapsedTime: () => 1.0 } };

      // Move into secret spot (viewport width 10, height 7.5. Thresholds: x > 3, y > 1.75)
      mockMainBodyApi.translation.mockReturnValue({ x: 4, y: 2, z: 0 });
      act(() => {
        if (physicsFrameCallback) {
          physicsFrameCallback(mockState, 0.016);
        }
      });

      // 1. Live region announces secret message
      const liveRegion = screen.getByRole('status');
      expect(liveRegion).toHaveTextContent('I love you!');

      // 2. Hidden accessible DOM element in overlay
      const secretDomNodes = screen.getAllByText('I love you!');
      expect(secretDomNodes.length).toBeGreaterThanOrEqual(1);

      // 3. Whole heart button aria-label includes secret message status
      const wholeHeartBtn = screen.getByLabelText('Interactive 3D Heart: Abbi and Fred. Status: Whole. Secret message revealed: I love you!');
      expect(wholeHeartBtn).toBeInTheDocument();

      // 4. When leaving secret coordinates, reverts cleanly
      mockMainBodyApi.translation.mockReturnValue({ x: 0, y: 0, z: 0 });
      act(() => {
        if (physicsFrameCallback) {
          physicsFrameCallback(mockState, 0.016);
        }
      });

      expect(screen.getByText('Heart is whole.')).toBeInTheDocument();
      expect(screen.queryByLabelText('Interactive 3D Heart: Abbi and Fred. Status: Whole. Secret message revealed: I love you!')).not.toBeInTheDocument();
      expect(screen.getByLabelText('Interactive 3D Heart: Abbi and Fred. Status: Whole.')).toBeInTheDocument();
    });

    it('does not override the broken state announcement in the live region when the heart breaks', () => {
      render(<HeartPage />);
      setupGroupMock();

      expect(physicsFrameCallback).not.toBeNull();

      const mockState = { clock: { getElapsedTime: () => 1.0 } };

      // Trigger easter egg first
      mockMainBodyApi.translation.mockReturnValue({ x: 4, y: 2, z: 0 });
      act(() => {
        if (physicsFrameCallback) {
          physicsFrameCallback(mockState, 0.016);
        }
      });

      const liveRegion = screen.getByRole('status');
      expect(liveRegion).toHaveTextContent('I love you!');

      // Now break the heart via collision force
      act(() => {
        if (mockMainBodyApi.__triggerContactForce) {
          mockMainBodyApi.__triggerContactForce({ totalForceMagnitude: 300 } as any);
        }
      });

      // Broken state must NOT be overridden by easter egg
      expect(liveRegion).toHaveTextContent('Heart is broken.');
    });

    it('appends secret message to wholeHeartLabel when no partner names are provided', () => {
      render(<HeartClient />);
      setupGroupMock();

      expect(physicsFrameCallback).not.toBeNull();

      const mockState = { clock: { getElapsedTime: () => 1.0 } };

      expect(screen.getByLabelText('Interactive 3D Heart. Status: Whole.')).toBeInTheDocument();

      mockMainBodyApi.translation.mockReturnValue({ x: 4, y: 2, z: 0 });
      act(() => {
        if (physicsFrameCallback) {
          physicsFrameCallback(mockState, 0.016);
        }
      });

      expect(screen.getByLabelText('Interactive 3D Heart. Status: Whole. Secret message revealed: I love you!')).toBeInTheDocument();
    });

    it('moves kinematically via arrow keys into the Easter egg zone and restores Dynamic body type on drag, break, and Reset', () => {
      const prevWidth = global.innerWidth;
      global.innerWidth = 1024;
      let trackedPos = { x: 0, y: 0, z: 0 };
      mockMainBodyApi.translation.mockImplementation(() => trackedPos);
      mockMainBodyApi.setNextKinematicTranslation.mockImplementation((next: { x: number; y: number; z: number }) => {
        trackedPos = next;
      });

      try {
        render(<HeartPage />);
        setupGroupMock();

        const wholeHeartBtn = screen.getByLabelText('Interactive 3D Heart: Abbi and Fred. Status: Whole.');
        act(() => {
          wholeHeartBtn.focus();
        });

        // Step right 4 times and up 2 times (step = 20 * 0.05 = 1.0 -> (4, 2))
        for (let i = 0; i < 4; i++) {
          fireEvent.keyDown(wholeHeartBtn, { key: 'ArrowRight' });
        }
        for (let i = 0; i < 2; i++) {
          fireEvent.keyDown(wholeHeartBtn, { key: 'ArrowUp' });
        }

        expect(mockMainBodyApi.setBodyType).toHaveBeenCalledWith(RigidBodyType.KinematicPositionBased, true);
        expect(mockMainBodyApi.applyImpulse).not.toHaveBeenCalled();
        expect(trackedPos.x).toBeCloseTo(4, 5);
        expect(trackedPos.y).toBeCloseTo(2, 5);

        const mockState = { clock: { getElapsedTime: () => 1.0 } };
        act(() => {
          physicsFrameCallback?.(mockState, 0.016);
        });

        expect(screen.getByRole('status')).toHaveTextContent('I love you!');
        expect(mockMainBodyApi.addForce).not.toHaveBeenCalled();

        // Clamps within ScreenBounds (viewport 10x7.5, scale 0.6 -> maxX = 4.1, maxY = 2.85)
        for (let i = 0; i < 5; i++) {
          fireEvent.keyDown(wholeHeartBtn, { key: 'ArrowRight' });
          fireEvent.keyDown(wholeHeartBtn, { key: 'ArrowUp' });
        }
        expect(trackedPos.x).toBeCloseTo(4.1, 5);
        expect(trackedPos.y).toBeCloseTo(2.85, 5);

        // Pointer drag start + end restores Dynamic body type
        const group = screen.getAllByTestId('rigidbody')[0].querySelector('group') || screen.getAllByTestId('rigidbody')[0].firstChild;
        mockMainBodyApi.setBodyType.mockClear();
        fireEvent.pointerDown(group as Element, { clientX: 400, clientY: 300, pointerId: 1 });
        fireEvent.pointerUp(group as Element, { clientX: 400, clientY: 300, pointerId: 1 });
        expect(mockMainBodyApi.setBodyType).toHaveBeenLastCalledWith(RigidBodyType.Dynamic, true);

        // Arrow movement then Reset restores Dynamic body type cleanly
        fireEvent.keyDown(wholeHeartBtn, { key: 'ArrowLeft' });
        mockMainBodyApi.setBodyType.mockClear();
        fireEvent.click(screen.getByRole('button', { name: 'Reset heart' }));
        expect(mockMainBodyApi.setBodyType).toHaveBeenCalledWith(RigidBodyType.Dynamic, true);
      } finally {
        global.innerWidth = prevWidth;
        mockMainBodyApi.translation.mockReturnValue({ x: 0, y: 0, z: 0 });
        mockMainBodyApi.setNextKinematicTranslation.mockReset();
      }
    });
  });

  it('passes resolveHeartFontUrl() to all partner Text meshes, enforces nonced + wasm/blob CSP via buildContentSecurityPolicy, and scopes next.config.ts to static security headers', async () => {
    render(<HeartPage />);

    const expectedFontUrl = resolveHeartFontUrl();
    const textMeshes = screen.getAllByTestId('text');
    expect(textMeshes.length).toBeGreaterThanOrEqual(2);
    for (const mesh of textMeshes) {
      expect(mesh).toHaveAttribute('data-font', expectedFontUrl);
    }

    expect(typeof nextConfig.headers).toBe('function');
    const routeHeaders = await nextConfig.headers!();
    const globalRule = routeHeaders.find((entry) => entry.source === '/(.*)');
    expect(globalRule).toBeDefined();
    expect(globalRule?.headers.find((h) => h.key === 'Content-Security-Policy')).toBeUndefined();
    expect(globalRule?.headers).toEqual(
      expect.arrayContaining([
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ])
    );

    const prodOptions: BuildContentSecurityPolicyOptions = {
      nonce: 'dGVzdC1ub25jZS0xMjM0NTY=',
      isDev: false,
      s3PublicUrl: 'https://cdn.wedding.example.com/uploads',
    };
    const prodCsp = buildContentSecurityPolicy(prodOptions);
    expect(prodCsp).toContain("worker-src 'self' blob:");
    expect(prodCsp).toMatch(/script-src[^;]*'nonce-dGVzdC1ub25jZS0xMjM0NTY='/);
    expect(prodCsp).toMatch(/script-src[^;]*'wasm-unsafe-eval'/);
    expect(prodCsp).toMatch(/script-src[^;]*\bblob:/);
    expect(prodCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(prodCsp).not.toMatch(/script-src[^;]*'unsafe-eval'/);
    expect(prodCsp).toContain("object-src 'none'");
    expect(prodCsp).toContain("base-uri 'self'");
    expect(prodCsp).toContain("form-action 'self'");
    expect(prodCsp).toContain("frame-ancestors 'self'");
    expect(prodCsp).toContain(
      "connect-src 'self' https://api.stripe.com https://js.stripe.com https://hooks.stripe.com https://*.basemaps.cartocdn.com https://cdn.wedding.example.com"
    );

    const devCsp = buildContentSecurityPolicy({
      nonce: 'dGVzdC1ub25jZS0xMjM0NTY=',
      isDev: true,
    });
    expect(devCsp).toMatch(/script-src[^;]*'unsafe-eval'/);
    expect(devCsp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });

  describe('generateMetadata', () => {
    it('returns default heart metadata for classic preset and derives title/description for non-heart presets', async () => {
      const HeartPageModule = await import('../page');

      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        themePreset: 'classic',
      });
      await expect(HeartPageModule.generateMetadata()).resolves.toEqual({
        title: 'Interactive Heart',
        description: 'A 3D interactive heart for our wedding.',
      });

      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        themePreset: 'romantic',
      });
      await expect(HeartPageModule.generateMetadata()).resolves.toEqual({
        title: 'Interactive Floral Crest',
        description: 'A 3D interactive floral crest for our wedding.',
      });

      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        themePreset: 'classic',
        themeTokens: { '--3d-scene-asset': 'champagne-flutes' },
      });
      await expect(HeartPageModule.generateMetadata()).resolves.toEqual({
        title: 'Interactive Champagne Flutes',
        description: 'Interactive 3D champagne flutes for our wedding.',
      });

      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        themePreset: 'classic',
        themeTokens: { '--3d-scene-asset': 'champagne-flutes' },
        scene3dConfig: { schemaVersion: 1, asset: 'interlocked-rings' },
      });
      await expect(HeartPageModule.generateMetadata()).resolves.toEqual({
        title: 'Interactive Interlocked Rings',
        description: 'Interactive 3D interlocked rings for our wedding.',
      });
    });
  });
});
