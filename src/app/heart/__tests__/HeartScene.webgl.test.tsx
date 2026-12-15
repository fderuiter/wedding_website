import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import HeartScene, { type PerformanceTier } from '../components/HeartScene';
import { Sparkles } from '../components/Sparkles';
import { useHeart3DResources } from '../components/Heart3D';
import { ASSET_REGISTRY } from '../registry/assets';
import type { Scene3DAssetId, ThemeScene3D } from '@/lib/theme/scene3d';

let envMountCounter = 0;
let envMountIds: number[] = [];
let pointsMountCounter = 0;
let pointsMountIds: number[] = [];
const pointsInstances: Array<{
  geometry: { dispose: jest.Mock };
  material: { dispose: jest.Mock };
}> = [];

const mockUseTheme = jest.fn(() => ({
  themeAccent: '#D4AF37',
  themeOutline: '#000000',
  metalness: 1,
  roughness: 0.2,
  envMapIntensity: 1.2,
  extrusion: {
    depth: 1.3,
    bevelEnabled: true,
    bevelSegments: 4,
    bevelThickness: 0.25,
    bevelSize: 0.18,
  },
  physics: {
    idleRotationSpeed: 0.002,
    pulseSpeedIdle: 1,
    pulseSpeedDragging: 3,
    pulseScaleMultiplier: 0.05,
    breakForceThreshold: 200,
    accessibilityImpulse: 15,
    dragVelocityMultiplier: 15,
    bumpImpulseY: 10,
    bumpImpulseRandomMultiplier: 5,
    explosionImpulseLeft: [-10, 5, 0] as [number, number, number],
    explosionImpulseRight: [10, 5, 0] as [number, number, number],
    explosionTorqueStrength: 10,
    returnForceMultiplier: 10,
  },
  scene3d: {
    asset: 'extruded-heart' as const,
    animation: 'classic-spin' as const,
    lighting: 'candlelight-studio' as const,
    backdrop: 'starlight-noir' as const,
  },
}));

jest.mock('@/components/ThemeProvider', () => ({
  useTheme: () => mockUseTheme(),
}));

jest.mock('@/hooks/useReducedMotion', () => ({
  useReducedMotion: () => false,
}));

jest.mock('@react-three/fiber', () => ({
  Canvas: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="canvas">{children}</div>
  ),
  useFrame: jest.fn(),
  useThree: jest.fn(() => ({
    size: { width: 800, height: 600 },
    viewport: { width: 10, height: 7.5 },
  })),
}));

jest.mock('@react-three/drei', () => ({
  Environment: function MockEnvironment({
    children,
    frames,
    resolution,
  }: {
    children?: React.ReactNode;
    frames?: number;
    resolution?: number;
  }) {
    const mountIdRef = React.useRef<number | null>(null);
    if (mountIdRef.current === null) {
      envMountCounter += 1;
      mountIdRef.current = envMountCounter;
      envMountIds.push(mountIdRef.current);
    }
    return (
      <div
        data-testid="environment"
        data-mount-id={mountIdRef.current}
        data-frames={frames}
        data-resolution={resolution}
      >
        {children}
      </div>
    );
  },
  Lightformer: ({ color }: { color?: string }) => (
    <div data-testid="lightformer" data-color={color} />
  ),
  Html: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Points: React.forwardRef(function MockPoints(
    {
      children,
      positions,
    }: {
      children?: React.ReactNode;
      positions: Float32Array;
    },
    ref: React.Ref<unknown>,
  ) {
    const mountIdRef = React.useRef<number | null>(null);
    const instanceRef = React.useRef<{
      rotation: { x: number; y: number; z: number };
      geometry: { dispose: jest.Mock };
      material: { dispose: jest.Mock };
    } | null>(null);

    if (mountIdRef.current === null) {
      pointsMountCounter += 1;
      mountIdRef.current = pointsMountCounter;
      pointsMountIds.push(mountIdRef.current);
      instanceRef.current = {
        rotation: { x: 0, y: 0, z: 0 },
        geometry: { dispose: jest.fn() },
        material: { dispose: jest.fn() },
      };
      pointsInstances.push(instanceRef.current);
    }

    React.useImperativeHandle(ref, () => instanceRef.current, []);

    return (
      <div
        data-testid="points"
        data-mount-id={mountIdRef.current}
        data-positions-length={positions.length}
      >
        {children}
      </div>
    );
  }),
  PointMaterial: () => null,
}));

