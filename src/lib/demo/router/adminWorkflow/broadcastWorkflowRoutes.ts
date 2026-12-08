import {
  buildDemoHouseholdMembersForGuest,
  type DemoBroadcastRecipientRecord,
  type DemoBroadcastRecord,
} from '../../demoSeed';
import {
  getActiveArchetypeDataset,
  getEffectiveDemoSettings,
  mutateActiveDataset,
  recordDemoAuditVersion,
} from '../../demoStore';
import {
  type DemoRouteContext,
  buildPaginationHeaders,
  jsonResponse,
  nextDemoId,
  parseJsonBody,
} from '../http';
import { isDemoAddressCollectionOnly } from './shared';

function toBroadcastHistoryDto(msg: DemoBroadcastRecord) {
  return {
    id: msg.id,
    channel: msg.channel,
    subject: msg.subject,
    body: msg.body,
    audienceLabel: msg.audienceLabel,
    status: msg.status,
    totalRecipients: msg.recipientCount,
    recipientCount: msg.recipientCount,
    sentCount: msg.sentCount,
    failedCount: msg.failedCount,
    viewedCount: msg.viewedCount,
    scheduledFor: msg.scheduledAt,
    scheduledAt: msg.scheduledAt,
    sentAt: msg.sentAt,
    createdBy: msg.createdBy,
    createdAt: msg.createdAt,
    updatedAt: msg.updatedAt,
    recipients: msg.recipients.map((r) => ({
      id: r.id,
      broadcastId: r.broadcastId,
      invitationCodeId: r.invitationCodeId,
      guestName: r.recipientName,
      recipientName: r.recipientName,
      destination: r.recipientEmail,
      recipientEmail: r.recipientEmail,
      channel: r.channel,
      status: r.status,
      error: r.errorMessage,
      sentAt: r.sentAt,
      viewedAt: r.viewedAt,
      createdAt: msg.createdAt,
      updatedAt: msg.updatedAt,
    })),
  };
}

