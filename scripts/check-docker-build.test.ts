/**
 * @jest-environment node
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { checkDockerBuild } from './check-docker-build';

const REPO_ROOT = process.cwd();
const CHECK_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'check-docker-build.ts');
const TSX_CLI_PATH = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const NODE_DIGEST = 'sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee';
const DEBIAN_DIGEST = 'sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc';
const POSTGRES_DIGEST = 'sha256:e18480a22d6e48f4d816a6696769b1ec09ac73a824c5649e49c7d8b684913f3d';
const ALT_DIGEST = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
const VALID_SHA512 = `sha512-${Buffer.alloc(64, 0x42).toString('base64')}`;
const FIXTURE_ENGINES_COMMIT = 'd1b3f377ca835d73fd50954a5e22128b9ebdd6b8';
const FIXTURE_ENGINES_VERSION = `8.1.0-1.${FIXTURE_ENGINES_COMMIT}`;

function pinnedPkg(
  name: string,
  version: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  const tarName = name.startsWith('@') ? name.split('/')[1] : name;
  return {
    version,
    resolved: `https://registry.npmjs.org/${name}/-/${tarName}-${version}.tgz`,
    integrity: VALID_SHA512,
    ...extra,
  };
}

function buildValidEngineDigestsFixture(
  enginesVersion: string = FIXTURE_ENGINES_VERSION,
  enginesCommit: string = FIXTURE_ENGINES_COMMIT
): Record<string, unknown> {
  return {
    enginesVersion,
    enginesCommit,
    platforms: {
      'linux/amd64': {
        binaryTarget: 'debian-openssl-3.0.x',
        binaryName: 'schema-engine-debian-openssl-3.0.x',
        url: `https://binaries.prisma.sh/all_commits/${enginesCommit}/debian-openssl-3.0.x/schema-engine.gz`,
        gzipSha256: '5827f56149193f0249b2f4b8a64e60c300c3129ed6514bad0a11c340e1cffad6',
        sha256: '7116e00278a793ee13db6f0a732c1aaec10f795a37bc02e3a7df3b06b2f1311f',
      },
      'linux/arm64': {
        binaryTarget: 'linux-arm64-openssl-3.0.x',
        binaryName: 'schema-engine-linux-arm64-openssl-3.0.x',
        url: `https://binaries.prisma.sh/all_commits/${enginesCommit}/linux-arm64-openssl-3.0.x/schema-engine.gz`,
        gzipSha256: 'aee61c23442accf150d3b253d3b829c15085ea810fd690c5f38944cd64f9cb0e',
        sha256: '81d8f205f0e6ed3240d0bebf2e45a85646dca2c8acb2679781832d5ace7876ce',
      },
    },
  };
}

function writeValidFixtureWorkspace(targetDir: string): void {
  const workflowsDir = path.join(targetDir, '.github', 'workflows');
  fs.mkdirSync(workflowsDir, { recursive: true });

  fs.writeFileSync(path.join(targetDir, '.nvmrc'), '22\n');
  fs.writeFileSync(path.join(targetDir, '.node-version'), '22\n');
  fs.writeFileSync(path.join(targetDir, '.npmrc'), 'engine-strict=false\n');
  fs.writeFileSync(
    path.join(targetDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'wedding-website-fixture',
        private: true,
        engines: {
          node: '>=22.22.1 <23.0.0',
          npm: '^10.9.0',
        },
        devEngines: {
          runtime: {
            name: 'node',
            version: '>=22.22.1 <23.0.0',
            onFail: 'warn',
          },
          packageManager: {
            name: 'npm',
            version: '^10.9.0',
            onFail: 'warn',
          },
        },
      },
      null,
      2
    )}\n`
  );

  fs.writeFileSync(
    path.join(targetDir, 'Dockerfile'),
    [
      '# syntax=docker/dockerfile:1',
      `FROM node:22-bookworm-slim@${NODE_DIGEST} AS base`,
      'WORKDIR /app',
      'RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\',
      '    --mount=type=cache,target=/var/lib/apt,sharing=locked \\',
      '    rm -f /etc/apt/apt.conf.d/docker-clean && \\',
      '    apt-get update && apt-get install -y --no-install-recommends \\',
      '    openssl \\',
      '    ca-certificates \\',
      '    binutils && \\',
      '    printf \'update-notifier=false\\n\' > /usr/local/etc/npmrc',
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
      `FROM debian:bookworm-slim@${DEBIAN_DIGEST} AS runner`,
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

  fs.writeFileSync(
    path.join(targetDir, '.dockerignore'),
    ['node_modules', '.next', '.dockerignore', 'Dockerfile', 'docker-compose*.yml', ''].join('\n')
  );

  fs.writeFileSync(
    path.join(targetDir, 'docker-compose.yml'),
    [
      'services:',
      '  db:',
      `    image: postgres:15-alpine@${POSTGRES_DIGEST}`,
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

  fs.writeFileSync(
    path.join(targetDir, 'docker-compose.ci.yml'),
    [
      'services:',
      '  migration:',
      '    environment:',
      '      DATABASE_URL: postgres://wedding:wedding123@db:5432/wedding',
      '  app:',
      '    build:',
      '      cache_from:',
      '        - type=gha,scope=${GHA_CACHE_SCOPE:-app-amd64}',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(workflowsDir, 'ci.yml'),
    [
      'name: CI',
      'on:',
      '  pull_request:',
      'jobs:',
      '  unit-test:',
      '    runs-on: ubuntu-latest',
      '    services:',
      '      db:',
      `        image: postgres:15-alpine@${POSTGRES_DIGEST}`,
      '    steps:',
      '      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
      '        with:',
      "          node-version-file: '.nvmrc'",
      '      - run: npm test',
      '  deploy:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: google-github-actions/deploy-cloudrun@2028e2d7d30a78c6910e0632e48dd561b064884d',
      '        with:',
      '          image: ${{ steps.resolve.outputs.image_uri }}',
      '',
    ].join('\n')
  );

  fs.writeFileSync(
    path.join(targetDir, 'docker-entrypoint.sh'),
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
    path.join(targetDir, 'next.config.ts'),
    ["const nextConfig = { output: 'standalone' };", 'export default nextConfig;', ''].join('\n')
  );

  const cliDir = path.join(targetDir, 'docker', 'prisma-cli');
  fs.mkdirSync(cliDir, { recursive: true });
  fs.writeFileSync(
    path.join(cliDir, 'engine-digests.json'),
    `${JSON.stringify(buildValidEngineDigestsFixture(), null, 2)}\n`
  );
}

describe('check-docker-build', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-docker-build-test-'));
    writeValidFixtureWorkspace(tempDir);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('passes with zero violations on the live repository configuration', () => {
    const { violations } = checkDockerBuild(REPO_ROOT);
    expect(violations).toEqual([]);
  });

  it('accepts pinned digests, internal stage aliases, local Compose build services, and ${{ ... }} workflow expressions', () => {
    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual([]);

    const cliResult = spawnSync(process.execPath, [TSX_CLI_PATH, CHECK_SCRIPT_PATH], {
      cwd: tempDir,
      encoding: 'utf8',
    });
    expect(cliResult.status).toBe(0);
    expect(cliResult.stdout).toContain('passed');
  });

  it('rejects unpinned tags across Dockerfile, docker-compose.yml, and .github/workflows/*.yml', () => {
    const dockerfilePath = path.join(tempDir, 'Dockerfile');
    fs.writeFileSync(
      dockerfilePath,
      fs.readFileSync(dockerfilePath, 'utf8').replace(`@${NODE_DIGEST}`, '')
    );

    const composePath = path.join(tempDir, 'docker-compose.yml');
    fs.writeFileSync(
      composePath,
      fs.readFileSync(composePath, 'utf8').replace(`@${POSTGRES_DIGEST}`, '')
    );

    const ciPath = path.join(tempDir, '.github', 'workflows', 'ci.yml');
    fs.writeFileSync(
      ciPath,
      fs.readFileSync(ciPath, 'utf8').replace(`@${POSTGRES_DIGEST}`, '@sha256:short')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'Dockerfile',
          lineNumber: 2,
          imageRef: 'node:22-bookworm-slim',
          reason: expect.stringContaining('missing an immutable "@sha256:<64-hex>" digest'),
        }),
        expect.objectContaining({
          filePath: 'docker-compose.yml',
          lineNumber: 3,
          imageRef: 'postgres:15-alpine',
          reason: expect.stringContaining('missing an immutable "@sha256:<64-hex>" digest'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/ci.yml',
          lineNumber: 9,
          imageRef: 'postgres:15-alpine@sha256:short',
          reason: expect.stringContaining('invalid digest "sha256:short"'),
        }),
      ])
    );

    const cliResult = spawnSync(process.execPath, [TSX_CLI_PATH, CHECK_SCRIPT_PATH], {
      cwd: tempDir,
      encoding: 'utf8',
    });
    expect(cliResult.status).toBe(1);
    expect(cliResult.stderr).toContain('missing an immutable "@sha256:<64-hex>" digest');
  });

  it('rejects mismatched @sha256 digests for the same image across docker-compose.yml and workflows', () => {
    const ciPath = path.join(tempDir, '.github', 'workflows', 'ci.yml');
    fs.writeFileSync(
      ciPath,
      fs.readFileSync(ciPath, 'utf8').replace(POSTGRES_DIGEST, ALT_DIGEST)
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      filePath: '.github/workflows/ci.yml',
      lineNumber: 9,
    });
    expect(violations[0].reason).toContain('does not match');
    expect(violations[0].reason).toContain('docker-compose.yml:3');
  });

  it('rejects mismatched external image tags (postgres:18-alpine vs postgres:15-alpine) across docker-compose.yml and workflows', () => {
    const composePath = path.join(tempDir, 'docker-compose.yml');
    fs.writeFileSync(
      composePath,
      fs
        .readFileSync(composePath, 'utf8')
        .replace(`postgres:15-alpine@${POSTGRES_DIGEST}`, `postgres:18-alpine@${ALT_DIGEST}`)
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      filePath: '.github/workflows/ci.yml',
      lineNumber: 9,
      imageRef: `postgres:15-alpine@${POSTGRES_DIGEST}`,
    });
    expect(violations[0].reason).toContain('postgres:15-alpine');
    expect(violations[0].reason).toContain('postgres:18-alpine');
    expect(violations[0].reason).toContain('docker-compose.yml:3');
  });

  it('enforces BuildKit APT cache rules and --no-install-recommends in Dockerfile', () => {
    fs.writeFileSync(
      path.join(tempDir, 'Dockerfile'),
      [
        '# syntax=docker/dockerfile:1',
        `FROM node:22-bookworm-slim@${NODE_DIGEST} AS base`,
        'WORKDIR /app',
        'RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\',
        '    --mount=type=cache,target=/var/lib/apt,sharing=locked \\',
        '    apt-get update && apt-get install -y \\',
        '    openssl \\',
        '    ca-certificates \\',
        '    && rm -rf /var/lib/apt/lists/*',
        'FROM base AS prisma-cli',
        'WORKDIR /opt/prisma-cli',
        'FROM base AS builder',
        'COPY . .',
        'FROM base AS runner',
        'COPY --from=prisma-cli --chown=nextjs:nodejs /opt/prisma-cli /opt/prisma-cli',
        'COPY --from=builder --chown=nextjs:nodejs /app/prisma.config.ts ./prisma.config.ts',
        'CMD ["node", "server.js"]',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'Dockerfile',
          lineNumber: 4,
          imageRef: '/etc/apt/apt.conf.d/docker-clean',
          reason: expect.stringContaining('rm -f /etc/apt/apt.conf.d/docker-clean'),
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          lineNumber: 4,
          imageRef: 'apt-get install',
          reason: expect.stringContaining('--no-install-recommends'),
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          lineNumber: 4,
          imageRef: '/var/lib/apt/lists/*',
          reason: expect.stringContaining('must not delete "/var/lib/apt/lists/*"'),
        }),
      ])
    );
  });

  it('rejects missing BuildKit APT cache mounts and docker-clean placed after apt-get', () => {
    fs.writeFileSync(
      path.join(tempDir, 'Dockerfile'),
      [
        '# syntax=docker/dockerfile:1',
        `FROM node:22-bookworm-slim@${NODE_DIGEST} AS base`,
        'WORKDIR /app',
        'RUN apt-get update && apt-get install -y --no-install-recommends openssl && \\',
        '    rm -f /etc/apt/apt.conf.d/docker-clean',
        'FROM base AS prisma-cli',
        'WORKDIR /opt/prisma-cli',
        'FROM base AS builder',
        'COPY . .',
        'FROM base AS runner',
        'COPY --from=prisma-cli --chown=nextjs:nodejs /opt/prisma-cli /opt/prisma-cli',
        'COPY --from=builder --chown=nextjs:nodejs /app/prisma.config.ts ./prisma.config.ts',
        'CMD ["node", "server.js"]',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'Dockerfile',
          lineNumber: 4,
          imageRef: '/var/cache/apt',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          lineNumber: 4,
          imageRef: '/var/lib/apt',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          lineNumber: 4,
          imageRef: '/etc/apt/apt.conf.d/docker-clean',
        }),
      ])
    );
  });

  it('validates job container images and docker:// action references in workflows', () => {
    fs.writeFileSync(
      path.join(tempDir, '.github', 'workflows', 'containers.yml'),
      [
        'name: Containers',
        'on:',
        '  workflow_dispatch:',
        'jobs:',
        '  job-container:',
        '    runs-on: ubuntu-latest',
        '    container: alpine:3.20',
        '    steps:',
        '      - uses: docker://busybox:1.36',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.github/workflows/containers.yml',
          lineNumber: 7,
          imageRef: 'alpine:3.20',
        }),
        expect.objectContaining({
          filePath: '.github/workflows/containers.yml',
          lineNumber: 9,
          imageRef: 'busybox:1.36',
        }),
      ])
    );
  });

  it('enforces least-privilege runner ownership, tini PID 1, /api/live HEALTHCHECK, and offline entrypoint rules', () => {
    fs.writeFileSync(
      path.join(tempDir, 'Dockerfile'),
      [
        '# syntax=docker/dockerfile:1',
        `FROM node:22-bookworm-slim@${NODE_DIGEST} AS base`,
        'WORKDIR /app',
        'RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\',
        '    --mount=type=cache,target=/var/lib/apt,sharing=locked \\',
        '    rm -f /etc/apt/apt.conf.d/docker-clean && \\',
        '    apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates',
        'FROM base AS prisma-cli',
        'WORKDIR /opt/prisma-cli',
        'FROM base AS builder',
        'COPY . .',
        'FROM base AS runner',
        'COPY --from=prisma-cli --chown=nextjs:nodejs /opt/prisma-cli /opt/prisma-cli',
        'COPY --from=builder --chown=nextjs:nodejs /app/prisma.config.ts ./prisma.config.ts',
        'CMD ["node", "server.js"]',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(tempDir, 'docker-entrypoint.sh'),
      ['#!/bin/sh', 'npx -y prisma migrate deploy', 'exec "$@"', ''].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '--chown=nextjs:nodejs',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/usr/bin/tini',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'nextjs:nodejs',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'chmod a-s',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'HEALTHCHECK /api/live',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/app/node_modules/.bin/prisma',
        }),
        expect.objectContaining({
          filePath: 'docker-entrypoint.sh',
          imageRef: 'npx',
        }),
        expect.objectContaining({
          filePath: 'docker-entrypoint.sh',
          imageRef: './node_modules/.bin/prisma migrate deploy',
        }),
        expect.objectContaining({
          filePath: 'docker-entrypoint.sh',
          imageRef: 'NPM_CONFIG_UPDATE_NOTIFIER=false',
        }),
      ])
    );
  });

  it('rejects Node.js major version drift across Dockerfile, .nvmrc, and package.json', () => {
    const dockerfilePath = path.join(tempDir, 'Dockerfile');
    fs.writeFileSync(
      dockerfilePath,
      fs
        .readFileSync(dockerfilePath, 'utf8')
        .replace(`node:22-bookworm-slim@${NODE_DIGEST}`, `node:26-bookworm-slim@${NODE_DIGEST}`)
    );

    const pkgPath = path.join(tempDir, 'package.json');
    fs.writeFileSync(
      pkgPath,
      `${JSON.stringify(
        {
          name: 'wedding-website-fixture',
          private: true,
          engines: {
            node: '^20.11.0',
            npm: '^10.9.0',
          },
        },
        null,
        2
      )}\n`
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'Dockerfile',
          lineNumber: 2,
          imageRef: 'node:26-bookworm-slim',
          reason: expect.stringContaining('does not match expected "node:22-bookworm-slim" from .nvmrc'),
        }),
        expect.objectContaining({
          filePath: 'package.json',
          imageRef: 'engines.node',
          reason: expect.stringContaining('does not match .nvmrc ("22")'),
        }),
      ])
    );
  });

  it('rejects premature prisma copy before npm ci, COPY . ., missing explicit builder inputs, and docker-entrypoint.sh in builder', () => {
    fs.writeFileSync(
      path.join(tempDir, 'Dockerfile'),
      [
        '# syntax=docker/dockerfile:1',
        `FROM node:22-bookworm-slim@${NODE_DIGEST} AS base`,
        'WORKDIR /app',
        'RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\',
        '    --mount=type=cache,target=/var/lib/apt,sharing=locked \\',
        '    rm -f /etc/apt/apt.conf.d/docker-clean && \\',
        '    apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tini',
        'FROM base AS prisma-cli',
        'WORKDIR /opt/prisma-cli',
        'FROM base AS builder',
        'COPY package.json package-lock.json ./',
        'COPY prisma ./prisma',
        'RUN npm ci',
        'COPY . .',
        'COPY docker-entrypoint.sh ./',
        'RUN npm run build:docker',
        'FROM base AS runner',
        'RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 --ingroup nodejs nextjs',
        'COPY --from=prisma-cli /opt/prisma-cli /opt/prisma-cli',
        'COPY --from=builder /app/prisma.config.ts ./prisma.config.ts',
        'RUN ln -sf /usr/local/bin/prisma /app/node_modules/.bin/prisma && find / -xdev -perm /6000 -type f -exec chmod a-s {} + 2>/dev/null || true',
        'HEALTHCHECK CMD node -e "fetch(\'http://127.0.0.1:3000/api/live\')"',
        'ENTRYPOINT ["/usr/bin/tini", "-s", "--", "docker-entrypoint.sh"]',
        'CMD ["node", "server.js"]',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'prisma',
          reason: expect.stringContaining('before "npm ci --ignore-scripts"'),
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/root/.npm',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'npm ci --ignore-scripts',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'COPY . .',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'docker-entrypoint.sh',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/app/.next/cache',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'assets',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'tsconfig.build.json',
        }),
      ])
    );
  });

  it('enforces Dockerfile exclusion in .dockerignore, single-owner Compose build rules, and GHA cache isolation in docker-compose.ci.yml', () => {
    fs.writeFileSync(
      path.join(tempDir, '.dockerignore'),
      ['node_modules', '.next', 'docker-entrypoint.sh', ''].join('\n')
    );

    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.yml'),
      [
        'services:',
        '  db:',
        `    image: postgres:15-alpine@${POSTGRES_DIGEST}`,
        '  migration:',
        '    image: wedding-website:latest',
        '    pull_policy: never',
        '    build:',
        '      context: .',
        '  app:',
        '    image: wedding-website:latest',
        '    init: true',
        '    stop_grace_period: 15s',
        '    build:',
        '      context: .',
        '      cache_from:',
        '        - type=gha,scope=${GHA_CACHE_SCOPE:-app-amd64}',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.ci.yml'),
      [
        'services:',
        '  migration:',
        '    build:',
        '      cache_from:',
        '        - type=gha,scope=${GHA_CACHE_SCOPE:-app-amd64}',
        '    environment:',
        '      DATABASE_URL: postgres://wedding:wedding123@db:5432/wedding',
        '  app:',
        '    build:',
        '      cache_to:',
        '        - type=gha,scope=${GHA_CACHE_SCOPE:-app-amd64},mode=max',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.rollout.yml'),
      [
        'services:',
        '  app-standby:',
        '    image: wedding-website:latest',
        '    pull_policy: never',
        '    build:',
        '      context: .',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.dockerignore',
          imageRef: 'Dockerfile',
        }),
        expect.objectContaining({
          filePath: '.dockerignore',
          imageRef: 'docker-entrypoint.sh',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.yml',
          imageRef: 'type=gha',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.yml',
          imageRef: 'migration.build',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.ci.yml',
          imageRef: 'migration.build',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.ci.yml',
          imageRef: 'app.build.cache_from',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.ci.yml',
          imageRef: 'app.build.cache_to',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.rollout.yml',
          imageRef: 'app-standby.build',
        }),
      ])
    );

    const bakePrint = spawnSync(
      'docker',
      [
        'compose',
        '--env-file',
        '.env.ci',
        '-f',
        'docker-compose.yml',
        '-f',
        'docker-compose.ci.yml',
        'build',
        '--print',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    if (bakePrint.status === 0 && bakePrint.stdout.trim()) {
      const parsedBake = JSON.parse(bakePrint.stdout) as {
        group?: { default?: { targets?: string[] } };
        target?: Record<string, unknown>;
      };
      expect(parsedBake.group?.default?.targets).toEqual(['app']);
      expect(Object.keys(parsedBake.target ?? {})).toEqual(['app']);
    }
  });

  it('ignores dev-only .next/ directories by default and enforces .next/standalone when requireStandalone is true', () => {
    fs.mkdirSync(path.join(tempDir, '.next', 'cache'), { recursive: true });

    // Default static check passes even when `next dev` created .next/ without .next/standalone
    expect(checkDockerBuild(tempDir)).toEqual({ violations: [] });

    // Post-build `--require-standalone` mode fails if .next/standalone is missing
    const requiredMissing = checkDockerBuild(tempDir, { requireStandalone: true });
    expect(requiredMissing.violations).toEqual([
      expect.objectContaining({
        filePath: '.next/standalone',
        imageRef: '.next/standalone',
      }),
    ]);

    // When .next/standalone exists, both modes validate server.js, .next/static, and public bundle hygiene
    fs.mkdirSync(path.join(tempDir, '.next', 'standalone', '.next', 'static', 'chunks'), {
      recursive: true,
    });
    fs.mkdirSync(path.join(tempDir, '.next', 'standalone', 'public', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, '.next', 'standalone', 'server.js'), 'console.log("ok");\n');
    fs.writeFileSync(
      path.join(tempDir, '.next', 'standalone', '.next', 'static', 'chunks', 'main.js'),
      'console.log("chunk");\n'
    );
    fs.writeFileSync(
      path.join(tempDir, '.next', 'standalone', 'public', 'assets', 'favicon.png'),
      'png-bytes'
    );
    expect(checkDockerBuild(tempDir, { requireStandalone: true })).toEqual({ violations: [] });
  });

  it('fails when Dockerfile, package.json, .nvmrc, or workflow node-version entries diverge', () => {
    // 1. Divergent Dockerfile Node base image major
    const dockerfilePath = path.join(tempDir, 'Dockerfile');
    const validDockerfile = fs.readFileSync(dockerfilePath, 'utf8');
    fs.writeFileSync(
      dockerfilePath,
      validDockerfile.replace('node:22-bookworm-slim@', 'node:26-bookworm-slim@')
    );
    expect(checkDockerBuild(tempDir).violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'node:26-bookworm-slim',
          reason: expect.stringContaining('does not match expected "node:22-bookworm-slim" from .nvmrc'),
        }),
      ])
    );
    fs.writeFileSync(dockerfilePath, validDockerfile);

    // 2. Divergent package.json engines.node and @types/node
    const pkgPath = path.join(tempDir, 'package.json');
    const validPkg = fs.readFileSync(pkgPath, 'utf8');
    fs.writeFileSync(
      pkgPath,
      JSON.stringify(
        {
          name: 'wedding-website-fixture',
          private: true,
          engines: { node: '>=20.0.0 <21.0.0', npm: '^10.9.0' },
          devEngines: {
            runtime: { name: 'node', version: '>=22.22.1 <23.0.0', onFail: 'warn' },
            packageManager: { name: 'npm', version: '^10.9.0', onFail: 'warn' },
          },
          devDependencies: { '@types/node': '^26.6.5' },
        },
        null,
        2
      )
    );
    expect(checkDockerBuild(tempDir).violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'package.json',
          imageRef: 'engines.node',
          reason: expect.stringContaining('does not match .nvmrc ("22")'),
        }),
        expect.objectContaining({
          filePath: 'package.json',
          imageRef: '@types/node',
          reason: expect.stringContaining('does not match .nvmrc ("22")'),
        }),
      ])
    );
    fs.writeFileSync(pkgPath, validPkg);

    // 3. Divergent .nvmrc against Dockerfile and package.json
    const nvmrcPath = path.join(tempDir, '.nvmrc');
    fs.writeFileSync(nvmrcPath, '20\n');
    expect(checkDockerBuild(tempDir).violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'package.json',
          imageRef: 'engines.node',
          reason: expect.stringContaining('does not match .nvmrc ("20")'),
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'node:22-bookworm-slim',
          reason: expect.stringContaining('does not match expected "node:20-bookworm-slim" from .nvmrc'),
        }),
      ])
    );
    fs.writeFileSync(nvmrcPath, '22\n');

    // 4. Divergent workflow actions/setup-node node-version / node-version-file
    const ciPath = path.join(tempDir, '.github', 'workflows', 'ci.yml');
    const validCi = fs.readFileSync(ciPath, 'utf8');
    fs.writeFileSync(
      ciPath,
      validCi.replace("node-version-file: '.nvmrc'", "node-version: '20'")
    );
    expect(checkDockerBuild(tempDir).violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.github/workflows/ci.yml',
          imageRef: 'node-version',
          reason: expect.stringContaining('does not match expected Node.js major "22" from .nvmrc'),
        }),
      ])
    );
    fs.writeFileSync(ciPath, validCi);
  });

  it('rejects devEngines drift, /opt/prisma-cli under /app, broad /app/scripts copy, missing RUN_MIGRATIONS=1, and short stop_grace_period', () => {
    fs.writeFileSync(path.join(tempDir, '.node-version'), '20\n');
    fs.writeFileSync(path.join(tempDir, '.npmrc'), 'engine-strict=true\n');
    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      `${JSON.stringify(
        {
          name: 'wedding-website-fixture',
          private: true,
          engines: {
            node: '>=22.22.1 <23.0.0',
            npm: '^9.0.0',
          },
          devEngines: {
            runtime: {
              name: 'node',
              version: '^20.0.0',
              onFail: 'error',
            },
            packageManager: {
              name: 'npm',
              version: '^9.0.0',
              onFail: 'error',
            },
          },
        },
        null,
        2
      )}\n`
    );

    const dockerfilePath = path.join(tempDir, 'Dockerfile');
    fs.writeFileSync(
      dockerfilePath,
      fs
        .readFileSync(dockerfilePath, 'utf8')
        .replace(
          'COPY --from=prisma-cli /opt/prisma-cli /opt/prisma-cli',
          'COPY --from=prisma-cli /opt/prisma-cli ./prisma-cli'
        )
        .replace(
          'COPY --from=builder /app/scripts/generate-password-hash.mjs ./scripts/generate-password-hash.mjs',
          'COPY --from=builder /app/scripts ./scripts'
        )
    );

    const composePath = path.join(tempDir, 'docker-compose.yml');
    fs.writeFileSync(
      composePath,
      fs
        .readFileSync(composePath, 'utf8')
        .replace('    init: true\n', '')
        .replace('    stop_grace_period: 15s', '    stop_grace_period: 5s')
    );

    const entrypointPath = path.join(tempDir, 'docker-entrypoint.sh');
    fs.writeFileSync(
      entrypointPath,
      fs
        .readFileSync(entrypointPath, 'utf8')
        .replace(
          'if [ "$RUN_MIGRATIONS" = "true" ] || [ "$RUN_MIGRATIONS" = "1" ]; then',
          'if [ "$RUN_MIGRATIONS" = "true" ]; then'
        )
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.node-version',
          imageRef: '.node-version',
        }),
        expect.objectContaining({
          filePath: '.npmrc',
          imageRef: '.npmrc',
        }),
        expect.objectContaining({
          filePath: 'package.json',
          imageRef: 'engines.npm',
        }),
        expect.objectContaining({
          filePath: 'package.json',
          imageRef: 'devEngines.runtime',
        }),
        expect.objectContaining({
          filePath: 'package.json',
          imageRef: 'devEngines.packageManager',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/opt/prisma-cli',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/app/prisma-cli',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'scripts/generate-password-hash.mjs',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/app/scripts',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.yml',
          imageRef: 'app.init',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.yml',
          imageRef: 'app.stop_grace_period',
        }),
        expect.objectContaining({
          filePath: 'docker-entrypoint.sh',
          imageRef: 'RUN_MIGRATIONS=1',
        }),
      ])
    );
  });

  it('enforces /usr/local/etc/npmrc in base, committed npm ci in prisma-cli, and forbids npm/npx/corepack/yarn in runner', () => {
    fs.writeFileSync(
      path.join(tempDir, 'Dockerfile'),
      [
        '# syntax=docker/dockerfile:1',
        `FROM node:22-bookworm-slim@${NODE_DIGEST} AS base`,
        'WORKDIR /app',
        'RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \\',
        '    --mount=type=cache,target=/var/lib/apt,sharing=locked \\',
        '    rm -f /etc/apt/apt.conf.d/docker-clean && \\',
        '    apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && \\',
        '    printf \'update-notifier=false\\n\' > /etc/npmrc',
        'FROM base AS prisma-cli',
        'WORKDIR /opt/prisma-cli',
        'RUN npm install --omit=dev',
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
        'FROM base AS runner',
        'RUN addgroup --system --gid 1001 nodejs && \\',
        '    adduser --system --uid 1001 --ingroup nodejs nextjs && \\',
        '    npm --version',
        'COPY --from=base /usr/local/include/node /usr/local/include/node',
        'COPY --from=prisma-cli /opt/prisma-cli /opt/prisma-cli',
        'COPY --from=builder /app/prisma.config.ts ./prisma.config.ts',
        'RUN ln -sf /usr/local/bin/prisma /app/node_modules/.bin/prisma && \\',
        '    find / -xdev -perm /6000 -type f -exec chmod a-s {} + 2>/dev/null || true',
        'HEALTHCHECK CMD node -e "fetch(\'http://127.0.0.1:3000/api/live\')"',
        'ENTRYPOINT ["/usr/bin/tini", "-s", "--", "docker-entrypoint.sh"]',
        'CMD ["node", "server.js"]',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/etc/npmrc',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/usr/local/etc/npmrc',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'npm install',
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'npm',
          reason: expect.stringContaining('must not inherit from Node.js stage/image'),
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'npm',
          reason: expect.stringContaining('runner stage must forbid npm'),
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: '/usr/local/include/node',
        }),
      ])
    );
  });

  it('rejects version drift between package-lock.json and docker/prisma-cli/package-lock.json for prisma, @prisma/config, and effect', () => {
    fs.writeFileSync(
      path.join(tempDir, 'package-lock.json'),
      JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            'node_modules/prisma': pinnedPkg('prisma', '7.10.1'),
            'node_modules/@prisma/config': pinnedPkg('@prisma/config', '7.10.1'),
            'node_modules/effect': pinnedPkg('effect', '3.22.5'),
          },
        },
        null,
        2
      )
    );
    const cliDir = path.join(tempDir, 'docker', 'prisma-cli');
    fs.mkdirSync(cliDir, { recursive: true });
    fs.writeFileSync(
      path.join(cliDir, 'package-lock.json'),
      JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            'node_modules/prisma': pinnedPkg('prisma', '7.10.1'),
            'node_modules/@prisma/config': pinnedPkg('@prisma/config', '7.10.1'),
            'node_modules/effect': pinnedPkg('effect', '3.20.0'),
          },
        },
        null,
        2
      )
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual([
      expect.objectContaining({
        filePath: 'docker/prisma-cli/package-lock.json',
        imageRef: 'effect',
        reason: expect.stringContaining('does not match "3.22.5" in package-lock.json'),
      }),
    ]);
  });

  it('validates peerDependencies ranges offline across package-lock.json and docker/prisma-cli/package-lock.json while honoring optional peers and overrides', () => {
    const pkgPath = path.join(tempDir, 'package.json');
    const basePkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(
      pkgPath,
      `${JSON.stringify(
        {
          ...basePkg,
          devDependencies: {
            '@typescript-eslint/eslint-plugin': '^8.72.0',
            'eslint-plugin-react': '^7.37.5',
            eslint: '^10.15.0',
            typescript: '^7.0.2',
          },
          overrides: {
            'eslint-plugin-react': {
              eslint: '$eslint',
            },
          },
        },
        null,
        2
      )}\n`
    );

    fs.writeFileSync(
      path.join(tempDir, 'package-lock.json'),
      JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': {
              devDependencies: {
                '@typescript-eslint/eslint-plugin': '^8.72.0',
                'eslint-plugin-react': '^7.37.5',
                eslint: '^10.15.0',
                typescript: '^7.0.2',
              },
            },
            'node_modules/@typescript-eslint/eslint-plugin': pinnedPkg(
              '@typescript-eslint/eslint-plugin',
              '8.74.0',
              {
                peerDependencies: {
                  eslint: '^8.57.0 || ^9.0.0 || ^10.0.0',
                  typescript: '>=4.8.4 <6.1.0',
                },
              }
            ),
            'node_modules/eslint-plugin-react': pinnedPkg('eslint-plugin-react', '7.37.5', {
              peerDependencies: {
                eslint: '^3 || ^4 || ^5 || ^6 || ^7 || ^8 || ^9.7',
              },
            }),
            'node_modules/eslint': pinnedPkg('eslint', '10.15.0'),
            'node_modules/typescript': pinnedPkg('typescript', '7.0.2'),
            'node_modules/prisma': pinnedPkg('prisma', '7.10.1'),
            'node_modules/@prisma/config': pinnedPkg('@prisma/config', '7.10.1'),
            'node_modules/effect': pinnedPkg('effect', '3.22.5'),
          },
        },
        null,
        2
      )
    );

    const cliDir = path.join(tempDir, 'docker', 'prisma-cli');
    fs.mkdirSync(cliDir, { recursive: true });
    fs.writeFileSync(
      path.join(cliDir, 'package.json'),
      JSON.stringify(
        {
          name: 'prisma-cli-isolated',
          private: true,
          dependencies: {
            '@prisma/config': '7.10.1',
            prisma: '7.10.1',
          },
        },
        null,
        2
      )
    );
    fs.writeFileSync(
      path.join(cliDir, 'package-lock.json'),
      JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': {
              dependencies: {
                '@prisma/config': '7.10.1',
                prisma: '7.10.1',
              },
            },
            'node_modules/prisma': pinnedPkg('prisma', '7.10.1', {
              peerDependencies: {
                'better-sqlite3': '>=9.0.0',
                'required-driver': '^2.0.0',
              },
              peerDependenciesMeta: {
                'better-sqlite3': { optional: true },
              },
            }),
            'node_modules/@prisma/config': pinnedPkg('@prisma/config', '7.10.1'),
            'node_modules/effect': pinnedPkg('effect', '3.22.5'),
          },
        },
        null,
        2
      )
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual([
      expect.objectContaining({
        filePath: 'package-lock.json',
        imageRef: '@typescript-eslint/eslint-plugin -> typescript',
        reason: expect.stringContaining('conflicts with resolved "node_modules/typescript@7.0.2"'),
      }),
      expect.objectContaining({
        filePath: 'docker/prisma-cli/package-lock.json',
        imageRef: 'prisma -> required-driver',
        reason: expect.stringContaining('requires non-optional peerDependency "required-driver@^2.0.0"'),
      }),
    ]);
  });

  it('flags non-overridden transitive peerDependencies conflicts against root packages while honoring scoped overrides', () => {
    const pkgPath = path.join(tempDir, 'package.json');
    const basePkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(
      pkgPath,
      `${JSON.stringify(
        {
          ...basePkg,
          devDependencies: {
            '@babel/core': '^8.0.0',
            eslint: '^10.15.0',
            'eslint-config-next': '^16.4.6',
          },
          overrides: {
            'eslint-plugin-import': {
              eslint: '$eslint',
            },
          },
        },
        null,
        2
      )}\n`
    );

    fs.writeFileSync(
      path.join(tempDir, 'package-lock.json'),
      JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': {
              devDependencies: {
                '@babel/core': '^8.0.0',
                eslint: '^10.15.0',
                'eslint-config-next': '^16.4.6',
              },
            },
            'node_modules/@babel/core': pinnedPkg('@babel/core', '8.1.3'),
            'node_modules/eslint': pinnedPkg('eslint', '10.15.0'),
            'node_modules/eslint-config-next': pinnedPkg('eslint-config-next', '16.4.6', {
              peerDependencies: { eslint: '>=9.0.0' },
            }),
            'node_modules/eslint-config-next/node_modules/eslint-plugin-import': pinnedPkg(
              'eslint-plugin-import',
              '2.32.0',
              {
                peerDependencies: { eslint: '^2 || ^3 || ^4 || ^5 || ^6 || ^7.2.0 || ^8 || ^9' },
              }
            ),
            'node_modules/eslint-config-next/node_modules/eslint-plugin-jsx-a11y': pinnedPkg(
              'eslint-plugin-jsx-a11y',
              '6.10.2',
              {
                peerDependencies: { eslint: '^3 || ^4 || ^5 || ^6 || ^7 || ^8 || ^9' },
              }
            ),
            'node_modules/babel-preset-current-node-syntax/node_modules/@babel/plugin-syntax-bigint':
              pinnedPkg('@babel/plugin-syntax-bigint', '7.8.3', {
                peerDependencies: { '@babel/core': '^7.0.0-0' },
              }),
            'node_modules/prisma': pinnedPkg('prisma', '7.10.1'),
            'node_modules/@prisma/config': pinnedPkg('@prisma/config', '7.10.1'),
            'node_modules/effect': pinnedPkg('effect', '3.22.5'),
          },
        },
        null,
        2
      )
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual([
      expect.objectContaining({
        filePath: 'package-lock.json',
        imageRef: 'eslint-plugin-jsx-a11y -> eslint',
        reason: expect.stringContaining('conflicts with resolved "node_modules/eslint@10.15.0"'),
      }),
      expect.objectContaining({
        filePath: 'package-lock.json',
        imageRef: '@babel/plugin-syntax-bigint -> @babel/core',
        reason: expect.stringContaining('conflicts with resolved "node_modules/@babel/core@8.1.3"'),
      }),
    ]);
  });

  it('rejects missing integrity fields, non-HTTPS resolved URLs, weak sha1- hashes, and non-stub file: entries while permitting file:stubs/* in docker/prisma-cli/package-lock.json', () => {
    fs.writeFileSync(
      path.join(tempDir, 'package-lock.json'),
      `${JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': {},
            'node_modules/pg': {
              version: '8.23.1',
            },
            'node_modules/weak-sha1-pkg': {
              version: '1.0.0',
              resolved: 'https://registry.npmjs.org/weak-sha1-pkg/-/weak-sha1-pkg-1.0.0.tgz',
              integrity: 'sha1-2lrz036390+5444444444444444=',
            },
            'node_modules/http-tarball-pkg': {
              version: '2.0.0',
              resolved: 'http://registry.npmjs.org/http-tarball-pkg/-/http-tarball-pkg-2.0.0.tgz',
              integrity: VALID_SHA512,
            },
            'node_modules/root-local-stub': {
              version: '0.0.0',
              resolved: 'file:stubs/empty',
            },
            'node_modules/short-sha512-pkg': {
              version: '1.2.3',
              resolved: 'https://registry.npmjs.org/short-sha512-pkg/-/short-sha512-pkg-1.2.3.tgz',
              integrity: 'sha512-YWJjZA==',
            },
          },
        },
        null,
        2
      )}\n`
    );

    const cliDir = path.join(tempDir, 'docker', 'prisma-cli');
    fs.mkdirSync(cliDir, { recursive: true });
    fs.writeFileSync(
      path.join(cliDir, 'package-lock.json'),
      `${JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': {},
            'node_modules/@prisma/dev': {
              version: '0.0.0-disabled',
              resolved: 'file:stubs/prisma-dev',
            },
            'node_modules/fast-check': {
              name: 'empty-stub',
              version: '0.0.0-disabled',
              resolved: 'file:./stubs/empty',
            },
            'node_modules/weak-stub': {
              version: '0.0.0-disabled',
              resolved: 'file:stubs/empty',
              integrity: 'sha1-2lrz036390+5444444444444444=',
            },
            'node_modules/outside-stub': {
              version: '0.0.0-disabled',
              resolved: 'file:../outside',
            },
          },
        },
        null,
        2
      )}\n`
    );

    const { violations } = checkDockerBuild(tempDir, { staticOnly: true });

    // Permitted local stubs in docker/prisma-cli/package-lock.json produce zero violations
    expect(violations.some((v) => v.imageRef === 'node_modules/@prisma/dev')).toBe(false);
    expect(violations.some((v) => v.imageRef === 'node_modules/fast-check')).toBe(false);

    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'package-lock.json',
          imageRef: 'node_modules/pg',
          reason: expect.stringContaining('missing a canonical "https://" resolved tarball URL'),
        }),
        expect.objectContaining({
          filePath: 'package-lock.json',
          imageRef: 'node_modules/pg',
          reason: expect.stringContaining('missing a "sha512-" integrity digest'),
        }),
        expect.objectContaining({
          filePath: 'package-lock.json',
          imageRef: 'node_modules/weak-sha1-pkg',
          reason: expect.stringContaining('uses weak "sha1-" integrity digest'),
        }),
        expect.objectContaining({
          filePath: 'package-lock.json',
          imageRef: 'node_modules/http-tarball-pkg',
          reason: expect.stringContaining('must declare an "https://" resolved tarball URL'),
        }),
        expect.objectContaining({
          filePath: 'package-lock.json',
          imageRef: 'node_modules/root-local-stub',
          reason: expect.stringContaining('must declare an "https://" resolved tarball URL'),
        }),
        expect.objectContaining({
          filePath: 'package-lock.json',
          imageRef: 'node_modules/short-sha512-pkg',
          reason: expect.stringContaining('expected 64-byte base64 "sha512-..." digest'),
        }),
        expect.objectContaining({
          filePath: 'docker/prisma-cli/package-lock.json',
          imageRef: 'node_modules/weak-stub',
          reason: expect.stringContaining('uses weak "sha1-" integrity digest'),
        }),
        expect.objectContaining({
          filePath: 'docker/prisma-cli/package-lock.json',
          imageRef: 'node_modules/outside-stub',
          reason: expect.stringContaining('must declare an "https://" resolved tarball URL'),
        }),
      ])
    );

    const pgMissingViolation = violations.find(
      (v) => v.imageRef === 'node_modules/pg' && v.reason.includes('missing a "sha512-"')
    );
    expect(pgMissingViolation?.lineNumber).toBeGreaterThan(1);

    const cliExit = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--static-only'],
      {
        cwd: tempDir,
        encoding: 'utf8',
      }
    );
    expect(cliExit.status).toBe(1);
    expect(cliExit.stderr).toContain('node_modules/pg');
  });

  it('rejects missing --ignore-scripts, missing engine-digests.json COPY, and sha256sum -c after strip in Dockerfile prisma-cli stage', () => {
    const dockerfilePath = path.join(tempDir, 'Dockerfile');
    const validDockerfile = fs.readFileSync(dockerfilePath, 'utf8');

    // 1. Missing --ignore-scripts and missing engine-digests.json COPY, plus sha256sum -c ordered after strip
    fs.writeFileSync(
      dockerfilePath,
      validDockerfile
        .replace(' docker/prisma-cli/engine-digests.json', '')
        .replace('npm ci --ignore-scripts', 'npm ci')
        .replace(
          '    printf \'%s  %s\\n\' "$EXPECTED_BIN_SHA256" "$ENGINE_BIN" | sha256sum -c - && \\\n    find /opt/prisma-cli/node_modules -type f -name "schema-engine-*" -exec strip --strip-unneeded {} +',
          '    find /opt/prisma-cli/node_modules -type f -name "schema-engine-*" -exec strip --strip-unneeded {} + && \\\n    printf \'%s  %s\\n\' "$EXPECTED_BIN_SHA256" "$ENGINE_BIN" | sha256sum -c -'
        )
    );

    const { violations } = checkDockerBuild(tempDir, { staticOnly: true });
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'docker/prisma-cli/engine-digests.json',
          reason: expect.stringContaining('must copy "docker/prisma-cli/engine-digests.json"'),
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'npm ci --ignore-scripts',
          reason: expect.stringContaining('must pass "--ignore-scripts" to "npm ci"'),
        }),
        expect.objectContaining({
          filePath: 'Dockerfile',
          imageRef: 'sha256sum -c',
          reason: expect.stringContaining('verify schema-engine binaries with "sha256sum -c" before stripping'),
        }),
      ])
    );
  });

  it('rejects missing or stale docker/prisma-cli/engine-digests.json and @prisma/engines-version drift', () => {
    const cliDir = path.join(tempDir, 'docker', 'prisma-cli');
    const digestsPath = path.join(cliDir, 'engine-digests.json');

    const lockWithEngines = (enginesVer: string) =>
      JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': {},
            'node_modules/prisma': pinnedPkg('prisma', '7.10.1'),
            'node_modules/@prisma/config': pinnedPkg('@prisma/config', '7.10.1'),
            'node_modules/@prisma/engines': pinnedPkg('@prisma/engines', '7.10.1', {
              dependencies: { '@prisma/engines-version': enginesVer },
            }),
            'node_modules/@prisma/engines-version': pinnedPkg(
              '@prisma/engines-version',
              enginesVer
            ),
            'node_modules/effect': pinnedPkg('effect', '3.22.5'),
          },
        },
        null,
        2
      );

    fs.writeFileSync(path.join(tempDir, 'package-lock.json'), lockWithEngines(FIXTURE_ENGINES_VERSION));
    fs.writeFileSync(path.join(cliDir, 'package-lock.json'), lockWithEngines(FIXTURE_ENGINES_VERSION));

    // Matching digests pass cleanly
    expect(checkDockerBuild(tempDir, { staticOnly: true }).violations).toEqual([]);

    // 1. Missing engine-digests.json fails
    fs.rmSync(digestsPath);
    expect(checkDockerBuild(tempDir, { staticOnly: true }).violations).toEqual([
      expect.objectContaining({
        filePath: 'docker/prisma-cli/engine-digests.json',
        reason: expect.stringContaining('docker/prisma-cli/engine-digests.json is missing'),
      }),
    ]);

    // 2. Stale enginesVersion, missing linux/arm64, mismatched URL, and duplicate gzip/uncompressed SHA-256 fail
    const staleCommit = '1111111111111111111111111111111111111111';
    const sameHash = '7116e00278a793ee13db6f0a732c1aaec10f795a37bc02e3a7df3b06b2f1311f';
    fs.writeFileSync(
      digestsPath,
      `${JSON.stringify(
        {
          enginesVersion: `8.0.0-1.${staleCommit}`,
          enginesCommit: staleCommit,
          platforms: {
            'linux/amd64': {
              binaryTarget: 'debian-openssl-3.0.x',
              binaryName: 'schema-engine-debian-openssl-3.0.x',
              url: 'https://example.com/schema-engine.gz',
              gzipSha256: sameHash,
              sha256: sameHash,
            },
          },
        },
        null,
        2
      )}\n`
    );

    const staleRes = checkDockerBuild(tempDir, { staticOnly: true });
    expect(staleRes.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'docker/prisma-cli/engine-digests.json',
          imageRef: 'linux/arm64',
          reason: expect.stringContaining('missing required platform "linux/arm64"'),
        }),
        expect.objectContaining({
          filePath: 'docker/prisma-cli/engine-digests.json',
          imageRef: 'linux/amd64.url',
        }),
        expect.objectContaining({
          filePath: 'docker/prisma-cli/engine-digests.json',
          imageRef: 'linux/amd64.sha256',
          reason: expect.stringContaining('distinct compressed ("gzipSha256") and uncompressed ("sha256")'),
        }),
        expect.objectContaining({
          filePath: 'docker/prisma-cli/engine-digests.json',
          imageRef: '@prisma/engines-version',
          reason: expect.stringContaining('does not match "node_modules/@prisma/engines-version"'),
        }),
      ])
    );
  });
  it('allows pull_policy: never services sharing a local build image across docker-compose.yml and docker-compose.rollout.yml', () => {
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.yml'),
      [
        'services:',
        '  db:',
        `    image: postgres:15-alpine@${POSTGRES_DIGEST}`,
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

    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.rollout.yml'),
      [
        'services:',
        '  app-standby:',
        '    image: wedding-website:latest',
        '    pull_policy: never',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual([]);
  });

  it('rejects Compose services without build when pull_policy: never is omitted or image is not locally built, and rejects merge keys in docker-compose.rollout.yml', () => {
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.yml'),
      [
        'services:',
        '  db:',
        `    image: postgres:15-alpine@${POSTGRES_DIGEST}`,
        '  migration:',
        '    image: wedding-website:latest',
        '  app:',
        '    image: wedding-website:latest',
        '    init: true',
        '    stop_grace_period: 15s',
        '    build:',
        '      context: .',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.rollout.yml'),
      [
        'x-defaults: &defaults',
        '  read_only: true',
        'services:',
        '  app-standby:',
        '    <<: *defaults',
        '    image: unpinned-external-image:latest',
        '    pull_policy: never',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'docker-compose.yml',
          imageRef: 'wedding-website:latest',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.rollout.yml',
          imageRef: 'unpinned-external-image:latest',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.rollout.yml',
          reason: expect.stringContaining('<<'),
        }),
      ])
    );
  });

  it('allows the fail-closed WEDDING_IMAGE_REF template and literal @sha256 digests in docker-compose.ghcr.yml while rejecting :latest, WEDDING_IMAGE_TAG, unpinned third-party images, and forbidden builds', () => {
    const validGhcrDigest = `sha256:${'a'.repeat(64)}`;
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.yml'),
      [
        'services:',
        '  db:',
        `    image: postgres:15-alpine@${POSTGRES_DIGEST}`,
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

    // 1. Fail-closed WEDDING_IMAGE_REF template passes
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.ghcr.yml'),
      [
        'services:',
        '  migration:',
        '    image: ghcr.io/fderuiter/wedding_website${WEDDING_IMAGE_REF:?Set WEDDING_IMAGE_REF to @sha256:<digest> or :<tag>}',
        '    pull_policy: always',
        '  app:',
        '    build: !reset null',
        '    image: ghcr.io/fderuiter/wedding_website${WEDDING_IMAGE_REF:?Set WEDDING_IMAGE_REF to @sha256:<digest> or :<tag>}',
        '    pull_policy: always',
        '',
      ].join('\n')
    );

    expect(checkDockerBuild(tempDir).violations).toEqual([]);

    // 2. Literal immutable @sha256 digest pin passes
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.ghcr.yml'),
      [
        'services:',
        '  migration:',
        `    image: ghcr.io/fderuiter/wedding_website@${validGhcrDigest}`,
        '    pull_policy: always',
        '  app:',
        '    build: !reset null',
        `    image: ghcr.io/fderuiter/wedding_website@${validGhcrDigest}`,
        '    pull_policy: always',
        '',
      ].join('\n')
    );

    expect(checkDockerBuild(tempDir).violations).toEqual([]);

    // 3. Mutable :latest default and legacy :${WEDDING_IMAGE_TAG:-latest} are rejected
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.ghcr.yml'),
      [
        'services:',
        '  migration:',
        '    image: ghcr.io/fderuiter/wedding_website:${WEDDING_IMAGE_TAG:-latest}',
        '    pull_policy: always',
        '  app:',
        '    build: !reset null',
        '    image: ghcr.io/fderuiter/wedding_website:latest',
        '    pull_policy: always',
        '',
      ].join('\n')
    );

    const mutableResult = checkDockerBuild(tempDir);
    expect(mutableResult.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'docker-compose.ghcr.yml',
          imageRef: 'ghcr.io/fderuiter/wedding_website:${WEDDING_IMAGE_TAG:-latest}',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.ghcr.yml',
          imageRef: 'ghcr.io/fderuiter/wedding_website:latest',
        }),
      ])
    );

    // 4. Forbidden migration build and unpinned third-party sidecar are rejected
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.ghcr.yml'),
      [
        'services:',
        '  migration:',
        '    build:',
        '      context: .',
        '    image: ghcr.io/fderuiter/wedding_website${WEDDING_IMAGE_REF:?Set WEDDING_IMAGE_REF to @sha256:<digest> or :<tag>}',
        '    pull_policy: always',
        '  sidecar:',
        '    image: alpine:latest',
        '    pull_policy: always',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: 'docker-compose.ghcr.yml',
          imageRef: 'migration.build',
        }),
        expect.objectContaining({
          filePath: 'docker-compose.ghcr.yml',
          imageRef: 'alpine:latest',
        }),
      ])
    );
  });

  it('accepts Dependabot postgres digest updates in docker-compose.yml alone when ci.yml shares verify.outputs.db_image', () => {
    const bumpedDigest = 'sha256:9999999999999999999999999999999999999999999999999999999999999999';
    const liveCiYml = fs.readFileSync(
      path.join(process.cwd(), '.github', 'workflows', 'ci.yml'),
      'utf8'
    );
    fs.writeFileSync(path.join(tempDir, '.github', 'workflows', 'ci.yml'), liveCiYml);
    fs.writeFileSync(
      path.join(tempDir, 'docker-compose.yml'),
      [
        'services:',
        '  db:',
        `    image: postgres:15-alpine@${bumpedDigest}`,
        '  app:',
        '    image: wedding-website:latest',
        '    init: true',
        '    stop_grace_period: 15s',
        '    build:',
        '      context: .',
        '',
      ].join('\n')
    );

    const { violations } = checkDockerBuild(tempDir);
    expect(violations).toEqual([]);
  });

  describe('standalone output verification (pre-build vs --require-standalone)', () => {
    function writeValidStandaloneBundle(targetDir: string): void {
      const standaloneDir = path.join(targetDir, '.next', 'standalone');
      const staticChunksDir = path.join(standaloneDir, '.next', 'static', 'chunks');
      const publicAssetsDir = path.join(standaloneDir, 'public', 'assets');
      fs.mkdirSync(staticChunksDir, { recursive: true });
      fs.mkdirSync(publicAssetsDir, { recursive: true });
      fs.writeFileSync(path.join(standaloneDir, 'server.js'), 'console.log("standalone");\n');
      fs.writeFileSync(path.join(staticChunksDir, 'main.js'), 'console.log("chunk");\n');
      fs.writeFileSync(path.join(publicAssetsDir, 'favicon.png'), 'png-bytes');
    }

    it('passes in pre-build mode when .next does not exist, and fails with --require-standalone', () => {
      expect(checkDockerBuild(tempDir).violations).toEqual([]);

      const requireRes = checkDockerBuild(tempDir, { requireStandalone: true });
      expect(requireRes.violations).toEqual([
        expect.objectContaining({
          filePath: '.next',
          imageRef: '.next',
        }),
      ]);

      const cliResult = spawnSync(
        process.execPath,
        [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--require-standalone'],
        {
          cwd: tempDir,
          encoding: 'utf8',
        }
      );
      expect(cliResult.status).toBe(1);
      expect(cliResult.stderr).toContain('.next build output directory is missing');
    });

    it('exits with code 0 under --require-standalone when server.js, .next/static, and public are staged cleanly', () => {
      writeValidStandaloneBundle(tempDir);

      expect(checkDockerBuild(tempDir, { requireStandalone: true }).violations).toEqual([]);

      const cliResult = spawnSync(
        process.execPath,
        [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--require-standalone'],
        {
          cwd: tempDir,
          encoding: 'utf8',
        }
      );
      expect(cliResult.status).toBe(0);
      expect(cliResult.stdout).toContain('passed');
    });

    it('fails with --require-standalone when server.js, .next/standalone/.next/static, or .next/standalone/public is missing', () => {
      writeValidStandaloneBundle(tempDir);
      fs.rmSync(path.join(tempDir, '.next', 'standalone', 'server.js'));
      fs.rmSync(path.join(tempDir, '.next', 'standalone', '.next', 'static'), {
        recursive: true,
        force: true,
      });
      fs.rmSync(path.join(tempDir, '.next', 'standalone', 'public'), {
        recursive: true,
        force: true,
      });

      const { violations } = checkDockerBuild(tempDir, { requireStandalone: true });
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.next/standalone/server.js',
            imageRef: 'server.js',
          }),
          expect.objectContaining({
            filePath: '.next/standalone/.next/static',
            imageRef: '.next/standalone/.next/static',
          }),
          expect.objectContaining({
            filePath: '.next/standalone/public',
            imageRef: '.next/standalone/public',
          }),
        ])
      );

      const cliResult = spawnSync(
        process.execPath,
        [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--require-standalone'],
        {
          cwd: tempDir,
          encoding: 'utf8',
        }
      );
      expect(cliResult.status).toBe(1);
    });

    it('fails when standalone assets contain nested duplicate directories or mockServiceWorker.js contamination', () => {
      writeValidStandaloneBundle(tempDir);
      fs.mkdirSync(path.join(tempDir, '.next', 'standalone', 'public', 'public'), {
        recursive: true,
      });
      fs.mkdirSync(path.join(tempDir, '.next', 'standalone', '.next', 'static', 'static'), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(tempDir, '.next', 'standalone', 'public', 'mockServiceWorker.js'),
        '// dev worker\n'
      );

      const { violations } = checkDockerBuild(tempDir, { requireStandalone: true });
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.next/standalone/public/public',
            imageRef: 'public/public',
          }),
          expect.objectContaining({
            filePath: '.next/standalone/.next/static/static',
            imageRef: 'static/static',
          }),
          expect.objectContaining({
            filePath: '.next/standalone/public/mockServiceWorker.js',
            imageRef: 'mockServiceWorker.js',
          }),
        ])
      );
    });

    it('rejects demo and setup markers in eager standalone route chunks while permitting lazy dynamic chunks and /admin/setup', () => {
      writeValidStandaloneBundle(tempDir);
      const standaloneNextDir = path.join(tempDir, '.next', 'standalone', '.next');
      const chunksDir = path.join(standaloneNextDir, 'static', 'chunks');
      const serverAppDir = path.join(standaloneNextDir, 'server', 'app');
      fs.mkdirSync(path.join(serverAppDir, 'admin', 'setup'), { recursive: true });

      // Lazy on-demand demo chunk (not in rootMainFiles or route entryJSFiles) + /admin/setup chunk
      fs.writeFileSync(
        path.join(chunksDir, 'lazy-demo.js'),
        'export const k = "wedding_showcase_demo_v1"; export const u = "Interactive Demo Controls";\n'
      );
      fs.writeFileSync(
        path.join(chunksDir, 'admin-setup-only.js'),
        'export const s = "Step 3: Sample Data Selection";\n'
      );
      fs.writeFileSync(
        path.join(standaloneNextDir, 'build-manifest.json'),
        JSON.stringify({ rootMainFiles: ['static/chunks/main.js'] })
      );
      fs.writeFileSync(
        path.join(serverAppDir, 'page_client-reference-manifest.js'),
        `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/page"] = ${JSON.stringify(
          {
            entryJSFiles: {
              '[project]/src/app/layout': ['static/chunks/main.js'],
            },
          }
        )};\n`
      );
      fs.writeFileSync(
        path.join(serverAppDir, 'admin', 'setup', 'page_client-reference-manifest.js'),
        `globalThis.__RSC_MANIFEST = globalThis.__RSC_MANIFEST || {};\nglobalThis.__RSC_MANIFEST["/admin/setup/page"] = ${JSON.stringify(
          {
            entryJSFiles: {
              '[project]/src/app/admin/setup/page': ['static/chunks/admin-setup-only.js'],
            },
          }
        )};\n`
      );

      // Clean isolation passes under both --require-standalone and --standalone-only
      expect(checkDockerBuild(tempDir, { requireStandalone: true }).violations).toEqual([]);
      expect(checkDockerBuild(tempDir, { standaloneOnly: true }).violations).toEqual([]);

      // Leaking demo and setup markers into /page or rootMainFiles fails
      fs.writeFileSync(
        path.join(chunksDir, 'main.js'),
        [
          'const storeKey = "wedding_showcase_demo_v1";',
          'const checkout = "Non-Charging Demo Checkout";',
          'const wizard = "Step 3: Sample Data Selection";',
          'const csv = "Import Guest Invitation Codes";',
        ].join('\n')
      );

      const expectedViolations = expect.arrayContaining([
        expect.objectContaining({
          filePath: '.next/standalone/.next/static/chunks/main.js',
          imageRef: 'wedding_showcase_demo_v1',
        }),
        expect.objectContaining({
          filePath: '.next/standalone/.next/static/chunks/main.js',
          imageRef: 'Non-Charging Demo Checkout',
        }),
        expect.objectContaining({
          filePath: '.next/standalone/.next/static/chunks/main.js',
          imageRef: 'Step 3: Sample Data Selection',
        }),
        expect.objectContaining({
          filePath: '.next/standalone/.next/static/chunks/main.js',
          imageRef: 'Import Guest Invitation Codes',
        }),
      ]);
      expect(checkDockerBuild(tempDir, { requireStandalone: true }).violations).toEqual(
        expectedViolations
      );
      expect(checkDockerBuild(tempDir, { standaloneOnly: true }).violations).toEqual(
        expectedViolations
      );
    });

    it('skips .next/standalone inspection when staticOnly (--static-only) is enabled while keeping static checks active', () => {
      fs.mkdirSync(path.join(tempDir, '.next'), { recursive: true });
      fs.writeFileSync(path.join(tempDir, '.next', 'BUILD_ID'), 'partial-build\n');

      // Without staticOnly, BUILD_ID without .next/standalone fails
      expect(checkDockerBuild(tempDir).violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.next/standalone',
          }),
        ])
      );

      // With staticOnly, .next/standalone inspection is skipped
      expect(checkDockerBuild(tempDir, { staticOnly: true }).violations).toEqual([]);

      const cliResult = spawnSync(
        process.execPath,
        [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--static-only'],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
        }
      );
      expect(cliResult.status).toBe(0);

      const conflictResult = spawnSync(
        process.execPath,
        [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--require-standalone', '--static-only'],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
        }
      );
      expect(conflictResult.status).toBe(1);

      // Positional file paths appended by lint-staged pass while unknown --flags still fail
      const lintStagedPositional = spawnSync(
        process.execPath,
        [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--static-only', 'Dockerfile', 'docker-compose.yml'],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
        }
      );
      expect(lintStagedPositional.status).toBe(0);

      const unknownFlag = spawnSync(
        process.execPath,
        [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--unknown-flag'],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
        }
      );
      expect(unknownFlag.status).toBe(1);
    });

    it('detects package.json and docker/prisma-cli/package.json specifier drift against package-lock.json in static checks', () => {
      const pkgPath = path.join(tempDir, 'package.json');
      const basePkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(
        pkgPath,
        `${JSON.stringify(
          {
            ...basePkg,
            dependencies: { zod: '^4.3.6' },
            devDependencies: { eslint: '^10.15.0' },
          },
          null,
          2
        )}\n`
      );
      fs.writeFileSync(
        path.join(tempDir, 'package-lock.json'),
        `${JSON.stringify(
          {
            name: 'wedding-website-fixture',
            lockfileVersion: 3,
            packages: {
              '': {
                dependencies: { zod: '^4.3.6' },
                devDependencies: { eslint: '^10.15.0' },
              },
              'node_modules/zod': pinnedPkg('zod', '4.3.6'),
              'node_modules/eslint': pinnedPkg('eslint', '10.15.0'),
            },
          },
          null,
          2
        )}\n`
      );

      expect(checkDockerBuild(tempDir, { staticOnly: true }).violations).toEqual([]);

      // Bump dependency version in package.json without updating package-lock.json
      fs.writeFileSync(
        pkgPath,
        `${JSON.stringify(
          {
            ...basePkg,
            dependencies: { zod: '^5.0.0' },
            devDependencies: { eslint: '^10.15.0' },
          },
          null,
          2
        )}\n`
      );

      const drifted = checkDockerBuild(tempDir, { staticOnly: true });
      expect(drifted.violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: 'package-lock.json',
            imageRef: 'package.json -> zod',
            reason: expect.stringContaining('does not match "^4.3.6"'),
          }),
          expect.objectContaining({
            filePath: 'package-lock.json',
            imageRef: 'package.json -> zod',
            reason: expect.stringContaining('is not satisfied by resolved "node_modules/zod@4.3.6"'),
          }),
        ])
      );

      const cliDrift = spawnSync(
        process.execPath,
        [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--static-only'],
        {
          cwd: tempDir,
          encoding: 'utf8',
        }
      );
      expect(cliDrift.status).toBe(1);
      expect(cliDrift.stderr).toContain('package-lock.json');
    });

    it('validates only .next/standalone portability under --standalone-only without re-running static Dockerfile or Compose checks', () => {
      const standaloneOnlyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-only-test-'));
      try {
        // Fails when .next/standalone is missing even with no Dockerfile/Compose files
        const missingRes = checkDockerBuild(standaloneOnlyDir, { standaloneOnly: true });
        expect(missingRes.violations).toEqual([
          expect.objectContaining({
            filePath: '.next',
            imageRef: '.next',
          }),
        ]);

        writeValidStandaloneBundle(standaloneOnlyDir);
        const validRes = checkDockerBuild(standaloneOnlyDir, { standaloneOnly: true });
        expect(validRes.violations).toEqual([]);

        const cliPass = spawnSync(
          process.execPath,
          [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--standalone-only'],
          {
            cwd: standaloneOnlyDir,
            encoding: 'utf8',
          }
        );
        expect(cliPass.status).toBe(0);
        expect(cliPass.stdout).toContain('--standalone-only');
        expect(cliPass.stdout).toContain('passed');

        fs.rmSync(path.join(standaloneOnlyDir, '.next', 'standalone', 'server.js'));
        const cliFail = spawnSync(
          process.execPath,
          [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--standalone-only'],
          {
            cwd: standaloneOnlyDir,
            encoding: 'utf8',
          }
        );
        expect(cliFail.status).toBe(1);
      } finally {
        fs.rmSync(standaloneOnlyDir, { recursive: true, force: true });
      }
    });

    it('rejects package.json scripts.postbuild that masks failures with || true or || : and accepts a conditional shell guard', () => {
      const pkgPath = path.join(tempDir, 'package.json');
      const basePkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;

      for (const maskedScript of [
        '[ -d .next/standalone ] && cp -r .next/static .next/standalone/.next/static || true',
        '[ -d .next/standalone ] && cp -r .next/static .next/standalone/.next/static || :',
      ]) {
        fs.writeFileSync(
          pkgPath,
          `${JSON.stringify(
            {
              ...basePkg,
              scripts: {
                postbuild: maskedScript,
              },
            },
            null,
            2
          )}\n`
        );

        const maskedResult = checkDockerBuild(tempDir, { staticOnly: true });
        expect(maskedResult.violations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              filePath: 'package.json',
              imageRef: 'scripts.postbuild',
              reason: expect.stringContaining('|| true'),
            }),
          ])
        );
      }

      fs.writeFileSync(
        pkgPath,
        `${JSON.stringify(
          {
            ...basePkg,
            scripts: {
              postbuild:
                'if [ -d .next/standalone ]; then cp -r .next/static .next/standalone/.next/static && node src/lib/patch-standalone-server.js; fi',
            },
          },
          null,
          2
        )}\n`
      );

      expect(checkDockerBuild(tempDir, { staticOnly: true }).violations).toEqual([]);
    });

    it('runs package.json scripts.postbuild cleanly when .next/standalone is absent and fails fast when required standalone inputs are missing', () => {
      const repoPkg = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')
      ) as { scripts?: { postbuild?: string } };
      const postbuildScript = repoPkg.scripts?.postbuild;
      expect(typeof postbuildScript).toBe('string');

      const postbuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'postbuild-behavior-test-'));
      try {
        const runPostbuild = () =>
          spawnSync('/bin/sh', ['-c', postbuildScript!], {
            cwd: postbuildDir,
            encoding: 'utf8',
          });

        // 1. When .next/standalone does not exist (e.g. STATIC_EXPORT=true), postbuild exits 0
        const absentResult = runPostbuild();
        expect(absentResult.status).toBe(0);

        // Prepare minimal standalone workspace with patch scripts copied from the repository
        fs.mkdirSync(path.join(postbuildDir, 'src', 'lib'), { recursive: true });
        fs.copyFileSync(
          path.join(REPO_ROOT, 'src', 'lib', 'patch-standalone-server.js'),
          path.join(postbuildDir, 'src', 'lib', 'patch-standalone-server.js')
        );
        fs.copyFileSync(
          path.join(REPO_ROOT, 'src', 'lib', 'socket-ip-boundary.js'),
          path.join(postbuildDir, 'src', 'lib', 'socket-ip-boundary.js')
        );
        fs.mkdirSync(path.join(postbuildDir, '.next', 'standalone', '.next'), { recursive: true });
        fs.mkdirSync(path.join(postbuildDir, '.next', 'standalone', 'node_modules'), {
          recursive: true,
        });
        fs.mkdirSync(path.join(postbuildDir, 'public'), { recursive: true });
        fs.writeFileSync(path.join(postbuildDir, 'public', 'robots.txt'), 'User-agent: *\n');
        fs.writeFileSync(path.join(postbuildDir, 'public', 'mockServiceWorker.js'), '// msw\n');
        fs.writeFileSync(
          path.join(postbuildDir, '.next', 'standalone', 'server.js'),
          'console.log("standalone");\n'
        );

        // 2. Missing required asset (.next/static) fails non-zero
        const missingStaticResult = runPostbuild();
        expect(missingStaticResult.status).not.toBe(0);

        // Add .next/static so full postbuild succeeds and is idempotent on rerun
        fs.mkdirSync(path.join(postbuildDir, '.next', 'static', 'chunks'), { recursive: true });
        fs.writeFileSync(
          path.join(postbuildDir, '.next', 'static', 'chunks', 'main.js'),
          'console.log("chunk");\n'
        );

        const firstRun = runPostbuild();
        expect(firstRun.status).toBe(0);
        const secondRun = runPostbuild();
        expect(secondRun.status).toBe(0);

        expect(
          fs.existsSync(path.join(postbuildDir, '.next', 'standalone', '.next', 'static', 'chunks', 'main.js'))
        ).toBe(true);
        expect(
          fs.existsSync(path.join(postbuildDir, '.next', 'standalone', '.next', 'static', 'static'))
        ).toBe(false);
        expect(
          fs.existsSync(path.join(postbuildDir, '.next', 'standalone', 'public', 'public'))
        ).toBe(false);
        expect(
          fs.existsSync(path.join(postbuildDir, '.next', 'standalone', 'public', 'mockServiceWorker.js'))
        ).toBe(false);

        const patchedServer = fs.readFileSync(
          path.join(postbuildDir, '.next', 'standalone', 'server.js'),
          'utf8'
        );
        const markerCount = patchedServer.split('/* wedding_website:socket-ip-boundary */').length - 1;
        expect(markerCount).toBe(1);

        // 3. Missing .next/standalone/server.js fails non-zero
        fs.rmSync(path.join(postbuildDir, '.next', 'standalone', 'server.js'));
        const missingServerResult = runPostbuild();
        expect(missingServerResult.status).not.toBe(0);
        expect(missingServerResult.stderr).toContain('Standalone server entrypoint not found');

        // 4. Missing src/lib/socket-ip-boundary.js fails non-zero
        fs.writeFileSync(
          path.join(postbuildDir, '.next', 'standalone', 'server.js'),
          'console.log("standalone");\n'
        );
        fs.rmSync(path.join(postbuildDir, 'src', 'lib', 'socket-ip-boundary.js'));
        const missingHelperResult = runPostbuild();
        expect(missingHelperResult.status).not.toBe(0);
        expect(missingHelperResult.stderr).toContain('Socket IP boundary helper not found');
      } finally {
        fs.rmSync(postbuildDir, { recursive: true, force: true });
      }
    });
  });

  describe('CI path classifier drift checks', () => {
    function installClassifierFixture(workspaceDir: string): string {
      const scriptsDir = path.join(workspaceDir, 'scripts');
      fs.mkdirSync(scriptsDir, { recursive: true });
      const classifierDest = path.join(scriptsDir, 'classify-ci-changes.mjs');
      fs.copyFileSync(
        path.join(REPO_ROOT, 'scripts', 'classify-ci-changes.mjs'),
        classifierDest
      );
      fs.writeFileSync(
        path.join(scriptsDir, 'test-container.mjs'),
        [
          "import { runSmokeRouteProbes } from './smoke-runner.mjs';",
          'export const COMPOSE_ARGS = [',
          "  '--env-file', '.env.ci',",
          "  '-f', 'docker-compose.yml',",
          "  '-f', 'docker-compose.ci.yml',",
          '];',
          'void runSmokeRouteProbes;',
          '',
        ].join('\n')
      );
      const ciPath = path.join(workspaceDir, '.github', 'workflows', 'ci.yml');
      const existingCi = fs.readFileSync(ciPath, 'utf8');
      fs.writeFileSync(
        ciPath,
        [
          existingCi.trimEnd(),
          '  changes:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - name: Classify Changed Paths',
          '        id: filter',
          '        run: node scripts/classify-ci-changes.mjs',
          '  build:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - name: Set up Node.js',
          '        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
          '        with:',
          "          node-version-file: '.nvmrc'",
          '      - name: Cache BuildKit Next.js mount (amd64)',
          '        uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9',
          '        with:',
          '          path: /tmp/buildkit-mounts/next',
          "          key: buildkit-next-amd64-${{ hashFiles('package-lock.json') }}-${{ hashFiles('next.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'tsconfig.build.json', 'prisma/schema.prisma', 'src/**', 'public/**') }}",
          '      - run: bash scripts/persist-buildkit-mounts.sh',
          '      - run: node scripts/test-container.mjs --container-migration',
          '  container-arm64:',
          '    runs-on: ubuntu-24.04-arm',
          '    steps:',
          '      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce',
          '        with:',
          "          node-version-file: '.nvmrc'",
          '      - name: Cache BuildKit Next.js mount (arm64)',
          '        uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9',
          '        with:',
          '          path: /tmp/buildkit-mounts/next',
          "          key: buildkit-next-arm64-${{ hashFiles('package-lock.json') }}-${{ hashFiles('next.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'tsconfig.build.json', 'prisma/schema.prisma', 'src/**') }}",
          '      - run: bash scripts/persist-buildkit-mounts.sh',
          '',
        ].join('\n')
      );
      return classifierDest;
    }

    it('passes when scripts/classify-ci-changes.mjs covers all Dockerfile COPY sources, compose/env files, and CI helper scripts', () => {
      installClassifierFixture(tempDir);
      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });

    it('fails when a Dockerfile host COPY source is omitted from scripts/classify-ci-changes.mjs', () => {
      const classifierDest = installClassifierFixture(tempDir);
      const original = fs.readFileSync(classifierDest, 'utf8');
      fs.writeFileSync(
        classifierDest,
        original.replace("  'prisma.config.ts',\n", '')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: 'Dockerfile',
            imageRef: 'prisma.config.ts',
            reason: expect.stringContaining('not classified with docker_or_deps=true'),
          }),
        ])
      );
    });

    it.each([
      ['next.config.ts', "  'next.config.ts',\n"],
      ['postcss.config.mjs', "  'postcss.config.mjs',\n"],
      ['tsconfig.json', "  'tsconfig.json',\n"],
      ['tsconfig.build.json', "  'tsconfig.build.json',\n"],
      ['assets', "  'assets/',\n"],
    ])(
      'fails when Dockerfile build config or asset source "%s" is omitted from scripts/classify-ci-changes.mjs',
      (expectedRef, lineToRemove) => {
        const classifierDest = installClassifierFixture(tempDir);
        const original = fs.readFileSync(classifierDest, 'utf8');
        expect(original).toContain(lineToRemove);
        fs.writeFileSync(classifierDest, original.replace(lineToRemove, ''));

        const { violations } = checkDockerBuild(tempDir);
        expect(violations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              filePath: 'Dockerfile',
              imageRef: expectedRef,
              reason: expect.stringContaining('not classified with docker_or_deps=true'),
            }),
          ])
        );
      }
    );

    it('fails when a ci.yml with.node-version-file input is omitted from scripts/classify-ci-changes.mjs', () => {
      const classifierDest = installClassifierFixture(tempDir);
      const original = fs.readFileSync(classifierDest, 'utf8');
      expect(original).toContain("  '.nvmrc',\n");
      fs.writeFileSync(classifierDest, original.replace("  '.nvmrc',\n", ''));

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/workflows/ci.yml',
            imageRef: '.nvmrc',
            reason: expect.stringContaining('with.node-version-file'),
          }),
        ])
      );
    });

    it('fails when a non-wildcard ci.yml hashFiles(...) config input is omitted while ignoring src/** and public/** globs', () => {
      installClassifierFixture(tempDir);
      const ciPath = path.join(tempDir, '.github', 'workflows', 'ci.yml');
      const ciContent = fs.readFileSync(ciPath, 'utf8');
      fs.writeFileSync(
        ciPath,
        ciContent.replace(
          "hashFiles('next.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'tsconfig.build.json', 'prisma/schema.prisma', 'src/**')",
          "hashFiles('next.config.ts', 'postcss.config.mjs', 'tsconfig.json', 'tsconfig.build.json', 'prisma/schema.prisma', 'tailwind.config.ts', 'src/**', 'public/**')"
        )
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/workflows/ci.yml',
            imageRef: 'tailwind.config.ts',
            reason: expect.stringContaining('hashFiles'),
          }),
        ])
      );
      expect(
        violations.some((v) => v.imageRef === 'src/**' || v.imageRef === 'public/**')
      ).toBe(false);
    });

    it('fails when a compose or env file from scripts/test-container.mjs is omitted from scripts/classify-ci-changes.mjs', () => {
      const classifierDest = installClassifierFixture(tempDir);
      const original = fs.readFileSync(classifierDest, 'utf8');
      fs.writeFileSync(
        classifierDest,
        original
          .replace("  '.env.ci',\n", '')
          .replace("  'docker-compose.ci.yml',\n", '')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: 'scripts/test-container.mjs',
            imageRef: '.env.ci',
            reason: expect.stringContaining('not classified with docker_or_deps=true'),
          }),
          expect.objectContaining({
            imageRef: 'docker-compose.ci.yml',
            reason: expect.stringContaining('not classified with docker_or_deps=true'),
          }),
        ])
      );
    });

    it('fails when a container helper script referenced in ci.yml is omitted from scripts/classify-ci-changes.mjs', () => {
      const classifierDest = installClassifierFixture(tempDir);
      const original = fs.readFileSync(classifierDest, 'utf8');
      fs.writeFileSync(
        classifierDest,
        original.replace("  'scripts/persist-buildkit-mounts.sh',\n", '')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/workflows/ci.yml',
            imageRef: 'scripts/persist-buildkit-mounts.sh',
            reason: expect.stringContaining('not classified with docker_or_deps=true'),
          }),
        ])
      );
    });
  });

  describe('.devcontainer digest pin validation', () => {
    it('passes when .devcontainer/docker-compose.yml pins matching @sha256 digests', () => {
      const devcontainerDir = path.join(tempDir, '.devcontainer');
      fs.mkdirSync(devcontainerDir, { recursive: true });
      fs.writeFileSync(
        path.join(devcontainerDir, 'docker-compose.yml'),
        [
          'services:',
          '  app:',
          `    image: node:22-bookworm-slim@${NODE_DIGEST}`,
          '    command: sleep infinity',
          '  db:',
          `    image: postgres:15-alpine@${POSTGRES_DIGEST}`,
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(devcontainerDir, 'devcontainer.json'),
        JSON.stringify(
          {
            name: 'Wedding Website',
            dockerComposeFile: 'docker-compose.yml',
            service: 'app',
            workspaceFolder: '/workspaces/wedding_website',
          },
          null,
          2
        )
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });

    it('rejects unpinned or drifted images in .devcontainer/docker-compose.yml', () => {
      const devcontainerDir = path.join(tempDir, '.devcontainer');
      fs.mkdirSync(devcontainerDir, { recursive: true });
      fs.writeFileSync(
        path.join(devcontainerDir, 'docker-compose.yml'),
        [
          'services:',
          '  app:',
          '    image: node:22-bookworm-slim',
          '  db:',
          `    image: postgres:15-alpine@${ALT_DIGEST}`,
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(devcontainerDir, 'devcontainer.json'),
        JSON.stringify(
          {
            name: 'Wedding Website',
            dockerComposeFile: 'docker-compose.yml',
            service: 'app',
          },
          null,
          2
        )
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.devcontainer/docker-compose.yml',
            imageRef: 'node:22-bookworm-slim',
            reason: expect.stringContaining('missing an immutable "@sha256:<64-hex>" digest'),
          }),
          expect.objectContaining({
            filePath: '.devcontainer/docker-compose.yml',
            imageRef: `postgres:15-alpine@${ALT_DIGEST}`,
            reason: expect.stringContaining('does not match'),
          }),
        ])
      );
    });

    it('rejects an unpinned image in .devcontainer/devcontainer.json', () => {
      const devcontainerDir = path.join(tempDir, '.devcontainer');
      fs.mkdirSync(devcontainerDir, { recursive: true });
      fs.writeFileSync(
        path.join(devcontainerDir, 'devcontainer.json'),
        JSON.stringify(
          {
            name: 'Wedding Website',
            image: 'mcr.microsoft.com/devcontainers/javascript-node:22',
          },
          null,
          2
        )
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.devcontainer/devcontainer.json',
            imageRef: 'mcr.microsoft.com/devcontainers/javascript-node:22',
            reason: expect.stringContaining('missing an immutable "@sha256:<64-hex>" digest'),
          }),
        ])
      );
    });

    it('passes when .devcontainer/Dockerfile pins a matching @sha256 digest', () => {
      const devcontainerDir = path.join(tempDir, '.devcontainer');
      fs.mkdirSync(devcontainerDir, { recursive: true });
      fs.writeFileSync(
        path.join(devcontainerDir, 'Dockerfile'),
        [
          `FROM node:22-bookworm-slim@${NODE_DIGEST}`,
          'RUN apt-get update && apt-get install -y --no-install-recommends git openssl ca-certificates && rm -rf /var/lib/apt/lists/*',
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(devcontainerDir, 'docker-compose.yml'),
        [
          'services:',
          '  app:',
          '    build:',
          '      context: .',
          '      dockerfile: Dockerfile',
          '    command: sleep infinity',
          '  db:',
          `    image: postgres:15-alpine@${POSTGRES_DIGEST}`,
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(devcontainerDir, 'devcontainer.json'),
        JSON.stringify(
          {
            name: 'Wedding Website',
            dockerComposeFile: 'docker-compose.yml',
            service: 'app',
            workspaceFolder: '/workspaces/wedding_website',
          },
          null,
          2
        )
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });

    it('rejects an unpinned FROM image in .devcontainer/Dockerfile', () => {
      const devcontainerDir = path.join(tempDir, '.devcontainer');
      fs.mkdirSync(devcontainerDir, { recursive: true });
      fs.writeFileSync(
        path.join(devcontainerDir, 'Dockerfile'),
        ['FROM node:22-bookworm-slim', 'RUN echo ok', ''].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.devcontainer/Dockerfile',
            imageRef: 'node:22-bookworm-slim',
            reason: expect.stringContaining('missing an immutable "@sha256:<64-hex>" digest'),
          }),
        ])
      );
    });

    it('rejects a drifted FROM digest in .devcontainer/Dockerfile', () => {
      const devcontainerDir = path.join(tempDir, '.devcontainer');
      fs.mkdirSync(devcontainerDir, { recursive: true });
      fs.writeFileSync(
        path.join(devcontainerDir, 'Dockerfile'),
        [`FROM node:22-bookworm-slim@${ALT_DIGEST}`, 'RUN echo ok', ''].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.devcontainer/Dockerfile',
            imageRef: `node:22-bookworm-slim@${ALT_DIGEST}`,
            reason: expect.stringContaining('does not match'),
          }),
        ])
      );
    });

    it('passes when port 3000 uses openBrowser and post-create.sh configures TRUST_PROXY', () => {
      const devcontainerDir = path.join(tempDir, '.devcontainer');
      fs.mkdirSync(devcontainerDir, { recursive: true });
      fs.writeFileSync(
        path.join(devcontainerDir, 'docker-compose.yml'),
        [
          'services:',
          '  app:',
          `    image: node:22-bookworm-slim@${NODE_DIGEST}`,
          '    command: sleep infinity',
          '  db:',
          `    image: postgres:15-alpine@${POSTGRES_DIGEST}`,
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(devcontainerDir, 'devcontainer.json'),
        JSON.stringify(
          {
            name: 'Wedding Website',
            dockerComposeFile: 'docker-compose.yml',
            service: 'app',
            workspaceFolder: '/workspaces/wedding_website',
            portsAttributes: {
              '3000': {
                label: 'Next.js Dev Server',
                onAutoForward: 'openBrowser',
              },
            },
            postCreateCommand: 'bash .devcontainer/post-create.sh',
          },
          null,
          2
        )
      );
      fs.writeFileSync(
        path.join(devcontainerDir, 'post-create.sh'),
        [
          '#!/usr/bin/env bash',
          'node -e \'content = setEnvVar(content, "TRUST_PROXY", "1");\'',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });

    it('rejects openPreview on port 3000 in .devcontainer/devcontainer.json', () => {
      const devcontainerDir = path.join(tempDir, '.devcontainer');
      fs.mkdirSync(devcontainerDir, { recursive: true });
      fs.writeFileSync(
        path.join(devcontainerDir, 'devcontainer.json'),
        JSON.stringify(
          {
            name: 'Wedding Website',
            portsAttributes: {
              '3000': {
                label: 'Next.js Dev Server',
                onAutoForward: 'openPreview',
              },
            },
          },
          null,
          2
        )
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.devcontainer/devcontainer.json',
            imageRef: 'portsAttributes.3000.onAutoForward',
            reason: expect.stringContaining('openPreview'),
          }),
        ])
      );
    });

    it('rejects .devcontainer/post-create.sh when TRUST_PROXY is not configured', () => {
      const devcontainerDir = path.join(tempDir, '.devcontainer');
      fs.mkdirSync(devcontainerDir, { recursive: true });
      fs.writeFileSync(
        path.join(devcontainerDir, 'devcontainer.json'),
        JSON.stringify(
          {
            name: 'Wedding Website',
            portsAttributes: {
              '3000': {
                label: 'Next.js Dev Server',
                onAutoForward: 'openBrowser',
              },
            },
            postCreateCommand: 'bash .devcontainer/post-create.sh',
          },
          null,
          2
        )
      );
      fs.writeFileSync(
        path.join(devcontainerDir, 'post-create.sh'),
        [
          '#!/usr/bin/env bash',
          '# TRUST_PROXY comment alone does not configure it',
          'echo "done"',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.devcontainer/post-create.sh',
            imageRef: 'TRUST_PROXY',
            reason: expect.stringContaining('TRUST_PROXY'),
          }),
        ])
      );
    });
  });

  describe('docker/setup-buildx-action workflow checks', () => {
    const BUILDKIT_DIGEST =
      'sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c';
    const BUILDX_ACTION_REF =
      'docker/setup-buildx-action@f87e5991a6d7451dcb8d9637bfbc97413f497069';

    it('passes for a valid pinned Buildx step with configure-docker-mirror and buildkitd-config-inline', () => {
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'buildx-valid.yml'),
        [
          'name: Buildx Valid',
          'on:',
          '  push:',
          'jobs:',
          '  build:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: ./.github/actions/configure-docker-mirror',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          `            image=mirror.gcr.io/moby/buildkit:buildx-stable-1@${BUILDKIT_DIGEST}`,
          '          buildkitd-config-inline: |',
          '            [registry."docker.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });

    it('passes without configure-docker-mirror when the job declares a services: block', () => {
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'buildx-services.yml'),
        [
          'name: Buildx With Services',
          'on:',
          '  push:',
          'jobs:',
          '  build:',
          '    runs-on: ubuntu-latest',
          '    services:',
          '      db:',
          `        image: postgres:15-alpine@${POSTGRES_DIGEST}`,
          '    steps:',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          `            image=mirror.gcr.io/moby/buildkit:buildx-stable-1@${BUILDKIT_DIGEST}`,
          '          buildkitd-config-inline: |',
          '            [registry."docker.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });

    it('rejects docker/setup-buildx-action when driver-opts is missing', () => {
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'buildx-no-driver-opts.yml'),
        [
          'name: Buildx Missing Driver Opts',
          'on:',
          '  push:',
          'jobs:',
          '  build:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: ./.github/actions/configure-docker-mirror',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          buildkitd-config-inline: |',
          '            [registry."docker.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/workflows/buildx-no-driver-opts.yml',
            imageRef: 'driver-opts',
            reason: expect.stringContaining('driver-opts'),
          }),
        ])
      );
    });

    it('rejects unpinned BuildKit tags and non-mirror.gcr.io BuildKit images in driver-opts', () => {
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'buildx-unpinned.yml'),
        [
          'name: Buildx Unpinned',
          'on:',
          '  push:',
          'jobs:',
          '  build-unpinned:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: ./.github/actions/configure-docker-mirror',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          '            image=mirror.gcr.io/moby/buildkit:buildx-stable-1',
          '          buildkitd-config-inline: |',
          '            [registry."docker.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '  build-dockerhub:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: ./.github/actions/configure-docker-mirror',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          `            image=moby/buildkit:buildx-stable-1@${BUILDKIT_DIGEST}`,
          '          buildkitd-config-inline: |',
          '            [registry."docker.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/workflows/buildx-unpinned.yml',
            imageRef: 'mirror.gcr.io/moby/buildkit:buildx-stable-1',
            reason: expect.stringContaining('missing an immutable "@sha256:<64-hex>" digest'),
          }),
          expect.objectContaining({
            filePath: '.github/workflows/buildx-unpinned.yml',
            imageRef: `moby/buildkit:buildx-stable-1@${BUILDKIT_DIGEST}`,
            reason: expect.stringContaining('mirror.gcr.io/'),
          }),
        ])
      );
    });

    it('rejects docker/setup-buildx-action when buildkitd-config-inline is missing or lacks docker.io mirror.gcr.io', () => {
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'buildx-no-mirror-config.yml'),
        [
          'name: Buildx Missing Mirror Config',
          'on:',
          '  push:',
          'jobs:',
          '  build-missing:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: ./.github/actions/configure-docker-mirror',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          `            image=mirror.gcr.io/moby/buildkit:buildx-stable-1@${BUILDKIT_DIGEST}`,
          '  build-wrong-registry:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: ./.github/actions/configure-docker-mirror',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          `            image=mirror.gcr.io/moby/buildkit:buildx-stable-1@${BUILDKIT_DIGEST}`,
          '          buildkitd-config-inline: |',
          '            [registry."ghcr.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      const configViolations = violations.filter(
        (v) =>
          v.filePath === '.github/workflows/buildx-no-mirror-config.yml' &&
          v.imageRef === 'buildkitd-config-inline'
      );
      expect(configViolations).toHaveLength(2);
      expect(configViolations[0]?.reason).toContain('mirror.gcr.io');
      expect(configViolations[1]?.reason).toContain('mirror.gcr.io');
    });

    it('rejects cross-workflow BuildKit digest drift', () => {
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'buildx-a.yml'),
        [
          'name: Buildx A',
          'on:',
          '  push:',
          'jobs:',
          '  build:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: ./.github/actions/configure-docker-mirror',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          `            image=mirror.gcr.io/moby/buildkit:buildx-stable-1@${BUILDKIT_DIGEST}`,
          '          buildkitd-config-inline: |',
          '            [registry."docker.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'buildx-b.yml'),
        [
          'name: Buildx B',
          'on:',
          '  push:',
          'jobs:',
          '  build:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - uses: ./.github/actions/configure-docker-mirror',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          `            image=mirror.gcr.io/moby/buildkit:buildx-stable-1@${ALT_DIGEST}`,
          '          buildkitd-config-inline: |',
          '            [registry."docker.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/workflows/buildx-b.yml',
            imageRef: `mirror.gcr.io/moby/buildkit:buildx-stable-1@${ALT_DIGEST}`,
            reason: expect.stringContaining('does not match'),
          }),
        ])
      );
    });

    it('rejects docker/setup-buildx-action when configure-docker-mirror is missing or runs after Buildx', () => {
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'buildx-no-daemon-mirror.yml'),
        [
          'name: Buildx Missing Daemon Mirror',
          'on:',
          '  push:',
          'jobs:',
          '  build-missing:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          `            image=mirror.gcr.io/moby/buildkit:buildx-stable-1@${BUILDKIT_DIGEST}`,
          '          buildkitd-config-inline: |',
          '            [registry."docker.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '  build-out-of-order:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - name: Set up Docker Buildx',
          `        uses: ${BUILDX_ACTION_REF}`,
          '        with:',
          '          driver-opts: |',
          `            image=mirror.gcr.io/moby/buildkit:buildx-stable-1@${BUILDKIT_DIGEST}`,
          '          buildkitd-config-inline: |',
          '            [registry."docker.io"]',
          '              mirrors = ["mirror.gcr.io"]',
          '      - uses: ./.github/actions/configure-docker-mirror',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      const mirrorViolations = violations.filter(
        (v) =>
          v.filePath === '.github/workflows/buildx-no-daemon-mirror.yml' &&
          v.imageRef === 'docker/setup-buildx-action'
      );
      expect(mirrorViolations).toHaveLength(2);
      expect(mirrorViolations[0]?.reason).toContain('./.github/actions/configure-docker-mirror');
      expect(mirrorViolations[1]?.reason).toContain('./.github/actions/configure-docker-mirror');
    });
  });

  describe('local GitHub Actions (.github/actions/**/action.{yml,yaml})', () => {
    const SETUP_NODE_REF =
      'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce';

    it('accepts clean composite actions in action.yml and nested action.yaml manifests', () => {
      const setupDir = path.join(tempDir, '.github', 'actions', 'setup-node-deps');
      const nestedDir = path.join(tempDir, '.github', 'actions', 'nested', 'tools');
      fs.mkdirSync(setupDir, { recursive: true });
      fs.mkdirSync(nestedDir, { recursive: true });

      fs.writeFileSync(
        path.join(setupDir, 'action.yml'),
        [
          'name: Setup Node',
          'description: Clean composite action',
          'runs:',
          '  using: composite',
          '  steps:',
          `    - uses: ${SETUP_NODE_REF}`,
          '      with:',
          "        node-version-file: '.nvmrc'",
          '',
        ].join('\n')
      );

      fs.writeFileSync(
        path.join(nestedDir, 'action.yaml'),
        [
          'name: Nested Pinned Tools',
          'description: Clean nested composite action with pinned images',
          'runs:',
          '  using: composite',
          '  steps:',
          `    - uses: docker://postgres:15-alpine@${POSTGRES_DIGEST}`,
          '    - uses: aquasecurity/trivy-action@0000000000000000000000000000000000000001',
          '      with:',
          `        image: node:22-bookworm-slim@${NODE_DIGEST}`,
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });

    it('rejects drifted or misconfigured actions/setup-node steps inside composite actions', () => {
      const actionDir = path.join(tempDir, '.github', 'actions', 'drifted-node');
      fs.mkdirSync(actionDir, { recursive: true });

      fs.writeFileSync(
        path.join(actionDir, 'action.yml'),
        [
          'name: Drifted Node Action',
          'description: Misconfigured setup-node steps',
          'runs:',
          '  using: composite',
          '  steps:',
          `    - uses: ${SETUP_NODE_REF}`,
          '      with:',
          "        node-version: '20'",
          `    - uses: ${SETUP_NODE_REF}`,
          '      with:',
          "        node-version-file: '.node-version'",
          `    - uses: ${SETUP_NODE_REF}`,
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/actions/drifted-node/action.yml',
            lineNumber: 8,
            imageRef: 'node-version',
            reason: expect.stringContaining('does not match expected Node.js major "22" from .nvmrc'),
          }),
          expect.objectContaining({
            filePath: '.github/actions/drifted-node/action.yml',
            lineNumber: 11,
            imageRef: 'node-version-file',
            reason: expect.stringContaining('must reference ".nvmrc"'),
          }),
          expect.objectContaining({
            filePath: '.github/actions/drifted-node/action.yml',
            lineNumber: 12,
            imageRef: 'actions/setup-node',
            reason: expect.stringContaining('must declare node-version-file: ".nvmrc"'),
          }),
        ])
      );
    });

    it('rejects unpinned docker:// and with.image steps inside composite actions', () => {
      const actionDir = path.join(tempDir, '.github', 'actions', 'unpinned-images');
      fs.mkdirSync(actionDir, { recursive: true });

      fs.writeFileSync(
        path.join(actionDir, 'action.yml'),
        [
          'name: Unpinned Images Action',
          'description: Composite action with unpinned images',
          'runs:',
          '  using: composite',
          '  steps:',
          '    - uses: docker://busybox:1.36',
          '    - uses: example/scanner@0000000000000000000000000000000000000001',
          '      with:',
          '        image: alpine:3.20',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/actions/unpinned-images/action.yml',
            lineNumber: 6,
            imageRef: 'busybox:1.36',
            reason: expect.stringContaining('missing an immutable "@sha256:<64-hex>" digest'),
          }),
          expect.objectContaining({
            filePath: '.github/actions/unpinned-images/action.yml',
            lineNumber: 9,
            imageRef: 'alpine:3.20',
            reason: expect.stringContaining('missing an immutable "@sha256:<64-hex>" digest'),
          }),
        ])
      );
    });

    it('detects cross-file digest mismatches between composite actions and root container files', () => {
      const actionDir = path.join(tempDir, '.github', 'actions', 'digest-mismatch');
      fs.mkdirSync(actionDir, { recursive: true });

      fs.writeFileSync(
        path.join(actionDir, 'action.yml'),
        [
          'name: Digest Mismatch Action',
          'description: Uses a different digest for postgres:15-alpine than docker-compose.yml',
          'runs:',
          '  using: composite',
          '  steps:',
          `    - uses: docker://postgres:15-alpine@${ALT_DIGEST}`,
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/actions/digest-mismatch/action.yml',
            lineNumber: 6,
            imageRef: `postgres:15-alpine@${ALT_DIGEST}`,
            reason: expect.stringContaining(`does not match "${POSTGRES_DIGEST}"`),
          }),
        ])
      );
    });

    it('validates Docker actions with docker:// images while skipping local Dockerfiles', () => {
      const unpinnedDockerDir = path.join(tempDir, '.github', 'actions', 'docker-unpinned');
      const mismatchedDockerDir = path.join(tempDir, '.github', 'actions', 'docker-mismatch');
      const localDockerfileDir = path.join(tempDir, '.github', 'actions', 'docker-local');
      fs.mkdirSync(unpinnedDockerDir, { recursive: true });
      fs.mkdirSync(mismatchedDockerDir, { recursive: true });
      fs.mkdirSync(localDockerfileDir, { recursive: true });

      fs.writeFileSync(
        path.join(unpinnedDockerDir, 'action.yml'),
        [
          'name: Unpinned Docker Action',
          'description: Uses unpinned docker:// image',
          'runs:',
          '  using: docker',
          '  image: docker://alpine:3.20',
          '',
        ].join('\n')
      );

      fs.writeFileSync(
        path.join(mismatchedDockerDir, 'action.yaml'),
        [
          'name: Mismatched Docker Action',
          'description: Uses mismatched postgres digest',
          'runs:',
          '  using: docker',
          `  image: docker://postgres:15-alpine@${ALT_DIGEST}`,
          '',
        ].join('\n')
      );

      fs.writeFileSync(
        path.join(localDockerfileDir, 'action.yml'),
        [
          'name: Local Dockerfile Action',
          'description: Builds from a local Dockerfile',
          'runs:',
          '  using: docker',
          '  image: Dockerfile',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            filePath: '.github/actions/docker-unpinned/action.yml',
            lineNumber: 5,
            imageRef: 'alpine:3.20',
            reason: expect.stringContaining('missing an immutable "@sha256:<64-hex>" digest'),
          }),
          expect.objectContaining({
            filePath: '.github/actions/docker-mismatch/action.yaml',
            lineNumber: 5,
            imageRef: `postgres:15-alpine@${ALT_DIGEST}`,
            reason: expect.stringContaining(`does not match "${POSTGRES_DIGEST}"`),
          }),
        ])
      );
      expect(
        violations.some((v) => v.filePath === '.github/actions/docker-local/action.yml')
      ).toBe(false);
    });

    it('ignores JavaScript actions (runs.using != composite/docker)', () => {
      const jsActionDir = path.join(tempDir, '.github', 'actions', 'js-helper');
      fs.mkdirSync(jsActionDir, { recursive: true });

      fs.writeFileSync(
        path.join(jsActionDir, 'action.yml'),
        [
          'name: JavaScript Action',
          'description: Node runtime action',
          'runs:',
          '  using: node20',
          '  main: dist/index.js',
          '  image: docker://alpine:3.20',
          '  steps:',
          '    - uses: docker://busybox:1.36',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });

    it('preserves ${{ ... }} expression bypasses in composite and Docker actions', () => {
      const compositeDir = path.join(tempDir, '.github', 'actions', 'dynamic-composite');
      const dockerDir = path.join(tempDir, '.github', 'actions', 'dynamic-docker');
      fs.mkdirSync(compositeDir, { recursive: true });
      fs.mkdirSync(dockerDir, { recursive: true });

      fs.writeFileSync(
        path.join(compositeDir, 'action.yml'),
        [
          'name: Dynamic Composite Action',
          'description: Uses workflow expressions for dynamic inputs',
          'runs:',
          '  using: composite',
          '  steps:',
          `    - uses: ${SETUP_NODE_REF}`,
          '      with:',
          '        node-version: ${{ inputs.node-version }}',
          '    - uses: docker://${{ inputs.container-image }}',
          '    - uses: example/scanner@0000000000000000000000000000000000000001',
          '      with:',
          '        image: ${{ inputs.target-image }}',
          '',
        ].join('\n')
      );

      fs.writeFileSync(
        path.join(dockerDir, 'action.yml'),
        [
          'name: Dynamic Docker Action',
          'description: Uses expression in runs.image',
          'runs:',
          '  using: docker',
          '  image: docker://${{ inputs.image }}',
          '',
        ].join('\n')
      );

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });

    it('skips symlinked action manifests and circular symlinked directories under .github/actions', () => {
      const actionsRoot = path.join(tempDir, '.github', 'actions');
      const symlinkFileDir = path.join(actionsRoot, 'symlink-file-action');
      const outsideDir = path.join(tempDir, 'outside-action');
      fs.mkdirSync(symlinkFileDir, { recursive: true });
      fs.mkdirSync(outsideDir, { recursive: true });

      const invalidActionPath = path.join(outsideDir, 'action.yml');
      fs.writeFileSync(
        invalidActionPath,
        [
          'name: Invalid External Action',
          'description: Should never be read via symlink',
          'runs:',
          '  using: composite',
          '  steps:',
          '    - uses: docker://alpine:3.20',
          '',
        ].join('\n')
      );

      fs.symlinkSync(invalidActionPath, path.join(symlinkFileDir, 'action.yml'));
      fs.symlinkSync(outsideDir, path.join(actionsRoot, 'symlink-dir-action'));
      fs.symlinkSync(actionsRoot, path.join(actionsRoot, 'recursive-loop'));

      const { violations } = checkDockerBuild(tempDir);
      expect(violations).toEqual([]);
    });
  });
});
