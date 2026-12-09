import type { Scene3DAssetId } from '@/lib/theme/scene3d';

export interface AssetBrandingMetadata {
  navLabel: string;
  ctaLabel: string;
  noun: string;
  pageTitle: string;
  cardDescription: string;
  isPlural?: boolean;
}

export const ASSET_BRANDING_REGISTRY: Record<Scene3DAssetId, AssetBrandingMetadata> = {
  'extruded-heart': {
    navLabel: 'Heart 3D',
    ctaLabel: 'Play with the Heart',
    noun: 'heart',
    pageTitle: 'Interactive Heart',
    cardDescription:
      'Explore our interactive wedding heart in 3D, with a matching themed 2D keepsake mode on every device.',
  },
  'interlocked-rings': {
    navLabel: 'Rings 3D',
    ctaLabel: 'Explore the Rings',
    noun: 'interlocked rings',
    pageTitle: 'Interactive Interlocked Rings',
    cardDescription:
      'Explore our interactive interlocked rings in 3D, with a matching themed 2D keepsake mode on every device.',
    isPlural: true,
  },
  'floral-crest': {
    navLabel: 'Floral Crest 3D',
    ctaLabel: 'Explore the Floral Crest',
    noun: 'floral crest',
    pageTitle: 'Interactive Floral Crest',
    cardDescription:
      'Explore our interactive floral crest in 3D, with a matching themed 2D keepsake mode on every device.',
  },
  'monogram-medallion': {
    navLabel: 'Monogram 3D',
    ctaLabel: 'Explore the Monogram Medallion',
    noun: 'monogram medallion',
    pageTitle: 'Interactive Monogram Medallion',
    cardDescription:
      'Explore our interactive monogram medallion in 3D, with a matching themed 2D keepsake mode on every device.',
  },
  'champagne-flutes': {
    navLabel: 'Flutes 3D',
    ctaLabel: 'Explore the Champagne Flutes',
    noun: 'champagne flutes',
    pageTitle: 'Interactive Champagne Flutes',
    cardDescription:
      'Explore our interactive champagne flutes in 3D, with a matching themed 2D keepsake mode on every device.',
    isPlural: true,
  },
};
