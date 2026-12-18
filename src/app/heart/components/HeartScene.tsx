'use client';

import { Suspense, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Html, Lightformer, Text } from '@react-three/drei';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { CuboidCollider, Physics, type RapierRigidBody, RigidBody } from '@react-three/rapier';
import { ActiveCollisionTypes, RigidBodyType } from '@dimforge/rapier3d-compat';

import { type ThemeLighting, type ThemeScene3D, useTheme } from '@/components/ThemeProvider';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { SCENE3D_BOUNDS, clampScene3dNumber } from '@/lib/scene3dRuntime';
import { useUnified3DInput } from '@/hooks/useUnified3DInput';
import type { Scene3DAnimationId, Scene3DAssetId } from '@/lib/theme/scene3d';
import { resolveHeartFontUrl } from '../constants';
import { useHeartPhysics } from '../hooks/useHeartPhysics';
import {
  BACKDROP_REGISTRY,
  LIGHTING_REGISTRY,
  formatAssetTitle,
  getAssetMetadata,
} from '../registry';
import { Heart3D, useHeart3DResources } from './Heart3D';
import { ScreenBounds } from './ScreenBounds';
import { Sparkles } from './Sparkles';

export type PerformanceTier = 'high' | 'medium' | 'low';

export interface HeartSceneHandle {
  move: (dx: number, dy: number) => void;
  toggleBreak: () => void;
}

const TIER_DPR: Record<PerformanceTier, [number, number]> = {
  high: [1, 2],
  medium: [1, 1.5],
  low: [1, 1],
};

const TIER_SPARKLE_COUNT: Record<PerformanceTier, number> = {
  high: 200,
  medium: 80,
  low: 0,
};

const TIER_ENVIRONMENT_RESOLUTION: Record<PerformanceTier, number> = {
  high: 256,
  medium: 128,
  low: 0,
};

const MAX_TRACKED_DELTA_SECONDS = 0.5;
const LOW_FPS_DOWNGRADE_SECONDS = 1.5;
const LOW_FPS_DECAY_RATE = 0.5;

const KEYBOARD_STEP_SCALE = 0.05;
const MAIN_BODY_USER_DATA = { id: 'main' };
const LEFT_SHARD_USER_DATA = { id: 'left' };
const RIGHT_SHARD_USER_DATA = { id: 'right' };

type FpsTestableWindow = Window & {
  __mockFps?: number;
};

interface HeartSceneProps {
  isContextLost?: boolean;
  onContextLost?: () => void;
  onContextRestored?: () => void;
  scale: number;
  interacted: boolean;
  onInteract: () => void;
  isPaused?: boolean;
  performanceTier: PerformanceTier;
  onTierChange: (tier: PerformanceTier) => void;
  resetKey: number;
  onReady: () => void;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  lighting?: ThemeLighting;
  scene3d?: ThemeScene3D;
  partner1Name?: string;
  partner2Name?: string;
  brideName?: string;
  groomName?: string;
  controlRef?: React.RefObject<HeartSceneHandle | null>;
  onBrokenChange?: (isBroken: boolean) => void;
  onEasterEggChange?: (showEasterEgg: boolean) => void;
}

/**
 * @function PhysicsHeart
 * @description The main interactive component of the HeartPage.
 * It's a physics-based heart that can be dragged around the screen. It pulses,
 * can be "broken" by colliding with the screen boundaries, and has an easter egg.
 */
