import fs from 'node:fs';
import path from 'node:path';

/**
 * Recursively collects all files matching `targetFileName` under `rootDir` in sorted order.
 * @param {string} rootDir
 * @param {string} targetFileName
 * @returns {string[]}
 */
function findMatchingFiles(rootDir, targetFileName) {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const results = [];
  function walk(dir) {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name === targetFileName) {
        results.push(fullPath);
      }
    }
  }
  walk(rootDir);
  return results;
}

/**
 * Merges sharded `jest-a11y-violations.json` files into a single JSON array.
 * @param {{ inputDir: string; outputFile: string; expectedShards?: number }} options
 */
export function mergeJestA11yShards(options) {
  const { inputDir, outputFile, expectedShards = 0 } = options;
  const files = findMatchingFiles(inputDir, 'jest-a11y-violations.json');

  if (files.length === 0) {
    return { mergedCount: 0, shardCount: 0, ok: expectedShards === 0 };
  }

  const merged = [];
  for (const filePath of files) {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) {
      throw new TypeError(`Expected JSON array in ${filePath}`);
    }
    merged.push(...parsed);
  }

  if (expectedShards > 0 && files.length < expectedShards) {
    return {
      mergedCount: merged.length,
      shardCount: files.length,
      ok: false,
      error: `Expected at least ${expectedShards} Jest a11y violation shard(s), found ${files.length}.`,
    };
  }

  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  return { mergedCount: merged.length, shardCount: files.length, ok: true };
}

/**
 * Parses an LCOV text payload into a Map keyed by source file path (`SF:`).
 * @param {string} lcovText
 * @param {Map<string, {
 *   lines: Map<number, number>;
 *   branches: Map<string, number | null>;
 *   functions: Map<string, { line: number; hits: number }>;
 * }>} records
 */
function accumulateLcov(lcovText, records) {
  let currentFile = null;
  let currentRecord = null;

  for (const rawLine of lcovText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    if (line.startsWith('SF:')) {
      currentFile = line.slice(3);
      if (!records.has(currentFile)) {
        records.set(currentFile, {
          lines: new Map(),
          branches: new Map(),
          functions: new Map(),
        });
      }
      currentRecord = records.get(currentFile);
      continue;
    }
    if (line === 'end_of_record') {
      currentFile = null;
      currentRecord = null;
      continue;
    }
    if (!currentRecord) {
      continue;
    }

    if (line.startsWith('DA:')) {
      const parts = line.slice(3).split(',');
      const lineNo = Number.parseInt(parts[0], 10);
      const hits = Number.parseInt(parts[1], 10);
      if (!Number.isNaN(lineNo) && !Number.isNaN(hits)) {
        currentRecord.lines.set(lineNo, (currentRecord.lines.get(lineNo) ?? 0) + hits);
      }
    } else if (line.startsWith('BRDA:')) {
      const parts = line.slice(5).split(',');
      if (parts.length >= 4) {
        const key = `${parts[0]},${parts[1]},${parts[2]}`;
        const takenRaw = parts[3];
        const prev = currentRecord.branches.get(key);
        if (takenRaw === '-') {
          if (prev === undefined) {
            currentRecord.branches.set(key, null);
          }
        } else {
          const taken = Number.parseInt(takenRaw, 10);
          if (!Number.isNaN(taken)) {
            currentRecord.branches.set(key, (prev ?? 0) + taken);
          }
        }
      }
    } else if (line.startsWith('FN:')) {
      const commaIdx = line.indexOf(',', 3);
      if (commaIdx !== -1) {
        const lineNo = Number.parseInt(line.slice(3, commaIdx), 10);
        const fnName = line.slice(commaIdx + 1);
        const existing = currentRecord.functions.get(fnName);
        if (!existing) {
          currentRecord.functions.set(fnName, {
            line: Number.isNaN(lineNo) ? 0 : lineNo,
            hits: 0,
          });
        }
      }
    } else if (line.startsWith('FNDA:')) {
      const commaIdx = line.indexOf(',', 5);
      if (commaIdx !== -1) {
        const hits = Number.parseInt(line.slice(5, commaIdx), 10);
        const fnName = line.slice(commaIdx + 1);
        const existing = currentRecord.functions.get(fnName) ?? { line: 0, hits: 0 };
        currentRecord.functions.set(fnName, {
          line: existing.line,
          hits: existing.hits + (Number.isNaN(hits) ? 0 : hits),
        });
      }
    }
  }
}

