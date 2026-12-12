import type { Scene3DAssetId } from '@/lib/theme/scene3d';
import {
  SCENE_3D_ASSET_METADATA,
  type Scene3DAssetPresetMeta,
} from '@/lib/theme/scene3dPresets';

export interface AssetCapabilityMetadata extends Scene3DAssetPresetMeta {
  geometryType: 'ExtrudeGeometry' | 'TubeGeometry' | 'LatheGeometry';
}

export const ASSET_CAPABILITY_REGISTRY: Record<Scene3DAssetId, AssetCapabilityMetadata> = {
  'extruded-heart': {
    ...SCENE_3D_ASSET_METADATA['extruded-heart'],
    geometryType: 'ExtrudeGeometry',
  },
  'interlocked-rings': {
    ...SCENE_3D_ASSET_METADATA['interlocked-rings'],
    geometryType: 'TubeGeometry',
  },
  'floral-crest': {
    ...SCENE_3D_ASSET_METADATA['floral-crest'],
    geometryType: 'ExtrudeGeometry',
  },
  'monogram-medallion': {
    ...SCENE_3D_ASSET_METADATA['monogram-medallion'],
    geometryType: 'ExtrudeGeometry',
  },
  'champagne-flutes': {
    ...SCENE_3D_ASSET_METADATA['champagne-flutes'],
    geometryType: 'LatheGeometry',
  },
};
