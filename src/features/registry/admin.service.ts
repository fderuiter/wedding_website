import { BaseService } from '@/core/infrastructure/service';
import { BaseRepository } from '@/core/infrastructure/repository';
import {
  RegistryItemCreateInputSchema,
  RegistryItemUpdateInputSchema,
  RegistryItemDTO,
} from './schemas';
import { handleMediaFields } from '@/features/admin';
import {
  assertGroupGiftMutationAllowed,
  lockRegistryItemRows,
  recomputeRegistryItemLedger,
  recomputeRegistryItemLedgersBatch,
  touchesRegistryLedgerFields,
} from './repository';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';

function hasMediaFields(data: Record<string, unknown>): boolean {
  return (
    Boolean(data.imageId) ||
    Boolean(data.imageUrl) ||
    data.imageAlt !== undefined ||
    data.imageDecorative !== undefined
  );
}

function stripTransientMediaFields(data: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = { ...data };
  delete cleaned.imageUrl;
  delete cleaned.imageAlt;
  delete cleaned.imageDecorative;
  delete cleaned.photo;
  delete cleaned.image;
  delete cleaned.contributors;
  if (!cleaned.imageId) {
    delete cleaned.imageId;
  }
  return cleaned;
}

export class RegistryItemAdminService extends BaseService<RegistryItemDTO> {
  static ENTITY_KEY = 'registry-items';

  protected override reorderColumn = 'displayOrder' as const;
  protected override reorderEntityLabel = 'registry item';

  protected defaultQueryArgs = {
    include: { image: true, contributors: true },
  };

  constructor(dbClient?: any) {
    super(
      dbClient
        ? new BaseRepository<RegistryItemDTO>('registryItem', dbClient)
        : new BaseRepository<RegistryItemDTO>('registryItem'),
      'RegistryItem',
      {
        createSchema: RegistryItemCreateInputSchema,
        updateSchema: RegistryItemUpdateInputSchema,
      }
    );
  }

  protected async preSave(
    data: any,
    client?: any,
    author?: string,
    isPartialUpdate: boolean = false
  ): Promise<any> {
    const recordData = (data ?? {}) as Record<string, unknown>;
    const isPartialWithoutCreateFields =
      recordData.name === undefined ||
      recordData.price === undefined ||
      recordData.category === undefined;

    if (!hasMediaFields(recordData) && (isPartialUpdate || isPartialWithoutCreateFields)) {
      return stripTransientMediaFields(recordData);
    }

    return await handleMediaFields(
      data,
      'imageId',
      'imageUrl',
      'imageAlt',
      'imageDecorative',
      client,
      author
    );
  }

  override async create(data: any, author: string = 'Admin'): Promise<RegistryItemDTO> {
    const result = await super.create(data, author);
    invalidatePhotoPollSnapshotCache();
    return result;
  }

  async update(id: string, data: any, author: string = 'Admin'): Promise<RegistryItemDTO> {
    const result = await this.repo.transaction(async (txRepo) => {
      const validated = await this.validate(data, txRepo.client, 'update');

      const rawPatch = (validated ?? {}) as Record<string, unknown>;
      if (!touchesRegistryLedgerFields(rawPatch)) {
        const processedData = await this.preSave({ ...rawPatch }, txRepo.client, author, true);
        const record = await txRepo.update(id, processedData);
        await this.createSnapshot(record.id, record, author, txRepo.client);
        return record;
      }

      await lockRegistryItemRows(txRepo.client, [id]);

      const needsExistingCheck =
        rawPatch.isGroupGift !== undefined ||
        rawPatch.price !== undefined ||
        rawPatch.itemType !== undefined ||
        rawPatch.quantity !== undefined;

      let existing: any;
      if (needsExistingCheck) {
        if (typeof txRepo.model?.findUnique === 'function') {
          existing = await txRepo.model.findUnique({
            where: { id },
            include: { contributors: true },
          });
        } else if (typeof txRepo.model?.findMany === 'function') {
          const rows = await txRepo.model.findMany({
            where: { id },
            include: { contributors: true },
          });
          existing = Array.isArray(rows) ? rows[0] : undefined;
        }
      }

      if (existing) {
        assertGroupGiftMutationAllowed(existing, rawPatch);
      }

      const normalizedInput: Record<string, unknown> = { ...rawPatch };
      const effectiveItemType = (normalizedInput.itemType ?? existing?.itemType) as
        | string
        | undefined;
      if (effectiveItemType === 'CASH_FUND' || effectiveItemType === 'EXPERIENCE_FUND') {
        if (normalizedInput.itemType !== undefined || normalizedInput.isGroupGift !== undefined) {
          normalizedInput.isGroupGift = true;
        }
        if (normalizedInput.itemType !== undefined || normalizedInput.quantity !== undefined) {
          normalizedInput.quantity = 1;
        }
      }

      const processedData = await this.preSave(normalizedInput, txRepo.client, author, true);
      const record = await txRepo.update(id, processedData);

      if (!existing && record) {
        assertGroupGiftMutationAllowed(record, normalizedInput);
      }

      const syncedRecord =
        (await recomputeRegistryItemLedger(txRepo.client, record.id, {
          skipLock: true,
          fallbackItem: record,
          parseOutput: false,
        })) ?? record;

      await this.createSnapshot(syncedRecord.id, syncedRecord, author, txRepo.client);
      return syncedRecord;
    });
    invalidatePhotoPollSnapshotCache();
    return result;
  }

