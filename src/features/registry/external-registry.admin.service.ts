import type { PrismaClient } from '@prisma/client';
import { BaseRepository } from '@/core/infrastructure/repository';
import { BaseService } from '@/core/infrastructure/service';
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
      {
        createSchema: ExternalRegistryCreateInputSchema,
        updateSchema: ExternalRegistryUpdateInputSchema,
      },
    );
  }

  async create(
    data: unknown,
    author: string = 'Admin',
  ): Promise<ExternalRegistryDTO> {
    return this.repo.transaction(async (txRepo) => {
      const parsed = await this.validate(data, txRepo.client, 'create');

      const rawInput = (
        typeof data === 'object' && data !== null ? data : {}
      ) as Record<string, unknown>;
      const hasExplicitDisplayOrder = rawInput.displayOrder !== undefined;

      let resolvedDisplayOrder = parsed.displayOrder ?? 0;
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
        name: parsed.name,
        provider: parsed.provider ?? 'custom',
        url: parsed.url,
        note: parsed.note ?? '',
        displayOrder: resolvedDisplayOrder,
        isVisible: parsed.isVisible ?? true,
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
      const parsed = await this.validate(data, txRepo.client, 'update');

      const cleanedUpdate: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsed)) {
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
