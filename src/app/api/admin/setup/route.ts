import { NextRequest } from 'next/server';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  getAppConfig,
  invalidateAppConfigCache,
  toPublicAppConfig,
  sanitizeAppConfigForBackup,
  isSiteInitialized,
  isSetupCompleted,
  isMultisiteEnabled,
} from '@/lib/config';
import { prisma } from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { parseJsonRequestBody } from '@/utils/contentType';
import {
  AppConfigSchema,
  UpdateAppConfigSchema,
  toAppConfigDbPayload,
} from '@/features/content';
import { stripPresetDefaultTokens } from '@/lib/theme/presets';
import {
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  stripAll3DThemeTokens,
} from '@/lib/scene3d';
import { is3DTokenKey } from '@/lib/theme/scene3d';
import { resolveModuleConfig } from '@/lib/modules';
import { AdminSetupSchema, formatZodError } from '@/utils/validation';
import { normalizeVenueWeddingDate } from '@/utils/venueDateTime';
import {
  getVerifiedAdminSession,
  setAdminAuthCookie,
  signAdminToken,
} from '@/core/auth/auth.server';
import { normalizeTenantSubdomain } from '@/utils/hostValidation';
import { getSigningTenantSessionVersion } from '@/core/auth/sessionVersion.node';
import { resolveTenantClaimsForSigning } from '@/core/auth/tenantClaims.node';
import { MAX_PASSWORD_LENGTH, hashPassword, verifyPassword } from '@/utils/password';
import { timingSafeEqualJS } from '@/utils/crypto';
import { env } from '@/env';

import { generateSampleData } from '@/lib/sampleData/generator';
import {
  cleanOptionalSetupText,
  hasCustomHeroSubtitle,
  hasCustomHeroTitle,
  hasCustomSeoDescription,
  hasCustomSeoTitle,
  hasCustomStoryText,
  resolveSetupCopyField,
  synthesizeSetupStarterCopy,
} from '@/lib/setupCopy';
import { geocodeBestMatch } from '@/lib/geocoding';
import { hasValidCoordinates } from '@/utils/maps';

function normalizeVenueField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function hasSetupVenueAddressChanged(
  existing: {
    venueName?: string | null;
    venueAddress?: string | null;
    venueCity?: string | null;
    venueState?: string | null;
    venueZip?: string | null;
  },
  incoming: {
    venueName?: string | null;
    venueAddress?: string | null;
    venueCity?: string | null;
    venueState?: string | null;
    venueZip?: string | null;
  },
): boolean {
  return (
    normalizeVenueField(existing.venueName) !== normalizeVenueField(incoming.venueName) ||
    normalizeVenueField(existing.venueAddress) !== normalizeVenueField(incoming.venueAddress) ||
    normalizeVenueField(existing.venueCity) !== normalizeVenueField(incoming.venueCity) ||
    normalizeVenueField(existing.venueState) !== normalizeVenueField(incoming.venueState) ||
    normalizeVenueField(existing.venueZip) !== normalizeVenueField(incoming.venueZip)
  );
}

type SetupRequestPayload = z.infer<typeof AdminSetupSchema>;

const RESERVED_PARTNER_PLACEHOLDERS = new Set(['partner 1', 'partner 2']);

function normalizeOptionalName(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isReservedPartnerPair(
  partner1Name: string,
  partner2Name: string,
): boolean {
  const p1Lower = partner1Name.trim().toLowerCase();
  const p2Lower = partner2Name.trim().toLowerCase();
  return (
    RESERVED_PARTNER_PLACEHOLDERS.has(p1Lower) ||
    RESERVED_PARTNER_PLACEHOLDERS.has(p2Lower) ||
    (p1Lower === 'abbigayle' && p2Lower === 'frederick')
  );
}

function isReservedBaseUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (trimmed.toLowerCase().includes('wedding.example')) return true;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    return (
      host === 'wedding.example' ||
      host.endsWith('.wedding.example') ||
      host === 'example.com' ||
      host.endsWith('.example.com')
    );
  } catch {
    return true;
  }
}

function isPrismaUniqueConstraintError(err: unknown): boolean {
  return (
    (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') ||
    (typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: unknown }).code === 'P2002')
  );
}