function PhysicsHeart({
  scale,
  interacted,
  onInteract,
  isPaused = false,
  performanceTier,
  primaryColor,
  secondaryColor,
  accentColor,
  assetPreset = 'extruded-heart',
  animationPreset = 'classic-spin',
  partner1Name,
  partner2Name,
  brideName,
  groomName,
  controlRef,
  onBrokenChange,
  onEasterEggChange,
}: {
  scale: number;
  interacted: boolean;
  onInteract: () => void;
  isPaused?: boolean;
  performanceTier: PerformanceTier;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  assetPreset?: Scene3DAssetId;
  animationPreset?: Scene3DAnimationId;
  partner1Name?: string;
  partner2Name?: string;
  brideName?: string;
  groomName?: string;
  controlRef?: React.RefObject<HeartSceneHandle | null>;
  onBrokenChange?: (isBroken: boolean) => void;
  onEasterEggChange?: (showEasterEgg: boolean) => void;
}) {
  const asset = getAssetMetadata(assetPreset);
  const assetTitle = formatAssetTitle(asset);
  const isBreakable = asset.breakable;
  const verbBe = asset.isPlural ? 'are' : 'is';
  const pronoun = asset.isPlural ? 'them' : 'it';
  const sharedHeartResources = useHeart3DResources({
    primaryColor,
    secondaryColor,
    assetPreset,
    performanceTier,
  });
  const p1 = partner1Name || brideName || '';
  const p2 = partner2Name || groomName || '';
  const namesText = [p1, p2].filter(Boolean).join(' and ');
  const leftShardLabel = p1
    ? `Broken ${asset.noun} left segment: ${p1}.`
    : `Broken ${asset.noun} left segment.`;
  const rightShardLabel = p2
    ? `Broken ${asset.noun} right segment: ${p2}.`
    : `Broken ${asset.noun} right segment.`;
  const { physics } = useTheme();
  const heartRef = useRef<RapierRigidBody>(null!);
  const brokenHeartLeftRef = useRef<RapierRigidBody>(null!);
  const brokenHeartRightRef = useRef<RapierRigidBody>(null!);
  const groupRef = useRef<THREE.Group>(null!);
  const [isDraggingHeart, setIsDraggingHeart] = useState(false);
  const pulseSpeed = isDraggingHeart ? physics.pulseSpeedDragging : physics.pulseSpeedIdle;
  const [showEasterEgg, setShowEasterEgg] = useState(false);
  const [isKeyboardControlled, setIsKeyboardControlled] = useState(false);
  const keyboardPositionRef = useRef<{ x: number; y: number; z: number } | null>(null);
  const baseWholeHeartLabel = namesText
    ? `Interactive 3D ${assetTitle}: ${namesText}. Status: Whole.`
    : `Interactive 3D ${assetTitle}. Status: Whole.`;
  const wholeHeartLabel = showEasterEgg
    ? `${baseWholeHeartLabel} Secret message revealed: I love you!`
    : baseWholeHeartLabel;
  const { size, viewport } = useThree();

  const wholeButtonRef = useRef<HTMLButtonElement | null>(null);
  const leftButtonRef = useRef<HTMLButtonElement | null>(null);
  const rightButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusedButtonRef = useRef<'none' | 'whole' | 'left' | 'right'>('none');
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleFocus = (type: 'whole' | 'left' | 'right') => {
    if (blurTimeoutRef.current !== null) {
      clearTimeout(blurTimeoutRef.current);
      blurTimeoutRef.current = null;
    }
    focusedButtonRef.current = type;
  };

  const handleBlur = (type: 'whole' | 'left' | 'right') => {
    if (blurTimeoutRef.current !== null) {
      clearTimeout(blurTimeoutRef.current);
    }
    blurTimeoutRef.current = setTimeout(() => {
      if (focusedButtonRef.current === type) {
        focusedButtonRef.current = 'none';
      }
      blurTimeoutRef.current = null;
    }, 50);
  };

  useEffect(() => {
    return () => {
      if (blurTimeoutRef.current !== null) {
        clearTimeout(blurTimeoutRef.current);
        blurTimeoutRef.current = null;
      }
    };
  }, []);

  const stepHeartByKeyboard = useCallback(
    (dirX: number, dirY: number) => {
      if (!heartRef.current) return;
      if (!interacted) onInteract();
      setIsKeyboardControlled(true);

      const currentPos = keyboardPositionRef.current ?? heartRef.current.translation();
      const step = physics.accessibilityImpulse * KEYBOARD_STEP_SCALE;
      const colliderMargin = Math.min(1.5 * scale, 1);
      const maxX = Math.max(0, viewport.width / 2 - colliderMargin);
      const maxY = Math.max(0, viewport.height / 2 - colliderMargin);
      const nextPosition = {
        x: Math.max(-maxX, Math.min(maxX, currentPos.x + dirX * step)),
        y: Math.max(-maxY, Math.min(maxY, currentPos.y + dirY * step)),
        z: currentPos.z,
      };

      keyboardPositionRef.current = nextPosition;
      heartRef.current.setLinvel({ x: 0, y: 0, z: 0 }, true);
      heartRef.current.setAngvel({ x: 0, y: 0, z: 0 }, true);
      heartRef.current.setBodyType(RigidBodyType.KinematicPositionBased, true);
      heartRef.current.setTranslation?.(nextPosition, true);
      heartRef.current.setNextKinematicTranslation(nextPosition);
    },
    [interacted, onInteract, physics.accessibilityImpulse, scale, viewport.width, viewport.height],
  );

  const {
    handlers: mainHandlers,
    getInteractiveProps: getMainInteractiveProps,
    AccessibleElements: MainAccessibleElements,
    lifecycle: {
      isDestroyed: isBroken,
      destroy: breakHeart,
      reconstruct: reconstructHeart,
    },
    reduceMotion,
  } = useUnified3DInput({
    r3f: { size, viewport },
    reconstructTimeout: 3000,
    accessibility: {
      instructions: isBreakable
        ? `Use arrow keys to move the ${asset.noun}, Space or Enter to break ${pronoun}.`
        : `Use arrow keys to move the ${asset.noun}.`,
      labels: {
        up: 'Moved up',
        down: 'Moved down',
        left: 'Moved left',
        right: 'Moved right',
        ...(isBreakable ? { action: `${assetTitle} broken` } : {}),
      },
      onUp: () => {
        stepHeartByKeyboard(0, 1);
      },
      onDown: () => {
        stepHeartByKeyboard(0, -1);
      },
      onLeft: () => {
        stepHeartByKeyboard(-1, 0);
      },
      onRight: () => {
        stepHeartByKeyboard(1, 0);
      },
      ignorePointerClick: true,
      ...(isBreakable
        ? {
          onAction: (e: React.KeyboardEvent<HTMLElement> | React.MouseEvent<HTMLElement>) => {
            if (!heartRef.current) return;
            e.preventDefault();
            breakHeart();
          },
        }
        : {}),
    },
    onDragStart: () => {
      setIsKeyboardControlled(false);
      keyboardPositionRef.current = null;
      if (!interacted) onInteract();
      setIsDraggingHeart(true);
      if (heartRef.current) {
        heartRef.current.setBodyType(RigidBodyType.KinematicPositionBased, true);
      }
    },
    onDragMove: (norm) => {
      if (heartRef.current) {
        heartRef.current.setNextKinematicTranslation({
          x: norm.x * viewport.width,
          y: -norm.y * viewport.height,
          z: heartRef.current.translation().z,
        });
      }
    },
    onDragEnd: ({ vx, vy }) => {
      setIsDraggingHeart(false);
      if (heartRef.current) {
        heartRef.current.setBodyType(RigidBodyType.Dynamic, true);
        if (!reduceMotion && (Math.abs(vx) > 0.1 || Math.abs(vy) > 0.1)) {
          heartRef.current.setLinvel(
            {
              x: vx * physics.dragVelocityMultiplier,
              y: -vy * physics.dragVelocityMultiplier,
              z: 0,
            },
            true,
          );
        }
      }
    },
    onDestroy: () => {
      setIsKeyboardControlled(false);
      keyboardPositionRef.current = null;
      if (heartRef.current) {
        heartRef.current.setBodyType(RigidBodyType.Dynamic, true);
      }
    },
    onReconstruct: () => {
      setIsKeyboardControlled(false);
      keyboardPositionRef.current = null;
    },
  });

  const {
    getInteractiveProps: getLeftInteractiveProps,
    AccessibleElements: LeftAccessibleElements,
  } = useUnified3DInput({
    accessibility: {
      instructions: `Press Space or Enter to reconstruct the ${asset.noun}.`,
      labels: { action: `${assetTitle} reconstructed` },
      onAction: (e) => {
        e.preventDefault();
        reconstructHeart();
      },
    },
  });

  const {
    getInteractiveProps: getRightInteractiveProps,
    AccessibleElements: RightAccessibleElements,
  } = useUnified3DInput({
    accessibility: {
      instructions: `Press Space or Enter to reconstruct the ${asset.noun}.`,
      labels: { action: `${assetTitle} reconstructed` },
      onAction: (e) => {
        e.preventDefault();
        reconstructHeart();
      },
    },
  });

  const { handleContactForce } = useHeartPhysics({
    mainRbRef: heartRef,
    leftRbRef: brokenHeartLeftRef,
    rightRbRef: brokenHeartRightRef,
    groupRef,
    isBroken,
    reduceMotion,
    isPaused,
    isKeyboardControlled,
    interacted,
    viewportWidth: viewport.width,
    viewportHeight: viewport.height,
    pulseSpeed,
    animationPreset,
    isBreakable,
    breakHeart,
    setShowEasterEgg,
  });

  useEffect(() => {
    onBrokenChange?.(isBroken);
  }, [isBroken, onBrokenChange]);

  useEffect(() => {
    onEasterEggChange?.(showEasterEgg);
  }, [showEasterEgg, onEasterEggChange]);

  useEffect(() => {
    if (!isBreakable && isBroken) {
      reconstructHeart();
    }
  }, [isBreakable, isBroken, reconstructHeart]);

  useImperativeHandle(
    controlRef,
    () => ({
      move: (dx: number, dy: number) => {
        if (isBroken) return;
        stepHeartByKeyboard(dx, dy);
      },
      toggleBreak: () => {
        if (!isBreakable) return;
        if (isBroken) {
          reconstructHeart();
          return;
        }
        if (!heartRef.current) return;
        if (!interacted) onInteract();
        breakHeart();
      },
    }),
    [
      isBroken,
      isBreakable,
      interacted,
      onInteract,
      breakHeart,
      reconstructHeart,
      stepHeartByKeyboard,
    ],
  );

  useEffect(() => {
    let rafId: number | null = null;
    let cancelled = false;

    if (isBroken) {
      if (focusedButtonRef.current === 'whole') {
        const focusLeft = () => {
          if (cancelled) return;
          if (leftButtonRef.current && leftButtonRef.current.isConnected) {
            leftButtonRef.current.focus();
          } else {
            const btn = document.querySelector<HTMLElement>(
              '[data-focus-target="left-shard"]',
            );
            if (btn) {
              btn.focus();
            } else {
              rafId = requestAnimationFrame(focusLeft);
            }
          }
        };
        rafId = requestAnimationFrame(focusLeft);
      }
    } else {
      if (focusedButtonRef.current === 'left' || focusedButtonRef.current === 'right') {
        const focusWhole = () => {
          if (cancelled) return;
          if (wholeButtonRef.current && wholeButtonRef.current.isConnected) {
            wholeButtonRef.current.focus();
          } else {
            const btn = document.querySelector<HTMLElement>(
              '[data-focus-target="whole-asset"]',
            );
            if (btn) {
              btn.focus();
            } else {
              rafId = requestAnimationFrame(focusWhole);
            }
          }
        };
        rafId = requestAnimationFrame(focusWhole);
      }
    }

    return () => {
      cancelled = true;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
    };
  }, [isBroken]);

  return (
    <>
      <Html zIndexRange={[100, 0]} prepend center style={{ pointerEvents: 'none' }}>
        {MainAccessibleElements}
        <LiveStatusRegion>
          {isBroken
            ? `${assetTitle} ${verbBe} broken.`
            : showEasterEgg
              ? 'I love you!'
              : `${assetTitle} ${verbBe} whole.`}
        </LiveStatusRegion>
        {showEasterEgg && (
          <div className="sr-only">I love you!</div>
        )}
      </Html>

      <RigidBody
        userData={MAIN_BODY_USER_DATA}
        ref={heartRef}
        restitution={0.9}
        colliders={false}
        onContactForce={handleContactForce}
        // @ts-expect-error - activeEvents is not in the type definition but is required for onContactForce
        activeEvents={ActiveCollisionTypes.CONTACT_FORCE_EVENTS}
      >
        <CuboidCollider args={[1.5 * scale, 1.5 * scale, 0.8 * scale]} />
        <group
          ref={groupRef}
          {...mainHandlers}
          visible={!isBroken}
        >
          <Heart3D
            scale={scale}
            primaryColor={primaryColor}
            secondaryColor={secondaryColor}
            partner1Name={p1}
            partner2Name={p2}
            assetPreset={assetPreset}
            performanceTier={performanceTier}
            sharedResources={sharedHeartResources ?? undefined}
          />
        </group>
        {!isBroken && (
          <Html zIndexRange={[100, 0]} prepend center style={{ pointerEvents: 'none' }}>
            <button
              type="button"
              ref={wholeButtonRef}
              data-focus-target="whole-asset"
              onFocus={() => handleFocus('whole')}
              onBlur={() => handleBlur('whole')}
              className="opacity-0 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white w-32 h-32 absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none"
              aria-label={wholeHeartLabel}
              {...getMainInteractiveProps()}
            />
          </Html>
        )}
      </RigidBody>

      <RigidBody userData={LEFT_SHARD_USER_DATA} ref={brokenHeartLeftRef} colliders={false} restitution={0.9} type={'fixed'}>
        <CuboidCollider args={[0.75 * scale, 1.5 * scale, 0.8 * scale]} position={[-0.75 * scale, 0, 0]} />
        <group visible={isBroken}>
          <Heart3D
            scale={scale}
            primaryColor={primaryColor}
            secondaryColor={secondaryColor}
            partner1Name={p1}
            partner2Name={p2}
            shardSide="left"
            assetPreset={assetPreset}
            performanceTier={performanceTier}
            sharedResources={sharedHeartResources ?? undefined}
          />
        </group>
        {isBroken && (
          <Html zIndexRange={[100, 0]} prepend center>
            {LeftAccessibleElements}
            <button
              type="button"
              ref={leftButtonRef}
              data-focus-target="left-shard"
              onFocus={() => handleFocus('left')}
              onBlur={() => handleBlur('left')}
              className="opacity-0 focus:opacity-100 focus:outline-none focus:ring-4 focus:ring-white w-16 h-32 absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-auto"
              aria-label={leftShardLabel}
              {...getLeftInteractiveProps()}
            />
          </Html>
        )}
      </RigidBody>
      <RigidBody userData={RIGHT_SHARD_USER_DATA} ref={brokenHeartRightRef} colliders={false} restitution={0.9} type={'fixed'}>
        <CuboidCollider args={[0.75 * scale, 1.5 * scale, 0.8 * scale]} position={[0.75 * scale, 0, 0]} />
        <group visible={isBroken}>
          <Heart3D
            scale={scale}
            primaryColor={primaryColor}
            secondaryColor={secondaryColor}
            partner1Name={p1}
            partner2Name={p2}
            shardSide="right"
            assetPreset={assetPreset}
            performanceTier={performanceTier}
            sharedResources={sharedHeartResources ?? undefined}
          />
        </group>
        {isBroken && (
          <Html zIndexRange={[100, 0]} prepend center>
            {RightAccessibleElements}
            <button
              type="button"
              ref={rightButtonRef}
              data-focus-target="right-shard"
              onFocus={() => handleFocus('right')}
              onBlur={() => handleBlur('right')}
              className="opacity-0 focus:opacity-100 focus:outline-none focus:ring-4 focus:ring-white w-16 h-32 absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-auto"
              aria-label={rightShardLabel}
              {...getRightInteractiveProps()}
            />
          </Html>
        )}
      </RigidBody>

      {showEasterEgg && (
        <Text
          font={resolveHeartFontUrl()}
          position={[0, 0, 5]}
          fontSize={1.5}
          anchorX="center"
          anchorY="middle"
        >
          I love you!
          <meshStandardMaterial color={accentColor} />
        </Text>
      )}
    </>
  );
}

