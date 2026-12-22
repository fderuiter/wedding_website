/**
 * @jest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  formatDemoLocalUsage,
  parseDemoLocalArgs,
  resolveDemoBasePath,
  runDemoLocal,
  shouldBuildStaticDemo,
} from './demo-local.mjs';

describe('scripts/demo-local.mjs', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-local-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses CLI flags and resolves default root base path', () => {
    expect(parseDemoLocalArgs([])).toEqual({ rebuild: false, help: false });
    expect(parseDemoLocalArgs(['--rebuild'])).toEqual({ rebuild: true, help: false });
    expect(parseDemoLocalArgs(['--help'])).toEqual({ rebuild: false, help: true });
    expect(() => parseDemoLocalArgs(['--bogus'])).toThrow(/Unknown option/);
    expect(formatDemoLocalUsage()).toContain('--rebuild');

    expect(resolveDemoBasePath({ NODE_ENV: 'test' })).toBe('');
    expect(resolveDemoBasePath({ NODE_ENV: 'test', NEXT_PUBLIC_BASE_PATH: '/custom' })).toBe('/custom');
  });

  it('builds out/ when out/index.html is missing and starts the static server with empty base path', async () => {
    const outDir = path.join(tempDir, 'out');
    expect(shouldBuildStaticDemo(outDir, false)).toBe(true);

    const buildCalls: Array<{ scriptPath: string; env: Record<string, string | undefined> }> = [];
    const serveCalls: Array<{ scriptPath: string; env: Record<string, string | undefined> }> = [];

    const code = await runDemoLocal({
      rootDir: tempDir,
      env: {},
      runBuild: (scriptPath: string, spawnOptions: { env: Record<string, string | undefined> }) => {
        buildCalls.push({ scriptPath, env: spawnOptions.env });
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, 'index.html'), '<h1>Demo</h1>', 'utf8');
        return { status: 0 };
      },
      runServe: async (scriptPath: string, spawnOptions: { env: Record<string, string | undefined> }) => {
        serveCalls.push({ scriptPath, env: spawnOptions.env });
        return 0;
      },
      log: () => {},
      errorLog: () => {},
    });

    expect(code).toBe(0);
    expect(buildCalls).toHaveLength(1);
    expect(buildCalls[0].scriptPath).toBe(path.join(tempDir, 'scripts', 'build-export.mjs'));
    expect(buildCalls[0].env.NEXT_PUBLIC_BASE_PATH).toBe('');
    expect(serveCalls).toHaveLength(1);
    expect(serveCalls[0].scriptPath).toBe(path.join(tempDir, 'scripts', 'serve-static-export.mjs'));
    expect(serveCalls[0].env.NEXT_PUBLIC_BASE_PATH).toBe('');
  });

  it('skips build when out/index.html exists unless --rebuild is passed', async () => {
    const outDir = path.join(tempDir, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'index.html'), '<h1>Existing</h1>', 'utf8');
    expect(shouldBuildStaticDemo(outDir, false)).toBe(false);
    expect(shouldBuildStaticDemo(outDir, true)).toBe(true);

    let buildCount = 0;
    let serveCount = 0;

    const cachedCode = await runDemoLocal({
      rootDir: tempDir,
      env: {},
      runBuild: () => {
        buildCount += 1;
        return { status: 0 };
      },
      runServe: async () => {
        serveCount += 1;
        return 0;
      },
      log: () => {},
      errorLog: () => {},
    });
    expect(cachedCode).toBe(0);
    expect(buildCount).toBe(0);
    expect(serveCount).toBe(1);

    const rebuildCode = await runDemoLocal({
      rootDir: tempDir,
      env: {},
      rebuild: true,
      runBuild: () => {
        buildCount += 1;
        return { status: 0 };
      },
      runServe: async () => {
        serveCount += 1;
        return 0;
      },
      log: () => {},
      errorLog: () => {},
    });
    expect(rebuildCode).toBe(0);
    expect(buildCount).toBe(1);
    expect(serveCount).toBe(2);
  });

  it('logs buildResult.error message and code when spawning the static showcase build fails', async () => {
    const errors: string[] = [];
    const code = await runDemoLocal({
      rootDir: tempDir,
      env: {},
      runBuild: () => ({
        status: null,
        error: Object.assign(new Error('Invalid argument'), { code: 'EINVAL' }),
      }),
      runServe: async () => 0,
      log: () => {},
      errorLog: (msg: string) => errors.push(msg),
    });

    expect(code).toBe(1);
    expect(errors[0]).toContain('Invalid argument');
    expect(errors[0]).toContain('EINVAL');
    expect(errors.join('\n')).toContain('Static showcase build failed.');
  });
});