function interpolateBroadcastTemplate(
  template: string,
  guest: { guestName: string; code: string; householdName?: string | null },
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

export async function handleDemoBroadcastWorkflowRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  // 8. Broadcast History, Preview, Send, Retry, Schedule & Cron (Zero External Calls)
  if (path === '/api/admin/broadcast/history' && method === 'GET') {
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const limit = Math.min(
      100,
      Math.max(1, parseInt(url.searchParams.get('limit') || '50', 10) || 50),
    );
    const all = getActiveArchetypeDataset()
      .broadcastMessages.slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(toBroadcastHistoryDto);
    const total = all.length;
    const paged = all.slice((page - 1) * limit, page * limit);
    return jsonResponse(
      { success: true, data: paged },
      200,
      buildPaginationHeaders(total, page, limit),
    );
  }

  if (path === '/api/admin/broadcast/preview' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const dataset = getActiveArchetypeDataset();
    const settings = getEffectiveDemoSettings();
    const p1 = String(settings.partner1Name || 'Alex');
    const p2 = String(settings.partner2Name || 'Taylor');
    const baseUrl = String(settings.baseUrl || url.origin);
    const sampleGuest = dataset.guests[0] ?? {
      guestName: 'Jordan & Casey',
      code: 'DEMO2026',
      householdName: 'Jordan Household',
    };
    const rawSubject =
      typeof body.subject === 'string' && body.subject
        ? body.subject
        : `Update from ${p1} & ${p2}`;
    const rawBody = typeof body.body === 'string' ? body.body : '';
    const renderedSubject = interpolateBroadcastTemplate(rawSubject, sampleGuest, p1, p2, baseUrl);
    const renderedBody = interpolateBroadcastTemplate(rawBody, sampleGuest, p1, p2, baseUrl);

    const eligibleGuests = dataset.guests.filter(
      (g) => !isDemoAddressCollectionOnly(g.partyTags),
    );
    const expandedContacts = eligibleGuests.flatMap((g) => {
      const adultMembers = buildDemoHouseholdMembersForGuest(g).filter(
        (m) => m.role !== 'CHILD' && Boolean(m.email?.trim()),
      );
      if (adultMembers.length === 0) {
        return [{ id: g.id, guestName: g.guestName, email: g.email ?? null, code: g.code }];
      }
      const seenEmails = new Set<string>();
      const rows: Array<{ id: string; guestName: string; email: string | null; code: string }> = [];
      for (const m of adultMembers) {
        const lower = m.email!.trim().toLowerCase();
        if (seenEmails.has(lower)) continue;
        seenEmails.add(lower);
        rows.push({
          id: g.id,
          guestName: m.fullName,
          email: m.email!.trim(),
          code: g.code,
        });
      }
      return rows;
    });
    const payload = {
      subject: renderedSubject,
      body: renderedBody,
      html: `<div style="font-family:sans-serif;line-height:1.5">${renderedBody.replace(/\n/g, '<br/>')}</div>`,
      recipientCount: expandedContacts.length,
      matchedCount: eligibleGuests.length,
      missingContactCount: eligibleGuests.filter((g) => {
        if (g.email?.trim()) return false;
        return !buildDemoHouseholdMembersForGuest(g).some(
          (m) => m.role !== 'CHILD' && Boolean(m.email?.trim()),
        );
      }).length,
      matchedGuests: expandedContacts,
    };
    return jsonResponse({ success: true, ...payload, data: payload });
  }

  if (
    (path === '/api/admin/broadcast/send' || path === '/api/admin/broadcast') &&
    method === 'POST'
  ) {
    const body = await parseJsonBody(init, rawInput);
    const channel: 'EMAIL' | 'SMS' = body.channel === 'SMS' ? 'SMS' : 'EMAIL';
    const subject =
      typeof body.subject === 'string' && body.subject.trim()
        ? body.subject.trim()
        : 'Wedding Weekend Update';
    const messageBody =
      typeof body.body === 'string' && body.body.trim()
        ? body.body.trim()
        : 'We look forward to celebrating with you!';
    const scheduledFor =
      typeof body.scheduledFor === 'string' && body.scheduledFor.trim()
        ? body.scheduledFor.trim()
        : null;
    const isScheduled =
      Boolean(scheduledFor) && Date.parse(scheduledFor!) > Date.now() + 30_000;

    const nowIso = new Date().toISOString();
    const broadcastId = nextDemoId('demo-broadcast');
    let createdDto: ReturnType<typeof toBroadcastHistoryDto> | null = null;

    mutateActiveDataset((current) => {
      const eligibleGuests = current.guests.filter(
        (g) => !isDemoAddressCollectionOnly(g.partyTags),
      );
      const recipients: DemoBroadcastRecipientRecord[] = [];
      eligibleGuests.forEach((g, gIdx) => {
        const adultMembers = buildDemoHouseholdMembersForGuest(g).filter(
          (m) => m.role !== 'CHILD',
        );
        const seenDest = new Set<string>();
        adultMembers.forEach((m, mIdx) => {
          const dest =
            channel === 'SMS'
              ? m.phone?.trim()
              : m.email?.trim() || (mIdx === 0 ? g.email || `guest-${gIdx + 1}@example.com` : '');
          if (!dest) return;
          const lower = dest.toLowerCase();
          if (seenDest.has(lower)) return;
          seenDest.add(lower);
          recipients.push({
            id: `${broadcastId}-rcpt-${recipients.length + 1}`,
            broadcastId,
            invitationCodeId: g.id,
            recipientName: m.fullName || g.guestName,
            recipientEmail: channel === 'EMAIL' ? dest : null,
            ...(channel === 'SMS' ? { recipientPhone: dest } : {}),
            channel,
            status: isScheduled ? 'PENDING' : 'SENT',
            sentAt: isScheduled ? null : nowIso,
            viewedAt: null,
            errorMessage: null,
          });
        });
      });

      const record: DemoBroadcastRecord = {
        id: broadcastId,
        subject,
        body: messageBody,
        channel,
        status: isScheduled ? 'SCHEDULED' : 'SENT',
        audienceLabel: 'All Invited Households',
        recipientCount: recipients.length,
        sentCount: isScheduled ? 0 : recipients.length,
        failedCount: 0,
        viewedCount: 0,
        scheduledAt: isScheduled ? scheduledFor : null,
        sentAt: isScheduled ? null : nowIso,
        createdBy: 'Admin',
        createdAt: nowIso,
        updatedAt: nowIso,
        recipients,
      };
      createdDto = toBroadcastHistoryDto(record);
      return {
        ...current,
        broadcastMessages: [record, ...current.broadcastMessages],
      };
    });

    recordDemoAuditVersion(
      'BroadcastMessage',
      broadcastId,
      isScheduled ? 'SCHEDULE' : 'SEND',
      `${isScheduled ? 'Scheduled' : 'Sent'} ${channel} broadcast "${subject}"`,
      { id: broadcastId, subject, channel },
    );

    const responseDto = (createdDto ?? {}) as Record<string, unknown>;
    return jsonResponse({ success: true, ...responseDto, data: createdDto }, 201);
  }

  if (path === '/api/admin/broadcast/test-send' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const settings = getEffectiveDemoSettings();
    const payload = {
      success: true,
      simulated: true,
      channel: body.channel === 'SMS' ? 'SMS' : 'EMAIL',
      destination:
        typeof body.destination === 'string' && body.destination.trim()
          ? body.destination.trim()
          : settings.contactEmail,
      subject: typeof body.subject === 'string' ? body.subject : 'Test Broadcast',
    };
    return jsonResponse({ ...payload, data: payload });
  }

  if (path === '/api/admin/broadcast/test-connection' && method === 'POST') {
    const payload = {
      success: true,
      ok: true,
      provider: 'demo-local-sandbox',
      message: 'Demo messaging connection verified locally (zero external network calls).',
    };
    return jsonResponse({ ...payload, data: payload });
  }

  if (path === '/api/admin/broadcast/retry' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const broadcastId = typeof body.broadcastId === 'string' ? body.broadcastId : '';
    const recipientIds = Array.isArray(body.recipientIds)
      ? body.recipientIds.filter((id): id is string => typeof id === 'string' && Boolean(id))
      : [];
    const hasExplicitRecipients = recipientIds.length > 0;
    const nowIso = new Date().toISOString();
    let attemptedCount = 0;
    let sentCount = 0;
    let failedCount = 0;
    let missingContactCount = 0;
    let updatedDto: ReturnType<typeof toBroadcastHistoryDto> | null = null;

    mutateActiveDataset((current) => ({
      ...current,
      broadcastMessages: current.broadcastMessages.map((msg) => {
        if (msg.id !== broadcastId) return msg;
        const nextRecipients = msg.recipients.map((r) => {
          const shouldRetry = hasExplicitRecipients
            ? recipientIds.includes(r.id)
            : r.status === 'FAILED' || r.status === 'PENDING';
          if (!shouldRetry) return r;
          attemptedCount += 1;
          const guest = r.invitationCodeId
            ? current.guests.find((g) => g.id === r.invitationCodeId)
            : null;
          const liveDest =
            msg.channel === 'SMS'
              ? guest?.extraFields && typeof (guest.extraFields as Record<string, unknown>).phone === 'string'
                ? String((guest.extraFields as Record<string, unknown>).phone).trim()
                : (r.recipientEmail && r.recipientEmail !== 'Missing Contact Info' ? r.recipientEmail : '')
              : guest?.email?.trim() ||
                (r.recipientEmail && r.recipientEmail !== 'Missing Contact Info' ? r.recipientEmail : '');

          if (!liveDest) {
            failedCount += 1;
            missingContactCount += 1;
            return {
              ...r,
              recipientEmail: 'Missing Contact Info',
              status: 'FAILED' as const,
              errorMessage: msg.channel === 'SMS' ? 'Missing phone number' : 'Missing email address',
            };
          }
          sentCount += 1;
          return {
            ...r,
            recipientEmail: liveDest,
            status: 'SENT' as const,
            sentAt: nowIso,
            errorMessage: null,
          };
        });
        const totalSent = nextRecipients.filter((r) => r.status === 'SENT' || r.status === 'VIEWED').length;
        const totalFailed = nextRecipients.filter((r) => r.status === 'FAILED').length;
        const nextStatus: DemoBroadcastRecord['status'] =
          totalFailed === 0 ? 'SENT' : totalSent > 0 ? 'PARTIAL' : 'FAILED';
        const updatedRecord: DemoBroadcastRecord = {
          ...msg,
          status: nextStatus,
          failedCount: totalFailed,
          sentCount: totalSent,
          sentAt: msg.sentAt || nowIso,
          updatedAt: nowIso,
          recipients: nextRecipients,
        };
        updatedDto = toBroadcastHistoryDto(updatedRecord);
        return updatedRecord;
      }),
    }));

    const retrySummary = {
      attemptedCount,
      sentCount,
      failedCount,
      missingContactCount,
    };
    const payload = {
      ...(updatedDto ?? {}),
      retriedCount: attemptedCount,
      retrySummary,
    };
    return jsonResponse({
      success: true,
      ...payload,
      data: payload,
    });
  }

  const broadcastScheduleMatch = path.match(/^\/api\/admin\/broadcast\/schedule\/([^/]+)$/);
  if (broadcastScheduleMatch) {
    const scheduleId = decodeURIComponent(broadcastScheduleMatch[1]);
    if (method === 'DELETE') {
      mutateActiveDataset((current) => ({
        ...current,
        broadcastMessages: current.broadcastMessages.map((m) =>
          m.id === scheduleId
            ? { ...m, status: 'CANCELLED', updatedAt: new Date().toISOString() }
            : m,
        ),
      }));
      return jsonResponse({
        success: true,
        id: scheduleId,
        status: 'CANCELLED',
        data: { id: scheduleId, status: 'CANCELLED', cancelled: true },
      });
    }
    if (method === 'PATCH' || method === 'PUT') {
      const body = await parseJsonBody(init, rawInput);
      let updatedMsg: DemoBroadcastRecord | null = null;
      mutateActiveDataset((current) => ({
        ...current,
        broadcastMessages: current.broadcastMessages.map((m) => {
          if (m.id !== scheduleId) return m;
          updatedMsg = {
            ...m,
            scheduledAt:
              typeof body.scheduledFor === 'string' ? body.scheduledFor : m.scheduledAt,
            updatedAt: new Date().toISOString(),
          };
          return updatedMsg;
        }),
      }));
      if (!updatedMsg) {
        return jsonResponse({ success: false, error: 'Scheduled broadcast not found.' }, 404);
      }
      const dto = toBroadcastHistoryDto(updatedMsg);
      return jsonResponse({ success: true, data: dto });
    }
  }

  const broadcastDetailMatch = path.match(/^\/api\/admin\/broadcast\/([^/]+)$/);
  if (broadcastDetailMatch && (method === 'GET' || method === 'DELETE')) {
    const broadcastId = decodeURIComponent(broadcastDetailMatch[1]);
    const existing = getActiveArchetypeDataset().broadcastMessages.find(
      (m) => m.id === broadcastId,
    );
    if (!existing) {
      return jsonResponse({ success: false, error: 'Broadcast message not found.' }, 404);
    }
    if (method === 'DELETE') {
      mutateActiveDataset((current) => ({
        ...current,
        broadcastMessages: current.broadcastMessages.filter((m) => m.id !== broadcastId),
      }));
      return jsonResponse({ success: true, deletedId: broadcastId });
    }
    const dto = toBroadcastHistoryDto(existing);
    return jsonResponse({ success: true, data: dto });
  }

  if (path === '/api/cron/broadcasts' && (method === 'GET' || method === 'POST')) {
    return jsonResponse({ success: true, processed: 0, data: { processed: 0 } });
  }

  return null;
}
