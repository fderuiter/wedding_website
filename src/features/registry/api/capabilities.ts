import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled, type ModuleConfig } from '@/lib/modules';
import { ApiError } from '@/utils/ApiError';
import { getStripeCapability } from '@/lib/stripe';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { registryService } from '../service';
import type {
  ActiveCatalogCapabilitiesSummary,
  RegistryCapabilitiesData,
  RegistryGiftAccessTier,
  ShippingDisclosureTier,
} from '../types';
import { extractShippingAddressFromConfig } from '../utils/paymentUrls';

interface RegistryCapabilitiesConfigInput {
  modules?: Partial<ModuleConfig> | null;
  registryGiftAccessTier?: string | null;
  shippingDisclosureTier?: string | null;
  maxPendingReservations?: number | null;
  defaultPaymentHandle?: string | null;
  defaultPaymentHandleType?: string | null;
  shippingRecipientName?: string | null;
  shippingAddressLine1?: string | null;
  shippingAddressLine2?: string | null;
  shippingCity?: string | null;
  shippingState?: string | null;
  shippingZip?: string | null;
  shippingCountry?: string | null;
  shippingPhone?: string | null;
  shippingDeliveryNotes?: string | null;
}

export interface RegistryCapabilityQueryContextParams {
  config: RegistryCapabilitiesConfigInput;
  isAdmin: boolean;
  isPasscodeGuest: boolean;
  guestSession: { code?: string | null } | null;
}

export interface RegistryCapabilityQueryNeeds {
  needsPhysicalItemsCheck: boolean;
  needsFundsOrGroupGiftsCheck: boolean;
}

function resolveRegistryCapabilityGateState({
  config,
  isAdmin,
  isPasscodeGuest,
  guestSession,
}: RegistryCapabilityQueryContextParams) {
  const giftAccessTier: RegistryGiftAccessTier =
    config.registryGiftAccessTier === 'INVITED_HOUSEHOLDS'
      ? 'INVITED_HOUSEHOLDS'
      : 'PASSCODE_GUESTS';

  const shippingDisclosureTier: ShippingDisclosureTier =
    config.shippingDisclosureTier === 'INVITED_HOUSEHOLDS' ||
    config.shippingDisclosureTier === 'POST_CLAIM_ONLY'
      ? config.shippingDisclosureTier
      : 'PASSCODE_GUESTS';

  const maxPendingReservations =
    typeof config.maxPendingReservations === 'number' &&
    Number.isFinite(config.maxPendingReservations)
      ? Math.min(100, Math.max(1, Math.trunc(config.maxPendingReservations)))
      : 5;

  const defaultPaymentHandle = config.defaultPaymentHandle?.trim() || '';
  const defaultPaymentHandleType = config.defaultPaymentHandleType?.trim() || '';

  const { shippingCandidate, hasShippingAddress } = extractShippingAddressFromConfig(config);

  const hasInviteSession = Boolean(guestSession?.code);
  const hasAuthenticatedGuestSession = hasInviteSession || isPasscodeGuest;

  const canViewShippingByTier =
    shippingDisclosureTier === 'POST_CLAIM_ONLY'
      ? false
      : shippingDisclosureTier === 'INVITED_HOUSEHOLDS'
        ? hasInviteSession
        : hasAuthenticatedGuestSession;

  const canUseGiftAccessByTier =
    giftAccessTier === 'INVITED_HOUSEHOLDS'
      ? hasInviteSession
      : hasAuthenticatedGuestSession;

  const groupGiftingEnabled = isFeatureEnabled('groupGifting', config.modules);

  const needsPhysicalItemsCheck =
    hasShippingAddress && !isAdmin && canViewShippingByTier;

  const needsFundsOrGroupGiftsCheck =
    Boolean(defaultPaymentHandle) &&
    !isAdmin &&
    groupGiftingEnabled &&
    canUseGiftAccessByTier;

  return {
    giftAccessTier,
    shippingDisclosureTier,
    maxPendingReservations,
    defaultPaymentHandle,
    defaultPaymentHandleType,
    shippingCandidate,
    hasShippingAddress,
    canViewShippingByTier,
    canUseGiftAccessByTier,
    groupGiftingEnabled,
    needsPhysicalItemsCheck,
    needsFundsOrGroupGiftsCheck,
  };
}

export function resolveRegistryCapabilityQueryNeeds(
  params: RegistryCapabilityQueryContextParams
): RegistryCapabilityQueryNeeds {
  const { needsPhysicalItemsCheck, needsFundsOrGroupGiftsCheck } =
    resolveRegistryCapabilityGateState(params);
  return {
    needsPhysicalItemsCheck,
    needsFundsOrGroupGiftsCheck,
  };
}

export interface BuildRegistryCapabilitiesParams extends RegistryCapabilityQueryContextParams {
  catalogSummary: ActiveCatalogCapabilitiesSummary;
}

export function buildRegistryCapabilities({
  config,
  isAdmin,
  isPasscodeGuest,
  guestSession,
  catalogSummary,
}: BuildRegistryCapabilitiesParams): RegistryCapabilitiesData {
  const capability = getStripeCapability();
  const {
    giftAccessTier,
    shippingDisclosureTier,
    maxPendingReservations,
    defaultPaymentHandle,
    defaultPaymentHandleType,
    shippingCandidate,
    hasShippingAddress,
    canViewShippingByTier,
    canUseGiftAccessByTier,
    groupGiftingEnabled,
  } = resolveRegistryCapabilityGateState({
    config,
    isAdmin,
    isPasscodeGuest,
    guestSession,
  });

  const canViewShippingAddress =
    hasShippingAddress &&
    (isAdmin ||
      (canViewShippingByTier &&
        (catalogSummary.hasActivePhysicalItems ||
          Boolean(catalogSummary.hasActiveExternalRegistries))));

  const canViewDefaultPaymentHandle =
    Boolean(defaultPaymentHandle) &&
    (isAdmin ||
      (groupGiftingEnabled &&
        canUseGiftAccessByTier &&
        catalogSummary.hasActiveFundsOrGroupGifts));

  return {
    ...capability,
    groupGiftingEnabled,
    giftAccessTier,
    shippingDisclosureTier,
    maxPendingReservations,
    hasShippingAddress,
    ...(canViewDefaultPaymentHandle
      ? {
        defaultPaymentHandle,
        defaultPaymentHandleType: defaultPaymentHandleType || null,
      }
      : {}),
    ...(canViewShippingAddress ? { shippingAddress: shippingCandidate } : {}),
  };
}

export const GET = withApiMiddleware(async (request?: NextRequest) => {
  const [config, isAdmin, isPasscodeGuest, guestSession, catalogSummary] = await Promise.all([
    getAppConfig(),
    request ? isAdminRequest(request) : Promise.resolve(false),
    request ? isGuestRequest(request) : Promise.resolve(false),
    request ? getGuestInviteSession(request) : Promise.resolve(null),
    registryService.getActiveCatalogCapabilitiesSummary(),
  ]);

  if (!isFeatureEnabled('registry', config.modules)) {
    throw new ApiError(404, "Feature 'registry' is disabled");
  }

  return apiJson({
    success: true,
    data: buildRegistryCapabilities({
      config,
      isAdmin,
      isPasscodeGuest,
      guestSession,
      catalogSummary,
    }),
  });
});
