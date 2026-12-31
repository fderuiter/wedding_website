import { NextRequest } from 'next/server';
import { Prisma, WeddingPartySide } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { createAuditSnapshot } from '@/lib/audit';
import {
  coordinateSchema,
  isSafeMediaOrPhotoUrl,
  safeUrlSchema,
} from '@/utils/validation';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import {
  AppConfigSchema,
  PhotoDataSchema,
  translateAppConfigSnapshot,
} from '@/features/content';
import { MediaSchema } from '@/features/media';
import {
  deriveHouseholdMembersFromInvitation,
  translateSnapshotToActive,
  translateContributorSnapshot,
  translateExternalRegistrySnapshot,
} from '@/features/registry';
import {
  parseOptionalDate,
  stripAppConfigSecrets,
} from '@/lib/backupPersistence';
import { parseScene3dConfigWithLegacyMigration } from '@/lib/scene3d';
import { computeGuestSearchNameKeys } from '@/utils/guestSignInRecovery';
import { BATCH_SUMMARY_ENTITY_IDS } from '@/utils/versionSnapshots';
import { clearUploadAccessCache } from '@/lib/uploadAccessCache';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { invalidateAppConfigCache } from '@/lib/appConfigCache';
import { isMultisiteEnabled } from '@/lib/config';
import { getAdminTenantContext } from '@/lib/requestContext';
import { normalizeTenantSubdomain } from '@/utils/hostValidation';

const BATCH_SUMMARY_IDS = BATCH_SUMMARY_ENTITY_IDS;

const SEAT_DELTA_ACTIONS = new Set([
  'assignSeat',
  'autoAssign',
  'assignBatch',
  'clearTable',
  'undo',
  'repackSeats',
]);

interface ForeignKeyDelegate {
  findUnique?: (_args: {
    where: { id: string };
    select: { id: true };
  }) => Promise<unknown>;
}

interface SnapshotPayload extends Record<string, unknown> {
  deleted?: boolean;
  previous?: Record<string, unknown> | null;
  current?: Prisma.InputJsonValue;
  type?: string;
  tags?: string[];
  data?: Prisma.InputJsonValue;
  photoId?: string | null;
  imageId?: string | null;
  name?: string;
  role?: string;
  bio?: string;
  link?: string | null;
  order?: number;
  side?: WeddingPartySide | null;
  isSample?: boolean;
  description?: string;
  category?: string;
  website?: string;
  directions?: string;
  latitude?: number | string;
  longitude?: number | string;
  isVisible?: boolean;
  promoCode?: string | null;
  bookingUrl?: string | null;
  roomRate?: string | null;
  cutoffDate?: Date | string | null;
  shuttleInfo?: string | null;
  invitationCodeId?: string | null;
  registryItemId?: string | null;
  url?: string;
  altText?: string | null;
  isDecorative?: boolean;
  createdAt?: string | number | Date;
  updatedAt?: string | number | Date;
  tableId?: string | null;
  action?: string;
  code?: string;
  seatNumber?: number | null;
  plusOneSeatNumbers?: number[];
  guestName?: string;
  email?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
  country?: string | null;
  dietaryNotes?: string | null;
  plusOneAllocations?: number;
  plusOneFirstName?: string | null;
  plusOneLastName?: string | null;
  householdName?: string | null;
  partyGroup?: string | null;
  partyTags?: string[];
  extraFields?: Prisma.InputJsonValue | null;
  members?: Array<Record<string, unknown>>;
  used?: boolean;
  usedAt?: unknown;
  shape?: string;
  capacity?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  title?: string;
  startTime?: unknown;
  endTime?: unknown;
  locationName?: string;
  location?: string;
  attireRules?: string | null;
  isPrivate?: boolean;
  mealOptions?: Prisma.InputJsonValue;
  customQuestions?: Prisma.InputJsonValue;
  subEventId?: string;
  status?: string;
  plusOneCount?: number;
  mealSelections?: Prisma.InputJsonValue;
  customAnswers?: Prisma.InputJsonValue;
  plusOneNames?: Prisma.InputJsonValue;
  channel?: string;
  subject?: string | null;
  body?: string;
  targetFilters?: Prisma.InputJsonValue | null;
  totalRecipients?: number;
  sentCount?: number;
  failedCount?: number;
  scheduledFor?: unknown;
  sentAt?: unknown;
  broadcastId?: string;
  destination?: string;
  error?: string | null;
}

async function resolveForeignKeyId<T>(
  rawId: T,
  delegate: ForeignKeyDelegate | undefined,
): Promise<T | null> {
  if (
    typeof rawId === 'string' &&
    rawId.length > 0 &&
    typeof delegate?.findUnique === 'function'
  ) {
    const existing = await delegate.findUnique({
      where: { id: rawId },
      select: { id: true },
    });
    if (existing === null) {
      return null;
    }
  }
  return rawId;
}

function isFeatureToggleDelta(snapshotData: Record<string, unknown>): boolean {
  return (
    'current' in snapshotData &&
    Array.isArray(snapshotData.current) &&
    !('partner1Name' in snapshotData) &&
    !('brideName' in snapshotData) &&
    !('venueName' in snapshotData)
  );
}

async function executeHouseholdMemberWrites(
  ops: Array<Promise<unknown>>,
): Promise<void> {
  if (ops.length === 0) {
    return;
  }
  if (ops.length === 1) {
    await ops[0];
    return;
  }
  const transaction = (
    prisma as unknown as {
      $transaction?: (_operations: Array<Promise<unknown>>) => Promise<unknown>;
    }
  ).$transaction;
  if (typeof transaction === 'function') {
    await transaction.call(prisma, ops);
    return;
  }
  await Promise.all(ops);
}

