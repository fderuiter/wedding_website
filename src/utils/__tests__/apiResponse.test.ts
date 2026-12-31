/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import { apiData, apiJson, getApiResponseMeta } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';

describe('apiResponse helpers (apiJson & apiData)', () => {
  beforeEach(() => {
    resetRateLimitsForTesting();
  });

  test('apiData wraps bare payloads into { success: true, data } and tags the response in the WeakMap', async () => {
    const res = apiData({ id: 'item-1', items: [1, 2, 3] });

    expect(res.status).toBe(200);
    expect(getApiResponseMeta(res)).toEqual({});
    await expect(res.json()).resolves.toEqual({
      success: true,
      data: { id: 'item-1', items: [1, 2, 3] },
    });
  });

  test('apiData handles array, primitive, and null payloads', async () => {
    const arrayRes = apiData([{ id: '1' }, { id: '2' }]);
    const nullRes = apiData(null);

    expect(getApiResponseMeta(arrayRes)).toBeDefined();
    expect(getApiResponseMeta(nullRes)).toBeDefined();

    await expect(arrayRes.json()).resolves.toEqual({
      success: true,
      data: [{ id: '1' }, { id: '2' }],
    });
    await expect(nullRes.json()).resolves.toEqual({
      success: true,
      data: null,
    });
  });

  test('apiData preserves custom status, headers, and skipAuthLockout metadata', async () => {
    const res = apiData(
      { created: true },
      {
        status: 201,
        headers: {
          'X-Custom-Trace': 'trace-123',
          'Cache-Control': 'private, max-age=60',
        },
        skipAuthLockout: true,
      }
    );

    expect(res.status).toBe(201);
    expect(res.headers.get('X-Custom-Trace')).toBe('trace-123');
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=60');
    expect(getApiResponseMeta(res)).toEqual({ skipAuthLockout: true });
    await expect(res.json()).resolves.toEqual({
      success: true,
      data: { created: true },
    });
  });

  test('apiData passes through withApiMiddleware with zero response.json() calls while preserving custom headers and Set-Cookie', async () => {
    let jsonSpy: jest.SpyInstance | undefined;

    const handler = withApiMiddleware(async () => {
      const res = apiData(
        { guestName: 'Jordan', valid: true },
        {
          status: 201,
          headers: {
            'X-Request-Id': 'req-42',
          },
        }
      );
      res.cookies.set('guest_invite', 'signed-token');
      jsonSpy = jest.spyOn(res, 'json');
      return res;
    });

    const req = new NextRequest('http://localhost/api/registry/validate-code', {
      method: 'POST',
    });
    const res = await handler(req, {});

    expect(res.status).toBe(201);
    expect(jsonSpy).not.toHaveBeenCalled();
    expect(res.headers.get('x-api-version')).toBe('v2');
    expect(res.headers.get('X-Request-Id')).toBe('req-42');
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('Vary')).toBe('Cookie');
    expect(res.headers.get('set-cookie') || '').toContain('guest_invite=signed-token');

    const body = await res.json();
    expect(body).toEqual({
      success: true,
      data: { guestName: 'Jordan', valid: true },
    });
  });

  test('apiData preserves explicit Cache-Control header inside withApiMiddleware when no Set-Cookie is emitted', async () => {
    let jsonSpy: jest.SpyInstance | undefined;

    const handler = withApiMiddleware(async () => {
      const res = apiData(
        { forecast: 'sunny' },
        {
          headers: {
            'Cache-Control': 'private, max-age=1800',
            Vary: 'Cookie',
          },
        }
      );
      jsonSpy = jest.spyOn(res, 'json');
      return res;
    });

    const req = new NextRequest('http://localhost/api/weather');
    const res = await handler(req, {});

    expect(res.status).toBe(200);
    expect(jsonSpy).not.toHaveBeenCalled();
    expect(res.headers.get('x-api-version')).toBe('v2');
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=1800');
    expect(res.headers.get('Vary')).toBe('Cookie');
    await expect(res.json()).resolves.toEqual({
      success: true,
      data: { forecast: 'sunny' },
    });
  });

  test('apiJson and apiData both tag responses identically for middleware passthrough', () => {
    const jsonRes = apiJson({ success: true, count: 1 });
    const dataRes = apiData({ count: 1 });

    expect(getApiResponseMeta(jsonRes)).toBeDefined();
    expect(getApiResponseMeta(dataRes)).toBeDefined();
  });
});
