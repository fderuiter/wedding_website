/**
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { Pool, type PoolClient } from 'pg';

// Unmock pg for direct PostgreSQL EXPLAIN (ANALYZE, FORMAT JSON) inspection
jest.unmock('pg');

interface ExplainPlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Scan Direction'?: string;
  'Rows Removed by Filter'?: number;
  Plans?: ExplainPlanNode[];
}

interface ExplainJsonEntry {
  Plan: ExplainPlanNode;
}

interface TargetIndexCase {
  migrationName: string;
  tableName: string;
  indexName: string;
  description: string;
  sql: string;
}

const connectionString =
  process.env.DATABASE_URL ||
  'postgresql://wedding:wedding123@localhost:5432/wedding_test?schema=public';

const TEST_SCHEMA = 'idx_verify_composite_btree';

const NEW_INDEX_MIGRATIONS = [
  '20261208000500_add_broadcast_message_status_scheduled_for_index',
  '20261208000600_add_broadcast_message_created_at_index',
  '20261208000700_add_snapshot_version_entity_type_created_at_index',
  '20261208000800_add_registry_item_is_most_wanted_display_order_created_at_index',
  '20261208000900_add_registry_item_price_index',
  '20261208001000_add_sub_event_is_private_start_time_index',
] as const;

const MIGRATIONS_DIR = path.join(process.cwd(), 'prisma', 'migrations');

const TARGET_INDEX_CASES: readonly TargetIndexCase[] = [
  {
    migrationName: '20261208000500_add_broadcast_message_status_scheduled_for_index',
    tableName: 'BroadcastMessage',
    indexName: 'BroadcastMessage_status_scheduledFor_idx',
    description: 'BroadcastService.processScheduledBroadcasts due-message lookup',
    sql: `
      SELECT *
      FROM "BroadcastMessage"
      WHERE "status" = 'SCHEDULED'
        AND "scheduledFor" <= NOW()
    `,
  },
  {
    migrationName: '20261208000600_add_broadcast_message_created_at_index',
    tableName: 'BroadcastMessage',
    indexName: 'BroadcastMessage_createdAt_idx',
    description: 'BroadcastService.getBroadcastHistory paginated createdAt DESC query',
    sql: `
      SELECT *
      FROM "BroadcastMessage"
      ORDER BY "createdAt" DESC
      LIMIT 50 OFFSET 0
    `,
  },
  {
    migrationName: '20261208000700_add_snapshot_version_entity_type_created_at_index',
    tableName: 'SnapshotVersion',
    indexName: 'SnapshotVersion_entityType_createdAt_idx',
    description: 'GET /api/admin/versions entityType-filtered createdAt DESC pagination',
    sql: `
      SELECT "id", "entityType", "entityId", "author", "createdAt"
      FROM "SnapshotVersion"
      WHERE "entityType" = 'RegistryItem'
      ORDER BY "createdAt" DESC
      LIMIT 20 OFFSET 0
    `,
  },
  {
    migrationName: '20261208000800_add_registry_item_is_most_wanted_display_order_created_at_index',
    tableName: 'RegistryItem',
    indexName: 'RegistryItem_isMostWanted_displayOrder_createdAt_idx',
    description: 'RegistryRepository.getAllItems default sort order',
    sql: `
      SELECT *
      FROM "RegistryItem"
      ORDER BY "isMostWanted" DESC, "displayOrder" ASC, "createdAt" DESC
      LIMIT 20 OFFSET 0
    `,
  },
  {
    migrationName: '20261208000900_add_registry_item_price_index',
    tableName: 'RegistryItem',
    indexName: 'RegistryItem_price_idx',
    description: 'RegistryRepository.getAllItems uncategorized price-asc and range query',
    sql: `
      SELECT *
      FROM "RegistryItem"
      WHERE "price" >= 100.0 AND "price" <= 1500.0
      ORDER BY "price" ASC
      LIMIT 20 OFFSET 0
    `,
  },
  {
    migrationName: '20261208001000_add_sub_event_is_private_start_time_index',
    tableName: 'SubEvent',
    indexName: 'SubEvent_isPrivate_startTime_idx',
    description: 'SubEventService.getScheduleForGuest public schedule query',
    sql: `
      SELECT *
      FROM "SubEvent"
      WHERE "isPrivate" = false
      ORDER BY "startTime" ASC
    `,
  },
];

function readMigrationSql(migrationName: string): string {
  return fs.readFileSync(path.join(MIGRATIONS_DIR, migrationName, 'migration.sql'), 'utf8');
}

function collectPlanNodes(root: ExplainPlanNode): ExplainPlanNode[] {
  const nodes: ExplainPlanNode[] = [root];
  if (Array.isArray(root.Plans)) {
    for (const child of root.Plans) {
      nodes.push(...collectPlanNodes(child));
    }
  }
  return nodes;
}

async function explainAnalyzeJson(
  client: PoolClient,
  sql: string
): Promise<ExplainPlanNode[]> {
  const res = await client.query<{ 'QUERY PLAN': ExplainJsonEntry[] }>(
    `EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`
  );
  const entries = res.rows[0]?.['QUERY PLAN'];
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error(`Expected EXPLAIN JSON plan array for query:\n${sql}`);
  }
  return collectPlanNodes(entries[0].Plan);
}

function usesIndexScan(nodes: ExplainPlanNode[], indexName: string): boolean {
  return nodes.some(
    (node) =>
      (node['Node Type'] === 'Index Scan' || node['Node Type'] === 'Index Only Scan') &&
      node['Index Name'] === indexName
  );
}

function usesIndexAccess(nodes: ExplainPlanNode[], indexName: string): boolean {
  return nodes.some(
    (node) =>
      (node['Node Type'] === 'Index Scan' ||
        node['Node Type'] === 'Index Only Scan' ||
        node['Node Type'] === 'Bitmap Index Scan') &&
      node['Index Name'] === indexName
  );
}

function hasTableSeqScan(nodes: ExplainPlanNode[], tableName: string): boolean {
  return nodes.some(
    (node) => node['Node Type'] === 'Seq Scan' && node['Relation Name'] === tableName
  );
}

function hasSortNode(nodes: ExplainPlanNode[]): boolean {
  return nodes.some((node) => node['Node Type'] === 'Sort');
}

function hasFilteredRows(nodes: ExplainPlanNode[]): boolean {
  return nodes.some((node) => (node['Rows Removed by Filter'] ?? 0) > 0);
}

async function analyzeTargetTables(client: PoolClient): Promise<void> {
  await client.query('ANALYZE "BroadcastMessage";');
  await client.query('ANALYZE "SnapshotVersion";');
  await client.query('ANALYZE "RegistryItem";');
  await client.query('ANALYZE "SubEvent";');
}

describe('Concurrent Composite B-tree Indexes EXPLAIN (ANALYZE, FORMAT JSON)', () => {
  let pool: Pool;
  let client: PoolClient;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    client = await pool.connect();

    await client.query(`DROP SCHEMA IF EXISTS "${TEST_SCHEMA}" CASCADE;`);
    await client.query(`CREATE SCHEMA "${TEST_SCHEMA}";`);
    await client.query(`SET search_path TO "${TEST_SCHEMA}";`);

    // 1. Clone the four target tables from the migrated public schema and drop only the
    //    six new indexes so we can compare EXPLAIN plans before vs after index creation
    for (const tableName of [
      'BroadcastMessage',
      'SnapshotVersion',
      'RegistryItem',
      'SubEvent',
    ]) {
      await client.query(
        `CREATE TABLE "${TEST_SCHEMA}"."${tableName}" (LIKE public."${tableName}" INCLUDING ALL);`
      );
    }
    for (const target of TARGET_INDEX_CASES) {
      await client.query(`DROP INDEX IF EXISTS "${TEST_SCHEMA}"."${target.indexName}";`);
    }

    // 2. Seed realistic row volumes across all four target tables
    await client.query(`
      INSERT INTO "BroadcastMessage" (
        "id", "channel", "subject", "body", "status", "scheduledFor", "createdAt", "updatedAt"
      )
      SELECT
        'bm-' || lpad(g::text, 6, '0'),
        'EMAIL',
        'Subject ' || g::text,
        'Body content ' || g::text,
        CASE
          WHEN g <= 5 THEN 'SCHEDULED'
          WHEN g <= 15 THEN 'SCHEDULED'
          WHEN g <= 25 THEN 'PENDING'
          ELSE 'SENT'
        END,
        CASE
          WHEN g <= 5 THEN NOW() - (g || ' minutes')::interval
          WHEN g <= 15 THEN NOW() + (g || ' hours')::interval
          ELSE NULL
        END,
        NOW() - (g || ' minutes')::interval,
        NOW() - (g || ' minutes')::interval
      FROM generate_series(1, 1000) AS g;
    `);

    await client.query(`
      INSERT INTO "SnapshotVersion" (
        "id", "entityType", "entityId", "data", "author", "createdAt"
      )
      SELECT
        'sv-' || lpad(g::text, 6, '0'),
        CASE
          WHEN g % 20 = 0 THEN 'RegistryItem'
          WHEN g % 4 = 0 THEN 'AppConfig'
          WHEN g % 4 = 1 THEN 'ContentNode'
          WHEN g % 4 = 2 THEN 'SubEvent'
          ELSE 'InvitationCode'
        END,
        'entity-' || lpad(g::text, 6, '0'),
        jsonb_build_object('name', 'Snapshot ' || g::text),
        'Admin',
        NOW() - (((g * 7919) % 3000) || ' minutes')::interval
      FROM generate_series(1, 3000) AS g;
    `);

    await client.query(`
      INSERT INTO "RegistryItem" (
        "id", "name", "description", "category", "price", "imageId",
        "isMostWanted", "displayOrder", "createdAt", "updatedAt"
      )
      SELECT
        'ri-' || lpad(g::text, 6, '0'),
        'Item ' || g::text,
        'Description for item ' || g::text,
        CASE (g % 4)
          WHEN 0 THEN 'Kitchen'
          WHEN 1 THEN 'Dining'
          WHEN 2 THEN 'Home'
          ELSE 'Honeymoon'
        END,
        ((g * 17) % 5000)::double precision + 10.0,
        '00000000-0000-4000-8000-000000000001',
        (g % 10 = 0),
        (g % 200),
        NOW() - (g || ' minutes')::interval,
        NOW() - (g || ' minutes')::interval
      FROM generate_series(1, 1000) AS g;
    `);

    await client.query(`
      INSERT INTO "SubEvent" (
        "id", "title", "description", "startTime", "isPrivate", "createdAt", "updatedAt"
      )
      SELECT
        'se-' || lpad(g::text, 6, '0'),
        'Event ' || g::text,
        'Schedule event ' || g::text,
        NOW() + (g || ' hours')::interval,
        (g > 20),
        NOW() - (g || ' minutes')::interval,
        NOW() - (g || ' minutes')::interval
      FROM generate_series(1, 2000) AS g;
    `);

    await analyzeTargetTables(client);
  }, 30000);

  afterAll(async () => {
    try {
      if (client) {
        await client.query('SET search_path TO public;');
        await client.query(`DROP SCHEMA IF EXISTS "${TEST_SCHEMA}" CASCADE;`);
        client.release();
      }
    } finally {
      if (pool) {
        await pool.end();
      }
    }
  });

  it('deploys all six new indexes into the public schema via Prisma migrations', async () => {
    const publicIndexes = await pool.query<{ indexname: string }>(
      `
        SELECT indexname
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = ANY($1::text[])
      `,
      [TARGET_INDEX_CASES.map((c) => c.indexName)]
    );
    expect(publicIndexes.rows.map((row) => row.indexname).sort()).toEqual(
      TARGET_INDEX_CASES.map((c) => c.indexName).sort()
    );
  });

  it('uses Seq Scan or Sort before index creation and switches to Index Scan / Index Only Scan without Seq Scan or Sort after applying all six concurrent migrations', async () => {
    // Before applying the six migrations: verify none of the new indexes exist and plans lack them
    const beforeIndexes = await client.query<{ indexname: string }>(
      `
        SELECT indexname
        FROM pg_indexes
        WHERE schemaname = $1
          AND indexname = ANY($2::text[])
      `,
      [TEST_SCHEMA, TARGET_INDEX_CASES.map((c) => c.indexName)]
    );
    expect(beforeIndexes.rows).toHaveLength(0);

    for (const target of TARGET_INDEX_CASES) {
      const beforeNodes = await explainAnalyzeJson(client, target.sql);
      expect(usesIndexScan(beforeNodes, target.indexName)).toBe(false);
      expect(
        hasTableSeqScan(beforeNodes, target.tableName) ||
          hasSortNode(beforeNodes) ||
          hasFilteredRows(beforeNodes)
      ).toBe(true);
    }

    // Apply all six single-statement CREATE INDEX CONCURRENTLY migrations verbatim
    for (const migrationName of NEW_INDEX_MIGRATIONS) {
      await client.query(readMigrationSql(migrationName));
    }
    await analyzeTargetTables(client);

    // Verify all six indexes exist in pg_indexes in the isolated schema
    const afterIndexes = await client.query<{ indexname: string }>(
      `
        SELECT indexname
        FROM pg_indexes
        WHERE schemaname = $1
          AND indexname = ANY($2::text[])
      `,
      [TEST_SCHEMA, TARGET_INDEX_CASES.map((c) => c.indexName)]
    );
    expect(afterIndexes.rows.map((row) => row.indexname).sort()).toEqual(
      TARGET_INDEX_CASES.map((c) => c.indexName).sort()
    );

    // After applying the six migrations: verify Index Scan or Index Only Scan with no Seq Scan or Sort
    for (const target of TARGET_INDEX_CASES) {
      const afterNodes = await explainAnalyzeJson(client, target.sql);
      expect({
        indexName: target.indexName,
        usesTargetIndex: usesIndexScan(afterNodes, target.indexName),
        nodes: afterNodes.map((n) => ({
          type: n['Node Type'],
          relation: n['Relation Name'],
          index: n['Index Name'],
        })),
      }).toMatchObject({
        indexName: target.indexName,
        usesTargetIndex: true,
      });
      expect(hasTableSeqScan(afterNodes, target.tableName)).toBe(false);
      expect(hasSortNode(afterNodes)).toBe(false);
    }

    // Verify additional query variants served by the new indexes
    const pendingRewriteNodes = await explainAnalyzeJson(
      client,
      `
        SELECT *
        FROM "BroadcastMessage"
        WHERE "status" IN ('PENDING', 'SCHEDULED')
      `
    );
    expect(usesIndexAccess(pendingRewriteNodes, 'BroadcastMessage_status_scheduledFor_idx')).toBe(
      true
    );
    expect(hasTableSeqScan(pendingRewriteNodes, 'BroadcastMessage')).toBe(false);

    const priceDescNodes = await explainAnalyzeJson(
      client,
      `
        SELECT *
        FROM "RegistryItem"
        ORDER BY "price" DESC
        LIMIT 20 OFFSET 0
      `
    );
    expect(usesIndexScan(priceDescNodes, 'RegistryItem_price_idx')).toBe(true);
    expect(hasTableSeqScan(priceDescNodes, 'RegistryItem')).toBe(false);
    expect(hasSortNode(priceDescNodes)).toBe(false);
  }, 30000);

  it('regresses off the target index plan if any of the six indexes is dropped', async () => {
    for (const target of TARGET_INDEX_CASES) {
      await client.query(`DROP INDEX "${target.indexName}";`);
      await client.query(`ANALYZE "${target.tableName}";`);

      const droppedNodes = await explainAnalyzeJson(client, target.sql);
      expect(usesIndexScan(droppedNodes, target.indexName)).toBe(false);
      expect(
        hasTableSeqScan(droppedNodes, target.tableName) ||
          hasSortNode(droppedNodes) ||
          hasFilteredRows(droppedNodes)
      ).toBe(true);

      // Recreate the index from its migration file so subsequent cases remain isolated
      await client.query(readMigrationSql(target.migrationName));
      await client.query(`ANALYZE "${target.tableName}";`);

      const restoredNodes = await explainAnalyzeJson(client, target.sql);
      expect(usesIndexScan(restoredNodes, target.indexName)).toBe(true);
    }
  }, 30000);
});
