import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';
import { BaseRepository, type ReorderColumn } from './repository';
import { z } from 'zod';
import { formatZodError } from '@/utils/validationPrimitives';

export interface BaseServiceSchemas {
  createSchema?: z.ZodType<any>;
  updateSchema?: z.ZodType<any>;
}

export type BaseServiceSchemaOption = z.ZodType<any> | BaseServiceSchemas;

export class BaseService<T extends { id: string }> {
  protected defaultQueryArgs?: any;
  protected reorderColumn: ReorderColumn | null = 'order';
  protected reorderEntityLabel?: string;
  protected schema?: z.ZodType<any>;
  protected createSchema?: z.ZodType<any>;
  protected updateSchema?: z.ZodType<any>;

  constructor(
    public repo: BaseRepository<T>,
    public entityType: string,
    schemaOrOptions?: BaseServiceSchemaOption
  ) {
    if (schemaOrOptions) {
      if (typeof (schemaOrOptions as z.ZodType<any>).safeParse === 'function') {
        const singleSchema = schemaOrOptions as z.ZodType<any>;
        this.schema = singleSchema;
        this.createSchema = singleSchema;
        this.updateSchema = singleSchema;
      } else {
        const options = schemaOrOptions as BaseServiceSchemas;
        this.createSchema = options.createSchema;
        this.updateSchema = options.updateSchema;
        this.schema = options.createSchema ?? options.updateSchema;
      }
    }
  }

  async findMany(args?: any): Promise<T[]> {
    if (!this.defaultQueryArgs) {
      return this.repo.findMany(args);
    }

    const merged = { ...this.defaultQueryArgs, ...args };

    if (this.defaultQueryArgs.include && args?.include) {
      merged.include = {
        ...this.defaultQueryArgs.include,
        ...args.include,
      };
    }

    if (this.defaultQueryArgs.orderBy && args?.orderBy) {
      if (Array.isArray(args.orderBy)) {
        merged.orderBy = args.orderBy;
      } else if (Array.isArray(this.defaultQueryArgs.orderBy)) {
        if (typeof args.orderBy === 'object') {
          merged.orderBy = [args.orderBy, ...this.defaultQueryArgs.orderBy];
        } else {
          merged.orderBy = this.defaultQueryArgs.orderBy;
        }
      } else {
        merged.orderBy = {
          ...this.defaultQueryArgs.orderBy,
          ...args.orderBy,
        };
      }
    }

    return this.repo.findMany(merged);
  }

  async count(args?: any): Promise<number> {
    if (!this.defaultQueryArgs) {
      return this.repo.count(args);
    }

    const merged = { ...args };

    if (this.defaultQueryArgs.where) {
      merged.where = {
        ...this.defaultQueryArgs.where,
        ...(args?.where || {}),
      };
    }

    return this.repo.count(merged);
  }

  async findById(id: string): Promise<T | null> {
    return this.repo.findUnique(id);
  }

  protected getValidationSchema(mode: 'create' | 'update' = 'create'): z.ZodType<any> | undefined {
    if (mode === 'update') {
      return this.updateSchema ?? this.schema;
    }
    return this.createSchema ?? this.schema;
  }

