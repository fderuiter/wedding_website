/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import {
  ALLOWLISTED_SCHEMA_UNREPRESENTABLE_INDEXES,
  checkPrismaSchema,
  filterAllowlistedDriftSql,
  formatPrismaCheckFailure,
  parsePrismaCheckArgs,
  verifyReadinessManifestParity,
} from './check-prisma-schema';
import {
  REQUIRED_MIGRATION_NAMES,
  REQUIRED_SCHEMA_TABLES,
} from '../src/lib/readinessManifest';

describe('check-prisma-schema PGlite migration drift guard', () => {
  let tempDir: string;
  const tsxBin = path.join(
    process.cwd(),
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'tsx.cmd' : 'tsx',
  );

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-prisma-schema-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses CLI flags and formats actionable remediation messages', () => {
    expect(typeof checkPrismaSchema).toBe('function');
    expect(
      parsePrismaCheckArgs([
        '--schema',
        'tmp/schema.prisma',
        '--migrations',
        'prisma/migrations',
        '--skip-validate',
        '--skip-generate',
        '--quiet',
      ]),
    ).toEqual({
      schemaPath: 'tmp/schema.prisma',
      migrationsPath: 'prisma/migrations',
      skipValidate: true,
      skipGenerate: true,
      quiet: true,
    });

    const driftMessage = formatPrismaCheckFailure({
      ok: false,
      exitCode: 2,
      driftSql: 'ALTER TABLE "ContentNode" ADD COLUMN "drift" TEXT;',
      errorOutput: 'Unmigrated Prisma schema drift detected',
    });
    expect(driftMessage).toContain(
      'ALTER TABLE "ContentNode" ADD COLUMN "drift" TEXT;',
    );
    expect(driftMessage).toContain('npm run migrate:dev');
  });

  it('exits 0 when prisma/migrations and prisma/schema.prisma are reconciled', () => {
    const res = spawnSync(
      tsxBin,
      ['scripts/check-prisma-schema.ts', '--skip-generate'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        shell: process.platform === 'win32',
      },
    );

    expect(res.status).toBe(0);
    expect(res.stdout).toContain(
      'Prisma schema validation, client generation, and migration sync check passed',
    );
  }, 20000);

  it('exits non-zero and instructs developer to run npm run migrate:dev when schema has unmigrated edits', () => {
    const baseSchema = fs.readFileSync(
      path.join(process.cwd(), 'prisma/schema.prisma'),
      'utf8',
    );
    const driftedSchemaPath = path.join(tempDir, 'schema.prisma');
    fs.writeFileSync(
      driftedSchemaPath,
      baseSchema.replace(
        'model ContentNode {',
        'model ContentNode {\n  unmigratedTestColumn String @default("drift")',
      ),
      'utf8',
    );

    const res = spawnSync(
      tsxBin,
      [
        'scripts/check-prisma-schema.ts',
        '--schema',
        driftedSchemaPath,
        '--skip-validate',
        '--skip-generate',
      ],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        shell: process.platform === 'win32',
      },
    );

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('unmigratedTestColumn');
    expect(res.stderr).toContain('npm run migrate:dev');
  }, 20000);

  it('verifies readiness manifest covers all persisted schema models and all prisma/migrations directories', () => {
    const onDiskMigrationNames = fs
      .readdirSync(path.join(process.cwd(), 'prisma/migrations'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(REQUIRED_SCHEMA_TABLES).toHaveLength(19);
    expect(onDiskMigrationNames.length).toBeGreaterThanOrEqual(54);
    expect(REQUIRED_MIGRATION_NAMES).toEqual(onDiskMigrationNames);
    expect(verifyReadinessManifestParity({ cwd: process.cwd() })).toEqual([]);

    const missingTableIssues = verifyReadinessManifestParity({
      cwd: process.cwd(),
      requiredTables: REQUIRED_SCHEMA_TABLES.filter(
        (table) => table !== 'AuthLockout',
      ),
    });
    expect(missingTableIssues).toEqual([
      expect.stringContaining('AuthLockout'),
    ]);

    const missingMigration = '20261123020000_add_plus_one_seat_numbers';
    const missingMigrationIssues = verifyReadinessManifestParity({
      cwd: process.cwd(),
      requiredMigrations: REQUIRED_MIGRATION_NAMES.filter(
        (migration) => migration !== missingMigration,
      ),
    });
    expect(missingMigrationIssues).toEqual([
      expect.stringContaining(missingMigration),
    ]);

    const unsortedMigrations = [
      ...REQUIRED_MIGRATION_NAMES.slice(0, -2),
      REQUIRED_MIGRATION_NAMES[REQUIRED_MIGRATION_NAMES.length - 1],
      REQUIRED_MIGRATION_NAMES[REQUIRED_MIGRATION_NAMES.length - 2],
    ];
    expect(
      verifyReadinessManifestParity({
        cwd: process.cwd(),
        requiredMigrations: unsortedMigrations,
      }),
    ).toEqual([expect.stringContaining('sorted lexicographically')]);
  });

  it('exits non-zero when prisma/migrations contains a directory omitted from readinessManifest', () => {
    const copiedMigrationsDir = path.join(tempDir, 'migrations');
    fs.cpSync(
      path.join(process.cwd(), 'prisma/migrations'),
      copiedMigrationsDir,
      {
        recursive: true,
      },
    );
    const extraMigrationDir = path.join(
      copiedMigrationsDir,
      '20261231000000_unregistered_manifest_migration',
    );
    fs.mkdirSync(extraMigrationDir, { recursive: true });
    fs.writeFileSync(
      path.join(extraMigrationDir, 'migration.sql'),
      '-- no-op test migration\n',
    );

    const res = spawnSync(
      tsxBin,
      [
        'scripts/check-prisma-schema.ts',
        '--migrations',
        copiedMigrationsDir,
        '--skip-validate',
        '--skip-generate',
      ],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        shell: process.platform === 'win32',
      },
    );

    expect(res.status).toBe(1);
    expect(res.stderr).toContain('Readiness manifest drift detected');
    expect(res.stderr).toContain(
      '20261231000000_unregistered_manifest_migration',
    );
    expect(res.stderr).toContain('src/lib/readinessManifest.ts');
  }, 25000);

  it('reads src/lib/readinessManifest.ts from options.cwd to detect staged manifest drift or deletion', () => {
    fs.mkdirSync(path.join(tempDir, 'prisma'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'src', 'lib'), { recursive: true });
    fs.copyFileSync(
      path.join(process.cwd(), 'prisma/schema.prisma'),
      path.join(tempDir, 'prisma/schema.prisma'),
    );
    fs.cpSync(
      path.join(process.cwd(), 'prisma/migrations'),
      path.join(tempDir, 'prisma/migrations'),
      { recursive: true },
    );

    const manifestRaw = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/readinessManifest.ts'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(tempDir, 'src/lib/readinessManifest.ts'),
      manifestRaw.replace("  'AuthLockout',\n", ''),
      'utf8',
    );

    expect(verifyReadinessManifestParity({ cwd: tempDir })).toEqual([
      expect.stringContaining('AuthLockout'),
    ]);

    fs.unlinkSync(path.join(tempDir, 'src/lib/readinessManifest.ts'));
    expect(verifyReadinessManifestParity({ cwd: tempDir })).toEqual([
      expect.stringContaining('Readiness manifest file not found'),
    ]);
  });

  it('filters allowlisted partial expression index DROP INDEX statements while preserving real schema drift', () => {
    expect(ALLOWLISTED_SCHEMA_UNREPRESENTABLE_INDEXES.has('ContentNode_photo_mediaId_idx')).toBe(
      true,
    );
    expect(ALLOWLISTED_SCHEMA_UNREPRESENTABLE_INDEXES.has('ContentNode_photo_url_idx')).toBe(true);
    expect(
      ALLOWLISTED_SCHEMA_UNREPRESENTABLE_INDEXES.has('ContentNode_public_photos_createdAt_idx'),
    ).toBe(true);
    expect(
      ALLOWLISTED_SCHEMA_UNREPRESENTABLE_INDEXES.has('ContentNode_public_photos_updatedAt_idx'),
    ).toBe(true);

    const onlyAllowlistedDrift = [
      '-- DropIndex',
      'DROP INDEX "ContentNode_photo_mediaId_idx";',
      '',
      '-- DropIndex',
      'DROP INDEX "public"."ContentNode_photo_url_idx";',
      '',
      '-- DropIndex',
      'DROP INDEX IF EXISTS "ContentNode_public_photos_createdAt_idx";',
      '',
      '-- DropIndex',
      'DROP INDEX IF EXISTS "ContentNode_public_photos_updatedAt_idx";',
    ].join('\n');

    expect(filterAllowlistedDriftSql(onlyAllowlistedDrift)).toBe('');

    const mixedDrift = [
      '-- DropIndex',
      'DROP INDEX "ContentNode_photo_mediaId_idx";',
      '',
      '-- DropIndex',
      'DROP INDEX "Media_url_idx";',
      '',
      '-- AlterTable',
      'ALTER TABLE "ContentNode" ADD COLUMN "extra" TEXT;',
    ].join('\n');

    const remaining = filterAllowlistedDriftSql(mixedDrift);
    expect(remaining).not.toContain('ContentNode_photo_mediaId_idx');
    expect(remaining).toContain('DROP INDEX "Media_url_idx";');
    expect(remaining).toContain('ALTER TABLE "ContentNode" ADD COLUMN "extra" TEXT;');
  });
});
