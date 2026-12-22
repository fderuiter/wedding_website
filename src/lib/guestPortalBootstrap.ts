import type { NextRequest } from 'next/server';
import { subEventService } from '@/features/sub-events';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { prisma } from '@/lib/prisma';
import {
  buildHydratedGuestInvitation,
  getHydratedGuestInvitation,
  setHydratedGuestInvitation,
} from '@/lib/requestContext';
import { isStaticExportBuild } from '@/lib/staticExport';
import {
  isBootstrapFlagEnabled,
  type GuestBootstrapHouseholdMember,
  type GuestWorkspaceBootstrapSnapshot,
} from '@/types/guestBootstrap';
import { hasAddressCollectionTag } from '@/utils/addressCollectionTag';
import { parseExtraFields } from '@/utils/extraFields';
import { evaluateRsvpCutoff } from '@/utils/rsvpDeadline';
import type { RsvpDraftData } from '@/utils/rsvpPrompts';

export { isBootstrapFlagEnabled };

function normalizeBootstrapMembers(
  rawMembers: unknown
): GuestBootstrapHouseholdMember[] {
  if (!Array.isArray(rawMembers)) return [];
  return rawMembers
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string'
    )
    .map((item, idx) => ({
      id: String(item.id),
      fullName: typeof item.fullName === 'string' ? item.fullName : '',
      firstName: typeof item.firstName === 'string' ? item.firstName : '',
      lastName: typeof item.lastName === 'string' ? item.lastName : '',
      role:
        item.role === 'PRIMARY' ||
        item.role === 'PARTNER' ||
        item.role === 'CHILD' ||
        item.role === 'PLUS_ONE'
          ? item.role
          : 'PRIMARY',
      email: typeof item.email === 'string' ? item.email : null,
      phone: typeof item.phone === 'string' ? item.phone : null,
      dietaryNotes: typeof item.dietaryNotes === 'string' ? item.dietaryNotes : null,
      tags: Array.isArray(item.tags)
        ? item.tags.filter((t): t is string => typeof t === 'string')
        : [],
      displayOrder: typeof item.displayOrder === 'number' ? item.displayOrder : idx,
      seatNumber: typeof item.seatNumber === 'number' ? item.seatNumber : null,
    }));
}

export async function buildGuestWorkspaceBootstrap(
  code: string,
  request?: NextRequest
): Promise<GuestWorkspaceBootstrapSnapshot> {
  const normalizedCode = code.trim().toUpperCase();
  let hydrated = getHydratedGuestInvitation(normalizedCode, request);

  if (!hydrated && normalizedCode && !isStaticExportBuild()) {
    const delegate = (
      prisma as unknown as {
        invitationCode?: {
          findUnique?: (args: {
            where: { code: string; isSample: boolean };
            include: { members: { orderBy: { displayOrder: 'asc' } } };
          }) => Promise<Record<string, unknown> | null | undefined>;
        };
      }
    )?.invitationCode;

    if (typeof delegate?.findUnique === 'function') {
      const invite = await delegate.findUnique({
        where: { code: normalizedCode, isSample: false },
        include: {
          members: {
            orderBy: { displayOrder: 'asc' },
          },
        },
      });

      if (invite && invite.isSample !== true && !hasAddressCollectionTag(invite.partyTags)) {
        const resolvedGuestName =
          typeof invite.guestName === 'string' && invite.guestName.trim()
            ? invite.guestName
            : '';
        hydrated = buildHydratedGuestInvitation(invite, normalizedCode, resolvedGuestName);
        setHydratedGuestInvitation(hydrated, request);
      }
    }
  }

  const [
    events,
    householdProfile,
    rawRsvpStatus,
    appConfig,
    fallbackPlusOneAllocations,
    fallbackSavedPlusOneNames,
    fallbackRsvpDraft,
  ] = await Promise.all([
    subEventService.getScheduleForGuest(normalizedCode),
    Promise.resolve(subEventService.getHouseholdProfileForGuest(normalizedCode)).then(
      (res) => res ?? null
    ),
    Promise.resolve(subEventService.getRsvpStatus()),
    Promise.resolve(getAppConfig()).catch(() => null),
    hydrated
      ? Promise.resolve(hydrated.plusOneAllocations)
      : Promise.resolve(subEventService.getPlusOneAllowanceForGuest(normalizedCode)),
    hydrated
      ? Promise.resolve(hydrated.savedPlusOneNames)
      : Promise.resolve(subEventService.getSavedPlusOneNamesForGuest(normalizedCode)),
    hydrated
      ? Promise.resolve(null)
      : Promise.resolve(subEventService.getRsvpDraftForGuest(normalizedCode)).then(
        (res) => res ?? null
      ),
  ]);

  const rsvpStatus = rawRsvpStatus ?? evaluateRsvpCutoff(appConfig);
  const showAddToCalendar =
    (appConfig?.showAddToCalendar !== false) &&
    isFeatureEnabled('addToCalendar', appConfig?.modules);

  let rsvpDraft: RsvpDraftData | null = fallbackRsvpDraft;
  if (hydrated) {
    const extraRecord = parseExtraFields(hydrated.extraFields);
    rsvpDraft =
      extraRecord.rsvpDraft &&
      typeof extraRecord.rsvpDraft === 'object' &&
      !Array.isArray(extraRecord.rsvpDraft)
        ? (extraRecord.rsvpDraft as RsvpDraftData)
        : null;
  }

  return {
    address: {
      addressLine1: hydrated?.addressLine1 || '',
      addressLine2: hydrated?.addressLine2 || '',
      city: hydrated?.city || '',
      state: hydrated?.state || '',
      zipCode: hydrated?.zipCode || '',
      country: hydrated?.country || '',
    },
    householdName: householdProfile?.householdName ?? hydrated?.householdName ?? '',
    members: normalizeBootstrapMembers(householdProfile?.members),
    rsvpDraft,
    schedule: {
      events: Array.isArray(events) ? events : [],
      plusOneAllocations: hydrated ? hydrated.plusOneAllocations : (fallbackPlusOneAllocations ?? 0),
      savedPlusOneNames: hydrated ? hydrated.savedPlusOneNames : fallbackSavedPlusOneNames,
      rsvpOpen: rsvpStatus.isOpen,
      rsvpDeadlineDate: rsvpStatus.deadlineDate,
      rsvpFormattedDeadline: rsvpStatus.formattedDeadline,
      timezone: rsvpStatus.timezone,
      rsvpClosedMessage: rsvpStatus.closedMessage,
      showAddToCalendar,
    },
  };
}
