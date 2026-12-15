import { ContentRepository } from '../repository';
import { PhotoNodeSchema } from '../schemas';

describe('ContentRepository.getPendingPhotos', () => {
  let mockPrisma: any;
  let repo: ContentRepository;

  beforeEach(() => {
    mockPrisma = {
      contentNode: {
        count: jest.fn(),
        findMany: jest.fn(),
      },
    };
    repo = new ContentRepository(mockPrisma);
  });

  it('queries database with JSON path filter, tags criteria, limit, page, and ordering', async () => {
    const mockDbNodes = [
      {
        id: 'node-1',
        type: 'Photo',
        tags: ['guest-upload'],
        data: { url: '/p1.png', status: 'PENDING', isVisible: false },
        createdAt: new Date('2026-01-02'),
        updatedAt: new Date('2026-01-02'),
      },
    ];

    mockPrisma.contentNode.count.mockResolvedValueOnce(15);
    mockPrisma.contentNode.findMany.mockResolvedValueOnce(mockDbNodes);

    const result = await repo.getPendingPhotos({ page: 2, limit: 5 });

    expect(mockPrisma.contentNode.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        type: 'Photo',
        OR: expect.arrayContaining([
          expect.objectContaining({
            data: { path: ['status'], equals: 'PENDING' },
          }),
          expect.objectContaining({
            tags: { has: 'guest-upload' },
            data: { path: ['isVisible'], equals: false },
          }),
        ]),
      }),
    });

    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        type: 'Photo',
      }),
      orderBy: { createdAt: 'desc' },
      skip: 5,
      take: 5,
    });

    expect(result.photos).toHaveLength(1);
    expect(result.photos[0].id).toBe('node-1');
    expect(result.total).toBe(15);
    expect(result.page).toBe(2);
    expect(result.limit).toBe(5);
    expect(result.totalPages).toBe(3);
  });

  it('uses default page 1 and limit 50 when options are empty or invalid', async () => {
    mockPrisma.contentNode.count.mockResolvedValueOnce(0);
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([]);

    const result = await repo.getPendingPhotos({ page: -1, limit: 'invalid' as any });

    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith({
      where: expect.any(Object),
      orderBy: { createdAt: 'desc' },
      skip: 0,
      take: 50,
    });

    expect(result.page).toBe(1);
    expect(result.limit).toBe(50);
    expect(result.total).toBe(0);
    expect(result.totalPages).toBe(0);
    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledTimes(1);
  });

  it('clamps out-of-range page numbers to totalPages and re-queries only when total > 0 and page > totalPages', async () => {
    const page2Nodes = Array.from({ length: 5 }, (_, idx) => ({
      id: `node-p2-${idx + 1}`,
      type: 'Photo',
      tags: ['guest-upload'],
      data: { url: `/p2-${idx + 1}.png`, status: 'PENDING', isVisible: false },
      createdAt: new Date(`2026-01-0${idx + 1}`),
      updatedAt: new Date(`2026-01-0${idx + 1}`),
    }));

    mockPrisma.contentNode.count.mockResolvedValueOnce(25);
    mockPrisma.contentNode.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(page2Nodes);

    const result = await repo.getPendingPhotos({ page: 5, limit: 20 });

    expect(mockPrisma.contentNode.count).toHaveBeenCalledTimes(1);
    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledTimes(2);
    expect(mockPrisma.contentNode.findMany).toHaveBeenNthCalledWith(1, {
      where: expect.any(Object),
      orderBy: { createdAt: 'desc' },
      skip: 80,
      take: 20,
    });
    expect(mockPrisma.contentNode.findMany).toHaveBeenNthCalledWith(2, {
      where: expect.any(Object),
      orderBy: { createdAt: 'desc' },
      skip: 20,
      take: 20,
    });

    expect(result.page).toBe(2);
    expect(result.totalPages).toBe(2);
    expect(result.total).toBe(25);
    expect(result.limit).toBe(20);
    expect(result.photos).toHaveLength(5);
    expect(result.photos[0].id).toBe('node-p2-1');
  });

  it('does not issue an extra findMany query for in-range pages or empty queues with page > 1', async () => {
    mockPrisma.contentNode.count.mockResolvedValueOnce(25);
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([
      {
        id: 'node-in-range',
        type: 'Photo',
        tags: ['guest-upload'],
        data: { url: '/p.png', status: 'PENDING', isVisible: false },
        createdAt: new Date('2026-01-02'),
        updatedAt: new Date('2026-01-02'),
      },
    ]);

    const inRange = await repo.getPendingPhotos({ page: 2, limit: 20 });
    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledTimes(1);
    expect(inRange.page).toBe(2);
    expect(inRange.totalPages).toBe(2);

    mockPrisma.contentNode.count.mockResolvedValueOnce(0);
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([]);

    const empty = await repo.getPendingPhotos({ page: 5, limit: 20 });
    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledTimes(2);
    expect(empty.page).toBe(1);
    expect(empty.totalPages).toBe(0);
    expect(empty.photos).toEqual([]);
  });
});

