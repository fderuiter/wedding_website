import type { Scene3DAssetId } from '@/lib/theme/scene3d';

export interface AssetPresetMetadata {
  id: Scene3DAssetId;
  label: string;
  description: string;
  breakable: boolean;
  geometryType: 'ExtrudeGeometry' | 'TubeGeometry' | 'LatheGeometry';
  supportsExtrusionDepth: boolean;
  supportsBevel: boolean;
}

export const ASSET_METADATA_REGISTRY: Record<Scene3DAssetId, AssetPresetMetadata> = {
  'extruded-heart': {
    id: 'extruded-heart',
    label: 'Extruded Heart',
    description: 'Sculpted dual-tone heart with break-apart shards.',
    breakable: true,
    geometryType: 'ExtrudeGeometry',
    supportsExtrusionDepth: true,
    supportsBevel: true,
  },
  'interlocked-rings': {
    id: 'interlocked-rings',
    label: 'Interlocked Rings',
    description: 'Twin metallic bands symbolizing eternal union.',
    breakable: true,
    geometryType: 'TubeGeometry',
    supportsExtrusionDepth: false,
    supportsBevel: false,
  },
  'floral-crest': {
    id: 'floral-crest',
    label: 'Floral Crest',
    description: 'Scalloped botanical medallion in layered relief.',
    breakable: false,
    geometryType: 'ExtrudeGeometry',
    supportsExtrusionDepth: true,
    supportsBevel: true,
  },
  'monogram-medallion': {
    id: 'monogram-medallion',
    label: 'Monogram Medallion',
    description: 'Architectural wax-seal disc with framed rim.',
    breakable: false,
    geometryType: 'ExtrudeGeometry',
    supportsExtrusionDepth: true,
    supportsBevel: true,
  },
  'champagne-flutes': {
    id: 'champagne-flutes',
    label: 'Champagne Flutes',
    description: 'Toasting crystal flutes turned on a procedural lathe.',
    breakable: true,
    geometryType: 'LatheGeometry',
    supportsExtrusionDepth: false,
    supportsBevel: false,
  },
};

export const ASSET_METADATA_LIST: AssetPresetMetadata[] = Object.values(ASSET_METADATA_REGISTRY);
