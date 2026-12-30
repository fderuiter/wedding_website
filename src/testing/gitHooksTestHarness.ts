import {
  type ChildProcess,
  execSync,
  spawnSync,
  type SpawnSyncReturns,
} from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export const REPO_ROOT = path.resolve(__dirname, '../..');
export const PRE_COMMIT_PATH = path.join(REPO_ROOT, '.githooks', 'pre-commit');
export const PRE_PUSH_PATH = path.join(REPO_ROOT, '.githooks', 'pre-push');
export const INSTALL_HOOKS_PATH = path.join(REPO_ROOT, 'scripts', 'install-git-hooks.js');
export const TSX_CLI_PATH = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
export const PACKAGE_JSON_PATH = path.join(REPO_ROOT, 'package.json');
export const ZERO_SHA = '0'.repeat(40);

const VERIFY_DOC_SYNC_PATH = path.join(REPO_ROOT, 'scripts', 'verify-doc-sync.ts');
const LINT_STAGED_CLI_PATH = path.join(
  REPO_ROOT,
  'node_modules',
  'lint-staged',
  'bin',
  'lint-staged.js'
);

export interface GitHooksTestRepo {
  tempDir: string;
  binDir: string;
  logFile: string;
  cwdLogFile: string;
  worktreeProbeFile: string;
  runHook: (
    hookPath: string,
    extraEnv?: Record<string, string | undefined>,
    options?: { stdin?: string; args?: string[] }
  ) => SpawnSyncReturns<string>;
  cleanup: () => void;
}

