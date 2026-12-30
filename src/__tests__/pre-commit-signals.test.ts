import { execSync, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  createGitHooksTestRepo,
  type GitHooksTestRepo,
  PRE_COMMIT_PATH,
  waitForConditionOrChildExit,
} from '@/testing/gitHooksTestHarness';

describe('.githooks/pre-commit signal cleanup', () => {
  let repo: GitHooksTestRepo;

  beforeEach(() => {
    repo = createGitHooksTestRepo();
  });

  afterEach(() => {
    repo.cleanup();
  });

  it('removes the temporary snapshot directory on SIGINT, SIGTERM, and SIGHUP', async () => {
    const { tempDir, binDir } = repo;
    fs.writeFileSync(path.join(tempDir, 'partial.ts'), 'export const alpha = 77;\n');
    execSync('git add partial.ts', { cwd: tempDir, stdio: 'ignore' });

    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      const markerPath = path.join(tempDir, `.snapshot-${sig}.txt`);
      const child = spawn(process.execPath, [PRE_COMMIT_PATH], {
        cwd: tempDir,
        env: {
          ...process.env,
          USE_REAL_LINT_STAGED: '1',
          SLOW_LINT_TASK_MS: '20000',
          SNAPSHOT_MARKER_FILE: markerPath,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
        },
        stdio: 'ignore',
      });

      try {
        const snapshotCwd = await waitForConditionOrChildExit(
          child,
          () => {
            if (!fs.existsSync(markerPath)) {
              return null;
            }
            const recorded = fs.readFileSync(markerPath, 'utf-8').trim();
            return recorded.length > 0 ? recorded : null;
          },
          {
            timeoutMs: 15000,
            description: `snapshot marker before ${sig}`,
          }
        );

        const tempBaseDir = path.dirname(snapshotCwd);
        expect(fs.existsSync(tempBaseDir)).toBe(true);

        child.kill(sig);
        const code = await new Promise<number | null>((resolve) => {
          child.once('close', (exitCode) => resolve(exitCode));
        });
        expect(code).not.toBe(0);
        expect(fs.existsSync(tempBaseDir)).toBe(false);
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore already-exited child process
          }
        }
        if (fs.existsSync(markerPath)) {
          fs.unlinkSync(markerPath);
        }
      }
    }
  }, 45000);
});
