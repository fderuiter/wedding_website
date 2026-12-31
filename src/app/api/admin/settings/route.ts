import { NextRequest, NextResponse } from 'next/server';
import {
  getAppConfig,
  invalidateAppConfigCache,
  sanitizeAppConfigForBackup,
  toAdminAppConfig,
  isMultisiteEnabled,
} from '@/lib/config';
import { prisma } from '@/lib/prisma';
import { createAuditSnapshot } from '@/lib/audit';
import { revalidatePath } from 'next/cache';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { getAdminTenantContext, type AdminTenantContext } from '@/lib/requestContext';
import { normalizeTenantSubdomain } from '@/utils/hostValidation';
import { parseJsonRequestBody } from '@/utils/contentType';
import {
  AppConfigSchema,
  CreateAppConfigProfileSchema,
  UpdateAppConfigSchema,
  toAppConfigDbPayload,
} from '@/features/content';
import { resolveModuleConfig } from '@/lib/modules';
import {
  DEFAULT_SCENE3D_CONFIG,
  extractScene3dConfigFromTokens,
  mergeScene3dConfigs,
  normalizeScene3dConfig,
  stripAll3DThemeTokens,
} from '@/lib/scene3d';
import { stripPresetDefaultTokens } from '@/lib/theme/presets';
import { is3DTokenKey } from '@/lib/theme/scene3d';
import { formatZodError } from '@/utils/validation';
import { geocodeBestMatch } from '@/lib/geocoding';
import { hasValidCoordinates } from '@/utils/maps';
import { syncUnmodifiedStarterCopy } from '@/lib/setupCopy';