jest.mock('@react-three/postprocessing', () => ({
  EffectComposer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Bloom: () => null,
}));

jest.mock('@react-three/rapier', () => ({
  Physics: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  RigidBody: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  CuboidCollider: () => null,
}));

describe('Keyed WebGL Remounts & Deterministic Disposal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    envMountCounter = 0;
    envMountIds = [];
    pointsMountCounter = 0;
    pointsMountIds = [];
    pointsInstances.length = 0;
  });

  describe('HeartScene <Environment> composite key', () => {
    const baseScene: ThemeScene3D = {
      asset: 'floral-crest',
      animation: 'classic-spin',
      lighting: 'candlelight-studio',
      backdrop: 'starlight-noir',
    };

    const baseProps = {
      scale: 1,
      interacted: false,
      onInteract: jest.fn(),
      performanceTier: 'high' as PerformanceTier,
      onTierChange: jest.fn(),
      resetKey: 0,
      onReady: jest.fn(),
      primaryColor: '#D4AF37',
      secondaryColor: '#C0C0C0',
      accentColor: '#FFD700',
    };

    it('remounts <Environment> whenever lightingPreset.id or performanceTier changes', () => {
      const { rerender } = render(<HeartScene {...baseProps} scene3d={baseScene} />);

      const firstEnv = screen.getByTestId('environment');
      expect(firstEnv).toHaveAttribute('data-frames', '1');
      expect(firstEnv).toHaveAttribute('data-resolution', '256');
      expect(firstEnv).toHaveAttribute('data-mount-id', '1');

      // Changing lighting preset remounts Environment so Drei re-bakes reflections
      rerender(
        <HeartScene
          {...baseProps}
          scene3d={{ ...baseScene, lighting: 'moonlit-ballroom' }}
        />,
      );
      const secondEnv = screen.getByTestId('environment');
      expect(secondEnv).toHaveAttribute('data-mount-id', '2');
      expect(secondEnv).toHaveAttribute('data-resolution', '256');

      // Changing performanceTier remounts Environment at the lower tier resolution
      rerender(
        <HeartScene
          {...baseProps}
          performanceTier="medium"
          scene3d={{ ...baseScene, lighting: 'moonlit-ballroom' }}
        />,
      );
      const thirdEnv = screen.getByTestId('environment');
      expect(thirdEnv).toHaveAttribute('data-mount-id', '3');
      expect(thirdEnv).toHaveAttribute('data-resolution', '128');

      // Re-rendering with same lightingPreset.id and performanceTier keeps existing Environment mounted
      rerender(
        <HeartScene
          {...baseProps}
          performanceTier="medium"
          interacted={true}
          scene3d={{ ...baseScene, lighting: 'moonlit-ballroom' }}
        />,
      );
      expect(screen.getByTestId('environment')).toHaveAttribute('data-mount-id', '3');
      expect(envMountIds).toEqual([1, 2, 3]);
    });
  });

  describe('Sparkles keyed <Points> remount and GPU cleanup', () => {
    it('remounts <Points> when count changes from 200 to 160 or 80 and disposes geometry and material', () => {
      const { rerender, unmount } = render(<Sparkles count={200} />);

      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '1');
      expect(screen.getByTestId('points')).toHaveAttribute('data-positions-length', String(200 * 3));
      expect(pointsInstances).toHaveLength(1);
      expect(pointsInstances[0].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[0].material.dispose).not.toHaveBeenCalled();

      // Backdrop change from 200 -> 160 particles remounts Points and disposes old GPU resources
      rerender(<Sparkles count={160} />);
      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '2');
      expect(screen.getByTestId('points')).toHaveAttribute('data-positions-length', String(160 * 3));
      expect(pointsInstances).toHaveLength(2);
      expect(pointsInstances[0].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[0].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[1].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[1].material.dispose).not.toHaveBeenCalled();

      // Performance tier downgrade from 160 -> 80 particles remounts Points and disposes prior resources
      rerender(<Sparkles count={80} />);
      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '3');
      expect(screen.getByTestId('points')).toHaveAttribute('data-positions-length', String(80 * 3));
      expect(pointsInstances).toHaveLength(3);
      expect(pointsInstances[1].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[1].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[2].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[2].material.dispose).not.toHaveBeenCalled();

      // Unmount disposes the active Points geometry and material
      unmount();
      expect(pointsInstances[2].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[2].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsMountIds).toEqual([1, 2, 3]);
    });

    it('remounts <Points> on same-count desktop particleStyle switch (180 rising-embers to falling-petals) without disposing active GPU buffers', () => {
      const { rerender, unmount } = render(
        <Sparkles count={180} particleStyle="rising-embers" />,
      );

      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '1');
      expect(screen.getByTestId('points')).toHaveAttribute('data-positions-length', String(180 * 3));
      expect(pointsInstances).toHaveLength(1);
      expect(pointsInstances[0].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[0].material.dispose).not.toHaveBeenCalled();

      // Desktop backdrop switch champagne-mist (180 rising-embers) -> midnight-petals (180 falling-petals)
      rerender(<Sparkles count={180} particleStyle="falling-petals" />);
      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '2');
      expect(screen.getByTestId('points')).toHaveAttribute('data-positions-length', String(180 * 3));
      expect(pointsInstances).toHaveLength(2);
      expect(pointsInstances[0].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[0].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[1].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[1].material.dispose).not.toHaveBeenCalled();

      unmount();
      expect(pointsInstances[1].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[1].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsMountIds).toEqual([1, 2]);
    });

    it('remounts <Points> on same-count medium-tier particleStyle switches (80 particles) while keeping <Points> mounted for non-key prop updates', () => {
      const { rerender, unmount } = render(
        <Sparkles count={80} particleStyle="sparkles" color="#D4AF37" size={0.1} isPaused={false} />,
      );

      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '1');
      expect(screen.getByTestId('points')).toHaveAttribute('data-positions-length', String(80 * 3));
      expect(pointsInstances).toHaveLength(1);
      expect(pointsInstances[0].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[0].material.dispose).not.toHaveBeenCalled();

      // Updating non-key props keeps the current Points instance mounted without disposing buffers
      rerender(
        <Sparkles count={80} particleStyle="sparkles" color="#fde68a" size={0.14} isPaused={true} />,
      );
      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '1');
      expect(pointsInstances).toHaveLength(1);
      expect(pointsInstances[0].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[0].material.dispose).not.toHaveBeenCalled();

      // Medium-tier backdrop switch at 80 particles: sparkles -> falling-petals
      rerender(
        <Sparkles count={80} particleStyle="falling-petals" color="#fbcfe8" size={0.13} isPaused={false} />,
      );
      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '2');
      expect(screen.getByTestId('points')).toHaveAttribute('data-positions-length', String(80 * 3));
      expect(pointsInstances).toHaveLength(2);
      expect(pointsInstances[0].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[0].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[1].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[1].material.dispose).not.toHaveBeenCalled();

      // Medium-tier backdrop switch at 80 particles: falling-petals -> rising-embers
      rerender(
        <Sparkles count={80} particleStyle="rising-embers" color="#fde68a" size={0.11} isPaused={false} />,
      );
      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '3');
      expect(screen.getByTestId('points')).toHaveAttribute('data-positions-length', String(80 * 3));
      expect(pointsInstances).toHaveLength(3);
      expect(pointsInstances[1].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[1].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[2].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[2].material.dispose).not.toHaveBeenCalled();

      unmount();
      expect(pointsInstances[2].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[2].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsMountIds).toEqual([1, 2, 3]);
    });

    it('unmounts and disposes <Points> when particleStyle toggles to none and remounts cleanly when restored', () => {
      const { rerender, unmount } = render(
        <Sparkles count={180} particleStyle="rising-embers" />,
      );

      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '1');
      expect(pointsInstances).toHaveLength(1);
      expect(pointsInstances[0].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[0].material.dispose).not.toHaveBeenCalled();

      // Toggling particleStyle to none unmounts Points and disposes prior GPU resources
      rerender(<Sparkles count={180} particleStyle="none" />);
      expect(screen.queryByTestId('points')).not.toBeInTheDocument();
      expect(pointsInstances).toHaveLength(1);
      expect(pointsInstances[0].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[0].material.dispose).toHaveBeenCalledTimes(1);

      // Restoring an active particleStyle mounts a fresh Points instance with intact GPU buffers
      rerender(<Sparkles count={180} particleStyle="rising-embers" />);
      expect(screen.getByTestId('points')).toHaveAttribute('data-mount-id', '2');
      expect(screen.getByTestId('points')).toHaveAttribute('data-positions-length', String(180 * 3));
      expect(pointsInstances).toHaveLength(2);
      expect(pointsInstances[0].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[0].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[1].geometry.dispose).not.toHaveBeenCalled();
      expect(pointsInstances[1].material.dispose).not.toHaveBeenCalled();

      unmount();
      expect(pointsInstances[1].geometry.dispose).toHaveBeenCalledTimes(1);
      expect(pointsInstances[1].material.dispose).toHaveBeenCalledTimes(1);
      expect(pointsMountIds).toEqual([1, 2]);
    });
  });

  describe('useHeart3DResources no-op rebuild avoidance', () => {
    function ResourceProbe({
      assetPreset,
      performanceTier,
    }: {
      assetPreset: Scene3DAssetId;
      performanceTier: PerformanceTier;
    }) {
      useHeart3DResources({
        primaryColor: '#D4AF37',
        secondaryColor: '#C0C0C0',
        assetPreset,
        performanceTier,
      });
      return null;
    }

    it('skips rebuilding non-extruded assets when extrusion depth or bevel changes, but rebuilds on tier change', () => {
      const ringsBuildSpy = jest.spyOn(ASSET_REGISTRY['interlocked-rings'], 'build');
      try {
        const { rerender } = render(
          <ResourceProbe assetPreset="interlocked-rings" performanceTier="high" />,
        );
        expect(ringsBuildSpy).toHaveBeenCalledTimes(1);
        expect(ringsBuildSpy).toHaveBeenLastCalledWith(
          expect.objectContaining({ performanceTier: 'high' }),
        );

        // Changing extrusion depth and bevel should NOT trigger a rebuild for TubeGeometry asset
        mockUseTheme.mockReturnValueOnce({
          ...mockUseTheme(),
          extrusion: {
            depth: 2.4,
            bevelEnabled: false,
            bevelSegments: 2,
            bevelThickness: 0.4,
            bevelSize: 0.3,
          },
        });
        rerender(<ResourceProbe assetPreset="interlocked-rings" performanceTier="high" />);
        expect(ringsBuildSpy).toHaveBeenCalledTimes(1);

        // Changing performance tier MUST rebuild with the new tier
        rerender(<ResourceProbe assetPreset="interlocked-rings" performanceTier="medium" />);
        expect(ringsBuildSpy).toHaveBeenCalledTimes(2);
        expect(ringsBuildSpy).toHaveBeenLastCalledWith(
          expect.objectContaining({ performanceTier: 'medium' }),
        );
      } finally {
        ringsBuildSpy.mockRestore();
      }
    });
  });
});
