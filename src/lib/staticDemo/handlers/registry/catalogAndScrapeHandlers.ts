import { sanitizeExternalRegistryHref } from '@/utils/externalRegistryPresets';
import { findSeededRegistryItemById } from '@/lib/sampleData/builder';
import { isFeatureEnabled } from '@/lib/modules';
import {
  projectGuestRegistryItem,
  projectGuestRegistryItems,
} from '@/lib/registry/groupGiftingProjection';
import type {
  DemoExternalRegistryRecord,
  DemoRegistryItemRecord,
  NormalizedDemoRequest,
  StaticDemoStore,
} from '../../types';
import {
  errorJson,
  generateDemoId,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import {
  getActiveAppConfig,
  pushAuditVersion,
  recalculateRegistryItemTotals,
  toRegistryItemDto,
} from '../../dtoMappers';
import { createDemoSvgDataUrl } from '../../svgAssets';
import {
  parseExternalProvider,
  parseItemType,
  resolveClientSafeCapabilities,
} from './shared';

export async function handleRegistryCatalogAndScrapeRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
  mode: 'browser' | 'msw',
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  if (pathname === '/api/registry/capabilities' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const capabilities = resolveClientSafeCapabilities(mode, snapshot);
    return wrapMiddlewareJson({
      success: true,
      ...capabilities,
      data: capabilities,
    });
  }

  if (pathname === '/api/registry/stores' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const includeHidden =
      searchParams.get('includeHidden') === 'true' && snapshot.isAdminAuthenticated;
    const excludeSample = searchParams.get('includeSample') === 'false';
    const stores = [...(snapshot.externalRegistry ?? [])]
      .filter(
        (s) =>
          (includeHidden || s.isVisible) &&
          (!excludeSample || !s.isSample),
      )
      .sort(
        (a, b) =>
          a.displayOrder - b.displayOrder || a.createdAt.localeCompare(b.createdAt),
      )
      .map((s) => ({ ...s, isSample: Boolean(s.isSample) }));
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
    const modeParam = searchParams.get('mode');
    if (modeParam !== null && modeParam !== 'full' && modeParam !== 'lookup') {
      return errorJson(400, 'Invalid query parameters: mode must be "full" or "lookup".');
    }

    const snapshot = store.getSnapshot();
    const category = searchParams.get('category')?.trim();
    const rawCategoriesList = searchParams.getAll('categories');
    const selectedCategories = [
      ...rawCategoriesList.flatMap((entry) => entry.split(',')),
      ...(category ? [category] : []),
    ]
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && entry !== 'All')
      .map((entry) => entry.toLowerCase());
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
    const giftType = searchParams.get('giftType')?.trim().toUpperCase() || 'ALL';
    const groupGiftsOnly =
      searchParams.get('groupGiftsOnly') === 'true' ||
      searchParams.get('groupGiftsOnly') === '1';
    const availableOnly =
      searchParams.get('availableOnly') === 'true' ||
      searchParams.get('availableOnly') === '1';
    const search = searchParams.get('search')?.trim().toLowerCase() || '';
    const sortBy = (
      searchParams.get('sortBy') ??
      searchParams.get('sort') ??
      ''
    )
      .trim()
      .toLowerCase();

    const groupGiftingEnabled = isFeatureEnabled(
      'groupGifting',
      getActiveAppConfig(snapshot).modules,
    );
    const excludeGroupGiftingRestricted =
      !snapshot.isAdminAuthenticated && !groupGiftingEnabled;

    const baseCatalog = excludeGroupGiftingRestricted
      ? projectGuestRegistryItems(snapshot.registryItem, false)
      : snapshot.registryItem;

    const filteredAndSorted = baseCatalog
      .filter((item) => {
        if (selectedCategories.length > 0) {
          if (!selectedCategories.includes(item.category.toLowerCase())) {
            return false;
          }
        }
        if (minPrice !== null && Number.isFinite(minPrice) && item.price < minPrice) {
          return false;
        }
        if (maxPrice !== null && Number.isFinite(maxPrice) && item.price > maxPrice) {
          return false;
        }
        if (!excludeGroupGiftingRestricted && giftType !== 'ALL') {
          const isFund =
            item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
          if (giftType === 'FUND' ? !isFund : isFund) {
            return false;
          }
        }
        if (!excludeGroupGiftingRestricted && groupGiftsOnly && !item.isGroupGift) {
          return false;
        }
        if (availableOnly && item.purchased) {
          return false;
        }
        if (search) {
          const matchesName = item.name?.toLowerCase().includes(search) ?? false;
          const matchesDesc = item.description?.toLowerCase().includes(search) ?? false;
          if (!matchesName && !matchesDesc) {
            return false;
          }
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
        if (sortBy === 'most-wanted') {
          return (
            Number(Boolean(b.isMostWanted)) - Number(Boolean(a.isMostWanted)) ||
            a.displayOrder - b.displayOrder ||
            (b.amountContributed ?? 0) - (a.amountContributed ?? 0) ||
            b.createdAt.localeCompare(a.createdAt)
          );
        }
        return (
          Number(Boolean(b.isMostWanted)) - Number(Boolean(a.isMostWanted)) ||
          a.displayOrder - b.displayOrder ||
          b.createdAt.localeCompare(a.createdAt)
        );
      });

    if (modeParam === 'lookup') {
      const lookupItems = filteredAndSorted.map((item) => ({
        id: item.id,
        name: item.name,
        category: item.category,
      }));
      return wrapMiddlewareJson({
        success: true,
        data: lookupItems,
        items: lookupItems,
      });
    }

    const responseItems = filteredAndSorted.map((item) =>
      toRegistryItemDto(snapshot, item, {
        maskPublic: !snapshot.isAdminAuthenticated,
      }),
    );
    return wrapMiddlewareJson({
      success: true,
      data: responseItems,
      items: responseItems,
    });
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
      const groupGiftingEnabled = isFeatureEnabled(
        'groupGifting',
        getActiveAppConfig(snapshot).modules,
      );
      const item = snapshot.registryItem.find((r) => r.id === itemId);
      if (!item) {
        const seededFallback = findSeededRegistryItemById(itemId, {
          includeContributors: snapshot.isAdminAuthenticated,
        });
        if (seededFallback) {
          if (!snapshot.isAdminAuthenticated && !groupGiftingEnabled) {
            const projected = projectGuestRegistryItem(seededFallback, false);
            if (!projected) {
              return errorJson(404, 'Registry item not found');
            }
            return wrapMiddlewareJson(projected);
          }
          return wrapMiddlewareJson(seededFallback);
        }
        return errorJson(404, 'Registry item not found');
      }
      const dto = toRegistryItemDto(snapshot, item, {
        maskPublic: !snapshot.isAdminAuthenticated,
      });
      if (!snapshot.isAdminAuthenticated && !groupGiftingEnabled) {
        const projected = projectGuestRegistryItem(dto, false);
        if (!projected) {
          return errorJson(404, 'Registry item not found');
        }
        return wrapMiddlewareJson(projected);
      }
      return wrapMiddlewareJson(dto);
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

  return null;
}