function normalizeAddressPart(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function hasVenueAddressChanged(
  existing: {
    venueAddress?: string | null;
    venueCity?: string | null;
    venueState?: string | null;
    venueZip?: string | null;
  },
  incoming: {
    venueAddress?: string | null;
    venueCity?: string | null;
    venueState?: string | null;
    venueZip?: string | null;
  },
): boolean {
  const hasExistingVenueFields =
    existing.venueAddress !== undefined ||
    existing.venueCity !== undefined ||
    existing.venueState !== undefined ||
    existing.venueZip !== undefined;
  if (!hasExistingVenueFields) {
    return false;
  }
  return (
    normalizeAddressPart(existing.venueAddress) !== normalizeAddressPart(incoming.venueAddress) ||
    normalizeAddressPart(existing.venueCity) !== normalizeAddressPart(incoming.venueCity) ||
    normalizeAddressPart(existing.venueState) !== normalizeAddressPart(incoming.venueState) ||
    normalizeAddressPart(existing.venueZip) !== normalizeAddressPart(incoming.venueZip)
  );
}

async function resolveVenueCoordinates<
  T extends {
    venueName?: string;
    venueAddress?: string;
    venueCity?: string;
    venueState?: string;
    venueZip?: string;
    latitude: number;
    longitude: number;
  }
>(
  data: T,
  existing?: {
    venueName?: string | null;
    venueAddress?: string | null;
    venueCity?: string | null;
    venueState?: string | null;
    venueZip?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  } | null,
): Promise<T> {
  const incomingHasValidCoords = hasValidCoordinates(data.latitude, data.longitude);
  const addressChanged = Boolean(existing && hasVenueAddressChanged(existing, data));
  const coordsExplicitlyChanged = Boolean(
    existing &&
      incomingHasValidCoords &&
      (data.latitude !== existing.latitude || data.longitude !== existing.longitude),
  );
  const shouldGeocode = !incomingHasValidCoords || (addressChanged && !coordsExplicitlyChanged);

  if (!shouldGeocode) {
    return data;
  }

  const match = await geocodeBestMatch([
    data.venueName,
    data.venueAddress,
    data.venueCity,
    data.venueState,
    data.venueZip,
  ]);
  if (match) {
    return {
      ...data,
      latitude: match.latitude,
      longitude: match.longitude,
    };
  }
  if (existing && hasValidCoordinates(existing.latitude, existing.longitude)) {
    return {
      ...data,
      latitude: existing.latitude as number,
      longitude: existing.longitude as number,
    };
  }
  return {
    ...data,
    latitude: 0,
    longitude: 0,
  };
}

function normalizeSmtpHost(host: string | null | undefined): string {
  if (typeof host !== 'string') return '';
  return host.trim().replace(/^\[|\]$/g, '').trim().toLowerCase();
}

function canPreserveExistingSmtpPass(params: {
  incomingHost: string | null | undefined;
  existingHost: string | null | undefined;
  smtpPort: number | null | undefined;
  smtpSecure: boolean | null | undefined;
}): boolean {
  if (normalizeSmtpHost(params.incomingHost) !== normalizeSmtpHost(params.existingHost)) {
    return false;
  }
  const resolvedPort = params.smtpPort ?? 587;
  const tlsOrStartTlsApplies =
    Boolean(params.smtpSecure) ||
    resolvedPort === 465 ||
    resolvedPort === 587 ||
    resolvedPort === 2525;
  return tlsOrStartTlsApplies;
}

function resolveSecretField(
  incoming: string | null | undefined,
  existingValue: string | null | undefined,
  allowExistingFallback = true,
): string {
  if (typeof incoming === 'string' && incoming.trim().length > 0) {
    return incoming;
  }
  if (!allowExistingFallback) {
    return '';
  }
  return existingValue ?? '';
}

function getCallerAdminContext(req: NextRequest): AdminTenantContext {
  const ctx = getAdminTenantContext(req);
  if (ctx) {
    return ctx;
  }
  if (!isMultisiteEnabled()) {
    return { siteId: 'global', subdomain: null, isGlobalAdmin: true };
  }
  throw new ApiError(403, 'Forbidden: Missing verified admin tenant context');
}

export const GET = withApiMiddleware(async (req: NextRequest) => {
  const url = new URL(req.url);
  const list = url.searchParams.get('list');
  const id = url.searchParams.get('id');
  const subdomain = url.searchParams.get('subdomain');
  const multisite = isMultisiteEnabled();
  const adminContext = getCallerAdminContext(req);

  if (list === 'true') {
    if (!multisite) {
      const globalConfig = await getAppConfig('global');
      return NextResponse.json([toAdminAppConfig(globalConfig)]);
    }
    if (!adminContext.isGlobalAdmin) {
      const ownConfig = await getAppConfig(adminContext.siteId);
      return NextResponse.json([
        toAdminAppConfig({
          ...ownConfig,
          themeTokens: stripPresetDefaultTokens(
            ownConfig.themeTokens,
            ownConfig.themePreset,
          ),
        }),
      ]);
    }
    const allConfigs = await prisma.appConfig.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json(
      allConfigs.map((c) => {
        const parsed = AppConfigSchema.parse(c);
        return toAdminAppConfig({
          ...parsed,
          themeTokens: stripPresetDefaultTokens(
            parsed.themeTokens,
            parsed.themePreset,
          ),
        });
      }),
    );
  }

  let target: string | undefined;
  if (!multisite) {
    target = 'global';
  } else if (!adminContext.isGlobalAdmin) {
    const normalizedId = id?.trim() || null;
    const normalizedSubdomain = subdomain?.trim()
      ? normalizeTenantSubdomain(subdomain)
      : null;
    if (normalizedId && normalizedId !== adminContext.siteId) {
      throw new ApiError(403, 'Forbidden: Cannot access another tenant profile');
    }
    if (subdomain?.trim() && normalizedSubdomain !== adminContext.subdomain) {
      throw new ApiError(403, 'Forbidden: Cannot access another tenant profile');
    }
    target = adminContext.siteId;
  } else {
    target = id || subdomain || undefined;
  }

  const config = await getAppConfig(target);
  return NextResponse.json(
    toAdminAppConfig({
      ...config,
      themeTokens: stripPresetDefaultTokens(
        config.themeTokens,
        config.themePreset,
      ),
    }),
  );
});

export const PUT = withApiMiddleware(async (req: NextRequest) => {
  const url = new URL(req.url);
  const multisite = isMultisiteEnabled();
  const adminContext = getCallerAdminContext(req);
  const rawRequestedId = url.searchParams.get('id');
  const requestedId = rawRequestedId || 'global';
  if (!multisite && requestedId !== 'global') {
    throw new ApiError(
      400,
      'Multi-site features are disabled. Set MULTISITE_ENABLED=true to enable profile management.',
    );
  }

  let targetId: string;
  if (!multisite) {
    targetId = 'global';
  } else if (!adminContext.isGlobalAdmin) {
    const normalizedRequestedId = rawRequestedId?.trim() || null;
    if (normalizedRequestedId && normalizedRequestedId !== adminContext.siteId) {
      throw new ApiError(403, 'Forbidden: Cannot update another tenant profile');
    }
    targetId = adminContext.siteId;
  } else {
    targetId = requestedId;
  }

  const data = await parseJsonRequestBody<Record<string, any>>(req);

  const parseResult = UpdateAppConfigSchema.safeParse(data);

  if (!parseResult.success) {
    throw new ApiError(
      400,
      `Validation Error: ${formatZodError(parseResult.error)}`,
    );
  }

  const existing = await prisma.appConfig.findUnique({
    where: { id: targetId },
  });
  if (!existing) {
    throw new ApiError(
      404,
      `Configuration profile with ID ${targetId} not found`,
    );
  }

  if (multisite && !adminContext.isGlobalAdmin) {
    if (data && 'subdomain' in data && data.subdomain !== undefined) {
      const requestedSubdomain = normalizeTenantSubdomain(
        typeof data.subdomain === 'string' ? data.subdomain : null,
      );
      const currentSubdomain = normalizeTenantSubdomain(
        existing.subdomain ?? adminContext.subdomain,
      );
      if (requestedSubdomain !== currentSubdomain) {
        throw new ApiError(
          403,
          'Forbidden: Tenant admins cannot change site subdomain',
        );
      }
    }
  }

  const geocodedData = await resolveVenueCoordinates(parseResult.data, existing);
  const syncedStarterCopy = syncUnmodifiedStarterCopy(existing, geocodedData);
  const validData = {
    ...geocodedData,
    ...(multisite && !adminContext.isGlobalAdmin
      ? { subdomain: existing.subdomain ?? adminContext.subdomain }
      : {}),
    heroTitle: syncedStarterCopy.heroTitle,
    heroSubtitle: syncedStarterCopy.heroSubtitle,
    storyText: syncedStarterCopy.storyText,
    seoTitle: syncedStarterCopy.seoTitle,
    seoDescription: syncedStarterCopy.seoDescription,
  };

  if (validData.subdomain && validData.subdomain !== existing.subdomain) {
    const duplicate = await prisma.appConfig.findUnique({
      where: { subdomain: validData.subdomain },
    });
    if (duplicate) {
      throw new ApiError(
        400,
        `Subdomain ${validData.subdomain} is already in use by another profile`,
      );
    }
  }

  const incomingModules =
    data &&
    typeof data.modules === 'object' &&
    data.modules !== null &&
    !Array.isArray(data.modules)
      ? (data.modules as Record<string, unknown>)
      : {};
  const existingRawModules =
    typeof (existing as Record<string, unknown>).modules === 'object' &&
    (existing as Record<string, unknown>).modules !== null &&
    !Array.isArray((existing as Record<string, unknown>).modules)
      ? ((existing as Record<string, unknown>).modules as Record<
        string,
        unknown
      >)
      : {};
  const mergedModules = resolveModuleConfig({
    countdown: existing.showCountdown,
    addToCalendar: existing.showAddToCalendar,
    ...existingRawModules,
    ...(data && typeof data.showCountdown === 'boolean'
      ? { countdown: data.showCountdown }
      : {}),
    ...(data && typeof data.showAddToCalendar === 'boolean'
      ? { addToCalendar: data.showAddToCalendar }
      : {}),
    ...incomingModules,
  });

  const cleanedThemeTokens = stripPresetDefaultTokens(
    validData.themeTokens,
    validData.themePreset,
    existing.themePreset,
  );

  const existingScene3d = normalizeScene3dConfig(existing.scene3dConfig);
  const incoming3dFromTokens = extractScene3dConfigFromTokens(cleanedThemeTokens);
  const hasIncoming3DTokens = Object.keys(cleanedThemeTokens).some(
    is3DTokenKey,
  );
  const nextThemeTokens = stripAll3DThemeTokens(cleanedThemeTokens);
  const nextScene3dConfig =
    validData.scene3dConfig !== undefined
      ? mergeScene3dConfigs(validData.scene3dConfig, incoming3dFromTokens)
      : hasIncoming3DTokens
        ? mergeScene3dConfigs(incoming3dFromTokens, existingScene3d)
        : existingScene3d;

  const dbPayload = {
    ...toAppConfigDbPayload({
      ...validData,
      themeTokens: nextThemeTokens,
      scene3dConfig: nextScene3dConfig,
    }),
    autoApproveGuestPhotos:
      typeof validData.autoApproveGuestPhotos === 'boolean'
        ? validData.autoApproveGuestPhotos
        : existing.autoApproveGuestPhotos,
    modules: mergedModules,
    showCountdown: mergedModules.countdown,
    showAddToCalendar: mergedModules.addToCalendar,
    smtpPass: resolveSecretField(
      validData.smtpPass,
      existing.smtpPass,
      canPreserveExistingSmtpPass({
        incomingHost: validData.smtpHost,
        existingHost: existing.smtpHost,
        smtpPort: validData.smtpPort,
        smtpSecure: validData.smtpSecure,
      }),
    ),
    resendApiKey: resolveSecretField(
      validData.resendApiKey,
      existing.resendApiKey,
    ),
    sendgridApiKey: resolveSecretField(
      validData.sendgridApiKey,
      existing.sendgridApiKey,
    ),
    twilioAuthToken: resolveSecretField(
      validData.twilioAuthToken,
      existing.twilioAuthToken,
    ),
  };

  const updatedConfig = await prisma.appConfig.update({
    where: { id: targetId },
    data: dbPayload,
  });

  const parsedUpdatedConfig = AppConfigSchema.parse(updatedConfig);
  invalidateAppConfigCache({
    id: targetId,
    subdomain: parsedUpdatedConfig.subdomain,
    previousSubdomain: existing.subdomain,
  });

  await createAuditSnapshot(
    'AppConfig',
    targetId,
    sanitizeAppConfigForBackup(parsedUpdatedConfig),
    'Admin',
  );

  revalidatePath('/', 'layout');

  return NextResponse.json(toAdminAppConfig(parsedUpdatedConfig));
});

export const POST = withApiMiddleware(async (req: NextRequest) => {
  if (!isMultisiteEnabled()) {
    throw new ApiError(
      400,
      'Multi-site features are disabled. Set MULTISITE_ENABLED=true to enable profile management.',
    );
  }

  const adminContext = getCallerAdminContext(req);
  if (!adminContext.isGlobalAdmin) {
    throw new ApiError(
      403,
      'Forbidden: Only global admins can create new tenant profiles',
    );
  }

  const data = await parseJsonRequestBody<Record<string, any>>(req);

  const parseResult = CreateAppConfigProfileSchema.safeParse(data);

  if (!parseResult.success) {
    throw new ApiError(
      400,
      `Validation Error: ${formatZodError(parseResult.error)}`,
    );
  }

  const validData = await resolveVenueCoordinates(parseResult.data);

  if (validData.subdomain) {
    const duplicate = await prisma.appConfig.findUnique({
      where: { subdomain: validData.subdomain },
    });
    if (duplicate) {
      throw new ApiError(
        400,
        `Subdomain ${validData.subdomain} is already in use by another profile`,
      );
    }
  }

  const newId =
    validData.id || `profile-${Math.random().toString(36).slice(2, 11)}`;

  const cleanedCreateTokens = stripPresetDefaultTokens(
    validData.themeTokens,
    validData.themePreset,
  );
  const nextCreateThemeTokens = stripAll3DThemeTokens(cleanedCreateTokens);
  const nextCreateScene3dConfig = mergeScene3dConfigs(
    validData.scene3dConfig ?? DEFAULT_SCENE3D_CONFIG,
    extractScene3dConfigFromTokens(cleanedCreateTokens),
  );

  const createdConfig = await prisma.appConfig.create({
    data: {
      id: newId,
      ...toAppConfigDbPayload({
        ...validData,
        themeTokens: nextCreateThemeTokens,
        scene3dConfig: nextCreateScene3dConfig,
      }),
    },
  });

  const parsedCreatedConfig = AppConfigSchema.parse(createdConfig);
  invalidateAppConfigCache({
    id: newId,
    subdomain: parsedCreatedConfig.subdomain,
  });

  await createAuditSnapshot(
    'AppConfig',
    newId,
    sanitizeAppConfigForBackup(parsedCreatedConfig),
    'Admin',
  );

  revalidatePath('/', 'layout');

  return NextResponse.json(toAdminAppConfig(parsedCreatedConfig));
});
