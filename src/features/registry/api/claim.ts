import { NextRequest, NextResponse } from 'next/server';
import { apiData } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { parseJsonRequestBody } from '@/utils/contentType';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import {
  getGuestInviteSession,
  PRIVATE_SESSION_HEADERS,
} from '@/core/auth/guestInviteSession';
import {
  GuestClaimActionSchema,
  GuestClaimPreviewSchema,
  GuestClaimQuerySchema,
} from '../schemas';
import {
  signContributorActionToken,
  verifyContributorActionToken,
} from '../lib/contributorToken';
import { maskRegistryItem } from '../lib/masking';
import { dispatchConfirmedContributionAlert } from '../notifications';
import { registryService } from '../service';
import { runAfterOrInline } from './stripeSettlementHelpers';
import type { ClaimHubHold, ClaimHubResponse, ContributorWithItemRecord } from '../types';
import {
  extractShippingAddressFromConfig,
  resolveEffectivePaymentHandle,
} from '../utils/paymentUrls';

async function toClaimHubHold(
  record: ContributorWithItemRecord,
  config: Awaited<ReturnType<typeof getAppConfig>>,
  request: NextRequest
): Promise<ClaimHubHold> {
  const item = record.item!;
  const contributor = record.contributor;
  const itemType = item.itemType ?? 'PHYSICAL';
  const requestedUnits =
    itemType === 'PHYSICAL' ? Math.max(1, Math.floor(item.quantity || 1)) : 1;
  const unitCount =
    typeof contributor.unitCount === 'number' &&
    Number.isInteger(contributor.unitCount) &&
    contributor.unitCount > 0
      ? contributor.unitCount
      : null;
  const unitPrice =
    unitCount && unitCount > 0
      ? Math.round((contributor.amount / unitCount) * 100) / 100
      : item.price;
  const effectiveHandle = resolveEffectivePaymentHandle(item, config);
  const contributorId = contributor.id || '';
  const [confirmToken, cancelToken] = await Promise.all([
    signContributorActionToken({
      contributorId,
      action: 'confirm',
      req: request,
      explicitConfig: config,
    }),
    signContributorActionToken({
      contributorId,
      action: 'cancel',
      req: request,
      explicitConfig: config,
    }),
  ]);

  return {
    contributorId,
    status: contributor.status ?? 'RESERVED',
    amount: contributor.amount,
    unitCount,
    unitPrice,
    requestedUnits,
    createdAt:
      contributor.date && typeof contributor.date === 'string'
        ? contributor.date
        : new Date().toISOString(),
    itemId: item.id,
    itemName: item.name,
    itemDescription: item.description ?? '',
    itemImageUrl: item.image?.url ?? null,
    itemCategory: item.category ?? null,
    itemType,
    isGroupGift: Boolean(item.isGroupGift),
    vendorUrl: item.vendorUrl ?? null,
    paymentHandle: effectiveHandle.paymentHandle || null,
    paymentHandleType: effectiveHandle.paymentHandleType || null,
    retailerOrderNumber: contributor.retailerOrderNumber ?? null,
    carrier: contributor.carrier ?? null,
    trackingNumber: contributor.trackingNumber ?? null,
    confirmToken,
    cancelToken,
  };
}

