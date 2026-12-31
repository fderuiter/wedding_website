import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { isMultisiteEnabled } from '@/lib/config';
import { getAdminTenantContext } from '@/lib/requestContext';
import { ApiError } from '@/utils/ApiError';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import {
  sanitizeAppConfigForBackup,
  sanitizeInvitationCodeForBackup,
  sanitizeSnapshotForBackup,
} from '@/lib/backupPersistence';

const EXPORT_CHUNK_SIZE = 500;
const BACKUP_SCHEMA_VERSION = '2.0';

interface ExportChunkDelegate {
  findMany: (_args: {
    take: number;
    orderBy: { id: 'asc' };
    cursor?: { id: string };
    skip?: number;
  }) => Promise<Record<string, unknown>[]>;
}

interface ModelExportConfig {
  key: string;
  fetchChunks: (cursor?: string) => Promise<Record<string, unknown>[]>;
  sanitize?: (item: Record<string, unknown>) => Record<string, unknown>;
}

function createChunkFetcher(
  delegate: ExportChunkDelegate,
): (_cursor?: string) => Promise<Record<string, unknown>[]> {
  return (cursor) =>
    delegate.findMany({
      take: EXPORT_CHUNK_SIZE,
      orderBy: { id: 'asc' },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
}

export const GET = withApiMiddleware(async (request: NextRequest) => {
  if (isMultisiteEnabled()) {
    const adminContext = getAdminTenantContext(request);
    if (!adminContext?.isGlobalAdmin) {
      throw new ApiError(
        403,
        'Forbidden: Full database export is restricted to global admins in multi-site mode.',
      );
    }
  }

  const models: ModelExportConfig[] = [
    {
      key: 'appConfig',
      fetchChunks: createChunkFetcher(prisma.appConfig),
      sanitize: sanitizeAppConfigForBackup,
    },
    { key: 'contentNode', fetchChunks: createChunkFetcher(prisma.contentNode) },
    { key: 'media', fetchChunks: createChunkFetcher(prisma.media) },
    { key: 'seatingTable', fetchChunks: createChunkFetcher(prisma.seatingTable) },
    {
      key: 'invitationCode',
      fetchChunks: createChunkFetcher(prisma.invitationCode),
      sanitize: sanitizeInvitationCodeForBackup,
    },
    {
      key: 'householdMember',
      fetchChunks:
        typeof prisma.householdMember?.findMany === 'function'
          ? createChunkFetcher(prisma.householdMember)
          : async () => [],
    },
    { key: 'weddingPartyMember', fetchChunks: createChunkFetcher(prisma.weddingPartyMember) },
    { key: 'attraction', fetchChunks: createChunkFetcher(prisma.attraction) },
    { key: 'registryItem', fetchChunks: createChunkFetcher(prisma.registryItem) },
    {
      key: 'externalRegistry',
      fetchChunks:
        typeof prisma.externalRegistry?.findMany === 'function'
          ? createChunkFetcher(prisma.externalRegistry)
          : async () => [],
    },
    { key: 'contributor', fetchChunks: createChunkFetcher(prisma.contributor) },
    { key: 'subEvent', fetchChunks: createChunkFetcher(prisma.subEvent) },
    { key: 'subEventAccess', fetchChunks: createChunkFetcher(prisma.subEventAccess) },
    { key: 'subEventRsvp', fetchChunks: createChunkFetcher(prisma.subEventRsvp) },
    {
      key: 'subEventMemberRsvp',
      fetchChunks:
        typeof prisma.subEventMemberRsvp?.findMany === 'function'
          ? createChunkFetcher(prisma.subEventMemberRsvp)
          : async () => [],
    },
    { key: 'broadcastMessage', fetchChunks: createChunkFetcher(prisma.broadcastMessage) },
    { key: 'broadcastRecipient', fetchChunks: createChunkFetcher(prisma.broadcastRecipient) },
    {
      key: 'snapshotVersion',
      fetchChunks: createChunkFetcher(prisma.snapshotVersion),
      sanitize: sanitizeSnapshotForBackup,
    },
  ];

  const encoder = new TextEncoder();
  let headerSent = false;
  let modelIndex = 0;
  let modelOpened = false;
  let cursor: string | undefined = undefined;
  let isFirstItem = true;
  let cancelled = false;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (cancelled) {
        return;
      }

      try {
        if (!headerSent) {
          headerSent = true;
          const headerJson = `{"version":${JSON.stringify(BACKUP_SCHEMA_VERSION)},"schemaVersion":${JSON.stringify(
            BACKUP_SCHEMA_VERSION,
          )},"exportedAt":${JSON.stringify(new Date().toISOString())}`;
          controller.enqueue(encoder.encode(headerJson));
          return;
        }

        if (modelIndex >= models.length) {
          controller.enqueue(encoder.encode('}'));
          controller.close();
          return;
        }

        const modelConfig = models[modelIndex];

        if (!modelOpened) {
          modelOpened = true;
          cursor = undefined;
          isFirstItem = true;
          controller.enqueue(encoder.encode(`,"${modelConfig.key}":[`));
          return;
        }

        const chunk = await modelConfig.fetchChunks(cursor);
        if (cancelled) {
          return;
        }

        if (!chunk || chunk.length === 0) {
          controller.enqueue(encoder.encode(']'));
          modelIndex += 1;
          modelOpened = false;
          cursor = undefined;
          isFirstItem = true;
          return;
        }

        const serializedRows = chunk.map((rawItem) => {
          const item = modelConfig.sanitize ? modelConfig.sanitize(rawItem) : rawItem;
          return JSON.stringify(item);
        });
        const chunkPayload = (isFirstItem ? '' : ',') + serializedRows.join(',');
        isFirstItem = false;

        const lastId = chunk[chunk.length - 1]?.id;
        const hasMore =
          chunk.length >= EXPORT_CHUNK_SIZE &&
          typeof lastId === 'string' &&
          Boolean(lastId) &&
          lastId !== cursor;

        if (hasMore) {
          cursor = lastId;
          controller.enqueue(encoder.encode(chunkPayload));
        } else {
          controller.enqueue(encoder.encode(`${chunkPayload}]`));
          modelIndex += 1;
          modelOpened = false;
          cursor = undefined;
          isFirstItem = true;
        }
      } catch (err) {
        if (!cancelled) {
          controller.error(err);
        }
      }
    },
    cancel() {
      cancelled = true;
    },
  });

  return new NextResponse(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="wedding-backup-${new Date().toISOString().split('T')[0]}.json"`,
    },
  });
});
