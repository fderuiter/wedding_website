import {
  EXTERNAL_REGISTRY_PROVIDERS,
  sanitizeExternalRegistryHref,
  type ExternalRegistryProvider,
} from '@/utils/externalRegistryPresets';
import { findSeededRegistryItemById } from '@/lib/sampleData/builder';
import { isValidStripePublishableKey } from '@/lib/stripe.client';
import { isBootstrapFlagEnabled } from '@/types/guestBootstrap';
import { buildStaticDemoGuestBootstrap } from './publicHandlers';
import type {
  DemoContributorRecord,
  DemoExternalRegistryRecord,
  DemoRegistryItemRecord,
  NormalizedDemoRequest,
  StaticDemoSnapshot,
  StaticDemoStore,
} from '../types';
import {
  errorJson,
  generateDemoId,
  readJsonBody,
  wrapMiddlewareJson,
} from '../responseHelpers';
import {
  getActiveAppConfig,
  pushAuditVersion,
  recalculateRegistryItemTotals,
  toRegistryItemDto,
} from '../dtoMappers';
import { createDemoSvgDataUrl } from '../svgAssets';

const CLAIM_TOKEN_PREFIX = 'demo-claim:';

function encodeDemoClaimToken(
  action: 'confirm' | 'cancel',
  contributorId: string,
): string {
  return `${CLAIM_TOKEN_PREFIX}${action}:${contributorId}`;
}

function decodeDemoClaimToken(
  token: string,
): { action: 'confirm' | 'cancel'; contributorId: string } | null {
  if (!token.startsWith(CLAIM_TOKEN_PREFIX)) return null;
  const rest = token.slice(CLAIM_TOKEN_PREFIX.length);
  const sepIdx = rest.indexOf(':');
  if (sepIdx <= 0) return null;
  const action = rest.slice(0, sepIdx);
  const contributorId = rest.slice(sepIdx + 1).trim();
  if ((action !== 'confirm' && action !== 'cancel') || !contributorId) {
    return null;
  }
  return { action, contributorId };
}

function parseItemType(
  raw: unknown,
): 'PHYSICAL' | 'CASH_FUND' | 'EXPERIENCE_FUND' {
  if (raw === 'CASH_FUND' || raw === 'EXPERIENCE_FUND') {
    return raw;
  }
  return 'PHYSICAL';
}

function parseExternalProvider(raw: unknown): ExternalRegistryProvider {
  if (
    typeof raw === 'string' &&
    (EXTERNAL_REGISTRY_PROVIDERS as readonly string[]).includes(raw)
  ) {
    return raw as ExternalRegistryProvider;
  }
  return 'custom';
}

function resolveClientSafeCapabilities(
  mode: 'browser' | 'msw',
  snapshot: StaticDemoSnapshot,
) {
  const config = getActiveAppConfig(snapshot);
  const shippingAddress = config.shippingAddressLine1
    ? {
      recipientName:
        config.shippingRecipientName ||
        `${config.partner1Name} & ${config.partner2Name}`,
      addressLine1: config.shippingAddressLine1,
      addressLine2: config.shippingAddressLine2 ?? '',
      city: config.shippingCity ?? '',
      state: config.shippingState ?? '',
      zip: config.shippingZip ?? '',
      country: config.shippingCountry ?? 'United States',
      phone: config.shippingPhone ?? '',
      deliveryNotes: config.shippingDeliveryNotes ?? '',
    }
    : null;
  const hasShippingAddress = Boolean(shippingAddress);

  const giftAccessTier =
    config.registryGiftAccessTier === 'INVITED_HOUSEHOLDS'
      ? ('INVITED_HOUSEHOLDS' as const)
      : ('PASSCODE_GUESTS' as const);
  const shippingDisclosureTier =
    config.shippingDisclosureTier === 'INVITED_HOUSEHOLDS' ||
    config.shippingDisclosureTier === 'POST_CLAIM_ONLY'
      ? config.shippingDisclosureTier
      : ('PASSCODE_GUESTS' as const);
  const maxPendingReservations =
    typeof config.maxPendingReservations === 'number' && config.maxPendingReservations >= 1
      ? config.maxPendingReservations
      : 5;
  const hasInviteSession = Boolean(snapshot.guestSession?.code);
  const canDiscloseShipping =
    snapshot.isAdminAuthenticated
      ? true
      : shippingDisclosureTier === 'POST_CLAIM_ONLY'
        ? false
        : shippingDisclosureTier === 'INVITED_HOUSEHOLDS'
          ? hasInviteSession
          : true;

  if (mode === 'msw') {
    const pubKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
    const secKey = process.env.STRIPE_SECRET_KEY;
    const hasExplicitEnv = pubKey !== undefined || secKey !== undefined;
    if (hasExplicitEnv) {
      const allowTestPlaceholder = process.env.NODE_ENV === 'test';
      const validPub = isValidStripePublishableKey(pubKey, allowTestPlaceholder);
      const trimmedSec = typeof secKey === 'string' ? secKey.trim() : '';
      const validSec =
        trimmedSec.length > 8 &&
        (trimmedSec.startsWith('sk_') || trimmedSec.startsWith('rk_')) &&
        (allowTestPlaceholder || !trimmedSec.includes('placeholder_mock_key'));
      const cardCheckoutEnabled = Boolean(validPub && validSec);
      return {
        cardCheckoutEnabled,
        stripePublishableKey: cardCheckoutEnabled && pubKey ? pubKey.trim() : null,
        hasShippingAddress,
        giftAccessTier,
        shippingDisclosureTier,
        maxPendingReservations,
      };
    }
    return {
      cardCheckoutEnabled: true,
      stripePublishableKey: 'pk_test_msw_mock_publishable_key',
      hasShippingAddress,
      giftAccessTier,
      shippingDisclosureTier,
      maxPendingReservations,
    };
  }

  const candidateKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  const validLiveKey = isValidStripePublishableKey(candidateKey, false);
  return {
    cardCheckoutEnabled: false,
    stripePublishableKey: validLiveKey ? candidateKey.trim() : null,
    hasShippingAddress,
    giftAccessTier,
    shippingDisclosureTier,
    maxPendingReservations,
    defaultPaymentHandle: config.defaultPaymentHandle || '@AlexAndTaylor2026',
    defaultPaymentHandleType: config.defaultPaymentHandleType || 'Venmo',
    shippingAddress: canDiscloseShipping ? shippingAddress : null,
  };
}

