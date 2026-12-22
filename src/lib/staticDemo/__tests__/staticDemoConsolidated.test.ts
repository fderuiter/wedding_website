import type { Pool } from 'pg';
import * as noopRuntime from '@/lib/staticDemo/runtime.noop';
import * as noopDemoContext from '@/components/demo/DemoContext.noop';
import * as noopDemoToolbar from '@/components/demo/DemoToolbar.noop';
import * as noopDemoSetupSlot from '@/components/demo/DemoSetupSlot.noop';
import { getBasePath, getPortalBaseUrl, withBasePath } from '@/lib/basePath';
import { createDemoStore } from '../store';
import { createStaticDemoRouter } from '../router';
import {
  findStaticDemoGuestByCode,
  installStaticDemoFetchRouter,
  isStaticDemoAdminSession,
  isStaticDemoRuntimeActive,
  setStaticDemoRuntimeFlagForTests,
} from '../runtime';
import { LEGACY_DEMO_STORAGE_KEY, STATIC_DEMO_STORAGE_KEY } from '../types';

describe('Consolidated staticDemo routes, showcase UI state, and runtime helpers', () => {
  beforeEach(() => {
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    setStaticDemoRuntimeFlagForTests(null);
    window.localStorage.clear();
  });

  afterEach(() => {
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    setStaticDemoRuntimeFlagForTests(null);
    window.localStorage.clear();
  });

  it('serves all ported demo routes (/api/admin/broadcast, /api/admin/media, /api/admin/invitation-codes/import, /api/guest/logout, /api/admin/photos/:id status, /api/admin/contributors/:id PUT)', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // 1. POST /api/admin/broadcast
    const broadcastRes = await router('http://localhost/api/admin/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'EMAIL',
        subject: 'Consolidated Broadcast',
        body: 'Welcome to the weekend!',
      }),
    });
    expect(broadcastRes?.status).toBe(201);
    const broadcastJson = (await broadcastRes!.json()) as { id?: string; data?: { id?: string } };
    expect(broadcastJson.id || broadcastJson.data?.id).toBeTruthy();

    // 2. POST /api/admin/media
    const mediaRes = await router('http://localhost/api/admin/media', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ altText: 'Consolidated Media Upload' }),
    });
    expect(mediaRes?.status).toBe(201);

    // 3. POST /api/admin/invitation-codes/import
    const importRes = await router('http://localhost/api/admin/invitation-codes/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        records: [
          {
            code: 'PORTED2026',
            guestName: 'Ported Guest',
            email: 'ported@example.com',
            members: [
              { fullName: 'Ported Guest', role: 'PRIMARY' },
              { fullName: 'Ported Partner', role: 'PARTNER' },
            ],
          },
        ],
      }),
    });
    expect(importRes?.status).toBe(200);
    const importJson = (await importRes!.json()) as { count?: number; imported?: number };
    expect(importJson.count ?? importJson.imported).toBe(1);
    expect(
      store.getSnapshot().invitationCode.some((inv) => inv.code === 'PORTED2026'),
    ).toBe(true);

    // 4. POST /api/guest/logout
    store.setGuestSession({
      code: 'PORTED2026',
      guestName: 'Ported Guest',
      sessionType: 'invite',
    });
    expect(store.getSnapshot().guestSession).not.toBeNull();
    const logoutRes = await router('http://localhost/api/guest/logout', { method: 'POST' });
    expect(logoutRes?.status).toBe(200);
    expect(store.getSnapshot().guestSession).toBeNull();

    // 5. PATCH /api/admin/photos/:id with status
    const photoNode = store.getSnapshot().contentNode.find(
      (n) => n.type.toUpperCase() === 'PHOTO',
    );
    expect(photoNode).toBeTruthy();
    const photoPatchRes = await router(
      `http://localhost/api/admin/photos/${encodeURIComponent(photoNode!.id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'APPROVED', caption: 'Updated Caption' }),
      },
    );
    expect(photoPatchRes?.status).toBe(200);

    // 6. PUT /api/admin/contributors/:id
    const contributor = store.getSnapshot().contributor.find(
      (c) => !c.stripePaymentIntentId && !c.stripeChargeId,
    );
    if (contributor) {
      const contribPutRes = await router(
        `http://localhost/api/admin/contributors/${encodeURIComponent(contributor.id)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Updated Contributor Name' }),
        },
      );
      expect(contribPutRes?.status).toBe(200);
    }
  });

  it('persists showcase UI state, migrates legacy wedding_showcase_demo_v1 seeds, and wraps window.fetch once under subpath', async () => {
    // Seed legacy v1 payload (matching static-showcase.audit.ts format)
    window.localStorage.setItem(
      LEGACY_DEMO_STORAGE_KEY,
      JSON.stringify({
        persona: 'admin',
        archetype: 'destination',
        themePreset: 'editorial',
        isToolbarCollapsed: true,
        setupAuthenticated: true,
        guestSession: {
          invitationCode: 'RODRIGUEZ2026',
          guestName: 'Carlos & Elena Rodriguez',
        },
      }),
    );

    const store = installStaticDemoFetchRouter({ basePath: '/wedding_website/demo' });
    expect(store).not.toBeNull();
    expect(isStaticDemoRuntimeActive()).toBe(true);
    expect(isStaticDemoAdminSession()).toBe(true);

    const snap = store!.getSnapshot();
    expect(snap.activeArchetype).toBe('destination');
    expect(snap.persona).toBe('admin');
    expect(snap.themePreset).toBe('editorial');
    expect(snap.isToolbarCollapsed).toBe(true);
    expect(snap.setupAuthenticated).toBe(true);
    expect(snap.guestSession?.code).toBe('RODRIGUEZ2026');
    expect(window.localStorage.getItem(LEGACY_DEMO_STORAGE_KEY)).toBeNull();
    expect(window.localStorage.getItem(STATIC_DEMO_STORAGE_KEY)).toBeTruthy();

    // Verify findStaticDemoGuestByCode against active store
    const foundGuest = findStaticDemoGuestByCode('RODRIGUEZ2026');
    expect(foundGuest?.code).toBe('RODRIGUEZ2026');

    // Verify subpath fetch interception
    const response = await window.fetch(
      `${window.location.origin}/wedding_website/demo/api/health`,
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { status?: string; data?: { status?: string } };
    expect(payload.status ?? payload.data?.status).toBe('ok');

    // Idempotent second install returns the same store without double-wrapping
    const fetchBeforeSecondInstall = window.fetch;
    expect(installStaticDemoFetchRouter()).toBe(store);
    expect(window.fetch).toBe(fetchBeforeSecondInstall);

    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    expect(window.__STATIC_DEMO_INSTALLED__).toBeUndefined();
    expect(isStaticDemoRuntimeActive()).toBe(false);
  });

  it('matches runtime export signatures across all standalone .noop.ts demo stubs and returns inert values', () => {
    const _runtimeParity: typeof import('@/lib/staticDemo/runtime') = noopRuntime;
    const _contextParity: typeof import('@/components/demo/DemoContext') = noopDemoContext;
    const _toolbarParity: typeof import('@/components/demo/DemoToolbar') = noopDemoToolbar;
    const _setupSlotParity: typeof import('@/components/demo/DemoSetupSlot') = noopDemoSetupSlot;

    expect(_runtimeParity.installStaticDemoFetchRouter()).toBeNull();
    expect(_runtimeParity.ensureStaticDemoRuntime()).toBeNull();
    expect(_runtimeParity.useStaticDemoPageOverrides()).toBeNull();
    expect(_runtimeParity.getStaticDemoSavedSetupConfig()).toBeUndefined();
    expect(_runtimeParity.completeStaticDemoSetup()).toBeUndefined();
    expect(_runtimeParity.isStaticDemoRuntimeActive()).toBe(false);
    expect(_runtimeParity.setStaticDemoRuntimeFlagForTests(true)).toBeUndefined();
    expect(_runtimeParity.isStaticDemoAdminSession()).toBe(false);
    expect(_runtimeParity.findStaticDemoGuestByCode('SMITH2026')).toBeNull();

    expect(_contextParity.useOptionalDemo()).toBeNull();
    expect(_contextParity.useEffectiveDemoSiteConfig()).toEqual({});
    expect(
      _contextParity.useEffectiveDemoSiteConfig({
        partner1Name: 'Server P1',
        venueCity: 'Minneapolis',
      }),
    ).toEqual({
      partner1Name: 'Server P1',
      venueCity: 'Minneapolis',
    });
    expect(_toolbarParity.DemoToolbar()).toBeNull();
    expect(_setupSlotParity.DemoSetupSlot({} as never)).toBeNull();
  });

  it('normalizes subpath URLs idempotently via basePath helpers', () => {
    const prevBase = process.env.NEXT_PUBLIC_BASE_PATH;
    try {
      process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo/';
      expect(getBasePath()).toBe('/wedding_website/demo');
      expect(getPortalBaseUrl()).toBe('/wedding_website/');
      expect(withBasePath('/registry')).toBe('/wedding_website/demo/registry');
      expect(withBasePath('/wedding_website/demo/registry')).toBe(
        '/wedding_website/demo/registry',
      );
      expect(withBasePath('https://example.com/gift')).toBe('https://example.com/gift');
    } finally {
      if (prevBase === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = prevBase;
      }
    }
  });
});