function PerformanceTracker({
  currentTier,
  onTierChange,
}: {
  currentTier: PerformanceTier;
  onTierChange: (tier: PerformanceTier) => void;
}) {
  const lowFpsAccumulatorRef = useRef(0);

  useFrame((_, delta) => {
    if (delta <= 0 || !Number.isFinite(delta)) return;

    const clampedDelta = Math.min(delta, MAX_TRACKED_DELTA_SECONDS);
    let fps = 1 / delta;

    if (typeof window !== 'undefined') {
      const mockFps = (window as FpsTestableWindow).__mockFps;
      if (mockFps !== undefined) {
        fps = mockFps;
      }
    }

    if (currentTier === 'low') return;

    if (fps < 30) {
      lowFpsAccumulatorRef.current += clampedDelta;
      if (lowFpsAccumulatorRef.current >= LOW_FPS_DOWNGRADE_SECONDS) {
        if (currentTier === 'high') {
          onTierChange('medium');
        } else if (currentTier === 'medium') {
          onTierChange('low');
        }
        lowFpsAccumulatorRef.current = 0;
      }
    } else {
      lowFpsAccumulatorRef.current = Math.max(
        0,
        lowFpsAccumulatorRef.current - clampedDelta * LOW_FPS_DECAY_RATE,
      );
    }
  });

  return null;
}

