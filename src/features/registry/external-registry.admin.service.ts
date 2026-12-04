import type { PrismaClient } from '@prisma/client';
import { BaseRepository } from '@/core/infrastructure/repository';
import { BaseService } from '@/core/infrastructure/service';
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
}

interface ExternalRegistryTxClient {
  externalRegistry?: ExternalRegistryOrderModel;
}

export class ExternalRegistryAdminService extends BaseService<ExternalRegistryDTO> {
  static ENTITY_KEY = 'external-registries';

  protected override reorderColumn = 'displayOrder' as const;
  protected override reorderEntityLabel = 'external registry';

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
}
