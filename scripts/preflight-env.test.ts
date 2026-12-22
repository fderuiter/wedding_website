import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  buildEntriesFromProcessEnv,
  type CliRunResult,
  extractComposeRequiredGuards,
  formatPreflightReport,
  isValidProductionScryptHash,
  type ParsedDotenvEntry,
  parseDotenvContent,
  type PreflightIssue,
  type PreflightMode,
  type PreflightResult,
  type PreflightTarget,
  type PreflightValidationOptions,
  runEnvPreflightFile,
  runEnvPreflightProcessEnv,
  runPreflightCli,
  validateOperatorEnv,
} from './preflight-env';

function generateValidAdminScryptHash(password: string = 'test-strong-operator-password'): string {
  const salt = crypto.randomBytes(16);
  const derivedKey = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt:${salt.toString('base64')}:${derivedKey.toString('base64')}`;
}

describe('scripts/preflight-env.ts', () => {
  const repoRoot = process.cwd();
  const liveComposeRaw = fs.readFileSync(path.join(repoRoot, 'docker-compose.yml'), 'utf8');
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-env-test-'));
    fs.copyFileSync(path.join(repoRoot, 'docker-compose.yml'), path.join(tempDir, 'docker-compose.yml'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses .env assignments with comments, export prefixes, single/double quotes, and inline comments', () => {
    const parsed: Map<string, ParsedDotenvEntry> = parseDotenvContent([
      '# Header comment',
      'export NODE_ENV=production # trailing comment',
      'GUEST_PASSCODE="celebrate-together-2027"',
      'GUEST_SESSION_SECRET=\'literal-$not-interpolated-secret-value-32chars\'',
    ].join('\n'));

    expect(parsed.get('NODE_ENV')?.value).toBe('production');
    expect(parsed.get('GUEST_PASSCODE')?.quoteStyle).toBe('double');
    expect(parsed.get('GUEST_SESSION_SECRET')?.quoteStyle).toBe('single');
    expect(parsed.get('GUEST_SESSION_SECRET')?.value).toBe('literal-$not-interpolated-secret-value-32chars');
  });

  it('extracts all mandatory :? secret guards from live docker-compose.yml', () => {
    const guards = extractComposeRequiredGuards(liveComposeRaw);
    expect(guards).toEqual(
      expect.arrayContaining([
        'DB_PASSWORD',
        'GUEST_PASSCODE',
        'GUEST_SESSION_SECRET',
      ])
    );
    expect(guards).not.toContain('ADMIN_PASSWORD');
  });

  it('exits 0 when a .env file satisfies all production and Docker Compose secret rules', () => {
    const validHash = generateValidAdminScryptHash();
    expect(isValidProductionScryptHash(validHash)).toBe(true);

    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(
      envPath,
      [
        'DB_USER=wedding',
        'DB_PASSWORD=a9f3e71b24c80d6512ab98cd34ef56789012abcd3456ef78',
        'DB_NAME=wedding',
        `ADMIN_PASSWORD="${validHash}"`,
        'ALLOWED_HOSTS="wedding.example.com,localhost,127.0.0.1"',
        'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
        'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
        'TRUST_PROXY=true',
        'E2E_TEST=false',
      ].join('\n'),
      'utf8'
    );

    const cliRes: CliRunResult = runPreflightCli(['--env-file', envPath], tempDir);
    expect(cliRes.exitCode).toBe(0);
    expect(cliRes.stderr).toBe('');
    expect(cliRes.stdout).toContain('Environment preflight passed');
    expect(cliRes.stdout).toContain('DB_PASSWORD');
  });

  it('supports --no-compose / --target host when DATABASE_URL is set without DB_PASSWORD', () => {
    const validHash = generateValidAdminScryptHash();
    const envPath = path.join(tempDir, '.env.host');
    const target: PreflightTarget = 'host';
    fs.writeFileSync(
      envPath,
      [
        'NODE_ENV=production',
        'DATABASE_URL="postgresql://wedding_app:9a8b7c6d5e4f3a2b1c0d@db.internal:5432/wedding?schema=public"',
        `ADMIN_PASSWORD="${validHash}"`,
        'ALLOWED_HOSTS="wedding.example.com,localhost"',
        'GUEST_PASSCODE="harbor-lights-2027"',
        'GUEST_SESSION_SECRET="1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b"',
      ].join('\n'),
      'utf8'
    );

    const fileResult: PreflightResult = runEnvPreflightFile({
      cwd: tempDir,
      envFile: '.env.host',
      target,
    });
    expect(fileResult.ok).toBe(true);
    expect(formatPreflightReport(fileResult)).toContain('[target=host]');

    const noComposeCli = runPreflightCli(['--no-compose', envPath], tempDir);
    expect(noComposeCli.exitCode).toBe(0);
  });

  it('exits non-zero in --mode production for .env.example defaults, legacy 32-byte/4-byte scrypt hashes, short session secrets, unpaired Stripe keys, incomplete S3 keys, and missing :? guards', () => {
    const legacy32ByteKey = Buffer.alloc(32, 7).toString('base64');
    const valid16ByteSalt = Buffer.alloc(16, 3).toString('base64');
    const legacy32ByteScrypt = `scrypt:${valid16ByteSalt}:${legacy32ByteKey}`;
    expect(isValidProductionScryptHash(legacy32ByteScrypt)).toBe(false);

    const envPath = path.join(tempDir, '.env');
    fs.writeFileSync(
      envPath,
      [
        'DATABASE_URL="postgresql://wedding:wedding123@localhost:5432/wedding?schema=public"',
        `ADMIN_PASSWORD="${legacy32ByteScrypt}"`,
        'GUEST_PASSCODE="wedding2026"',
        'GUEST_SESSION_SECRET="too-short-secret"',
        'STRIPE_SECRET_KEY="sk_live_valid_looking_unpaired"',
        'S3_BUCKET="partial-bucket-only"',
        'E2E_TEST=true',
      ].join('\n'),
      'utf8'
    );

    const cliRes = runPreflightCli(['--mode', 'production', '--env-file', envPath], tempDir);
    expect(cliRes.exitCode).toBe(1);
    expect(cliRes.stdout).toBe('');
    expect(cliRes.stderr).toContain('[mode=production]');
    expect(cliRes.stderr).toContain('[DB_PASSWORD]');
    expect(cliRes.stderr).toContain('[ADMIN_PASSWORD]');
    expect(cliRes.stderr).toContain('[GUEST_PASSCODE]');
    expect(cliRes.stderr).toContain('[GUEST_SESSION_SECRET]');
    expect(cliRes.stderr).toContain('[NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY]');
    expect(cliRes.stderr).toContain('[S3_REGION]');
    expect(cliRes.stderr).toContain('[E2E_TEST]');
  });

  it('passes fresh .env.example and .env.local copies in development mode while rejecting placeholder secrets in --mode production or NODE_ENV=production', () => {
    const exampleAsLocal = path.join(tempDir, '.env.local');
    fs.copyFileSync(path.join(repoRoot, '.env.example'), exampleAsLocal);

    // 1. Default development mode discovers .env.local via cascade and passes
    const devLocalRes = runPreflightCli([], tempDir);
    expect(devLocalRes.exitCode).toBe(0);
    expect(devLocalRes.stdout).toContain('".env.local"');
    expect(devLocalRes.stdout).toContain('[mode=development]');

    // 2. Fresh .env.example copy at .env passes in explicit --mode=development
    fs.unlinkSync(exampleAsLocal);
    const exampleCopy = path.join(tempDir, '.env');
    fs.copyFileSync(path.join(repoRoot, '.env.example'), exampleCopy);
    const devModeExplicit: PreflightMode = 'development';
    const devExampleRes = runPreflightCli([`--mode=${devModeExplicit}`], tempDir);
    expect(devExampleRes.exitCode).toBe(0);
    expect(devExampleRes.stdout).toContain('[mode=development]');

    // 3. Rejects .env.example and .env.ci in --mode production
    const cliRes = runPreflightCli(['--mode', 'production', '--env-file', exampleCopy], tempDir);
    expect(cliRes.exitCode).toBe(1);
    expect(cliRes.stderr).toContain('[DB_PASSWORD]');
    expect(cliRes.stderr).toContain('[ADMIN_PASSWORD]');
    expect(cliRes.stderr).toContain('[GUEST_PASSCODE]');
    expect(cliRes.stderr).toContain('[GUEST_SESSION_SECRET]');

    const ciCopy = path.join(tempDir, '.env.ci.copy');
    fs.copyFileSync(path.join(repoRoot, '.env.ci'), ciCopy);
    const ciCliRes = runPreflightCli(['--mode=production', '--env-file', ciCopy], tempDir);
    expect(ciCliRes.exitCode).toBe(1);
    expect(ciCliRes.stderr).toContain('[DB_PASSWORD]');
    expect(ciCliRes.stderr).toContain('[ADMIN_PASSWORD]');
    expect(ciCliRes.stderr).toContain('[GUEST_PASSCODE]');
    expect(ciCliRes.stderr).toContain('[GUEST_SESSION_SECRET]');
    expect(ciCliRes.stderr).toContain('[E2E_TEST]');

    // 4. Enforces production secret blocklists when NODE_ENV=production is set in process.env or .env
    const mutableEnv = process.env as Record<string, string | undefined>;
    const originalNodeEnv = mutableEnv.NODE_ENV;
    try {
      mutableEnv.NODE_ENV = 'production';
      const envVarProdRes = runPreflightCli(['--env-file', exampleCopy], tempDir);
      expect(envVarProdRes.exitCode).toBe(1);
      expect(envVarProdRes.stderr).toContain('[mode=production]');
      expect(envVarProdRes.stderr).toContain('[ADMIN_PASSWORD]');
    } finally {
      if (originalNodeEnv === undefined) {
        delete mutableEnv.NODE_ENV;
      } else {
        mutableEnv.NODE_ENV = originalNodeEnv;
      }
    }

    fs.appendFileSync(exampleCopy, '\nNODE_ENV=production\n', 'utf8');
    const fileProdRes = runPreflightCli(['--env-file', exampleCopy], tempDir);
    expect(fileProdRes.exitCode).toBe(1);
    expect(fileProdRes.stderr).toContain('[mode=production]');
    expect(fileProdRes.stderr).toContain('[GUEST_PASSCODE]');
  });

  it('cascades .env.development.local > .env.local > .env.development > .env like dotenv -c development', () => {
    const validHash = generateValidAdminScryptHash();
    // Base .env has broken scrypt format and missing DB_PASSWORD
    fs.writeFileSync(
      path.join(tempDir, '.env'),
      [
        'ADMIN_PASSWORD="plaintext-broken-in-base-env"',
        'GUEST_PASSCODE="wedding2026"',
        'GUEST_SESSION_SECRET="short-dev-secret"',
      ].join('\n'),
      'utf8'
    );
    // .env.development supplies DB_PASSWORD
    fs.writeFileSync(path.join(tempDir, '.env.development'), 'DB_PASSWORD="dev-password-1"\n', 'utf8');
    // .env.local overrides ADMIN_PASSWORD with valid scrypt hash, plus an invalid STRIPE_SECRET_KEY
    fs.writeFileSync(
      path.join(tempDir, '.env.local'),
      [`ADMIN_PASSWORD="${validHash}"`, 'STRIPE_SECRET_KEY="bad_prefix_in_env_local"'].join('\n'),
      'utf8'
    );
    // .env.development.local wins with paired valid Stripe test keys
    fs.writeFileSync(
      path.join(tempDir, '.env.development.local'),
      [
        'STRIPE_SECRET_KEY="sk_test_real_looking_dev_key"',
        'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY="pk_test_real_looking_dev_key"',
      ].join('\n'),
      'utf8'
    );

    const cascadeRes = runEnvPreflightFile({ cwd: tempDir });
    expect(cascadeRes.ok).toBe(true);
    expect(cascadeRes.mode).toBe('development');
    expect(cascadeRes.envFilePath).toBe('.env.development.local, .env.local, .env.development, .env');
  });

  it('validates CONTAINER_DATABASE_URL and CONTAINER_POSTGRES_URL_NON_POOLING overrides in compose mode without leaking credentials', () => {
    const validHash = generateValidAdminScryptHash();
    const canaryPw = 'CANARY_CONTAINER_DB_PW_556677';
    const canaryDirectPw = 'CANARY_CONTAINER_DIRECT_PW_889900';
    const invalidEntries = parseDotenvContent([
      'DB_PASSWORD=a9f3e71b24c80d6512ab98cd34ef56789012abcd3456ef78',
      `CONTAINER_DATABASE_URL="mysql://wedding:${canaryPw}@external-db:3306/wedding"`,
      `CONTAINER_POSTGRES_URL_NON_POOLING="http://wedding:${canaryDirectPw}@external-db:5432/wedding"`,
      `ADMIN_PASSWORD="${validHash}"`,
      'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
      'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
    ].join('\n'));

    const invalidRes = validateOperatorEnv(invalidEntries, {
      target: 'compose',
      composeContent: liveComposeRaw,
    });
    expect(invalidRes.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: 'CONTAINER_DATABASE_URL',
          rule: 'invalid-container-database-url',
        }),
        expect.objectContaining({
          key: 'CONTAINER_POSTGRES_URL_NON_POOLING',
          rule: 'invalid-container-non-pooling-url',
        }),
      ])
    );
    expect(JSON.stringify(invalidRes.issues)).not.toContain(canaryPw);
    expect(JSON.stringify(invalidRes.issues)).not.toContain(canaryDirectPw);
  });

  it('never leaks raw secret values, password hashes, database credentials, or API keys in stdout, stderr, or issue objects', () => {
    const canaries = [
      'CANARY_DB_PW_998877',
      'CANARY_URL_PW_665544',
      'CANARY_PLAINTEXT_ADMIN_112233',
      'CANARY_SHORT_SESSION_445566',
      'sk_NotValidPrefix_CANARY_778899',
      'whsec_missing_CANARY_001122',
      'CANARY_DOLLAR$INTERPOLATION_334455',
    ];

    const entries = parseDotenvContent([
      `DB_PASSWORD="${canaries[0]}@broken/uri"`,
      `DATABASE_URL="mysql://admin:${canaries[1]}@localhost:3306/wedding"`,
      `ADMIN_PASSWORD="${canaries[2]}"`,
      `GUEST_PASSCODE="${canaries[3]}"`,
      `GUEST_SESSION_SECRET="${canaries[3]}"`,
      `STRIPE_SECRET_KEY="${canaries[4]}"`,
      `STRIPE_WEBHOOK_SECRET="invalid_${canaries[5]}"`,
      `CRON_SECRET="${canaries[6]}"`,
    ].join('\n'));

    const opts: PreflightValidationOptions = {
      target: 'compose',
      composeContent: liveComposeRaw,
    };
    const { issues }: { issues: PreflightIssue[] } = validateOperatorEnv(entries, opts);
    expect(issues.length).toBeGreaterThanOrEqual(6);

    const envPath = path.join(tempDir, '.env.canary');
    fs.writeFileSync(
      envPath,
      [
        `DB_PASSWORD="${canaries[0]}@broken/uri"`,
        `DATABASE_URL="mysql://admin:${canaries[1]}@localhost:3306/wedding"`,
        `ADMIN_PASSWORD="${canaries[2]}"`,
        `GUEST_PASSCODE="${canaries[3]}"`,
        `GUEST_SESSION_SECRET="${canaries[3]}"`,
        `STRIPE_SECRET_KEY="${canaries[4]}"`,
        `STRIPE_WEBHOOK_SECRET="invalid_${canaries[5]}"`,
        `CRON_SECRET="${canaries[6]}"`,
      ].join('\n'),
      'utf8'
    );

    const cliRes = runPreflightCli([envPath], tempDir);
    expect(cliRes.exitCode).toBe(1);

    const combinedOutput = `${cliRes.stdout}\n${cliRes.stderr}\n${JSON.stringify(issues)}`;
    for (const canary of canaries) {
      expect(combinedOutput).not.toContain(canary);
    }
    expect(combinedOutput).not.toContain('c2FsdA==');
    expect(combinedOutput).not.toContain('AAAAAAAAAAAAAAAAAAAAAA==');
  });

  it('rejects Cloudflare R2 S3_REGION=auto without S3_ENDPOINT and private *.r2.cloudflarestorage.com endpoints without S3_PUBLIC_URL without leaking account IDs', () => {
    const validHash = generateValidAdminScryptHash();
    const canaryAccountId = 'CANARY_R2_ACCOUNT_987654';

    const missingEndpointEntries = parseDotenvContent([
      'DB_PASSWORD=a9f3e71b24c80d6512ab98cd34ef56789012abcd3456ef78',
      `ADMIN_PASSWORD="${validHash}"`,
      'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
      'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
      'S3_BUCKET=wedding-assets',
      'S3_REGION=auto',
      'S3_ACCESS_KEY_ID=r2-access-key',
      'S3_SECRET_ACCESS_KEY=r2-secret-key',
    ].join('\n'));

    const missingEndpointRes = validateOperatorEnv(missingEndpointEntries, {
      target: 'compose',
      composeContent: liveComposeRaw,
    });
    expect(missingEndpointRes.issues).toEqual([
      expect.objectContaining({
        key: 'S3_ENDPOINT',
        rule: 'missing-r2-s3-endpoint',
      }),
    ]);

    const missingPublicUrlEntries = parseDotenvContent([
      'DB_PASSWORD=a9f3e71b24c80d6512ab98cd34ef56789012abcd3456ef78',
      `ADMIN_PASSWORD="${validHash}"`,
      'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
      'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
      'S3_BUCKET=wedding-assets',
      'S3_REGION=auto',
      'S3_ACCESS_KEY_ID=r2-access-key',
      'S3_SECRET_ACCESS_KEY=r2-secret-key',
      `S3_ENDPOINT=https://${canaryAccountId}.r2.cloudflarestorage.com`,
    ].join('\n'));

    const missingPublicUrlRes = validateOperatorEnv(missingPublicUrlEntries, {
      target: 'compose',
      composeContent: liveComposeRaw,
    });
    expect(missingPublicUrlRes.issues).toEqual([
      expect.objectContaining({
        key: 'S3_PUBLIC_URL',
        rule: 'missing-r2-s3-public-url',
      }),
    ]);
    expect(JSON.stringify(missingPublicUrlRes.issues)).not.toContain(canaryAccountId);

    const validR2Entries = parseDotenvContent([
      'DB_PASSWORD=a9f3e71b24c80d6512ab98cd34ef56789012abcd3456ef78',
      `ADMIN_PASSWORD="${validHash}"`,
      'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
      'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
      'S3_BUCKET=wedding-assets',
      'S3_REGION=auto',
      'S3_ACCESS_KEY_ID=r2-access-key',
      'S3_SECRET_ACCESS_KEY=r2-secret-key',
      `S3_ENDPOINT=https://${canaryAccountId}.r2.cloudflarestorage.com`,
      'S3_PUBLIC_URL=https://assets.wedding.example.com',
    ].join('\n'));

    const validR2Res = validateOperatorEnv(validR2Entries, {
      target: 'compose',
      composeContent: liveComposeRaw,
    });
    expect(validR2Res.issues).toEqual([]);
  });

  it('handles --help and missing .env files cleanly', () => {
    const helpRes = runPreflightCli(['--help'], tempDir);
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain('Usage: npx tsx scripts/preflight-env.ts');

    const missingRes = runPreflightCli(['--env-file', 'does-not-exist.env'], tempDir);
    expect(missingRes.exitCode).toBe(1);
    expect(missingRes.stderr).toContain('[ENV_FILE]');
  });

  it('exits 1 in --mode production on remote disable, allow, prefer, and no-verify PostgreSQL URLs and on @db:5432 URLs omitting sslmode=disable', () => {
    const validHash = generateValidAdminScryptHash();
    const canarySecret = 'CANARY_PROD_TLS_SECRET_445566';
    const envPath = path.join(tempDir, '.env.tls');

    for (const insecureQuery of [
      'sslmode=disable',
      'ssl=false',
      'ssl=0',
      'sslmode=allow',
      'sslmode=prefer',
      'sslmode=no-verify',
      'ssl=no-verify',
    ]) {
      for (const varKey of [
        'DATABASE_URL',
        'CONTAINER_DATABASE_URL',
        'POSTGRES_URL_NON_POOLING',
        'CONTAINER_POSTGRES_URL_NON_POOLING',
      ] as const) {
        fs.writeFileSync(
          envPath,
          [
            'DB_PASSWORD=a9f3e71b24c80d6512ab98cd34ef56789012abcd3456ef78',
            `ADMIN_PASSWORD="${validHash}"`,
            'ALLOWED_HOSTS="wedding.example.com,localhost,127.0.0.1"',
            'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
            'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
            `${varKey}="postgresql://wedding:${canarySecret}@db.example.com:5432/wedding?${insecureQuery}"`,
          ].join('\n'),
          'utf8'
        );

        const cliRes = runPreflightCli(['--mode', 'production', '--env-file', envPath], tempDir);
        expect(cliRes.exitCode).toBe(1);
        expect(cliRes.stderr).toContain(`[${varKey}]`);
        expect(cliRes.stderr).not.toContain(canarySecret);
      }
    }

    for (const badComposeDbUrl of [
      `postgresql://wedding:${canarySecret}@db:5432/wedding`,
      `postgresql://wedding:${canarySecret}@db:5432/wedding?schema=public`,
      `postgresql://wedding:${canarySecret}@db:5432/wedding?ssl=false`,
      `postgresql://wedding:${canarySecret}@db:5432/wedding?sslmode=prefer`,
      `postgresql://wedding:${canarySecret}@db:5432/wedding?sslmode=require`,
    ]) {
      fs.writeFileSync(
        envPath,
        [
          'DB_PASSWORD=a9f3e71b24c80d6512ab98cd34ef56789012abcd3456ef78',
          `DATABASE_URL="${badComposeDbUrl}"`,
          `ADMIN_PASSWORD="${validHash}"`,
          'ALLOWED_HOSTS="wedding.example.com,localhost,127.0.0.1"',
          'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
          'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
        ].join('\n'),
        'utf8'
      );

      const badDbRes = runPreflightCli(['--mode', 'production', '--env-file', envPath], tempDir);
      expect(badDbRes.exitCode).toBe(1);
      expect(badDbRes.stderr).toContain('[DATABASE_URL]');
      expect(badDbRes.stderr).not.toContain(canarySecret);
    }

    fs.writeFileSync(
      envPath,
      [
        'DB_PASSWORD=a9f3e71b24c80d6512ab98cd34ef56789012abcd3456ef78',
        `DATABASE_URL="postgresql://wedding:${canarySecret}@db:5432/wedding?schema=public&sslmode=disable"`,
        `ADMIN_PASSWORD="${validHash}"`,
        'ALLOWED_HOSTS="wedding.example.com,localhost,127.0.0.1"',
        'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
        'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
      ].join('\n'),
      'utf8'
    );
    const validInternalDbRes = runPreflightCli(['--mode', 'production', '--env-file', envPath], tempDir);
    expect(validInternalDbRes.exitCode).toBe(0);

    // Managed private-network hosts (Render dpg-*-a and Railway *.railway.internal) pass without sslmode
    for (const managedInternalUrl of [
      `postgresql://wedding:${canarySecret}@dpg-abc123-a/wedding`,
      `postgresql://wedding:${canarySecret}@dpg-abc123-a:5432/wedding?sslmode=no-verify`,
      `postgresql://wedding:${canarySecret}@postgres.railway.internal:5432/railway`,
      `postgresql://wedding:${canarySecret}@postgres.railway.internal:5432/railway?sslmode=disable`,
    ]) {
      fs.writeFileSync(
        envPath,
        [
          `DATABASE_URL="${managedInternalUrl}"`,
          `ADMIN_PASSWORD="${validHash}"`,
          'ALLOWED_HOSTS="wedding.example.com,localhost,127.0.0.1"',
          'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
          'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
        ].join('\n'),
        'utf8'
      );
      const managedRes = runPreflightCli(
        ['--mode', 'production', '--target', 'standalone', '--env-file', envPath],
        tempDir
      );
      expect(managedRes.exitCode).toBe(0);
    }

    // External Render hosts and Railway public TCP proxies still reject weak TLS modes
    for (const badExternalPaaSUrl of [
      `postgresql://wedding:${canarySecret}@dpg-abc123-a.oregon-postgres.render.com/wedding?sslmode=prefer`,
      `postgresql://wedding:${canarySecret}@dpg-abc123-a.oregon-postgres.render.com/wedding?sslmode=disable`,
      `postgresql://wedding:${canarySecret}@viaduct.proxy.rlwy.net:12345/railway?sslmode=no-verify`,
    ]) {
      fs.writeFileSync(
        envPath,
        [
          `DATABASE_URL="${badExternalPaaSUrl}"`,
          `ADMIN_PASSWORD="${validHash}"`,
          'ALLOWED_HOSTS="wedding.example.com,localhost,127.0.0.1"',
          'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
          'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
        ].join('\n'),
        'utf8'
      );
      const badExternalRes = runPreflightCli(
        ['--mode', 'production', '--target', 'standalone', '--env-file', envPath],
        tempDir
      );
      expect(badExternalRes.exitCode).toBe(1);
      expect(badExternalRes.stderr).toContain('[DATABASE_URL]');
      expect(badExternalRes.stderr).not.toContain(canarySecret);
    }
  });

  it('exits 0 in --mode production when CONTAINER_DATABASE_URL points to an external TLS database without DB_PASSWORD, while rejecting missing DB_PASSWORD when CONTAINER_DATABASE_URL is unset', () => {
    const validHash = generateValidAdminScryptHash();
    const externalEnvPath = path.join(tempDir, '.env.external-db');
    fs.writeFileSync(
      externalEnvPath,
      [
        'CONTAINER_DATABASE_URL="postgresql://wedding_user:9a8b7c6d5e4f3a2b1c0d@db.example.com:6543/wedding_db?schema=public&pgbouncer=true&sslmode=require"',
        'CONTAINER_POSTGRES_URL_NON_POOLING="postgresql://wedding_user:9a8b7c6d5e4f3a2b1c0d@db-direct.example.com:5432/wedding_db?schema=public&sslmode=verify-full"',
        `ADMIN_PASSWORD="${validHash}"`,
        'ALLOWED_HOSTS="wedding.example.com,localhost,127.0.0.1"',
        'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
        'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
        'E2E_TEST=false',
      ].join('\n'),
      'utf8'
    );

    const externalRes = runPreflightCli(
      ['--mode', 'production', '--env-file', externalEnvPath],
      tempDir
    );
    expect(externalRes.exitCode).toBe(0);
    expect(externalRes.stderr).toBe('');

    const missingDbPasswordPath = path.join(tempDir, '.env.missing-db-pw');
    fs.writeFileSync(
      missingDbPasswordPath,
      [
        `ADMIN_PASSWORD="${validHash}"`,
        'ALLOWED_HOSTS="wedding.example.com,localhost,127.0.0.1"',
        'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
        'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
        'E2E_TEST=false',
      ].join('\n'),
      'utf8'
    );

    const missingRes = runPreflightCli(
      ['--mode', 'production', '--env-file', missingDbPasswordPath],
      tempDir
    );
    expect(missingRes.exitCode).toBe(1);
    expect(missingRes.stderr).toContain('[DB_PASSWORD]');
  });

  it('emits a non-blocking development warning for placeholder ADMIN_PASSWORD without leaking raw hashes or secrets', () => {
    const exampleCopy = path.join(tempDir, '.env');
    fs.copyFileSync(path.join(repoRoot, '.env.example'), exampleCopy);

    const fileResult = runEnvPreflightFile({
      cwd: tempDir,
      envFile: '.env',
      mode: 'development',
    });
    expect(fileResult.ok).toBe(true);
    expect(fileResult.issues).toHaveLength(0);
    expect(fileResult.warnings).toHaveLength(1);
    expect(fileResult.warnings[0].key).toBe('ADMIN_PASSWORD');
    expect(fileResult.warnings[0].rule).toBe('placeholder-admin-hash-dev');

    const cliRes = runPreflightCli(['--env-file', exampleCopy], tempDir);
    expect(cliRes.exitCode).toBe(0);
    expect(cliRes.stderr).toBe('');
    expect(cliRes.stdout).toContain('Environment preflight passed');
    expect(cliRes.stdout).toContain('Warnings (1):');
    expect(cliRes.stdout).toContain('[ADMIN_PASSWORD]');
    expect(cliRes.stdout).toContain('npm run setup:local');
    expect(cliRes.stdout).toContain('node scripts/generate-password-hash.mjs');
    expect(cliRes.stdout).not.toContain('scrypt:AAAAAAAAAAAAAAAAAAAAAA==');
    expect(cliRes.stdout).not.toContain('your-dedicated-guest-session-secret');
    expect(cliRes.stdout).not.toContain('postgresql://wedding:wedding123@');

    const prodCliRes = runPreflightCli(['--mode', 'production', '--env-file', exampleCopy], tempDir);
    expect(prodCliRes.exitCode).toBe(1);
    expect(prodCliRes.stderr).toContain('[ADMIN_PASSWORD]');

    // A real generated scrypt hash produces zero warnings in development mode
    const validHash = generateValidAdminScryptHash();
    const realEnvContent = fs
      .readFileSync(exampleCopy, 'utf8')
      .replace(/^ADMIN_PASSWORD=.*$/m, `ADMIN_PASSWORD="${validHash}"`);
    fs.writeFileSync(exampleCopy, realEnvContent, 'utf8');
    const cleanResult = runEnvPreflightFile({
      cwd: tempDir,
      envFile: '.env',
      mode: 'development',
    });
    expect(cleanResult.ok).toBe(true);
    expect(cleanResult.warnings).toHaveLength(0);
    expect(formatPreflightReport(cleanResult)).not.toContain('Warnings');
  });

  it('rejects placeholder and matching ADMIN_SETUP_TOKEN / ADMIN_SESSION_SECRET in production mode', () => {
    const baseLines = [
      'DATABASE_URL="postgresql://wedding_user:9a8b7c6d5e4f3a2b1c0d@db.example.com:5432/wedding_db?schema=public&sslmode=verify-full"',
      'GUEST_PASSCODE="autumn-orchard-celebration-2027-long-passcode"',
      'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
      'E2E_TEST=false',
    ];

    // Placeholder ADMIN_SETUP_TOKEN and placeholder ADMIN_SESSION_SECRET (including guest session placeholder)
    const placeholderEntries = parseDotenvContent(
      [
        ...baseLines,
        'ADMIN_SETUP_TOKEN="your-admin-setup-token"',
        'ADMIN_SESSION_SECRET="your-dedicated-guest-session-secret"',
      ].join('\n')
    );
    const placeholderRes = validateOperatorEnv(placeholderEntries, {
      target: 'host',
      mode: 'production',
    });
    expect(placeholderRes.issues.map((i) => `${i.key}:${i.rule}`)).toEqual(
      expect.arrayContaining([
        'ADMIN_SETUP_TOKEN:blocked-admin-setup-token',
        'ADMIN_SESSION_SECRET:blocked-admin-session-secret',
      ])
    );

    // Matching ADMIN_SESSION_SECRET === ADMIN_SETUP_TOKEN
    const matchingTokenEntries = parseDotenvContent(
      [
        ...baseLines,
        'ADMIN_SETUP_TOKEN="shared-secret-value-at-least-32-characters-long"',
        'ADMIN_SESSION_SECRET="shared-secret-value-at-least-32-characters-long"',
      ].join('\n')
    );
    const matchingTokenRes = validateOperatorEnv(matchingTokenEntries, {
      target: 'host',
      mode: 'production',
    });
    expect(matchingTokenRes.issues.map((i) => `${i.key}:${i.rule}`)).toContain(
      'ADMIN_SESSION_SECRET:matching-admin-session-secret'
    );

    // Matching ADMIN_SESSION_SECRET === GUEST_PASSCODE
    const matchingPasscodeEntries = parseDotenvContent(
      [
        ...baseLines,
        'ADMIN_SETUP_TOKEN="unique-admin-setup-token-16-chars-min"',
        'ADMIN_SESSION_SECRET="autumn-orchard-celebration-2027-long-passcode"',
      ].join('\n')
    );
    const matchingPasscodeRes = validateOperatorEnv(matchingPasscodeEntries, {
      target: 'host',
      mode: 'production',
    });
    expect(matchingPasscodeRes.issues.map((i) => `${i.key}:${i.rule}`)).toContain(
      'ADMIN_SESSION_SECRET:matching-admin-session-secret'
    );

    // Valid distinct bootstrap credentials pass in production
    const validEntries = parseDotenvContent(
      [
        ...baseLines,
        'ADMIN_SETUP_TOKEN="unique-admin-setup-token-16-chars-min"',
        'ADMIN_SESSION_SECRET="1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b"',
      ].join('\n')
    );
    const validRes = validateOperatorEnv(validEntries, {
      target: 'host',
      mode: 'production',
    });
    expect(validRes.issues).toHaveLength(0);
  });

  it('validates Compose production deployments with browser bootstrap tokens, pre-hashed passwords, and missing admin credentials', () => {
    const commonComposeLines = [
      'DB_USER=wedding',
      'DB_PASSWORD=a9f3e71b24c80d6512ab98cd34ef56789012abcd3456ef78',
      'DB_NAME=wedding',
      'ALLOWED_HOSTS="wedding.example.com,localhost,127.0.0.1"',
      'GUEST_PASSCODE="autumn-orchard-celebration-2027"',
      'GUEST_SESSION_SECRET="8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f"',
      'E2E_TEST=false',
    ];

    // 1. Browser bootstrap pair without ADMIN_PASSWORD passes --target compose --mode production
    const bootstrapEnvPath = path.join(tempDir, '.env.compose-bootstrap');
    fs.writeFileSync(
      bootstrapEnvPath,
      [
        ...commonComposeLines,
        'ADMIN_SETUP_TOKEN="unique-admin-setup-token-16-chars-min"',
        'ADMIN_SESSION_SECRET="1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b"',
      ].join('\n'),
      'utf8'
    );
    const bootstrapRes = runPreflightCli(
      ['--target', 'compose', '--mode', 'production', '--env-file', bootstrapEnvPath],
      tempDir
    );
    expect(bootstrapRes.exitCode).toBe(0);
    expect(bootstrapRes.stderr).toBe('');
    expect(bootstrapRes.stdout).toContain('Environment preflight passed');

    // 2. Pre-hashed ADMIN_PASSWORD passes --target compose --mode production
    const hashedEnvPath = path.join(tempDir, '.env.compose-hashed');
    fs.writeFileSync(
      hashedEnvPath,
      [...commonComposeLines, `ADMIN_PASSWORD="${generateValidAdminScryptHash()}"`].join('\n'),
      'utf8'
    );
    const hashedRes = runPreflightCli(
      ['--target', 'compose', '--mode', 'production', '--env-file', hashedEnvPath],
      tempDir
    );
    expect(hashedRes.exitCode).toBe(0);
    expect(hashedRes.stderr).toBe('');

    // 3. Missing both ADMIN_PASSWORD and bootstrap pair fails closed with missing-admin-password
    const missingAdminEnvPath = path.join(tempDir, '.env.compose-missing-admin');
    fs.writeFileSync(missingAdminEnvPath, commonComposeLines.join('\n'), 'utf8');
    const missingAdminFileRes = runEnvPreflightFile({
      cwd: tempDir,
      envFile: '.env.compose-missing-admin',
      target: 'compose',
      mode: 'production',
    });
    expect(missingAdminFileRes.ok).toBe(false);
    expect(missingAdminFileRes.issues.map((issue) => `${issue.key}:${issue.rule}`)).toContain(
      'ADMIN_PASSWORD:missing-admin-password'
    );
    const missingAdminCliRes = runPreflightCli(
      ['--target', 'compose', '--mode', 'production', '--env-file', missingAdminEnvPath],
      tempDir
    );
    expect(missingAdminCliRes.exitCode).toBe(1);
    expect(missingAdminCliRes.stderr).toContain('[ADMIN_PASSWORD]');

    // 4. Partial bootstrap pair (ADMIN_SETUP_TOKEN without ADMIN_SESSION_SECRET) fails closed
    const partialBootstrapEnvPath = path.join(tempDir, '.env.compose-partial-bootstrap');
    fs.writeFileSync(
      partialBootstrapEnvPath,
      [...commonComposeLines, 'ADMIN_SETUP_TOKEN="unique-admin-setup-token-16-chars-min"'].join('\n'),
      'utf8'
    );
    const partialBootstrapRes = runEnvPreflightFile({
      cwd: tempDir,
      envFile: '.env.compose-partial-bootstrap',
      target: 'compose',
      mode: 'production',
    });
    expect(partialBootstrapRes.ok).toBe(false);
    expect(partialBootstrapRes.issues.map((issue) => `${issue.key}:${issue.rule}`)).toContain(
      'ADMIN_PASSWORD:missing-admin-password'
    );
  });

  it('validates Vercel production process.env via --from-process-env without requiring a .env file on disk', () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-env-empty-'));
    try {
      const validVercelEnv: NodeJS.ProcessEnv = {
        VERCEL: '1',
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://wedding_app:strongpass@ep-example.us-east-1.aws.neon.tech/wedding_db?sslmode=require',
        ADMIN_SETUP_TOKEN: 'setup-token-with-at-least-16-chars',
        ADMIN_SESSION_SECRET: '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b',
        GUEST_PASSCODE: 'autumn-orchard-celebration-2027',
        GUEST_SESSION_SECRET: '8f4a2e9c1d7b3a6f0e5c8d2a9b4f7e1c3d6a8b0e2f4c6d8a1b3e5f7a9c0d2e4f',
      };

      const builtEntries = buildEntriesFromProcessEnv(validVercelEnv);
      expect(builtEntries.get('ADMIN_SETUP_TOKEN')?.value).toBe('setup-token-with-at-least-16-chars');

      const directRes = runEnvPreflightProcessEnv({
        cwd: emptyDir,
        target: 'host',
        mode: 'production',
        env: validVercelEnv,
      });
      expect(directRes.ok).toBe(true);
      expect(directRes.envFilePath).toBe('process.env');
      expect(directRes.target).toBe('host');

      const validCliRes = runPreflightCli(
        ['--from-process-env', '--target', 'host', '--mode', 'production'],
        emptyDir,
        validVercelEnv
      );
      expect(validCliRes.exitCode).toBe(0);
      expect(validCliRes.stdout).toContain('Environment preflight passed for "process.env"');

      // Short ADMIN_SETUP_TOKEN (10 chars) and short GUEST_SESSION_SECRET (12 chars) fail fast with remediation
      const shortSecretsCliRes = runPreflightCli(
        ['--from-process-env', '--target', 'host', '--mode', 'production'],
        emptyDir,
        {
          ...validVercelEnv,
          ADMIN_SETUP_TOKEN: '1234567890',
          GUEST_SESSION_SECRET: '123456789012',
        }
      );
      expect(shortSecretsCliRes.exitCode).toBe(1);
      expect(shortSecretsCliRes.stderr).toContain('[ADMIN_SETUP_TOKEN]');
      expect(shortSecretsCliRes.stderr).toContain('at least 16 characters');
      expect(shortSecretsCliRes.stderr).toContain('[GUEST_SESSION_SECRET]');
      expect(shortSecretsCliRes.stderr).toContain('at least 32 characters');
      expect(shortSecretsCliRes.stderr).toContain('Remediation:');

      // Matching GUEST_SESSION_SECRET and GUEST_PASSCODE fails fast
      const duplicateSecretCliRes = runPreflightCli(
        ['--from-process-env', '--mode', 'production'],
        emptyDir,
        {
          ...validVercelEnv,
          GUEST_PASSCODE: 'shared-passcode-that-is-over-32-characters-long',
          GUEST_SESSION_SECRET: 'shared-passcode-that-is-over-32-characters-long',
        }
      );
      expect(duplicateSecretCliRes.exitCode).toBe(1);
      expect(duplicateSecretCliRes.stderr).toContain('GUEST_SESSION_SECRET must not match GUEST_PASSCODE');

      // Combining --from-process-env with --env-file is rejected
      const conflictCliRes = runPreflightCli(
        ['--from-process-env', '--env-file', '.env'],
        emptyDir,
        validVercelEnv
      );
      expect(conflictCliRes.exitCode).toBe(1);
      expect(conflictCliRes.stderr).toContain('Cannot combine --from-process-env with an explicit --env-file path');
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
