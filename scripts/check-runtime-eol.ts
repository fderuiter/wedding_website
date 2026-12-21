import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

export type RuntimeProduct = 'node' | 'debian' | 'postgres';

export interface RuntimeEolEntry {
  /** Human-readable release label (e.g. "Node.js 22 LTS", "Debian 12 (bookworm)"). */
  label: string;
  /** Regular active/security support EOL date (YYYY-MM-DD, UTC). */
  eol: string;
  /** Optional extended LTS EOL date (YYYY-MM-DD, UTC), e.g. Debian LTS. */
  ltsEol?: string;
  /** Explicit maintainer acknowledgment required to rely on `ltsEol` once `eol` has passed. */
  ltsAcknowledged?: boolean;
  /** Documented rationale when `ltsAcknowledged` is true. */
  ltsAcknowledgedReason?: string;
}

export interface RuntimeEolManifest {
  node: Record<string, RuntimeEolEntry>;
  debian: Record<string, RuntimeEolEntry>;
  postgres: Record<string, RuntimeEolEntry>;
}

export interface DetectedRuntimePin {
  product: RuntimeProduct;
  cycle: string;
  rawValue: string;
  source: string;
}

export type RuntimeEvaluationStatus = 'ok' | 'lts-acknowledged' | 'warning' | 'expired' | 'error';

export interface RuntimeEvaluationResult {
  pin: DetectedRuntimePin;
  label: string;
  status: RuntimeEvaluationStatus;
  effectiveEol: string | null;
  regularEol: string | null;
  daysRemaining: number | null;
  message: string;
}

export interface RuntimeEolCheckReport {
  ok: boolean;
  checkedDate: string;
  warningWindowDays: number;
  results: RuntimeEvaluationResult[];
  warnings: string[];
  errors: string[];
}

export interface CheckRuntimeEolOptions {
  rootDir?: string;
  now?: Date | string;
  manifest?: RuntimeEolManifest;
  warningWindowDays?: number;
}

export const DEFAULT_WARNING_WINDOW_DAYS = 180;

/**
 * Checked-in offline EOL schedule for pinned project runtimes.
 * Sources:
 * - Node.js Release Working Group schedule (https://github.com/nodejs/release#release-schedule)
 * - Debian Releases & LTS schedule (https://wiki.debian.org/LTS)
 * - PostgreSQL Versioning Policy (https://www.postgresql.org/support/versioning/)
 */
export const RUNTIME_EOL_MANIFEST: RuntimeEolManifest = {
  node: {
    '20': {
      label: 'Node.js 20 LTS',
      eol: '2026-04-30',
    },
    '22': {
      label: 'Node.js 22 LTS',
      eol: '2027-04-30',
    },
    '24': {
      label: 'Node.js 24 LTS',
      eol: '2028-04-30',
    },
    '26': {
      label: 'Node.js 26 LTS',
      eol: '2029-04-30',
    },
  },
  debian: {
    bullseye: {
      label: 'Debian 11 (bullseye)',
      eol: '2024-08-14',
      ltsEol: '2026-08-31',
    },
    bookworm: {
      label: 'Debian 12 (bookworm)',
      eol: '2026-06-10',
      ltsEol: '2028-06-30',
      ltsAcknowledged: true,
      ltsAcknowledgedReason:
        'Debian 12 (bookworm) LTS security updates continue until 2028-06-30 while Node.js 22 bookworm-slim base images remain pinned.',
    },
    trixie: {
      label: 'Debian 13 (trixie)',
      eol: '2028-08-09',
      ltsEol: '2030-06-30',
    },
  },
  postgres: {
    '14': {
      label: 'PostgreSQL 14',
      eol: '2026-11-12',
    },
    '15': {
      label: 'PostgreSQL 15',
      eol: '2027-11-11',
    },
    '16': {
      label: 'PostgreSQL 16',
      eol: '2028-11-09',
    },
    '17': {
      label: 'PostgreSQL 17',
      eol: '2029-11-08',
    },
    '18': {
      label: 'PostgreSQL 18',
      eol: '2030-11-14',
    },
  },
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function parseIsoDateToUtcMs(isoDate: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) {
    throw new Error(`Invalid ISO date "${isoDate}". Expected YYYY-MM-DD.`);
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  return Date.UTC(year, month - 1, day);
}

function resolveUtcDate(now?: Date | string): { isoDate: string; utcMs: number } {
  if (typeof now === 'string') {
    const trimmed = now.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return { isoDate: trimmed, utcMs: parseIsoDateToUtcMs(trimmed) };
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error(`Invalid date string "${now}".`);
    }
    const utcMs = Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate());
    return { isoDate: new Date(utcMs).toISOString().slice(0, 10), utcMs };
  }

  const dateObj = now ?? new Date();
  if (Number.isNaN(dateObj.getTime())) {
    throw new Error('Invalid Date object supplied to checkRuntimeEol.');
  }
  const utcMs = Date.UTC(dateObj.getUTCFullYear(), dateObj.getUTCMonth(), dateObj.getUTCDate());
  return { isoDate: new Date(utcMs).toISOString().slice(0, 10), utcMs };
}

