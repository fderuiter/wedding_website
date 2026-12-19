/**
 * @jest-environment node
 */

import fs from 'node:fs';
import path from 'node:path';
import { createDemoStore } from '../store';
import { createStaticDemoRouter } from '../router';
import {
  STATIC_DEMO_MAX_STORAGE_BYTES,
  STATIC_DEMO_STORAGE_KEY,
  type StaticDemoSnapshot,
} from '../types';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  public failWrites = false;

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) {
      const quotaErr = new Error('QuotaExceededError');
      quotaErr.name = 'QuotaExceededError';
      throw quotaErr;
    }
    this.map.set(key, value);
  }
}

const ENTITY_SLUGS = [
  'content-nodes',
  'wedding-party',
  'attractions',
  'registry-items',
  'external-registries',
  'invitation-codes',
  'seating-tables',
  'sub-events',
] as const;

function resolveEntityRecordId(
  snapshot: StaticDemoSnapshot,
  slug: (typeof ENTITY_SLUGS)[number],
): string {
  switch (slug) {
    case 'content-nodes':
      return snapshot.contentNode[0]?.id ?? 'node-1';
    case 'wedding-party':
      return snapshot.weddingPartyMember[0]?.id ?? 'party-1';
    case 'attractions':
      return snapshot.attraction[0]?.id ?? 'attr-1';
    case 'registry-items':
      return snapshot.registryItem[0]?.id ?? '1';
    case 'external-registries':
      return snapshot.externalRegistry[0]?.id ?? 'store-classic-1';
    case 'invitation-codes':
      return snapshot.invitationCode[0]?.id ?? 'inv-1';
    case 'seating-tables':
      return snapshot.seatingTable[0]?.id ?? 'table-1';
    case 'sub-events':
      return snapshot.subEvent[0]?.id ?? 'sub-1';
  }
}

