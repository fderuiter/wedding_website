/**
 * @jest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyPassword } from '../src/utils/password';
import {
  isValidProductionScryptHash,
  parseDotenvContent,
  runEnvPreflightFile,
} from './preflight-env';
import {
  bootstrapEnvFile,
  formatSetupUsage,
  hashAdminPassword,
  parseSetupArgs,
  runSetupLocal,
} from './setup-local.mjs';

describe('scripts/setup-local.mjs', () => {
  const repoRoot = process.cwd();
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-local-test-'));
    fs.copyFileSync(path.join(repoRoot, '.env.example'), path.join(tempDir, '.env.example'));
    fs.copyFileSync(
      path.join(repoRoot, 'docker-compose.yml'),
      path.join(tempDir, 'docker-compose.yml')
    );
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses CLI flags and rejects invalid options', () => {
    expect(parseSetupArgs([])).toEqual({
      force: false,
      password: undefined,
      skipDocker: false,
      help: false,
    });
    expect(parseSetupArgs(['--force', '--skip-docker', '--password', 'my-secret'])).toEqual({
      force: true,
      password: 'my-secret',
      skipDocker: true,
      help: false,
    });
    expect(parseSetupArgs(['--password=inline-secret', '-h'])).toEqual({
      force: false,
      password: 'inline-secret',
      skipDocker: false,
      help: true,
    });

    expect(() => parseSetupArgs(['--password'])).toThrow(/Missing password value/);
    expect(() => parseSetupArgs(['--password='])).toThrow(/must not be empty/);
    expect(() => parseSetupArgs(['--unknown'])).toThrow(/Unknown option/);
    expect(formatSetupUsage()).toContain('--skip-docker');
  });

  it('generates 16-byte salt and 64-byte scrypt hashes compatible with verifyPassword and preflight-env', async () => {
    const hash = hashAdminPassword('local-wizard-pass-2026');
    expect(isValidProductionScryptHash(hash)).toBe(true);
    await expect(verifyPassword('local-wizard-pass-2026', hash)).resolves.toBe(true);
    await expect(verifyPassword('wrong-password', hash)).resolves.toBe(false);
  });

  it('creates .env from .env.example, replaces placeholder secrets, and passes preflight with zero warnings', async () => {
    const result = bootstrapEnvFile({ rootDir: tempDir });
    expect(result.createdEnv).toBe(true);
    expect(result.preservedExistingEnv).toBe(false);
    expect(result.updatedAdminPassword).toBe(true);
    expect(result.generatedAdminPassword).toBeTruthy();
    expect(result.updatedGuestPasscode).toBe(true);
    expect(result.updatedGuestSessionSecret).toBe(true);

    const parsed = parseDotenvContent(fs.readFileSync(path.join(tempDir, '.env'), 'utf8'));
    const adminHash = parsed.get('ADMIN_PASSWORD')?.value ?? '';
    const guestPasscode = parsed.get('GUEST_PASSCODE')?.value ?? '';
    const guestSessionSecret = parsed.get('GUEST_SESSION_SECRET')?.value ?? '';

    expect(isValidProductionScryptHash(adminHash)).toBe(true);
    await expect(verifyPassword(result.generatedAdminPassword!, adminHash)).resolves.toBe(true);
    expect(guestPasscode).not.toBe('your-unique-guest-passcode');
    expect(guestSessionSecret).not.toBe('your-dedicated-guest-session-secret');
    expect(guestSessionSecret.length).toBeGreaterThanOrEqual(32);
    expect(guestSessionSecret).not.toBe(guestPasscode);

    const preflightDev = runEnvPreflightFile({
      cwd: tempDir,
      envFile: '.env',
      mode: 'development',
    });
    expect(preflightDev.ok).toBe(true);
    expect(preflightDev.warnings).toHaveLength(0);
  });

  it('never overwrites an existing configured .env unless --force is passed', async () => {
    const firstHash = hashAdminPassword('existing-pass');
    const existingEnv = [
      'DATABASE_URL="postgresql://wedding:custom@localhost:5432/wedding?schema=public"',
      'DB_PASSWORD="custom"',
      `ADMIN_PASSWORD="${firstHash}"`,
      'ALLOWED_HOSTS="localhost,127.0.0.1"',
      'GUEST_PASSCODE="my-custom-passcode"',
      'GUEST_SESSION_SECRET="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"',
      'CUSTOM_FLAG="keep-me"',
    ].join('\n');
    fs.writeFileSync(path.join(tempDir, '.env'), `${existingEnv}\n`, 'utf8');

    const preserved = bootstrapEnvFile({ rootDir: tempDir });
    expect(preserved.createdEnv).toBe(false);
    expect(preserved.preservedExistingEnv).toBe(true);
    expect(preserved.updatedAdminPassword).toBe(false);
    expect(preserved.generatedAdminPassword).toBeNull();
    expect(fs.readFileSync(path.join(tempDir, '.env'), 'utf8')).toContain('CUSTOM_FLAG="keep-me"');

    const overwritten = bootstrapEnvFile({
      rootDir: tempDir,
      force: true,
      password: 'forced-new-password',
    });
    expect(overwritten.createdEnv).toBe(true);
    expect(overwritten.updatedAdminPassword).toBe(true);
    expect(overwritten.generatedAdminPassword).toBeNull();

    const parsed = parseDotenvContent(fs.readFileSync(path.join(tempDir, '.env'), 'utf8'));
    expect(parsed.has('CUSTOM_FLAG')).toBe(false);
    await expect(
      verifyPassword('forced-new-password', parsed.get('ADMIN_PASSWORD')?.value ?? '')
    ).resolves.toBe(true);
  });

  it('runs docker compose --wait, preflight:env, and migrate:dev, and honors --skip-docker', () => {
    const calls: Array<{ command: string; args: string[]; cwd: string }> = [];
    const logs: string[] = [];
    const errors: string[] = [];

    const exitCode = runSetupLocal({
      rootDir: tempDir,
      npmBin: 'npm',
      runCommand: (command: string, args: string[], cwd: string) => {
        calls.push({ command, args, cwd });
        return { status: 0 };
      },
      log: (msg: string) => logs.push(msg),
      errorLog: (msg: string) => errors.push(msg),
    });

    expect(exitCode).toBe(0);
    expect(errors).toEqual([]);
    expect(calls).toEqual([
      { command: 'docker', args: ['compose', 'up', '-d', '--wait', 'db'], cwd: tempDir },
      { command: 'npm', args: ['run', 'preflight:env'], cwd: tempDir },
      { command: 'npm', args: ['run', 'migrate:dev'], cwd: tempDir },
    ]);
    const joinedLogs = logs.join('\n');
    expect(joinedLogs).toContain('Generated local ADMIN_PASSWORD (shown once):');
    expect(joinedLogs).toContain('npm run dev');
    expect(joinedLogs).toContain('http://localhost:3000');

    const skipCalls: Array<{ command: string; args: string[] }> = [];
    const skipExit = runSetupLocal({
      rootDir: tempDir,
      skipDocker: true,
      npmBin: 'npm',
      runCommand: (command: string, args: string[]) => {
        skipCalls.push({ command, args });
        return { status: 0 };
      },
      log: () => {},
      errorLog: () => {},
    });
    expect(skipExit).toBe(0);
    expect(skipCalls).toEqual([
      { command: 'npm', args: ['run', 'preflight:env'] },
      { command: 'npm', args: ['run', 'migrate:dev'] },
    ]);
  });

  it('prints a clear hint and exits 1 when Docker is unavailable', () => {
    const errors: string[] = [];
    const exitCode = runSetupLocal({
      rootDir: tempDir,
      npmBin: 'npm',
      runCommand: () => ({ status: null, error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }),
      log: () => {},
      errorLog: (msg: string) => errors.push(msg),
    });

    expect(exitCode).toBe(1);
    const joinedErrors = errors.join('\n');
    expect(joinedErrors).toContain('ENOENT');
    expect(joinedErrors).toContain('Docker');
    expect(joinedErrors).toContain('--skip-docker');
    expect(joinedErrors).toContain('npm run demo:local');
  });

  it('uses process.execPath with npm_execpath on win32 when available and falls back to npm.cmd when absent', () => {
    const callsViaExecPath: Array<{ command: string; args: string[]; cwd: string }> = [];
    const execPathExit = runSetupLocal({
      rootDir: tempDir,
      skipDocker: true,
      platform: 'win32',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      env: { npm_execpath: 'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js' },
      existsSync: () => true,
      runCommand: (command: string, args: string[], cwd: string) => {
        callsViaExecPath.push({ command, args, cwd });
        return { status: 0 };
      },
      log: () => {},
      errorLog: () => {},
    });
    expect(execPathExit).toBe(0);
    expect(callsViaExecPath).toEqual([
      {
        command: 'C:\\Program Files\\nodejs\\node.exe',
        args: ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js', 'run', 'preflight:env'],
        cwd: tempDir,
      },
      {
        command: 'C:\\Program Files\\nodejs\\node.exe',
        args: ['C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js', 'run', 'migrate:dev'],
        cwd: tempDir,
      },
    ]);

    const callsViaCmdFallback: Array<{ command: string; args: string[]; cwd: string }> = [];
    const fallbackExit = runSetupLocal({
      rootDir: tempDir,
      skipDocker: true,
      platform: 'win32',
      env: {},
      existsSync: () => false,
      runCommand: (command: string, args: string[], cwd: string) => {
        callsViaCmdFallback.push({ command, args, cwd });
        return { status: 0 };
      },
      log: () => {},
      errorLog: () => {},
    });
    expect(fallbackExit).toBe(0);
    expect(callsViaCmdFallback).toEqual([
      { command: 'npm.cmd', args: ['run', 'preflight:env'], cwd: tempDir },
      { command: 'npm.cmd', args: ['run', 'migrate:dev'], cwd: tempDir },
    ]);
  });

  it('logs underlying spawn error details for docker, preflight:env, and migrate:dev failures', () => {
    const dockerErrors: string[] = [];
    const dockerExit = runSetupLocal({
      rootDir: tempDir,
      npmBin: 'npm.cmd',
      runCommand: () => ({
        status: null,
        error: Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }),
      }),
      log: () => {},
      errorLog: (msg: string) => dockerErrors.push(msg),
    });
    expect(dockerExit).toBe(1);
    expect(dockerErrors[0]).toContain('Failed to spawn "docker"');
    expect(dockerErrors[0]).toContain('ENOENT');

    const preflightErrors: string[] = [];
    const preflightExit = runSetupLocal({
      rootDir: tempDir,
      skipDocker: true,
      npmBin: 'npm.cmd',
      runCommand: () => ({
        status: null,
        error: Object.assign(new Error('Invalid argument'), { code: 'EINVAL' }),
      }),
      log: () => {},
      errorLog: (msg: string) => preflightErrors.push(msg),
    });
    expect(preflightExit).toBe(1);
    expect(preflightErrors[0]).toContain('Failed to spawn "npm.cmd"');
    expect(preflightErrors[0]).toContain('Invalid argument');
    expect(preflightErrors[0]).toContain('EINVAL');
    expect(preflightErrors.join('\n')).toContain('Environment preflight failed.');

    const migrateErrors: string[] = [];
    let callCount = 0;
    const migrateExit = runSetupLocal({
      rootDir: tempDir,
      skipDocker: true,
      npmBin: 'npm.cmd',
      runCommand: () => {
        callCount += 1;
        if (callCount === 1) {
          return { status: 0 };
        }
        return {
          status: null,
          error: Object.assign(new Error('Permission denied'), { code: 'EACCES' }),
        };
      },
      log: () => {},
      errorLog: (msg: string) => migrateErrors.push(msg),
    });
    expect(migrateExit).toBe(1);
    expect(migrateErrors[0]).toContain('Failed to spawn "npm.cmd"');
    expect(migrateErrors[0]).toContain('Permission denied');
    expect(migrateErrors[0]).toContain('EACCES');
    expect(migrateErrors.join('\n')).toContain('Prisma migrations failed.');
  });
});