function diffDaysUtc(fromUtcMs: number, toIsoDate: string): number {
  const targetUtcMs = parseIsoDateToUtcMs(toIsoDate);
  return Math.floor((targetUtcMs - fromUtcMs) / MS_PER_DAY);
}

const FLOATING_DEBIAN_TAGS = new Set([
  'latest',
  'stable',
  'oldstable',
  'testing',
  'unstable',
  'slim',
]);

function splitImageRef(imageRef: string): { imageName: string; tag: string } {
  const atIdx = imageRef.indexOf('@');
  const nameAndTag = atIdx === -1 ? imageRef : imageRef.slice(0, atIdx);
  const lastSlash = nameAndTag.lastIndexOf('/');
  const lastSegment = lastSlash === -1 ? nameAndTag : nameAndTag.slice(lastSlash + 1);
  const colonIdx = lastSegment.indexOf(':');
  const imageName = (colonIdx === -1 ? lastSegment : lastSegment.slice(0, colonIdx)).toLowerCase();
  const tag = colonIdx === -1 ? '' : lastSegment.slice(colonIdx + 1).toLowerCase();
  return { imageName, tag };
}

function parseContainerImagePins(
  imageRef: string,
  source: string,
  rawValue: string,
  allowedProducts: readonly RuntimeProduct[]
): {
  imageProduct: RuntimeProduct | null;
  pins: DetectedRuntimePin[];
  errors: string[];
} {
  const { imageName, tag } = splitImageRef(imageRef);

  if (imageName === 'node' && allowedProducts.includes('node')) {
    const pins: DetectedRuntimePin[] = [];
    const errors: string[] = [];
    const tagMatch = /^(\d+)(?:\.\d+){0,2}(?:-(.+))?$/.exec(tag);
    if (!tagMatch) {
      errors.push(`${source}: Unable to parse Node.js major version from "${imageRef}".`);
      return { imageProduct: 'node', pins, errors };
    }

    pins.push({
      product: 'node',
      cycle: tagMatch[1],
      rawValue,
      source,
    });

    const variant = tagMatch[2];
    if (variant && !variant.startsWith('alpine')) {
      const codename = variant.replace(/-slim$/, '').replace(/-\d+$/, '');
      if (variant === 'slim' || !/^[a-z]+$/.test(codename) || FLOATING_DEBIAN_TAGS.has(codename)) {
        errors.push(`${source}: Unable to parse Debian codename from "${imageRef}".`);
      } else {
        pins.push({
          product: 'debian',
          cycle: codename,
          rawValue,
          source,
        });
      }
    }

    return { imageProduct: 'node', pins, errors };
  }

  if (imageName === 'debian' && allowedProducts.includes('debian')) {
    const codename = tag.replace(/-slim$/, '').replace(/-\d+$/, '');
    if (!tag || !/^[a-z]+$/.test(codename) || FLOATING_DEBIAN_TAGS.has(codename)) {
      return {
        imageProduct: 'debian',
        pins: [],
        errors: [`${source}: Unable to parse Debian codename from "${imageRef}".`],
      };
    }

    return {
      imageProduct: 'debian',
      pins: [
        {
          product: 'debian',
          cycle: codename,
          rawValue,
          source,
        },
      ],
      errors: [],
    };
  }

  if (imageName === 'postgres' && allowedProducts.includes('postgres')) {
    const pgMatch = /^(\d+)(?:[.-].*)?$/.exec(tag);
    if (!pgMatch) {
      return {
        imageProduct: 'postgres',
        pins: [],
        errors: [`${source}: Unable to parse PostgreSQL major version from "${imageRef}".`],
      };
    }

    return {
      imageProduct: 'postgres',
      pins: [
        {
          product: 'postgres',
          cycle: pgMatch[1],
          rawValue,
          source,
        },
      ],
      errors: [],
    };
  }

  return { imageProduct: null, pins: [], errors: [] };
}

