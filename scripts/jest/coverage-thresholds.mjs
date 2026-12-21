/**
 * Canonical Jest coverage thresholds shared between `jest.config.mjs` (local unfiltered
 * coverage runs) and `scripts/merge-jest-artifacts.mjs` (sharded CI coverage merges).
 *
 * @typedef {{
 *   branches: number;
 *   functions: number;
 *   lines: number;
 *   statements: number;
 * }} CoverageThresholdBlock
 */

/** @type {Record<string, CoverageThresholdBlock>} */
export const JEST_COVERAGE_THRESHOLDS = {
  global: {
    branches: 68,
    functions: 80,
    lines: 80,
    statements: 80,
  },
  './src/core/auth/': {
    branches: 78,
    functions: 90,
    lines: 85,
    statements: 85,
  },
  './src/proxy.ts': {
    branches: 88,
    functions: 95,
    lines: 92,
    statements: 92,
  },
  './src/utils/ssrf.ts': {
    branches: 82,
    functions: 90,
    lines: 86,
    statements: 86,
  },
};

/**
 * Converts a Jest `coverageThreshold` object into global and per-path thresholds
 * compatible with `mergeLcovShards()`.
 *
 * @param {Record<string, Partial<CoverageThresholdBlock>>} [thresholds]
 * @returns {{
 *   minLines: number;
 *   minBranches: number;
 *   minFunctions: number;
 *   pathThresholds: Array<{
 *     pathPrefix: string;
 *     minLines: number;
 *     minBranches: number;
 *     minFunctions: number;
 *   }>;
 * }}
 */
export function toMergeLcovThresholds(thresholds = JEST_COVERAGE_THRESHOLDS) {
  const globalBlock = thresholds.global ?? {};
  const pathThresholds = [];

  for (const [key, block] of Object.entries(thresholds)) {
    if (key === 'global' || !block) {
      continue;
    }
    pathThresholds.push({
      pathPrefix: key.replace(/^\.\//, ''),
      minLines: block.lines ?? 0,
      minBranches: block.branches ?? 0,
      minFunctions: block.functions ?? 0,
    });
  }

  return {
    minLines: globalBlock.lines ?? 0,
    minBranches: globalBlock.branches ?? 0,
    minFunctions: globalBlock.functions ?? 0,
    pathThresholds,
  };
}