describe('ContentRepository.getNodesByType', () => {
  let mockPrisma: any;
  let repo: ContentRepository;

  beforeEach(() => {
    mockPrisma = {
      contentNode: {
        findMany: jest.fn(),
      },
    };
    repo = new ContentRepository(mockPrisma);
  });

  it('queries nodes by type with default desc ordering when no options provided', async () => {
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([]);

    await repo.getNodesByType('Photo');

    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith({
      where: { type: 'Photo' },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('filters updatedAt with gt cursor when since is provided as a Date or ISO string', async () => {
    const sinceDate = new Date('2026-06-20T18:00:00.000Z');
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([]);

    await repo.getNodesByType('Photo', { since: sinceDate });

    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith({
      where: {
        type: 'Photo',
        updatedAt: { gt: sinceDate },
      },
      orderBy: { createdAt: 'desc' },
    });

    mockPrisma.contentNode.findMany.mockResolvedValueOnce([]);
    await repo.getNodesByType('Photo', { since: '2026-06-20T18:00:00.000Z' });

    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith({
      where: {
        type: 'Photo',
        updatedAt: { gt: sinceDate },
      },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('applies bounded limit when limit option is provided', async () => {
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([]);

    await repo.getNodesByType('Photo', { limit: 20 });

    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith({
      where: { type: 'Photo' },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });

    mockPrisma.contentNode.findMany.mockResolvedValueOnce([]);
    await repo.getNodesByType('Photo', { limit: 150 });

    // Capped at 100
    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith({
      where: { type: 'Photo' },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  });

  it('loads pre-existing Photo rows with legacy invalid URLs on getNodeById and getPendingPhotos so moderation can reject them', async () => {
    const legacyRow = {
      id: 'legacy-photo-1',
      type: 'Photo',
      tags: ['gallery'],
      data: { url: '/../canary-outside-public.txt', status: 'PENDING', isVisible: false },
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    };

    const repoWithFindUnique = new ContentRepository({
      contentNode: {
        count: jest.fn().mockResolvedValueOnce(1),
        findMany: jest.fn().mockResolvedValueOnce([legacyRow]),
        findUnique: jest.fn().mockResolvedValueOnce(legacyRow),
      },
    });

    const node = await repoWithFindUnique.getNodeById('legacy-photo-1');
    expect(node).toEqual(expect.objectContaining({
      id: 'legacy-photo-1',
      type: 'Photo',
      data: expect.objectContaining({ url: '/../canary-outside-public.txt' }),
    }));

    const pending = await repoWithFindUnique.getPendingPhotos();
    expect(pending.photos).toHaveLength(1);
    expect(pending.photos[0].id).toBe('legacy-photo-1');
  });

  it('skips Prisma queries and returns mock Photo nodes during STATIC_EXPORT builds', async () => {
    const prevStaticExport = process.env.STATIC_EXPORT;
    process.env.STATIC_EXPORT = 'true';

    const strictRepo = new ContentRepository({
      contentNode: {
        count: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
      },
      media: {
        findMany: jest.fn(),
      },
      appConfig: {
        findUnique: jest.fn(),
      },
    });

    try {
      const photos = await strictRepo.getNodesByType('Photo');
      expect(photos.length).toBeGreaterThan(0);
      expect(photos[0].type).toBe('Photo');
      expect(strictRepo.client.contentNode.findMany).not.toHaveBeenCalled();

      const publicPhotos = await strictRepo.getPublicPhotos({
        since: '2025-01-01T00:00:00.000Z',
        limit: 5,
      });
      expect(publicPhotos.length).toBeGreaterThan(0);
      expect(publicPhotos[0].type).toBe('Photo');
      expect(strictRepo.client.contentNode.findMany).not.toHaveBeenCalled();
      expect(strictRepo.client.media.findMany).not.toHaveBeenCalled();

      const otherNodes = await strictRepo.getNodesByType('CustomSection');
      expect(otherNodes).toEqual([]);
      expect(strictRepo.client.contentNode.findMany).not.toHaveBeenCalled();

      const boundIds = await strictRepo.getEntityBoundMediaIds(['media-1']);
      expect(boundIds.size).toBe(0);
      expect(strictRepo.client.media.findMany).not.toHaveBeenCalled();

      const pending = await strictRepo.getPendingPhotos();
      expect(pending.photos.length).toBeGreaterThan(0);
      expect(pending.photos.every((p) => p.type === 'Photo')).toBe(true);
      expect(strictRepo.client.contentNode.count).not.toHaveBeenCalled();

      const features = await strictRepo.getFeatures();
      expect(features.length).toBeGreaterThan(0);
      expect(strictRepo.client.appConfig.findUnique).not.toHaveBeenCalled();
    } finally {
      if (prevStaticExport === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStaticExport;
      }
    }
  });
});

describe('ContentRepository.getPublicPhotos', () => {
  let mockPrisma: any;
  let repo: ContentRepository;

  beforeEach(() => {
    mockPrisma = {
      contentNode: {
        findMany: jest.fn(),
      },
      media: {
        findMany: jest.fn(),
      },
    };
    repo = new ContentRepository(mockPrisma);
  });

  it('filters approved visible Photo rows in SQL ordered by createdAt desc without querying media when no candidate mediaIds exist', async () => {
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([
      {
        id: 'pub-1',
        type: 'Photo',
        tags: ['gallery'],
        data: { url: '/uploads/photos/p1.jpg', status: 'APPROVED', isVisible: true },
        createdAt: new Date('2026-06-20T18:00:00.000Z'),
        updatedAt: new Date('2026-06-20T18:00:00.000Z'),
      },
    ]);

    const result = await repo.getPublicPhotos();

    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith({
      where: {
        type: 'Photo',
        AND: [
          { data: { path: ['status'], equals: 'APPROVED' } },
          { data: { path: ['isVisible'], equals: true } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(mockPrisma.media.findMany).not.toHaveBeenCalled();
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('pub-1');
  });

  it('applies since cursor and bounded limit (capped at 100) with pre-limit entity media exclusion', async () => {
    const sinceDate = new Date('2026-06-20T18:00:00.000Z');
    mockPrisma.media.findMany.mockResolvedValueOnce([{ id: 'bound-media-1' }]);
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([]);

    await repo.getPublicPhotos({ since: '2026-06-20T18:00:00.000Z', limit: 200 });

    expect(mockPrisma.media.findMany).toHaveBeenCalledWith({
      where: {
        OR: [
          { weddingPartyMembers: { some: {} } },
          { attractions: { some: {} } },
          { registryItems: { some: {} } },
        ],
      },
      select: { id: true },
    });
    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith({
      where: {
        type: 'Photo',
        updatedAt: { gt: sinceDate },
        AND: [
          { data: { path: ['status'], equals: 'APPROVED' } },
          { data: { path: ['isVisible'], equals: true } },
          {
            OR: expect.arrayContaining([
              { tags: { has: 'guest-upload' } },
              { data: { path: ['publishToGallery'], equals: true } },
              expect.objectContaining({
                NOT: {
                  OR: [{ data: { path: ['mediaId'], equals: 'bound-media-1' } }],
                },
              }),
            ]),
          },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
  });

  it('excludes entity-bound media on unbounded requests unless publishToGallery is true or tagged guest-upload, and accepts legacy URLs', async () => {
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([
      {
        id: 'legacy-approved',
        type: 'Photo',
        tags: ['gallery'],
        data: { url: '/../legacy-stored-photo.jpg', status: 'APPROVED', isVisible: true },
        createdAt: new Date('2026-06-20T18:03:00.000Z'),
        updatedAt: new Date('2026-06-20T18:03:00.000Z'),
      },
      {
        id: 'bound-hidden',
        type: 'Photo',
        tags: ['gallery'],
        data: { url: '/uploads/kettle.jpg', status: 'APPROVED', isVisible: true, mediaId: 'reg-1' },
        createdAt: new Date('2026-06-20T18:02:00.000Z'),
        updatedAt: new Date('2026-06-20T18:02:00.000Z'),
      },
      {
        id: 'bound-published',
        type: 'Photo',
        tags: ['gallery', 'curated'],
        data: {
          url: '/uploads/party.jpg',
          status: 'APPROVED',
          isVisible: true,
          mediaId: 'party-1',
          publishToGallery: true,
        },
        createdAt: new Date('2026-06-20T18:01:00.000Z'),
        updatedAt: new Date('2026-06-20T18:01:00.000Z'),
      },
    ]);
    mockPrisma.media.findMany.mockResolvedValueOnce([{ id: 'reg-1' }]);

    const result = await repo.getPublicPhotos();

    expect(mockPrisma.media.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['reg-1'] },
        OR: [
          { weddingPartyMembers: { some: {} } },
          { attractions: { some: {} } },
          { registryItems: { some: {} } },
        ],
      },
      select: { id: true },
    });
    expect(result.map((n) => n.id)).toEqual(['legacy-approved', 'bound-published']);
  });

  it('uses SQL NOT EXISTS with partial index predicates, since cursor, and bounded limit when $queryRaw is available', async () => {
    const now = new Date('2026-06-20T18:05:00.000Z');
    const queryRaw = jest.fn().mockResolvedValueOnce([
      {
        id: 'raw-pub-1',
        type: 'Photo',
        tags: ['gallery'],
        data: {
          url: '/uploads/photos/raw-pub-1.jpg',
          status: 'APPROVED',
          isVisible: true,
        },
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
    ]);
    const findMany = jest.fn();
    const mediaFindMany = jest.fn();

    const rawRepo = new ContentRepository({
      $queryRaw: queryRaw,
      contentNode: { findMany },
      media: { findMany: mediaFindMany },
    });

    const result = await rawRepo.getPublicPhotos({
      since: '2026-06-20T18:00:00.000Z',
      limit: 250,
    });

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('raw-pub-1');
    expect(result[0].createdAt).toBeInstanceOf(Date);
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(findMany).not.toHaveBeenCalled();
    expect(mediaFindMany).not.toHaveBeenCalled();

    const sqlArg = queryRaw.mock.calls[0][0];
    const sqlText = Array.isArray(sqlArg?.strings)
      ? sqlArg.strings.join('')
      : String(sqlArg?.sql ?? '');
    expect(sqlText).toContain('(cn."data"->>\'status\') = \'APPROVED\'');
    expect(sqlText).toContain('(cn."data"->>\'isVisible\') = \'true\'');
    expect(sqlText).toContain('NOT EXISTS');
    expect(sqlText).toContain('WeddingPartyMember');
    expect(sqlText).toContain('Attraction');
    expect(sqlText).toContain('RegistryItem');
    expect(sqlText).toContain('ORDER BY cn."createdAt" DESC');
    expect(sqlText).toContain('LIMIT');
    expect(sqlArg?.values).toContain(100);
  });

  it('applies category filter, keyset cursor predicate, and peekNext limit in $queryRaw and Prisma findMany', async () => {
    const { encodePhotoCursor } = await import('@/utils/photoPagination');
    const cursorDate = new Date('2026-06-20T18:10:00.000Z');
    const cursor = encodePhotoCursor({ id: 'photo-50', createdAt: cursorDate })!;

    const queryRaw = jest.fn().mockResolvedValueOnce([]);
    const rawRepo = new ContentRepository({
      $queryRaw: queryRaw,
      contentNode: { findMany: jest.fn() },
      media: { findMany: jest.fn() },
    });

    await rawRepo.getPublicPhotos({
      category: 'guest',
      cursor,
      limit: 24,
      peekNext: true,
    });

    const sqlArg = queryRaw.mock.calls[0][0];
    const sqlText = Array.isArray(sqlArg?.strings)
      ? sqlArg.strings.join('')
      : String(sqlArg?.sql ?? '');
    expect(sqlText).toContain('guest-upload');
    expect(sqlText).toContain('cn."createdAt" <');
    expect(sqlText).toContain('cn."id" <');
    expect(sqlText).toContain('ORDER BY cn."createdAt" DESC, cn."id" DESC');
    expect(sqlArg?.values).toContain(25);
    expect(sqlArg?.values).toContain('photo-50');

    // Fallback findMany path
    mockPrisma.media.findMany.mockResolvedValueOnce([]);
    mockPrisma.contentNode.findMany.mockResolvedValueOnce([]);
    await repo.getPublicPhotos({
      category: 'curated',
      cursor,
      limit: 10,
      peekNext: true,
    });

    expect(mockPrisma.contentNode.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 11,
        where: expect.objectContaining({
          type: 'Photo',
          AND: expect.arrayContaining([
            { NOT: { tags: { has: 'guest-upload' } } },
            {
              OR: [
                { createdAt: { lt: cursorDate } },
                { AND: [{ createdAt: cursorDate }, { id: { lt: 'photo-50' } }] },
              ],
            },
          ]),
        }),
      })
    );
  });

  it('computes per-category counts via getPublicPhotoCounts in $queryRaw and snapshot fallback', async () => {
    const queryRaw = jest.fn().mockResolvedValueOnce([{ curated: 320, guest: 180 }]);
    const rawRepo = new ContentRepository({
      $queryRaw: queryRaw,
      contentNode: { findMany: jest.fn() },
      media: { findMany: jest.fn() },
    });

    await expect(rawRepo.getPublicPhotoCounts()).resolves.toEqual({
      curated: 320,
      guest: 180,
    });

    mockPrisma.contentNode.findMany.mockResolvedValueOnce([
      {
        id: 'c-1',
        tags: ['gallery'],
        data: { url: '/uploads/c1.jpg', status: 'APPROVED', isVisible: true },
        updatedAt: new Date('2026-06-20T18:00:00.000Z'),
      },
      {
        id: 'g-1',
        tags: ['gallery', 'guest-upload'],
        data: { url: '/uploads/g1.jpg', status: 'APPROVED', isVisible: true },
        updatedAt: new Date('2026-06-20T19:00:00.000Z'),
      },
    ]);
    await expect(repo.getPublicPhotoCounts()).resolves.toEqual({
      curated: 1,
      guest: 1,
    });
  });
});

describe('ContentRepository.getActivePublicPhotoIds', () => {
  it('projects approved visible photo IDs via $queryRaw with schema-qualified tables and zero Zod parses', async () => {
    const prevDatabaseUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://wedding:wedding123@localhost:5432/wedding_test?schema=custom_gallery';

    const queryRaw = jest.fn().mockResolvedValueOnce([{ id: 'photo-newest' }, { id: 'photo-older' }]);
    const findMany = jest.fn();
    const mediaFindMany = jest.fn();
    const safeParseSpy = jest.spyOn(PhotoNodeSchema, 'safeParse');

    const repo = new ContentRepository({
      $queryRaw: queryRaw,
      contentNode: { findMany },
      media: { findMany: mediaFindMany },
    });

    try {
      const ids = await repo.getActivePublicPhotoIds();

      expect(ids).toEqual(['photo-newest', 'photo-older']);
      expect(queryRaw).toHaveBeenCalledTimes(1);
      expect(findMany).not.toHaveBeenCalled();
      expect(mediaFindMany).not.toHaveBeenCalled();
      expect(safeParseSpy).not.toHaveBeenCalled();

      const sqlArg = queryRaw.mock.calls[0][0];
      const sqlText = Array.isArray(sqlArg?.strings) ? sqlArg.strings.join('') : String(sqlArg?.sql ?? '');
      expect(sqlText).toContain('"custom_gallery"."ContentNode"');
      expect(sqlText).toContain('"custom_gallery"."WeddingPartyMember"');
      expect(sqlText).toContain('"custom_gallery"."Attraction"');
      expect(sqlText).toContain('"custom_gallery"."RegistryItem"');
      expect(sqlText).toContain('jsonb_typeof(cn."data") = \'object\'');
      expect(sqlText).toContain('ORDER BY cn."createdAt" DESC');
    } finally {
      safeParseSpy.mockRestore();
      if (prevDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = prevDatabaseUrl;
      }
    }
  });

  it('returns seeded publicPhotos IDs during STATIC_EXPORT builds without querying Prisma or parsing Zod schemas', async () => {
    const prevStaticExport = process.env.STATIC_EXPORT;
    process.env.STATIC_EXPORT = 'true';

    const queryRaw = jest.fn();
    const findMany = jest.fn();
    const safeParseSpy = jest.spyOn(PhotoNodeSchema, 'safeParse');

    const repo = new ContentRepository({
      $queryRaw: queryRaw,
      contentNode: { findMany },
    });

    try {
      const ids = await repo.getActivePublicPhotoIds();
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
      expect(queryRaw).not.toHaveBeenCalled();
      expect(findMany).not.toHaveBeenCalled();
      expect(safeParseSpy).not.toHaveBeenCalled();
    } finally {
      safeParseSpy.mockRestore();
      if (prevStaticExport === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStaticExport;
      }
    }
  });

  it('falls back to projected contentNode.findMany and filters entity-bound media via getEntityBoundMediaIds when $queryRaw is absent', async () => {
    const safeParseSpy = jest.spyOn(PhotoNodeSchema, 'safeParse');
    const mockClient = {
      contentNode: {
        findMany: jest.fn().mockResolvedValueOnce([
          {
            id: 'standalone-1',
            tags: ['gallery'],
            data: { status: 'APPROVED', isVisible: true },
          },
          {
            id: 'bound-hidden',
            tags: null,
            data: { status: 'APPROVED', isVisible: true, mediaId: 'reg-media-1' },
          },
          {
            id: 'bound-published',
            tags: ['gallery'],
            data: {
              status: 'APPROVED',
              isVisible: true,
              mediaId: 'party-media-1',
              publishToGallery: true,
            },
          },
          {
            id: 'bound-guest-upload',
            tags: ['gallery', 'guest-upload'],
            data: {
              status: 'APPROVED',
              isVisible: true,
              mediaId: 'reg-media-1',
            },
          },
          {
            id: 'malformed-array-data',
            tags: ['gallery'],
            data: ['not-an-object'],
          },
        ]),
      },
      media: {
        findMany: jest.fn().mockResolvedValueOnce([{ id: 'reg-media-1' }]),
      },
    };

    const repo = new ContentRepository(mockClient);

    try {
      const ids = await repo.getActivePublicPhotoIds();

      expect(mockClient.contentNode.findMany).toHaveBeenCalledWith({
        where: {
          type: 'Photo',
          AND: [
            { data: { path: ['status'], equals: 'APPROVED' } },
            { data: { path: ['isVisible'], equals: true } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          tags: true,
          data: true,
        },
      });
      expect(mockClient.media.findMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['reg-media-1'] },
          OR: [
            { weddingPartyMembers: { some: {} } },
            { attractions: { some: {} } },
            { registryItems: { some: {} } },
          ],
        },
        select: { id: true },
      });
      expect(safeParseSpy).not.toHaveBeenCalled();
      expect(ids).toEqual(['standalone-1', 'bound-published', 'bound-guest-upload']);
    } finally {
      safeParseSpy.mockRestore();
    }
  });
});

describe('ContentRepository.approvePhotosBatch & rejectPhotosBatch', () => {
  it('returns empty array immediately when given empty IDs without starting a transaction', async () => {
    const mockClient = {
      $transaction: jest.fn(),
    };
    const repo = new ContentRepository(mockClient);

    await expect(repo.approvePhotosBatch([])).resolves.toEqual([]);
    await expect(repo.rejectPhotosBatch([])).resolves.toEqual([]);
    expect(mockClient.$transaction).not.toHaveBeenCalled();
  });

  it('approves photo nodes via fallback findMany + update when $queryRaw is absent and records bulk audit snapshots', async () => {
    const now = new Date('2026-06-20T18:00:00.000Z');
    const txClient = {
      contentNode: {
        findMany: jest.fn().mockResolvedValueOnce([
          {
            id: 'p1',
            type: 'Photo',
            tags: ['gallery', 'guest-upload'],
            data: { url: '/uploads/photos/p1.jpg', status: 'PENDING', isVisible: false, caption: 'Toast' },
            createdAt: now,
            updatedAt: now,
          },
        ]),
        update: jest.fn().mockImplementation(async ({ where, data }: any) => ({
          id: where.id,
          type: 'Photo',
          tags: ['gallery', 'guest-upload'],
          data: data.data,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        })),
      },
      snapshotVersion: {
        createMany: jest.fn().mockResolvedValueOnce({ count: 1 }),
      },
    };
    const mockClient = {
      $transaction: jest.fn(async (fn: (_tx: typeof txClient) => Promise<unknown>) => fn(txClient)),
    };

    const repo = new ContentRepository(mockClient);
    const updated = await repo.approvePhotosBatch(['p1', 'p1', 'missing'], 'AdminTest');

    expect(mockClient.$transaction).toHaveBeenCalledTimes(1);
    expect(txClient.contentNode.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['p1', 'missing'] }, type: 'Photo' },
    });
    expect(txClient.snapshotVersion.createMany).toHaveBeenCalledTimes(1);
    expect(updated).toHaveLength(1);
    expect(updated[0]).toEqual(
      expect.objectContaining({
        id: 'p1',
        data: expect.objectContaining({
          status: 'APPROVED',
          isVisible: true,
          caption: 'Toast',
        }),
      })
    );
  });

  it('rejects photo nodes via fallback findMany + deleteMany, skips entity-bound and still-referenced media, and unlinks standalone URLs after commit', async () => {
    const events: string[] = [];
    const { LocalStorageProvider, resetStorageProvider } = await import('@/utils/storage');
    resetStorageProvider();
    const deleteSpy = jest
      .spyOn(LocalStorageProvider.prototype, 'delete')
      .mockImplementation(async (url: string) => {
        events.push(`unlink:${url}`);
      });

    const now = new Date('2026-06-20T18:00:00.000Z');
    const txClient = {
      contentNode: {
        findMany: jest.fn().mockResolvedValueOnce([
          {
            id: 'p-bound',
            type: 'Photo',
            tags: ['gallery'],
            data: { url: '/uploads/photos/bound.jpg', mediaId: 'm-bound', status: 'PENDING', isVisible: false },
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'p-shared',
            type: 'Photo',
            tags: ['gallery'],
            data: { url: '/uploads/photos/shared.jpg', mediaId: 'm-shared', status: 'PENDING', isVisible: false },
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'p-standalone',
            type: 'Photo',
            tags: ['gallery', 'guest-upload'],
            data: { url: '/uploads/photos/standalone.jpg', status: 'PENDING', isVisible: false },
            createdAt: now,
            updatedAt: now,
          },
        ]),
        deleteMany: jest.fn(async () => {
          events.push('tx.contentNode.deleteMany');
          return { count: 3 };
        }),
      },
      media: {
        findMany: jest
          .fn()
          // 1st call: getEntityBoundMediaIds
          .mockResolvedValueOnce([{ id: 'm-bound' }])
          // 2nd call: MediaRepository.deleteMediaBatch fallback candidateMedia (m-shared not deletable)
          .mockResolvedValueOnce([])
          // 3rd call: remainingIds check -> m-shared still exists in Media
          .mockResolvedValueOnce([{ id: 'm-shared' }]),
        deleteMany: jest.fn(),
      },
      snapshotVersion: {
        createMany: jest.fn(async () => {
          events.push('tx.snapshot.createMany');
          return { count: 3 };
        }),
      },
    };
    const mockClient = {
      $transaction: jest.fn(async (fn: (_tx: typeof txClient) => Promise<unknown>) => {
        events.push('tx.begin');
        const res = await fn(txClient);
        events.push('tx.commit');
        return res;
      }),
    };

    try {
      const repo = new ContentRepository(mockClient);
      const deletedIds = await repo.rejectPhotosBatch(
        ['p-bound', 'p-shared', 'p-standalone'],
        'AdminReject'
      );

      expect(mockClient.$transaction).toHaveBeenCalledTimes(1);
      expect(deletedIds).toEqual(['p-bound', 'p-shared', 'p-standalone']);
      expect(txClient.media.deleteMany).not.toHaveBeenCalled();
      expect(deleteSpy).toHaveBeenCalledTimes(1);
      expect(deleteSpy).toHaveBeenCalledWith('/uploads/photos/standalone.jpg');
      expect(events.indexOf('unlink:/uploads/photos/standalone.jpg')).toBeGreaterThan(
        events.indexOf('tx.commit')
      );
    } finally {
      deleteSpy.mockRestore();
      resetStorageProvider();
    }
  });

  it('uses deterministic (createdAt DESC, id DESC) orderBy on page 1 when peekNext or limit is passed without cursor', async () => {
    const mockClient = {
      contentNode: {
        findMany: jest.fn().mockResolvedValueOnce([]),
      },
      media: {
        findMany: jest.fn().mockResolvedValueOnce([]),
      },
    };
    const repo = new ContentRepository(mockClient);

    await repo.getPublicPhotos({ limit: 2, peekNext: true });

    expect(mockClient.contentNode.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 3,
      })
    );
  });

  it('returns counts: { curated: 0, guest: 0 } from getActivePublicPhotoSnapshot when all returned nodes are invalid', async () => {
    const mockClient = {
      contentNode: {
        findMany: jest.fn().mockResolvedValueOnce([
          { id: '', tags: [], data: { url: '/a.jpg' }, updatedAt: new Date() },
          { id: 'bad-data', tags: [], data: null, updatedAt: new Date() },
        ]),
      },
    };
    const repo = new ContentRepository(mockClient);

    const snapshot = await repo.getActivePublicPhotoSnapshot();
    expect(snapshot).toEqual({
      activeIds: [],
      maxUpdatedAt: null,
      counts: { curated: 0, guest: 0 },
    });
  });

  it('always sorts static export public photos by (createdAt DESC, id DESC) using code-unit comparison to match cursor filtering', async () => {
    const prevStaticExport = process.env.STATIC_EXPORT;
    process.env.STATIC_EXPORT = 'true';
    const { encodePhotoCursor } = await import('@/utils/photoPagination');
    const sharedCreatedAt = new Date('2026-06-20T18:00:00.000Z');

    try {
      await jest.isolateModulesAsync(async () => {
        jest.doMock('@/lib/sampleData/builder', () => ({
          ...jest.requireActual('@/lib/sampleData/builder'),
          buildArchetypeSeedData: jest.fn().mockReturnValue({
            publicPhotos: [
              {
                id: 'B',
                type: 'Photo',
                tags: ['gallery'],
                data: { url: '/uploads/B.jpg', status: 'APPROVED', isVisible: true },
                createdAt: sharedCreatedAt,
                updatedAt: sharedCreatedAt,
              },
              {
                id: 'a',
                type: 'Photo',
                tags: ['gallery'],
                data: { url: '/uploads/a.jpg', status: 'APPROVED', isVisible: true },
                createdAt: sharedCreatedAt,
                updatedAt: sharedCreatedAt,
              },
            ],
          }),
        }));

        const { ContentRepository: IsolatedContentRepository } = await import('../repository');
        const repo = new IsolatedContentRepository({});

        // Page 1 (no cursor): code-unit DESC places 'a' (97) before 'B' (66)
        const page1 = await repo.getPublicPhotos({ limit: 1, peekNext: true });
        expect(page1.map((n) => n.id)).toEqual(['a', 'B']);

        // Page 2 with cursor from 'a': code-unit < returns 'B' with zero skips or duplicates
        const cursor = encodePhotoCursor({ id: 'a', createdAt: sharedCreatedAt })!;
        const page2 = await repo.getPublicPhotos({ cursor, limit: 1 });
        expect(page2.map((n) => n.id)).toEqual(['B']);
      });
    } finally {
      jest.dontMock('@/lib/sampleData/builder');
      if (prevStaticExport === undefined) {
        delete process.env.STATIC_EXPORT;
      } else {
        process.env.STATIC_EXPORT = prevStaticExport;
      }
    }
  });
});