export function createGitHooksTestRepo(): GitHooksTestRepo {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-hooks-split-'));
  const binDir = path.join(tempDir, '.test-bin');
  const logFile = path.join(tempDir, '.executed-checks.log');
  const cwdLogFile = path.join(tempDir, '.executed-cwds.log');
  const worktreeProbeFile = path.join(tempDir, '.worktree-probe.json');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(tempDir, 'public'), { recursive: true });
  fs.mkdirSync(path.join(tempDir, 'scripts'), { recursive: true });

  // Create stub generators used by verify-doc-sync in the isolated repo (supporting --check)
  fs.writeFileSync(
    path.join(tempDir, 'scripts', 'generate-openapi.ts'),
    `
import fs from 'fs';
import path from 'path';
const schema = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'schema.json'), 'utf8'));
const outputPath = path.join(process.cwd(), 'public', 'openapi.json');
const expected = JSON.stringify({ openapi: '3.0.3', version: schema.version }, null, 2) + '\\n';
if (process.argv.includes('--check')) {
  const existing = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : null;
  if (existing !== expected) {
    console.error('Drift detected in public/openapi.json');
    process.exit(1);
  }
  process.exit(0);
}
fs.writeFileSync(outputPath, expected);
`
  );

  fs.writeFileSync(
    path.join(tempDir, 'scripts', 'generate-docs.ts'),
    `
import fs from 'fs';
import path from 'path';
const schema = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'schema.json'), 'utf8'));
const archPath = path.join(process.cwd(), 'ARCHITECTURE.md');
const featurePath = path.join(process.cwd(), 'FEATURE_MODULES.md');
const expectedArch = '# Architecture\\n\\nSchema version: ' + schema.version + '\\n';
const expectedFeatures = '# Feature Modules\\n\\nSchema version: ' + schema.version + '\\n';
if (process.argv.includes('--check')) {
  let drifted = false;
  const existingArch = fs.existsSync(archPath) ? fs.readFileSync(archPath, 'utf8') : null;
  if (existingArch !== expectedArch) {
    console.error('Drift detected in ARCHITECTURE.md');
    drifted = true;
  }
  const existingFeatures = fs.existsSync(featurePath) ? fs.readFileSync(featurePath, 'utf8') : null;
  if (existingFeatures !== expectedFeatures) {
    console.error('Drift detected in FEATURE_MODULES.md');
    drifted = true;
  }
  process.exit(drifted ? 1 : 0);
}
fs.writeFileSync(archPath, expectedArch);
fs.writeFileSync(featurePath, expectedFeatures);
`
  );

  // Shim npx so lint-staged delegates to real lint-staged (or fast failure override) and tsx runs real tsx
  const npxShim = path.join(binDir, 'npx');
  fs.writeFileSync(
    npxShim,
    `#!/usr/bin/env node
const { spawnSync } = require('child_process');
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === 'lint-staged') {
  fs.appendFileSync(${JSON.stringify(logFile)}, 'npx:lint-staged\\n');
  if (process.env.MOCK_LINT_STAGED_FAIL === '1') {
    console.error('ESLint error in staged file');
    process.exit(1);
  }
  if (process.env.USE_REAL_LINT_STAGED === '1') {
    const res = spawnSync(process.execPath, [${JSON.stringify(LINT_STAGED_CLI_PATH)}, ...args.slice(1)], {
      stdio: 'inherit',
      env: process.env,
    });
    process.exit(res.status ?? 1);
  }
  process.exit(0);
}
if (args[0] === 'tsx') {
  const res = spawnSync(process.execPath, [${JSON.stringify(TSX_CLI_PATH)}, ...args.slice(1)], {
    stdio: 'inherit',
    env: process.env,
  });
  process.exit(res.status ?? 1);
}
process.exit(0);
`
  );
  fs.chmodSync(npxShim, 0o755);

  // Shim npm so check:doc-sync runs real verify-doc-sync.ts and checks record execution + worktree state
  const npmShim = path.join(binDir, 'npm');
  fs.writeFileSync(
    npmShim,
    `#!/usr/bin/env node
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
if (args[0] === 'run' && args[1]) {
  const scriptName = args[1];
  const cwd = process.cwd();
  fs.appendFileSync(${JSON.stringify(logFile)}, 'npm:' + scriptName + '\\n');
  fs.appendFileSync(${JSON.stringify(cwdLogFile)}, scriptName + ':' + fs.realpathSync(cwd) + '\\n');

  if (!fs.existsSync(${JSON.stringify(worktreeProbeFile)})) {
    const nmPath = path.join(cwd, 'node_modules');
    const eslintCachePath = path.join(cwd, '.eslintcache');
    try {
      fs.writeFileSync(
        ${JSON.stringify(worktreeProbeFile)},
        JSON.stringify({
          cwd: fs.realpathSync(cwd),
          hasNodeModulesSymlink: fs.existsSync(nmPath) && fs.lstatSync(nmPath).isSymbolicLink(),
          hasEslintCache: fs.existsSync(eslintCachePath),
          eslintCacheRaw: fs.existsSync(eslintCachePath) ? fs.readFileSync(eslintCachePath, 'utf8') : null,
          hasBuildInfo: fs.existsSync(path.join(cwd, 'tsconfig.build.tsbuildinfo')),
          hasNextEnv: fs.existsSync(path.join(cwd, 'next-env.d.ts')),
          hasNextTypes: fs.existsSync(path.join(cwd, '.next', 'types', 'routes.d.ts')),
          gitDirEnv: process.env.GIT_DIR ?? null,
        }),
        { flag: 'wx' }
      );
    } catch {
      // Another parallel worker wrote the probe first
    }
  }

  const slowScripts = (process.env.SLOW_CHECK_SCRIPTS || process.env.SLOW_CHECK_SCRIPT || '')
    .split(',')
    .filter(Boolean);
  if (slowScripts.includes(scriptName)) {
    if (process.env.WORKER_MARKER_FILE) {
      fs.appendFileSync(
        process.env.WORKER_MARKER_FILE,
        JSON.stringify({ pid: process.pid, cwd: fs.realpathSync(cwd), script: scriptName }) + '\\n'
      );
    }
    const delayMs = Number(process.env.SLOW_CHECK_DELAY_MS || '4000');
    setTimeout(() => {
      if (process.env.SLOW_CHECK_COMPLETE_FILE) {
        fs.appendFileSync(process.env.SLOW_CHECK_COMPLETE_FILE, scriptName + '\\n');
      }
      process.exit(0);
    }, delayMs);
    return;
  }

  if (process.env.FAIL_CHECK_SCRIPT === scriptName) {
    process.exit(1);
  }
  if ((scriptName === 'type-check' || scriptName === 'typecheck') && fs.existsSync(path.join(cwd, 'partial.ts'))) {
    const content = fs.readFileSync(path.join(cwd, 'partial.ts'), 'utf8');
    if (content.includes('TS_ERROR_TOKEN')) {
      console.error('TypeScript error in partial.ts');
      process.exit(1);
    }
  }
  if (scriptName === 'lint' && fs.existsSync(path.join(cwd, 'partial.ts'))) {
    const content = fs.readFileSync(path.join(cwd, 'partial.ts'), 'utf8');
    if (content.includes('ESLINT_ERROR_TOKEN')) {
      console.error('ESLint error in partial.ts');
      process.exit(1);
    }
  }
  if (scriptName === 'check:doc-sync') {
    const res = spawnSync(
      process.execPath,
      [${JSON.stringify(TSX_CLI_PATH)}, ${JSON.stringify(VERIFY_DOC_SYNC_PATH)}],
      { cwd, stdio: 'inherit', env: process.env }
    );
    process.exit(res.status ?? 1);
  }
  process.exit(0);
}
process.exit(0);
`
  );
  fs.chmodSync(npmShim, 0o755);

  // Initialize temporary git repository with synchronized baseline docs
  execSync('git init -b main', { cwd: tempDir, stdio: 'ignore' });
  execSync('git config user.name "Test Runner"', { cwd: tempDir, stdio: 'ignore' });
  execSync('git config user.email "test@example.com"', { cwd: tempDir, stdio: 'ignore' });

  fs.writeFileSync(
    path.join(tempDir, '.gitignore'),
    '.test-bin/\n.executed-checks.log\n.executed-cwds.log\n.worktree-probe.json\n.lint-task.cjs\nnode_modules\n*.tsbuildinfo\n.eslintcache\nnext-env.d.ts\n.next\n'
  );
  fs.writeFileSync(
    path.join(tempDir, 'package.json'),
    JSON.stringify(
      {
        name: 'hook-test-fixture',
        private: true,
        'lint-staged': {
          '*.{js,jsx,ts,tsx,mjs,cjs}': `node ${path.join(tempDir, '.lint-task.cjs')}`,
        },
      },
      null,
      2
    ) + '\n'
  );
  fs.writeFileSync(
    path.join(tempDir, '.lint-task.cjs'),
    `const fs = require('fs');
const path = require('path');
if (process.env.SNAPSHOT_MARKER_FILE) {
  fs.writeFileSync(process.env.SNAPSHOT_MARKER_FILE, fs.realpathSync(process.cwd()), 'utf8');
}
if (process.env.SIMULATE_CONCURRENT_SAVE === '1') {
  fs.writeFileSync(path.join(__dirname, 'notes.txt'), 'concurrent editor save during commit\\n');
  if (fs.existsSync(path.join(__dirname, 'unstaged.txt'))) {
    fs.writeFileSync(path.join(__dirname, 'unstaged.txt'), 'concurrent unstaged save during commit\\n');
  }
}
if (process.env.SLOW_LINT_TASK_MS) {
  setTimeout(() => process.exit(0), Number(process.env.SLOW_LINT_TASK_MS));
  return;
}
for (const file of process.argv.slice(2)) {
  if (!fs.existsSync(file)) {
    continue;
  }
  const text = fs.readFileSync(file, 'utf8');
  if (text.includes('LINT_ERROR_TOKEN')) {
    console.error('Lint error in ' + file);
    process.exit(1);
  }
}
`
  );
  fs.writeFileSync(path.join(tempDir, 'schema.json'), JSON.stringify({ version: '1.0.0' }) + '\n');
  fs.writeFileSync(
    path.join(tempDir, 'public', 'openapi.json'),
    JSON.stringify({ openapi: '3.0.3', version: '1.0.0' }, null, 2) + '\n'
  );
  fs.writeFileSync(path.join(tempDir, 'ARCHITECTURE.md'), '# Architecture\n\nSchema version: 1.0.0\n');
  fs.writeFileSync(
    path.join(tempDir, 'FEATURE_MODULES.md'),
    '# Feature Modules\n\nSchema version: 1.0.0\n'
  );
  fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'initial notes\n');
  fs.writeFileSync(
    path.join(tempDir, 'partial.ts'),
    ['export const alpha = 1;', 'export const beta = 2;', ''].join('\n')
  );

  execSync('git add .', { cwd: tempDir, stdio: 'ignore' });
  execSync('git commit -m "Initial synchronized commit"', { cwd: tempDir, stdio: 'ignore' });

  function runHook(
    hookPath: string,
    extraEnv: Record<string, string | undefined> = {},
    options: { stdin?: string; args?: string[] } = {}
  ): SpawnSyncReturns<string> {
    let input = options.stdin;
    if (input === undefined && hookPath === PRE_PUSH_PATH) {
      const headSha = execSync('git rev-parse HEAD', { cwd: tempDir, encoding: 'utf-8' }).trim();
      input = `refs/heads/main ${headSha} refs/heads/main ${ZERO_SHA}\n`;
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
    };
    delete env.CI;
    for (const [key, value] of Object.entries(extraEnv)) {
      if (value === undefined) {
        delete env[key];
      } else {
        env[key] = value;
      }
    }
    return spawnSync(process.execPath, [hookPath, ...(options.args ?? [])], {
      cwd: tempDir,
      encoding: 'utf-8',
      input,
      env,
    });
  }

  function cleanup(): void {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    tempDir,
    binDir,
    logFile,
    cwdLogFile,
    worktreeProbeFile,
    runHook,
    cleanup,
  };
}

