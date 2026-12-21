import { execSync, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../..');
const PRE_COMMIT_PATH = path.join(REPO_ROOT, '.githooks', 'pre-commit');
const PRE_PUSH_PATH = path.join(REPO_ROOT, '.githooks', 'pre-push');
const INSTALL_HOOKS_PATH = path.join(REPO_ROOT, 'scripts', 'install-git-hooks.js');
const VERIFY_DOC_SYNC_PATH = path.join(REPO_ROOT, 'scripts', 'verify-doc-sync.ts');
const TSX_CLI_PATH = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const LINT_STAGED_CLI_PATH = path.join(REPO_ROOT, 'node_modules', 'lint-staged', 'bin', 'lint-staged.js');
const PACKAGE_JSON_PATH = path.join(REPO_ROOT, 'package.json');
const ZERO_SHA = '0'.repeat(40);

describe('Split Git hooks (.githooks/pre-commit and .githooks/pre-push)', () => {
  let tempDir: string;
  let binDir: string;
  let logFile: string;
  let cwdLogFile: string;
  let worktreeProbeFile: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-hooks-split-'));
    binDir = path.join(tempDir, '.test-bin');
    logFile = path.join(tempDir, '.executed-checks.log');
    cwdLogFile = path.join(tempDir, '.executed-cwds.log');
    worktreeProbeFile = path.join(tempDir, '.worktree-probe.json');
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
    setTimeout(() => process.exit(0), delayMs);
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
    fs.writeFileSync(path.join(tempDir, 'FEATURE_MODULES.md'), '# Feature Modules\n\nSchema version: 1.0.0\n');
    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'initial notes\n');
    fs.writeFileSync(
      path.join(tempDir, 'partial.ts'),
      ['export const alpha = 1;', 'export const beta = 2;', ''].join('\n')
    );

    execSync('git add .', { cwd: tempDir, stdio: 'ignore' });
    execSync('git commit -m "Initial synchronized commit"', { cwd: tempDir, stdio: 'ignore' });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function runHook(
    hookPath: string,
    extraEnv: Record<string, string | undefined> = {},
    options: { stdin?: string; args?: string[] } = {}
  ) {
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

  describe('.githooks/pre-commit', () => {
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
        '{Dockerfile,.dockerignore,docker-entrypoint.sh,docker-compose*.yml,docker/**,.devcontainer/**,package.json,package-lock.json}':
          'npm run check:standalone -- --static-only',
        '{*.md,**/*.md,docs-portal/.vitepress/config.mts}': 'npm run check:links',
        '{README.md,CONTRIBUTING.md,SECURITY.md,CODE_OF_CONDUCT.md,docs/assets/*.svg}':
          'npm run check:prose',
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

    it('runs ESLint once across root, nested, .storybook, and .githooks globs while preserving all .eslintcache entries, blocks deleted migrations/workflows and drifted configs/anchors, and merges CRLF auto-fixes cleanly', () => {
      const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf-8')) as {
        packageManager?: string;
        engines?: Record<string, string>;
        devEngines?: Record<string, unknown>;
        devDependencies?: Record<string, string>;
        'lint-staged'?: Record<string, string>;
      };

      const eslintCounterLog = path.join(tempDir, '.eslint-invocations.log');
      const escapedCounterLog = eslintCounterLog.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

      const repoPkg = {
        name: 'temp-hardened-precommit',
        private: true,
        packageManager: pkg.packageManager,
        engines: pkg.engines,
        devEngines: pkg.devEngines,
        devDependencies: {
          '@types/node': pkg.devDependencies?.['@types/node'] ?? '^22.0.0',
        },
        scripts: {
          'check:action-pins': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-action-pins.ts')}`,
          'check:issue-templates': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-issue-templates.ts')}`,
          'lint:migrations': `${process.execPath} --experimental-strip-types ${path.join(REPO_ROOT, 'scripts', 'verify-migration-compatibility.ts')}`,
          'check:prisma': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-prisma-schema.ts')}`,
          'check:links': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-doc-links.ts')}`,
          'check:setup-guides': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'verify-setup-guides.ts')}`,
          'check:runtime-eol': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-runtime-eol.ts')}`,
          'check:runbooks': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'verify-deployment-runbooks.ts')}`,
        },
        'lint-staged': pkg['lint-staged'],
      };

      fs.writeFileSync(path.join(tempDir, '.gitattributes'), '* text=auto\n');
      fs.writeFileSync(path.join(tempDir, '.nvmrc'), '22\n');
      fs.writeFileSync(path.join(tempDir, '.node-version'), '22\n');
      fs.writeFileSync(path.join(tempDir, '.npmrc'), 'engine-strict=false\n');
      fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify(repoPkg, null, 2) + '\n');
      fs.copyFileSync(path.join(REPO_ROOT, 'next.config.ts'), path.join(tempDir, 'next.config.ts'));
      const baseEslintConfig = fs.readFileSync(path.join(REPO_ROOT, 'eslint.config.mjs'), 'utf-8');
      fs.writeFileSync(
        path.join(tempDir, 'eslint.config.mjs'),
        `import fs from 'fs';\n${baseEslintConfig}\nfs.appendFileSync('${escapedCounterLog}', 'run\\n');\n`
      );
      fs.cpSync(path.join(REPO_ROOT, 'eslint-rules'), path.join(tempDir, 'eslint-rules'), {
        recursive: true,
      });
      fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(tempDir, 'node_modules'));

      fs.mkdirSync(path.join(tempDir, 'src', 'lib'), { recursive: true });
      fs.mkdirSync(path.join(tempDir, '.storybook'), { recursive: true });
      fs.mkdirSync(path.join(tempDir, '.githooks'), { recursive: true });
      fs.mkdirSync(path.join(tempDir, '.github', 'workflows'), { recursive: true });
      fs.mkdirSync(path.join(tempDir, 'docs', 'deployment'), { recursive: true });
      fs.mkdirSync(path.join(tempDir, 'docs-portal', '.vitepress'), { recursive: true });
      fs.mkdirSync(
        path.join(tempDir, 'prisma', 'migrations', '20250419032914_init'),
        { recursive: true }
      );

      fs.writeFileSync(
        path.join(tempDir, 'src', 'lib', 'basePath.ts'),
        "export const BASE_PATH = '/';\n"
      );
      fs.writeFileSync(
        path.join(tempDir, '.storybook', 'main.ts'),
        "export const storybookFramework = 'nextjs';\n"
      );
      fs.copyFileSync(PRE_COMMIT_PATH, path.join(tempDir, '.githooks', 'pre-commit'));

      fs.writeFileSync(
        path.join(tempDir, 'prisma', 'schema.prisma'),
        [
          'datasource db {',
          '  provider = "postgresql"',
          '}',
          '',
          'model AppConfig {',
          '  id Int @id @default(1)',
          '}',
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(tempDir, 'prisma', 'migrations', '20250419032914_init', 'migration.sql'),
        'CREATE TABLE "AppConfig" ("id" INTEGER NOT NULL, CONSTRAINT "AppConfig_pkey" PRIMARY KEY ("id"));\n'
      );
      fs.writeFileSync(
        path.join(tempDir, 'src', 'lib', 'readinessManifest.ts'),
        [
          "export const REQUIRED_SCHEMA_TABLES = ['AppConfig'] as const;",
          "export const REQUIRED_MIGRATION_NAMES = ['20250419032914_init'] as const;",
          '',
        ].join('\n')
      );

      const validCheckoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'ci.yml'),
        [
          'name: CI',
          'on: [pull_request]',
          'permissions:',
          '  contents: read',
          'jobs:',
          '  storybook-build:',
          '    uses: ./.github/workflows/storybook.yml',
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(tempDir, '.github', 'workflows', 'storybook.yml'),
        [
          'name: Storybook',
          'on: [workflow_call]',
          'permissions:',
          '  contents: read',
          'jobs:',
          '  build:',
          '    runs-on: ubuntu-latest',
          '    timeout-minutes: 10',
          '    steps:',
          `      - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
          '        with:',
          '          persist-credentials: false',
          '',
        ].join('\n')
      );

      fs.writeFileSync(
        path.join(tempDir, 'DEPLOYMENT.md'),
        '# Deployment\n\n## Health Checks\n\nAll good.\n'
      );
      fs.writeFileSync(
        path.join(tempDir, 'docs', 'deployment', 'vps.md'),
        '# VPS\n\nSee [Health](../../DEPLOYMENT.md#health-checks).\n'
      );
      fs.writeFileSync(
        path.join(tempDir, 'docs-portal', '.vitepress', 'config.mts'),
        [
          'export default {',
          '  themeConfig: {',
          '    sidebar: [',
          "      { text: 'Deployment', link: '/deployment/deployment#health-checks' },",
          '    ],',
          '  },',
          '};',
          '',
        ].join('\n')
      );
      fs.writeFileSync(
        path.join(tempDir, '.gitignore'),
        '.test-bin/\n.executed-checks.log\n.executed-cwds.log\n.worktree-probe.json\n.lint-task.cjs\n.eslint-invocations.log\nnode_modules\n.eslintcache\n'
      );

      execSync('git add . && git commit -m "Baseline hardened repo"', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      // A. Staging root eslint.config.mjs, src/lib/basePath.ts, .storybook/main.ts, and .githooks/pre-commit runs ESLint ONCE and retains EVERY entry in .eslintcache
      fs.appendFileSync(path.join(tempDir, 'eslint.config.mjs'), '\n// root config touch\n');
      fs.writeFileSync(
        path.join(tempDir, 'src', 'lib', 'basePath.ts'),
        "export const BASE_PATH = '/wedding';\n"
      );
      fs.writeFileSync(
        path.join(tempDir, '.storybook', 'main.ts'),
        "export const storybookFramework = 'nextjs-vite';\n"
      );
      fs.appendFileSync(path.join(tempDir, '.githooks', 'pre-commit'), '\n// hook touch\n');
      execSync(
        'git add eslint.config.mjs src/lib/basePath.ts .storybook/main.ts .githooks/pre-commit',
        { cwd: tempDir, stdio: 'ignore' }
      );

      const unifiedRes = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
      expect(unifiedRes.status).toBe(0);

      const eslintRuns = fs
        .readFileSync(eslintCounterLog, 'utf-8')
        .trim()
        .split('\n')
        .filter(Boolean);
      expect(eslintRuns).toHaveLength(1);

      const cacheContent = fs.readFileSync(path.join(tempDir, '.eslintcache'), 'utf-8');
      for (const expectedRel of [
        'eslint.config.mjs',
        'src/lib/basePath.ts',
        '.storybook/main.ts',
        '.githooks/pre-commit',
      ]) {
        expect(cacheContent).toContain(path.join(tempDir, expectedRel));
      }
      execSync('git commit -m "Unified ESLint pass"', { cwd: tempDir, stdio: 'ignore' });

      // B. Staging git rm on a required migration or a called workflow (.github/workflows/storybook.yml) fails with exit 1
      execSync('git rm prisma/migrations/20250419032914_init/migration.sql', {
        cwd: tempDir,
        stdio: 'ignore',
      });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- prisma/migrations/20250419032914_init/migration.sql', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      execSync('git rm .github/workflows/storybook.yml', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- .github/workflows/storybook.yml', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      // C. Renaming a linked heading in DEPLOYMENT.md, breaking nested docs/**/*.md links, or breaking docs-portal/.vitepress/config.mts fails pre-commit
      fs.writeFileSync(
        path.join(tempDir, 'DEPLOYMENT.md'),
        '# Deployment\n\n## Renamed Liveness Probes\n\nAll good.\n'
      );
      execSync('git add DEPLOYMENT.md', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- DEPLOYMENT.md', { cwd: tempDir, stdio: 'ignore' });

      fs.writeFileSync(
        path.join(tempDir, 'docs', 'deployment', 'vps.md'),
        '# VPS\n\nBroken nested link: [Missing](./missing.md)\n'
      );
      execSync('git add docs/deployment/vps.md', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- docs/deployment/vps.md', { cwd: tempDir, stdio: 'ignore' });

      fs.writeFileSync(
        path.join(tempDir, 'docs-portal', '.vitepress', 'config.mts'),
        "export default { themeConfig: { nav: [{ text: 'Dead', link: '/missing-route' }] } };\n"
      );
      execSync('git add docs-portal/.vitepress/config.mts', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- docs-portal/.vitepress/config.mts', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      // D. Staging unmapped models in prisma/schema.prisma or drifted edits in readinessManifest.ts, .nvmrc, .npmrc, or next.config.ts fails pre-commit
      const baseSchema = fs.readFileSync(path.join(tempDir, 'prisma', 'schema.prisma'), 'utf-8');
      fs.writeFileSync(
        path.join(tempDir, 'prisma', 'schema.prisma'),
        `${baseSchema}\nmodel UnmappedModel {\n  id Int @id\n}\n`
      );
      execSync('git add prisma/schema.prisma', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- prisma/schema.prisma', { cwd: tempDir, stdio: 'ignore' });

      fs.writeFileSync(
        path.join(tempDir, 'src', 'lib', 'readinessManifest.ts'),
        [
          "export const REQUIRED_SCHEMA_TABLES = ['AppConfig', 'GhostTable'] as const;",
          "export const REQUIRED_MIGRATION_NAMES = ['20250419032914_init'] as const;",
          '',
        ].join('\n')
      );
      execSync('git add src/lib/readinessManifest.ts', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- src/lib/readinessManifest.ts', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      fs.writeFileSync(path.join(tempDir, '.nvmrc'), '20\n');
      execSync('git add .nvmrc', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- .nvmrc', { cwd: tempDir, stdio: 'ignore' });

      fs.writeFileSync(path.join(tempDir, '.node-version'), '20\n');
      execSync('git add .node-version', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- .node-version', { cwd: tempDir, stdio: 'ignore' });

      fs.writeFileSync(path.join(tempDir, '.npmrc'), 'engine-strict=true\n');
      execSync('git add .npmrc', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- .npmrc', { cwd: tempDir, stdio: 'ignore' });

      fs.writeFileSync(
        path.join(tempDir, 'next.config.ts'),
        "const nextConfig = { output: 'standalone' };\nexport default nextConfig;\n"
      );
      execSync('git add next.config.ts', { cwd: tempDir, stdio: 'ignore' });
      expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
      execSync('git checkout HEAD -- next.config.ts', { cwd: tempDir, stdio: 'ignore' });

      // E. Committing an auto-fixable CRLF TypeScript file updates HEAD and the CRLF working-tree file cleanly on full and partial stages
      const crlfFilePath = path.join(tempDir, 'src', 'lib', 'crlfFix.ts');
      fs.writeFileSync(
        crlfFilePath,
        'export const firstValue = "needs-single-quotes"\r\nexport const secondValue = 1;\r\n'
      );
      execSync('git add src/lib/crlfFix.ts', { cwd: tempDir, stdio: 'ignore' });

      const fullCrlfRes = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
      expect(fullCrlfRes.status).toBe(0);
      execSync('git commit -m "Commit full-stage CRLF auto-fixed file"', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      expect(execSync('git show HEAD:src/lib/crlfFix.ts', { cwd: tempDir, encoding: 'utf-8' })).toBe(
        "export const firstValue = 'needs-single-quotes';\nexport const secondValue = 1;\n"
      );
      expect(fs.readFileSync(crlfFilePath, 'utf-8')).toBe(
        "export const firstValue = 'needs-single-quotes';\r\nexport const secondValue = 1;\r\n"
      );
      expect(
        execSync('git status --porcelain -- src/lib/crlfFix.ts', {
          cwd: tempDir,
          encoding: 'utf-8',
        }).trim()
      ).toBe('');

      // Partial stage CRLF: stage auto-fixable edit on line 1, keep unstaged edit on line 2
      fs.writeFileSync(
        crlfFilePath,
        'export const firstValue = "updated-double-quotes"\r\nexport const secondValue = 1;\r\n'
      );
      execSync('git add src/lib/crlfFix.ts', { cwd: tempDir, stdio: 'ignore' });
      fs.writeFileSync(
        crlfFilePath,
        'export const firstValue = "updated-double-quotes"\r\nexport const secondValue = 42;\r\n'
      );

      const partialCrlfRes = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
      expect(partialCrlfRes.status).toBe(0);
      execSync('git commit -m "Commit partial-stage CRLF auto-fixed file"', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      expect(execSync('git show HEAD:src/lib/crlfFix.ts', { cwd: tempDir, encoding: 'utf-8' })).toBe(
        "export const firstValue = 'updated-double-quotes';\nexport const secondValue = 1;\n"
      );
      expect(fs.readFileSync(crlfFilePath, 'utf-8')).toBe(
        "export const firstValue = 'updated-double-quotes';\r\nexport const secondValue = 42;\r\n"
      );
    }, 60000);

    it('removes the temporary snapshot directory on SIGINT, SIGTERM, and SIGHUP', async () => {
      fs.writeFileSync(path.join(tempDir, 'partial.ts'), 'export const alpha = 77;\n');
      execSync('git add partial.ts', { cwd: tempDir, stdio: 'ignore' });

      for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
        const markerPath = path.join(tempDir, `.snapshot-${sig}.txt`);
        const child = spawn(process.execPath, [PRE_COMMIT_PATH], {
          cwd: tempDir,
          env: {
            ...process.env,
            USE_REAL_LINT_STAGED: '1',
            SLOW_LINT_TASK_MS: '8000',
            SNAPSHOT_MARKER_FILE: markerPath,
            PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          },
          stdio: 'ignore',
        });

        const snapshotCwd = await new Promise<string>((resolve, reject) => {
          const deadline = Date.now() + 5000;
          const poll = () => {
            if (fs.existsSync(markerPath)) {
              const recorded = fs.readFileSync(markerPath, 'utf-8').trim();
              if (recorded) {
                resolve(recorded);
                return;
              }
            }
            if (Date.now() > deadline) {
              reject(new Error(`Timed out waiting for snapshot marker before ${sig}`));
              return;
            }
            setTimeout(poll, 25);
          };
          poll();
        });

        const tempBaseDir = path.dirname(snapshotCwd);
        expect(fs.existsSync(tempBaseDir)).toBe(true);

        child.kill(sig);
        const code = await new Promise<number | null>((resolve) => {
          child.on('close', (exitCode) => resolve(exitCode));
        });
        expect(code).not.toBe(0);
        expect(fs.existsSync(tempBaseDir)).toBe(false);
        fs.unlinkSync(markerPath);
      }
    });
  });

  describe('.githooks/pre-push', () => {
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

      expect(staticSteps).toHaveLength(16);
      for (const step of staticSteps) {
        expect(typeof step.script).toBe('string');
        expect(step.script.length).toBeGreaterThan(0);
        expect(prePushSteps.some((candidate) => candidate.script === step.script)).toBe(true);
      }
      expect(staticSteps.some((step) => step.script === 'check:prose')).toBe(true);
      expect(staticSteps.some((step) => step.script === 'check:scripts')).toBe(true);
      expect(prePushSteps.some((step) => step.script === 'check:audit')).toBe(true);
    });

    it('passes in place when HEAD and tracked files match the pushed commit, executing all eighteen standard checks in parallel', () => {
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
      fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'non-manifest fail-fast check\n');
      execSync('git add notes.txt && git commit -m "Update notes before fail-fast check"', {
        cwd: tempDir,
        stdio: 'ignore',
      });

      const startTime = Date.now();
      const result = runHook(PRE_PUSH_PATH, {
        PRE_PUSH_CONCURRENCY: '2',
        SLOW_CHECK_SCRIPT: 'typecheck',
        SLOW_CHECK_DELAY_MS: '5000',
        FAIL_CHECK_SCRIPT: 'lint',
      });
      const elapsedMs = Date.now() - startTime;

      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain(
        'Pre-push check failed: ESLint Code Linting failed.'
      );
      expect(elapsedMs).toBeLessThan(4000);

      const executed = fs.readFileSync(logFile, 'utf-8').trim().split('\n');
      expect(executed).toContain('npm:lint');
      expect(executed).not.toContain('npm:check:doc-sync');
    });

    it('terminates detached worker processes and removes ephemeral worktrees on SIGINT, SIGTERM, and SIGHUP', async () => {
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

      const waitForProcessExit = (pid: number, timeoutMs = 3000): Promise<boolean> =>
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
          const workers = await new Promise<Array<{ pid: number; cwd: string; script: string }>>(
            (resolve, reject) => {
              const deadline = Date.now() + 5000;
              const poll = () => {
                if (fs.existsSync(markerPath)) {
                  const lines = fs
                    .readFileSync(markerPath, 'utf-8')
                    .trim()
                    .split(/\r?\n/)
                    .filter(Boolean);
                  if (lines.length >= 2) {
                    resolve(
                      lines.map(
                        (line) => JSON.parse(line) as { pid: number; cwd: string; script: string }
                      )
                    );
                    return;
                  }
                }
                if (Date.now() > deadline) {
                  reject(new Error(`Timed out waiting for pre-push workers before ${sig}`));
                  return;
                }
                setTimeout(poll, 25);
              };
              poll();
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
            child.on('close', (exitCode) => resolve(exitCode));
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
    }, 30000);
  });

  describe('Hook installer and incremental TypeScript configuration', () => {
    it('configures core.hooksPath and 0o755 executable permissions on both hooks outside CI', () => {
      const hookDir = path.join(tempDir, '.githooks');
      const scriptsDir = path.join(tempDir, 'scripts');
      fs.mkdirSync(hookDir, { recursive: true });
      fs.mkdirSync(scriptsDir, { recursive: true });
      fs.copyFileSync(PRE_COMMIT_PATH, path.join(hookDir, 'pre-commit'));
      fs.copyFileSync(PRE_PUSH_PATH, path.join(hookDir, 'pre-push'));
      fs.chmodSync(path.join(hookDir, 'pre-commit'), 0o644);
      fs.chmodSync(path.join(hookDir, 'pre-push'), 0o644);
      fs.copyFileSync(INSTALL_HOOKS_PATH, path.join(scriptsDir, 'install-git-hooks.mjs'));

      const envWithoutCi = { ...process.env };
      delete envWithoutCi.CI;
      delete envWithoutCi.CONTINUOUS_INTEGRATION;

      const res = spawnSync(process.execPath, [path.join(scriptsDir, 'install-git-hooks.mjs')], {
        cwd: tempDir,
        encoding: 'utf-8',
        env: envWithoutCi,
      });
      expect(res.status).toBe(0);

      const hooksPath = execSync('git config --local core.hooksPath', {
        cwd: tempDir,
        encoding: 'utf-8',
      }).trim();
      expect(hooksPath).toBe('.githooks');

      if (process.platform !== 'win32') {
        const preCommitMode = fs.statSync(path.join(hookDir, 'pre-commit')).mode & 0o777;
        const prePushMode = fs.statSync(path.join(hookDir, 'pre-push')).mode & 0o777;
        expect(preCommitMode).toBe(0o755);
        expect(prePushMode).toBe(0o755);
      }

      // CI=false and CI=0 still configure core.hooksPath to .githooks, while CI=true skips
      for (const falsyCi of ['false', '0']) {
        execSync('git config --local --unset core.hooksPath', { cwd: tempDir, stdio: 'ignore' });
        const falsyRes = spawnSync(
          process.execPath,
          [path.join(scriptsDir, 'install-git-hooks.mjs')],
          {
            cwd: tempDir,
            encoding: 'utf-8',
            env: { ...envWithoutCi, CI: falsyCi, CONTINUOUS_INTEGRATION: falsyCi },
          }
        );
        expect(falsyRes.status).toBe(0);
        expect(
          execSync('git config --local core.hooksPath', { cwd: tempDir, encoding: 'utf-8' }).trim()
        ).toBe('.githooks');
      }

      execSync('git config --local --unset core.hooksPath', { cwd: tempDir, stdio: 'ignore' });
      const trueCiRes = spawnSync(
        process.execPath,
        [path.join(scriptsDir, 'install-git-hooks.mjs')],
        {
          cwd: tempDir,
          encoding: 'utf-8',
          env: { ...envWithoutCi, CI: 'true' },
        }
      );
      expect(trueCiRes.status).toBe(0);
      expect(() =>
        execSync('git config --local core.hooksPath', { cwd: tempDir, stdio: 'ignore' })
      ).toThrow();

      // Locked .git/config fails with exit 1 instead of silently returning 0
      const configLockPath = path.join(tempDir, '.git', 'config.lock');
      fs.writeFileSync(configLockPath, 'locked\n', 'utf-8');
      try {
        const lockedRes = spawnSync(
          process.execPath,
          [path.join(scriptsDir, 'install-git-hooks.mjs')],
          {
            cwd: tempDir,
            encoding: 'utf-8',
            env: envWithoutCi,
          }
        );
        expect(lockedRes.status).toBe(1);
      } finally {
        fs.rmSync(configLockPath, { force: true });
      }
    });

    it('enables incremental caching with distinct tsBuildInfoFile paths across all 5 TypeScript suites', () => {
      const rootTsconfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.json'), 'utf-8'));
      const buildTsconfig = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.build.json'), 'utf-8')
      );
      const testTsconfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.test.json'), 'utf-8'));
      const e2eTsconfig = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.e2e.json'), 'utf-8'));
      const scriptsTsconfig = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'tsconfig.scripts.json'), 'utf-8')
      );
      const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf-8');

      expect(rootTsconfig.compilerOptions.incremental).toBe(true);
      expect(buildTsconfig.compilerOptions.incremental).toBe(true);
      expect(testTsconfig.compilerOptions.incremental).toBe(true);
      expect(e2eTsconfig.compilerOptions.incremental).toBe(true);
      expect(scriptsTsconfig.compilerOptions.incremental).toBe(true);

      const buildInfoFiles = [
        rootTsconfig.compilerOptions.tsBuildInfoFile ?? './tsconfig.tsbuildinfo',
        buildTsconfig.compilerOptions.tsBuildInfoFile,
        testTsconfig.compilerOptions.tsBuildInfoFile,
        e2eTsconfig.compilerOptions.tsBuildInfoFile,
        scriptsTsconfig.compilerOptions.tsBuildInfoFile,
      ];
      expect(buildInfoFiles.every((entry) => typeof entry === 'string' && entry.endsWith('.tsbuildinfo'))).toBe(
        true
      );
      expect(new Set(buildInfoFiles.map((entry) => path.normalize(entry))).size).toBe(5);
      expect(gitignore).toContain('*.tsbuildinfo');
    });
  });

  describe('Real content-hashed typecheck, next typegen, and pre-push regressions', () => {
    const RUN_TYPECHECK_PATH = path.join(REPO_ROOT, 'scripts', 'quality', 'run-typecheck.mjs');
    let realRepoDir: string;
    let realHookBinDir: string;

    function writeMinimalRepoConfigs(dir: string): void {
      fs.mkdirSync(path.join(dir, 'src', 'app'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'e2e'), { recursive: true });

      fs.writeFileSync(
        path.join(dir, '.gitignore'),
        [
          '.hook-bin/',
          'node_modules',
          '.next',
          'next-env.d.ts',
          '*.tsbuildinfo',
          '.eslintcache',
          '',
        ].join('\n')
      );

      const runTypecheckCmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(RUN_TYPECHECK_PATH)}`;
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify(
          {
            name: 'real-typecheck-fixture',
            private: true,
            scripts: {
              typecheck: runTypecheckCmd,
              'type-check': runTypecheckCmd,
              lint: 'node -e "process.exit(0)"',
              'lint:unused': 'node -e "process.exit(0)"',
              'check:env-docs': 'node -e "process.exit(0)"',
              'check:runbooks': 'node -e "process.exit(0)"',
              'check:setup-guides': 'node -e "process.exit(0)"',
              'check:identifiers': 'node -e "process.exit(0)"',
              'check:action-pins': 'node -e "process.exit(0)"',
              'check:issue-templates': 'node -e "process.exit(0)"',
              'check:standalone': 'node -e "process.exit(0)"',
              'check:links': 'node -e "process.exit(0)"',
              'check:spec-contracts': 'node -e "process.exit(0)"',
              'check:prisma': 'node -e "process.exit(0)"',
              'lint:migrations': 'node -e "process.exit(0)"',
              'check:version-parity': 'node -e "process.exit(0)"',
              'check:runtime-eol': 'node -e "process.exit(0)"',
              'check:doc-sync': 'node -e "process.exit(0)"',
              'check:audit': 'node -e "process.exit(0)"',
            },
          },
          null,
          2
        ) + '\n'
      );

      fs.writeFileSync(
        path.join(dir, 'next.config.ts'),
        'const nextConfig = {};\nexport default nextConfig;\n'
      );
      fs.writeFileSync(
        path.join(dir, 'src', 'proxy.ts'),
        'export function proxy(): undefined {\n  return undefined;\n}\n'
      );
      fs.writeFileSync(
        path.join(dir, 'src', 'app', 'layout.tsx'),
        "import type { ReactNode } from 'react';\nexport default function RootLayout({ children }: { children: ReactNode }): ReactNode {\n  return children;\n}\n"
      );
      fs.writeFileSync(
        path.join(dir, 'src', 'app', 'page.tsx'),
        'export default function HomePage(): null {\n  return null;\n}\n'
      );
      fs.writeFileSync(path.join(dir, 'scripts', 'helper.ts'), 'export const scriptOk = true;\n');
      fs.writeFileSync(path.join(dir, 'e2e', 'smoke.ts'), 'export const e2eOk = true;\n');
      fs.writeFileSync(path.join(dir, 'src', 'unit.test.ts'), 'export const testOk = true;\n');

      const sharedCompilerOptions = {
        target: 'ES2022',
        lib: ['dom', 'esnext'],
        allowJs: true,
        strict: true,
        noEmit: true,
        esModuleInterop: true,
        module: 'esnext',
        moduleResolution: 'bundler',
        resolveJsonModule: true,
        isolatedModules: true,
        jsx: 'react-jsx',
        incremental: true,
        skipLibCheck: true,
        types: ['node'],
        plugins: [{ name: 'next' }],
      };

      fs.writeFileSync(
        path.join(dir, 'tsconfig.json'),
        JSON.stringify(
          {
            compilerOptions: sharedCompilerOptions,
            include: [
              'next-env.d.ts',
              '*.ts',
              'src/**/*.d.ts',
              '.next/types/**/*.ts',
              '.next/dev/types/**/*.ts',
            ],
            exclude: ['node_modules', 'scripts', 'e2e', '**/*.test.ts'],
          },
          null,
          2
        ) + '\n'
      );
      fs.writeFileSync(
        path.join(dir, 'tsconfig.build.json'),
        JSON.stringify(
          {
            extends: './tsconfig.json',
            compilerOptions: {
              incremental: true,
              tsBuildInfoFile: './tsconfig.build.tsbuildinfo',
            },
            include: ['next-env.d.ts', 'src/**/*.ts', 'src/**/*.tsx', '.next/types/**/*.ts'],
            exclude: ['node_modules', 'scripts', 'e2e', '**/*.test.ts'],
          },
          null,
          2
        ) + '\n'
      );
      fs.writeFileSync(
        path.join(dir, 'tsconfig.scripts.json'),
        JSON.stringify(
          {
            extends: './tsconfig.json',
            compilerOptions: {
              incremental: true,
              tsBuildInfoFile: './tsconfig.scripts.tsbuildinfo',
            },
            include: ['scripts/**/*.ts'],
            exclude: ['node_modules'],
          },
          null,
          2
        ) + '\n'
      );
      fs.writeFileSync(
        path.join(dir, 'tsconfig.e2e.json'),
        JSON.stringify(
          {
            extends: './tsconfig.json',
            compilerOptions: {
              incremental: true,
              tsBuildInfoFile: './tsconfig.e2e.tsbuildinfo',
            },
            include: ['e2e/**/*.ts'],
            exclude: ['node_modules'],
          },
          null,
          2
        ) + '\n'
      );
      fs.writeFileSync(
        path.join(dir, 'tsconfig.test.json'),
        JSON.stringify(
          {
            extends: './tsconfig.json',
            compilerOptions: {
              incremental: true,
              tsBuildInfoFile: './tsconfig.test.tsbuildinfo',
            },
            include: ['next-env.d.ts', 'src/**/*.test.ts'],
            exclude: ['node_modules'],
          },
          null,
          2
        ) + '\n'
      );
    }

    function runNpmTypecheck(cwd = realRepoDir) {
      return spawnSync('npm', ['run', 'typecheck'], {
        cwd,
        encoding: 'utf-8',
        env: process.env,
      });
    }

    function runRealPrePush(extraEnv: Record<string, string> = {}) {
      const headSha = execSync('git rev-parse HEAD', {
        cwd: realRepoDir,
        encoding: 'utf-8',
      }).trim();
      const parentRes = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD^'], {
        cwd: realRepoDir,
        encoding: 'utf-8',
      });
      const remoteSha = parentRes.status === 0 ? parentRes.stdout.trim() : ZERO_SHA;
      return spawnSync(process.execPath, [PRE_PUSH_PATH], {
        cwd: realRepoDir,
        encoding: 'utf-8',
        input: `refs/heads/main ${headSha} refs/heads/main ${remoteSha}\n`,
        env: {
          ...process.env,
          PRE_PUSH_CONCURRENCY: '2',
          ...extraEnv,
          PATH: `${realHookBinDir}${path.delimiter}${process.env.PATH ?? ''}`,
        },
      });
    }

    beforeEach(() => {
      realRepoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'real-typecheck-hook-'));
      realHookBinDir = path.join(realRepoDir, '.hook-bin');
      fs.mkdirSync(realHookBinDir, { recursive: true });

      // Fast npm shim for pre-push that runs real run-typecheck.mjs for type-check/typecheck and exits 0 for unrelated checks
      const fastNpmShim = path.join(realHookBinDir, 'npm');
      fs.writeFileSync(
        fastNpmShim,
        `#!/usr/bin/env node
const { spawnSync } = require('child_process');
const args = process.argv.slice(2);
if (args[0] === 'run' && (args[1] === 'type-check' || args[1] === 'typecheck')) {
  const res = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(RUN_TYPECHECK_PATH)}], {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: process.env,
  });
  process.exit(res.status ?? 1);
}
process.exit(0);
`
      );
      fs.chmodSync(fastNpmShim, 0o755);

      writeMinimalRepoConfigs(realRepoDir);
      fs.symlinkSync(
        path.join(REPO_ROOT, 'node_modules'),
        path.join(realRepoDir, 'node_modules'),
        process.platform === 'win32' ? 'junction' : 'dir'
      );

      execSync('git init -b main', { cwd: realRepoDir, stdio: 'ignore' });
      execSync('git config user.name "Test Runner"', { cwd: realRepoDir, stdio: 'ignore' });
      execSync('git config user.email "test@example.com"', { cwd: realRepoDir, stdio: 'ignore' });
      execSync('git add . && git commit -m "Initial baseline"', {
        cwd: realRepoDir,
        stdio: 'ignore',
      });
    });

    afterEach(() => {
      fs.rmSync(realRepoDir, { recursive: true, force: true });
    });

    it(
      'fails in .githooks/pre-push on a committed TS2322 error when unstaged edits trigger detached worktree hydration over warm .tsbuildinfo',
      () => {
        const targetFile = path.join(realRepoDir, 'src', 'checked.ts');
        fs.writeFileSync(targetFile, "export const brokenCount: number = 'not-a-number';\n");
        execSync('git add src/checked.ts && git commit -m "Commit TS2322 error"', {
          cwd: realRepoDir,
          stdio: 'ignore',
        });

        // Unstaged fix in working tree + warm passing .tsbuildinfo with newer mtime
        const unstagedCleanFix = 'export const brokenCount: number = 42;\n';
        fs.writeFileSync(targetFile, unstagedCleanFix);
        const warmCheck = runNpmTypecheck();
        expect(warmCheck.status).toBe(0);

        const futureTime = new Date(Date.now() + 60_000);
        for (const entry of fs.readdirSync(realRepoDir)) {
          if (entry.endsWith('.tsbuildinfo')) {
            fs.utimesSync(path.join(realRepoDir, entry), futureTime, futureTime);
          }
        }

        const pushRes = runRealPrePush();
        const combined = `${pushRes.stdout}\n${pushRes.stderr}`;
        expect(pushRes.status).not.toBe(0);
        expect(combined).toContain('ephemeral Git worktree');
        expect(combined).toContain('TS2322');

        // Unstaged working tree fix remains intact
        expect(fs.readFileSync(targetFile, 'utf-8')).toBe(unstagedCleanFix);
      },
      60_000
    );

    it(
      'fails in npm run typecheck on a TS2322 edit saved while a prior npm run typecheck run is active',
      async () => {
        const targetFile = path.join(realRepoDir, 'src', 'concurrent.ts');
        fs.writeFileSync(targetFile, 'export const liveCount: number = 1;\n');
        expect(runNpmTypecheck().status).toBe(0);

        const { runTypecheck } = await import('../../scripts/quality/run-typecheck.mjs');
        let midRunSaved = false;
        const activeRun = await runTypecheck({
          cwd: realRepoDir,
          onAfterProjectCheck: (projectPath: string) => {
            if (projectPath === 'tsconfig.build.json' && !midRunSaved) {
              midRunSaved = true;
              fs.writeFileSync(targetFile, "export const liveCount: number = 'race-ts2322';\n");
              // Backdate file mtime behind .tsbuildinfo to simulate same-tick/prior-tick editor save during active run
              const pastTime = new Date(Date.now() - 10_000);
              fs.utimesSync(targetFile, pastTime, pastTime);
            }
          },
        });
        expect(activeRun.ok).toBe(true);
        expect(midRunSaved).toBe(true);

        const secondRun = runNpmTypecheck();
        const combined = `${secondRun.stdout}\n${secondRun.stderr}`;
        expect(secondRun.status).not.toBe(0);
        expect(combined).toContain('TS2322');
      },
      60_000
    );

    it(
      'fails with TS2344 in both npm run typecheck and .githooks/pre-push on a new route handler with an invalid signature, and exits 0 after deleting a committed route without manual .next/types cleanup',
      () => {
        // Warm initial route types and tsbuildinfo caches
        expect(runNpmTypecheck().status).toBe(0);
        expect(
          fs.existsSync(path.join(realRepoDir, '.next', 'types', '.route-manifest.json'))
        ).toBe(true);

        // 1. Add a new route handler with an invalid signature while prior .next/types exists
        const invalidRouteFile = path.join(realRepoDir, 'src', 'app', 'api', 'bad-sig', 'route.ts');
        fs.mkdirSync(path.dirname(invalidRouteFile), { recursive: true });
        fs.writeFileSync(
          invalidRouteFile,
          'export function GET(invalidArg: number): number {\n  return invalidArg;\n}\n'
        );
        execSync('git add src/app/api/bad-sig/route.ts && git commit -m "Add invalid route"', {
          cwd: realRepoDir,
          stdio: 'ignore',
        });

        const invalidTypecheck = runNpmTypecheck();
        expect(invalidTypecheck.status).not.toBe(0);
        expect(`${invalidTypecheck.stdout}\n${invalidTypecheck.stderr}`).toContain('TS2344');

        const invalidPrePush = runRealPrePush();
        expect(invalidPrePush.status).not.toBe(0);
        expect(`${invalidPrePush.stdout}\n${invalidPrePush.stderr}`).toContain('TS2344');

        // 2. Replace with a valid route handler and commit
        fs.writeFileSync(
          invalidRouteFile,
          'export async function GET(): Promise<Response> {\n  return Response.json({ ok: true });\n}\n'
        );
        execSync('git add src/app/api/bad-sig/route.ts && git commit -m "Fix route signature"', {
          cwd: realRepoDir,
          stdio: 'ignore',
        });
        expect(runNpmTypecheck().status).toBe(0);
        expect(
          fs.readFileSync(path.join(realRepoDir, '.next', 'types', 'validator.ts'), 'utf-8')
        ).toContain('bad-sig/route');

        // 3. Delete the committed route WITHOUT manually cleaning .next/types
        fs.rmSync(path.dirname(invalidRouteFile), { recursive: true, force: true });
        execSync('git add -A && git commit -m "Delete committed route"', {
          cwd: realRepoDir,
          stdio: 'ignore',
        });

        // Also place an unstaged note so .githooks/pre-push exercises detached worktree hydration first
        fs.writeFileSync(path.join(realRepoDir, 'unstaged-note.txt'), 'trigger worktree\n');
        const deletePrePush = runRealPrePush();
        expect(deletePrePush.status).toBe(0);
        expect(deletePrePush.stdout).toContain('ephemeral Git worktree');
        fs.unlinkSync(path.join(realRepoDir, 'unstaged-note.txt'));

        // And npm run typecheck in the main workspace also cleans stale .next/types and exits 0
        const deleteTypecheck = runNpmTypecheck();
        expect(deleteTypecheck.status).toBe(0);
        expect(
          fs.readFileSync(path.join(realRepoDir, '.next', 'types', 'validator.ts'), 'utf-8')
        ).not.toContain('bad-sig/route');
      },
      90_000
    );

    it(
      'runs .githooks/pre-push in a detached worktree and fails with TS2307 when a commit imports an untracked local file',
      () => {
        expect(runNpmTypecheck().status).toBe(0);

        // Unstaged, non-ignored untracked helper file present on disk
        const untrackedFile = path.join(realRepoDir, 'src', 'untracked-local.ts');
        fs.writeFileSync(untrackedFile, 'export const localOnlySecret = 99;\n');

        // Commit a tracked file that imports the untracked file without staging the untracked file
        const consumerFile = path.join(realRepoDir, 'src', 'consumer.ts');
        fs.writeFileSync(
          consumerFile,
          "import { localOnlySecret } from './untracked-local';\nexport const exportedSecret = localOnlySecret;\n"
        );
        execSync('git add src/consumer.ts && git commit -m "Import untracked file"', {
          cwd: realRepoDir,
          stdio: 'ignore',
        });

        const pushRes = runRealPrePush();
        const combined = `${pushRes.stdout}\n${pushRes.stderr}`;
        expect(pushRes.status).not.toBe(0);
        expect(combined).toContain('ephemeral Git worktree');
        expect(combined).toContain('TS2307');

        // Untracked local file is preserved untouched
        expect(fs.readFileSync(untrackedFile, 'utf-8')).toBe(
          'export const localOnlySecret = 99;\n'
        );
      },
      60_000
    );
  });
});
