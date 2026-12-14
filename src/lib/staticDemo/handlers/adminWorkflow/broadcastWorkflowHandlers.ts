import {
  getActiveAppConfig,
  getOrderedDemoHouseholdMembers,
} from '../../dtoMappers';
import {
  errorJson,
  generateDemoId,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import type {
  DemoBroadcastMessageRecord,
  DemoBroadcastRecipientRecord,
  NormalizedDemoRequest,
  StaticDemoStore,
} from '../../types';

function interpolateBroadcastTemplate(
  template: string,
  guest: { guestName: string; code: string; householdName: string | null },
  partner1Name: string,
  partner2Name: string,
  baseUrl: string,
): string {
  return template
    .replace(/\{\{\s*guestName\s*\}\}/g, guest.guestName)
    .replace(/\{\{\s*code\s*\}\}/g, guest.code)
    .replace(/\{\{\s*householdName\s*\}\}/g, guest.householdName || guest.guestName)
    .replace(/\{\{\s*partner1Name\s*\}\}/g, partner1Name)
    .replace(/\{\{\s*partner2Name\s*\}\}/g, partner2Name)
    .replace(/\{\{\s*baseUrl\s*\}\}/g, baseUrl);
}

export async function handleBroadcastWorkflowRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  // --- Broadcasts & Cron ---
  if (pathname === '/api/admin/broadcast/history' && method === 'GET') {
    let limit = 50;
    if (searchParams.has('limit')) {
      const rawLimit = searchParams.get('limit');
      if (rawLimit === null || rawLimit.trim() === '' || !/^-?\d+$/.test(rawLimit.trim())) {
        return errorJson(400, 'Invalid limit parameter');
      }
      const parsedLimit = parseInt(rawLimit.trim(), 10);
      if (parsedLimit <= 0) {
        return errorJson(400, 'Invalid limit parameter');
      }
      limit = Math.min(parsedLimit, 100);
    }

    let page = 1;
    if (searchParams.has('page')) {
      const rawPage = searchParams.get('page');
      if (rawPage === null || rawPage.trim() === '' || !/^-?\d+$/.test(rawPage.trim())) {
        return errorJson(400, 'Invalid page parameter');
      }
      const parsedPage = parseInt(rawPage.trim(), 10);
      if (parsedPage < 1) {
        return errorJson(400, 'Invalid page parameter');
      }
      page = parsedPage;
    }

    const snapshot = store.getSnapshot();
    const sorted = [...snapshot.broadcastMessage]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((msg) => ({
        ...msg,
        recipients: snapshot.broadcastRecipient.filter(
          (r) => r.broadcastId === msg.id,
        ),
      }));
    const total = sorted.length;
    const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;
    const paged = sorted.slice((page - 1) * limit, page * limit);

    const headers: Record<string, string> = {
      'X-Total-Count': String(total),
      'X-Page': String(page),
      'X-Limit': String(limit),
      'X-Total-Pages': String(totalPages),
      'X-Per-Page': String(limit),
      'X-Current-Page': String(page),
      'X-Has-Next-Page': String(page < totalPages),
      'X-Has-Prev-Page': String(page > 1),
      'Access-Control-Expose-Headers':
        'X-Total-Count, X-Page, X-Limit, X-Total-Pages, X-Per-Page, X-Current-Page, X-Has-Next-Page, X-Has-Prev-Page, X-Next-Cursor',
    };
    const lastEntry = paged[paged.length - 1];
    if (lastEntry && (paged.length === limit || page < totalPages)) {
      headers['X-Next-Cursor'] = lastEntry.id;
    }

    return wrapMiddlewareJson(paged, { headers });
  }

  if (pathname === '/api/admin/broadcast/preview' && method === 'POST') {
    const body = await readJsonBody(request);
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    const sampleGuest = snapshot.invitationCode[0] ?? {
      guestName: 'Jordan & Casey',
      code: 'DEMO2026',
      householdName: 'Jordan Household',
    };
    const rawSubject =
      typeof body.subject === 'string'
        ? body.subject
        : `Update from ${config.partner1Name} & ${config.partner2Name}`;
    const rawBody = typeof body.body === 'string' ? body.body : '';
    const renderedSubject = interpolateBroadcastTemplate(
      rawSubject,
      sampleGuest,
      config.partner1Name,
      config.partner2Name,
      config.baseUrl,
    );
    const renderedBody = interpolateBroadcastTemplate(
      rawBody,
      sampleGuest,
      config.partner1Name,
      config.partner2Name,
      config.baseUrl,
    );

    const rawFilters =
      body.targetFilters &&
      typeof body.targetFilters === 'object' &&
      !Array.isArray(body.targetFilters)
        ? (body.targetFilters as Record<string, unknown>)
        : null;
    const requestedTags = Array.isArray(rawFilters?.partyTags)
      ? rawFilters.partyTags
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.trim().toLowerCase())
      : [];
    const explicitlyTargetsAddressCollection =
      requestedTags.includes('address-collection');
    const eligibleBroadcastGuests = snapshot.invitationCode.filter(
      (g) =>
        explicitlyTargetsAddressCollection ||
        !g.partyTags.some(
          (tag) => tag.trim().toLowerCase() === 'address-collection',
        ),
    );

    const matchedContacts: Array<{
      id: string;
      guestName: string;
      email: string | null;
      code: string;
    }> = [];
    const seenEmails = new Set<string>();
    for (const g of eligibleBroadcastGuests) {
      if (g.email) seenEmails.add(g.email.trim().toLowerCase());
      matchedContacts.push({
        id: g.id,
        guestName: g.guestName,
        email: g.email,
        code: g.code,
      });
      const secondaryAdults = getOrderedDemoHouseholdMembers(snapshot, g).filter(
        (m) => m.role !== 'CHILD' && m.role !== 'PRIMARY' && Boolean(m.email?.trim()),
      );
      for (const sm of secondaryAdults) {
        const lower = sm.email!.trim().toLowerCase();
        if (seenEmails.has(lower)) continue;
        seenEmails.add(lower);
        matchedContacts.push({
          id: sm.id,
          guestName: sm.fullName,
          email: sm.email,
          code: g.code,
        });
      }
    }

    return wrapMiddlewareJson({
      subject: renderedSubject,
      body: renderedBody,
      html: `<div style="font-family:sans-serif;line-height:1.5">${renderedBody.replace(/\n/g, '<br/>')}</div>`,
      recipientCount: matchedContacts.length,
      matchedGuests: matchedContacts,
    });
  }

  if (
    (pathname === '/api/admin/broadcast/send' || pathname === '/api/admin/broadcast') &&
    method === 'POST'
  ) {
    const body = await readJsonBody(request);
    const channel: 'EMAIL' | 'SMS' = body.channel === 'SMS' ? 'SMS' : 'EMAIL';
    const subject =
      typeof body.subject === 'string' && body.subject.trim()
        ? body.subject.trim()
        : null;
    const msgBody =
      typeof body.body === 'string' && body.body.trim()
        ? body.body.trim()
        : 'Wedding broadcast message';
    const scheduledFor =
      typeof body.scheduledFor === 'string' && body.scheduledFor.trim()
        ? body.scheduledFor.trim()
        : null;

    const created = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const isFuture =
        Boolean(scheduledFor) &&
        Date.parse(scheduledFor!) > Date.now() + 30_000;
      const broadcastId = generateDemoId('broadcast');
      const guests = draft.invitationCode;
      const msg: DemoBroadcastMessageRecord = {
        id: broadcastId,
        channel,
        subject,
        body: msgBody,
        targetFilters:
          body.targetFilters && typeof body.targetFilters === 'object'
            ? (body.targetFilters as Record<string, unknown>)
            : {},
        status: isFuture ? 'SCHEDULED' : 'SENT',
        totalRecipients: guests.length,
        sentCount: isFuture ? 0 : guests.length,
        failedCount: 0,
        scheduledFor: isFuture ? scheduledFor : null,
        sentAt: isFuture ? null : nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      draft.broadcastMessage.unshift(msg);
      const recipients: DemoBroadcastRecipientRecord[] = [];
      const seenDestinations = new Set<string>();
      guests.forEach((g, idx) => {
        const primaryDest =
          channel === 'SMS'
            ? (g.extraFields && typeof g.extraFields.phone === 'string'
              ? g.extraFields.phone
              : `+1555010${String(idx + 1).padStart(4, '0')}`)
            : g.email || `guest${idx + 1}@example.org`;
        seenDestinations.add(primaryDest.trim().toLowerCase());
        recipients.push({
          id: generateDemoId(`brecip-${idx}`),
          broadcastId,
          invitationCodeId: g.id,
          guestName: g.guestName,
          destination: primaryDest,
          status: isFuture ? 'PENDING' : 'SENT',
          error: null,
          sentAt: isFuture ? null : nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        const secondaryAdults = getOrderedDemoHouseholdMembers(draft, g).filter(
          (m) => m.role !== 'CHILD' && m.role !== 'PRIMARY',
        );
        secondaryAdults.forEach((sm, sIdx) => {
          const secDest =
            channel === 'SMS' ? (sm.phone?.trim() || '') : (sm.email?.trim() || '');
          if (!secDest) return;
          const lower = secDest.toLowerCase();
          if (seenDestinations.has(lower)) return;
          seenDestinations.add(lower);
          recipients.push({
            id: generateDemoId(`brecip-${idx}-sec-${sIdx}`),
            broadcastId,
            invitationCodeId: g.id,
            guestName: sm.fullName,
            destination: secDest,
            status: isFuture ? 'PENDING' : 'SENT',
            error: null,
            sentAt: isFuture ? null : nowIso,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        });
      });
      msg.totalRecipients = recipients.length;
      msg.sentCount = isFuture ? 0 : recipients.length;
      draft.broadcastRecipient.unshift(...recipients);
      return { ...msg, recipients };
    });

    return wrapMiddlewareJson(created, { status: 201 });
  }

  if (pathname === '/api/admin/broadcast/test-send' && method === 'POST') {
    const body = await readJsonBody(request);
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    return wrapMiddlewareJson({
      success: true,
      channel: body.channel === 'SMS' ? 'SMS' : 'EMAIL',
      destination:
        typeof body.destination === 'string' && body.destination.trim()
          ? body.destination.trim()
          : config.contactEmail,
      subject:
        typeof body.subject === 'string' ? body.subject : 'Test Broadcast',
      body: typeof body.body === 'string' ? body.body : '',
    });
  }

  if (pathname === '/api/admin/broadcast/test-connection' && method === 'POST') {
    return wrapMiddlewareJson({
      success: true,
      ok: true,
      provider: 'static-demo',
      message: 'Demo messaging connection verified locally.',
    });
  }

  if (pathname === '/api/admin/broadcast/retry' && method === 'POST') {
    const body = await readJsonBody(request);
    const broadcastId =
      typeof body.broadcastId === 'string' ? body.broadcastId : '';
    const recipientIds = Array.isArray(body.recipientIds)
      ? body.recipientIds.filter((id): id is string => typeof id === 'string' && Boolean(id))
      : [];
    const hasExplicitRecipients = recipientIds.length > 0;
    const outcome = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const msg = draft.broadcastMessage.find((m) => m.id === broadcastId);
      let attemptedCount = 0;
      let sentCount = 0;
      let failedCount = 0;
      let missingContactCount = 0;
      for (const r of draft.broadcastRecipient) {
        if (r.broadcastId !== broadcastId) continue;
        const shouldRetry = hasExplicitRecipients
          ? recipientIds.includes(r.id)
          : r.status === 'FAILED' || r.status === 'PENDING';
        if (!shouldRetry) continue;
        attemptedCount += 1;
        const guest = r.invitationCodeId
          ? draft.invitationCode.find((g) => g.id === r.invitationCodeId)
          : null;
        const liveDest =
          msg?.channel === 'SMS'
            ? (guest?.extraFields && typeof guest.extraFields.phone === 'string' && guest.extraFields.phone.trim()) ||
              (r.destination && r.destination !== 'Missing Contact Info' ? r.destination : '')
            : (guest?.email?.trim()) ||
              (r.destination && r.destination !== 'Missing Contact Info' ? r.destination : '');
        if (!liveDest) {
          r.destination = 'Missing Contact Info';
          r.status = 'FAILED';
          r.error = msg?.channel === 'SMS' ? 'Missing phone number' : 'Missing email address';
          r.updatedAt = nowIso;
          failedCount += 1;
          missingContactCount += 1;
        } else {
          r.destination = liveDest;
          r.status = 'SENT';
          r.sentAt = nowIso;
          r.error = null;
          r.updatedAt = nowIso;
          sentCount += 1;
        }
      }
      if (msg) {
        const recipients = draft.broadcastRecipient.filter((r) => r.broadcastId === broadcastId);
        const totalSent = recipients.filter((r) => r.status === 'SENT' || r.status === 'VIEWED').length;
        const totalFailed = recipients.filter((r) => r.status === 'FAILED').length;
        msg.status = totalFailed === 0 ? 'SENT' : totalSent > 0 ? 'PARTIALLY_SENT' : 'FAILED';
        msg.failedCount = totalFailed;
        msg.sentCount = totalSent;
        msg.sentAt = msg.sentAt || nowIso;
        msg.updatedAt = nowIso;
      }
      return {
        msg: msg ? { ...msg } : null,
        retrySummary: {
          attemptedCount,
          sentCount,
          failedCount,
          missingContactCount,
        },
      };
    });
    return wrapMiddlewareJson({
      ...(outcome.msg ?? {}),
      success: true,
      retriedCount: outcome.retrySummary.attemptedCount,
      sentCount: outcome.msg?.sentCount ?? outcome.retrySummary.sentCount,
      retrySummary: outcome.retrySummary,
    });
  }

  const broadcastSchedMatch = pathname.match(
    /^\/api\/admin\/broadcast\/schedule\/([^/]+)$/,
  );
  if (broadcastSchedMatch) {
    const id = decodeURIComponent(broadcastSchedMatch[1]);
    if (method === 'DELETE') {
      store.mutate((draft) => {
        const msg = draft.broadcastMessage.find((m) => m.id === id);
        if (msg) {
          msg.status = 'CANCELLED';
          msg.updatedAt = new Date().toISOString();
        }
      });
      return wrapMiddlewareJson({ id, status: 'CANCELLED', cancelled: true });
    }
    if (method === 'PATCH' || method === 'PUT') {
      const body = await readJsonBody(request);
      const updated = store.mutate((draft) => {
        const msg = draft.broadcastMessage.find((m) => m.id === id);
        if (!msg) return null;
        if (typeof body.scheduledFor === 'string') {
          msg.scheduledFor = body.scheduledFor;
        }
        msg.updatedAt = new Date().toISOString();
        return { ...msg };
      });
      return updated
        ? wrapMiddlewareJson(updated)
        : errorJson(404, 'Scheduled broadcast not found');
    }
  }

  const broadcastDetailMatch = pathname.match(/^\/api\/admin\/broadcast\/([^/]+)$/);
  if (broadcastDetailMatch && method === 'GET') {
    const id = decodeURIComponent(broadcastDetailMatch[1]).trim();
    if (!id) {
      return errorJson(400, 'Broadcast ID is required.');
    }

    let limit = 50;
    if (searchParams.has('limit')) {
      const rawLimit = searchParams.get('limit');
      if (rawLimit === null || rawLimit.trim() === '' || !/^-?\d+$/.test(rawLimit.trim())) {
        return errorJson(400, 'Invalid limit parameter');
      }
      const parsedLimit = parseInt(rawLimit.trim(), 10);
      if (parsedLimit <= 0) {
        return errorJson(400, 'Invalid limit parameter');
      }
      limit = Math.min(parsedLimit, 100);
    }

    const MAX_PG_INT32 = 2147483647;
    let page = 1;
    if (searchParams.has('page')) {
      const rawPage = searchParams.get('page');
      if (rawPage === null || rawPage.trim() === '' || !/^-?\d+$/.test(rawPage.trim())) {
        return errorJson(400, 'Invalid page parameter');
      }
      const parsedPage = parseInt(rawPage.trim(), 10);
      if (
        !Number.isSafeInteger(parsedPage) ||
        parsedPage < 1 ||
        (parsedPage - 1) * limit > MAX_PG_INT32
      ) {
        return errorJson(400, 'Invalid page parameter');
      }
      page = parsedPage;
    }

    const validStatuses = new Set(['PENDING', 'SENT', 'FAILED', 'VIEWED']);
    let statusFilter: string | undefined;
    if (searchParams.has('status')) {
      const rawStatus = searchParams.get('status')?.trim();
      if (!rawStatus || !validStatuses.has(rawStatus)) {
        return errorJson(400, 'Invalid status parameter');
      }
      statusFilter = rawStatus;
    }

    const snapshot = store.getSnapshot();
    const msg = snapshot.broadcastMessage.find((m) => m.id === id);
    if (!msg) {
      return errorJson(404, 'Broadcast message not found.');
    }

    const allRecipients = snapshot.broadcastRecipient.filter((r) => r.broadcastId === msg.id);
    const viewedCount = allRecipients.filter((r) => r.status === 'VIEWED').length;
    const pendingCount = allRecipients.filter((r) => r.status === 'PENDING').length;
    const failedCount =
      allRecipients.length > 0
        ? allRecipients.filter((r) => r.status === 'FAILED').length
        : msg.failedCount;

    const filteredRecipients = (
      statusFilter ? allRecipients.filter((r) => r.status === statusFilter) : allRecipients
    ).slice().sort((a, b) => {
      const statusCmp = a.status.localeCompare(b.status);
      if (statusCmp !== 0) return statusCmp;
      const nameCmp = a.guestName.localeCompare(b.guestName);
      if (nameCmp !== 0) return nameCmp;
      return a.createdAt.localeCompare(b.createdAt);
    });

    const total = filteredRecipients.length;
    const totalPages = total > 0 ? Math.ceil(total / limit) : 0;
    const slicedRecipients = filteredRecipients
      .slice((page - 1) * limit, page * limit)
      .map((r) => ({
        id: r.id,
        guestName: r.guestName,
        destination: r.destination,
        status: r.status,
        error: r.error,
      }));

    const headers: Record<string, string> = {
      'X-Total-Count': String(total),
      'X-Page': String(page),
      'X-Limit': String(limit),
      'X-Total-Pages': String(totalPages),
      'X-Per-Page': String(limit),
      'X-Current-Page': String(page),
      'X-Has-Next-Page': String(page < totalPages),
      'X-Has-Prev-Page': String(page > 1),
      'Access-Control-Expose-Headers':
        'X-Total-Count, X-Page, X-Limit, X-Total-Pages, X-Per-Page, X-Current-Page, X-Has-Next-Page, X-Has-Prev-Page',
    };

    return wrapMiddlewareJson(
      {
        ...msg,
        failedCount,
        viewedCount,
        pendingCount,
        recipientsPagination: {
          page,
          limit,
          total,
          totalPages,
        },
        recipients: slicedRecipients,
      },
      { headers },
    );
  }

  if (pathname === '/api/cron/broadcasts' && (method === 'GET' || method === 'POST')) {
    const processed = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      let count = 0;
      for (const msg of draft.broadcastMessage) {
        if (msg.status === 'SCHEDULED') {
          msg.status = 'SENT';
          msg.sentCount = msg.totalRecipients;
          msg.sentAt = nowIso;
          msg.updatedAt = nowIso;
          count += 1;
        }
      }
      return count;
    });
    return wrapMiddlewareJson({ processed });
  }

  return null;
}
