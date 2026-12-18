import { installStaticDemoFetchRouter } from '../runtime';
import { createDemoStore } from '../store';
import { isStaticDemoAdminDashboardRoute } from '../url';

describe('isStaticDemoAdminDashboardRoute', () => {
  it('matches /admin/dashboard and nested dashboard routes with or without base paths', () => {
    expect(isStaticDemoAdminDashboardRoute('/admin/dashboard')).toBe(true);
    expect(isStaticDemoAdminDashboardRoute('/admin/dashboard/')).toBe(true);
    expect(isStaticDemoAdminDashboardRoute('/admin/dashboard/seating-chart')).toBe(true);
    expect(isStaticDemoAdminDashboardRoute('/admin/dashboard/seating-chart/')).toBe(true);
    expect(isStaticDemoAdminDashboardRoute('/demo/admin/dashboard/')).toBe(true);
    expect(
      isStaticDemoAdminDashboardRoute('/demo/admin/dashboard/seating-chart/', '/demo'),
    ).toBe(true);
    expect(
      isStaticDemoAdminDashboardRoute(
        '/wedding_website/demo/admin/dashboard/',
        '/wedding_website/demo',
      ),
    ).toBe(true);
    expect(
      isStaticDemoAdminDashboardRoute(
        '/wedding_website/demo/admin/dashboard/seating-chart/?tab=tables',
      ),
    ).toBe(true);
  });

  it('rejects non-dashboard admin routes, public routes, and partial prefix matches', () => {
    expect(isStaticDemoAdminDashboardRoute('')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/registry')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/guest')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/heart')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/admin')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/admin/login')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/demo/admin/login/')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/demo/admin/setup/')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/admin/dashboard-other')).toBe(false);
    expect(isStaticDemoAdminDashboardRoute('/demo/admin/dashboard-other/')).toBe(false);
  });
});

describe('installStaticDemoFetchRouter route-aware admin bootstrap', () => {
  beforeEach(() => {
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    localStorage.clear();
    window.history.pushState({}, '', '/');
  });

  afterEach(() => {
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    localStorage.clear();
    window.history.pushState({}, '', '/');
  });

  it('initializes guest persona on public routes', () => {
    window.history.pushState({}, '', '/registry');
    const store = installStaticDemoFetchRouter();
    expect(store).not.toBeNull();
    expect(store?.getSnapshot().persona).toBe('guest');
    expect(store?.getSnapshot().isAdminAuthenticated).toBe(false);
    expect(localStorage.getItem('isAdminLoggedIn')).toBeNull();
  });

  it('bootstraps admin persona on cold /demo/admin/dashboard/ deep links and allows registry admin requests', async () => {
    window.history.pushState({}, '', '/demo/admin/dashboard/');
    const store = installStaticDemoFetchRouter({ basePath: '/demo' });
    expect(store).not.toBeNull();
    expect(store?.getSnapshot().persona).toBe('admin');
    expect(store?.getSnapshot().isAdminAuthenticated).toBe(true);
    expect(localStorage.getItem('isAdminLoggedIn')).toBe('true');

    // Add a hidden store and verify POST returns 201 and GET with includeHidden=true returns it
    const createRes = await window.fetch('/demo/api/registry/stores', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Hidden Showcase Store',
        url: 'https://example.com/registry',
        isVisible: false,
      }),
    });
    expect(createRes.status).toBe(201);

    const listRes = await window.fetch('/demo/api/registry/stores?includeHidden=true');
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      data?: { stores?: Array<{ name: string; isVisible: boolean }> };
      stores?: Array<{ name: string; isVisible: boolean }>;
    };
    const stores = listBody.data?.stores ?? listBody.stores;
    expect(stores).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Hidden Showcase Store',
          isVisible: false,
        }),
      ]),
    );
  });

  it('bootstraps admin persona on cold /demo/admin/dashboard/seating-chart/ deep links', () => {
    window.history.pushState({}, '', '/demo/admin/dashboard/seating-chart/');
    const store = installStaticDemoFetchRouter({ basePath: '/demo' });
    expect(store?.getSnapshot().persona).toBe('admin');
    expect(store?.getSnapshot().isAdminAuthenticated).toBe(true);
  });

  it('promotes a returning stored guest snapshot to admin when loading /demo/admin/dashboard/', () => {
    // Seed a returning visitor snapshot saved as guest in localStorage
    const guestStore = createDemoStore({
      syncAdminLocalStorage: true,
      initialPersona: 'guest',
    });
    expect(guestStore.getSnapshot().persona).toBe('guest');
    expect(guestStore.getSnapshot().isAdminAuthenticated).toBe(false);

    window.history.pushState({}, '', '/demo/admin/dashboard/');
    const store = installStaticDemoFetchRouter({ basePath: '/demo' });
    expect(store?.getSnapshot().persona).toBe('admin');
    expect(store?.getSnapshot().isAdminAuthenticated).toBe(true);
    expect(localStorage.getItem('isAdminLoggedIn')).toBe('true');
  });
});
