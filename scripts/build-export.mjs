import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatSpawnError, spawnCommand } from './lib/spawn-command.mjs';

const SCRIPT_DIR = typeof __dirname !== 'undefined'
  ? __dirname
  : path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(SCRIPT_DIR, '..');

const ROOT_CONFIG_FILES = [
  'package.json',
  'next.config.ts',
  'postcss.config.mjs',
  'tsconfig.json',
  'tsconfig.build.json',
  'next-env.d.ts',
];

function moveOrCopyDir(sourceDir, targetDir) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  try {
    fs.renameSync(sourceDir, targetDir);
  } catch {
    fs.cpSync(sourceDir, targetDir, { recursive: true });
    fs.rmSync(sourceDir, { recursive: true, force: true });
  }
}

export function restoreLegacyApiBackup(targetRoot = rootDir) {
  const apiDir = path.join(targetRoot, 'src', 'app', 'api');
  const legacyBackupDir = path.join(targetRoot, '.api-backup-export');
  if (!fs.existsSync(apiDir) && fs.existsSync(legacyBackupDir)) {
    fs.mkdirSync(path.dirname(apiDir), { recursive: true });
    fs.renameSync(legacyBackupDir, apiDir);
    return true;
  }
  return false;
}

export function stageExportWorkspace(targetRoot = rootDir) {
  restoreLegacyApiBackup(targetRoot);

  const stageDir = path.join(targetRoot, '.next', 'export-stage');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  for (const relFile of ROOT_CONFIG_FILES) {
    const srcFile = path.join(targetRoot, relFile);
    if (fs.existsSync(srcFile)) {
      fs.copyFileSync(srcFile, path.join(stageDir, relFile));
    }
  }

  const assetsDir = path.join(targetRoot, 'assets');
  if (fs.existsSync(assetsDir)) {
    fs.cpSync(assetsDir, path.join(stageDir, 'assets'), { recursive: true });
  }

  const publicDir = path.join(targetRoot, 'public');
  if (fs.existsSync(publicDir)) {
    const uploadsDir = path.resolve(publicDir, 'uploads');
    const mockWorkerPath = path.resolve(publicDir, 'mockServiceWorker.js');
    fs.cpSync(publicDir, path.join(stageDir, 'public'), {
      recursive: true,
      filter: (sourcePath) => {
        const resolved = path.resolve(sourcePath);
        if (resolved === mockWorkerPath) {
          return false;
        }
        if (resolved === uploadsDir || resolved.startsWith(`${uploadsDir}${path.sep}`)) {
          return false;
        }
        return true;
      },
    });
  }

  const srcDir = path.join(targetRoot, 'src');
  if (fs.existsSync(srcDir)) {
    const apiDir = path.resolve(srcDir, 'app', 'api');
    fs.cpSync(srcDir, path.join(stageDir, 'src'), {
      recursive: true,
      filter: (sourcePath) => {
        const resolved = path.resolve(sourcePath);
        if (resolved === apiDir || resolved.startsWith(`${apiDir}${path.sep}`)) {
          return false;
        }
        return true;
      },
    });

    // Ensure Tailwind v4 @tailwindcss/oxide scans non-ignored root src/ when staged under gitignored .next/export-stage
    const stagedGlobalsCssPath = path.join(stageDir, 'src', 'app', 'globals.css');
    if (fs.existsSync(stagedGlobalsCssPath)) {
      const globalsCssRaw = fs.readFileSync(stagedGlobalsCssPath, 'utf8');
      const relativeRootSrc = path
        .relative(path.dirname(stagedGlobalsCssPath), srcDir)
        .split(path.sep)
        .join('/');
      const sourceDirective = `@source "${relativeRootSrc}/**/*.{ts,tsx}";`;
      if (!globalsCssRaw.includes(sourceDirective)) {
        const updatedCss = globalsCssRaw.includes('@import "tailwindcss";')
          ? globalsCssRaw.replace(
            '@import "tailwindcss";',
            `@import "tailwindcss";\n${sourceDirective}`
          )
          : `${sourceDirective}\n${globalsCssRaw}`;
        fs.writeFileSync(stagedGlobalsCssPath, updatedCss, 'utf8');
      }
    }
  }

  const rootExportCacheDir = path.join(targetRoot, '.next-export', 'cache');
  if (fs.existsSync(rootExportCacheDir)) {
    moveOrCopyDir(rootExportCacheDir, path.join(stageDir, '.next-export', 'cache'));
  }

  return stageDir;
}