/**
 * Normalizes a file path from LCOV (`SF:`) or CLI threshold spec into forward-slash repo-relative form.
 * @param {string} rawPath
 * @returns {string}
 */
function normalizeCoveragePath(rawPath) {
  let normalized = rawPath.replace(/\\/g, '/').trim();
  if (path.isAbsolute(rawPath)) {
    normalized = path.relative(process.cwd(), rawPath).replace(/\\/g, '/');
  }
  return normalized.replace(/^\.\//, '');
}

/**
 * Checks whether a normalized LCOV file path matches a configured threshold path prefix.
 * @param {string} filePath
 * @param {string} pathPrefix
 * @returns {boolean}
 */
function matchesPathPrefix(filePath, pathPrefix) {
  const normFile = normalizeCoveragePath(filePath);
  const normPrefix = normalizeCoveragePath(pathPrefix);
  if (!normPrefix) {
    return false;
  }
  if (normPrefix.endsWith('/')) {
    return normFile.startsWith(normPrefix);
  }
  return normFile === normPrefix || normFile.startsWith(`${normPrefix}/`);
}

/**
 * Parses a `--path-threshold` CLI spec of the form `<path>:lines=N,branches=N,functions=N`.
 * @param {string} rawSpec
 * @returns {{ pathPrefix: string; minLines: number; minBranches: number; minFunctions: number }}
 */
export function parsePathThresholdSpec(rawSpec) {
  const colonIdx = rawSpec.indexOf(':');
  if (colonIdx <= 0 || colonIdx === rawSpec.length - 1) {
    throw new Error(
      `Invalid --path-threshold spec "${rawSpec}". Expected "<path>:lines=N,branches=N,functions=N".`
    );
  }
  const pathPrefix = rawSpec.slice(0, colonIdx).trim();
  const metricsRaw = rawSpec.slice(colonIdx + 1).trim();
  if (!pathPrefix || !metricsRaw) {
    throw new Error(
      `Invalid --path-threshold spec "${rawSpec}". Expected "<path>:lines=N,branches=N,functions=N".`
    );
  }

  let minLines = 0;
  let minBranches = 0;
  let minFunctions = 0;
  let parsedAny = false;

  for (const part of metricsRaw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0 || eqIdx === trimmed.length - 1) {
      throw new Error(
        `Invalid metric "${trimmed}" in --path-threshold "${rawSpec}". Expected key=number.`
      );
    }
    const key = trimmed.slice(0, eqIdx).trim().toLowerCase();
    const value = Number.parseFloat(trimmed.slice(eqIdx + 1).trim());
    if (Number.isNaN(value) || value < 0 || value > 100) {
      throw new Error(
        `Invalid threshold value for "${key}" in --path-threshold "${rawSpec}". Expected a number between 0 and 100.`
      );
    }
    if (key === 'lines') {
      minLines = value;
      parsedAny = true;
    } else if (key === 'branches') {
      minBranches = value;
      parsedAny = true;
    } else if (key === 'functions') {
      minFunctions = value;
      parsedAny = true;
    } else {
      throw new Error(
        `Unsupported metric "${key}" in --path-threshold "${rawSpec}". Supported metrics: lines, branches, functions.`
      );
    }
  }

  if (!parsedAny) {
    throw new Error(
      `No metrics specified in --path-threshold "${rawSpec}". Expected lines, branches, or functions.`
    );
  }

  return { pathPrefix, minLines, minBranches, minFunctions };
}

