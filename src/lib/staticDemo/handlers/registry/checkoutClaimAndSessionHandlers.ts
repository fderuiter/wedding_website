import { isBootstrapFlagEnabled } from '@/types/guestBootstrap';
import { hasAddressCollectionTag } from '@/utils/addressCollectionTag';
import { buildStaticDemoGuestBootstrap } from '../public/shared';
import type {
  DemoContributorRecord,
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
import { decodeDemoClaimToken, encodeDemoClaimToken } from './shared';

export async function handleRegistryCheckoutAndSessionRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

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
    const buildDemoHubResponse = (primaryToken: string, extraTokens: string[]) => {
      const snapshot = store.getSnapshot();
      const config = getActiveAppConfig(snapshot);
      const sessionCode = snapshot.guestSession?.code?.trim() || '';
      const sessionInvite = sessionCode
        ? snapshot.invitationCode.find(
          (inv) => inv.code.toUpperCase() === sessionCode.toUpperCase(),
        )
        : null;

      if (!sessionInvite && !primaryToken && extraTokens.length === 0) {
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

      for (const candidate of [primaryToken, ...extraTokens].filter(Boolean)) {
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
          if (candidate === primaryToken) {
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
    };

    if (method === 'GET') {
      if (searchParams.has('token') || searchParams.has('tokens')) {
        return errorJson(
          400,
          'Claim tokens must be submitted in the POST request body, not in URL query parameters.',
        );
      }

      const isHubMode =
        searchParams.get('hub') === '1' || searchParams.get('hub') === 'true';
      if (!isHubMode) {
        return errorJson(
          400,
          'GET /api/registry/claim only supports cookie-authenticated hub reads (?hub=1).',
        );
      }

      return buildDemoHubResponse('', []);
    }

    const body = await readJsonBody(request);
    if (body.action !== undefined) {
      if (body.action !== 'preview') {
        return errorJson(400, 'Unsupported claim action.');
      }

      const token = typeof body.token === 'string' ? body.token.trim() : '';
      if (body.hub === true) {
        const rawExtra = Array.isArray(body.tokens)
          ? body.tokens.map((t) => (typeof t === 'string' ? t : ''))
          : typeof body.tokens === 'string'
            ? body.tokens.split(',')
            : [];
        const extraTokens = rawExtra
          .map((t) => t.trim())
          .filter((t) => t.length > 0 && t !== token);
        return buildDemoHubResponse(token, extraTokens);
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

  if (pathname === '/api/registry/validate-code' && method === 'POST') {
    const rawCode = String((await readJsonBody(request)).code ?? '');
    const code = rawCode.trim().toUpperCase();
    if (!code) {
      return errorJson(400, 'Code is required.');
    }
    const snapshot = store.getSnapshot();
    const invite = snapshot.invitationCode.find(
      (inv) => inv.code.toUpperCase() === code,
    );
    if (!invite || hasAddressCollectionTag(invite.partyTags)) {
      const envPasscode =
        typeof process !== 'undefined' && typeof process.env?.GUEST_PASSCODE === 'string'
          ? process.env.GUEST_PASSCODE.trim().toUpperCase()
          : '';
      if (code === 'WEDDING2026' || (envPasscode && code === envPasscode)) {
        const payload = {
          valid: false,
          reason: 'shared_passcode',
          error:
            'That looks like the shared site passcode rather than your personal household invitation code. Please check your invitation card or email for your household code.',
        };
        return wrapMiddlewareJson({
          success: true,
          ...payload,
          data: payload,
        });
      }
      return errorJson(404, 'Invalid invitation code.');
    }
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
    const resolvedEmail =
      typeof invite.email === 'string' && invite.email.trim().length > 0
        ? invite.email.trim()
        : null;
    const includeBootstrap = isBootstrapFlagEnabled(searchParams.get('bootstrap'));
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
      if (!invite || hasAddressCollectionTag(invite.partyTags)) {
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

  if (pathname === '/api/registry/webhook/stripe' && method === 'POST') {
    return wrapMiddlewareJson({ received: true });
  }

  return null;
}
