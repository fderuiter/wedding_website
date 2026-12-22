/**
 * @jest-environment node
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  formatSpawnError,
  isWindowsBatchCommand,
  resolveNpmCommand,
  resolveSpawnInvocation,
  spawnCommand,
  spawnCommandSync,
} from './spawn-command.mjs';

describe('scripts/lib/spawn-command.mjs', () => {
  it('detects Windows .cmd and .bat shims only on win32', () => {
    expect(isWindowsBatchCommand('npm.cmd', 'win32')).toBe(true);
    expect(isWindowsBatchCommand('C:\\repo\\node_modules\\.bin\\next.CMD', 'win32')).toBe(true);
    expect(isWindowsBatchCommand('script.bat', 'win32')).toBe(true);
    expect(isWindowsBatchCommand('node.exe', 'win32')).toBe(false);
    expect(isWindowsBatchCommand('docker', 'win32')).toBe(false);
    expect(isWindowsBatchCommand('npm.cmd', 'linux')).toBe(false);
    expect(isWindowsBatchCommand('script.bat', 'darwin')).toBe(false);
  });

  it('enables shell: true only for win32 batch shims and quotes paths containing spaces', () => {
    const winBatch = resolveSpawnInvocation(
      'C:\\My Projects\\wedding website\\node_modules\\.bin\\next.cmd',
      ['build'],
      { platform: 'win32', cwd: 'C:\\My Projects\\wedding website' }
    );
    expect(winBatch.command).toBe('"C:\\My Projects\\wedding website\\node_modules\\.bin\\next.cmd"');
    expect(winBatch.args).toEqual(['build']);
    expect(winBatch.options.shell).toBe(true);

    const winNode = resolveSpawnInvocation(
      'C:\\Program Files\\nodejs\\node.exe',
      ['C:\\My Projects\\wedding website\\node_modules\\next\\dist\\bin\\next', 'build'],
      { platform: 'win32' }
    );
    expect(winNode.command).toBe('C:\\Program Files\\nodejs\\node.exe');
    expect(winNode.args).toEqual([
      'C:\\My Projects\\wedding website\\node_modules\\next\\dist\\bin\\next',
      'build',
    ]);
    expect(winNode.options.shell).toBeUndefined();

    const posixBin = resolveSpawnInvocation('/usr/local/bin/npm', ['run', 'preflight:env'], {
      platform: 'linux',
    });
    expect(posixBin.command).toBe('/usr/local/bin/npm');
    expect(posixBin.options.shell).toBeUndefined();

    const explicitShellFalse = resolveSpawnInvocation('npm.cmd', ['run', 'preflight:env'], {
      platform: 'win32',
      shell: false,
    });
    expect(explicitShellFalse.options.shell).toBe(false);
  });

  it('prefers process.execPath with env.npm_execpath when available and falls back cleanly', () => {
    const winViaNpmExecPath = resolveNpmCommand({
      platform: 'win32',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      env: { npm_execpath: 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js' },
      existsSync: () => true,
    });
    expect(winViaNpmExecPath).toEqual({
      command: 'C:\\Program Files\\nodejs\\node.exe',
      prefixArgs: ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js'],
    });

    const winDirectFallback = resolveNpmCommand({
      platform: 'win32',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      env: {},
      existsSync: () => false,
    });
    expect(winDirectFallback).toEqual({
      command: 'npm.cmd',
      prefixArgs: [],
    });

    const posixFallback = resolveNpmCommand({
      platform: 'linux',
      env: { npm_execpath: '/nonexistent/npm-cli.js' },
      existsSync: () => false,
    });
    expect(posixFallback).toEqual({
      command: 'npm',
      prefixArgs: [],
    });
  });

  it('delegates spawnCommandSync and spawnCommand with normalized win32 options', () => {
    const syncCalls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
    const syncResult = spawnCommandSync('npm.cmd', ['run', 'preflight:env'], {
      platform: 'win32',
      cwd: 'C:\\My Repo',
      spawnSyncImpl: (command: string, args: string[], options: Record<string, unknown>) => {
        syncCalls.push({ command, args, options });
        return { status: 0 };
      },
    });
    expect(syncResult).toEqual({ status: 0 });
    expect(syncCalls).toEqual([
      {
        command: 'npm.cmd',
        args: ['run', 'preflight:env'],
        options: { cwd: 'C:\\My Repo', shell: true },
      },
    ]);

    const asyncCalls: Array<{ command: string; args: string[]; options: Record<string, unknown> }> = [];
    const fakeChild = { pid: 1234 };
    const asyncResult = spawnCommand('C:\\My Repo\\node_modules\\.bin\\next.cmd', ['build'], {
      platform: 'win32',
      cwd: 'C:\\My Repo\\.next\\export-stage',
      spawnImpl: (command: string, args: string[], options: Record<string, unknown>) => {
        asyncCalls.push({ command, args, options });
        return fakeChild;
      },
    });
    expect(asyncResult).toBe(fakeChild);
    expect(asyncCalls).toEqual([
      {
        command: '"C:\\My Repo\\node_modules\\.bin\\next.cmd"',
        args: ['build'],
        options: { cwd: 'C:\\My Repo\\.next\\export-stage', shell: true },
      },
    ]);
  });

  it('formats spawn errors with both message and error code', () => {
    const einval = Object.assign(new Error('Invalid argument'), { code: 'EINVAL' });
    expect(formatSpawnError(einval, 'npm.cmd')).toBe(
      'Failed to spawn "npm.cmd": Invalid argument (EINVAL)'
    );
    expect(formatSpawnError(einval)).toBe('Invalid argument (EINVAL)');

    const enoent = Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' });
    expect(formatSpawnError(enoent, 'docker')).toBe(
      'Failed to spawn "docker": spawn docker ENOENT'
    );

    expect(formatSpawnError(new Error('Unexpected failure'))).toBe('Unexpected failure');
    expect(formatSpawnError(null)).toBe('');
  });

  it('prevents shell-less .cmd spawns in local onboarding scripts and POSIX inline env syntax in preview:export', () => {
    const repoRoot = process.cwd();
    const onboardingScripts = [
      'scripts/setup-local.mjs',
      'scripts/build-export.mjs',
      'scripts/demo-local.mjs',
      'scripts/serve-static-export.mjs',
    ];

    for (const relPath of onboardingScripts) {
      const content = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
      expect(content).not.toMatch(/from\s+['"]node:child_process['"]/);
      expect(content).not.toMatch(/from\s+['"]child_process['"]/);
      expect(content).not.toMatch(/\bspawnSync?\s*\([^)]*\.cmd['"`]/);
    }

    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    const previewScript = pkg.scripts['preview:export'];
    expect(previewScript).toBe('node scripts/serve-static-export.mjs --default-base-path=""');
    expect(previewScript).not.toMatch(/\$\{/);
    expect(previewScript).not.toMatch(/^[A-Z0-9_]+=/);
  });
});