export async function handleRegistryRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
  mode: 'browser' | 'msw',
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  if (pathname === '/api/registry/capabilities' && method === 'GET') {
    const snapshot = store.getSnapshot();
    return wrapMiddlewareJson(resolveClientSafeCapabilities(mode, snapshot));
  }

  if (pathname === '/api/registry/stores' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const includeHidden =
      searchParams.get('includeHidden') === 'true' && snapshot.isAdminAuthenticated;
    const stores = [...(snapshot.externalRegistry ?? [])]
      .filter((s) => includeHidden || s.isVisible)
      .sort(
        (a, b) =>
          a.displayOrder - b.displayOrder || a.createdAt.localeCompare(b.createdAt),
      )
      .map((s) => ({ ...s }));
    return wrapMiddlewareJson({ stores });
  }

  if (pathname === '/api/registry/stores' && method === 'POST') {
    if (!store.getSnapshot().isAdminAuthenticated) {
      return errorJson(401, 'Unauthorized');
    }
    const body = await readJsonBody(request);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return errorJson(400, 'Store title is required.');
    }
    const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
    const safeUrl = sanitizeExternalRegistryHref(rawUrl);
    if (!safeUrl) {
      return errorJson(
        400,
        'Registry URL must use http:// or https:// with a valid domain',
      );
    }

    const created = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      if (!Array.isArray(draft.externalRegistry)) {
        draft.externalRegistry = [];
      }
      const nextOrder =
        typeof body.displayOrder === 'number' && Number.isFinite(body.displayOrder)
          ? Math.max(0, Math.trunc(body.displayOrder))
          : draft.externalRegistry.length;
      const newStore: DemoExternalRegistryRecord = {
        id: generateDemoId('store'),
        name,
        provider: parseExternalProvider(body.provider),
        url: safeUrl,
        note:
          typeof body.note === 'string' && body.note.trim()
            ? body.note.trim()
            : null,
        displayOrder: nextOrder,
        isVisible: body.isVisible !== false,
        isSample: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      draft.externalRegistry.push(newStore);
      pushAuditVersion(draft, 'ExternalRegistry', newStore.id, newStore);
      return { ...newStore };
    });

    return wrapMiddlewareJson(
      {
        message: 'External store registry linked successfully',
        store: created,
      },
      { status: 201 },
    );
  }

  if (pathname === '/api/registry/items' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const category = searchParams.get('category')?.trim();
    const minPriceRaw = searchParams.get('minPrice');
    const maxPriceRaw = searchParams.get('maxPrice');
    const minPrice =
      minPriceRaw !== null && minPriceRaw.trim() !== ''
        ? Number(minPriceRaw)
        : null;
    const maxPrice =
      maxPriceRaw !== null && maxPriceRaw.trim() !== ''
        ? Number(maxPriceRaw)
        : null;
    const sortBy = (
      searchParams.get('sortBy') ??
      searchParams.get('sort') ??
      ''
    )
      .trim()
      .toLowerCase();

    const items = snapshot.registryItem
      .filter((item) => {
        if (category && category !== 'All') {
          if (item.category.toLowerCase() !== category.toLowerCase()) {
            return false;
          }
        }
        if (minPrice !== null && Number.isFinite(minPrice) && item.price < minPrice) {
          return false;
        }
        if (maxPrice !== null && Number.isFinite(maxPrice) && item.price > maxPrice) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'price-asc') {
          return a.price - b.price || a.displayOrder - b.displayOrder;
        }
        if (sortBy === 'price-desc') {
          return b.price - a.price || a.displayOrder - b.displayOrder;
        }
        return (
          Number(Boolean(b.isMostWanted)) - Number(Boolean(a.isMostWanted)) ||
          a.displayOrder - b.displayOrder ||
          b.createdAt.localeCompare(a.createdAt)
        );
      })
      .map((item) =>
        toRegistryItemDto(snapshot, item, {
          maskPublic: !snapshot.isAdminAuthenticated,
        }),
      );
    return wrapMiddlewareJson(items);
  }

  if (pathname === '/api/registry/items' && method === 'POST') {
    const body = await readJsonBody(request);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) {
      return errorJson(400, 'Gift name is required.');
    }
    const created = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      let imageId =
        typeof body.imageId === 'string' && body.imageId.trim()
          ? body.imageId.trim()
          : typeof body.mediaId === 'string' && body.mediaId.trim()
            ? body.mediaId.trim()
            : '';
      const rawImageUrl =
        typeof body.imageUrl === 'string' && body.imageUrl.trim()
          ? body.imageUrl.trim()
          : null;
      if (!imageId) {
        imageId = generateDemoId('media-reg');
        draft.media.unshift({
          id: imageId,
          url:
            rawImageUrl ||
            createDemoSvgDataUrl(
              name,
              typeof body.category === 'string' ? body.category : 'Registry',
              draft.activeArchetype,
            ),
          altText: `${name} product photo`,
          isDecorative: false,
          isSample: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
      const newItem: DemoRegistryItemRecord = {
        id: generateDemoId('reg'),
        name,
        description:
          typeof body.description === 'string' ? body.description : '',
        price: Math.max(0, Number(body.price ?? 0) || 0),
        amountContributed: 0,
        purchaserName: null,
        vendorUrl:
          typeof body.vendorUrl === 'string' && body.vendorUrl.trim()
            ? body.vendorUrl.trim()
            : null,
        quantity: Math.max(1, Number(body.quantity ?? 1) || 1),
        purchased: Boolean(body.purchased),
        isGroupGift: Boolean(body.isGroupGift),
        itemType: parseItemType(body.itemType),
        paymentHandle:
          typeof body.paymentHandle === 'string' && body.paymentHandle.trim()
            ? body.paymentHandle.trim()
            : null,
        paymentHandleType:
          typeof body.paymentHandleType === 'string' &&
          body.paymentHandleType.trim()
            ? body.paymentHandleType.trim()
            : null,
        isMostWanted: Boolean(body.isMostWanted),
        isSample: false,
        category:
          typeof body.category === 'string' && body.category.trim()
            ? body.category.trim()
            : 'Home',
        displayOrder: draft.registryItem.length + 1,
        imageId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      draft.registryItem.push(newItem);
      pushAuditVersion(draft, 'RegistryItem', newItem.id, newItem);
      return toRegistryItemDto(draft, newItem);
    });

    return wrapMiddlewareJson(created, { status: 201 });
  }

  if (pathname === '/api/registry/items/batch' && method === 'POST') {
    const body = await readJsonBody(request);
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const createdList = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const added: Array<Record<string, unknown>> = [];
      for (const raw of rawItems) {
        if (!raw || typeof raw !== 'object') continue;
        const entry = raw as Record<string, unknown>;
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        if (!name) continue;
        const imageId = generateDemoId('media-reg');
        const imgUrl =
          typeof entry.imageUrl === 'string' && entry.imageUrl.trim()
            ? entry.imageUrl.trim()
            : createDemoSvgDataUrl(name, 'Registry', draft.activeArchetype);
        draft.media.unshift({
          id: imageId,
          url: imgUrl,
          altText: `${name} product photo`,
          isDecorative: false,
          isSample: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        const parsedType = parseItemType(entry.itemType);
        const isFundEntry = parsedType === 'CASH_FUND' || parsedType === 'EXPERIENCE_FUND';
        const effectiveGroupGift = Boolean(isFundEntry || entry.isGroupGift);
        const rawPaymentHandle =
          typeof entry.paymentHandle === 'string' && entry.paymentHandle.trim()
            ? entry.paymentHandle.trim()
            : null;
        const rawPaymentHandleType =
          typeof entry.paymentHandleType === 'string' && entry.paymentHandleType.trim()
            ? entry.paymentHandleType.trim()
            : null;
        const newItem: DemoRegistryItemRecord = {
          id: generateDemoId('reg'),
          name,
          description:
            typeof entry.description === 'string' ? entry.description : '',
          price: Math.max(0, Number(entry.price ?? 50) || 50),
          amountContributed: 0,
          purchaserName: null,
          vendorUrl:
            typeof entry.vendorUrl === 'string' ? entry.vendorUrl : null,
          quantity: isFundEntry ? 1 : Math.max(1, Number(entry.quantity ?? 1) || 1),
          purchased: false,
          isGroupGift: effectiveGroupGift,
          itemType: parsedType,
          paymentHandle: effectiveGroupGift ? rawPaymentHandle : null,
          paymentHandleType: effectiveGroupGift ? rawPaymentHandleType : null,
          isMostWanted: Boolean(entry.isMostWanted),
          isSample: false,
          category:
            typeof entry.category === 'string' && entry.category.trim()
              ? entry.category.trim()
              : 'Home',
          displayOrder: draft.registryItem.length + 1,
          imageId,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        draft.registryItem.push(newItem);
        added.push(toRegistryItemDto(draft, newItem));
      }
      return added;
    });

    return wrapMiddlewareJson(
      {
        createdCount: createdList.length,
        items: createdList,
      },
      { status: 201 },
    );
  }

  const itemMatch = pathname.match(/^\/api\/registry\/items\/([^/]+)$/);
  if (itemMatch) {
    const itemId = decodeURIComponent(itemMatch[1]);
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const item = snapshot.registryItem.find((r) => r.id === itemId);
      if (!item) {
        const seededFallback = findSeededRegistryItemById(itemId, {
          includeContributors: snapshot.isAdminAuthenticated,
        });
        if (seededFallback) {
          return wrapMiddlewareJson(seededFallback);
        }
        return errorJson(404, 'Registry item not found');
      }
      return wrapMiddlewareJson(
        toRegistryItemDto(snapshot, item, {
          maskPublic: !snapshot.isAdminAuthenticated,
        }),
      );
    }

    if (method === 'PUT') {
      const body = await readJsonBody(request);
      const preCheckSnapshot = store.getSnapshot();
      const existingTarget =
        preCheckSnapshot.registryItem.find((r) => r.id === itemId) ??
        findSeededRegistryItemById(itemId, { includeContributors: true });
      if (
        existingTarget &&
        !existingTarget.isSample &&
        (body.isGroupGift !== undefined || body.price !== undefined || body.itemType !== undefined)
      ) {
        const effectiveType =
          body.itemType !== undefined ? parseItemType(body.itemType) : parseItemType(existingTarget.itemType);
        const isFundTarget = effectiveType === 'CASH_FUND' || effectiveType === 'EXPERIENCE_FUND';
        const effectiveGroup = isFundTarget
          ? true
          : typeof body.isGroupGift === 'boolean'
            ? body.isGroupGift
            : Boolean(existingTarget.isGroupGift);
        const wasGroupOrFund =
          Boolean(existingTarget.isGroupGift) ||
          existingTarget.itemType === 'CASH_FUND' ||
          existingTarget.itemType === 'EXPERIENCE_FUND';
        const setsGroupGiftFalse = body.isGroupGift === false || wasGroupOrFund;
        const effectivePrice =
          body.price !== undefined ? Math.max(0, Number(body.price) || 0) : existingTarget.price;
        const unitPriceCents = Math.round(effectivePrice * 100);
        const activeLinked = preCheckSnapshot.contributor.filter(
          (c) =>
            c.registryItemId === itemId &&
            (c.status.toUpperCase() === 'CONFIRMED' || c.status.toUpperCase() === 'RESERVED')
        );
        const contributedCents =
          activeLinked.length > 0
            ? activeLinked.reduce((sum, c) => {
              const net = Math.max(0, Number(c.amount || 0) - Number(c.refundedAmount || 0));
              return sum + Math.round(net * 100);
            }, 0)
            : Math.max(0, Math.round(Number(existingTarget.amountContributed || 0) * 100));

        if (
          !isFundTarget &&
          !effectiveGroup &&
          setsGroupGiftFalse &&
          contributedCents > 0 &&
          (unitPriceCents <= 0 || contributedCents % unitPriceCents !== 0)
        ) {
          return errorJson(
            409,
            'Cannot disable group gifting while partial contributions do not match whole item units. Keep group gifting enabled, adjust the unit price to divide evenly into existing contributions, or reset claims first.'
          );
        }
      }

      const updated = store.mutate((draft) => {
        let item = draft.registryItem.find((r) => r.id === itemId);
        if (!item) {
          const seeded = findSeededRegistryItemById(itemId, {
            includeContributors: true,
          });
          if (!seeded) return null;
          const nowIso = new Date().toISOString();
          let seededImageId: string;
          if (seeded.image) {
            seededImageId = seeded.image.id;
            if (!draft.media.some((m) => m.id === seeded.image!.id)) {
              draft.media.unshift({
                id: seeded.image.id,
                url: seeded.image.url,
                altText: seeded.image.altText ?? `${seeded.name} product photo`,
                isDecorative: Boolean(seeded.image.isDecorative),
                isSample: true,
                createdAt: nowIso,
                updatedAt: nowIso,
              });
            }
          } else if (seeded.imageId) {
            seededImageId = seeded.imageId;
          } else {
            seededImageId = generateDemoId('media-reg');
            draft.media.unshift({
              id: seededImageId,
              url: createDemoSvgDataUrl(seeded.name, 'Registry', draft.activeArchetype),
              altText: `${seeded.name} product photo`,
              isDecorative: false,
              isSample: Boolean(seeded.isSample),
              createdAt: nowIso,
              updatedAt: nowIso,
            });
          }
          const createdFromSeed: DemoRegistryItemRecord = {
            id: seeded.id,
            name: seeded.name,
            description: seeded.description ?? '',
            price: seeded.price,
            amountContributed: seeded.amountContributed ?? 0,
            purchaserName: seeded.purchaserName ?? null,
            vendorUrl: seeded.vendorUrl ?? null,
            quantity: seeded.quantity ?? 1,
            purchased: Boolean(seeded.purchased),
            isGroupGift: Boolean(seeded.isGroupGift),
            itemType: parseItemType(seeded.itemType),
            paymentHandle: seeded.paymentHandle ?? null,
            paymentHandleType: seeded.paymentHandleType ?? null,
            isMostWanted: Boolean(seeded.isMostWanted),
            isSample: Boolean(seeded.isSample),
            category: seeded.category || 'Home',
            displayOrder: seeded.displayOrder ?? draft.registryItem.length + 1,
            imageId: seededImageId,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          draft.registryItem.push(createdFromSeed);
          item = createdFromSeed;
        }
        if (typeof body.name === 'string' && body.name.trim()) {
          item.name = body.name.trim();
        }
        if (typeof body.description === 'string') {
          item.description = body.description;
        }
        if (body.price !== undefined) {
          item.price = Math.max(0, Number(body.price) || 0);
        }
        if (body.vendorUrl !== undefined) {
          item.vendorUrl =
            typeof body.vendorUrl === 'string' && body.vendorUrl.trim()
              ? body.vendorUrl.trim()
              : null;
        }
        if (body.quantity !== undefined) {
          item.quantity = Math.max(1, Number(body.quantity) || 1);
        }
        if (typeof body.purchased === 'boolean') {
          item.purchased = body.purchased;
        }
        if (typeof body.isGroupGift === 'boolean') {
          item.isGroupGift = body.isGroupGift;
        }
        if (body.itemType !== undefined) {
          item.itemType = parseItemType(body.itemType);
        }
        if (item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND') {
          item.isGroupGift = true;
          item.quantity = 1;
        }
        if (typeof body.purchased !== 'boolean') {
          const activeLinked = draft.contributor.filter(
            (c) =>
              c.registryItemId === item!.id &&
              (c.status.toUpperCase() === 'CONFIRMED' || c.status.toUpperCase() === 'RESERVED')
          );
          if (activeLinked.length > 0) {
            recalculateRegistryItemTotals(draft, item.id);
          } else {
            const isFundItem = item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
            const qty = isFundItem ? 1 : Math.max(1, Math.floor(item.quantity || 1));
            const targetCents = Math.round(item.price * 100) * qty;
            const contributedCents = Math.max(
              0,
              Math.round(Number(item.amountContributed || 0) * 100)
            );
            item.purchased = targetCents > 0 ? contributedCents >= targetCents : false;
          }
        }
        if (body.paymentHandle !== undefined) {
          item.paymentHandle =
            typeof body.paymentHandle === 'string' && body.paymentHandle.trim()
              ? body.paymentHandle.trim()
              : null;
        }
        if (body.paymentHandleType !== undefined) {
          item.paymentHandleType =
            typeof body.paymentHandleType === 'string' &&
            body.paymentHandleType.trim()
              ? body.paymentHandleType.trim()
              : null;
        }
        if (typeof body.isMostWanted === 'boolean') {
          item.isMostWanted = body.isMostWanted;
        }
        if (typeof body.category === 'string' && body.category.trim()) {
          item.category = body.category.trim();
        }
        if (typeof body.imageId === 'string' && body.imageId.trim()) {
          item.imageId = body.imageId.trim();
        } else if (typeof body.imageUrl === 'string' && body.imageUrl.trim()) {
          const media = draft.media.find((m) => m.id === item.imageId);
          if (media) {
            media.url = body.imageUrl.trim();
            media.updatedAt = new Date().toISOString();
          } else {
            const newMediaId = generateDemoId('media-reg');
            draft.media.unshift({
              id: newMediaId,
              url: body.imageUrl.trim(),
              altText: `${item.name} product photo`,
              isDecorative: false,
              isSample: false,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            });
            item.imageId = newMediaId;
          }
        }
        item.updatedAt = new Date().toISOString();
        pushAuditVersion(draft, 'RegistryItem', item.id, item);
        return toRegistryItemDto(draft, item);
      });

      if (!updated) {
        return errorJson(404, 'Registry item not found');
      }
      return wrapMiddlewareJson(updated);
    }

    if (method === 'DELETE') {
      const deleted = store.mutate((draft) => {
        const idx = draft.registryItem.findIndex((r) => r.id === itemId);
        if (idx < 0) return false;
        const [removed] = draft.registryItem.splice(idx, 1);
        draft.contributor = draft.contributor.filter(
          (c) => c.registryItemId !== itemId,
        );
        pushAuditVersion(draft, 'RegistryItem', itemId, {
          deleted: true,
          previous: removed,
        });
        return true;
      });
      if (!deleted) {
        return errorJson(404, 'Registry item not found');
      }
      return wrapMiddlewareJson({ id: itemId, deleted: true });
    }
  }

  if (pathname === '/api/registry/contribute' && method === 'POST') {
    const body = await readJsonBody(request);
    const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';
    const name =
      typeof body.name === 'string' && body.name.trim()
        ? body.name.trim()
        : typeof body.purchaserName === 'string' && body.purchaserName.trim()
          ? body.purchaserName.trim()
          : '';
    const amount = Number(body.amount ?? 0);

    if (!itemId || !name || !Number.isFinite(amount) || amount <= 0) {
      return errorJson(
        400,
        'Valid itemId, contributor name, and positive amount are required.',
      );
    }

    const outcome = store.mutate((draft) => {
      const item = draft.registryItem.find((r) => r.id === itemId);
      if (!item) {
        return { errorStatus: 404, errorMessage: 'Registry item not found' } as const;
      }
      if (item.isSample) {
        return {
          errorStatus: 400,
          errorMessage:
            'Sample registry items do not accept contributions or payments.',
        } as const;
      }

      const nowIso = new Date().toISOString();
      const paymentIntentId =
        typeof body.paymentIntentId === 'string' && body.paymentIntentId.trim()
          ? body.paymentIntentId.trim()
          : null;
      const submittedCode =
        typeof body.code === 'string' && body.code.trim() ? body.code.trim() : null;
      const sessionCode = draft.guestSession?.code?.trim() || null;

      if (!draft.isAdminAuthenticated && submittedCode) {
        if (!sessionCode || sessionCode.toUpperCase() !== submittedCode.toUpperCase()) {
          return {
            errorStatus: 403,
            errorMessage:
              'Forbidden: Please verify your household invitation code before linking a contribution to a household.',
          } as const;
        }
      }

      const codeInput = draft.isAdminAuthenticated ? submittedCode : sessionCode;
      const matchedInvite = codeInput
        ? draft.invitationCode.find(
          (inv) => !inv.isSample && inv.code.toLowerCase() === codeInput.toLowerCase(),
        )
        : null;

      const readOptString = (val: unknown): string | null =>
        typeof val === 'string' && val.trim() ? val.trim() : null;

      const contributorId = generateDemoId('contrib');
      const newContributor: DemoContributorRecord = {
        id: contributorId,
        name,
        email:
          typeof body.email === 'string' && body.email.trim()
            ? body.email.trim()
            : matchedInvite?.email ?? null,
        addressLine1: readOptString(body.addressLine1),
        addressLine2: readOptString(body.addressLine2),
        city: readOptString(body.city),
        state: readOptString(body.state),
        zipCode: readOptString(body.zipCode),
        country: readOptString(body.country),
        isPlusOne: false,
        amount: Math.round(amount * 100) / 100,
        refundedAmount: 0,
        status: paymentIntentId ? 'CONFIRMED' : 'RESERVED',
        coverFee: Boolean(body.coverFee),
        feeAmount: body.coverFee
          ? Math.round(amount * 0.029 * 100 + 30) / 100
          : 0,
        date: nowIso,
        message: typeof body.message === 'string' ? body.message : null,
        thankYouStatus: 'Unsent',
        thankYouSentAt: null,
        thankYouEmailSentAt: null,
        thankYouNote: null,
        stripePaymentIntentId: paymentIntentId,
        stripeChargeId: paymentIntentId ? `ch_demo_${contributorId}` : null,
        transactionTimestamp: nowIso,
        confirmationEmailSentAt: nowIso,
        alertEmailSentAt: nowIso,
        reminderEmailSentAt: null,
        retailerOrderNumber:
          typeof body.retailerOrderNumber === 'string'
            ? body.retailerOrderNumber
            : null,
        carrier: typeof body.carrier === 'string' ? body.carrier : null,
        trackingNumber:
          typeof body.trackingNumber === 'string' ? body.trackingNumber : null,
        registryItemId: item.id,
        invitationCodeId: matchedInvite?.id ?? null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      draft.contributor.unshift(newContributor);
      recalculateRegistryItemTotals(draft, item.id);
      pushAuditVersion(draft, 'Contributor', newContributor.id, newContributor, name);

      const dto = toRegistryItemDto(draft, item, {
        maskPublic: !draft.isAdminAuthenticated,
        emptyPublicContributors: !draft.isAdminAuthenticated,
      });
      if (!paymentIntentId) {
        return {
          errorStatus: null,
          payload: {
            ...dto,
            claimActions: {
              confirmToken: encodeDemoClaimToken('confirm', contributorId),
              cancelToken: encodeDemoClaimToken('cancel', contributorId),
            },
          },
        } as const;
      }
      return { errorStatus: null, payload: dto } as const;
    });

    if (outcome.errorStatus !== null) {
      return errorJson(outcome.errorStatus, outcome.errorMessage);
    }
    return wrapMiddlewareJson(outcome.payload);
  }

  if (
    pathname === '/api/registry/claim' &&
    (method === 'GET' || method === 'POST')
  ) {
    if (method === 'GET') {
      const isHubMode =
        searchParams.get('hub') === '1' || searchParams.get('hub') === 'true';
      const token = searchParams.get('token')?.trim() ?? '';

      if (isHubMode) {
        const snapshot = store.getSnapshot();
        const config = getActiveAppConfig(snapshot);
        const sessionCode = snapshot.guestSession?.code?.trim() || '';
        const sessionInvite = sessionCode
          ? snapshot.invitationCode.find(
            (inv) => inv.code.toUpperCase() === sessionCode.toUpperCase(),
          )
          : null;
        const extraTokens = (searchParams.get('tokens') || '')
          .split(',')
          .map((t) => t.trim())
          .filter((t) => t.length > 0 && t !== token);

        if (!sessionInvite && !token && extraTokens.length === 0) {
          return errorJson(400, 'Missing or invalid claim token.');
        }

        const holdsMap = new Map<string, Record<string, unknown>>();
        let selectedContributorId: string | null = null;
        let selectedAction: 'confirm' | 'cancel' = 'confirm';

        const addContributorHold = (
          c: DemoContributorRecord,
          item: DemoRegistryItemRecord,
        ) => {
          const itemType = item.itemType || 'PHYSICAL';
          const mediaRecord = item.imageId
            ? snapshot.media.find((m) => m.id === item.imageId)
            : null;
          holdsMap.set(c.id, {
            contributorId: c.id,
            status: c.status,
            amount: c.amount,
            date: c.date,
            itemId: item.id,
            itemName: item.name,
            itemDescription: item.description,
            itemImageUrl: mediaRecord?.url ?? null,
            itemCategory: item.category,
            itemType,
            isGroupGift: Boolean(item.isGroupGift),
            vendorUrl: item.vendorUrl,
            paymentHandle: item.paymentHandle || config.defaultPaymentHandle || null,
            paymentHandleType:
              item.paymentHandleType || config.defaultPaymentHandleType || null,
            retailerOrderNumber: c.retailerOrderNumber,
            carrier: c.carrier,
            trackingNumber: c.trackingNumber,
            confirmToken: encodeDemoClaimToken('confirm', c.id),
            cancelToken: encodeDemoClaimToken('cancel', c.id),
          });
        };

        for (const candidate of [token, ...extraTokens].filter(Boolean)) {
          const decodedCandidate = decodeDemoClaimToken(candidate);
          if (!decodedCandidate) continue;
          const c = snapshot.contributor.find(
            (row) => row.id === decodedCandidate.contributorId,
          );
          const item = c?.registryItemId
            ? snapshot.registryItem.find((r) => r.id === c.registryItemId)
            : null;
          if (c && item && !item.isSample) {
            addContributorHold(c, item);
            if (candidate === token) {
              selectedContributorId = c.id;
              selectedAction = decodedCandidate.action;
            }
          }
        }

        if (sessionInvite) {
          for (const c of snapshot.contributor) {
            if (c.invitationCodeId === sessionInvite.id && c.status === 'RESERVED') {
              const item = c.registryItemId
                ? snapshot.registryItem.find((r) => r.id === c.registryItemId)
                : null;
              if (item && !item.isSample && !holdsMap.has(c.id)) {
                addContributorHold(c, item);
              }
            }
          }
        }

        const holds = Array.from(holdsMap.values());
        if (!sessionInvite && holds.length === 0) {
          return errorJson(401, 'This gift link is invalid or has expired.');
        }

        const hasPhysicalHold = holds.some(
          (h) => h.itemType === 'PHYSICAL' && h.status !== 'CANCELLED' && h.status !== 'REFUNDED',
        );
        const canDiscloseShipping =
          hasPhysicalHold ||
          (Boolean(sessionInvite) && config.shippingDisclosureTier !== 'POST_CLAIM_ONLY');
        const claimShipping =
          canDiscloseShipping && config.shippingAddressLine1
            ? {
              recipientName:
                config.shippingRecipientName ||
                `${config.partner1Name} & ${config.partner2Name}`,
              addressLine1: config.shippingAddressLine1,
              addressLine2: config.shippingAddressLine2 ?? '',
              city: config.shippingCity ?? '',
              state: config.shippingState ?? '',
              zip: config.shippingZip ?? '',
              country: config.shippingCountry ?? 'United States',
              phone: config.shippingPhone ?? '',
              deliveryNotes: config.shippingDeliveryNotes ?? '',
            }
            : null;

        return wrapMiddlewareJson({
          holds,
          maxPendingReservations: config.maxPendingReservations ?? 5,
          coupleNames:
            [config.partner1Name, config.partner2Name].filter(Boolean).join(' & ') ||
            'Alex & Taylor',
          shippingAddress: claimShipping,
          selectedContributorId:
            selectedContributorId ??
            (holds[0] ? String(holds[0].contributorId) : null),
          selectedAction,
        });
      }

      if (!token) {
        return errorJson(400, 'Missing or invalid claim token.');
      }
      const decoded = decodeDemoClaimToken(token);
      if (!decoded) {
        return errorJson(401, 'This gift link is invalid or has expired.');
      }
      const snapshot = store.getSnapshot();
      const contributor = snapshot.contributor.find(
        (c) => c.id === decoded.contributorId,
      );
      const item = contributor?.registryItemId
        ? snapshot.registryItem.find((r) => r.id === contributor.registryItemId)
        : null;
      if (!contributor || !item) {
        return errorJson(404, 'Gift reservation not found.');
      }
      const config = getActiveAppConfig(snapshot);
      const itemType = item.itemType || 'PHYSICAL';
      const claimShipping =
        itemType === 'PHYSICAL' && config.shippingAddressLine1
          ? {
            recipientName:
              config.shippingRecipientName ||
              `${config.partner1Name} & ${config.partner2Name}`,
            addressLine1: config.shippingAddressLine1,
            addressLine2: config.shippingAddressLine2 ?? '',
            city: config.shippingCity ?? '',
            state: config.shippingState ?? '',
            zip: config.shippingZip ?? '',
            country: config.shippingCountry ?? 'United States',
            phone: config.shippingPhone ?? '',
            deliveryNotes: config.shippingDeliveryNotes ?? '',
          }
          : null;
      return wrapMiddlewareJson({
        action: decoded.action,
        status: contributor.status,
        amount: contributor.amount,
        itemId: item.id,
        itemName: item.name,
        itemType,
        isGroupGift: Boolean(item.isGroupGift),
        vendorUrl: item.vendorUrl,
        ...(claimShipping ? { shippingAddress: claimShipping } : {}),
        paymentHandle: item.paymentHandle || config.defaultPaymentHandle || null,
        paymentHandleType:
          item.paymentHandleType || config.defaultPaymentHandleType || null,
      });
    }

    const body = await readJsonBody(request);
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const decoded = decodeDemoClaimToken(token);
    if (!decoded) {
      return errorJson(401, 'This gift link is invalid or has expired.');
    }

    const mutated = store.mutate((draft) => {
      const contributor = draft.contributor.find(
        (c) => c.id === decoded.contributorId,
      );
      const item = contributor?.registryItemId
        ? draft.registryItem.find((r) => r.id === contributor.registryItemId)
        : null;
      if (!contributor || !item) {
        return { kind: 'not_found' as const };
      }

      if (decoded.action === 'cancel' && contributor.status === 'CONFIRMED') {
        return {
          kind: 'conflict' as const,
          message:
            'Confirmed gifts cannot be cancelled via this link. Please contact the couple if you need assistance.',
        };
      }

      const targetStatus =
        decoded.action === 'confirm' ? 'CONFIRMED' : 'CANCELLED';
      const changed = contributor.status !== targetStatus;
      contributor.status = targetStatus;
      if (targetStatus === 'CONFIRMED') {
        if (typeof body.retailerOrderNumber === 'string' && body.retailerOrderNumber.trim()) {
          contributor.retailerOrderNumber = body.retailerOrderNumber.trim();
        }
        if (typeof body.carrier === 'string' && body.carrier.trim()) {
          contributor.carrier = body.carrier.trim();
        }
        if (typeof body.trackingNumber === 'string' && body.trackingNumber.trim()) {
          contributor.trackingNumber = body.trackingNumber.trim();
        }
      }
      if (
        targetStatus === 'CANCELLED' &&
        (contributor.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent'
      ) {
        contributor.thankYouStatus = 'Not Needed';
      }
      contributor.updatedAt = new Date().toISOString();
      recalculateRegistryItemTotals(draft, item.id);
      pushAuditVersion(draft, 'Contributor', contributor.id, contributor, 'Guest');

      return {
        kind: 'ok' as const,
        payload: {
          action: decoded.action,
          status: contributor.status,
          changed,
          item: toRegistryItemDto(draft, item, { maskPublic: true }),
        },
      };
    });

    if (mutated.kind === 'not_found') {
      return errorJson(404, 'Gift reservation not found.');
    }
    if (mutated.kind === 'conflict') {
      return errorJson(409, mutated.message);
    }
    return wrapMiddlewareJson(mutated.payload);
  }

  if (pathname === '/api/registry/payment-intent' && method === 'POST') {
    const body = await readJsonBody(request);
    const amount = Math.max(1, Number(body.amount ?? 50) || 50);
    const piId = generateDemoId('pi_demo');
    return wrapMiddlewareJson({
      clientSecret: `${piId}_secret_demo`,
      paymentIntentId: piId,
      amount: Math.round(amount * 100),
    });
  }

  if (pathname === '/api/registry/payment-intent/reconcile' && method === 'POST') {
    const body = await readJsonBody(request);
    const paymentIntentId =
      typeof body.paymentIntentId === 'string' ? body.paymentIntentId.trim() : '';
    const clientSecret =
      typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
    const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';
    if (!paymentIntentId || !clientSecret) {
      return errorJson(400, 'Missing or invalid paymentIntentId.');
    }
    const snapshot = store.getSnapshot();
    const target = itemId
      ? snapshot.registryItem.find((r) => r.id === itemId)
      : snapshot.registryItem[0];
    if (!target) {
      return errorJson(404, 'Item not found');
    }
    const itemDto = toRegistryItemDto(snapshot, target, { maskPublic: true });
    return wrapMiddlewareJson({
      reconciled: true,
      status: 'succeeded',
      itemId: target.id,
      item: itemDto,
      receipt: {
        itemId: target.id,
        paymentIntentId,
        contributorName: snapshot.guestSession?.guestName || 'Demo Guest',
        contributorEmail: null,
        baseAmount: target.price,
        feeAmount: 0,
        coverFee: false,
        totalChargeAmount: target.price,
        message: null,
      },
    });
  }

  if (pathname === '/api/registry/validate-code' && (method === 'GET' || method === 'POST')) {
    const rawCode =
      method === 'GET'
        ? searchParams.get('code')
        : String((await readJsonBody(request)).code ?? '');
    const code = rawCode?.trim().toUpperCase();
    if (!code) {
      return errorJson(400, 'Code is required.');
    }
    const snapshot = store.getSnapshot();
    const invite = snapshot.invitationCode.find(
      (inv) => inv.code.toUpperCase() === code,
    );
    if (
      !invite ||
      invite.partyTags.some(
        (tag) => tag.trim().toLowerCase() === 'address-collection',
      )
    ) {
      const envPasscode =
        typeof process !== 'undefined' && typeof process.env?.GUEST_PASSCODE === 'string'
          ? process.env.GUEST_PASSCODE.trim().toUpperCase()
          : '';
      if (code === 'WEDDING2026' || (envPasscode && code === envPasscode)) {
        return wrapMiddlewareJson({
          valid: false,
          reason: 'shared_passcode',
          error:
            'That looks like the shared site passcode rather than your personal household invitation code. Please check your invitation card or email for your household code.',
        });
      }
      return errorJson(404, 'Invalid invitation code.');
    }
    if (method === 'POST') {
      store.mutate((draft) => {
        const nowIso = new Date().toISOString();
        draft.guestSession = {
          code: invite.code,
          guestName: invite.guestName,
          sessionType: 'invite',
        };
        for (const rec of draft.broadcastRecipient) {
          if (rec.invitationCodeId === invite.id && rec.status === 'SENT') {
            rec.status = 'VIEWED';
            rec.updatedAt = nowIso;
          }
        }
      });
    }
    const resolvedEmail =
      typeof invite.email === 'string' && invite.email.trim().length > 0
        ? invite.email.trim()
        : null;
    const includeBootstrap =
      method === 'POST' && isBootstrapFlagEnabled(searchParams.get('bootstrap'));
    const postMutateSnapshot = includeBootstrap ? store.getSnapshot() : snapshot;
    const postMutateInvite =
      includeBootstrap
        ? (postMutateSnapshot.invitationCode.find(
          (inv) => inv.code.toUpperCase() === invite.code.toUpperCase(),
        ) ?? invite)
        : invite;
    return wrapMiddlewareJson({
      valid: true,
      guestName: invite.guestName,
      code: invite.code,
      email: resolvedEmail,
      ...(includeBootstrap
        ? { bootstrap: buildStaticDemoGuestBootstrap(postMutateSnapshot, postMutateInvite) }
        : {}),
    });
  }

  if (pathname === '/api/registry/session') {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const sessionCode = snapshot.guestSession?.code;
      const invite = sessionCode
        ? snapshot.invitationCode.find(
          (i) => i.code.toUpperCase() === sessionCode.toUpperCase(),
        )
        : null;
      if (
        !invite ||
        invite.partyTags.some(
          (tag) => tag.trim().toLowerCase() === 'address-collection',
        )
      ) {
        return wrapMiddlewareJson({
          isVerified: false,
          invitationCode: null,
          code: null,
          guestName: null,
          email: null,
        });
      }
      const resolvedEmail =
        typeof invite.email === 'string' && invite.email.trim().length > 0
          ? invite.email.trim()
          : null;
      return wrapMiddlewareJson({
        isVerified: true,
        invitationCode: invite.code,
        code: invite.code,
        guestName: invite.guestName,
        email: resolvedEmail,
      });
    }

    if (method === 'DELETE') {
      store.mutate((draft) => {
        draft.guestSession = null;
      });
      return wrapMiddlewareJson({
        isVerified: false,
        invitationCode: null,
        code: null,
        guestName: null,
        email: null,
      });
    }
  }

  if (pathname === '/api/registry/scrape' && method === 'POST') {
    const body = await readJsonBody(request);
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    if (!url) {
      return errorJson(400, 'Product URL is required.');
    }
    const snapshot = store.getSnapshot();
    let hostLabel = 'Curated Gift';
    try {
      const parsed = new URL(url);
      hostLabel = parsed.hostname.replace(/^www\./, '');
    } catch {
      hostLabel = 'Registry Gift';
    }
    const title = `Artisan Gift from ${hostLabel}`;
    return wrapMiddlewareJson({
      title,
      name: title,
      description: `Imported preview from ${url}`,
      price: 125,
      imageUrl: createDemoSvgDataUrl(title, hostLabel, snapshot.activeArchetype),
      vendorUrl: url,
      category: 'Home',
    });
  }

  if (pathname === '/api/registry/scrape/batch' && method === 'POST') {
    const body = await readJsonBody(request);
    const urls = Array.isArray(body.urls)
      ? body.urls.filter(
        (u): u is string => typeof u === 'string' && u.trim().length > 0,
      )
      : [];
    const snapshot = store.getSnapshot();
    const results = urls.map((url, idx) => {
      let hostLabel = 'Retailer';
      try {
        hostLabel = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        hostLabel = 'Store';
      }
      const title = `Gift Item ${idx + 1} (${hostLabel})`;
      return {
        url,
        success: true,
        data: {
          title,
          name: title,
          description: `Imported from ${url}`,
          price: 95 + idx * 25,
          imageUrl: createDemoSvgDataUrl(
            title,
            hostLabel,
            snapshot.activeArchetype,
          ),
          vendorUrl: url,
          category: 'Home',
        },
      };
    });
    return wrapMiddlewareJson({
      results,
      total: results.length,
      succeeded: results.length,
      failed: 0,
    });
  }

  if (pathname === '/api/registry/webhook/stripe' && method === 'POST') {
    return wrapMiddlewareJson({ received: true });
  }

  return null;
}
