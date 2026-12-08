import * as THREE from 'three';
import type { Scene3DAssetId } from '@/lib/theme/scene3d';
import type { ThemeExtrusion } from '@/components/ThemeProvider';

export const MAX_ASSET_TRIANGLES = 6000;

interface AssetPartSpec {
  id: 'left' | 'right' | 'center';
  geometry: THREE.BufferGeometry;
  materialSlot: 'primary' | 'secondary';
  position?: [number, number, number];
  rotation?: [number, number, number];
  clipSide?: 'left' | 'right';
}

interface AssetLabelPlacement {
  position: [number, number, number];
  fontSize: number;
  side: 'left' | 'right';
}

export interface BuiltAssetResult {
  parts: AssetPartSpec[];
  groupRotation: [number, number, number];
  labels: [AssetLabelPlacement, AssetLabelPlacement];
  disposables: THREE.BufferGeometry[];
}

type AssetBuildOptions = ThemeExtrusion & {
  curveSegments?: number;
};

interface AssetPresetDefinition {
  id: Scene3DAssetId;
  label: string;
  description: string;
  breakable: boolean;
  geometryType: 'ExtrudeGeometry' | 'TubeGeometry' | 'LatheGeometry';
  build: (extrusion?: AssetBuildOptions) => BuiltAssetResult;
}

function countGeometryTriangles(geometry: THREE.BufferGeometry): number {
  const index = geometry.getIndex();
  if (index) {
    return Math.floor(index.count / 3);
  }
  const pos = geometry.getAttribute('position');
  if (!pos) return 0;
  return Math.floor(pos.count / 3);
}

export function countAssetTriangles(result: BuiltAssetResult): number {
  return result.parts.reduce((total, part) => total + countGeometryTriangles(part.geometry), 0);
}

function buildExtrudedHeart(extrusion?: AssetBuildOptions): BuiltAssetResult {
  const depth = extrusion?.depth ?? 1.3;
  const bevelEnabled = extrusion?.bevelEnabled ?? true;
  const bevelSegments = Math.min(extrusion?.bevelSegments ?? 4, 4);
  const bevelThickness = extrusion?.bevelThickness ?? 0.25;
  const bevelSize = extrusion?.bevelSize ?? 0.18;
  const curveSegments = extrusion?.curveSegments;

  const shape = new THREE.Shape();
  shape.moveTo(0, -1.4);
  shape.bezierCurveTo(-1.6, -3.2, -4, -0.8, 0, 2.5);
  shape.bezierCurveTo(4, -0.8, 1.6, -3.2, 0, -1.4);

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled,
    bevelSegments,
    bevelThickness,
    bevelSize,
    ...(curveSegments !== undefined ? { curveSegments } : {}),
  });
  geom.center();

  return {
    parts: [
      { id: 'left', geometry: geom, materialSlot: 'primary', clipSide: 'left' },
      { id: 'right', geometry: geom, materialSlot: 'secondary', clipSide: 'right' },
    ],
    groupRotation: [0, Math.PI, Math.PI],
    labels: [
      { position: [-1, 0.1, 0.71], fontSize: 0.35, side: 'left' },
      { position: [1, 0.1, 0.71], fontSize: 0.35, side: 'right' },
    ],
    disposables: [geom],
  };
}

function buildInterlockedRings(): BuiltAssetResult {
  const radius = 1.65;
  const tubeRadius = 0.24;
  const pointCount = 24;
  const circlePoints: THREE.Vector3[] = [];
  for (let i = 0; i < pointCount; i++) {
    const angle = (i / pointCount) * Math.PI * 2;
    circlePoints.push(new THREE.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0));
  }
  const curve = new THREE.CatmullRomCurve3(circlePoints, true);
  const ringGeom = new THREE.TubeGeometry(curve, 40, tubeRadius, 12, true);

  return {
    parts: [
      {
        id: 'left',
        geometry: ringGeom,
        materialSlot: 'primary',
        position: [-0.82, 0.1, 0],
        rotation: [0.35, 0.45, 0.12],
      },
      {
        id: 'right',
        geometry: ringGeom,
        materialSlot: 'secondary',
        position: [0.82, -0.1, 0],
        rotation: [-0.45, -0.35, -0.15],
      },
    ],
    groupRotation: [0, 0, 0],
    labels: [
      { position: [-0.95, 0.15, 0.85], fontSize: 0.34, side: 'left' },
      { position: [0.95, -0.15, 0.85], fontSize: 0.34, side: 'right' },
    ],
    disposables: [ringGeom],
  };
}