async function buildClaimHubResponse(params: {
  request: NextRequest;
  config: Awaited<ReturnType<typeof getAppConfig>>;
  primaryToken: string;
  extraTokens: string[];
}): Promise<NextResponse> {
  const { request, config, primaryToken, extraTokens } = params;
  const hasSuppliedTokens = Boolean(primaryToken || extraTokens.length > 0);

  const [inviteSession, primaryPayload, verifiedExtras] = await Promise.all([
    getGuestInviteSession(request),
    primaryToken
      ? verifyContributorActionToken(primaryToken, undefined, request)
      : Promise.resolve(null),
    extraTokens.length > 0
      ? Promise.all(
        extraTokens.map((candidate) =>
          verifyContributorActionToken(candidate, undefined, request)
        )
      )
      : Promise.resolve([]),
  ]);

  if (!inviteSession?.code && !hasSuppliedTokens) {
    return NextResponse.json(
      { error: 'Missing or invalid claim token.' },
      { status: 400, headers: PRIVATE_SESSION_HEADERS }
    );
  }

  const selectedAction: 'confirm' | 'cancel' | null = primaryPayload?.action ?? null;
  const extraContributorIds: string[] = [];
  for (const extraPayload of verifiedExtras) {
    if (extraPayload) {
      extraContributorIds.push(extraPayload.contributorId);
    }
  }
  const verifiedAnyToken = Boolean(primaryPayload) || extraContributorIds.length > 0;

  if (!inviteSession?.code && hasSuppliedTokens && !verifiedAnyToken) {
    return NextResponse.json(
      { error: 'This gift link is invalid or has expired.' },
      { status: 401, headers: PRIVATE_SESSION_HEADERS }
    );
  }

  const records = await registryService.getClaimHubContributions({
    primaryContributorId: primaryPayload?.contributorId ?? null,
    extraContributorIds,
    invitationCode: inviteSession?.code ?? null,
  });

  const primaryResolved = Boolean(
    primaryPayload &&
      records.some((record) => record.contributor.id === primaryPayload.contributorId)
  );
  const selectedContributorId =
    primaryResolved && primaryPayload ? primaryPayload.contributorId : null;
  const validTokenMissingItem = Boolean(primaryPayload && !primaryResolved);

  if (records.length === 0 && validTokenMissingItem) {
    return NextResponse.json(
      { error: 'Gift reservation not found.' },
      { status: 404, headers: PRIVATE_SESSION_HEADERS }
    );
  }

  const holds = await Promise.all(records.map((rec) => toClaimHubHold(rec, config, request)));

  const { shippingCandidate, hasShippingAddress } = extractShippingAddressFromConfig(config);
  const hasPhysicalHold = holds.some(
    (h) => h.itemType === 'PHYSICAL' && h.status !== 'CANCELLED' && h.status !== 'REFUNDED'
  );
  const canDiscloseShippingWithoutPhysicalHold =
    Boolean(inviteSession?.code) && config.shippingDisclosureTier !== 'POST_CLAIM_ONLY';
  const shippingAddress =
    hasShippingAddress && (hasPhysicalHold || canDiscloseShippingWithoutPhysicalHold)
      ? shippingCandidate
      : null;

  const maxPendingReservations =
    typeof config.maxPendingReservations === 'number' &&
    Number.isInteger(config.maxPendingReservations) &&
    config.maxPendingReservations >= 1
      ? config.maxPendingReservations
      : 5;

  const coupleNames =
    [config.partner1Name?.trim(), config.partner2Name?.trim()].filter(Boolean).join(' & ') ||
    'the couple';

  const hubResponse: ClaimHubResponse = {
    holds,
    maxPendingReservations,
    coupleNames,
    shippingAddress,
    selectedContributorId: selectedContributorId ?? holds[0]?.contributorId ?? null,
    selectedAction: selectedAction ?? 'confirm',
  };

  return apiData(hubResponse, { headers: PRIVATE_SESSION_HEADERS });
}

const DISALLOWED_QUERY_TOKEN_KEYS = ['token', 'tokens'] as const;

/**
 * Scanner-safe read endpoint for cookie-authenticated multi-item Guest Claim & Fulfillment Hub reads (`?hub=1`).
 * Performs zero database mutations and never accepts bearer claim tokens in URL query parameters.
 * Security guardrail: A shared guest_auth cookie alone never lists holds; GET hub lookup
 * strictly requires a verified guest_invite_session cookie. Token-based previews use POST with `{ action: 'preview' }`.
 */
