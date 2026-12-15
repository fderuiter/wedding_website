/** @jest-environment node */

const mockRevalidatePath = jest.fn();
jest.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
}));

import { GET as getModerationQueue, PATCH as patchModerationQueue } from '../moderation/route';
import { POST as postBatchModeration } from '../moderation/batch/route';
import { PATCH as patchPhotoById } from '../[id]/route';
import { NextRequest } from 'next/server';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    appConfig: {
      findFirst: jest.fn(),
    },
    contentNode: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    media: {
      delete: jest.fn(),
    },
  },
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn().mockResolvedValue(true),
}));

import { getAppConfig } from '@/lib/config';
import { contentService } from '@/features/content';

const mockGetAppConfig = getAppConfig as jest.MockedFunction<typeof getAppConfig>;
const contentServiceSpies = [
  jest.spyOn(contentService, 'getPendingPhotos'),
  jest.spyOn(contentService, 'moderatePhoto'),
  jest.spyOn(contentService, 'moderatePhotosBatch'),
];
const mockContentService = contentService as jest.Mocked<typeof contentService>;

describe('Admin Photo Moderation Routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    contentServiceSpies.forEach((spy) => spy.mockReset());
    mockGetAppConfig.mockResolvedValue({
      id: 'default',
      modules: { gallery: true },
    } as any);
  });

  afterAll(() => {
    contentServiceSpies.forEach((spy) => spy.mockRestore());
  });

  describe('GET /api/admin/photos/moderation', () => {
    it('returns 404 if gallery feature is disabled', async () => {
      mockGetAppConfig.mockResolvedValueOnce({
        id: 'default',
        modules: { gallery: false },
      } as any);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation');
      const res = await getModerationQueue(req);
      expect(res.status).toBe(404);
    });

    it('returns pending photos queue when gallery is enabled', async () => {
      const mockPhotos = [
        { id: 'p1', title: 'Pending Photo 1', data: { status: 'PENDING', isVisible: false } },
      ];
      (mockContentService.getPendingPhotos as jest.Mock).mockResolvedValueOnce(mockPhotos);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation');
      const res = await getModerationQueue(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.pendingCount).toBe(1);
      expect(json.photos).toEqual(mockPhotos);
    });

    it('respects page and limit parameters on GET moderation queue', async () => {
      const mockPhotos = [
        { id: 'p2', title: 'Pending Photo 2', data: { status: 'PENDING', isVisible: false } },
      ];
      const mockResult: any = Object.assign([...mockPhotos], {
        photos: mockPhotos,
        total: 12,
        page: 2,
        limit: 5,
        totalPages: 3,
      });
      (mockContentService.getPendingPhotos as jest.Mock).mockResolvedValueOnce(mockResult);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation?page=2&limit=5');
      const res = await getModerationQueue(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.pendingCount).toBe(12);
      expect(json.count).toBe(1);
      expect(json.photos).toEqual(mockPhotos);
      expect(json.pagination).toEqual({
        page: 2,
        limit: 5,
        total: 12,
        totalPages: 3,
      });
      expect(mockContentService.getPendingPhotos).toHaveBeenCalledWith({ page: 2, limit: 5 });
    });

    it('handles empty query parameters gracefully', async () => {
      const mockPhotos = [
        { id: 'p1', title: 'Pending Photo 1', data: { status: 'PENDING', isVisible: false } },
      ];
      (mockContentService.getPendingPhotos as jest.Mock).mockResolvedValueOnce({
        photos: mockPhotos,
        total: 1,
        page: 1,
        limit: 50,
        totalPages: 1,
      });

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation?page=&limit=');
      const res = await getModerationQueue(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.pendingCount).toBe(1);
      expect(json.pagination).toEqual({
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
      });
      expect(mockContentService.getPendingPhotos).toHaveBeenCalledWith({ page: undefined, limit: undefined });
    });

    it('returns clamped pagination.page and X-Page header when requested page exceeds totalPages', async () => {
      const page2Photos = Array.from({ length: 5 }, (_, idx) => ({
        id: `p-page2-${idx + 1}`,
        title: `Pending Photo ${idx + 21}`,
        data: { status: 'PENDING', isVisible: false },
      }));
      const mockResult: any = Object.assign([...page2Photos], {
        photos: page2Photos,
        total: 25,
        page: 2,
        limit: 20,
        totalPages: 2,
      });
      (mockContentService.getPendingPhotos as jest.Mock).mockResolvedValueOnce(mockResult);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation?page=5&limit=20');
      const res = await getModerationQueue(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.pendingCount).toBe(25);
      expect(json.count).toBe(5);
      expect(json.photos).toEqual(page2Photos);
      expect(json.data).toEqual(page2Photos);
      expect(json.pagination).toEqual({
        page: 2,
        limit: 20,
        total: 25,
        totalPages: 2,
      });
      expect(res.headers.get('X-Total-Count')).toBe('25');
      expect(res.headers.get('X-Page')).toBe('2');
      expect(res.headers.get('X-Limit')).toBe('20');
      expect(res.headers.get('X-Total-Pages')).toBe('2');
      expect(mockContentService.getPendingPhotos).toHaveBeenCalledWith({ page: 5, limit: 20 });
    });
  });

  describe('PATCH /api/admin/photos/moderation', () => {
    it('returns 404 if gallery feature is disabled', async () => {
      mockGetAppConfig.mockResolvedValueOnce({
        id: 'default',
        modules: { gallery: false },
      } as any);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'p1', action: 'approve' }),
      });
      const res = await patchModerationQueue(req);
      expect(res.status).toBe(404);
    });

    it('returns 400 if photo ID is missing', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve' }),
      });
      const res = await patchModerationQueue(req);
      expect(res.status).toBe(400);
    });

    it('returns 400 if action/status is missing', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'p1' }),
      });
      const res = await patchModerationQueue(req);
      expect(res.status).toBe(400);
    });

    it('returns 400 if action is invalid', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'p1', action: 'invalid' }),
      });
      const res = await patchModerationQueue(req);
      expect(res.status).toBe(400);
    });

    it('approves photo using id and action', async () => {
      (mockContentService.moderatePhoto as jest.Mock).mockResolvedValueOnce({
        id: 'p1',
        data: { status: 'APPROVED', isVisible: true },
      });

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'p1', action: 'approve' }),
      });
      const res = await patchModerationQueue(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockContentService.moderatePhoto).toHaveBeenCalledWith('p1', 'approve', 'Admin');
      expect(mockRevalidatePath).toHaveBeenCalledWith('/photos');
      expect(mockRevalidatePath).toHaveBeenCalledWith('/photos/slideshow');
    });

    it('forwards inline caption and uploaderName overrides when approving a photo', async () => {
      (mockContentService.moderatePhoto as jest.Mock).mockResolvedValueOnce({
        id: 'p1',
        data: {
          status: 'APPROVED',
          isVisible: true,
          caption: 'Polished Caption',
          uploaderName: 'Cousin Leo',
        },
      });

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'p1',
          action: 'approve',
          caption: 'Polished Caption',
          uploaderName: 'Cousin Leo',
        }),
      });
      const res = await patchModerationQueue(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockContentService.moderatePhoto).toHaveBeenCalledWith('p1', 'approve', 'Admin', {
        caption: 'Polished Caption',
        uploaderName: 'Cousin Leo',
      });
    });

    it('rejects photo using nodeId and status APPROVED/REJECTED', async () => {
      (mockContentService.moderatePhoto as jest.Mock).mockResolvedValueOnce(true);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeId: 'p1', status: 'REJECTED' }),
      });
      const res = await patchModerationQueue(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockContentService.moderatePhoto).toHaveBeenCalledWith('p1', 'reject', 'Admin');
    });
  });

  describe('PATCH /api/admin/photos/[id]', () => {
    it('returns 404 if gallery feature is disabled', async () => {
      mockGetAppConfig.mockResolvedValueOnce({
        id: 'default',
        modules: { gallery: false },
      } as any);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/p1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve' }),
      });
      const res = await patchPhotoById(req, { params: Promise.resolve({ id: 'p1' }) });
      expect(res.status).toBe(404);
    });

    it('returns 400 if action or status is missing', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/p1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const res = await patchPhotoById(req, { params: Promise.resolve({ id: 'p1' }) });
      expect(res.status).toBe(400);
    });

    it('returns 400 if action is invalid in params id route', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/p1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'invalid' }),
      });
      const res = await patchPhotoById(req, { params: Promise.resolve({ id: 'p1' }) });
      expect(res.status).toBe(400);
    });

    it('approves photo via params id', async () => {
      (mockContentService.moderatePhoto as jest.Mock).mockResolvedValueOnce({
        id: 'p1',
        data: { status: 'APPROVED', isVisible: true },
      });

      const req = new NextRequest('http://localhost:3000/api/admin/photos/p1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'approve' }),
      });
      const res = await patchPhotoById(req, { params: Promise.resolve({ id: 'p1' }) });
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockContentService.moderatePhoto).toHaveBeenCalledWith('p1', 'approve', 'Admin');
    });

    it('rejects photo via params id with status property', async () => {
      (mockContentService.moderatePhoto as jest.Mock).mockResolvedValueOnce(true);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/p1', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'REJECTED' }),
      });
      const res = await patchPhotoById(req, { params: Promise.resolve({ id: 'p1' }) });
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockContentService.moderatePhoto).toHaveBeenCalledWith('p1', 'reject', 'Admin');
    });
  });

  describe('POST /api/admin/photos/moderation/batch', () => {
    it('returns 404 if gallery feature is disabled', async () => {
      mockGetAppConfig.mockResolvedValueOnce({
        id: 'default',
        modules: { gallery: false },
      } as any);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['p1', 'p2'], action: 'approve' }),
      });
      const res = await postBatchModeration(req);
      expect(res.status).toBe(404);
    });

    it('returns 400 if photo IDs list is empty', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [], action: 'approve' }),
      });
      const res = await postBatchModeration(req);
      expect(res.status).toBe(400);
    });

    it('returns 400 if batch size exceeds 100', async () => {
      const over100Ids = Array.from({ length: 101 }, (_, i) => `p-${i}`);
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: over100Ids, action: 'approve' }),
      });
      const res = await postBatchModeration(req);
      expect(res.status).toBe(400);
    });

    it('returns 400 if action/status is missing or invalid', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['p1'] }),
      });
      const res = await postBatchModeration(req);
      expect(res.status).toBe(400);
    });

    it('successfully processes batch approval via POST /batch', async () => {
      const mockBatchResult = {
        total: 2,
        succeededCount: 2,
        failedCount: 0,
        results: [
          { id: 'p1', success: true, action: 'approve', data: { id: 'p1', status: 'APPROVED' } },
          { id: 'p2', success: true, action: 'approve', data: { id: 'p2', status: 'APPROVED' } },
        ],
      };
      (mockContentService.moderatePhotosBatch as jest.Mock).mockResolvedValueOnce(mockBatchResult);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['p1', 'p2'], action: 'approve' }),
      });
      const res = await postBatchModeration(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.succeededCount).toBe(2);
      expect(json.failedCount).toBe(0);
      expect(json.results).toEqual(mockBatchResult.results);
      expect(mockContentService.moderatePhotosBatch).toHaveBeenCalledWith(['p1', 'p2'], 'approve', 'Admin');
    });

    it('successfully processes batch rejection via PATCH /moderation with array ids', async () => {
      const mockBatchResult = {
        total: 2,
        succeededCount: 2,
        failedCount: 0,
        results: [
          { id: 'p1', success: true, action: 'reject', data: { id: 'p1', deleted: true } },
          { id: 'p2', success: true, action: 'reject', data: { id: 'p2', deleted: true } },
        ],
      };
      (mockContentService.moderatePhotosBatch as jest.Mock).mockResolvedValueOnce(mockBatchResult);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['p1', 'p2'], action: 'reject' }),
      });
      const res = await patchModerationQueue(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.succeededCount).toBe(2);
      expect(mockContentService.moderatePhotosBatch).toHaveBeenCalledWith(['p1', 'p2'], 'reject', 'Admin');
    });

    it('returns 400 for invalid JSON in batch request', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'invalid-json',
      });
      const res = await postBatchModeration(req);
      expect(res.status).toBe(400);
    });

    it('supports photoIds and status properties in batch endpoint', async () => {
      const mockBatchResult = {
        total: 1,
        succeededCount: 1,
        failedCount: 0,
        results: [{ id: 'p1', success: true, action: 'approve' }],
      };
      (mockContentService.moderatePhotosBatch as jest.Mock).mockResolvedValueOnce(mockBatchResult);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photoIds: ['p1'], status: 'APPROVED' }),
      });
      const res = await postBatchModeration(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockContentService.moderatePhotosBatch).toHaveBeenCalledWith(['p1'], 'approve', 'Admin');
    });

    it('supports nodeIds in batch endpoint', async () => {
      const mockBatchResult = {
        total: 1,
        succeededCount: 1,
        failedCount: 0,
        results: [{ id: 'p1', success: true, action: 'reject' }],
      };
      (mockContentService.moderatePhotosBatch as jest.Mock).mockResolvedValueOnce(mockBatchResult);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeIds: ['p1'], status: 'REJECTED' }),
      });
      const res = await postBatchModeration(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockContentService.moderatePhotosBatch).toHaveBeenCalledWith(['p1'], 'reject', 'Admin');
    });

    it('returns 400 when invalid action is supplied to moderation queue with batch array', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['p1'], action: 'invalid_action' }),
      });
      const res = await patchModerationQueue(req);
      expect(res.status).toBe(400);
    });

    it('returns 400 when batch array on moderation route exceeds 100 items', async () => {
      const over100 = Array.from({ length: 101 }, (_, i) => `p-${i}`);
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: over100, action: 'approve' }),
      });
      const res = await patchModerationQueue(req);
      expect(res.status).toBe(400);
    });

    it('returns 400 when empty batch array is supplied to moderation route', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [], action: 'approve' }),
      });
      const res = await patchModerationQueue(req);
      expect(res.status).toBe(400);
    });

    it('returns 400 when action and status are missing on moderation route batch payload', async () => {
      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['p1'] }),
      });
      const res = await patchModerationQueue(req);
      expect(res.status).toBe(400);
    });

    it('supports photoIds and status on moderation route batch payload', async () => {
      const mockBatchResult = {
        total: 2,
        succeededCount: 2,
        failedCount: 0,
        results: [
          { id: 'p1', success: true, action: 'approve' },
          { id: 'p2', success: true, action: 'approve' },
        ],
      };
      (mockContentService.moderatePhotosBatch as jest.Mock).mockResolvedValueOnce(mockBatchResult);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photoIds: ['p1', 'p2'], status: 'APPROVED' }),
      });
      const res = await patchModerationQueue(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.succeededCount).toBe(2);
      expect(mockContentService.moderatePhotosBatch).toHaveBeenCalledWith(['p1', 'p2'], 'approve', 'Admin');
    });

    it('returns 200 with ordered per-item results and accurate counts on mixed valid and missing IDs', async () => {
      const mixedBatchResult = {
        total: 3,
        succeededCount: 2,
        failedCount: 1,
        results: [
          { id: 'p-valid-1', success: true, action: 'reject' as const, data: { id: 'p-valid-1', deleted: true, status: 'REJECTED' as const } },
          { id: 'p-missing', success: false, action: 'reject' as const, error: 'Photo node with ID p-missing not found' },
          { id: 'p-valid-2', success: true, action: 'reject' as const, data: { id: 'p-valid-2', deleted: true, status: 'REJECTED' as const } },
        ],
      };
      (mockContentService.moderatePhotosBatch as jest.Mock).mockResolvedValueOnce(mixedBatchResult);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: ['p-valid-1', 'p-missing', 'p-valid-2'], action: 'reject' }),
      });
      const res = await postBatchModeration(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(json.total).toBe(3);
      expect(json.succeededCount).toBe(2);
      expect(json.failedCount).toBe(1);
      expect(json.results).toEqual(mixedBatchResult.results);
    });

    it('forwards pendingEdits per-photo caption and uploaderName overrides on batch approval', async () => {
      const batchEdits = {
        p1: { caption: 'First Dance Sparklers', uploaderName: 'Aunt Clara' },
        p2: { caption: 'Table 4 Toast', uploaderName: 'Uncle Joe' },
      };
      const mockBatchResult = {
        total: 2,
        succeededCount: 2,
        failedCount: 0,
        results: [
          {
            id: 'p1',
            success: true,
            action: 'approve' as const,
            data: { id: 'p1', status: 'APPROVED' as const },
          },
          {
            id: 'p2',
            success: true,
            action: 'approve' as const,
            data: { id: 'p2', status: 'APPROVED' as const },
          },
        ],
      };
      (mockContentService.moderatePhotosBatch as jest.Mock).mockResolvedValueOnce(mockBatchResult);

      const req = new NextRequest('http://localhost:3000/api/admin/photos/moderation/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: ['p1', 'p2'],
          action: 'approve',
          pendingEdits: batchEdits,
        }),
      });
      const res = await postBatchModeration(req);
      const json = await res.json();

      expect(res.status).toBe(200);
      expect(json.success).toBe(true);
      expect(mockContentService.moderatePhotosBatch).toHaveBeenCalledWith(
        ['p1', 'p2'],
        'approve',
        'Admin',
        batchEdits
      );
      expect(mockRevalidatePath).toHaveBeenCalledWith('/photos');
      expect(mockRevalidatePath).toHaveBeenCalledWith('/photos/slideshow');
    });
  });
});
