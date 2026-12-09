import type { Scene3DAssetId } from '@/lib/theme/scene3d';
import {
  ASSET_CAPABILITY_REGISTRY,
  type AssetCapabilityMetadata,
} from './assetCapabilities';
import {
  ASSET_BRANDING_REGISTRY,
  type AssetBrandingMetadata,
} from './assetBranding';

export type AssetPresetMetadata = AssetCapabilityMetadata & AssetBrandingMetadata;

const ASSET_IDS = Object.keys(ASSET_CAPABILITY_REGISTRY) as Scene3DAssetId[];

export const ASSET_METADATA_REGISTRY: Record<Scene3DAssetId, AssetPresetMetadata> =
  ASSET_IDS.reduce(
    (acc, id) => {
      acc[id] = {
        ...ASSET_CAPABILITY_REGISTRY[id],
        ...ASSET_BRANDING_REGISTRY[id],
      };
      return acc;
    },
    {} as Record<Scene3DAssetId, AssetPresetMetadata>,
  );

export const ASSET_METADATA_LIST: AssetPresetMetadata[] = Object.values(ASSET_METADATA_REGISTRY);

export function getAssetMetadata(assetId?: Scene3DAssetId | string | null): AssetPresetMetadata {
  if (
    typeof assetId === 'string' &&
    Object.prototype.hasOwnProperty.call(ASSET_METADATA_REGISTRY, assetId)
  ) {
    return ASSET_METADATA_REGISTRY[assetId as Scene3DAssetId];
  }
  return ASSET_METADATA_REGISTRY['extruded-heart'];
}

export function formatAssetTitle(asset: Pick<AssetPresetMetadata, 'noun'>): string {
  return asset.noun.replace(/\b\w/g, (char) => char.toUpperCase());
}