export const GET = withApiMiddleware(
  async (request: NextRequest) => {
    const config = await getAppConfig();
    if (!isFeatureEnabled('registry', config.modules)) {
      return NextResponse.json(
        { error: "Feature 'registry' is disabled" },
        { status: 404, headers: PRIVATE_SESSION_HEADERS }
      );
    }

    const searchParams =
      request.nextUrl?.searchParams ?? new URL(request.url, 'http://localhost').searchParams;

    if (DISALLOWED_QUERY_TOKEN_KEYS.some((key) => searchParams.has(key))) {
      return NextResponse.json(
        {
          error:
            'Claim tokens must be submitted in the POST request body, not in URL query parameters.',
        },
        { status: 400, headers: PRIVATE_SESSION_HEADERS }
      );
    }

    const rawHub = searchParams.get('hub') ?? '';
    const parsedQuery = GuestClaimQuerySchema.safeParse({
      hub: rawHub || undefined,
    });
    if (!parsedQuery.success) {
      return NextResponse.json(
        { error: parsedQuery.error.issues[0].message },
        { status: 400, headers: PRIVATE_SESSION_HEADERS }
      );
    }

    return buildClaimHubResponse({
      request,
      config,
      primaryToken: '',
      extraTokens: [],
    });
  },
  {
    limit: 30,
    windowMs: 60 * 1000,
    keyPrefix: 'registry-claim-preview',
    scope: 'ip',
  }
);

/**
 * Unified POST endpoint for signed guest claim token preview (`action: 'preview'`, read-only and scanner-safe)
 * and explicit form-submission confirmation or cancellation mutations (omitting `action`).
 */
