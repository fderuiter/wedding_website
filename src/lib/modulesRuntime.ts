const FEATURE_IDS = [
  'registry',
  'groupGifting',
  'weather',
  'weddingParty',
  'attractions',
  'gallery',
  'countdown',
  'addToCalendar',
  'interactive3D',
] as const;

export type FeatureId = (typeof FEATURE_IDS)[number];

const FEATURE_ID_SET: ReadonlySet<string> = new Set<string>(FEATURE_IDS);

export interface FeatureMetadata {
  id: FeatureId;
  title: string;
  description: string;
  category: 'core' | 'engagement' | 'information' | 'experience';
  dependencies?: FeatureId[];
}

export const FEATURE_METADATA: Record<FeatureId, FeatureMetadata> = {
  registry: {
    id: 'registry',
    title: 'Gift Registry',
    description: 'Custom gift registry system for guests to view and contribute to items.',
    category: 'core',
  },
  groupGifting: {
    id: 'groupGifting',
    title: 'Group Gifting',
    description: 'Allows guests to make partial monetary contributions towards high-value registry items.',
    category: 'core',
    dependencies: ['registry'],
  },
  weather: {
    id: 'weather',
    title: 'Weather Forecast',
    description: 'Provides live weather forecast integration for the wedding date & venue location.',
    category: 'information',
  },
  weddingParty: {
    id: 'weddingParty',
    title: 'Wedding Party Roster',
    description: 'Displays biographies and photos for members of the wedding party.',
    category: 'information',
  },
  attractions: {
    id: 'attractions',
    title: 'Local Attractions & Things to Do',
    description: 'Guide for out-of-town guests with recommendations, directions, and categories.',
    category: 'information',
  },
  gallery: {
    id: 'gallery',
    title: 'Photo Gallery & Media',
    description: 'Photo gallery displaying event photos and custom media uploads.',
    category: 'engagement',
  },
  countdown: {
    id: 'countdown',
    title: 'Homepage Countdown Timer',
    description: 'Live countdown timer to the wedding date on the homepage.',
    category: 'engagement',
  },
  addToCalendar: {
    id: 'addToCalendar',
    title: 'Add to Calendar Widget',
    description: 'ICS/Google Calendar generator for ceremony and reception event details.',
    category: 'engagement',
  },
  interactive3D: {
    id: 'interactive3D',
    title: 'Interactive 3D Experiences',
    description: 'Interactive 3D canvas and Heart page experience using React Three Fiber.',
    category: 'experience',
  },
};

const FEATURE_DEPENDENCIES: Partial<Record<FeatureId, FeatureId[]>> = {
  groupGifting: ['registry'],
};

export type ModuleConfig = Record<FeatureId, boolean>;

export const DEFAULT_MODULE_CONFIG: ModuleConfig = {
  registry: true,
  groupGifting: true,
  weather: true,
  weddingParty: true,
  attractions: true,
  gallery: true,
  countdown: true,
  addToCalendar: true,
  interactive3D: true,
};

function parseModuleConfigObject(candidate: unknown): ModuleConfig | null {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return null;
  }

  const record = candidate as Record<string, unknown>;
  const resolved: ModuleConfig = { ...DEFAULT_MODULE_CONFIG };

  for (const key of FEATURE_IDS) {
    const value = record[key];
    if (value === undefined) {
      resolved[key] = DEFAULT_MODULE_CONFIG[key];
    } else if (typeof value === 'boolean') {
      resolved[key] = value;
    } else {
      return null;
    }
  }

  return resolved;
}

/**
 * Resolves and validates module configuration, enforcing explicit feature dependencies.
 *
 * Dependency rules:
 * - If `registry` is false, `groupGifting` is automatically resolved to false.
 */
export function resolveModuleConfig(input?: unknown): ModuleConfig {
  let parsedInput: unknown = {};

  if (typeof input === 'string') {
    try {
      parsedInput = JSON.parse(input);
    } catch {
      parsedInput = {};
    }
  } else if (input && typeof input === 'object') {
    parsedInput = input;
  }

  const config = parseModuleConfigObject(parsedInput) ?? { ...DEFAULT_MODULE_CONFIG };

  // Explicit Dependency Enforcement
  if (FEATURE_DEPENDENCIES.groupGifting?.includes('registry') && !config.registry) {
    config.groupGifting = false;
  }

  return config;
}

/**
 * Check if a specific feature module is enabled in the effective configuration.
 */
export function isFeatureEnabled(featureId: FeatureId, config?: unknown): boolean {
  if (typeof featureId !== 'string' || !FEATURE_ID_SET.has(featureId)) {
    return false;
  }
  const resolved = resolveModuleConfig(config);
  return Boolean(resolved[featureId]);
}