export function parseDockerfilePins(
  dockerfileContent: string,
  filePath = 'Dockerfile',
  requiredProducts: readonly ('node' | 'debian')[] = ['node', 'debian']
): {
  pins: DetectedRuntimePin[];
  errors: string[];
} {
  const pins: DetectedRuntimePin[] = [];
  const errors: string[] = [];
  const seenImageProducts = new Set<RuntimeProduct>();
  const declaredStages = new Set<string>();
  let stageIndex = 0;

  for (const rawLine of dockerfileContent.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    if (!/^FROM\s+/i.test(trimmed)) {
      continue;
    }

    stageIndex += 1;
    const tokens = trimmed.replace(/^FROM\s+/i, '').trim().split(/\s+/);
    let idx = 0;
    while (idx < tokens.length && tokens[idx].startsWith('--')) {
      idx += 1;
    }

    const imageRef = tokens[idx];
    if (!imageRef) {
      errors.push(`${filePath} (stage ${stageIndex}): Missing base image in "${trimmed}".`);
      continue;
    }

    let stageName: string | undefined;
    if (
      tokens[idx + 1] &&
      tokens[idx + 1].toLowerCase() === 'as' &&
      tokens[idx + 2]
    ) {
      stageName = tokens[idx + 2];
    }

    const isStageReference =
      !imageRef.includes(':') &&
      !imageRef.includes('@') &&
      !imageRef.includes('/') &&
      declaredStages.has(imageRef.toLowerCase());

    if (stageName) {
      declaredStages.add(stageName.toLowerCase());
    }

    if (isStageReference) {
      continue;
    }

    const source = stageName ? `${filePath} (${stageName})` : `${filePath} (stage ${stageIndex})`;
    const parsed = parseContainerImagePins(imageRef, source, trimmed, ['node', 'debian']);
    if (parsed.imageProduct) {
      seenImageProducts.add(parsed.imageProduct);
    }
    pins.push(...parsed.pins);
    errors.push(...parsed.errors);
  }

  if (requiredProducts.includes('node') && !seenImageProducts.has('node')) {
    errors.push(`${filePath}: Unable to find a pinned "FROM node:<major>..." base image.`);
  }
  if (requiredProducts.includes('debian') && !seenImageProducts.has('debian')) {
    errors.push(`${filePath}: Unable to find a pinned "FROM debian:<codename>..." runner image.`);
  }

  return { pins, errors };
}

