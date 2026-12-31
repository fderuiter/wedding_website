/** @jest-environment node */

import { NextRequest } from 'next/server';
import { signAdminToken } from '@/core/auth/auth.server';
import { getEntityService } from '@/features/admin';
import { ContentNodeAdminService } from '@/features/content';
import { WeddingPartyAdminService } from '@/features/wedding-party';
import { AttractionAdminService } from '@/features/attractions';
import {
  RegistryItemAdminService,
  ExternalRegistryAdminService,
  InvitationCodeAdminService,
} from '@/features/registry';
import { SeatingTableAdminService } from '@/features/seating';
import { SubEventAdminService } from '@/features/sub-events';
import { POST as postEntityRoute } from '@/app/api/admin/[entity]/route';
import { PUT as putEntityByIdRoute } from '@/app/api/admin/[entity]/[id]/route';
import { PATCH as patchEntityBatchRoute } from '@/app/api/admin/[entity]/batch/route';

jest.mock('@/lib/audit', () => ({
  createAuditSnapshot: jest.fn().mockResolvedValue(undefined),
  createBatchAuditSnapshots: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/features/media', () => {
  const actual = jest.requireActual('@/features/media');
  return {
    ...actual,
    MediaService: jest.fn().mockImplementation(() => ({
      resolveMediaId: jest.fn().mockResolvedValue('resolved-media-id'),
    })),
  };
});

jest.mock('@/lib/geocoding', () => ({
  geocodeAddress: jest.fn().mockResolvedValue(null),
  isPlaceholderCoordinate: jest.fn().mockReturnValue(false),
}));

jest.mock('@/lib/photoPollSnapshotCache', () => ({
  invalidatePhotoPollSnapshotCache: jest.fn(),
}));

const COMMON_POISON_FIELDS = {
  id: 'injected-id-999',
  isSample: true,
  createdAt: new Date('2020-01-01T00:00:00.000Z'),
  updatedAt: new Date('2020-01-01T00:00:00.000Z'),
  arbitraryInjectedKey: 'should-be-stripped',
};

function createMockRepo() {
  const txCreate = jest.fn(async (data: Record<string, unknown>) => ({
    id: 'created-id-1',
    ...data,
  }));
  const txUpdate = jest.fn(async (id: string, data: Record<string, unknown>) => ({
    id,
    ...data,
  }));
  const txUpdateManyAndReturn = jest.fn(
    async ({ where, data }: { where: { id: { in: string[] } }; data: Record<string, unknown> }) =>
      where.id.in.map((id) => ({ id, ...data }))
  );
  const txFindUnique = jest.fn(async (id: string) => ({
    id,
    code: 'EXISTING1',
    guestName: 'Existing Guest',
    title: 'Existing Title',
    name: 'Existing Name',
    capacity: 8,
    displayOrder: 0,
    mealOptions: [],
    customQuestions: [],
  }));
  const txFindMany = jest.fn(async () => []);

  const mockTxClient = {
    media: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({
        id: 'resolved-media-id',
        url: '/uploads/mock.jpg',
        altText: 'Mock alt',
        isDecorative: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    },
    invitationCode: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    householdMember: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({ id: 'hm-1' }),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({ id: 'hm-1' }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    seatingTable: {
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _max: { displayOrder: 0 } }),
    },
    externalRegistry: {
      aggregate: jest.fn().mockResolvedValue({ _max: { order: 0 } }),
    },
    subEvent: {
      findUnique: jest.fn().mockResolvedValue(null),
    },
    subEventRsvp: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    guestRsvp: {
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
  };

  const repo = {
    client: mockTxClient,
    findUnique: txFindUnique,
    findMany: txFindMany,
    create: txCreate,
    update: txUpdate,
    updateManyAndReturn: txUpdateManyAndReturn,
    transaction: jest.fn(async (cb: (txRepo: unknown) => Promise<unknown>) =>
      cb({
        client: mockTxClient,
        create: txCreate,
        update: txUpdate,
        updateManyAndReturn: txUpdateManyAndReturn,
        findUnique: txFindUnique,
        findMany: txFindMany,
      })
    ),
  };

  return {
    repo,
    txCreate,
    txUpdate,
    txUpdateManyAndReturn,
    txFindUnique,
    mockTxClient,
  };
}

function attachMockRepo<T extends object>(service: T, mockRepo: ReturnType<typeof createMockRepo>['repo']): T {
  (service as unknown as { repo: unknown }).repo = mockRepo;
  return service;
}

describe('Mass assignment hardening across all 8 registered admin entities', () => {
  const ENTITY_KEYS = [
    'content-nodes',
    'wedding-party',
    'attractions',
    'registry-items',
    'external-registries',
    'sub-events',
    'seating-tables',
    'invitation-codes',
  ] as const;

  it('registers dual createSchema and updateSchema for all 8 admin entities with zero default leakage on empty update', async () => {
    for (const key of ENTITY_KEYS) {
      const entry = await getEntityService(key);
      expect(entry).not.toBeNull();
      expect(entry?.createSchema).toBeDefined();
      expect(entry?.updateSchema).toBeDefined();

      const parsedEmpty = entry!.updateSchema!.parse({});
      expect(parsedEmpty).toEqual({});
    }
  });

  it('1. ContentNodeAdminService strips system and unknown fields on create, update, and updateBatch', async () => {
    const { repo, txCreate, txUpdate, txUpdateManyAndReturn } = createMockRepo();
    const service = attachMockRepo(new ContentNodeAdminService(), repo);

    await service.create({
      ...COMMON_POISON_FIELDS,
      type: 'Story',
      tags: ['featured'],
      data: { title: 'How We Met', body: 'At a coffee shop' },
    });
    const createdPayload = txCreate.mock.calls[0][0];
    expect(createdPayload).toMatchObject({
      type: 'Story',
      tags: ['featured'],
      data: { title: 'How We Met', body: 'At a coffee shop' },
    });
    expect(createdPayload).not.toHaveProperty('id');
    expect(createdPayload).not.toHaveProperty('isSample');
    expect(createdPayload).not.toHaveProperty('createdAt');
    expect(createdPayload).not.toHaveProperty('updatedAt');
    expect(createdPayload).not.toHaveProperty('arbitraryInjectedKey');

    await service.update('cn-1', {
      ...COMMON_POISON_FIELDS,
      tags: ['updated'],
    });
    const updatedPayload = txUpdate.mock.calls[0][1];
    expect(updatedPayload).toEqual({ tags: ['updated'] });

    await service.updateBatch(['cn-1', 'cn-2'], {
      ...COMMON_POISON_FIELDS,
      tags: ['archived'],
    });
    expect(txUpdateManyAndReturn).toHaveBeenCalledWith({
      where: { id: { in: ['cn-1', 'cn-2'] } },
      data: { tags: ['archived'] },
    });

    await expect(service.updateBatch(['cn-1'], { ...COMMON_POISON_FIELDS })).rejects.toThrow(
      'Validation Error: At least one valid field is required for batch update.'
    );
  });

  it('2. WeddingPartyAdminService strips photo relation and system fields while preserving photoUrl media binding', async () => {
    const { repo, txCreate, txUpdate, txUpdateManyAndReturn } = createMockRepo();
    const service = attachMockRepo(new WeddingPartyAdminService(), repo);

    await service.create({
      ...COMMON_POISON_FIELDS,
      name: 'Alex Morgan',
      role: 'Best Man',
      bio: 'Lifelong friend',
      side: 'GROOM',
      order: 1,
      photoUrl: '/uploads/alex.jpg',
      photo: { create: { url: 'https://evil.example/x.jpg' } },
    });
    const createdPayload = txCreate.mock.calls[0][0];
    expect(createdPayload).toMatchObject({
      name: 'Alex Morgan',
      role: 'Best Man',
      side: 'GROOM',
      photoId: 'resolved-media-id',
    });
    expect(createdPayload).not.toHaveProperty('photo');
    expect(createdPayload).not.toHaveProperty('id');
    expect(createdPayload).not.toHaveProperty('isSample');
    expect(createdPayload).not.toHaveProperty('arbitraryInjectedKey');

    await service.update('wp-1', {
      ...COMMON_POISON_FIELDS,
      role: 'Maid of Honor',
      photo: { delete: true },
    });
    const updatedPayload = txUpdate.mock.calls[0][1];
    expect(updatedPayload).toMatchObject({ role: 'Maid of Honor' });
    expect(updatedPayload).not.toHaveProperty('photo');
    expect(updatedPayload).not.toHaveProperty('id');
    expect(updatedPayload).not.toHaveProperty('isSample');
    expect(updatedPayload).not.toHaveProperty('arbitraryInjectedKey');

    await service.updateBatch(['wp-1'], {
      ...COMMON_POISON_FIELDS,
      side: 'BRIDE',
      photo: { delete: true },
    });
    const batchPayload = txUpdateManyAndReturn.mock.calls[0][0].data;
    expect(batchPayload).toMatchObject({ side: 'BRIDE' });
    expect(batchPayload).not.toHaveProperty('photo');
    expect(batchPayload).not.toHaveProperty('id');
    expect(batchPayload).not.toHaveProperty('isSample');
    expect(batchPayload).not.toHaveProperty('arbitraryInjectedKey');

    await expect(
      service.updateBatch(['wp-1'], { ...COMMON_POISON_FIELDS, photo: { delete: true } })
    ).rejects.toThrow('Validation Error: At least one valid field is required for batch update.');
  });

  it('3. AttractionAdminService strips image relation and system fields while preserving imageUrl media binding', async () => {
    const { repo, txCreate, txUpdate, txUpdateManyAndReturn } = createMockRepo();
    const service = attachMockRepo(new AttractionAdminService(), repo);

    await service.create({
      ...COMMON_POISON_FIELDS,
      name: 'Grand Hotel',
      description: 'Historic stay',
      category: 'Stay',
      directions: '123 Main St',
      latitude: 44.97,
      longitude: -93.28,
      isVisible: true,
      imageUrl: '/uploads/hotel.jpg',
      image: { create: { url: 'https://evil.example/h.jpg' } },
    });
    const createdPayload = txCreate.mock.calls[0][0];
    expect(createdPayload).toMatchObject({
      name: 'Grand Hotel',
      imageId: 'resolved-media-id',
    });
    expect(createdPayload).not.toHaveProperty('image');
    expect(createdPayload).not.toHaveProperty('id');
    expect(createdPayload).not.toHaveProperty('isSample');

    await service.update('attr-1', {
      ...COMMON_POISON_FIELDS,
      description: 'Updated description',
      image: { delete: true },
    });
    const updatedPayload = txUpdate.mock.calls[0][1];
    expect(updatedPayload).toMatchObject({ description: 'Updated description' });
    expect(updatedPayload).not.toHaveProperty('image');
    expect(updatedPayload).not.toHaveProperty('id');
    expect(updatedPayload).not.toHaveProperty('isSample');
    expect(updatedPayload).not.toHaveProperty('arbitraryInjectedKey');

    await service.updateBatch(['attr-1'], {
      ...COMMON_POISON_FIELDS,
      isVisible: false,
      image: { delete: true },
    });
    const batchPayload = txUpdateManyAndReturn.mock.calls[0][0].data;
    expect(batchPayload).toMatchObject({ isVisible: false });
    expect(batchPayload).not.toHaveProperty('image');
    expect(batchPayload).not.toHaveProperty('id');
    expect(batchPayload).not.toHaveProperty('isSample');
    expect(batchPayload).not.toHaveProperty('arbitraryInjectedKey');

    await expect(
      service.updateBatch(['attr-1'], { ...COMMON_POISON_FIELDS, image: { delete: true } })
    ).rejects.toThrow('Validation Error: At least one valid field is required for batch update.');
  });

  it('4. RegistryItemAdminService strips ledger fields (amountContributed, purchased, purchaserName), contributors, image, and system fields', async () => {
    const { repo, txCreate, txUpdate, txUpdateManyAndReturn } = createMockRepo();
    const service = attachMockRepo(new RegistryItemAdminService(), repo);

    const ledgerPoison = {
      amountContributed: 99999,
      purchased: true,
      purchaserName: 'Attacker',
      contributors: { create: [{ name: 'Fake', amount: 500 }] },
      image: { create: { url: 'https://evil.example/item.jpg' } },
    };

    await service.create({
      ...COMMON_POISON_FIELDS,
      ...ledgerPoison,
      name: 'Honeymoon Fund',
      category: 'Experiences',
      price: 500,
      isGroupGift: true,
      isVisible: true,
      imageUrl: '/uploads/honeymoon.jpg',
    });
    const createdPayload = txCreate.mock.calls[0][0];
    expect(createdPayload).toMatchObject({
      name: 'Honeymoon Fund',
      category: 'Experiences',
      price: 500,
      imageId: 'resolved-media-id',
    });
    expect(createdPayload).not.toHaveProperty('amountContributed');
    expect(createdPayload).not.toHaveProperty('purchased');
    expect(createdPayload).not.toHaveProperty('purchaserName');
    expect(createdPayload).not.toHaveProperty('contributors');
    expect(createdPayload).not.toHaveProperty('image');
    expect(createdPayload).not.toHaveProperty('id');
    expect(createdPayload).not.toHaveProperty('isSample');

    await service.update('reg-1', {
      ...COMMON_POISON_FIELDS,
      ...ledgerPoison,
      name: 'Updated Honeymoon Fund',
    });
    const updatedPayload = txUpdate.mock.calls[0][1];
    expect(updatedPayload).toEqual({ name: 'Updated Honeymoon Fund' });

    await service.updateBatch(['reg-1', 'reg-2'], {
      ...COMMON_POISON_FIELDS,
      ...ledgerPoison,
      isMostWanted: true,
    });
    expect(txUpdateManyAndReturn).toHaveBeenCalledWith({
      where: { id: { in: ['reg-1', 'reg-2'] } },
      data: { isMostWanted: true },
    });

    await expect(
      service.updateBatch(['reg-1'], { ...COMMON_POISON_FIELDS, ...ledgerPoison })
    ).rejects.toThrow('Validation Error: At least one valid field is required for batch update.');
  });

  it('5. ExternalRegistryAdminService strips isSample and unknown fields on create, update, and updateBatch', async () => {
    const { repo, txCreate, txUpdate, txUpdateManyAndReturn } = createMockRepo();
    const service = attachMockRepo(new ExternalRegistryAdminService(), repo);

    await service.create({
      ...COMMON_POISON_FIELDS,
      provider: 'amazon',
      name: 'Our Amazon Registry',
      url: 'https://www.amazon.com/wedding/couple',
      isVisible: true,
    });
    const createdPayload = txCreate.mock.calls[0][0];
    expect(createdPayload).toMatchObject({
      provider: 'amazon',
      name: 'Our Amazon Registry',
    });
    expect(createdPayload).not.toHaveProperty('id');
    expect(createdPayload).not.toHaveProperty('isSample');
    expect(createdPayload).not.toHaveProperty('arbitraryInjectedKey');

    await service.update('ext-1', {
      ...COMMON_POISON_FIELDS,
      name: 'Updated Amazon',
    });
    const updatedPayload = txUpdate.mock.calls[0][1];
    expect(updatedPayload).toEqual({ name: 'Updated Amazon' });

    await service.updateBatch(['ext-1'], {
      ...COMMON_POISON_FIELDS,
      isVisible: false,
    });
    expect(txUpdateManyAndReturn).toHaveBeenCalledWith({
      where: { id: { in: ['ext-1'] } },
      data: { isVisible: false },
    });

    await expect(service.updateBatch(['ext-1'], { ...COMMON_POISON_FIELDS })).rejects.toThrow(
      'Validation Error: At least one valid field is required for batch update.'
    );
  });

  it('6. SubEventAdminService strips accesses/rsvps relations and system fields, and strips choiceRenames in updateBatch', async () => {
    const { repo, txCreate, txUpdate, txUpdateManyAndReturn } = createMockRepo();
    const service = attachMockRepo(new SubEventAdminService(), repo);

    const relationPoison = {
      accesses: { deleteMany: {} },
      rsvps: { deleteMany: {} },
    };

    await service.create({
      ...COMMON_POISON_FIELDS,
      ...relationPoison,
      title: 'Welcome Drinks',
      location: 'Rooftop Lounge',
    });
    const createdPayload = txCreate.mock.calls[0][0];
    expect(createdPayload).toMatchObject({ title: 'Welcome Drinks', location: 'Rooftop Lounge' });
    expect(createdPayload).not.toHaveProperty('accesses');
    expect(createdPayload).not.toHaveProperty('rsvps');
    expect(createdPayload).not.toHaveProperty('id');
    expect(createdPayload).not.toHaveProperty('isSample');

    await service.update('se-1', {
      ...COMMON_POISON_FIELDS,
      ...relationPoison,
      title: 'Updated Welcome Drinks',
      choiceRenames: { q1: { A: 'B' } },
    });
    const updatedPayload = txUpdate.mock.calls[0][1];
    expect(updatedPayload).toEqual({ title: 'Updated Welcome Drinks' });
    expect(updatedPayload).not.toHaveProperty('choiceRenames');

    await service.updateBatch(['se-1'], {
      ...COMMON_POISON_FIELDS,
      ...relationPoison,
      location: 'Garden Terrace',
      choiceRenames: { q1: { A: 'B' } },
    });
    expect(txUpdateManyAndReturn).toHaveBeenCalledWith({
      where: { id: { in: ['se-1'] } },
      data: { location: 'Garden Terrace' },
    });

    await expect(
      service.updateBatch(['se-1'], {
        ...COMMON_POISON_FIELDS,
        ...relationPoison,
        choiceRenames: { q1: { A: 'B' } },
      })
    ).rejects.toThrow('Validation Error: At least one valid field is required for batch update.');
  });

  it('7. SeatingTableAdminService strips householdMembers/invitationCodes relations and system fields', async () => {
    const { repo, txCreate, txUpdate, txUpdateManyAndReturn } = createMockRepo();
    const service = attachMockRepo(new SeatingTableAdminService(), repo);

    const relationPoison = {
      householdMembers: { set: [] },
      invitationCodes: { set: [] },
    };

    await service.create({
      ...COMMON_POISON_FIELDS,
      ...relationPoison,
      name: 'Table 1',
      capacity: 8,
    });
    const createdPayload = txCreate.mock.calls[0][0];
    expect(createdPayload).toMatchObject({ name: 'Table 1', capacity: 8 });
    expect(createdPayload).not.toHaveProperty('householdMembers');
    expect(createdPayload).not.toHaveProperty('invitationCodes');
    expect(createdPayload).not.toHaveProperty('id');
    expect(createdPayload).not.toHaveProperty('isSample');

    await service.update('tbl-1', {
      ...COMMON_POISON_FIELDS,
      ...relationPoison,
      name: 'Head Table',
    });
    const updatedPayload = txUpdate.mock.calls[0][1];
    expect(updatedPayload).toEqual({ name: 'Head Table' });

    await service.updateBatch(['tbl-1'], {
      ...COMMON_POISON_FIELDS,
      ...relationPoison,
      capacity: 10,
    });
    expect(txUpdateManyAndReturn).toHaveBeenCalledWith({
      where: { id: { in: ['tbl-1'] } },
      data: { capacity: 10 },
    });

    await expect(
      service.updateBatch(['tbl-1'], { ...COMMON_POISON_FIELDS, ...relationPoison })
    ).rejects.toThrow('Validation Error: At least one valid field is required for batch update.');
  });

  it('8. InvitationCodeAdminService strips searchNameKeys/relations/system fields and disallows members in updateBatch', async () => {
    const { repo, txCreate, txUpdate, txUpdateManyAndReturn } = createMockRepo();
    const service = attachMockRepo(new InvitationCodeAdminService(), repo);

    const relationPoison: Record<string, unknown> = {
      searchNameKeys: ['poisoned-key'],
      householdMembers: { deleteMany: {} },
      subEventAccesses: { deleteMany: {} },
      subEventRsvps: { deleteMany: {} },
      table: { connect: { id: 'tbl-evil' } },
      broadcastRecipients: { deleteMany: {} },
    };

    await service.create({
      ...COMMON_POISON_FIELDS,
      ...relationPoison,
      code: 'SAFE2026',
      guestName: 'Jane Doe',
      email: 'jane@example.com',
    } as Parameters<typeof service.create>[0]);
    const createdPayload = txCreate.mock.calls[0][0];
    expect(createdPayload).toMatchObject({
      code: 'SAFE2026',
      guestName: 'Jane Doe',
      email: 'jane@example.com',
    });
    expect(createdPayload).not.toHaveProperty('id');
    expect(createdPayload).not.toHaveProperty('isSample');
    expect(createdPayload).not.toHaveProperty('householdMembers');
    expect(createdPayload).not.toHaveProperty('subEventAccesses');
    expect(createdPayload).not.toHaveProperty('subEventRsvps');
    expect(createdPayload).not.toHaveProperty('table');
    expect(createdPayload).not.toHaveProperty('broadcastRecipients');
    expect(createdPayload.searchNameKeys).not.toEqual(['poisoned-key']);

    await service.update('inv-1', {
      ...COMMON_POISON_FIELDS,
      ...relationPoison,
      guestName: 'Jane Smith',
    } as Parameters<typeof service.update>[1]);
    const updatedPayload = txUpdate.mock.calls[0][1];
    expect(updatedPayload).toMatchObject({ guestName: 'Jane Smith' });
    expect(updatedPayload).not.toHaveProperty('id');
    expect(updatedPayload).not.toHaveProperty('isSample');
    expect(updatedPayload).not.toHaveProperty('householdMembers');
    expect(updatedPayload).not.toHaveProperty('table');
    expect(updatedPayload.searchNameKeys).not.toEqual(['poisoned-key']);

    await service.updateBatch(['inv-1'], {
      ...COMMON_POISON_FIELDS,
      ...relationPoison,
      partyGroup: 'VIP',
    } as Parameters<typeof service.updateBatch>[1]);
    expect(txUpdateManyAndReturn).toHaveBeenCalledWith({
      where: { id: { in: ['inv-1'] } },
      data: { partyGroup: 'VIP' },
    });

    await expect(
      service.updateBatch(['inv-1'], {
        partyGroup: 'VIP',
        members: [{ fullName: 'Jane Smith', role: 'PRIMARY' }],
      } as unknown as Parameters<typeof service.updateBatch>[1])
    ).rejects.toThrow(/members cannot be updated in batch/i);

    await expect(
      service.updateBatch(['inv-1'], {
        ...COMMON_POISON_FIELDS,
        ...relationPoison,
      } as Parameters<typeof service.updateBatch>[1])
    ).rejects.toThrow('Validation Error: At least one valid field is required for batch update.');
  });
});

describe('Admin entity route handlers end-to-end mass assignment protection', () => {
  let adminAuthCookie: string;

  beforeAll(async () => {
    process.env.ADMIN_PASSWORD =
      'scrypt:8R6mvU36W2Cqp3C8vq+r1g==:XlhFCFplIJUauzo9FzPUPVgA5458RRwbTpQtFCRWjoLN4AI6VCH76jOksMQdQX/5f45ALowp67Xxo58mFrcb3g==';
    const token = await signAdminToken({ isAdmin: true, iat: Date.now() });
    adminAuthCookie = `admin_auth=${token}`;
  });

  it('strips poisoned fields on POST /api/admin/registry-items, PUT /api/admin/registry-items/[id], and rejects empty-after-strip PATCH /api/admin/registry-items/batch with 400', async () => {
    const entry = await getEntityService('registry-items');
    expect(entry).not.toBeNull();

    const originalRepo = (entry!.service as unknown as { repo: unknown }).repo;
    const { repo, txCreate, txUpdate, txUpdateManyAndReturn } = createMockRepo();
    (entry!.service as unknown as { repo: unknown }).repo = repo;

    try {
      const postReq = new NextRequest('http://localhost/api/admin/registry-items', {
        method: 'POST',
        headers: {
          cookie: adminAuthCookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ...COMMON_POISON_FIELDS,
          name: 'Espresso Machine',
          category: 'Kitchen',
          price: 350,
          isGroupGift: false,
          isVisible: true,
          amountContributed: 350,
          purchased: true,
          purchaserName: 'Spoofed Buyer',
          contributors: { create: [{ name: 'Spoof', amount: 350 }] },
        }),
      });
      const postRes = await postEntityRoute(postReq, {
        params: Promise.resolve({ entity: 'registry-items' }),
      });
      expect(postRes.status).toBe(201);
      expect(txCreate).toHaveBeenCalledTimes(1);
      const created = txCreate.mock.calls[0][0];
      expect(created).toMatchObject({ name: 'Espresso Machine', category: 'Kitchen', price: 350 });
      expect(created).not.toHaveProperty('amountContributed');
      expect(created).not.toHaveProperty('purchased');
      expect(created).not.toHaveProperty('purchaserName');
      expect(created).not.toHaveProperty('contributors');
      expect(created).not.toHaveProperty('isSample');
      expect(created).not.toHaveProperty('id');

      const putReq = new NextRequest('http://localhost/api/admin/registry-items/reg-1', {
        method: 'PUT',
        headers: {
          cookie: adminAuthCookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ...COMMON_POISON_FIELDS,
          name: 'Updated Espresso Machine',
          amountContributed: 9999,
          purchased: true,
        }),
      });
      const putRes = await putEntityByIdRoute(putReq, {
        params: Promise.resolve({ entity: 'registry-items', id: 'reg-1' }),
      });
      expect(putRes.status).toBe(200);
      expect(txUpdate).toHaveBeenCalledWith('reg-1', { name: 'Updated Espresso Machine' });

      const emptyBatchReq = new NextRequest('http://localhost/api/admin/registry-items/batch', {
        method: 'PATCH',
        headers: {
          cookie: adminAuthCookie,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ids: ['reg-1'],
          data: {
            isSample: true,
            amountContributed: 500,
            purchased: true,
            unknownField: 'evil',
          },
        }),
      });
      const emptyBatchRes = await patchEntityBatchRoute(emptyBatchReq, {
        params: Promise.resolve({ entity: 'registry-items' }),
      });
      expect(emptyBatchRes.status).toBe(400);
      expect(txUpdateManyAndReturn).not.toHaveBeenCalled();
    } finally {
      (entry!.service as unknown as { repo: unknown }).repo = originalRepo;
    }
  });
});
