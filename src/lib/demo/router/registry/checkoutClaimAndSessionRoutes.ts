import { isBootstrapFlagEnabled } from '@/types/guestBootstrap';
import type { ContributorRecord, RegistryItem } from '@/features/registry';
import { DEMO_SHIPPING_ADDRESS } from '../../demoSeed';
import {
  findDemoGuestByCode,
  getActiveArchetypeDataset,
  getDemoState,
  previewDemoClaimToken,
  processDemoClaimToken,
  recordDemoContribution,
  setDemoGuestSession,
} from '../../demoStore';
import {
  type DemoRouteContext,
  jsonResponse,
  nextDemoId,
  parseJsonBody,
} from '../http';
import { buildDemoGuestBootstrap } from '../guestRoutes';
import {
  getSyncedDemoPaymentIntents,
  resolveDemoRegistryItemTarget,
  verifyDemoSecretConstantTime,
} from './shared';

export async function handleDemoRegistryCheckoutAndSessionRoutes(
  ctx: DemoRouteContext
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  if (path === '/api/registry/contribute' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const itemId = String(body.itemId || '').trim();
    const purchaserName = String(body.purchaserName || body.name || '').trim();
    const amount = Number(body.amount || 0);
    if (!itemId || !purchaserName || !(amount > 0)) {
      return jsonResponse({ error: 'Missing contribution details.' }, 400);
    }

    const demoState = getDemoState();
    const isAdmin = demoState.persona === 'admin';
    const submittedCode =
      typeof body.code === 'string' && body.code.trim() ? body.code.trim() : undefined;
    const sessionCode = demoState.guestSession?.invitationCode?.trim() || undefined;

    if (!isAdmin && submittedCode) {
      if (!sessionCode || sessionCode.toUpperCase() !== submittedCode.toUpperCase()) {
        return jsonResponse(
          {
            success: false,
            error:
              'Forbidden: Please verify your household invitation code before linking a contribution to a household.',
          },
          403
        );
      }
    }

    const verifiedCode = isAdmin ? submittedCode : sessionCode;
    const paymentIntentId =
      typeof body.paymentIntentId === 'string' && body.paymentIntentId.trim()
        ? body.paymentIntentId.trim()
        : undefined;
    const clientSecret =
      typeof body.clientSecret === 'string' && body.clientSecret.trim()
        ? body.clientSecret.trim()
        : undefined;

    let effectiveName = purchaserName;
    let effectiveAmount = amount;
    let effectiveCoverFee = Boolean(body.coverFee);
    let effectiveCode = verifiedCode;
    let effectiveMessage = typeof body.message === 'string' ? body.message : null;
    let effectiveEmail = typeof body.email === 'string' ? body.email : null;
    let effectiveAddressLine1 = typeof body.addressLine1 === 'string' ? body.addressLine1 : undefined;
    let effectiveAddressLine2 = typeof body.addressLine2 === 'string' ? body.addressLine2 : undefined;
    let effectiveCity = typeof body.city === 'string' ? body.city : undefined;
    let effectiveState = typeof body.state === 'string' ? body.state : undefined;
    let effectiveZipCode = typeof body.zipCode === 'string' ? body.zipCode : undefined;
    let effectiveCountry = typeof body.country === 'string' ? body.country : undefined;

    if (paymentIntentId) {
      const storeMap = getSyncedDemoPaymentIntents();
      const storedIntent = storeMap.get(paymentIntentId);
      const expectedSecret = storedIntent?.clientSecret ?? `${paymentIntentId}_secret_demo`;

      if (!verifyDemoSecretConstantTime(clientSecret, expectedSecret)) {
        return jsonResponse(
          {
            success: false,
            error: clientSecret
              ? 'Forbidden: PaymentIntent ownership mismatch.'
              : 'Valid clientSecret is required to update an existing PaymentIntent.',
          },
          403
        );
      }

      if (storedIntent) {
        const resolvedTarget = resolveDemoRegistryItemTarget(itemId).target;
        const canonicalItemId = resolvedTarget?.id ?? itemId;
        if (storedIntent.itemId && storedIntent.itemId !== canonicalItemId && storedIntent.itemId !== itemId) {
          return jsonResponse(
            { success: false, error: 'Forbidden: PaymentIntent item binding mismatch.' },
            403
          );
        }
        effectiveName = storedIntent.contributorName || 'Anonymous Guest';
        effectiveAmount = storedIntent.baseAmount;
        effectiveCoverFee = storedIntent.coverFee;
        effectiveCode = storedIntent.invitationCode;
        effectiveMessage = storedIntent.contributorMessage;
        effectiveEmail = storedIntent.contributorEmail;
        effectiveAddressLine1 = storedIntent.addressLine1;
        effectiveAddressLine2 = storedIntent.addressLine2;
        effectiveCity = storedIntent.city;
        effectiveState = storedIntent.state;
        effectiveZipCode = storedIntent.zipCode;
        effectiveCountry = storedIntent.country;
      }
    }

    const updated = recordDemoContribution({
      itemId,
      purchaserName: effectiveName,
      amount: effectiveAmount,
      code: effectiveCode,
      message: effectiveMessage,
      coverFee: effectiveCoverFee,
      email: effectiveEmail,
      paymentIntentId,
      clientSecret,
      retailerOrderNumber:
        typeof body.retailerOrderNumber === 'string' ? body.retailerOrderNumber : undefined,
      carrier: typeof body.carrier === 'string' ? body.carrier : undefined,
      trackingNumber:
        typeof body.trackingNumber === 'string' ? body.trackingNumber : undefined,
      transferConfirmed: Boolean(body.transferConfirmed),
      addressLine1: effectiveAddressLine1,
      addressLine2: effectiveAddressLine2,
      city: effectiveCity,
      state: effectiveState,
      zipCode: effectiveZipCode,
      country: effectiveCountry,
    });
    if (!updated) {
      return jsonResponse({ error: 'Registry item not found.' }, 404);
    }
    return jsonResponse(updated);
  }

  if (path === '/api/registry/payment-intent' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const demoState = getDemoState();
    const isAdmin = demoState.persona === 'admin';
    const submittedCode =
      typeof body.code === 'string' && body.code.trim() ? body.code.trim() : undefined;
    const sessionCode = demoState.guestSession?.invitationCode?.trim() || undefined;

    if (!isAdmin && submittedCode) {
      if (!sessionCode || sessionCode.toUpperCase() !== submittedCode.toUpperCase()) {
        return jsonResponse(
          {
            success: false,
            error:
              'Forbidden: Please verify your household invitation code before linking a contribution to a household.',
          },
          403
        );
      }
    }

    const finalCode = isAdmin ? submittedCode : sessionCode;
    const rawItemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';
    const resolvedTarget = rawItemId ? resolveDemoRegistryItemTarget(rawItemId).target : null;
    const canonicalItemId = resolvedTarget?.id ?? rawItemId;
    const amount = Math.max(1, Number(body.amount || 50));
    const coverFee = Boolean(body.coverFee);
    const existingId =
      typeof body.paymentIntentId === 'string' && body.paymentIntentId.trim()
        ? body.paymentIntentId.trim()
        : '';
    const providedSecret =
      typeof body.clientSecret === 'string' && body.clientSecret.trim()
        ? body.clientSecret.trim()
        : undefined;

    const storeMap = getSyncedDemoPaymentIntents();
    let intentId = nextDemoId('pi_demo');
    let resolvedSecret = `${intentId}_secret_demo`;

    if (existingId) {
      const existingStored = storeMap.get(existingId);
      const expectedSecret = existingStored?.clientSecret ?? `${existingId}_secret_demo`;
      if (!verifyDemoSecretConstantTime(providedSecret, expectedSecret)) {
        return jsonResponse(
          {
            success: false,
            error: providedSecret
              ? 'Forbidden: PaymentIntent ownership mismatch.'
              : 'Valid clientSecret is required to update an existing PaymentIntent.',
          },
          403
        );
      }
      if (
        existingStored?.itemId &&
        canonicalItemId &&
        existingStored.itemId !== canonicalItemId &&
        existingStored.itemId !== rawItemId
      ) {
        return jsonResponse(
          { success: false, error: 'Forbidden: PaymentIntent item binding mismatch.' },
          403
        );
      }
      intentId = existingId;
      resolvedSecret = expectedSecret;
    }

    storeMap.set(intentId, {
      id: intentId,
      clientSecret: resolvedSecret,
      itemId: canonicalItemId,
      baseAmount: amount,
      coverFee,
      contributorName: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'Anonymous Guest',
      contributorEmail: typeof body.email === 'string' && body.email.trim() ? body.email.trim() : null,
      contributorMessage: typeof body.message === 'string' && body.message.trim() ? body.message.trim() : null,
      invitationCode: finalCode,
      addressLine1: typeof body.addressLine1 === 'string' && body.addressLine1.trim() ? body.addressLine1.trim() : undefined,
      addressLine2: typeof body.addressLine2 === 'string' && body.addressLine2.trim() ? body.addressLine2.trim() : undefined,
      city: typeof body.city === 'string' && body.city.trim() ? body.city.trim() : undefined,
      state: typeof body.state === 'string' && body.state.trim() ? body.state.trim() : undefined,
      zipCode: typeof body.zipCode === 'string' && body.zipCode.trim() ? body.zipCode.trim() : undefined,
      country: typeof body.country === 'string' && body.country.trim() ? body.country.trim() : undefined,
    });

    return jsonResponse({
      success: true,
      paymentIntentId: intentId,
      clientSecret: resolvedSecret,
      amount: Math.round(amount * 100),
      currency: 'usd',
      simulated: true,
    });
  }

  if (path === '/api/registry/payment-intent/reconcile' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const paymentIntentId =
      typeof body.paymentIntentId === 'string' ? body.paymentIntentId.trim() : '';
    const clientSecret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : '';
    const rawItemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';

    if (!paymentIntentId || !clientSecret) {
      return jsonResponse(
        { error: 'Missing or invalid paymentIntentId.' },
        400
      );
    }

    const items = getActiveArchetypeDataset().registryItems;
    const resolvedTarget = rawItemId
      ? resolveDemoRegistryItemTarget(rawItemId).target
      : (items[0] ?? null);
    if (!resolvedTarget) {
      return jsonResponse({ error: 'Item not found' }, 404);
    }
    const alreadyRecorded = Boolean(
      resolvedTarget.contributors.some((c) => c.stripePaymentIntentId === paymentIntentId)
    );
    const session = getDemoState().guestSession;
    const activeGuest = session ? findDemoGuestByCode(session.invitationCode) : null;
    const resolvedEmail =
      activeGuest && typeof activeGuest.email === 'string' && activeGuest.email.trim().length > 0
        ? activeGuest.email.trim()
        : null;

    return jsonResponse({
      reconciled: true,
      status: 'succeeded',
      paymentIntentId,
      itemId: resolvedTarget.id,
      alreadyRecorded,
      item: resolvedTarget,
      receipt: {
        itemId: resolvedTarget.id,
        paymentIntentId,
        contributorName: activeGuest?.guestName || session?.guestName || 'Demo Guest',
        contributorEmail: resolvedEmail,
        baseAmount: resolvedTarget.price,
        feeAmount: 0,
        coverFee: false,
        totalChargeAmount: resolvedTarget.price,
        message: null,
      },
    });
  }

  if (path === '/api/registry/webhook/stripe' && method === 'POST') {
    return jsonResponse({ received: true, demo: true });
  }

  if (path === '/api/registry/claim') {
    if (method === 'GET') {
      const isHubMode =
        url.searchParams.get('hub') === '1' || url.searchParams.get('hub') === 'true';
      const token = (url.searchParams.get('token') || '').trim();
      if (isHubMode) {
        const demoState = getDemoState();
        const dataset = getActiveArchetypeDataset();
        const sessionCode = demoState.guestSession?.invitationCode?.trim() || '';
        const sessionGuest = sessionCode ? findDemoGuestByCode(sessionCode) : null;
        const extraTokens = (url.searchParams.get('tokens') || '')
          .split(',')
          .map((t) => t.trim())
          .filter((t) => t.length > 0 && t !== token);

        if (!sessionGuest && !token && extraTokens.length === 0) {
          return jsonResponse({ error: 'Missing claim token.' }, 400);
        }

        const holdsMap = new Map<string, Record<string, unknown>>();
        let selectedContributorId: string | null = null;
        let selectedAction: 'confirm' | 'cancel' = 'confirm';

        const addByContributorId = (contributorId: string, item: RegistryItem, c: ContributorRecord) => {
          const itemType =
            item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND'
              ? item.itemType
              : 'PHYSICAL';
          holdsMap.set(contributorId, {
            contributorId,
            status: c.status ?? 'RESERVED',
            amount: c.amount,
            date: c.date || new Date().toISOString(),
            itemId: item.id,
            itemName: item.name,
            itemDescription: item.description ?? '',
            itemImageUrl: item.image?.url ?? null,
            itemCategory: item.category ?? null,
            itemType,
            isGroupGift: Boolean(item.isGroupGift),
            vendorUrl: item.vendorUrl ?? null,
            paymentHandle: item.paymentHandle || dataset.siteConfig.defaultPaymentHandle || '@alex-and-taylor',
            paymentHandleType: item.paymentHandleType || dataset.siteConfig.defaultPaymentHandleType || 'Venmo',
            retailerOrderNumber: c.retailerOrderNumber ?? null,
            carrier: c.carrier ?? null,
            trackingNumber: c.trackingNumber ?? null,
            confirmToken: `demo_confirm_${contributorId}`,
            cancelToken: `demo_cancel_${contributorId}`,
          });
        };

        for (const candidateToken of [token, ...extraTokens].filter(Boolean)) {
          const preview = previewDemoClaimToken(candidateToken);
          if (!preview) continue;
          const matchedItem = dataset.registryItems.find((i) => i.id === preview.itemId);
          const matchedContrib = matchedItem?.contributors.find(
            (c) => `demo_${preview.action}_${c.id}` === candidateToken || c.name === preview.contributorName
          );
          if (matchedItem && matchedContrib && matchedContrib.id) {
            addByContributorId(matchedContrib.id, matchedItem, matchedContrib);
            if (candidateToken === token) {
              selectedContributorId = matchedContrib.id;
              selectedAction = preview.action;
            }
          }
        }

        if (sessionGuest) {
          for (const item of dataset.registryItems) {
            for (const c of item.contributors || []) {
              if (
                c.id &&
                c.status === 'RESERVED' &&
                (c.invitationCodeId === sessionGuest.id ||
                  c.invitationCode?.code?.toUpperCase() === sessionGuest.code.toUpperCase())
              ) {
                if (!holdsMap.has(c.id)) {
                  addByContributorId(c.id, item, c);
                }
              }
            }
          }
        }

        const holds = Array.from(holdsMap.values());
        if (!sessionGuest && holds.length === 0) {
          return jsonResponse({ error: 'Invalid or expired reservation token.' }, 404);
        }

        return jsonResponse({
          holds,
          maxPendingReservations: dataset.siteConfig.maxPendingReservations ?? 5,
          coupleNames:
            [dataset.siteConfig.partner1Name, dataset.siteConfig.partner2Name]
              .filter(Boolean)
              .join(' & ') || 'Alex & Taylor',
          shippingAddress: DEMO_SHIPPING_ADDRESS,
          selectedContributorId:
            selectedContributorId ??
            (holds[0] ? String(holds[0].contributorId) : null),
          selectedAction,
        });
      }

      if (!token) {
        return jsonResponse({ error: 'Missing claim token.' }, 400);
      }
      const preview = previewDemoClaimToken(token);
      if (!preview) {
        return jsonResponse({ error: 'Invalid or expired reservation token.' }, 404);
      }
      return jsonResponse(preview);
    }

    if (method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      const token = String(body.token || '').trim();
      if (!token) {
        return jsonResponse({ error: 'Missing claim token.' }, 400);
      }
      const result = processDemoClaimToken(token, {
        retailerOrderNumber:
          typeof body.retailerOrderNumber === 'string' ? body.retailerOrderNumber : undefined,
        carrier: typeof body.carrier === 'string' ? body.carrier : undefined,
        trackingNumber:
          typeof body.trackingNumber === 'string' ? body.trackingNumber : undefined,
      });
      if (!result) {
        return jsonResponse({ error: 'Invalid or expired reservation token.' }, 404);
      }
      return jsonResponse(result);
    }
  }

  if (path === '/api/registry/validate-code' && (method === 'GET' || method === 'POST')) {
    const rawCode =
      method === 'GET'
        ? url.searchParams.get('code') || ''
        : String((await parseJsonBody(init, rawInput)).code || '');
    if (!rawCode.trim()) {
      return jsonResponse(
        {
          valid: false,
          success: false,
          error: 'Code is required.',
        },
        400
      );
    }
    const matched = findDemoGuestByCode(rawCode);
    if (!matched) {
      const trimmedUpper = rawCode.trim().toUpperCase();
      const envPasscode =
        typeof process !== 'undefined' && typeof process.env?.GUEST_PASSCODE === 'string'
          ? process.env.GUEST_PASSCODE.trim().toUpperCase()
          : '';
      if (trimmedUpper === 'WEDDING2026' || (envPasscode && trimmedUpper === envPasscode)) {
        const guidanceError =
          'That is the shared website passcode. Please enter the personal household invitation code printed on your invitation.';
        return jsonResponse({
          valid: false,
          success: true,
          reason: 'shared_passcode',
          error: guidanceError,
          data: {
            valid: false,
            reason: 'shared_passcode',
            error: guidanceError,
          },
        });
      }
      return jsonResponse(
        {
          valid: false,
          success: false,
          error: 'Invalid invitation code for the active wedding archetype.',
        },
        404
      );
    }
    const resolvedEmail =
      typeof matched.email === 'string' && matched.email.trim().length > 0
        ? matched.email.trim()
        : null;
    if (method === 'POST') {
      setDemoGuestSession({
        invitationCode: matched.code,
        guestName: matched.guestName,
      });
    }
    const includeBootstrap =
      method === 'POST' && isBootstrapFlagEnabled(url.searchParams.get('bootstrap'));
    const bootstrap = includeBootstrap ? buildDemoGuestBootstrap(matched) : undefined;
    return jsonResponse({
      valid: true,
      success: true,
      code: matched.code,
      guestName: matched.guestName,
      email: resolvedEmail,
      ...(bootstrap ? { bootstrap } : {}),
      data: {
        valid: true,
        code: matched.code,
        guestName: matched.guestName,
        email: resolvedEmail,
        ...(bootstrap ? { bootstrap } : {}),
      },
    });
  }

  if (path === '/api/registry/session') {
    if (method === 'GET') {
      const session = getDemoState().guestSession;
      const activeGuest = session ? findDemoGuestByCode(session.invitationCode) : null;
      if (!session || !activeGuest) {
        return jsonResponse({ isVerified: false, invitationCode: '', guestName: '', email: null });
      }
      return jsonResponse({
        isVerified: true,
        invitationCode: activeGuest.code,
        code: activeGuest.code,
        guestName: activeGuest.guestName || session.guestName,
        email: activeGuest.email ?? null,
      });
    }
    if (method === 'DELETE') {
      setDemoGuestSession(null);
      return jsonResponse({ success: true });
    }
  }

  return null;
}
