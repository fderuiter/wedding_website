import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const CHECK_SCRIPTS_PATH = path.join(REPO_ROOT, 'scripts', 'check-scripts.mjs');

function createIsolatedPathWithout(excludedNames: string[]): {
  binDir: string;
  cleanup: () => void;
} {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-scripts-bin-'));
  const excluded = new Set(excludedNames);
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);

  for (const tool of ['git', 'bash', 'sh', 'python3', 'shellcheck', 'ruff']) {
    if (excluded.has(tool)) {
      continue;
    }
    if (tool === 'python3') {
      const pyExec = spawnSync('python3', ['-c', 'import sys; print(sys.executable)'], {
        encoding: 'utf8',
      });
      const realPython = pyExec.status === 0 ? pyExec.stdout.trim() : '';
      if (realPython && fs.existsSync(realPython)) {
        fs.symlinkSync(realPython, path.join(binDir, 'python3'));
        continue;
      }
    }
    for (const dir of pathDirs) {
      const candidate = path.join(dir, tool);
      if (fs.existsSync(candidate)) {
        try {
          fs.symlinkSync(candidate, path.join(binDir, tool));
          break;
        } catch {
          // Ignore already-linked entries
        }
      }
    }
  }

  return {
    binDir,
    cleanup: () => fs.rmSync(binDir, { recursive: true, force: true }),
  };
}

describe('scripts/check-scripts.mjs', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-scripts-test-'));
    execSync('git init', { cwd: tempDir, stdio: 'ignore' });
    execSync('git config user.email "test@example.com"', { cwd: tempDir, stdio: 'ignore' });
    execSync('git config user.name "Test User"', { cwd: tempDir, stdio: 'ignore' });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function runChecker(
    args: string[],
    envOverrides: Record<string, string | undefined> = {}
  ) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.CI;
    for (const [key, value] of Object.entries(envOverrides)) {
      if (value === undefined) {
        delete env[key];
      } else {
        env[key] = value;
      }
    }
    return spawnSync(process.execPath, [CHECK_SCRIPTS_PATH, ...args], {
      cwd: tempDir,
      encoding: 'utf8',
      env,
    });
  }

  it('validates tracked bash, POSIX sh, and Python scripts with local fallback when linters are absent and creates zero cache artifacts', () => {
    fs.writeFileSync(
      path.join(tempDir, 'bash-ok.sh'),
      '#!/usr/bin/env bash\nset -euo pipefail\necho "hello"\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'posix-ok.sh'),
      '#!/bin/sh\nset -eu\necho "posix"\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'ok.py'),
      'def greet(name: str) -> str:\n    return f"hello {name}"\n'
    );
    execSync('git add .', { cwd: tempDir, stdio: 'ignore' });

    const isolated = createIsolatedPathWithout(['shellcheck', 'ruff']);
    try {
      const result = runChecker([], { PATH: isolated.binDir });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('shellcheck not found on PATH');
      expect(result.stdout).toContain('ruff not found on PATH');
      expect(result.stdout).toContain('Script checks passed (2 shell scripts, 1 Python script).');
      expect(fs.existsSync(path.join(tempDir, '__pycache__'))).toBe(false);
      expect(fs.existsSync(path.join(tempDir, '.ruff_cache'))).toBe(false);
    } finally {
      isolated.cleanup();
    }
  });

  it('fails closed in --strict mode or when CI=true if shellcheck or ruff is missing', () => {
    fs.writeFileSync(path.join(tempDir, 'ok.sh'), '#!/usr/bin/env bash\necho "ok"\n');
    fs.writeFileSync(path.join(tempDir, 'ok.py'), 'print("ok")\n');
    execSync('git add .', { cwd: tempDir, stdio: 'ignore' });

    const isolated = createIsolatedPathWithout(['shellcheck', 'ruff']);
    try {
      const strictFlagResult = runChecker(['--strict'], { PATH: isolated.binDir });
      expect(strictFlagResult.status).toBe(1);
      expect(strictFlagResult.stderr).toContain('Strict mode requires "shellcheck" on PATH');
      expect(strictFlagResult.stderr).toContain('Strict mode requires "ruff" on PATH');

      const ciEnvResult = runChecker([], { PATH: isolated.binDir, CI: 'true' });
      expect(ciEnvResult.status).toBe(1);
      expect(ciEnvResult.stderr).toContain('Strict mode requires "shellcheck" on PATH');
      expect(ciEnvResult.stderr).toContain('Strict mode requires "ruff" on PATH');
    } finally {
      isolated.cleanup();
    }
  });

  it('detects shell syntax errors (including bashisms in #!/bin/sh scripts) and Python syntax errors', () => {
    fs.writeFileSync(
      path.join(tempDir, 'bad-posix.sh'),
      '#!/bin/sh\nif [ "a" = "a" ]; then\n  echo "unterminated"\n'
    );
    fs.writeFileSync(path.join(tempDir, 'bad.py'), 'def broken(:\n    pass\n');

    const isolated = createIsolatedPathWithout(['shellcheck', 'ruff']);
    try {
      const shResult = runChecker(['bad-posix.sh'], { PATH: isolated.binDir });
      expect(shResult.status).toBe(1);
      expect(shResult.stderr).toContain('Shell syntax check failed (sh -n) for bad-posix.sh');

      const pyResult = runChecker(['bad.py'], { PATH: isolated.binDir });
      expect(pyResult.status).toBe(1);
      expect(pyResult.stderr).toContain('Python syntax check failed (python3 -B)');
      expect(fs.existsSync(path.join(tempDir, '__pycache__'))).toBe(false);
    } finally {
      isolated.cleanup();
    }
  });

  it('exits 0 cleanly when explicit file paths are deleted or non-script files', () => {
    const result = runChecker(['deleted-script.sh', 'deleted-script.py']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('No existing shell or Python scripts to check.');
  });
});
