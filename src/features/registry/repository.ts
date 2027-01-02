import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getHydratedGuestInvitation } from '@/lib/requestContext';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import { createAuditSnapshot, createBatchAuditSnapshots } from '@/lib/audit';
import { executeInTransaction } from '@/lib/transaction';
import {
  clearUploadAccessCache,
  invalidateUploadAccessCacheForUrls,
} from '@/lib/uploadAccessCache';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { ApiError } from '@/utils/ApiError';
import { generateSecureUUID } from '@/utils/uuid';
import { normalizeCategoryKey } from '@/utils/category';
import {
  REGISTRY_DEFAULT_PAGE_LIMIT,
  REGISTRY_MAX_CATALOG_LIMIT,
} from '@/utils/registryPagination';
import {
  buildArchetypeSeedData,
  findSeededContributorWithItem,
  findSeededRegistryItemById,
} from '@/lib/sampleData/builder';
import { isStaticExportBuild } from '@/lib/staticExport';
import type {
  ActiveCatalogCapabilitiesSummary,
  GetCatalogMetadataOptions,
  IRegistryRepository,
  GetClaimHubContributionsParams,
  GetItemLookupsOptions,
  GetItemsOptions,
  GetExternalRegistriesOptions,
  PaginatedRegistryItemLookups,
  PaginatedRegistryItems,
  RegistryCatalogFacets,
  RegistryCatalogMetadata,
  RegistryGiftTypeFilter,
  RegistryItemLookup,
  CreateRegistryItemInput,
  ContributorDeleteResult,
  ContributorLifecycleResult,
  ContributorRecord,
  OrderTrackingDetails,
  StripeLedgerReconciliationResult,
} from './types';
import { projectGuestRegistryItems } from '@/lib/registry/groupGiftingProjection';
import {
  AdminUpdateContributorInput,
  ContributorSchema,
  ContributorStatus,
  ExternalRegistryCreateInput,
  ExternalRegistryCreateInputSchema,
  ExternalRegistryDTO,
  ExternalRegistrySchema,
  RegistryItemSchema,
  RegistryItemDTO,
} from './schemas';
import { formatZodError } from '@/utils/validationPrimitives';
import {
  computeItemCapacity,
  isGroupGiftModeLocked,
  normalizeContributorStatus,
} from '@/lib/registry/capacityMath';
import { hasAddressCollectionTag, isAddressComplete } from './utils/invitation';

const MAX_ACTIVE_HOUSEHOLD_RESERVATIONS = 5;

