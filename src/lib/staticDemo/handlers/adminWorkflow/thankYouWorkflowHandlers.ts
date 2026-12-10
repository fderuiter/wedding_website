import { formatCurrency } from '@/utils/intl';
import {
  getActiveAppConfig,
  pushAuditVersion,
  recalculateRegistryItemTotals,
  toContributorDto,
  toRegistryItemDto,
} from '../../dtoMappers';
import {
  buildSimplePdfBytes,
  buildThankYouNotesCsv,
} from '../../exporters';
import {
  binaryResponse,
  errorJson,
  generateDemoId,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import type {
  DemoContributorRecord,
  NormalizedDemoRequest,
  StaticDemoStore,
} from '../../types';

function substituteThankYouTemplateTokens(
  template: string,
  tokens: { guestName?: string; giftName?: string; amount?: number | string },
): string {
  const guestName = tokens.guestName?.trim() || 'Friend';
  const giftName = tokens.giftName?.trim() || 'wedding gift';
  const formattedAmount =
    typeof tokens.amount === 'number'
      ? formatCurrency(tokens.amount)
      : tokens.amount?.trim() || '$0.00';

  return template
    .replace(/\{\{\s*guestName\s*\}\}/g, guestName)
    .replace(/\{\{\s*giftName\s*\}\}/g, giftName)
    .replace(/\{\{\s*amount\s*\}\}/g, formattedAmount);
}

function escapeThankYouHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatThankYouEmailHtml(text: string): string {
  const paragraphs = text
    .split(/\n{2,}/)
    .map(
      (p) =>
        `<p style="margin:0 0 16px;">${escapeThankYouHtml(p).replace(/\n/g, '<br />')}</p>`,
    )
    .join('');
  return `<div style="font-family:Georgia,serif;color:#1f2937;line-height:1.6;">${paragraphs}</div>`;
}

export async function handleThankYouWorkflowRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  // --- Registry Item Unclaim & Thank-You Notes & Contributor Actions ---
  const registryUnclaimMatch = pathname.match(
    /^\/api\/admin\/registry\/items\/([^/]+)\/unclaim$/,
  );
  if (registryUnclaimMatch && method === 'POST') {
    const itemId = decodeURIComponent(registryUnclaimMatch[1]).trim();
    if (!itemId) {
      return errorJson(400, 'Registry item ID is required');
    }
    const body = await readJsonBody(request);
    const confirmVerifiedPayment = body.confirmVerifiedPayment === true;

    const unclaimed = store.mutate((draft) => {
      const item = draft.registryItem.find((r) => r.id === itemId);
      if (!item) {
        return { kind: 'not_found' as const };
      }
      const activeContributors = draft.contributor.filter(
        (c) =>
          c.registryItemId === itemId &&
          (c.status === 'RESERVED' || c.status === 'CONFIRMED'),
      );
      const hasVerifiedPayment = activeContributors.some((c) =>
        Boolean(c.stripePaymentIntentId || c.stripeChargeId),
      );
      if (hasVerifiedPayment && !confirmVerifiedPayment) {
        return {
          kind: 'conflict' as const,
          message:
            'Explicit admin confirmation is required before releasing a claim with a verified Stripe payment.',
        };
      }

      const nowIso = new Date().toISOString();
      for (const c of activeContributors) {
        c.status = 'CANCELLED';
        if ((c.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent') {
          c.thankYouStatus = 'Not Needed';
        }
        c.updatedAt = nowIso;
        pushAuditVersion(draft, 'Contributor', c.id, c);
      }
      item.purchased = false;
      item.purchaserName = null;
      item.amountContributed = 0;
      item.updatedAt = nowIso;
      recalculateRegistryItemTotals(draft, item.id);
      pushAuditVersion(draft, 'RegistryItem', item.id, item);
      return {
        kind: 'ok' as const,
        item: toRegistryItemDto(draft, item),
      };
    });

    if (unclaimed.kind === 'not_found') {
      return errorJson(404, 'Registry item not found.');
    }
    if (unclaimed.kind === 'conflict') {
      return errorJson(409, unclaimed.message);
    }
    return wrapMiddlewareJson({ item: unclaimed.item });
  }

  if (pathname === '/api/admin/thank-you-notes' && method === 'POST') {
    const body = await readJsonBody(request);
    const donorName = typeof body.name === 'string' ? body.name.trim() : '';
    const rawAmount = Number(body.amount);
    if (!donorName) {
      return errorJson(400, 'Validation Error: Donor name is required');
    }
    if (!Number.isFinite(rawAmount) || rawAmount <= 0) {
      return errorJson(400, 'Validation Error: Gift amount must be greater than 0');
    }

    const rawStatus =
      typeof body.thankYouStatus === 'string' ? body.thankYouStatus.trim() : 'Unsent';
    const normalizedStatus =
      rawStatus.toLowerCase() === 'sent'
        ? 'Sent'
        : rawStatus.toLowerCase().replace(/_/g, ' ') === 'not needed'
          ? 'Not Needed'
          : 'Unsent';

    const createdItem = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const dateStr =
        typeof body.date === 'string' &&
        body.date.trim() &&
        !Number.isNaN(new Date(body.date).getTime())
          ? new Date(body.date).toISOString()
          : nowIso;
      const registryItemId =
        typeof body.registryItemId === 'string' && body.registryItemId.trim()
          ? body.registryItemId.trim()
          : null;
      const invitationCodeId =
        typeof body.invitationCodeId === 'string' && body.invitationCodeId.trim()
          ? body.invitationCodeId.trim()
          : null;

      const readOptAddr = (val: unknown): string | null =>
        typeof val === 'string' && val.trim() ? val.trim() : null;

      const created: DemoContributorRecord = {
        id: generateDemoId('contrib'),
        name: donorName,
        email:
          typeof body.email === 'string' && body.email.trim()
            ? body.email.trim()
            : null,
        addressLine1: readOptAddr(body.addressLine1),
        addressLine2: readOptAddr(body.addressLine2),
        city: readOptAddr(body.city),
        state: readOptAddr(body.state),
        zipCode: readOptAddr(body.zipCode),
        country: readOptAddr(body.country),
        isPlusOne: false,
        amount: Math.round(rawAmount * 100) / 100,
        refundedAmount: 0,
        status: 'CONFIRMED',
        coverFee: false,
        feeAmount: 0,
        date: dateStr,
        message:
          typeof body.message === 'string' && body.message.trim()
            ? body.message.trim()
            : null,
        thankYouStatus: normalizedStatus,
        thankYouSentAt: normalizedStatus === 'Sent' ? nowIso : null,
        thankYouEmailSentAt: null,
        thankYouNote:
          typeof body.thankYouNote === 'string' && body.thankYouNote.trim()
            ? body.thankYouNote.trim()
            : null,
        stripePaymentIntentId: null,
        stripeChargeId: null,
        transactionTimestamp: dateStr,
        confirmationEmailSentAt: null,
        alertEmailSentAt: null,
        reminderEmailSentAt: null,
        retailerOrderNumber: null,
        carrier: null,
        trackingNumber: null,
        registryItemId,
        invitationCodeId,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      draft.contributor.unshift(created);
      if (registryItemId) {
        recalculateRegistryItemTotals(draft, registryItemId);
      }
      pushAuditVersion(draft, 'Contributor', created.id, created);
      return toContributorDto(draft, created, { includeRelations: true });
    });

    return wrapMiddlewareJson(
      {
        success: true,
        item: createdItem,
      },
      { status: 201 },
    );
  }

  if (pathname === '/api/admin/thank-you-notes' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const statusParam = (searchParams.get('status') || 'all').trim().toLowerCase();
    const contributorStatusParam = (searchParams.get('contributorStatus') || 'CONFIRMED')
      .trim()
      .toUpperCase();
    const search = (searchParams.get('search') || '').trim().toLowerCase();
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
    const pageSize = Math.max(
      1,
      parseInt(searchParams.get('pageSize') || '50', 10) || 50,
    );

    const confirmedContributors = snapshot.contributor.filter(
      (c) => String(c.status || 'CONFIRMED').trim().toUpperCase() === 'CONFIRMED',
    );
    let sent = 0;
    let unsent = 0;
    let notNeeded = 0;
    for (const c of confirmedContributors) {
      const st = (c.thankYouStatus || 'Unsent')
        .trim()
        .toLowerCase()
        .replace(/_/g, ' ');
      if (st === 'sent') sent += 1;
      else if (st === 'not needed' || st === 'notneeded') notNeeded += 1;
      else unsent += 1;
    }
    const totalAll = confirmedContributors.length;
    const thanked = sent + notNeeded;
    const completionPercentage =
      totalAll > 0 ? Math.round((thanked / totalAll) * 100) : 0;

    const filtered = snapshot.contributor
      .filter((c) => {
        if (contributorStatusParam && contributorStatusParam !== 'ALL') {
          const lifecycle = String(c.status || 'CONFIRMED').trim().toUpperCase();
          if (lifecycle !== contributorStatusParam) return false;
        }
        if (statusParam && statusParam !== 'all') {
          const normalized = (c.thankYouStatus || 'Unsent')
            .trim()
            .toLowerCase()
            .replace(/_/g, ' ');
          const target = statusParam.replace(/_/g, ' ');
          if (normalized !== target) return false;
        }
        if (search) {
          const item = c.registryItemId
            ? snapshot.registryItem.find((r) => r.id === c.registryItemId)
            : null;
          const matchesName = c.name.toLowerCase().includes(search);
          const matchesItem = (item?.name ?? '').toLowerCase().includes(search);
          if (!matchesName && !matchesItem) return false;
        }
        return true;
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    const totalItems = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const items = filtered
      .slice((page - 1) * pageSize, page * pageSize)
      .map((c) => toContributorDto(snapshot, c, { includeRelations: true }));

    return wrapMiddlewareJson({
      success: true,
      items,
      metrics: {
        total: totalAll,
        sent,
        unsent,
        notNeeded,
        thanked,
        completionPercentage,
      },
      pagination: {
        page,
        pageSize,
        totalItems,
        totalPages,
      },
    });
  }

  if (pathname === '/api/admin/thank-you-notes/export' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const contributorStatusParam = (searchParams.get('contributorStatus') || 'CONFIRMED')
      .trim()
      .toUpperCase();
    const exportContributors = snapshot.contributor.filter((c) =>
      contributorStatusParam === 'ALL'
        ? true
        : String(c.status || 'CONFIRMED').trim().toUpperCase() === contributorStatusParam,
    );
    const csv = buildThankYouNotesCsv(
      exportContributors,
      snapshot.registryItem,
      snapshot.invitationCode,
    );
    return binaryResponse(csv, 'text/csv; charset=utf-8', {
      'Content-Disposition': 'attachment; filename="thank-you-notes.csv"',
    });
  }

  if (
    pathname === '/api/admin/thank-you-notes/export-labels' &&
    (method === 'GET' || method === 'POST')
  ) {
    const body = method === 'POST' ? await readJsonBody(request) : {};
    const rawSkipQuery = searchParams.get('skipUnaddressed');
    const skipUnaddressed =
      body.skipUnaddressed !== undefined
        ? Boolean(body.skipUnaddressed)
        : rawSkipQuery === null || rawSkipQuery.trim() === ''
          ? true
          : rawSkipQuery.trim().toLowerCase() !== 'false' && rawSkipQuery.trim() !== '0';
    const contributorStatusParam = (searchParams.get('contributorStatus') || 'CONFIRMED')
      .trim()
      .toUpperCase();
    const snapshot = store.getSnapshot();
    const lines: string[] = [];
    const seenInviteIds = new Set<string>();
    const seenAddresses = new Set<string>();
    for (const c of snapshot.contributor) {
      if (
        contributorStatusParam !== 'ALL' &&
        String(c.status || 'CONFIRMED').trim().toUpperCase() !== contributorStatusParam
      ) {
        continue;
      }
      const inv = c.invitationCodeId
        ? snapshot.invitationCode.find((i) => i.id === c.invitationCodeId)
        : null;
      const hasOwnAddress = Boolean(c.addressLine1 && c.addressLine1.trim());
      const resolvedParts = hasOwnAddress
        ? [c.addressLine1, c.addressLine2, c.city, c.state, c.zipCode].filter(Boolean)
        : inv && inv.addressLine1 && inv.addressLine1.trim()
          ? [inv.addressLine1, inv.addressLine2, inv.city, inv.state, inv.zipCode].filter(
            Boolean,
          )
          : [];
      if (resolvedParts.length === 0 && skipUnaddressed) {
        continue;
      }
      const inviteKey = (c.invitationCodeId || '').trim();
      const addrKey = resolvedParts
        .join(', ')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
      if ((inviteKey && seenInviteIds.has(inviteKey)) || (addrKey && seenAddresses.has(addrKey))) {
        continue;
      }
      if (inviteKey) seenInviteIds.add(inviteKey);
      if (addrKey) seenAddresses.add(addrKey);
      const addr = resolvedParts.length > 0 ? resolvedParts.join(', ') : 'Address pending';
      lines.push(`${c.name} — ${addr}`);
    }
    const pdf = buildSimplePdfBytes('Thank-You Mailing Labels', lines);
    return binaryResponse(pdf, 'application/pdf', {
      'Content-Disposition': 'attachment; filename="thank-you-labels.pdf"',
    });
  }

  if (
    pathname === '/api/admin/thank-you-notes/batch' &&
    (method === 'POST' || method === 'PUT' || method === 'PATCH')
  ) {
    const body = await readJsonBody(request);
    const idsRaw = body.ids ?? body.contributorIds ?? [];
    const ids = Array.isArray(idsRaw)
      ? idsRaw.filter((id): id is string => typeof id === 'string')
      : [];
    const nextStatus =
      typeof body.thankYouStatus === 'string'
        ? body.thankYouStatus
        : typeof body.status === 'string'
          ? body.status
          : 'Sent';

    const updatedItems = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const out: Array<Record<string, unknown>> = [];
      for (const id of ids) {
        const c = draft.contributor.find((item) => item.id === id);
        if (!c) continue;
        c.thankYouStatus = nextStatus;
        if (nextStatus === 'Sent') c.thankYouSentAt = nowIso;
        else if (nextStatus === 'Unsent') c.thankYouSentAt = null;
        if (typeof body.thankYouNote === 'string') {
          c.thankYouNote = body.thankYouNote;
        }
        c.updatedAt = nowIso;
        out.push(toContributorDto(draft, c, { includeRelations: true }));
      }
      return out;
    });

    return wrapMiddlewareJson({
      success: true,
      count: updatedItems.length,
      updatedCount: updatedItems.length,
      items: updatedItems,
    });
  }

  const thankYouSendEmailMatch = pathname.match(
    /^\/api\/admin\/thank-you-notes\/([^/]+)\/send-email$/,
  );
  if (thankYouSendEmailMatch && method === 'POST') {
    const id = decodeURIComponent(thankYouSendEmailMatch[1]).trim();
    if (!id) {
      return errorJson(400, 'Contributor ID is required');
    }
    const body = await readJsonBody(request);
    const mode =
      body.mode === 'test' || body.mode === 'send' ? body.mode : 'preview';
    const rawBody = typeof body.body === 'string' ? body.body.trim() : '';
    if (!rawBody) {
      return errorJson(400, 'Email message body is required.');
    }

    const snapshot = store.getSnapshot();
    const foundContributor = snapshot.contributor.find((c) => c.id === id);
    if (!foundContributor) {
      return errorJson(404, 'Contributor record not found');
    }

    const foundItem = foundContributor.registryItemId
      ? snapshot.registryItem.find((r) => r.id === foundContributor.registryItemId) ??
        null
      : null;
    const linkedGuest = foundContributor.invitationCodeId
      ? snapshot.invitationCode.find(
        (inv) => inv.id === foundContributor.invitationCodeId,
      ) ?? null
      : null;
    const config = getActiveAppConfig(snapshot);
    const p1 = config.partner1Name || config.brideName || 'Alex';
    const p2 = config.partner2Name || config.groomName || 'Taylor';

    const renderedText = substituteThankYouTemplateTokens(rawBody, {
      guestName: foundContributor.name,
      giftName: foundItem?.name || 'Wedding Gift',
      amount: foundContributor.amount,
    });
    const rawSubject =
      typeof body.subject === 'string' && body.subject.trim()
        ? body.subject.trim()
        : `Thank you from ${p1} & ${p2}!`;
    const safeSubject = rawSubject.replace(/[\r\n]+/g, ' ').trim();
    const overrideEmail =
      typeof body.recipientEmail === 'string' && body.recipientEmail.trim()
        ? body.recipientEmail.trim()
        : null;
    if (overrideEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(overrideEmail)) {
      return errorJson(400, 'Invalid recipient email address.');
    }
    const resolvedRecipient =
      overrideEmail || foundContributor.email || linkedGuest?.email || null;

    if (mode === 'preview') {
      return wrapMiddlewareJson({
        mode: 'preview',
        to: resolvedRecipient,
        testRecipient: config.contactEmail || null,
        subject: safeSubject,
        textBody: renderedText,
        htmlBody: formatThankYouEmailHtml(renderedText),
      });
    }

    if (mode === 'test') {
      const targetTestEmail =
        overrideEmail || config.contactEmail || 'couple-demo@example.org';
      return wrapMiddlewareJson({
        mode: 'test',
        to: targetTestEmail,
        subject: `[TEST] ${safeSubject}`,
        messageId: generateDemoId('demo-ty-test'),
      });
    }

    if (!resolvedRecipient) {
      return errorJson(
        400,
        'Contributor has no email address on file. Please provide a recipient email.',
      );
    }

    const sentResult = store.mutate((draft) => {
      const target = draft.contributor.find((c) => c.id === id);
      if (!target) return null;
      const nowIso = new Date().toISOString();
      if (overrideEmail && !target.email) {
        target.email = overrideEmail;
      }
      target.thankYouStatus = 'Sent';
      if (!target.thankYouSentAt) {
        target.thankYouSentAt = nowIso;
      }
      target.thankYouEmailSentAt = nowIso;
      target.thankYouNote = renderedText;
      target.updatedAt = nowIso;
      pushAuditVersion(draft, 'Contributor', target.id, target);
      return {
        mode: 'send' as const,
        to: resolvedRecipient,
        subject: safeSubject,
        messageId: generateDemoId('demo-ty-send'),
        thankYouStatus: target.thankYouStatus,
        thankYouSentAt: target.thankYouSentAt,
        thankYouEmailSentAt: target.thankYouEmailSentAt,
      };
    });

    if (!sentResult) {
      return errorJson(404, 'Contributor record not found');
    }
    return wrapMiddlewareJson(sentResult);
  }

  const thankYouIdMatch = pathname.match(/^\/api\/admin\/thank-you-notes\/([^/]+)$/);
  if (thankYouIdMatch && (method === 'PUT' || method === 'PATCH')) {
    const id = decodeURIComponent(thankYouIdMatch[1]);
    const body = await readJsonBody(request);
    const updated = store.mutate((draft) => {
      const c = draft.contributor.find((item) => item.id === id);
      if (!c) return null;
      const nowIso = new Date().toISOString();
      if (typeof body.thankYouStatus === 'string') {
        c.thankYouStatus = body.thankYouStatus;
        if (body.thankYouStatus === 'Sent' && body.thankYouSentAt === undefined) {
          c.thankYouSentAt = nowIso;
        } else if (
          body.thankYouStatus === 'Unsent' &&
          body.thankYouSentAt === undefined
        ) {
          c.thankYouSentAt = null;
        }
      }
      if (body.thankYouSentAt !== undefined) {
        c.thankYouSentAt =
          typeof body.thankYouSentAt === 'string' ? body.thankYouSentAt : null;
      }
      if (body.thankYouNote !== undefined) {
        c.thankYouNote =
          typeof body.thankYouNote === 'string' ? body.thankYouNote : null;
      }
      if (body.invitationCodeId !== undefined) {
        c.invitationCodeId =
          typeof body.invitationCodeId === 'string' && body.invitationCodeId.trim()
            ? body.invitationCodeId.trim()
            : null;
      }
      const addressKeys = [
        'addressLine1',
        'addressLine2',
        'city',
        'state',
        'zipCode',
        'country',
      ] as const;
      for (const key of addressKeys) {
        if (body[key] !== undefined) {
          c[key] =
            typeof body[key] === 'string' && body[key].trim()
              ? body[key].trim()
              : null;
        }
      }
      if (body.syncAddressToGuest === true && c.invitationCodeId) {
        const linkedGuest = draft.invitationCode.find(
          (inv) => inv.id === c.invitationCodeId,
        );
        if (linkedGuest) {
          linkedGuest.addressLine1 = c.addressLine1;
          linkedGuest.addressLine2 = c.addressLine2;
          linkedGuest.city = c.city;
          linkedGuest.state = c.state;
          linkedGuest.zipCode = c.zipCode;
          linkedGuest.country = c.country;
          linkedGuest.updatedAt = nowIso;
          pushAuditVersion(draft, 'InvitationCode', linkedGuest.id, linkedGuest);
        }
      }
      c.updatedAt = nowIso;
      pushAuditVersion(draft, 'Contributor', c.id, c);
      return toContributorDto(draft, c, { includeRelations: true });
    });

    if (!updated) {
      return errorJson(404, 'Contributor thank-you record not found');
    }
    return wrapMiddlewareJson({
      success: true,
      ...updated,
      data: updated,
    });
  }

  const contribActionMatch = pathname.match(
    /^\/api\/admin\/contributors\/([^/]+)\/action$/,
  );
  if (contribActionMatch && method === 'POST') {
    const contributorId = decodeURIComponent(contribActionMatch[1]);
    const body = await readJsonBody(request);
    const action = typeof body.action === 'string' ? body.action : 'confirm';

    const result = store.mutate((draft) => {
      const contributor = draft.contributor.find((c) => c.id === contributorId);
      if (!contributor) return null;
      const nowIso = new Date().toISOString();
      let changed = false;

      if (action === 'confirm') {
        changed = contributor.status !== 'CONFIRMED';
        contributor.status = 'CONFIRMED';
      } else if (action === 'remind') {
        changed = true;
        contributor.reminderEmailSentAt = nowIso;
      } else if (action === 'refund') {
        changed = contributor.status !== 'REFUNDED';
        contributor.status = 'REFUNDED';
        contributor.refundedAmount = contributor.amount;
        if (
          (contributor.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent'
        ) {
          contributor.thankYouStatus = 'Not Needed';
        }
      } else {
        changed = contributor.status !== 'CANCELLED';
        contributor.status = 'CANCELLED';
        if (
          (contributor.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent'
        ) {
          contributor.thankYouStatus = 'Not Needed';
        }
      }

      contributor.updatedAt = nowIso;
      const item = contributor.registryItemId
        ? recalculateRegistryItemTotals(draft, contributor.registryItemId)
        : null;
      pushAuditVersion(draft, 'Contributor', contributor.id, contributor);

      return {
        action,
        changed,
        contributor: {
          id: contributor.id,
          status: contributor.status,
          refundedAmount: contributor.refundedAmount,
          reminderEmailSentAt: contributor.reminderEmailSentAt,
        },
        item: item ? toRegistryItemDto(draft, item) : null,
      };
    });

    if (!result) {
      return errorJson(404, 'Contributor not found');
    }
    return wrapMiddlewareJson(result);
  }

  const contributorIdMatch = pathname.match(/^\/api\/admin\/contributors\/([^/]+)$/);
  if (contributorIdMatch) {
    const contributorId = decodeURIComponent(contributorIdMatch[1]).trim();
    if (!contributorId) {
      return errorJson(400, 'Contributor ID is required');
    }

    if (method === 'PATCH' || method === 'PUT') {
      const body = await readJsonBody(request);
      const confirmVerifiedPayment = body.confirmVerifiedPayment === true;
      const updated = store.mutate((draft) => {
        const contributor = draft.contributor.find((c) => c.id === contributorId);
        if (!contributor) {
          return { kind: 'not_found' as const };
        }
        const hasVerifiedPayment = Boolean(
          contributor.stripePaymentIntentId || contributor.stripeChargeId,
        );
        if (hasVerifiedPayment && !confirmVerifiedPayment) {
          return {
            kind: 'conflict' as const,
            message:
              'Explicit admin confirmation is required before editing a verified Stripe contribution.',
          };
        }
        const nowIso = new Date().toISOString();

        if (typeof body.name === 'string' && body.name.trim()) {
          contributor.name = body.name.trim();
        }
        if (body.email !== undefined) {
          contributor.email =
            typeof body.email === 'string' && body.email.trim()
              ? body.email.trim()
              : null;
        }
        if (typeof body.amount === 'number' && Number.isFinite(body.amount) && body.amount >= 0) {
          contributor.amount = Math.round(body.amount * 100) / 100;
        }
        if (
          body.status === 'RESERVED' ||
          body.status === 'CONFIRMED' ||
          body.status === 'CANCELLED' ||
          body.status === 'REFUNDED'
        ) {
          contributor.status = body.status;
          if (
            (body.status === 'CANCELLED' || body.status === 'REFUNDED') &&
            (contributor.thankYouStatus || 'Unsent').trim().toLowerCase() === 'unsent'
          ) {
            contributor.thankYouStatus = 'Not Needed';
          }
        }
        if (body.message !== undefined) {
          contributor.message =
            typeof body.message === 'string' && body.message.trim()
              ? body.message.trim()
              : null;
        }
        contributor.updatedAt = nowIso;
        const item = contributor.registryItemId
          ? recalculateRegistryItemTotals(draft, contributor.registryItemId)
          : null;
        pushAuditVersion(draft, 'Contributor', contributor.id, contributor);
        return {
          kind: 'ok' as const,
          payload: {
            contributor: toContributorDto(draft, contributor),
            item: item ? toRegistryItemDto(draft, item) : null,
          },
        };
      });

      if (updated.kind === 'not_found') {
        return errorJson(404, 'Contribution record not found.');
      }
      if (updated.kind === 'conflict') {
        return errorJson(409, updated.message);
      }
      return wrapMiddlewareJson(updated.payload);
    }

    if (method === 'DELETE') {
      const body = await readJsonBody(request);
      const confirmVerifiedPayment =
        'confirmVerifiedPayment' in body
          ? body.confirmVerifiedPayment === true
          : searchParams.get('confirmVerifiedPayment') === 'true';

      const deleted = store.mutate((draft) => {
        const idx = draft.contributor.findIndex((c) => c.id === contributorId);
        if (idx < 0) {
          return { kind: 'not_found' as const };
        }
        const target = draft.contributor[idx];
        const hasVerifiedPayment = Boolean(
          target.stripePaymentIntentId || target.stripeChargeId,
        );
        if (hasVerifiedPayment && !confirmVerifiedPayment) {
          return {
            kind: 'conflict' as const,
            message:
              'Explicit admin confirmation is required before deleting a verified Stripe contribution.',
          };
        }

        const [removed] = draft.contributor.splice(idx, 1);
        const item = removed.registryItemId
          ? recalculateRegistryItemTotals(draft, removed.registryItemId)
          : null;
        pushAuditVersion(draft, 'Contributor', contributorId, {
          deleted: true,
          previous: removed,
        });
        return {
          kind: 'ok' as const,
          payload: {
            deletedId: contributorId,
            item: item ? toRegistryItemDto(draft, item) : null,
          },
        };
      });

      if (deleted.kind === 'not_found') {
        return errorJson(404, 'Contribution record not found.');
      }
      if (deleted.kind === 'conflict') {
        return errorJson(409, deleted.message);
      }
      return wrapMiddlewareJson(deleted.payload);
    }
  }

  return null;
}
