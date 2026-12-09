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
import { parseJsonRequestBody } from '@/utils/contentType';
import {
  AppConfigSchema,
  CreateAppConfigProfileSchema,
  UpdateAppConfigSchema,
  toAppConfigDbPayload,
} from '@/features/content';
import { resolveModuleConfig } from '@/lib/modules';
import { DEFAULT_SCENE3D_CONFIG, normalizeScene3dConfig } from '@/lib/scene3d';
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
  const hasExistingVenueFields =
    existing.venueName !== undefined ||
    existing.venueAddress !== undefined ||
    existing.venueCity !== undefined ||
    existing.venueState !== undefined ||
    existing.venueZip !== undefined;
  if (!hasExistingVenueFields) {
    return false;
  }
  return (
    normalizeAddressPart(existing.venueName) !== normalizeAddressPart(incoming.venueName) ||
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
  if (!addressChanged && existing && hasValidCoordinates(existing.latitude, existing.longitude)) {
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

function hasScene3DTokenDiff(
  existingTokens: Record<string, string>,
  nextTokens: Record<string, string>,
): boolean {
  const keys = new Set([
    ...Object.keys(existingTokens).filter(is3DTokenKey),
    ...Object.keys(nextTokens).filter(is3DTokenKey),
  ]);
  for (const key of keys) {
    if (existingTokens[key] !== nextTokens[key]) {
      return true;
    }
  }
  return false;
}

export const GET = withApiMiddleware(async (req: NextRequest) => {
  const url = new URL(req.url);
  const list = url.searchParams.get('list');
  const id = url.searchParams.get('id');
  const subdomain = url.searchParams.get('subdomain');

  if (list === 'true') {
    if (!isMultisiteEnabled()) {
      const globalConfig = await getAppConfig('global');
      return NextResponse.json([toAdminAppConfig(globalConfig)]);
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

  const target = isMultisiteEnabled() ? id || subdomain || undefined : 'global';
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
  const requestedId = url.searchParams.get('id') || 'global';
  if (!isMultisiteEnabled() && requestedId !== 'global') {
    throw new ApiError(
      400,
      'Multi-site features are disabled. Set MULTISITE_ENABLED=true to enable profile management.',
    );
  }
  const targetId = isMultisiteEnabled() ? requestedId : 'global';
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

  const geocodedData = await resolveVenueCoordinates(parseResult.data, existing);
  const syncedStarterCopy = syncUnmodifiedStarterCopy(existing, geocodedData);
  const validData = {
    ...geocodedData,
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

  const existingThemeTokens =
    existing.themeTokens &&
    typeof existing.themeTokens === 'object' &&
    !Array.isArray(existing.themeTokens)
      ? (existing.themeTokens as Record<string, string>)
      : {};
  const existingScene3d = normalizeScene3dConfig(existing.scene3dConfig);
  const hasStaleScene3d = Object.keys(existingScene3d).some(
    (key) => key !== 'schemaVersion',
  );
  const has3DTokenChange = hasScene3DTokenDiff(
    existingThemeTokens,
    cleanedThemeTokens,
  );
  const hasIncoming3DTokens = Object.keys(cleanedThemeTokens).some(
    is3DTokenKey,
  );
  const isExplicitNewScene3d =
    validData.scene3dConfig !== undefined &&
    JSON.stringify(validData.scene3dConfig) !== JSON.stringify(existingScene3d);
  const shouldClearStaleScene3d =
    (has3DTokenChange ||
      hasIncoming3DTokens ||
      (validData.themeTokens !== undefined && !isExplicitNewScene3d)) &&
    (hasStaleScene3d || validData.scene3dConfig !== undefined);

  const dbPayload = {
    ...toAppConfigDbPayload({
      ...validData,
      themeTokens: cleanedThemeTokens,
      ...(shouldClearStaleScene3d
        ? { scene3dConfig: { ...DEFAULT_SCENE3D_CONFIG } }
        : {}),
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

  const createdConfig = await prisma.appConfig.create({
    data: {
      id: newId,
      ...toAppConfigDbPayload({
        ...validData,
        themeTokens: cleanedCreateTokens,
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