describe('jsdom-env.cjs Node timer handles, pg.Pool allowExitOnIdle, and unref() semantics', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('returns Node timer handles supporting .unref(), .ref(), and hasRef() === false across real and fake timer transitions', () => {
    const realHandle = setTimeout(() => {}, 10_000);
    try {
      expect(typeof realHandle.unref).toBe('function');
      expect(typeof realHandle.ref).toBe('function');
      expect(typeof realHandle.hasRef).toBe('function');
      expect(realHandle.hasRef()).toBe(true);
      expect(realHandle.unref()).toBe(realHandle);
      expect(realHandle.hasRef()).toBe(false);
      realHandle.ref();
      expect(realHandle.hasRef()).toBe(true);
      realHandle.unref();
      expect(realHandle.hasRef()).toBe(false);
    } finally {
      clearTimeout(realHandle);
    }

    const intervalHandle = setInterval(() => {}, 10_000);
    try {
      expect(intervalHandle.unref()).toBe(intervalHandle);
      expect(intervalHandle.hasRef()).toBe(false);
    } finally {
      clearInterval(intervalHandle);
    }

    jest.useFakeTimers();
    const fakeFired: string[] = [];
    const fakeHandle = setTimeout(() => {
      fakeFired.push('fired');
    }, 250);
    expect(typeof fakeHandle.unref).toBe('function');
    fakeHandle.unref();
    expect(fakeHandle.hasRef()).toBe(false);
    jest.advanceTimersByTime(250);
    expect(fakeFired).toEqual(['fired']);

    jest.useRealTimers();
    const restoredHandle = setTimeout(() => {}, 10_000);
    try {
      restoredHandle.unref();
      expect(restoredHandle.hasRef()).toBe(false);
    } finally {
      clearTimeout(restoredHandle);
    }
  });

  it('executes pg.Pool with allowExitOnIdle: true in jsdom-env.cjs without TypeError', async () => {
    const net = await import('node:net');
    const { Pool: PgPool } = await import('pg');

    const server = net.createServer((socket) => {
      let startupHandled = false;
      socket.on('data', () => {
        if (!startupHandled) {
          startupHandled = true;
          const authOk = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);
          const ready = Buffer.from([0x5a, 0, 0, 0, 5, 0x49]);
          socket.write(Buffer.concat([authOk, ready]));
        } else {
          socket.end();
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 5432;

    const pool = new PgPool({
      host: '127.0.0.1',
      port,
      user: 'wedding',
      database: 'wedding_test',
      ssl: false,
      idleTimeoutMillis: 50,
      allowExitOnIdle: true,
    });

    try {
      const client = await pool.connect();
      client.release();
    } finally {
      await pool.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('reports hasRef() === false on timers created by rateLimit queryPoolWithTimeout and prisma shutdown safety timers under jsdom-env.cjs', async () => {
    const { NextRequest } = await import('next/server');
    const {
      checkAuthLockout,
      resetRateLimitsForTesting,
      setAuthLockoutPoolForTesting,
    } = await import('@/utils/rateLimit');

    const capturedRateLimitTimers: Array<ReturnType<typeof setTimeout>> = [];
    const realSetTimeout = globalThis.setTimeout;
    const timeoutSpy = jest
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation(((cb: (..._args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        const handle = realSetTimeout(cb, ms, ...args);
        capturedRateLimitTimers.push(handle);
        return handle;
      }) as typeof setTimeout);

    let resolveQuery!: (_value: { rows: never[] }) => void;
    const mockPool = {
      query: jest.fn(
        () =>
          new Promise<{ rows: never[] }>((resolve) => {
            resolveQuery = resolve;
          }),
      ),
      ending: false,
      ended: false,
    } as unknown as Pool;

    setAuthLockoutPoolForTesting(mockPool);
    try {
      const req = new NextRequest('http://localhost/api/admin/login', { method: 'POST' });
      const pendingCheck = checkAuthLockout(req, 5, 60_000);

      expect(capturedRateLimitTimers.length).toBeGreaterThan(0);
      const rateLimitTimer = capturedRateLimitTimers[capturedRateLimitTimers.length - 1];
      expect(rateLimitTimer.hasRef()).toBe(false);

      resolveQuery({ rows: [] });
      await pendingCheck;
    } finally {
      setAuthLockoutPoolForTesting(undefined);
      resetRateLimitsForTesting();
      timeoutSpy.mockRestore();
    }

    const originalExit = process.exit;
    const globalState = globalThis as unknown as Record<string, unknown>;
    const savedPrismaState = {
      prisma: globalState.prisma,
      pgPool: globalState.pgPool,
      prismaShutdownRegistered: globalState.prismaShutdownRegistered,
      prismaShutdownPromise: globalState.prismaShutdownPromise,
    };

    for (const hasFrameworkListener of [true, false]) {
      const capturedSafetyTimers: Array<ReturnType<typeof setTimeout>> = [];
      const registeredSignals = new Map<string, () => void>();

      delete globalState.prisma;
      delete globalState.pgPool;
      delete globalState.prismaShutdownRegistered;
      delete globalState.prismaShutdownPromise;

      process.exit = jest.fn(() => undefined as never) as unknown as typeof process.exit;
      const onceSpy = jest.spyOn(process, 'once').mockImplementation(((
        event: string | symbol,
        listener: (..._args: unknown[]) => void,
      ) => {
        registeredSignals.set(String(event), () => listener(event));
        return process;
      }) as typeof process.once);
      const listenerCountSpy = jest
        .spyOn(process, 'listenerCount')
        .mockImplementation((event: string | symbol) =>
          hasFrameworkListener && event === 'SIGTERM' ? 1 : 0,
        );
      const safetySpy = jest
        .spyOn(globalThis, 'setTimeout')
        .mockImplementation(((
          cb: (..._args: unknown[]) => void,
          ms?: number,
          ...args: unknown[]
        ) => {
          const handle = realSetTimeout(cb, ms, ...args);
          capturedSafetyTimers.push(handle);
          return handle;
        }) as typeof setTimeout);

      try {
        await jest.isolateModulesAsync(async () => {
          jest.doMock('pg', () => ({
            Pool: jest.fn().mockImplementation(() => ({
              end: jest.fn().mockResolvedValue(undefined),
              ending: false,
              ended: false,
            })),
          }));
          jest.doMock('@prisma/adapter-pg', () => ({
            PrismaPg: jest.fn().mockImplementation(() => ({})),
          }));
          jest.doMock('@prisma/client', () => ({
            PrismaClient: jest.fn().mockImplementation(() => ({
              $disconnect: jest.fn().mockResolvedValue(undefined),
            })),
          }));
          jest.doMock('@/env', () => ({
            env: {
              DATABASE_URL: 'postgresql://wedding:wedding123@localhost:5432/wedding_test',
              NODE_ENV: 'production',
            },
          }));

          await import('@/lib/prisma');
        });

        registeredSignals.get('SIGTERM')!();
        if (hasFrameworkListener) {
          process.exit(143);
        }

        expect(capturedSafetyTimers.length).toBeGreaterThan(0);
        const safetyTimer = capturedSafetyTimers[capturedSafetyTimers.length - 1];
        expect(safetyTimer.hasRef()).toBe(false);

        await (globalState.prismaShutdownPromise as Promise<void>);
      } finally {
        safetySpy.mockRestore();
        listenerCountSpy.mockRestore();
        onceSpy.mockRestore();
        process.exit = originalExit;
        jest.dontMock('pg');
        jest.dontMock('@prisma/adapter-pg');
        jest.dontMock('@prisma/client');
        jest.dontMock('@/env');
      }
    }

    globalState.prisma = savedPrismaState.prisma;
    globalState.pgPool = savedPrismaState.pgPool;
    globalState.prismaShutdownRegistered = savedPrismaState.prismaShutdownRegistered;
    globalState.prismaShutdownPromise = savedPrismaState.prismaShutdownPromise;
  });
});
