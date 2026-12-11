/**
 * @jest-environment node
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';

interface ExplainPlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: ExplainPlanNode[];
}

interface QueryPlanReport {
  name: string;
  nodes: ExplainPlanNode[];
}

const tsxBin = path.join(
  process.cwd(),
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsx.cmd' : 'tsx'
);

const PGLITE_EXPLAIN_SCRIPT = `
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

    for (const dir of dirs) {
      const sql = fs.readFileSync(path.join(migrationsDir, dir, 'migration.sql'), 'utf8');
      await db.exec(sql);
    }

    await db.exec(\`
      INSERT INTO "Media" ("id", "url", "altText", "isDecorative", "isSample", "createdAt", "updatedAt")
      SELECT
        'media-' || lpad(g::text, 6, '0'),
        '/uploads/media-' || lpad(g::text, 6, '0') || '.jpg',
        'Alt ' || g::text,
        false,
        false,
        NOW() - (g || ' minutes')::interval,
        NOW() - (g || ' minutes')::interval
      FROM generate_series(1, 500) AS g;

      INSERT INTO "ContentNode" ("id", "type", "tags", "data", "createdAt", "updatedAt")
      SELECT
        'photo-' || lpad(g::text, 6, '0'),
        'Photo',
        ARRAY['gallery']::text[],
        jsonb_build_object(
          'mediaId', 'media-' || lpad(g::text, 6, '0'),
          'url', '/uploads/photos/photo-' || lpad(g::text, 6, '0') || '.jpg',
          'status', CASE WHEN g <= 250 THEN 'APPROVED' WHEN g <= 400 THEN 'PENDING' ELSE 'REJECTED' END,
          'isVisible', (g <= 250)
        ),
        NOW() - (g || ' minutes')::interval,
        NOW() - (g || ' minutes')::interval
      FROM generate_series(1, 500) AS g;

      INSERT INTO "ContentNode" ("id", "type", "tags", "data", "createdAt", "updatedAt")
      SELECT
        'faq-' || lpad(g::text, 6, '0'),
        'FAQ',
        ARRAY['faq']::text[],
        jsonb_build_object('question', 'Q' || g::text, 'answer', 'A' || g::text),
        NOW() - (g || ' minutes')::interval,
        NOW() - (g || ' minutes')::interval
      FROM generate_series(1, 100) AS g;

      ANALYZE "Media";
      ANALYZE "ContentNode";
      ANALYZE "WeddingPartyMember";
      ANALYZE "Attraction";
      ANALYZE "RegistryItem";
    \`);

    const queries = [
      {
        name: 'media_created_at_desc',
        sql: 'SELECT * FROM "Media" ORDER BY "createdAt" DESC LIMIT 20 OFFSET 0',
      },
      {
        name: 'media_url_exact',
        sql: \`SELECT "id", "url" FROM "Media" WHERE "url" IN ('/uploads/media-000042.jpg', 'uploads/media-000042.jpg')\`,
      },
      {
        name: 'content_node_photo_url_exact',
        sql: \`SELECT "data" FROM "ContentNode" WHERE "type" = 'Photo' AND ("data"->>'url') IN ('/uploads/photos/photo-000042.jpg', 'uploads/photos/photo-000042.jpg')\`,
      },
      {
        name: 'content_node_photo_media_id_any',
        sql: \`SELECT "tags", "data" FROM "ContentNode" WHERE "type" = 'Photo' AND ("data"->>'mediaId') = ANY(ARRAY['media-000042', 'media-000043']::text[])\`,
      },
      {
        name: 'content_node_photo_media_id_eq',
        sql: \`SELECT "id", "type", COALESCE("tags", ARRAY[]::text[]) AS "tags", "data", "createdAt", "updatedAt" FROM "ContentNode" WHERE "type" = 'Photo' AND ("data"->>'mediaId') = 'media-000042'\`,
      },
      {
        name: 'content_node_public_photos',
        sql: \`
          SELECT cn."id", cn."type", COALESCE(cn."tags", ARRAY[]::text[]) AS "tags", cn."data", cn."createdAt", cn."updatedAt"
          FROM "ContentNode" AS cn
          WHERE cn."type" = 'Photo'
            AND jsonb_typeof(cn."data") = 'object'
            AND (cn."data"->>'status') = 'APPROVED'
            AND (cn."data"->>'isVisible') = 'true'
            AND cn."data"->'status' = '"APPROVED"'::jsonb
            AND cn."data"->'isVisible' = 'true'::jsonb
            AND (
              COALESCE(jsonb_typeof(cn."data"->'mediaId') <> 'string', true)
              OR (cn."data"->>'mediaId') = ''
              OR COALESCE(cn."data"->'publishToGallery' = 'true'::jsonb, false)
              OR COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false)
              OR (
                NOT EXISTS (SELECT 1 FROM "WeddingPartyMember" AS wpm WHERE wpm."photoId" = (cn."data"->>'mediaId'))
                AND NOT EXISTS (SELECT 1 FROM "Attraction" AS a WHERE a."imageId" = (cn."data"->>'mediaId'))
                AND NOT EXISTS (SELECT 1 FROM "RegistryItem" AS ri WHERE ri."imageId" = (cn."data"->>'mediaId'))
              )
            )
          ORDER BY cn."createdAt" DESC
          LIMIT 20
        \`,
      },
      {
        name: 'content_node_public_photos_since',
        sql: \`
          SELECT cn."id", cn."type", COALESCE(cn."tags", ARRAY[]::text[]) AS "tags", cn."data", cn."createdAt", cn."updatedAt"
          FROM "ContentNode" AS cn
          WHERE cn."type" = 'Photo'
            AND jsonb_typeof(cn."data") = 'object'
            AND (cn."data"->>'status') = 'APPROVED'
            AND (cn."data"->>'isVisible') = 'true'
            AND cn."data"->'status' = '"APPROVED"'::jsonb
            AND cn."data"->'isVisible' = 'true'::jsonb
            AND cn."updatedAt" > NOW() - interval '1 minute'
            AND (
              COALESCE(jsonb_typeof(cn."data"->'mediaId') <> 'string', true)
              OR (cn."data"->>'mediaId') = ''
              OR COALESCE(cn."data"->'publishToGallery' = 'true'::jsonb, false)
              OR COALESCE('guest-upload' = ANY(COALESCE(cn."tags", ARRAY[]::text[])), false)
              OR (
                NOT EXISTS (SELECT 1 FROM "WeddingPartyMember" AS wpm WHERE wpm."photoId" = (cn."data"->>'mediaId'))
                AND NOT EXISTS (SELECT 1 FROM "Attraction" AS a WHERE a."imageId" = (cn."data"->>'mediaId'))
                AND NOT EXISTS (SELECT 1 FROM "RegistryItem" AS ri WHERE ri."imageId" = (cn."data"->>'mediaId'))
              )
            )
          ORDER BY cn."updatedAt" DESC
        \`,
      },
    ];

    const reports = [];
    for (const q of queries) {
      const res = await db.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + q.sql);
      const entries = res.rows[0]['QUERY PLAN'];
      reports.push({
        name: q.name,
        nodes: collectPlanNodes(entries[0].Plan),
      });
    }

    process.stdout.write(JSON.stringify(reports));
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
`;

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

describe('PGlite EXPLAIN ANALYZE verification for Media and ContentNode concurrent indexes', () => {
  it('uses index scans instead of sequential scans across all five hot-path photo and media queries', () => {
    const res = spawnSync(tsxBin, ['-e', PGLITE_EXPLAIN_SCRIPT], {
      cwd: process.cwd(),
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });

    expect(res.stderr).toBe('');
    expect(res.status).toBe(0);

    const reports = JSON.parse(res.stdout) as QueryPlanReport[];
    const byName = new Map(reports.map((report) => [report.name, report.nodes]));

    const mediaCreatedAt = byName.get('media_created_at_desc') ?? [];
    expect(usesIndexAccess(mediaCreatedAt, 'Media_createdAt_idx')).toBe(true);
    expect(hasTableSeqScan(mediaCreatedAt, 'Media')).toBe(false);
    expect(mediaCreatedAt.some((node) => node['Node Type'] === 'Sort')).toBe(false);

    const mediaUrl = byName.get('media_url_exact') ?? [];
    expect(usesIndexAccess(mediaUrl, 'Media_url_idx')).toBe(true);
    expect(hasTableSeqScan(mediaUrl, 'Media')).toBe(false);

    const photoUrl = byName.get('content_node_photo_url_exact') ?? [];
    expect(usesIndexAccess(photoUrl, 'ContentNode_photo_url_idx')).toBe(true);
    expect(hasTableSeqScan(photoUrl, 'ContentNode')).toBe(false);

    const photoMediaIdAny = byName.get('content_node_photo_media_id_any') ?? [];
    expect(usesIndexAccess(photoMediaIdAny, 'ContentNode_photo_mediaId_idx')).toBe(true);
    expect(hasTableSeqScan(photoMediaIdAny, 'ContentNode')).toBe(false);

    const photoMediaIdEq = byName.get('content_node_photo_media_id_eq') ?? [];
    expect(usesIndexAccess(photoMediaIdEq, 'ContentNode_photo_mediaId_idx')).toBe(true);
    expect(hasTableSeqScan(photoMediaIdEq, 'ContentNode')).toBe(false);

    const publicPhotos = byName.get('content_node_public_photos') ?? [];
    expect(usesIndexAccess(publicPhotos, 'ContentNode_public_photos_createdAt_idx')).toBe(true);
    expect(hasTableSeqScan(publicPhotos, 'ContentNode')).toBe(false);
    expect(publicPhotos.some((node) => node['Node Type'] === 'Sort')).toBe(false);

    const publicPhotosSince = byName.get('content_node_public_photos_since') ?? [];
    expect(usesIndexAccess(publicPhotosSince, 'ContentNode_public_photos_updatedAt_idx')).toBe(true);
    expect(hasTableSeqScan(publicPhotosSince, 'ContentNode')).toBe(false);
    expect(publicPhotosSince.some((node) => node['Node Type'] === 'Sort')).toBe(false);
  }, 30000);
});
