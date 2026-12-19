import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const STABLE_SEMVER_REGEX = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SEMVER_WITH_PRERELEASE_REGEX =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

export interface VersionParityOptions {
  cwd?: string;
  expectedTag?: string;
}

export interface VersionParityResult {
  ok: boolean;
  errors: string[];
  packageVersion: string | null;
  lockfileVersion: string | null;
  changelogVersion: string | null;
}

export interface PrepareReleaseOptions {
  version: string;
  date?: string;
  cwd?: string;
  dryRun?: boolean;
}

export interface PrepareReleaseResult {
  version: string;
  date: string;
  updatedFiles: string[];
}

export function parseSemver(rawVersion: string): ParsedSemver | null {
  const normalized = rawVersion.trim().replace(/^v/, '');
  const match = normalized.match(STABLE_SEMVER_REGEX);
  if (!match) {
    return null;
  }
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
  };
}

export function compareSemver(lhs: string, rhs: string): number {
  const parsedLhs = parseSemver(lhs);
  const parsedRhs = parseSemver(rhs);
  if (!parsedLhs || !parsedRhs) {
    throw new Error(`Cannot compare non-SemVer versions: "${lhs}" vs "${rhs}"`);
  }
  if (parsedLhs.major !== parsedRhs.major) {
    return parsedLhs.major < parsedRhs.major ? -1 : 1;
  }
  if (parsedLhs.minor !== parsedRhs.minor) {
    return parsedLhs.minor < parsedRhs.minor ? -1 : 1;
  }
  if (parsedLhs.patch !== parsedRhs.patch) {
    return parsedLhs.patch < parsedRhs.patch ? -1 : 1;
  }
  return 0;
}

export function extractLatestChangelogVersion(changelogContent: string): string | null {
  const lines = changelogContent.split(/\r?\n/);
  let inFence = false;

  for (const line of lines) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    const headingMatch = line.match(/^##\s+\[([^\]]+)\]/);
    if (!headingMatch) {
      continue;
    }
    const headingLabel = headingMatch[1].trim();
    if (headingLabel.toLowerCase() === 'unreleased') {
      continue;
    }
    return headingLabel;
  }

  return null;
}