function buildBootstrapAppConfigWhere(
  targetId: string,
  freshRow: { setupCompleted?: boolean | null } | null,
): Prisma.AppConfigWhereInput {
  if (freshRow && freshRow.setupCompleted !== false) {
    return {
      id: targetId,
      adminPasswordHash: null,
      OR: [
        { setupCompleted: false },
        { baseUrl: '' },
        { baseUrl: { contains: 'wedding.example' } },
      ],
    };
  }
  return {
    id: targetId,
    adminPasswordHash: null,
    setupCompleted: false,
  };
}

export const GET = withApiMiddleware(async () => {
  const config = await getAppConfig();
  const initialized = isSiteInitialized(config);
  const setupCompleted = isSetupCompleted(config);
  const bootstrapMode =
    !env.ADMIN_PASSWORD &&
    Boolean(env.ADMIN_SETUP_TOKEN) &&
    !config.adminPasswordHash &&
    !setupCompleted;
  return apiJson({
    success: true,
    initialized,
    setupCompleted,
    requiresSetup: !initialized || !setupCompleted,
    bootstrapMode,
  });
});

export const POST = withApiMiddleware(async (req: NextRequest) => {
  const config = await getAppConfig();
  const targetId = config.id || 'global';
  let initialized = isSiteInitialized(config);
  let setupCompleted = isSetupCompleted(config);
  const adminSession = await getVerifiedAdminSession(req);
  const isAdmin = adminSession !== null;

  const rawBody: unknown = await parseJsonRequestBody(req, { allowEmpty: true });
  const bodyRecord =
    rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
      ? (rawBody as Record<string, unknown>)
      : undefined;
  const rawSetupToken = bodyRecord?.setupToken;
  const hasSetupTokenInput = rawSetupToken !== undefined && rawSetupToken !== null && rawSetupToken !== '';

  let freshConfigRow: Awaited<ReturnType<typeof prisma.appConfig.findUnique>> = null;
  let effectiveAdminPasswordHash: string | null | undefined = config.adminPasswordHash;

  if (hasSetupTokenInput) {
    // Bypass the 15s per-instance TTL cache so replay protection always sees committed DB state.
    freshConfigRow = await prisma.appConfig.findUnique({
      where: { id: targetId },
    });
    if (freshConfigRow) {
      const freshConfigForCheck = freshConfigRow as unknown as Parameters<typeof isSiteInitialized>[0];
      initialized = isSiteInitialized(freshConfigForCheck);
      setupCompleted = isSetupCompleted(freshConfigForCheck);
      effectiveAdminPasswordHash = freshConfigRow.adminPasswordHash;
    } else {
      initialized = false;
      setupCompleted = false;
      effectiveAdminPasswordHash = null;
    }
  }

  const multisite = isMultisiteEnabled();
  const existingSubdomain = freshConfigRow?.subdomain ?? config.subdomain;
  const currentSubdomain = normalizeTenantSubdomain(
    existingSubdomain ?? adminSession?.subdomain ?? null,
  );
  const isGlobalCaller = adminSession
    ? adminSession.isGlobalAdmin
    : targetId === 'global' && currentSubdomain === null;

  // Replay protection: once adminPasswordHash is persisted and setupCompleted is true (or adminPasswordHash is already set),
  // strictly reject ADMIN_SETUP_TOKEN on /api/admin/setup even if the caller has a cookie or omits it.
  if (hasSetupTokenInput && (Boolean(effectiveAdminPasswordHash) || (initialized && setupCompleted))) {
    throw new ApiError(403, 'Setup token is no longer accepted after initial setup.');
  }

  // Replay protection: if already initialized and not authenticated as admin, reject
  if (initialized && !isAdmin) {
    throw new ApiError(403, 'Site is already initialized.');
  }

  let bootstrappedPasswordHash: string | undefined;

  // First-run setup authorization check
  if (!initialized && !isAdmin) {
    if (hasSetupTokenInput) {
      if (typeof rawSetupToken !== 'string') {
        throw new ApiError(401, 'Invalid setup token.');
      }
      if (rawSetupToken.length > MAX_PASSWORD_LENGTH) {
        throw new ApiError(
          400,
          `Validation Error: Setup token must be at most ${MAX_PASSWORD_LENGTH} characters`,
        );
      }
      const configuredSetupToken = env.ADMIN_SETUP_TOKEN;
      if (!configuredSetupToken) {
        throw new ApiError(403, 'Setup token bootstrap is not enabled.');
      }
      const encoder = new TextEncoder();
      const tokenMatches = timingSafeEqualJS(
        encoder.encode(rawSetupToken.trim()),
        encoder.encode(configuredSetupToken),
      );
      if (!tokenMatches) {
        throw new ApiError(401, 'Invalid setup token.');
      }
      const rawNewPassword = bodyRecord?.newPassword;
      if (!rawNewPassword || typeof rawNewPassword !== 'string') {
        throw new ApiError(400, 'Validation Error: New admin password is required.');
      }
      if (rawNewPassword.length < 8) {
        throw new ApiError(400, 'Validation Error: New admin password must be at least 8 characters.');
      }
      if (rawNewPassword.length > MAX_PASSWORD_LENGTH) {
        throw new ApiError(
          400,
          `Validation Error: Password must be at most ${MAX_PASSWORD_LENGTH} characters`,
        );
      }
      bootstrappedPasswordHash = await hashPassword(rawNewPassword);
    } else {
      const rawPassword = bodyRecord?.password;
      if (!rawPassword || typeof rawPassword !== 'string') {
        throw new ApiError(
          401,
          !rawPassword
            ? 'Admin password is required for setup.'
            : 'Invalid admin password.',
        );
      }
      if (rawPassword.length > MAX_PASSWORD_LENGTH) {
        throw new ApiError(
          400,
          `Validation Error: Password must be at most ${MAX_PASSWORD_LENGTH} characters`,
        );
      }
      const effectiveAdminHash = env.ADMIN_PASSWORD || config.adminPasswordHash || undefined;
      if (!effectiveAdminHash) {
        throw new ApiError(500, 'Admin password not configured in environment.');
      }
      const isMatch = await verifyPassword(rawPassword, effectiveAdminHash);
      if (!isMatch) {
        throw new ApiError(401, 'Invalid admin password.');
      }
    }
  }

  const setupBodyResult = AdminSetupSchema.safeParse(rawBody);
  if (!setupBodyResult.success) {
    throw new ApiError(
      400,
      `Validation Error: ${formatZodError(setupBodyResult.error)}`,
    );
  }

  const body: SetupRequestPayload = {
    ...(rawBody as Record<string, unknown>),
    ...setupBodyResult.data,
  };

  // Determine if this request is submitting site setup configuration
  const hasConfigPayload =
    body.partner1Name !== undefined ||
    body.partner2Name !== undefined ||
    body.brideName !== undefined ||
    body.groomName !== undefined ||
    body.baseUrl !== undefined ||
    body.contactEmail !== undefined;

  if (!hasConfigPayload) {
    const hasPartialSetupFlags =
      typeof body.setupCompleted === 'boolean' ||
      body.modules !== undefined ||
      typeof body.showCountdown === 'boolean' ||
      typeof body.showAddToCalendar === 'boolean';

    if (initialized && isAdmin && hasPartialSetupFlags) {
      const targetId = config.id || 'global';
      const hasModuleUpdates =
        body.modules !== undefined ||
        typeof body.showCountdown === 'boolean' ||
        typeof body.showAddToCalendar === 'boolean';
      const resolvedPartialModules = hasModuleUpdates
        ? resolveModuleConfig({
          ...(config.modules ?? {}),
          ...(typeof body.showCountdown === 'boolean'
            ? { countdown: body.showCountdown }
            : {}),
          ...(typeof body.showAddToCalendar === 'boolean'
            ? { addToCalendar: body.showAddToCalendar }
            : {}),
          ...(body.modules ?? {}),
        })
        : undefined;
      const resolvedShowCountdown =
        resolvedPartialModules !== undefined
          ? body.modules && typeof body.modules.countdown === 'boolean'
            ? resolvedPartialModules.countdown
            : typeof body.showCountdown === 'boolean'
              ? body.showCountdown
              : resolvedPartialModules.countdown
          : undefined;
      const resolvedShowAddToCalendar =
        resolvedPartialModules !== undefined
          ? body.modules && typeof body.modules.addToCalendar === 'boolean'
            ? resolvedPartialModules.addToCalendar
            : typeof body.showAddToCalendar === 'boolean'
              ? body.showAddToCalendar
              : resolvedPartialModules.addToCalendar
          : undefined;

      const partialUpdate: Prisma.AppConfigUpdateInput = {
        ...(typeof body.setupCompleted === 'boolean'
          ? { setupCompleted: body.setupCompleted }
          : {}),
        ...(resolvedPartialModules !== undefined
          ? {
            modules: resolvedPartialModules as unknown as Prisma.InputJsonValue,
            showCountdown: resolvedShowCountdown,
            showAddToCalendar: resolvedShowAddToCalendar,
          }
          : {}),
      };
      const partialCreate: Prisma.AppConfigCreateInput = {
        id: targetId,
        ...(typeof body.setupCompleted === 'boolean'
          ? { setupCompleted: body.setupCompleted }
          : {}),
        ...(resolvedPartialModules !== undefined
          ? {
            modules: resolvedPartialModules as unknown as Prisma.InputJsonValue,
            showCountdown: resolvedShowCountdown,
            showAddToCalendar: resolvedShowAddToCalendar,
          }
          : {}),
      };

      await prisma.appConfig.upsert({
        where: { id: targetId },
        update: partialUpdate,
        create: partialCreate,
      });

      invalidateAppConfigCache({
        id: targetId,
        subdomain: config.subdomain,
      });

      try {
        revalidatePath('/', 'layout');
        revalidatePath('/admin/setup');
        revalidatePath('/admin/dashboard');
      } catch {
        // Ignore in non-Next runtime/test environments
      }

      const nextCompleted =
        typeof body.setupCompleted === 'boolean'
          ? body.setupCompleted
          : isSetupCompleted(config);
      const tenantClaims = await resolveTenantClaimsForSigning(req, config);
      const sv = await getSigningTenantSessionVersion('admin', config);
      const iat = Date.now();
      const exp = iat + 60 * 60 * 8 * 1000;
      const token = await signAdminToken({ isAdmin: true, sv, ...tenantClaims, iat, exp });
      const response = apiJson({
        success: true,
        initialized: true,
        setupCompleted: nextCompleted,
        requiresSetup: !nextCompleted,
        ...(resolvedPartialModules
          ? {
            modules: resolvedPartialModules,
            showCountdown: resolvedShowCountdown,
            showAddToCalendar: resolvedShowAddToCalendar,
          }
          : {}),
      });
      setAdminAuthCookie(response, token, undefined, req);
      return response;
    }

    // Auth-only check for step 1 (atomically persists bootstrapped adminPasswordHash if created via ADMIN_SETUP_TOKEN)
    let nextAdminSessionVersion: number | undefined;
    if (bootstrappedPasswordHash) {
      if (freshConfigRow) {
        const updated = await prisma.appConfig.updateMany({
          where: buildBootstrapAppConfigWhere(targetId, freshConfigRow),
          data: {
            adminPasswordHash: bootstrappedPasswordHash,
            adminSessionVersion: { increment: 1 },
            setupCompleted: false,
          },
        });
        if (updated.count === 0) {
          throw new ApiError(403, 'Setup token is no longer accepted after initial setup.');
        }
        const prevVersion =
          typeof freshConfigRow.adminSessionVersion === 'number' &&
          Number.isInteger(freshConfigRow.adminSessionVersion) &&
          freshConfigRow.adminSessionVersion >= 1
            ? freshConfigRow.adminSessionVersion
            : 1;
        nextAdminSessionVersion = prevVersion + 1;
      } else {
        try {
          await prisma.appConfig.create({
            data: {
              id: targetId,
              adminPasswordHash: bootstrappedPasswordHash,
              adminSessionVersion: 2,
              setupCompleted: false,
            },
          });
          nextAdminSessionVersion = 2;
        } catch (err) {
          if (isPrismaUniqueConstraintError(err)) {
            throw new ApiError(403, 'Setup token is no longer accepted after initial setup.');
          }
          throw err;
        }
      }
      invalidateAppConfigCache({
        id: targetId,
        subdomain: config.subdomain,
      });
    }
    const tenantClaims = await resolveTenantClaimsForSigning(req, config);
    const sv =
      nextAdminSessionVersion ?? (await getSigningTenantSessionVersion('admin', config));
    const iat = Date.now();
    const exp = iat + 60 * 60 * 8 * 1000;
    const token = await signAdminToken({ isAdmin: true, sv, ...tenantClaims, iat, exp });
    const completed = isSetupCompleted(config);
    const response = apiJson({
      success: true,
      initialized,
      setupCompleted: completed,
      requiresSetup: !initialized || !completed,
      bootstrapMode: false,
    });
    setAdminAuthCookie(response, token, undefined, req);
    return response;
  }

  if (initialized && setupCompleted) {
    throw new ApiError(
      403,
      'Initial setup is already completed. Please update configuration in Site Settings.',
    );
  }

  const requestedSetupCompleted =
    typeof body.setupCompleted === 'boolean' ? body.setupCompleted : true;
  const resolvedPartner1 =
    (normalizeOptionalName(body.partner1Name) as string | undefined) ||
    (normalizeOptionalName(body.brideName) as string | undefined) ||
    '';
  const resolvedPartner2 =
    (normalizeOptionalName(body.partner2Name) as string | undefined) ||
    (normalizeOptionalName(body.groomName) as string | undefined) ||
    '';
  const resolvedTimezone = body.timezone ?? 'America/Chicago';
  const rawWeddingDate = body.weddingDate ?? new Date().toISOString();
  const normalizedSetupWeddingDate = normalizeVenueWeddingDate(
    rawWeddingDate,
    resolvedTimezone,
    body.ceremonyTime,
  );
  const resolvedWeddingDate = normalizedSetupWeddingDate
    ? normalizedSetupWeddingDate.toISOString()
    : rawWeddingDate;
  const cleanedVenueName = cleanOptionalSetupText(body.venueName);
  const cleanedVenueAddress = cleanOptionalSetupText(body.venueAddress);
  const cleanedVenueCity = cleanOptionalSetupText(body.venueCity);
  const cleanedVenueState = cleanOptionalSetupText(body.venueState);
  const cleanedVenueZip = cleanOptionalSetupText(body.venueZip);

  const starterCopy = synthesizeSetupStarterCopy({
    partner1Name: resolvedPartner1,
    partner2Name: resolvedPartner2,
    weddingDate: resolvedWeddingDate,
    timezone: resolvedTimezone,
    venueName: cleanedVenueName,
    venueCity: cleanedVenueCity,
    venueState: cleanedVenueState,
  });

  if (
    multisite &&
    !isGlobalCaller &&
    bodyRecord &&
    'subdomain' in bodyRecord &&
    bodyRecord.subdomain !== undefined
  ) {
    const requestedSubdomain = normalizeTenantSubdomain(
      typeof bodyRecord.subdomain === 'string' ? bodyRecord.subdomain : null,
    );
    if (requestedSubdomain !== currentSubdomain) {
      throw new ApiError(
        403,
        'Forbidden: Tenant admins cannot change site subdomain',
      );
    }
  }

  // Validate setup configuration payload
  const normalizedSetupConfig = {
    partner1Name: normalizeOptionalName(body.partner1Name),
    partner2Name: normalizeOptionalName(body.partner2Name),
    brideName: normalizeOptionalName(body.brideName),
    groomName: normalizeOptionalName(body.groomName),
    weddingDate: resolvedWeddingDate,
    baseUrl:
      typeof body.baseUrl === 'string'
        ? body.baseUrl.trim()
        : (body.baseUrl ?? ''),
    ...(body.contactEmail !== undefined
      ? {
        contactEmail:
          typeof body.contactEmail === 'string'
            ? body.contactEmail.trim()
            : body.contactEmail,
      }
      : {}),
    venueName: cleanedVenueName,
    venueAddress: cleanedVenueAddress,
    venueCity: cleanedVenueCity,
    venueState: cleanedVenueState,
    venueZip: cleanedVenueZip,
    latitude: body.latitude ?? 0,
    longitude: body.longitude ?? 0,
    storyText: resolveSetupCopyField(body.storyText, starterCopy.storyText, 'storyText'),
    venueDescription: cleanOptionalSetupText(body.venueDescription),
    travelAdvice: cleanOptionalSetupText(body.travelAdvice),
    heroTitle: resolveSetupCopyField(body.heroTitle, starterCopy.heroTitle, 'heroTitle'),
    heroSubtitle: resolveSetupCopyField(body.heroSubtitle, starterCopy.heroSubtitle, 'heroSubtitle'),
    seoTitle: resolveSetupCopyField(body.seoTitle, starterCopy.seoTitle, 'seo'),
    seoDescription: resolveSetupCopyField(body.seoDescription, starterCopy.seoDescription, 'seo'),
    faviconUrl: body.faviconUrl ?? '/assets/favicon.png',
    ogImageUrl: body.ogImageUrl ?? '/images/sunset-embrace.jpg',
    brandMonogram: body.brandMonogram,
    brandLogoUrl: body.brandLogoUrl,
    brandLogoAlt: body.brandLogoAlt,
    heroImageUrl: body.heroImageUrl,
    heroImageAlt: body.heroImageAlt,
    brandWatermarkUrl: body.brandWatermarkUrl,
    brandWatermarkAlt: body.brandWatermarkAlt,
    badgeGraphicUrl: body.badgeGraphicUrl,
    badgeGraphicAlt: body.badgeGraphicAlt,
    seoKeywords: body.seoKeywords ?? '',
    colorPrimary: body.colorPrimary ?? '#B91C1C',
    colorSecondary: body.colorSecondary ?? '#B45309',
    themePreset: body.themePreset ?? 'classic',
    themeTokens: stripPresetDefaultTokens(
      body.themeTokens ?? {},
      body.themePreset ?? 'classic',
      config.themePreset,
    ),
    ...(body.scene3dConfig !== undefined
      ? { scene3dConfig: body.scene3dConfig }
      : {}),
    layoutContainerMaxWidth: body.layoutContainerMaxWidth,
    layoutGridGap: body.layoutGridGap,
    layoutCardPadding: body.layoutCardPadding,
    layoutBorderRadius: body.layoutBorderRadius,
    timezone: body.timezone ?? 'America/Chicago',
    showCountdown: body.showCountdown ?? config.showCountdown ?? true,
    showAddToCalendar:
      body.showAddToCalendar ?? config.showAddToCalendar ?? true,
    setupCompleted: requestedSetupCompleted,
    modules: body.modules ?? config.modules,
    subdomain:
      multisite && !isGlobalCaller
        ? currentSubdomain
        : body.subdomain || null,
  };
  const parseResult = UpdateAppConfigSchema.safeParse(normalizedSetupConfig);

  if (!parseResult.success) {
    throw new ApiError(
      400,
      `Validation Error: ${formatZodError(parseResult.error)}`,
    );
  }

  const validData = parseResult.data;

  if (!validData.partner1Name.trim() || !validData.partner2Name.trim()) {
    throw new ApiError(
      400,
      'Validation Error: Partner names are required to complete setup.',
    );
  }
  if (isReservedPartnerPair(validData.partner1Name, validData.partner2Name)) {
    throw new ApiError(
      400,
      'Validation Error: Partner names cannot use reserved placeholder values.',
    );
  }
  if (!validData.baseUrl.trim()) {
    throw new ApiError(
      400,
      'Validation Error: Site base URL is required to complete setup.',
    );
  }
  if (isReservedBaseUrl(validData.baseUrl)) {
    throw new ApiError(
      400,
      'Validation Error: Site base URL cannot use a reserved placeholder domain.',
    );
  }
  if (
    validData.contactEmail &&
    validData.contactEmail.trim().toLowerCase() === 'hosts@wedding.example'
  ) {
    throw new ApiError(
      400,
      'Validation Error: Contact email cannot use a reserved placeholder address.',
    );
  }

  let resolvedSetupData = validData;
  const incomingHasValidCoords = hasValidCoordinates(validData.latitude, validData.longitude);
  const addressChangedOnResume = initialized && hasSetupVenueAddressChanged(config, validData);
  const coordsExplicitlyChangedOnResume =
    initialized &&
    incomingHasValidCoords &&
    (validData.latitude !== config.latitude || validData.longitude !== config.longitude);
  const shouldGeocodeSetup =
    !incomingHasValidCoords || (addressChangedOnResume && !coordsExplicitlyChangedOnResume);

  if (shouldGeocodeSetup) {
    const match = await geocodeBestMatch([
      validData.venueName,
      validData.venueAddress,
      validData.venueCity,
      validData.venueState,
      validData.venueZip,
    ]);
    if (match) {
      resolvedSetupData = {
        ...validData,
        latitude: match.latitude,
        longitude: match.longitude,
      };
    } else {
      resolvedSetupData = {
        ...validData,
        latitude: 0,
        longitude: 0,
      };
    }
  }

  const existingScene3d = normalizeScene3dConfig(config.scene3dConfig);
  const incoming3dFromTokens = extractScene3dConfigFromTokens(
    resolvedSetupData.themeTokens,
  );
  const hasIncoming3DTokens = Object.keys(resolvedSetupData.themeTokens).some(
    is3DTokenKey,
  );
  const existingHasLegacy3DTokens = Object.keys(config.themeTokens ?? {}).some(
    is3DTokenKey,
  );
  const nextThemeTokens =
    body.themeTokens !== undefined
      ? stripAll3DThemeTokens(resolvedSetupData.themeTokens)
      : existingHasLegacy3DTokens
        ? stripAll3DThemeTokens(config.themeTokens ?? {})
        : stripAll3DThemeTokens(resolvedSetupData.themeTokens);
  const nextScene3dConfig =
    resolvedSetupData.scene3dConfig !== undefined
      ? mergeScene3dConfigs(resolvedSetupData.scene3dConfig, incoming3dFromTokens)
      : hasIncoming3DTokens
        ? mergeScene3dConfigs(incoming3dFromTokens, existingScene3d)
        : existingScene3d;
  const fullDbPayload = toAppConfigDbPayload({
    ...resolvedSetupData,
    themeTokens: nextThemeTokens,
    scene3dConfig: nextScene3dConfig,
  });

  const updatePayload: Prisma.AppConfigUpdateInput = initialized
    ? {
      partner1Name: fullDbPayload.partner1Name,
      partner2Name: fullDbPayload.partner2Name,
      brideName: fullDbPayload.brideName,
      groomName: fullDbPayload.groomName,
      weddingDate: fullDbPayload.weddingDate,
      baseUrl: fullDbPayload.baseUrl,
      ...(body.contactEmail !== undefined
        ? { contactEmail: fullDbPayload.contactEmail }
        : {}),
      venueName: fullDbPayload.venueName,
      venueAddress: fullDbPayload.venueAddress,
      venueCity: fullDbPayload.venueCity,
      venueState: fullDbPayload.venueState,
      venueZip: fullDbPayload.venueZip,
      latitude: fullDbPayload.latitude,
      longitude: fullDbPayload.longitude,
      timezone: fullDbPayload.timezone,
      ...(!hasCustomHeroTitle(config) ? { heroTitle: starterCopy.heroTitle } : {}),
      ...(!hasCustomHeroSubtitle(config) ? { heroSubtitle: starterCopy.heroSubtitle } : {}),
      ...(!hasCustomStoryText(config) ? { storyText: starterCopy.storyText } : {}),
      ...(!hasCustomSeoTitle(config) ? { seoTitle: starterCopy.seoTitle } : {}),
      ...(!hasCustomSeoDescription(config) ? { seoDescription: starterCopy.seoDescription } : {}),
      ...(body.venueDescription !== undefined && !config.venueDescription?.trim()
        ? { venueDescription: fullDbPayload.venueDescription }
        : {}),
      ...(body.travelAdvice !== undefined && !config.travelAdvice?.trim()
        ? { travelAdvice: fullDbPayload.travelAdvice }
        : {}),
      ...(body.themePreset !== undefined ? { themePreset: fullDbPayload.themePreset } : {}),
      ...(body.colorPrimary !== undefined ? { colorPrimary: fullDbPayload.colorPrimary } : {}),
      ...(body.colorSecondary !== undefined
        ? { colorSecondary: fullDbPayload.colorSecondary }
        : {}),
      ...(body.themeTokens !== undefined || hasIncoming3DTokens || (body.scene3dConfig !== undefined && existingHasLegacy3DTokens)
        ? { themeTokens: fullDbPayload.themeTokens }
        : {}),
      ...(body.scene3dConfig !== undefined || hasIncoming3DTokens
        ? { scene3dConfig: fullDbPayload.scene3dConfig }
        : {}),
      ...(body.modules !== undefined ||
        typeof body.showCountdown === 'boolean' ||
        typeof body.showAddToCalendar === 'boolean'
        ? {
          modules: fullDbPayload.modules,
          showCountdown: fullDbPayload.showCountdown,
          showAddToCalendar: fullDbPayload.showAddToCalendar,
        }
        : {}),
      setupCompleted: requestedSetupCompleted,
    }
    : fullDbPayload;

  let updatedConfig: Awaited<ReturnType<typeof prisma.appConfig.upsert>>;
  if (bootstrappedPasswordHash) {
    if (freshConfigRow) {
      const updated = await prisma.appConfig.updateMany({
        where: buildBootstrapAppConfigWhere(targetId, freshConfigRow),
        data: {
          ...(updatePayload as Prisma.AppConfigUpdateManyMutationInput),
          adminPasswordHash: bootstrappedPasswordHash,
          adminSessionVersion: { increment: 1 },
        },
      });
      if (updated.count === 0) {
        throw new ApiError(403, 'Setup token is no longer accepted after initial setup.');
      }
      const reloaded = await prisma.appConfig.findUnique({
        where: { id: targetId },
      });
      if (!reloaded) {
        throw new ApiError(500, 'Failed to reload AppConfig after setup.');
      }
      updatedConfig = reloaded;
    } else {
      try {
        updatedConfig = await prisma.appConfig.create({
          data: {
            id: targetId,
            ...fullDbPayload,
            adminPasswordHash: bootstrappedPasswordHash,
            adminSessionVersion: 2,
          },
        });
      } catch (err) {
        if (isPrismaUniqueConstraintError(err)) {
          throw new ApiError(403, 'Setup token is no longer accepted after initial setup.');
        }
        throw err;
      }
    }
  } else {
    updatedConfig = await prisma.appConfig.upsert({
      where: { id: targetId },
      update: updatePayload,
      create: {
        id: targetId,
        ...fullDbPayload,
      },
    });
  }

  const parsedUpdatedConfig = AppConfigSchema.parse(updatedConfig);

  invalidateAppConfigCache({
    id: targetId,
    subdomain: parsedUpdatedConfig.subdomain,
    previousSubdomain: config.subdomain,
  });

  await prisma.snapshotVersion.create({
    data: {
      entityType: 'AppConfig',
      entityId: targetId,
      data: sanitizeAppConfigForBackup(
        parsedUpdatedConfig,
      ) as Prisma.InputJsonValue,
      author: 'Admin (Setup)',
    },
  });

  if (body.sampleArchetype !== undefined || body.sampleModules !== undefined) {
    try {
      await generateSampleData({
        archetype: body.sampleArchetype,
        modules: body.sampleModules,
      });
    } catch (sampleErr) {
      console.error('Failed to generate sample data during setup:', sampleErr);
    }
  }

  try {
    revalidatePath('/', 'layout');
    revalidatePath('/admin/setup');
    revalidatePath('/admin/dashboard');
  } catch {
    // Ignore in non-Next runtime/test environments
  }

  const tenantClaims = await resolveTenantClaimsForSigning(req, parsedUpdatedConfig);
  const sv = await getSigningTenantSessionVersion('admin', parsedUpdatedConfig);
  const iat = Date.now();
  const exp = iat + 60 * 60 * 8 * 1000;
  const token = await signAdminToken({ isAdmin: true, sv, ...tenantClaims, iat, exp });

  const response = apiJson({
    success: true,
    ...toPublicAppConfig(parsedUpdatedConfig),
    setupCompleted: parsedUpdatedConfig.setupCompleted !== false,
  });
  setAdminAuthCookie(response, token, undefined, req);
  return response;
});