function SceneReadyNotifier({ onReady }: { onReady: () => void }) {
  useEffect(() => {
    onReady();
  }, [onReady]);

  return null;
}

export default function HeartScene({
  isContextLost = false,
  onContextLost,
  onContextRestored,
  scale,
  interacted,
  onInteract,
  isPaused = false,
  performanceTier,
  onTierChange,
  resetKey,
  onReady,
  primaryColor,
  secondaryColor,
  accentColor,
  lighting,
  scene3d,
  partner1Name,
  partner2Name,
  brideName,
  groomName,
  controlRef,
  onBrokenChange,
  onEasterEggChange,
}: HeartSceneProps) {
  const { scene3d: themeScene3d } = useTheme();
  const activeScene = scene3d ?? themeScene3d;
  const lightingPreset =
    LIGHTING_REGISTRY[activeScene.lighting] ?? LIGHTING_REGISTRY['candlelight-studio'];
  const backdropPreset =
    BACKDROP_REGISTRY[activeScene.backdrop] ?? BACKDROP_REGISTRY['starlight-noir'];
  const onContextLostRef = useRef(onContextLost);
  const onContextRestoredRef = useRef(onContextRestored);
  const canvasCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    onContextLostRef.current = onContextLost;
    onContextRestoredRef.current = onContextRestored;
  }, [onContextLost, onContextRestored]);

  useEffect(() => {
    return () => {
      canvasCleanupRef.current?.();
      canvasCleanupRef.current = null;
    };
  }, []);

  return (
    <Canvas
      className={isContextLost ? 'hidden' : undefined}
      style={isContextLost ? { display: 'none' } : undefined}
      camera={{ position: [0, 0, 15], fov: 50 }}
      dpr={TIER_DPR[performanceTier]}
      onCreated={({ gl }) => {
        canvasCleanupRef.current?.();
        canvasCleanupRef.current = null;

        const domElement = gl?.domElement;
        domElement?.setAttribute?.('aria-hidden', 'true');

        if (domElement && typeof domElement.addEventListener === 'function') {
          const handleContextLost = (event: Event) => {
            event.preventDefault();
            onContextLostRef.current?.();
          };
          const handleContextRestored = () => {
            onContextRestoredRef.current?.();
          };
          domElement.addEventListener('webglcontextlost', handleContextLost);
          domElement.addEventListener('webglcontextrestored', handleContextRestored);
          canvasCleanupRef.current = () => {
            domElement.removeEventListener('webglcontextlost', handleContextLost);
            domElement.removeEventListener('webglcontextrestored', handleContextRestored);
          };
        }
      }}
    >
      {!isContextLost && (
        <>
          <ambientLight
            color={lightingPreset.ambientColor}
            intensity={
              clampScene3dNumber(
                lighting?.ambientIntensity,
                SCENE3D_BOUNDS.lighting.ambientIntensity,
                0.8,
              ) * lightingPreset.ambientMultiplier
            }
          />
          <directionalLight
            color={lightingPreset.directionalColor}
            position={lightingPreset.directionalPosition}
            intensity={
              clampScene3dNumber(
                lighting?.directionalIntensity,
                SCENE3D_BOUNDS.lighting.directionalIntensity,
                1.6,
              ) * lightingPreset.directionalMultiplier
            }
          />
          <PerformanceTracker currentTier={performanceTier} onTierChange={onTierChange} />
          <Suspense fallback={null}>
            <Physics key={resetKey} gravity={[0, 0, 0]}>
              {performanceTier !== 'low' && backdropPreset.particleStyle !== 'none' && (
                <Sparkles
                  count={Math.min(backdropPreset.particleCount, TIER_SPARKLE_COUNT[performanceTier])}
                  color={backdropPreset.particleColor}
                  particleStyle={backdropPreset.particleStyle}
                  size={backdropPreset.particleSize}
                  isPaused={isPaused}
                />
              )}
              {performanceTier !== 'low' && (
                <Environment
                  key={`${lightingPreset.id}-${performanceTier}`}
                  frames={1}
                  resolution={TIER_ENVIRONMENT_RESOLUTION[performanceTier]}
                >
                  {lightingPreset.lightformers.map((lf, idx) => (
                    <Lightformer
                      key={`${lightingPreset.id}-${idx}`}
                      form={lf.form}
                      intensity={lf.intensity}
                      color={lf.color}
                      position={lf.position}
                      scale={lf.scale}
                    />
                  ))}
                </Environment>
              )}
              <PhysicsHeart
                scale={scale}
                interacted={interacted}
                onInteract={onInteract}
                isPaused={isPaused}
                performanceTier={performanceTier}
                primaryColor={primaryColor}
                secondaryColor={secondaryColor}
                accentColor={accentColor}
                assetPreset={activeScene.asset}
                animationPreset={activeScene.animation}
                partner1Name={partner1Name}
                partner2Name={partner2Name}
                brideName={brideName}
                groomName={groomName}
                controlRef={controlRef}
                onBrokenChange={onBrokenChange}
                onEasterEggChange={onEasterEggChange}
              />
              <ScreenBounds />
            </Physics>
            {performanceTier === 'high' && (
              <EffectComposer>
                <Bloom
                  mipmapBlur
                  intensity={lightingPreset.bloomIntensity}
                  luminanceThreshold={lightingPreset.bloomLuminanceThreshold}
                  luminanceSmoothing={0.9}
                />
              </EffectComposer>
            )}
            <SceneReadyNotifier onReady={onReady} />
          </Suspense>
        </>
      )}
    </Canvas>
  );
}
