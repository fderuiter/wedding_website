/** @jest-environment node */

import { BaseService } from '../service';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';
import { z } from 'zod';

jest.mock('@/lib/audit', () => ({
  createAuditSnapshot: jest.fn(),
  createBatchAuditSnapshots: jest.fn(),
}));

class TestEntityService extends BaseService<{ id: string; name: string }> {
  protected defaultQueryArgs = {
    include: { relation: true },
    orderBy: { createdAt: 'desc' },
  };

  public validateMock = jest.fn();
  public preSaveMock = jest.fn();

  protected async validate(data: any, client?: any): Promise<void> {
    await this.validateMock(data, client);
  }

  protected async preSave(data: any, client?: any, author?: string): Promise<any> {
    return this.preSaveMock(data, client, author);
  }
}

describe('BaseService Enhancements', () => {
  let mockRepo: any;
  let service: TestEntityService;

  beforeEach(() => {
    mockRepo = {
      findMany: jest.fn(),
      count: jest.fn(async () => 42),
      reorder: jest.fn(),
      transaction: jest.fn(async (cb) => {
        const txRepo = {
          client: 'mock-tx-client',
          create: jest.fn(async (data) => ({ id: 'new-id', ...data })),
          update: jest.fn(async (id, data) => ({ id, ...data })),
          findMany: jest.fn(async (args) => {
            const ids = args?.where?.id?.in || [];
            return ids.map((id: string) => ({ id, name: `Record ${id}` }));
          }),
          updateManyAndReturn: jest.fn(async ({ where, data }) => {
            const ids = where?.id?.in || [];
            return ids.map((id: string) => ({ id, ...data }));
          }),
          deleteMany: jest.fn(async () => ({ count: 2 })),
        };
        return cb(txRepo);
      }),
    };

    service = new TestEntityService(mockRepo as any, 'TestEntity');
    jest.clearAllMocks();
  });

  describe('findMany merging logic', () => {
    it('should use defaultQueryArgs if no args are passed', async () => {
      mockRepo.findMany.mockResolvedValue([]);
      await service.findMany();
      expect(mockRepo.findMany).toHaveBeenCalledWith({
        include: { relation: true },
        orderBy: { createdAt: 'desc' },
      });
    });

    it('should correctly merge user-supplied include and orderBy parameters', async () => {
      mockRepo.findMany.mockResolvedValue([]);
      await service.findMany({
        include: { anotherRelation: true },
        orderBy: { updatedAt: 'asc' },
      });
      expect(mockRepo.findMany).toHaveBeenCalledWith({
        include: { relation: true, anotherRelation: true },
        orderBy: { createdAt: 'desc', updatedAt: 'asc' },
      });
    });

    it('should override default options with user-supplied ones if keys collide', async () => {
      mockRepo.findMany.mockResolvedValue([]);
      await service.findMany({
        orderBy: { createdAt: 'asc' },
      });
      expect(mockRepo.findMany).toHaveBeenCalledWith({
        include: { relation: true },
        orderBy: { createdAt: 'asc' },
      });
    });
  });

  describe('validate and preSave hooks inside transactions', () => {
    it('should call validate and preSave with the transaction client and save successfully', async () => {
      service.preSaveMock.mockImplementation(async (data) => ({ ...data, processed: true }));

      const data = { name: 'Test Object' };
      const result = await service.create(data, 'TestAuthor');

      expect(service.validateMock).toHaveBeenCalledWith(data, 'mock-tx-client');
      expect(service.preSaveMock).toHaveBeenCalledWith(data, 'mock-tx-client', 'TestAuthor');
      expect(result).toEqual({ id: 'new-id', name: 'Test Object', processed: true });
      expect(createAuditSnapshot).toHaveBeenCalledWith(
        'TestEntity',
        'new-id',
        { id: 'new-id', name: 'Test Object', processed: true },
        'TestAuthor',
        'mock-tx-client'
      );
    });

    it('should prevent mutation and roll back if validate throws an error', async () => {
      service.validateMock.mockRejectedValue(new Error('Validation Failed'));

      await expect(service.create({ name: 'Invalid' })).rejects.toThrow('Validation Failed');
      expect(service.preSaveMock).not.toHaveBeenCalled();
      expect(createAuditSnapshot).not.toHaveBeenCalled();
    });

    it('should prevent mutation and roll back if preSave throws an error', async () => {
      service.preSaveMock.mockRejectedValue(new Error('PreSave Error'));

      await expect(service.create({ name: 'Valid' })).rejects.toThrow('PreSave Error');
      expect(createAuditSnapshot).not.toHaveBeenCalled();
    });
  });

  describe('reorder', () => {
    it('should validate existence inside a transaction, update order, and create batch audit snapshots', async () => {
      const orderedIds = ['id-3', 'id-1', 'id-2'];
      await service.reorder(orderedIds, 'TestCoordinator');

      expect(mockRepo.transaction).toHaveBeenCalledTimes(1);
      expect(mockRepo.reorder).not.toHaveBeenCalled();
      expect(createBatchAuditSnapshots).toHaveBeenCalledTimes(1);
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'TestEntity',
        [
          { id: 'id-3', order: 0 },
          { id: 'id-1', order: 1 },
          { id: 'id-2', order: 2 },
        ],
        'TestCoordinator',
        'mock-tx-client'
      );
    });

    it('should support custom reorderColumn, reorderEntityLabel, and $executeRaw bulk updates with full snapshots', async () => {
      class DisplayOrderService extends BaseService<{
        id: string;
        name: string;
        displayOrder: number;
      }> {
        protected override reorderColumn = 'displayOrder' as const;
        protected override reorderEntityLabel = 'custom item';
      }

      const txReorderMock = jest.fn().mockResolvedValue([
        { id: 'id-2', displayOrder: 0 },
        { id: 'id-1', displayOrder: 1 },
      ]);
      const rawTxClient = { $executeRaw: jest.fn() };
      mockRepo.transaction.mockImplementationOnce(async (cb: any) =>
        cb({
          client: rawTxClient,
          findMany: jest.fn().mockResolvedValue([
            { id: 'id-1', name: 'First', displayOrder: 0 },
            { id: 'id-2', name: 'Second', displayOrder: 1 },
          ]),
          reorder: txReorderMock,
        })
      );

      const displayOrderService = new DisplayOrderService(mockRepo, 'CustomItem');
      await displayOrderService.reorder(['id-2', 'id-1']);

      expect(txReorderMock).toHaveBeenCalledWith(['id-2', 'id-1'], 'displayOrder');
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'CustomItem',
        [
          { id: 'id-2', name: 'Second', displayOrder: 0 },
          { id: 'id-1', name: 'First', displayOrder: 1 },
        ],
        'Admin',
        rawTxClient
      );

      await expect(displayOrderService.reorder(['id-1', 'id-1'])).rejects.toThrow(
        'Duplicate custom item IDs are not allowed'
      );
    });

    it('should throw validation error when an invalid ID is supplied and skip updates', async () => {
      const txUpdateMock = jest.fn();
      mockRepo.transaction.mockImplementationOnce(async (cb: any) =>
        cb({
          client: 'mock-tx-client',
          findMany: jest.fn().mockResolvedValue([{ id: 'id-1' }, { id: 'id-3' }]),
          update: txUpdateMock,
        })
      );

      const orderedIds = ['id-1', 'invalid-id', 'id-3'];
      await expect(service.reorder(orderedIds)).rejects.toThrow(
        'Invalid TestEntity ID(s): invalid-id'
      );
      expect(txUpdateMock).not.toHaveBeenCalled();
      expect(createBatchAuditSnapshots).not.toHaveBeenCalled();
    });

    it('should throw validation error for empty orderedIds list without opening a transaction', async () => {
      await expect(service.reorder([])).rejects.toThrow('Ordered IDs array cannot be empty');

      expect(mockRepo.reorder).not.toHaveBeenCalled();
      expect(mockRepo.transaction).not.toHaveBeenCalled();
    });

    it('should throw validation error for duplicate IDs without opening a transaction', async () => {
      await expect(service.reorder(['id-1', 'id-2', 'id-1'])).rejects.toThrow(
        'Duplicate TestEntity IDs are not allowed'
      );

      expect(mockRepo.transaction).not.toHaveBeenCalled();
      expect(createBatchAuditSnapshots).not.toHaveBeenCalled();
    });

    it('should reject reorder when reorderColumn is configured as null', async () => {
      class UnorderedEntityService extends BaseService<{ id: string }> {
        protected override reorderColumn = null;
      }
      const unorderedService = new UnorderedEntityService(mockRepo, 'UnorderedEntity');

      await expect(unorderedService.reorder(['id-1', 'id-2'])).rejects.toThrow(
        'Reordering is not supported for UnorderedEntity'
      );
      expect(mockRepo.transaction).not.toHaveBeenCalled();
    });
  });

  describe('updateBatch', () => {
    it('should throw validation error if ids array is empty', async () => {
      await expect(service.updateBatch([], { name: 'Batch' })).rejects.toThrow(
        'Validation Error: At least one ID is required.'
      );
    });

    it('should throw validation error if ids array exceeds 100 items', async () => {
      const ids = Array.from({ length: 101 }, (_, i) => `id-${i}`);
      await expect(service.updateBatch(ids, { name: 'Batch' })).rejects.toThrow(
        'Validation Error: Maximum of 100 items allowed per batch request.'
      );
    });

    it('should update items using set-based query and create bulk audit snapshot', async () => {
      service.preSaveMock.mockImplementation(async (data) => ({ ...data, saved: true }));

      const ids = ['id-1', 'id-2'];
      const data = { name: 'Batch Updated' };

      const results = await service.updateBatch(ids, data, 'TestAuthor');

      expect(mockRepo.transaction).toHaveBeenCalledTimes(1);
      expect(service.validateMock).toHaveBeenCalledTimes(1);
      expect(service.validateMock).toHaveBeenCalledWith(data, 'mock-tx-client');
      expect(service.preSaveMock).toHaveBeenCalledTimes(1);
      expect(service.preSaveMock).toHaveBeenCalledWith(data, 'mock-tx-client', 'TestAuthor');

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ id: 'id-1', name: 'Batch Updated', saved: true });
      expect(results[1]).toEqual({ id: 'id-2', name: 'Batch Updated', saved: true });

      expect(createAuditSnapshot).not.toHaveBeenCalled();
      expect(createBatchAuditSnapshots).toHaveBeenCalledTimes(1);
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'TestEntity',
        results,
        'TestAuthor',
        'mock-tx-client'
      );
    });

    it('should roll back completely if batch update encounters a database failure', async () => {
      mockRepo.transaction.mockImplementationOnce(async (cb: any) => {
        const txRepo = {
          client: 'mock-tx-client',
          updateManyAndReturn: jest.fn().mockImplementation(async () => {
            throw new Error('Database constraint violation: duplicate unique index');
          }),
        };
        return cb(txRepo);
      });

      const ids = ['id-1', 'fail-id', 'id-3'];
      await expect(service.updateBatch(ids, { name: 'Will Fail' })).rejects.toThrow(
        'Database constraint violation: duplicate unique index'
      );
      expect(createBatchAuditSnapshots).not.toHaveBeenCalled();
    });
  });

  describe('deleteBatch', () => {
    it('should throw validation error if ids array is empty', async () => {
      await expect(service.deleteBatch([])).rejects.toThrow(
        'Validation Error: At least one ID is required.'
      );
    });

    it('should throw validation error if ids array exceeds 100 items', async () => {
      const ids = Array.from({ length: 101 }, (_, i) => `id-${i}`);
      await expect(service.deleteBatch(ids)).rejects.toThrow(
        'Validation Error: Maximum of 100 items allowed per batch request.'
      );
    });

    it('should capture target records, delete them in bulk, and create bulk audit snapshots', async () => {
      const ids = ['id-1', 'id-2'];
      const results = await service.deleteBatch(ids, 'Admin');

      expect(mockRepo.transaction).toHaveBeenCalledTimes(1);
      expect(results).toEqual([
        { id: 'id-1', name: 'Record id-1' },
        { id: 'id-2', name: 'Record id-2' },
      ]);

      expect(createAuditSnapshot).not.toHaveBeenCalled();
      expect(createBatchAuditSnapshots).toHaveBeenCalledTimes(1);
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'TestEntity',
        [
          { deleted: true, id: 'id-1', name: 'Record id-1' },
          { deleted: true, id: 'id-2', name: 'Record id-2' },
        ],
        'Admin',
        'mock-tx-client'
      );
    });

    it('should return empty array and skip bulk delete and audit snapshot if no target records exist', async () => {
      mockRepo.transaction.mockImplementationOnce(async (cb: any) => {
        const deleteManyMock = jest.fn();
        const txRepo = {
          client: 'mock-tx-client',
          findMany: jest.fn().mockResolvedValue([]),
          deleteMany: deleteManyMock,
        };
        const res = await cb(txRepo);
        expect(deleteManyMock).not.toHaveBeenCalled();
        return res;
      });

      const ids = ['non-existent-1', 'non-existent-2'];
      const results = await service.deleteBatch(ids, 'Admin');

      expect(results).toEqual([]);
      expect(createBatchAuditSnapshots).not.toHaveBeenCalled();
    });

    it('should roll back completely if bulk deletion encounters a database failure', async () => {
      mockRepo.transaction.mockImplementationOnce(async (cb: any) => {
        const txRepo = {
          client: 'mock-tx-client',
          findMany: jest.fn().mockResolvedValue([{ id: 'id-1' }]),
          deleteMany: jest.fn().mockRejectedValue(new Error('Foreign key constraint violation')),
        };
        return cb(txRepo);
      });

      const ids = ['id-1'];
      await expect(service.deleteBatch(ids, 'Admin')).rejects.toThrow(
        'Foreign key constraint violation'
      );
      expect(createBatchAuditSnapshots).not.toHaveBeenCalled();
    });
  });

  describe('schema validation in BaseService', () => {
    const TestSchema = z.object({
      name: z.string().min(1, 'Name is required'),
      age: z.number().int().positive('Age must be a positive integer'),
    });

    it('should validate and create successfully when input data satisfies schema', async () => {
      const serviceWithSchema = new BaseService<any>(mockRepo, 'TestEntity', TestSchema);
      const validData = { name: 'Alice', age: 30 };

      const result = await serviceWithSchema.create(validData);

      expect(result).toEqual({ id: 'new-id', name: 'Alice', age: 30 });
      expect(createAuditSnapshot).toHaveBeenCalledWith(
        'TestEntity',
        'new-id',
        { id: 'new-id', name: 'Alice', age: 30 },
        'Admin',
        'mock-tx-client'
      );
    });

    it('should validate and update successfully when input data satisfies schema', async () => {
      const serviceWithSchema = new BaseService<any>(mockRepo, 'TestEntity', TestSchema);
      const validData = { name: 'Alice', age: 31 };

      const result = await serviceWithSchema.update('entity-1', validData);

      expect(result).toEqual({ id: 'entity-1', name: 'Alice', age: 31 });
    });

    it('should reject create and throw formatted error with "Validation Error: " prefix on schema failure', async () => {
      const serviceWithSchema = new BaseService<any>(mockRepo, 'TestEntity', TestSchema);
      const invalidData = { name: '', age: -5 };

      await expect(serviceWithSchema.create(invalidData)).rejects.toThrow(
        /^Validation Error: name: Name is required, age: Age must be a positive integer/
      );
      expect(createAuditSnapshot).not.toHaveBeenCalled();
    });

    it('should reject update and throw formatted error with "Validation Error: " prefix on schema failure', async () => {
      const serviceWithSchema = new BaseService<any>(mockRepo, 'TestEntity', TestSchema);
      const invalidData = { name: 'Bob', age: 'invalid' };

      await expect(serviceWithSchema.update('entity-1', invalidData)).rejects.toThrow(
        /^Validation Error: age:/
      );
      expect(createAuditSnapshot).not.toHaveBeenCalled();
    });

    it('should operate as no-op when no schema is provided (backwards compatibility)', async () => {
      const serviceWithoutSchema = new BaseService<any>(mockRepo, 'TestEntity');
      const arbitraryData = { unvalidatedField: 'anything', nested: { foo: 123 } };

      const result = await serviceWithoutSchema.create(arbitraryData);

      expect(result).toEqual({ id: 'new-id', ...arbitraryData });
    });

    it('should allow subclasses to extend validate by calling super.validate(data, client)', async () => {
      class ExtendedService extends BaseService<any> {
        constructor() {
          super(mockRepo, 'ExtendedEntity', TestSchema);
        }

        protected async validate(data: any, client?: any): Promise<void> {
          await super.validate(data, client);
          if (data.name === 'Forbidden') {
            throw new Error('Custom Error: Forbidden name');
          }
        }
      }

      const extendedService = new ExtendedService();

      // Fails schema first
      await expect(extendedService.create({ name: '', age: 25 })).rejects.toThrow(
        /^Validation Error: name: Name is required/
      );

      // Passes schema, but fails custom logic
      await expect(extendedService.create({ name: 'Forbidden', age: 25 })).rejects.toThrow(
        'Custom Error: Forbidden name'
      );

      // Passes both
      const valid = await extendedService.create({ name: 'Allowed', age: 25 });
      expect(valid).toEqual({ id: 'new-id', name: 'Allowed', age: 25 });
    });
  });

  describe('Dual create/update schemas and mass assignment stripping', () => {
    const CreateSchema = z.object({
      name: z.string().min(1, 'Name is required'),
      isVisible: z.boolean().default(true),
    });

    const UpdateSchema = z.object({
      name: z.string().min(1, 'Name is required').optional(),
      isVisible: z.boolean().optional(),
    });

    it('uses createSchema on create and forwards only stripped parsed output to preSave and repo.create', async () => {
      const txCreate = jest.fn(async (data) => ({ id: 'created-1', ...data }));
      mockRepo.transaction.mockImplementationOnce(async (cb: any) =>
        cb({
          client: 'mock-tx-client',
          create: txCreate,
        })
      );

      const preSaveSpy = jest.fn(async (data) => data);
      class DualSchemaService extends BaseService<any> {
        constructor() {
          super(mockRepo, 'DualEntity', {
            createSchema: CreateSchema,
            updateSchema: UpdateSchema,
          });
        }
        protected override async preSave(data: any) {
          return preSaveSpy(data);
        }
      }

      const dualService = new DualSchemaService();
      await dualService.create({
        id: 'forged-id',
        isSample: true,
        createdAt: new Date('2020-01-01T00:00:00Z'),
        unknownNested: { create: { evil: true } },
        name: 'Legit Item',
      });

      expect(preSaveSpy).toHaveBeenCalledWith({ name: 'Legit Item', isVisible: true });
      expect(txCreate).toHaveBeenCalledWith({ name: 'Legit Item', isVisible: true });
      expect(txCreate.mock.calls[0][0]).not.toHaveProperty('id');
      expect(txCreate.mock.calls[0][0]).not.toHaveProperty('isSample');
      expect(txCreate.mock.calls[0][0]).not.toHaveProperty('createdAt');
      expect(txCreate.mock.calls[0][0]).not.toHaveProperty('unknownNested');
    });

    it('uses updateSchema on update without injecting defaults and strips unknown keys', async () => {
      const txUpdate = jest.fn(async (id, data) => ({ id, ...data }));
      mockRepo.transaction.mockImplementationOnce(async (cb: any) =>
        cb({
          client: 'mock-tx-client',
          update: txUpdate,
        })
      );

      const preSaveSpy = jest.fn(async (data) => data);
      class DualSchemaService extends BaseService<any> {
        constructor() {
          super(mockRepo, 'DualEntity', {
            createSchema: CreateSchema,
            updateSchema: UpdateSchema,
          });
        }
        protected override async preSave(data: any) {
          return preSaveSpy(data);
        }
      }

      const dualService = new DualSchemaService();
      await dualService.update('entity-1', {
        id: 'forged-id',
        isSample: true,
        name: 'Updated Name',
        extraField: 'should-be-stripped',
      });

      expect(preSaveSpy).toHaveBeenCalledWith({ name: 'Updated Name' });
      expect(txUpdate).toHaveBeenCalledWith('entity-1', { name: 'Updated Name' });
      expect(txUpdate.mock.calls[0][1]).not.toHaveProperty('isVisible');
      expect(txUpdate.mock.calls[0][1]).not.toHaveProperty('isSample');
      expect(txUpdate.mock.calls[0][1]).not.toHaveProperty('extraField');
    });

    it('uses updateSchema on updateBatch, strips unknown keys, and rejects empty-after-strip payloads', async () => {
      const txUpdateMany = jest.fn(async ({ where, data }) =>
        where.id.in.map((id: string) => ({ id, ...data }))
      );
      mockRepo.transaction.mockImplementation(async (cb: any) =>
        cb({
          client: 'mock-tx-client',
          updateManyAndReturn: txUpdateMany,
        })
      );

      const dualService = new BaseService<any>(mockRepo, 'DualEntity', {
        createSchema: CreateSchema,
        updateSchema: UpdateSchema,
      });

      // Valid partial field alongside poisoned keys
      await dualService.updateBatch(['id-1', 'id-2'], {
        isVisible: false,
        isSample: true,
        injectedRelation: { deleteMany: {} },
      });

      expect(txUpdateMany).toHaveBeenCalledWith({
        where: { id: { in: ['id-1', 'id-2'] } },
        data: { isVisible: false },
      });

      // Only poisoned/unknown keys -> stripped to {} -> rejected before DB write
      txUpdateMany.mockClear();
      await expect(
        dualService.updateBatch(['id-1'], {
          id: 'forged',
          isSample: true,
          injectedRelation: { deleteMany: {} },
        })
      ).rejects.toThrow('Validation Error: At least one valid field is required for batch update.');
      expect(txUpdateMany).not.toHaveBeenCalled();
    });
  });

  describe('count logic', () => {
    it('delegates to repo.count without defaultQueryArgs', async () => {
      const basicService = new BaseService(mockRepo, 'TestEntity');
      const count = await basicService.count({ where: { isSample: false } });
      expect(count).toBe(42);
      expect(mockRepo.count).toHaveBeenCalledWith({ where: { isSample: false } });
    });

    it('merges defaultQueryArgs where clause with query args where clause', async () => {
      class ServiceWithWhere extends BaseService<any> {
        protected defaultQueryArgs = {
          where: { isDeleted: false },
        };
      }
      const customService = new ServiceWithWhere(mockRepo, 'CustomEntity');
      const count = await customService.count({ where: { status: 'active' } });
      expect(count).toBe(42);
      expect(mockRepo.count).toHaveBeenCalledWith({
        where: {
          isDeleted: false,
          status: 'active',
        },
      });
    });
  });
});
