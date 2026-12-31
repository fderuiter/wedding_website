/** @jest-environment node */

import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { getEntityService } from '@/features/admin';
import { ContentNodeAdminService } from '@/features/content';
import { signAdminToken } from '@/core/auth/auth.server';

jest.mock('@/features/admin', () => ({
  ...jest.requireActual('@/features/admin'),
  getEntityService: jest.fn(),
}));

describe('GET /api/admin/[entity] - Server-Side Pagination', () => {
  let mockService: {
    findMany: jest.Mock;
    count: jest.Mock;
  };
  let adminAuthCookie: string;

  beforeAll(async () => {
    process.env.ADMIN_PASSWORD =
      'scrypt:8R6mvU36W2Cqp3C8vq+r1g==:XlhFCFplIJUauzo9FzPUPVgA5458RRwbTpQtFCRWjoLN4AI6VCH76jOksMQdQX/5f45ALowp67Xxo58mFrcb3g==';
    const token = await signAdminToken({ isAdmin: true, iat: Date.now() });
    adminAuthCookie = `admin_auth=${token}`;
  });

  beforeEach(() => {
    jest.clearAllMocks();

    mockService = {
      findMany: jest.fn(),
      count: jest.fn(),
    };

    (getEntityService as jest.Mock).mockResolvedValue({
      service: mockService,
    });
  });

  const createRequest = (url: string) => {
    return new NextRequest(url, {
      method: 'GET',
      headers: {
        cookie: adminAuthCookie,
      },
    });
  };

  it('returns 404 when entity is not found', async () => {
    (getEntityService as jest.Mock).mockResolvedValue(null);

    const req = createRequest('http://localhost/api/admin/unknown-entity');
    const res = await GET(req, { params: Promise.resolve({ entity: 'unknown-entity' }) });

    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toBe('Entity not found');
  });

  describe('Default pagination (omitted parameters)', () => {
    it('applies default limit of 50 and skip of 0, returning pagination headers', async () => {
      const records = Array.from({ length: 50 }, (_, i) => ({ id: `rec-${i + 1}`, name: `Item ${i + 1}` }));
      mockService.count.mockResolvedValue(120);
      mockService.findMany.mockResolvedValue(records);

      const req = createRequest('http://localhost/api/admin/invitation-codes');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(200);
      expect(mockService.findMany).toHaveBeenCalledWith({
        take: 50,
        skip: 0,
        orderBy: { createdAt: 'desc' },
      });
      expect(mockService.count).toHaveBeenCalled();

      // Headers verification
      expect(res.headers.get('X-Total-Count')).toBe('120');
      expect(res.headers.get('X-Page')).toBe('1');
      expect(res.headers.get('X-Limit')).toBe('50');
      expect(res.headers.get('X-Total-Pages')).toBe('3');
      expect(res.headers.get('X-Per-Page')).toBe('50');
      expect(res.headers.get('X-Current-Page')).toBe('1');
      expect(res.headers.get('X-Has-Next-Page')).toBe('true');
      expect(res.headers.get('X-Has-Prev-Page')).toBe('false');
      expect(res.headers.get('X-Next-Cursor')).toBe('rec-50');

      // Body verification: keeps standard JSON response format
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data).toHaveLength(50);
      expect(body.data[0].id).toBe('rec-1');
    });
  });

  describe('Limit capping', () => {
    it('clamps limit above 100 down to 100 items for standard entities', async () => {
      const records = Array.from({ length: 100 }, (_, i) => ({ id: `rec-${i + 1}` }));
      mockService.count.mockResolvedValue(250);
      mockService.findMany.mockResolvedValue(records);

      const req = createRequest('http://localhost/api/admin/registry-items?limit=500');
      const res = await GET(req, { params: Promise.resolve({ entity: 'registry-items' }) });

      expect(res.status).toBe(200);
      expect(mockService.findMany).toHaveBeenCalledWith({
        take: 100,
        skip: 0,
        orderBy: { createdAt: 'desc' },
      });
      expect(res.headers.get('X-Limit')).toBe('100');
      expect(res.headers.get('X-Total-Pages')).toBe('3');
    });

    it('supports limit up to 1000 for invitation-codes and clamps values above 1000', async () => {
      const records = Array.from({ length: 122 }, (_, i) => ({ id: `inv-${i + 1}` }));
      mockService.count.mockResolvedValue(122);
      mockService.findMany.mockResolvedValue(records);

      const req = createRequest('http://localhost/api/admin/invitation-codes?limit=1000');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(200);
      expect(mockService.findMany).toHaveBeenCalledWith({
        take: 1000,
        skip: 0,
        orderBy: { createdAt: 'desc' },
      });
      expect(res.headers.get('X-Total-Count')).toBe('122');
      expect(res.headers.get('X-Limit')).toBe('1000');
      expect(res.headers.get('X-Total-Pages')).toBe('1');

      mockService.findMany.mockClear();
      const clampedReq = createRequest('http://localhost/api/admin/invitation-codes?limit=2500');
      const clampedRes = await GET(clampedReq, {
        params: Promise.resolve({ entity: 'invitation-codes' }),
      });

      expect(clampedRes.status).toBe(200);
      expect(mockService.findMany).toHaveBeenCalledWith({
        take: 1000,
        skip: 0,
        orderBy: { createdAt: 'desc' },
      });
      expect(clampedRes.headers.get('X-Limit')).toBe('1000');
    });
  });

  describe('Invalid parameter rejection (HTTP 400)', () => {
    it('rejects negative page parameter with HTTP 400', async () => {
      const req = createRequest('http://localhost/api/admin/invitation-codes?page=-1');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid page parameter');
      expect(mockService.findMany).not.toHaveBeenCalled();
    });

    it('rejects page=0 with HTTP 400', async () => {
      const req = createRequest('http://localhost/api/admin/invitation-codes?page=0');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid page parameter');
    });

    it('rejects non-numeric page parameter with HTTP 400', async () => {
      const req = createRequest('http://localhost/api/admin/invitation-codes?page=abc');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid page parameter');
    });

    it('rejects negative limit parameter with HTTP 400', async () => {
      const req = createRequest('http://localhost/api/admin/invitation-codes?limit=-5');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid limit parameter');
    });

    it('rejects limit=0 with HTTP 400', async () => {
      const req = createRequest('http://localhost/api/admin/invitation-codes?limit=0');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid limit parameter');
    });

    it('rejects non-numeric limit parameter with HTTP 400', async () => {
      const req = createRequest('http://localhost/api/admin/invitation-codes?limit=invalid');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid limit parameter');
    });

    it('rejects negative skip parameter with HTTP 400', async () => {
      const req = createRequest('http://localhost/api/admin/invitation-codes?skip=-10');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid skip parameter');
    });
  });

  describe('Offset pagination', () => {
    it('applies page and limit to calculate skip correctly', async () => {
      mockService.count.mockResolvedValue(100);
      mockService.findMany.mockResolvedValue([{ id: 'rec-21' }, { id: 'rec-22' }]);

      const req = createRequest('http://localhost/api/admin/invitation-codes?page=3&limit=10');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(200);
      expect(mockService.findMany).toHaveBeenCalledWith({
        take: 10,
        skip: 20, // (3 - 1) * 10
        orderBy: { createdAt: 'desc' },
      });

      expect(res.headers.get('X-Total-Count')).toBe('100');
      expect(res.headers.get('X-Page')).toBe('3');
      expect(res.headers.get('X-Limit')).toBe('10');
      expect(res.headers.get('X-Total-Pages')).toBe('10');
      expect(res.headers.get('X-Has-Next-Page')).toBe('true');
      expect(res.headers.get('X-Has-Prev-Page')).toBe('true');
    });
  });

  describe('Cursor navigation', () => {
    it('applies cursor parameter and defaults skip to 1', async () => {
      mockService.count.mockResolvedValue(50);
      mockService.findMany.mockResolvedValue([{ id: 'rec-6' }, { id: 'rec-7' }]);

      const req = createRequest('http://localhost/api/admin/invitation-codes?cursor=rec-5&limit=2');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(200);
      expect(mockService.findMany).toHaveBeenCalledWith({
        take: 2,
        skip: 1,
        cursor: { id: 'rec-5' },
        orderBy: { createdAt: 'desc' },
      });
      expect(res.headers.get('X-Next-Cursor')).toBe('rec-7');
    });

    it('respects explicit skip alongside cursor', async () => {
      mockService.count.mockResolvedValue(50);
      mockService.findMany.mockResolvedValue([{ id: 'rec-5' }]);

      const req = createRequest('http://localhost/api/admin/invitation-codes?cursor=rec-5&skip=0&limit=1');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(200);
      expect(mockService.findMany).toHaveBeenCalledWith({
        take: 1,
        skip: 0,
        cursor: { id: 'rec-5' },
        orderBy: { createdAt: 'desc' },
      });
    });
  });

  describe('Custom sort parameters', () => {
    it('passes custom orderBy and orderDir to service for valid entity fields', async () => {
      mockService.count.mockResolvedValue(10);
      mockService.findMany.mockResolvedValue([]);

      const req = createRequest('http://localhost/api/admin/invitation-codes?orderBy=guestName&orderDir=asc');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(200);
      expect(mockService.findMany).toHaveBeenCalledWith({
        take: 50,
        skip: 0,
        orderBy: { guestName: 'asc' },
      });
    });

    it.each([
      { entity: 'seating-tables', orderBy: 'id' },
      { entity: 'invitation-codes', orderBy: 'code' },
      { entity: 'external-registries', orderBy: 'displayOrder' },
      { entity: 'registry-items', orderBy: 'displayOrder' },
    ])('returns HTTP 200 for existing caller sort $entity?orderBy=$orderBy', async ({ entity, orderBy }) => {
      mockService.count.mockResolvedValue(2);
      mockService.findMany.mockResolvedValue([{ id: 'rec-1' }]);

      const req = createRequest(`http://localhost/api/admin/${entity}?orderBy=${orderBy}&orderDir=asc`);
      const res = await GET(req, { params: Promise.resolve({ entity }) });

      expect(res.status).toBe(200);
      expect(mockService.findMany).toHaveBeenCalledWith({
        take: 50,
        skip: 0,
        orderBy: { [orderBy]: 'asc' },
      });
      expect(mockService.count).toHaveBeenCalled();
    });

    it('uses serviceData.allowedOrderByFields when provided on the registration', async () => {
      mockService.count.mockResolvedValue(1);
      mockService.findMany.mockResolvedValue([{ id: 'rec-1' }]);
      (getEntityService as jest.Mock).mockResolvedValue({
        service: mockService,
        allowedOrderByFields: new Set(['id']),
      });

      const okReq = createRequest('http://localhost/api/admin/invitation-codes?orderBy=id');
      const okRes = await GET(okReq, { params: Promise.resolve({ entity: 'invitation-codes' }) });
      expect(okRes.status).toBe(200);

      mockService.findMany.mockClear();
      mockService.count.mockClear();

      const badReq = createRequest('http://localhost/api/admin/invitation-codes?orderBy=guestName');
      const badRes = await GET(badReq, { params: Promise.resolve({ entity: 'invitation-codes' }) });
      expect(badRes.status).toBe(400);
      expect(mockService.findMany).not.toHaveBeenCalled();
      expect(mockService.count).not.toHaveBeenCalled();
    });

    it.each([
      { label: 'unknown column', entity: 'invitation-codes', query: 'orderBy=nonExistentColumn' },
      { label: 'cross-entity column', entity: 'invitation-codes', query: 'orderBy=displayOrder' },
      { label: 'cross-entity column on content-nodes', entity: 'content-nodes', query: 'orderBy=guestName' },
      { label: 'relation name (members)', entity: 'invitation-codes', query: 'orderBy=members' },
      { label: 'relation name (table)', entity: 'invitation-codes', query: 'orderBy=table' },
      { label: 'relation name (contributors)', entity: 'registry-items', query: 'orderBy=contributors' },
      { label: 'internal security field (sessionVersion)', entity: 'invitation-codes', query: 'orderBy=sessionVersion' },
      { label: 'Json field (extraFields)', entity: 'invitation-codes', query: 'orderBy=extraFields' },
      { label: 'array field (partyTags)', entity: 'invitation-codes', query: 'orderBy=partyTags' },
      { label: 'empty orderBy', entity: 'invitation-codes', query: 'orderBy=' },
      { label: 'whitespace orderBy', entity: 'invitation-codes', query: 'orderBy=%20%20%20' },
      { label: 'prototype key (constructor)', entity: 'invitation-codes', query: 'orderBy=constructor' },
      { label: 'prototype key (__proto__)', entity: 'invitation-codes', query: 'orderBy=__proto__' },
      { label: 'prototype key (toString)', entity: 'invitation-codes', query: 'orderBy=toString' },
    ])('rejects $label with HTTP 400 without calling findMany or count', async ({ entity, query }) => {
      const req = createRequest(`http://localhost/api/admin/${entity}?${query}`);
      const res = await GET(req, { params: Promise.resolve({ entity }) });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.success).toBe(false);
      expect(json.error).toBe('Invalid orderBy parameter');
      expect(mockService.findMany).not.toHaveBeenCalled();
      expect(mockService.count).not.toHaveBeenCalled();
    });
  });

  describe('Empty result set', () => {
    it('handles zero total items gracefully with valid pagination headers', async () => {
      mockService.count.mockResolvedValue(0);
      mockService.findMany.mockResolvedValue([]);

      const req = createRequest('http://localhost/api/admin/invitation-codes');
      const res = await GET(req, { params: Promise.resolve({ entity: 'invitation-codes' }) });

      expect(res.status).toBe(200);
      expect(res.headers.get('X-Total-Count')).toBe('0');
      expect(res.headers.get('X-Total-Pages')).toBe('0');
      expect(res.headers.get('X-Page')).toBe('1');
      expect(res.headers.get('X-Limit')).toBe('50');
      expect(res.headers.get('X-Has-Next-Page')).toBe('false');
      expect(res.headers.get('X-Has-Prev-Page')).toBe('false');
      expect(res.headers.get('X-Next-Cursor')).toBeNull();

      const body = await res.json();
      expect(body).toEqual({
        success: true,
        data: [],
      });
    });
  });

  describe('POST /api/admin/content-nodes Photo URL path guards', () => {
    it('returns HTTP 400 when a Photo node specifies parent or percent-encoded traversal URL', async () => {
      const realService = new ContentNodeAdminService();
      jest
        .spyOn(realService.repo, 'transaction')
        .mockImplementation(async (fn) => fn(realService.repo));
      const createSpy = jest.spyOn(realService.repo, 'create');

      (getEntityService as jest.Mock).mockResolvedValue({
        service: realService,
      });

      for (const badUrl of ['/../canary-outside-public.txt', '/%2e%2e/canary-outside-public.txt']) {
        const req = new NextRequest('http://localhost/api/admin/content-nodes', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: adminAuthCookie,
          },
          body: JSON.stringify({
            type: 'Photo',
            tags: ['gallery'],
            data: { url: badUrl, status: 'PENDING', isVisible: false },
          }),
        });

        const res = await POST(req, { params: Promise.resolve({ entity: 'content-nodes' }) });
        expect(res.status).toBe(400);
      }

      expect(createSpy).not.toHaveBeenCalled();
    });
  });
});
