import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';

const WINDOWS_BATCH_COMMAND_RE = /\.(?:cmd|bat)$/i;
const NODE_SCRIPT_RE = /\.(?:[cm]?js)$/i;

export function isWindowsBatchCommand(command, platform = process.platform) {
  return platform === 'win32' && WINDOWS_BATCH_COMMAND_RE.test(String(command || '').trim());
}

function quoteWindowsShellToken(token) {
  const value = String(token);
  if (!/\s/.test(value)) {
    return value;
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    return value;
  }
  return `"${value}"`;
}

export function resolveSpawnInvocation(command, args = [], options = {}) {
  const {
    platform = process.platform,
    shell,
    ...restOptions
  } = options;

  const useShell = shell !== undefined ? shell : isWindowsBatchCommand(command, platform);
  /** @type {{ shell?: boolean | string; [key: string]: unknown }} */
  const spawnOptions = { ...restOptions };
  if (useShell) {
    spawnOptions.shell = useShell;
  } else if (shell === false) {
    spawnOptions.shell = false;
  }

  const shouldQuoteForWindowsShell = platform === 'win32' && Boolean(useShell);
  const resolvedCommand = shouldQuoteForWindowsShell
    ? quoteWindowsShellToken(command)
    : command;
  const resolvedArgs = shouldQuoteForWindowsShell
    ? args.map((arg) => quoteWindowsShellToken(arg))
    : [...args];

  return {
    command: resolvedCommand,
    args: resolvedArgs,
    options: spawnOptions,
  };
}

export function resolveNpmCommand(options = {}) {
  const {
    env = process.env,
    execPath = process.execPath,
    platform = process.platform,
    existsSync = fs.existsSync,
  } = options;

  const npmExecPath = typeof env?.npm_execpath === 'string' ? env.npm_execpath.trim() : '';
  if (npmExecPath && NODE_SCRIPT_RE.test(npmExecPath) && existsSync(npmExecPath)) {
    return {
      command: execPath,
      prefixArgs: [npmExecPath],
    };
  }

  return {
    command: platform === 'win32' ? 'npm.cmd' : 'npm',
    prefixArgs: [],
  };
}

export function spawnCommandSync(command, args = [], options = {}) {
  const { spawnSyncImpl = spawnSync, ...spawnOpts } = options;
  const invocation = resolveSpawnInvocation(command, args, spawnOpts);
  return spawnSyncImpl(invocation.command, invocation.args, invocation.options);
}

export function spawnCommand(command, args = [], options = {}) {
  const { spawnImpl = spawn, ...spawnOpts } = options;
  const invocation = resolveSpawnInvocation(command, args, spawnOpts);
  return spawnImpl(invocation.command, invocation.args, invocation.options);
}

export function formatSpawnError(error, command) {
  if (!error) {
    return '';
  }

  let detail;
  if (error instanceof Error) {
    const code = typeof error.code === 'string' && error.code.length > 0 ? error.code : null;
    if (code && !error.message.includes(code)) {
      detail = `${error.message} (${code})`;
    } else {
      detail = error.message || code || 'Unknown spawn error';
    }
  } else {
    detail = String(error);
  }

  return command ? `Failed to spawn "${command}": ${detail}` : detail;
}
