#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SH_SHEBANG_REGEX = /^#!\s*(?:\/bin\/sh|\/usr\/bin\/env\s+sh)(?:\s|$)/;

const PYTHON_SYNTAX_CHECK_SNIPPET = [
  'import pathlib, sys',
  'for file_path in sys.argv[1:]:',
  '    source = pathlib.Path(file_path).read_text(encoding="utf-8")',
  '    compile(source, file_path, "exec")',
].join('\n');

function isStrictMode(flags) {
  return (
    flags.has('--strict') ||
    process.env.CI === 'true' ||
    process.env.CI === '1'
  );
}

function commandExists(command) {
  const result = spawnSync(command, ['--version'], {
    stdio: 'ignore',
  });
  return result.error?.code !== 'ENOENT' && result.status === 0;
}

function discoverTrackedScripts(cwd) {
  const result = spawnSync('git', ['ls-files', '-z', '--', '*.sh', '*.py'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(`Failed to discover tracked scripts via git ls-files: ${detail}`);
  }
  return result.stdout
    .split('\0')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .map((entry) => path.resolve(cwd, entry))
    .filter((absPath) => fs.existsSync(absPath) && fs.statSync(absPath).isFile());
}

function resolveTargetScripts(cwd, rawPaths) {
  const candidates =
    rawPaths.length > 0
      ? rawPaths
        .map((entry) => path.resolve(cwd, entry))
        .filter((absPath) => fs.existsSync(absPath) && fs.statSync(absPath).isFile())
      : discoverTrackedScripts(cwd);

  const uniquePaths = Array.from(new Set(candidates)).sort();
  const shFiles = [];
  const pyFiles = [];

  for (const absPath of uniquePaths) {
    if (absPath.endsWith('.sh')) {
      shFiles.push(absPath);
    } else if (absPath.endsWith('.py')) {
      pyFiles.push(absPath);
    }
  }

  return { shFiles, pyFiles };
}

function resolveShellInterpreter(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const firstLine = content.split(/\r?\n/, 1)[0].replace(/^\uFEFF/, '').trim();
  return SH_SHEBANG_REGEX.test(firstLine) ? 'sh' : 'bash';
}

function toDisplayPath(cwd, filePath) {
  const rel = path.relative(cwd, filePath);
  return rel && !rel.startsWith('..') ? rel : filePath;
}

function runCommand(command, args, cwd) {
  return spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function printCommandOutput(result) {
  if (result.stdout?.trim()) {
    process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
  }
  if (result.stderr?.trim()) {
    process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
  }
}

function main() {
  const cwd = process.cwd();
  const rawArgs = process.argv.slice(2);
  const flags = new Set();
  const fileArgs = [];

  for (const arg of rawArgs) {
    if (arg === '--strict') {
      flags.add(arg);
    } else if (arg === '--') {
      continue;
    } else {
      fileArgs.push(arg);
    }
  }

  const strict = isStrictMode(flags);
  const { shFiles, pyFiles } = resolveTargetScripts(cwd, fileArgs);

  if (shFiles.length === 0 && pyFiles.length === 0) {
    console.log('✅ No existing shell or Python scripts to check.');
    process.exit(0);
  }

  let hasFailures = false;

  if (shFiles.length > 0) {
    for (const shFile of shFiles) {
      const interpreter = resolveShellInterpreter(shFile);
      const displayPath = toDisplayPath(cwd, shFile);
      const syntaxResult = runCommand(interpreter, ['-n', shFile], cwd);
      if (syntaxResult.status !== 0) {
        hasFailures = true;
        console.error(`❌ Shell syntax check failed (${interpreter} -n) for ${displayPath}:`);
        printCommandOutput(syntaxResult);
      }
    }

    if (commandExists('shellcheck')) {
      const displayPaths = shFiles.map((file) => toDisplayPath(cwd, file));
      const shellcheckResult = runCommand('shellcheck', displayPaths, cwd);
      if (shellcheckResult.status !== 0) {
        hasFailures = true;
        console.error('❌ shellcheck reported findings:');
        printCommandOutput(shellcheckResult);
      }
    } else if (strict) {
      hasFailures = true;
      console.error(
        '❌ Strict mode requires "shellcheck" on PATH, but it was not found. Install shellcheck (for example: brew install shellcheck or apt-get install shellcheck) and re-run.'
      );
    } else {
      console.log(
        'ℹ️  shellcheck not found on PATH; completed shell syntax validation via bash/sh -n. Install shellcheck locally for full CI lint parity.'
      );
    }
  }

  if (pyFiles.length > 0) {
    const displayPaths = pyFiles.map((file) => toDisplayPath(cwd, file));
    const pySyntaxResult = runCommand(
      'python3',
      ['-B', '-c', PYTHON_SYNTAX_CHECK_SNIPPET, ...displayPaths],
      cwd
    );
    if (pySyntaxResult.status !== 0) {
      hasFailures = true;
      console.error('❌ Python syntax check failed (python3 -B):');
      printCommandOutput(pySyntaxResult);
    }

    if (commandExists('ruff')) {
      const ruffResult = runCommand('ruff', ['check', '--no-cache', ...displayPaths], cwd);
      if (ruffResult.status !== 0) {
        hasFailures = true;
        console.error('❌ ruff check reported findings:');
        printCommandOutput(ruffResult);
      }
    } else if (strict) {
      hasFailures = true;
      console.error(
        '❌ Strict mode requires "ruff" on PATH, but it was not found. Install ruff (for example: pipx install ruff or brew install ruff) and re-run.'
      );
    } else {
      console.log(
        'ℹ️  ruff not found on PATH; completed Python syntax validation via python3 -B. Install ruff locally for full CI lint parity.'
      );
    }
  }

  if (hasFailures) {
    console.error(
      '\nRun "npm run check:scripts" locally (or "npm run check:scripts -- --strict" with shellcheck and ruff installed) to verify fixes.'
    );
    process.exit(1);
  }

  console.log(
    `✅ Script checks passed (${shFiles.length} shell script${shFiles.length === 1 ? '' : 's'}, ${pyFiles.length} Python script${pyFiles.length === 1 ? '' : 's'}).`
  );
}

main();