export function verifyVersionParity(options: VersionParityOptions = {}): VersionParityResult {
  const cwd = options.cwd ?? process.cwd();
  const errors: string[] = [];

  let packageVersion: string | null = null;
  let lockfileVersion: string | null = null;
  let changelogVersion: string | null = null;

  const packageJsonPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(packageJsonPath)) {
    errors.push('package.json is missing.');
  } else {
    try {
      const parsedPkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as {
        version?: unknown;
      };
      if (typeof parsedPkg.version !== 'string' || !parsedPkg.version.trim()) {
        errors.push('package.json is missing a non-empty string "version" field.');
      } else {
        packageVersion = parsedPkg.version.trim();
        if (!SEMVER_WITH_PRERELEASE_REGEX.test(packageVersion)) {
          errors.push(
            `package.json "version" ("${packageVersion}") is not a valid three-part SemVer string (MAJOR.MINOR.PATCH).`
          );
        }
      }
    } catch (err) {
      errors.push(`Failed to parse package.json: ${(err as Error).message}`);
    }
  }

  const lockfilePath = path.join(cwd, 'package-lock.json');
  if (fs.existsSync(lockfilePath)) {
    try {
      const parsedLock = JSON.parse(fs.readFileSync(lockfilePath, 'utf8')) as {
        version?: unknown;
        packages?: Record<string, { version?: unknown }>;
      };
      if (typeof parsedLock.version === 'string' && parsedLock.version.trim()) {
        lockfileVersion = parsedLock.version.trim();
      } else {
        errors.push('package-lock.json is missing a top-level "version" field.');
      }
      if (packageVersion && lockfileVersion && lockfileVersion !== packageVersion) {
        errors.push(
          `package-lock.json top-level "version" ("${lockfileVersion}") does not match package.json "version" ("${packageVersion}").`
        );
      }
      const rootPackageEntry = parsedLock.packages?.[''];
      if (rootPackageEntry && typeof rootPackageEntry.version === 'string') {
        const rootEntryVersion = rootPackageEntry.version.trim();
        if (packageVersion && rootEntryVersion !== packageVersion) {
          errors.push(
            `package-lock.json packages[""].version ("${rootEntryVersion}") does not match package.json "version" ("${packageVersion}").`
          );
        }
      }
    } catch (err) {
      errors.push(`Failed to parse package-lock.json: ${(err as Error).message}`);
    }
  }

  const changelogPath = path.join(cwd, 'CHANGELOG.md');
  if (!fs.existsSync(changelogPath)) {
    errors.push('CHANGELOG.md is missing.');
  } else {
    const changelogContent = fs.readFileSync(changelogPath, 'utf8');
    changelogVersion = extractLatestChangelogVersion(changelogContent);
    if (!changelogVersion) {
      errors.push('CHANGELOG.md does not contain a versioned release heading (e.g. "## [2.1.0] - YYYY-MM-DD").');
    } else if (!SEMVER_WITH_PRERELEASE_REGEX.test(changelogVersion)) {
      errors.push(
        `CHANGELOG.md latest release heading "[${changelogVersion}]" is not a valid three-part SemVer string (MAJOR.MINOR.PATCH).`
      );
    } else if (packageVersion && changelogVersion !== packageVersion) {
      errors.push(
        `package.json "version" ("${packageVersion}") does not match latest CHANGELOG.md release heading "[${changelogVersion}]".`
      );
    }
  }

  if (options.expectedTag !== undefined) {
    const normalizedTag = options.expectedTag.trim().replace(/^v/, '').replace(/\+.*$/, '');
    if (!SEMVER_WITH_PRERELEASE_REGEX.test(normalizedTag)) {
      errors.push(
        `Release tag "${options.expectedTag}" is not a valid three-part SemVer tag (expected vMAJOR.MINOR.PATCH).`
      );
    } else {
      if (packageVersion && packageVersion !== normalizedTag) {
        errors.push(
          `Release tag "${options.expectedTag}" ("${normalizedTag}") does not match package.json "version" ("${packageVersion}").`
        );
      }
      if (changelogVersion && changelogVersion !== normalizedTag) {
        errors.push(
          `Release tag "${options.expectedTag}" ("${normalizedTag}") does not match latest CHANGELOG.md release heading "[${changelogVersion}]".`
        );
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    packageVersion,
    lockfileVersion,
    changelogVersion,
  };
}

function getTodayUtcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function extractUnreleasedBody(changelogContent: string): {
  headingLineIndex: number;
  body: string;
  lines: string[];
} {
  const lines = changelogContent.split(/\r?\n/);
  let inFence = false;
  let headingLineIndex = -1;
  const bodyLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence;
    }
    if (!inFence && /^##\s+\[Unreleased\]\s*$/i.test(line)) {
      headingLineIndex = i;
      continue;
    }
    if (headingLineIndex !== -1) {
      if (!inFence && /^##\s+\[[^\]]+\]/.test(line)) {
        break;
      }
      bodyLines.push(line);
    }
  }

  return { headingLineIndex, body: bodyLines.join('\n'), lines };
}

