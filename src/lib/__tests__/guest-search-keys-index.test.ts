/**
 * @jest-environment node
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { computeGuestSearchNameKeys } from '@/utils/guestSignInRecovery';

interface ExplainPlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: ExplainPlanNode[];
}

interface BackfillRow {
  id: string;
  searchNameKeys: string[];
}

interface PgliteReport {
  backfilledRows: BackfillRow[];
  plans: Array<{
    name: string;
    nodes: ExplainPlanNode[];
    rowCount: number;
  }>;
}

const tsxBin = path.join(
  process.cwd(),
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsx.cmd' : 'tsx'
);

const PGLITE_GUEST_SEARCH_SCRIPT = `
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

function collectPlanNodes(root) {
  const nodes = [root];
  if (Array.isArray(root.Plans)) {
    for (const child of root.Plans) {
      nodes.push(...collectPlanNodes(child));
    }
  }
  return nodes;
}

async function main() {
  const db = new PGlite();
  try {
    const migrationsDir = path.join(process.cwd(), 'prisma', 'migrations');
    const dirs = fs
      .readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    const backfillMigration = '20261214000000_add_invitation_code_search_name_keys';
    const preMigrations = dirs.filter((d) => d < backfillMigration);
    const postMigrations = dirs.filter((d) => d >= backfillMigration);

    for (const dir of preMigrations) {
      const sql = fs.readFileSync(path.join(migrationsDir, dir, 'migration.sql'), 'utf8');
      await db.exec(sql);
    }

    // Seed pre-migration rows to verify the SQL backfill handles all name shapes accurately
    await db.exec(\`
      INSERT INTO "InvitationCode" ("id", "code", "guestName", "plusOneFirstName", "plusOneLastName", "partyTags", "isSample", "createdAt", "updatedAt")
      VALUES
        ('inv-accent', 'GARCIA26', 'José García', NULL, NULL, ARRAY['invited']::text[], false, NOW(), NOW()),
        ('inv-apostrophe', 'OCONN26', 'Dr. Sean O''Connor', 'Clara', 'Oswald', ARRAY[]::text[], false, NOW(), NOW()),
        ('inv-couple', 'SMITH26', 'John & Mary-Jane Smith', NULL, NULL, ARRAY[]::text[], false, NOW(), NOW()),
        ('inv-members', 'DUPONT26', 'Arthur Pendelton', NULL, NULL, ARRAY[]::text[], false, NOW(), NOW());

      INSERT INTO "HouseholdMember" ("id", "invitationCodeId", "fullName", "firstName", "lastName", "role", "displayOrder", "createdAt", "updatedAt")
      VALUES
        ('mem-adult', 'inv-members', 'Renée Dupont', 'Renée', 'Dupont', 'PARTNER', 1, NOW(), NOW()),
        ('mem-child', 'inv-members', 'Toby Pendelton', 'Toby', 'Pendelton', 'CHILD', 2, NOW(), NOW());
    \`);

    // Apply backfill + concurrent GIN index migrations on bare PGlite (zero extensions)
    for (const dir of postMigrations) {
      const sql = fs.readFileSync(path.join(migrationsDir, dir, 'migration.sql'), 'utf8');
      await db.exec(sql);
    }

    const backfilled = await db.query(
      \`SELECT "id", "searchNameKeys" FROM "InvitationCode" WHERE "id" IN ('inv-accent', 'inv-apostrophe', 'inv-couple', 'inv-members') ORDER BY "id"\`
    );

    // Seed 1,000 additional households so the planner chooses the GIN index over a seq scan
    await db.exec(\`
      INSERT INTO "InvitationCode" ("id", "code", "guestName", "partyTags", "searchNameKeys", "isSample", "createdAt", "updatedAt")
      SELECT
        'inv-bulk-' || lpad(g::text, 4, '0'),
        'BULK' || lpad(g::text, 4, '0'),
        'Guest' || g::text || ' Family' || g::text,
        CASE WHEN g % 25 = 0 THEN ARRAY['address-collection']::text[] ELSE ARRAY['invited']::text[] END,
        ARRAY['guest' || g::text || ' family' || g::text]::text[],
        (g % 50 = 0),
        NOW(),
        NOW()
      FROM generate_series(1, 1000) AS g;

      ANALYZE "InvitationCode";
      ANALYZE "HouseholdMember";
    \`);

    const queries = [
      {
        name: 'accented_hit',
        sql: \`SELECT "id", "code", "guestName" FROM "InvitationCode" WHERE "isSample" = false AND NOT ("code" = '' OR 'address-collection' = ANY("partyTags")) AND "searchNameKeys" && ARRAY['jose garcia']::text[] LIMIT 50\`,
      },
      {
        name: 'honorific_apostrophe_hit',
        sql: \`SELECT "id", "code", "guestName" FROM "InvitationCode" WHERE "isSample" = false AND NOT ("code" = '' OR 'address-collection' = ANY("partyTags")) AND "searchNameKeys" && ARRAY['dr sean oconnor', 'sean oconnor']::text[] LIMIT 50\`,
      },
      {
        name: 'missed_lookup',
        sql: \`SELECT "id", "code", "guestName" FROM "InvitationCode" WHERE "isSample" = false AND NOT ("code" = '' OR 'address-collection' = ANY("partyTags")) AND "searchNameKeys" && ARRAY['nonexistent visitor']::text[] LIMIT 50\`,
      },
    ];

    const plans = [];
    for (const q of queries) {
      const explainRes = await db.query(\`EXPLAIN (ANALYZE, FORMAT JSON) \${q.sql}\`);
      const planJson = explainRes.rows[0]['QUERY PLAN'];
      const root = Array.isArray(planJson) ? planJson[0].Plan : planJson.Plan;
      const actualRows = await db.query(q.sql);
      plans.push({
        name: q.name,
        nodes: collectPlanNodes(root),
        rowCount: actualRows.rows.length,
      });
    }

    process.stdout.write(JSON.stringify({ backfilledRows: backfilled.rows, plans }));
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`;

describe('InvitationCode.searchNameKeys backfill & GIN index (PGlite EXPLAIN ANALYZE)', () => {
  it('backfills normalized keys identically to computeGuestSearchNameKeys and uses InvitationCode_searchNameKeys_idx on hits and misses with zero seq scans', () => {
    const res = spawnSync(tsxBin, ['-e', PGLITE_GUEST_SEARCH_SCRIPT], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 60_000,
    });

    if (res.status !== 0) {
      throw new Error(
        `PGlite guest search verification failed (exit ${res.status}):\n${res.stderr}\n${res.stdout}`
      );
    }

    const report = JSON.parse(res.stdout) as PgliteReport;
    const byId = new Map(report.backfilledRows.map((row) => [row.id, row.searchNameKeys]));

    expect(byId.get('inv-accent')).toEqual(
      computeGuestSearchNameKeys({ guestName: 'José García' })
    );
    expect(byId.get('inv-apostrophe')).toEqual(
      computeGuestSearchNameKeys({
        guestName: "Dr. Sean O'Connor",
        plusOneFirstName: 'Clara',
        plusOneLastName: 'Oswald',
      })
    );
    expect(byId.get('inv-couple')).toEqual(
      computeGuestSearchNameKeys({ guestName: 'John & Mary-Jane Smith' })
    );
    expect(byId.get('inv-members')).toEqual(
      computeGuestSearchNameKeys({
        guestName: 'Arthur Pendelton',
        members: [
          { fullName: 'Renée Dupont', firstName: 'Renée', lastName: 'Dupont', role: 'PARTNER' },
          { fullName: 'Toby Pendelton', firstName: 'Toby', lastName: 'Pendelton', role: 'CHILD' },
        ],
      })
    );
    expect(byId.get('inv-members')).not.toContain('toby pendelton');

    for (const plan of report.plans) {
      const indexNames = plan.nodes
        .map((n) => n['Index Name'])
        .filter((name): name is string => Boolean(name));
      const seqScans = plan.nodes.filter((n) => n['Node Type'] === 'Seq Scan');

      expect(indexNames).toContain('InvitationCode_searchNameKeys_idx');
      expect(seqScans).toHaveLength(0);
    }

    const plansByName = new Map(report.plans.map((p) => [p.name, p]));
    expect(plansByName.get('accented_hit')?.rowCount).toBe(1);
    expect(plansByName.get('honorific_apostrophe_hit')?.rowCount).toBe(1);
    expect(plansByName.get('missed_lookup')?.rowCount).toBe(0);
  });
});