  async updateBatch(ids: string[], data: any, author: string = 'Admin'): Promise<RegistryItemDTO[]> {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error('Validation Error: At least one ID is required.');
    }
    if (ids.length > 100) {
      throw new Error('Validation Error: Maximum of 100 items allowed per batch request.');
    }
    const result = await this.repo.transaction(async (txRepo) => {
      const validated = await this.validate(data, txRepo.client, 'update');
      if (!this.hasDefinedUpdateKeys(validated)) {
        throw new Error('Validation Error: At least one valid field is required for batch update.');
      }

      const rawPatch = (validated ?? {}) as Record<string, unknown>;
      if (!touchesRegistryLedgerFields(rawPatch)) {
        const processedData = await this.preSave({ ...rawPatch }, txRepo.client, author, true);
        const records = await txRepo.updateManyAndReturn({
          where: { id: { in: ids } },
          data: processedData,
        });
        await this.createBatchSnapshots(records, author, txRepo.client);
        return records;
      }

      await lockRegistryItemRows(txRepo.client, ids);

      let existingVerified = false;
      const contributorsByItemId = new Map<string, any[]>();
      if (typeof txRepo.model?.findMany === 'function') {
        const existingRows = await txRepo.model.findMany({
          where: { id: { in: ids } },
          include: { contributors: true },
        });
        if (Array.isArray(existingRows)) {
          existingVerified = true;
          for (const existing of existingRows) {
            assertGroupGiftMutationAllowed(existing, rawPatch);
            if (existing?.id && Array.isArray(existing.contributors)) {
              contributorsByItemId.set(existing.id, existing.contributors);
            }
          }
        }
      }

      const normalizedInput: Record<string, unknown> = { ...rawPatch };
      if (
        normalizedInput.itemType === 'CASH_FUND' ||
        normalizedInput.itemType === 'EXPERIENCE_FUND'
      ) {
        normalizedInput.isGroupGift = true;
        normalizedInput.quantity = 1;
      }

      const processedData = await this.preSave(normalizedInput, txRepo.client, author, true);
      const records = await txRepo.updateManyAndReturn({
        where: { id: { in: ids } },
        data: processedData,
      });

      if (!existingVerified) {
        for (const record of records) {
          if (record) {
            assertGroupGiftMutationAllowed(record, normalizedInput);
          }
        }
      }

      const syncedRecords = await recomputeRegistryItemLedgersBatch(txRepo.client, records, {
        contributorsByItemId: existingVerified ? contributorsByItemId : undefined,
        parseOutput: false,
      });

      await this.createBatchSnapshots(syncedRecords, author, txRepo.client);
      return syncedRecords;
    });
    invalidatePhotoPollSnapshotCache();
    return result;
  }

  override async delete(id: string): Promise<RegistryItemDTO> {
    const result = await super.delete(id);
    invalidatePhotoPollSnapshotCache();
    return result;
  }

  override async deleteBatch(ids: string[], author: string = 'Admin'): Promise<RegistryItemDTO[]> {
    const result = await super.deleteBatch(ids, author);
    invalidatePhotoPollSnapshotCache();
    return result;
  }
}
