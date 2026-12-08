import { buildArchetypeSeedData } from '@/lib/sampleData/builder';
import {
  formatScheduleEventToCalendarEvent,
  isScheduleEventAttending,
  isValidScheduleEventWindow,
  type CalendarEvent,
} from '@/utils/calendar';
import { createIcsFile, createMultiEventIcsFile } from '@/utils/calendarIcs';
import { isFeatureEnabled } from '@/lib/modules';
import {
  DEFAULT_RSVP_CLOSED_MESSAGE,
  evaluateRsvpCutoff,
} from '@/utils/rsvpDeadline';
import {
  applyRsvpDraftPatch,
  extractRsvpDraft,
  isPlaceholderPlusOneName,
  normalizeCustomAnswers,
  normalizeMealSelections,
  normalizePlusOneNames,
  RsvpDraftPatchSchema,
} from '@/utils/rsvpPrompts';
import { splitMemberFullName } from '@/utils/invitationValidation';
import type { HouseholdMemberDTO } from '@/features/registry';
import {
  buildDemoHouseholdMembersForGuest,
  type DemoSubEventMemberRsvpRecord,
  type DemoSubEventRsvpRecord,
} from '../../demoSeed';
import {
  findDemoGuestByCode,
  getActiveArchetypeDataset,
  getDemoState,
  getEffectiveDemoSettings,
  mutateActiveDataset,
  recordDemoAuditVersion,
} from '../../demoStore';
import {
  type DemoRouteContext,
  binaryResponse,
  jsonResponse,
  nextDemoId,
  parseJsonBody,
  upsertInvitationsIntoStaticDemoStore,
} from '../http';
import { buildScheduleForGuest, toClientRsvpStatus } from './shared';

export async function handleDemoScheduleAndRsvpRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { path, method, init, rawInput } = ctx;

  // 7. Schedule & ICS Calendar Download
  if (path === '/api/schedule' && method === 'GET') {
    const session = getDemoState().guestSession;
    const settings = getEffectiveDemoSettings();
    const cutoff = evaluateRsvpCutoff({
      rsvpOpen: Boolean(settings.rsvpOpen),
      rsvpDeadlineDate:
        typeof settings.rsvpDeadlineDate === 'string' ? settings.rsvpDeadlineDate : null,
      rsvpGracePeriodHours: Number(settings.rsvpGracePeriodHours ?? 0),
      rsvpClosedMessage:
        typeof settings.rsvpClosedMessage === 'string'
          ? settings.rsvpClosedMessage
          : DEFAULT_RSVP_CLOSED_MESSAGE,
      timezone: typeof settings.timezone === 'string' ? settings.timezone : 'America/Chicago',
    });

    const matchedGuest = session ? findDemoGuestByCode(session.invitationCode) : null;
    const dataset = getActiveArchetypeDataset();
    const savedPlusOneNames = matchedGuest
      ? Array.from(
        new Set(
          dataset.subEventRsvps
            .filter((r) => r.invitationCodeId === matchedGuest.id)
            .flatMap((r) => r.plusOneNames || [])
            .filter((n) => Boolean(n) && !isPlaceholderPlusOneName(n)),
        ),
      )
      : [];

    const schedule = buildScheduleForGuest(matchedGuest?.code ?? null);
    const householdMembers = matchedGuest ? buildDemoHouseholdMembersForGuest(matchedGuest) : [];

    return jsonResponse({
      success: true,
      data: schedule,
      isGuest: Boolean(matchedGuest),
      invitationCode: matchedGuest?.code ?? null,
      guestName: matchedGuest?.guestName ?? null,
      householdName: matchedGuest?.householdName ?? null,
      householdMembers,
      plusOneAllocations: matchedGuest ? Math.max(0, matchedGuest.plusOneAllocations ?? 0) : null,
      savedPlusOneNames,
      rsvpDraft: matchedGuest ? extractRsvpDraft(matchedGuest.extraFields) : null,
      rsvpOpen: cutoff.isOpen,
      rsvpDeadlineDate: cutoff.deadlineDate,
      rsvpFormattedDeadline: cutoff.formattedDeadline,
      timezone: cutoff.timezone,
      rsvpClosedMessage: cutoff.closedMessage,
      showAddToCalendar:
        (settings.showAddToCalendar !== false) &&
        isFeatureEnabled('addToCalendar', settings.modules),
    });
  }

  if (path === '/api/schedule/ics' && method === 'GET') {
    const rawScope = ctx.url.searchParams.get('scope')?.trim().toLowerCase() || 'all';
    if (rawScope !== 'all' && rawScope !== 'attending') {
      return jsonResponse(
        { success: false, error: 'Invalid scope parameter. Expected "all" or "attending".' },
        400,
      );
    }

    const state = getDemoState();
    const settings = getEffectiveDemoSettings(state);
    const calendarEnabled =
      (settings.showAddToCalendar !== false) &&
      isFeatureEnabled('addToCalendar', settings.modules);
    if (!calendarEnabled) {
      return jsonResponse({ success: false, error: 'Calendar exports are disabled.' }, 404);
    }

    const session = state.guestSession;
    const matchedGuest = session ? findDemoGuestByCode(session.invitationCode) : null;
    if (rawScope === 'attending' && !matchedGuest) {
      return jsonResponse(
        {
          success: false,
          error: 'Sign in with your invitation code to export your attending events.',
        },
        401,
      );
    }

    const schedule = buildScheduleForGuest(matchedGuest?.code ?? null);
    const scopedEvents =
      rawScope === 'attending'
        ? schedule.filter((evt) => isScheduleEventAttending(evt.userRsvp))
        : schedule;

    const timezone = typeof settings.timezone === 'string' ? settings.timezone : 'UTC';
    const calendarEvents: CalendarEvent[] = [];
    for (const evt of scopedEvents) {
      if (!isValidScheduleEventWindow(evt.startTime, evt.endTime)) {
        continue;
      }
      const calendarEvent = formatScheduleEventToCalendarEvent(
        {
          id: evt.id,
          title: evt.title,
          startTime: evt.startTime || undefined,
          endTime: evt.endTime || undefined,
          locationName: evt.locationName || undefined,
          location: evt.location || undefined,
          attireRules: evt.attireRules || undefined,
          description: evt.description || undefined,
        },
        undefined,
        timezone,
      );
      if (calendarEvent) {
        calendarEvents.push(calendarEvent);
      }
    }

    if (calendarEvents.length === 0) {
      return jsonResponse(
        {
          success: false,
          error:
            rawScope === 'attending'
              ? 'No confirmed attending events with scheduled times are available to export.'
              : 'Calendar export is unavailable until at least one event has a scheduled start time.',
        },
        422,
      );
    }

    const icsContent = createMultiEventIcsFile(calendarEvents);
    if (!icsContent) {
      return jsonResponse({ success: false, error: 'Failed to generate calendar itinerary.' }, 500);
    }

    const filename =
      rawScope === 'attending' ? 'my-attending-events.ics' : 'wedding-schedule.ics';
    return binaryResponse(icsContent, 'text/calendar; charset=utf-8', filename);
  }

  const scheduleIcsMatch = path.match(/^\/api\/schedule\/([^/]+)\/ics$/);
  if (scheduleIcsMatch && method === 'GET') {
    const eventId = decodeURIComponent(scheduleIcsMatch[1]);
    const dataset = getActiveArchetypeDataset();
    const state = getDemoState();
    const settings = getEffectiveDemoSettings(state);
    const calendarEnabled =
      (settings.showAddToCalendar !== false) &&
      isFeatureEnabled('addToCalendar', settings.modules);
    if (!calendarEnabled) {
      return jsonResponse({ success: false, error: 'Calendar exports are disabled.' }, 404);
    }

    const schedule = buildScheduleForGuest(state.guestSession?.invitationCode ?? null);
    const accessibleEvent = schedule.find((evt) => evt.id === eventId);
    const datasetEvent = dataset.subEvents.find((evt) => evt.id === eventId);
    const seededEvent =
      accessibleEvent || datasetEvent
        ? null
        : buildArchetypeSeedData(state.archetype).subEvents.find((ev) => ev.id === eventId) ?? null;

    if (!accessibleEvent && (!seededEvent || seededEvent.isPrivate)) {
      return jsonResponse({ success: false, error: 'Schedule event not found.' }, 404);
    }

    const title = datasetEvent?.title ?? seededEvent!.title;
    const rawStart = datasetEvent ? datasetEvent.startTime : seededEvent?.startTime;
    const startTime =
      rawStart instanceof Date
        ? rawStart.toISOString()
        : typeof rawStart === 'string' && rawStart.trim()
          ? rawStart.trim()
          : undefined;
    const parsedStart = startTime ? new Date(startTime) : null;
    if (!parsedStart || Number.isNaN(parsedStart.getTime())) {
      return jsonResponse(
        {
          success: false,
          error: 'Calendar export is unavailable until a start time is scheduled.',
        },
        422,
      );
    }

    const rawEnd = datasetEvent ? datasetEvent.endTime : seededEvent?.endTime;
    const endTime =
      rawEnd instanceof Date
        ? rawEnd.toISOString()
        : typeof rawEnd === 'string' && rawEnd.trim()
          ? rawEnd.trim()
          : undefined;
    if (endTime) {
      const parsedEnd = new Date(endTime);
      if (Number.isNaN(parsedEnd.getTime()) || parsedEnd.getTime() < parsedStart.getTime()) {
        return jsonResponse(
          { success: false, error: 'Calendar export has an invalid end time.' },
          422,
        );
      }
    }

    const locationName = datasetEvent?.locationName ?? seededEvent!.locationName;
    const location = datasetEvent?.location ?? seededEvent!.location;
    const attireRules =
      (datasetEvent && 'attireRules' in datasetEvent && typeof datasetEvent.attireRules === 'string'
        ? datasetEvent.attireRules
        : undefined) ??
      seededEvent?.attireRules ??
      undefined;
    const description = datasetEvent?.description ?? seededEvent?.description ?? '';

    const calendarEvent = formatScheduleEventToCalendarEvent(
      {
        id: eventId,
        title,
        startTime,
        endTime,
        locationName: locationName || undefined,
        location: location || undefined,
        attireRules: attireRules || undefined,
        description: description || undefined,
      },
      undefined,
      typeof settings.timezone === 'string' ? settings.timezone : 'UTC',
    );
    if (!calendarEvent) {
      return jsonResponse(
        {
          success: false,
          error: 'Calendar export is unavailable until a start time is scheduled.',
        },
        422,
      );
    }
    const icsContent =
      createIcsFile(calendarEvent) ||
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Wedding Showcase Demo//EN',
        'BEGIN:VEVENT',
        `UID:${eventId}@wedding-showcase.demo`,
        `SUMMARY:${title.replace(/[\r\n]+/g, ' ')}`,
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');
    const cleanFilename = `${(title || eventId).replace(/["\r\n\t]/g, '').trim() || eventId}.ics`;
    return binaryResponse(icsContent, 'text/calendar; charset=utf-8', cleanFilename);
  }

  const scheduleDetailMatch = path.match(/^\/api\/schedule\/([^/]+)$/);
  if (scheduleDetailMatch && method === 'GET') {
    const eventId = decodeURIComponent(scheduleDetailMatch[1]);
    const session = getDemoState().guestSession;
    const dataset = getActiveArchetypeDataset();
    const rawEvent = dataset.subEvents.find((evt) => evt.id === eventId);
    if (!rawEvent) {
      return jsonResponse({ success: false, error: 'Sub-event not found.' }, 404);
    }
    const schedule = buildScheduleForGuest(session?.invitationCode ?? null);
    const accessible = schedule.find((evt) => evt.id === eventId);
    if (!accessible) {
      return jsonResponse(
        { success: false, error: `Forbidden: You do not have access to "${rawEvent.title}".` },
        403,
      );
    }
    return jsonResponse({ success: true, data: accessible });
  }

  // 7b. Guest RSVP Draft Sync
  if (path === '/api/rsvp/draft' && (method === 'GET' || method === 'PATCH')) {
    const session = getDemoState().guestSession;
    const guest = session ? findDemoGuestByCode(session.invitationCode) : null;
    if (!session || !guest) {
      return jsonResponse(
        {
          success: false,
          error: 'Unauthorized: Please log in with your invitation code to sync RSVP drafts.',
        },
        401,
      );
    }

    if (method === 'GET') {
      return jsonResponse({
        success: true,
        data: { rsvpDraft: extractRsvpDraft(guest.extraFields) },
      });
    }

    const settings = getEffectiveDemoSettings();
    const cutoff = evaluateRsvpCutoff({
      rsvpOpen: Boolean(settings.rsvpOpen),
      rsvpDeadlineDate:
        typeof settings.rsvpDeadlineDate === 'string' ? settings.rsvpDeadlineDate : null,
      rsvpGracePeriodHours: Number(settings.rsvpGracePeriodHours ?? 0),
      rsvpClosedMessage:
        typeof settings.rsvpClosedMessage === 'string'
          ? settings.rsvpClosedMessage
          : DEFAULT_RSVP_CLOSED_MESSAGE,
      timezone: typeof settings.timezone === 'string' ? settings.timezone : 'America/Chicago',
    });
    if (!cutoff.isOpen) {
      return jsonResponse({ success: false, error: cutoff.closedMessage }, 403);
    }

    const body = await parseJsonBody(init, rawInput);
    const parsed = RsvpDraftPatchSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse(
        {
          success: false,
          error: parsed.error.issues[0]?.message || 'Invalid RSVP draft payload.',
        },
        400,
      );
    }

    const nowIso = new Date().toISOString();
    let savedDraft = extractRsvpDraft(guest.extraFields);
    mutateActiveDataset((current) => {
      const nextGuests = current.guests.map((g) => {
        if (g.id !== guest.id) return g;
        const { nextExtraFields, draft } = applyRsvpDraftPatch(
          g.extraFields,
          parsed.data,
          nowIso,
        );
        savedDraft = draft;
        return {
          ...g,
          extraFields: nextExtraFields,
        };
      });
      return {
        ...current,
        guests: nextGuests,
      };
    });

    const updatedGuest = findDemoGuestByCode(session.invitationCode);
    if (updatedGuest) {
      upsertInvitationsIntoStaticDemoStore([updatedGuest]);
    }

    return jsonResponse({
      success: true,
      data: { rsvpDraft: savedDraft },
    });
  }

  // 8. Guest RSVP Submission
  if (path === '/api/rsvp' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const session = getDemoState().guestSession;
    const explicitCode = typeof body.code === 'string' ? body.code.trim() : '';
    const activeCode = explicitCode || session?.invitationCode || '';
    const guest = activeCode ? findDemoGuestByCode(activeCode) : null;

    if (!guest) {
      return jsonResponse(
        {
          success: false,
          error: 'Unauthorized: Please log in with your invitation code to submit RSVPs.',
        },
        401,
      );
    }

    const settings = getEffectiveDemoSettings();
    const cutoff = evaluateRsvpCutoff({
      rsvpOpen: Boolean(settings.rsvpOpen),
      rsvpDeadlineDate:
        typeof settings.rsvpDeadlineDate === 'string' ? settings.rsvpDeadlineDate : null,
      rsvpGracePeriodHours: Number(settings.rsvpGracePeriodHours ?? 0),
      rsvpClosedMessage:
        typeof settings.rsvpClosedMessage === 'string'
          ? settings.rsvpClosedMessage
          : DEFAULT_RSVP_CLOSED_MESSAGE,
      timezone: typeof settings.timezone === 'string' ? settings.timezone : 'America/Chicago',
    });
    if (!cutoff.isOpen) {
      return jsonResponse({ success: false, error: cutoff.closedMessage }, 403);
    }

    const rawArray = Array.isArray(body.rsvps)
      ? body.rsvps
      : Array.isArray(body.responses)
        ? body.responses
        : null;
    const rawSubmissions: Array<Record<string, unknown>> = rawArray
      ? rawArray.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
      : typeof body.subEventId === 'string'
        ? [body]
        : [];

    if (rawSubmissions.length === 0) {
      return jsonResponse(
        {
          success: false,
          error: 'Invalid RSVP payload format. Expected { subEventId, status } or { rsvps: [...] }.',
        },
        400,
      );
    }

    const partyMemberUpdates = Array.isArray(body.partyMembers)
      ? body.partyMembers.filter(
        (m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'),
      )
      : [];

    for (const pm of partyMemberUpdates) {
      const fullName = typeof pm.fullName === 'string' ? pm.fullName.trim() : '';
      if (fullName && isPlaceholderPlusOneName(fullName)) {
        return jsonResponse(
          {
            success: false,
            error: 'Please enter a real full name instead of a placeholder like "Plus-One #1".',
          },
          400,
        );
      }
    }

    const preCheckMembers = buildDemoHouseholdMembersForGuest(guest).map((m) => {
      const incoming = partyMemberUpdates.find((pm) => pm.id === m.id);
      if (!incoming) return m;
      const trimmed = typeof incoming.fullName === 'string' ? incoming.fullName.trim() : '';
      return trimmed ? { ...m, fullName: trimmed } : m;
    });
    const preCheckMemberById = new Map(preCheckMembers.map((m) => [m.id, m]));

    for (const sub of rawSubmissions) {
      const hasMemberRsvps = Array.isArray(sub.memberRsvps) && sub.memberRsvps.length > 0;
      const rawStatus = typeof sub.status === 'string' ? sub.status.trim().toLowerCase() : '';
      if (!hasMemberRsvps && rawStatus !== 'attending' && rawStatus !== 'declined') {
        return jsonResponse(
          { success: false, error: 'Please select Attending or Declined.' },
          400,
        );
      }
      if (hasMemberRsvps) {
        let respondedCount = 0;
        for (const rawMr of sub.memberRsvps as Array<Record<string, unknown>>) {
          if (!rawMr || typeof rawMr !== 'object') continue;
          const memberStatus = String(rawMr.status ?? '').trim().toLowerCase();
          if (memberStatus !== 'attending' && memberStatus !== 'declined' && memberStatus !== 'pending') {
            return jsonResponse(
              {
                success: false,
                error: 'Please select Attending, Declined, or Pending for each household member.',
              },
              400,
            );
          }
          if (memberStatus === 'attending' || memberStatus === 'declined') {
            respondedCount += 1;
          }
          const inlineName = typeof rawMr.fullName === 'string' ? rawMr.fullName.trim() : '';
          if (inlineName && isPlaceholderPlusOneName(inlineName)) {
            return jsonResponse(
              {
                success: false,
                error:
                  'Please enter a real full name instead of a placeholder like "Plus-One #1".',
              },
              400,
            );
          }
          if (memberStatus === 'attending') {
            const member = preCheckMemberById.get(String(rawMr.householdMemberId ?? ''));
            const effectiveName = inlineName || member?.fullName || '';
            if (!member || isPlaceholderPlusOneName(effectiveName)) {
              return jsonResponse(
                {
                  success: false,
                  error:
                    'Please enter the real full name for each attending plus-one guest before submitting.',
                },
                400,
              );
            }
          }
        }
        if (respondedCount === 0) {
          return jsonResponse(
            {
              success: false,
              error:
                'Please select Attending or Declined for at least one household member before saving.',
            },
            400,
          );
        }
      } else if (rawStatus === 'attending' && sub.plusOneNames !== undefined) {
        const names = Array.isArray(sub.plusOneNames) ? sub.plusOneNames : [];
        for (const rawName of names) {
          const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
          if (!trimmed || isPlaceholderPlusOneName(trimmed)) {
            return jsonResponse(
              {
                success: false,
                error:
                  'Please enter a real full name instead of a placeholder like "Plus-One #1".',
              },
              400,
            );
          }
        }
      }
    }

    const nowIso = new Date().toISOString();
    const updatedClientRsvps: Array<Record<string, unknown>> = [];

    mutateActiveDataset((current) => {
      const nextRsvps = [...current.subEventRsvps];
      let nextGuestDietary: string | null = guest.dietaryNotes ?? null;
      const guestMembers = buildDemoHouseholdMembersForGuest(guest).map((m) => {
        const incoming = partyMemberUpdates.find((pm) => pm.id === m.id);
        if (!incoming) return m;
        const trimmed = typeof incoming.fullName === 'string' ? incoming.fullName.trim() : '';
        const parts = trimmed ? splitMemberFullName(trimmed) : null;
        const isChild = m.role === 'CHILD';
        const hasEmail = !isChild && incoming.email !== undefined;
        const hasPhone = !isChild && incoming.phone !== undefined;
        return {
          ...m,
          ...(trimmed && parts
            ? { fullName: trimmed, firstName: parts.firstName, lastName: parts.lastName }
            : {}),
          ...(hasEmail
            ? { email: typeof incoming.email === 'string' && incoming.email.trim() ? incoming.email.trim() : null }
            : {}),
          ...(hasPhone
            ? { phone: typeof incoming.phone === 'string' && incoming.phone.trim() ? incoming.phone.trim() : null }
            : {}),
          ...(typeof incoming.dietaryNotes === 'string'
            ? { dietaryNotes: incoming.dietaryNotes.trim() || null }
            : {}),
        };
      });
      const memberById = new Map(guestMembers.map((m) => [m.id, m]));

      for (const sub of rawSubmissions) {
        const subEventId = String(sub.subEventId ?? '').trim();
        if (!subEventId) continue;

        const existingIdx = nextRsvps.findIndex(
          (r) => r.subEventId === subEventId && r.invitationCodeId === guest.id,
        );
        const rsvpId = existingIdx >= 0 ? nextRsvps[existingIdx].id : nextDemoId('demo-rsvp');

        let storedStatus: 'ATTENDING' | 'DECLINED';
        let plusOneCount: number;
        let mealSelections: string[];
        let plusOneNames: string[];
        let memberRsvps: DemoSubEventMemberRsvpRecord[];

        if (Array.isArray(sub.memberRsvps) && sub.memberRsvps.length > 0) {
          for (const rawMr of sub.memberRsvps as Array<Record<string, unknown>>) {
            if (!rawMr || typeof rawMr !== 'object') continue;
            const targetMember = memberById.get(String(rawMr.householdMemberId ?? ''));
            if (!targetMember) continue;
            const inlineName = typeof rawMr.fullName === 'string' ? rawMr.fullName.trim() : '';
            if (
              targetMember.role !== 'PRIMARY' &&
              inlineName &&
              !isPlaceholderPlusOneName(inlineName)
            ) {
              const parts = splitMemberFullName(inlineName);
              targetMember.fullName = inlineName;
              targetMember.firstName = parts.firstName;
              targetMember.lastName = parts.lastName;
            }
            if (typeof rawMr.dietaryNotes === 'string') {
              targetMember.dietaryNotes = rawMr.dietaryNotes.trim() || null;
            }
          }
          const parsedMr = (sub.memberRsvps as Array<Record<string, unknown>>)
            .filter((mr) => typeof mr.householdMemberId === 'string')
            .map((mr, mIdx): DemoSubEventMemberRsvpRecord => {
              const rawSt = String(mr.status ?? 'pending').trim().toLowerCase();
              const st: 'attending' | 'declined' | 'pending' =
                rawSt === 'attending'
                  ? 'attending'
                  : rawSt === 'declined'
                    ? 'declined'
                    : 'pending';
              return {
                id: `${rsvpId}-mr-${mIdx + 1}`,
                subEventRsvpId: rsvpId,
                householdMemberId: String(mr.householdMemberId),
                status: st,
                mealOptionId:
                  st === 'attending' && typeof mr.mealOptionId === 'string' && mr.mealOptionId
                    ? mr.mealOptionId
                    : null,
                dietaryNotes:
                  st !== 'declined' && typeof mr.dietaryNotes === 'string' && mr.dietaryNotes.trim()
                    ? mr.dietaryNotes.trim()
                    : null,
              };
            });
          memberRsvps = parsedMr;
          const attendingMembers = parsedMr.filter((mr) => mr.status === 'attending');
          storedStatus = attendingMembers.length > 0 ? 'ATTENDING' : 'DECLINED';
          plusOneCount =
            storedStatus === 'ATTENDING' ? Math.max(0, attendingMembers.length - 1) : 0;
          mealSelections = attendingMembers
            .map((mr) => mr.mealOptionId)
            .filter((id): id is string => Boolean(id));
          plusOneNames = attendingMembers
            .map((mr) => memberById.get(mr.householdMemberId))
            .filter((m): m is HouseholdMemberDTO => Boolean(m && m.role !== 'PRIMARY'))
            .map((m) => m.fullName);
        } else {
          const rawStatus = String(sub.status ?? 'attending').trim().toLowerCase();
          storedStatus = rawStatus === 'declined' ? 'DECLINED' : 'ATTENDING';
          const isDeclined = storedStatus === 'DECLINED';
          plusOneCount = isDeclined
            ? 0
            : Math.min(10, Math.max(0, Math.floor(Number(sub.plusOneCount ?? 0) || 0)));
          mealSelections = isDeclined
            ? []
            : Array.isArray(sub.mealSelections)
              ? normalizeMealSelections(sub.mealSelections)
              : typeof sub.mealSelection === 'string' && sub.mealSelection
                ? [sub.mealSelection]
                : [];
          plusOneNames = isDeclined ? [] : normalizePlusOneNames(sub.plusOneNames);
          const cap = isDeclined ? 0 : 1 + plusOneCount;
          memberRsvps = guestMembers.map((m, mIdx) => {
            const st: 'attending' | 'declined' = mIdx < cap ? 'attending' : 'declined';
            return {
              id: `${rsvpId}-mr-${mIdx + 1}`,
              subEventRsvpId: rsvpId,
              householdMemberId: m.id,
              status: st,
              mealOptionId: st === 'attending' ? (mealSelections[mIdx] ?? null) : null,
              dietaryNotes: st === 'attending' ? (m.dietaryNotes ?? null) : null,
            };
          });
        }

        const isDeclined = storedStatus === 'DECLINED';
        const customAnswers = isDeclined ? {} : normalizeCustomAnswers(sub.customAnswers);

        const existingEventNote =
          existingIdx >= 0 ? (nextRsvps[existingIdx].dietaryNotes || '').trim() : '';
        const incomingDietary =
          typeof sub.dietaryNotes === 'string' ? sub.dietaryNotes.trim() : '';
        const explicitClear =
          sub.clearDietaryNotes === true ||
          (!isDeclined &&
            typeof sub.dietaryNotes === 'string' &&
            incomingDietary === '' &&
            Boolean(existingEventNote));
        const resolvedDietary = explicitClear
          ? ''
          : incomingDietary || existingEventNote || (guest.dietaryNotes || '').trim();

        if (explicitClear) {
          nextGuestDietary = '';
        } else if (incomingDietary) {
          nextGuestDietary = incomingDietary;
        }

        const record: DemoSubEventRsvpRecord = {
          id: rsvpId,
          subEventId,
          invitationCodeId: guest.id,
          guestCode: guest.code,
          guestName: guest.guestName,
          status: storedStatus,
          plusOneCount,
          plusOneNames,
          mealSelection: mealSelections[0] ?? null,
          mealSelections,
          dietaryNotes: resolvedDietary,
          customAnswers,
          memberRsvps,
          respondedAt: existingIdx >= 0 ? nextRsvps[existingIdx].respondedAt : nowIso,
          updatedAt: nowIso,
        };

        if (existingIdx >= 0) {
          nextRsvps[existingIdx] = record;
        } else {
          nextRsvps.push(record);
        }

        updatedClientRsvps.push({
          id: record.id,
          subEventId: record.subEventId,
          invitationCodeId: record.invitationCodeId,
          status: toClientRsvpStatus(record.status),
          plusOneCount: record.plusOneCount,
          plusOneNames: record.plusOneNames,
          mealSelections: record.mealSelections,
          dietaryNotes: record.dietaryNotes,
          customAnswers: record.customAnswers,
          memberRsvps: record.memberRsvps ?? [],
          updatedAt: record.updatedAt,
        });
      }

      const guestRsvps = nextRsvps.filter((r) => r.invitationCodeId === guest.id);
      const overallStatus = guestRsvps.some((r) => r.status === 'ATTENDING')
        ? 'attending'
        : guestRsvps.length > 0 && guestRsvps.every((r) => r.status === 'DECLINED')
          ? 'declined'
          : 'pending';
      const maxConfirmedPlusOnes = guestRsvps.reduce(
        (max, r) => (r.status === 'ATTENDING' ? Math.max(max, r.plusOneCount) : max),
        0,
      );

      const namedCompanion = guestMembers.find(
        (m) => m.role !== 'PRIMARY' && !isPlaceholderPlusOneName(m.fullName),
      );
      const primaryMember = guestMembers.find((m) => m.role === 'PRIMARY') ?? guestMembers[0] ?? null;
      const primaryIncoming = primaryMember
        ? partyMemberUpdates.find((pm) => pm.id === primaryMember.id)
        : undefined;
      const primaryEmailUpdated = Boolean(
        primaryMember && primaryMember.role !== 'CHILD' && primaryIncoming?.email !== undefined,
      );
      const primaryPhoneUpdated = Boolean(
        primaryMember && primaryMember.role !== 'CHILD' && primaryIncoming?.phone !== undefined,
      );

      const nextGuests = current.guests.map((g) => {
        if (g.id !== guest.id) return g;
        const existingExtra =
          g.extraFields && typeof g.extraFields === 'object' ? { ...g.extraFields } : {};
        if (primaryPhoneUpdated && primaryMember) {
          if (primaryMember.phone) {
            existingExtra.phone = primaryMember.phone;
          } else {
            delete existingExtra.phone;
          }
        }
        const prevDraft = extractRsvpDraft(existingExtra);
        if (prevDraft?.address) {
          existingExtra.rsvpDraft = {
            updatedAt: nowIso,
            address: prevDraft.address,
          };
        } else {
          delete existingExtra.rsvpDraft;
        }
        return {
          ...g,
          ...(primaryEmailUpdated && primaryMember
            ? { email: primaryMember.email ?? null }
            : {}),
          used: overallStatus !== 'pending',
          dietaryNotes: nextGuestDietary,
          members: guestMembers,
          plusOneFirstName: namedCompanion?.firstName ?? null,
          plusOneLastName: namedCompanion?.lastName ?? null,
          extraFields: {
            ...existingExtra,
            rsvpStatus: overallStatus,
            attendanceStatus: overallStatus,
            plusOneCount: overallStatus === 'declined' ? 0 : maxConfirmedPlusOnes,
          },
        };
      });

      return {
        ...current,
        guests: nextGuests,
        subEventRsvps: nextRsvps,
      };
    });

    recordDemoAuditVersion(
      'SubEventRsvp',
      guest.id,
      'RSVP_SUBMIT',
      `Guest ${guest.guestName} submitted ${updatedClientRsvps.length} RSVP response(s)`,
      { guestCode: guest.code, rsvps: updatedClientRsvps },
      guest.guestName,
    );

    return jsonResponse({
      success: true,
      data: updatedClientRsvps,
    });
  }

  return null;
}