export const POST = withApiMiddleware(
  async (request: NextRequest) => {
    const config = await getAppConfig();
    if (!isFeatureEnabled('registry', config.modules)) {
      return NextResponse.json(
        { error: "Feature 'registry' is disabled" },
        { status: 404, headers: PRIVATE_SESSION_HEADERS }
      );
    }

    const body = await parseJsonRequestBody(request);
    const bodyRecord =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;

    if (bodyRecord && bodyRecord.action !== undefined) {
      if (bodyRecord.action !== 'preview') {
        return NextResponse.json(
          { error: 'Unsupported claim action.' },
          { status: 400, headers: PRIVATE_SESSION_HEADERS }
        );
      }

      const parsedPreview = GuestClaimPreviewSchema.safeParse(body);
      if (!parsedPreview.success) {
        return NextResponse.json(
          { error: parsedPreview.error.issues[0].message },
          { status: 400, headers: PRIVATE_SESSION_HEADERS }
        );
      }

      if (parsedPreview.data.hub) {
        const primaryToken = parsedPreview.data.token?.trim() || '';
        const rawExtraTokens = Array.isArray(parsedPreview.data.tokens)
          ? parsedPreview.data.tokens
          : (parsedPreview.data.tokens || '').split(',');
        const extraTokens = rawExtraTokens
          .map((t) => t.trim())
          .filter((t) => t.length > 0 && t !== primaryToken)
          .slice(0, 25);

        return buildClaimHubResponse({
          request,
          config,
          primaryToken,
          extraTokens,
        });
      }

      const tokenPayload = await verifyContributorActionToken(
        parsedPreview.data.token || '',
        undefined,
        request
      );
      if (!tokenPayload) {
        return NextResponse.json(
          { error: 'This gift link is invalid or has expired.' },
          { status: 401, headers: PRIVATE_SESSION_HEADERS }
        );
      }

      const record = await registryService.getContributorWithItem(tokenPayload.contributorId);
      if (!record || !record.item || record.item.isSample) {
        return NextResponse.json(
          { error: 'Gift reservation not found.' },
          { status: 404, headers: PRIVATE_SESSION_HEADERS }
        );
      }

      const itemType = record.item.itemType ?? 'PHYSICAL';
      const effectiveHandle = resolveEffectivePaymentHandle(record.item, config);
      const { shippingCandidate, hasShippingAddress } = extractShippingAddressFromConfig(config);
      const shippingAddress =
        itemType === 'PHYSICAL' && hasShippingAddress ? shippingCandidate : null;

      const requestedUnits =
        itemType === 'PHYSICAL' ? Math.max(1, Math.floor(record.item.quantity || 1)) : 1;
      const unitCount =
        typeof record.contributor.unitCount === 'number' &&
        Number.isInteger(record.contributor.unitCount) &&
        record.contributor.unitCount > 0
          ? record.contributor.unitCount
          : null;
      const unitPrice =
        unitCount && unitCount > 0
          ? Math.round((record.contributor.amount / unitCount) * 100) / 100
          : record.item.price;

      return apiData(
        {
          action: tokenPayload.action,
          status: record.contributor.status,
          amount: record.contributor.amount,
          unitCount,
          unitPrice,
          requestedUnits,
          itemId: record.item.id,
          itemName: record.item.name,
          itemType,
          isGroupGift: Boolean(record.item.isGroupGift),
          vendorUrl: record.item.vendorUrl ?? null,
          ...(shippingAddress ? { shippingAddress } : {}),
          paymentHandle: effectiveHandle.paymentHandle || null,
          paymentHandleType: effectiveHandle.paymentHandleType || null,
        },
        { headers: PRIVATE_SESSION_HEADERS }
      );
    }

    const parsedBody = GuestClaimActionSchema.safeParse(body);
    if (!parsedBody.success) {
      return NextResponse.json(
        { error: parsedBody.error.issues[0].message },
        { status: 400, headers: PRIVATE_SESSION_HEADERS }
      );
    }

    const {
      token,
      confirmedUnitCount,
      retailerOrderNumber,
      carrier,
      trackingNumber,
    } = parsedBody.data;

    const tokenPayload = await verifyContributorActionToken(token, undefined, request);
    if (!tokenPayload) {
      return NextResponse.json(
        { error: 'This gift link is invalid or has expired.' },
        { status: 401, headers: PRIVATE_SESSION_HEADERS }
      );
    }

    const existing = await registryService.getContributorWithItem(tokenPayload.contributorId);
    if (!existing || !existing.item || existing.item.isSample) {
      return NextResponse.json(
        { error: 'Gift reservation not found.' },
        { status: 404, headers: PRIVATE_SESSION_HEADERS }
      );
    }

    if (tokenPayload.action === 'confirm') {
      const trimOrUndefined = (val?: string | null) =>
        val && val.trim().length > 0 ? val.trim() : undefined;
      const cleanOrderNumber = trimOrUndefined(retailerOrderNumber);
      const cleanCarrier = trimOrUndefined(carrier);
      const cleanTrackingNumber = trimOrUndefined(trackingNumber);
      const hasOrderDetails = Boolean(
        cleanOrderNumber || cleanCarrier || cleanTrackingNumber || confirmedUnitCount !== undefined
      );

      const result = hasOrderDetails
        ? await registryService.confirmContribution(tokenPayload.contributorId, 'Guest', {
          ...(cleanOrderNumber ? { retailerOrderNumber: cleanOrderNumber } : {}),
          ...(cleanCarrier ? { carrier: cleanCarrier } : {}),
          ...(cleanTrackingNumber ? { trackingNumber: cleanTrackingNumber } : {}),
          ...(confirmedUnitCount !== undefined ? { confirmedUnitCount } : {}),
        })
        : await registryService.confirmContribution(tokenPayload.contributorId, 'Guest');

      const requestUrl = request.url;
      await runAfterOrInline(() =>
        dispatchConfirmedContributionAlert({
          contributor: result.contributor,
          item: result.item ?? existing.item,
          config,
          requestUrl,
        })
      );

      return apiData(
        {
          action: 'confirm',
          status: result.contributor.status,
          amount: result.contributor.amount,
          unitCount: result.contributor.unitCount ?? null,
          changed: result.changed,
          item: result.item ? maskRegistryItem(result.item) : null,
        },
        { headers: PRIVATE_SESSION_HEADERS }
      );
    }

    const result = await registryService.cancelReservedContribution(
      tokenPayload.contributorId,
      'Guest'
    );

    return apiData(
      {
        action: 'cancel',
        status: result.contributor.status,
        changed: result.changed,
        item: result.item ? maskRegistryItem(result.item) : null,
      },
      { headers: PRIVATE_SESSION_HEADERS }
    );
  },
  {
    limit: 30,
    windowMs: 60 * 1000,
    keyPrefix: 'registry-claim-mutate',
    scope: 'ip',
  }
);
