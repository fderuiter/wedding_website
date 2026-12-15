import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Text } from '@react-three/drei';
import { useTheme } from '../../../components/ThemeProvider';
import { SCENE3D_BOUNDS, clampScene3dNumber } from '@/lib/scene3dRuntime';
import type { Scene3DAssetId } from '@/lib/theme/scene3d';
import { resolveHeartFontUrl } from '../constants';
import { ASSET_REGISTRY, type BuiltAssetResult } from '../registry/assets';
import type { PerformanceTier } from './HeartScene';

export interface Heart3DResources {
  builtAsset: BuiltAssetResult;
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
  assetPreset = 'extruded-heart',
  performanceTier = 'high',
  enabled = true,
}: {
  primaryColor: string;
  secondaryColor: string;
  assetPreset?: Scene3DAssetId;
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

  const preset = ASSET_REGISTRY[assetPreset] ?? ASSET_REGISTRY['extruded-heart'];
  const effectiveDepth = preset.supportsExtrusionDepth ? depth : undefined;
  const effectiveBevelEnabled = preset.supportsBevel ? bevelEnabled : undefined;
  const effectiveBevelSegments = preset.supportsBevel ? bevelSegments : undefined;
  const effectiveBevelThickness = preset.supportsBevel ? bevelThickness : undefined;
  const effectiveBevelSize = preset.supportsBevel ? bevelSize : undefined;

  const builtAsset = useMemo(() => {
    if (!enabled) return null;
    return preset.build({
      ...(effectiveDepth !== undefined ? { depth: effectiveDepth } : {}),
      ...(effectiveBevelEnabled !== undefined ? { bevelEnabled: effectiveBevelEnabled } : {}),
      ...(effectiveBevelSegments !== undefined ? { bevelSegments: effectiveBevelSegments } : {}),
      ...(effectiveBevelThickness !== undefined ? { bevelThickness: effectiveBevelThickness } : {}),
      ...(effectiveBevelSize !== undefined ? { bevelSize: effectiveBevelSize } : {}),
      curveSegments,
      performanceTier,
    });
  }, [
    enabled,
    preset,
    effectiveDepth,
    effectiveBevelEnabled,
    effectiveBevelSegments,
    effectiveBevelThickness,
    effectiveBevelSize,
    curveSegments,
    performanceTier,
  ]);

  const usesClipping = Boolean(builtAsset?.parts.some((part) => part.clipSide !== undefined));
  const planeLeft = useMemo(() => new THREE.Plane(new THREE.Vector3(1, 0, 0), 0), []);
  const planeRight = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), []);

  const gold = useMemo(() => {
    if (!enabled) return null;
    return new THREE.MeshPhysicalMaterial({
      color: primaryColor,
      metalness: safeMetalness,
      roughness: safeRoughness,
      envMapIntensity: safeEnvMapIntensity,
      ...(usesClipping ? { clippingPlanes: [planeLeft], clipShadows: true } : {}),
    });
  }, [enabled, usesClipping, planeLeft, primaryColor, safeMetalness, safeRoughness, safeEnvMapIntensity]);

  const silver = useMemo(() => {
    if (!enabled) return null;
    return new THREE.MeshPhysicalMaterial({
      color: secondaryColor,
      metalness: safeMetalness,
      roughness: safeSilverRoughness,
      envMapIntensity: safeEnvMapIntensity,
      ...(usesClipping ? { clippingPlanes: [planeRight], clipShadows: true } : {}),
    });
  }, [enabled, usesClipping, planeRight, secondaryColor, safeMetalness, safeSilverRoughness, safeEnvMapIntensity]);

  useEffect(() => {
    return () => {
      if (!builtAsset) return;
      for (const geom of builtAsset.disposables) {
        if (typeof geom?.dispose === 'function') {
          geom.dispose();
        }
      }
    };
  }, [builtAsset]);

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
    if (!builtAsset || !gold || !silver) return null;
    return { builtAsset, gold, silver };
  }, [builtAsset, gold, silver]);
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
  assetPreset = 'extruded-heart',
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
  assetPreset?: Scene3DAssetId;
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
    assetPreset,
    performanceTier,
    enabled: !sharedResources,
  });

  const resources = sharedResources ?? ownedResources;
  if (!resources) return null;
  const { builtAsset, gold, silver } = resources;

  const visibleParts = builtAsset.parts.filter((part) => {
    if (!shardSide) return true;
    return part.id === shardSide;
  });

  const [leftLabel, rightLabel] = builtAsset.labels;

  return (
    <group scale={scale}>
      <group rotation={builtAsset.groupRotation}>
        {visibleParts.map((part, idx) => {
          const material =
            part.clipSide === 'left' || (!part.clipSide && part.materialSlot === 'primary')
              ? gold
              : silver;

          return (
            <mesh
              key={`${assetPreset}-${part.id}-${idx}`}
              geometry={part.geometry}
              material={material}
              position={part.position}
              rotation={part.rotation}
            />
          );
        })}
      </group>
      {(!shardSide || shardSide === 'left') && (
        <Text
          font={fontUrl}
          position={leftLabel.position}
          fontSize={leftLabel.fontSize}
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
          position={rightLabel.position}
          fontSize={rightLabel.fontSize}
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
