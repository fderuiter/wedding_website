import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  createGitHooksTestRepo,
  type GitHooksTestRepo,
  PACKAGE_JSON_PATH,
  PRE_COMMIT_PATH,
  REPO_ROOT,
  TSX_CLI_PATH,
} from '@/testing/gitHooksTestHarness';

describe('.githooks/pre-commit snapshot isolation and partial staging', () => {
  let repo: GitHooksTestRepo;

  beforeEach(() => {
    repo = createGitHooksTestRepo();
  });

  afterEach(() => {
    repo.cleanup();
  });

  it('removes stash helpers, enforces --no-stash/--no-revert snapshot flags, and forbids git stash, git reset, and git checkout -- .', () => {
    const hookContent = fs.readFileSync(PRE_COMMIT_PATH, 'utf-8');
    expect(hookContent).toContain('lint-staged');
    expect(hookContent).toContain('write-tree');
    expect(hookContent).toContain('hydrateWorktreeCaches');
    expect(hookContent).toContain('--no-stash');
    expect(hookContent).toContain('--no-revert');
    expect(hookContent).toContain('--no-hide-partially-staged');
    expect(hookContent).toContain('--diff=--staged');
    expect(hookContent).not.toContain('hasUnstagedChanges');
    expect(hookContent).not.toContain('pushStash');
    expect(hookContent).not.toContain('popStash');
    expect(hookContent).not.toMatch(/\bgit\s+stash\b|['"]stash['"]/);
    expect(hookContent).not.toMatch(/\bgit\s+reset\b|['"]reset['"]/);
    expect(hookContent).not.toMatch(/\bgit\s+checkout\b|['"]checkout['"]/);
    expect(hookContent).not.toMatch(/\bgit\s+restore\b|['"]restore['"]/);
    expect(hookContent).not.toContain("'npm'");
  });

  it('runs only npx lint-staged and exits non-zero on ESLint errors', () => {
    const { tempDir, logFile, runHook } = repo;
    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'staged change\n');
    execSync('git add notes.txt', { cwd: tempDir, stdio: 'ignore' });

    const passResult = runHook(PRE_COMMIT_PATH);
    expect(passResult.status).toBe(0);
    expect(passResult.stdout).toContain('All pre-commit checks passed.');

    const executed = fs.readFileSync(logFile, 'utf-8').trim().split('\n');
    expect(executed).toEqual(['npx:lint-staged']);

    const failResult = runHook(PRE_COMMIT_PATH, { MOCK_LINT_STAGED_FAIL: '1' });
    expect(failResult.status).not.toBe(0);
    expect(`${failResult.stdout}\n${failResult.stderr}`).toContain(
      'Pre-commit check failed: ESLint / lint-staged validation failed.'
    );
  });

  it('preserves MM partial staging, ?? untracked files, and concurrent notes.txt + unstaged.txt saves across passing and failing runs without staging them', () => {
    const { tempDir, runHook } = repo;
    fs.writeFileSync(path.join(tempDir, 'scratch-untracked.ts'), 'export const scratch = true;\n');
    fs.writeFileSync(path.join(tempDir, 'unstaged.txt'), 'initial unstaged baseline\n');
    execSync('git add unstaged.txt && git commit -m "Add unstaged baseline"', {
      cwd: tempDir,
      stdio: 'ignore',
    });
    fs.writeFileSync(
      path.join(tempDir, 'partial.ts'),
      ['export const alpha = 10;', 'export const beta = 2;', ''].join('\n')
    );
    execSync('git add partial.ts', { cwd: tempDir, stdio: 'ignore' });
    fs.writeFileSync(
      path.join(tempDir, 'partial.ts'),
      ['export const alpha = 10;', 'export const beta = 20;', 'export const gamma = 30;', ''].join('\n')
    );
    fs.writeFileSync(path.join(tempDir, 'unstaged.txt'), 'unstaged local edit\n');

    const statusBefore = execSync('git status --porcelain', { cwd: tempDir, encoding: 'utf-8' });
    expect(statusBefore).toContain('MM partial.ts');
    expect(statusBefore).toContain(' M unstaged.txt');
    expect(statusBefore).toContain('?? scratch-untracked.ts');

    const markerPath = path.join(tempDir, '.snapshot-cwd.txt');
    const passResult = runHook(PRE_COMMIT_PATH, {
      USE_REAL_LINT_STAGED: '1',
      SIMULATE_CONCURRENT_SAVE: '1',
      SNAPSHOT_MARKER_FILE: markerPath,
    });
    expect(passResult.status).toBe(0);

    const passSnapshotCwd = fs.readFileSync(markerPath, 'utf-8').trim();
    expect(passSnapshotCwd).not.toBe(fs.realpathSync(tempDir));
    expect(fs.existsSync(passSnapshotCwd)).toBe(false);
    fs.unlinkSync(markerPath);

    const statusAfterPass = execSync('git status --porcelain', { cwd: tempDir, encoding: 'utf-8' });
    expect(statusAfterPass).not.toContain('UU');
    expect(statusAfterPass).toContain('MM partial.ts');
    expect(statusAfterPass).toContain(' M notes.txt');
    expect(statusAfterPass).toContain(' M unstaged.txt');
    expect(statusAfterPass).toContain('?? scratch-untracked.ts');

    expect(fs.readFileSync(path.join(tempDir, 'partial.ts'), 'utf-8')).toBe(
      ['export const alpha = 10;', 'export const beta = 20;', 'export const gamma = 30;', ''].join('\n')
    );
    expect(fs.readFileSync(path.join(tempDir, 'notes.txt'), 'utf-8')).toBe(
      'concurrent editor save during commit\n'
    );
    expect(fs.readFileSync(path.join(tempDir, 'unstaged.txt'), 'utf-8')).toBe(
      'concurrent unstaged save during commit\n'
    );
    expect(fs.readFileSync(path.join(tempDir, 'scratch-untracked.ts'), 'utf-8')).toBe(
      'export const scratch = true;\n'
    );

    expect(execSync('git show :partial.ts', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      ['export const alpha = 10;', 'export const beta = 2;', ''].join('\n')
    );
    expect(execSync('git show :notes.txt', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      'initial notes\n'
    );
    expect(execSync('git show :unstaged.txt', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      'initial unstaged baseline\n'
    );
    expect(execSync('git stash list', { cwd: tempDir, encoding: 'utf-8' }).trim()).toBe('');

    // Reset concurrent files to baseline before testing a FAILING pre-commit run with concurrent saves
    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'initial notes\n');
    fs.writeFileSync(path.join(tempDir, 'unstaged.txt'), 'unstaged local edit\n');
    fs.writeFileSync(
      path.join(tempDir, 'partial.ts'),
      ['export const alpha = LINT_ERROR_TOKEN;', 'export const beta = 2;', ''].join('\n')
    );
    execSync('git add partial.ts', { cwd: tempDir, stdio: 'ignore' });
    fs.writeFileSync(
      path.join(tempDir, 'partial.ts'),
      ['export const alpha = LINT_ERROR_TOKEN;', 'export const beta = 20;', 'export const gamma = 30;', ''].join('\n')
    );

    const failResult = runHook(PRE_COMMIT_PATH, {
      USE_REAL_LINT_STAGED: '1',
      SIMULATE_CONCURRENT_SAVE: '1',
      SNAPSHOT_MARKER_FILE: markerPath,
    });
    expect(failResult.status).not.toBe(0);

    const failSnapshotCwd = fs.readFileSync(markerPath, 'utf-8').trim();
    expect(failSnapshotCwd).not.toBe(fs.realpathSync(tempDir));
    expect(fs.existsSync(failSnapshotCwd)).toBe(false);
    fs.unlinkSync(markerPath);

    const statusAfterFail = execSync('git status --porcelain', { cwd: tempDir, encoding: 'utf-8' });
    expect(statusAfterFail).not.toContain('UU');
    expect(statusAfterFail).toContain('MM partial.ts');
    expect(statusAfterFail).toContain(' M notes.txt');
    expect(statusAfterFail).toContain(' M unstaged.txt');
    expect(statusAfterFail).toContain('?? scratch-untracked.ts');

    expect(fs.readFileSync(path.join(tempDir, 'notes.txt'), 'utf-8')).toBe(
      'concurrent editor save during commit\n'
    );
    expect(fs.readFileSync(path.join(tempDir, 'unstaged.txt'), 'utf-8')).toBe(
      'concurrent unstaged save during commit\n'
    );
    expect(execSync('git show :notes.txt', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      'initial notes\n'
    );
    expect(execSync('git show :unstaged.txt', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      'initial unstaged baseline\n'
    );
    expect(execSync('git stash list', { cwd: tempDir, encoding: 'utf-8' }).trim()).toBe('');
  });

  it('preserves AM, MD, RM, same-line MM, binary unstaged edits, nested untracked files, pre-existing git stash entries, and MERGE_HEAD', () => {
    const { tempDir, runHook } = repo;
    fs.writeFileSync(path.join(tempDir, 'delete-later.mjs'), 'export const del = 1;\n');
    fs.writeFileSync(path.join(tempDir, 'rename-old.mjs'), 'export const renamed = 1;\n');
    fs.writeFileSync(path.join(tempDir, 'binary.dat'), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    execSync('git add . && git commit -m "Add baseline edge-case fixtures"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'user stashed wip\n');
    execSync('git stash push -m "existing-user-stash"', { cwd: tempDir, stdio: 'ignore' });
    const headSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();
    fs.writeFileSync(path.join(tempDir, '.git', 'MERGE_HEAD'), `${headSha}\n`);

    fs.writeFileSync(path.join(tempDir, 'partial.ts'), 'export const alpha = 100;\n');
    execSync('git add partial.ts', { cwd: tempDir, stdio: 'ignore' });
    fs.writeFileSync(
      path.join(tempDir, 'partial.ts'),
      'export const alpha = 200;\nexport const beta = 300;\n'
    );

    fs.writeFileSync(path.join(tempDir, 'added.cjs'), "const p = require('path');\nmodule.exports = p;\n");
    execSync('git add added.cjs', { cwd: tempDir, stdio: 'ignore' });
    fs.writeFileSync(
      path.join(tempDir, 'added.cjs'),
      "const p = require('path');\nmodule.exports = { p };\n"
    );

    fs.writeFileSync(path.join(tempDir, 'delete-later.mjs'), 'export const del = 2;\n');
    execSync('git add delete-later.mjs', { cwd: tempDir, stdio: 'ignore' });
    fs.unlinkSync(path.join(tempDir, 'delete-later.mjs'));

    execSync('git mv rename-old.mjs rename-new.mjs', { cwd: tempDir, stdio: 'ignore' });
    fs.writeFileSync(path.join(tempDir, 'rename-new.mjs'), 'export const renamed = 3;\n');

    const unstagedBinary = Buffer.from([0x00, 0xff, 0x10, 0x20, 0x30]);
    fs.writeFileSync(path.join(tempDir, 'binary.dat'), unstagedBinary);
    fs.mkdirSync(path.join(tempDir, 'drafts', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'drafts', 'nested', 'wip.txt'), 'untracked draft\n');

    const statusBefore = execSync('git status --porcelain', { cwd: tempDir, encoding: 'utf-8' });

    const result = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(result.status).toBe(0);

    const statusAfter = execSync('git status --porcelain', { cwd: tempDir, encoding: 'utf-8' });
    expect(statusAfter).not.toContain('UU');
    expect(statusAfter).toBe(statusBefore);
    expect(fs.readFileSync(path.join(tempDir, 'partial.ts'), 'utf-8')).toBe(
      'export const alpha = 200;\nexport const beta = 300;\n'
    );
    expect(fs.readFileSync(path.join(tempDir, 'added.cjs'), 'utf-8')).toBe(
      "const p = require('path');\nmodule.exports = { p };\n"
    );
    expect(fs.existsSync(path.join(tempDir, 'delete-later.mjs'))).toBe(false);
    expect(fs.readFileSync(path.join(tempDir, 'rename-new.mjs'), 'utf-8')).toBe(
      'export const renamed = 3;\n'
    );
    expect(Buffer.compare(fs.readFileSync(path.join(tempDir, 'binary.dat')), unstagedBinary)).toBe(0);
    expect(fs.readFileSync(path.join(tempDir, 'drafts', 'nested', 'wip.txt'), 'utf-8')).toBe(
      'untracked draft\n'
    );

    const stashList = execSync('git stash list', { cwd: tempDir, encoding: 'utf-8' }).trim();
    expect(stashList).toContain('existing-user-stash');
    expect(fs.readFileSync(path.join(tempDir, '.git', 'MERGE_HEAD'), 'utf-8')).toBe(`${headSha}\n`);
  });

  it('configures lint-staged with --cache, manifest routing, and snapshot isolation so unstaged/untracked drafts do not block clean commits while broken staged commits and MERGE_HEAD merges fail', () => {
    const { tempDir, runHook } = repo;
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf-8')) as {
      packageManager?: string;
      engines?: Record<string, string>;
      devEngines?: Record<string, unknown>;
      devDependencies?: Record<string, string>;
      'lint-staged'?: Record<string, string>;
    };
    expect(pkg['lint-staged']).toEqual({
      '{*.{js,jsx,ts,tsx,mjs,cjs,mts,cts},**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts},.githooks/*}':
        'eslint --cache --cache-location .eslintcache --cache-strategy content --no-warn-ignored --no-error-on-unmatched-pattern --fix --max-warnings=0',
      '{.github/workflows/*.{yml,yaml},.github/actions/**/action.{yml,yaml}}':
        'npm run check:action-pins',
      '{.github/ISSUE_TEMPLATE/**/*.{yml,yaml,md},.github/labels.json}':
        'npm run check:issue-templates',
      'prisma/migrations/**/*.sql': 'npm run lint:migrations',
      '{prisma/schema.prisma,src/lib/readinessManifest.ts}':
        'npm run check:prisma -- --skip-generate',
      '{Dockerfile,.dockerignore,docker-entrypoint.sh,docker-compose*.yml,docker/**,.devcontainer/**,package.json,package-lock.json,.github/workflows/*.{yml,yaml},.github/actions/**/action.{yml,yaml}}':
        'npm run check:standalone -- --static-only',
      '{*.md,**/*.md,docs-portal/.vitepress/config.mts}': 'npm run check:links',
      '{README.md,CONTRIBUTING.md,SECURITY.md,CODE_OF_CONDUCT.md,docs/assets/*.svg}':
        'npm run check:prose',
      '{README.md,CONTRIBUTING.md,SECURITY.md,CODE_OF_CONDUCT.md,.markdownlint-cli2.jsonc}':
        'npm run lint:markdown',
      '{*.sh,**/*.sh,*.py,**/*.py}': 'node scripts/check-scripts.mjs',
      '{.nvmrc,.node-version,.npmrc}': 'npm run check:setup-guides',
      '{Dockerfile,docker-compose.yml,.nvmrc,.node-version,.devcontainer/Dockerfile,.devcontainer/docker-compose.yml,package.json,scripts/check-runtime-eol.ts}':
        'npm run check:runtime-eol',
      'next.config.ts': 'npm run check:runbooks',
    });

    const nodeDigest = 'sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee';
    const debianDigest = 'sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc';
    const postgresDigest = 'sha256:e18480a22d6e48f4d816a6696769b1ec09ac73a824c5649e49c7d8b684913f3d';
    const validSha512 = `sha512-${Buffer.alloc(64, 0x42).toString('base64')}`;

    const basePackageJson = {
      name: 'temp-lint-test',
      private: true,
      packageManager: pkg.packageManager,
      engines: pkg.engines,
      devEngines: pkg.devEngines,
      devDependencies: {
        '@types/node': '^22.15.0',
      },
      scripts: {
        'check:action-pins': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-action-pins.ts')}`,
        'check:issue-templates': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-issue-templates.ts')}`,
        'lint:migrations': `${process.execPath} --experimental-strip-types ${path.join(REPO_ROOT, 'scripts', 'verify-migration-compatibility.ts')}`,
        'check:prisma': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-prisma-schema.ts')}`,
        'check:standalone': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-docker-build.ts')}`,
        'check:links': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-doc-links.ts')}`,
        'check:prose': 'python3 scripts/check-doc-prose.py',
        'lint:markdown': 'markdownlint-cli2 README.md CONTRIBUTING.md SECURITY.md CODE_OF_CONDUCT.md',
        'check:setup-guides': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'verify-setup-guides.ts')}`,
        'check:runtime-eol': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-runtime-eol.ts')}`,
        'check:runbooks': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'verify-deployment-runbooks.ts')}`,
      },
      'lint-staged': pkg['lint-staged'],
    };
    const basePackageLock = {
      name: 'temp-lint-test',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': {
          name: 'temp-lint-test',
          devDependencies: {
            '@types/node': '^22.15.0',
          },
        },
        'node_modules/@types/node': {
          version: '22.15.0',
          resolved: 'https://registry.npmjs.org/@types/node/-/node-22.15.0.tgz',
          integrity: validSha512,
          dev: true,
        },
      },
    };

    fs.writeFileSync(path.join(tempDir, '.nvmrc'), '22\n');
    fs.writeFileSync(path.join(tempDir, '.node-version'), '22\n');
    fs.writeFileSync(path.join(tempDir, '.npmrc'), 'engine-strict=false\n');
    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify(basePackageJson, null, 2) + '\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'package-lock.json'),
      JSON.stringify(basePackageLock, null, 2) + '\n'
    );
    const fixtureEnginesCommit = 'd1b3f377ca835d73fd50954a5e22128b9ebdd6b8';
    const fixtureEnginesVersion = `8.1.0-1.${fixtureEnginesCommit}`;
    fs.writeFileSync(
      path.join(tempDir, 'Dockerfile'),
      [
        '# syntax=docker/dockerfile:1',
        `FROM node:22-bookworm-slim@${nodeDigest} AS base`,
        'WORKDIR /app',
        'RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\',
        '    --mount=type=cache,target=/var/lib/apt,sharing=locked \\',
        '    rm -f /etc/apt/apt.conf.d/docker-clean && \\',
        '    apt-get update && apt-get install -y --no-install-recommends \\',
        '    openssl \\',
        '    ca-certificates \\',
        '    binutils && \\',
        "    printf 'update-notifier=false\\n' > /usr/local/etc/npmrc",
        'FROM base AS prisma-cli',
        'WORKDIR /opt/prisma-cli',
        'COPY docker/prisma-cli/package.json docker/prisma-cli/package-lock.json docker/prisma-cli/engine-digests.json ./',
        'COPY docker/prisma-cli/stubs ./stubs',
        'RUN --mount=type=cache,target=/root/.npm,sharing=locked \\',
        '    npm ci --ignore-scripts --install-links --omit=dev --no-audit --no-fund && \\',
        '    printf \'%s  %s\\n\' "$EXPECTED_BIN_SHA256" "$ENGINE_BIN" | sha256sum -c - && \\',
        '    find /opt/prisma-cli/node_modules -type f -name "schema-engine-*" -exec strip --strip-unneeded {} +',
        'FROM base AS builder',
        'COPY package.json package-lock.json .npmrc ./',
        'RUN --mount=type=cache,target=/root/.npm,sharing=locked \\',
        '    npm ci --ignore-scripts',
        'COPY prisma ./prisma',
        'COPY prisma.config.ts next.config.ts postcss.config.mjs tsconfig.json tsconfig.build.json ./',
        'COPY assets ./assets',
        'COPY public ./public',
        'COPY src ./src',
        'COPY scripts/generate-password-hash.mjs ./scripts/generate-password-hash.mjs',
        'RUN --mount=type=cache,target=/app/.next/cache,sharing=locked \\',
        '    npm run build:docker',
        `FROM debian:bookworm-slim@${debianDigest} AS runner`,
        'WORKDIR /app',
        'RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\',
        '    --mount=type=cache,target=/var/lib/apt,sharing=locked \\',
        '    rm -f /etc/apt/apt.conf.d/docker-clean && \\',
        '    apt-get update && apt-get install -y --no-install-recommends \\',
        '    openssl ca-certificates tini libstdc++6 && \\',
        '    addgroup --system --gid 1001 nodejs && \\',
        '    adduser --system --uid 1001 --ingroup nodejs nextjs',
        'COPY --from=base /usr/local/bin/node /usr/local/bin/node',
        'COPY --from=prisma-cli /opt/prisma-cli /opt/prisma-cli',
        'COPY --from=builder /app/prisma.config.ts ./prisma.config.ts',
        'COPY --from=builder /app/scripts/generate-password-hash.mjs ./scripts/generate-password-hash.mjs',
        'RUN ln -sf /usr/local/bin/prisma /app/node_modules/.bin/prisma && \\',
        '    find / -xdev -perm /6000 -type f -exec chmod a-s {} + 2>/dev/null || true',
        'HEALTHCHECK CMD node -e "fetch(\'http://127.0.0.1:3000/api/live\')"',
        'ENTRYPOINT ["/usr/bin/tini", "-s", "--", "docker-entrypoint.sh"]',
        'CMD ["node", "server.js"]',
        '',
      ].join('\n')
    );
    fs.mkdirSync(path.join(tempDir, 'docker', 'prisma-cli'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 'docker', 'prisma-cli', 'engine-digests.json'),
      `${JSON.stringify(
        {
          enginesVersion: fixtureEnginesVersion,
          enginesCommit: fixtureEnginesCommit,
          platforms: {
            'linux/amd64': {
              binaryTarget: 'debian-openssl-3.0.x',
              binaryName: 'schema-engine-debian-openssl-3.0.x',
              url: `https://binaries.prisma.sh/all_commits/${fixtureEnginesCommit}/debian-openssl-3.0.x/schema-engine.gz`,
              gzipSha256: '5827f56149193f0249b2f4b8a64e60c300c3129ed6514bad0a11c340e1cffad6',
              sha256: '7116e00278a793ee13db6f0a732c1aaec10f795a37bc02e3a7df3b06b2f1311f',
            },
            'linux/arm64': {
              binaryTarget: 'linux-arm64-openssl-3.0.x',
              binaryName: 'schema-engine-linux-arm64-openssl-3.0.x',
              url: `https://binaries.prisma.sh/all_commits/${fixtureEnginesCommit}/linux-arm64-openssl-3.0.x/schema-engine.gz`,
              gzipSha256: 'aee61c23442accf150d3b253d3b829c15085ea810fd690c5f38944cd64f9cb0e',
              sha256: '81d8f205f0e6ed3240d0bebf2e45a85646dca2c8acb2679781832d5ace7876ce',
            },
          },
        },
        null,
        2
      )}\n`
    );
    fs.writeFileSync(
      path.join(tempDir, '.dockerignore'),
      ['node_modules', '.next', '.dockerignore', 'Dockerfile', 'docker-compose*.yml', ''].join('\n')
    );
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.yml'),
      [
        'services:',
        '  db:',
        `    image: postgres:15-alpine@${postgresDigest}`,
        '  migration:',
        '    image: wedding-website:latest',
        '    pull_policy: never',
        '  app:',
        '    image: wedding-website:latest',
        '    init: true',
        '    stop_grace_period: 15s',
        '    build:',
        '      context: .',
        '',
      ].join('\n')
    );
    fs.mkdirSync(path.join(tempDir, '.devcontainer'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, '.devcontainer', 'Dockerfile'),
      `FROM node:22-bookworm-slim@${nodeDigest}\n`
    );
    fs.writeFileSync(
      path.join(tempDir, '.devcontainer', 'docker-compose.yml'),
      [
        'services:',
        '  db:',
        `    image: postgres:15-alpine@${postgresDigest}`,
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(tempDir, 'docker-entrypoint.sh'),
      [
        '#!/bin/sh',
        'export NPM_CONFIG_UPDATE_NOTIFIER=false',
        'if [ "$RUN_MIGRATIONS" = "true" ] || [ "$RUN_MIGRATIONS" = "1" ]; then',
        '  ./node_modules/.bin/prisma migrate deploy',
        'fi',
        'exec "$@"',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(tempDir, 'next.config.ts'),
      [
        'const nextConfig = {',
        "  output: 'standalone',",
        '  async rewrites() {',
        "    return { beforeFiles: [{ source: '/uploads/:path*', destination: '/api/uploads/:path*' }] };",
        '  },',
        '};',
        'export default nextConfig;',
        '',
      ].join('\n')
    );
    fs.mkdirSync(path.join(tempDir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'docs', 'guide.md'), '# Guide\n\nBaseline docs.\n');
    fs.writeFileSync(path.join(tempDir, 'docs', 'orphan.md'), '# Orphan\n\nStandalone note.\n');
    fs.writeFileSync(path.join(tempDir, 'README.md'), '# Project\n\nSee [Guide](docs/guide.md).\n');
    fs.writeFileSync(path.join(tempDir, 'CONTRIBUTING.md'), '# Contributing\n\nClean contributor guide.\n');
    fs.writeFileSync(path.join(tempDir, 'SECURITY.md'), '# Security\n\nClean security policy.\n');
    fs.writeFileSync(path.join(tempDir, 'CODE_OF_CONDUCT.md'), '# Code of Conduct\n\nClean community rules.\n');
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'check-doc-prose.py'),
      path.join(tempDir, 'scripts', 'check-doc-prose.py')
    );
    fs.copyFileSync(
      path.join(REPO_ROOT, '.markdownlint-cli2.jsonc'),
      path.join(tempDir, '.markdownlint-cli2.jsonc')
    );
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'check-scripts.mjs'),
      path.join(tempDir, 'scripts', 'check-scripts.mjs')
    );

    fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(tempDir, 'node_modules'));
    fs.copyFileSync(path.join(REPO_ROOT, 'eslint.config.mjs'), path.join(tempDir, 'eslint.config.mjs'));
    fs.cpSync(path.join(REPO_ROOT, 'eslint-rules'), path.join(tempDir, 'eslint-rules'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(tempDir, '.gitignore'),
      '.test-bin/\n.executed-checks.log\n.executed-cwds.log\n.worktree-probe.json\n.lint-task.cjs\nnode_modules\n.eslintcache\n'
    );
    execSync('git add . && git commit -m "Configure real validators and ESLint lint-staged"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    // 1. Staged .mjs with disallowed require() must fail lint-staged
    fs.writeFileSync(path.join(tempDir, 'bad-script.mjs'), "const fs = require('fs');\nexport default fs;\n");
    execSync('git add bad-script.mjs', { cwd: tempDir, stdio: 'ignore' });

    const failResult = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    const failOutput = `${failResult.stdout}\n${failResult.stderr}`;
    expect(failResult.status).not.toBe(0);
    expect(failOutput).toContain('Pre-commit check failed: ESLint / lint-staged validation failed.');
    execSync('git rm -f bad-script.mjs', { cwd: tempDir, stdio: 'ignore' });

    // 2. Staging ESLint-ignored build outputs alongside linted .githooks/*, .mts, auto-fixable files (including partial non-conflicting & conflicting working-tree files), AND unstaged/untracked drafts in Markdown, workflows, and Compose files must pass!
    fs.mkdirSync(path.join(tempDir, 'docs-portal', '.vitepress', 'dist'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, '.githooks'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'docker', 'prisma-cli', 'stubs', 'empty'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, '.github', 'workflows'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'public', 'mockServiceWorker.js'), '/* eslint-ignored msw */\nvar x = "ignored"\n');
    fs.writeFileSync(
      path.join(tempDir, 'docs-portal', '.vitepress', 'dist', 'app.js'),
      'var ignoredPortalBundle = "ignored"\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'docs-portal', '.vitepress', 'config.mts'),
      "export const portalTitle = 'Docs';\n"
    );
    fs.writeFileSync(
      path.join(tempDir, '.githooks', 'custom-hook'),
      "#!/usr/bin/env node\nconsole.log('hook ok');\n"
    );
    fs.writeFileSync(
      path.join(tempDir, 'docker', 'prisma-cli', 'stubs', 'empty', 'index.cjs'),
      'module.exports = {}\n'
    );
    fs.writeFileSync(path.join(tempDir, 'helper.mjs'), 'export const greeting = "hello"\n');
    fs.writeFileSync(
      path.join(tempDir, 'env-shim.cjs'),
      'const path = require("path")\nmodule.exports = path\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'partial-fix.mjs'),
      ['export const fixedLine = "needs-quotes"', 'export const secondLine = 1;', ''].join('\n')
    );
    fs.writeFileSync(
      path.join(tempDir, 'conflict-fix.mjs'),
      'export const sameLine = "staged-double-quotes"\n'
    );
    execSync(
      'git add -f public/mockServiceWorker.js docs-portal/.vitepress/dist/app.js docs-portal/.vitepress/config.mts .githooks/custom-hook docker/prisma-cli/stubs/empty/index.cjs helper.mjs env-shim.cjs partial-fix.mjs conflict-fix.mjs',
      { cwd: tempDir, stdio: 'ignore' }
    );

    // Add non-conflicting unstaged edit on partial-fix.mjs and conflicting same-line edit on conflict-fix.mjs
    fs.writeFileSync(
      path.join(tempDir, 'partial-fix.mjs'),
      ['export const fixedLine = "needs-quotes"', 'export const secondLine = 99;', 'export const localDraft = true;', ''].join('\n')
    );
    fs.writeFileSync(
      path.join(tempDir, 'conflict-fix.mjs'),
      'export const sameLine = "conflicting-working-tree-draft"\n'
    );

    // Add broken UNSTAGED and UNTRACKED drafts across Markdown, workflows, and Compose files
    const originalCompose = fs.readFileSync(path.join(tempDir, 'docker-compose.yml'), 'utf-8');
    fs.writeFileSync(
      path.join(tempDir, 'README.md'),
      '# Project\n\nUnstaged broken draft link: [Missing](docs/does-not-exist.md)\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'docs', 'untracked-draft.md'),
      '# Draft\n\n[Broken Link](./nowhere.md)\n'
    );
    fs.writeFileSync(
      path.join(tempDir, '.github', 'workflows', 'untracked-draft.yml'),
      'name: Draft\non: [push]\njobs:\n  bad:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.yml'),
      originalCompose.replace(`postgres:15-alpine@${postgresDigest}`, 'postgres:15-alpine')
    );

    const passResult = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(passResult.status).toBe(0);
    expect(passResult.stdout).toContain('All pre-commit checks passed.');
    expect(fs.existsSync(path.join(tempDir, '.eslintcache'))).toBe(true);
    expect(fs.readFileSync(path.join(tempDir, '.eslintcache'), 'utf-8')).toContain('"hash"');

    // Fully staged scripts are updated both in the active Git index and on disk
    expect(fs.readFileSync(path.join(tempDir, 'helper.mjs'), 'utf-8')).toBe(
      "export const greeting = 'hello';\n"
    );
    expect(execSync('git show :helper.mjs', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      "export const greeting = 'hello';\n"
    );
    expect(fs.readFileSync(path.join(tempDir, 'env-shim.cjs'), 'utf-8')).toBe(
      "const path = require('path');\nmodule.exports = path;\n"
    );

    // Partially staged non-conflicting file updates staged blob AND merges fix hunk into working tree
    expect(execSync('git show :partial-fix.mjs', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      ["export const fixedLine = 'needs-quotes';", 'export const secondLine = 1;', ''].join('\n')
    );
    expect(fs.readFileSync(path.join(tempDir, 'partial-fix.mjs'), 'utf-8')).toBe(
      ["export const fixedLine = 'needs-quotes';", 'export const secondLine = 99;', 'export const localDraft = true;', ''].join('\n')
    );

    // Conflicting working-tree file updates staged blob in active Git index while leaving live file untouched
    expect(execSync('git show :conflict-fix.mjs', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      "export const sameLine = 'staged-double-quotes';\n"
    );
    expect(fs.readFileSync(path.join(tempDir, 'conflict-fix.mjs'), 'utf-8')).toBe(
      'export const sameLine = "conflicting-working-tree-draft"\n'
    );

    // Unstaged and untracked drafts remain intact on disk
    expect(fs.readFileSync(path.join(tempDir, 'docs', 'untracked-draft.md'), 'utf-8')).toContain(
      './nowhere.md'
    );
    expect(
      fs.readFileSync(path.join(tempDir, '.github', 'workflows', 'untracked-draft.yml'), 'utf-8')
    ).toContain('actions/checkout@v4');

    // Clean up working-tree drafts and commit the clean staged files
    fs.writeFileSync(path.join(tempDir, 'README.md'), '# Project\n\nSee [Guide](docs/guide.md).\n');
    fs.writeFileSync(path.join(tempDir, 'docker-compose.yml'), originalCompose);
    fs.unlinkSync(path.join(tempDir, 'docs', 'untracked-draft.md'));
    fs.unlinkSync(path.join(tempDir, '.github', 'workflows', 'untracked-draft.yml'));
    fs.writeFileSync(
      path.join(tempDir, 'partial-fix.mjs'),
      ["export const fixedLine = 'needs-quotes';", 'export const secondLine = 1;', ''].join('\n')
    );
    fs.writeFileSync(
      path.join(tempDir, 'conflict-fix.mjs'),
      "export const sameLine = 'staged-double-quotes';\n"
    );
    execSync('git commit -m "Commit clean staged files"', { cwd: tempDir, stdio: 'ignore' });

    // 3. Staged workflow with unpinned action must fail even if another workflow exists cleanly
    fs.writeFileSync(
      path.join(tempDir, '.github', 'workflows', 'ci.yml'),
      [
        'name: CI',
        'on: [pull_request]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  lint:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '',
      ].join('\n')
    );
    execSync('git add .github/workflows/ci.yml', { cwd: tempDir, stdio: 'ignore' });

    const workflowFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(workflowFail.status).not.toBe(0);
    expect(`${workflowFail.stdout}\n${workflowFail.stderr}`).toContain(
      'Pre-commit check failed: ESLint / lint-staged validation failed.'
    );
    execSync('git rm -f .github/workflows/ci.yml', { cwd: tempDir, stdio: 'ignore' });

    // 4. Staged destructive SQL migration must fail
    const migrationDir = path.join(tempDir, 'prisma', 'migrations', '20261201000000_drop');
    fs.mkdirSync(migrationDir, { recursive: true });
    fs.writeFileSync(path.join(migrationDir, 'migration.sql'), 'DROP TABLE "Guest";\n');
    execSync('git add prisma/migrations/20261201000000_drop/migration.sql', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    const migrationFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(migrationFail.status).not.toBe(0);
    expect(`${migrationFail.stdout}\n${migrationFail.stderr}`).toContain(
      'Pre-commit check failed: ESLint / lint-staged validation failed.'
    );
    execSync('git rm -f prisma/migrations/20261201000000_drop/migration.sql', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    // 5. Untracked docs/ files and unstaged target headings must NEVER mask broken staged Markdown commits
    fs.writeFileSync(path.join(tempDir, 'docs', 'untracked-target.md'), '# Untracked Target\n');
    fs.writeFileSync(
      path.join(tempDir, 'docs', 'guide.md'),
      '# Guide\n\n## Unstaged Section\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'README.md'),
      '# Project\n\nSee [Untracked](docs/untracked-target.md) and [Section](docs/guide.md#unstaged-section).\n'
    );
    execSync('git add README.md', { cwd: tempDir, stdio: 'ignore' });

    const untrackedTargetFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(untrackedTargetFail.status).not.toBe(0);
    fs.unlinkSync(path.join(tempDir, 'docs', 'untracked-target.md'));
    fs.writeFileSync(path.join(tempDir, 'docs', 'guide.md'), '# Guide\n\nBaseline docs.\n');
    fs.writeFileSync(path.join(tempDir, 'README.md'), '# Project\n\nSee [Guide](docs/guide.md).\n');
    execSync('git add README.md', { cwd: tempDir, stdio: 'ignore' });

    // 6. Staged Markdown deletion triggers check:links (rejecting broken incoming links, allowing unreferenced deletions + script deletions)
    execSync('git rm docs/guide.md', { cwd: tempDir, stdio: 'ignore' });
    const deletedDocFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(deletedDocFail.status).not.toBe(0);
    fs.writeFileSync(path.join(tempDir, 'docs', 'guide.md'), '# Guide\n\nBaseline docs.\n');
    execSync('git add docs/guide.md', { cwd: tempDir, stdio: 'ignore' });

    execSync('git rm docs/orphan.md helper.mjs', { cwd: tempDir, stdio: 'ignore' });
    const deletedOrphanPass = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(deletedOrphanPass.status).toBe(0);
    execSync('git commit -m "Remove unreferenced orphan doc and helper"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    // 7. Staged package.json edit with UNSTAGED package-lock.json must fail until package-lock.json is also staged
    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify({ ...basePackageJson, dependencies: { zod: '^4.6.7' } }, null, 2) + '\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'package-lock.json'),
      JSON.stringify(
        {
          ...basePackageLock,
          packages: {
            '': {
              name: 'temp-lint-test',
              dependencies: { zod: '^4.6.7' },
              devDependencies: {
                '@types/node': '^22.15.0',
              },
            },
            'node_modules/@types/node': {
              version: '22.15.0',
              resolved: 'https://registry.npmjs.org/@types/node/-/node-22.15.0.tgz',
              integrity: validSha512,
              dev: true,
            },
            'node_modules/zod': {
              version: '4.6.7',
              resolved: 'https://registry.npmjs.org/zod/-/zod-4.6.7.tgz',
              integrity: validSha512,
            },
          },
        },
        null,
        2
      ) + '\n'
    );
    execSync('git add package.json', { cwd: tempDir, stdio: 'ignore' });

    const unstagedLockFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(unstagedLockFail.status).not.toBe(0);

    execSync('git add package-lock.json', { cwd: tempDir, stdio: 'ignore' });
    const stagedLockPass = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(stagedLockPass.status).toBe(0);
    execSync('git commit -m "Add synchronized zod dependency and lockfile"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    // 7b. Staged invalid .devcontainer/devcontainer.json must fail check:standalone -- --static-only
    fs.mkdirSync(path.join(tempDir, '.devcontainer'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, '.devcontainer', 'devcontainer.json'), '{ invalid json\n');
    execSync('git add .devcontainer/devcontainer.json', { cwd: tempDir, stdio: 'ignore' });
    const devcontainerFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(devcontainerFail.status).not.toBe(0);
    expect(`${devcontainerFail.stdout}\n${devcontainerFail.stderr}`).toContain(
      'Pre-commit check failed: ESLint / lint-staged validation failed.'
    );
    execSync('git rm -f .devcontainer/devcontainer.json', { cwd: tempDir, stdio: 'ignore' });

    // 7c. Staged em dash in README.md must fail check:prose
    fs.writeFileSync(
      path.join(tempDir, 'README.md'),
      '# Project\n\nThis line has an em dash \u2014 which fails prose checks.\n'
    );
    execSync('git add README.md', { cwd: tempDir, stdio: 'ignore' });
    const proseFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(proseFail.status).not.toBe(0);
    expect(`${proseFail.stdout}\n${proseFail.stderr}`).toContain(
      'Pre-commit check failed: ESLint / lint-staged validation failed.'
    );
    fs.writeFileSync(path.join(tempDir, 'README.md'), '# Project\n\nSee [Guide](docs/guide.md).\n');
    execSync('git add README.md', { cwd: tempDir, stdio: 'ignore' });

    // 7c-2. Staged Markdown lint violation in README.md must fail lint:markdown, and clean README.md must pass
    fs.writeFileSync(
      path.join(tempDir, 'README.md'),
      '# Project\n\n### Skipped Heading Level\n\nSee [Guide](docs/guide.md).\n'
    );
    execSync('git add README.md', { cwd: tempDir, stdio: 'ignore' });
    const markdownLintFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(markdownLintFail.status).not.toBe(0);
    expect(`${markdownLintFail.stdout}\n${markdownLintFail.stderr}`).toContain(
      'Pre-commit check failed: ESLint / lint-staged validation failed.'
    );
    expect(`${markdownLintFail.stdout}\n${markdownLintFail.stderr}`).toContain('MD001');
    fs.writeFileSync(path.join(tempDir, 'README.md'), '# Project\n\nSee [Guide](docs/guide.md).\n');
    execSync('git add README.md', { cwd: tempDir, stdio: 'ignore' });
    const markdownLintPass = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(markdownLintPass.status).toBe(0);

    // 7d. Staged .sh and .py files with syntax errors must fail check-scripts.mjs without altering unstaged/untracked files or writing __pycache__
    fs.writeFileSync(path.join(tempDir, 'untracked-note.txt'), 'keep me untouched\n');
    fs.writeFileSync(
      path.join(tempDir, 'scripts', 'broken-check.sh'),
      '#!/usr/bin/env bash\nif [ "1" = "1" ]; then\n  echo "missing fi"\n'
    );
    execSync('git add scripts/broken-check.sh', { cwd: tempDir, stdio: 'ignore' });
    const brokenShFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(brokenShFail.status).not.toBe(0);
    expect(`${brokenShFail.stdout}\n${brokenShFail.stderr}`).toContain(
      'Pre-commit check failed: ESLint / lint-staged validation failed.'
    );
    expect(fs.readFileSync(path.join(tempDir, 'untracked-note.txt'), 'utf-8')).toBe(
      'keep me untouched\n'
    );

    fs.writeFileSync(
      path.join(tempDir, 'scripts', 'broken-check.sh'),
      '#!/usr/bin/env bash\nset -euo pipefail\necho "valid shell script"\n'
    );
    execSync('git add scripts/broken-check.sh', { cwd: tempDir, stdio: 'ignore' });
    const validShPass = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(validShPass.status).toBe(0);
    execSync('git rm -f scripts/broken-check.sh', { cwd: tempDir, stdio: 'ignore' });

    fs.writeFileSync(
      path.join(tempDir, 'scripts', 'broken-check.py'),
      'def broken(:\n    pass\n'
    );
    execSync('git add scripts/broken-check.py', { cwd: tempDir, stdio: 'ignore' });
    const brokenPyFail = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(brokenPyFail.status).not.toBe(0);
    expect(`${brokenPyFail.stdout}\n${brokenPyFail.stderr}`).toContain(
      'Pre-commit check failed: ESLint / lint-staged validation failed.'
    );
    expect(fs.existsSync(path.join(tempDir, 'scripts', '__pycache__'))).toBe(false);
    expect(fs.existsSync(path.join(tempDir, '.ruff_cache'))).toBe(false);

    fs.writeFileSync(
      path.join(tempDir, 'scripts', 'broken-check.py'),
      'def healthy() -> str:\n    return "ok"\n'
    );
    execSync('git add scripts/broken-check.py', { cwd: tempDir, stdio: 'ignore' });
    const validPyPass = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(validPyPass.status).toBe(0);
    expect(fs.existsSync(path.join(tempDir, 'scripts', '__pycache__'))).toBe(false);
    expect(fs.existsSync(path.join(tempDir, '.ruff_cache'))).toBe(false);
    execSync('git rm -f scripts/broken-check.py', { cwd: tempDir, stdio: 'ignore' });
    fs.unlinkSync(path.join(tempDir, 'untracked-note.txt'));

    // 8. MERGE_HEAD merge commits reject unconflicted broken workflows, Dockerfiles, and Markdown links
    const baseBranch = 'main';
    for (const scenario of [
      {
        branch: 'merge-broken-workflow',
        setup: () => {
          fs.mkdirSync(path.join(tempDir, '.github', 'workflows'), { recursive: true });
          fs.writeFileSync(
            path.join(tempDir, '.github', 'workflows', 'merged.yml'),
            [
              'name: Merged Broken Workflow',
              'on: [push]',
              'permissions:',
              '  contents: read',
              'jobs:',
              '  verify:',
              '    runs-on: ubuntu-latest',
              '    timeout-minutes: 5',
              '    steps:',
              '      - uses: actions/checkout@v4',
              '',
            ].join('\n')
          );
        },
      },
      {
        branch: 'merge-broken-dockerfile',
        setup: () => {
          const df = fs.readFileSync(path.join(tempDir, 'Dockerfile'), 'utf-8');
          fs.writeFileSync(
            path.join(tempDir, 'Dockerfile'),
            df.replace(`node:22-bookworm-slim@${nodeDigest}`, 'node:22-bookworm-slim')
          );
        },
      },
      {
        branch: 'merge-broken-markdown',
        setup: () => {
          fs.writeFileSync(
            path.join(tempDir, 'docs', 'merge-broken.md'),
            '# Merge Doc\n\nBroken link: [Missing](./nonexistent-target.md)\n'
          );
        },
      },
    ]) {
      execSync(`git checkout -b ${scenario.branch}`, { cwd: tempDir, stdio: 'ignore' });
      scenario.setup();
      execSync('git add . && git commit -m "Introduce defect on side branch"', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      execSync(`git checkout ${baseBranch}`, { cwd: tempDir, stdio: 'ignore' });
      fs.writeFileSync(path.join(tempDir, 'notes.txt'), `main divergence before ${scenario.branch}\n`);
      execSync('git add notes.txt && git commit -m "Advance main"', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      execSync(`git merge --no-commit --no-ff ${scenario.branch}`, {
        cwd: tempDir,
        stdio: 'ignore',
      });
      expect(fs.existsSync(path.join(tempDir, '.git', 'MERGE_HEAD'))).toBe(true);

      const mergeHookRes = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
      expect(mergeHookRes.status).not.toBe(0);
      expect(fs.existsSync(path.join(tempDir, '.git', 'MERGE_HEAD'))).toBe(true);

      execSync('git merge --abort', { cwd: tempDir, stdio: 'ignore' });
    }
  });
});
