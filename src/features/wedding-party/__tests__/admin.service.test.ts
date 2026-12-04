/** @jest-environment node */

import { WeddingPartyAdminService } from '../admin.service';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';

const mockTxWeddingPartyMemberCreate = jest.fn();
const mockTxWeddingPartyMemberUpdate = jest.fn();
const mockTxWeddingPartyMemberFindMany = jest.fn();
const mockTxMediaCreate = jest.fn();
const mockTxMediaUpdate = jest.fn();
const mockTxSnapshotVersionCreate = jest.fn();

jest.mock('@/lib/prisma', () => {
  const mockTx = {
    weddingPartyMember: {
      create: (...args: any[]) => mockTxWeddingPartyMemberCreate(...args),
      update: (...args: any[]) => mockTxWeddingPartyMemberUpdate(...args),
      findMany: (...args: any[]) => mockTxWeddingPartyMemberFindMany(...args),
    },
    media: {
      create: (...args: any[]) => mockTxMediaCreate(...args),
      update: (...args: any[]) => mockTxMediaUpdate(...args),
    },
    snapshotVersion: {
      create: (...args: any[]) => mockTxSnapshotVersionCreate(...args),
    },
  };

  return {
    prisma: {
      weddingPartyMember: {
        create: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
      },
      media: {
        create: jest.fn(),
        update: jest.fn(),
      },
      snapshotVersion: {
        create: jest.fn(),
      },
      $transaction: jest.fn((callback) => callback(mockTx)),
    },
  };
});

jest.mock('@/lib/audit', () => ({
  createAuditSnapshot: jest.fn(),
  createBatchAuditSnapshots: jest.fn(),
}));

