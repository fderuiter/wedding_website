/**
 * @jest-environment node
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyChangedPaths,
  formatGitHubOutputs,
  isDocsOnlyPath,
  isDockerOrDepsPath,
  isPagesVerifyPath,
  normalizeRepoPath,
  resolveCiClassification,
} from './classify-ci-changes.mjs';

const REPO_ROOT = process.cwd();
const CLASSIFIER_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'classify-ci-changes.mjs');

const ALL_25_CONTAINER_INPUTS = [
  // 6 originally covered container inputs
  'Dockerfile',
  'docker/prisma-cli/package.json',
  'package.json',
  'package-lock.json',
  '.npmrc',
  'prisma/schema.prisma',
  // 13 previously omitted container inputs
  'docker-entrypoint.sh',
  '.dockerignore',
  '.env.ci',
  'docker-compose.yml',
  'docker-compose.ci.yml',
  'docker-compose.rollout.yml',
  'prisma.config.ts',
  'scripts/generate-password-hash.mjs',
  'scripts/test-container.mjs',
  'scripts/smoke-runner.mjs',
  'scripts/persist-buildkit-mounts.sh',
  'src/lib/patch-standalone-server.js',
  'src/lib/postgres-url.js',
  // 6 build config & runtime/asset container inputs
  'next.config.ts',
  'postcss.config.mjs',
  'tsconfig.json',
  'tsconfig.build.json',
  '.nvmrc',
  'assets/favicon.png',
] as const;

const ADDITIONAL_DOCKER_TRIGGERS = [
  'scripts/classify-ci-changes.mjs',
  '.github/workflows/ci.yml',
  '.github/actions/setup-node-deps/action.yml',
  'docker/prisma-cli/engine-digests.json',
  'prisma/migrations/20260101000000_init/migration.sql',
  'assets/fonts/inter.woff2',
  'assets/icons/nested/badge.svg',
] as const;

const DOCS_ONLY_PATHS = [
  'README.md',
  'docs/runtime-contract.md',
  '.markdownlint-cli2.jsonc',
  'LICENSE',
  'CHANGELOG.md',
] as const;

const PAGES_VERIFY_DOCS_PATHS = [
  'docs-portal/.vitepress/config.mts',
  'docs-portal/index.md',
  'docs/assets/social-preview.png',
  'docs/assets/architecture.svg',
] as const;

const APP_AND_TEST_ONLY_PATHS = [
  'src/components/Button.tsx',
  'src/__tests__/smoke.test.ts',
  'e2e/home.spec.ts',
  'public/robots.txt',
] as const;

describe('classify-ci-changes', () => {
  it('normalizes repository paths consistently', () => {
    expect(normalizeRepoPath('./docker-entrypoint.sh')).toBe('docker-entrypoint.sh');
    expect(normalizeRepoPath('scripts\\test-container.mjs')).toBe('scripts/test-container.mjs');
    expect(normalizeRepoPath('  /src/lib/postgres-url.js  ')).toBe('src/lib/postgres-url.js');
    expect(normalizeRepoPath('')).toBe('');
  });

  it('classifies all 25 verified container inputs and workflow/classifier triggers with docker_or_deps=true, app_or_tests=true, and pages_verify=true', () => {
    for (const filePath of [...ALL_25_CONTAINER_INPUTS, ...ADDITIONAL_DOCKER_TRIGGERS]) {
      expect(isDockerOrDepsPath(filePath)).toBe(true);
      expect(classifyChangedPaths([filePath])).toEqual({
        docs_only: false,
        app_or_tests: true,
        docker_or_deps: true,
        pages_verify: true,
      });
    }
  });

  it('classifies pure docs-only changes with pages_verify=false unless ci:container label is set', () => {
    for (const docPath of DOCS_ONLY_PATHS) {
      expect(isDocsOnlyPath(docPath)).toBe(true);
      expect(isPagesVerifyPath(docPath)).toBe(false);
      expect(isDockerOrDepsPath(docPath)).toBe(false);
      expect(classifyChangedPaths([docPath])).toEqual({
        docs_only: true,
        app_or_tests: false,
        docker_or_deps: false,
        pages_verify: false,
      });
      expect(classifyChangedPaths([docPath], { hasContainerLabel: true })).toEqual({
        docs_only: false,
        app_or_tests: true,
        docker_or_deps: true,
        pages_verify: true,
      });
    }
    expect(isPagesVerifyPath('')).toBe(false);
    expect(isPagesVerifyPath('docs/assets-guide.md')).toBe(false);
    expect(isPagesVerifyPath('docs-portal-notes.md')).toBe(false);
  });

  it('classifies docs-portal and docs/assets changes with docs_only=true, app_or_tests=false, and pages_verify=true', () => {
    for (const pagesPath of PAGES_VERIFY_DOCS_PATHS) {
      expect(isDocsOnlyPath(pagesPath)).toBe(true);
      expect(isPagesVerifyPath(pagesPath)).toBe(true);
      expect(isDockerOrDepsPath(pagesPath)).toBe(false);
      expect(classifyChangedPaths([pagesPath])).toEqual({
        docs_only: true,
        app_or_tests: false,
        docker_or_deps: false,
        pages_verify: true,
      });
      expect(classifyChangedPaths(['README.md', pagesPath])).toEqual({
        docs_only: true,
        app_or_tests: false,
        docker_or_deps: false,
        pages_verify: true,
      });
      expect(classifyChangedPaths([pagesPath], { hasContainerLabel: true })).toEqual({
        docs_only: false,
        app_or_tests: true,
        docker_or_deps: true,
        pages_verify: true,
      });
    }
  });

  it('keeps unrelated app and unit test changes fast by skipping container jobs while enabling pages_verify unless ci:container label is set', () => {
    for (const appPath of APP_AND_TEST_ONLY_PATHS) {
      expect(isDocsOnlyPath(appPath)).toBe(false);
      expect(isPagesVerifyPath(appPath)).toBe(false);
      expect(isDockerOrDepsPath(appPath)).toBe(false);
      expect(classifyChangedPaths([appPath])).toEqual({
        docs_only: false,
        app_or_tests: true,
        docker_or_deps: false,
        pages_verify: true,
      });
      expect(classifyChangedPaths([appPath], { hasContainerLabel: true })).toEqual({
        docs_only: false,
        app_or_tests: true,
        docker_or_deps: true,
        pages_verify: true,
      });
    }
  });

  it('fails closed to full CI matrix for non-PR events, missing merge base, and empty diffs', () => {
    for (const eventName of ['push', 'merge_group', 'workflow_dispatch', '']) {
      expect(
        resolveCiClassification({
          eventName,
          changedFiles: ['README.md'],
          mergeBaseAvailable: true,
        })
      ).toMatchObject({
        docs_only: false,
        app_or_tests: true,
        docker_or_deps: true,
        pages_verify: true,
      });
    }

    expect(
      resolveCiClassification({
        eventName: 'pull_request',
        mergeBaseAvailable: false,
        changedFiles: ['README.md'],
      })
    ).toMatchObject({
      docs_only: false,
      app_or_tests: true,
      docker_or_deps: true,
      pages_verify: true,
    });

    expect(
      resolveCiClassification({
        eventName: 'pull_request',
        mergeBaseAvailable: true,
        changedFiles: [],
      })
    ).toMatchObject({
      docs_only: false,
      app_or_tests: true,
      docker_or_deps: true,
      pages_verify: true,
    });
  });

  it('formats strict true/false GitHub Actions outputs', () => {
    expect(
      formatGitHubOutputs({
        docs_only: false,
        app_or_tests: true,
        docker_or_deps: true,
        pages_verify: true,
      })
    ).toBe('docs_only=false\napp_or_tests=true\ndocker_or_deps=true\npages_verify=true\n');
    expect(
      formatGitHubOutputs({
        docs_only: true,
        app_or_tests: false,
        docker_or_deps: false,
        pages_verify: false,
      })
    ).toBe('docs_only=true\napp_or_tests=false\ndocker_or_deps=false\npages_verify=false\n');
  });

  it('supports CLI --files, --json, and --classify-each-json modes without npm dependencies', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classify-ci-changes-cli-'));
    const ambientGithubOutput = path.join(tempDir, 'ambient-github-output.txt');
    fs.writeFileSync(ambientGithubOutput, '');
    const ciLikeEnv = {
      ...process.env,
      GITHUB_OUTPUT: ambientGithubOutput,
      EVENT_NAME: 'push',
      HAS_CONTAINER_LABEL: 'true',
    };
    try {
      const cliSingle = spawnSync(
        process.execPath,
        [CLASSIFIER_SCRIPT_PATH, '--files', 'docker-entrypoint.sh'],
        { encoding: 'utf8', env: ciLikeEnv }
      );
      expect(cliSingle.status).toBe(0);
      expect(cliSingle.stdout).toBe(
        'docs_only=false\napp_or_tests=true\ndocker_or_deps=true\npages_verify=true\n'
      );

      const cliDocs = spawnSync(
        process.execPath,
        [CLASSIFIER_SCRIPT_PATH, '--files', 'README.md'],
        { encoding: 'utf8', env: ciLikeEnv }
      );
      expect(cliDocs.status).toBe(0);
      expect(cliDocs.stdout).toBe(
        'docs_only=true\napp_or_tests=false\ndocker_or_deps=false\npages_verify=false\n'
      );
      expect(fs.readFileSync(ambientGithubOutput, 'utf8')).toBe('');

      const cliPortalJson = spawnSync(
        process.execPath,
        [CLASSIFIER_SCRIPT_PATH, '--json', '--files', 'docs-portal/.vitepress/config.mts'],
        { encoding: 'utf8', env: ciLikeEnv }
      );
      expect(cliPortalJson.status).toBe(0);
      expect(JSON.parse(cliPortalJson.stdout)).toEqual({
        docs_only: true,
        app_or_tests: false,
        docker_or_deps: false,
        pages_verify: true,
      });

      const cliBatch = spawnSync(
        process.execPath,
        [CLASSIFIER_SCRIPT_PATH, '--classify-each-json'],
        {
          input: JSON.stringify([
            ...ALL_25_CONTAINER_INPUTS,
            'assets/fonts/inter.woff2',
            'README.md',
            'docs-portal/.vitepress/config.mts',
            'docs/assets/social-preview.png',
          ]),
          encoding: 'utf8',
          env: ciLikeEnv,
        }
      );
      expect(cliBatch.status).toBe(0);
      const parsed = JSON.parse(cliBatch.stdout) as Record<
        string,
        {
          docs_only: boolean;
          app_or_tests: boolean;
          docker_or_deps: boolean;
          pages_verify: boolean;
        }
      >;
      for (const containerInput of [...ALL_25_CONTAINER_INPUTS, 'assets/fonts/inter.woff2']) {
        expect(parsed[containerInput]).toEqual({
          docs_only: false,
          app_or_tests: true,
          docker_or_deps: true,
          pages_verify: true,
        });
      }
      expect(parsed['README.md']).toEqual({
        docs_only: true,
        app_or_tests: false,
        docker_or_deps: false,
        pages_verify: false,
      });
      expect(parsed['docs-portal/.vitepress/config.mts']).toEqual({
        docs_only: true,
        app_or_tests: false,
        docker_or_deps: false,
        pages_verify: true,
      });
      expect(parsed['docs/assets/social-preview.png']).toEqual({
        docs_only: true,
        app_or_tests: false,
        docker_or_deps: false,
        pages_verify: true,
      });
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('reads PR git diff and writes GITHUB_OUTPUT with fail-closed fallback on shallow single-commit repos', () => {
    const tempRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'classify-ci-changes-git-'));
    const outputFile = path.join(tempRepo, 'github_output.txt');
    try {
      const git = (args: string[]) => {
        const res = spawnSync('git', args, { cwd: tempRepo, encoding: 'utf8' });
        if (res.status !== 0) {
          throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
        }
      };

      git(['init']);
      git(['config', 'user.email', 'ci@example.com']);
      git(['config', 'user.name', 'CI Test']);
      fs.writeFileSync(path.join(tempRepo, 'README.md'), '# Initial\n');
      git(['add', 'README.md']);
      git(['commit', '-m', 'Initial commit']);

      // Single commit (no HEAD^1) -> fails closed to full matrix
      fs.writeFileSync(outputFile, '');
      const missingParentRes = spawnSync(process.execPath, [CLASSIFIER_SCRIPT_PATH], {
        cwd: tempRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          EVENT_NAME: 'pull_request',
          HAS_CONTAINER_LABEL: 'false',
          GITHUB_OUTPUT: outputFile,
        },
      });
      expect(missingParentRes.status).toBe(0);
      expect(fs.readFileSync(outputFile, 'utf8')).toBe(
        'docs_only=false\napp_or_tests=true\ndocker_or_deps=true\npages_verify=true\n'
      );

      // Second commit modifying only README.md -> docs_only=true, pages_verify=false
      fs.writeFileSync(path.join(tempRepo, 'README.md'), '# Updated\n');
      git(['add', 'README.md']);
      git(['commit', '-m', 'Update docs']);

      fs.writeFileSync(outputFile, '');
      const docsRes = spawnSync(process.execPath, [CLASSIFIER_SCRIPT_PATH], {
        cwd: tempRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          EVENT_NAME: 'pull_request',
          HAS_CONTAINER_LABEL: 'false',
          GITHUB_OUTPUT: outputFile,
        },
      });
      expect(docsRes.status).toBe(0);
      expect(fs.readFileSync(outputFile, 'utf8')).toBe(
        'docs_only=true\napp_or_tests=false\ndocker_or_deps=false\npages_verify=false\n'
      );

      // Third commit modifying docs-portal/ -> docs_only=true, pages_verify=true
      fs.mkdirSync(path.join(tempRepo, 'docs-portal'), { recursive: true });
      fs.writeFileSync(path.join(tempRepo, 'docs-portal', 'index.md'), '# Portal\n');
      git(['add', 'docs-portal/index.md']);
      git(['commit', '-m', 'Update docs portal']);

      fs.writeFileSync(outputFile, '');
      const portalRes = spawnSync(process.execPath, [CLASSIFIER_SCRIPT_PATH], {
        cwd: tempRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          EVENT_NAME: 'pull_request',
          HAS_CONTAINER_LABEL: 'false',
          GITHUB_OUTPUT: outputFile,
        },
      });
      expect(portalRes.status).toBe(0);
      expect(fs.readFileSync(outputFile, 'utf8')).toBe(
        'docs_only=true\napp_or_tests=false\ndocker_or_deps=false\npages_verify=true\n'
      );

      // Fourth commit modifying docs/assets/ -> docs_only=true, pages_verify=true
      fs.mkdirSync(path.join(tempRepo, 'docs', 'assets'), { recursive: true });
      fs.writeFileSync(path.join(tempRepo, 'docs', 'assets', 'social-preview.png'), 'png');
      git(['add', 'docs/assets/social-preview.png']);
      git(['commit', '-m', 'Update showcase asset']);

      fs.writeFileSync(outputFile, '');
      const assetRes = spawnSync(process.execPath, [CLASSIFIER_SCRIPT_PATH], {
        cwd: tempRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          EVENT_NAME: 'pull_request',
          HAS_CONTAINER_LABEL: 'false',
          GITHUB_OUTPUT: outputFile,
        },
      });
      expect(assetRes.status).toBe(0);
      expect(fs.readFileSync(outputFile, 'utf8')).toBe(
        'docs_only=true\napp_or_tests=false\ndocker_or_deps=false\npages_verify=true\n'
      );

      // Fifth commit modifying docker-entrypoint.sh -> docker_or_deps=true, pages_verify=true
      fs.writeFileSync(path.join(tempRepo, 'docker-entrypoint.sh'), '#!/bin/sh\nexec "$@"\n');
      git(['add', 'docker-entrypoint.sh']);
      git(['commit', '-m', 'Update entrypoint']);

      fs.writeFileSync(outputFile, '');
      const containerRes = spawnSync(process.execPath, [CLASSIFIER_SCRIPT_PATH], {
        cwd: tempRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          EVENT_NAME: 'pull_request',
          HAS_CONTAINER_LABEL: 'false',
          GITHUB_OUTPUT: outputFile,
        },
      });
      expect(containerRes.status).toBe(0);
      expect(fs.readFileSync(outputFile, 'utf8')).toBe(
        'docs_only=false\napp_or_tests=true\ndocker_or_deps=true\npages_verify=true\n'
      );
    } finally {
      fs.rmSync(tempRepo, { recursive: true, force: true });
    }
  });
});