function buildFloralCrest(extrusion?: ThemeExtrusion): BuiltAssetResult {
  const petals = 8;
  const outerRadius = 2.35;
  const innerRadius = 1.45;
  const shape = new THREE.Shape();

  for (let i = 0; i < petals; i++) {
    const startAngle = (i / petals) * Math.PI * 2;
    const midAngle = ((i + 0.5) / petals) * Math.PI * 2;
    const endAngle = ((i + 1) / petals) * Math.PI * 2;

    const sx = Math.cos(startAngle) * innerRadius;
    const sy = Math.sin(startAngle) * innerRadius;
    const cx = Math.cos(midAngle) * (outerRadius + 0.45);
    const cy = Math.sin(midAngle) * (outerRadius + 0.45);
    const ex = Math.cos(endAngle) * innerRadius;
    const ey = Math.sin(endAngle) * innerRadius;

    if (i === 0) {
      shape.moveTo(sx, sy);
    }
    shape.quadraticCurveTo(cx, cy, ex, ey);
  }
  shape.closePath();

  const outerGeom = new THREE.ExtrudeGeometry(shape, {
    depth: Math.min(extrusion?.depth ?? 0.65, 0.8),
    bevelEnabled: true,
    bevelSegments: 2,
    bevelThickness: 0.16,
    bevelSize: 0.12,
    curveSegments: 8,
  });
  outerGeom.center();

  const innerCircle = new THREE.Shape();
  innerCircle.absarc(0, 0, 1.25, 0, Math.PI * 2, false);
  const centerGeom = new THREE.ExtrudeGeometry(innerCircle, {
    depth: 0.9,
    bevelEnabled: true,
    bevelSegments: 2,
    bevelThickness: 0.12,
    bevelSize: 0.08,
    curveSegments: 20,
  });
  centerGeom.center();

  return {
    parts: [
      { id: 'center', geometry: outerGeom, materialSlot: 'primary' },
      { id: 'center', geometry: centerGeom, materialSlot: 'secondary', position: [0, 0, 0.12] },
    ],
    groupRotation: [0, 0, 0],
    labels: [
      { position: [0, 0.38, 0.72], fontSize: 0.34, side: 'left' },
      { position: [0, -0.38, 0.72], fontSize: 0.34, side: 'right' },
    ],
    disposables: [outerGeom, centerGeom],
  };
}

function buildMonogramMedallion(extrusion?: ThemeExtrusion): BuiltAssetResult {
  const discShape = new THREE.Shape();
  discShape.absarc(0, 0, 2.2, 0, Math.PI * 2, false);

  const discGeom = new THREE.ExtrudeGeometry(discShape, {
    depth: Math.min(extrusion?.depth ?? 0.5, 0.65),
    bevelEnabled: true,
    bevelSegments: 2,
    bevelThickness: 0.14,
    bevelSize: 0.12,
    curveSegments: 28,
  });
  discGeom.center();

  const rimShape = new THREE.Shape();
  rimShape.absarc(0, 0, 2.42, 0, Math.PI * 2, false);
  const rimHole = new THREE.Path();
  rimHole.absarc(0, 0, 2.02, 0, Math.PI * 2, true);
  rimShape.holes.push(rimHole);

  const rimGeom = new THREE.ExtrudeGeometry(rimShape, {
    depth: 0.72,
    bevelEnabled: true,
    bevelSegments: 2,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    curveSegments: 28,
  });
  rimGeom.center();

  return {
    parts: [
      { id: 'center', geometry: discGeom, materialSlot: 'primary' },
      { id: 'center', geometry: rimGeom, materialSlot: 'secondary' },
    ],
    groupRotation: [0, 0, 0],
    labels: [
      { position: [0, 0.42, 0.56], fontSize: 0.38, side: 'left' },
      { position: [0, -0.42, 0.56], fontSize: 0.38, side: 'right' },
    ],
    disposables: [discGeom, rimGeom],
  };
}

