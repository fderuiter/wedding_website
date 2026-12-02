import type { PrismaClient } from '@prisma/client';
import { BaseRepository } from '@/core/infrastructure/repository';
import { BaseService } from '@/core/infrastructure/service';
import { createBatchAuditSnapshots } from '@/lib/audit';
import { formatZodError } from '@/utils/validationPrimitives';
import {
  ExternalRegistryCreateInputSchema,
  ExternalRegistryDTO,
  ExternalRegistryUpdateInputSchema,
} from './schemas';

interface ExternalRegistryOrderModel {
  findMany: (args: {
    where?: Record<string, unknown>;
    select?: Record<string, boolean>;
    orderBy?: Record<string, 'asc' | 'desc'> | Array<Record<string, 'asc' | 'desc'>>;
    take?: number;
  }) => Promise<Array<ExternalRegistryDTO>>;
  update: (args: {
    where: { id: string };
    data: { displayOrder: number };
  }) => Promise<ExternalRegistryDTO>;
}

interface ExternalRegistryTxClient {
  $executeRaw?: (...args: unknown[]) => Promise<unknown>;
  externalRegistry?: ExternalRegistryOrderModel;
}

export class ExternalRegistryAdminService extends BaseService<ExternalRegistryDTO> {
  static ENTITY_KEY = 'external-registries';

  protected defaultQueryArgs = {
    orderBy: [{ displayOrder: 'asc' as const }, { createdAt: 'asc' as const }],
  };

  constructor(dbClient?: PrismaClient) {
    super(
      dbClient
        ? new BaseRepository<ExternalRegistryDTO>('externalRegistry', dbClient)
        : new BaseRepository<ExternalRegistryDTO>('externalRegistry'),
      'ExternalRegistry',
      ExternalRegistryUpdateInputSchema,
    );
  }

  async create(
    data: unknown,
    author: string = 'Admin',
  ): Promise<ExternalRegistryDTO> {
    return this.repo.transaction(async (txRepo) => {
      const parsed = ExternalRegistryCreateInputSchema.safeParse(data);
      if (!parsed.success) {
        throw new Error(`Validation Error: ${formatZodError(parsed.error)}`);
      }

      const rawInput = (
        typeof data === 'object' && data !== null ? data : {}
      ) as Record<string, unknown>;
      const hasExplicitDisplayOrder = rawInput.displayOrder !== undefined;

      let resolvedDisplayOrder = parsed.data.displayOrder ?? 0;
      const txClient = txRepo.client as ExternalRegistryTxClient | undefined;

      if (
        !hasExplicitDisplayOrder &&
        typeof txClient?.externalRegistry?.findMany === 'function'
      ) {
        const highestExisting = await txClient.externalRegistry.findMany({
          orderBy: { displayOrder: 'desc' },
          take: 1,
          select: { id: true, displayOrder: true },
        });
        if (
          Array.isArray(highestExisting) &&
          highestExisting.length > 0 &&
          typeof highestExisting[0]?.displayOrder === 'number'
        ) {
          resolvedDisplayOrder = highestExisting[0].displayOrder + 1;
        }
      }

      const record = await txRepo.create({
        name: parsed.data.name,
        provider: parsed.data.provider ?? 'custom',
        url: parsed.data.url,
        note: parsed.data.note ?? '',
        displayOrder: resolvedDisplayOrder,
        isVisible: parsed.data.isVisible ?? true,
        isSample: parsed.data.isSample ?? false,
      });

      await this.createSnapshot(record.id, record, author, txRepo.client);
      return record;
    });
  }

  async update(
    id: string,
    data: unknown,
    author: string = 'Admin',
  ): Promise<ExternalRegistryDTO> {
    return this.repo.transaction(async (txRepo) => {
      const parsed = ExternalRegistryUpdateInputSchema.safeParse(data);
      if (!parsed.success) {
        throw new Error(`Validation Error: ${formatZodError(parsed.error)}`);
      }

      const cleanedUpdate: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsed.data)) {
        if (value !== undefined) {
          cleanedUpdate[key] = value;
        }
      }

      const record = await txRepo.update(id, cleanedUpdate);
      await this.createSnapshot(record.id, record, author, txRepo.client);
      return record;
    });
  }

  async reorder(orderedIds: string[], author: string = 'Admin'): Promise<void> {
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      throw new Error('Ordered IDs array cannot be empty');
    }

    const uniqueIds = new Set(orderedIds);
    if (uniqueIds.size !== orderedIds.length) {
      throw new Error('Duplicate external registry IDs are not allowed');
    }

    await this.repo.transaction(async (txRepo) => {
      const txClient = txRepo.client as ExternalRegistryTxClient | undefined;
      const hasRawExecutor = typeof txClient?.$executeRaw === 'function';
      const model = txRepo.model as ExternalRegistryOrderModel;

      const existingRecords = await model.findMany(
        hasRawExecutor
          ? { where: { id: { in: orderedIds } } }
          : { where: { id: { in: orderedIds } }, select: { id: true } },
      );

      const existingById = new Map<string, ExternalRegistryDTO>(
        existingRecords.map((r) => [r.id, r]),
      );
      const missingIds = orderedIds.filter((id) => !existingById.has(id));

      if (missingIds.length > 0) {
        throw new Error(
          `Invalid external registry ID(s): ${missingIds.join(', ')}`,
        );
      }

      if (hasRawExecutor) {
        await txRepo.reorder(orderedIds, 'displayOrder');
        const updatedRecords = orderedIds.map((id, index) => ({
          ...(existingById.get(id) as ExternalRegistryDTO),
          displayOrder: index,
        }));

        await createBatchAuditSnapshots(
          this.entityType,
          updatedRecords,
          author,
          txRepo.client,
        );
        return;
      }

      const updatedRecords = await Promise.all(
        orderedIds.map((id, index) =>
          model.update({
            where: { id },
            data: { displayOrder: index },
          }),
        ),
      );

      await createBatchAuditSnapshots(
        this.entityType,
        updatedRecords,
        author,
        txRepo.client,
      );
    });
  }
}
