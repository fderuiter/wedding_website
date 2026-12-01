import { ApiClient, ApiError, getResponsePaginationMeta } from '../apiClient';
import { apiClient as adminApiClient } from '@/features/admin';

describe('ApiClient pagination header metadata', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('exposes X-Total-Count and pagination headers via getWithMeta and getResponsePaginationMeta while preserving plain array semantics on get()', async () => {
    const mockHeaders = new Headers({
      'Content-Type': 'application/json',
      'X-Total-Count': '122',
      'X-Page': '1',
      'X-Limit': '1000',
      'X-Total-Pages': '1',
      'X-Has-Next-Page': 'false',
      'X-Has-Prev-Page': 'false',
      'X-Next-Cursor': 'inv-122',
    });

    global.fetch = jest.fn().mockImplementation(async () => ({
      ok: true,
      status: 200,
      headers: mockHeaders,
      text: async () =>
        JSON.stringify({
          success: true,
          data: [
            { id: 'inv-1', guestName: 'Household 1' },
            { id: 'inv-122', guestName: 'Household 122' },
          ],
        }),
    })) as unknown as typeof fetch;

    const client = new ApiClient();

    const items = await client.get<Array<{ id: string; guestName: string }>>(
      '/api/admin/invitation-codes?limit=1000'
    );
    expect(Array.isArray(items)).toBe(true);
    expect(items).toEqual([
      { id: 'inv-1', guestName: 'Household 1' },
      { id: 'inv-122', guestName: 'Household 122' },
    ]);
    expect(Object.keys(items)).toEqual(['0', '1']);

    const attachedMeta = getResponsePaginationMeta(items);
    expect(attachedMeta).toEqual({
      totalCount: 122,
      page: 1,
      limit: 1000,
      totalPages: 1,
      hasNextPage: false,
      hasPrevPage: false,
      nextCursor: 'inv-122',
    });

    const withMeta = await client.getWithMeta<Array<{ id: string; guestName: string }>>(
      '/api/admin/invitation-codes?limit=1000'
    );
    expect(withMeta.data).toEqual(items);
    expect(withMeta.meta.totalCount).toBe(122);
    expect(withMeta.meta.limit).toBe(1000);
  });
});

describe('ApiClient subpath resolution', () => {
  const originalBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
  const originalFetch = global.fetch;

  afterEach(() => {
    if (originalBasePath === undefined) {
      delete process.env.NEXT_PUBLIC_BASE_PATH;
    } else {
      process.env.NEXT_PUBLIC_BASE_PATH = originalBasePath;
    }
    global.fetch = originalFetch;
  });

  it('prepends NEXT_PUBLIC_BASE_PATH to root-relative API requests without double-prefixing', async () => {
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ success: true, data: { ok: true } }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = new ApiClient();
    await client.get('/api/registry');
    await client.post('/wedding_website/demo/api/registry', { amount: 50 });
    await client.get('https://api.example.com/health');

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/wedding_website/demo/api/registry',
      expect.objectContaining({ method: 'GET' })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/wedding_website/demo/api/registry',
      expect.objectContaining({ method: 'POST' })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      'https://api.example.com/health',
      expect.objectContaining({ method: 'GET' })
    );
  });
});

describe('ApiClient 401 unauthorized redirect guarding', () => {
  const originalBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
  const originalFetch = global.fetch;
  const globalWithWindow = globalThis as unknown as {
    window?: unknown;
    localStorage?: unknown;
  };
  const originalWindow = globalWithWindow.window;
  const originalLocalStorage = globalWithWindow.localStorage;

  afterEach(() => {
    if (originalBasePath === undefined) {
      delete process.env.NEXT_PUBLIC_BASE_PATH;
    } else {
      process.env.NEXT_PUBLIC_BASE_PATH = originalBasePath;
    }
    global.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete globalWithWindow.window;
    } else {
      globalWithWindow.window = originalWindow;
    }
    if (originalLocalStorage === undefined) {
      delete globalWithWindow.localStorage;
    } else {
      globalWithWindow.localStorage = originalLocalStorage;
    }
  });

  it('invokes onUnauthorized on 401 by default and skips it when skipAuthRedirect is true without leaking skipAuthRedirect to fetch', async () => {
    const onUnauthorized = jest.fn();
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ error: 'Invalid password.' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const client = new ApiClient({ onUnauthorized });

    await expect(
      client.post('/api/admin/login', { password: 'bad' }, { skipAuthRedirect: true })
    ).rejects.toMatchObject({
      statusCode: 401,
      message: 'Invalid password.',
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][1]).not.toHaveProperty('skipAuthRedirect');

    await expect(client.get('/api/admin/settings')).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);

    const suppressedClient = new ApiClient({ onUnauthorized, skipAuthRedirect: true });
    await expect(suppressedClient.get('/api/admin/settings')).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('redirects protected /admin/dashboard callers on 401 while skipping reload loops on /admin/login and subpath trailing slashes', async () => {
    const assignMock = jest.fn();
    const dispatchEventMock = jest.fn();
    const removeItemMock = jest.fn();

    const mockLocation = {
      origin: 'https://wedding.example.com',
      pathname: '/admin/dashboard/guests',
      assign: assignMock,
    };
    globalWithWindow.localStorage = { removeItem: removeItemMock };
    globalWithWindow.window = {
      location: mockLocation,
      dispatchEvent: dispatchEventMock,
    };

    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({ error: 'Unauthorized' }),
    }) as unknown as typeof fetch;

    // 1. Protected dashboard route clears session and redirects to /admin/login
    await expect(adminApiClient.get('/api/admin/invitation-codes')).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(removeItemMock).toHaveBeenCalledWith('isAdminLoggedIn');
    expect(dispatchEventMock).toHaveBeenCalledTimes(1);
    expect(assignMock).toHaveBeenCalledWith('https://wedding.example.com/admin/login');

    assignMock.mockClear();

    // 2. Root /admin/login and /admin/login/ skip reload loops even without skipAuthRedirect
    mockLocation.pathname = '/admin/login';
    await expect(adminApiClient.post('/api/admin/login', { password: 'wrong' })).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(assignMock).not.toHaveBeenCalled();

    mockLocation.pathname = '/admin/login/';
    await expect(adminApiClient.post('/api/admin/login', { password: 'wrong' })).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(assignMock).not.toHaveBeenCalled();

    // 3. Static demo subpath with trailing slash (/wedding_website/demo/admin/login/) also skips reload loops
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';
    mockLocation.pathname = '/wedding_website/demo/admin/login/';
    await expect(adminApiClient.post('/api/admin/login', { password: 'wrong' })).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(assignMock).not.toHaveBeenCalled();

    // 4. Protected subpath dashboard route redirects to subpath /admin/login
    mockLocation.pathname = '/wedding_website/demo/admin/dashboard/';
    await expect(adminApiClient.get('/api/admin/settings')).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(assignMock).toHaveBeenCalledWith(
      'https://wedding.example.com/wedding_website/demo/admin/login'
    );
  });
});
