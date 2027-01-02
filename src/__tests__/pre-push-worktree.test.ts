import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  createGitHooksTestRepo,
  type GitHooksTestRepo,
  PRE_PUSH_PATH,
  waitForConditionOrChildExit,
  ZERO_SHA,
} from '@/testing/gitHooksTestHarness';

describe('.githooks/pre-push worktree hydration, audit routing, fail-fast, and signals', () => {
  let repo: GitHooksTestRepo;

  beforeEach(() => {
    repo = createGitHooksTestRepo();
  });

  afterEach(() => {
    repo.cleanup();
  });

  it('derives checks from shared quality-steps.mjs with 100% staticSteps parity and zero destructive git commands', async () => {
    const hookContent = fs.readFileSync(PRE_PUSH_PATH, 'utf-8');
    const { staticSteps, prePushSteps } = await import('../../scripts/quality/quality-steps.mjs');

    expect(hookContent).toContain('../scripts/quality/quality-steps.mjs');
    expect(hookContent).toContain('prePushSteps');
    expect(hookContent).toContain("'--static-only'");
    expect(hookContent).toContain("'--skip-generate'");
    expect(hookContent).toContain('worktree');
    expect(hookContent).not.toMatch(/\bgit\s+stash\b|['"]stash['"]/);
    expect(hookContent).not.toMatch(/\bgit\s+reset\b|['"]reset['"]/);
    expect(hookContent).not.toMatch(/\bgit\s+checkout\b|['"]checkout['"]/);

    expect(staticSteps).toHaveLength(17);
    for (const step of staticSteps) {
      expect(typeof step.script).toBe('string');
      expect(step.script.length).toBeGreaterThan(0);
      expect(prePushSteps.some((candidate) => candidate.script === step.script)).toBe(true);
    }
    expect(staticSteps.some((step) => step.script === 'check:prose')).toBe(true);
    expect(staticSteps.some((step) => step.script === 'lint:markdown')).toBe(true);
    expect(staticSteps.some((step) => step.script === 'check:scripts')).toBe(true);
    expect(prePushSteps.some((step) => step.script === 'check:audit')).toBe(true);
  });

  it('passes in place when HEAD and tracked files match the pushed commit, executing all eighteen standard checks in parallel', () => {
    const { tempDir, logFile, worktreeProbeFile, runHook } = repo;
    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'non-manifest commit\n');
    execSync('git add notes.txt && git commit -m "Update notes without touching manifests"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    const result = runHook(PRE_PUSH_PATH);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Running Verify Documentation Synchronization...');
    expect(result.stdout).toContain('All pre-push checks passed.');
    expect(result.stdout).not.toContain('ephemeral Git worktree');

    const executed = fs.readFileSync(logFile, 'utf-8').trim().split('\n');
    const expectedChecks = [
      'npm:typecheck',
      'npm:lint',
      'npm:lint:unused',
      'npm:check:env-docs',
      'npm:check:runbooks',
      'npm:check:setup-guides',
      'npm:check:identifiers',
      'npm:check:action-pins',
      'npm:check:issue-templates',
      'npm:check:standalone',
      'npm:check:links',
      'npm:check:prose',
      'npm:lint:markdown',
      'npm:check:scripts',
      'npm:check:spec-contracts',
      'npm:check:prisma',
      'npm:lint:migrations',
      'npm:check:version-parity',
      'npm:check:runtime-eol',
      'npm:check:doc-sync',
    ];
    expect(executed).toHaveLength(expectedChecks.length);
    expect(executed.slice().sort()).toEqual(expectedChecks.slice().sort());

    const probe = JSON.parse(fs.readFileSync(worktreeProbeFile, 'utf-8')) as { cwd: string };
    expect(probe.cwd).toBe(fs.realpathSync(tempDir));
  });

  it('exits 0 immediately on branch deletions, matching remote SHAs, or empty stdin even when unstaged errors exist', () => {
    const { tempDir, logFile, runHook } = repo;
    const headSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();
    fs.writeFileSync(path.join(tempDir, 'partial.ts'), 'export const broken = TS_ERROR_TOKEN;\n');

    const deleteResult = runHook(
      PRE_PUSH_PATH,
      {},
      { stdin: `(delete) ${ZERO_SHA} refs/heads/old-branch ${headSha}\n` }
    );
    expect(deleteResult.status).toBe(0);
    expect(fs.existsSync(logFile)).toBe(false);

    const sameShaResult = runHook(
      PRE_PUSH_PATH,
      {},
      { stdin: `refs/heads/main ${headSha} refs/heads/main ${headSha}\n` }
    );
    expect(sameShaResult.status).toBe(0);
    expect(fs.existsSync(logFile)).toBe(false);

    const emptyStdinResult = runHook(PRE_PUSH_PATH, {}, { stdin: '' });
    expect(emptyStdinResult.status).toBe(0);
    expect(fs.existsSync(logFile)).toBe(false);

    expect(fs.readFileSync(path.join(tempDir, 'partial.ts'), 'utf-8')).toBe(
      'export const broken = TS_ERROR_TOKEN;\n'
    );
  });

  it('verifies clean pushed commits in an ephemeral detached worktree when unstaged errors exist on disk, hydrating rewritten .eslintcache and Next.js route types and cleaning up', () => {
    const { tempDir, worktreeProbeFile, runHook } = repo;
    const cleanPath = path.join(tempDir, 'clean.ts');
    fs.writeFileSync(cleanPath, 'export const cleanValue = 1;\n');
    execSync('git add clean.ts && git commit -m "Add clean.ts"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    const realRepoDir = fs.realpathSync(tempDir);
    const realCleanPath = path.join(realRepoDir, 'clean.ts');
    const realPartialPath = path.join(realRepoDir, 'partial.ts');
    const cleanStat = fs.statSync(realCleanPath);

    // Seed node_modules, flatted .eslintcache, tsconfig.build.tsbuildinfo, next-env.d.ts, and .next/types
    fs.mkdirSync(path.join(tempDir, 'node_modules', '.marker'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, '.next', 'types'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'next-env.d.ts'), '/// <reference types="next" />\n');
    fs.writeFileSync(path.join(tempDir, '.next', 'types', 'routes.d.ts'), 'export {};\n');
    fs.writeFileSync(path.join(tempDir, 'tsconfig.build.tsbuildinfo'), 'cached-tsbuildinfo-state');

    // Introduce unstaged TypeScript & ESLint errors in the working tree while HEAD remains clean
    const dirtyEdit = 'export const dirty = TS_ERROR_TOKEN + ESLINT_ERROR_TOKEN;\n';
    fs.writeFileSync(path.join(tempDir, 'partial.ts'), dirtyEdit);
    const dirtyStat = fs.statSync(realPartialPath);

    const flattedCache = [
      ['1', '2'],
      { key: '3', value: '4' },
      { key: '5', value: '6' },
      realCleanPath,
      { size: cleanStat.size, mtime: cleanStat.mtime.getTime(), data: { hashOfConfig: 'cfg1' } },
      realPartialPath,
      { size: dirtyStat.size, mtime: dirtyStat.mtime.getTime(), data: { hashOfConfig: 'cfg1' } },
    ];
    fs.writeFileSync(path.join(tempDir, '.eslintcache'), JSON.stringify(flattedCache));

    const result = runHook(PRE_PUSH_PATH, { GIT_DIR: path.join(tempDir, '.git') });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('ephemeral Git worktree');
    expect(result.stdout).toContain('All pre-push checks passed.');

    const probe = JSON.parse(fs.readFileSync(worktreeProbeFile, 'utf-8')) as {
      cwd: string;
      hasNodeModulesSymlink: boolean;
      hasEslintCache: boolean;
      eslintCacheRaw: string | null;
      hasBuildInfo: boolean;
      hasNextEnv: boolean;
      hasNextTypes: boolean;
      gitDirEnv: string | null;
    };
    expect(probe.cwd).not.toBe(realRepoDir);
    expect(probe.hasNodeModulesSymlink).toBe(true);
    expect(probe.hasEslintCache).toBe(true);
    expect(probe.hasBuildInfo).toBe(true);
    expect(probe.hasNextEnv).toBe(true);
    expect(probe.hasNextTypes).toBe(true);
    expect(probe.gitDirEnv).toBeNull();

    expect(probe.eslintCacheRaw).not.toBeNull();
    const hydratedCache = JSON.parse(probe.eslintCacheRaw ?? '[]') as unknown[];
    expect(hydratedCache[3]).toBe(path.join(probe.cwd, 'clean.ts'));
    expect(hydratedCache[5]).toBe(path.join(probe.cwd, 'partial.ts'));
    expect((hydratedCache[4] as { mtime: number }).mtime).toBeGreaterThan(0);
    expect((hydratedCache[6] as { mtime: number }).mtime).toBe(-1);

    // Ephemeral worktree must be removed and pruned after completion
    expect(fs.existsSync(probe.cwd)).toBe(false);
    const worktreeList = execSync('git worktree list', { cwd: tempDir, encoding: 'utf-8' })
      .trim()
      .split(/\r?\n/);
    expect(worktreeList).toHaveLength(1);

    // Unstaged working tree edits remain untouched
    expect(fs.readFileSync(path.join(tempDir, 'partial.ts'), 'utf-8')).toBe(dirtyEdit);
  });

  it('rejects a broken pushed commit in an ephemeral worktree even when unstaged edits fix the error on disk', () => {
    const { tempDir, worktreeProbeFile, runHook } = repo;
    // Commit a TypeScript/ESLint defect
    fs.writeFileSync(path.join(tempDir, 'partial.ts'), 'export const bad = ESLINT_ERROR_TOKEN;\n');
    execSync('git add partial.ts && git commit -m "Broken commit"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    // Fix the defect ONLY as an unstaged edit on disk
    const unstagedFix = 'export const fixed = 42;\n';
    fs.writeFileSync(path.join(tempDir, 'partial.ts'), unstagedFix);

    const result = runHook(PRE_PUSH_PATH);
    const combined = `${result.stdout}\n${result.stderr}`;
    expect(result.status).not.toBe(0);
    expect(combined).toContain('ephemeral Git worktree');
    expect(combined).toContain('Pre-push check failed: ESLint Code Linting failed.');

    const probe = JSON.parse(fs.readFileSync(worktreeProbeFile, 'utf-8')) as { cwd: string };
    expect(fs.existsSync(probe.cwd)).toBe(false);
    expect(fs.readFileSync(path.join(tempDir, 'partial.ts'), 'utf-8')).toBe(unstagedFix);
  });

  it('runs check:audit when pushed commits modify package.json, package-lock.json, or docker/prisma-cli manifests/lockfiles', () => {
    const { tempDir, logFile, runHook } = repo;
    const baseSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();

    // 1. Commit touching root package-lock.json
    fs.writeFileSync(path.join(tempDir, 'package-lock.json'), '{"lockfileVersion": 3}\n');
    execSync('git add package-lock.json && git commit -m "Update root lockfile"', {
      cwd: tempDir,
      stdio: 'ignore',
    });
    const rootLockSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();

    const rootLockResult = runHook(
      PRE_PUSH_PATH,
      {},
      { stdin: `refs/heads/main ${rootLockSha} refs/heads/main ${baseSha}\n` }
    );
    expect(rootLockResult.status).toBe(0);
    expect(fs.readFileSync(logFile, 'utf-8').trim().split('\n')).toContain('npm:check:audit');

    // 2. Subsequent commit touching root package.json only
    fs.unlinkSync(logFile);
    fs.writeFileSync(
      path.join(tempDir, 'package.json'),
      JSON.stringify({ name: 'hook-test-fixture', version: '1.0.1', private: true }, null, 2) + '\n'
    );
    execSync('git add package.json && git commit -m "Update root manifest"', {
      cwd: tempDir,
      stdio: 'ignore',
    });
    const rootPkgSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();

    const rootPkgResult = runHook(
      PRE_PUSH_PATH,
      {},
      { stdin: `refs/heads/main ${rootPkgSha} refs/heads/main ${rootLockSha}\n` }
    );
    expect(rootPkgResult.status).toBe(0);
    expect(fs.readFileSync(logFile, 'utf-8').trim().split('\n')).toContain('npm:check:audit');

    // 3. Subsequent commit touching docker/prisma-cli/package.json
    fs.unlinkSync(logFile);
    fs.mkdirSync(path.join(tempDir, 'docker', 'prisma-cli'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 'docker', 'prisma-cli', 'package.json'),
      '{"name": "prisma-cli", "private": true}\n'
    );
    execSync('git add docker/prisma-cli/package.json && git commit -m "Update prisma-cli manifest"', {
      cwd: tempDir,
      stdio: 'ignore',
    });
    const prismaPkgSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();

    const prismaPkgResult = runHook(
      PRE_PUSH_PATH,
      {},
      { stdin: `refs/heads/main ${prismaPkgSha} refs/heads/main ${rootPkgSha}\n` }
    );
    expect(prismaPkgResult.status).toBe(0);
    expect(fs.readFileSync(logFile, 'utf-8').trim().split('\n')).toContain('npm:check:audit');

    // 4. Subsequent commit touching docker/prisma-cli/package-lock.json
    fs.unlinkSync(logFile);
    fs.writeFileSync(
      path.join(tempDir, 'docker', 'prisma-cli', 'package-lock.json'),
      '{"lockfileVersion": 3}\n'
    );
    execSync('git add docker/prisma-cli/package-lock.json && git commit -m "Update prisma-cli lockfile"', {
      cwd: tempDir,
      stdio: 'ignore',
    });
    const prismaLockSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();

    const prismaLockResult = runHook(
      PRE_PUSH_PATH,
      {},
      { stdin: `refs/heads/main ${prismaLockSha} refs/heads/main ${prismaPkgSha}\n` }
    );
    expect(prismaLockResult.status).toBe(0);
    expect(fs.readFileSync(logFile, 'utf-8').trim().split('\n')).toContain('npm:check:audit');

    // 5. Subsequent commit NOT touching manifests or lockfiles skips check:audit
    fs.unlinkSync(logFile);
    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'no lockfile change\n');
    execSync('git add notes.txt && git commit -m "Docs note"', {
      cwd: tempDir,
      stdio: 'ignore',
    });
    const notesSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();

    const noLockResult = runHook(
      PRE_PUSH_PATH,
      {},
      { stdin: `refs/heads/main ${notesSha} refs/heads/main ${prismaLockSha}\n` }
    );
    expect(noLockResult.status).toBe(0);
    expect(fs.readFileSync(logFile, 'utf-8').trim().split('\n')).not.toContain('npm:check:audit');
  });

  it('rejects push on schema documentation drift without modifying tracked documentation files on disk', () => {
    const { tempDir, runHook } = repo;
    const originalOpenApi = fs.readFileSync(path.join(tempDir, 'public', 'openapi.json'), 'utf-8');
    const originalArch = fs.readFileSync(path.join(tempDir, 'ARCHITECTURE.md'), 'utf-8');
    const originalFeatures = fs.readFileSync(path.join(tempDir, 'FEATURE_MODULES.md'), 'utf-8');

    // Commit a schema change without regenerating docs
    fs.writeFileSync(path.join(tempDir, 'schema.json'), JSON.stringify({ version: '2.0.0' }) + '\n');
    execSync('git add schema.json', { cwd: tempDir, stdio: 'ignore' });
    execSync('git commit -m "Update schema without docs"', { cwd: tempDir, stdio: 'ignore' });

    // Keep an unrelated unstaged file and untracked file in workspace
    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'unstaged work in progress\n');
    fs.writeFileSync(path.join(tempDir, 'scratch.txt'), 'untracked note\n');

    const result = runHook(PRE_PUSH_PATH);
    const combinedOutput = `${result.stdout}\n${result.stderr}`;

    expect(result.status).not.toBe(0);
    expect(combinedOutput).toContain('Documentation Drift Detected!');
    expect(combinedOutput).toContain('ACTIONABLE REMEDIATION:');
    expect(combinedOutput).toContain(
      'Pre-push check failed: Verify Documentation Synchronization failed.'
    );

    // Read-only --check leaves committed documentation files completely untouched on disk
    expect(fs.readFileSync(path.join(tempDir, 'public', 'openapi.json'), 'utf-8')).toBe(
      originalOpenApi
    );
    expect(fs.readFileSync(path.join(tempDir, 'ARCHITECTURE.md'), 'utf-8')).toBe(originalArch);
    expect(fs.readFileSync(path.join(tempDir, 'FEATURE_MODULES.md'), 'utf-8')).toBe(
      originalFeatures
    );

    // Unrelated edits and untracked files remain untouched with zero stash entries
    expect(fs.readFileSync(path.join(tempDir, 'notes.txt'), 'utf-8')).toBe(
      'unstaged work in progress\n'
    );
    expect(fs.readFileSync(path.join(tempDir, 'scratch.txt'), 'utf-8')).toBe('untracked note\n');
    expect(execSync('git stash list', { cwd: tempDir, encoding: 'utf-8' }).trim()).toBe('');
  });

  it('cancels in-flight checks, skips queued checks, and exits non-zero when a parallel workspace check fails', () => {
    const { tempDir, logFile, runHook } = repo;
    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'non-manifest fail-fast check\n');
    execSync('git add notes.txt && git commit -m "Update notes before fail-fast check"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    const slowCompleteFile = path.join(tempDir, '.slow-check-completed.log');
    const startTime = Date.now();
    const result = runHook(PRE_PUSH_PATH, {
      PRE_PUSH_CONCURRENCY: '2',
      SLOW_CHECK_SCRIPT: 'typecheck',
      SLOW_CHECK_DELAY_MS: '15000',
      SLOW_CHECK_COMPLETE_FILE: slowCompleteFile,
      FAIL_CHECK_SCRIPT: 'lint',
    });
    const elapsedMs = Date.now() - startTime;

    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain(
      'Pre-push check failed: ESLint Code Linting failed.'
    );
    expect(elapsedMs).toBeLessThan(10000);
    expect(fs.existsSync(slowCompleteFile)).toBe(false);

    const executed = fs.readFileSync(logFile, 'utf-8').trim().split('\n');
    expect(executed).toContain('npm:lint');
    expect(executed).not.toContain('npm:check:doc-sync');
  });

  it('terminates detached worker processes and removes ephemeral worktrees on SIGINT, SIGTERM, and SIGHUP', async () => {
    const { tempDir, binDir } = repo;
    const headSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();
    // Introduce an unstaged edit so pre-push creates an ephemeral detached worktree
    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'unstaged change to trigger worktree\n');

    const isProcessAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code !== 'ESRCH';
      }
    };

    const waitForProcessExit = (pid: number, timeoutMs = 10000): Promise<boolean> =>
      new Promise((resolve) => {
        const deadline = Date.now() + timeoutMs;
        const poll = () => {
          if (!isProcessAlive(pid)) {
            resolve(true);
            return;
          }
          if (Date.now() > deadline) {
            resolve(false);
            return;
          }
          setTimeout(poll, 25);
        };
        poll();
      });

    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      const markerPath = path.join(tempDir, `.pre-push-workers-${sig}.jsonl`);
      const spawnedPids: number[] = [];

      const child = spawn(process.execPath, [PRE_PUSH_PATH], {
        cwd: tempDir,
        env: {
          ...process.env,
          PRE_PUSH_CONCURRENCY: '2',
          SLOW_CHECK_SCRIPTS: 'typecheck,lint',
          SLOW_CHECK_DELAY_MS: '15000',
          WORKER_MARKER_FILE: markerPath,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
        },
        stdio: ['pipe', 'ignore', 'ignore'],
      });

      child.stdin?.end(`refs/heads/main ${headSha} refs/heads/main ${ZERO_SHA}\n`);

      try {
        const workers = await waitForConditionOrChildExit(
          child,
          () => {
            if (!fs.existsSync(markerPath)) {
              return null;
            }
            const lines = fs
              .readFileSync(markerPath, 'utf-8')
              .trim()
              .split(/\r?\n/)
              .filter(Boolean);
            if (lines.length < 2) {
              return null;
            }
            return lines.map(
              (line) => JSON.parse(line) as { pid: number; cwd: string; script: string }
            );
          },
          {
            timeoutMs: 15000,
            description: `pre-push workers before ${sig}`,
          }
        );

        for (const worker of workers) {
          spawnedPids.push(worker.pid);
          expect(isProcessAlive(worker.pid)).toBe(true);
        }

        const tempBaseDir = path.dirname(workers[0].cwd);
        expect(fs.existsSync(tempBaseDir)).toBe(true);

        child.kill(sig);
        const code = await new Promise<number | null>((resolve) => {
          child.once('close', (exitCode) => resolve(exitCode));
        });
        expect(code).not.toBe(0);

        for (const pid of spawnedPids) {
          const exited = await waitForProcessExit(pid);
          expect(exited).toBe(true);
        }

        expect(fs.existsSync(tempBaseDir)).toBe(false);
        const worktreeList = execSync('git worktree list', { cwd: tempDir, encoding: 'utf-8' })
          .trim()
          .split(/\r?\n/);
        expect(worktreeList).toHaveLength(1);
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore already-exited child process
          }
        }
        for (const pid of spawnedPids) {
          if (isProcessAlive(pid)) {
            try {
              process.kill(pid, 'SIGKILL');
            } catch {
              // Ignore already-exited process
            }
          }
        }
        if (fs.existsSync(markerPath)) {
          fs.unlinkSync(markerPath);
        }
      }
    }
  }, 60000);
});