export function parseDockerComposePins(
  composeContent: string,
  filePath = 'docker-compose.yml',
  requiredProducts: readonly RuntimeProduct[] = ['postgres']
): {
  pins: DetectedRuntimePin[];
  errors: string[];
} {
  const pins: DetectedRuntimePin[] = [];
  const errors: string[] = [];

  let parsedDoc: unknown;
  try {
    parsedDoc = parseYaml(composeContent);
  } catch (err) {
    return {
      pins: [],
      errors: [
        `${filePath}: Failed to parse YAML (${err instanceof Error ? err.message : String(err)}).`,
      ],
    };
  }

  if (!parsedDoc || typeof parsedDoc !== 'object' || Array.isArray(parsedDoc)) {
    return {
      pins: [],
      errors: [`${filePath}: Missing or invalid top-level Compose mapping.`],
    };
  }

  const services = (parsedDoc as Record<string, unknown>).services;
  if (!services || typeof services !== 'object' || Array.isArray(services)) {
    return {
      pins: [],
      errors: [`${filePath}: Missing or invalid "services" mapping.`],
    };
  }

  const seenImageProducts = new Set<RuntimeProduct>();

  for (const [serviceName, serviceConfig] of Object.entries(services)) {
    if (!serviceConfig || typeof serviceConfig !== 'object' || Array.isArray(serviceConfig)) {
      continue;
    }
    const image = (serviceConfig as Record<string, unknown>).image;
    if (typeof image !== 'string' || !image.trim()) {
      continue;
    }

    const imageRef = image.trim();
    const source = `${filePath} (${serviceName})`;
    const parsed = parseContainerImagePins(imageRef, source, imageRef, [
      'postgres',
      'node',
      'debian',
    ]);
    if (parsed.imageProduct) {
      seenImageProducts.add(parsed.imageProduct);
    }
    pins.push(...parsed.pins);
    errors.push(...parsed.errors);
  }

  if (requiredProducts.includes('postgres') && !seenImageProducts.has('postgres')) {
    errors.push(`${filePath}: Unable to find a pinned "postgres:<major>..." image.`);
  }
  if (requiredProducts.includes('node') && !seenImageProducts.has('node')) {
    errors.push(`${filePath}: Unable to find a pinned "node:<major>..." image.`);
  }
  if (requiredProducts.includes('debian') && !seenImageProducts.has('debian')) {
    errors.push(`${filePath}: Unable to find a pinned "debian:<codename>..." image.`);
  }

  return { pins, errors };
}

export function parseNodeVersionFilePin(
  content: string,
  filePath: string
): {
  pins: DetectedRuntimePin[];
  errors: string[];
} {
  const trimmed = content.trim();
  const match = /^v?(\d+)(?:\.\d+)*$/.exec(trimmed);
  if (!match) {
    return {
      pins: [],
      errors: [`${filePath}: Unable to parse Node.js major version from "${trimmed}".`],
    };
  }
  return {
    pins: [
      {
        product: 'node',
        cycle: match[1],
        rawValue: trimmed,
        source: filePath,
      },
    ],
    errors: [],
  };
}

export function parseNvmrcPin(nvmrcContent: string): {
  pins: DetectedRuntimePin[];
  errors: string[];
} {
  return parseNodeVersionFilePin(nvmrcContent, '.nvmrc');
}

export function parsePackageJsonNodePin(packageJsonContent: string): {
  pins: DetectedRuntimePin[];
  errors: string[];
} {
  let parsed: { engines?: { node?: unknown } };
  try {
    parsed = JSON.parse(packageJsonContent) as { engines?: { node?: unknown } };
  } catch (err) {
    return {
      pins: [],
      errors: [
        `package.json: Failed to parse JSON (${err instanceof Error ? err.message : String(err)}).`,
      ],
    };
  }

  const nodeRange = parsed.engines?.node;
  if (typeof nodeRange !== 'string' || !nodeRange.trim()) {
    return {
      pins: [],
      errors: ['package.json: Missing "engines.node" version specification.'],
    };
  }

  const majorMatch = /(\d+)(?:\.\d+){0,2}/.exec(nodeRange);
  if (!majorMatch) {
    return {
      pins: [],
      errors: [`package.json: Unable to parse Node.js major version from engines.node "${nodeRange}".`],
    };
  }

  return {
    pins: [
      {
        product: 'node',
        cycle: majorMatch[1],
        rawValue: nodeRange.trim(),
        source: 'package.json (engines.node)',
      },
    ],
    errors: [],
  };
}

