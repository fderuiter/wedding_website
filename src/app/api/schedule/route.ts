import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { subEventService } from '@/features/sub-events';
import { getAppConfig } from '@/lib/config';
import { isCalendarExportEnabled } from '@/utils/calendar';
import { evaluateRsvpCutoff } from '@/utils/rsvpDeadline';
import { extractVenueDateAndTime } from '@/utils/venueDateTime';

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const session = await getGuestInviteSession(request);
  const [
    schedule,
    plusOneAllocations,
    savedPlusOneNames,
    householdProfile,
    rawRsvpStatus,
    config,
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
    Promise.resolve(getAppConfig()).catch(() => null),
  ]);
  const rsvpStatus = rawRsvpStatus ?? evaluateRsvpCutoff();
  const effectiveTimezone = config?.timezone || rsvpStatus.timezone || 'UTC';
  const defaultEventDate =
    extractVenueDateAndTime(config?.weddingDate, effectiveTimezone).date || null;
  const canAddToCalendar = isCalendarExportEnabled(config);

  return NextResponse.json({
    success: true,
    data: schedule,
    isGuest: Boolean(session),
    guestName: session?.guestName || null,
    householdName: session ? (householdProfile?.householdName ?? null) : null,
    householdMembers: session ? (householdProfile?.members ?? []) : [],
    plusOneAllocations: session ? (plusOneAllocations ?? 0) : null,
    savedPlusOneNames: session ? savedPlusOneNames : [],
    rsvpOpen: rsvpStatus.isOpen,
    rsvpDeadlineDate: rsvpStatus.deadlineDate,
    rsvpFormattedDeadline: rsvpStatus.formattedDeadline,
    timezone: rsvpStatus.timezone,
    rsvpClosedMessage: rsvpStatus.closedMessage,
    defaultEventDate,
    canAddToCalendar,
  });
});