function buildChampagneFlutes(): BuiltAssetResult {
  const profile: THREE.Vector2[] = [
    new THREE.Vector2(0.01, -2.1),
    new THREE.Vector2(0.68, -2.1),
    new THREE.Vector2(0.62, -1.96),
    new THREE.Vector2(0.11, -1.82),
    new THREE.Vector2(0.08, -0.45),
    new THREE.Vector2(0.15, -0.2),
    new THREE.Vector2(0.42, 0.25),
    new THREE.Vector2(0.55, 1.05),
    new THREE.Vector2(0.52, 1.9),
    new THREE.Vector2(0.46, 2.15),
    new THREE.Vector2(0.41, 2.15),
    new THREE.Vector2(0.46, 1.85),
    new THREE.Vector2(0.32, 0.3),
    new THREE.Vector2(0.01, -0.1),
  ];

  const fluteGeom = new THREE.LatheGeometry(profile, 20);
  fluteGeom.center();

  return {
    parts: [
      {
        id: 'left',
        geometry: fluteGeom,
        materialSlot: 'primary',
        position: [-0.85, 0, 0],
        rotation: [0, 0, -0.18],
      },
      {
        id: 'right',
        geometry: fluteGeom,
        materialSlot: 'secondary',
        position: [0.85, 0, 0],
        rotation: [0, 0, 0.18],
      },
    ],
    groupRotation: [0, 0, 0],
    labels: [
      { position: [-1.05, 0.4, 0.72], fontSize: 0.3, side: 'left' },
      { position: [1.05, 0.4, 0.72], fontSize: 0.3, side: 'right' },
    ],
    disposables: [fluteGeom],
  };
}

export const ASSET_REGISTRY: Record<Scene3DAssetId, AssetPresetDefinition> = {
  'extruded-heart': {
    id: 'extruded-heart',
    label: 'Extruded Heart',
    description: 'Sculpted dual-tone heart with break-apart shards.',
    breakable: true,
    geometryType: 'ExtrudeGeometry',
    build: buildExtrudedHeart,
  },
  'interlocked-rings': {
    id: 'interlocked-rings',
    label: 'Interlocked Rings',
    description: 'Twin metallic bands symbolizing eternal union.',
    breakable: true,
    geometryType: 'TubeGeometry',
    build: buildInterlockedRings,
  },
  'floral-crest': {
    id: 'floral-crest',
    label: 'Floral Crest',
    description: 'Scalloped botanical medallion in layered relief.',
    breakable: false,
    geometryType: 'ExtrudeGeometry',
    build: buildFloralCrest,
  },
  'monogram-medallion': {
    id: 'monogram-medallion',
    label: 'Monogram Medallion',
    description: 'Architectural wax-seal disc with framed rim.',
    breakable: false,
    geometryType: 'ExtrudeGeometry',
    build: buildMonogramMedallion,
  },
  'champagne-flutes': {
    id: 'champagne-flutes',
    label: 'Champagne Flutes',
    description: 'Toasting crystal flutes turned on a procedural lathe.',
    breakable: true,
    geometryType: 'LatheGeometry',
    build: buildChampagneFlutes,
  },
};

export const ASSET_PRESET_LIST: AssetPresetDefinition[] = Object.values(ASSET_REGISTRY);
