/**
 * @jest-environment node
 */

import { Pool } from 'pg';

// Unmock pg for direct query inspection
jest.unmock('pg');

const connectionString =
  process.env.DATABASE_URL ||
  'postgresql://wedding:wedding123@localhost:5432/wedding_test?schema=public';

describe('Composite & Foreign Key Indexes Verification', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    await pool.query('TRUNCATE TABLE "SnapshotVersion";');
    await pool.query(`
      INSERT INTO "SnapshotVersion" ("id", "entityType", "entityId", "data", "author", "createdAt")
      SELECT
        md5(g::text),
        CASE WHEN g % 5 = 0 THEN 'RegistryItem' ELSE 'AppConfig' END,
        CASE WHEN g = 5 THEN '00000000-0000-0000-0000-000000000000' ELSE 'entity-' || (g % 10)::text END,
        '{}'::jsonb,
        'Admin',
        NOW() - (g || ' minutes')::interval
      FROM generate_series(1, 100) AS g;
    `);
    await pool.query('ANALYZE "SnapshotVersion";');
  });

  afterAll(async () => {
    await pool.query('TRUNCATE TABLE "SnapshotVersion";');
    await pool.end();
  });

  describe('PostgreSQL Schema Indexes Verification', () => {
    it('defines all required composite and individual foreign key indexes in pg_indexes', async () => {
      const res = await pool.query<{ indexname: string; tablename: string; indexdef: string }>(`
        SELECT tablename, indexname, indexdef 
        FROM pg_indexes 
        WHERE schemaname = 'public' 
          AND tablename IN ('Contributor', 'RegistryItem', 'BroadcastRecipient', 'SnapshotVersion')
        ORDER BY tablename, indexname;
      `);

      const indexNames = res.rows.map((r) => r.indexname);

      // Contributor indexes
      expect(indexNames).toContain('Contributor_status_idx');
      expect(indexNames).toContain('Contributor_thankYouStatus_date_idx');
      expect(indexNames).toContain('Contributor_registryItemId_idx');
      expect(indexNames).toContain('Contributor_invitationCodeId_idx');

      // RegistryItem indexes
      expect(indexNames).toContain('RegistryItem_imageId_idx');
      expect(indexNames).toContain('RegistryItem_category_price_idx');
      expect(indexNames).toContain('RegistryItem_isSample_idx');

      // BroadcastRecipient indexes
      expect(indexNames).toContain('BroadcastRecipient_broadcastId_idx');
      expect(indexNames).toContain('BroadcastRecipient_invitationCodeId_idx');
      expect(indexNames).toContain('BroadcastRecipient_broadcastId_status_idx');
      expect(indexNames).toContain('BroadcastRecipient_broadcastId_status_guestName_createdAt_idx');

      // SnapshotVersion indexes
      expect(indexNames).toContain('SnapshotVersion_entityType_entityId_createdAt_idx');

      // Verify column order in composite indexes: equality columns precede sort/range columns
      const contributorStatusDateIdx = res.rows.find((r) => r.indexname === 'Contributor_thankYouStatus_date_idx');
      expect(contributorStatusDateIdx?.indexdef).toMatch(/USING btree \("thankYouStatus", date\)/i);

      const registryCategoryPriceIdx = res.rows.find((r) => r.indexname === 'RegistryItem_category_price_idx');
      expect(registryCategoryPriceIdx?.indexdef).toMatch(/USING btree \(category, price\)/i);

      const broadcastStatusIdx = res.rows.find((r) => r.indexname === 'BroadcastRecipient_broadcastId_status_idx');
      expect(broadcastStatusIdx?.indexdef).toMatch(/USING btree \("broadcastId", status\)/i);

      const broadcastRecipientPaginationIdx = res.rows.find(
        (r) => r.indexname === 'BroadcastRecipient_broadcastId_status_guestName_createdAt_idx'
      );
      expect(broadcastRecipientPaginationIdx?.indexdef).toMatch(
        /USING btree \("broadcastId", status, "guestName", "createdAt"\)/i
      );

      const snapshotEntityHistoryIdx = res.rows.find(
        (r) => r.indexname === 'SnapshotVersion_entityType_entityId_createdAt_idx'
      );
      expect(snapshotEntityHistoryIdx?.indexdef).toMatch(
        /USING btree \("entityType", "entityId", "createdAt" DESC\)/i
      );
    });

    it('defines all reconciled foreign key constraints in pg_constraint', async () => {
      const res = await pool.query<{ conname: string }>(`
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname = 'public'
          AND c.contype = 'f'
        ORDER BY c.conname;
      `);

      const constraintNames = res.rows.map((r) => r.conname);
      expect(constraintNames).toContain('WeddingPartyMember_photoId_fkey');
      expect(constraintNames).toContain('Attraction_imageId_fkey');
      expect(constraintNames).toContain('RegistryItem_imageId_fkey');
      expect(constraintNames).toContain('Contributor_registryItemId_fkey');
      expect(constraintNames).toContain('Contributor_invitationCodeId_fkey');
    });
  });

  describe('Query Execution Plans (EXPLAIN)', () => {
    beforeEach(async () => {
      // Temporarily disable sequential scans so optimizer selects index paths regardless of table cardinality
      await pool.query('SET enable_seqscan = off;');
    });

    afterEach(async () => {
      await pool.query('SET enable_seqscan = on;');
    });

    it('executes Contributor thank-you query via index scan without Sort nodes for date ordering', async () => {
      const explainRes = await pool.query<{ 'QUERY PLAN': string }>(`
        EXPLAIN SELECT * FROM "Contributor" 
        WHERE "thankYouStatus" = 'Unsent' 
        ORDER BY "date" DESC 
        LIMIT 50;
      `);

      const planText = explainRes.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(planText).toContain('Contributor_thankYouStatus_date_idx');
      expect(planText).not.toMatch(/\bSort\b/i);
    });

    it('executes Contributor status grouping via index-only scan on thankYouStatus and date', async () => {
      const explainRes = await pool.query<{ 'QUERY PLAN': string }>(`
        EXPLAIN SELECT "thankYouStatus", count(*) 
        FROM "Contributor" 
        GROUP BY "thankYouStatus";
      `);

      const planText = explainRes.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(planText).toContain('Contributor_thankYouStatus_date_idx');
      expect(planText).toContain('Index Only Scan');
    });

    it('executes BroadcastRecipient status counts via index-only scan on broadcastId and status', async () => {
      const explainRes = await pool.query<{ 'QUERY PLAN': string }>(`
        EXPLAIN SELECT count(*) 
        FROM "BroadcastRecipient" 
        WHERE "broadcastId" = '00000000-0000-0000-0000-000000000000' 
          AND "status" = 'SENT';
      `);

      const planText = explainRes.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(planText).toMatch(/BroadcastRecipient_broadcastId_status(?:_guestName_createdAt)?_idx/);
      expect(planText).toContain('Index Only Scan');
    });

    it('executes BroadcastRecipient paginated listing without Sort nodes via composite index', async () => {
      const explainRes = await pool.query<{ 'QUERY PLAN': string }>(`
        EXPLAIN SELECT "id", "guestName", "destination", "status", "error"
        FROM "BroadcastRecipient"
        WHERE "broadcastId" = '00000000-0000-0000-0000-000000000000'
        ORDER BY "status" ASC, "guestName" ASC, "createdAt" ASC
        LIMIT 50;
      `);

      const planText = explainRes.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(planText).toContain('BroadcastRecipient_broadcastId_status_guestName_createdAt_idx');
      expect(planText).not.toMatch(/\bSort\b/i);
    });

    it('executes RegistryItem catalog filtering and price ordering without Sort nodes', async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN;');
        await client.query(`
          INSERT INTO "Media" ("id", "url", "altText", "updatedAt")
          VALUES (
            '00000000-0000-4000-8000-000000000099',
            '/uploads/test-registry-idx.jpg',
            'Test Registry Image',
            NOW()
          )
          ON CONFLICT ("id") DO NOTHING;
        `);
        await client.query(`
          INSERT INTO "RegistryItem" (
            "id", "name", "description", "category", "price", "imageId", "createdAt", "updatedAt"
          )
          SELECT
            '22222222-2222-4222-8222-' || lpad(i::text, 12, '0'),
            'Item ' || i::text,
            'Description ' || i::text,
            CASE (i % 5)
              WHEN 0 THEN 'Kitchen'
              WHEN 1 THEN 'Dining'
              WHEN 2 THEN 'Home'
              WHEN 3 THEN 'Travel'
              ELSE 'Honeymoon'
            END,
            ((i * 7919) % 5000)::double precision + 10.0,
            '00000000-0000-4000-8000-000000000099',
            NOW() - (i || ' minutes')::interval,
            NOW() - (i || ' minutes')::interval
          FROM generate_series(1, 1000) AS s(i);
        `);
        await client.query('ANALYZE "RegistryItem";');

        const explainRes = await client.query<{ 'QUERY PLAN': string }>(`
          EXPLAIN SELECT * FROM "RegistryItem" 
          WHERE "category" = 'Kitchen' 
            AND "price" >= 25.0 
          ORDER BY "price" ASC 
          LIMIT 20;
        `);

        const planText = explainRes.rows.map((r) => r['QUERY PLAN']).join('\n');
        expect(planText).toContain('RegistryItem_category_price_idx');
        expect(planText).not.toMatch(/\bSort\b/i);
      } finally {
        await client.query('ROLLBACK;');
        client.release();
      }
    });

    it('executes Contributor exact uppercase status filter via Contributor_status_idx', async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN;');
        await client.query('SET LOCAL enable_seqscan = off;');
        await client.query('DELETE FROM "Contributor";');
        await client.query(`
          INSERT INTO "Contributor" (
            "id", "name", "status", "thankYouStatus", "date", "createdAt", "updatedAt"
          )
          SELECT
            '33333333-3333-4333-8333-' || lpad(i::text, 12, '0'),
            'Contributor ' || i::text,
            CASE (i % 10)
              WHEN 0 THEN 'RESERVED'
              WHEN 1 THEN 'CONFIRMED'
              WHEN 2 THEN 'CONFIRMED'
              WHEN 3 THEN 'REFUNDED'
              WHEN 4 THEN 'CANCELLED'
              ELSE 'ARCHIVED'
            END,
            CASE (i % 3)
              WHEN 0 THEN 'Unsent'
              WHEN 1 THEN 'Drafted'
              ELSE 'Sent'
            END,
            NOW() - (i || ' minutes')::interval,
            NOW() - (i || ' minutes')::interval,
            NOW() - (i || ' minutes')::interval
          FROM generate_series(1, 1000) AS s(i);
        `);
        await client.query('ANALYZE "Contributor";');

        const reservedExplain = await client.query<{ 'QUERY PLAN': string }>(`
          EXPLAIN SELECT count(*)
          FROM "Contributor"
          WHERE "status" = 'RESERVED';
        `);
        const reservedPlan = reservedExplain.rows.map((r) => r['QUERY PLAN']).join('\n');
        expect(reservedPlan).toContain('Contributor_status_idx');

        const confirmedExplain = await client.query<{ 'QUERY PLAN': string }>(`
          EXPLAIN SELECT "thankYouStatus", count(*)
          FROM "Contributor"
          WHERE "status" = 'CONFIRMED'
          GROUP BY "thankYouStatus";
        `);
        const confirmedPlan = confirmedExplain.rows.map((r) => r['QUERY PLAN']).join('\n');
        expect(confirmedPlan).toContain('Contributor_status_idx');
      } finally {
        await client.query('ROLLBACK;');
        client.release();
      }
    });

    it('executes RegistryItem non-sample grouped overview query via RegistryItem_isSample_idx', async () => {
      const explainRes = await pool.query<{ 'QUERY PLAN': string }>(`
        EXPLAIN SELECT "purchased", "isMostWanted", count(*), sum("amountContributed")
        FROM "RegistryItem"
        WHERE "isSample" = false
        GROUP BY "purchased", "isMostWanted";
      `);

      const planText = explainRes.rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(planText).toContain('RegistryItem_isSample_idx');
    });

    it('executes SnapshotVersion entity history lookup without Sort nodes', async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN;');
        await client.query(`
          INSERT INTO "SnapshotVersion" ("id", "entityType", "entityId", "data", "author", "createdAt")
          SELECT
            '00000000-0000-4000-8000-' || lpad(i::text, 12, '0'),
            CASE WHEN i % 2 = 0 THEN 'RegistryItem' ELSE 'ContentNode' END,
            '11111111-1111-4111-8111-' || lpad((i % 25)::text, 12, '0'),
            '{}'::jsonb,
            'Test',
            NOW() - (i || ' minutes')::interval
          FROM generate_series(1, 100) AS s(i);
        `);
        await client.query('ANALYZE "SnapshotVersion";');

        const explainRes = await client.query<{ 'QUERY PLAN': string }>(`
          EXPLAIN SELECT * FROM "SnapshotVersion"
          WHERE "entityType" = 'RegistryItem'
            AND "entityId" = '00000000-0000-0000-0000-000000000000'
          ORDER BY "createdAt" DESC
          LIMIT 20;
        `);

        const planText = explainRes.rows.map((r) => r['QUERY PLAN']).join('\n');
        expect(planText).toContain('SnapshotVersion_entityType_entityId_createdAt_idx');
        expect(planText).not.toMatch(/\bSort\b/i);
      } finally {
        await client.query('ROLLBACK;');
        client.release();
      }
    });
  });
});
