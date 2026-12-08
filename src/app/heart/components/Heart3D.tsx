import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { Text } from '@react-three/drei';
import { useTheme } from '../../../components/ThemeProvider';
import type { Scene3DAssetId } from '@/lib/theme/scene3d';
import { resolveHeartFontUrl } from '../constants';
import { ASSET_REGISTRY } from '../registry';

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
}) {
  const p1 = partner1Name || brideName || '';
  const p2 = partner2Name || groomName || '';
  const fontUrl = resolveHeartFontUrl();
  const { themeOutline, metalness = 1, roughness = 0.2, envMapIntensity = 1.2, extrusion } = useTheme();

  const depth = extrusion?.depth ?? 1.3;
  const bevelEnabled = extrusion?.bevelEnabled ?? true;
  const bevelSegments = extrusion?.bevelSegments ?? 4;
  const bevelThickness = extrusion?.bevelThickness ?? 0.25;
  const bevelSize = extrusion?.bevelSize ?? 0.18;

  const builtAsset = useMemo(() => {
    const preset = ASSET_REGISTRY[assetPreset] ?? ASSET_REGISTRY['extruded-heart'];
    return preset.build({
      depth,
      bevelEnabled,
      bevelSegments,
      bevelThickness,
      bevelSize,
    });
  }, [assetPreset, depth, bevelEnabled, bevelSegments, bevelThickness, bevelSize]);

  useEffect(() => {
    return () => {
      for (const geom of builtAsset.disposables) {
        if (typeof geom?.dispose === 'function') {
          geom.dispose();
        }
      }
    };
  }, [builtAsset]);

  const planeLeft = useMemo(() => new THREE.Plane(new THREE.Vector3(1, 0, 0), 0), []);
  const planeRight = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), []);

  const materials = useMemo(() => {
    const goldClipped = new THREE.MeshPhysicalMaterial({
      color: primaryColor,
      metalness,
      roughness,
      envMapIntensity,
      clippingPlanes: [planeLeft],
      clipShadows: true,
    });
    const silverClipped = new THREE.MeshPhysicalMaterial({
      color: secondaryColor,
      metalness,
      roughness: roughness + 0.05,
      envMapIntensity,
      clippingPlanes: [planeRight],
      clipShadows: true,
    });
    const goldSolid = new THREE.MeshPhysicalMaterial({
      color: primaryColor,
      metalness,
      roughness,
      envMapIntensity,
    });
    const silverSolid = new THREE.MeshPhysicalMaterial({
      color: secondaryColor,
      metalness,
      roughness: roughness + 0.05,
      envMapIntensity,
    });
    return { goldClipped, silverClipped, goldSolid, silverSolid };
  }, [planeLeft, planeRight, primaryColor, secondaryColor, metalness, roughness, envMapIntensity]);

  useEffect(() => {
    return () => {
      Object.values(materials).forEach((mat) => {
        if (typeof mat?.dispose === 'function') {
          mat.dispose();
        }
      });
    };
  }, [materials]);

  const visibleParts = builtAsset.parts.filter((part) => {
    if (!shardSide) return true;
    return part.id === shardSide;
  });

  const [leftLabel, rightLabel] = builtAsset.labels;

  return (
    <group scale={scale} rotation={builtAsset.groupRotation}>
      {visibleParts.map((part, idx) => {
        const material =
          part.clipSide === 'left'
            ? materials.goldClipped
            : part.clipSide === 'right'
              ? materials.silverClipped
              : part.materialSlot === 'primary'
                ? materials.goldSolid
                : materials.silverSolid;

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
