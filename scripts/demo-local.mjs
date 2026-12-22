import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatSpawnError,
  spawnCommand,
  spawnCommandSync,
} from './lib/spawn-command.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = path.resolve(SCRIPT_DIR, '..');

export function formatDemoLocalUsage() {
  return [
    'Usage: node scripts/demo-local.mjs [options]',
    '',
    'Build the database-free static showcase (out/) if missing and serve it locally.',
    '',
    'Options:',
    '  --rebuild     Force a fresh static export build even if out/index.html already exists',
    '  -h, --help    Show this help message',
  ].join('\n');
}

export function parseDemoLocalArgs(argv = process.argv.slice(2)) {
  const options = {
    rebuild: false,
    help: false,
  };

  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--rebuild') {
      options.rebuild = true;
      continue;
    }
    throw new Error(`Unknown option "${arg}". Run with --help for usage.`);
  }

  return options;
}

export function resolveDemoBasePath(env = process.env) {
  return env.NEXT_PUBLIC_BASE_PATH ?? '';
}

export function shouldBuildStaticDemo(outDir, rebuild = false) {
  if (rebuild) {
    return true;
  }
  return !fs.existsSync(path.join(outDir, 'index.html'));
}

export function runDemoLocal(options = {}) {
  const rootDir = options.rootDir ?? DEFAULT_ROOT_DIR;
  const env = options.env ?? process.env;
  const outDir = path.resolve(
    options.outDir ?? env.STATIC_EXPORT_DIR ?? path.join(rootDir, 'out')
  );
  const log = options.log ?? ((msg) => console.log(msg));
  const errorLog = options.errorLog ?? ((msg) => console.error(msg));

  if (options.help) {
    log(formatDemoLocalUsage());
    return Promise.resolve(0);
  }

  const basePath = resolveDemoBasePath(env);
  const childEnv = {
    ...env,
    NEXT_PUBLIC_BASE_PATH: basePath,
    STATIC_EXPORT_DIR: outDir,
  };

  const buildScriptPath = path.join(rootDir, 'scripts', 'build-export.mjs');
  const serveScriptPath = path.join(rootDir, 'scripts', 'serve-static-export.mjs');

  const runBuild =
    options.runBuild ??
    ((scriptPath, spawnOptions) => spawnCommandSync(process.execPath, [scriptPath], spawnOptions));

  if (shouldBuildStaticDemo(outDir, Boolean(options.rebuild))) {
    log(
      options.rebuild
        ? 'Rebuilding database-free static showcase (--rebuild)...'
        : `Static showcase not found at ${path.join(outDir, 'index.html')}. Building out/...`
    );
    const buildResult = runBuild(buildScriptPath, {
      cwd: rootDir,
      stdio: 'inherit',
      env: childEnv,
    });
    if (buildResult.error || buildResult.status !== 0) {
      if (buildResult.error) {
        errorLog(formatSpawnError(buildResult.error, process.execPath));
      }
      errorLog('Static showcase build failed.');
      return Promise.resolve(buildResult.status ?? 1);
    }
  } else {
    log(`Using existing static showcase at ${outDir} (pass --rebuild to recompile).`);
  }

  const runServe =
    options.runServe ??
    ((scriptPath, spawnOptions) =>
      new Promise((resolve) => {
        const child = spawnCommand(process.execPath, [scriptPath], spawnOptions);
        const forwardSignal = (signal) => {
          if (!child.killed) {
            child.kill(signal);
          }
        };
        const onSigint = () => forwardSignal('SIGINT');
        const onSigterm = () => forwardSignal('SIGTERM');
        process.on('SIGINT', onSigint);
        process.on('SIGTERM', onSigterm);

        child.on('error', (err) => {
          process.off('SIGINT', onSigint);
          process.off('SIGTERM', onSigterm);
          errorLog(`Failed to start static showcase server: ${formatSpawnError(err)}`);
          resolve(1);
        });
        child.on('close', (code) => {
          process.off('SIGINT', onSigint);
          process.off('SIGTERM', onSigterm);
          resolve(code ?? 0);
        });
      }));

  return runServe(serveScriptPath, {
    cwd: rootDir,
    stdio: 'inherit',
    env: childEnv,
  });
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  let parsed;
  try {
    parsed = parseDemoLocalArgs();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  runDemoLocal(parsed)
    .then((exitCode) => {
      if (exitCode !== 0) {
        process.exit(exitCode);
      }
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