/**
 * Merges sharded `lcov.info` files into a unified LCOV file and computes global and per-path coverage.
 * @param {{
 *   inputDir: string;
 *   outputFile: string;
 *   expectedShards?: number;
 *   minLines?: number;
 *   minBranches?: number;
 *   minFunctions?: number;
 *   pathThresholds?: Array<{
 *     pathPrefix: string;
 *     minLines?: number;
 *     minBranches?: number;
 *     minFunctions?: number;
 *   }>;
 * }} options
 */
export function mergeLcovShards(options) {
  const {
    inputDir,
    outputFile,
    expectedShards = 0,
    minLines = 0,
    minBranches = 0,
    minFunctions = 0,
    pathThresholds = [],
  } = options;
  const files = findMatchingFiles(inputDir, 'lcov.info');

  if (files.length === 0) {
    return {
      shardCount: 0,
      linesFound: 0,
      linesHit: 0,
      linePct: 0,
      branchesFound: 0,
      branchesHit: 0,
      branchPct: 0,
      functionsFound: 0,
      functionsHit: 0,
      functionPct: 0,
      pathResults: [],
      ok: expectedShards === 0,
      error: expectedShards > 0 ? 'No lcov.info coverage shards found.' : undefined,
    };
  }

  if (expectedShards > 0 && files.length < expectedShards) {
    return {
      shardCount: files.length,
      linesFound: 0,
      linesHit: 0,
      linePct: 0,
      branchesFound: 0,
      branchesHit: 0,
      branchPct: 0,
      functionsFound: 0,
      functionsHit: 0,
      functionPct: 0,
      pathResults: [],
      ok: false,
      error: `Expected at least ${expectedShards} coverage shard(s), found ${files.length}.`,
    };
  }

  const records = new Map();
  for (const filePath of files) {
    accumulateLcov(fs.readFileSync(filePath, 'utf8'), records);
  }

  let totalLF = 0;
  let totalLH = 0;
  let totalBRF = 0;
  let totalBRH = 0;
  let totalFNF = 0;
  let totalFNH = 0;
  const fileMetrics = [];
  const outputLines = [];

  for (const fileName of Array.from(records.keys()).sort()) {
    const rec = records.get(fileName);
    outputLines.push('TN:');
    outputLines.push(`SF:${fileName}`);

    const fnEntries = Array.from(rec.functions.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    let fnHit = 0;
    for (const [fnName, info] of fnEntries) {
      outputLines.push(`FN:${info.line},${fnName}`);
    }
    for (const [fnName, info] of fnEntries) {
      outputLines.push(`FNDA:${info.hits},${fnName}`);
      if (info.hits > 0) {
        fnHit += 1;
      }
    }
    outputLines.push(`FNF:${fnEntries.length}`);
    outputLines.push(`FNH:${fnHit}`);
    totalFNF += fnEntries.length;
    totalFNH += fnHit;

    const lineEntries = Array.from(rec.lines.entries()).sort((a, b) => a[0] - b[0]);
    let lh = 0;
    for (const [lineNo, hits] of lineEntries) {
      outputLines.push(`DA:${lineNo},${hits}`);
      if (hits > 0) {
        lh += 1;
      }
    }
    outputLines.push(`LF:${lineEntries.length}`);
    outputLines.push(`LH:${lh}`);
    totalLF += lineEntries.length;
    totalLH += lh;

    const branchEntries = Array.from(rec.branches.entries()).sort((a, b) =>
      a[0].localeCompare(b[0])
    );
    let brh = 0;
    for (const [key, taken] of branchEntries) {
      outputLines.push(`BRDA:${key},${taken === null ? '-' : taken}`);
      if (taken !== null && taken > 0) {
        brh += 1;
      }
    }
    outputLines.push(`BRF:${branchEntries.length}`);
    outputLines.push(`BRH:${brh}`);
    totalBRF += branchEntries.length;
    totalBRH += brh;

    fileMetrics.push({
      fileName,
      linesFound: lineEntries.length,
      linesHit: lh,
      branchesFound: branchEntries.length,
      branchesHit: brh,
      functionsFound: fnEntries.length,
      functionsHit: fnHit,
    });

    outputLines.push('end_of_record');
  }

  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, `${outputLines.join('\n')}\n`, 'utf8');

  const linePct = totalLF > 0 ? (totalLH / totalLF) * 100 : 100;
  const branchPct = totalBRF > 0 ? (totalBRH / totalBRF) * 100 : 100;
  const functionPct = totalFNF > 0 ? (totalFNH / totalFNF) * 100 : 100;
  const thresholdErrors = [];
  if (minLines > 0 && linePct < minLines) {
    thresholdErrors.push(
      `Global line coverage ${linePct.toFixed(2)}% is below threshold ${minLines}%`
    );
  }
  if (minBranches > 0 && branchPct < minBranches) {
    thresholdErrors.push(
      `Global branch coverage ${branchPct.toFixed(2)}% is below threshold ${minBranches}%`
    );
  }
  if (minFunctions > 0 && functionPct < minFunctions) {
    thresholdErrors.push(
      `Global function coverage ${functionPct.toFixed(2)}% is below threshold ${minFunctions}%`
    );
  }

  const pathResults = [];
  for (const spec of pathThresholds) {
    const matched = fileMetrics.filter((entry) =>
      matchesPathPrefix(entry.fileName, spec.pathPrefix)
    );
    let pathLF = 0;
    let pathLH = 0;
    let pathBRF = 0;
    let pathBRH = 0;
    let pathFNF = 0;
    let pathFNH = 0;
    for (const entry of matched) {
      pathLF += entry.linesFound;
      pathLH += entry.linesHit;
      pathBRF += entry.branchesFound;
      pathBRH += entry.branchesHit;
      pathFNF += entry.functionsFound;
      pathFNH += entry.functionsHit;
    }

    const pathLinePct = pathLF > 0 ? (pathLH / pathLF) * 100 : 100;
    const pathBranchPct = pathBRF > 0 ? (pathBRH / pathBRF) * 100 : 100;
    const pathFunctionPct = pathFNF > 0 ? (pathFNH / pathFNF) * 100 : 100;
    const pathErrors = [];

    if (matched.length === 0) {
      pathErrors.push(`No coverage records matched threshold path "${spec.pathPrefix}"`);
    } else {
      if ((spec.minLines ?? 0) > 0 && pathLinePct < spec.minLines) {
        pathErrors.push(
          `Path "${spec.pathPrefix}" line coverage ${pathLinePct.toFixed(2)}% is below threshold ${spec.minLines}%`
        );
      }
      if ((spec.minBranches ?? 0) > 0 && pathBranchPct < spec.minBranches) {
        pathErrors.push(
          `Path "${spec.pathPrefix}" branch coverage ${pathBranchPct.toFixed(2)}% is below threshold ${spec.minBranches}%`
        );
      }
      if ((spec.minFunctions ?? 0) > 0 && pathFunctionPct < spec.minFunctions) {
        pathErrors.push(
          `Path "${spec.pathPrefix}" function coverage ${pathFunctionPct.toFixed(2)}% is below threshold ${spec.minFunctions}%`
        );
      }
    }

    thresholdErrors.push(...pathErrors);
    pathResults.push({
      pathPrefix: spec.pathPrefix,
      matchedFiles: matched.length,
      linesFound: pathLF,
      linesHit: pathLH,
      linePct: pathLinePct,
      branchesFound: pathBRF,
      branchesHit: pathBRH,
      branchPct: pathBranchPct,
      functionsFound: pathFNF,
      functionsHit: pathFNH,
      functionPct: pathFunctionPct,
      ok: pathErrors.length === 0,
      error: pathErrors.length > 0 ? pathErrors.join('; ') : undefined,
    });
  }

  return {
    shardCount: files.length,
    linesFound: totalLF,
    linesHit: totalLH,
    linePct,
    branchesFound: totalBRF,
    branchesHit: totalBRH,
    branchPct,
    functionsFound: totalFNF,
    functionsHit: totalFNH,
    functionPct,
    pathResults,
    ok: thresholdErrors.length === 0,
    error: thresholdErrors.length > 0 ? thresholdErrors.join('; ') : undefined,
  };
}

