import { NextRequest } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { apiJson } from '@/utils/apiResponse';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { subEventService } from '@/features/sub-events';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { evaluateRsvpCutoff } from '@/utils/rsvpDeadline';

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const session = await getGuestInviteSession(request);
  const [
    schedule,
    plusOneAllocations,
    savedPlusOneNames,
    householdProfile,
    rawRsvpStatus,
    rsvpDraft,
    appConfig,
  ] = await Promise.all([
    subEventService.getScheduleForGuest(session?.code),
    session?.code && typeof subEventService.getPlusOneAllowanceForGuest === 'function'
      ? Promise.resolve(subEventService.getPlusOneAllowanceForGuest(session.code))
      : Promise.resolve(null),
    session?.code && typeof subEventService.getSavedPlusOneNamesForGuest === 'function'
      ? Promise.resolve(subEventService.getSavedPlusOneNamesForGuest(session.code))
      : Promise.resolve([]),
    session?.code && typeof subEventService.getHouseholdProfileForGuest === 'function'
      ? Promise.resolve(subEventService.getHouseholdProfileForGuest(session.code)).then(
        (res) => res ?? null
      )
      : Promise.resolve(null),
    typeof subEventService.getRsvpStatus === 'function'
      ? Promise.resolve(subEventService.getRsvpStatus())
      : Promise.resolve(undefined),
    session?.code && typeof subEventService.getRsvpDraftForGuest === 'function'
      ? Promise.resolve(subEventService.getRsvpDraftForGuest(session.code)).then(
        (res) => res ?? null
      )
      : Promise.resolve(null),
    typeof getAppConfig === 'function'
      ? Promise.resolve(getAppConfig()).catch(() => null)
      : Promise.resolve(null),
  ]);
  const rsvpStatus = rawRsvpStatus ?? evaluateRsvpCutoff();
  const showAddToCalendar =
    (appConfig?.showAddToCalendar !== false) &&
    isFeatureEnabled('addToCalendar', appConfig?.modules);

  return apiJson({
    success: true,
    data: schedule,
    isGuest: Boolean(session),
    invitationCode: session?.code || null,
    guestName: session?.guestName || null,
    householdName: session ? (householdProfile?.householdName ?? null) : null,
    householdMembers: session ? (householdProfile?.members ?? []) : [],
    plusOneAllocations: session ? (plusOneAllocations ?? 0) : null,
    savedPlusOneNames: session ? savedPlusOneNames : [],
    rsvpDraft: session ? rsvpDraft : null,
    rsvpOpen: rsvpStatus.isOpen,
    rsvpDeadlineDate: rsvpStatus.deadlineDate,
    rsvpFormattedDeadline: rsvpStatus.formattedDeadline,
    timezone: rsvpStatus.timezone,
    rsvpClosedMessage: rsvpStatus.closedMessage,
    showAddToCalendar,
  });
});
