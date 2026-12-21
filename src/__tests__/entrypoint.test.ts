import { execFile } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

const ENTRYPOINT_PATH = path.resolve(__dirname, '../../docker-entrypoint.sh');

describe('docker-entrypoint.sh', () => {
  it('fails fast when DATABASE_URL is missing', (done) => {
    execFile(ENTRYPOINT_PATH, ['echo', 'booted'], { env: { ...process.env, DATABASE_URL: '' } }, (error, stdout, stderr) => {
      expect(error).not.toBeNull();
      expect(error?.code).toBe(1);
      const output = stdout + stderr;
      expect(output).toContain('ERROR: Missing mandatory configuration secret: DATABASE_URL.');
      expect(output).not.toContain('Running database migrations...');
      done();
    });
  });

  it('fails when DATABASE_URL format is invalid', (done) => {
    execFile(ENTRYPOINT_PATH, ['echo', 'booted'], { env: { ...process.env, DATABASE_URL: 'invalid_connection_string' } }, (error, stdout, stderr) => {
      expect(error).not.toBeNull();
      expect(error?.code).toBe(1);
      const output = stdout + stderr;
      expect(output).toContain('ERROR: Invalid format for DATABASE_URL.');
      expect(output).not.toContain('Running database migrations...');
      done();
    });
  });

  it('boots application immediately without executing database migrations when DATABASE_URL is valid', (done) => {
    const validUrl = 'postgresql://wedding:wedding123@localhost:5432/wedding';
    execFile(ENTRYPOINT_PATH, ['echo', 'booted'], { env: { ...process.env, DATABASE_URL: validUrl } }, (error, stdout, stderr) => {
      expect(error).toBeNull();
      const output = stdout + stderr;
      expect(output).toContain('Starting application...');
      expect(output).toContain('booted');
      expect(output).not.toContain('Running database migrations...');
      expect(output).not.toContain('prisma migrate');
      done();
    });
  });

  it('executes ./node_modules/.bin/prisma migrate deploy locally with npm update checks disabled when RUN_MIGRATIONS=true', (done) => {
    const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-workdir-'));
    const localBinDir = path.join(tempWorkDir, 'node_modules', '.bin');
    fs.mkdirSync(localBinDir, { recursive: true });
    const stubPrismaPath = path.join(localBinDir, 'prisma');
    fs.writeFileSync(
      stubPrismaPath,
      '#!/bin/sh\necho "LOCAL_PRISMA_INVOKED:$*:NOTIFIER=$NPM_CONFIG_UPDATE_NOTIFIER:CHECKPOINT=$CHECKPOINT_DISABLE"\nexit 0\n',
      { mode: 0o755 },
    );

    const validUrl = 'postgresql://wedding:wedding123@localhost:5432/wedding';
    execFile(
      ENTRYPOINT_PATH,
      ['echo', 'booted'],
      {
        cwd: tempWorkDir,
        env: {
          ...process.env,
          DATABASE_URL: validUrl,
          RUN_MIGRATIONS: 'true',
        },
      },
      (error, stdout, stderr) => {
        fs.rmSync(tempWorkDir, { recursive: true, force: true });
        expect(error).toBeNull();
        const output = stdout + stderr;
        expect(output).toContain('Running database migrations (RUN_MIGRATIONS=true)...');
        expect(output).toContain('LOCAL_PRISMA_INVOKED:migrate deploy:NOTIFIER=false:CHECKPOINT=1');
        expect(output).not.toContain('npm notice');
        expect(output).toContain('booted');
        done();
      },
    );
  });

  it('executes local prisma migrate deploy from PATH when RUN_MIGRATIONS=true and ./node_modules/.bin/prisma is absent', (done) => {
    const tempBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prisma-bin-'));
    const stubPrismaPath = path.join(tempBinDir, 'prisma');
    fs.writeFileSync(
      stubPrismaPath,
      '#!/bin/sh\necho "STUB_PRISMA_INVOKED:$*"\nexit 0\n',
      { mode: 0o755 },
    );

    const validUrl = 'postgresql://wedding:wedding123@localhost:5432/wedding';
    execFile(
      ENTRYPOINT_PATH,
      ['echo', 'booted'],
      {
        cwd: tempBinDir,
        env: {
          ...process.env,
          DATABASE_URL: validUrl,
          RUN_MIGRATIONS: 'true',
          PATH: `${tempBinDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
        },
      },
      (error, stdout, stderr) => {
        fs.rmSync(tempBinDir, { recursive: true, force: true });
        expect(error).toBeNull();
        const output = stdout + stderr;
        expect(output).toContain('Running database migrations (RUN_MIGRATIONS=true)...');
        expect(output).toContain('STUB_PRISMA_INVOKED:migrate deploy');
        expect(output).toContain('booted');
        done();
      },
    );
  });

  it('rejects empty-host TCP URIs that omit a valid ?host=/... socket path without leaking credentials', (done) => {
    const secret = 'TOP_SECRET_DB_PASSWORD_77';
    execFile(
      ENTRYPOINT_PATH,
      ['echo', 'booted'],
      {
        env: {
          ...process.env,
          DATABASE_URL: `postgresql://wedding:${secret}@/wedding_db`,
        },
      },
      (error, stdout, stderr) => {
        expect(error).not.toBeNull();
        expect(error?.code).toBe(1);
        const output = stdout + stderr;
        expect(output).toContain('ERROR: Invalid format for DATABASE_URL.');
        expect(output).not.toContain(secret);
        expect(output).not.toContain('booted');
        done();
      },
    );
  });

  it('accepts and normalizes @/ Cloud SQL Unix socket URIs to @localhost before running migrations and booting', (done) => {
    const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-socket-'));
    const localBinDir = path.join(tempWorkDir, 'node_modules', '.bin');
    fs.mkdirSync(localBinDir, { recursive: true });
    const stubPrismaPath = path.join(localBinDir, 'prisma');
    fs.writeFileSync(
      stubPrismaPath,
      '#!/bin/sh\necho "PRISMA_SEES_HOST=$(printf %s "$DATABASE_URL" | sed -E "s|^[^@]+@([^/?]+).*|\\1|")"\nexit 0\n',
      { mode: 0o755 },
    );

    const socketShorthandUrl =
      'postgresql://wedding_user:STRONG_PASSWORD@/wedding_db?host=/cloudsql/my-proj:us-central1:wedding-db';

    execFile(
      ENTRYPOINT_PATH,
      ['node', '-e', 'process.stdout.write("APP_HOST=" + new URL(process.env.DATABASE_URL).hostname + "\\n")'],
      {
        cwd: tempWorkDir,
        env: {
          ...process.env,
          DATABASE_URL: socketShorthandUrl,
          RUN_MIGRATIONS: 'true',
        },
      },
      (error, stdout, stderr) => {
        fs.rmSync(tempWorkDir, { recursive: true, force: true });
        expect(error).toBeNull();
        const output = stdout + stderr;
        expect(output).toContain('PRISMA_SEES_HOST=localhost');
        expect(output).toContain('APP_HOST=localhost');
        done();
      },
    );
  });

  it('runs node scripts/generate-password-hash.mjs without DATABASE_URL or executing migrations', (done) => {
    const repoRoot = path.resolve(__dirname, '../..');
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    delete cleanEnv.DATABASE_URL;
    cleanEnv.RUN_MIGRATIONS = 'true';

    execFile(
      ENTRYPOINT_PATH,
      ['node', 'scripts/generate-password-hash.mjs', 'secret'],
      {
        cwd: repoRoot,
        env: cleanEnv,
      },
      (error, stdout, stderr) => {
        expect(error).toBeNull();
        expect(stderr).toBe('');
        expect(stdout.trim()).toMatch(/^scrypt:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
        done();
      },
    );
  });

  it('strips matching outer double and single quotes from DATABASE_URL injected by docker run --env-file', (done) => {
    const rawUrl = 'postgresql://wedding:wedding123@localhost:5432/wedding?schema=public';
    execFile(
      ENTRYPOINT_PATH,
      ['node', '-e', 'process.stdout.write("UNQUOTED_URL=" + process.env.DATABASE_URL + "\\n")'],
      {
        env: {
          ...process.env,
          DATABASE_URL: `"${rawUrl}"`,
        },
      },
      (doubleErr, doubleStdout) => {
        expect(doubleErr).toBeNull();
        expect(doubleStdout).toContain(`UNQUOTED_URL=${rawUrl}`);

        execFile(
          ENTRYPOINT_PATH,
          ['node', '-e', 'process.stdout.write("UNQUOTED_SINGLE=" + process.env.DATABASE_URL + "\\n")'],
          {
            env: {
              ...process.env,
              DATABASE_URL: `'${rawUrl}'`,
            },
          },
          (singleErr, singleStdout) => {
            expect(singleErr).toBeNull();
            expect(singleStdout).toContain(`UNQUOTED_SINGLE=${rawUrl}`);
            done();
          },
        );
      },
    );
  });

  it('aborts before invoking prisma migrate deploy when ssl=true targets a plaintext PostgreSQL server without leaking credentials', (done) => {
    const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-tls-gate-'));
    const localBinDir = path.join(tempWorkDir, 'node_modules', '.bin');
    fs.mkdirSync(localBinDir, { recursive: true });
    const stubPrismaPath = path.join(localBinDir, 'prisma');
    fs.writeFileSync(
      stubPrismaPath,
      '#!/bin/sh\necho "UNSAFE_PLAINTEXT_MIGRATE_INVOKED"\nexit 0\n',
      { mode: 0o755 },
    );

    const plainServer = net.createServer((socket) => {
      socket.once('data', () => {
        socket.end(Buffer.from('N', 'ascii'));
      });
    });

    plainServer.listen(0, '127.0.0.1', () => {
      const { port } = plainServer.address() as net.AddressInfo;
      const secret = 'ENTRYPOINT_TLS_SECRET_882';
      const sslTrueUrl = `postgresql://wedding:${secret}@127.0.0.1:${port}/wedding?ssl=true`;

      execFile(
        ENTRYPOINT_PATH,
        ['echo', 'booted'],
        {
          cwd: tempWorkDir,
          env: {
            ...process.env,
            DATABASE_URL: sslTrueUrl,
            RUN_MIGRATIONS: 'true',
          },
        },
        (error, stdout, stderr) => {
          fs.rmSync(tempWorkDir, { recursive: true, force: true });
          plainServer.close(() => {
            expect(error).not.toBeNull();
            expect(error?.code).toBe(1);
            const output = stdout + stderr;
            expect(output).toContain('Pre-migration PostgreSQL TLS handshake check failed');
            expect(output).not.toContain('UNSAFE_PLAINTEXT_MIGRATE_INVOKED');
            expect(output).not.toContain('booted');
            expect(output).not.toContain(secret);
            done();
          });
        },
      );
    });
  });

  it('preserves normalized POSTGRES_URL_NON_POOLING for prisma migrate deploy and gates TLS on the promoted direct endpoint', (done) => {
    const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-non-pooling-tls-'));
    const localBinDir = path.join(tempWorkDir, 'node_modules', '.bin');
    fs.mkdirSync(localBinDir, { recursive: true });
    const stubPrismaPath = path.join(localBinDir, 'prisma');
    fs.writeFileSync(
      stubPrismaPath,
      '#!/bin/sh\necho "PRISMA_NON_POOLING=$POSTGRES_URL_NON_POOLING"\nexit 0\n',
      { mode: 0o755 },
    );

    const pooledUrl = 'postgresql://wedding:secret@pooler.internal:6543/wedding?pgbouncer=true&schema=public';
    const quotedSocketDirectUrl =
      '"postgresql://wedding:secret@/wedding?host=/cloudsql/proj:us-central1:db&schema=public"';

    execFile(
      ENTRYPOINT_PATH,
      [stubPrismaPath, 'migrate', 'deploy'],
      {
        cwd: tempWorkDir,
        env: {
          ...process.env,
          DATABASE_URL: pooledUrl,
          POSTGRES_URL_NON_POOLING: quotedSocketDirectUrl,
        },
      },
      (preserveErr, preserveStdout, preserveStderr) => {
        expect(preserveErr).toBeNull();
        expect(preserveStdout + preserveStderr).toContain(
          'PRISMA_NON_POOLING=postgresql://wedding:secret@localhost/wedding?host=/cloudsql/proj:us-central1:db&schema=public',
        );

        const plainServer = net.createServer((socket) => {
          socket.once('data', () => {
            socket.end(Buffer.from('N', 'ascii'));
          });
        });

        plainServer.listen(0, '127.0.0.1', () => {
          const { port } = plainServer.address() as net.AddressInfo;
          const secret = 'PROMOTED_NON_POOLING_SECRET_991';
          const directSslTrueUrl = `postgresql://wedding:${secret}@127.0.0.1:${port}/wedding?ssl=true&schema=public`;

          execFile(
            ENTRYPOINT_PATH,
            [stubPrismaPath, 'migrate', 'deploy'],
            {
              cwd: tempWorkDir,
              env: {
                ...process.env,
                DATABASE_URL: pooledUrl,
                POSTGRES_URL_NON_POOLING: directSslTrueUrl,
              },
            },
            (tlsErr, tlsStdout, tlsStderr) => {
              fs.rmSync(tempWorkDir, { recursive: true, force: true });
              plainServer.close(() => {
                expect(tlsErr).not.toBeNull();
                expect(tlsErr?.code).toBe(1);
                const output = tlsStdout + tlsStderr;
                expect(output).toContain('Pre-migration PostgreSQL TLS handshake check failed');
                expect(output).not.toContain('PRISMA_NON_POOLING=');
                expect(output).not.toContain(secret);
                done();
              });
            },
          );
        });
      },
    );
  });

  it('promotes POSTGRES_URL_NON_POOLING into DATABASE_URL and unsets it for startup RUN_MIGRATIONS while preserving parent app env', (done) => {
    const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-startup-promote-'));
    const localBinDir = path.join(tempWorkDir, 'node_modules', '.bin');
    fs.mkdirSync(localBinDir, { recursive: true });
    const stubPrismaPath = path.join(localBinDir, 'prisma');
    fs.writeFileSync(
      stubPrismaPath,
      '#!/bin/sh\necho "MIGRATE_DB=$DATABASE_URL|NON_POOLING=${POSTGRES_URL_NON_POOLING:-UNSET}"\nexit 0\n',
      { mode: 0o755 },
    );

    const pooledUrl = 'postgresql://wedding:secret@localhost:6543/wedding?pgbouncer=true&schema=public';
    const directUrl = 'postgresql://wedding:secret@localhost:5432/wedding?schema=public';

    execFile(
      ENTRYPOINT_PATH,
      [
        'node',
        '-e',
        'process.stdout.write("APP_DB=" + process.env.DATABASE_URL + "|APP_NON_POOLING=" + (process.env.POSTGRES_URL_NON_POOLING ?? "UNSET") + "\\n")',
      ],
      {
        cwd: tempWorkDir,
        env: {
          ...process.env,
          DATABASE_URL: pooledUrl,
          POSTGRES_URL_NON_POOLING: directUrl,
          RUN_MIGRATIONS: 'true',
        },
      },
      (error, stdout, stderr) => {
        fs.rmSync(tempWorkDir, { recursive: true, force: true });
        expect(error).toBeNull();
        const output = stdout + stderr;
        expect(output).toContain(`MIGRATE_DB=${directUrl}|NON_POOLING=UNSET`);
        expect(output).toContain(`APP_DB=${pooledUrl}|APP_NON_POOLING=${directUrl}`);
        done();
      },
    );
  });

  it('rejects insecure remote TLS modes in NODE_ENV=production before running Prisma without leaking credentials', async () => {
    const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-prod-tls-reject-'));
    const localBinDir = path.join(tempWorkDir, 'node_modules', '.bin');
    fs.mkdirSync(localBinDir, { recursive: true });
    const stubPrismaPath = path.join(localBinDir, 'prisma');
    fs.writeFileSync(
      stubPrismaPath,
      '#!/bin/sh\necho "PRISMA_SHOULD_NOT_RUN"\nexit 0\n',
      { mode: 0o755 },
    );

    const runEntrypoint = (envOverrides: Record<string, string | undefined>) =>
      new Promise<{ code: number | string | null | undefined; output: string }>((resolve) => {
        execFile(
          ENTRYPOINT_PATH,
          ['echo', 'booted'],
          {
            cwd: tempWorkDir,
            env: {
              ...process.env,
              ...envOverrides,
              NODE_ENV: 'production',
              RUN_MIGRATIONS: 'true',
            },
          },
          (error, stdout, stderr) => {
            resolve({
              code: error ? error.code : 0,
              output: stdout + stderr,
            });
          },
        );
      });

    try {
      for (const mode of ['disable', 'allow', 'prefer', 'no-verify']) {
        const secret = `PROD_TLS_SECRET_${mode.toUpperCase()}_441`;
        const { code, output } = await runEntrypoint({
          DATABASE_URL: `postgresql://wedding:${secret}@db.example.com:5432/wedding?sslmode=${mode}`,
        });
        expect(code).toBe(1);
        expect(output).toContain(`must not use insecure TLS mode "${mode}"`);
        expect(output).not.toContain('PRISMA_SHOULD_NOT_RUN');
        expect(output).not.toContain('booted');
        expect(output).not.toContain(secret);
      }

      const nonPoolingSecret = 'PROD_NON_POOLING_SECRET_552';
      const nonPoolingResult = await runEntrypoint({
        DATABASE_URL:
          'postgresql://wedding:pooled_ok@db-pooler.example.com:6543/wedding?pgbouncer=true&sslmode=verify-full',
        POSTGRES_URL_NON_POOLING: `postgresql://wedding:${nonPoolingSecret}@db-direct.example.com:5432/wedding?sslmode=disable`,
      });
      expect(nonPoolingResult.code).toBe(1);
      expect(nonPoolingResult.output).toContain('POSTGRES_URL_NON_POOLING');
      expect(nonPoolingResult.output).toContain('must not use insecure TLS mode "disable"');
      expect(nonPoolingResult.output).not.toContain('PRISMA_SHOULD_NOT_RUN');
      expect(nonPoolingResult.output).not.toContain('booted');
      expect(nonPoolingResult.output).not.toContain(nonPoolingSecret);
    } finally {
      fs.rmSync(tempWorkDir, { recursive: true, force: true });
    }
  });

  it('allows internal @db?sslmode=disable, loopback hosts, and Unix sockets in NODE_ENV=production', async () => {
    const tempWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-prod-tls-allow-'));
    const localBinDir = path.join(tempWorkDir, 'node_modules', '.bin');
    fs.mkdirSync(localBinDir, { recursive: true });
    const stubPrismaPath = path.join(localBinDir, 'prisma');
    fs.writeFileSync(
      stubPrismaPath,
      '#!/bin/sh\necho "PRISMA_ALLOWED_INVOKED:$*"\nexit 0\n',
      { mode: 0o755 },
    );

    const allowedUrls = [
      'postgresql://wedding:secret@db:5432/wedding?sslmode=disable',
      'postgresql://wedding:secret@localhost:5432/wedding',
      'postgresql://wedding:secret@127.0.0.1:5432/wedding?sslmode=disable',
      'postgresql://wedding:secret@/wedding?host=/cloudsql/my-proj:us-central1:wedding-db',
    ];

    try {
      for (const allowedUrl of allowedUrls) {
        const result = await new Promise<{ error: Error | null; output: string }>((resolve) => {
          execFile(
            ENTRYPOINT_PATH,
            ['echo', 'booted'],
            {
              cwd: tempWorkDir,
              env: {
                ...process.env,
                NODE_ENV: 'production',
                RUN_MIGRATIONS: 'true',
                DATABASE_URL: allowedUrl,
              },
            },
            (error, stdout, stderr) => {
              resolve({ error, output: stdout + stderr });
            },
          );
        });
        expect(result.error).toBeNull();
        expect(result.output).toContain('PRISMA_ALLOWED_INVOKED:migrate deploy');
        expect(result.output).toContain('booted');
      }
    } finally {
      fs.rmSync(tempWorkDir, { recursive: true, force: true });
    }
  });

  it('fails closed in NODE_ENV=production when postgres-url.js helper is missing without leaking credentials', (done) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'entrypoint-missing-helper-'));
    const copiedEntrypoint = path.join(tempDir, 'docker-entrypoint.sh');
    fs.copyFileSync(ENTRYPOINT_PATH, copiedEntrypoint);
    fs.chmodSync(copiedEntrypoint, 0o755);

    const localBinDir = path.join(tempDir, 'node_modules', '.bin');
    fs.mkdirSync(localBinDir, { recursive: true });
    fs.writeFileSync(
      path.join(localBinDir, 'prisma'),
      '#!/bin/sh\necho "PRISMA_SHOULD_NOT_RUN"\nexit 0\n',
      { mode: 0o755 },
    );

    const secret = 'MISSING_HELPER_SECRET_773';
    execFile(
      copiedEntrypoint,
      ['echo', 'booted'],
      {
        cwd: tempDir,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          RUN_MIGRATIONS: 'true',
          DATABASE_URL: `postgresql://wedding:${secret}@db.example.com:5432/wedding?sslmode=require`,
        },
      },
      (error, stdout, stderr) => {
        fs.rmSync(tempDir, { recursive: true, force: true });
        expect(error).not.toBeNull();
        expect(error?.code).toBe(1);
        const output = stdout + stderr;
        expect(output).toContain('Missing PostgreSQL URL helper');
        expect(output).not.toContain('PRISMA_SHOULD_NOT_RUN');
        expect(output).not.toContain('booted');
        expect(output).not.toContain(secret);
        done();
      },
    );
  });
});
