import { z } from 'zod';
/** @public Backwards-compatible re-exports from `src/lib/modulesRuntime.ts`. */
export {
  DEFAULT_MODULE_CONFIG,
  FEATURE_METADATA,
  isFeatureEnabled,
  resolveModuleConfig,
  type FeatureId,
  type ModuleConfig,
} from './modulesRuntime';

export const ModuleConfigSchema = z.object({
  registry: z.boolean().default(true),
  groupGifting: z.boolean().default(true),
  weather: z.boolean().default(true),
  weddingParty: z.boolean().default(true),
  attractions: z.boolean().default(true),
  gallery: z.boolean().default(true),
  countdown: z.boolean().default(true),
  addToCalendar: z.boolean().default(true),
  interactive3D: z.boolean().default(true),
});
