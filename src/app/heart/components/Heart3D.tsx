import { useMemo } from 'react';
import * as THREE from 'three';
import { Text } from '@react-three/drei';
import { useTheme } from '../../../components/ThemeProvider';
import { SCENE3D_BOUNDS, clampScene3dNumber } from '@/lib/scene3d';
import { resolveHeartFontUrl } from '../constants';

export function Heart3D({
  scale,
  primaryColor,
  secondaryColor,
  partner1Name,
  partner2Name,
  brideName,
  groomName,
  shardSide
}: {
  scale: number;
  primaryColor: string;
  secondaryColor: string;
  partner1Name?: string;
  partner2Name?: string;
  brideName?: string;
  groomName?: string;
  shardSide?: 'left' | 'right';
}) {
  const p1 = partner1Name || brideName || '';
  const p2 = partner2Name || groomName || '';
  const fontUrl = resolveHeartFontUrl();
  const { themeOutline, metalness = 1, roughness = 0.2, envMapIntensity = 1.2, extrusion } = useTheme();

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
  const bevelSegments = clampScene3dNumber(
    extrusion?.bevelSegments,
    SCENE3D_BOUNDS.extrusion.bevelSegments,
    4,
    { integer: true },
  );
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
    });
    g.center();
    return g;
  }, [depth, bevelEnabled, bevelSegments, bevelThickness, bevelSize]);

  const planeLeft = useMemo(() => new THREE.Plane(new THREE.Vector3(1, 0, 0), 0), []);
  const planeRight = useMemo(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), []);

  const gold = useMemo(
    () =>
      new THREE.MeshPhysicalMaterial({
        color: primaryColor,
        metalness: safeMetalness,
        roughness: safeRoughness,
        envMapIntensity: safeEnvMapIntensity,
        clippingPlanes: [planeLeft],
        clipShadows: true,
      }),
    [planeLeft, primaryColor, safeMetalness, safeRoughness, safeEnvMapIntensity],
  );

  const silver = useMemo(
    () =>
      new THREE.MeshPhysicalMaterial({
        color: secondaryColor,
        metalness: safeMetalness,
        roughness: safeSilverRoughness,
        envMapIntensity: safeEnvMapIntensity,
        clippingPlanes: [planeRight],
        clipShadows: true,
      }),
    [planeRight, secondaryColor, safeMetalness, safeSilverRoughness, safeEnvMapIntensity],
  );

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
