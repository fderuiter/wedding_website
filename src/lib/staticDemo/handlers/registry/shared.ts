import {
  EXTERNAL_REGISTRY_PROVIDERS,
  type ExternalRegistryProvider,
} from '@/utils/externalRegistryPresets';
import { isValidStripePublishableKey } from '@/lib/stripe.client';
import { isFeatureEnabled } from '@/lib/modules';
import type { StaticDemoSnapshot } from '../../types';
import { getActiveAppConfig } from '../../dtoMappers';

const CLAIM_TOKEN_PREFIX = 'demo-claim:';

export function encodeDemoClaimToken(
  action: 'confirm' | 'cancel',
  contributorId: string,
): string {
  return `${CLAIM_TOKEN_PREFIX}${action}:${contributorId}`;
}

export function decodeDemoClaimToken(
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

export function parseItemType(
  raw: unknown,
): 'PHYSICAL' | 'CASH_FUND' | 'EXPERIENCE_FUND' {
  if (raw === 'CASH_FUND' || raw === 'EXPERIENCE_FUND') {
    return raw;
  }
  return 'PHYSICAL';
}

export function parseExternalProvider(raw: unknown): ExternalRegistryProvider {
  if (
    typeof raw === 'string' &&
    (EXTERNAL_REGISTRY_PROVIDERS as readonly string[]).includes(raw)
  ) {
    return raw as ExternalRegistryProvider;
  }
  return 'custom';
}

export function resolveClientSafeCapabilities(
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

  const groupGiftingEnabled = isFeatureEnabled('groupGifting', config.modules);
  const canDisclosePaymentHandle = snapshot.isAdminAuthenticated || groupGiftingEnabled;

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
        groupGiftingEnabled,
        hasShippingAddress,
        giftAccessTier,
        shippingDisclosureTier,
        maxPendingReservations,
      };
    }
    return {
      cardCheckoutEnabled: true,
      stripePublishableKey: 'pk_test_msw_mock_publishable_key',
      groupGiftingEnabled,
      hasShippingAddress,
      giftAccessTier,
      shippingDisclosureTier,
      maxPendingReservations,
    };
  }

  const candidateKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
  const validLiveKey = isValidStripePublishableKey(candidateKey, false);
  return {
    cardCheckoutEnabled: true,
    simulatedCardCheckout: true,
    stripePublishableKey: validLiveKey
      ? candidateKey.trim()
      : 'pk_test_demo_simulated_showcase',
    groupGiftingEnabled,
    hasShippingAddress,
    giftAccessTier,
    shippingDisclosureTier,
    maxPendingReservations,
    ...(canDisclosePaymentHandle
      ? {
        defaultPaymentHandle: config.defaultPaymentHandle || '@AlexAndTaylor2026',
        defaultPaymentHandleType: config.defaultPaymentHandleType || 'Venmo',
      }
      : {}),
    shippingAddress: canDiscloseShipping ? shippingAddress : null,
  };
}
