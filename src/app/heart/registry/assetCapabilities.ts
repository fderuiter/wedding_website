import type { Scene3DAssetId } from '@/lib/theme/scene3d';
import {
  SCENE_3D_ASSET_METADATA,
  type Scene3DAssetPresetMeta,
} from '@/lib/theme/scene3dPresets';

export interface AssetCapabilityMetadata extends Scene3DAssetPresetMeta {
  breakable: boolean;
  geometryType: 'ExtrudeGeometry' | 'TubeGeometry' | 'LatheGeometry';
}

export const ASSET_CAPABILITY_REGISTRY: Record<Scene3DAssetId, AssetCapabilityMetadata> = {
  'extruded-heart': {
    ...SCENE_3D_ASSET_METADATA['extruded-heart'],
    breakable: true,
    geometryType: 'ExtrudeGeometry',
  },
  'interlocked-rings': {
    ...SCENE_3D_ASSET_METADATA['interlocked-rings'],
    breakable: true,
    geometryType: 'TubeGeometry',
  },
  'floral-crest': {
    ...SCENE_3D_ASSET_METADATA['floral-crest'],
    breakable: false,
    geometryType: 'ExtrudeGeometry',
  },
  'monogram-medallion': {
    ...SCENE_3D_ASSET_METADATA['monogram-medallion'],
    breakable: false,
    geometryType: 'ExtrudeGeometry',
  },
  'champagne-flutes': {
    ...SCENE_3D_ASSET_METADATA['champagne-flutes'],
    breakable: true,
    geometryType: 'LatheGeometry',
  },
};