function getArgValue(args, flag, fallback = '') {
  const idx = args.indexOf(flag);
  if (idx !== -1 && args[idx + 1]) {
    return args[idx + 1];
  }
  return fallback;
}

function getArgValues(args, flag) {
  const values = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag && args[i + 1]) {
      values.push(args[i + 1]);
      i += 1;
    }
  }
  return values;
}

export function main(argv = process.argv.slice(2)) {
  const a11yDir = getArgValue(argv, '--a11y-dir');
  const a11yOut = getArgValue(argv, '--a11y-out', 'test-results/jest-a11y-violations.json');
  const coverageDir = getArgValue(argv, '--coverage-dir');
  const coverageOut = getArgValue(argv, '--coverage-out', 'coverage/lcov.info');
  const expectedShards = Number.parseInt(getArgValue(argv, '--expected-shards', '0'), 10) || 0;
  const minLines = Number.parseFloat(getArgValue(argv, '--min-lines', '0')) || 0;
  const minBranches = Number.parseFloat(getArgValue(argv, '--min-branches', '0')) || 0;
  const minFunctions = Number.parseFloat(getArgValue(argv, '--min-functions', '0')) || 0;
  const rawPathThresholds = getArgValues(argv, '--path-threshold');

  let pathThresholds = [];
  try {
    pathThresholds = rawPathThresholds.map(parsePathThresholdSpec);
  } catch (err) {
    console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
    return;
  }

  let failed = false;

  if (a11yDir) {
    const a11yRes = mergeJestA11yShards({
      inputDir: a11yDir,
      outputFile: a11yOut,
      expectedShards,
    });
    console.log(
      `Merged ${a11yRes.shardCount} Jest a11y shard(s) (${a11yRes.mergedCount} violation(s)) -> ${a11yOut}`
    );
    if (!a11yRes.ok) {
      console.error(`❌ ${a11yRes.error ?? 'Missing Jest a11y shards.'}`);
      failed = true;
    }
  }

  if (coverageDir) {
    const covRes = mergeLcovShards({
      inputDir: coverageDir,
      outputFile: coverageOut,
      expectedShards,
      minLines,
      minBranches,
      minFunctions,
      pathThresholds,
    });
    console.log(
      `Merged ${covRes.shardCount} coverage shard(s): lines ${covRes.linesHit}/${covRes.linesFound} (${covRes.linePct.toFixed(2)}%), branches ${covRes.branchesHit}/${covRes.branchesFound} (${covRes.branchPct.toFixed(2)}%), functions ${covRes.functionsHit}/${covRes.functionsFound} (${covRes.functionPct.toFixed(2)}%) -> ${coverageOut}`
    );
    for (const pathRes of covRes.pathResults) {
      console.log(
        `  Path ${pathRes.pathPrefix} (${pathRes.matchedFiles} file(s)): lines ${pathRes.linesHit}/${pathRes.linesFound} (${pathRes.linePct.toFixed(2)}%), branches ${pathRes.branchesHit}/${pathRes.branchesFound} (${pathRes.branchPct.toFixed(2)}%), functions ${pathRes.functionsHit}/${pathRes.functionsFound} (${pathRes.functionPct.toFixed(2)}%)`
      );
    }
    if (!covRes.ok) {
      console.error(`❌ ${covRes.error ?? 'Coverage merge or threshold check failed.'}`);
      failed = true;
    }
  }

  if (failed) {
    process.exit(1);
  }
}

const isDirectCall =
  typeof process.argv[1] === 'string' &&
  process.argv[1].endsWith('merge-jest-artifacts.mjs');

if (isDirectCall) {
  main();
}
