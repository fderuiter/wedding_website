import { useEffect, useRef, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { Points, PointMaterial } from '@react-three/drei';
import * as THREE from 'three';
import { inSphere } from '../../../utils/math';
import { useReducedMotion } from '../../../hooks/useReducedMotion';
import { useTheme } from '../../../components/ThemeProvider';
import { MAX_PARTICLE_COUNT, type ParticleStyle } from '../registry';

export function Sparkles({
  count = 200,
  color,
  isPaused = false,
  particleStyle = 'sparkles',
  size = 0.1,
}: {
  count?: number;
  color?: string;
  isPaused?: boolean;
  particleStyle?: ParticleStyle;
  size?: number;
}) {
  const reduceMotion = useReducedMotion();
  const { themeAccent } = useTheme();
  const activeColor = color || themeAccent;
  const clampedCount = Math.min(Math.max(0, Math.floor(count)), MAX_PARTICLE_COUNT);
  const pointsRef = useRef<THREE.Points>(null!);
  const positions = useMemo(
    () => inSphere(new Float32Array(clampedCount * 3), { radius: 10 }) as Float32Array,
    [clampedCount],
  );

  useEffect(() => {
    const points = pointsRef.current;
    return () => {
      if (!points) return;
      if (typeof points.geometry?.dispose === 'function') {
        points.geometry.dispose();
      }
      if (Array.isArray(points.material)) {
        for (const mat of points.material) {
          if (typeof mat?.dispose === 'function') {
            mat.dispose();
          }
        }
      } else if (typeof points.material?.dispose === 'function') {
        points.material.dispose();
      }
    };
  }, [clampedCount, particleStyle]);

  useFrame((state, delta) => {
    if (!pointsRef.current || reduceMotion || isPaused || particleStyle === 'none') {
      return;
    }

    const dt = Math.min(delta, 0.05);
    if (particleStyle === 'sparkles') {
      pointsRef.current.rotation.y += 0.001;
      return;
    }

    const posAttr = pointsRef.current.geometry?.getAttribute?.('position') as
      | THREE.BufferAttribute
      | undefined;
    if (!posAttr?.array) {
      pointsRef.current.rotation.y += 0.0008;
      return;
    }

    const arr = posAttr.array as Float32Array;
    const elapsed = state?.clock?.getElapsedTime?.() ?? 0;

    if (particleStyle === 'falling-petals') {
      for (let i = 0; i < clampedCount; i++) {
        const idx = i * 3;
        arr[idx] += Math.sin(elapsed * 0.9 + i) * 0.18 * dt;
        arr[idx + 1] -= (0.45 + (i % 5) * 0.08) * dt;
        if (arr[idx + 1] < -10) {
          arr[idx + 1] = 10;
        }
      }
      posAttr.needsUpdate = true;
    } else if (particleStyle === 'rising-embers') {
      for (let i = 0; i < clampedCount; i++) {
        const idx = i * 3;
        arr[idx] += Math.cos(elapsed * 1.1 + i) * 0.14 * dt;
        arr[idx + 1] += (0.55 + (i % 4) * 0.1) * dt;
        if (arr[idx + 1] > 10) {
          arr[idx + 1] = -10;
        }
      }
      posAttr.needsUpdate = true;
    }
  });

  if (particleStyle === 'none' || clampedCount === 0) {
    return null;
  }

  return (
    <Points
      key={`${clampedCount}-${particleStyle}`}
      ref={pointsRef}
      positions={positions}
      stride={3}
      frustumCulled={false}
    >
      <PointMaterial
        transparent
        color={activeColor}
        size={size}
        sizeAttenuation={true}
        depthWrite={false}
      />
    </Points>
  );
}
