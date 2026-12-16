import { splitMemberFullName } from '@/utils/invitationValidation';
import {
  DEFAULT_RSVP_CLOSED_MESSAGE,
  evaluateRsvpCutoff,
} from '@/utils/rsvpDeadline';
import {
  applyRsvpDraftPatch,
  extractRsvpDraft,
  isPlaceholderPlusOneName,
  RsvpDraftPatchSchema,
} from '@/utils/rsvpPrompts';
import {
  getActiveAppConfig,
  getOrderedDemoHouseholdMembers,
  pushAuditVersion,
} from '../../dtoMappers';
import {
  errorJson,
  generateDemoId,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import { synthesizeDemoHouseholdMembersFromInvitations } from '../../seeds';
import type {
  DemoHouseholdMemberRecord,
  DemoRsvpStatus,
  DemoSubEventMemberRsvpRecord,
  DemoSubEventRsvpRecord,
  NormalizedDemoRequest,
  StaticDemoStore,
} from '../../types';
import {
  resolveActiveInvitation,
  resolveAuthenticatedGuestInvitation,
} from './shared';

export async function handleRsvpPublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, request } = req;

  if (pathname === '/api/rsvp/draft' && (method === 'GET' || method === 'PATCH')) {
    const snapshot = store.getSnapshot();
    const authInvite = resolveAuthenticatedGuestInvitation(snapshot);
    if (!authInvite) {
      return errorJson(
        401,
        'Unauthorized: Please log in with your invitation code to sync RSVP drafts.',
      );
    }

    if (method === 'GET') {
      return wrapMiddlewareJson({
        rsvpDraft: extractRsvpDraft(authInvite.extraFields),
      });
    }

    const config = getActiveAppConfig(snapshot);
    const cutoff = evaluateRsvpCutoff({
      rsvpOpen: config.rsvpOpen !== false,
      rsvpDeadlineDate: config.rsvpDeadlineDate || null,
      rsvpGracePeriodHours: Number(config.rsvpGracePeriodHours ?? 0),
      rsvpClosedMessage:
        config.rsvpClosedMessage || DEFAULT_RSVP_CLOSED_MESSAGE,
      timezone: config.timezone || 'America/Chicago',
    });
    if (!cutoff.isOpen) {
      return errorJson(403, cutoff.closedMessage);
    }

    const body = await readJsonBody(request);
    const parsed = RsvpDraftPatchSchema.safeParse(body);
    if (!parsed.success) {
      return errorJson(
        400,
        parsed.error.issues[0]?.message || 'Invalid RSVP draft payload.',
      );
    }

    const nowIso = new Date().toISOString();
    const savedDraft = store.mutate((draft) => {
      const target = draft.invitationCode.find((inv) => inv.id === authInvite.id);
      if (!target) return null;
      const { nextExtraFields, draft: nextDraft } = applyRsvpDraftPatch(
        target.extraFields,
        parsed.data,
        nowIso,
      );
      target.extraFields = nextExtraFields;
      return nextDraft;
    });

    return wrapMiddlewareJson({
      rsvpDraft: savedDraft,
    });
  }

  if (pathname === '/api/rsvp' && method === 'POST') {
    const body = await readJsonBody(request);
    const partyMemberUpdates = Array.isArray(body.partyMembers)
      ? body.partyMembers.filter(
        (m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'),
      )
      : [];
    for (const pm of partyMemberUpdates) {
      const fullName = typeof pm.fullName === 'string' ? pm.fullName.trim() : '';
      if (fullName && isPlaceholderPlusOneName(fullName)) {
        return errorJson(
          400,
          'Please enter a real full name instead of a placeholder like "Plus-One #1".',
        );
      }
    }

    const rawList = Array.isArray(body.rsvps)
      ? body.rsvps
      : body.subEventId
        ? [body]
        : [];

    const snapshotForRsvp = store.getSnapshot();
    const preCheckInvite = resolveActiveInvitation(snapshotForRsvp);
    const preCheckMembers = preCheckInvite
      ? getOrderedDemoHouseholdMembers(snapshotForRsvp, preCheckInvite).map((m) => {
        const incoming = partyMemberUpdates.find((pm) => pm.id === m.id);
        if (!incoming) return m;
        const trimmed = typeof incoming.fullName === 'string' ? incoming.fullName.trim() : '';
        return trimmed ? { ...m, fullName: trimmed } : m;
      })
      : [];
    const preCheckMemberById = new Map(preCheckMembers.map((m) => [m.id, m]));

    for (const entry of rawList) {
      if (entry && typeof entry === 'object') {
        const itemRec = entry as Record<string, unknown>;
        const rawStatus = itemRec.status;
        const hasMemberRsvps =
          Array.isArray(itemRec.memberRsvps) && itemRec.memberRsvps.length > 0;
        if (
          !hasMemberRsvps &&
          typeof rawStatus === 'string' &&
          rawStatus.trim().toLowerCase() !== 'attending' &&
          rawStatus.trim().toLowerCase() !== 'declined'
        ) {
          return errorJson(400, 'Please choose either Attending or Declined.');
        }
        if (hasMemberRsvps) {
          for (const rawMr of itemRec.memberRsvps as Array<Record<string, unknown>>) {
            if (!rawMr || typeof rawMr !== 'object') continue;
            const inlineName = typeof rawMr.fullName === 'string' ? rawMr.fullName.trim() : '';
            if (inlineName && isPlaceholderPlusOneName(inlineName)) {
              return errorJson(
                400,
                'Please enter a real full name instead of a placeholder like "Plus-One #1".',
              );
            }
            if (String(rawMr.status ?? '').trim().toLowerCase() === 'attending') {
              const member = preCheckMemberById.get(String(rawMr.householdMemberId ?? ''));
              const effectiveName = inlineName || member?.fullName || '';
              if (member && isPlaceholderPlusOneName(effectiveName)) {
                return errorJson(
                  400,
                  'Please enter the real full name for each attending plus-one guest before submitting.',
                );
              }
            }
          }
        } else if (
          String(rawStatus ?? 'attending').trim().toLowerCase() === 'attending' &&
          itemRec.plusOneNames !== undefined
        ) {
          const names = Array.isArray(itemRec.plusOneNames) ? itemRec.plusOneNames : [];
          for (const rawName of names) {
            const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
            if (!trimmed || isPlaceholderPlusOneName(trimmed)) {
              return errorJson(
                400,
                'Please enter a real full name instead of a placeholder like "Plus-One #1".',
              );
            }
          }
        }
      }
    }

    const updatedItems = store.mutate((draft) => {
      let invite = resolveActiveInvitation(draft);
      const nowIso = new Date().toISOString();
      if (!invite) {
        invite = {
          id: generateDemoId('inv'),
          code: 'DEMOGUEST',
          guestName: 'Demo Guest',
          householdName: 'Demo Household',
          email: 'guest@example.org',
          addressLine1: null,
          addressLine2: null,
          city: null,
          state: null,
          zipCode: null,
          country: 'United States',
          dietaryNotes: null,
          plusOneAllocations: 2,
          plusOneFirstName: null,
          plusOneLastName: null,
          partyGroup: 'Friends',
          partyTags: ['VIP'],
          extraFields: null,
          used: true,
          usedAt: nowIso,
          tableId: null,
          seatNumber: null,
          plusOneSeatNumbers: [],
          isSample: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        draft.invitationCode.push(invite);
        draft.householdMember.push(
          ...synthesizeDemoHouseholdMembersFromInvitations([invite], nowIso),
        );
      }

      if (!draft.householdMember.some((m) => m.invitationCodeId === invite!.id)) {
        draft.householdMember.push(
          ...synthesizeDemoHouseholdMembersFromInvitations([invite], nowIso),
        );
      }
      const inviteMembers = draft.householdMember
        .filter((m) => m.invitationCodeId === invite.id)
        .sort((a, b) => a.displayOrder - b.displayOrder);
      let primaryEmailUpdated = false;
      let primaryPhoneUpdated = false;
      if (partyMemberUpdates.length > 0) {
        for (const member of inviteMembers) {
          const incoming = partyMemberUpdates.find((pm) => pm.id === member.id);
          if (!incoming) continue;
          const trimmed = typeof incoming.fullName === 'string' ? incoming.fullName.trim() : '';
          if (trimmed && !isPlaceholderPlusOneName(trimmed)) {
            const parts = splitMemberFullName(trimmed);
            member.fullName = trimmed;
            member.firstName = parts.firstName;
            member.lastName = parts.lastName;
          }
          if (member.role !== 'CHILD' && incoming.email !== undefined) {
            member.email =
              typeof incoming.email === 'string' && incoming.email.trim()
                ? incoming.email.trim()
                : null;
          }
          if (member.role !== 'CHILD' && incoming.phone !== undefined) {
            member.phone =
              typeof incoming.phone === 'string' && incoming.phone.trim()
                ? incoming.phone.trim()
                : null;
          }
          if (typeof incoming.dietaryNotes === 'string') {
            member.dietaryNotes = incoming.dietaryNotes.trim() || null;
          }
          member.updatedAt = nowIso;
        }
        const primaryMember =
          inviteMembers.find((m) => m.role === 'PRIMARY') ?? inviteMembers[0] ?? null;
        if (primaryMember && primaryMember.role !== 'CHILD') {
          const primaryIncoming = partyMemberUpdates.find((pm) => pm.id === primaryMember.id);
          if (primaryIncoming) {
            primaryEmailUpdated = primaryIncoming.email !== undefined;
            primaryPhoneUpdated = primaryIncoming.phone !== undefined;
          }
        }
      }
      const validMemberIds = new Set(inviteMembers.map((m) => m.id));

      const results: Array<Record<string, unknown>> = [];
      for (const entry of rawList) {
        if (!entry || typeof entry !== 'object') continue;
        const item = entry as Record<string, unknown>;
        const subEventId =
          typeof item.subEventId === 'string' ? item.subEventId : '';
        if (!subEventId) continue;

        const rawMemberRsvps = Array.isArray(item.memberRsvps)
          ? item.memberRsvps.filter(
            (mr): mr is Record<string, unknown> =>
              Boolean(mr && typeof mr === 'object') &&
                typeof (mr as Record<string, unknown>).householdMemberId === 'string' &&
                validMemberIds.has(
                  (mr as Record<string, unknown>).householdMemberId as string,
                ),
          )
          : [];

        const hasExplicitMembers = rawMemberRsvps.length > 0;
        for (const mr of rawMemberRsvps) {
          const targetMember = inviteMembers.find((m) => m.id === mr.householdMemberId);
          if (!targetMember) continue;
          const inlineName = typeof mr.fullName === 'string' ? mr.fullName.trim() : '';
          if (
            targetMember.role !== 'PRIMARY' &&
            inlineName &&
            !isPlaceholderPlusOneName(inlineName)
          ) {
            const parts = splitMemberFullName(inlineName);
            targetMember.fullName = inlineName;
            targetMember.firstName = parts.firstName;
            targetMember.lastName = parts.lastName;
            targetMember.updatedAt = nowIso;
          }
        }
        const attendingMemberEntries = rawMemberRsvps.filter(
          (mr) => String(mr.status ?? '').toLowerCase() === 'attending',
        );

        const rawStatus =
          typeof item.status === 'string' ? item.status.trim().toLowerCase() : 'attending';
        const status: DemoRsvpStatus = hasExplicitMembers
          ? attendingMemberEntries.length > 0
            ? 'attending'
            : 'declined'
          : rawStatus === 'declined'
            ? 'declined'
            : 'attending';
        const isDeclined = status === 'declined';
        const plusOneCount = hasExplicitMembers
          ? Math.max(0, attendingMemberEntries.length - 1)
          : isDeclined
            ? 0
            : Math.max(0, Number(item.plusOneCount ?? 0) || 0);
        const existingIdx = draft.subEventRsvp.findIndex(
          (r) =>
            r.subEventId === subEventId && r.invitationCodeId === invite!.id,
        );
        const existingRsvp =
          existingIdx >= 0 ? draft.subEventRsvp[existingIdx] : null;
        const rawDietary =
          typeof item.dietaryNotes === 'string'
            ? item.dietaryNotes.trim()
            : undefined;
        const explicitClear = item.clearDietaryNotes === true;
        const hadExistingEventNote = Boolean(existingRsvp?.dietaryNotes?.trim());
        const shouldClearDietary =
          explicitClear || (rawDietary === '' && hadExistingEventNote);
        const dietaryNotes =
          rawDietary && rawDietary.length > 0
            ? rawDietary
            : shouldClearDietary
              ? ''
              : (existingRsvp?.dietaryNotes ?? invite.dietaryNotes ?? '');
        const mealSelections = hasExplicitMembers
          ? attendingMemberEntries
            .map((mr) =>
              typeof mr.mealOptionId === 'string' ? mr.mealOptionId.trim() : '',
            )
            .filter(Boolean)
          : !isDeclined && Array.isArray(item.mealSelections)
            ? item.mealSelections.filter((m): m is string => typeof m === 'string')
            : [];
        const customAnswers =
          !isDeclined &&
          item.customAnswers &&
          typeof item.customAnswers === 'object' &&
          !Array.isArray(item.customAnswers)
            ? (item.customAnswers as Record<string, unknown>)
            : {};
        const plusOneNames = hasExplicitMembers
          ? attendingMemberEntries
            .map((mr) =>
              inviteMembers.find((m) => m.id === mr.householdMemberId),
            )
            .filter((m): m is DemoHouseholdMemberRecord => Boolean(m && m.role !== 'PRIMARY'))
            .map((m) => m.fullName)
          : !isDeclined && Array.isArray(item.plusOneNames)
            ? item.plusOneNames.filter((n): n is string => typeof n === 'string')
            : [];

        const rsvpId =
          existingIdx >= 0
            ? draft.subEventRsvp[existingIdx].id
            : generateDemoId('rsvp');

        const record: DemoSubEventRsvpRecord = {
          id: rsvpId,
          subEventId,
          invitationCodeId: invite.id,
          status,
          plusOneCount,
          dietaryNotes,
          mealSelections,
          customAnswers,
          plusOneNames,
          createdAt:
            existingIdx >= 0 ? draft.subEventRsvp[existingIdx].createdAt : nowIso,
          updatedAt: nowIso,
        };

        if (existingIdx >= 0) {
          draft.subEventRsvp[existingIdx] = record;
        } else {
          draft.subEventRsvp.push(record);
        }

        draft.subEventMemberRsvp = draft.subEventMemberRsvp.filter(
          (mr) => mr.subEventRsvpId !== rsvpId,
        );
        const persistedMemberRsvps: DemoSubEventMemberRsvpRecord[] = hasExplicitMembers
          ? rawMemberRsvps.map((mr) => {
            const memberId = mr.householdMemberId as string;
            const mStatus: DemoRsvpStatus =
              String(mr.status ?? '').toLowerCase() === 'attending'
                ? 'attending'
                : 'declined';
            const mMeal =
              mStatus === 'attending' &&
                typeof mr.mealOptionId === 'string' &&
                mr.mealOptionId.trim()
                ? mr.mealOptionId.trim()
                : null;
            const mDiet =
              typeof mr.dietaryNotes === 'string'
                ? mr.dietaryNotes.trim() || null
                : null;
            const targetMember = inviteMembers.find((m) => m.id === memberId);
            if (targetMember && typeof mr.dietaryNotes === 'string') {
              targetMember.dietaryNotes = mDiet;
              targetMember.updatedAt = nowIso;
            }
            return {
              id: generateDemoId('mrsvp'),
              subEventRsvpId: rsvpId,
              householdMemberId: memberId,
              status: mStatus,
              mealOptionId: mMeal,
              dietaryNotes: mDiet ?? targetMember?.dietaryNotes ?? null,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
          })
          : inviteMembers.map((member, mIdx) => {
            const mStatus: DemoRsvpStatus = isDeclined
              ? 'declined'
              : mIdx <= plusOneCount
                ? 'attending'
                : 'declined';
            return {
              id: generateDemoId('mrsvp'),
              subEventRsvpId: rsvpId,
              householdMemberId: member.id,
              status: mStatus,
              mealOptionId:
                mStatus === 'attending' && mealSelections[mIdx]
                  ? mealSelections[mIdx]
                  : null,
              dietaryNotes:
                mStatus === 'attending'
                  ? member.dietaryNotes || (mIdx === 0 ? dietaryNotes || null : null)
                  : null,
              createdAt: nowIso,
              updatedAt: nowIso,
            };
          });
        draft.subEventMemberRsvp.push(...persistedMemberRsvps);

        invite.used = true;
        invite.usedAt = nowIso;
        if (rawDietary && rawDietary.length > 0) {
          invite.dietaryNotes = rawDietary;
        } else if (shouldClearDietary) {
          invite.dietaryNotes = '';
        }
        const baseExtra =
          invite.extraFields && typeof invite.extraFields === 'object'
            ? { ...invite.extraFields }
            : {};
        const prevDraft = extractRsvpDraft(baseExtra);
        const remainingEvents = prevDraft?.events ? { ...prevDraft.events } : undefined;
        if (remainingEvents) {
          delete remainingEvents[subEventId];
        }
        const nextDraftEvents =
          remainingEvents && Object.keys(remainingEvents).length > 0
            ? remainingEvents
            : undefined;
        const nextDraftPartyMembers =
          partyMemberUpdates.length > 0
            ? undefined
            : prevDraft?.partyMembers && prevDraft.partyMembers.length > 0
              ? prevDraft.partyMembers
              : undefined;
        const nextDraftAddress = prevDraft?.address;
        if (nextDraftEvents || nextDraftPartyMembers || nextDraftAddress) {
          baseExtra.rsvpDraft = {
            updatedAt: nowIso,
            ...(nextDraftPartyMembers ? { partyMembers: nextDraftPartyMembers } : {}),
            ...(nextDraftEvents ? { events: nextDraftEvents } : {}),
            ...(nextDraftAddress ? { address: nextDraftAddress } : {}),
          };
        } else {
          delete baseExtra.rsvpDraft;
        }
        const namedCompanion = inviteMembers.find(
          (m) => m.role !== 'PRIMARY' && !isPlaceholderPlusOneName(m.fullName),
        );
        const primaryMember =
          inviteMembers.find((m) => m.role === 'PRIMARY') ?? inviteMembers[0] ?? null;
        if (primaryEmailUpdated && primaryMember) {
          invite.email = primaryMember.email ?? null;
        }
        if (primaryPhoneUpdated && primaryMember) {
          if (primaryMember.phone) {
            baseExtra.phone = primaryMember.phone;
          } else {
            delete baseExtra.phone;
          }
        }
        invite.plusOneFirstName = namedCompanion?.firstName ?? null;
        invite.plusOneLastName = namedCompanion?.lastName ?? null;
        invite.extraFields = {
          ...baseExtra,
          plusOneCount,
        };
        if (plusOneNames.length > 0) {
          const parts = plusOneNames[0].trim().split(/\s+/);
          invite.plusOneFirstName = parts[0] || null;
          invite.plusOneLastName = parts.slice(1).join(' ') || null;
        }
        invite.updatedAt = nowIso;

        results.push({
          subEventId,
          status,
          plusOneCount,
          dietaryNotes,
          mealSelections,
          customAnswers,
          plusOneNames,
          memberRsvps: persistedMemberRsvps,
        });
      }

      pushAuditVersion(draft, 'InvitationCode', invite.id, invite, invite.guestName);
      return results;
    });

    return wrapMiddlewareJson(updatedItems);
  }

  return null;
}