function buildSeatNumberUpdateOps(
  members: Array<{ id: string; seatNumber?: number | null }>,
  seatSequence: Array<number | null>,
  updateFn: (_args: {
    where: { id: string };
    data: Record<string, unknown>;
  }) => Promise<unknown>,
  delegateThis: unknown,
): Array<Promise<unknown>> {
  const ops: Array<Promise<unknown>> = [];
  for (let idx = 0; idx < members.length; idx++) {
    const member = members[idx];
    const desiredSeat = seatSequence[idx] ?? null;
    if ((member.seatNumber ?? null) !== desiredSeat) {
      ops.push(
        updateFn.call(delegateThis, {
          where: { id: member.id },
          data: { seatNumber: desiredSeat },
        }),
      );
    }
  }
  return ops;
}

async function syncRestoredHouseholdMembers(options: {
  invitationCodeId: string;
  resolvedTableId: string | null;
  seatNumber: number | null;
  plusOneSeatNumbers: number[];
  snapshotData: SnapshotPayload;
  allowRecreateFromSnapshot: boolean;
}): Promise<void> {
  const hmDelegate = (
    prisma as unknown as {
      householdMember?: {
        findMany?: (_args: {
          where: { invitationCodeId: string };
          orderBy: { displayOrder: 'asc' };
          select: { id: true; seatNumber: true };
        }) => Promise<Array<{ id: string; seatNumber?: number | null }>>;
        update?: (_args: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => Promise<unknown>;
        updateMany?: (_args: {
          where: { invitationCodeId: string };
          data: Record<string, unknown>;
        }) => Promise<unknown>;
        create?: (_args: {
          data: Record<string, unknown>;
        }) => Promise<unknown>;
        createMany?: (_args: {
          data: Array<Record<string, unknown>>;
        }) => Promise<unknown>;
        upsert?: (_args: {
          where: { id: string };
          update: Record<string, unknown>;
          create: Record<string, unknown>;
        }) => Promise<unknown>;
      };
    }
  ).householdMember;

  if (!hmDelegate) {
    return;
  }

  const {
    invitationCodeId,
    resolvedTableId,
    seatNumber,
    plusOneSeatNumbers,
    snapshotData,
    allowRecreateFromSnapshot,
  } = options;
  const seatSequence: Array<number | null> = resolvedTableId
    ? [seatNumber, ...plusOneSeatNumbers]
    : [];

  if (allowRecreateFromSnapshot) {
    const rawExisting =
      typeof hmDelegate.findMany === 'function'
        ? await hmDelegate.findMany({
          where: { invitationCodeId },
          orderBy: { displayOrder: 'asc' },
          select: { id: true, seatNumber: true },
        })
        : [];
    const existingMembers = Array.isArray(rawExisting) ? rawExisting : [];

    if (Array.isArray(snapshotData.members) && snapshotData.members.length > 0) {
      const ops: Array<Promise<unknown>> = [];
      for (let idx = 0; idx < snapshotData.members.length; idx++) {
        const rawMember = snapshotData.members[idx];
        if (!rawMember || typeof rawMember !== 'object') continue;
        const memberId =
          typeof rawMember.id === 'string' && rawMember.id.trim().length > 0
            ? rawMember.id.trim()
            : null;
        const memberSeat = resolvedTableId
          ? typeof rawMember.seatNumber === 'number' &&
            Number.isInteger(rawMember.seatNumber)
            ? rawMember.seatNumber
            : (seatSequence[idx] ?? null)
          : null;
        const fullName =
          typeof rawMember.fullName === 'string' && rawMember.fullName.trim().length > 0
            ? rawMember.fullName.trim()
            : snapshotData.guestName?.trim() || 'Guest';
        const memberPayload = {
          invitationCodeId,
          fullName,
          firstName:
            typeof rawMember.firstName === 'string' ? rawMember.firstName : null,
          lastName:
            typeof rawMember.lastName === 'string' ? rawMember.lastName : null,
          role:
            typeof rawMember.role === 'string' && rawMember.role.trim().length > 0
              ? rawMember.role.trim()
              : idx === 0
                ? 'PRIMARY'
                : 'PLUS_ONE',
          email: typeof rawMember.email === 'string' ? rawMember.email : null,
          phone: typeof rawMember.phone === 'string' ? rawMember.phone : null,
          dietaryNotes:
            typeof rawMember.dietaryNotes === 'string'
              ? rawMember.dietaryNotes
              : null,
          tags: Array.isArray(rawMember.tags)
            ? rawMember.tags.filter((t): t is string => typeof t === 'string')
            : [],
          displayOrder:
            typeof rawMember.displayOrder === 'number' &&
            Number.isInteger(rawMember.displayOrder)
              ? rawMember.displayOrder
              : idx,
          seatNumber: memberSeat,
        };

        if (memberId && typeof hmDelegate.upsert === 'function') {
          ops.push(
            hmDelegate.upsert({
              where: { id: memberId },
              update: memberPayload,
              create: { id: memberId, ...memberPayload },
            }),
          );
        } else if (existingMembers[idx]?.id && typeof hmDelegate.update === 'function') {
          ops.push(
            hmDelegate.update({
              where: { id: existingMembers[idx].id },
              data: memberPayload,
            }),
          );
        } else if (typeof hmDelegate.create === 'function') {
          ops.push(
            hmDelegate.create({
              data: memberId ? { id: memberId, ...memberPayload } : memberPayload,
            }),
          );
        }
      }
      await executeHouseholdMemberWrites(ops);
      return;
    }

    if (
      existingMembers.length === 0 &&
      (typeof hmDelegate.createMany === 'function' ||
        typeof hmDelegate.create === 'function')
    ) {
      const derivedMembers = deriveHouseholdMembersFromInvitation({
        guestName: snapshotData.guestName ?? '',
        email: snapshotData.email ?? null,
        dietaryNotes: snapshotData.dietaryNotes ?? null,
        partyTags: Array.isArray(snapshotData.partyTags)
          ? snapshotData.partyTags
          : [],
        plusOneAllocations:
          typeof snapshotData.plusOneAllocations === 'number'
            ? snapshotData.plusOneAllocations
            : 0,
        plusOneFirstName: snapshotData.plusOneFirstName ?? null,
        plusOneLastName: snapshotData.plusOneLastName ?? null,
        seatNumber: resolvedTableId ? seatNumber : null,
        plusOneSeatNumbers: resolvedTableId ? plusOneSeatNumbers : [],
        extraFields: snapshotData.extraFields,
      });

      const derivedPayloads = derivedMembers.map((m, idx) => ({
        invitationCodeId,
        fullName: m.fullName,
        firstName: m.firstName ?? null,
        lastName: m.lastName ?? null,
        role: m.role,
        email: m.email ?? null,
        phone: m.phone ?? null,
        dietaryNotes: m.dietaryNotes ?? null,
        tags: m.tags,
        displayOrder: idx,
        seatNumber: resolvedTableId
          ? (m.seatNumber ?? seatSequence[idx] ?? null)
          : null,
      }));

      if (derivedPayloads.length > 0) {
        if (typeof hmDelegate.createMany === 'function') {
          await hmDelegate.createMany({ data: derivedPayloads });
        } else if (typeof hmDelegate.create === 'function') {
          const createMember = hmDelegate.create;
          const ops = derivedPayloads.map((data) =>
            createMember.call(hmDelegate, { data }),
          );
          await executeHouseholdMemberWrites(ops);
        }
      }
      return;
    }

    if (existingMembers.length > 0) {
      if (!resolvedTableId && typeof hmDelegate.updateMany === 'function') {
        await hmDelegate.updateMany({
          where: { invitationCodeId },
          data: { seatNumber: null },
        });
        return;
      }
      if (typeof hmDelegate.update === 'function') {
        const ops = buildSeatNumberUpdateOps(
          existingMembers,
          seatSequence,
          hmDelegate.update,
          hmDelegate,
        );
        await executeHouseholdMemberWrites(ops);
      }
      return;
    }
  }

  if (!resolvedTableId) {
    if (typeof hmDelegate.updateMany === 'function') {
      await hmDelegate.updateMany({
        where: { invitationCodeId },
        data: { seatNumber: null },
      });
    }
    return;
  }

  if (
    typeof hmDelegate.findMany === 'function' &&
    typeof hmDelegate.update === 'function'
  ) {
    const existing = await hmDelegate.findMany({
      where: { invitationCodeId },
      orderBy: { displayOrder: 'asc' },
      select: { id: true, seatNumber: true },
    });
    if (Array.isArray(existing)) {
      const ops = buildSeatNumberUpdateOps(
        existing,
        seatSequence,
        hmDelegate.update,
        hmDelegate,
      );
      await executeHouseholdMemberWrites(ops);
    }
  }
}

const APP_CONFIG_STRICT_URL_KEYS = [
  'baseUrl',
  'photoAlbumUrl',
  'faviconUrl',
  'ogImageUrl',
  'brandLogoUrl',
  'heroImageUrl',
  'brandWatermarkUrl',
  'badgeGraphicUrl',
] as const;

const APP_CONFIG_STRICT_LAYOUT_KEYS = [
  'layoutContainerMaxWidth',
  'layoutGridGap',
  'layoutCardPadding',
  'layoutBorderRadius',
] as const;

function validateAppConfigSnapshotFields(
  snapshotData: Record<string, unknown>,
): void {
  for (const key of APP_CONFIG_STRICT_URL_KEYS) {
    const rawVal = snapshotData[key];
    if (rawVal !== undefined && rawVal !== null) {
      if (
        typeof rawVal !== 'string' ||
        !AppConfigSchema.shape[key].safeParse(rawVal).success
      ) {
        throw new ApiError(400, `Invalid ${key} in AppConfig snapshot`);
      }
    }
  }

  if (
    snapshotData.contactEmail !== undefined &&
    snapshotData.contactEmail !== null &&
    (typeof snapshotData.contactEmail !== 'string' ||
      !AppConfigSchema.shape.contactEmail.safeParse(snapshotData.contactEmail)
        .success)
  ) {
    throw new ApiError(400, 'Invalid contactEmail in AppConfig snapshot');
  }

  for (const colorKey of ['colorPrimary', 'colorSecondary'] as const) {
    const rawColor = snapshotData[colorKey];
    if (rawColor !== undefined && rawColor !== null && rawColor !== '') {
      if (
        typeof rawColor !== 'string' ||
        !AppConfigSchema.shape[colorKey].safeParse(rawColor).success
      ) {
        throw new ApiError(400, `Invalid ${colorKey} in AppConfig snapshot`);
      }
    }
  }

  if (
    snapshotData.themePreset !== undefined &&
    snapshotData.themePreset !== null &&
    snapshotData.themePreset !== '' &&
    !AppConfigSchema.shape.themePreset.safeParse(snapshotData.themePreset)
      .success
  ) {
    throw new ApiError(400, 'Invalid themePreset in AppConfig snapshot');
  }

  if (
    snapshotData.themeTokens !== undefined &&
    snapshotData.themeTokens !== null
  ) {
    let parsedTokens: unknown = snapshotData.themeTokens;
    if (typeof parsedTokens === 'string') {
      try {
        parsedTokens = JSON.parse(parsedTokens);
      } catch {
        throw new ApiError(400, 'Invalid themeTokens in AppConfig snapshot');
      }
    }
    if (
      !parsedTokens ||
      typeof parsedTokens !== 'object' ||
      Array.isArray(parsedTokens) ||
      !AppConfigSchema.shape.themeTokens.safeParse(parsedTokens).success
    ) {
      throw new ApiError(400, 'Invalid themeTokens in AppConfig snapshot');
    }
  }

  if (
    snapshotData.scene3dConfig !== undefined &&
    snapshotData.scene3dConfig !== null
  ) {
    let parsedScene3d: unknown = snapshotData.scene3dConfig;
    if (typeof parsedScene3d === 'string') {
      try {
        parsedScene3d = JSON.parse(parsedScene3d);
      } catch {
        throw new ApiError(400, 'Invalid scene3dConfig in AppConfig snapshot');
      }
    }
    if (
      !parsedScene3d ||
      typeof parsedScene3d !== 'object' ||
      Array.isArray(parsedScene3d)
    ) {
      throw new ApiError(400, 'Invalid scene3dConfig in AppConfig snapshot');
    }
    const scene3dResult = parseScene3dConfigWithLegacyMigration(parsedScene3d);
    if (!scene3dResult.success) {
      const firstIssue = scene3dResult.error.issues[0];
      const fieldPath = firstIssue?.path?.length ? firstIssue.path.join('.') : 'scene3dConfig';
      const reason = firstIssue?.message || 'Invalid 3D scene configuration';
      throw new ApiError(
        400,
        `Invalid scene3dConfig in AppConfig snapshot (${fieldPath}): ${reason}`,
      );
    }
  }

  for (const layoutKey of APP_CONFIG_STRICT_LAYOUT_KEYS) {
    const rawLayout = snapshotData[layoutKey];
    if (rawLayout !== undefined && rawLayout !== null) {
      if (
        typeof rawLayout !== 'string' ||
        !AppConfigSchema.shape[layoutKey].safeParse(rawLayout).success
      ) {
        throw new ApiError(400, `Invalid ${layoutKey} in AppConfig snapshot`);
      }
    }
  }

  for (const fontKey of ['fontHeading', 'fontBody', 'fontMono'] as const) {
    const rawFont = snapshotData[fontKey];
    if (
      rawFont !== undefined &&
      rawFont !== null &&
      !AppConfigSchema.shape[fontKey].safeParse(rawFont).success
    ) {
      throw new ApiError(400, `Invalid ${fontKey} in AppConfig snapshot`);
    }
  }

  for (const coordKey of ['latitude', 'longitude'] as const) {
    const rawCoord = snapshotData[coordKey];
    if (
      rawCoord !== undefined &&
      rawCoord !== null &&
      !coordinateSchema.safeParse(rawCoord).success
    ) {
      throw new ApiError(400, `Invalid ${coordKey} in AppConfig snapshot`);
    }
  }
}

export const POST = withApiMiddleware(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> },
  ) => {
    const { id } = await params;
    const version = await prisma.snapshotVersion.findUnique({
      where: { id },
    });

    if (!version) {
      throw new ApiError(404, 'Version not found');
    }

    const multisite = isMultisiteEnabled();
    const adminContext = getAdminTenantContext(request);
    if (version.entityType === 'AppConfig' && multisite) {
      if (!adminContext) {
        throw new ApiError(403, 'Forbidden: Missing verified admin tenant context');
      }
      if (!adminContext.isGlobalAdmin && version.entityId !== adminContext.siteId) {
        throw new ApiError(
          403,
          'Forbidden: Cannot restore AppConfig snapshot for another tenant',
        );
      }
    }

    if (
      !version.data ||
      typeof version.data !== 'object' ||
      Array.isArray(version.data)
    ) {
      throw new ApiError(400, 'Invalid snapshot data');
    }

    const rawSnapshotData = version.data as SnapshotPayload;
    const snapshotData: SnapshotPayload =
      rawSnapshotData.deleted &&
      rawSnapshotData.previous &&
      typeof rawSnapshotData.previous === 'object' &&
      !Array.isArray(rawSnapshotData.previous)
        ? (rawSnapshotData.previous as SnapshotPayload)
        : rawSnapshotData;

    if (version.entityType === 'AppConfig') {
      if (isFeatureToggleDelta(snapshotData)) {
        const parsedFeatures = AppConfigSchema.shape.features.safeParse(
          snapshotData.current,
        );
        if (!parsedFeatures.success) {
          throw new ApiError(400, 'Invalid AppConfig features snapshot data');
        }
        await prisma.appConfig.upsert({
          where: { id: version.entityId },
          update: { features: parsedFeatures.data as Prisma.InputJsonValue },
          create: {
            id: version.entityId,
            features: parsedFeatures.data as Prisma.InputJsonValue,
          },
        });
        invalidateAppConfigCache(version.entityId);
      } else {
        validateAppConfigSnapshotFields(snapshotData);
        const translatedConfig = translateAppConfigSnapshot(
          snapshotData,
          version.entityId,
        );
        if (!translatedConfig) {
          throw new ApiError(400, 'Invalid snapshot data');
        }
        const validatedConfig = AppConfigSchema.safeParse({
          ...translatedConfig.create,
          id: version.entityId,
          themeTokens: translatedConfig.create.themeTokens ?? {},
          scene3dConfig: translatedConfig.create.scene3dConfig ?? {},
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        if (!validatedConfig.success) {
          throw new ApiError(400, 'Invalid AppConfig snapshot data');
        }
        if (
          multisite &&
          adminContext &&
          !adminContext.isGlobalAdmin &&
          'subdomain' in snapshotData &&
          snapshotData.subdomain !== undefined
        ) {
          const restoredSubdomain = normalizeTenantSubdomain(
            typeof validatedConfig.data.subdomain === 'string'
              ? validatedConfig.data.subdomain
              : null,
          );
          if (restoredSubdomain !== adminContext.subdomain) {
            throw new ApiError(
              403,
              'Forbidden: Cannot restore AppConfig snapshot with a different subdomain',
            );
          }
        }
        const updatePayload = {
          ...translatedConfig.update,
          ...(translatedConfig.update.themeTokens === null
            ? { themeTokens: Prisma.DbNull }
            : {}),
        };
        const createPayload = {
          ...translatedConfig.create,
          ...(translatedConfig.create.themeTokens === null
            ? { themeTokens: Prisma.DbNull }
            : {}),
        };
        await prisma.appConfig.upsert({
          where: { id: version.entityId },
          update: updatePayload as Prisma.AppConfigUpdateInput,
          create: createPayload as Prisma.AppConfigCreateInput,
        });
        invalidateAppConfigCache({
          id: version.entityId,
          subdomain:
            typeof validatedConfig.data.subdomain === 'string'
              ? validatedConfig.data.subdomain
              : null,
        });
      }
    } else if (
      version.entityType === 'ContentNode' ||
      version.entityType === 'ContentNode:Photo'
    ) {
      const nodeData: Prisma.InputJsonValue = snapshotData.data || {};
      const resolvedNodeType =
        typeof snapshotData.type === 'string' && snapshotData.type.trim().length > 0
          ? snapshotData.type
          : version.entityType === 'ContentNode:Photo'
            ? 'Photo'
            : '';
      if (resolvedNodeType === 'Photo') {
        const parsedPhoto = PhotoDataSchema.safeParse(nodeData);
        if (!parsedPhoto.success) {
          throw new ApiError(400, 'Invalid Photo content node snapshot data');
        }
      } else if (
        nodeData &&
        typeof nodeData === 'object' &&
        !Array.isArray(nodeData) &&
        'url' in nodeData &&
        typeof nodeData.url === 'string' &&
        !isSafeMediaOrPhotoUrl(nodeData.url)
      ) {
        throw new ApiError(400, 'Invalid URL in content node snapshot');
      }

      const data = {
        type: resolvedNodeType,
        tags: snapshotData.tags || [],
        data: nodeData,
      };
      await prisma.contentNode.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
      clearUploadAccessCache();
      invalidatePhotoPollSnapshotCache();
    } else if (version.entityType === 'WeddingPartyMember') {
      if (
        snapshotData.link !== undefined &&
        snapshotData.link !== null &&
        (typeof snapshotData.link !== 'string' ||
          !safeUrlSchema.safeParse(snapshotData.link).success)
      ) {
        throw new ApiError(
          400,
          'Invalid link URL in WeddingPartyMember snapshot',
        );
      }

      const resolvedPhotoId = await resolveForeignKeyId(
        snapshotData.photoId,
        prisma.media,
      );

      const data = {
        name: snapshotData.name as string,
        role: snapshotData.role as string,
        bio: snapshotData.bio as string,
        photoId: resolvedPhotoId,
        link: snapshotData.link,
        order: snapshotData.order || 0,
        ...(snapshotData.side !== undefined ? { side: snapshotData.side } : {}),
        ...(snapshotData.isSample !== undefined
          ? { isSample: Boolean(snapshotData.isSample) }
          : {}),
      };
      await prisma.weddingPartyMember.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
      invalidatePhotoPollSnapshotCache();
    } else if (version.entityType === 'Attraction') {
      if (
        snapshotData.website !== undefined &&
        snapshotData.website !== null &&
        (typeof snapshotData.website !== 'string' ||
          !safeUrlSchema.safeParse(snapshotData.website).success)
      ) {
        throw new ApiError(400, 'Invalid website URL in Attraction snapshot');
      }
      if (
        snapshotData.bookingUrl !== undefined &&
        snapshotData.bookingUrl !== null &&
        (typeof snapshotData.bookingUrl !== 'string' ||
          !safeUrlSchema.safeParse(snapshotData.bookingUrl).success)
      ) {
        throw new ApiError(400, 'Invalid booking URL in Attraction snapshot');
      }

      const parsedLatitude = coordinateSchema.safeParse(
        snapshotData.latitude ?? 0,
      );
      const parsedLongitude = coordinateSchema.safeParse(
        snapshotData.longitude ?? 0,
      );
      if (!parsedLatitude.success || !parsedLongitude.success) {
        throw new ApiError(400, 'Invalid coordinates in Attraction snapshot');
      }

      const resolvedImageId = await resolveForeignKeyId(
        snapshotData.imageId,
        prisma.media,
      );

      const data = {
        name: snapshotData.name as string,
        description: snapshotData.description as string,
        imageId: resolvedImageId,
        category: snapshotData.category as string,
        website: snapshotData.website as string,
        directions: snapshotData.directions as string,
        latitude: parsedLatitude.data,
        longitude: parsedLongitude.data,
        isVisible: snapshotData.isVisible !== false,
        ...(snapshotData.promoCode !== undefined
          ? { promoCode: snapshotData.promoCode }
          : {}),
        ...(snapshotData.bookingUrl !== undefined
          ? { bookingUrl: snapshotData.bookingUrl }
          : {}),
        ...(snapshotData.roomRate !== undefined
          ? { roomRate: snapshotData.roomRate }
          : {}),
        ...(snapshotData.cutoffDate !== undefined
          ? {
            cutoffDate:
              snapshotData.cutoffDate instanceof Date
                ? snapshotData.cutoffDate.toISOString()
                : snapshotData.cutoffDate === null
                  ? null
                  : String(snapshotData.cutoffDate),
          }
          : {}),
        ...(snapshotData.shuttleInfo !== undefined
          ? { shuttleInfo: snapshotData.shuttleInfo }
          : {}),
        ...(snapshotData.isSample !== undefined
          ? { isSample: Boolean(snapshotData.isSample) }
          : {}),
      };
      await prisma.attraction.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
      invalidatePhotoPollSnapshotCache();
    } else if (version.entityType === 'RegistryItem') {
      const translated = translateSnapshotToActive(snapshotData);
      if (!translated) {
        throw new ApiError(400, 'Invalid snapshot data');
      }
      if (
        translated.vendorUrl !== undefined &&
        translated.vendorUrl !== null &&
        (typeof translated.vendorUrl !== 'string' ||
          !safeUrlSchema.safeParse(translated.vendorUrl).success)
      ) {
        throw new ApiError(
          400,
          'Invalid vendor URL in RegistryItem snapshot',
        );
      }
      const data = {
        ...translated,
        ...(snapshotData.isSample !== undefined
          ? { isSample: Boolean(snapshotData.isSample) }
          : {}),
      };
      await prisma.registryItem.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
      invalidatePhotoPollSnapshotCache();
    } else if (version.entityType === 'ExternalRegistry') {
      const translated = translateExternalRegistrySnapshot(snapshotData);
      if (!translated) {
        throw new ApiError(400, 'Invalid ExternalRegistry snapshot data');
      }
      await prisma.externalRegistry.upsert({
        where: { id: version.entityId },
        update: translated,
        create: { id: version.entityId, ...translated },
      });
    } else if (version.entityType === 'Contributor') {
      const [resolvedInvitationCodeId, resolvedRegistryItemId] =
        await Promise.all([
          resolveForeignKeyId(
            snapshotData.invitationCodeId,
            prisma.invitationCode,
          ),
          resolveForeignKeyId(
            snapshotData.registryItemId,
            prisma.registryItem,
          ),
        ]);

      const translatedContributor = translateContributorSnapshot(snapshotData, {
        entityId: version.entityId,
        registryItemId: resolvedRegistryItemId,
        invitationCodeId: resolvedInvitationCodeId,
      });
      if (!translatedContributor) {
        throw new ApiError(400, 'Invalid snapshot data');
      }
      await prisma.contributor.upsert({
        where: { id: version.entityId },
        update:
          translatedContributor.update as Prisma.ContributorUncheckedUpdateInput,
        create:
          translatedContributor.create as Prisma.ContributorUncheckedCreateInput,
      });
    } else if (version.entityType === 'Media') {
      const parsedMedia = MediaSchema.safeParse({
        id: version.entityId,
        url: snapshotData.url ?? '',
        altText: snapshotData.altText ?? null,
        isDecorative: snapshotData.isDecorative ?? false,
        createdAt: snapshotData.createdAt
          ? new Date(snapshotData.createdAt)
          : new Date(),
        updatedAt: snapshotData.updatedAt
          ? new Date(snapshotData.updatedAt)
          : new Date(),
      });
      if (!parsedMedia.success) {
        throw new ApiError(400, 'Invalid Media snapshot data');
      }
      const parsedData = parsedMedia.data;
      const data = {
        url: parsedData.url,
        altText: parsedData.altText,
        isDecorative: parsedData.isDecorative,
        ...(snapshotData.isSample !== undefined
          ? { isSample: Boolean(snapshotData.isSample) }
          : {}),
        createdAt: parsedData.createdAt,
        updatedAt: parsedData.updatedAt,
      };
      await prisma.media.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
      clearUploadAccessCache();
      invalidatePhotoPollSnapshotCache();
    } else if (version.entityType === 'InvitationCode') {
      if (BATCH_SUMMARY_IDS.has(version.entityId)) {
        throw new ApiError(
          400,
          'Batch operation snapshots cannot be restored as a single record',
        );
      }

      const resolvedTableId = await resolveForeignKeyId<
        string | null | undefined
      >(snapshotData.tableId, prisma.seatingTable);

      const resolvedSeatNumber = resolvedTableId
        ? (snapshotData.seatNumber ?? null)
        : null;
      const resolvedPlusOneSeatNumbers =
        resolvedTableId && Array.isArray(snapshotData.plusOneSeatNumbers)
          ? snapshotData.plusOneSeatNumbers.filter(
            (n: unknown): n is number =>
              typeof n === 'number' && Number.isInteger(n),
          )
          : [];

      if (
        typeof snapshotData.action === 'string' &&
        SEAT_DELTA_ACTIONS.has(snapshotData.action) &&
        typeof snapshotData.code !== 'string'
      ) {
        await prisma.invitationCode.update({
          where: { id: version.entityId },
          data: {
            tableId: resolvedTableId ?? null,
            seatNumber: resolvedSeatNumber,
            plusOneSeatNumbers: resolvedPlusOneSeatNumbers,
          },
        });
        await syncRestoredHouseholdMembers({
          invitationCodeId: version.entityId,
          resolvedTableId: resolvedTableId ?? null,
          seatNumber: resolvedSeatNumber,
          plusOneSeatNumbers: resolvedPlusOneSeatNumbers,
          snapshotData,
          allowRecreateFromSnapshot: false,
        });
      } else {
        if (
          typeof snapshotData.code !== 'string' ||
          !snapshotData.code.trim()
        ) {
          throw new ApiError(400, 'Invalid InvitationCode snapshot data');
        }

        const snapshotMembersForKeys = Array.isArray(snapshotData.members)
          ? snapshotData.members
            .filter(
              (m): m is Record<string, unknown> => Boolean(m && typeof m === 'object')
            )
            .map((m) => ({
              fullName: typeof m.fullName === 'string' ? m.fullName : null,
              firstName: typeof m.firstName === 'string' ? m.firstName : null,
              lastName: typeof m.lastName === 'string' ? m.lastName : null,
              role: typeof m.role === 'string' ? m.role : 'PRIMARY',
            }))
          : null;

        const data: Prisma.InvitationCodeUncheckedCreateInput = {
          id: version.entityId,
          code: snapshotData.code,
          guestName: snapshotData.guestName ?? '',
          email: snapshotData.email ?? null,
          addressLine1: snapshotData.addressLine1 ?? null,
          addressLine2: snapshotData.addressLine2 ?? null,
          city: snapshotData.city ?? null,
          state: snapshotData.state ?? null,
          zipCode: snapshotData.zipCode ?? null,
          country: snapshotData.country ?? null,
          dietaryNotes: snapshotData.dietaryNotes ?? null,
          plusOneAllocations:
            typeof snapshotData.plusOneAllocations === 'number'
              ? snapshotData.plusOneAllocations
              : 0,
          plusOneFirstName: snapshotData.plusOneFirstName ?? null,
          plusOneLastName: snapshotData.plusOneLastName ?? null,
          householdName: snapshotData.householdName ?? null,
          partyGroup: snapshotData.partyGroup ?? null,
          partyTags: Array.isArray(snapshotData.partyTags)
            ? snapshotData.partyTags
            : [],
          searchNameKeys: computeGuestSearchNameKeys({
            guestName: snapshotData.guestName ?? '',
            plusOneFirstName: snapshotData.plusOneFirstName ?? null,
            plusOneLastName: snapshotData.plusOneLastName ?? null,
            members: snapshotMembersForKeys,
          }),
          extraFields:
            snapshotData.extraFields === null ||
            snapshotData.extraFields === undefined
              ? Prisma.DbNull
              : (snapshotData.extraFields as Prisma.InputJsonValue),
          used: Boolean(snapshotData.used),
          usedAt: parseOptionalDate(snapshotData.usedAt),
          tableId: resolvedTableId ?? null,
          seatNumber: resolvedSeatNumber,
          plusOneSeatNumbers: resolvedPlusOneSeatNumbers,
          ...(snapshotData.isSample !== undefined
            ? { isSample: Boolean(snapshotData.isSample) }
            : {}),
        };

        const { id: _ignoredId, ...updateData } = data;
        await prisma.invitationCode.upsert({
          where: { id: version.entityId },
          update: updateData,
          create: data,
        });
        await syncRestoredHouseholdMembers({
          invitationCodeId: version.entityId,
          resolvedTableId: resolvedTableId ?? null,
          seatNumber: resolvedSeatNumber,
          plusOneSeatNumbers: resolvedPlusOneSeatNumbers,
          snapshotData,
          allowRecreateFromSnapshot: true,
        });
      }
    } else if (version.entityType === 'SeatingTable') {
      if (typeof snapshotData.name !== 'string' || !snapshotData.name.trim()) {
        throw new ApiError(400, 'Invalid SeatingTable snapshot data');
      }

      const data = {
        name: snapshotData.name,
        shape: snapshotData.shape ?? 'round',
        capacity:
          typeof snapshotData.capacity === 'number' ? snapshotData.capacity : 8,
        x: typeof snapshotData.x === 'number' ? snapshotData.x : 100,
        y: typeof snapshotData.y === 'number' ? snapshotData.y : 100,
        width:
          typeof snapshotData.width === 'number' ? snapshotData.width : 120,
        height:
          typeof snapshotData.height === 'number' ? snapshotData.height : 120,
        rotation:
          typeof snapshotData.rotation === 'number' ? snapshotData.rotation : 0,
        ...(snapshotData.isSample !== undefined
          ? { isSample: Boolean(snapshotData.isSample) }
          : {}),
      };

      await prisma.seatingTable.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
    } else if (version.entityType === 'SubEvent') {
      if (
        typeof snapshotData.title !== 'string' ||
        !snapshotData.title.trim()
      ) {
        throw new ApiError(400, 'Invalid SubEvent snapshot data');
      }

      const data = {
        title: snapshotData.title,
        description: snapshotData.description ?? '',
        startTime: parseOptionalDate(snapshotData.startTime),
        endTime: parseOptionalDate(snapshotData.endTime),
        locationName: snapshotData.locationName ?? '',
        location: snapshotData.location ?? '',
        category: snapshotData.category ?? '',
        attireRules:
          typeof snapshotData.attireRules === 'string'
            ? snapshotData.attireRules
            : '',
        isPrivate: Boolean(snapshotData.isPrivate),
        ...(Array.isArray(snapshotData.mealOptions)
          ? { mealOptions: snapshotData.mealOptions as Prisma.InputJsonValue }
          : {}),
        ...(Array.isArray(snapshotData.customQuestions)
          ? {
            customQuestions:
              snapshotData.customQuestions as Prisma.InputJsonValue,
          }
          : {}),
      };

      await prisma.subEvent.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
    } else if (version.entityType === 'SubEventAccess') {
      if (
        typeof snapshotData.subEventId !== 'string' ||
        typeof snapshotData.invitationCodeId !== 'string'
      ) {
        throw new ApiError(400, 'Invalid SubEventAccess snapshot data');
      }

      const data = {
        subEventId: snapshotData.subEventId,
        invitationCodeId: snapshotData.invitationCodeId,
      };

      await prisma.subEventAccess.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
    } else if (version.entityType === 'SubEventRsvp') {
      if (
        typeof snapshotData.subEventId !== 'string' ||
        typeof snapshotData.invitationCodeId !== 'string'
      ) {
        throw new ApiError(400, 'Invalid SubEventRsvp snapshot data');
      }

      const data = {
        subEventId: snapshotData.subEventId,
        invitationCodeId: snapshotData.invitationCodeId,
        status: snapshotData.status ?? 'PENDING',
        plusOneCount:
          typeof snapshotData.plusOneCount === 'number'
            ? snapshotData.plusOneCount
            : 0,
        dietaryNotes: snapshotData.dietaryNotes ?? null,
        ...(Array.isArray(snapshotData.mealSelections)
          ? {
            mealSelections:
              snapshotData.mealSelections as Prisma.InputJsonValue,
          }
          : {}),
        ...(snapshotData.customAnswers &&
        typeof snapshotData.customAnswers === 'object' &&
        !Array.isArray(snapshotData.customAnswers)
          ? {
            customAnswers:
              snapshotData.customAnswers as Prisma.InputJsonValue,
          }
          : {}),
        ...(Array.isArray(snapshotData.plusOneNames)
          ? { plusOneNames: snapshotData.plusOneNames as Prisma.InputJsonValue }
          : {}),
      };

      await prisma.subEventRsvp.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
    } else if (version.entityType === 'BroadcastMessage') {
      if (typeof snapshotData.body !== 'string') {
        throw new ApiError(400, 'Invalid BroadcastMessage snapshot data');
      }

      const data: Prisma.BroadcastMessageUncheckedCreateInput = {
        id: version.entityId,
        channel: snapshotData.channel ?? 'EMAIL',
        subject: snapshotData.subject ?? null,
        body: snapshotData.body,
        targetFilters:
          snapshotData.targetFilters === null ||
          snapshotData.targetFilters === undefined
            ? Prisma.DbNull
            : (snapshotData.targetFilters as Prisma.InputJsonValue),
        status: snapshotData.status ?? 'PENDING',
        totalRecipients:
          typeof snapshotData.totalRecipients === 'number'
            ? snapshotData.totalRecipients
            : 0,
        sentCount:
          typeof snapshotData.sentCount === 'number'
            ? snapshotData.sentCount
            : 0,
        failedCount:
          typeof snapshotData.failedCount === 'number'
            ? snapshotData.failedCount
            : 0,
        scheduledFor: parseOptionalDate(snapshotData.scheduledFor),
        sentAt: parseOptionalDate(snapshotData.sentAt),
      };

      const { id: _ignoredId, ...updateData } = data;
      await prisma.broadcastMessage.upsert({
        where: { id: version.entityId },
        update: updateData,
        create: data,
      });
    } else if (version.entityType === 'BroadcastRecipient') {
      if (
        typeof snapshotData.broadcastId !== 'string' ||
        typeof snapshotData.destination !== 'string'
      ) {
        throw new ApiError(400, 'Invalid BroadcastRecipient snapshot data');
      }

      const resolvedInvitationCodeId = await resolveForeignKeyId<
        string | null | undefined
      >(snapshotData.invitationCodeId, prisma.invitationCode);

      const data = {
        broadcastId: snapshotData.broadcastId,
        invitationCodeId: resolvedInvitationCodeId ?? null,
        guestName: snapshotData.guestName ?? '',
        destination: snapshotData.destination,
        status: snapshotData.status ?? 'PENDING',
        error: snapshotData.error ?? null,
        sentAt: parseOptionalDate(snapshotData.sentAt),
      };

      await prisma.broadcastRecipient.upsert({
        where: { id: version.entityId },
        update: data,
        create: { id: version.entityId, ...data },
      });
    } else {
      throw new ApiError(400, 'Unsupported entity type');
    }

    const rollbackSnapshotPayload =
      version.entityType === 'AppConfig'
        ? stripAppConfigSecrets(rawSnapshotData)
        : rawSnapshotData;

    const rollbackEntityType =
      version.entityType === 'ContentNode:Photo'
        ? 'ContentNode'
        : version.entityType;

    await createAuditSnapshot(
      rollbackEntityType,
      version.entityId,
      rollbackSnapshotPayload,
      'Admin (Rollback)',
    );

    return apiJson({ success: true, restoredTo: id });
  },
);
