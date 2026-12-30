/** @jest-environment node */

import { spawnSync } from 'node:child_process';
import path from 'node:path';

describe('Production Boot Guest Session Secret Validation', () => {
  const rootDir = path.resolve(__dirname, '../..');
  const validAdminPassword =
    'scrypt:dW5pdC10ZXN0LXNhbHQxNg==:PxxxlLtwOUqVGvw72ACcfwWGGFau07MUM+msUoc1D7VCuwBRorFQiYrVmcl29ZeTYQoAfO/azRoQ1cQKvm9Tmw==';
  const validDatabaseUrl = 'postgresql://wedding:wedding123@localhost:5432/wedding';
  const valid32Secret = 'a-secure-guest-session-secret-32-chars-minimum!';
  const validGuestPasscode = 'custom-production-guest-passcode-2026';

  function runEnvBoot(envOverrides: Record<string, string | undefined>, extraArgs: string[] = []) {
    // Construct clean env object
    const cleanEnv: Record<string, string> = {
      PATH: process.env.PATH || '',
    };

    for (const [key, val] of Object.entries(envOverrides)) {
      if (val !== undefined) {
        cleanEnv[key] = val;
      }
    }

    return spawnSync(
      process.execPath,
      ['--input-type=module', '-e', 'import("./src/env.ts")', ...extraArgs],
      {
        cwd: rootDir,
        env: cleanEnv as unknown as NodeJS.ProcessEnv,
        encoding: 'utf-8',
      }
    );
  }

  describe('Production Environment (NODE_ENV=production)', () => {
    it('halts startup when GUEST_SESSION_SECRET is unset', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('GUEST_SESSION_SECRET environment variable is missing in production environment');
    });

    it('halts startup when GUEST_SESSION_SECRET is empty string', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_SESSION_SECRET: '',
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('GUEST_SESSION_SECRET environment variable is missing in production environment');
    });

    it('halts startup when GUEST_SESSION_SECRET equals default-guest-session-secret', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_SESSION_SECRET: 'default-guest-session-secret',
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('GUEST_SESSION_SECRET must not use the default fallback secret in production');
    });

    it('halts startup when GUEST_SESSION_SECRET is shorter than 32 characters (entropy check)', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_SESSION_SECRET: 'too-short-secret-under-32-chars',
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('GUEST_SESSION_SECRET must be at least 32 characters long in production');
    });

    it('halts startup when GUEST_SESSION_SECRET matches GUEST_PASSCODE', () => {
      const passcode = 'custom-wedding-passcode-for-testing-1234';
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: passcode,
        GUEST_SESSION_SECRET: passcode,
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('GUEST_SESSION_SECRET must not match GUEST_PASSCODE');
    });

    it('halts startup when GUEST_PASSCODE is unset', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_SESSION_SECRET: valid32Secret,
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('GUEST_PASSCODE environment variable is missing in production environment');
    });

    it('halts startup when GUEST_PASSCODE is empty or whitespace', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: '   ',
        GUEST_SESSION_SECRET: valid32Secret,
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('GUEST_PASSCODE environment variable is missing in production environment');
    });

    it('halts startup when GUEST_PASSCODE equals default wedding2026', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: 'wedding2026',
        GUEST_SESSION_SECRET: valid32Secret,
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('GUEST_PASSCODE must not use the default fallback passcode in production');
    });

    it('halts startup when ADMIN_PASSWORD uses invalid 4-byte scrypt:c2FsdA==:aGFzaA== placeholder', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: 'scrypt:c2FsdA==:aGFzaA==',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('scrypt:[16-byte saltBase64]:[64-byte keyBase64]');
    });

    it('halts startup when ADMIN_PASSWORD, GUEST_PASSCODE, or GUEST_SESSION_SECRET uses E2E or template placeholders in production', () => {
      const e2eAdminRes = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD:
          'scrypt:d2VkZGluZy1lMmUtc2FsdA==:q++ok9TyDBa8bSKUlVR+j/tjiVTGj95CWT5HK8KkpIHzWRnv2t2hAhDz2PkdPUDsMO+ulGpXGCFQAqDKwK7Lxw==',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      });
      expect(e2eAdminRes.status).not.toBe(0);
      expect(e2eAdminRes.stderr).toContain('ADMIN_PASSWORD must not use a placeholder or E2E fallback hash in production');

      const dummyAdminRes = runEnvBoot({
        NODE_ENV: 'production',
        E2E_TEST: 'true',
        ADMIN_PASSWORD:
          'scrypt:AAAAAAAAAAAAAAAAAAAAAA==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: 'playwright-e2e-guest-passcode',
        GUEST_SESSION_SECRET: 'playwright-e2e-session-secret-32-chars-min',
      });
      expect(dummyAdminRes.status).not.toBe(0);
      expect(dummyAdminRes.stderr).toContain('ADMIN_PASSWORD must not use a placeholder or E2E fallback hash in production');

      const e2ePasscodeRes = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: 'playwright-e2e-guest-passcode',
        GUEST_SESSION_SECRET: valid32Secret,
      });
      expect(e2ePasscodeRes.status).not.toBe(0);
      expect(e2ePasscodeRes.stderr).toContain('GUEST_PASSCODE must not use a placeholder or E2E fallback passcode in production');

      const e2eSessionRes = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: 'playwright-e2e-session-secret-32-chars-min',
      });
      expect(e2eSessionRes.status).not.toBe(0);
      expect(e2eSessionRes.stderr).toContain('GUEST_SESSION_SECRET must not use a placeholder or E2E fallback secret in production');
    });

    it('succeeds when a distinct secret of at least 32 characters and unique GUEST_PASSCODE are present', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      });

      expect(res.status).toBe(0);
    });

    it('preserves build-time and static-export bypasses in NODE_ENV=production without runtime secrets', () => {
      const buildRes = runEnvBoot({
        NODE_ENV: 'production',
        npm_lifecycle_event: 'build',
      });
      expect(buildRes.status).toBe(0);

      const nextPhaseRes = runEnvBoot({
        NODE_ENV: 'production',
        NEXT_PHASE: 'phase-production-build',
      });
      expect(nextPhaseRes.status).toBe(0);

      const exportRes = runEnvBoot({
        NODE_ENV: 'production',
        STATIC_EXPORT: 'true',
      });
      expect(exportRes.status).toBe(0);

      const preflightRes = runEnvBoot(
        {
          NODE_ENV: 'production',
        },
        ['scripts/preflight-migration-summary.ts']
      );
      expect(preflightRes.status).toBe(0);
    });

    it('permits .env.example guest placeholders during npm_lifecycle_event=build with a valid admin hash or dummy template hash', () => {
      const withValidAdminRes = runEnvBoot({
        NODE_ENV: 'production',
        npm_lifecycle_event: 'build',
        DATABASE_URL: 'postgresql://wedding:wedding123@localhost:5432/wedding?schema=public',
        ADMIN_PASSWORD: validAdminPassword,
        ALLOWED_HOSTS: 'localhost,127.0.0.1,*.localhost,wedding.example,*.wedding.example',
        GUEST_PASSCODE: 'your-unique-guest-passcode',
        GUEST_SESSION_SECRET: 'your-dedicated-guest-session-secret',
      });
      expect(withValidAdminRes.status).toBe(0);

      const withTemplateDefaultsRes = runEnvBoot({
        NODE_ENV: 'production',
        npm_lifecycle_event: 'build',
        DATABASE_URL: 'postgresql://wedding:wedding123@localhost:5432/wedding?schema=public',
        ADMIN_PASSWORD:
          'scrypt:AAAAAAAAAAAAAAAAAAAAAA==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
        ALLOWED_HOSTS: 'localhost,127.0.0.1,*.localhost,wedding.example,*.wedding.example',
        GUEST_PASSCODE: 'your-unique-guest-passcode',
        GUEST_SESSION_SECRET: 'your-dedicated-guest-session-secret',
      });
      expect(withTemplateDefaultsRes.status).toBe(0);
    });

    it('rejects .env.example guest placeholders at production runtime and permits E2E fallbacks only when E2E_TEST=true', () => {
      const templatePasscodeRes = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: 'your-unique-guest-passcode',
        GUEST_SESSION_SECRET: valid32Secret,
      });
      expect(templatePasscodeRes.status).not.toBe(0);
      expect(templatePasscodeRes.stderr).toContain(
        'GUEST_PASSCODE must not use a placeholder or E2E fallback passcode in production'
      );

      const templateSecretRes = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: 'your-dedicated-guest-session-secret',
      });
      expect(templateSecretRes.status).not.toBe(0);
      expect(templateSecretRes.stderr).toContain(
        'GUEST_SESSION_SECRET must not use a placeholder or E2E fallback secret in production'
      );

      const e2eRuntimeRes = runEnvBoot({
        NODE_ENV: 'production',
        E2E_TEST: 'true',
        ADMIN_PASSWORD:
          'scrypt:d2VkZGluZy1lMmUtc2FsdA==:q++ok9TyDBa8bSKUlVR+j/tjiVTGj95CWT5HK8KkpIHzWRnv2t2hAhDz2PkdPUDsMO+ulGpXGCFQAqDKwK7Lxw==',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: 'playwright-e2e-guest-passcode',
        GUEST_SESSION_SECRET: 'playwright-e2e-session-secret-32-chars-min',
      });
      expect(e2eRuntimeRes.status).toBe(0);
    });
  });

  describe('Non-Production Environments (development / test)', () => {
    it('starts successfully in development without requiring manual secret configuration', () => {
      const res = runEnvBoot({
        NODE_ENV: 'development',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
      });

      expect(res.status).toBe(0);
    });

    it('starts successfully in test without requiring manual secret configuration', () => {
      const res = runEnvBoot({
        NODE_ENV: 'test',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
      });

      expect(res.status).toBe(0);
    });
  });

  describe('--env-file quote stripping and Cloudflare R2 validation', () => {
    it('accepts matching outer double and single quotes on production secrets and URLs from docker run --env-file', () => {
      const doubleQuoted = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: `"${validAdminPassword}"`,
        DATABASE_URL: `"${validDatabaseUrl}"`,
        ALLOWED_HOSTS: '"wedding.example.com,localhost"',
        GUEST_PASSCODE: `"${validGuestPasscode}"`,
        GUEST_SESSION_SECRET: `"${valid32Secret}"`,
      });
      expect(doubleQuoted.status).toBe(0);

      const singleQuoted = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: `'${validAdminPassword}'`,
        DATABASE_URL: `'${validDatabaseUrl}'`,
        ALLOWED_HOSTS: "'wedding.example.com,localhost'",
        GUEST_PASSCODE: `'${validGuestPasscode}'`,
        GUEST_SESSION_SECRET: `'${valid32Secret}'`,
      });
      expect(singleQuoted.status).toBe(0);
    });

    it('rejects Cloudflare R2 S3_REGION=auto when S3_ENDPOINT is omitted', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
        S3_BUCKET: 'wedding-assets',
        S3_REGION: 'auto',
        S3_ACCESS_KEY_ID: 'r2-access-key',
        S3_SECRET_ACCESS_KEY: 'r2-secret-key',
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain('S3_ENDPOINT');
    });

    it('rejects private *.r2.cloudflarestorage.com endpoints without S3_PUBLIC_URL and succeeds when S3_PUBLIC_URL is set', () => {
      const missingPublicUrl = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
        S3_BUCKET: 'wedding-assets',
        S3_REGION: 'auto',
        S3_ACCESS_KEY_ID: 'r2-access-key',
        S3_SECRET_ACCESS_KEY: 'r2-secret-key',
        S3_ENDPOINT: 'https://1234567890abcdef.r2.cloudflarestorage.com',
      });

      expect(missingPublicUrl.status).not.toBe(0);
      expect(missingPublicUrl.stderr).toContain('S3_PUBLIC_URL');

      const validR2 = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
        S3_BUCKET: 'wedding-assets',
        S3_REGION: 'auto',
        S3_ACCESS_KEY_ID: 'r2-access-key',
        S3_SECRET_ACCESS_KEY: 'r2-secret-key',
        S3_ENDPOINT: 'https://1234567890abcdef.r2.cloudflarestorage.com',
        S3_PUBLIC_URL: 'https://assets.wedding.example.com',
      });

      expect(validR2.status).toBe(0);
    });
  });

  describe('Production Remote PostgreSQL TLS Enforcement', () => {
    it('blocks disable, allow, prefer, and no-verify on remote DATABASE_URL and POSTGRES_URL_NON_POOLING in production without leaking secrets', () => {
      const dbSecret = 'REMOTE_PG_SECRET_99182';
      for (const insecureQuery of [
        'sslmode=disable',
        'ssl=false',
        'ssl=0',
        'sslmode=allow',
        'sslmode=prefer',
        'sslmode=no-verify',
        'ssl=no-verify',
      ]) {
        const remoteDbRes = runEnvBoot({
          NODE_ENV: 'production',
          ADMIN_PASSWORD: validAdminPassword,
          DATABASE_URL: `postgresql://wedding:${dbSecret}@db.example.com:5432/wedding?${insecureQuery}`,
          GUEST_PASSCODE: validGuestPasscode,
          GUEST_SESSION_SECRET: valid32Secret,
        });
        expect(remoteDbRes.status).not.toBe(0);
        expect(remoteDbRes.stderr).toContain('DATABASE_URL must not use insecure TLS mode');
        expect(remoteDbRes.stderr).not.toContain(dbSecret);

        const remoteNonPoolingRes = runEnvBoot({
          NODE_ENV: 'production',
          ADMIN_PASSWORD: validAdminPassword,
          DATABASE_URL: `postgresql://wedding:${dbSecret}@ep-pooler.us-east-1.aws.neon.tech:5432/wedding?sslmode=require`,
          POSTGRES_URL_NON_POOLING: `postgresql://wedding:${dbSecret}@10.0.0.25:5432/wedding?${insecureQuery}`,
          GUEST_PASSCODE: validGuestPasscode,
          GUEST_SESSION_SECRET: valid32Secret,
        });
        expect(remoteNonPoolingRes.status).not.toBe(0);
        expect(remoteNonPoolingRes.stderr).toContain(
          'POSTGRES_URL_NON_POOLING must not use insecure TLS mode'
        );
        expect(remoteNonPoolingRes.stderr).not.toContain(dbSecret);
      }

      // Internal `db` host URLs omitting explicit sslmode=disable (or using opportunistic/unverified modes) are blocked in production
      for (const disallowedComposeUrl of [
        `postgres://wedding:${dbSecret}@db:5432/wedding`,
        `postgres://wedding:${dbSecret}@db:5432/wedding?schema=public`,
        `postgres://wedding:${dbSecret}@db:5432/wedding?ssl=false`,
        `postgres://wedding:${dbSecret}@db:5432/wedding?sslmode=prefer`,
        `postgres://wedding:${dbSecret}@db:5432/wedding?sslmode=allow`,
        `postgres://wedding:${dbSecret}@db:5432/wedding?sslmode=no-verify`,
      ]) {
        const composePreferRes = runEnvBoot({
          NODE_ENV: 'production',
          ADMIN_PASSWORD: validAdminPassword,
          DATABASE_URL: disallowedComposeUrl,
          GUEST_PASSCODE: validGuestPasscode,
          GUEST_SESSION_SECRET: valid32Secret,
        });
        expect(composePreferRes.status).not.toBe(0);
        expect(composePreferRes.stderr).not.toContain(dbSecret);
      }
    });

    it('allows omitted sslmode (verify-full), require, verify-ca, verify-full on remote hosts, plus loopback, Unix sockets, and Compose @db?sslmode=disable', () => {
      for (const allowedDbUrl of [
        'postgresql://wedding:wedding123@db.example.com:5432/wedding',
        'postgresql://wedding:wedding123@db.example.com:5432/wedding?sslmode=require',
        'postgresql://wedding:wedding123@db.example.com:5432/wedding?ssl=true',
        'postgresql://wedding:wedding123@db.example.com:5432/wedding?sslmode=verify-ca',
        'postgresql://wedding:wedding123@db.example.com:5432/wedding?sslmode=verify-full',
        'postgresql://wedding:wedding123@127.0.0.1:5432/wedding?sslmode=disable',
        'postgresql://wedding:wedding123@[::1]:5432/wedding?sslmode=disable',
        'postgresql://wedding:wedding123@/wedding?host=/cloudsql/proj:us-central1:wedding-db',
        'postgres://wedding:wedding123@db:5432/wedding?sslmode=disable',
      ]) {
        const res = runEnvBoot({
          NODE_ENV: 'production',
          ADMIN_PASSWORD: validAdminPassword,
          DATABASE_URL: allowedDbUrl,
          GUEST_PASSCODE: validGuestPasscode,
          GUEST_SESSION_SECRET: valid32Secret,
        });
        expect(res.status).toBe(0);
      }
    });

    it('accepts ADMIN_SETUP_TOKEN + ADMIN_SESSION_SECRET without ADMIN_PASSWORD in production', () => {
      const res = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_SETUP_TOKEN: 'setup-bootstrap-token-16-chars-min',
        ADMIN_SESSION_SECRET: 'a-dedicated-admin-session-secret-32-chars-min!',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      });
      expect(res.status).toBe(0);
    });

    it('rejects partial or weak ADMIN_SETUP_TOKEN / ADMIN_SESSION_SECRET and plaintext ADMIN_PASSWORD in production', () => {
      // Missing ADMIN_SESSION_SECRET when ADMIN_PASSWORD is unset
      const missingSessionSecret = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_SETUP_TOKEN: 'setup-bootstrap-token-16-chars-min',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      });
      expect(missingSessionSecret.status).not.toBe(0);

      // Missing ADMIN_SETUP_TOKEN when ADMIN_PASSWORD is unset
      const missingSetupToken = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_SESSION_SECRET: 'a-dedicated-admin-session-secret-32-chars-min!',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      });
      expect(missingSetupToken.status).not.toBe(0);

      // Short ADMIN_SETUP_TOKEN (<16 chars)
      const shortSetupToken = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_SETUP_TOKEN: 'too-short',
        ADMIN_SESSION_SECRET: 'a-dedicated-admin-session-secret-32-chars-min!',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      });
      expect(shortSetupToken.status).not.toBe(0);
      expect(shortSetupToken.stderr).toContain('ADMIN_SETUP_TOKEN must be at least 16 characters');

      // Short ADMIN_SESSION_SECRET (<32 chars)
      const shortSessionSecret = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_SETUP_TOKEN: 'setup-bootstrap-token-16-chars-min',
        ADMIN_SESSION_SECRET: 'too-short-admin-secret',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      });
      expect(shortSessionSecret.status).not.toBe(0);
      expect(shortSessionSecret.stderr).toContain('ADMIN_SESSION_SECRET must be at least 32 characters');

      // Plaintext ADMIN_PASSWORD is still rejected even if bootstrap vars are present
      const plaintextAdmin = runEnvBoot({
        NODE_ENV: 'production',
        ADMIN_PASSWORD: 'plaintext-password',
        ADMIN_SETUP_TOKEN: 'setup-bootstrap-token-16-chars-min',
        ADMIN_SESSION_SECRET: 'a-dedicated-admin-session-secret-32-chars-min!',
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      });
      expect(plaintextAdmin.status).not.toBe(0);
      expect(plaintextAdmin.stderr).toContain('scrypt:[16-byte saltBase64]:[64-byte keyBase64]');
    });

    it('defaults TRUST_PROXY to 1 and ALLOWED_HOSTS to exact injected hostnames on Render, Railway, and Vercel while honoring explicit overrides', () => {
      function inspectPlatformEnv(envOverrides: Record<string, string | undefined>) {
        const cleanEnv: Record<string, string> = { PATH: process.env.PATH || '' };
        for (const [key, val] of Object.entries(envOverrides)) {
          if (val !== undefined) cleanEnv[key] = val;
        }
        return spawnSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            'import { env } from "./src/env.ts"; console.log(JSON.stringify({ trustProxy: env.TRUST_PROXY, allowedHosts: env.ALLOWED_HOSTS }));',
          ],
          { cwd: rootDir, env: cleanEnv as unknown as NodeJS.ProcessEnv, encoding: 'utf-8' }
        );
      }

      const baseProd = {
        NODE_ENV: 'production',
        ADMIN_PASSWORD: validAdminPassword,
        DATABASE_URL: validDatabaseUrl,
        GUEST_PASSCODE: validGuestPasscode,
        GUEST_SESSION_SECRET: valid32Secret,
      };

      const renderRes = inspectPlatformEnv({
        ...baseProd,
        RENDER: 'true',
        RENDER_EXTERNAL_HOSTNAME: 'my-wedding-abc.onrender.com',
      });
      expect(renderRes.status).toBe(0);
      const renderParsed = JSON.parse(renderRes.stdout.trim());
      expect(renderParsed.trustProxy).toBe(1);
      expect(renderParsed.allowedHosts).toContain('my-wedding-abc.onrender.com');
      expect(renderParsed.allowedHosts).not.toContain('*.onrender.com');

      const railwayRes = inspectPlatformEnv({
        ...baseProd,
        RAILWAY_PUBLIC_DOMAIN: 'wedding-prod.up.railway.app',
      });
      expect(railwayRes.status).toBe(0);
      const railwayParsed = JSON.parse(railwayRes.stdout.trim());
      expect(railwayParsed.trustProxy).toBe(1);
      expect(railwayParsed.allowedHosts).toContain('wedding-prod.up.railway.app');
      expect(railwayParsed.allowedHosts).not.toContain('*.up.railway.app');

      const vercelRes = inspectPlatformEnv({
        ...baseProd,
        VERCEL: '1',
        VERCEL_PROJECT_PRODUCTION_URL: 'our-wedding.vercel.app',
        VERCEL_URL: 'our-wedding-git-main.vercel.app',
      });
      expect(vercelRes.status).toBe(0);
      const vercelParsed = JSON.parse(vercelRes.stdout.trim());
      expect(vercelParsed.trustProxy).toBe(1);
      expect(vercelParsed.allowedHosts).toContain('our-wedding.vercel.app');
      expect(vercelParsed.allowedHosts).toContain('our-wedding-git-main.vercel.app');
      expect(vercelParsed.allowedHosts).not.toContain('*.vercel.app');

      // Explicit overrides always win
      const overrideRes = inspectPlatformEnv({
        ...baseProd,
        RENDER: 'true',
        RENDER_EXTERNAL_HOSTNAME: 'my-wedding-abc.onrender.com',
        TRUST_PROXY: '2',
        ALLOWED_HOSTS: 'wedding.custom.example',
      });
      expect(overrideRes.status).toBe(0);
      const overrideParsed = JSON.parse(overrideRes.stdout.trim());
      expect(overrideParsed.trustProxy).toBe(2);
      expect(overrideParsed.allowedHosts).toBe('wedding.custom.example');
    });
  });

  describe('Production Edge Runtime (NODE_ENV=production, NEXT_RUNTIME=edge)', () => {
    function inspectEdgeEnv(
      envOverrides: Record<string, string | undefined>,
      script = 'import { env } from "./src/env.ts"; console.log(JSON.stringify({ adminPassword: env.ADMIN_PASSWORD ?? null, adminSessionSecret: env.ADMIN_SESSION_SECRET ?? null }));'
    ) {
      const cleanEnv: Record<string, string> = { PATH: process.env.PATH || '' };
      for (const [key, val] of Object.entries(envOverrides)) {
        if (val !== undefined) cleanEnv[key] = val;
      }
      return spawnSync(process.execPath, ['--input-type=module', '-e', script], {
        cwd: rootDir,
        env: cleanEnv as unknown as NodeJS.ProcessEnv,
        encoding: 'utf-8',
      });
    }

    it('does not throw at import time and resolves env.ADMIN_PASSWORD to undefined when admin secrets and DB vars are unset', () => {
      const res = inspectEdgeEnv({
        NODE_ENV: 'production',
        NEXT_RUNTIME: 'edge',
      });

      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim());
      expect(parsed.adminPassword).toBeNull();
      expect(parsed.adminSessionSecret).toBeNull();
    });

    it('resolves configured production ADMIN_PASSWORD and ADMIN_SESSION_SECRET in Edge runtime', () => {
      const validAdminSessionSecret = 'a-dedicated-admin-session-secret-32-chars-min!';
      const res = inspectEdgeEnv({
        NODE_ENV: 'production',
        NEXT_RUNTIME: 'edge',
        ADMIN_PASSWORD: validAdminPassword,
        ADMIN_SESSION_SECRET: validAdminSessionSecret,
      });

      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim());
      expect(parsed.adminPassword).toBe(validAdminPassword);
      expect(parsed.adminSessionSecret).toBe(validAdminSessionSecret);
    });

    it('returns undefined from the env Proxy getter in production Edge when process.env.ADMIN_PASSWORD is unset dynamically', () => {
      const res = inspectEdgeEnv(
        {
          NODE_ENV: 'test',
        },
        [
          'import { env } from "./src/env.ts";',
          'process.env.NODE_ENV = "production";',
          'process.env.NEXT_RUNTIME = "edge";',
          'delete process.env.ADMIN_PASSWORD;',
          'delete process.env.ADMIN_SESSION_SECRET;',
          'delete process.env.ADMIN_SETUP_TOKEN;',
          'console.log(JSON.stringify({ adminPassword: env.ADMIN_PASSWORD ?? null }));',
        ].join(' ')
      );

      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim());
      expect(parsed.adminPassword).toBeNull();
    });
  });
});