export function evaluateRuntimePin(
  pin: DetectedRuntimePin,
  nowUtcMs: number,
  manifest: RuntimeEolManifest,
  warningWindowDays: number
): RuntimeEvaluationResult {
  const entry = manifest[pin.product]?.[pin.cycle];
  if (!entry) {
    return {
      pin,
      label: `${pin.product} ${pin.cycle}`,
      status: 'error',
      effectiveEol: null,
      regularEol: null,
      daysRemaining: null,
      message: `${pin.source}: Unknown ${pin.product} release cycle "${pin.cycle}" (not present in checked-in EOL manifest).`,
    };
  }

  const regularDaysRemaining = diffDaysUtc(nowUtcMs, entry.eol);

  if (regularDaysRemaining >= 0) {
    if (regularDaysRemaining <= warningWindowDays) {
      return {
        pin,
        label: entry.label,
        status: 'warning',
        effectiveEol: entry.eol,
        regularEol: entry.eol,
        daysRemaining: regularDaysRemaining,
        message: `${pin.source}: ${entry.label} reaches EOL on ${entry.eol} (${regularDaysRemaining} day(s) remaining; within ${warningWindowDays}-day warning window).`,
      };
    }
    return {
      pin,
      label: entry.label,
      status: 'ok',
      effectiveEol: entry.eol,
      regularEol: entry.eol,
      daysRemaining: regularDaysRemaining,
      message: `${pin.source}: ${entry.label} is supported until ${entry.eol} (${regularDaysRemaining} day(s) remaining).`,
    };
  }

  // Regular EOL has passed. Check for valid, explicit LTS acknowledgment metadata.
  const hasValidLtsAck =
    typeof entry.ltsEol === 'string' &&
    entry.ltsEol.trim().length > 0 &&
    entry.ltsAcknowledged === true &&
    typeof entry.ltsAcknowledgedReason === 'string' &&
    entry.ltsAcknowledgedReason.trim().length > 0;

  if (!hasValidLtsAck) {
    const ltsHint = entry.ltsEol
      ? ` (LTS continues until ${entry.ltsEol}, but explicit ltsAcknowledged metadata is missing).`
      : '.';
    return {
      pin,
      label: entry.label,
      status: 'expired',
      effectiveEol: entry.eol,
      regularEol: entry.eol,
      daysRemaining: regularDaysRemaining,
      message: `${pin.source}: ${entry.label} passed EOL on ${entry.eol} (${Math.abs(regularDaysRemaining)} day(s) ago)${ltsHint}`,
    };
  }

  const ltsDaysRemaining = diffDaysUtc(nowUtcMs, entry.ltsEol!);
  if (ltsDaysRemaining < 0) {
    return {
      pin,
      label: entry.label,
      status: 'expired',
      effectiveEol: entry.ltsEol!,
      regularEol: entry.eol,
      daysRemaining: ltsDaysRemaining,
      message: `${pin.source}: ${entry.label} passed acknowledged LTS EOL on ${entry.ltsEol} (${Math.abs(ltsDaysRemaining)} day(s) ago).`,
    };
  }

  if (ltsDaysRemaining <= warningWindowDays) {
    return {
      pin,
      label: entry.label,
      status: 'warning',
      effectiveEol: entry.ltsEol!,
      regularEol: entry.eol,
      daysRemaining: ltsDaysRemaining,
      message: `${pin.source}: ${entry.label} (LTS acknowledged: ${entry.ltsAcknowledgedReason}) reaches LTS EOL on ${entry.ltsEol} (${ltsDaysRemaining} day(s) remaining; within ${warningWindowDays}-day warning window).`,
    };
  }

  return {
    pin,
    label: entry.label,
    status: 'lts-acknowledged',
    effectiveEol: entry.ltsEol!,
    regularEol: entry.eol,
    daysRemaining: ltsDaysRemaining,
    message: `${pin.source}: ${entry.label} regular EOL was ${entry.eol}; LTS acknowledged until ${entry.ltsEol} (${ltsDaysRemaining} day(s) remaining).`,
  };
}