describe('WeddingPartyAdminService - Atomic Transactions & Auditing', () => {
  let service: WeddingPartyAdminService;

  beforeEach(() => {
    service = new WeddingPartyAdminService();
    jest.clearAllMocks();
  });

  it('should successfully create a wedding party member with a photo and log audits', async () => {
    const input = {
      name: 'John Doe',
      role: 'Groomsman',
      bio: 'Best friend of the groom.',
      order: 1,
      photoUrl: 'http://example.com/photo.jpg',
      photoAlt: 'Some Alt',
      photoDecorative: false,
    };

    mockTxMediaCreate.mockResolvedValue({
      id: 'media-123',
      url: 'http://example.com/photo.jpg',
      altText: 'Some Alt',
      isDecorative: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    mockTxWeddingPartyMemberCreate.mockResolvedValue({
      id: 'member-123',
      name: 'John Doe',
      role: 'Groomsman',
      bio: 'Best friend of the groom.',
      order: 1,
      photoId: 'media-123',
    });

    const result = await service.create(input, 'Coordinator');

    expect(result).toEqual({
      id: 'member-123',
      name: 'John Doe',
      role: 'Groomsman',
      bio: 'Best friend of the groom.',
      order: 1,
      photoId: 'media-123',
    });

    // Verify handleMediaFields did its job: media creation and audit snapshot
    expect(mockTxMediaCreate).toHaveBeenCalledWith({
      data: {
        url: 'http://example.com/photo.jpg',
        altText: 'Some Alt',
        isDecorative: false,
      },
    });

    expect(createAuditSnapshot).toHaveBeenCalledWith(
      'Media',
      'media-123',
      expect.any(Object),
      'Coordinator',
      expect.any(Object)
    );

    // Verify wedding party member creation and audit snapshot
    expect(mockTxWeddingPartyMemberCreate).toHaveBeenCalledWith({
      data: {
        name: 'John Doe',
        role: 'Groomsman',
        bio: 'Best friend of the groom.',
        order: 1,
        photoId: 'media-123',
      },
    });

    expect(createAuditSnapshot).toHaveBeenCalledWith(
      'WeddingPartyMember',
      'member-123',
      expect.any(Object),
      'Coordinator',
      expect.any(Object)
    );
  });

  it('should roll back completely when wedding party member creation fails', async () => {
    const input = {
      name: 'John Doe',
      role: 'Groomsman',
      bio: 'Best friend of the groom.',
      order: 1,
      photoUrl: 'http://example.com/photo.jpg',
      photoAlt: 'Some Alt',
      photoDecorative: false,
    };

    mockTxMediaCreate.mockResolvedValue({
      id: 'media-123',
      url: 'http://example.com/photo.jpg',
      altText: 'Some Alt',
      isDecorative: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Simulate database constraint failure on member creation
    mockTxWeddingPartyMemberCreate.mockRejectedValue(new Error('DB Constraint Violation'));

    await expect(service.create(input, 'Coordinator')).rejects.toThrow('DB Constraint Violation');
  });

  it('should successfully update a wedding party member with an existing photo', async () => {
    const input = {
      name: 'John Doe Updated',
      role: 'Groomsman',
      bio: 'Best friend of the groom.',
      order: 1,
      photoId: 'media-123',
      photoUrl: 'http://example.com/photo-updated.jpg',
      photoAlt: 'Updated Alt',
      photoDecorative: false,
    };

    mockTxMediaUpdate.mockResolvedValue({
      id: 'media-123',
      url: 'http://example.com/photo-updated.jpg',
      altText: 'Updated Alt',
      isDecorative: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    mockTxWeddingPartyMemberUpdate.mockResolvedValue({
      id: 'member-123',
      name: 'John Doe Updated',
      role: 'Groomsman',
      bio: 'Best friend of the groom.',
      order: 1,
      photoId: 'media-123',
    });

    const result = await service.update('member-123', input, 'Coordinator');

    expect(result).toEqual({
      id: 'member-123',
      name: 'John Doe Updated',
      role: 'Groomsman',
      bio: 'Best friend of the groom.',
      order: 1,
      photoId: 'media-123',
    });

    expect(mockTxMediaUpdate).toHaveBeenCalledWith({
      where: { id: 'media-123' },
      data: {
        url: 'http://example.com/photo-updated.jpg',
        altText: 'Updated Alt',
        isDecorative: false,
      },
    });

    expect(createAuditSnapshot).toHaveBeenCalledWith(
      'Media',
      'media-123',
      expect.any(Object),
      'Coordinator',
      expect.any(Object)
    );
  });

  it('should throw and not proceed if input validation fails', async () => {
    const invalidInput = {
      name: '', // Invalid name or missing fields
      role: 'Groomsman',
    };

    await expect(service.create(invalidInput, 'Coordinator')).rejects.toThrow('Validation Error');
    expect(mockTxMediaCreate).not.toHaveBeenCalled();
    expect(mockTxWeddingPartyMemberCreate).not.toHaveBeenCalled();
  });

  it('should roll back completely when media creation fails', async () => {
    const input = {
      name: 'John Doe',
      role: 'Groomsman',
      bio: 'Best friend of the groom.',
      order: 1,
      photoUrl: 'http://example.com/photo.jpg',
      photoAlt: 'Some Alt',
      photoDecorative: false,
    };

    // Simulate database constraint failure on media creation
    mockTxMediaCreate.mockRejectedValue(new Error('Media Creation Failed'));

    await expect(service.create(input, 'Coordinator')).rejects.toThrow('Media Creation Failed');
    expect(mockTxWeddingPartyMemberCreate).not.toHaveBeenCalled();
  });

  describe('reorder', () => {
    it('should reorder wedding party members transactionally and create batch audit snapshots', async () => {
      const orderedIds = ['member-1', 'member-2', 'member-3'];
      mockTxWeddingPartyMemberFindMany.mockResolvedValue([
        { id: 'member-1' },
        { id: 'member-2' },
        { id: 'member-3' },
      ]);
      mockTxWeddingPartyMemberUpdate.mockImplementation((args: any) => {
        return Promise.resolve({ id: args.where.id, order: args.data.order });
      });

      await service.reorder(orderedIds, 'Planner');

      expect(mockTxWeddingPartyMemberFindMany).toHaveBeenCalledWith({
        where: { id: { in: orderedIds } },
        select: { id: true },
      });
      expect(mockTxWeddingPartyMemberUpdate).toHaveBeenCalledTimes(3);
      expect(mockTxWeddingPartyMemberUpdate).toHaveBeenNthCalledWith(1, {
        where: { id: 'member-1' },
        data: { order: 0 },
      });
      expect(mockTxWeddingPartyMemberUpdate).toHaveBeenNthCalledWith(2, {
        where: { id: 'member-2' },
        data: { order: 1 },
      });
      expect(mockTxWeddingPartyMemberUpdate).toHaveBeenNthCalledWith(3, {
        where: { id: 'member-3' },
        data: { order: 2 },
      });
      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'WeddingPartyMember',
        [
          { id: 'member-1', order: 0 },
          { id: 'member-2', order: 1 },
          { id: 'member-3', order: 2 },
        ],
        'Planner',
        expect.any(Object)
      );
    });

    it('should throw validation error when an invalid member ID is supplied', async () => {
      const orderedIds = ['member-1', 'invalid-id'];
      mockTxWeddingPartyMemberFindMany.mockResolvedValue([{ id: 'member-1' }]);

      await expect(service.reorder(orderedIds, 'Planner')).rejects.toThrow(
        'Invalid member ID(s): invalid-id'
      );
      expect(mockTxWeddingPartyMemberUpdate).not.toHaveBeenCalled();
    });

    it('should throw validation error when empty array is supplied', async () => {
      await expect(service.reorder([], 'Planner')).rejects.toThrow(
        'Ordered IDs array cannot be empty'
      );
    });

    it('should throw validation error when duplicate member IDs are supplied', async () => {
      await expect(service.reorder(['member-1', 'member-1'], 'Planner')).rejects.toThrow(
        'Duplicate member IDs are not allowed'
      );
      expect(mockTxWeddingPartyMemberFindMany).not.toHaveBeenCalled();
      expect(mockTxWeddingPartyMemberUpdate).not.toHaveBeenCalled();
    });

    it('uses one parameterized $executeRaw UPDATE FROM VALUES query and captures full snapshots when $executeRaw exists', async () => {
      const mockExecuteRaw = jest.fn().mockResolvedValue(2);
      const mockFindMany = jest.fn().mockResolvedValue([
        {
          id: 'member-1',
          name: 'Alice',
          role: 'Maid of Honor',
          bio: 'Sister of the bride',
          photoId: 'media-1',
          link: null,
          order: 1,
          side: 'BRIDE',
          isSample: false,
        },
        {
          id: 'member-2',
          name: 'Bob',
          role: 'Best Man',
          bio: 'Brother of the groom',
          photoId: 'media-2',
          link: 'https://example.com',
          order: 0,
          side: 'GROOM',
          isSample: false,
        },
      ]);
      const mockUpdate = jest.fn();
      const rawTx: any = {
        weddingPartyMember: {
          findMany: mockFindMany,
          update: mockUpdate,
        },
        $executeRaw: mockExecuteRaw,
      };
      const rawClient = {
        $transaction: jest.fn((cb: any) => cb(rawTx)),
      };
      const rawService = new WeddingPartyAdminService(rawClient);

      await rawService.reorder(['member-2', 'member-1'], 'Planner');

      expect(mockFindMany).toHaveBeenCalledWith({
        where: { id: { in: ['member-2', 'member-1'] } },
      });
      expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
      expect(mockUpdate).not.toHaveBeenCalled();

      const sqlArg = mockExecuteRaw.mock.calls[0][0];
      const normalizedSql = sqlArg.strings.join('?').replace(/\s+/g, ' ').trim();
      expect(normalizedSql).toContain('UPDATE "public"."WeddingPartyMember" AS t');
      expect(normalizedSql).toContain('SET "order" = v."order", "updatedAt" = NOW()');
      expect(sqlArg.values).toEqual(['member-2', 0, 'member-1', 1]);

      expect(createBatchAuditSnapshots).toHaveBeenCalledWith(
        'WeddingPartyMember',
        [
          {
            id: 'member-2',
            name: 'Bob',
            role: 'Best Man',
            bio: 'Brother of the groom',
            photoId: 'media-2',
            link: 'https://example.com',
            order: 0,
            side: 'GROOM',
            isSample: false,
          },
          {
            id: 'member-1',
            name: 'Alice',
            role: 'Maid of Honor',
            bio: 'Sister of the bride',
            photoId: 'media-1',
            link: null,
            order: 1,
            side: 'BRIDE',
            isSample: false,
          },
        ],
        'Planner',
        rawTx
      );
    });
  });

  describe('findMany orderBy compatibility', () => {
    it('passes an array orderBy when caller provides createdAt ordering so Prisma 7 accepts multi-column sorts', async () => {
      const { prisma } = jest.requireMock('@/lib/prisma');
      (prisma.weddingPartyMember.findMany as jest.Mock).mockResolvedValue([]);

      await service.findMany({ take: 50, skip: 0, orderBy: { createdAt: 'desc' } });

      expect(prisma.weddingPartyMember.findMany).toHaveBeenCalledWith({
        take: 50,
        skip: 0,
        include: { photo: true },
        orderBy: [{ createdAt: 'desc' }, { order: 'asc' }],
      });
    });
  });
});