  protected hasDefinedUpdateKeys(data: unknown): boolean {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return false;
    }
    return Object.values(data as Record<string, unknown>).some((value) => value !== undefined);
  }

  protected async validate(
    data: any,
    _client?: any,
    mode: 'create' | 'update' = 'create'
  ): Promise<any> {
    const activeSchema = this.getValidationSchema(mode);
    if (activeSchema) {
      const result = activeSchema.safeParse(data);
      if (!result.success) {
        throw new Error(`Validation Error: ${formatZodError(result.error)}`);
      }
      return result.data;
    }
    return data;
  }

  protected async preSave(data: any, _client?: any, _author?: string): Promise<any> {
    // Default: returns data unchanged
    return data;
  }

  async create(data: any, author: string = 'Admin'): Promise<T> {
    return this.repo.transaction(async (txRepo) => {
      const validated = await this.validate(data, txRepo.client, 'create');
      const effectiveData = validated !== undefined ? validated : data;
      const processedData = await this.preSave(effectiveData, txRepo.client, author);
      const record = await txRepo.create(processedData);
      await this.createSnapshot(record.id, record, author, txRepo.client);
      return record;
    });
  }

  async update(id: string, data: any, author: string = 'Admin'): Promise<T> {
    return this.repo.transaction(async (txRepo) => {
      const validated = await this.validate(data, txRepo.client, 'update');
      const effectiveData = validated !== undefined ? validated : data;
      const processedData = await this.preSave(effectiveData, txRepo.client, author);
      const record = await txRepo.update(id, processedData);
      await this.createSnapshot(record.id, record, author, txRepo.client);
      return record;
    });
  }

  async updateBatch(ids: string[], data: any, author: string = 'Admin'): Promise<T[]> {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error('Validation Error: At least one ID is required.');
    }
    if (ids.length > 100) {
      throw new Error('Validation Error: Maximum of 100 items allowed per batch request.');
    }
    return this.repo.transaction(async (txRepo) => {
      const validated = await this.validate(data, txRepo.client, 'update');
      const effectiveData = validated !== undefined ? validated : data;
      if (!this.hasDefinedUpdateKeys(effectiveData)) {
        throw new Error('Validation Error: At least one valid field is required for batch update.');
      }
      const processedData = await this.preSave(effectiveData, txRepo.client, author);

      let records: T[];
      if (typeof txRepo.updateManyAndReturn === 'function') {
        records = await txRepo.updateManyAndReturn({
          where: { id: { in: ids } },
          data: processedData,
        });
      } else if (typeof txRepo.model?.updateManyAndReturn === 'function') {
        records = await txRepo.model.updateManyAndReturn({
          where: { id: { in: ids } },
          data: processedData,
        });
      } else if (typeof txRepo.updateMany === 'function') {
        await txRepo.updateMany({
          where: { id: { in: ids } },
          data: processedData,
        });
        records = await txRepo.findMany({
          where: { id: { in: ids } },
        });
      } else if (typeof txRepo.model?.updateMany === 'function') {
        await txRepo.model.updateMany({
          where: { id: { in: ids } },
          data: processedData,
        });
        records = await txRepo.findMany({
          where: { id: { in: ids } },
        });
      } else {
        records = await Promise.all(
          ids.map((id) => txRepo.update(id, processedData))
        );
      }

      await this.createBatchSnapshots(records, author, txRepo.client);
      return records;
    });
  }

  async delete(id: string, author: string = 'Admin'): Promise<T> {
    const record = await this.repo.delete(id, author);
    return record;
  }

  async deleteBatch(ids: string[], author: string = 'Admin'): Promise<T[]> {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error('Validation Error: At least one ID is required.');
    }
    if (ids.length > 100) {
      throw new Error('Validation Error: Maximum of 100 items allowed per batch request.');
    }
    return this.repo.transaction(async (txRepo) => {
      const records = await txRepo.findMany({
        where: { id: { in: ids } },
      });

      if (records.length > 0) {
        const targetIds = records.map((r: T) => r.id);
        if (typeof txRepo.deleteMany === 'function') {
          await txRepo.deleteMany({
            where: { id: { in: targetIds } },
          });
        } else if (typeof txRepo.model?.deleteMany === 'function') {
          await txRepo.model.deleteMany({
            where: { id: { in: targetIds } },
          });
        } else {
          await Promise.all(targetIds.map((id: string) => txRepo.delete(id, author)));
        }

        await this.createBatchSnapshots(
          records.map((r: T) => ({ deleted: true, ...r })),
          author,
          txRepo.client
        );
      }

      return records;
    });
  }

  async reorder(orderedIds: string[], author: string = 'Admin'): Promise<void> {
    const reorderColumn = this.reorderColumn;
    const entityLabel = this.reorderEntityLabel || this.entityType;

    if (!reorderColumn) {
      throw new Error(`Reordering is not supported for ${entityLabel}`);
    }

    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      throw new Error('Ordered IDs array cannot be empty');
    }

    const uniqueIds = new Set(orderedIds);
    if (uniqueIds.size !== orderedIds.length) {
      throw new Error(`Duplicate ${entityLabel} IDs are not allowed`);
    }

    await this.repo.transaction(async (txRepo) => {
      const hasRawExecutor = typeof txRepo.client?.$executeRaw === 'function';
      const queryArgs = hasRawExecutor
        ? { where: { id: { in: orderedIds } } }
        : { where: { id: { in: orderedIds } }, select: { id: true } };

      const existingRecords: T[] =
        typeof txRepo.findMany === 'function'
          ? await txRepo.findMany(queryArgs)
          : await txRepo.model.findMany(queryArgs);

      const existingById = new Map<string, T>(
        (Array.isArray(existingRecords) ? existingRecords : []).map((record: T) => [
          record.id,
          record,
        ])
      );
      const missingIds = orderedIds.filter((id) => !existingById.has(id));

      if (missingIds.length > 0) {
        throw new Error(`Invalid ${entityLabel} ID(s): ${missingIds.join(', ')}`);
      }

      if (hasRawExecutor) {
        await txRepo.reorder(orderedIds, reorderColumn);
        const updatedRecords = orderedIds.map((id, index) => ({
          ...existingById.get(id)!,
          [reorderColumn]: index,
        }));

        await this.createBatchSnapshots(updatedRecords, author, txRepo.client);
        return;
      }

      let updatedRecords: T[];
      if (typeof txRepo.reorder === 'function') {
        updatedRecords = await txRepo.reorder(orderedIds, reorderColumn);
      } else if (typeof txRepo.model?.update === 'function') {
        updatedRecords = await Promise.all(
          orderedIds.map((id, index) =>
            txRepo.model.update({
              where: { id },
              data: { [reorderColumn]: index },
            })
          )
        );
      } else {
        updatedRecords = await Promise.all(
          orderedIds.map((id, index) =>
            txRepo.update(id, { [reorderColumn]: index })
          )
        );
      }

      await this.createBatchSnapshots(updatedRecords, author, txRepo.client);
    });
  }

  protected async createSnapshot(entityId: string, data: any, author: string, client?: any) {
    await createAuditSnapshot(this.entityType, entityId, data, author, client || this.repo.client);
  }

  protected async createBatchSnapshots(records: any[], author: string, client?: any) {
    await createBatchAuditSnapshots(this.entityType, records, author, client || this.repo.client);
  }
}