export function persistExportStageCache(
  targetRoot = rootDir,
  stageDir = path.join(targetRoot, '.next', 'export-stage')
) {
  const rootExportCacheDir = path.join(targetRoot, '.next-export', 'cache');
  const cacheCandidates = [
    path.join(stageDir, '.next-export', 'cache'),
    path.join(stageDir, '.next', 'cache'),
  ];
  for (const stagedCacheDir of cacheCandidates) {
    if (fs.existsSync(stagedCacheDir)) {
      try {
        moveOrCopyDir(stagedCacheDir, rootExportCacheDir);
        return true;
      } catch (err) {
        console.error('Failed to persist static export build cache:', err);
        return false;
      }
    }
  }
  return false;
}

function resolveStagedExportOutputDir(stageDir) {
  const stagedOutDir = path.join(stageDir, 'out');
  const stagedNextExportDir = path.join(stageDir, '.next-export');

  if (fs.existsSync(path.join(stagedOutDir, 'index.html'))) {
    return stagedOutDir;
  }
  if (fs.existsSync(path.join(stagedNextExportDir, 'index.html'))) {
    return stagedNextExportDir;
  }
  if (fs.existsSync(stagedOutDir)) {
    return stagedOutDir;
  }
  return null;
}

export function promoteStagedExportOutput(
  targetRoot = rootDir,
  stageDir = path.join(targetRoot, '.next', 'export-stage')
) {
  persistExportStageCache(targetRoot, stageDir);

  const stagedExportDir = resolveStagedExportOutputDir(stageDir);
  const rootOutDir = path.join(targetRoot, 'out');

  if (!stagedExportDir) {
    throw new Error(
      `Expected static export output directory at ${path.join(stageDir, 'out')} or ${path.join(stageDir, '.next-export')}`
    );
  }

  moveOrCopyDir(stagedExportDir, rootOutDir);
  return rootOutDir;
}

export function cleanupExportStage(targetRoot = rootDir) {
  const stageDir = path.join(targetRoot, '.next', 'export-stage');
  if (fs.existsSync(stageDir)) {
    persistExportStageCache(targetRoot, stageDir);
    try {
      fs.rmSync(stageDir, { recursive: true, force: true });
    } catch (err) {
      console.error('Failed to clean up export staging directory:', err);
    }
  }
}

export function resolveNextBuildCommand(targetRoot = rootDir, options = {}) {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const existsSync = options.existsSync ?? fs.existsSync;

  const nextJsEntrypoint = path.join(targetRoot, 'node_modules', 'next', 'dist', 'bin', 'next');
  if (existsSync(nextJsEntrypoint)) {
    return {
      command: execPath,
      args: [nextJsEntrypoint, 'build'],
    };
  }

  const nextBin = path.join(
    targetRoot,
    'node_modules',
    '.bin',
    platform === 'win32' ? 'next.cmd' : 'next'
  );
  return {
    command: nextBin,
    args: ['build'],
  };
}

function runBuildExport(targetRoot = rootDir) {
  let cleaned = false;
  const cleanup = () => {
    if (!cleaned) {
      cleaned = true;
      cleanupExportStage(targetRoot);
    }
  };

  const onSigint = () => {
    cleanup();
    process.exit(130);
  };
  const onSigterm = () => {
    cleanup();
    process.exit(143);
  };
  const onSighup = () => {
    cleanup();
    process.exit(143);
  };

  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);
  process.on('SIGHUP', onSighup);
  process.on('exit', cleanup);

  try {
    const stageDir = stageExportWorkspace(targetRoot);
    const { command, args } = resolveNextBuildCommand(targetRoot);

    const child = spawnCommand(command, args, {
      cwd: stageDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        STATIC_EXPORT: 'true',
      },
    });

    child.on('error', (err) => {
      cleanup();
      console.error(`Failed to spawn next build: ${formatSpawnError(err, command)}`);
      process.exit(1);
    });

    child.on('close', (code) => {
      const exitCode = code ?? 1;
      if (exitCode !== 0) {
        cleanup();
        process.exit(exitCode);
        return;
      }

      let promotedOutDir;
      try {
        promotedOutDir = promoteStagedExportOutput(targetRoot, stageDir);
      } catch (err) {
        console.error('Failed to promote static export output:', err);
        cleanup();
        process.exit(1);
        return;
      }
      cleanup();
      console.log(`Static export ready at ${promotedOutDir}`);
      console.log('Preview locally with: npm run preview:export');
      process.exit(0);
    });
  } catch (error) {
    cleanup();
    console.error('Export build failed:', error);
    process.exit(1);
  }
}

const isDirectCall =
  typeof process.argv[1] === 'string' &&
  process.argv[1].endsWith('build-export.mjs');

if (isDirectCall) {
  runBuildExport();
}
