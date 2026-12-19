/** @jest-environment node */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'configure-playwright-apt.sh');

function createSandboxAptRoot() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-apt-test-'));
  const binDir = path.join(rootDir, 'mock-bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'etc', 'apt', 'apt.conf.d'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'etc', 'apt', 'sources.list.d'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'var', 'lib', 'apt', 'lists'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'var', 'lib', 'man-db'), { recursive: true });

  fs.writeFileSync(
    path.join(rootDir, 'etc', 'os-release'),
    ['ID=ubuntu', 'VERSION_ID="24.04"', 'VERSION_CODENAME=noble'].join('\n') + '\n',
    'utf8'
  );

  return {
    rootDir,
    binDir,
    cleanup: () => fs.rmSync(rootDir, { recursive: true, force: true }),
  };
}

describe('scripts/configure-playwright-apt.sh', () => {
  it('wires all Playwright CI jobs in ci.yml and storybook.yml to scripts/configure-playwright-apt.sh via setup-playwright composite action', () => {
    const ciWorkflow = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'),
      'utf8'
    );
    const storybookWorkflow = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'storybook.yml'),
      'utf8'
    );
    const setupPlaywrightAction = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'actions', 'setup-playwright', 'action.yml'),
      'utf8'
    );

    const actionMatches =
      setupPlaywrightAction.match(/bash scripts\/configure-playwright-apt\.sh/g) ?? [];
    expect(actionMatches).toHaveLength(1);

    const ciMatches =
      ciWorkflow.match(/uses:\s*\.\/\.github\/actions\/setup-playwright/g) ?? [];
    expect(ciMatches).toHaveLength(4);

    const storybookMatches =
      storybookWorkflow.match(/uses:\s*\.\/\.github\/actions\/setup-playwright/g) ?? [];
    expect(storybookMatches).toHaveLength(1);

    expect(setupPlaywrightAction).not.toContain('99playwright-ci');
    expect(ciWorkflow).not.toContain('99playwright-ci');
    expect(storybookWorkflow).not.toContain('99playwright-ci');
  });

  it('demotes stalled Azure primary mirrors behind healthy fallback mirrors, strips slow APT hooks, and writes mirror+file DEB822 sources', () => {
    const sandbox = createSandboxAptRoot();
    try {
      const mockCurl = path.join(sandbox.binDir, 'mock-curl');
      fs.writeFileSync(
        mockCurl,
        [
          '#!/usr/bin/env bash',
          'URL="${*: -1}"',
          'case "$URL" in',
          '  http://azure.archive.ubuntu.com/*) exit 28 ;;',
          '  *) exit 0 ;;',
          'esac',
        ].join('\n') + '\n',
        { mode: 0o755 }
      );

      // Seed realistic Ubuntu 24.04 GitHub Actions runner APT files & slow hooks
      fs.writeFileSync(
        path.join(sandbox.rootDir, 'etc', 'apt', 'sources.list.d', 'ubuntu.sources'),
        [
          'Types: deb',
          'URIs: http://azure.archive.ubuntu.com/ubuntu/',
          'Suites: noble noble-updates noble-backports',
          'Components: main universe restricted multiverse',
          'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
          '',
          'Types: deb',
          'URIs: http://security.ubuntu.com/ubuntu/',
          'Suites: noble-security',
          'Components: main universe restricted multiverse',
          'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
        ].join('\n') + '\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(sandbox.rootDir, 'etc', 'apt', 'sources.list.d', 'microsoft-prod.list'),
        'deb https://packages.microsoft.com/ubuntu/24.04/prod noble main\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(sandbox.rootDir, 'etc', 'apt', 'sources.list'),
        'deb http://azure.archive.ubuntu.com/ubuntu/ noble main\n',
        'utf8'
      );

      for (const hookFile of [
        '50command-not-found',
        '50appstream',
        '20apt-esm-hook.conf',
        '20packagekit',
        '99needrestart',
      ]) {
        fs.writeFileSync(
          path.join(sandbox.rootDir, 'etc', 'apt', 'apt.conf.d', hookFile),
          '// slow hook\n',
          'utf8'
        );
      }
      fs.writeFileSync(path.join(sandbox.rootDir, 'var', 'lib', 'man-db', 'auto-update'), '', 'utf8');
      fs.writeFileSync(
        path.join(sandbox.rootDir, 'var', 'lib', 'apt', 'lists', 'archive_Commands-amd64'),
        '',
        'utf8'
      );
      fs.writeFileSync(
        path.join(sandbox.rootDir, 'var', 'lib', 'apt', 'lists', 'archive_Packages'),
        'Package: libc6\n',
        'utf8'
      );

      execFileSync('bash', [SCRIPT_PATH], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          APT_ROOT_DIR: sandbox.rootDir,
          CURL_BIN: mockCurl,
          DPKG_ARCH: 'amd64',
        },
        encoding: 'utf8',
      });

      // Third-party sources and slow hooks are removed
      expect(
        fs.existsSync(
          path.join(sandbox.rootDir, 'etc', 'apt', 'sources.list.d', 'microsoft-prod.list')
        )
      ).toBe(false);
      for (const hookFile of [
        '50command-not-found',
        '50appstream',
        '20apt-esm-hook.conf',
        '20packagekit',
        '99needrestart',
      ]) {
        expect(
          fs.existsSync(path.join(sandbox.rootDir, 'etc', 'apt', 'apt.conf.d', hookFile))
        ).toBe(false);
      }
      expect(
        fs.existsSync(path.join(sandbox.rootDir, 'var', 'lib', 'man-db', 'auto-update'))
      ).toBe(false);
      expect(
        fs.existsSync(
          path.join(sandbox.rootDir, 'var', 'lib', 'apt', 'lists', 'archive_Commands-amd64')
        )
      ).toBe(false);
      expect(
        fs.existsSync(
          path.join(sandbox.rootDir, 'var', 'lib', 'apt', 'lists', 'archive_Packages')
        )
      ).toBe(true);

      // Stalled azure.archive.ubuntu.com is demoted behind healthy mirrors in ubuntu.list
      const archiveMirrors = fs
        .readFileSync(path.join(sandbox.rootDir, 'etc', 'apt', 'mirrors', 'ubuntu.list'), 'utf8')
        .trim()
        .split('\n');
      expect(archiveMirrors).toEqual([
        'https://mirrors.edge.kernel.org/ubuntu/\tpriority:1',
        'http://archive.ubuntu.com/ubuntu/\tpriority:2',
        'http://azure.archive.ubuntu.com/ubuntu/\tpriority:3',
      ]);

      const securityMirrors = fs
        .readFileSync(
          path.join(sandbox.rootDir, 'etc', 'apt', 'mirrors', 'ubuntu-security.list'),
          'utf8'
        )
        .trim()
        .split('\n');
      expect(securityMirrors).toEqual([
        'http://security.ubuntu.com/ubuntu/\tpriority:1',
        'https://mirrors.edge.kernel.org/ubuntu/\tpriority:2',
        'http://archive.ubuntu.com/ubuntu/\tpriority:3',
      ]);

      const ubuntuSources = fs.readFileSync(
        path.join(sandbox.rootDir, 'etc', 'apt', 'sources.list.d', 'ubuntu.sources'),
        'utf8'
      );
      expect(ubuntuSources).toContain(
        `URIs: mirror+file:${sandbox.rootDir}/etc/apt/mirrors/ubuntu.list`
      );
      expect(ubuntuSources).toContain('Suites: noble noble-updates');
      expect(ubuntuSources).toContain('Components: main universe');
      expect(ubuntuSources).not.toContain('noble-backports');
      expect(ubuntuSources).not.toContain('multiverse');

      const aptConf = fs.readFileSync(
        path.join(sandbox.rootDir, 'etc', 'apt', 'apt.conf.d', '99playwright-ci'),
        'utf8'
      );
      expect(aptConf).toContain('Acquire::Languages "none";');
      expect(aptConf).toContain('Dpkg::Use-Pty "0";');
      expect(aptConf).toContain('Acquire::Retries "2";');
      expect(aptConf).toContain('Acquire::http::Pipeline-Depth "0";');
      expect(aptConf).toContain('Acquire::https::Pipeline-Depth "0";');
      expect(aptConf).toContain('"--force-unsafe-io"');
    } finally {
      sandbox.cleanup();
    }
  });

  it('uses ubuntu-ports mirrors when running on arm64 Ubuntu hosts', () => {
    const sandbox = createSandboxAptRoot();
    try {
      const mockCurl = path.join(sandbox.binDir, 'mock-curl');
      fs.writeFileSync(mockCurl, '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
      fs.writeFileSync(
        path.join(sandbox.rootDir, 'etc', 'apt', 'sources.list.d', 'ubuntu.sources'),
        [
          'Types: deb',
          'URIs: http://ports.ubuntu.com/ubuntu-ports/',
          'Suites: noble noble-updates',
          'Components: main universe',
          'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
        ].join('\n') + '\n',
        'utf8'
      );

      execFileSync('bash', [SCRIPT_PATH], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          APT_ROOT_DIR: sandbox.rootDir,
          CURL_BIN: mockCurl,
          DPKG_ARCH: 'arm64',
        },
        encoding: 'utf8',
      });

      const archiveMirrors = fs
        .readFileSync(path.join(sandbox.rootDir, 'etc', 'apt', 'mirrors', 'ubuntu.list'), 'utf8')
        .trim()
        .split('\n');
      expect(archiveMirrors).toEqual([
        'http://ports.ubuntu.com/ubuntu-ports/\tpriority:1',
        'https://mirrors.edge.kernel.org/ubuntu-ports/\tpriority:2',
      ]);
    } finally {
      sandbox.cleanup();
    }
  });
});
