import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatSpawnError,
  resolveNpmCommand,
  spawnCommandSync,
} from './lib/spawn-command.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = path.resolve(SCRIPT_DIR, '..');

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_SALT_LENGTH = 16;
const SCRYPT_PARAMS = {
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 32 * 1024 * 1024,
};

const PLACEHOLDER_ADMIN_HASHES = new Set([
  'scrypt:c2FsdA==:aGFzaA==',
  'scrypt:AAAAAAAAAAAAAAAAAAAAAA==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
  'scrypt:d2VkZGluZy1lMmUtc2FsdA==:q++ok9TyDBa8bSKUlVR+j/tjiVTGj95CWT5HK8KkpIHzWRnv2t2hAhDz2PkdPUDsMO+ulGpXGCFQAqDKwK7Lxw==',
]);

const PLACEHOLDER_GUEST_PASSCODES = new Set([
  'your-unique-guest-passcode',
  'replace-with-unique-guest-passcode',
]);

const PLACEHOLDER_GUEST_SESSION_SECRETS = new Set([
  'your-dedicated-guest-session-secret',
  'replace-with-random-secret-at-least-32-characters',
]);

export function formatSetupUsage() {
  return [
    'Usage: node scripts/setup-local.mjs [options]',
    '',
    'Bootstrap a local development environment (.env, scrypt ADMIN_PASSWORD hash,',
    'placeholder guest secrets, PostgreSQL via Docker Compose, preflight check, and migrations).',
    '',
    'Options:',
    '  --force               Overwrite an existing .env file from .env.example',
    '  --password <value>    Use an explicit admin password instead of generating a random one',
    '  --skip-docker         Skip starting PostgreSQL with "docker compose up -d --wait db"',
    '  -h, --help            Show this help message',
  ].join('\n');
}

export function parseSetupArgs(argv = process.argv.slice(2)) {
  const options = {
    force: false,
    password: undefined,
    skipDocker: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--force') {
      options.force = true;
      continue;
    }
    if (arg === '--skip-docker') {
      options.skipDocker = true;
      continue;
    }
    if (arg === '--password') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new Error('Missing password value after --password.');
      }
      if (next.length === 0) {
        throw new Error('Password provided to --password must not be empty.');
      }
      options.password = next;
      i += 1;
      continue;
    }
    if (arg.startsWith('--password=')) {
      const val = arg.slice('--password='.length);
      if (val.length === 0) {
        throw new Error('Password provided to --password must not be empty.');
      }
      options.password = val;
      continue;
    }
    throw new Error(`Unknown option "${arg}". Run with --help for usage.`);
  }

  return options;
}

export function hashAdminPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Password must be a non-empty string.');
  }
  const salt = crypto.randomBytes(SCRYPT_SALT_LENGTH);
  const derivedKey = crypto.scryptSync(password, salt, SCRYPT_KEY_LENGTH, SCRYPT_PARAMS);
  return `scrypt:${salt.toString('base64')}:${derivedKey.toString('base64')}`;
}

function generateLocalPassword() {
  return crypto.randomBytes(12).toString('base64url');
}

function generateLocalGuestPasscode() {
  return `local-guest-${crypto.randomBytes(6).toString('hex')}`;
}

function generateLocalGuestSessionSecret() {
  return crypto.randomBytes(32).toString('hex');
}