export function checkRuntimeEol(options: CheckRuntimeEolOptions = {}): RuntimeEolCheckReport {
  const rootDir = options.rootDir ?? process.cwd();
  const manifest = options.manifest ?? RUNTIME_EOL_MANIFEST;
  const warningWindowDays = options.warningWindowDays ?? DEFAULT_WARNING_WINDOW_DAYS;
  const { isoDate: checkedDate, utcMs: nowUtcMs } = resolveUtcDate(options.now);

  const pins: DetectedRuntimePin[] = [];
  const parseErrors: string[] = [];

  const fileParsers: Array<{
    relPath: string;
    parse: (content: string) => { pins: DetectedRuntimePin[]; errors: string[] };
  }> = [
    {
      relPath: 'Dockerfile',
      parse: (content) => parseDockerfilePins(content, 'Dockerfile', ['node', 'debian']),
    },
    {
      relPath: 'docker-compose.yml',
      parse: (content) => parseDockerComposePins(content, 'docker-compose.yml', ['postgres']),
    },
    {
      relPath: '.devcontainer/Dockerfile',
      parse: (content) => parseDockerfilePins(content, '.devcontainer/Dockerfile', ['node']),
    },
    {
      relPath: '.devcontainer/docker-compose.yml',
      parse: (content) =>
        parseDockerComposePins(content, '.devcontainer/docker-compose.yml', ['postgres']),
    },
    {
      relPath: '.nvmrc',
      parse: (content) => parseNodeVersionFilePin(content, '.nvmrc'),
    },
    {
      relPath: '.node-version',
      parse: (content) => parseNodeVersionFilePin(content, '.node-version'),
    },
    { relPath: 'package.json', parse: parsePackageJsonNodePin },
  ];

  for (const { relPath, parse } of fileParsers) {
    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath)) {
      parseErrors.push(`${relPath}: File not found at ${absPath}.`);
      continue;
    }
    const content = fs.readFileSync(absPath, 'utf8');
    const parsed = parse(content);
    pins.push(...parsed.pins);
    parseErrors.push(...parsed.errors);
  }

  const results = pins.map((pin) =>
    evaluateRuntimePin(pin, nowUtcMs, manifest, warningWindowDays)
  );
  const warnings = results.filter((r) => r.status === 'warning').map((r) => r.message);
  const errors = [
    ...parseErrors,
    ...results.filter((r) => r.status === 'expired' || r.status === 'error').map((r) => r.message),
  ];

  return {
    ok: errors.length === 0,
    checkedDate,
    warningWindowDays,
    results,
    warnings,
    errors,
  };
}

export function main(options: CheckRuntimeEolOptions = {}): number {
  const report = checkRuntimeEol(options);

  console.log(
    `Checking pinned runtime EOL dates as of ${report.checkedDate} (warning window: ${report.warningWindowDays} days)...`
  );
  for (const res of report.results) {
    const icon =
      res.status === 'ok' || res.status === 'lts-acknowledged'
        ? '✅'
        : res.status === 'warning'
          ? '⚠️'
          : '❌';
    console.log(`  ${icon} ${res.message}`);
  }

  if (report.warnings.length > 0) {
    console.warn(
      `\n⚠️  ${report.warnings.length} runtime pin(s) are within ${report.warningWindowDays} days of EOL (non-blocking warning).`
    );
  }

  if (!report.ok) {
    console.error(`\n❌ Runtime EOL check failed with ${report.errors.length} error(s):`);
    for (const err of report.errors) {
      console.error(`  - ${err}`);
    }
    return 1;
  }

  console.log('\n✅ All pinned runtimes are within their active or acknowledged LTS support windows.');
  return 0;
}

const isDirectCall =
  typeof process.argv[1] === 'string' &&
  (process.argv[1].endsWith('check-runtime-eol.ts') ||
    process.argv[1].endsWith('check-runtime-eol.js'));

if (isDirectCall) {
  const exitCode = main();
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