interface PreparedBatchMediaRow {
  id: string;
  url: string;
  altText: string | null;
  isDecorative: boolean;
  isSample: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface PreparedBatchRegistryItemRow {
  id: string;
  itemType: 'PHYSICAL' | 'CASH_FUND' | 'EXPERIENCE_FUND';
  paymentHandleType: string | null;
  paymentHandle: string | null;
  name: string;
  price: number;
  quantity: number;
  category: string;
  description: string;
  imageId: string;
  vendorUrl: string | null;
  isGroupGift: boolean;
  isMostWanted: boolean;
  displayOrder: number;
  purchased: boolean;
  purchaserName: string | null;
  amountContributed: number;
  isSample: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface PersistedBatchRegistryItemRecord extends Record<string, unknown> {
  id: string;
  imageId: string;
  image: Record<string, unknown> | null;
  contributors: unknown[];
}

function isMockDelegateFn(fn: unknown): boolean {
  return Boolean(
    fn &&
      typeof fn === 'function' &&
      ('_isMockFunction' in fn || 'mock' in fn)
  );
}

function compareItemIds(a?: string, b?: string): number {
  const idA = a ?? '';
  const idB = b ?? '';
  if (idA < idB) return -1;
  if (idA > idB) return 1;
  return 0;
}

/**
 * @class RegistryRepository
 * @description Provides data access methods for the `RegistryItem` model using Prisma.
 * This class abstracts the database interactions from the service layer.
 */
class RegistryRepository implements IRegistryRepository {
  constructor(public client: any = prisma) {}

  private normalizeCategories(category?: string, categories?: string[]): string[] {
    const raw: string[] = [];
    if (Array.isArray(categories)) {
      raw.push(...categories);
    }
    if (typeof category === 'string' && category.trim()) {
      raw.push(category);
    }
    const deduped = new Map<string, string>();
    for (const entry of raw) {
      const key = normalizeCategoryKey(entry);
      if (key && key !== 'all' && !deduped.has(key)) {
        deduped.set(key, entry.trim().replace(/\s+/g, ' '));
      }
    }
    return Array.from(deduped.values());
  }

  private buildItemQueryParams(options: {
    page?: number;
    limit?: number;
    category?: string;
    categories?: string[];
    minPrice?: number;
    maxPrice?: number;
    giftType?: RegistryGiftTypeFilter;
    groupGiftsOnly?: boolean;
    availableOnly?: boolean;
    search?: string;
    excludeGroupGiftingRestricted?: boolean;
    sortBy?: string;
  }) {
    const {
      page = 1,
      limit = REGISTRY_DEFAULT_PAGE_LIMIT,
      category,
      categories,
      minPrice,
      maxPrice,
      giftType,
      groupGiftsOnly,
      availableOnly,
      search,
      excludeGroupGiftingRestricted = false,
      sortBy,
    } = options;

    const normalizedPage = Math.max(1, Math.floor(page || 1));
    const normalizedLimit = Math.min(
      REGISTRY_MAX_CATALOG_LIMIT,
      Math.max(1, Math.floor(limit || REGISTRY_DEFAULT_PAGE_LIMIT))
    );
    const skip = (normalizedPage - 1) * normalizedLimit;
    const take = normalizedLimit;

    const normalizedCategories = this.normalizeCategories(category, categories);
    const trimmedSearch = search?.trim() || undefined;
    const effectiveGiftType: RegistryGiftTypeFilter | undefined =
      excludeGroupGiftingRestricted ? undefined : giftType;
    const effectiveGroupGiftsOnly =
      Boolean(groupGiftsOnly) && !excludeGroupGiftingRestricted;

    const where: Record<string, unknown> = {};
    const andClauses: Array<Record<string, unknown>> = [];

    if (normalizedCategories.length === 1) {
      where.category = { equals: normalizedCategories[0], mode: 'insensitive' };
    } else if (normalizedCategories.length > 1) {
      where.category = { in: normalizedCategories, mode: 'insensitive' };
    }

    if (minPrice !== undefined || maxPrice !== undefined) {
      const priceFilter: { gte?: number; lte?: number } = {};
      if (minPrice !== undefined) {
        priceFilter.gte = minPrice;
      }
      if (maxPrice !== undefined) {
        priceFilter.lte = maxPrice;
      }
      where.price = priceFilter;
    }

    if (excludeGroupGiftingRestricted) {
      andClauses.push({
        itemType: { notIn: ['CASH_FUND', 'EXPERIENCE_FUND'] },
      });
    } else if (effectiveGiftType === 'FUND') {
      andClauses.push({
        itemType: { in: ['CASH_FUND', 'EXPERIENCE_FUND'] },
      });
    } else if (effectiveGiftType === 'PHYSICAL') {
      andClauses.push({
        itemType: { notIn: ['CASH_FUND', 'EXPERIENCE_FUND'] },
      });
    }

    if (effectiveGroupGiftsOnly) {
      where.isGroupGift = true;
    }

    if (availableOnly) {
      where.purchased = false;
    }

    if (trimmedSearch) {
      andClauses.push({
        OR: [
          { name: { contains: trimmedSearch, mode: 'insensitive' } },
          { description: { contains: trimmedSearch, mode: 'insensitive' } },
        ],
      });
    }

    if (andClauses.length > 0) {
      where.AND = andClauses;
    }

    let orderBy: Array<Record<string, 'asc' | 'desc'>> = [];
    if (sortBy === 'price-asc') {
      orderBy = [{ price: 'asc' }, { id: 'asc' }];
    } else if (sortBy === 'price-desc') {
      orderBy = [{ price: 'desc' }, { id: 'asc' }];
    } else if (sortBy === 'most-wanted') {
      orderBy = [
        { isMostWanted: 'desc' },
        { displayOrder: 'asc' },
        { amountContributed: 'desc' },
        { createdAt: 'desc' },
        { id: 'asc' },
      ];
    } else {
      orderBy = [
        { isMostWanted: 'desc' },
        { displayOrder: 'asc' },
        { createdAt: 'desc' },
        { id: 'asc' },
      ];
    }

    const queryWhere = Object.keys(where).length > 0 ? { where } : {};

    return {
      normalizedPage,
      normalizedLimit,
      skip,
      take,
      category,
      normalizedCategories,
      minPrice,
      maxPrice,
      giftType: effectiveGiftType,
      groupGiftsOnly: effectiveGroupGiftsOnly,
      availableOnly: Boolean(availableOnly),
      search: trimmedSearch,
      excludeGroupGiftingRestricted,
      sortBy,
      queryWhere,
      orderBy,
    };
  }

  private filterAndSortSeededItems<
    T extends {
      id?: string;
      name?: string;
      description?: string;
      category: string;
      price: number;
      itemType?: string | null;
      isGroupGift?: boolean | null;
      purchased?: boolean | null;
      isMostWanted?: boolean;
      displayOrder?: number;
      amountContributed?: number | null;
      contributors?: unknown[];
    },
  >(
    items: T[],
    options: {
      category?: string;
      categories?: string[];
      minPrice?: number;
      maxPrice?: number;
      giftType?: RegistryGiftTypeFilter;
      groupGiftsOnly?: boolean;
      availableOnly?: boolean;
      search?: string;
      excludeGroupGiftingRestricted?: boolean;
      sortBy?: string;
    }
  ): T[] {
    let seeded = [...items];
    if (options.excludeGroupGiftingRestricted) {
      seeded = projectGuestRegistryItems(seeded, false);
    }

    const targetCategories = this.normalizeCategories(options.category, options.categories);
    if (targetCategories.length > 0) {
      const categorySet = new Set(targetCategories.map((c) => normalizeCategoryKey(c)));
      seeded = seeded.filter((item) => categorySet.has(normalizeCategoryKey(item.category)));
    }
    if (options.minPrice !== undefined) {
      seeded = seeded.filter((item) => item.price >= options.minPrice!);
    }
    if (options.maxPrice !== undefined) {
      seeded = seeded.filter((item) => item.price <= options.maxPrice!);
    }
    if (!options.excludeGroupGiftingRestricted && options.giftType && options.giftType !== 'ALL') {
      seeded = seeded.filter((item) => {
        const isFund = item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
        return options.giftType === 'FUND' ? isFund : !isFund;
      });
    }
    if (!options.excludeGroupGiftingRestricted && options.groupGiftsOnly) {
      seeded = seeded.filter((item) => Boolean(item.isGroupGift));
    }
    if (options.availableOnly) {
      seeded = seeded.filter((item) => !item.purchased);
    }
    if (options.search && options.search.trim()) {
      const needle = options.search.trim().toLowerCase();
      seeded = seeded.filter(
        (item) =>
          (item.name?.toLowerCase().includes(needle) ?? false) ||
          (item.description?.toLowerCase().includes(needle) ?? false)
      );
    }

    if (options.sortBy === 'price-asc') {
      seeded.sort((a, b) => {
        const priceDiff = a.price - b.price;
        return priceDiff !== 0 ? priceDiff : compareItemIds(a.id, b.id);
      });
    } else if (options.sortBy === 'price-desc') {
      seeded.sort((a, b) => {
        const priceDiff = b.price - a.price;
        return priceDiff !== 0 ? priceDiff : compareItemIds(a.id, b.id);
      });
    } else if (options.sortBy === 'most-wanted') {
      seeded.sort((a, b) => {
        const priorityDiff = Number(Boolean(b.isMostWanted)) - Number(Boolean(a.isMostWanted));
        if (priorityDiff !== 0) return priorityDiff;
        const orderDiff = (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
        if (orderDiff !== 0) return orderDiff;
        const contributedDiff = (b.amountContributed ?? 0) - (a.amountContributed ?? 0);
        if (contributedDiff !== 0) return contributedDiff;
        const contributorsDiff = (b.contributors?.length ?? 0) - (a.contributors?.length ?? 0);
        if (contributorsDiff !== 0) return contributorsDiff;
        return compareItemIds(a.id, b.id);
      });
    } else {
      seeded.sort((a, b) => {
        const priorityDiff = Number(Boolean(b.isMostWanted)) - Number(Boolean(a.isMostWanted));
        if (priorityDiff !== 0) return priorityDiff;
        const orderDiff = (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
        if (orderDiff !== 0) return orderDiff;
        return compareItemIds(a.id, b.id);
      });
    }

    return seeded;
  }

  /**
   * Retrieves paginated registry items from the database with optional filtering.
   * @param {GetItemsOptions} [options] - Options for pagination, relation loading, and filters.
   * @returns {Promise<PaginatedRegistryItems>} A promise that resolves to paginated registry items with metadata.
   */
  async getAllItems(options: GetItemsOptions = {}): Promise<PaginatedRegistryItems> {
    const { includeContributors = false } = options;
    const {
      normalizedPage,
      normalizedLimit,
      skip,
      take,
      category,
      normalizedCategories,
      minPrice,
      maxPrice,
      giftType,
      groupGiftsOnly,
      availableOnly,
      search,
      excludeGroupGiftingRestricted,
      sortBy,
      queryWhere,
      orderBy,
    } = this.buildItemQueryParams(options);

    if (isStaticExportBuild()) {
      const seeded = this.filterAndSortSeededItems(
        buildArchetypeSeedData('classic').registryItems.map((item) =>
          includeContributors ? item : { ...item, contributors: [] }
        ),
        {
          category,
          categories: normalizedCategories,
          minPrice,
          maxPrice,
          giftType,
          groupGiftsOnly,
          availableOnly,
          search,
          excludeGroupGiftingRestricted,
          sortBy,
        }
      );

      const total = seeded.length;
      const items = seeded
        .slice(skip, skip + take)
        .map((entry) => RegistryItemSchema.parse(entry));
      const totalPages = Math.ceil(total / normalizedLimit);

      return {
        items,
        total,
        page: normalizedPage,
        limit: normalizedLimit,
        totalPages,
      };
    }

    const include: { image: boolean; contributors?: boolean } = { image: true };
    if (includeContributors) {
      include.contributors = true;
    }

    const [rawTotal, items] = await Promise.all([
      typeof this.client.registryItem?.count === 'function'
        ? this.client.registryItem.count(queryWhere)
        : Promise.resolve(undefined),
      this.client.registryItem.findMany({
        ...queryWhere,
        include,
        orderBy,
        skip,
        take,
      }),
    ]);

    const parsedItems = items.map((item: any) => RegistryItemSchema.parse(item));
    const total = typeof rawTotal === 'number' ? rawTotal : parsedItems.length;
    const totalPages = Math.ceil(total / normalizedLimit);

    return {
      items: parsedItems,
      total,
      page: normalizedPage,
      limit: normalizedLimit,
      totalPages,
    };
  }

  /**
   * Retrieves lightweight paginated registry item lookups (`id`, `name`, `category`)
   * without relation joins or full schema parsing.
   */
  async getItemLookups(options: GetItemLookupsOptions = {}): Promise<PaginatedRegistryItemLookups> {
    const {
      normalizedPage,
      normalizedLimit,
      skip,
      take,
      category,
      normalizedCategories,
      minPrice,
      maxPrice,
      giftType,
      groupGiftsOnly,
      availableOnly,
      search,
      excludeGroupGiftingRestricted,
      sortBy,
      queryWhere,
      orderBy,
    } = this.buildItemQueryParams(options);

    if (isStaticExportBuild()) {
      const seeded = this.filterAndSortSeededItems(
        [...buildArchetypeSeedData('classic').registryItems],
        {
          category,
          categories: normalizedCategories,
          minPrice,
          maxPrice,
          giftType,
          groupGiftsOnly,
          availableOnly,
          search,
          excludeGroupGiftingRestricted,
          sortBy,
        }
      );

      const total = seeded.length;
      const items: RegistryItemLookup[] = seeded
        .slice(skip, skip + take)
        .map((entry) => ({
          id: entry.id,
          name: entry.name,
          category: entry.category,
        }));
      const totalPages = Math.ceil(total / normalizedLimit);

      return {
        items,
        total,
        page: normalizedPage,
        limit: normalizedLimit,
        totalPages,
      };
    }

    const rawTotal = typeof this.client.registryItem?.count === 'function'
      ? await this.client.registryItem.count(queryWhere)
      : undefined;

    if (excludeGroupGiftingRestricted) {
      const rows = (await this.client.registryItem.findMany({
        ...queryWhere,
        select: {
          id: true,
          name: true,
          category: true,
          itemType: true,
          isGroupGift: true,
          price: true,
          amountContributed: true,
        },
        orderBy,
        skip,
        take,
      })) as Array<{
        id: string;
        name: string;
        category: string;
        itemType?: string | null;
        isGroupGift?: boolean | null;
        price?: number | null;
        amountContributed?: number | null;
      }>;

      const projected = projectGuestRegistryItems(rows, false);
      const removedCount = rows.length - projected.length;
      const total =
        typeof rawTotal === 'number'
          ? Math.max(projected.length, rawTotal - removedCount)
          : projected.length;
      const totalPages = Math.ceil(total / normalizedLimit);

      return {
        items: projected.map(({ id, name, category: itemCategory }) => ({
          id,
          name,
          category: itemCategory,
        })),
        total,
        page: normalizedPage,
        limit: normalizedLimit,
        totalPages,
      };
    }

    const rows = (await this.client.registryItem.findMany({
      ...queryWhere,
      select: {
        id: true,
        name: true,
        category: true,
      },
      orderBy,
      skip,
      take,
    })) as RegistryItemLookup[];

    const items: RegistryItemLookup[] = rows.map(({ id, name, category: itemCategory }) => ({
      id,
      name,
      category: itemCategory,
    }));
    const total = typeof rawTotal === 'number' ? rawTotal : items.length;
    const totalPages = Math.ceil(total / normalizedLimit);

    return {
      items,
      total,
      page: normalizedPage,
      limit: normalizedLimit,
      totalPages,
    };
  }

  /**
   * Retrieves a single registry item by its ID.
   * @param {string} id - The unique identifier of the item.
   * @param {object} [options] - Options for relation loading.
   * @param {boolean} [options.includeContributors=false] - Whether to include relational contributor records.
   * @returns {Promise<RegistryItemDTO | null>} A promise that resolves to the registry item or null if not found.
   */
  async getItemById(id: string, options: { includeContributors?: boolean } = {}) {
    const { includeContributors = false } = options;
    if (isStaticExportBuild()) {
      const seededItem = findSeededRegistryItemById(id, { includeContributors });
      return seededItem ? RegistryItemSchema.parse(seededItem) : null;
    }

    const include: { image: boolean; contributors?: boolean } = { image: true };
    if (includeContributors) {
      include.contributors = true;
    }
    const item = await this.client.registryItem.findUnique({
      where: { id },
      include,
    });
    return item ? RegistryItemSchema.parse(item) : null;
  }

  async getActiveCatalogCapabilitiesSummary(): Promise<ActiveCatalogCapabilitiesSummary> {
    if (isStaticExportBuild()) {
      const seedData = buildArchetypeSeedData('classic');
      const seeded = seedData.registryItems.filter((item) => !item.isSample);
      const seededStores = (
        seedData as { externalRegistries?: ExternalRegistryDTO[] }
      ).externalRegistries ?? [];
      return {
        hasActivePhysicalItems: seeded.some(
          (item) =>
            (item.itemType ?? 'PHYSICAL') === 'PHYSICAL' &&
            (/^https?:\/\//i.test(item.vendorUrl?.trim() ?? '') || Boolean(item.isGroupGift))
        ),
        hasActiveFundsOrGroupGifts: seeded.some(
          (item) =>
            (!item.purchased ||
              (item.contributors ?? []).some((c) => c.status === 'RESERVED')) &&
            (item.itemType === 'CASH_FUND' ||
              item.itemType === 'EXPERIENCE_FUND' ||
              Boolean(item.isGroupGift)) &&
            !item.paymentHandle?.trim()
        ),
        hasActiveExternalRegistries: seededStores.some(
          (store) => !store.isSample && store.isVisible !== false
        ),
      };
    }

    if (typeof this.client?.registryItem?.findFirst === 'function') {
      const [activePhysical, activeFundOrGroup, activeExternalRegistry] = await Promise.all([
        this.client.registryItem.findFirst({
          where: {
            isSample: false,
            itemType: 'PHYSICAL',
            OR: [
              { vendorUrl: { startsWith: 'http://', mode: 'insensitive' } },
              { vendorUrl: { startsWith: 'https://', mode: 'insensitive' } },
              { isGroupGift: true },
            ],
          },
          select: { id: true },
        }),
        this.client.registryItem.findFirst({
          where: {
            isSample: false,
            AND: [
              {
                OR: [
                  { purchased: false },
                  { contributors: { some: { status: 'RESERVED' } } },
                ],
              },
              {
                OR: [
                  { itemType: { in: ['CASH_FUND', 'EXPERIENCE_FUND'] } },
                  { isGroupGift: true },
                ],
              },
              {
                OR: [{ paymentHandle: null }, { paymentHandle: '' }],
              },
            ],
          },
          select: { id: true },
        }),
        typeof this.client?.externalRegistry?.findFirst === 'function'
          ? this.client.externalRegistry.findFirst({
            where: {
              isSample: false,
              isVisible: true,
            },
            select: { id: true },
          })
          : Promise.resolve(null),
      ]);

      return {
        hasActivePhysicalItems: Boolean(activePhysical),
        hasActiveFundsOrGroupGifts: Boolean(activeFundOrGroup),
        hasActiveExternalRegistries: Boolean(activeExternalRegistry),
      };
    }

    return {
      hasActivePhysicalItems: true,
      hasActiveFundsOrGroupGifts: true,
      hasActiveExternalRegistries: true,
    };
  }

  private computeFacetsFromRows(
    rows: Array<{
      category?: string | null;
      itemType?: string | null;
      price?: number | null;
      _min?: { price?: number | null };
      _max?: { price?: number | null };
    }>
  ): RegistryCatalogFacets {
    const categorySet = new Set<string>();
    let minPrice: number | null = null;
    let maxPrice: number | null = null;
    let hasPhysicalItems = false;

    for (const row of rows) {
      const trimmedCategory = typeof row.category === 'string' ? row.category.trim() : '';
      if (trimmedCategory) {
        categorySet.add(trimmedCategory);
      }
      if (row.itemType !== 'CASH_FUND' && row.itemType !== 'EXPERIENCE_FUND') {
        hasPhysicalItems = true;
      }
      const rowMin =
        typeof row._min?.price === 'number'
          ? row._min.price
          : typeof row.price === 'number'
            ? row.price
            : null;
      const rowMax =
        typeof row._max?.price === 'number'
          ? row._max.price
          : typeof row.price === 'number'
            ? row.price
            : null;
      if (rowMin !== null && Number.isFinite(rowMin)) {
        minPrice = minPrice === null ? rowMin : Math.min(minPrice, rowMin);
      }
      if (rowMax !== null && Number.isFinite(rowMax)) {
        maxPrice = maxPrice === null ? rowMax : Math.max(maxPrice, rowMax);
      }
    }

    return {
      categories: Array.from(categorySet).sort(),
      minPrice: minPrice === null ? null : Math.floor(minPrice),
      maxPrice: maxPrice === null ? null : Math.ceil(maxPrice),
      hasPhysicalItems,
    };
  }

  /**
   * Computes lightweight full-catalog facets (`categories`, `minPrice`, `maxPrice`,
   * `hasPhysicalItems`) and optionally checks viewer capability flags without scanning
   * full item rows or duplicating ExternalRegistry queries.
   */
  async getCatalogMetadata(
    options: GetCatalogMetadataOptions = {}
  ): Promise<RegistryCatalogMetadata> {
    const {
      excludeGroupGiftingRestricted = false,
      includePhysicalCapabilityCheck = false,
      includeFundsOrGroupGiftsCapabilityCheck = false,
    } = options;

    if (isStaticExportBuild()) {
      const seedData = buildArchetypeSeedData('classic');
      const allSeeded = seedData.registryItems;
      const visibleSeeded = excludeGroupGiftingRestricted
        ? projectGuestRegistryItems(allSeeded, false)
        : allSeeded;
      const nonSample = allSeeded.filter((item) => !item.isSample);
      return {
        facets: this.computeFacetsFromRows(visibleSeeded),
        hasActivePhysicalItems: includePhysicalCapabilityCheck
          ? nonSample.some(
            (item) =>
              (item.itemType ?? 'PHYSICAL') === 'PHYSICAL' &&
                (/^https?:\/\//i.test(item.vendorUrl?.trim() ?? '') || Boolean(item.isGroupGift))
          )
          : false,
        hasActiveFundsOrGroupGifts: includeFundsOrGroupGiftsCapabilityCheck
          ? nonSample.some(
            (item) =>
              (!item.purchased ||
                  (item.contributors ?? []).some((c) => c.status === 'RESERVED')) &&
                (item.itemType === 'CASH_FUND' ||
                  item.itemType === 'EXPERIENCE_FUND' ||
                  Boolean(item.isGroupGift)) &&
                !item.paymentHandle?.trim()
          )
          : false,
      };
    }

    const facetWhere = excludeGroupGiftingRestricted
      ? { itemType: { notIn: ['CASH_FUND', 'EXPERIENCE_FUND'] } }
      : undefined;

    const facetsPromise: Promise<RegistryCatalogFacets> =
      typeof this.client?.registryItem?.groupBy === 'function'
        ? this.client.registryItem
          .groupBy({
            by: ['category', 'itemType'],
            ...(facetWhere ? { where: facetWhere } : {}),
            _min: { price: true },
            _max: { price: true },
          })
          .then((rows: Array<{ category?: string | null; itemType?: string | null; _min?: { price?: number | null }; _max?: { price?: number | null } }>) =>
            this.computeFacetsFromRows(rows)
          )
        : typeof this.client?.registryItem?.findMany === 'function'
          ? this.client.registryItem
            .findMany({
              ...(facetWhere ? { where: facetWhere } : {}),
              select: { category: true, price: true, itemType: true },
            })
            .then((rows: Array<{ category?: string | null; price?: number | null; itemType?: string | null }>) =>
              this.computeFacetsFromRows(rows)
            )
          : Promise.resolve({
            categories: [],
            minPrice: null,
            maxPrice: null,
            hasPhysicalItems: false,
          });

    const canFindFirst = typeof this.client?.registryItem?.findFirst === 'function';

    const physicalPromise =
      includePhysicalCapabilityCheck && canFindFirst
        ? this.client.registryItem.findFirst({
          where: {
            isSample: false,
            itemType: 'PHYSICAL',
            OR: [
              { vendorUrl: { startsWith: 'http://', mode: 'insensitive' } },
              { vendorUrl: { startsWith: 'https://', mode: 'insensitive' } },
              { isGroupGift: true },
            ],
          },
          select: { id: true },
        })
        : Promise.resolve(includePhysicalCapabilityCheck ? true : null);

    const fundsOrGroupPromise =
      includeFundsOrGroupGiftsCapabilityCheck && canFindFirst
        ? this.client.registryItem.findFirst({
          where: {
            isSample: false,
            AND: [
              {
                OR: [
                  { purchased: false },
                  { contributors: { some: { status: 'RESERVED' } } },
                ],
              },
              {
                OR: [
                  { itemType: { in: ['CASH_FUND', 'EXPERIENCE_FUND'] } },
                  { isGroupGift: true },
                ],
              },
              {
                OR: [{ paymentHandle: null }, { paymentHandle: '' }],
              },
            ],
          },
          select: { id: true },
        })
        : Promise.resolve(includeFundsOrGroupGiftsCapabilityCheck ? true : null);

    const [facets, activePhysical, activeFundOrGroup] = await Promise.all([
      facetsPromise,
      physicalPromise,
      fundsOrGroupPromise,
    ]);

    return {
      facets,
      hasActivePhysicalItems: Boolean(activePhysical),
      hasActiveFundsOrGroupGifts: Boolean(activeFundOrGroup),
    };
  }

  private async persistItem(
    client: any,
    data: CreateRegistryItemInput,
    options: {
      auditAuthor: string;
      fallbackCategory: string | undefined;
    }
  ): Promise<RegistryItemDTO> {
    let mediaId = data.imageId;
    if (!mediaId && (data.imageUrl || data.imageAlt || data.imageDecorative !== undefined)) {
      const media = await client.media.create({
        data: {
          url: data.imageUrl || '/images/placeholder.png',
          altText: data.imageAlt,
          isDecorative: data.imageDecorative || false,
        },
      });
      invalidateUploadAccessCacheForUrls([media.url]);
      mediaId = media.id;
    } else if (!mediaId) {
      const media = await client.media.create({
        data: {
          url: '/images/placeholder.png',
          isDecorative: true,
        },
      });
      invalidateUploadAccessCacheForUrls([media.url]);
      mediaId = media.id;
    }

    const itemType = data.itemType || 'PHYSICAL';
    const isFund = itemType === 'CASH_FUND' || itemType === 'EXPERIENCE_FUND';

    const item = await client.registryItem.create({
      data: {
        itemType,
        paymentHandleType: data.paymentHandleType || null,
        paymentHandle: data.paymentHandle || null,
        name: data.name,
        price: data.price,
        quantity: isFund ? 1 : (data.quantity ?? 1),
        category:
          options.fallbackCategory !== undefined
            ? data.category || options.fallbackCategory
            : data.category,
        description: data.description || '',
        imageId: mediaId,
        vendorUrl: data.vendorUrl || null,
        isGroupGift: isFund ? true : (data.isGroupGift ?? false),
        isMostWanted: data.isMostWanted ?? false,
        displayOrder: data.displayOrder ?? 0,
        contributors: {
          create: [],
        },
      },
      include: {
        image: true,
        contributors: true,
      },
    });

    await createAuditSnapshot('RegistryItem', item.id, item, options.auditAuthor, client);
    if (item.imageId) {
      invalidatePhotoPollSnapshotCache();
    }
    return RegistryItemSchema.parse(item);
  }

  /**
   * Creates a new registry item in the database.
   * @param {Omit<RegistryItemDTO, 'id' | 'contributors' | 'createdAt' | 'updatedAt' | 'amountContributed' | 'purchased'>} data - The data for the new item.
   * @returns {Promise<RegistryItemDTO>} A promise that resolves to the newly created registry item.
   */
  async createItem(data: CreateRegistryItemInput) {
    return this.persistItem(this.client, data, {
      auditAuthor: 'Guest/User',
      fallbackCategory: undefined,
    });
  }

  /**
   * Creates multiple registry items atomically within a database transaction.
   * Uses bulk `createMany` writes with client-generated UUIDs and monotonic timestamps,
   * records audit snapshots in one batch, and evicts caches once after commit.
   * If any item insertion fails, all mutations are rolled back and caches stay intact.
   *
   * @param {Array} items - Array of registry items to insert.
   * @returns {Promise<RegistryItemDTO[]>} A promise resolving to the created items.
   */
  async createBatchItems(items: CreateRegistryItemInput[]): Promise<RegistryItemDTO[]> {
    if (items.length === 0) {
      return [];
    }

    const baseNowMs = Date.now();
    const preparedEntries = items.map((data, index) => {
      const timestamp = new Date(baseNowMs + index);
      const itemId = generateSecureUUID();
      const existingImageId = data.imageId || null;

      let mediaRow: PreparedBatchMediaRow | null = null;
      if (!existingImageId && (data.imageUrl || data.imageAlt || data.imageDecorative !== undefined)) {
        mediaRow = {
          id: generateSecureUUID(),
          url: data.imageUrl || '/images/placeholder.png',
          altText: data.imageAlt ?? null,
          isDecorative: data.imageDecorative || false,
          isSample: false,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
      } else if (!existingImageId) {
        mediaRow = {
          id: generateSecureUUID(),
          url: '/images/placeholder.png',
          altText: null,
          isDecorative: true,
          isSample: false,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
      }

      const itemType = data.itemType || 'PHYSICAL';
      const isFund = itemType === 'CASH_FUND' || itemType === 'EXPERIENCE_FUND';
      const resolvedImageId = existingImageId ?? mediaRow!.id;

      const itemRow: PreparedBatchRegistryItemRow = {
        id: itemId,
        itemType,
        paymentHandleType: data.paymentHandleType || null,
        paymentHandle: data.paymentHandle || null,
        name: data.name,
        price: data.price,
        quantity: isFund ? 1 : (data.quantity ?? 1),
        category: data.category || 'Uncategorized',
        description: data.description || '',
        imageId: resolvedImageId,
        vendorUrl: data.vendorUrl || null,
        isGroupGift: isFund ? true : (data.isGroupGift ?? false),
        isMostWanted: data.isMostWanted ?? false,
        displayOrder: data.displayOrder ?? 0,
        purchased: false,
        purchaserName: null,
        amountContributed: 0,
        isSample: false,
        createdAt: timestamp,
        updatedAt: timestamp,
      };

      return {
        existingImageId,
        mediaRow,
        itemRow,
      };
    });

    const runTransaction = async (txClient: any) => {
      const createdMediaByEntryIndex = new Map<number, Record<string, unknown>>();
      const createdMediaUrls: string[] = [];
      const newMediaEntries = preparedEntries
        .map((entry, index) => ({ entry, index }))
        .filter((pair): pair is { entry: (typeof preparedEntries)[number] & { mediaRow: PreparedBatchMediaRow }; index: number } => pair.entry.mediaRow !== null);

      if (newMediaEntries.length > 0) {
        if (typeof txClient?.media?.createMany === 'function') {
          const mediaRowsToInsert = newMediaEntries.map(({ entry }) => entry.mediaRow);
          await txClient.media.createMany({ data: mediaRowsToInsert });
          for (const { entry, index } of newMediaEntries) {
            createdMediaByEntryIndex.set(index, entry.mediaRow as unknown as Record<string, unknown>);
            createdMediaUrls.push(entry.mediaRow.url);
          }
        } else {
          for (const { entry, index } of newMediaEntries) {
            const created = txClient?.media?.create
              ? await txClient.media.create({ data: entry.mediaRow })
              : {};
            const persistedMedia = {
              ...entry.mediaRow,
              ...(created && typeof created === 'object' ? created : {}),
            } as Record<string, unknown>;
            createdMediaByEntryIndex.set(index, persistedMedia);
            if (typeof persistedMedia.url === 'string') {
              createdMediaUrls.push(persistedMedia.url);
            }
          }
        }
      }

      const existingImageIds = Array.from(
        new Set(
          preparedEntries
            .map((entry) => entry.existingImageId)
            .filter((id): id is string => Boolean(id))
        )
      );
      const existingMediaById = new Map<string, Record<string, unknown>>();
      if (existingImageIds.length > 0 && typeof txClient?.media?.findMany === 'function') {
        const existingMediaRows = await txClient.media.findMany({
          where: { id: { in: existingImageIds } },
        });
        if (Array.isArray(existingMediaRows)) {
          for (const media of existingMediaRows) {
            if (media && typeof media.id === 'string') {
              existingMediaById.set(media.id, media);
            }
          }
        }
      }

      const itemRowsToInsert = preparedEntries.map((entry, index) => {
        const createdMedia = createdMediaByEntryIndex.get(index);
        const persistedImageId =
          createdMedia && typeof createdMedia.id === 'string'
            ? createdMedia.id
            : entry.itemRow.imageId;
        return persistedImageId === entry.itemRow.imageId
          ? entry.itemRow
          : { ...entry.itemRow, imageId: persistedImageId };
      });

      let persistedItemRecords: PersistedBatchRegistryItemRecord[];
      if (typeof txClient?.registryItem?.createMany === 'function') {
        await txClient.registryItem.createMany({ data: itemRowsToInsert });
        persistedItemRecords = itemRowsToInsert.map((row, index) => {
          const image =
            createdMediaByEntryIndex.get(index) ??
            existingMediaById.get(row.imageId) ??
            null;
          return {
            ...row,
            image,
            contributors: [],
          };
        });
      } else {
        persistedItemRecords = [];
        for (let index = 0; index < itemRowsToInsert.length; index += 1) {
          const row = itemRowsToInsert[index]!;
          const created = await txClient.registryItem.create({
            data: {
              ...row,
              contributors: {
                create: [],
              },
            },
            include: {
              image: true,
              contributors: true,
            },
          });
          const resolvedId =
            created && typeof created.id === 'string' ? created.id : row.id;
          const resolvedImageId =
            created && typeof created.imageId === 'string'
              ? created.imageId
              : row.imageId;
          const resolvedImage =
            created?.image ??
            createdMediaByEntryIndex.get(index) ??
            existingMediaById.get(resolvedImageId) ??
            null;
          persistedItemRecords.push({
            ...row,
            ...(created && typeof created === 'object' ? created : {}),
            id: resolvedId,
            imageId: resolvedImageId,
            image: resolvedImage,
            contributors: Array.isArray(created?.contributors) ? created.contributors : [],
          });
        }
      }

      const snapshotClient = txClient || this.client || prisma;
      if (
        typeof snapshotClient?.snapshotVersion?.createMany === 'function' ||
        isMockDelegateFn(createBatchAuditSnapshots)
      ) {
        await createBatchAuditSnapshots('RegistryItem', persistedItemRecords, 'Admin', txClient, {
          skipPrune: true,
        });
      } else if (
        typeof snapshotClient?.snapshotVersion?.create === 'function' ||
        isMockDelegateFn(createAuditSnapshot)
      ) {
        for (const itemRecord of persistedItemRecords) {
          await createAuditSnapshot('RegistryItem', itemRecord.id, itemRecord, 'Admin', txClient, {
            skipPrune: true,
          });
        }
      }

      const parsedItems = persistedItemRecords.map((record) =>
        RegistryItemSchema.parse(record)
      );

      return {
        parsedItems,
        createdMediaUrls,
        hasAnyImageId: parsedItems.some((item) => Boolean(item.imageId)),
      };
    };

    const { parsedItems, createdMediaUrls, hasAnyImageId } = await executeInTransaction(
      this.client,
      runTransaction
    );

    const uniqueCreatedMediaUrls = Array.from(new Set(createdMediaUrls));
    if (uniqueCreatedMediaUrls.length > 0) {
      invalidateUploadAccessCacheForUrls(uniqueCreatedMediaUrls);
    }
    if (hasAnyImageId) {
      invalidatePhotoPollSnapshotCache();
    }

    return parsedItems;
  }

  async updateItem(id: string, data: Partial<RegistryItemDTO> & { imageUrl?: string; imageAlt?: string | null; imageDecorative?: boolean }) {
    const {
      contributors: _contributors,
      image: _image,
      imageId,
      imageUrl,
      imageAlt,
      imageDecorative,
      ...rawUpdateData
    } = data;

    const touchesLedger = touchesRegistryLedgerFields(rawUpdateData);

    const hasImageBindingChange =
      imageId !== undefined || Boolean(imageUrl);

    const updatedItem = await runInRegistryTransaction(this.client, async (txClient: any) => {
      if (touchesLedger) {
        await lockRegistryItemRows(txClient, [id]);
      }

      const hasInlineMediaPatch =
        Boolean(imageUrl) ||
        imageAlt !== undefined ||
        imageDecorative !== undefined;

      const needsExistingLookup =
        hasInlineMediaPatch ||
        rawUpdateData.isGroupGift !== undefined ||
        rawUpdateData.price !== undefined ||
        rawUpdateData.itemType !== undefined ||
        rawUpdateData.quantity !== undefined;

      const existing =
        needsExistingLookup && typeof txClient?.registryItem?.findUnique === 'function'
          ? await txClient.registryItem.findUnique({
            where: { id },
            ...(touchesLedger ? { include: { contributors: true } } : {}),
          })
          : undefined;

      if (touchesLedger && existing) {
        assertGroupGiftMutationAllowed(existing, rawUpdateData);
      }

      const updateData: Record<string, unknown> = { ...rawUpdateData };
      const effectiveItemType = (updateData.itemType ?? existing?.itemType) as string | undefined;
      if (effectiveItemType === 'CASH_FUND' || effectiveItemType === 'EXPERIENCE_FUND') {
        if (updateData.itemType !== undefined || updateData.isGroupGift !== undefined) {
          updateData.isGroupGift = true;
        }
        if (updateData.itemType !== undefined || updateData.quantity !== undefined) {
          updateData.quantity = 1;
        }
      }

      let updateMediaId = imageId;
      if (hasInlineMediaPatch) {
        if (existing && existing.imageId) {
          await txClient.media.update({
            where: { id: existing.imageId },
            data: {
              ...(imageUrl !== undefined && { url: imageUrl }),
              ...(imageAlt !== undefined && { altText: imageAlt }),
              ...(imageDecorative !== undefined && { isDecorative: imageDecorative }),
            },
          });
          if (imageUrl !== undefined) {
            clearUploadAccessCache();
          }
          updateMediaId = existing.imageId;
        }
      }

      const item = await txClient.registryItem.update({
        where: { id },
        data: {
          ...updateData,
          ...(updateMediaId && { imageId: updateMediaId }),
        },
        include: {
          image: true,
          contributors: true,
        },
      });

      if (!touchesLedger) {
        const parsedItem = RegistryItemSchema.parse(item);
        await createAuditSnapshot('RegistryItem', parsedItem.id, parsedItem, 'Guest/User', txClient);
        return parsedItem;
      }

      if (!existing && item) {
        assertGroupGiftMutationAllowed(item, rawUpdateData);
      }

      const recomputed = await recomputeRegistryItemLedger(txClient, id, {
        skipLock: true,
        preloadedItem: item,
        fallbackItem: item,
        parseOutput: true,
      });
      const finalItem = recomputed ?? RegistryItemSchema.parse(item);

      await createAuditSnapshot('RegistryItem', finalItem.id, finalItem, 'Guest/User', txClient);
      return finalItem;
    });

    if (hasImageBindingChange) {
      invalidatePhotoPollSnapshotCache();
    }

    return updatedItem;
  }

  /**
   * Deletes a registry item from the database.
   * @returns {Promise<RegistryItemDTO>} A promise that resolves to the deleted item.
   */
  async deleteItem(id: string, author: string = 'Admin') {
    const item = await this.client.registryItem.delete({
      where: { id }
    });
    await createAuditSnapshot('RegistryItem', item.id, { deleted: true, ...item }, author, this.client);
    if (item.imageId) {
      invalidatePhotoPollSnapshotCache();
    }
    return RegistryItemSchema.parse(item);
  }

  /**
   * Records a contribution for a registry item.
   * This method updates the item's total contributed amount, checks if it's fully funded,
   * and creates a new contributor record, all within a transaction.
   *
   * @param {string} itemId - The unique identifier of the item.
   * @param {object} contribution - The contribution details.
   * @param {string} contribution.name - The name of the contributor.
   * @param {number} contribution.amount - The amount contributed.
   * @returns {Promise<RegistryItemDTO>} A promise that resolves to the updated registry item.
   * @throws {Error} If the item is not found.
   */
  async contributeToItem(
    itemId: string,
    contribution: {
      name: string;
      email?: string | null;
      amount: number;
      unitCount?: number | null;
      code?: string;
      message?: string | null;
      coverFee?: boolean;
      transferConfirmed?: boolean;
      stripePaymentIntentId?: string | null;
      stripeChargeId?: string | null;
      transactionTimestamp?: Date | string | null;
      retailerOrderNumber?: string | null;
      carrier?: string | null;
      trackingNumber?: string | null;
      addressLine1?: string | null;
      addressLine2?: string | null;
      city?: string | null;
      state?: string | null;
      zipCode?: string | null;
      country?: string | null;
      maxPendingReservations?: number;
    }
  ) {
    const runTransaction = async (txClient: any) => {
      // 1. Acquire PostgreSQL row-level lock on the targeted registry item row
      if (typeof txClient.$queryRaw === 'function') {
        const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));
        await txClient.$queryRaw(
          Prisma.sql`SELECT id FROM ${registryItemTable} WHERE id = ${itemId} FOR UPDATE`
        );
      }

      // Check for idempotent duplicate if a Stripe PaymentIntent ID is provided
      if (contribution.stripePaymentIntentId) {
        const existing = await txClient.contributor?.findFirst?.({
          where: { stripePaymentIntentId: contribution.stripePaymentIntentId },
        });
        if (existing) {
          if (existing.registryItemId !== itemId) {
            throw new ApiError(
              400,
              'Stripe PaymentIntent has already been used for another registry item.'
            );
          }
          const existingItem = await txClient.registryItem.findUnique({
            where: { id: itemId },
            include: { image: true, contributors: true },
          });
          return RegistryItemSchema.parse(existingItem);
        }
      }

      // 2. Fetch the absolute latest state of the item inside the transaction context
      const item = await txClient.registryItem.findUnique({
        where: { id: itemId },
        include: { contributors: true },
      });

      if (!item) {
        throw new Error('Item not found');
      }

      if (item.isSample) {
        throw new Error('Sample registry items do not accept contributions or payments.');
      }

      // 3. Perform availability, remaining balance, and whole-unit validations BEFORE any household lookup
      if (item.purchased) {
        throw new Error('This item has already been purchased.');
      }

      const capacity = computeItemCapacity(item);
      const {
        isFund,
        isGroupGift,
        unitPriceCents,
        requestedUnits: quantity,
        contributedCents,
        claimedUnits,
        remainingUnits,
      } = capacity;
      const remainingCents =
        !isFund && !isGroupGift ? capacity.wholeUnitRemainingCents : capacity.remainingCents;

      const contributionCents = Math.round(contribution.amount * 100);

      if (contributionCents > remainingCents) {
        throw new Error('Contribution cannot be greater than the remaining amount.');
      }

      const requestedUnitCount =
        typeof contribution.unitCount === 'number' &&
        Number.isInteger(contribution.unitCount) &&
        contribution.unitCount > 0
          ? contribution.unitCount
          : null;

      let resolvedUnitCount: number | null = null;
      if (!isFund && !isGroupGift && unitPriceCents > 0) {
        if (contributionCents < unitPriceCents || contributionCents % unitPriceCents !== 0) {
          throw new ApiError(400, 'Contribution amount must match a whole number of available units.');
        }
        const derivedUnits = Math.round(contributionCents / unitPriceCents);
        if (requestedUnitCount !== null && requestedUnitCount !== derivedUnits) {
          throw new ApiError(400, 'Selected unit count does not match the contribution amount.');
        }
        if (derivedUnits > remainingUnits) {
          throw new Error('Contribution cannot be greater than the remaining amount.');
        }
        resolvedUnitCount = derivedUnits;
      } else if (!isFund && isGroupGift && requestedUnitCount !== null) {
        if (requestedUnitCount > remainingUnits) {
          throw new Error('Contribution cannot be greater than the remaining amount.');
        }
        if (unitPriceCents > 0 && contributionCents !== requestedUnitCount * unitPriceCents) {
          throw new ApiError(400, 'Selected unit count does not match the contribution amount.');
        }
        resolvedUnitCount = requestedUnitCount;
      }

      let emailToSave =
        contribution.email && contribution.email.trim() ? contribution.email.trim() : null;
      const trimOrNull = (value?: string | null) =>
        value && value.trim() ? value.trim() : null;
      const addressLine1ToSave = trimOrNull(contribution.addressLine1);
      const addressLine2ToSave = trimOrNull(contribution.addressLine2);
      const cityToSave = trimOrNull(contribution.city);
      const stateToSave = trimOrNull(contribution.state);
      const zipCodeToSave = trimOrNull(contribution.zipCode);
      const countryToSave = trimOrNull(contribution.country);

      let finalName = contribution.name;
      let invitationCodeId: string | null = null;
      let linkedInviteRecord: any = null;

      const effectiveMaxPendingReservations =
        typeof contribution.maxPendingReservations === 'number' &&
        Number.isFinite(contribution.maxPendingReservations)
          ? Math.min(100, Math.max(1, Math.trunc(contribution.maxPendingReservations)))
          : MAX_ACTIVE_HOUSEHOLD_RESERVATIONS;

      if (contribution.code && contribution.code.trim()) {
        const inviteRecord = await txClient.invitationCode.findUnique({
          where: { code: contribution.code.trim().toUpperCase(), isSample: false },
        });

        if (
          !inviteRecord ||
          inviteRecord.isSample ||
          hasAddressCollectionTag(inviteRecord.partyTags) ||
          (typeof inviteRecord.source === 'string' &&
            inviteRecord.source.trim().toLowerCase() === 'address-collection')
        ) {
          throw new Error('Invalid invitation code.');
        }

        if (!contribution.stripePaymentIntentId && !isFund) {
          if (typeof txClient.$queryRaw === 'function') {
            const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));
            await txClient.$queryRaw(
              Prisma.sql`SELECT id FROM ${invitationCodeTable} WHERE id = ${inviteRecord.id} FOR UPDATE`
            );
          }
          if (typeof txClient.contributor?.count === 'function') {
            const activeReservationCount = await txClient.contributor.count({
              where: {
                invitationCodeId: inviteRecord.id,
                status: 'RESERVED',
                registryItem: { itemType: 'PHYSICAL' },
              },
            });
            if (activeReservationCount >= effectiveMaxPendingReservations) {
              throw new ApiError(
                429,
                `Your household already has ${effectiveMaxPendingReservations} pending physical gift reservations. Please confirm or release an existing reservation at /guest/claim before claiming another gift.`
              );
            }
          }
        }

        finalName = contribution.name || inviteRecord.guestName;
        invitationCodeId = inviteRecord.id;
        linkedInviteRecord = inviteRecord;
        if (
          !emailToSave &&
          typeof inviteRecord.email === 'string' &&
          inviteRecord.email.trim().length > 0
        ) {
          emailToSave = inviteRecord.email.trim();
        }
      }

      if (!invitationCodeId && !contribution.stripePaymentIntentId && !isFund && emailToSave) {
        const normalizedEmail = emailToSave.trim().toLowerCase();
        if (typeof txClient.$queryRaw === 'function') {
          await txClient.$queryRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`registry-hold:${normalizedEmail}`}))::text AS locked`
          );
        }
        if (typeof txClient.contributor?.count === 'function') {
          const activeEmailReservationCount = await txClient.contributor.count({
            where: {
              email: { equals: normalizedEmail, mode: 'insensitive' },
              status: 'RESERVED',
              registryItem: { itemType: 'PHYSICAL' },
            },
          });
          if (activeEmailReservationCount >= effectiveMaxPendingReservations) {
            throw new ApiError(
              429,
              `This email address already has ${effectiveMaxPendingReservations} pending physical gift reservations. Please confirm or release an existing reservation at /guest/claim before claiming another gift.`
            );
          }
        }
      }

      if (
        Boolean(contribution.code && contribution.code.trim()) &&
        linkedInviteRecord &&
        typeof txClient.invitationCode?.update === 'function' &&
        isAddressComplete({
          addressLine1: addressLine1ToSave,
          city: cityToSave,
          state: stateToSave,
          zipCode: zipCodeToSave,
        })
      ) {
        const existingStreet = linkedInviteRecord.addressLine1?.trim() || '';
        const existingZip = linkedInviteRecord.zipCode?.trim() || '';
        const hasConflictingStreet =
          Boolean(existingStreet) &&
          existingStreet.toLowerCase() !== addressLine1ToSave?.toLowerCase();
        const hasConflictingZip =
          Boolean(existingZip) &&
          existingZip.toLowerCase() !== zipCodeToSave?.toLowerCase();

        if (!hasConflictingStreet && !hasConflictingZip) {
          const backfillData: Record<string, string> = {};
          if (!existingStreet && addressLine1ToSave) {
            backfillData.addressLine1 = addressLine1ToSave;
          }
          if (!linkedInviteRecord.addressLine2?.trim() && addressLine2ToSave) {
            backfillData.addressLine2 = addressLine2ToSave;
          }
          if (!linkedInviteRecord.city?.trim() && cityToSave) {
            backfillData.city = cityToSave;
          }
          if (!linkedInviteRecord.state?.trim() && stateToSave) {
            backfillData.state = stateToSave;
          }
          if (!existingZip && zipCodeToSave) {
            backfillData.zipCode = zipCodeToSave;
          }
          if (!linkedInviteRecord.country?.trim() && countryToSave) {
            backfillData.country = countryToSave;
          }

          if (Object.keys(backfillData).length > 0) {
            await txClient.invitationCode.update({
              where: { id: linkedInviteRecord.id },
              data: backfillData,
            });
          }
        }
      }

      const coverFee = Boolean(contribution.coverFee);
      const feeAmount = coverFee ? Math.round(contribution.amount * 0.025 * 100) / 100 : 0;

      const newTotalCents = contributedCents + contributionCents;
      const newTotal = newTotalCents / 100;

      const messageToSave = contribution.message && contribution.message.trim() ? contribution.message.trim() : null;
      const retailerOrderNumberToSave =
        contribution.retailerOrderNumber && contribution.retailerOrderNumber.trim()
          ? contribution.retailerOrderNumber.trim()
          : null;
      const carrierToSave =
        contribution.carrier && contribution.carrier.trim()
          ? contribution.carrier.trim()
          : null;
      const trackingNumberToSave =
        contribution.trackingNumber && contribution.trackingNumber.trim()
          ? contribution.trackingNumber.trim()
          : null;
      const transactionDate = contribution.transactionTimestamp ? new Date(contribution.transactionTimestamp) : new Date();

      const updatedPurchaserName = !isGroupGift
        ? item.purchaserName
          ? `${item.purchaserName}, ${finalName}`
          : finalName
        : item.purchaserName;
      const initialStatus: ContributorStatus =
        contribution.stripePaymentIntentId || (isGroupGift && contribution.transferConfirmed)
          ? 'CONFIRMED'
          : 'RESERVED';

      const nextPurchased = !isFund && !isGroupGift && resolvedUnitCount !== null
        ? claimedUnits + resolvedUnitCount >= quantity
        : contributionCents >= remainingCents;

      const updatedItem = await txClient.registryItem.update({
        where: { id: itemId },
        data: {
          amountContributed: newTotal,
          purchased: nextPurchased,
          ...(!isGroupGift && updatedPurchaserName !== undefined
            ? { purchaserName: updatedPurchaserName }
            : {}),
          contributors: {
            create: {
              name: finalName,
              email: emailToSave,
              amount: contribution.amount,
              ...(resolvedUnitCount !== null ? { unitCount: resolvedUnitCount } : {}),
              status: initialStatus,
              coverFee,
              feeAmount,
              message: messageToSave,
              date: transactionDate,
              ...(addressLine1ToSave ? { addressLine1: addressLine1ToSave } : {}),
              ...(addressLine2ToSave ? { addressLine2: addressLine2ToSave } : {}),
              ...(cityToSave ? { city: cityToSave } : {}),
              ...(stateToSave ? { state: stateToSave } : {}),
              ...(zipCodeToSave ? { zipCode: zipCodeToSave } : {}),
              ...(countryToSave ? { country: countryToSave } : {}),
              ...(retailerOrderNumberToSave ? { retailerOrderNumber: retailerOrderNumberToSave } : {}),
              ...(carrierToSave ? { carrier: carrierToSave } : {}),
              ...(trackingNumberToSave ? { trackingNumber: trackingNumberToSave } : {}),
              ...(contribution.stripePaymentIntentId ? { stripePaymentIntentId: contribution.stripePaymentIntentId } : {}),
              ...(contribution.stripeChargeId ? { stripeChargeId: contribution.stripeChargeId } : {}),
              ...(contribution.transactionTimestamp ? { transactionTimestamp: new Date(contribution.transactionTimestamp) } : {}),
              ...(invitationCodeId ? { invitationCodeId } : {})
            }
          }
        },
        include: { image: true, 
          contributors: true
        }
      });
      
      await createAuditSnapshot('RegistryItem', updatedItem.id, updatedItem, finalName || 'Guest/Contributor', txClient);

      return RegistryItemSchema.parse(updatedItem);
    };

    try {
      return await executeInTransaction(this.client, runTransaction);
    } catch (err: unknown) {
      const errorCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? (err as { code?: unknown }).code
          : undefined;
      if (errorCode === 'P2002' && contribution.stripePaymentIntentId) {
        const existing = await this.client.contributor?.findFirst?.({
          where: { stripePaymentIntentId: contribution.stripePaymentIntentId },
        });
        if (existing) {
          if (existing.registryItemId !== itemId) {
            throw new ApiError(
              400,
              'Stripe PaymentIntent has already been used for another registry item.'
            );
          }
          const existingItem = await this.client.registryItem.findUnique({
            where: { id: itemId },
            include: { image: true, contributors: true },
          });
          if (existingItem) {
            return RegistryItemSchema.parse(existingItem);
          }
        }
      }
      throw err;
    }
  }

  /**
   * Atomically claims an outbound email timestamp on a Contributor record so
   * concurrent browser callbacks and Stripe webhooks never send duplicate emails.
   */
  async claimContributorEmailSend(
    contributorId: string,
    kind: 'confirmation' | 'alert'
  ): Promise<boolean> {
    if (!contributorId || typeof this.client?.contributor?.updateMany !== 'function') {
      return false;
    }

    const field = kind === 'confirmation' ? 'confirmationEmailSentAt' : 'alertEmailSentAt';
    const result = await this.client.contributor.updateMany({
      where: {
        id: contributorId,
        [field]: null,
      },
      data: {
        [field]: new Date(),
      },
    });

    return Boolean(result && result.count === 1);
  }

  /**
   * Clears a claimed outbound email timestamp when provider delivery fails so
   * gift confirmation receipts and host alerts can be retried cleanly.
   */
  async releaseContributorEmailSend(
    contributorId: string,
    kind: 'confirmation' | 'alert'
  ): Promise<void> {
    if (!contributorId || typeof this.client?.contributor?.updateMany !== 'function') {
      return;
    }

    const field = kind === 'confirmation' ? 'confirmationEmailSentAt' : 'alertEmailSentAt';
    await this.client.contributor.updateMany({
      where: {
        id: contributorId,
      },
      data: {
        [field]: null,
      },
    });
  }

  private normalizeStatus(rawStatus: unknown): ContributorStatus {
    return normalizeContributorStatus(rawStatus);
  }

  private async recomputeItemLedger(
    txClient: any,
    itemId: string | null | undefined
  ): Promise<RegistryItemDTO | null> {
    return recomputeRegistryItemLedger(txClient, itemId, { parseOutput: true });
  }

  private async resolveInvitationForHolds(
    normalizedCode: string
  ): Promise<{ id: string } | null> {
    if (!normalizedCode) {
      return null;
    }

    const hydratedInvite =
      this.client === prisma ? getHydratedGuestInvitation(normalizedCode) : null;
    const inviteRecord =
      hydratedInvite ??
      (await this.client.invitationCode?.findUnique?.({
        where: { code: normalizedCode, isSample: false },
      }));

    if (
      !inviteRecord ||
      typeof inviteRecord.id !== 'string' ||
      !inviteRecord.id ||
      inviteRecord.isSample ||
      hasAddressCollectionTag(inviteRecord.partyTags) ||
      (typeof (inviteRecord as { source?: unknown }).source === 'string' &&
        (inviteRecord as { source: string }).source.trim().toLowerCase() ===
          'address-collection')
    ) {
      return null;
    }

    return { id: inviteRecord.id };
  }

  async getContributorWithItem(
    contributorId: string
  ): Promise<{ contributor: ContributorRecord; item: RegistryItemDTO | null } | null> {
    if (!contributorId) return null;
    if (isStaticExportBuild()) {
      const found = findSeededContributorWithItem(contributorId);
      if (!found) return null;
      return {
        contributor: ContributorSchema.parse(found.contributor),
        item: found.item
          ? RegistryItemSchema.parse({ ...found.item, contributors: [] })
          : null,
      };
    }

    const contributor = await this.client.contributor.findUnique({
      where: { id: contributorId },
      include: { registryItem: { include: { image: true } } },
    });
    if (!contributor) {
      return null;
    }

    let item: RegistryItemDTO | null = null;
    let rawItem = contributor.registryItem;
    if (rawItem === undefined && contributor.registryItemId) {
      rawItem = await this.client.registryItem?.findUnique?.({
        where: { id: contributor.registryItemId },
        include: { image: true },
      });
    }
    if (rawItem) {
      item = RegistryItemSchema.parse(rawItem);
    }

    const { registryItem: _omittedRegistryItem, ...contributorFields } = contributor;
    void _omittedRegistryItem;

    return {
      contributor: ContributorSchema.parse(contributorFields),
      item,
    };
  }

  async getReservedContributionsByInvitationCode(
    code: string
  ): Promise<Array<{ contributor: ContributorRecord; item: RegistryItemDTO }>> {
    const normalizedCode = code?.trim().toUpperCase() || '';
    if (!normalizedCode) return [];
    if (isStaticExportBuild()) {
      return [];
    }

    const inviteRecord = await this.resolveInvitationForHolds(normalizedCode);
    if (!inviteRecord) {
      return [];
    }

    if (typeof this.client.contributor?.findMany !== 'function') {
      return [];
    }

    const contributors = await this.client.contributor.findMany({
      where: {
        invitationCodeId: inviteRecord.id,
        status: 'RESERVED',
      },
      orderBy: { date: 'desc' },
    });

    if (!Array.isArray(contributors) || contributors.length === 0) {
      return [];
    }

    const itemIds = Array.from(
      new Set(
        contributors
          .map((c: { registryItemId?: string | null }) => c.registryItemId)
          .filter((id): id is string => Boolean(id))
      )
    );
    if (itemIds.length === 0) {
      return [];
    }

    const rawItems =
      typeof this.client.registryItem?.findMany === 'function'
        ? await this.client.registryItem.findMany({
          where: { id: { in: itemIds }, isSample: false },
          include: { image: true },
        })
        : await Promise.all(
          itemIds.map((id) =>
            this.client.registryItem.findUnique({
              where: { id },
              include: { image: true },
            })
          )
        );

    const parsedItemsById = new Map<string, RegistryItemDTO>();
    for (const rawItem of rawItems ?? []) {
      if (rawItem && !rawItem.isSample) {
        const parsed = RegistryItemSchema.parse(rawItem);
        parsedItemsById.set(parsed.id, parsed);
      }
    }

    const results: Array<{ contributor: ContributorRecord; item: RegistryItemDTO }> = [];
    for (const rawContributor of contributors) {
      if (!rawContributor.registryItemId) continue;
      const item = parsedItemsById.get(rawContributor.registryItemId);
      if (!item) continue;
      results.push({
        contributor: ContributorSchema.parse(rawContributor),
        item,
      });
    }
    return results;
  }

  async getClaimHubContributions(
    params: GetClaimHubContributionsParams
  ): Promise<Array<{ contributor: ContributorRecord; item: RegistryItemDTO }>> {
    const primaryId = params.primaryContributorId?.trim() || '';
    const extraIds: string[] = [];
    const seenExtraIds = new Set<string>();
    for (const rawId of params.extraContributorIds ?? []) {
      const trimmed = rawId?.trim() || '';
      if (!trimmed || trimmed === primaryId || seenExtraIds.has(trimmed)) {
        continue;
      }
      seenExtraIds.add(trimmed);
      extraIds.push(trimmed);
    }
    const normalizedCode = params.invitationCode?.trim().toUpperCase() || '';

    const isReservedStatus = (status: unknown): boolean =>
      typeof status === 'string' && status.trim().toUpperCase() === 'RESERVED';

    if (isStaticExportBuild()) {
      const staticResults: Array<{ contributor: ContributorRecord; item: RegistryItemDTO }> = [];
      const seenStaticIds = new Set<string>();

      if (primaryId) {
        const found = findSeededContributorWithItem(primaryId);
        if (found?.item && !found.item.isSample) {
          const parsedContributor = ContributorSchema.parse(found.contributor);
          if (parsedContributor.id) {
            seenStaticIds.add(parsedContributor.id);
          }
          staticResults.push({
            contributor: parsedContributor,
            item: RegistryItemSchema.parse({ ...found.item, contributors: [] }),
          });
        }
      }

      for (const extraId of extraIds) {
        if (seenStaticIds.has(extraId)) continue;
        const found = findSeededContributorWithItem(extraId);
        if (
          found?.item &&
          !found.item.isSample &&
          isReservedStatus(found.contributor.status)
        ) {
          const parsedContributor = ContributorSchema.parse(found.contributor);
          if (parsedContributor.id) {
            seenStaticIds.add(parsedContributor.id);
          }
          staticResults.push({
            contributor: parsedContributor,
            item: RegistryItemSchema.parse({ ...found.item, contributors: [] }),
          });
        }
      }

      return staticResults;
    }

    const inviteRecord = normalizedCode
      ? await this.resolveInvitationForHolds(normalizedCode)
      : null;

    const orClauses: Array<Record<string, unknown>> = [];
    if (primaryId) {
      orClauses.push({ id: primaryId });
    }
    if (inviteRecord) {
      orClauses.push({
        invitationCodeId: inviteRecord.id,
        status: 'RESERVED',
      });
    }
    if (extraIds.length > 0) {
      orClauses.push({
        id: { in: extraIds },
        status: 'RESERVED',
      });
    }

    if (orClauses.length === 0 || typeof this.client.contributor?.findMany !== 'function') {
      return [];
    }

    const rawContributors = await this.client.contributor.findMany({
      where: orClauses.length === 1 ? orClauses[0] : { OR: orClauses },
      orderBy: { date: 'desc' },
    });

    if (!Array.isArray(rawContributors) || rawContributors.length === 0) {
      return [];
    }

    const toDateMillis = (value: unknown): number => {
      if (value instanceof Date) {
        return value.getTime();
      }
      if (typeof value === 'string') {
        const parsed = Date.parse(value);
        return Number.isNaN(parsed) ? 0 : parsed;
      }
      return 0;
    };

    const byId = new Map<string, (typeof rawContributors)[number]>();
    for (const rawContributor of rawContributors) {
      if (rawContributor && typeof rawContributor.id === 'string' && rawContributor.id) {
        byId.set(rawContributor.id, rawContributor);
      }
    }

    const orderedContributors: typeof rawContributors = [];
    const seenContributorIds = new Set<string>();

    if (primaryId) {
      const primary = byId.get(primaryId);
      if (primary) {
        seenContributorIds.add(primaryId);
        orderedContributors.push(primary);
      }
    }

    if (inviteRecord) {
      const householdContributors = rawContributors
        .filter(
          (c) =>
            c &&
            typeof c.id === 'string' &&
            c.id &&
            !seenContributorIds.has(c.id) &&
            c.invitationCodeId === inviteRecord.id &&
            isReservedStatus(c.status)
        )
        .sort((a, b) => toDateMillis(b.date) - toDateMillis(a.date));

      for (const householdContributor of householdContributors) {
        seenContributorIds.add(householdContributor.id);
        orderedContributors.push(householdContributor);
      }
    }

    for (const extraId of extraIds) {
      if (seenContributorIds.has(extraId)) continue;
      const extraContributor = byId.get(extraId);
      if (extraContributor && isReservedStatus(extraContributor.status)) {
        seenContributorIds.add(extraId);
        orderedContributors.push(extraContributor);
      }
    }

    if (orderedContributors.length === 0) {
      return [];
    }

    const itemIds = Array.from(
      new Set(
        orderedContributors
          .map((c: { registryItemId?: string | null }) => c.registryItemId)
          .filter((id): id is string => Boolean(id))
      )
    );
    if (itemIds.length === 0) {
      return [];
    }

    const rawItems =
      typeof this.client.registryItem?.findMany === 'function'
        ? await this.client.registryItem.findMany({
          where: { id: { in: itemIds }, isSample: false },
          include: { image: true },
        })
        : await Promise.all(
          itemIds.map((id) =>
            this.client.registryItem.findUnique({
              where: { id },
              include: { image: true },
            })
          )
        );

    const parsedItemsById = new Map<string, RegistryItemDTO>();
    for (const rawItem of rawItems ?? []) {
      if (rawItem && !rawItem.isSample) {
        const parsed = RegistryItemSchema.parse(rawItem);
        parsedItemsById.set(parsed.id, parsed);
      }
    }

    const results: Array<{ contributor: ContributorRecord; item: RegistryItemDTO }> = [];
    for (const rawContributor of orderedContributors) {
      if (!rawContributor.registryItemId) continue;
      const item = parsedItemsById.get(rawContributor.registryItemId);
      if (!item) continue;
      results.push({
        contributor: ContributorSchema.parse(rawContributor),
        item,
      });
    }

    return results;
  }

  async markContributorReminderSent(contributorId: string): Promise<ContributorRecord> {
    const updated = await this.client.contributor.update({
      where: { id: contributorId },
      data: { reminderEmailSentAt: new Date() },
    });
    return ContributorSchema.parse(updated);
  }

  async confirmContribution(
    contributorId: string,
    author: string = 'Guest',
    orderDetails?: OrderTrackingDetails
  ): Promise<ContributorLifecycleResult> {
    return executeInTransaction(this.client, async (txClient: any) => {
      const existing = await txClient.contributor.findUnique({
        where: { id: contributorId },
      });
      if (!existing) {
        throw new ApiError(404, 'Contribution record not found.');
      }

      const previousStatus = this.normalizeStatus(existing.status);
      if (previousStatus === 'CANCELLED' || previousStatus === 'REFUNDED') {
        throw new ApiError(
          409,
          `Cannot confirm a contribution that is already ${previousStatus.toLowerCase()}.`
        );
      }

      const trimField = (val?: string | null) =>
        typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
      const trackingPatch: Record<string, string> = {};
      const nextOrderNumber = trimField(orderDetails?.retailerOrderNumber);
      const nextCarrier = trimField(orderDetails?.carrier);
      const nextTrackingNumber = trimField(orderDetails?.trackingNumber);
      if (nextOrderNumber) trackingPatch.retailerOrderNumber = nextOrderNumber;
      if (nextCarrier) trackingPatch.carrier = nextCarrier;
      if (nextTrackingNumber) trackingPatch.trackingNumber = nextTrackingNumber;
      const hasTrackingPatch = Object.keys(trackingPatch).length > 0;
      const requestedConfirmedUnits =
        typeof orderDetails?.confirmedUnitCount === 'number' &&
        Number.isInteger(orderDetails.confirmedUnitCount) &&
        orderDetails.confirmedUnitCount > 0
          ? orderDetails.confirmedUnitCount
          : undefined;

      const existingUnitCount =
        typeof existing.unitCount === 'number' &&
        Number.isInteger(existing.unitCount) &&
        existing.unitCount > 0
          ? existing.unitCount
          : null;

      let partialUnitPatch: { unitCount?: number; amount?: number } = {};
      if (requestedConfirmedUnits !== undefined && previousStatus === 'RESERVED') {
        if (existingUnitCount === null) {
          throw new ApiError(400, 'Partial unit confirmation is only supported for unit-based reservations.');
        }
        if (requestedConfirmedUnits > existingUnitCount) {
          throw new ApiError(
            400,
            `Cannot confirm more than the ${existingUnitCount} reserved ${existingUnitCount === 1 ? 'unit' : 'units'}.`
          );
        }
        if (requestedConfirmedUnits < existingUnitCount) {
          const perUnitAmount = existing.amount / existingUnitCount;
          const nextAmount = Math.round(perUnitAmount * requestedConfirmedUnits * 100) / 100;
          partialUnitPatch = {
            unitCount: requestedConfirmedUnits,
            amount: nextAmount,
          };
        }
      }

      if (previousStatus === 'CONFIRMED') {
        let confirmedContributor = existing;
        if (hasTrackingPatch) {
          confirmedContributor = await txClient.contributor.update({
            where: { id: contributorId },
            data: trackingPatch,
          });
          await createAuditSnapshot(
            'Contributor',
            confirmedContributor.id,
            confirmedContributor,
            author,
            txClient
          );
        }
        const currentItem = existing.registryItemId
          ? await txClient.registryItem.findUnique({
            where: { id: existing.registryItemId },
            include: { image: true, contributors: true },
          })
          : null;
        return {
          contributor: ContributorSchema.parse(confirmedContributor),
          item: currentItem ? RegistryItemSchema.parse(currentItem) : null,
          previousStatus,
          changed: false,
        };
      }

      const updated = await txClient.contributor.update({
        where: { id: contributorId },
        data: {
          status: 'CONFIRMED',
          alertEmailSentAt: null,
          ...trackingPatch,
          ...partialUnitPatch,
        },
      });
      await createAuditSnapshot('Contributor', updated.id, updated, author, txClient);

      const item = await this.recomputeItemLedger(txClient, updated.registryItemId);
      if (item) {
        await createAuditSnapshot('RegistryItem', item.id, item, author, txClient);
      }

      return {
        contributor: ContributorSchema.parse(updated),
        item,
        previousStatus,
        changed: true,
      };
    });
  }

  async cancelReservedContribution(
    contributorId: string,
    author: string = 'Guest'
  ): Promise<ContributorLifecycleResult> {
    return executeInTransaction(this.client, async (txClient: any) => {
      const existing = await txClient.contributor.findUnique({
        where: { id: contributorId },
      });
      if (!existing) {
        throw new ApiError(404, 'Contribution record not found.');
      }

      const previousStatus = this.normalizeStatus(existing.status);
      if (previousStatus === 'CANCELLED') {
        const currentItem = existing.registryItemId
          ? await txClient.registryItem.findUnique({
            where: { id: existing.registryItemId },
            include: { image: true, contributors: true },
          })
          : null;
        return {
          contributor: ContributorSchema.parse(existing),
          item: currentItem ? RegistryItemSchema.parse(currentItem) : null,
          previousStatus,
          changed: false,
        };
      }

      if (previousStatus !== 'RESERVED') {
        throw new ApiError(
          409,
          'This gift has already been confirmed and cannot be cancelled via reservation link. Please contact the couple if you need assistance.'
        );
      }

      const shouldMarkThankYouNotNeeded =
        (existing.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent';

      const updated = await txClient.contributor.update({
        where: { id: contributorId },
        data: {
          status: 'CANCELLED',
          ...(shouldMarkThankYouNotNeeded ? { thankYouStatus: 'Not Needed' } : {}),
        },
      });
      await createAuditSnapshot('Contributor', updated.id, updated, author, txClient);

      const item = await this.recomputeItemLedger(txClient, updated.registryItemId);
      if (item) {
        await createAuditSnapshot('RegistryItem', item.id, item, author, txClient);
      }

      return {
        contributor: ContributorSchema.parse(updated),
        item,
        previousStatus,
        changed: true,
      };
    });
  }

  async voidContribution(
    contributorId: string,
    author: string = 'Admin'
  ): Promise<ContributorLifecycleResult> {
    return executeInTransaction(this.client, async (txClient: any) => {
      const existing = await txClient.contributor.findUnique({
        where: { id: contributorId },
      });
      if (!existing) {
        throw new ApiError(404, 'Contribution record not found.');
      }

      const previousStatus = this.normalizeStatus(existing.status);
      if (previousStatus === 'CANCELLED' || previousStatus === 'REFUNDED') {
        const currentItem = existing.registryItemId
          ? await txClient.registryItem.findUnique({
            where: { id: existing.registryItemId },
            include: { image: true, contributors: true },
          })
          : null;
        return {
          contributor: ContributorSchema.parse(existing),
          item: currentItem ? RegistryItemSchema.parse(currentItem) : null,
          previousStatus,
          changed: false,
        };
      }

      const shouldMarkThankYouNotNeeded =
        (existing.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent';

      const updated = await txClient.contributor.update({
        where: { id: contributorId },
        data: {
          status: 'CANCELLED',
          ...(shouldMarkThankYouNotNeeded ? { thankYouStatus: 'Not Needed' } : {}),
        },
      });
      await createAuditSnapshot('Contributor', updated.id, updated, author, txClient);

      const item = await this.recomputeItemLedger(txClient, updated.registryItemId);
      if (item) {
        await createAuditSnapshot('RegistryItem', item.id, item, author, txClient);
      }

      return {
        contributor: ContributorSchema.parse(updated),
        item,
        previousStatus,
        changed: true,
      };
    });
  }

  async reconcileStripeAdjustment(params: {
    stripeChargeId?: string | null;
    stripePaymentIntentId?: string | null;
    refundedCents: number;
    forceFullReversal?: boolean;
  }): Promise<StripeLedgerReconciliationResult> {
    const chargeId = params.stripeChargeId?.trim() || '';
    const paymentIntentId = params.stripePaymentIntentId?.trim() || '';

    return executeInTransaction(this.client, async (txClient: any) => {
      let located = chargeId
        ? await txClient.contributor.findFirst({ where: { stripeChargeId: chargeId } })
        : null;
      if (!located && paymentIntentId) {
        located = await txClient.contributor.findFirst({
          where: { stripePaymentIntentId: paymentIntentId },
        });
      }

      if (!located) {
        return {
          matched: false,
          changed: false,
          contributor: null,
          item: null,
          previousStatus: null,
          previousRefundedAmount: 0,
          refundedAmount: 0,
        };
      }

      if (located.registryItemId && typeof txClient.$queryRaw === 'function') {
        const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));
        await txClient.$queryRaw(
          Prisma.sql`SELECT id FROM ${registryItemTable} WHERE id = ${located.registryItemId} FOR UPDATE`
        );
      }

      const existing =
        (await txClient.contributor.findUnique({ where: { id: located.id } })) ?? located;

      const grossCents = Math.max(0, Math.round((Number(existing.amount) || 0) * 100));
      const prevRefundedCents = Math.max(
        0,
        Math.round((Number(existing.refundedAmount) || 0) * 100)
      );
      const previousStatus = this.normalizeStatus(existing.status);

      const requestedCents = params.forceFullReversal
        ? grossCents
        : Math.max(0, Math.round(params.refundedCents));
      const targetRefundedCents = Math.min(
        grossCents,
        Math.max(prevRefundedCents, requestedCents)
      );
      const nextRefundedAmount = targetRefundedCents / 100;
      const isFullyRefunded = grossCents > 0 && targetRefundedCents >= grossCents;
      const nextStatus: ContributorStatus = isFullyRefunded
        ? 'REFUNDED'
        : previousStatus === 'CANCELLED' || previousStatus === 'REFUNDED'
          ? previousStatus
          : 'CONFIRMED';

      const chargeNeedsBackfill = Boolean(chargeId && !existing.stripeChargeId);
      const changed =
        targetRefundedCents !== prevRefundedCents || nextStatus !== previousStatus;

      if (!changed && !chargeNeedsBackfill) {
        const currentItem = existing.registryItemId
          ? await txClient.registryItem.findUnique({
            where: { id: existing.registryItemId },
            include: { image: true, contributors: true },
          })
          : null;
        return {
          matched: true,
          changed: false,
          contributor: ContributorSchema.parse(existing),
          item: currentItem ? RegistryItemSchema.parse(currentItem) : null,
          previousStatus,
          previousRefundedAmount: prevRefundedCents / 100,
          refundedAmount: nextRefundedAmount,
        };
      }

      const shouldMarkThankYouNotNeeded =
        isFullyRefunded &&
        (existing.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent';

      const updated = await txClient.contributor.update({
        where: { id: existing.id },
        data: {
          refundedAmount: nextRefundedAmount,
          status: nextStatus,
          ...(chargeNeedsBackfill ? { stripeChargeId: chargeId } : {}),
          ...(shouldMarkThankYouNotNeeded ? { thankYouStatus: 'Not Needed' } : {}),
        },
      });
      await createAuditSnapshot('Contributor', updated.id, updated, 'Stripe Webhook', txClient);

      const item = await this.recomputeItemLedger(txClient, updated.registryItemId);
      if (item && changed) {
        await createAuditSnapshot('RegistryItem', item.id, item, 'Stripe Webhook', txClient);
      }

      return {
        matched: true,
        changed,
        contributor: ContributorSchema.parse(updated),
        item,
        previousStatus,
        previousRefundedAmount: prevRefundedCents / 100,
        refundedAmount: nextRefundedAmount,
      };
    });
  }

  async unclaimItem(
    itemId: string,
    options: { confirmVerifiedPayment?: boolean } = {},
    author: string = 'Admin'
  ): Promise<RegistryItemDTO> {
    return executeInTransaction(this.client, async (txClient: any) => {
      if (typeof txClient.$queryRaw === 'function') {
        const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));
        await txClient.$queryRaw(
          Prisma.sql`SELECT id FROM ${registryItemTable} WHERE id = ${itemId} FOR UPDATE`
        );
      }

      const item = await txClient.registryItem.findUnique({
        where: { id: itemId },
        include: { image: true, contributors: true },
      });

      if (!item) {
        throw new ApiError(404, 'Registry item not found.');
      }

      const contributorsList: any[] = Array.isArray(item.contributors) ? item.contributors : [];
      const activeContributors = contributorsList.filter((c) => {
        const status = this.normalizeStatus(c?.status);
        return status === 'RESERVED' || status === 'CONFIRMED';
      });

      const hasVerifiedPayment = activeContributors.some((c) =>
        Boolean(c?.stripePaymentIntentId || c?.stripeChargeId)
      );

      if (hasVerifiedPayment && !options.confirmVerifiedPayment) {
        throw new ApiError(
          409,
          'Explicit admin confirmation is required before releasing a claim with a verified Stripe payment.'
        );
      }

      const unsentThankYouIds: string[] = [];
      const otherActiveIds: string[] = [];
      const activeToCancel: Array<{ contributor: any; shouldMarkThankYouNotNeeded: boolean }> = [];

      for (const contributor of activeContributors) {
        if (!contributor?.id) continue;
        const shouldMarkThankYouNotNeeded =
          (contributor.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent';
        if (shouldMarkThankYouNotNeeded) {
          unsentThankYouIds.push(contributor.id);
        } else {
          otherActiveIds.push(contributor.id);
        }
        activeToCancel.push({ contributor, shouldMarkThankYouNotNeeded });
      }

      if (activeToCancel.length > 0) {
        const cancelledSnapshots: any[] = [];
        if (typeof txClient.contributor?.updateMany === 'function') {
          if (unsentThankYouIds.length > 0) {
            await txClient.contributor.updateMany({
              where: { id: { in: unsentThankYouIds } },
              data: { status: 'CANCELLED', thankYouStatus: 'Not Needed' },
            });
          }
          if (otherActiveIds.length > 0) {
            await txClient.contributor.updateMany({
              where: { id: { in: otherActiveIds } },
              data: { status: 'CANCELLED' },
            });
          }
          for (const { contributor, shouldMarkThankYouNotNeeded } of activeToCancel) {
            cancelledSnapshots.push({
              ...contributor,
              status: 'CANCELLED',
              ...(shouldMarkThankYouNotNeeded ? { thankYouStatus: 'Not Needed' } : {}),
            });
          }
        } else {
          for (const { contributor, shouldMarkThankYouNotNeeded } of activeToCancel) {
            const cancelledContributor = await txClient.contributor.update({
              where: { id: contributor.id },
              data: {
                status: 'CANCELLED',
                ...(shouldMarkThankYouNotNeeded ? { thankYouStatus: 'Not Needed' } : {}),
              },
            });
            cancelledSnapshots.push(
              cancelledContributor ?? {
                ...contributor,
                status: 'CANCELLED',
                ...(shouldMarkThankYouNotNeeded ? { thankYouStatus: 'Not Needed' } : {}),
              }
            );
          }
        }

        if (typeof txClient.snapshotVersion?.createMany === 'function') {
          await createBatchAuditSnapshots('Contributor', cancelledSnapshots, author, txClient);
        } else {
          for (const cancelledContributor of cancelledSnapshots) {
            await createAuditSnapshot(
              'Contributor',
              cancelledContributor.id,
              cancelledContributor,
              author,
              txClient
            );
          }
        }
      }

      const updatedItem = await txClient.registryItem.update({
        where: { id: itemId },
        data: {
          purchased: false,
          amountContributed: 0,
          purchaserName: null,
        },
        include: { image: true, contributors: true },
      });

      await createAuditSnapshot('RegistryItem', updatedItem.id, updatedItem, author, txClient);
      return RegistryItemSchema.parse(updatedItem);
    });
  }

  async updateContributor(
    contributorId: string,
    data: Partial<AdminUpdateContributorInput>,
    author: string = 'Admin'
  ): Promise<{ contributor: ContributorRecord; item: RegistryItemDTO | null }> {
    return executeInTransaction(this.client, async (txClient: any) => {
      const located = await txClient.contributor.findUnique({
        where: { id: contributorId },
      });
      if (!located) {
        throw new ApiError(404, 'Contribution record not found.');
      }

      if (located.registryItemId && typeof txClient.$queryRaw === 'function') {
        const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));
        await txClient.$queryRaw(
          Prisma.sql`SELECT id FROM ${registryItemTable} WHERE id = ${located.registryItemId} FOR UPDATE`
        );
      }

      const existing =
        (await txClient.contributor.findUnique({ where: { id: contributorId } })) ?? located;

      const hasVerifiedPayment = Boolean(
        existing.stripePaymentIntentId || existing.stripeChargeId
      );
      if (hasVerifiedPayment && !data.confirmVerifiedPayment) {
        throw new ApiError(
          409,
          'Explicit admin confirmation is required before editing a verified Stripe contribution.'
        );
      }

      const previousStatus = this.normalizeStatus(existing.status);
      const updatePayload: Record<string, unknown> = {};
      if (data.name !== undefined) {
        updatePayload.name = data.name.trim();
      }
      if (data.email !== undefined) {
        updatePayload.email = data.email && data.email.trim() ? data.email.trim() : null;
      }
      if (data.amount !== undefined) {
        updatePayload.amount = data.amount;
      }
      if (data.message !== undefined) {
        updatePayload.message = data.message && data.message.trim() ? data.message.trim() : null;
      }
      if (data.status !== undefined) {
        updatePayload.status = data.status;
        if (data.status === 'CONFIRMED' && previousStatus !== 'CONFIRMED') {
          updatePayload.alertEmailSentAt = null;
        }
        if (
          (data.status === 'CANCELLED' || data.status === 'REFUNDED') &&
          (existing.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent'
        ) {
          updatePayload.thankYouStatus = 'Not Needed';
        }
      }

      const updated =
        Object.keys(updatePayload).length > 0
          ? await txClient.contributor.update({
            where: { id: contributorId },
            data: updatePayload,
          })
          : existing;

      await createAuditSnapshot('Contributor', updated.id, updated, author, txClient);

      const item = await this.recomputeItemLedger(txClient, updated.registryItemId);
      if (item) {
        await createAuditSnapshot('RegistryItem', item.id, item, author, txClient);
      }

      return {
        contributor: ContributorSchema.parse(updated),
        item,
      };
    });
  }

  async deleteContributor(
    contributorId: string,
    options: { confirmVerifiedPayment?: boolean } = {},
    author: string = 'Admin'
  ): Promise<ContributorDeleteResult> {
    return executeInTransaction(this.client, async (txClient: any) => {
      const located = await txClient.contributor.findUnique({
        where: { id: contributorId },
      });
      if (!located) {
        throw new ApiError(404, 'Contribution record not found.');
      }

      if (located.registryItemId && typeof txClient.$queryRaw === 'function') {
        const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));
        await txClient.$queryRaw(
          Prisma.sql`SELECT id FROM ${registryItemTable} WHERE id = ${located.registryItemId} FOR UPDATE`
        );
      }

      const existing =
        (await txClient.contributor.findUnique({ where: { id: contributorId } })) ?? located;

      const hasVerifiedPayment = Boolean(
        existing.stripePaymentIntentId || existing.stripeChargeId
      );
      if (hasVerifiedPayment && !options.confirmVerifiedPayment) {
        throw new ApiError(
          409,
          'Explicit admin confirmation is required before deleting a verified Stripe contribution.'
        );
      }

      await txClient.contributor.delete({
        where: { id: contributorId },
      });
      await createAuditSnapshot(
        'Contributor',
        contributorId,
        { deleted: true, ...existing },
        author,
        txClient
      );

      const item = await this.recomputeItemLedger(txClient, existing.registryItemId);
      if (item) {
        await createAuditSnapshot('RegistryItem', item.id, item, author, txClient);
      }

      return {
        deletedId: contributorId,
        item,
      };
    });
  }

  async getExternalRegistries(
    options: GetExternalRegistriesOptions = {}
  ): Promise<ExternalRegistryDTO[]> {
    const includeHidden = Boolean(options.includeHidden);
    const includeSample = Boolean(options.includeSample);

    if (isStaticExportBuild()) {
      const seeded = (
        buildArchetypeSeedData('classic') as {
          externalRegistries?: ExternalRegistryDTO[];
        }
      ).externalRegistries ?? [];
      return seeded
        .filter(
          (store) =>
            (includeHidden || store.isVisible) &&
            (includeSample || !store.isSample)
        )
        .slice()
        .sort((a, b) => a.displayOrder - b.displayOrder);
    }

    if (typeof this.client?.externalRegistry?.findMany !== 'function') {
      return [];
    }

    const where: { isVisible?: boolean; isSample?: boolean } = {};
    if (!includeHidden) {
      where.isVisible = true;
    }
    if (!includeSample) {
      where.isSample = false;
    }

    const records = await this.client.externalRegistry.findMany({
      where,
      orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
    });

    return records.map((row: unknown) => ExternalRegistrySchema.parse(row));
  }

  async createExternalRegistry(
    data: ExternalRegistryCreateInput,
    author: string = 'Admin'
  ): Promise<ExternalRegistryDTO> {
    const parsed = ExternalRegistryCreateInputSchema.safeParse(data);
    if (!parsed.success) {
      throw new ApiError(400, formatZodError(parsed.error));
    }

    const hasExplicitDisplayOrder = data.displayOrder !== undefined;

    return executeInTransaction(this.client, async (txClient: any) => {
      let resolvedDisplayOrder = parsed.data.displayOrder ?? 0;

      if (
        !hasExplicitDisplayOrder &&
        typeof txClient?.externalRegistry?.findMany === 'function'
      ) {
        const highestExisting = await txClient.externalRegistry.findMany({
          orderBy: { displayOrder: 'desc' },
          take: 1,
          select: { displayOrder: true },
        });
        if (
          highestExisting.length > 0 &&
          typeof highestExisting[0]?.displayOrder === 'number'
        ) {
          resolvedDisplayOrder = highestExisting[0].displayOrder + 1;
        }
      }

      const created = await txClient.externalRegistry.create({
        data: {
          name: parsed.data.name,
          provider: parsed.data.provider ?? 'custom',
          url: parsed.data.url,
          note: parsed.data.note ?? '',
          displayOrder: resolvedDisplayOrder,
          isVisible: parsed.data.isVisible ?? true,
          isSample: false,
        },
      });

      await createAuditSnapshot(
        'ExternalRegistry',
        created.id,
        created,
        author,
        txClient
      );

      return ExternalRegistrySchema.parse(created);
    });
  }
}

const GROUP_GIFT_FRACTIONAL_GUARDRAIL_MESSAGE =
  'Cannot disable group gifting while partial contributions do not match whole item units. Keep group gifting enabled, adjust the unit price to divide evenly into existing contributions, or reset claims first.';

async function runInRegistryTransaction<T>(
  client: any,
  fn: (txClient: any) => Promise<T>
): Promise<T> {
  let invoked = false;
  const result = await executeInTransaction(client, async (txClient: any) => {
    invoked = true;
    return fn(txClient);
  });
  if (!invoked && result === undefined) {
    return fn(client);
  }
  return result;
}

export async function lockRegistryItemRows(txClient: any, itemIds: string[]): Promise<void> {
  if (typeof txClient?.$queryRaw !== 'function') {
    return;
  }
  const uniqueSortedIds = Array.from(new Set(itemIds.filter(Boolean))).sort();
  if (uniqueSortedIds.length === 0) {
    return;
  }
  const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));
  if (uniqueSortedIds.length === 1) {
    await txClient.$queryRaw(
      Prisma.sql`SELECT id FROM ${registryItemTable} WHERE id = ${uniqueSortedIds[0]} FOR UPDATE`
    );
    return;
  }
  await txClient.$queryRaw(
    Prisma.sql`SELECT id FROM ${registryItemTable} WHERE id IN (${Prisma.join(uniqueSortedIds)}) FOR UPDATE`
  );
}

export function assertGroupGiftMutationAllowed(
  existing: Record<string, any>,
  patch: Record<string, any>
): void {
  if (existing.isSample) {
    return;
  }

  const effectiveItemType = patch.itemType ?? existing.itemType ?? 'PHYSICAL';
  const isFund = effectiveItemType === 'CASH_FUND' || effectiveItemType === 'EXPERIENCE_FUND';
  if (isFund) {
    return;
  }

  // Enforce quantity floor: never allow lowering quantity below active claimed units
  if (patch.quantity !== undefined) {
    const requestedQuantity = Math.floor(Number(patch.quantity));
    if (Number.isFinite(requestedQuantity)) {
      const { activeClaimedUnits } = computeItemCapacity(existing);
      if (requestedQuantity < activeClaimedUnits) {
        throw new ApiError(
          409,
          `Cannot lower quantity to ${requestedQuantity} because ${activeClaimedUnits} ${activeClaimedUnits === 1 ? 'unit is' : 'units are'} already claimed.`
        );
      }
    }
  }

  const touchesGroupGiftOrPricing =
    patch.isGroupGift !== undefined ||
    patch.price !== undefined ||
    patch.itemType !== undefined;

  if (!touchesGroupGiftOrPricing) {
    return;
  }

  const effectiveIsGroupGift = Boolean(patch.isGroupGift ?? existing.isGroupGift ?? false);
  if (effectiveIsGroupGift) {
    return;
  }

  const wasGroupOrFund =
    Boolean(existing.isGroupGift) ||
    existing.itemType === 'CASH_FUND' ||
    existing.itemType === 'EXPERIENCE_FUND';
  const setsGroupGiftFalse = patch.isGroupGift === false || wasGroupOrFund;
  if (!setsGroupGiftFalse) {
    return;
  }

  const rawPrice = patch.price ?? existing.price;
  if (typeof rawPrice !== 'number' || !Number.isFinite(rawPrice)) {
    return;
  }

  if (
    isGroupGiftModeLocked(existing, {
      targetPrice: rawPrice,
      requireCurrentGroupGift: false,
    })
  ) {
    throw new ApiError(409, GROUP_GIFT_FRACTIONAL_GUARDRAIL_MESSAGE);
  }
}

const REGISTRY_LEDGER_FIELDS = [
  'price',
  'quantity',
  'itemType',
  'isGroupGift',
  'amountContributed',
  'purchased',
  'purchaserName',
] as const;

export function touchesRegistryLedgerFields(
  patch: Record<string, unknown> | null | undefined
): boolean {
  if (!patch || typeof patch !== 'object') {
    return false;
  }
  return REGISTRY_LEDGER_FIELDS.some((field) => patch[field] !== undefined);
}

interface ComputedRegistryLedgerState {
  changed: boolean;
  nextAmountContributed: number;
  nextPurchased: boolean;
  nextPurchaserName: string | null;
  shouldSyncPurchaserName: boolean;
}

function computeRegistryItemLedgerState(
  item: any,
  authoritativeContributors: boolean
): ComputedRegistryLedgerState | null {
  if (!item || typeof item.price !== 'number' || !Number.isFinite(item.price)) {
    return null;
  }

  const capacity = computeItemCapacity(item);
  const {
    isFund,
    isGroupGift,
    requestedUnits: quantity,
    totalTargetCents,
    contributedCents,
    activeClaimedUnits,
    openRemainingCents,
    summary: {
      activeNetCents: contribNetCents,
      hasPersistedUnitRows,
      activeNames,
      hasContributorRows,
    },
  } = capacity;

  const hasExplicitContributors = Array.isArray(item.contributors);
  const activeNetCents =
    hasExplicitContributors && (hasContributorRows || authoritativeContributors)
      ? contribNetCents
      : Math.max(contribNetCents, contributedCents);

  const nextAmountContributed = activeNetCents / 100;
  let nextPurchased: boolean;
  if (!isFund && hasPersistedUnitRows) {
    if (!isGroupGift) {
      nextPurchased = activeClaimedUnits >= quantity;
    } else {
      nextPurchased = quantity > 0 && openRemainingCents <= 0;
    }
  } else {
    nextPurchased = totalTargetCents > 0 ? activeNetCents >= totalTargetCents : false;
  }
  const nextPurchaserName = !isGroupGift
    ? activeNames.length > 0
      ? activeNames.join(', ')
      : activeNetCents === 0
        ? null
        : (item.purchaserName ?? null)
    : activeNetCents === 0
      ? null
      : (item.purchaserName ?? null);

  const currentAmountCents = Math.round((Number(item.amountContributed) || 0) * 100);
  const currentPurchased = Boolean(item.purchased);
  const currentPurchaserName = item.purchaserName ?? null;
  const shouldSyncPurchaserName = !isGroupGift || activeNetCents === 0;
  const purchaserNeedsSync =
    shouldSyncPurchaserName && nextPurchaserName !== currentPurchaserName;

  const changed =
    currentAmountCents !== activeNetCents ||
    currentPurchased !== nextPurchased ||
    purchaserNeedsSync;

  return {
    changed,
    nextAmountContributed,
    nextPurchased,
    nextPurchaserName,
    shouldSyncPurchaserName,
  };
}

export async function recomputeRegistryItemLedger(
  txClient: any,
  itemId: string | null | undefined,
  options: {
    skipLock?: boolean;
    fallbackItem?: any;
    preloadedItem?: any;
    parseOutput?: boolean;
  } = {}
): Promise<RegistryItemDTO | null> {
  if (!itemId) {
    return null;
  }

  if (!options.skipLock) {
    await lockRegistryItemRows(txClient, [itemId]);
  }

  const hasPreloadedItem = options.preloadedItem !== undefined;
  const fetchedItem = hasPreloadedItem
    ? options.preloadedItem
    : typeof txClient?.registryItem?.findUnique === 'function'
      ? await txClient.registryItem.findUnique({
        where: { id: itemId },
        include: { image: true, contributors: true },
      })
      : undefined;

  if (fetchedItem === null) {
    return null;
  }

  const item = fetchedItem ?? options.fallbackItem;
  const computed = computeRegistryItemLedgerState(item, fetchedItem !== undefined);
  if (!computed) {
    if (!item) return null;
    return options.parseOutput ? RegistryItemSchema.parse(item) : (item as RegistryItemDTO);
  }

  if (!computed.changed) {
    return options.parseOutput ? RegistryItemSchema.parse(item) : (item as RegistryItemDTO);
  }

  const updateData = {
    amountContributed: computed.nextAmountContributed,
    purchased: computed.nextPurchased,
    ...(computed.shouldSyncPurchaserName
      ? { purchaserName: computed.nextPurchaserName }
      : {}),
  };

  const updatedItem = await txClient.registryItem.update({
    where: { id: itemId },
    data: updateData,
    include: { image: true, contributors: true },
  });

  const resolvedItem = updatedItem ?? {
    ...item,
    ...updateData,
  };

  return options.parseOutput
    ? RegistryItemSchema.parse(resolvedItem)
    : (resolvedItem as RegistryItemDTO);
}

export async function recomputeRegistryItemLedgersBatch(
  txClient: any,
  items: any[],
  options: {
    contributorsByItemId?: Map<string, any[]>;
    parseOutput?: boolean;
  } = {}
): Promise<RegistryItemDTO[]> {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  let contributorsMap = options.contributorsByItemId;
  if (!contributorsMap) {
    const missingContributorIds = items
      .filter((item) => item?.id && !Array.isArray(item.contributors))
      .map((item) => item.id as string);

    if (
      missingContributorIds.length > 0 &&
      typeof txClient?.contributor?.findMany === 'function'
    ) {
      const contributorRows = await txClient.contributor.findMany({
        where: { registryItemId: { in: missingContributorIds } },
      });
      if (Array.isArray(contributorRows)) {
        contributorsMap = new Map<string, any[]>();
        for (const id of missingContributorIds) {
          contributorsMap.set(id, []);
        }
        for (const row of contributorRows) {
          if (row?.registryItemId) {
            const list = contributorsMap.get(row.registryItemId) ?? [];
            list.push(row);
            contributorsMap.set(row.registryItemId, list);
          }
        }
      }
    }
  }

  interface PendingLedgerRowUpdate {
    index: number;
    id: string;
    nextAmountContributed: number;
    nextPurchased: boolean;
    nextPurchaserName: string | null;
    shouldSyncPurchaserName: boolean;
  }

  const resolvedItems: any[] = items.map((item) => (item ? { ...item } : item));
  const changedRows: PendingLedgerRowUpdate[] = [];

  for (let i = 0; i < items.length; i++) {
    const rawItem = items[i];
    if (!rawItem || !rawItem.id) {
      continue;
    }

    const hasInlineContributors = Array.isArray(rawItem.contributors);
    const mappedContributors = contributorsMap?.get(rawItem.id);
    const hasMappedContributors = Array.isArray(mappedContributors);
    const itemWithContributors =
      hasInlineContributors || !hasMappedContributors
        ? rawItem
        : { ...rawItem, contributors: mappedContributors };

    const computed = computeRegistryItemLedgerState(
      itemWithContributors,
      hasInlineContributors || hasMappedContributors
    );
    if (!computed || !computed.changed) {
      continue;
    }

    const nextPatch = {
      amountContributed: computed.nextAmountContributed,
      purchased: computed.nextPurchased,
      ...(computed.shouldSyncPurchaserName
        ? { purchaserName: computed.nextPurchaserName }
        : {}),
    };
    resolvedItems[i] = {
      ...resolvedItems[i],
      ...nextPatch,
    };

    changedRows.push({
      index: i,
      id: rawItem.id,
      nextAmountContributed: computed.nextAmountContributed,
      nextPurchased: computed.nextPurchased,
      nextPurchaserName: computed.nextPurchaserName,
      shouldSyncPurchaserName: computed.shouldSyncPurchaserName,
    });
  }

  if (changedRows.length > 0) {
    if (typeof txClient?.$executeRaw === 'function') {
      const dedupedById = new Map<string, PendingLedgerRowUpdate>();
      for (const row of changedRows) {
        dedupedById.set(row.id, row);
      }
      const uniqueChangedRows = Array.from(dedupedById.values());
      const valueTuples = uniqueChangedRows.map(
        (row) =>
          Prisma.sql`(${row.id}::text, ${row.nextAmountContributed}::double precision, ${row.nextPurchased}::boolean, ${row.shouldSyncPurchaserName}::boolean, ${row.nextPurchaserName}::text)`
      );
      const registryItemTable = Prisma.raw(qualifyPostgresTable('RegistryItem'));

      await txClient.$executeRaw(Prisma.sql`
        UPDATE ${registryItemTable} AS t
        SET
          "amountContributed" = v."amountContributed",
          "purchased" = v."purchased",
          "purchaserName" = CASE
            WHEN v."syncPurchaserName" THEN v."purchaserName"
            ELSE t."purchaserName"
          END,
          "updatedAt" = NOW()
        FROM (VALUES ${Prisma.join(valueTuples, ', ')}) AS v(
          "id",
          "amountContributed",
          "purchased",
          "syncPurchaserName",
          "purchaserName"
        )
        WHERE t."id" = v."id"
      `);
    } else if (typeof txClient?.registryItem?.update === 'function') {
      for (const row of changedRows) {
        const updateData = {
          amountContributed: row.nextAmountContributed,
          purchased: row.nextPurchased,
          ...(row.shouldSyncPurchaserName
            ? { purchaserName: row.nextPurchaserName }
            : {}),
        };
        const updated = await txClient.registryItem.update({
          where: { id: row.id },
          data: updateData,
        });
        if (updated) {
          resolvedItems[row.index] = {
            ...resolvedItems[row.index],
            ...updated,
          };
        }
      }
    }
  }

  return options.parseOutput
    ? resolvedItems.map((entry) => RegistryItemSchema.parse(entry))
    : (resolvedItems as RegistryItemDTO[]);
}

export function createRegistryRepository(client: any = prisma): IRegistryRepository {
  return new RegistryRepository(client);
}

export const registryRepository = createRegistryRepository();
