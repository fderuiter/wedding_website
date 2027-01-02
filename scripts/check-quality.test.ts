import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  cleanupStaticExportOutDir,
  isSerialHeavyStep,
  main,
  prePushSteps,
  resolveQualitySteps,
  runQualityChecks,
  staticSteps,
  steps,
  type Step,
} from './check-quality';

describe('check-quality', () => {
  let tempDir: string;
  let mockExit: jest.SpyInstance;
  let mockConsoleLog: jest.SpyInstance;
  let mockConsoleError: jest.SpyInstance;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-quality-test-'));
    mockExit = jest.spyOn(process, 'exit').mockImplementation((code?: string | number | null | undefined) => {
      throw new Error(`process.exit: ${code}`);
    });
    mockConsoleLog = jest.spyOn(console, 'log').mockImplementation(() => {});
    mockConsoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    mockExit.mockRestore();
    mockConsoleLog.mockRestore();
    mockConsoleError.mockRestore();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('orders Build Static Storybook Showcase and Build Static HTML Showcase after docs:build and before npm run test:cov', () => {
    const runbooksIdx = steps.findIndex((s) => s.command === 'npx tsx scripts/verify-deployment-runbooks.ts');
    const setupGuidesIdx = steps.findIndex((s) => s.command === 'npm run check:setup-guides');
    const docsIdx = steps.findIndex((s) => s.command === 'npm run docs:build');
    const storybookIdx = steps.findIndex((s) => s.command === 'npm run build-storybook');
    const exportIdx = steps.findIndex((s) => s.command === 'npm run build:export');
    const testIdx = steps.findIndex((s) => s.command === 'npm run test:cov');

    expect(runbooksIdx).toBeGreaterThanOrEqual(0);
    expect(runbooksIdx).toBeLessThan(docsIdx);
    expect(setupGuidesIdx).toBeGreaterThanOrEqual(0);
    expect(setupGuidesIdx).toBeLessThan(docsIdx);
    expect(docsIdx).toBeGreaterThanOrEqual(0);
    expect(storybookIdx).toBe(docsIdx + 1);
    expect(exportIdx).toBe(storybookIdx + 1);
    expect(testIdx).toBe(exportIdx + 1);
    expect(steps[storybookIdx].remediation).toContain('npm run build-storybook');
    expect(steps[exportIdx].remediation).toContain('npm run build:export');

    const docSyncStep = steps.find((s) => s.name === 'Verify Documentation Synchronization');
    expect(docSyncStep).toBeDefined();
    expect(docSyncStep?.remediation).toContain('FEATURE_MODULES.md');
  });

  it('prints remediation text, deletes partial storybook-static output, and exits 1 when build-storybook fails', () => {
    const partialStaticDir = path.join(tempDir, 'storybook-static');
    fs.mkdirSync(partialStaticDir, { recursive: true });
    fs.writeFileSync(path.join(partialStaticDir, 'iframe.html'), '<html>partial</html>');

    const executedCommands: string[] = [];

    expect(() => {
      main({
        cwd: tempDir,
        execCommand: (command) => {
          executedCommands.push(command);
          if (command === 'npm run build-storybook') {
            throw new Error('Webpack compilation failed');
          }
        },
      });
    }).toThrow('process.exit: 1');

    expect(fs.existsSync(partialStaticDir)).toBe(false);
    expect(executedCommands).toContain('npm run docs:build');
    expect(executedCommands).toContain('npm run build-storybook');
    expect(executedCommands).not.toContain('npm run test:cov');

    const errorOutput = mockConsoleError.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(errorOutput).toContain('Build Static Storybook Showcase FAILED!');
    expect(errorOutput).toContain('ACTIONABLE REMEDIATION:');
    expect(errorOutput).toContain('Storybook static showcase compilation failed.');
  });

  it('prints remediation text, deletes partial out directory, and exits 1 when build:export fails', () => {
    const partialOutDir = path.join(tempDir, 'out');
    fs.mkdirSync(partialOutDir, { recursive: true });
    fs.writeFileSync(path.join(partialOutDir, 'index.html'), '<html>partial export</html>');

    const executedCommands: string[] = [];

    expect(() => {
      main({
        cwd: tempDir,
        execCommand: (command) => {
          executedCommands.push(command);
          if (command === 'npm run build:export') {
            throw new Error('Static export failed');
          }
        },
      });
    }).toThrow('process.exit: 1');

    expect(fs.existsSync(partialOutDir)).toBe(false);
    expect(executedCommands).toContain('npm run build-storybook');
    expect(executedCommands).toContain('npm run build:export');
    expect(executedCommands).not.toContain('npm run test:cov');

    const errorOutput = mockConsoleError.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(errorOutput).toContain('Build Static HTML Showcase FAILED!');
    expect(errorOutput).toContain('ACTIONABLE REMEDIATION:');
    expect(errorOutput).toContain('Static HTML showcase export failed.');

    // Direct helper invocation stays safe when out/ is already absent
    cleanupStaticExportOutDir(tempDir);
    expect(fs.existsSync(partialOutDir)).toBe(false);
  });

  it('exits 0 when all quality check steps succeed', () => {
    expect(() => {
      main({
        cwd: tempDir,
        execCommand: () => {
          // All commands pass
        },
      });
    }).toThrow('process.exit: 0');
  });

  it('configures reusable storybook-build job in .github/workflows/ci.yml, subpath cache/audit in .github/workflows/storybook.yml, and Vite framework in .storybook/main.ts', () => {
    const repoRoot = process.cwd();
    const ciWorkflow = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');
    const storybookWorkflow = fs.readFileSync(
      path.join(repoRoot, '.github', 'workflows', 'storybook.yml'),
      'utf8'
    );
    const storybookMain = fs.readFileSync(path.join(repoRoot, '.storybook', 'main.ts'), 'utf8');

    expect(ciWorkflow).toContain('  storybook-build:\n    needs: [changes]');
    expect(ciWorkflow).toContain('uses: ./.github/workflows/storybook.yml');
    expect(storybookWorkflow).toContain('workflow_call:');
    expect(storybookWorkflow).toContain('storybook_base_path:');
    expect(storybookWorkflow).toContain('workflow_dispatch:');
    expect(storybookWorkflow).toContain('node_modules/.cache/webpack');
    expect(storybookWorkflow).toContain('node_modules/.cache/storybook');
    expect(storybookWorkflow).toContain('steps.base-path.outputs.storybook_base');
    expect(storybookWorkflow).toContain('NEXT_PUBLIC_BASE_PATH: ${{ steps.base-path.outputs.storybook_base }}');
    expect(storybookWorkflow).toContain('run: npm run build-storybook');
    expect(storybookWorkflow).toContain('run: npm run test:e2e:storybook');
    expect(storybookMain).toContain("'@storybook/react-vite'");
    expect(storybookMain).not.toContain('@storybook/react-webpack5');
    expect(storybookMain).toContain('viteFinal:');
    expect(storybookMain).toContain("'@storybook/addon-docs'");
    expect(storybookMain).toContain('NEXT_PUBLIC_BASE_PATH');
    expect(storybookMain).toContain('../public/fonts');
    expect(storybookMain).toContain('../public/mockServiceWorker.js');
    expect(storybookMain).not.toContain("staticDirs: ['../public']");

    const workerScript = fs.readFileSync(path.join(repoRoot, 'public', 'mockServiceWorker.js'), 'utf8');
    const installedMswPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'node_modules', 'msw', 'package.json'), 'utf8'),
    ) as { version: string };
    expect(workerScript).toContain(`const PACKAGE_VERSION = '${installedMswPkg.version}'`);

    expect(ciWorkflow).toContain('  static-export-build:\n    needs: [changes]');
    expect(ciWorkflow).toContain('path: .next-export/cache');
    expect(ciWorkflow).toContain('npm run build:export');
    expect(ciWorkflow).toContain('out/index.html');
  });

  it('shares staticSteps (including check:standalone) across check:static, steps, and .github/workflows/ci.yml', () => {
    const repoRoot = process.cwd();
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const ciWorkflow = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');

    expect(staticSteps.some((s) => s.script === 'check:standalone' || s.command === 'npm run check:standalone')).toBe(
      true
    );
    expect(staticSteps.some((s) => s.script === 'check:version-parity' && s.command === 'npm run check:version-parity')).toBe(
      true
    );
    expect(staticSteps.some((s) => s.script === 'check:runtime-eol' && s.command === 'npm run check:runtime-eol')).toBe(
      true
    );
    expect(pkg.scripts['check:version-parity']).toBe('npx tsx scripts/prepare-release.ts --check');
    expect(pkg.scripts['check:runtime-eol']).toBe('npx tsx scripts/check-runtime-eol.ts');
    expect(pkg.scripts['check:prose']).toBe('python3 scripts/check-doc-prose.py');
    expect(pkg.scripts['lint:markdown']).toBe(
      'markdownlint-cli2 README.md CONTRIBUTING.md SECURITY.md CODE_OF_CONDUCT.md'
    );
    expect(pkg.scripts['check:scripts']).toBe('node scripts/check-scripts.mjs');
    const proseStep = staticSteps.find(
      (s) => s.script === 'check:prose' && s.command === 'npm run check:prose'
    );
    expect(proseStep).toBeDefined();
    expect(proseStep?.remediation).toContain('scripts/check-doc-prose.py');
    const markdownLintStep = staticSteps.find(
      (s) => s.script === 'lint:markdown' && s.command === 'npm run lint:markdown'
    );
    expect(markdownLintStep).toBeDefined();
    expect(markdownLintStep?.remediation).toContain('.markdownlint-cli2.jsonc');
    const scriptsStep = staticSteps.find(
      (s) => s.script === 'check:scripts' && s.command === 'npm run check:scripts'
    );
    expect(scriptsStep).toBeDefined();
    expect(scriptsStep?.remediation).toContain('npm run check:scripts');
    const ruffInstallStepMatch = ciWorkflow.match(
      /- name: Install pinned ruff for Python script linting[\s\S]*?(?=\n {6}- (?:name|uses): |\n {2}[a-zA-Z0-9_-]+:|$)/
    );
    expect(ruffInstallStepMatch).not.toBeNull();
    const ruffInstallStep = ruffInstallStepMatch?.[0] ?? '';
    expect(ruffInstallStep).toMatch(/ruff==\d+\.\d+\.\d+/);
    expect(ruffInstallStep).toContain('--require-hashes');
    expect(ruffInstallStep).toContain('--only-binary=:all:');
    expect(ruffInstallStep).toContain('--no-deps');
    expect(ruffInstallStep).toMatch(/--hash=sha256:[a-f0-9]{64}/);
    const readmeMaintenanceWorkflow = fs.readFileSync(
      path.join(repoRoot, '.github', 'workflows', 'readme-maintenance.yml'),
      'utf8'
    );
    expect(readmeMaintenanceWorkflow).toContain('run: python3 scripts/check-doc-prose.py');
    expect(steps.slice(0, staticSteps.length)).toEqual(staticSteps);
    expect(resolveQualitySteps({ staticOnly: true })).toEqual(staticSteps);
    expect(
      resolveQualitySteps({ staticOnly: true, skipDocSync: true }).some(
        (s) => s.script === 'check:doc-sync'
      )
    ).toBe(false);
    expect(
      resolveQualitySteps({ staticOnly: true, skipActionPins: true }).some(
        (s) => s.script === 'check:action-pins'
      )
    ).toBe(false);
    expect(
      resolveQualitySteps({ staticOnly: true, skipDocSync: true, skipActionPins: true }).some(
        (s) => s.script === 'check:doc-sync' || s.script === 'check:action-pins'
      )
    ).toBe(false);

    expect(pkg.scripts['check:static']).toBe('npx tsx scripts/check-quality.ts --static');
    expect(ciWorkflow).toContain('run: npm run check:static -- --skip-doc-sync --skip-action-pins');
    expect(ciWorkflow).toContain('run: npm run check:action-pins -- --verify-upstream');
    expect(ciWorkflow).toContain('run: npm run check:standalone -- --standalone-only');
  });

  it('includes check:audit in full quality steps before docs:build while keeping staticSteps offline', () => {
    const repoRoot = process.cwd();
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const ciWorkflow = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8');

    expect(staticSteps.some((s) => s.script === 'check:audit' || s.command === 'npm run check:audit')).toBe(
      false
    );

    const auditIdx = steps.findIndex((s) => s.script === 'check:audit' && s.command === 'npm run check:audit');
    const docsIdx = steps.findIndex((s) => s.command === 'npm run docs:build');
    expect(auditIdx).toBeGreaterThanOrEqual(staticSteps.length);
    expect(auditIdx).toBeLessThan(docsIdx);
    expect(steps[auditIdx].remediation).toContain('npm run check:audit');

    expect(pkg.scripts['check:audit']).toBe(
      'npm audit --audit-level=moderate && npm --prefix docker/prisma-cli audit --audit-level=moderate'
    );
    expect(ciWorkflow.match(/run: npm run check:audit/g)?.length).toBe(1);
  });

  it('defines prePushSteps aligned with CI verify checks using --static-only for check:standalone and excluding heavy builds', () => {
    const repoRoot = process.cwd();
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const prePushHook = fs.readFileSync(path.join(repoRoot, '.githooks', 'pre-push'), 'utf8');

    expect(pkg.scripts['check:pre-push']).toBe('npx tsx scripts/check-quality.ts --pre-push');
    expect(prePushHook).toContain('check:pre-push');
    expect(resolveQualitySteps({ prePush: true })).toEqual(prePushSteps);

    const standaloneStep = prePushSteps.find((s) => s.script === 'check:standalone');
    expect(standaloneStep?.command).toBe('npm run check:standalone -- --static-only');

    expect(prePushSteps.map((s) => s.script ?? s.command)).toEqual(
      expect.arrayContaining([
        'typecheck',
        'lint',
        'lint:unused',
        'check:audit',
        'check:doc-sync',
        'lint:markdown',
        'check:scripts',
      ])
    );

    for (const heavyCmd of ['npm run docs:build', 'npm run build-storybook', 'npm run build:export', 'npm run test:cov']) {
      expect(prePushSteps.some((s) => s.command === heavyCmd)).toBe(false);
    }
  });

  it('runs read-only steps via a bounded worker pool and runs heavy build/test steps serially afterward', async () => {
    const customSteps: Step[] = [
      { name: 'Static A', script: 'check:env-docs', command: 'check-a' },
      { name: 'Static B', script: 'check:links', command: 'check-b' },
      { name: 'Static C', script: 'typecheck', command: 'check-c' },
      { name: 'Static D', script: 'lint', command: 'check-d' },
      { name: 'Static E', script: 'lint:unused', command: 'check-e' },
      { name: 'Build Docs', command: 'npm run docs:build' },
      { name: 'Build Storybook', command: 'npm run build-storybook' },
      { name: 'Build Export', command: 'npm run build:export' },
      { name: 'Unit Tests', command: 'npm run test:cov' },
    ];

    expect(customSteps.slice(0, 5).every((s) => !isSerialHeavyStep(s))).toBe(true);
    expect(customSteps.slice(5).every((s) => isSerialHeavyStep(s))).toBe(true);

    let activeParallel = 0;
    let maxParallelObserved = 0;
    let activeSerial = 0;
    let maxSerialObserved = 0;
    const completedParallel: string[] = [];
    const serialStartOrder: string[] = [];

    await expect(
      runQualityChecks({
        cwd: tempDir,
        stepsToRun: customSteps,
        concurrency: 2,
        execAsyncCommand: async (command) => {
          const isSerial = command.startsWith('npm run ');
          if (!isSerial) {
            activeParallel++;
            maxParallelObserved = Math.max(maxParallelObserved, activeParallel);
            await new Promise((resolve) => setTimeout(resolve, 25));
            activeParallel--;
            completedParallel.push(command);
          } else {
            expect(completedParallel).toHaveLength(5);
            activeSerial++;
            maxSerialObserved = Math.max(maxSerialObserved, activeSerial);
            serialStartOrder.push(command);
            await new Promise((resolve) => setTimeout(resolve, 10));
            activeSerial--;
          }
        },
      })
    ).rejects.toThrow('process.exit: 0');

    expect(maxParallelObserved).toBe(2);
    expect(completedParallel.sort()).toEqual(['check-a', 'check-b', 'check-c', 'check-d', 'check-e']);
    expect(maxSerialObserved).toBe(1);
    expect(serialStartOrder).toEqual([
      'npm run docs:build',
      'npm run build-storybook',
      'npm run build:export',
      'npm run test:cov',
    ]);
  });

  it('cancels in-flight tasks, skips queued tasks, and prints remediation when a parallel check fails', async () => {
    const customSteps: Step[] = [
      { name: 'Slow Check', command: 'slow-check' },
      {
        name: 'Failing Check',
        command: 'failing-check',
        remediation: 'Fix failing-check contract drift.',
      },
      { name: 'Queued Check', command: 'queued-check' },
      { name: 'Build Docs', command: 'npm run docs:build' },
    ];

    const started: string[] = [];
    let slowCheckAborted = false;

    await expect(
      runQualityChecks({
        cwd: tempDir,
        stepsToRun: customSteps,
        concurrency: 2,
        execAsyncCommand: (command, _cwd, signal) =>
          new Promise((resolve, reject) => {
            started.push(command);
            if (command === 'slow-check') {
              const timer = setTimeout(() => resolve({ stdout: 'slow finished' }), 5000);
              signal.addEventListener(
                'abort',
                () => {
                  slowCheckAborted = true;
                  clearTimeout(timer);
                  reject(new Error('Aborted'));
                },
                { once: true }
              );
              return;
            }
            if (command === 'failing-check') {
              setTimeout(() => {
                reject(
                  Object.assign(new Error('Check failed'), {
                    stderr: 'Contract mismatch in failing-check',
                  })
                );
              }, 15);
              return;
            }
            resolve();
          }),
      })
    ).rejects.toThrow('process.exit: 1');

    expect(slowCheckAborted).toBe(true);
    expect(started).toEqual(['slow-check', 'failing-check']);
    expect(started).not.toContain('queued-check');
    expect(started).not.toContain('npm run docs:build');

    const errorOutput = mockConsoleError.mock.calls.map((args) => args.join(' ')).join('\n');
    expect(errorOutput).toContain('Contract mismatch in failing-check');
    expect(errorOutput).toContain('Failing Check FAILED!');
    expect(errorOutput).toContain('Fix failing-check contract drift.');
  });

  it('completes check:prisma before starting parallel steps that consume @prisma/client', async () => {
    const customSteps: Step[] = [
      { name: 'Doc Sync', script: 'check:doc-sync', command: 'npm run check:doc-sync' },
      { name: 'Typecheck', script: 'typecheck', command: 'npm run typecheck' },
      {
        name: 'Validate Prisma Schema',
        script: 'check:prisma',
        command: 'npx tsx scripts/check-prisma-schema.ts',
      },
    ];

    let prismaFinished = false;
    const parallelObservedAfterPrisma: string[] = [];

    await expect(
      runQualityChecks({
        cwd: tempDir,
        stepsToRun: customSteps,
        concurrency: 3,
        execAsyncCommand: async (command) => {
          if (command.includes('check-prisma-schema.ts')) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            prismaFinished = true;
            return;
          }
          expect(prismaFinished).toBe(true);
          parallelObservedAfterPrisma.push(command);
        },
      })
    ).rejects.toThrow('process.exit: 0');

    expect(parallelObservedAfterPrisma.sort()).toEqual([
      'npm run check:doc-sync',
      'npm run typecheck',
    ]);
  });

  it('stops immediately before running any steps when passed a pre-aborted external AbortSignal and cleans up listeners', async () => {
    const preAborted = new AbortController();
    preAborted.abort();

    const sigintBefore = process.listenerCount('SIGINT');
    const sigtermBefore = process.listenerCount('SIGTERM');
    const sighupBefore = process.listenerCount('SIGHUP');

    const started: string[] = [];
    const customSteps: Step[] = [
      { name: 'Validate Prisma Schema', script: 'check:prisma', command: 'npx tsx scripts/check-prisma-schema.ts' },
      { name: 'Static A', script: 'check:links', command: 'check-a' },
      { name: 'Build Docs', command: 'npm run docs:build' },
    ];

    await expect(
      runQualityChecks({
        cwd: tempDir,
        stepsToRun: customSteps,
        signal: preAborted.signal,
        execAsyncCommand: async (command) => {
          started.push(command);
        },
      })
    ).rejects.toThrow('process.exit: 1');

    expect(started).toEqual([]);
    expect(process.listenerCount('SIGINT')).toBe(sigintBefore);
    expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore);
    expect(process.listenerCount('SIGHUP')).toBe(sighupBefore);
  });

  it('aborts active prerequisite, parallel, and serial steps on external AbortSignal without falling through to exit 0', async () => {
    // 1. Abort during prerequisite step
    const prereqAbort = new AbortController();
    const prereqStarted: string[] = [];
    let prereqSignalAborted = false;

    await expect(
      runQualityChecks({
        cwd: tempDir,
        signal: prereqAbort.signal,
        stepsToRun: [
          { name: 'Validate Prisma Schema', script: 'check:prisma', command: 'check-prisma-schema.ts' },
          { name: 'Static A', command: 'check-a' },
          { name: 'Build Docs', command: 'npm run docs:build' },
        ],
        execAsyncCommand: (command, _cwd, signal) =>
          new Promise((resolve, reject) => {
            prereqStarted.push(command);
            const timer = setTimeout(() => resolve(), 5000);
            signal.addEventListener(
              'abort',
              () => {
                prereqSignalAborted = true;
                clearTimeout(timer);
                reject(new Error('Aborted'));
              },
              { once: true }
            );
            setTimeout(() => prereqAbort.abort(), 15);
          }),
      })
    ).rejects.toThrow('process.exit: 1');

    expect(prereqSignalAborted).toBe(true);
    expect(prereqStarted).toEqual(['check-prisma-schema.ts']);

    // 2. Abort during parallel pool (runBoundedPool resolves with { failed: null })
    const parallelAbort = new AbortController();
    const parallelStarted: string[] = [];
    const parallelAborted: string[] = [];

    await expect(
      runQualityChecks({
        cwd: tempDir,
        signal: parallelAbort.signal,
        concurrency: 2,
        stepsToRun: [
          { name: 'Static A', command: 'check-a' },
          { name: 'Static B', command: 'check-b' },
          { name: 'Queued C', command: 'check-c' },
          { name: 'Build Docs', command: 'npm run docs:build' },
        ],
        execAsyncCommand: (command, _cwd, signal) =>
          new Promise((resolve) => {
            parallelStarted.push(command);
            const timer = setTimeout(() => resolve(), 5000);
            signal.addEventListener(
              'abort',
              () => {
                parallelAborted.push(command);
                clearTimeout(timer);
                resolve();
              },
              { once: true }
            );
            if (parallelStarted.length === 2) {
              setTimeout(() => parallelAbort.abort(), 15);
            }
          }),
      })
    ).rejects.toThrow('process.exit: 1');

    expect(parallelStarted).toEqual(['check-a', 'check-b']);
    expect(parallelAborted.slice().sort()).toEqual(['check-a', 'check-b']);

    // 3. Abort during serial step
    const serialAbort = new AbortController();
    const serialStarted: string[] = [];
    let serialSignalAborted = false;

    await expect(
      runQualityChecks({
        cwd: tempDir,
        signal: serialAbort.signal,
        stepsToRun: [
          { name: 'Static A', command: 'check-a' },
          { name: 'Build Docs', command: 'npm run docs:build' },
          { name: 'Build Storybook', command: 'npm run build-storybook' },
        ],
        execAsyncCommand: (command, _cwd, signal) =>
          new Promise((resolve) => {
            serialStarted.push(command);
            if (command === 'check-a') {
              resolve();
              return;
            }
            const timer = setTimeout(() => resolve(), 5000);
            signal.addEventListener(
              'abort',
              () => {
                serialSignalAborted = true;
                clearTimeout(timer);
                resolve();
              },
              { once: true }
            );
            setTimeout(() => serialAbort.abort(), 15);
          }),
      })
    ).rejects.toThrow('process.exit: 1');

    expect(serialSignalAborted).toBe(true);
    expect(serialStarted).toEqual(['check-a', 'npm run docs:build']);
  });

  const dispatchProcessSignal = (sig: 'SIGINT' | 'SIGTERM' | 'SIGHUP'): void => {
    for (const listener of process.listeners(sig)) {
      (listener as NodeJS.SignalsListener)(sig);
    }
  };

  const withIsolatedProcessSignals = async (fn: () => Promise<void>): Promise<void> => {
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    const saved = new Map<(typeof signals)[number], NodeJS.SignalsListener[]>();
    for (const sig of signals) {
      const existing = process.listeners(sig) as NodeJS.SignalsListener[];
      saved.set(sig, existing);
      for (const listener of existing) {
        process.off(sig, listener);
      }
    }
    try {
      await fn();
    } finally {
      for (const [sig, listeners] of saved) {
        for (const listener of listeners) {
          process.on(sig, listener);
        }
      }
    }
  };

  it('handles SIGINT and SIGTERM with POSIX exit codes, guards re-entry, and removes signal listeners on completion', async () => {
    await withIsolatedProcessSignals(async () => {
      const sigintBefore = process.listenerCount('SIGINT');
      const sigtermBefore = process.listenerCount('SIGTERM');
      const sighupBefore = process.listenerCount('SIGHUP');

      const expectedSigintExit = 128 + os.constants.signals.SIGINT;
      const expectedSigtermExit = 128 + os.constants.signals.SIGTERM;

      // Emit SIGINT followed by SIGTERM to verify re-entry guard preserves first signal's exit code
      let abortedInParallel = false;
      await expect(
        runQualityChecks({
          cwd: tempDir,
          concurrency: 2,
          stepsToRun: [
            { name: 'Static A', command: 'check-a' },
            { name: 'Build Docs', command: 'npm run docs:build' },
          ],
          execAsyncCommand: (command, _cwd, signal) =>
            new Promise((resolve) => {
              const timer = setTimeout(() => resolve(), 5000);
              signal.addEventListener(
                'abort',
                () => {
                  abortedInParallel = true;
                  clearTimeout(timer);
                  resolve();
                },
                { once: true }
              );
              if (command === 'check-a') {
                setTimeout(() => {
                  dispatchProcessSignal('SIGINT');
                  dispatchProcessSignal('SIGTERM');
                }, 15);
              }
            }),
        })
      ).rejects.toThrow(`process.exit: ${expectedSigintExit}`);

      expect(abortedInParallel).toBe(true);
      expect(process.listenerCount('SIGINT')).toBe(sigintBefore);
      expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore);
      expect(process.listenerCount('SIGHUP')).toBe(sighupBefore);

      // Emit SIGTERM during prerequisite step
      let abortedInPrereq = false;
      await expect(
        runQualityChecks({
          cwd: tempDir,
          stepsToRun: [
            { name: 'Validate Prisma Schema', script: 'check:prisma', command: 'check-prisma-schema.ts' },
            { name: 'Static A', command: 'check-a' },
          ],
          execAsyncCommand: (_command, _cwd, signal) =>
            new Promise((resolve) => {
              const timer = setTimeout(() => resolve(), 5000);
              signal.addEventListener(
                'abort',
                () => {
                  abortedInPrereq = true;
                  clearTimeout(timer);
                  resolve();
                },
                { once: true }
              );
              setTimeout(() => {
                dispatchProcessSignal('SIGTERM');
              }, 15);
            }),
        })
      ).rejects.toThrow(`process.exit: ${expectedSigtermExit}`);

      expect(abortedInPrereq).toBe(true);
      expect(process.listenerCount('SIGINT')).toBe(sigintBefore);
      expect(process.listenerCount('SIGTERM')).toBe(sigtermBefore);
      expect(process.listenerCount('SIGHUP')).toBe(sighupBefore);
    });
  });

  it('terminates detached child process groups for parallel and serial steps on SIGTERM and SIGINT', async () => {
    await withIsolatedProcessSignals(async () => {
      const waitForPidFile = async (pidFile: string): Promise<number> => {
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          if (fs.existsSync(pidFile)) {
            const parsed = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
            if (Number.isFinite(parsed) && parsed > 0) {
              return parsed;
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error(`Timed out waiting for PID file: ${pidFile}`);
      };

      const waitForProcessExit = async (pid: number): Promise<boolean> => {
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          try {
            process.kill(pid, 0);
          } catch (err: unknown) {
            if ((err as NodeJS.ErrnoException).code === 'ESRCH') {
              return true;
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return false;
      };

      const expectedSigtermExit = 128 + os.constants.signals.SIGTERM;
      const expectedSigintExit = 128 + os.constants.signals.SIGINT;

      // 1. Default parallel step (spawnBufferedCommand) terminated by SIGTERM
      const parallelPidFile = path.join(tempDir, 'parallel-child.pid');
      const parallelCommand = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
        `require('fs').writeFileSync(${JSON.stringify(parallelPidFile)}, String(process.pid)); setTimeout(() => {}, 15000);`
      )}`;

      let parallelGrandchildPid = 0;
      try {
        const runPromise = runQualityChecks({
          cwd: tempDir,
          stepsToRun: [{ name: 'Long Parallel Step', command: parallelCommand }],
        });

        parallelGrandchildPid = await waitForPidFile(parallelPidFile);
        dispatchProcessSignal('SIGTERM');

        await expect(runPromise).rejects.toThrow(`process.exit: ${expectedSigtermExit}`);
        expect(await waitForProcessExit(parallelGrandchildPid)).toBe(true);
      } finally {
        if (parallelGrandchildPid > 0) {
          try {
            process.kill(parallelGrandchildPid, 'SIGKILL');
          } catch {
            // Process already exited
          }
        }
      }

      // 2. Default serial heavy step (spawnInheritedSerialCommand) terminated by SIGINT
      const serialPidFile = path.join(tempDir, 'serial-child.pid');
      const serialCommand = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(
        `require('fs').writeFileSync(${JSON.stringify(serialPidFile)}, String(process.pid)); setTimeout(() => {}, 15000);`
      )}`;

      let serialGrandchildPid = 0;
      try {
        const runPromise = runQualityChecks({
          cwd: tempDir,
          stepsToRun: [{ name: 'Long Serial Build', script: 'docs:build', command: serialCommand }],
        });

        serialGrandchildPid = await waitForPidFile(serialPidFile);
        dispatchProcessSignal('SIGINT');

        await expect(runPromise).rejects.toThrow(`process.exit: ${expectedSigintExit}`);
        expect(await waitForProcessExit(serialGrandchildPid)).toBe(true);
      } finally {
        if (serialGrandchildPid > 0) {
          try {
            process.kill(serialGrandchildPid, 'SIGKILL');
          } catch {
            // Process already exited
          }
        }
      }
    });
  });
});
