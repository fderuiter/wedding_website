import {
  EXTERNAL_REGISTRY_PROVIDERS,
  sanitizeExternalRegistryHref,
  type ExternalRegistryProvider,
} from '@/utils/externalRegistryPresets';
import {
  type ExternalRegistry,
  type RegistryItem,
} from '@/features/registry';
import {
  projectGuestRegistryItem,
  projectGuestRegistryItems,
} from '@/lib/registry/groupGiftingProjection';
import { isFeatureEnabled } from '@/lib/modules';
import { DEMO_SHIPPING_ADDRESS } from '../../demoSeed';
import {
  getActiveArchetypeDataset,
  getDemoState,
  mutateActiveDataset,
  recordDemoAuditVersion,
} from '../../demoStore';
import {
  type DemoRouteContext,
  jsonResponse,
  nextDemoId,
  parseJsonBody,
} from '../http';
import {
  applyDemoRegistryItemPatch,
  buildDeterministicScrapeResult,
  resolveDemoRegistryItemTarget,
} from './shared';

export async function handleDemoRegistryCatalogAndScrapeRoutes(
  ctx: DemoRouteContext
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  if (path === '/api/registry/capabilities' && method === 'GET') {
    const dataset = getActiveArchetypeDataset();
    const appCfg = dataset.siteConfig;
    const demoState = getDemoState();
    const giftAccessTier =
      appCfg.registryGiftAccessTier === 'INVITED_HOUSEHOLDS'
        ? 'INVITED_HOUSEHOLDS'
        : 'PASSCODE_GUESTS';
    const shippingDisclosureTier =
      appCfg.shippingDisclosureTier === 'INVITED_HOUSEHOLDS' ||
      appCfg.shippingDisclosureTier === 'POST_CLAIM_ONLY'
        ? appCfg.shippingDisclosureTier
        : 'PASSCODE_GUESTS';
    const maxPendingReservations =
      typeof appCfg.maxPendingReservations === 'number' && appCfg.maxPendingReservations >= 1
        ? appCfg.maxPendingReservations
        : 5;
    const groupGiftingEnabled = isFeatureEnabled('groupGifting', appCfg.modules);
    const isAdmin =
      demoState.persona === 'admin' ||
      (demoState.persona === 'setup' && demoState.setupAuthenticated);
    const canRevealPaymentHandle = isAdmin || groupGiftingEnabled;
    const canRevealShipping =
      demoState.persona === 'admin'
        ? true
        : shippingDisclosureTier === 'POST_CLAIM_ONLY'
          ? false
          : shippingDisclosureTier === 'INVITED_HOUSEHOLDS'
            ? Boolean(demoState.guestSession)
            : true;
    return jsonResponse({
      cardCheckoutEnabled: true,
      stripePublishableKey: null,
      groupGiftingEnabled,
      hasShippingAddress: true,
      giftAccessTier,
      shippingDisclosureTier,
      maxPendingReservations,
      ...(canRevealPaymentHandle
        ? {
          defaultPaymentHandleType: appCfg.defaultPaymentHandleType || 'Venmo',
          defaultPaymentHandle: appCfg.defaultPaymentHandle || '@alex-and-taylor',
        }
        : {}),
      ...(canRevealShipping ? { shippingAddress: DEMO_SHIPPING_ADDRESS } : {}),
    });
  }

  if (path === '/api/registry/stores') {
    if (method === 'GET') {
      const demoState = getDemoState();
      const includeHidden =
        url.searchParams.get('includeHidden') === 'true' &&
        (demoState.persona === 'admin' ||
          (demoState.persona === 'setup' && demoState.setupAuthenticated));
      const excludeSample = url.searchParams.get('includeSample') === 'false';
      const stores = [...(getActiveArchetypeDataset().externalRegistries ?? [])]
        .filter(
          (s) =>
            (includeHidden || s.isVisible) &&
            (!excludeSample || !s.isSample)
        )
        .map((s) => ({
          ...s,
          isSample: Boolean(s.isSample),
        }))
        .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
      return jsonResponse({ stores });
    }
    if (method === 'POST') {
      const demoState = getDemoState();
      const isAdmin =
        demoState.persona === 'admin' ||
        (demoState.persona === 'setup' && demoState.setupAuthenticated);
      if (!isAdmin) {
        return jsonResponse({ error: 'Unauthorized' }, 401);
      }
      const body = await parseJsonBody(init, rawInput);
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) {
        return jsonResponse({ error: 'Store title is required.' }, 400);
      }
      const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
      const safeUrl = sanitizeExternalRegistryHref(rawUrl);
      if (!safeUrl) {
        return jsonResponse(
          { error: 'Registry URL must use http:// or https:// with a valid domain' },
          400
        );
      }
      const providerRaw = typeof body.provider === 'string' ? body.provider : 'custom';
      const provider: ExternalRegistryProvider = (
        EXTERNAL_REGISTRY_PROVIDERS as readonly string[]
      ).includes(providerRaw)
        ? (providerRaw as ExternalRegistryProvider)
        : 'custom';
      const nowIso = new Date().toISOString();
      const currentStores = getActiveArchetypeDataset().externalRegistries ?? [];
      const createdStore: ExternalRegistry = {
        id: nextDemoId('demo-store'),
        name,
        provider,
        url: safeUrl,
        note: typeof body.note === 'string' ? body.note.trim() : '',
        displayOrder:
          typeof body.displayOrder === 'number' && Number.isFinite(body.displayOrder)
            ? Math.max(0, Math.trunc(body.displayOrder))
            : currentStores.length,
        isVisible: body.isVisible !== false,
        isSample: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      mutateActiveDataset((current) => ({
        ...current,
        externalRegistries: [...(current.externalRegistries ?? []), createdStore],
      }));
      recordDemoAuditVersion(
        'ExternalRegistry',
        createdStore.id,
        'CREATE',
        `Linked external store registry "${createdStore.name}"`,
        createdStore as unknown as Record<string, unknown>
      );
      return jsonResponse(
        {
          message: 'External store registry linked successfully',
          store: createdStore,
        },
        201
      );
    }
  }

  if (path === '/api/registry/items') {
    if (method === 'GET') {
      const dataset = getActiveArchetypeDataset();
      const demoState = getDemoState();
      const isAdmin =
        demoState.persona === 'admin' ||
        (demoState.persona === 'setup' && demoState.setupAuthenticated);
      const groupGiftingEnabled = isFeatureEnabled('groupGifting', dataset.siteConfig.modules);
      const items = isAdmin
        ? dataset.registryItems
        : projectGuestRegistryItems(dataset.registryItems, groupGiftingEnabled);
      const page = Math.max(1, Number(url.searchParams.get('page') || '1'));
      const limit = Math.max(1, Number(url.searchParams.get('limit') || '100'));
      return jsonResponse({
        items,
        total: items.length,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(items.length / limit)),
      });
    }
    if (method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      const id = nextDemoId('demo-custom-item');
      const newItem = applyDemoRegistryItemPatch(
        {
          id,
          name: String(body.name || 'Custom Gift'),
          description: String(body.description || ''),
          category: String(body.category || 'Home'),
          price: Number(body.price || 50),
          quantity: Number(body.quantity || 1),
          itemType:
            body.itemType === 'CASH_FUND' || body.itemType === 'EXPERIENCE_FUND'
              ? body.itemType
              : 'PHYSICAL',
          isGroupGift: Boolean(body.isGroupGift),
          isMostWanted: Boolean(body.isMostWanted),
          displayOrder: Number(body.displayOrder || 0),
          vendorUrl: typeof body.vendorUrl === 'string' ? body.vendorUrl : null,
          paymentHandleType: 'Venmo',
          paymentHandle: '@alex-and-taylor',
          purchased: false,
          purchaserName: null,
          amountContributed: 0,
          isSample: false,
          imageId: null,
          image: null,
          contributors: [],
        },
        body
      );
      mutateActiveDataset((current) => ({
        ...current,
        registryItems: [newItem, ...current.registryItems],
      }));
      return jsonResponse(newItem, 201);
    }
  }

  if (path === '/api/registry/items/batch' && (method === 'POST' || method === 'PUT')) {
    const body = await parseJsonBody(init, rawInput);
    const items = Array.isArray(body.items)
      ? (body.items as Array<Record<string, unknown>>)
      : [];
    const created: RegistryItem[] = items.map((entry, idx) =>
      applyDemoRegistryItemPatch(
        {
          id: nextDemoId(`demo-batch-item-${idx}`),
          name: String(entry.name || `Imported Gift ${idx + 1}`),
          description: String(entry.description || ''),
          category: String(entry.category || 'Home'),
          price: Math.max(1, Number(entry.price || 75)),
          quantity: Math.max(1, Number(entry.quantity || 1)),
          itemType:
            entry.itemType === 'CASH_FUND' || entry.itemType === 'EXPERIENCE_FUND'
              ? entry.itemType
              : 'PHYSICAL',
          isGroupGift: Boolean(entry.isGroupGift),
          isMostWanted: Boolean(entry.isMostWanted),
          displayOrder: idx,
          vendorUrl: typeof entry.vendorUrl === 'string' ? entry.vendorUrl : null,
          paymentHandleType:
            typeof entry.paymentHandleType === 'string' ? entry.paymentHandleType : null,
          paymentHandle: typeof entry.paymentHandle === 'string' ? entry.paymentHandle : null,
          purchased: false,
          purchaserName: null,
          amountContributed: 0,
          isSample: false,
          imageId: null,
          image: null,
          contributors: [],
        },
        entry
      )
    );
    if (created.length > 0) {
      mutateActiveDataset((current) => ({
        ...current,
        registryItems: [...created, ...current.registryItems],
      }));
    }
    return jsonResponse({ success: true, items: created, data: { items: created } }, 201);
  }

  if (path.startsWith('/api/registry/items/') || path.startsWith('/api/admin/registry-items/')) {
    const isAdminRoute = path.startsWith('/api/admin/registry-items/');
    const prefix = isAdminRoute ? '/api/admin/registry-items/' : '/api/registry/items/';
    const rawRest = path.slice(prefix.length);
    if (!rawRest || rawRest.includes('/') || rawRest === 'batch') {
      return null;
    }
    const rawItemId = decodeURIComponent(rawRest);
    const { existing, target } = resolveDemoRegistryItemTarget(rawItemId);

    if (method === 'GET') {
      if (!target) {
        return jsonResponse({ error: 'Item not found' }, 404);
      }
      if (!isAdminRoute) {
        const dataset = getActiveArchetypeDataset();
        const demoState = getDemoState();
        const isAdmin =
          demoState.persona === 'admin' ||
          (demoState.persona === 'setup' && demoState.setupAuthenticated);
        if (!isAdmin) {
          const groupGiftingEnabled = isFeatureEnabled('groupGifting', dataset.siteConfig.modules);
          const projected = projectGuestRegistryItem(target, groupGiftingEnabled);
          if (!projected) {
            return jsonResponse({ error: 'Item not found' }, 404);
          }
          return jsonResponse(projected);
        }
      }
      return jsonResponse(isAdminRoute ? { success: true, data: target, ...target } : target);
    }
    if (method === 'DELETE') {
      if (!existing) return jsonResponse({ error: 'Item not found' }, 404);
      mutateActiveDataset((current) => ({
        ...current,
        registryItems: current.registryItems.filter((i) => i.id !== existing.id),
      }));
      if (isAdminRoute) {
        recordDemoAuditVersion(
          'RegistryItem',
          existing.id,
          'DELETE',
          `Deleted registry gift "${existing.name}"`
        );
      }
      return jsonResponse(existing);
    }
    if (method === 'PUT' || method === 'PATCH') {
      if (!target) return jsonResponse({ error: 'Item not found' }, 404);
      const body = await parseJsonBody(init, rawInput);
      const touchesGroupOrPrice =
        !target.isSample &&
        (body.isGroupGift !== undefined || body.price !== undefined || body.itemType !== undefined);
      if (touchesGroupOrPrice) {
        const effectiveType =
          body.itemType === 'CASH_FUND' ||
          body.itemType === 'EXPERIENCE_FUND' ||
          body.itemType === 'PHYSICAL'
            ? body.itemType
            : target.itemType || 'PHYSICAL';
        const isFund = effectiveType === 'CASH_FUND' || effectiveType === 'EXPERIENCE_FUND';
        const effectiveIsGroup = isFund
          ? true
          : typeof body.isGroupGift === 'boolean'
            ? body.isGroupGift
            : Boolean(target.isGroupGift);
        const wasGroupOrFund =
          Boolean(target.isGroupGift) ||
          target.itemType === 'CASH_FUND' ||
          target.itemType === 'EXPERIENCE_FUND';
        const setsGroupGiftFalse = body.isGroupGift === false || wasGroupOrFund;
        const effectivePrice =
          typeof body.price === 'number' && Number.isFinite(body.price) ? body.price : target.price;
        const unitPriceCents = Math.round(effectivePrice * 100);
        const contributedCents =
          Array.isArray(target.contributors) && target.contributors.length > 0
            ? target.contributors.reduce((sum, contributor) => {
              const status = String(contributor.status || 'CONFIRMED').toUpperCase();
              if (status !== 'RESERVED' && status !== 'CONFIRMED') return sum;
              const gross = Math.max(0, Math.round((Number(contributor.amount) || 0) * 100));
              const refunded = Math.max(
                0,
                Math.round((Number(contributor.refundedAmount) || 0) * 100)
              );
              return sum + Math.max(0, gross - refunded);
            }, 0)
            : Math.max(0, Math.round((Number(target.amountContributed) || 0) * 100));
        if (
          !isFund &&
          !effectiveIsGroup &&
          setsGroupGiftFalse &&
          contributedCents > 0 &&
          (unitPriceCents <= 0 || contributedCents % unitPriceCents !== 0)
        ) {
          return jsonResponse(
            {
              error:
                'Cannot disable group gifting while partial contributions do not match whole item units. Keep group gifting enabled, adjust the unit price to divide evenly into existing contributions, or reset claims first.',
            },
            409
          );
        }
      }
      const updated = applyDemoRegistryItemPatch(target, body);
      mutateActiveDataset((current) => ({
        ...current,
        registryItems: existing
          ? current.registryItems.map((i) => (i.id === existing.id ? updated : i))
          : [updated, ...current.registryItems],
      }));
      if (isAdminRoute) {
        recordDemoAuditVersion(
          'RegistryItem',
          updated.id,
          'UPDATE',
          `Updated registry gift "${updated.name}"`,
          updated as unknown as Record<string, unknown>
        );
      }
      return jsonResponse(updated);
    }
  }

  if (path === '/api/registry/scrape' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    const scraped = buildDeterministicScrapeResult(rawUrl);
    if (!scraped) {
      return jsonResponse({ success: false, error: 'Valid product URL is required.' }, 400);
    }
    return jsonResponse({ success: true, ...scraped, data: scraped });
  }

  if (path === '/api/registry/scrape/batch' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const urls = Array.isArray(body.urls)
      ? body.urls.filter((u): u is string => typeof u === 'string')
      : [];
    const results = urls
      .map((u) => buildDeterministicScrapeResult(u.trim()))
      .filter((r): r is NonNullable<typeof r> => Boolean(r));
    return jsonResponse({ success: true, items: results, results, data: { items: results } });
  }

  return null;
}
