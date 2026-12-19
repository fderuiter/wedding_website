/**
 * Zod-free sample data archetype metadata for client setup views.
 *
 * Keeps `src/lib/sampleData/archetypes.ts` (and its Zod validation schemas) out
 * of initial client bundles when only archetype labels and descriptions are needed.
 */

export type ArchetypeId = 'classic' | 'destination' | 'romantic';

export interface ArchetypeSummary {
  id: ArchetypeId;
  name: string;
  description: string;
}

export const ARCHETYPE_METADATA: Record<ArchetypeId, ArchetypeSummary> = {
  classic: {
    id: 'classic',
    name: 'Classic Celebration',
    description:
      'A traditional wedding setup with registry essentials, classic table layouts, and local accommodations.',
  },
  destination: {
    id: 'destination',
    name: 'Destination Wedding',
    description:
      'Resort and travel-inspired preset with beachside seating, excursion funds, and resort details.',
  },
  romantic: {
    id: 'romantic',
    name: 'Garden Romantic',
    description:
      'Charming, rustic garden setup featuring artisanal gifts, orchard seating, and vineyard attractions.',
  },
};
