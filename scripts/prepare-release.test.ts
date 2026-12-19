import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  compareSemver,
  extractLatestChangelogVersion,
  parseSemver,
  prepareRelease,
  verifyVersionParity,
} from './prepare-release';

function createFixtureRepo(
  dir: string,
  options: {
    pkgVersion?: string;
    lockVersion?: string;
    rootEntryVersion?: string;
    changelog?: string;
  } = {}
): void {
  const pkgVersion = options.pkgVersion ?? '0.1.0';
  const lockVersion = options.lockVersion ?? pkgVersion;
  const rootEntryVersion = options.rootEntryVersion ?? lockVersion;

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ name: 'wedding_website', version: pkgVersion }, null, 2)}\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'package-lock.json'),
    `${JSON.stringify(
      {
        name: 'wedding_website',
        version: lockVersion,
        lockfileVersion: 3,
        packages: {
          '': {
            name: 'wedding_website',
            version: rootEntryVersion,
          },
        },
      },
      null,
      2
    )}\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'CHANGELOG.md'),
    options.changelog ??
      [
        '# Changelog',
        '',
        '---',
        '',
        '## [Unreleased]',
        '',
        '> **Adopter Action Required**: Yes (Database migration required)',
        '',
        '### 🚀 Application Changes',
        '',
        '- Added prebuilt GHCR Docker Compose overlay.',
        '',
        '---',
        '',
        '## [0.1.0] - 2026-09-15',
        '',
        '> **Adopter Action Required**: Yes (Initial setup)',
        '',
        '### 🚀 Application Changes',
        '',
        '- Initial release.',
        '',
      ].join('\n'),
    'utf8'
  );
}

describe('prepare-release', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-release-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses and compares three-part SemVer strings while rejecting four-part versions', () => {
    expect(parseSemver('2.1.0')).toEqual({ major: 2, minor: 1, patch: 0 });
    expect(parseSemver('v2.1.0')).toEqual({ major: 2, minor: 1, patch: 0 });
    expect(parseSemver('0.3.0.2')).toBeNull();
    expect(parseSemver('2.1')).toBeNull();
    expect(compareSemver('2.0.2', '2.1.0')).toBe(-1);
    expect(compareSemver('2.1.0', '2.1.0')).toBe(0);
    expect(compareSemver('3.0.0', '2.1.0')).toBe(1);
  });

  it('extracts the latest versioned CHANGELOG.md heading while skipping [Unreleased]', () => {
    createFixtureRepo(tempDir);
    const changelog = fs.readFileSync(path.join(tempDir, 'CHANGELOG.md'), 'utf8');
    expect(extractLatestChangelogVersion(changelog)).toBe('0.1.0');
  });

  it('bumps package.json and package-lock.json, cuts over CHANGELOG.md, inserts fresh [Unreleased], and passes version parity', () => {
    createFixtureRepo(tempDir);

    const result = prepareRelease({
      version: '2.1.0',
      date: '2026-12-15',
      cwd: tempDir,
    });

    expect(result).toEqual({
      version: '2.1.0',
      date: '2026-12-15',
      updatedFiles: ['package.json', 'CHANGELOG.md', 'package-lock.json'],
    });

    const pkg = JSON.parse(fs.readFileSync(path.join(tempDir, 'package.json'), 'utf8')) as {
      version: string;
    };
    const lock = JSON.parse(fs.readFileSync(path.join(tempDir, 'package-lock.json'), 'utf8')) as {
      version: string;
      packages: Record<string, { version: string }>;
    };
    const changelog = fs.readFileSync(path.join(tempDir, 'CHANGELOG.md'), 'utf8');

    expect(pkg.version).toBe('2.1.0');
    expect(lock.version).toBe('2.1.0');
    expect(lock.packages[''].version).toBe('2.1.0');
    expect(changelog).toContain('## [Unreleased]\n\n> **Adopter Action Required**: No\n\n---\n\n## [2.1.0] - 2026-12-15');
    expect(changelog).toContain('- Added prebuilt GHCR Docker Compose overlay.');

    const parity = verifyVersionParity({ cwd: tempDir, expectedTag: 'v2.1.0' });
    expect(parity.ok).toBe(true);
    expect(parity.errors).toEqual([]);
  });

  it('supports dry-run without mutating files on disk', () => {
    createFixtureRepo(tempDir);

    const result = prepareRelease({
      version: '2.1.0',
      date: '2026-12-15',
      cwd: tempDir,
      dryRun: true,
    });

    expect(result.version).toBe('2.1.0');
    const pkg = JSON.parse(fs.readFileSync(path.join(tempDir, 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(pkg.version).toBe('0.1.0');
  });

  it('rejects invalid versions, non-advancing versions, and empty [Unreleased] sections', () => {
    createFixtureRepo(tempDir);

    expect(() => prepareRelease({ version: '0.3.0.2', cwd: tempDir })).toThrow(/Invalid release version/);
    expect(() => prepareRelease({ version: '0.1.0', cwd: tempDir })).toThrow(/must be greater than/);

    createFixtureRepo(tempDir, {
      changelog: [
        '# Changelog',
        '',
        '## [Unreleased]',
        '',
        '> **Adopter Action Required**: No',
        '',
        '---',
        '',
        '## [2.1.0] - 2026-12-15',
        '',
        '### 🚀 Application Changes',
        '- Shipped 2.1.0.',
        '',
      ].join('\n'),
    });
    expect(() => prepareRelease({ version: '2.2.0', cwd: tempDir })).toThrow(/no release entries/);
  });

  it('detects version drift across package.json, package-lock.json, CHANGELOG.md, and release tags', () => {
    createFixtureRepo(tempDir, {
      pkgVersion: '2.1.0',
      lockVersion: '2.0.0',
      rootEntryVersion: '2.0.0',
    });

    const drift = verifyVersionParity({ cwd: tempDir, expectedTag: 'v2.2.0' });
    expect(drift.ok).toBe(false);
    expect(drift.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('package-lock.json top-level "version"'),
        expect.stringContaining('package-lock.json packages[""].version'),
        expect.stringContaining('does not match latest CHANGELOG.md release heading "[0.1.0]"'),
        expect.stringContaining('Release tag "v2.2.0" ("2.2.0") does not match package.json "version" ("2.1.0")'),
      ])
    );
  });

  it('prints exact annotated tag push commands and workflow wait reminder from the CLI', () => {
    createFixtureRepo(tempDir);
    const scriptPath = path.join(process.cwd(), 'scripts', 'prepare-release.ts');

    const cliResult = spawnSync(
      process.execPath,
      ['--experimental-strip-types', scriptPath, '2.1.0', '--date', '2026-12-15', '--dry-run'],
      {
        cwd: tempDir,
        encoding: 'utf8',
      }
    );

    expect(cliResult.status).toBe(0);
    expect(cliResult.stdout).toContain('Dry-run prepared release 2.1.0 (2026-12-15).');
    expect(cliResult.stdout).toContain('git tag -a v2.1.0 -m "Release v2.1.0"');
    expect(cliResult.stdout).toContain('git push origin v2.1.0');
    expect(cliResult.stdout).toContain('.github/workflows/publish-artifact.yml');
    expect(cliResult.stdout).toContain('.github/workflows/release.yml');
  });
});