function unquoteEnvValue(rawValue) {
  const trimmed = rawValue.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function findEnvVarValue(content, key) {
  const pattern = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*)$`, 'm');
  const match = content.match(pattern);
  if (!match) {
    return null;
  }
  return unquoteEnvValue(match[1]);
}

function setEnvVarValue(content, key, value) {
  const pattern = new RegExp(`^(\\s*(?:export\\s+)?)${key}\\s*=.*$`, 'm');
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const replacementLine = `${key}="${escaped}"`;
  if (pattern.test(content)) {
    return content.replace(pattern, `$1${replacementLine}`);
  }
  const suffix = content.endsWith('\n') || content.length === 0 ? '' : '\n';
  return `${content}${suffix}${replacementLine}\n`;
}

export function bootstrapEnvFile(options = {}) {
  const rootDir = options.rootDir ?? DEFAULT_ROOT_DIR;
  const force = Boolean(options.force);
  const explicitPassword = options.password;

  const envExamplePath = path.join(rootDir, '.env.example');
  const envPath = path.join(rootDir, '.env');

  if (!fs.existsSync(envExamplePath)) {
    throw new Error(`Template file not found at ${envExamplePath}.`);
  }

  const existedBefore = fs.existsSync(envPath);
  let createdEnv = false;

  if (!existedBefore || force) {
    fs.copyFileSync(envExamplePath, envPath);
    createdEnv = true;
  }

  let envContent = fs.readFileSync(envPath, 'utf8');
  let modified = false;
  let generatedAdminPassword = null;
  let updatedAdminPassword = false;
  let updatedGuestPasscode = false;
  let updatedGuestSessionSecret = false;

  const currentAdminPassword = findEnvVarValue(envContent, 'ADMIN_PASSWORD');
  const hasPlaceholderAdmin =
    !currentAdminPassword || PLACEHOLDER_ADMIN_HASHES.has(currentAdminPassword);

  if (explicitPassword !== undefined || force || !existedBefore || hasPlaceholderAdmin) {
    const plainPassword = explicitPassword ?? generateLocalPassword();
    const scryptHash = hashAdminPassword(plainPassword);
    envContent = setEnvVarValue(envContent, 'ADMIN_PASSWORD', scryptHash);
    modified = true;
    updatedAdminPassword = true;
    if (explicitPassword === undefined) {
      generatedAdminPassword = plainPassword;
    }
  }

  const currentGuestPasscode = findEnvVarValue(envContent, 'GUEST_PASSCODE');
  let nextGuestPasscode = currentGuestPasscode;
  if (!currentGuestPasscode || PLACEHOLDER_GUEST_PASSCODES.has(currentGuestPasscode)) {
    nextGuestPasscode = generateLocalGuestPasscode();
    envContent = setEnvVarValue(envContent, 'GUEST_PASSCODE', nextGuestPasscode);
    modified = true;
    updatedGuestPasscode = true;
  }

  const currentGuestSessionSecret = findEnvVarValue(envContent, 'GUEST_SESSION_SECRET');
  if (
    !currentGuestSessionSecret ||
    PLACEHOLDER_GUEST_SESSION_SECRETS.has(currentGuestSessionSecret) ||
    currentGuestSessionSecret === nextGuestPasscode
  ) {
    let nextSecret = generateLocalGuestSessionSecret();
    while (nextSecret === nextGuestPasscode) {
      nextSecret = generateLocalGuestSessionSecret();
    }
    envContent = setEnvVarValue(envContent, 'GUEST_SESSION_SECRET', nextSecret);
    modified = true;
    updatedGuestSessionSecret = true;
  }

  if (modified) {
    fs.writeFileSync(envPath, envContent, 'utf8');
  }

  return {
    envPath,
    createdEnv,
    preservedExistingEnv: existedBefore && !force,
    updatedAdminPassword,
    generatedAdminPassword,
    updatedGuestPasscode,
    updatedGuestSessionSecret,
  };
}

function defaultRunCommand(command, args, cwd) {
  return spawnCommandSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: process.env,
  });
}

export function runSetupLocal(options = {}) {
  const rootDir = options.rootDir ?? DEFAULT_ROOT_DIR;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const log = options.log ?? ((msg) => console.log(msg));
  const errorLog = options.errorLog ?? ((msg) => console.error(msg));
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const npmInvocation = options.npmBin !== undefined
    ? { command: options.npmBin, prefixArgs: [] }
    : resolveNpmCommand({
      env,
      execPath,
      platform,
      existsSync: options.existsSync,
    });

  if (options.help) {
    log(formatSetupUsage());
    return 0;
  }

  let envResult;
  try {
    envResult = bootstrapEnvFile({
      rootDir,
      force: options.force,
      password: options.password,
    });
  } catch (err) {
    errorLog(`Failed to configure .env: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  if (envResult.createdEnv) {
    log(
      options.force
        ? 'Recreated .env from .env.example (--force).'
        : 'Created .env from .env.example.'
    );
  } else {
    log('Kept existing .env (pass --force to overwrite from .env.example).');
  }

  if (envResult.generatedAdminPassword) {
    log(`Generated local ADMIN_PASSWORD (shown once): ${envResult.generatedAdminPassword}`);
    log('Save this password to sign in to Step 1 of the First-Run Setup Wizard or /admin/login.');
  } else if (envResult.updatedAdminPassword) {
    log('Updated ADMIN_PASSWORD in .env using the provided --password value.');
  }

  if (envResult.updatedGuestPasscode || envResult.updatedGuestSessionSecret) {
    log('Replaced placeholder guest credentials in .env for local and Docker Compose parity.');
  }

  if (!options.skipDocker) {
    log('Starting local PostgreSQL container (docker compose up -d --wait db)...');
    const dockerRes = runCommand('docker', ['compose', 'up', '-d', '--wait', 'db'], rootDir);
    if (dockerRes.error || dockerRes.status !== 0) {
      if (dockerRes.error) {
        errorLog(formatSpawnError(dockerRes.error, 'docker'));
      }
      errorLog('Failed to start PostgreSQL via Docker Compose.');
      errorLog(
        'Hint: Ensure Docker Desktop or the Docker daemon is running, or configure DATABASE_URL in .env and re-run with "npm run setup:local -- --skip-docker".'
      );
      errorLog(
        'To explore the app without Docker or PostgreSQL, run "npm run demo:local" for the static showcase.'
      );
      return 1;
    }
  } else {
    log('Skipping Docker Compose database startup (--skip-docker).');
  }

  log('Validating .env configuration (npm run preflight:env)...');
  const preflightRes = runCommand(
    npmInvocation.command,
    [...npmInvocation.prefixArgs, 'run', 'preflight:env'],
    rootDir
  );
  if (preflightRes.error || preflightRes.status !== 0) {
    if (preflightRes.error) {
      errorLog(formatSpawnError(preflightRes.error, npmInvocation.command));
    }
    errorLog('Environment preflight failed. Fix the issues reported above and re-run setup:local.');
    return 1;
  }

  log('Applying Prisma migrations (npm run migrate:dev)...');
  const migrateRes = runCommand(
    npmInvocation.command,
    [...npmInvocation.prefixArgs, 'run', 'migrate:dev'],
    rootDir
  );
  if (migrateRes.error || migrateRes.status !== 0) {
    if (migrateRes.error) {
      errorLog(formatSpawnError(migrateRes.error, npmInvocation.command));
    }
    errorLog('Prisma migrations failed. Verify PostgreSQL is reachable at DATABASE_URL and retry.');
    return 1;
  }

  log('');
  log('Local setup complete. Start the development server with:');
  log('  npm run dev');
  log('Then open http://localhost:3000 to launch the First-Run Setup Wizard.');
  return 0;
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  let parsed;
  try {
    parsed = parseSetupArgs();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  const exitCode = runSetupLocal(parsed);
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