export function prepareRelease(options: PrepareReleaseOptions): PrepareReleaseResult {
  const cwd = options.cwd ?? process.cwd();
  const normalizedVersion = options.version.trim().replace(/^v/, '');
  if (!parseSemver(normalizedVersion)) {
    throw new Error(
      `Invalid release version "${options.version}". Expected three-part SemVer MAJOR.MINOR.PATCH (e.g. 2.1.0).`
    );
  }

  const releaseDate = (options.date ?? getTodayUtcDate()).trim();
  if (!ISO_DATE_REGEX.test(releaseDate)) {
    throw new Error(`Invalid release date "${releaseDate}". Expected YYYY-MM-DD.`);
  }

  const packageJsonPath = path.join(cwd, 'package.json');
  const lockfilePath = path.join(cwd, 'package-lock.json');
  const changelogPath = path.join(cwd, 'CHANGELOG.md');

  if (!fs.existsSync(packageJsonPath)) {
    throw new Error('package.json is missing.');
  }
  if (!fs.existsSync(changelogPath)) {
    throw new Error('CHANGELOG.md is missing.');
  }

  const changelogRaw = fs.readFileSync(changelogPath, 'utf8');
  const latestChangelogVersion = extractLatestChangelogVersion(changelogRaw);
  if (latestChangelogVersion && parseSemver(latestChangelogVersion)) {
    if (compareSemver(normalizedVersion, latestChangelogVersion) <= 0) {
      throw new Error(
        `Target version "${normalizedVersion}" must be greater than the latest CHANGELOG.md release "${latestChangelogVersion}".`
      );
    }
  }

  const { headingLineIndex, body, lines } = extractUnreleasedBody(changelogRaw);
  if (headingLineIndex === -1) {
    throw new Error('CHANGELOG.md is missing an "## [Unreleased]" heading.');
  }

  const hasSubstantiveNotes = /^\s*(?:###\s+\S|-\s+\S|\d+\.\s+\S)/m.test(body);
  if (!hasSubstantiveNotes) {
    throw new Error(
      'CHANGELOG.md "## [Unreleased]" section has no release entries to cut over.'
    );
  }

  const updatedChangelogLines = [
    ...lines.slice(0, headingLineIndex),
    '## [Unreleased]',
    '',
    '> **Adopter Action Required**: No',
    '',
    '---',
    '',
    `## [${normalizedVersion}] - ${releaseDate}`,
    ...lines.slice(headingLineIndex + 1),
  ];
  const updatedChangelog = `${updatedChangelogLines.join('\n').replace(/\n*$/, '\n')}`;

  const pkgJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8')) as Record<string, unknown>;
  pkgJson.version = normalizedVersion;
  const updatedPackageJson = `${JSON.stringify(pkgJson, null, 2)}\n`;

  const updatedFiles: string[] = ['package.json', 'CHANGELOG.md'];
  let updatedLockfile: string | null = null;

  if (fs.existsSync(lockfilePath)) {
    const lockJson = JSON.parse(fs.readFileSync(lockfilePath, 'utf8')) as {
      version?: string;
      packages?: Record<string, { version?: string }>;
    };
    lockJson.version = normalizedVersion;
    if (lockJson.packages && lockJson.packages['']) {
      lockJson.packages[''].version = normalizedVersion;
    }
    updatedLockfile = `${JSON.stringify(lockJson, null, 2)}\n`;
    updatedFiles.push('package-lock.json');
  }

  if (!options.dryRun) {
    fs.writeFileSync(packageJsonPath, updatedPackageJson, 'utf8');
    if (updatedLockfile !== null) {
      fs.writeFileSync(lockfilePath, updatedLockfile, 'utf8');
    }
    fs.writeFileSync(changelogPath, updatedChangelog, 'utf8');

    const parity = verifyVersionParity({ cwd, expectedTag: `v${normalizedVersion}` });
    if (!parity.ok) {
      throw new Error(`Post-update version parity check failed:\n- ${parity.errors.join('\n- ')}`);
    }
  }

  return {
    version: normalizedVersion,
    date: releaseDate,
    updatedFiles,
  };
}

function runCli(argv: string[]): number {
  const args = argv.slice(2);
  const checkOnly = args.includes('--check');
  const dryRun = args.includes('--dry-run');

  const getFlagValue = (flag: string): string | undefined => {
    const idx = args.indexOf(flag);
    if (idx === -1 || idx + 1 >= args.length) {
      return undefined;
    }
    return args[idx + 1];
  };

  if (checkOnly) {
    const expectedTag = getFlagValue('--tag');
    const result = verifyVersionParity({ cwd: process.cwd(), expectedTag });
    if (!result.ok) {
      console.error('❌ Release version parity check failed:');
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
      return 1;
    }
    const tagSummary = expectedTag ? `, tag=${expectedTag}` : '';
    console.log(
      `✅ Release version parity verified (package.json=${result.packageVersion}, package-lock.json=${result.lockfileVersion ?? 'n/a'}, CHANGELOG.md=${result.changelogVersion}${tagSummary}).`
    );
    return 0;
  }

  const positionalVersion = args.find(
    (arg, index) =>
      !arg.startsWith('-') &&
      args[index - 1] !== '--date' &&
      args[index - 1] !== '--tag'
  );
  if (!positionalVersion) {
    console.error(
      'Usage:\n  npx tsx scripts/prepare-release.ts <X.Y.Z> [--date YYYY-MM-DD] [--dry-run]\n  npx tsx scripts/prepare-release.ts --check [--tag vX.Y.Z]'
    );
    return 1;
  }

  try {
    const result = prepareRelease({
      version: positionalVersion,
      date: getFlagValue('--date'),
      cwd: process.cwd(),
      dryRun,
    });
    const modeLabel = dryRun ? 'Dry-run prepared' : 'Prepared';
    const tagName = `v${result.version}`;
    console.log(
      `✅ ${modeLabel} release ${result.version} (${result.date}). Files: ${result.updatedFiles.join(', ')}`
    );
    console.log('Next steps after merging to origin/main:');
    console.log(`  git tag -a ${tagName} -m "Release ${tagName}"`);
    console.log(`  git push origin ${tagName}`);
    console.log(
      'Wait for .github/workflows/publish-artifact.yml and .github/workflows/release.yml to finish publishing GHCR images and the GitHub Release.'
    );
    return 0;
  } catch (err) {
    console.error(`❌ Release preparation failed: ${(err as Error).message}`);
    return 1;
  }
}

const isDirectCall =
  typeof process.argv[1] === 'string' &&
  (path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)) ||
    process.argv[1].endsWith('prepare-release.ts') ||
    process.argv[1].endsWith('prepare-release.js'));

if (isDirectCall) {
  process.exit(runCli(process.argv));
}
