import type { Scene3DAssetId } from '@/lib/theme/scene3d';

export interface AssetPresetMetadata {
  id: Scene3DAssetId;
  label: string;
  description: string;
  breakable: boolean;
  geometryType: 'ExtrudeGeometry' | 'TubeGeometry' | 'LatheGeometry';
  supportsExtrusionDepth: boolean;
  supportsBevel: boolean;
  navLabel: string;
  ctaLabel: string;
  noun: string;
  pageTitle: string;
  cardDescription: string;
  isPlural?: boolean;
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
    navLabel: 'Heart 3D',
    ctaLabel: 'Play with the Heart',
    noun: 'heart',
    pageTitle: 'Interactive Heart',
    cardDescription:
      'Explore our interactive wedding heart in 3D, with a matching themed 2D keepsake mode on every device.',
  },
  'interlocked-rings': {
    id: 'interlocked-rings',
    label: 'Interlocked Rings',
    description: 'Twin metallic bands symbolizing eternal union.',
    breakable: true,
    geometryType: 'TubeGeometry',
    supportsExtrusionDepth: false,
    supportsBevel: false,
    navLabel: 'Rings 3D',
    ctaLabel: 'Explore the Rings',
    noun: 'interlocked rings',
    pageTitle: 'Interactive Interlocked Rings',
    cardDescription:
      'Explore our interactive interlocked rings in 3D, with a matching themed 2D keepsake mode on every device.',
    isPlural: true,
  },
  'floral-crest': {
    id: 'floral-crest',
    label: 'Floral Crest',
    description: 'Scalloped botanical medallion in layered relief.',
    breakable: false,
    geometryType: 'ExtrudeGeometry',
    supportsExtrusionDepth: true,
    supportsBevel: true,
    navLabel: 'Floral Crest 3D',
    ctaLabel: 'Explore the Floral Crest',
    noun: 'floral crest',
    pageTitle: 'Interactive Floral Crest',
    cardDescription:
      'Explore our interactive floral crest in 3D, with a matching themed 2D keepsake mode on every device.',
  },
  'monogram-medallion': {
    id: 'monogram-medallion',
    label: 'Monogram Medallion',
    description: 'Architectural wax-seal disc with framed rim.',
    breakable: false,
    geometryType: 'ExtrudeGeometry',
    supportsExtrusionDepth: true,
    supportsBevel: true,
    navLabel: 'Monogram 3D',
    ctaLabel: 'Explore the Monogram Medallion',
    noun: 'monogram medallion',
    pageTitle: 'Interactive Monogram Medallion',
    cardDescription:
      'Explore our interactive monogram medallion in 3D, with a matching themed 2D keepsake mode on every device.',
  },
  'champagne-flutes': {
    id: 'champagne-flutes',
    label: 'Champagne Flutes',
    description: 'Toasting crystal flutes turned on a procedural lathe.',
    breakable: true,
    geometryType: 'LatheGeometry',
    supportsExtrusionDepth: false,
    supportsBevel: false,
    navLabel: 'Flutes 3D',
    ctaLabel: 'Explore the Champagne Flutes',
    noun: 'champagne flutes',
    pageTitle: 'Interactive Champagne Flutes',
    cardDescription:
      'Explore our interactive champagne flutes in 3D, with a matching themed 2D keepsake mode on every device.',
    isPlural: true,
  },
};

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