function buildOpenApiRequestInit(
  method: string,
  resolvedPath: string,
  snapshot: StaticDemoSnapshot,
): { url: string; init: RequestInit } {
  const base = `http://localhost:3000${resolvedPath}`;
  const firstInvite = snapshot.invitationCode[0];
  const secondInvite = snapshot.invitationCode[1];
  const firstItem = snapshot.registryItem[0];
  const firstMedia = snapshot.media[0];
  const firstContrib = snapshot.contributor[0];
  const firstPhotoNode = snapshot.contentNode.find(
    (n) => n.type.toUpperCase() === 'PHOTO',
  );

  if (resolvedPath === '/api/registry/claim' && method === 'GET') {
    return {
      url: `${base}?hub=1`,
      init: { method },
    };
  }
  if (resolvedPath === '/api/admin/invitation-codes/rsvps' && method === 'GET') {
    return {
      url: `${base}?invitationCodeId=${encodeURIComponent(firstInvite?.id ?? 'inv-1')}`,
      init: { method },
    };
  }
  if (resolvedPath === '/api/admin/geocode' && method === 'GET') {
    return {
      url: `${base}?q=${encodeURIComponent('Glasshouse Estate')}`,
      init: { method },
    };
  }

  if (method === 'GET' || method === 'HEAD') {
    return { url: base, init: { method } };
  }

  if (
    (resolvedPath === '/api/photos/upload' ||
      resolvedPath === '/api/guest/photos/upload' ||
      resolvedPath === '/api/admin/upload' ||
      resolvedPath === '/api/media') &&
    method === 'POST'
  ) {
    const formData = new FormData();
    formData.append(
      'file',
      new Blob(['fake-image-bytes'], { type: 'image/png' }),
      'celebration.png',
    );
    formData.append('caption', 'Dancing under lanterns');
    formData.append('uploaderName', 'Jordan');
    return { url: base, init: { method, body: formData } };
  }

  let body: Record<string, unknown> = { name: 'Demo Entry', title: 'Demo Entry' };

  if (resolvedPath === '/api/guest/login') {
    body = { code: firstInvite?.code ?? 'SMITH2026' };
  } else if (resolvedPath === '/api/registry/validate-code') {
    body = { code: firstInvite?.code ?? 'DEMO2026' };
  } else if (resolvedPath === '/api/guest/lookup') {
    body = { query: firstInvite?.guestName ?? 'Alex' };
  } else if (resolvedPath === '/api/guest/name-lookup') {
    body = { fullName: firstInvite?.guestName ?? 'Eleanor Vance' };
  } else if (resolvedPath === '/api/guest/address/public') {
    body = {
      guestName: 'Casey Taylor',
      email: 'casey@example.org',
      addressLine1: '500 Oak St',
      city: 'Minneapolis',
      state: 'MN',
      zipCode: '55401',
    };
  } else if (resolvedPath === '/api/guest/address') {
    body = {
      addressLine1: '742 Evergreen Terrace',
      city: 'Minneapolis',
      state: 'MN',
      zipCode: '55402',
    };
  } else if (resolvedPath === '/api/rsvp') {
    body = {
      rsvps: [
        {
          subEventId: 'sub-3',
          status: 'attending',
          plusOneCount: 1,
          dietaryNotes: 'No peanuts',
          mealSelections: ['meal-veg'],
          customAnswers: { 'q-shuttle': 'Yes, round-trip' },
        },
      ],
    };
  } else if (resolvedPath === '/api/registry/contribute') {
    body = {
      itemId: firstItem?.id ?? '1',
      name: 'Taylor Friend',
      email: 'taylor@example.org',
      amount: 50,
      message: 'Congrats!',
    };
  } else if (resolvedPath === '/api/registry/claim') {
    body = { token: `demo-claim:confirm:${firstContrib?.id ?? 'c1'}` };
  } else if (resolvedPath === '/api/registry/payment-intent') {
    body = {
      itemId: firstItem?.id ?? '1',
      amount: 75,
      name: 'Sam Donor',
      email: 'sam@example.org',
    };
  } else if (resolvedPath === '/api/registry/stores') {
    body = {
      name: 'Amazon Wedding Registry',
      provider: 'amazon',
      url: 'https://www.amazon.com/wedding/share/demo',
      note: 'Kitchen essentials & home goods',
      isVisible: true,
    };
  } else if (
    resolvedPath === '/api/admin/external-registries' ||
    resolvedPath.startsWith('/api/admin/external-registries/')
  ) {
    body = {
      name: 'Target Registry',
      provider: 'target',
      url: 'https://www.target.com/gift-registry/gift/demo',
      note: 'Everyday essentials',
      isVisible: true,
    };
  } else if (resolvedPath === '/api/registry/scrape') {
    body = { url: 'https://shop.example.org/linen-duvet-set' };
  } else if (resolvedPath === '/api/registry/scrape/batch') {
    body = { urls: ['https://shop.example.org/espresso-cup'] };
  } else if (resolvedPath === '/api/registry/items/batch') {
    body = { action: 'update', ids: [firstItem?.id ?? '1'], data: { category: 'Kitchen' } };
  } else if (resolvedPath.endsWith('/send-email') && method === 'POST') {
    body = {
      mode: 'preview',
      body: 'Dear {{guestName}}, thank you so much for {{giftName}}!',
    };
  } else if (resolvedPath === '/api/admin/thank-you-notes' && method === 'POST') {
    body = {
      name: 'Offline Gift Donor',
      amount: 120,
      thankYouStatus: 'Unsent',
    };
  } else if (resolvedPath.endsWith('/unclaim')) {
    body = { confirmVerifiedPayment: true };
  } else if (resolvedPath.startsWith('/api/admin/contributors/')) {
    if (resolvedPath.endsWith('/action')) {
      body = { action: 'confirm' };
    } else if (method === 'PATCH') {
      body = {
        name: 'Updated Donor',
        amount: 75,
        status: 'CONFIRMED',
        confirmVerifiedPayment: true,
      };
    } else if (method === 'DELETE') {
      body = { confirmVerifiedPayment: true };
    } else {
      body = { action: 'confirm' };
    }
  } else if (resolvedPath === '/api/admin/invitation-codes/merge') {
    body = {
      primaryId: firstInvite?.id ?? 'inv-1',
      secondaryIds: secondInvite ? [secondInvite.id] : [],
    };
  } else if (
    resolvedPath === '/api/admin/invitation-codes/validate' ||
    resolvedPath === '/api/admin/invitation-codes/batch/validate'
  ) {
    body = {
      records: [{ code: 'NEWGUEST26', guestName: 'Riley Parker', plusOneAllocations: 1 }],
    };
  } else if (resolvedPath === '/api/admin/invitation-codes/batch') {
    if (method === 'DELETE') {
      body = { ids: [secondInvite?.id ?? 'inv-2'] };
    } else if (method === 'POST') {
      body = {
        records: [{ code: 'IMPORTED99', guestName: 'Morgan Lee', plusOneAllocations: 0 }],
      };
    } else {
      body = { ids: [firstInvite?.id ?? 'inv-1'], data: { partyGroup: 'VIP' } };
    }
  } else if (resolvedPath.endsWith('/batch')) {
    body = {
      action: method === 'DELETE' ? 'delete' : 'update',
      ids: [firstPhotoNode?.id ?? firstMedia?.id ?? 'id-1'],
      status: 'APPROVED',
      thankYouStatus: 'Sent',
      data: { isVisible: true },
    };
  } else if (resolvedPath === '/api/admin/seating/assign') {
    body = {
      invitationCodeId: firstInvite?.id ?? 'inv-1',
      tableId: snapshot.seatingTable[0]?.id ?? null,
      seatNumber: 1,
    };
  } else if (resolvedPath === '/api/admin/seating/auto-assign') {
    body = { clearExisting: false };
  } else if (resolvedPath === '/api/admin/maintenance/import') {
    body = {
      version: '2.0',
      exportedAt: new Date().toISOString(),
      tables: {
        appConfig: snapshot.appConfig,
        media: snapshot.media,
        contentNode: snapshot.contentNode,
        weddingPartyMember: snapshot.weddingPartyMember,
        attraction: snapshot.attraction,
        registryItem: snapshot.registryItem,
        externalRegistry: snapshot.externalRegistry,
        invitationCode: snapshot.invitationCode,
        contributor: snapshot.contributor,
        seatingTable: snapshot.seatingTable,
        subEvent: snapshot.subEvent,
        subEventAccess: snapshot.subEventAccess,
        subEventRsvp: snapshot.subEventRsvp,
        broadcastMessage: snapshot.broadcastMessage,
        broadcastRecipient: snapshot.broadcastRecipient,
        snapshotVersion: snapshot.snapshotVersion,
      },
    };
  } else if (resolvedPath === '/api/admin/photos/qr' && method === 'POST') {
    body = { autoApproveGuestPhotos: true };
  } else if (resolvedPath === '/api/media/export') {
    body = { ids: [firstMedia?.id ?? 'm-1'], preflight: true };
  }

  return {
    url: base,
    init: {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  };
}

describe('Static Demo Fetch Router & Versioned Store', () => {
  it('contains zero server-only SDK imports (@/lib/stripe or @/lib/prisma) across MSW and staticDemo modules', () => {
    const mocksSource = fs.readFileSync(
      path.join(process.cwd(), 'src/mocks/handlers.ts'),
      'utf8',
    );
    expect(mocksSource).not.toMatch(/['"]@\/lib\/stripe['"]/);
    expect(mocksSource).not.toMatch(/['"]@\/lib\/prisma['"]/);

    const staticDemoDir = path.join(process.cwd(), 'src/lib/staticDemo');
    const walkFiles = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.name === '__tests__') return [];
        return entry.isDirectory() ? walkFiles(full) : [full];
      });

    for (const filePath of walkFiles(staticDemoDir)) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content).not.toMatch(/from\s+['"]@\/lib\/stripe['"]/);
      expect(content).not.toMatch(/from\s+['"]@\/lib\/prisma['"]/);
      expect(content).not.toMatch(/from\s+['"]pdfkit['"]/);
      expect(content).not.toMatch(/from\s+['"]archiver['"]/);
      expect(content).not.toMatch(/from\s+['"]node:/);
      expect(content).not.toMatch(/from\s+['"]@\/utils\/validation['"]/);
    }
  });

  it('serves every OpenAPI path and HTTP method (including all 8 dynamic [entity] slugs) with zero 404 or 5xx responses', async () => {
    const specRaw = fs.readFileSync(
      path.join(process.cwd(), 'public/openapi.json'),
      'utf8',
    );
    const spec = JSON.parse(specRaw) as {
      paths: Record<string, Record<string, unknown>>;
    };

    const failures: string[] = [];
    let exercisedOperations = 0;

    for (const [openApiPath, pathItem] of Object.entries(spec.paths)) {
      const methods = Object.keys(pathItem).filter((m) =>
        ['get', 'post', 'put', 'patch', 'delete'].includes(m.toLowerCase()),
      );

      const expandedVariants: Array<{
        template: string;
        entitySlug?: (typeof ENTITY_SLUGS)[number];
      }> = openApiPath.includes('{entity}')
        ? ENTITY_SLUGS.map((slug) => ({ template: openApiPath, entitySlug: slug }))
        : [{ template: openApiPath }];

      for (const variant of expandedVariants) {
        for (const rawMethod of methods) {
          const method = rawMethod.toUpperCase();
          const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
          const router = createStaticDemoRouter({ store, mode: 'browser' });
          const snap = store.getSnapshot();

          let resolvedPath = variant.template;
          if (variant.entitySlug) {
            resolvedPath = resolvedPath.replace('{entity}', variant.entitySlug);
            if (resolvedPath.includes('{id}')) {
              resolvedPath = resolvedPath.replace(
                '{id}',
                resolveEntityRecordId(snap, variant.entitySlug),
              );
            }
          } else if (resolvedPath.includes('{id}')) {
            let idVal = '1';
            if (resolvedPath.startsWith('/api/schedule/')) {
              idVal = snap.subEvent[0]?.id ?? 'sub-1';
            } else if (
              resolvedPath.startsWith('/api/registry/items/') ||
              resolvedPath.startsWith('/api/admin/registry/items/')
            ) {
              idVal = snap.registryItem[0]?.id ?? '1';
            } else if (resolvedPath.startsWith('/api/media/')) {
              idVal = snap.media[0]?.id ?? 'm-1';
            } else if (resolvedPath.startsWith('/api/admin/photos/')) {
              idVal =
                snap.contentNode.find((n) => n.type.toUpperCase() === 'PHOTO')?.id ??
                'photo-1';
            } else if (resolvedPath.startsWith('/api/admin/thank-you-notes/')) {
              idVal = snap.contributor[0]?.id ?? 'c-1';
            } else if (resolvedPath.startsWith('/api/admin/contributors/')) {
              idVal = snap.contributor[0]?.id ?? 'c-1';
            } else if (resolvedPath.startsWith('/api/admin/broadcast/')) {
              idVal = snap.broadcastMessage[0]?.id ?? 'b-1';
            } else if (resolvedPath.startsWith('/api/admin/versions/')) {
              idVal = snap.snapshotVersion[0]?.id ?? 'v-1';
            }
            resolvedPath = resolvedPath.replace('{id}', idVal);
          } else if (resolvedPath.includes('{path}')) {
            resolvedPath = resolvedPath.replace('{path}', 'hero-showcase.svg');
          }

          const { url, init } = buildOpenApiRequestInit(method, resolvedPath, snap);
          const response = await router(url, init);
          exercisedOperations += 1;

          if (!response || response.status === 404 || response.status >= 500) {
            failures.push(
              `${method} ${resolvedPath} -> ${response ? response.status : 'null'}`,
            );
          }
        }
      }
    }

    expect(exercisedOperations).toBeGreaterThanOrEqual(150);
    expect(failures).toEqual([]);
  });

  it('resolves both root (/api/*) and subpath (/wedding_website/demo/api/*) URLs while passing external URLs through', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({
      store,
      mode: 'browser',
      basePath: '/wedding_website/demo',
    });

    const subpathRes = await router(
      'http://localhost:3000/wedding_website/demo/api/registry/items',
    );
    expect(subpathRes?.status).toBe(200);
    const subpathJson = await subpathRes!.json();
    const subpathItems = subpathJson.data ?? subpathJson;
    expect(Array.isArray(subpathItems)).toBe(true);
    expect(subpathItems.length).toBeGreaterThan(0);
    expect(subpathItems[0].image?.url).toMatch(/^data:image\/svg\+xml;base64,/);

    const rootRes = await router('http://localhost:3000/api/health');
    expect(rootRes?.status).toBe(200);

    const externalRes = await router('https://api.stripe.com/v1/payment_intents');
    expect(externalRes).toBeNull();

    const pageHtmlRes = await router(
      'http://localhost:3000/wedding_website/demo/registry',
    );
    expect(pageHtmlRes).toBeNull();
  });

  it('persists mutations in versioned localStorage (< 2 MB), switches archetypes, resets cleanly, and survives QuotaExceededError', async () => {
    const storage = new MemoryStorage();
    const store1 = createDemoStore({ storage, initialArchetype: 'classic' });
    const router1 = createStaticDemoRouter({ store: store1, mode: 'browser' });

    const serializedInitial = storage.getItem(STATIC_DEMO_STORAGE_KEY);
    expect(serializedInitial).toBeTruthy();
    expect(serializedInitial!.length).toBeLessThan(200_000);
    expect(serializedInitial!.length).toBeLessThan(STATIC_DEMO_MAX_STORAGE_BYTES);

    // Mutate settings via PUT /api/admin/settings
    const putRes = await router1('http://localhost:3000/api/admin/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partner1Name: 'Riley Stone',
        partner2Name: 'Quinn Harper',
        venueName: 'Crystal Conservatory',
      }),
    });
    expect(putRes?.status).toBe(200);

    // Re-instantiate store from the same localStorage to simulate browser reload
    const store2 = createDemoStore({ storage });
    expect(store2.getSnapshot().appConfig[0].partner1Name).toBe('Riley Stone');
    expect(store2.getSnapshot().appConfig[0].venueName).toBe('Crystal Conservatory');

    // Switch archetype to destination and romantic
    store2.switchArchetype('destination');
    expect(store2.getSnapshot().activeArchetype).toBe('destination');
    expect(store2.getSnapshot().appConfig[0].venueCity).toBe('Key Biscayne');

    store2.switchArchetype('romantic');
    expect(store2.getSnapshot().activeArchetype).toBe('romantic');
    expect(store2.getSnapshot().appConfig[0].venueCity).toBe('Sonoma');

    // Mutate then reset back to clean romantic preset
    store2.mutate((draft) => {
      draft.appConfig[0].venueCity = 'Modified City';
    });
    expect(store2.getSnapshot().appConfig[0].venueCity).toBe('Modified City');

    store2.reset('romantic');
    expect(store2.getSnapshot().appConfig[0].venueCity).toBe('Sonoma');

    // Simulate QuotaExceededError on storage writes: in-memory state must keep working cleanly
    storage.failWrites = true;
    expect(() => {
      store2.mutate((draft) => {
        draft.appConfig[0].heroTitle = 'In-Memory Resilient';
      });
    }).not.toThrow();
    expect(store2.getSnapshot().appConfig[0].heroTitle).toBe('In-Memory Resilient');
  });

  it('maintains cross-module relational consistency across RSVPs, gift claims/refunds, seating, merges, and backups', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // 1. Self-serve guest address + login + RSVP updates admin RSVP summary
    const initialAttendingRes = await router(
      'http://localhost:3000/api/admin/sub-events/rsvp-summary',
    );
    const initialAttending = (await initialAttendingRes!.json()).data.global
      .attendingHouseholds as number;

    const missingPostalRes = await router(
      'http://localhost:3000/api/guest/address/public',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guestName: 'Missing Address Guest',
        }),
      },
    );
    expect(missingPostalRes?.status).toBe(400);

    const catalogEntityRes = await router(
      'http://localhost:3000/api/admin/invitation-codes?limit=1000',
    );
    expect(catalogEntityRes?.status).toBe(200);
    expect(catalogEntityRes?.headers.get('X-Limit')).toBe('1000');

    const newAddrRes = await router(
      'http://localhost:3000/api/guest/address/public',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guestName: 'Avery Brooks',
          email: 'avery@example.org',
          addressLine1: '88 Lakeview Ave',
          city: 'Minneapolis',
          state: 'MN',
          zipCode: '55401',
          notes: 'Gate code #4412',
        }),
      },
    );
    expect(newAddrRes?.status).toBe(201);
    const newAddrJson = await newAddrRes!.json();
    const newCode = newAddrJson.code ?? newAddrJson.data?.code;
    const newInviteId = newAddrJson.data?.id as string;
    expect(typeof newCode).toBe('string');
    expect(typeof newInviteId).toBe('string');
    const savedCollectInvite = store
      .getSnapshot()
      .invitationCode.find((inv) => inv.id === newInviteId);
    expect(savedCollectInvite?.dietaryNotes).toBeNull();
    expect(savedCollectInvite?.extraFields?.householdNotes).toBe('Gate code #4412');

    // Unpromoted address-collection rows cannot authenticate as invited guests until promoted
    const unpromotedLoginRes = await router('http://localhost:3000/api/guest/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: newCode }),
    });
    expect(unpromotedLoginRes?.status).toBe(401);

    const unpromotedValidateRes = await router(
      'http://localhost:3000/api/registry/validate-code',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: newCode }),
      },
    );
    expect(unpromotedValidateRes?.status).toBe(404);

    // Even if a stale invite session references an unpromoted address-collection code, GET /api/guest/session rejects and clears it
    store.mutate((draft) => {
      draft.guestSession = {
        code: newCode,
        guestName: 'Avery Chen',
        sessionType: 'invite',
      };
    });
    const staleCollectSessionRes = await router('http://localhost:3000/api/guest/session');
    expect(staleCollectSessionRes?.status).toBe(200);
    const staleCollectSessionJson = await staleCollectSessionRes!.json();
    expect(staleCollectSessionJson.data).toMatchObject({
      status: 'none',
      isVerified: false,
      invitationCode: null,
    });

    const unpromotedLookupRes = await router(
      'http://localhost:3000/api/guest/lookup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'avery@example.org' }),
      },
    );
    expect(unpromotedLookupRes?.status).toBe(404);

    const promoteRes = await router(
      'http://localhost:3000/api/admin/invitation-codes/batch',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: [newInviteId],
          tags: ['address-collection'],
          action: 'remove',
        }),
      },
    );
    expect(promoteRes?.status).toBe(200);

    const promotedLoginRes = await router('http://localhost:3000/api/guest/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: newCode }),
    });
    expect(promotedLoginRes?.status).toBe(200);
    const rsvpRes = await router('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          {
            subEventId: 'sub-3',
            status: 'attending',
            plusOneCount: 1,
            dietaryNotes: 'Vegan, Nut-free',
            mealSelections: ['meal-veg'],
            customAnswers: { 'q-shuttle': 'Yes, round-trip' },
          },
        ],
      }),
    });
    expect(rsvpRes?.status).toBe(200);

    const summaryRes = await router(
      'http://localhost:3000/api/admin/sub-events/rsvp-summary',
    );
    const summaryJson = await summaryRes!.json();
    expect(summaryJson.data.global.attendingHouseholds).toBe(initialAttending + 1);
    expect(summaryJson.data.global.dietary.vegan).toBeGreaterThanOrEqual(1);
    for (const subSummary of summaryJson.data.subEvents) {
      expect(Array.isArray(subSummary.mealCounts)).toBe(true);
      expect(typeof subSummary.attendingCount).toBe('number');
      expect(typeof subSummary.declinedCount).toBe('number');
      expect(typeof subSummary.pendingCount).toBe('number');
    }

    const accessRes = await router('http://localhost:3000/api/admin/sub-events/access');
    const accessJson = await accessRes!.json();
    expect(Array.isArray(accessJson.data.invitationCodes[0]?.allowedSubEventIds)).toBe(true);

    // 2. Registry contribution -> magic-link confirm -> thank-you ledger -> admin void recalculation
    const targetItem = store.getSnapshot().registryItem[0]!;
    const contribRes = await router('http://localhost:3000/api/registry/contribute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: targetItem.id,
        name: 'Jordan Gift',
        email: 'jordan@example.org',
        amount: targetItem.price,
        paymentMethod: 'VENMO',
      }),
    });
    expect(contribRes?.status).toBe(200);
    const contribBody = await contribRes!.json();
    const claimActions = contribBody.data?.claimActions ?? contribBody.claimActions;
    expect(claimActions?.confirmToken).toContain('demo-claim:confirm:');

    // Preview via POST JSON body (read-only) and reject query-string tokens on GET
    const confirmToken = claimActions.confirmToken as string;
    const rejectedGetClaimRes = await router(
      `http://localhost:3000/api/registry/claim?token=${encodeURIComponent(confirmToken)}`,
    );
    expect(rejectedGetClaimRes?.status).toBe(400);

    const previewClaimRes = await router('http://localhost:3000/api/registry/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'preview', token: confirmToken }),
    });
    expect(previewClaimRes?.status).toBe(200);
    const previewClaimJson = await previewClaimRes!.json();
    expect((previewClaimJson.data ?? previewClaimJson).status).toBe('RESERVED');

    // Confirm via claim token
    const claimRes = await router('http://localhost:3000/api/registry/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: confirmToken }),
    });
    expect(claimRes?.status).toBe(200);

    // Verify Thank-You Notes ledger sees the new contributor
    const tyRes = await router('http://localhost:3000/api/admin/thank-you-notes');
    const tyJson = await tyRes!.json();
    const tyList = tyJson.data?.items ?? tyJson.items ?? tyJson.data ?? [];
    const createdNote = tyList.find(
      (n: { name: string }) => n.name === 'Jordan Gift',
    );
    expect(createdNote).toBeDefined();

    // Void the contribution in admin and verify item purchased resets to false
    const voidRes = await router(
      `http://localhost:3000/api/admin/contributors/${createdNote.id}/action`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'void' }),
      },
    );
    expect(voidRes?.status).toBe(200);
    const refreshedItem = store
      .getSnapshot()
      .registryItem.find((i) => i.id === targetItem.id)!;
    expect(refreshedItem.purchased).toBe(false);
    expect(refreshedItem.amountContributed).toBe(0);

    // 3. Backup export -> mutate -> restore via backup import
    const exportRes = await router(
      'http://localhost:3000/api/admin/maintenance/export',
    );
    expect(exportRes?.status).toBe(200);
    const backupJson = await exportRes!.json();
    expect(backupJson.version).toBe('2.0');

    store.switchArchetype('destination');
    expect(store.getSnapshot().appConfig[0].venueCity).toBe('Key Biscayne');

    const importRes = await router(
      'http://localhost:3000/api/admin/maintenance/import',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(backupJson),
      },
    );
    expect(importRes?.status).toBe(200);
    expect(store.getSnapshot().appConfig[0].venueCity).toBe('Minneapolis');
  });

  it('supports floorplan landmarks, inline party seat assignments, and all caterer export formats', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // Create a 0-capacity dance-floor landmark
    const landmarkRes = await router('http://localhost:3000/api/admin/seating-tables', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Grand Dance Floor',
        shape: 'dance-floor',
        capacity: 0,
        x: 320,
        y: 220,
      }),
    });
    expect(landmarkRes?.status).toBe(201);
    const landmarkJson = await landmarkRes!.json();
    const landmark = landmarkJson.data ?? landmarkJson;
    expect(landmark.shape).toBe('dance-floor');
    expect(landmark.capacity).toBe(0);

    // Reject assigning a guest to a landmark
    const guestWithPlusOne = store
      .getSnapshot()
      .invitationCode.find((inv) => inv.plusOneAllocations > 0)!;
    const badAssignRes = await router('http://localhost:3000/api/admin/seating/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invitationCodeId: guestWithPlusOne.id,
        tableId: landmark.id,
        seatNumber: 1,
      }),
    });
    expect(badAssignRes?.status).toBe(400);

    // Assign guest with plus-one to a real guest table and verify plusOneSeatNumbers
    const guestTable = store
      .getSnapshot()
      .seatingTable.find((t) => t.capacity > 0)!;
    const assignRes = await router('http://localhost:3000/api/admin/seating/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invitationCodeId: guestWithPlusOne.id,
        tableId: guestTable.id,
        seatNumber: 1,
        plusOneSeatNumbers: [2],
      }),
    });
    expect(assignRes?.status).toBe(200);
    const assignedJson = await assignRes!.json();
    const assignedGuest = assignedJson.data ?? assignedJson;
    expect(assignedGuest.id).toBe(guestWithPlusOne.id);
    expect(assignedGuest.seatNumber).toBe(1);
    expect(assignedGuest.plusOneSeatNumbers).toEqual([2]);

    // Verify all 5 caterer / floorplan export formats succeed and omit landmarks
    const rosterRes = await router('http://localhost:3000/api/admin/seating/export');
    expect(rosterRes?.status).toBe(200);
    expect(rosterRes?.headers.get('content-disposition')).toContain('seating-roster-');
    const rosterText = await rosterRes!.text();
    expect(rosterText).toContain('Plus-One Seats');
    expect(rosterText).toContain('Table Meal Counts');
    expect(rosterText).not.toContain('Grand Dance Floor');

    const mealsRes = await router(
      'http://localhost:3000/api/admin/seating/export?format=meals',
    );
    expect(mealsRes?.status).toBe(200);
    expect(mealsRes?.headers.get('content-disposition')).toContain(
      'seating-meal-counts-',
    );
    const mealsText = await mealsRes!.text();
    expect(mealsText).toContain('Entree Counts');
    expect(mealsText).toContain('TOTAL');
    expect(mealsText).not.toContain('Grand Dance Floor');

    for (const pdfFormat of ['pdf', 'place-cards', 'escort-cards'] as const) {
      const pdfRes = await router(
        `http://localhost:3000/api/admin/seating/export?format=${pdfFormat}`,
      );
      expect(pdfRes?.status).toBe(200);
      expect(pdfRes?.headers.get('content-type')).toBe('application/pdf');
    }
  });

  it('enforces PR #1242 guest privacy masking, admin email sanitization, purchaserName contributions, and 409 verified-payment guards', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // Log out admin to test public guest privacy masking
    await router('http://localhost:3000/api/admin/logout', { method: 'POST' });
    expect(store.getSnapshot().isAdminAuthenticated).toBe(false);

    // UI contribution payload uses purchaserName (from useRegistry.ts / RegistryItemCard)
    const targetItem = store
      .getSnapshot()
      .registryItem.find((item) => !item.isSample && !item.purchased)!;
    const contributeRes = await router(
      'http://localhost:3000/api/registry/contribute',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: targetItem.id,
          purchaserName: 'Casey Guest',
          email: 'casey@example.org',
          amount: 45,
          message: 'Enjoy!',
        }),
      },
    );
    expect(contributeRes?.status).toBe(200);
    const contributeJson = await contributeRes!.json();
    const contributedDto = contributeJson.data ?? contributeJson;
    expect(contributedDto.purchaserName).toBe('Anonymous');
    expect(contributedDto.contributors).toEqual([]);
    expect(contributedDto.claimActions?.confirmToken).toBeTruthy();
    expect(contributedDto.claimActions?.cancelToken).toBeTruthy();

    // Public GET /api/registry/items masks purchaserName & active contributor identities
    const publicItemsRes = await router(
      'http://localhost:3000/api/registry/items?sortBy=price-asc',
    );
    expect(publicItemsRes?.status).toBe(200);
    const publicItemsJson = await publicItemsRes!.json();
    const publicItems = (publicItemsJson.data ?? publicItemsJson) as Array<{
      id: string;
      price: number;
      purchaserName: string | null;
      contributors: Array<Record<string, unknown>>;
    }>;
    expect(publicItems[0].price).toBeLessThanOrEqual(
      publicItems[publicItems.length - 1].price,
    );
    const publicTarget = publicItems.find((item) => item.id === targetItem.id)!;
    expect(publicTarget.purchaserName).toBe('Anonymous');
    expect(publicTarget.contributors.length).toBeGreaterThan(0);
    expect(publicTarget.contributors[0]).toEqual({
      name: 'Anonymous',
      amount: 'Anonymous',
      date: 'Anonymous',
    });

    // Public GET /api/registry/items?mode=lookup returns projected { id, name, category } items
    const lookupPublicRes = await router(
      'http://localhost:3000/api/registry/items?limit=500&mode=lookup',
    );
    expect(lookupPublicRes?.status).toBe(200);
    const lookupPublicJson = await lookupPublicRes!.json();
    const lookupPublicItems = (lookupPublicJson.data ?? lookupPublicJson) as Array<
      Record<string, unknown>
    >;
    expect(lookupPublicItems.length).toBeGreaterThan(0);
    for (const entry of lookupPublicItems) {
      expect(Object.keys(entry).sort()).toEqual(['category', 'id', 'name']);
    }

    // Invalid mode query param returns HTTP 400
    const invalidModeRes = await router(
      'http://localhost:3000/api/registry/items?mode=invalid',
    );
    expect(invalidModeRes?.status).toBe(400);

    // Public GET /api/registry/items?mode=lookup hides funds when groupGifting is disabled
    const prevModules = store.getSnapshot().appConfig[0]?.modules;
    store.mutate((draft) => {
      if (draft.appConfig[0]) {
        draft.appConfig[0].modules = {
          ...(draft.appConfig[0].modules ?? {}),
          groupGifting: false,
        };
      }
    });
    const fundIds = new Set(
      store
        .getSnapshot()
        .registryItem.filter(
          (item) => item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND',
        )
        .map((item) => item.id),
    );
    const lookupRestrictedRes = await router(
      'http://localhost:3000/api/registry/items?limit=500&mode=lookup',
    );
    expect(lookupRestrictedRes?.status).toBe(200);
    const lookupRestrictedJson = await lookupRestrictedRes!.json();
    const lookupRestrictedItems = (lookupRestrictedJson.data ?? lookupRestrictedJson) as Array<{
      id: string;
    }>;
    expect(lookupRestrictedItems.some((item) => fundIds.has(item.id))).toBe(false);
    store.mutate((draft) => {
      if (draft.appConfig[0]) {
        draft.appConfig[0].modules = prevModules;
      }
    });

    // Confirming via claim link then trying to cancel via claim link returns 409
    const confirmClaimRes = await router('http://localhost:3000/api/registry/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: contributedDto.claimActions.confirmToken }),
    });
    expect(confirmClaimRes?.status).toBe(200);

    const cancelConfirmedRes = await router(
      'http://localhost:3000/api/registry/claim',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: contributedDto.claimActions.cancelToken }),
      },
    );
    expect(cancelConfirmedRes?.status).toBe(409);

    // Log back in as admin: embedded contributors omit email, while thank-you-notes retains email
    await router('http://localhost:3000/api/admin/login', { method: 'POST' });
    const adminItemRes = await router(
      `http://localhost:3000/api/registry/items/${targetItem.id}`,
    );
    const adminItemJson = await adminItemRes!.json();
    const adminItem = adminItemJson.data ?? adminItemJson;
    expect(adminItem.purchaserName).toBe('Casey Guest');
    expect(adminItem.contributors[0].name).toBe('Casey Guest');
    expect(adminItem.contributors[0]).not.toHaveProperty('email');

    const thankYouRes = await router(
      'http://localhost:3000/api/admin/thank-you-notes',
    );
    const thankYouJson = await thankYouRes!.json();
    const thankYouData = thankYouJson.data ?? thankYouJson;
    const caseyNote = (thankYouData.items as Array<Record<string, unknown>>).find(
      (n) => n.name === 'Casey Guest',
    )!;
    expect(caseyNote.email).toBe('casey@example.org');

    // Create a Stripe-verified contribution to test 409 reconciliation guards
    const stripeContribRes = await router(
      'http://localhost:3000/api/registry/contribute',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: targetItem.id,
          name: 'Verified Stripe Donor',
          amount: 55,
          paymentIntentId: 'pi_demo_verified_123',
        }),
      },
    );
    expect(stripeContribRes?.status).toBe(200);
    const stripeContrib = store
      .getSnapshot()
      .contributor.find((c) => c.stripePaymentIntentId === 'pi_demo_verified_123')!;

    // Unclaim, PATCH, and DELETE without confirmVerifiedPayment must return 409
    const unclaimBlocked = await router(
      `http://localhost:3000/api/admin/registry/items/${targetItem.id}/unclaim`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    expect(unclaimBlocked?.status).toBe(409);

    const patchBlocked = await router(
      `http://localhost:3000/api/admin/contributors/${stripeContrib.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: 60 }),
      },
    );
    expect(patchBlocked?.status).toBe(409);

    const deleteBlocked = await router(
      `http://localhost:3000/api/admin/contributors/${stripeContrib.id}`,
      { method: 'DELETE' },
    );
    expect(deleteBlocked?.status).toBe(409);

    // Unclaim with confirmVerifiedPayment: true cancels active claims and marks Unsent thank-you notes Not Needed
    const unclaimAllowed = await router(
      `http://localhost:3000/api/admin/registry/items/${targetItem.id}/unclaim`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmVerifiedPayment: true }),
      },
    );
    expect(unclaimAllowed?.status).toBe(200);
    const cancelledStripeContrib = store
      .getSnapshot()
      .contributor.find((c) => c.id === stripeContrib.id)!;
    expect(cancelledStripeContrib.status).toBe('CANCELLED');
    expect(cancelledStripeContrib.thankYouStatus).toBe('Not Needed');

    // DELETE with ?confirmVerifiedPayment=true query param succeeds
    const deleteAllowed = await router(
      `http://localhost:3000/api/admin/contributors/${stripeContrib.id}?confirmVerifiedPayment=true`,
      { method: 'DELETE' },
    );
    expect(deleteAllowed?.status).toBe(200);
  });

  it('persists resumable setupCompleted=false state on POST /api/admin/setup for PR #1231 cross-tab recovery', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });
    store.setSetupMode(true);

    const step2SaveRes = await router('http://localhost:3000/api/admin/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partner1Name: 'Taylor',
        partner2Name: 'Jordan',
        weddingDate: '2027-06-19',
        baseUrl: 'https://taylorandjordan.org',
        contactEmail: 'hello@taylorandjordan.org',
        venueName: 'Conservatory Hall',
        venueCity: 'Chicago',
        venueState: 'IL',
        timezone: 'America/Chicago',
        setupCompleted: false,
      }),
    });
    expect(step2SaveRes?.status).toBe(200);

    const statusRes = await router('http://localhost:3000/api/admin/setup');
    const statusJson = await statusRes!.json();
    const statusData = statusJson.data ?? statusJson;
    expect(statusData.setupCompleted).toBe(false);
    expect(statusData.requiresSetup).toBe(true);
    expect(store.getSnapshot().appConfig[0].partner1Name).toBe('Taylor');
    expect(store.getSnapshot().appConfig[0].setupCompleted).toBe(false);

    // Completing Step 5 flips setupCompleted true and clears requiresSetup
    const step5Res = await router('http://localhost:3000/api/admin/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setupCompleted: true }),
    });
    expect(step5Res?.status).toBe(200);
    const afterStep5 = store.getSnapshot();
    expect(afterStep5.isSetupMode).toBe(false);
    expect(afterStep5.appConfig[0].setupCompleted).toBe(true);
    expect(afterStep5.appConfig[0].heroTitle).toBe('Taylor & Jordan');
    expect(afterStep5.appConfig[0].storyText).toContain('Taylor and Jordan');

    const milestonesRes = await router(
      'http://localhost:3000/api/admin/onboarding-milestones',
    );
    expect(milestonesRes?.status).toBe(200);
    const milestonesJson = await milestonesRes!.json();
    const milestonesData = milestonesJson.data ?? milestonesJson;
    expect(milestonesData.milestones).toHaveLength(7);
    expect(
      milestonesData.milestones.some(
        (m: { id: string }) => m.id === 'venue-details',
      ),
    ).toBe(true);
    expect(
      milestonesData.milestones.some(
        (m: { id: string }) => m.id === 'story-and-schedule',
      ),
    ).toBe(true);
  });

  it('serves GET /api/admin/geocode candidates by archetype and resolves cross-archetype seeded registry items (#1222, #1248)', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'destination' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    const shortQuery = await router('http://localhost:3000/api/admin/geocode?q=a');
    expect(shortQuery?.status).toBe(400);

    const geocodeRes = await router(
      'http://localhost:3000/api/admin/geocode?q=Coral%20Gables%20Villa&limit=5',
    );
    expect(geocodeRes?.status).toBe(200);
    const geocodeJson = await geocodeRes!.json();
    expect(geocodeJson.success).toBe(true);
    expect(geocodeJson.data[0]).toMatchObject({
      name: 'Coral Gables Villa',
      city: 'Miami Beach',
      state: 'FL',
    });

    // Cross-archetype seeded item ID from classic resolves cleanly even when active archetype is destination
    const crossArchGet = await router(
      'http://localhost:3000/api/registry/items/sample-registry-classic-1',
    );
    expect(crossArchGet?.status).toBe(200);
    const crossArchJson = await crossArchGet!.json();
    expect((crossArchJson.data ?? crossArchJson).id).toBe('sample-registry-classic-1');

    const crossArchPut = await router(
      'http://localhost:3000/api/registry/items/sample-registry-classic-1',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Updated Stand Mixer', price: 425 }),
      },
    );
    expect(crossArchPut?.status).toBe(200);
    const updatedCross = await crossArchPut!.json();
    expect((updatedCross.data ?? updatedCross).name).toBe('Updated Stand Mixer');
    expect((updatedCross.data ?? updatedCross).price).toBe(425);
  });

  it('supports contributor postal addresses, thank-you email composer, photo moderation overrides, and broadcast open tracking (#1232, #1237, #1239, #1240)', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // 1. Health probe returns status: 'ok' and database: 'connected' (#1240)
    const healthRes = await router('http://localhost:3000/api/health');
    expect(healthRes?.status).toBe(200);
    const healthJson = await healthRes!.json();
    expect(healthJson.data ?? healthJson).toMatchObject({
      status: 'ok',
      database: 'connected',
    });

    // 2. Broadcast send -> guest code login marks recipient VIEWED & photo upload inherits guestName (#1232, #1237)
    const firstInvite = store.getSnapshot().invitationCode[0]!;
    await router('http://localhost:3000/api/admin/broadcast/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'EMAIL',
        subject: 'Save the Date',
        body: 'Hello {{guestName}}!',
      }),
    });
    expect(
      store
        .getSnapshot()
        .broadcastRecipient.some(
          (r) => r.invitationCodeId === firstInvite.id && r.status === 'SENT',
        ),
    ).toBe(true);

    const loginRes = await router('http://localhost:3000/api/guest/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: firstInvite.code }),
    });
    expect(loginRes?.status).toBe(200);
    expect(
      store
        .getSnapshot()
        .broadcastRecipient.some(
          (r) => r.invitationCodeId === firstInvite.id && r.status === 'VIEWED',
        ),
    ).toBe(true);

    // Upload guest photo without explicit uploaderName -> inherits session guestName
    const uploadRes = await router('http://localhost:3000/api/guest/photos/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ caption: 'Reception Toast' }),
    });
    expect(uploadRes?.status).toBe(201);
    const uploadedNodeId = (await uploadRes!.json()).data[0].nodeId as string;
    const uploadedNode = store
      .getSnapshot()
      .contentNode.find((n) => n.id === uploadedNodeId)!;
    expect(uploadedNode.data.uploaderName).toBe(firstInvite.guestName);

    // Moderate photo with inline caption & uploaderName overrides (#1232)
    const modRes = await router('http://localhost:3000/api/admin/photos/moderation', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: uploadedNodeId,
        action: 'approve',
        caption: 'Curated Reception Toast',
        uploaderName: 'The Newlyweds',
      }),
    });
    expect(modRes?.status).toBe(200);
    const moderatedNode = store
      .getSnapshot()
      .contentNode.find((n) => n.id === uploadedNodeId)!;
    expect(moderatedNode.data.status).toBe('APPROVED');
    expect(moderatedNode.data.caption).toBe('Curated Reception Toast');
    expect(moderatedNode.data.uploaderName).toBe('The Newlyweds');

    // 3. Contributor postal addresses, syncAddressToGuest, skipUnaddressed labels, & thank-you email composer (#1239)
    const targetItem = store.getSnapshot().registryItem[0]!;
    await router('http://localhost:3000/api/registry/contribute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        itemId: targetItem.id,
        name: 'Postal Donor',
        email: 'postal@example.org',
        amount: 80,
        code: firstInvite.code,
        addressLine1: '900 Summit Ave',
        city: 'St. Paul',
        state: 'MN',
        zipCode: '55105',
        country: 'US',
      }),
    });
    const postalContrib = store
      .getSnapshot()
      .contributor.find((c) => c.name === 'Postal Donor')!;
    expect(postalContrib.addressLine1).toBe('900 Summit Ave');

    // PATCH thank-you note with syncAddressToGuest updates linked invitationCode
    const syncPatchRes = await router(
      `http://localhost:3000/api/admin/thank-you-notes/${postalContrib.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          addressLine1: '901 Grand Ave',
          city: 'St. Paul',
          state: 'MN',
          zipCode: '55105',
          country: 'US',
          syncAddressToGuest: true,
        }),
      },
    );
    expect(syncPatchRes?.status).toBe(200);
    expect(
      store.getSnapshot().invitationCode.find((i) => i.id === firstInvite.id)
        ?.addressLine1,
    ).toBe('901 Grand Ave');

    // Preview & send thank-you email via /send-email
    const previewEmailRes = await router(
      `http://localhost:3000/api/admin/thank-you-notes/${postalContrib.id}/send-email`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'preview',
          body: 'Dear {{guestName}}, thank you for {{amount}} towards {{giftName}}!',
        }),
      },
    );
    expect(previewEmailRes?.status).toBe(200);
    const previewData = (await previewEmailRes!.json()).data;
    expect(previewData.textBody).toContain('Dear Postal Donor');
    expect(previewData.textBody).toContain(targetItem.name);

    const sendEmailRes = await router(
      `http://localhost:3000/api/admin/thank-you-notes/${postalContrib.id}/send-email`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'send',
          subject: 'With Gratitude',
          body: 'Dear {{guestName}}, thank you so much!',
        }),
      },
    );
    expect(sendEmailRes?.status).toBe(200);
    const updatedPostal = store
      .getSnapshot()
      .contributor.find((c) => c.id === postalContrib.id)!;
    expect(updatedPostal.thankYouStatus).toBe('Sent');
    expect(updatedPostal.thankYouEmailSentAt).toBeTruthy();

    // Mailing labels with skipUnaddressed=true succeeds
    const labelsRes = await router(
      'http://localhost:3000/api/admin/thank-you-notes/export-labels?skipUnaddressed=true',
    );
    expect(labelsRes?.status).toBe(200);
    expect(labelsRes?.headers.get('content-type')).toBe('application/pdf');
  });

  it('harmonizes guest sessions, shared-passcode guidance, explicit RSVPs, dietary notes, and confirmed CSV plus-ones (#1243)', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // Initial guest session is none
    const initialSessionRes = await router('http://localhost:3000/api/guest/session');
    expect((await initialSessionRes!.json()).data).toMatchObject({
      status: 'none',
      isVerified: false,
      hasPasscodeSession: false,
    });

    // Shared passcode login sets status: 'passcode' and validate-code returns shared_passcode guidance
    await router('http://localhost:3000/api/guest/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: 'WEDDING2026' }),
    });
    const passcodeSessionRes = await router('http://localhost:3000/api/guest/session');
    expect((await passcodeSessionRes!.json()).data).toMatchObject({
      status: 'passcode',
      isVerified: false,
      hasPasscodeSession: true,
    });

    const passcodeValidateRes = await router(
      'http://localhost:3000/api/registry/validate-code',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'WEDDING2026' }),
      },
    );
    expect(passcodeValidateRes?.status).toBe(200);
    expect((await passcodeValidateRes!.json()).data).toMatchObject({
      valid: false,
      reason: 'shared_passcode',
    });

    // Household login upgrades session to status: 'invitation' and pre-populates dietaryNotes on unresponded events
    const targetInvite = store.getSnapshot().invitationCode[0]!;
    store.mutate((draft) => {
      const inv = draft.invitationCode.find((i) => i.id === targetInvite.id)!;
      inv.dietaryNotes = 'Shellfish allergy';
      inv.plusOneAllocations = 2;
      draft.subEventRsvp = draft.subEventRsvp.filter(
        (r) => r.invitationCodeId !== inv.id,
      );
    });

    const getRejectRes = await router(
      `http://localhost:3000/api/registry/validate-code?code=${encodeURIComponent(targetInvite.code)}`,
    );
    expect(getRejectRes?.status).toBe(404);
    expect(
      (await (await router('http://localhost:3000/api/guest/session'))!.json()).data,
    ).toMatchObject({
      status: 'passcode',
      isVerified: false,
    });

    await router('http://localhost:3000/api/registry/validate-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: targetInvite.code }),
    });
    const inviteSessionRes = await router('http://localhost:3000/api/guest/session');
    expect((await inviteSessionRes!.json()).data).toMatchObject({
      status: 'invitation',
      isVerified: true,
      code: targetInvite.code,
    });

    const scheduleRes = await router('http://localhost:3000/api/schedule');
    const scheduleJson = await scheduleRes!.json();
    expect(scheduleJson.data[0].userRsvp.dietaryNotes).toBe('Shellfish allergy');

    // Rejects pending status on POST /api/rsvp
    const pendingRes = await router('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [{ subEventId: scheduleJson.data[0].id, status: 'pending' }],
      }),
    });
    expect(pendingRes?.status).toBe(400);

    // Preserves pre-recorded dietaryNotes when omitted and exports confirmed plusOneCount (0 on declined)
    const declineRes = await router('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [{ subEventId: scheduleJson.data[0].id, status: 'declined', plusOneCount: 2 }],
      }),
    });
    expect(declineRes?.status).toBe(200);
    expect(
      store.getSnapshot().invitationCode.find((i) => i.id === targetInvite.id)
        ?.dietaryNotes,
    ).toBe('Shellfish allergy');

    const csvRes = await router('http://localhost:3000/api/admin/invitation-codes/export');
    const csvLines = (await csvRes!.text()).split(/\r?\n/);
    const targetRow = csvLines.find((line) => line.startsWith(`${targetInvite.code},`))!;
    expect(targetRow).toContain(',0,Shellfish allergy,');

    // DELETE /api/guest/session clears household session
    const clearRes = await router('http://localhost:3000/api/guest/session', {
      method: 'DELETE',
    });
    expect((await clearRes!.json()).data).toMatchObject({
      status: 'none',
      isVerified: false,
    });
  });

  it('simulates self-service sign-in link recovery locally in static demo mode with anti-enumeration, cooldowns, and one-click RSVP', async () => {
    const { markHouseholdRecoverySent } = await import(
      '@/utils/guestSignInRecovery'
    );
    markHouseholdRecoverySent('__test_prune__', 0, Number.MAX_SAFE_INTEGER);
    markHouseholdRecoverySent('__test_prune__', 0, 0);

    const { getActiveAppConfig, toPublicConfigDto } = await import('../dtoMappers');
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // Public config DTO exposes virtual isMessagingActive: true without leaking smtpHost
    const publicCfg = toPublicConfigDto(getActiveAppConfig(store.getSnapshot()));
    expect(publicCfg.isMessagingActive).toBe(true);
    expect(publicCfg.smtpHost).toBeUndefined();

    // GET /api/guest/recover reports messagingActive: true
    const capRes = await router('http://localhost:3000/api/guest/recover');
    const capJson = await capRes!.json();
    expect(capJson.data ?? capJson).toMatchObject({
      messagingActive: true,
      emailActive: true,
    });

    const initialBroadcastCount = store.getSnapshot().broadcastMessage.length;
    const targetInvite = store.getSnapshot().invitationCode.find(
      (inv) => !inv.isSample && !(inv.partyTags ?? []).includes('address-collection'),
    )!;
    const targetMemberEmail =
      targetInvite.email ||
      store
        .getSnapshot()
        .householdMember.find((m) => m.invitationCodeId === targetInvite.id && m.email)?.email ||
      'guest1@example.org';

    // Matched recovery records a simulated local broadcast with /guest?code=<CODE> and returns generic 200
    const matchedRes = await router('http://localhost:3000/api/guest/recover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: targetMemberEmail }),
    });
    expect(matchedRes?.status).toBe(200);
    const matchedJson = await matchedRes!.json();
    expect(matchedJson.success).toBe(true);
    expect(JSON.stringify(matchedJson)).not.toContain(targetInvite.code);
    expect(JSON.stringify(matchedJson)).not.toContain(targetInvite.guestName);

    const afterMatchSnap = store.getSnapshot();
    expect(afterMatchSnap.broadcastMessage.length).toBe(initialBroadcastCount + 1);
    const simulatedBroadcast = afterMatchSnap.broadcastMessage[0];
    expect(simulatedBroadcast.body).toContain(
      `/guest?code=${encodeURIComponent(targetInvite.code)}`,
    );

    // Repeat submission within cooldown window returns identical 200 without adding another message
    const cooldownRes = await router('http://localhost:3000/api/guest/recover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: targetMemberEmail }),
    });
    expect(cooldownRes?.status).toBe(200);
    expect(await cooldownRes!.json()).toEqual(matchedJson);
    expect(store.getSnapshot().broadcastMessage.length).toBe(initialBroadcastCount + 1);

    // Unmatched and honeypot submissions return identical 200 JSON
    const unmatchedRes = await router('http://localhost:3000/api/guest/recover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'unknown.person@example.org' }),
    });
    expect(await unmatchedRes!.json()).toEqual(matchedJson);

    const honeypotRes = await router('http://localhost:3000/api/guest/recover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: targetMemberEmail, website: 'https://bot.invalid' }),
    });
    expect(await honeypotRes!.json()).toEqual(matchedJson);

    // Following the simulated /guest?code=<CODE> link authenticates the household and enables POST /api/rsvp
    const urlMatch = simulatedBroadcast.body.match(/\/guest\?code=([A-Za-z0-9_-]+)/);
    expect(urlMatch).not.toBeNull();
    const validateRes = await router('http://localhost:3000/api/registry/validate-code', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: decodeURIComponent(urlMatch![1]) }),
    });
    expect(validateRes?.status).toBe(200);

    const rsvpRes = await router('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [{ subEventId: 'sub-3', status: 'attending', plusOneCount: 0 }],
      }),
    });
    expect(rsvpRes?.status).toBe(200);

    // Disabling outbound providers in admin settings hides isMessagingActive and returns 503 on POST /api/guest/recover
    await router('http://localhost:3000/api/admin/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emailProvider: 'smtp',
        smtpHost: '',
        smtpUser: '',
        smsProvider: 'none',
      }),
    });
    const disabledPublicCfg = toPublicConfigDto(getActiveAppConfig(store.getSnapshot()));
    expect(disabledPublicCfg.isMessagingActive).toBe(false);
    const disabledCapJson = await (
      await router('http://localhost:3000/api/guest/recover')
    )!.json();
    expect((disabledCapJson.data ?? disabledCapJson).messagingActive).toBe(false);

    const disabledRecoverRes = await router('http://localhost:3000/api/guest/recover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: targetMemberEmail }),
    });
    expect(disabledRecoverRes?.status).toBe(503);
  });

  it('scopes GET /api/admin/versions to summary metadata unless entityId or includeData=true is specified and strips secrets/PII', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    store.mutate((draft) => {
      draft.snapshotVersion.unshift(
        {
          id: 'ver-static-deleted',
          entityType: 'RegistryItem',
          entityId: 'reg-del-1',
          author: 'Admin',
          createdAt: '2026-06-10T12:00:00.000Z',
          data: {
            deleted: true,
            previous: {
              name: 'Deleted Vase',
              email: 'donor@example.org',
              phone: '555-0123',
              ssn: '123-45-6789',
            },
          },
        },
        {
          id: 'ver-static-appconfig',
          entityType: 'AppConfig',
          entityId: 'global',
          author: 'Admin',
          createdAt: '2026-06-11T12:00:00.000Z',
          data: {
            ...draft.appConfig[0],
            smtpPass: 'static-secret-pass',
            resendApiKey: 're_static_secret',
            twilioAuthToken: 'twilio-static-secret',
          },
        },
      );
    });

    const router = createStaticDemoRouter({ store, mode: 'browser' });

    const summaryRes = await router('http://localhost:3000/api/admin/versions?page=1&limit=50');
    expect(summaryRes?.status).toBe(200);
    const summaryJson = await summaryRes!.json();
    const appSummary = summaryJson.data.items.find((v: { id: string }) => v.id === 'ver-static-appconfig');
    const deletedSummary = summaryJson.data.items.find((v: { id: string }) => v.id === 'ver-static-deleted');
    expect(appSummary.data).toEqual({});
    expect(deletedSummary.data).toEqual({ deleted: true });

    const entityRes = await router(
      'http://localhost:3000/api/admin/versions?entityType=AppConfig&entityId=global',
    );
    const entityJson = await entityRes!.json();
    const appFull = entityJson.data.items.find((v: { id: string }) => v.id === 'ver-static-appconfig');
    expect(appFull.data.partner1Name).toBeDefined();
    expect(appFull.data.smtpHost).toBeUndefined();
    expect(appFull.data.smtpPass).toBeUndefined();
    expect(appFull.data.resendApiKey).toBeUndefined();
    expect(appFull.data.twilioAuthToken).toBeUndefined();
    expect(appFull.data.contactEmail).toBe('h***s@wedding-demo.org');

    const omitRes = await router(
      'http://localhost:3000/api/admin/versions?entityType=AppConfig&entityId=global&includeData=false',
    );
    const omitJson = await omitRes!.json();
    expect(omitJson.data.items[0].data).toEqual({});

    const includeDataRes = await router(
      'http://localhost:3000/api/admin/versions?includeData=true',
    );
    const includeDataJson = await includeDataRes!.json();
    const deletedFull = includeDataJson.data.items.find(
      (v: { id: string }) => v.id === 'ver-static-deleted',
    );
    expect(deletedFull.data.deleted).toBe(true);
    expect(deletedFull.data.previous.email).toBe('d***r@example.org');
    expect(deletedFull.data.previous.phone).toBe('[REDACTED]');
    expect(deletedFull.data.previous.ssn).toBe('[REDACTED]');
  });

  it('preserves linked Photo metadata on gallery unpublish, guards entity-bound deletes, paginates moderation, and filters ZIP exports', async () => {
    const storage = new MemoryStorage();
    const store = createDemoStore({ storage });

    store.mutate((draft) => {
      draft.media.unshift(
        {
          id: 'media-guest-approved',
          url: '/uploads/guest-approved.jpg',
          altText: 'First Dance',
          isDecorative: false,
          isSample: false,
          createdAt: '2026-06-12T10:00:00.000Z',
          updatedAt: '2026-06-12T10:00:00.000Z',
        },
        {
          id: 'media-guest-pending-1',
          url: '/uploads/guest-pending-1.jpg',
          altText: 'Pending Toast',
          isDecorative: false,
          isSample: false,
          createdAt: '2026-06-12T10:05:00.000Z',
          updatedAt: '2026-06-12T10:05:00.000Z',
        },
        {
          id: 'media-guest-pending-2',
          url: '/uploads/guest-pending-2.jpg',
          altText: 'Pending Bouquet',
          isDecorative: false,
          isSample: false,
          createdAt: '2026-06-12T10:06:00.000Z',
          updatedAt: '2026-06-12T10:06:00.000Z',
        },
        {
          id: 'media-guest-pending-3',
          url: '/uploads/guest-pending-3.jpg',
          altText: 'Pending Sparkler',
          isDecorative: false,
          isSample: false,
          createdAt: '2026-06-12T10:07:00.000Z',
          updatedAt: '2026-06-12T10:07:00.000Z',
        },
        {
          id: 'media-bound-portrait',
          url: '/uploads/party-portrait.jpg',
          altText: 'Best Man Portrait',
          isDecorative: false,
          isSample: false,
          createdAt: '2026-06-12T10:08:00.000Z',
          updatedAt: '2026-06-12T10:08:00.000Z',
        },
      );

      draft.weddingPartyMember.unshift({
        id: 'party-bound-1',
        name: 'Jordan Lee',
        role: 'Best Man',
        side: 'GROOM',
        bio: '',
        photoId: 'media-bound-portrait',
        link: null,
        order: 0,
        isSample: false,
        createdAt: '2026-06-12T10:08:00.000Z',
        updatedAt: '2026-06-12T10:08:00.000Z',
      });

      draft.contentNode.unshift(
        {
          id: 'photo-guest-approved',
          type: 'Photo',
          tags: ['gallery', 'guest-upload'],
          data: {
            mediaId: 'media-guest-approved',
            url: '/uploads/guest-approved.jpg',
            caption: 'Sunset Waltz',
            uploaderName: 'Elena Rivera',
            originalFilename: 'IMG_4021.JPG',
            status: 'APPROVED',
            isVisible: true,
            publishToGallery: true,
            isSample: false,
          },
          createdAt: '2026-06-12T10:00:00.000Z',
          updatedAt: '2026-06-12T10:00:00.000Z',
        },
        {
          id: 'photo-guest-pending-1',
          type: 'Photo',
          tags: ['gallery', 'guest-upload'],
          data: {
            mediaId: 'media-guest-pending-1',
            url: '/uploads/guest-pending-1.jpg',
            caption: 'Champagne Toast',
            uploaderName: 'Sam Patel',
            status: 'PENDING',
            isVisible: false,
            publishToGallery: false,
            isSample: false,
          },
          createdAt: '2026-06-12T10:05:00.000Z',
          updatedAt: '2026-06-12T10:05:00.000Z',
        },
        {
          id: 'photo-guest-pending-2',
          type: 'Photo',
          tags: ['gallery', 'guest-upload'],
          data: {
            mediaId: 'media-guest-pending-2',
            url: '/uploads/guest-pending-2.jpg',
            caption: 'Bouquet Toss',
            uploaderName: 'Maya Lin',
            status: 'PENDING',
            isVisible: false,
            publishToGallery: false,
            isSample: false,
          },
          createdAt: '2026-06-12T10:06:00.000Z',
          updatedAt: '2026-06-12T10:06:00.000Z',
        },
        {
          id: 'photo-guest-pending-3',
          type: 'Photo',
          tags: ['gallery', 'guest-upload'],
          data: {
            mediaId: 'media-guest-pending-3',
            url: '/uploads/guest-pending-3.jpg',
            caption: 'Sparkler Sendoff',
            uploaderName: 'Noah Brooks',
            status: 'PENDING',
            isVisible: false,
            publishToGallery: false,
            isSample: false,
          },
          createdAt: '2026-06-12T10:07:00.000Z',
          updatedAt: '2026-06-12T10:07:00.000Z',
        },
      );
    });

    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // 1. Non-destructive unpublish preserves linked Photo ContentNode, guest-upload tag, caption, and uploaderName
    const unpublishRes = await router('http://localhost:3000/api/media/media-guest-approved', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ altText: 'First Dance Updated', publishToGallery: false }),
    });
    expect(unpublishRes?.status).toBe(200);
    const unpublishJson = await unpublishRes!.json();
    expect(unpublishJson.data.publishToGallery).toBe(false);
    expect(unpublishJson.data.moderationStatus).toBe('APPROVED');
    expect(unpublishJson.data.caption).toBe('Sunset Waltz');
    expect(unpublishJson.data.uploaderName).toBe('Elena Rivera');

    const preservedNode = store
      .getSnapshot()
      .contentNode.find((n) => n.id === 'photo-guest-approved');
    expect(preservedNode).toBeDefined();
    expect(preservedNode?.tags).toContain('guest-upload');
    expect(preservedNode?.data?.isVisible).toBe(false);

    // Re-publishing restores gallery visibility while keeping metadata intact
    const republishRes = await router('http://localhost:3000/api/media/media-guest-approved', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ publishToGallery: true }),
    });
    expect(republishRes?.status).toBe(200);
    const republishJson = await republishRes!.json();
    expect(republishJson.data.publishToGallery).toBe(true);

    // Saving metadata on a PENDING upload keeps moderationStatus PENDING
    const pendingEditRes = await router('http://localhost:3000/api/media/media-guest-pending-1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ altText: 'Pending Toast Alt', publishToGallery: false }),
    });
    expect(pendingEditRes?.status).toBe(200);
    const pendingEditJson = await pendingEditRes!.json();
    expect(pendingEditJson.data.moderationStatus).toBe('PENDING');
    expect(pendingEditJson.data.publishToGallery).toBe(false);

    // 2. Entity-bound delete guard returns 409 naming the linked entity
    const boundDeleteRes = await router('http://localhost:3000/api/media/media-bound-portrait', {
      method: 'DELETE',
    });
    expect(boundDeleteRes?.status).toBe(409);
    const boundDeleteJson = await boundDeleteRes!.json();
    expect(boundDeleteJson.error).toContain('WeddingPartyMember (Jordan Lee)');

    // 3. Paginated moderation queue + per-item batch moderation outcomes
    const modPageRes = await router(
      'http://localhost:3000/api/admin/photos/moderation?page=1&limit=2',
    );
    expect(modPageRes?.status).toBe(200);
    expect(Number(modPageRes?.headers.get('X-Total-Count'))).toBeGreaterThanOrEqual(3);
    const modPageJson = await modPageRes!.json();
    expect(modPageJson.photos).toHaveLength(2);
    expect(modPageJson.pagination.page).toBe(1);
    expect(modPageJson.pagination.limit).toBe(2);
    expect(modPageJson.pendingCount).toBeGreaterThanOrEqual(3);

    const batchRes = await router('http://localhost:3000/api/admin/photos/moderation/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids: ['photo-guest-pending-1', 'missing-photo-id'],
        action: 'approve',
        pendingEdits: {
          'photo-guest-pending-1': {
            caption: '=Approved Toast',
            uploaderName: 'Samir Patel',
          },
        },
      }),
    });
    expect(batchRes?.status).toBe(200);
    const batchJson = await batchRes!.json();
    expect(batchJson.data.total).toBe(2);
    expect(batchJson.data.succeededCount).toBe(1);
    expect(batchJson.data.failedCount).toBe(1);
    expect(batchJson.data.results).toEqual([
      { id: 'photo-guest-pending-1', success: true, action: 'approve' },
      { id: 'missing-photo-id', success: false, action: 'approve', error: 'Photo not found' },
    ]);

    // 4. Filtered gallery export excludes PENDING + entity-bound assets and writes attribution + manifests
    const exportRes = await router('http://localhost:3000/api/media/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids: [
          'media-guest-approved',
          'photo-guest-pending-1',
          'photo-guest-pending-2',
          'media-bound-portrait',
        ],
      }),
    });
    expect(exportRes?.status).toBe(200);
    expect(exportRes?.headers.get('Content-Type')).toBe('application/zip');
    const zipText = Buffer.from(await exportRes!.arrayBuffer()).toString('utf8');
    expect(zipText).toContain('Sunset_Waltz_by_Elena_Rivera.jpg');
    expect(zipText).toContain('Approved_Toast_by_Samir_Patel.jpg');
    expect(zipText).not.toContain('guest-pending-2.jpg');
    expect(zipText).not.toContain('party-portrait.jpg');
    expect(zipText).toContain('manifest.json');
    expect(zipText).toContain('manifest.csv');
    expect(zipText).toContain("'=Approved Toast");
  });

  it('supports ?bootstrap=1 on /api/guest/session and /api/registry/validate-code and exposes invitationCode on /api/schedule', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });
    const firstInvite = store.getSnapshot().invitationCode[0]!;

    // Unauthenticated guest session omits bootstrap
    const unauthSessionRes = await router(
      'http://localhost:3000/api/guest/session?bootstrap=1',
      { method: 'GET' }
    );
    const unauthSessionJson = await unauthSessionRes!.json();
    expect(unauthSessionJson.data.bootstrap).toBeUndefined();

    // POST /api/registry/validate-code?bootstrap=1 returns complete workspace bootstrap and activates session
    const validateRes = await router(
      'http://localhost:3000/api/registry/validate-code?bootstrap=1',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: firstInvite.code }),
      }
    );
    expect(validateRes?.status).toBe(200);
    const validateJson = await validateRes!.json();
    expect(validateJson.data.valid).toBe(true);
    expect(validateJson.data.bootstrap).toEqual(
      expect.objectContaining({
        address: expect.objectContaining({
          addressLine1: expect.any(String),
        }),
        members: expect.any(Array),
        schedule: expect.objectContaining({
          events: expect.any(Array),
          rsvpOpen: expect.any(Boolean),
        }),
      })
    );

    // Subsequent GET /api/guest/session?bootstrap=1 and GET /api/schedule reflect authenticated household
    const authSessionRes = await router(
      'http://localhost:3000/api/guest/session?bootstrap=1',
      { method: 'GET' }
    );
    const authSessionJson = await authSessionRes!.json();
    expect(authSessionJson.data.status).toBe('invitation');
    expect(authSessionJson.data.bootstrap.schedule.events.length).toBeGreaterThan(0);

    const scheduleRes = await router('http://localhost:3000/api/schedule', { method: 'GET' });
    const scheduleJson = await scheduleRes!.json();
    expect(scheduleJson.isGuest).toBe(true);
    expect(scheduleJson.invitationCode).toBe(firstInvite.code);
  });

  it('supports since, activeIds, invalid-date 400, and includeQr=false parity on GET /api/photos', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    const initialRes = await router('http://localhost:3000/api/photos', { method: 'GET' });
    expect(initialRes?.status).toBe(200);
    const initialJson = await initialRes!.json();
    expect(Array.isArray(initialJson.photos)).toBe(true);
    expect(initialJson.photos.length).toBeGreaterThan(0);
    expect(initialJson.activeIds).toBeUndefined();
    expect(initialJson.uploadUrl).toEqual(expect.any(String));
    expect(initialJson.tokenVersion).toEqual(expect.any(Number));

    const futureSince = encodeURIComponent('2099-01-01T00:00:00.000Z');
    const sinceRes = await router(
      `http://localhost:3000/api/photos?since=${futureSince}&includeQr=false`,
      { method: 'GET' }
    );
    expect(sinceRes?.status).toBe(200);
    const sinceJson = await sinceRes!.json();
    expect(sinceJson.photos).toEqual([]);
    expect(sinceJson.activeIds).toEqual(
      initialJson.photos.map((photo: { id: string }) => photo.id)
    );
    expect(sinceJson.uploadUrl).toBeUndefined();
    expect(sinceJson.activeUploadUrl).toBeUndefined();
    expect(sinceJson.configuredUploadUrl).toBeUndefined();
    expect(sinceJson.tokenVersion).toBeUndefined();

    const invalidRes = await router('http://localhost:3000/api/photos?since=not-a-date', {
      method: 'GET',
    });
    expect(invalidRes?.status).toBe(400);
    const invalidJson = await invalidRes!.json();
    expect(invalidJson.success).toBe(false);
    expect(invalidJson.error).toContain('Invalid "since" parameter');
  });

  it('aligns GET /api/schedule isGuest with authenticated sessions and enforces private access on single-event ICS routes', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    const [authorizedInvite, unauthorizedInvite] = store.getSnapshot().invitationCode;
    expect(authorizedInvite).toBeDefined();
    expect(unauthorizedInvite).toBeDefined();

    // Seed a private sub-event accessible only to authorizedInvite
    const privateEventId = 'sub-private-vip-ics';
    const privateEventTitle = 'Secret VIP Rehearsal Toast';
    store.mutate((draft) => {
      draft.subEvent.push({
        id: privateEventId,
        title: privateEventTitle,
        description: 'Private toast for close family.',
        startTime: '2026-09-18T22:00:00.000Z',
        endTime: '2026-09-18T23:30:00.000Z',
        locationName: 'Conservatory',
        location: '100 Main St',
        attireRules: 'Cocktail',
        category: 'VIP',
        isPrivate: true,
        mealOptions: [],
        customQuestions: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      draft.subEventAccess.push({
        id: 'acc-private-vip-ics',
        subEventId: privateEventId,
        invitationCodeId: authorizedInvite!.id,
        createdAt: new Date().toISOString(),
      });
    });

    // Unauthenticated GET /api/schedule reports isGuest: false and invitationCode: null
    const unauthScheduleRes = await router('http://localhost:3000/api/schedule', { method: 'GET' });
    expect(unauthScheduleRes?.status).toBe(200);
    const unauthScheduleJson = await unauthScheduleRes!.json();
    expect(unauthScheduleJson.isGuest).toBe(false);
    expect(unauthScheduleJson.invitationCode).toBeNull();

    // Unauthenticated attending ICS returns 401
    const unauthAttendingRes = await router(
      'http://localhost:3000/api/schedule/ics?scope=attending',
      { method: 'GET' },
    );
    expect(unauthAttendingRes?.status).toBe(401);

    // Unauthenticated single-event ICS for private event returns generic 404 without leaking title
    const unauthPrivateIcsRes = await router(
      `http://localhost:3000/api/schedule/${privateEventId}/ics`,
      { method: 'GET' },
    );
    expect(unauthPrivateIcsRes?.status).toBe(404);
    const unauthPrivateBody = await unauthPrivateIcsRes!.json();
    expect(unauthPrivateBody.error).toBe('Schedule event not found.');
    expect(JSON.stringify(unauthPrivateBody)).not.toContain(privateEventTitle);

    // Authenticated guest without access still receives generic 404
    const unauthGuestLogin = await router('http://localhost:3000/api/guest/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: unauthorizedInvite!.code }),
    });
    expect(unauthGuestLogin?.status).toBe(200);

    const forbiddenPrivateIcsRes = await router(
      `http://localhost:3000/api/schedule/${privateEventId}/ics`,
      { method: 'GET' },
    );
    expect(forbiddenPrivateIcsRes?.status).toBe(404);
    const forbiddenPrivateBody = await forbiddenPrivateIcsRes!.json();
    expect(forbiddenPrivateBody.error).toBe('Schedule event not found.');
    expect(JSON.stringify(forbiddenPrivateBody)).not.toContain(privateEventTitle);

    // Authenticated guest with access receives 200 text/calendar
    const authGuestLogin = await router('http://localhost:3000/api/guest/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: authorizedInvite!.code }),
    });
    expect(authGuestLogin?.status).toBe(200);

    const authPrivateIcsRes = await router(
      `http://localhost:3000/api/schedule/${privateEventId}/ics`,
      { method: 'GET' },
    );
    expect(authPrivateIcsRes?.status).toBe(200);
    expect(authPrivateIcsRes?.headers.get('Content-Type')).toContain('text/calendar');
    expect(await authPrivateIcsRes!.text()).toContain(privateEventTitle);

    // Sanitized filename and 422 validation reasons for single-event ICS
    store.mutate((draft) => {
      draft.subEvent.push(
        {
          id: 'se-quoted-title',
          title: 'The "Grand"\r\n\tGala',
          description: 'Formal celebration',
          startTime: '2026-09-19T18:00:00.000Z',
          endTime: '2026-09-19T21:00:00.000Z',
          locationName: 'Grand Hall',
          location: '100 Main St',
          category: 'Reception',
          isPrivate: false,
          mealOptions: [],
          customQuestions: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'se-missing-start',
          title: 'Unscheduled Brunch',
          description: 'TBD',
          startTime: null,
          endTime: null,
          locationName: 'Cafe',
          location: '100 Main St',
          category: 'Brunch',
          isPrivate: false,
          mealOptions: [],
          customQuestions: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        {
          id: 'se-invalid-end',
          title: 'Inverted Timing Event',
          description: 'Invalid range',
          startTime: '2026-09-19T20:00:00.000Z',
          endTime: '2026-09-19T18:00:00.000Z',
          locationName: 'Hall',
          location: '100 Main St',
          category: 'Reception',
          isPrivate: false,
          mealOptions: [],
          customQuestions: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      );
    });

    const sanitizedRes = await router('http://localhost:3000/api/schedule/se-quoted-title/ics', {
      method: 'GET',
    });
    expect(sanitizedRes?.status).toBe(200);
    expect(sanitizedRes?.headers.get('Content-Disposition')).toBe(
      'attachment; filename="The GrandGala.ics"',
    );

    const missingStartRes = await router('http://localhost:3000/api/schedule/se-missing-start/ics', {
      method: 'GET',
    });
    expect(missingStartRes?.status).toBe(422);
    expect((await missingStartRes!.json()).error).toBe(
      'Calendar export is unavailable until a start time is scheduled.',
    );

    const invalidEndRes = await router('http://localhost:3000/api/schedule/se-invalid-end/ics', {
      method: 'GET',
    });
    expect(invalidEndRes?.status).toBe(422);
    expect((await invalidEndRes!.json()).error).toBe(
      'Calendar export has an invalid end time.',
    );
  });

  it('validates and persists canonical scene3dConfig on PUT /api/admin/settings and strips legacy --3d-* tokens', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // Rejects out-of-bounds and unsafe scene3dConfig with 400
    for (const badScene3d of [
      { schemaVersion: 1, extrusion: { bevelSegments: 42 } },
      { schemaVersion: 1, meshUrl: 'https://evil.example/model.glb' },
    ]) {
      const badRes = await router('http://localhost:3000/api/admin/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partner1Name: 'Clara',
          partner2Name: 'Daniel',
          scene3dConfig: badScene3d,
        }),
      });
      expect(badRes?.status).toBe(400);
    }

    // Persists canonical scene3dConfig, migrates legacy --3d-* tokens, and strips --3d-* from themeTokens
    const validRes = await router('http://localhost:3000/api/admin/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partner1Name: 'Clara',
        partner2Name: 'Daniel',
        themeTokens: {
          '--btn-radius': '0.5rem',
          '--3d-roughness': '0.35',
        },
        scene3dConfig: {
          schemaVersion: 1,
          asset: 'interlocked-rings',
          backdrop: 'blush-velvet',
          material: { metalness: 0.75 },
        },
      }),
    });
    expect(validRes?.status).toBe(200);
    const body = await validRes!.json();
    const saved = body.data ?? body;
    expect(saved.themeTokens).toEqual({ '--btn-radius': '0.5rem' });
    expect(saved.scene3dConfig).toEqual({
      schemaVersion: 1,
      asset: 'interlocked-rings',
      backdrop: 'blush-velvet',
      material: { metalness: 0.75, roughness: 0.35 },
    });
  });

  it('validates and persists canonical scene3dConfig on POST /api/admin/setup and strips legacy --3d-* tokens', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    // Rejects out-of-bounds and unsafe scene3dConfig with 400
    for (const badScene3d of [
      { schemaVersion: 1, extrusion: { bevelSegments: 42 } },
      { schemaVersion: 1, meshUrl: 'https://evil.example/model.glb' },
    ]) {
      const badRes = await router('http://localhost:3000/api/admin/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partner1Name: 'Alex',
          partner2Name: 'Taylor',
          baseUrl: 'https://alexandtaylor.org',
          scene3dConfig: badScene3d,
        }),
      });
      expect(badRes?.status).toBe(400);
    }

    // Persists canonical scene3dConfig, migrates legacy --3d-* tokens, and strips --3d-* from themeTokens
    const validRes = await router('http://localhost:3000/api/admin/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        partner1Name: 'Alex',
        partner2Name: 'Taylor',
        weddingDate: '2027-10-18',
        timezone: 'America/Chicago',
        baseUrl: 'https://alexandtaylor.org',
        themeTokens: {
          '--print-bg': '#ffffff',
          '--3d-roughness': '0.45',
        },
        scene3dConfig: {
          schemaVersion: 1,
          material: { metalness: 0.35, envMapIntensity: 1.0 },
          lighting: { ambientIntensity: 0.9, directionalIntensity: 1.4 },
        },
        setupCompleted: false,
      }),
    });
    expect(validRes?.status).toBe(200);
    const body = await validRes!.json();
    const saved = body.data?.config ?? body.config ?? body;
    expect(saved.themeTokens).toEqual({ '--print-bg': '#ffffff' });
    expect(saved.scene3dConfig).toEqual({
      schemaVersion: 1,
      material: { metalness: 0.35, roughness: 0.45, envMapIntensity: 1.0 },
      lighting: { ambientIntensity: 0.9, directionalIntensity: 1.4 },
    });
  });

  test('POST /api/admin/sub-events/access/batch supports dryRun revocation preview without mutating subEventAccess', async () => {
    const storage = new MemoryStorage();
    const store = createDemoStore({ storage });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    const beforeSnapshot = store.getSnapshot();
    const privateEvent = beforeSnapshot.subEvent.find((e) => e.isPrivate) ?? beforeSnapshot.subEvent[0];
    const [invA, invB, invC] = beforeSnapshot.invitationCode;
    expect(privateEvent).toBeDefined();
    expect(invA).toBeDefined();
    expect(invB).toBeDefined();
    expect(invC).toBeDefined();

    store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      draft.subEventRsvp = draft.subEventRsvp.filter(
        (r) => !(r.subEventId === privateEvent.id && [invA.id, invB.id, invC.id].includes(r.invitationCodeId))
      );
      draft.subEventRsvp.push(
        {
          id: 'rsvp-dry-1',
          subEventId: privateEvent.id,
          invitationCodeId: invA.id,
          status: 'attending',
          plusOneCount: 0,
          dietaryNotes: '',
          mealSelections: [],
          customAnswers: {},
          plusOneNames: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'rsvp-dry-2',
          subEventId: privateEvent.id,
          invitationCodeId: invB.id,
          status: 'declined',
          plusOneCount: 0,
          dietaryNotes: '',
          mealSelections: [],
          customAnswers: {},
          plusOneNames: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'rsvp-dry-3',
          subEventId: privateEvent.id,
          invitationCodeId: invC.id,
          status: 'pending',
          plusOneCount: 0,
          dietaryNotes: '',
          mealSelections: [],
          customAnswers: {},
          plusOneNames: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      );
    });

    const accessBeforeDryRun = JSON.stringify(store.getSnapshot().subEventAccess);

    const dryRunRes = await router('http://localhost:3000/api/admin/sub-events/access/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invitationCodeIds: [invA.id, invB.id, invC.id],
        subEventIds: [privateEvent.id],
        action: 'revoke',
        dryRun: true,
      }),
    });

    expect(dryRunRes?.status).toBe(200);
    const dryRunBody = await dryRunRes!.json();
    const dryRunData = dryRunBody.data ?? dryRunBody;
    expect(dryRunData).toMatchObject({
      success: true,
      dryRun: true,
      count: 0,
      updatedCount: 0,
      targetCodeCount: 3,
      submittedRsvpCount: 2,
      subEventIds: [privateEvent.id],
      action: 'revoke',
    });
    expect(JSON.stringify(store.getSnapshot().subEventAccess)).toBe(accessBeforeDryRun);
  });

  test('POST /api/admin/sub-events/access/batch supports action set dryRun preview and replaces unchecked private sub-event access', async () => {
    const storage = new MemoryStorage();
    const store = createDemoStore({ storage });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    const nowIso = new Date().toISOString();
    const [invA, invB] = store.getSnapshot().invitationCode;
    expect(invA).toBeDefined();
    expect(invB).toBeDefined();

    store.mutate((draft) => {
      draft.subEvent.push(
        {
          id: 'se-priv-keep',
          title: 'Private Keep',
          description: '',
          startTime: nowIso,
          endTime: null,
          locationName: '',
          location: '',
          category: '',
          attireRules: '',
          isPrivate: true,
          mealOptions: [],
          customQuestions: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'se-priv-drop',
          title: 'Private Drop',
          description: '',
          startTime: nowIso,
          endTime: null,
          locationName: '',
          location: '',
          category: '',
          attireRules: '',
          isPrivate: true,
          mealOptions: [],
          customQuestions: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      );
      draft.subEventAccess = draft.subEventAccess.filter(
        (a) => ![invA.id, invB.id].includes(a.invitationCodeId)
      );
      draft.subEventAccess.push({
        id: 'acc-drop-1',
        subEventId: 'se-priv-drop',
        invitationCodeId: invA.id,
        createdAt: nowIso,
      });
      draft.subEventRsvp = draft.subEventRsvp.filter(
        (r) => ![invA.id, invB.id].includes(r.invitationCodeId)
      );
      draft.subEventRsvp.push(
        {
          id: 'rsvp-set-drop',
          subEventId: 'se-priv-drop',
          invitationCodeId: invA.id,
          status: 'attending',
          plusOneCount: 0,
          dietaryNotes: '',
          mealSelections: [],
          customAnswers: {},
          plusOneNames: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'rsvp-set-keep',
          subEventId: 'se-priv-keep',
          invitationCodeId: invB.id,
          status: 'attending',
          plusOneCount: 0,
          dietaryNotes: '',
          mealSelections: [],
          customAnswers: {},
          plusOneNames: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        }
      );
    });

    const dryRunRes = await router('http://localhost:3000/api/admin/sub-events/access/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invitationCodeIds: [invA.id, invB.id],
        subEventIds: ['se-priv-keep'],
        action: 'set',
        dryRun: true,
      }),
    });
    expect(dryRunRes?.status).toBe(200);
    const dryRunBody = (await dryRunRes!.json()) as { data?: Record<string, unknown> } & Record<string, unknown>;
    const dryRunData = dryRunBody.data ?? dryRunBody;
    expect(dryRunData).toMatchObject({
      success: true,
      dryRun: true,
      submittedRsvpCount: 1,
      action: 'set',
    });

    const execRes = await router('http://localhost:3000/api/admin/sub-events/access/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        invitationCodeIds: [invA.id, invB.id],
        subEventIds: ['se-priv-keep'],
        action: 'set',
      }),
    });
    expect(execRes?.status).toBe(200);

    const afterAccess = store
      .getSnapshot()
      .subEventAccess.filter((a) => [invA.id, invB.id].includes(a.invitationCodeId));
    expect(afterAccess.map((a) => `${a.invitationCodeId}:${a.subEventId}`).sort()).toEqual(
      [`${invA.id}:se-priv-keep`, `${invB.id}:se-priv-keep`].sort()
    );
  });

  it('paginates, filters, projects, and validates query parameters on GET /api/admin/broadcast/:id', async () => {
    const store = createDemoStore();
    const router = createStaticDemoRouter({ store });

    await router('http://localhost:3000/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'demo' }),
    });

    const nowIso = new Date().toISOString();
    const broadcastId = 'bc-demo-paged';
    store.mutate((draft) => {
      draft.broadcastMessage.push({
        id: broadcastId,
        channel: 'EMAIL',
        subject: 'Paged Demo Broadcast',
        body: 'Hello guests',
        targetFilters: null,
        status: 'PARTIALLY_SENT',
        totalRecipients: 4,
        sentCount: 2,
        failedCount: 1,
        scheduledFor: null,
        sentAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      draft.broadcastRecipient.push(
        {
          id: 'demo-rec-1',
          broadcastId,
          invitationCodeId: null,
          guestName: 'Zara',
          destination: 'zara@example.com',
          status: 'SENT',
          error: null,
          sentAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'demo-rec-2',
          broadcastId,
          invitationCodeId: null,
          guestName: 'Aaron',
          destination: 'aaron@example.com',
          status: 'FAILED',
          error: 'Bounce',
          sentAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'demo-rec-3',
          broadcastId,
          invitationCodeId: null,
          guestName: 'Maya',
          destination: 'maya@example.com',
          status: 'VIEWED',
          error: null,
          sentAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'demo-rec-4',
          broadcastId,
          invitationCodeId: null,
          guestName: 'Ben',
          destination: 'ben@example.com',
          status: 'PENDING',
          error: null,
          sentAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      );
    });

    const badPage = await router(`http://localhost:3000/api/admin/broadcast/${broadcastId}?page=0`);
    expect(badPage?.status).toBe(400);
    const badLimit = await router(`http://localhost:3000/api/admin/broadcast/${broadcastId}?limit=abc`);
    expect(badLimit?.status).toBe(400);
    const badStatus = await router(`http://localhost:3000/api/admin/broadcast/${broadcastId}?status=INVALID`);
    expect(badStatus?.status).toBe(400);
    const overflowPage = await router(
      `http://localhost:3000/api/admin/broadcast/${broadcastId}?page=42949674&limit=50`,
    );
    expect(overflowPage?.status).toBe(400);
    const unsafePage = await router(
      `http://localhost:3000/api/admin/broadcast/${broadcastId}?page=99999999999999999999`,
    );
    expect(unsafePage?.status).toBe(400);

    const page1Res = await router(`http://localhost:3000/api/admin/broadcast/${broadcastId}?page=1&limit=2`);
    expect(page1Res?.status).toBe(200);
    expect(page1Res?.headers.get('X-Total-Count')).toBe('4');
    expect(page1Res?.headers.get('X-Page')).toBe('1');
    expect(page1Res?.headers.get('X-Limit')).toBe('2');
    expect(page1Res?.headers.get('X-Total-Pages')).toBe('2');
    const page1Data = (await page1Res!.json()).data;
    expect(page1Data.viewedCount).toBe(1);
    expect(page1Data.pendingCount).toBe(1);
    expect(page1Data.recipientsPagination).toEqual({
      page: 1,
      limit: 2,
      total: 4,
      totalPages: 2,
    });
    expect(page1Data.recipients).toHaveLength(2);
    expect(Object.keys(page1Data.recipients[0]).sort()).toEqual([
      'destination',
      'error',
      'guestName',
      'id',
      'status',
    ]);
    expect(page1Data.recipients[0].status).toBe('FAILED');

    const filteredRes = await router(
      `http://localhost:3000/api/admin/broadcast/${broadcastId}?status=VIEWED&limit=50`,
    );
    expect(filteredRes?.status).toBe(200);
    expect(filteredRes?.headers.get('X-Total-Count')).toBe('1');
    const filteredData = (await filteredRes!.json()).data;
    expect(filteredData.recipients).toHaveLength(1);
    expect(filteredData.recipients[0].guestName).toBe('Maya');
  });

  it('enforces strict pagination validation (HTTP 400) and X-Next-Cursor parity on GET /api/admin/[entity]', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    for (const [query, expectedError] of [
      ['limit=0', 'Invalid limit parameter'],
      ['limit=-5', 'Invalid limit parameter'],
      ['limit=abc', 'Invalid limit parameter'],
      ['limit=%20', 'Invalid limit parameter'],
      ['page=0', 'Invalid page parameter'],
      ['page=-1', 'Invalid page parameter'],
      ['page=abc', 'Invalid page parameter'],
      ['page=42949674&limit=50', 'Invalid page parameter'],
      ['skip=-1', 'Invalid skip parameter'],
      ['skip=abc', 'Invalid skip parameter'],
      ['skip=2147483648', 'Invalid skip parameter'],
    ] as const) {
      const res = await router(`http://localhost:3000/api/admin/invitation-codes?${query}`);
      expect(res?.status).toBe(400);
      const body = await res!.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe(expectedError);
    }

    const totalInvites = store.getSnapshot().invitationCode.length;
    expect(totalInvites).toBeGreaterThanOrEqual(2);

    // Exact-page boundary: itemCount === limit emits X-Next-Cursor even on final page
    const exactPageRes = await router(
      `http://localhost:3000/api/admin/invitation-codes?page=1&limit=${totalInvites}`,
    );
    expect(exactPageRes?.status).toBe(200);
    const exactPageBody = await exactPageRes!.json();
    expect(exactPageBody.data).toHaveLength(totalInvites);
    expect(exactPageRes?.headers.get('X-Total-Count')).toBe(String(totalInvites));
    expect(exactPageRes?.headers.get('X-Total-Pages')).toBe('1');
    expect(exactPageRes?.headers.get('X-Has-Next-Page')).toBe('false');
    expect(exactPageRes?.headers.get('X-Next-Cursor')).toBe(
      exactPageBody.data[exactPageBody.data.length - 1].id,
    );

    // Multi-page boundary: page < totalPages emits X-Next-Cursor
    const page1Res = await router(
      'http://localhost:3000/api/admin/invitation-codes?page=1&limit=1',
    );
    expect(page1Res?.status).toBe(200);
    const page1Body = await page1Res!.json();
    expect(page1Body.data).toHaveLength(1);
    expect(page1Res?.headers.get('X-Has-Next-Page')).toBe('true');
    expect(page1Res?.headers.get('X-Next-Cursor')).toBe(page1Body.data[0].id);

    // Final partial page: omits X-Next-Cursor when itemCount < limit and page === totalPages
    const oversizedLimitRes = await router(
      `http://localhost:3000/api/admin/invitation-codes?page=1&limit=${totalInvites + 5}`,
    );
    expect(oversizedLimitRes?.status).toBe(200);
    expect(oversizedLimitRes?.headers.get('X-Has-Next-Page')).toBe('false');
    expect(oversizedLimitRes?.headers.get('X-Next-Cursor')).toBeNull();
  });

  it('orders GET /api/photos ties by code-unit id DESC to match cursor filtering without skips', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });
    const sharedCreatedAt = '2026-06-20T18:00:00.000Z';

    store.mutate((draft) => {
      draft.contentNode = [
        {
          id: 'photo-B',
          type: 'Photo',
          tags: ['gallery'],
          data: {
            url: '/uploads/photo-B.jpg',
            title: 'Photo B',
            status: 'APPROVED',
            isVisible: true,
          },
          createdAt: sharedCreatedAt,
          updatedAt: sharedCreatedAt,
        },
        {
          id: 'photo-a',
          type: 'Photo',
          tags: ['gallery'],
          data: {
            url: '/uploads/photo-a.jpg',
            title: 'Photo a',
            status: 'APPROVED',
            isVisible: true,
          },
          createdAt: sharedCreatedAt,
          updatedAt: sharedCreatedAt,
        },
      ];
    });

    const page1Res = await router(
      'http://localhost:3000/api/photos?category=curated&limit=1&includeQr=false',
    );
    expect(page1Res?.status).toBe(200);
    const page1 = await page1Res!.json();
    expect(page1.photos.map((p: { id: string }) => p.id)).toEqual(['photo-a']);
    expect(page1.hasMore).toBe(true);
    expect(typeof page1.nextCursor).toBe('string');

    const page2Res = await router(
      `http://localhost:3000/api/photos?category=curated&limit=1&cursor=${encodeURIComponent(page1.nextCursor)}&includeQr=false`,
    );
    expect(page2Res?.status).toBe(200);
    const page2 = await page2Res!.json();
    expect(page2.photos.map((p: { id: string }) => p.id)).toEqual(['photo-B']);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextCursor).toBeNull();
  });

  test('seeds relative future dates, omits example.com vendor URLs, locks sample external registries, and refreshes expired default dates via syncSeedDates', () => {
    const refDate = new Date('2026-12-15T18:00:00.000Z');
    const store = createDemoStore({
      storage: null,
      initialArchetype: 'classic',
      referenceDate: refDate,
    });
    const snapshot = store.getSnapshot();

    expect(Date.parse(snapshot.appConfig[0].weddingDate)).toBeGreaterThan(refDate.getTime());
    for (const item of snapshot.registryItem) {
      expect(item.vendorUrl).toBeNull();
      expect(item.isSample).toBe(false);
      if (item.paymentHandle) {
        expect(item.paymentHandle).not.toMatch(/example\.com/i);
        expect(item.paymentHandle).not.toMatch(/^https?:\/\//i);
      }
    }
    expect(snapshot.externalRegistry.length).toBeGreaterThan(0);
    for (const ext of snapshot.externalRegistry) {
      expect(ext.isSample).toBe(true);
    }
    for (const evt of snapshot.subEvent) {
      expect(typeof evt.startTime).toBe('string');
      expect(typeof evt.endTime).toBe('string');
      expect(Date.parse(evt.startTime as string)).toBeGreaterThan(refDate.getTime());
      expect(Date.parse(evt.endTime as string)).toBeGreaterThan(
        Date.parse(evt.startTime as string),
      );
    }

    // Simulate a returning visitor opening the demo after the seeded dates have expired
    const futureVisit = new Date('2028-03-01T12:00:00.000Z');
    const refreshed = store.syncSeedDates(futureVisit);
    expect(Date.parse(refreshed.appConfig[0].weddingDate)).toBeGreaterThan(futureVisit.getTime());
    for (const evt of refreshed.subEvent) {
      expect(typeof evt.startTime).toBe('string');
      expect(Date.parse(evt.startTime as string)).toBeGreaterThan(futureVisit.getTime());
    }

    // Custom configOverrides.weddingDate must not be overwritten by syncSeedDates
    const customDate = new Date('2026-09-19T16:00:00.000Z');
    store.updateConfigOverrides({ weddingDate: customDate });
    const preserved = store.syncSeedDates(futureVisit);
    expect(preserved.appConfig[0].weddingDate).toBe(customDate.toISOString());
  });

  test('intersects combined filters with AND in POST /api/admin/sub-events/access/batch', async () => {
    const store = createDemoStore({ storage: null, initialArchetype: 'classic' });
    const router = createStaticDemoRouter({ store, mode: 'browser' });

    store.mutate((draft) => {
      const baseEvent = draft.subEvent[0]!;
      const baseInvite = draft.invitationCode[0]!;
      draft.subEvent = [
        {
          ...baseEvent,
          id: 'se-welcome',
          title: 'Welcome Dinner',
          isPrivate: true,
        },
      ];
      draft.invitationCode = [
        {
          ...baseInvite,
          id: 'inv-both',
          code: 'SMITHVIP',
          guestName: 'Elena Smith',
          householdName: 'Smith Family',
          partyGroup: 'VIP',
          partyTags: ['Family', 'VIP'],
        },
        {
          ...baseInvite,
          id: 'inv-tag-only',
          code: 'JONESFAM',
          guestName: 'Noah Jones',
          householdName: 'Jones Family',
          partyGroup: 'Friends',
          partyTags: ['Family'],
        },
        {
          ...baseInvite,
          id: 'inv-group-only',
          code: 'LEEVIP',
          guestName: 'Maya Lee',
          householdName: 'Lee Household',
          partyGroup: 'VIP',
          partyTags: ['Friends'],
        },
      ];
      draft.subEventAccess = [];
      draft.subEventRsvp = [];
    });

    // Dry-run with combined partyTags + partyGroups + search must match ONLY inv-both
    const dryRunRes = await router('http://localhost:3000/api/admin/sub-events/access/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subEventIds: ['se-welcome'],
        action: 'grant',
        partyTags: ['Family'],
        partyGroups: ['VIP'],
        search: 'Smith',
        dryRun: true,
      }),
    });
    expect(dryRunRes?.status).toBe(200);
    const dryRunJson = await dryRunRes!.json();
    expect(dryRunJson.targetCodeCount).toBe(1);

    // Grant with combined partyTags + partyGroups must grant access ONLY to inv-both
    const grantRes = await router('http://localhost:3000/api/admin/sub-events/access/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subEventIds: ['se-welcome'],
        action: 'grant',
        partyTags: ['Family'],
        partyGroups: ['VIP'],
      }),
    });
    expect(grantRes?.status).toBe(200);
    const grantJson = await grantRes!.json();
    expect(grantJson.count).toBe(1);

    const grantedIds = store
      .getSnapshot()
      .subEventAccess.filter((a) => a.subEventId === 'se-welcome')
      .map((a) => a.invitationCodeId);
    expect(grantedIds).toEqual(['inv-both']);
  });

  it('filters content-nodes by exact case-sensitive type, sets filtered X-Total-Count, and ignores empty type values', async () => {
    const storage = new MemoryStorage();
    const store = createDemoStore({ storage });
    const router = createStaticDemoRouter({ store });

    store.mutate((draft) => {
      const now = new Date().toISOString();
      const extraPhotos = Array.from({ length: 55 }, (_, i) => ({
        id: `extra-photo-${i}`,
        type: 'Photo',
        tags: ['Gallery'],
        data: { caption: `Photo ${i}` },
        createdAt: now,
        updatedAt: now,
      }));
      draft.contentNode = [
        ...extraPhotos,
        {
          id: 'older-logistics-1',
          type: 'Logistics',
          tags: ['Homepage', 'Logistics'],
          data: { title: 'Airport Shuttle' },
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'older-logistics-2',
          type: 'Logistics',
          tags: ['Homepage', 'Logistics'],
          data: { title: 'Hotel Parking' },
          createdAt: now,
          updatedAt: now,
        },
      ];
    });

    // Exact match returns only Logistics rows with filtered X-Total-Count even behind 55 newer Photo rows
    const logisticsRes = await router('http://localhost:3000/api/admin/content-nodes?type=Logistics');
    expect(logisticsRes?.status).toBe(200);
    expect(logisticsRes?.headers.get('X-Total-Count')).toBe('2');
    const logisticsJson = await logisticsRes!.json();
    expect(logisticsJson.data.map((n: { id: string }) => n.id)).toEqual([
      'older-logistics-1',
      'older-logistics-2',
    ]);

    // Case sensitivity matches live Prisma exact equality
    const lowerRes = await router('http://localhost:3000/api/admin/content-nodes?type=logistics');
    expect(lowerRes?.status).toBe(200);
    expect(lowerRes?.headers.get('X-Total-Count')).toBe('0');
    const lowerJson = await lowerRes!.json();
    expect(lowerJson.data).toEqual([]);

    // Empty and whitespace-only type values are ignored cleanly
    for (const query of ['?type=', '?type=%20%20']) {
      const unfilteredRes = await router(`http://localhost:3000/api/admin/content-nodes${query}`);
      expect(unfilteredRes?.status).toBe(200);
      expect(unfilteredRes?.headers.get('X-Total-Count')).toBe('57');
      const unfilteredJson = await unfilteredRes!.json();
      expect(unfilteredJson.data).toHaveLength(50);
    }
  });
});