export function waitForConditionOrChildExit<T>(
  child: ChildProcess,
  readValue: () => T | null,
  options: { timeoutMs: number; description: string; pollIntervalMs?: number }
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const pollIntervalMs = options.pollIntervalMs ?? 25;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      child.off('exit', onExit);
      child.off('error', onError);
    };

    const finishResolve = (value: T) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(value);
    };

    const finishReject = (err: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      finishReject(
        new Error(
          `Child process exited early (code=${String(code)}, signal=${String(signal)}) while waiting for ${options.description}`
        )
      );
    };

    const onError = (err: Error) => {
      finishReject(
        new Error(`Child process errored while waiting for ${options.description}: ${err.message}`)
      );
    };

    if (child.exitCode !== null || child.signalCode !== null) {
      onExit(child.exitCode, child.signalCode);
      return;
    }

    child.once('exit', onExit);
    child.once('error', onError);

    const deadline = Date.now() + options.timeoutMs;
    const poll = () => {
      if (settled) {
        return;
      }
      try {
        const value = readValue();
        if (value !== null) {
          finishResolve(value);
          return;
        }
      } catch (err) {
        finishReject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (Date.now() > deadline) {
        finishReject(new Error(`Timed out waiting for ${options.description}`));
        return;
      }
      timer = setTimeout(poll, pollIntervalMs);
    };

    poll();
  });
}
