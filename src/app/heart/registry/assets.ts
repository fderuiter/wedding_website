import * as THREE from 'three';
import type { Scene3DAssetId } from '@/lib/theme/scene3d';
import type { ThemeExtrusion } from '@/components/ThemeProvider';
import type { PerformanceTier } from '../components/HeartScene';
import { ASSET_METADATA_REGISTRY, type AssetPresetMetadata } from './assetMetadata';

interface AssetPartSpec {
  id: 'left' | 'right' | 'center';
  geometry: THREE.BufferGeometry;
  materialSlot: 'primary' | 'secondary';
  position?: [number, number, number];
  rotation?: [number, number, number];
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

type AssetBuildOptions = Partial<ThemeExtrusion> & {
  curveSegments?: number;
  performanceTier?: PerformanceTier;
};

interface AssetPresetDefinition extends AssetPresetMetadata {
  build: (extrusion?: AssetBuildOptions) => BuiltAssetResult;
}

const TIER_BEVEL_SEGMENTS_CAP: Record<PerformanceTier, number> = {
  high: 4,
  medium: 2,
  low: 1,
};

const TIER_HEART_CURVE_SEGMENTS: Record<PerformanceTier, number> = {
  high: 12,
  medium: 8,
  low: 6,
};

const TIER_RING_SEGMENTS: Record<
  PerformanceTier,
  { tubularSegments: number; radialSegments: number }
> = {
  high: { tubularSegments: 40, radialSegments: 12 },
  medium: { tubularSegments: 28, radialSegments: 8 },
  low: { tubularSegments: 18, radialSegments: 6 },
};

const TIER_FLORAL_CURVE_SEGMENTS: Record<PerformanceTier, { outer: number; inner: number }> = {
  high: { outer: 8, inner: 20 },
  medium: { outer: 5, inner: 14 },
  low: { outer: 3, inner: 8 },
};

const TIER_MEDALLION_CURVE_SEGMENTS: Record<PerformanceTier, number> = {
  high: 28,
  medium: 18,
  low: 12,
};

const TIER_FLUTE_LATHE_SEGMENTS: Record<PerformanceTier, number> = {
  high: 20,
  medium: 14,
  low: 10,
};

function resolveTierCurveSegments(
  tierTarget: number,
  tier: PerformanceTier,
  requestedCurveSegments?: number,
): number {
  if (requestedCurveSegments === undefined) {
    return tierTarget;
  }
  const tierReference = TIER_HEART_CURVE_SEGMENTS[tier];
  const scale = Math.min(1, Math.max(0.25, requestedCurveSegments / tierReference));
  return Math.max(2, Math.round(tierTarget * scale));
}

const LABEL_SURFACE_CLEARANCE = 0.06;

function computeExtrudedFrontZ(
  depth: number,
  bevelEnabled: boolean,
  bevelThickness: number,
  offsetZ = 0,
): number {
  return depth / 2 + (bevelEnabled ? bevelThickness : 0) + offsetZ;
}

const SPLIT_PLANE_EPSILON = 1e-5;
const SEAM_KEY_SCALE = 1e4;

interface SplitVertex {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  u: number;
  v: number;
}

type SplitTriangle = [SplitVertex, SplitVertex, SplitVertex];

function interpolateVertexOnXPlane(a: SplitVertex, b: SplitVertex, t: number): SplitVertex {
  const nx = a.nx + t * (b.nx - a.nx);
  const ny = a.ny + t * (b.ny - a.ny);
  const nz = a.nz + t * (b.nz - a.nz);
  const normalLen = Math.hypot(nx, ny, nz);

  return {
    x: 0,
    y: a.y + t * (b.y - a.y),
    z: a.z + t * (b.z - a.z),
    nx: normalLen > SPLIT_PLANE_EPSILON ? nx / normalLen : 0,
    ny: normalLen > SPLIT_PLANE_EPSILON ? ny / normalLen : 0,
    nz: normalLen > SPLIT_PLANE_EPSILON ? nz / normalLen : 1,
    u: a.u + t * (b.u - a.u),
    v: a.v + t * (b.v - a.v),
  };
}

function snapVertexToXPlane(vertex: SplitVertex): SplitVertex {
  return Math.abs(vertex.x) <= SPLIT_PLANE_EPSILON ? { ...vertex, x: 0 } : vertex;
}

function clipTriangleAgainstXPlane(tri: SplitTriangle, keepLeft: boolean): SplitVertex[] {
  const result: SplitVertex[] = [];
  const isInside = (vertex: SplitVertex) =>
    keepLeft ? vertex.x <= SPLIT_PLANE_EPSILON : vertex.x >= -SPLIT_PLANE_EPSILON;

  for (let i = 0; i < 3; i++) {
    const current = tri[i];
    const previous = tri[(i + 2) % 3];
    const currentInside = isInside(current);
    const previousInside = isInside(previous);

    if (currentInside !== previousInside) {
      const dx = current.x - previous.x;
      if (Math.abs(dx) > SPLIT_PLANE_EPSILON) {
        const t = Math.min(1, Math.max(0, -previous.x / dx));
        result.push(interpolateVertexOnXPlane(previous, current, t));
      }
    }

    if (currentInside) {
      result.push(snapVertexToXPlane(current));
    }
  }

  return result;
}

function quantizeSeamPoint(y: number, z: number): string {
  return `${Math.round(y * SEAM_KEY_SCALE)},${Math.round(z * SEAM_KEY_SCALE)}`;
}

function buildBufferGeometryFromTriangles(
  triangles: SplitTriangle[],
  hasNormals: boolean,
  hasUvs: boolean,
): THREE.BufferGeometry {
  const vertexCount = triangles.length * 3;
  const positions = new Float32Array(vertexCount * 3);
  const normals = hasNormals ? new Float32Array(vertexCount * 3) : null;
  const uvs = hasUvs ? new Float32Array(vertexCount * 2) : null;

  let posOffset = 0;
  let uvOffset = 0;

  for (const [v0, v1, v2] of triangles) {
    for (const vertex of [v0, v1, v2]) {
      positions[posOffset] = vertex.x;
      positions[posOffset + 1] = vertex.y;
      positions[posOffset + 2] = vertex.z;
      if (normals) {
        normals[posOffset] = vertex.nx;
        normals[posOffset + 1] = vertex.ny;
        normals[posOffset + 2] = vertex.nz;
      }
      posOffset += 3;

      if (uvs) {
        uvs[uvOffset] = vertex.u;
        uvs[uvOffset + 1] = vertex.v;
        uvOffset += 2;
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (normals) {
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  }
  if (uvs) {
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  }
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function splitGeometryAlongXPlane(
  source: THREE.BufferGeometry,
): [THREE.BufferGeometry, THREE.BufferGeometry] {
  const positionAttr =
    typeof source.getAttribute === 'function' ? source.getAttribute('position') : undefined;
  if (!positionAttr || positionAttr.count < 3) {
    return [new THREE.BufferGeometry(), new THREE.BufferGeometry()];
  }

  const normalAttr = source.getAttribute('normal');
  const uvAttr = source.getAttribute('uv');
  const indexAttr = typeof source.getIndex === 'function' ? source.getIndex() : null;
  const hasNormals = Boolean(normalAttr);
  const hasUvs = Boolean(uvAttr);

  const readVertex = (vertexIndex: number): SplitVertex => ({
    x: positionAttr.getX(vertexIndex),
    y: positionAttr.getY(vertexIndex),
    z: positionAttr.getZ(vertexIndex),
    nx: normalAttr ? normalAttr.getX(vertexIndex) : 0,
    ny: normalAttr ? normalAttr.getY(vertexIndex) : 0,
    nz: normalAttr ? normalAttr.getZ(vertexIndex) : 1,
    u: uvAttr ? uvAttr.getX(vertexIndex) : 0,
    v: uvAttr ? uvAttr.getY(vertexIndex) : 0,
  });

  const leftTriangles: SplitTriangle[] = [];
  const rightTriangles: SplitTriangle[] = [];
  const triangleCount = indexAttr
    ? Math.floor(indexAttr.count / 3)
    : Math.floor(positionAttr.count / 3);

  for (let i = 0; i < triangleCount; i++) {
    const i0 = indexAttr ? indexAttr.getX(i * 3) : i * 3;
    const i1 = indexAttr ? indexAttr.getX(i * 3 + 1) : i * 3 + 1;
    const i2 = indexAttr ? indexAttr.getX(i * 3 + 2) : i * 3 + 2;
    const tri: SplitTriangle = [readVertex(i0), readVertex(i1), readVertex(i2)];

    const hasNegative =
      tri[0].x < -SPLIT_PLANE_EPSILON ||
      tri[1].x < -SPLIT_PLANE_EPSILON ||
      tri[2].x < -SPLIT_PLANE_EPSILON;
    const hasPositive =
      tri[0].x > SPLIT_PLANE_EPSILON ||
      tri[1].x > SPLIT_PLANE_EPSILON ||
      tri[2].x > SPLIT_PLANE_EPSILON;

    if (!hasNegative && !hasPositive) {
      continue;
    }

    if (!hasPositive) {
      leftTriangles.push([
        snapVertexToXPlane(tri[0]),
        snapVertexToXPlane(tri[1]),
        snapVertexToXPlane(tri[2]),
      ]);
    } else if (!hasNegative) {
      rightTriangles.push([
        snapVertexToXPlane(tri[0]),
        snapVertexToXPlane(tri[1]),
        snapVertexToXPlane(tri[2]),
      ]);
    } else {
      const leftPoly = clipTriangleAgainstXPlane(tri, true);
      for (let j = 1; j + 1 < leftPoly.length; j++) {
        leftTriangles.push([leftPoly[0], leftPoly[j], leftPoly[j + 1]]);
      }

      const rightPoly = clipTriangleAgainstXPlane(tri, false);
      for (let j = 1; j + 1 < rightPoly.length; j++) {
        rightTriangles.push([rightPoly[0], rightPoly[j], rightPoly[j + 1]]);
      }
    }
  }

  // Extract the open boundary loop on x = 0 from the left half by cancelling
  // opposing interior half-edges, then cap both halves with outward normals.
  const seamEdges = new Map<string, { a: SplitVertex; b: SplitVertex; count: number }>();
  for (const tri of leftTriangles) {
    for (let edge = 0; edge < 3; edge++) {
      const a = tri[edge];
      const b = tri[(edge + 1) % 3];
      if (Math.abs(a.x) <= SPLIT_PLANE_EPSILON && Math.abs(b.x) <= SPLIT_PLANE_EPSILON) {
        const keyA = quantizeSeamPoint(a.y, a.z);
        const keyB = quantizeSeamPoint(b.y, b.z);
        if (keyA === keyB) continue;

        const reverseKey = `${keyB}|${keyA}`;
        const reverseEntry = seamEdges.get(reverseKey);
        if (reverseEntry && reverseEntry.count > 0) {
          reverseEntry.count -= 1;
          if (reverseEntry.count === 0) {
            seamEdges.delete(reverseKey);
          }
        } else {
          const forwardKey = `${keyA}|${keyB}`;
          const existing = seamEdges.get(forwardKey);
          if (existing) {
            existing.count += 1;
          } else {
            seamEdges.set(forwardKey, { a, b, count: 1 });
          }
        }
      }
    }
  }

  const boundaryEdges = Array.from(seamEdges.values());
  if (boundaryEdges.length >= 3) {
    let sumY = 0;
    let sumZ = 0;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (const { a, b } of boundaryEdges) {
      sumY += a.y + b.y;
      sumZ += a.z + b.z;
      minY = Math.min(minY, a.y, b.y);
      maxY = Math.max(maxY, a.y, b.y);
      minZ = Math.min(minZ, a.z, b.z);
      maxZ = Math.max(maxZ, a.z, b.z);
    }

    const centerY = sumY / (boundaryEdges.length * 2);
    const centerZ = sumZ / (boundaryEdges.length * 2);
    const spanY = Math.max(maxY - minY, SPLIT_PLANE_EPSILON);
    const spanZ = Math.max(maxZ - minZ, SPLIT_PLANE_EPSILON);

    const makeCapVertex = (y: number, z: number, nx: number): SplitVertex => ({
      x: 0,
      y,
      z,
      nx,
      ny: 0,
      nz: 0,
      u: (z - minZ) / spanZ,
      v: (y - minY) / spanY,
    });

    const leftCenter = makeCapVertex(centerY, centerZ, 1);
    const rightCenter = makeCapVertex(centerY, centerZ, -1);

    for (const { a, b } of boundaryEdges) {
      const leftA = makeCapVertex(a.y, a.z, 1);
      const leftB = makeCapVertex(b.y, b.z, 1);
      leftTriangles.push([leftB, leftA, leftCenter]);

      const rightA = makeCapVertex(a.y, a.z, -1);
      const rightB = makeCapVertex(b.y, b.z, -1);
      rightTriangles.push([rightA, rightB, rightCenter]);
    }
  }

  return [
    buildBufferGeometryFromTriangles(leftTriangles, hasNormals, hasUvs),
    buildBufferGeometryFromTriangles(rightTriangles, hasNormals, hasUvs),
  ];
}

function buildExtrudedHeart(extrusion?: AssetBuildOptions): BuiltAssetResult {
  const tier: PerformanceTier = extrusion?.performanceTier ?? 'high';
  const depth = extrusion?.depth ?? 1.3;
  const bevelEnabled = extrusion?.bevelEnabled ?? true;
  const bevelCap = TIER_BEVEL_SEGMENTS_CAP[tier];
  const bevelSegments = Math.min(extrusion?.bevelSegments ?? bevelCap, bevelCap);
  const bevelThickness = extrusion?.bevelThickness ?? 0.25;
  const bevelSize = extrusion?.bevelSize ?? 0.18;
  const curveSegments = Math.min(
    extrusion?.curveSegments ?? TIER_HEART_CURVE_SEGMENTS[tier],
    TIER_HEART_CURVE_SEGMENTS[tier],
  );

  const shape = new THREE.Shape();
  shape.moveTo(0, -1.4);
  shape.bezierCurveTo(-1.6, -3.2, -4, -0.8, 0, 2.5);
  shape.bezierCurveTo(4, -0.8, 1.6, -3.2, 0, -1.4);

  const fullGeom = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled,
    bevelSegments,
    bevelThickness,
    bevelSize,
    curveSegments,
  });
  fullGeom.center();
  const [leftGeom, rightGeom] = splitGeometryAlongXPlane(fullGeom);
  fullGeom.dispose();

  const labelZ =
    computeExtrudedFrontZ(depth, bevelEnabled, bevelThickness) + LABEL_SURFACE_CLEARANCE;

  return {
    parts: [
      { id: 'left', geometry: leftGeom, materialSlot: 'primary' },
      { id: 'right', geometry: rightGeom, materialSlot: 'secondary' },
    ],
    groupRotation: [0, Math.PI, Math.PI],
    labels: [
      { position: [-1, 0.1, labelZ], fontSize: 0.35, side: 'left' },
      { position: [1, 0.1, labelZ], fontSize: 0.35, side: 'right' },
    ],
    disposables: [leftGeom, rightGeom],
  };
}

function buildInterlockedRings(options?: AssetBuildOptions): BuiltAssetResult {
  const tier: PerformanceTier = options?.performanceTier ?? 'high';
  const { tubularSegments, radialSegments } = TIER_RING_SEGMENTS[tier];
  const radius = 1.65;
  const tubeRadius = 0.24;
  const pointCount = 24;
  const circlePoints: THREE.Vector3[] = [];
  for (let i = 0; i < pointCount; i++) {
    const angle = (i / pointCount) * Math.PI * 2;
    circlePoints.push(new THREE.Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0));
  }
  const curve = new THREE.CatmullRomCurve3(circlePoints, true);
  const ringGeom = new THREE.TubeGeometry(curve, tubularSegments, tubeRadius, radialSegments, true);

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

function buildFloralCrest(extrusion?: AssetBuildOptions): BuiltAssetResult {
  const tier: PerformanceTier = extrusion?.performanceTier ?? 'high';
  const baseDepth = extrusion?.depth ?? 1.3;
  const outerDepth = Math.min(Math.max(baseDepth * 0.5, 0.25), 1.5);
  const centerDepth = outerDepth + 0.25;
  const bevelEnabled = extrusion?.bevelEnabled ?? true;
  const bevelCap = TIER_BEVEL_SEGMENTS_CAP[tier];
  const bevelSegments = Math.min(extrusion?.bevelSegments ?? 2, bevelCap);
  const outerBevelThickness = Math.min(Math.max((extrusion?.bevelThickness ?? 0.25) * 0.64, 0), 0.4);
  const centerBevelThickness = outerBevelThickness * 0.75;
  const outerBevelSize = Math.min(Math.max((extrusion?.bevelSize ?? 0.18) * (2 / 3), 0), 0.34);
  const centerBevelSize = outerBevelSize * (2 / 3);
  const floralCurveBudget = TIER_FLORAL_CURVE_SEGMENTS[tier];
  const outerCurveSegments = resolveTierCurveSegments(
    floralCurveBudget.outer,
    tier,
    extrusion?.curveSegments,
  );
  const innerCurveSegments = resolveTierCurveSegments(
    floralCurveBudget.inner,
    tier,
    extrusion?.curveSegments,
  );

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
    depth: outerDepth,
    bevelEnabled,
    bevelSegments,
    bevelThickness: outerBevelThickness,
    bevelSize: outerBevelSize,
    curveSegments: outerCurveSegments,
  });
  outerGeom.center();

  const innerCircle = new THREE.Shape();
  innerCircle.absarc(0, 0, 1.25, 0, Math.PI * 2, false);
  const centerGeom = new THREE.ExtrudeGeometry(innerCircle, {
    depth: centerDepth,
    bevelEnabled,
    bevelSegments,
    bevelThickness: centerBevelThickness,
    bevelSize: centerBevelSize,
    curveSegments: innerCurveSegments,
  });
  centerGeom.center();
  const labelZ =
    Math.max(
      computeExtrudedFrontZ(outerDepth, bevelEnabled, outerBevelThickness),
      computeExtrudedFrontZ(centerDepth, bevelEnabled, centerBevelThickness, 0.12),
    ) + LABEL_SURFACE_CLEARANCE;

  return {
    parts: [
      { id: 'center', geometry: outerGeom, materialSlot: 'primary' },
      { id: 'center', geometry: centerGeom, materialSlot: 'secondary', position: [0, 0, 0.12] },
    ],
    groupRotation: [0, 0, 0],
    labels: [
      { position: [0, 0.38, labelZ], fontSize: 0.34, side: 'left' },
      { position: [0, -0.38, labelZ], fontSize: 0.34, side: 'right' },
    ],
    disposables: [outerGeom, centerGeom],
  };
}

function buildMonogramMedallion(extrusion?: AssetBuildOptions): BuiltAssetResult {
  const tier: PerformanceTier = extrusion?.performanceTier ?? 'high';
  const baseDepth = extrusion?.depth ?? 1.3;
  const discDepth = Math.min(Math.max(baseDepth * 0.4, 0.2), 1.2);
  const rimDepth = discDepth + 0.22;
  const bevelEnabled = extrusion?.bevelEnabled ?? true;
  const bevelCap = TIER_BEVEL_SEGMENTS_CAP[tier];
  const bevelSegments = Math.min(extrusion?.bevelSegments ?? 2, bevelCap);
  const discBevelThickness = Math.min(Math.max((extrusion?.bevelThickness ?? 0.25) * 0.56, 0), 0.35);
  const rimBevelThickness = discBevelThickness * 0.57;
  const discBevelSize = Math.min(Math.max((extrusion?.bevelSize ?? 0.18) * (2 / 3), 0), 0.34);
  const rimBevelSize = discBevelSize * 0.5;
  const curveSegments = resolveTierCurveSegments(
    TIER_MEDALLION_CURVE_SEGMENTS[tier],
    tier,
    extrusion?.curveSegments,
  );

  const discShape = new THREE.Shape();
  discShape.absarc(0, 0, 2.2, 0, Math.PI * 2, false);

  const discGeom = new THREE.ExtrudeGeometry(discShape, {
    depth: discDepth,
    bevelEnabled,
    bevelSegments,
    bevelThickness: discBevelThickness,
    bevelSize: discBevelSize,
    curveSegments,
  });
  discGeom.center();

  const rimShape = new THREE.Shape();
  rimShape.absarc(0, 0, 2.42, 0, Math.PI * 2, false);
  const rimHole = new THREE.Path();
  rimHole.absarc(0, 0, 2.02, 0, Math.PI * 2, true);
  rimShape.holes.push(rimHole);

  const rimGeom = new THREE.ExtrudeGeometry(rimShape, {
    depth: rimDepth,
    bevelEnabled,
    bevelSegments,
    bevelThickness: rimBevelThickness,
    bevelSize: rimBevelSize,
    curveSegments,
  });
  rimGeom.center();
  const labelZ =
    Math.max(
      computeExtrudedFrontZ(discDepth, bevelEnabled, discBevelThickness),
      computeExtrudedFrontZ(rimDepth, bevelEnabled, rimBevelThickness),
    ) + LABEL_SURFACE_CLEARANCE;

  return {
    parts: [
      { id: 'center', geometry: discGeom, materialSlot: 'primary' },
      { id: 'center', geometry: rimGeom, materialSlot: 'secondary' },
    ],
    groupRotation: [0, 0, 0],
    labels: [
      { position: [0, 0.42, labelZ], fontSize: 0.38, side: 'left' },
      { position: [0, -0.42, labelZ], fontSize: 0.38, side: 'right' },
    ],
    disposables: [discGeom, rimGeom],
  };
}

function buildChampagneFlutes(options?: AssetBuildOptions): BuiltAssetResult {
  const tier: PerformanceTier = options?.performanceTier ?? 'high';
  const latheSegments = TIER_FLUTE_LATHE_SEGMENTS[tier];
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

  const fluteGeom = new THREE.LatheGeometry(profile, latheSegments);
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
    ...ASSET_METADATA_REGISTRY['extruded-heart'],
    build: buildExtrudedHeart,
  },
  'interlocked-rings': {
    ...ASSET_METADATA_REGISTRY['interlocked-rings'],
    build: buildInterlockedRings,
  },
  'floral-crest': {
    ...ASSET_METADATA_REGISTRY['floral-crest'],
    build: buildFloralCrest,
  },
  'monogram-medallion': {
    ...ASSET_METADATA_REGISTRY['monogram-medallion'],
    build: buildMonogramMedallion,
  },
  'champagne-flutes': {
    ...ASSET_METADATA_REGISTRY['champagne-flutes'],
    build: buildChampagneFlutes,
  },
};
