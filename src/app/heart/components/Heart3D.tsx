import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Text } from '@react-three/drei';
import { useTheme } from '../../../components/ThemeProvider';
import { SCENE3D_BOUNDS, clampScene3dNumber } from '@/lib/scene3d';
import { resolveHeartFontUrl } from '../constants';
import type { PerformanceTier } from './HeartScene';

export interface Heart3DResources {
  geom: THREE.ExtrudeGeometry;
  gold: THREE.MeshPhysicalMaterial;
  silver: THREE.MeshPhysicalMaterial;
}

const TIER_CURVE_SEGMENTS: Record<PerformanceTier, number> = {
  high: 12,
  medium: 8,
  low: 6,
};

function resolveTierBevelSegments(baseBevelSegments: number, performanceTier: PerformanceTier): number {
  if (performanceTier === 'low') {
    return Math.min(baseBevelSegments, 1);
  }
  if (performanceTier === 'medium') {
    return Math.min(baseBevelSegments, 2);
  }
  return baseBevelSegments;
}

export function useHeart3DResources({
  primaryColor,
  secondaryColor,
  performanceTier = 'high',
  enabled = true,
}: {
  primaryColor: string;
  secondaryColor: string;
  performanceTier?: PerformanceTier;
  enabled?: boolean;
}): Heart3DResources | null {
  const { metalness = 1, roughness = 0.2, envMapIntensity = 1.2, extrusion } = useTheme();

  const safeMetalness = clampScene3dNumber(metalness, SCENE3D_BOUNDS.material.metalness, 1);
  const safeRoughness = clampScene3dNumber(roughness, SCENE3D_BOUNDS.material.roughness, 0.2);
  const safeSilverRoughness = clampScene3dNumber(
    safeRoughness + 0.05,
    SCENE3D_BOUNDS.material.roughness,
    0.25,
  );
  const safeEnvMapIntensity = clampScene3dNumber(
    envMapIntensity,
    SCENE3D_BOUNDS.material.envMapIntensity,
    1.2,
  );

  const depth = clampScene3dNumber(extrusion?.depth, SCENE3D_BOUNDS.extrusion.depth, 1.3);
  const bevelEnabled = extrusion?.bevelEnabled ?? true;
  const baseBevelSegments = clampScene3dNumber(
    extrusion?.bevelSegments,
    SCENE3D_BOUNDS.extrusion.bevelSegments,
    4,
    { integer: true },
  );
  const bevelSegments = resolveTierBevelSegments(baseBevelSegments, performanceTier);
  const curveSegments = TIER_CURVE_SEGMENTS[performanceTier];
  const bevelThickness = clampScene3dNumber(
    extrusion?.bevelThickness,
    SCENE3D_BOUNDS.extrusion.bevelThickness,
    0.25,
  );
  const bevelSize = clampScene3dNumber(
    extrusion?.bevelSize,
    SCENE3D_BOUNDS.extrusion.bevelSize,
    0.18,
  );

  const geom = useMemo(() => {
    if (!enabled) return null;
    const s = new THREE.Shape();
    s.moveTo(0, -1.4);
    s.bezierCurveTo(-1.6, -3.2, -4, -0.8, 0, 2.5);
    s.bezierCurveTo(4, -0.8, 1.6, -3.2, 0, -1.4);
    const g = new THREE.ExtrudeGeometry(s, {
      depth,
      bevelEnabled,
      bevelSegments,
      bevelThickness,
      bevelSize,
      curveSegments,
    });
    g.center();
    return g;
  }, [enabled, depth, bevelEnabled, bevelSegments, bevelThickness, bevelSize, curveSegments]);

  const planeLeft = useMemo(() => new THREE.Plane(new THREE.Vector3(1, 0, 0), 0), []);
  const planeRight = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), []);

  const gold = useMemo(() => {
    if (!enabled) return null;
    return new THREE.MeshPhysicalMaterial({
      color: primaryColor,
      metalness: safeMetalness,
      roughness: safeRoughness,
      envMapIntensity: safeEnvMapIntensity,
      clippingPlanes: [planeLeft],
      clipShadows: true,
    });
  }, [enabled, planeLeft, primaryColor, safeMetalness, safeRoughness, safeEnvMapIntensity]);

  const silver = useMemo(() => {
    if (!enabled) return null;
    return new THREE.MeshPhysicalMaterial({
      color: secondaryColor,
      metalness: safeMetalness,
      roughness: safeSilverRoughness,
      envMapIntensity: safeEnvMapIntensity,
      clippingPlanes: [planeRight],
      clipShadows: true,
    });
  }, [enabled, planeRight, secondaryColor, safeMetalness, safeSilverRoughness, safeEnvMapIntensity]);

  useEffect(() => {
    return () => {
      geom?.dispose?.();
    };
  }, [geom]);

  useEffect(() => {
    return () => {
      gold?.dispose?.();
    };
  }, [gold]);

  useEffect(() => {
    return () => {
      silver?.dispose?.();
    };
  }, [silver]);

  return useMemo(() => {
    if (!geom || !gold || !silver) return null;
    return { geom, gold, silver };
  }, [geom, gold, silver]);
}

export function Heart3D({
  scale,
  primaryColor,
  secondaryColor,
  partner1Name,
  partner2Name,
  brideName,
  groomName,
  shardSide,
  performanceTier = 'high',
  sharedResources,
}: {
  scale: number;
  primaryColor: string;
  secondaryColor: string;
  partner1Name?: string;
  partner2Name?: string;
  brideName?: string;
  groomName?: string;
  shardSide?: 'left' | 'right';
  performanceTier?: PerformanceTier;
  sharedResources?: Heart3DResources;
}) {
  const p1 = partner1Name || brideName || '';
  const p2 = partner2Name || groomName || '';
  const fontUrl = resolveHeartFontUrl();
  const { themeOutline } = useTheme();

  const ownedResources = useHeart3DResources({
    primaryColor,
    secondaryColor,
    performanceTier,
    enabled: !sharedResources,
  });

  const resources = sharedResources ?? ownedResources;
  if (!resources) return null;
  const { geom, gold, silver } = resources;

  return (
    <group scale={scale} rotation={[0, Math.PI, Math.PI]}>
      {(!shardSide || shardSide === 'left') && <mesh geometry={geom} material={gold} />}
      {(!shardSide || shardSide === 'right') && <mesh geometry={geom} material={silver} />}
      {(!shardSide || shardSide === 'left') && (
        <Text
          font={fontUrl}
          position={[-1, 0.1, 0.71]}
          fontSize={0.35}
          anchorX="center"
          anchorY="middle"
          outlineWidth={0.015}
          outlineColor={themeOutline}
        >
          {p1}
        </Text>
      )}
      {(!shardSide || shardSide === 'right') && (
        <Text
          font={fontUrl}
          position={[1, 0.1, 0.71]}
          fontSize={0.35}
          anchorX="center"
          anchorY="middle"
          outlineWidth={0.015}
          outlineColor={themeOutline}
        >
          {p2}
        </Text>
      )}
    </group>
  );
}
