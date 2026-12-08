import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Text } from '@react-three/drei';
import { useTheme } from '../../../components/ThemeProvider';
import type { Scene3DAssetId } from '@/lib/theme/scene3d';
import { resolveHeartFontUrl } from '../constants';
import { ASSET_REGISTRY, type BuiltAssetResult } from '../registry';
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

  const depth = extrusion?.depth ?? 1.3;
  const bevelEnabled = extrusion?.bevelEnabled ?? true;
  const baseBevelSegments = extrusion?.bevelSegments ?? 4;
  const bevelSegments = resolveTierBevelSegments(baseBevelSegments, performanceTier);
  const curveSegments = TIER_CURVE_SEGMENTS[performanceTier];
  const bevelThickness = extrusion?.bevelThickness ?? 0.25;
  const bevelSize = extrusion?.bevelSize ?? 0.18;

  const builtAsset = useMemo(() => {
    if (!enabled) return null;
    const preset = ASSET_REGISTRY[assetPreset] ?? ASSET_REGISTRY['extruded-heart'];
    return preset.build({
      depth,
      bevelEnabled,
      bevelSegments,
      bevelThickness,
      bevelSize,
      curveSegments,
    });
  }, [enabled, assetPreset, depth, bevelEnabled, bevelSegments, bevelThickness, bevelSize, curveSegments]);

  const usesClipping = Boolean(builtAsset?.parts.some((part) => part.clipSide !== undefined));
  const planeLeft = useMemo(() => new THREE.Plane(new THREE.Vector3(1, 0, 0), 0), []);
  const planeRight = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), []);

  const gold = useMemo(() => {
    if (!enabled) return null;
    return new THREE.MeshPhysicalMaterial({
      color: primaryColor,
      metalness,
      roughness,
      envMapIntensity,
      ...(usesClipping ? { clippingPlanes: [planeLeft], clipShadows: true } : {}),
    });
  }, [enabled, usesClipping, planeLeft, primaryColor, metalness, roughness, envMapIntensity]);

  const silver = useMemo(() => {
    if (!enabled) return null;
    return new THREE.MeshPhysicalMaterial({
      color: secondaryColor,
      metalness,
      roughness: roughness + 0.05,
      envMapIntensity,
      ...(usesClipping ? { clippingPlanes: [planeRight], clipShadows: true } : {}),
    });
  }, [enabled, usesClipping, planeRight, secondaryColor, metalness, roughness, envMapIntensity]);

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
    <group scale={scale} rotation={builtAsset.groupRotation}>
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
