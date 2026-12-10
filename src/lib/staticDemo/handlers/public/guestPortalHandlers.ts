import { isBootstrapFlagEnabled } from '@/types/guestBootstrap';
import {
  RECOVERY_CONFIRMATION_MESSAGE,
  claimRecoveryCooldown,
  filterInvitationsByVerifier,
  findMatchingInvitationsByName,
  findUnambiguousRecoverableInvitation,
  hasRecoveryHoneypotTripped,
  isEmailProviderActive,
  isHouseholdOnRecoveryCooldown,
  isRecoveryIdentifierOnCooldown,
  isSmsProviderActive,
  markHouseholdRecoverySent,
  parseGuestLookupFullName,
  parseRecoveryIdentifier,
} from '@/utils/guestSignInRecovery';
import { splitMemberFullName } from '@/utils/invitationValidation';
import {
  extractRsvpDraft,
  isPlaceholderPlusOneName,
} from '@/utils/rsvpPrompts';
import {
  getActiveAppConfig,
  getOrderedDemoHouseholdMembers,
  pushAuditVersion,
  toAdminConfigDto,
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
  DemoHouseholdRole,
  DemoInvitationCodeRecord,
  NormalizedDemoRequest,
  StaticDemoStore,
} from '../../types';
import {
  buildStaticDemoGuestBootstrap,
  hasUnpromotedAddressCollectionTag,
  resolveActiveInvitation,
} from './shared';

function generateRandomInviteCode(existingCodes: Set<string>): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 25; attempt += 1) {
    let code = '';
    for (let i = 0; i < 8; i += 1) {
      code += chars[(attempt * 7 + i * 13 + existingCodes.size) % chars.length];
    }
    if (!existingCodes.has(code)) {
      return code;
    }
  }
  return `GUEST${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

export async function handleGuestPortalPublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, request, searchParams } = req;

  if (pathname === '/api/guest/session' && (method === 'GET' || method === 'DELETE')) {
    const respondSession = (payload: Record<string, unknown>) =>
      wrapMiddlewareJson({
        success: true,
        ...payload,
        data: payload,
      });

    if (method === 'DELETE') {
      const nextSession = store.mutate((draft) => {
        if (draft.guestSession?.sessionType === 'invite') {
          if (draft.guestSession.hasPasscodeSession) {
            draft.guestSession = {
              code: 'WEDDING2026',
              guestName: 'Wedding Guest',
              sessionType: 'guest',
              hasPasscodeSession: true,
            };
          } else {
            draft.guestSession = null;
          }
        }
        return draft.guestSession;
      });
      const hasPasscode =
        nextSession?.sessionType === 'guest' || Boolean(nextSession?.hasPasscodeSession);
      return respondSession({
        status: hasPasscode ? 'passcode' : 'none',
        isVerified: false,
        invitationCode: null,
        code: null,
        guestName: null,
        hasPasscodeSession: hasPasscode,
      });
    }

    const snapshot = store.getSnapshot();
    const session = snapshot.guestSession;
    if (!session) {
      return respondSession({
        status: 'none',
        isVerified: false,
        invitationCode: null,
        code: null,
        guestName: null,
        hasPasscodeSession: false,
      });
    }

    const matchedInvite =
      session.sessionType === 'invite'
        ? snapshot.invitationCode.find(
          (inv) => inv.code.toUpperCase() === session.code.toUpperCase(),
        )
        : null;

    if (session.sessionType === 'invite') {
      if (!matchedInvite || hasUnpromotedAddressCollectionTag(matchedInvite.partyTags)) {
        const hadPasscode = Boolean(session.hasPasscodeSession);
        store.mutate((draft) => {
          if (draft.guestSession?.sessionType === 'invite') {
            draft.guestSession = draft.guestSession.hasPasscodeSession
              ? {
                code: 'WEDDING2026',
                guestName: 'Wedding Guest',
                sessionType: 'guest',
                hasPasscodeSession: true,
              }
              : null;
          }
        });
        return respondSession({
          status: hadPasscode ? 'passcode' : 'none',
          isVerified: false,
          invitationCode: null,
          code: null,
          guestName: null,
          hasPasscodeSession: hadPasscode,
        });
      }
      const includeBootstrap = isBootstrapFlagEnabled(searchParams.get('bootstrap'));
      return respondSession({
        status: 'invitation',
        isVerified: true,
        invitationCode: matchedInvite.code,
        code: matchedInvite.code,
        guestName: matchedInvite.guestName,
        hasPasscodeSession: Boolean(session.hasPasscodeSession),
        ...(includeBootstrap
          ? { bootstrap: buildStaticDemoGuestBootstrap(snapshot, matchedInvite) }
          : {}),
      });
    }

    return respondSession({
      status: 'passcode',
      isVerified: false,
      invitationCode: null,
      code: null,
      guestName: null,
      hasPasscodeSession: true,
    });
  }

  if (pathname === '/api/guest/login' && method === 'POST') {
    const body = await readJsonBody(request);
    const passcode =
      typeof body.passcode === 'string' && body.passcode.trim()
        ? body.passcode.trim()
        : typeof body.code === 'string'
          ? body.code.trim()
          : '';
    if (!passcode) {
      return errorJson(400, 'Passcode or invitation code is required.');
    }

    const snapshot = store.getSnapshot();
    const matchedInvite = snapshot.invitationCode.find(
      (inv) => inv.code.toLowerCase() === passcode.toLowerCase(),
    );

    if (matchedInvite) {
      if (hasUnpromotedAddressCollectionTag(matchedInvite.partyTags)) {
        return errorJson(401, 'Invalid passcode or invitation code.');
      }
      store.mutate((draft) => {
        const nowIso = new Date().toISOString();
        const hadPasscode =
          draft.guestSession?.sessionType === 'guest' ||
          Boolean(draft.guestSession?.hasPasscodeSession);
        draft.guestSession = {
          code: matchedInvite.code,
          guestName: matchedInvite.guestName,
          sessionType: 'invite',
          ...(hadPasscode ? { hasPasscodeSession: true } : {}),
        };
        for (const rec of draft.broadcastRecipient) {
          if (rec.invitationCodeId === matchedInvite.id && rec.status === 'SENT') {
            rec.status = 'VIEWED';
            rec.updatedAt = nowIso;
          }
        }
      });
      return wrapMiddlewareJson({
        success: true,
        sessionType: 'invitation',
        guestName: matchedInvite.guestName,
      });
    }

    if (
      passcode.toLowerCase() === 'wedding2026' ||
      passcode.toLowerCase() === 'demo' ||
      passcode.length >= 4
    ) {
      store.mutate((draft) => {
        draft.guestSession = {
          code: passcode.toUpperCase(),
          guestName: 'Wedding Guest',
          sessionType: 'guest',
          hasPasscodeSession: true,
        };
      });
      return wrapMiddlewareJson({
        success: true,
        sessionType: 'guest',
      });
    }

    return errorJson(401, 'Invalid passcode or invitation code.');
  }

  if (pathname === '/api/guest/logout' && method === 'POST') {
    store.mutate((draft) => {
      draft.guestSession = null;
    });
    return wrapMiddlewareJson({ success: true, data: { success: true } });
  }

  if (pathname === '/api/guest/recover' && (method === 'GET' || method === 'POST')) {
    const snapshot = store.getSnapshot();
    const adminConfigView = toAdminConfigDto(getActiveAppConfig(snapshot));
    const emailActive = isEmailProviderActive(adminConfigView);
    const smsActive = isSmsProviderActive(adminConfigView);
    const messagingActive = emailActive || smsActive;

    if (method === 'GET') {
      return wrapMiddlewareJson(
        {
          messagingActive,
          emailActive,
          smsActive,
        },
        {
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    }

    const body = await readJsonBody(request);
    if (hasRecoveryHoneypotTripped(body)) {
      return wrapMiddlewareJson(
        {
          success: true,
          message: RECOVERY_CONFIRMATION_MESSAGE,
        },
        {
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    }

    const parsed = parseRecoveryIdentifier({
      identifier: typeof body.identifier === 'string' ? body.identifier : undefined,
      query: typeof body.query === 'string' ? body.query : undefined,
      email: typeof body.email === 'string' ? body.email : undefined,
      name: typeof body.name === 'string' ? body.name : undefined,
    });
    if (!parsed.ok) {
      return errorJson(400, parsed.error);
    }

    if (!messagingActive) {
      return errorJson(
        503,
        'Outbound email or SMS delivery is not configured on this site. Please contact the hosts directly.',
      );
    }

    const staticDemoScope = `staticDemo:${snapshot.activeArchetype}`;
    if (isRecoveryIdentifierOnCooldown(parsed.data, undefined, staticDemoScope)) {
      return wrapMiddlewareJson(
        {
          success: true,
          message: RECOVERY_CONFIRMATION_MESSAGE,
        },
        {
          headers: { 'Cache-Control': 'no-store' },
        },
      );
    }

    const candidates = snapshot.invitationCode.map((inv) => ({
      ...inv,
      members: getOrderedDemoHouseholdMembers(snapshot, inv),
    }));
    const matched = findUnambiguousRecoverableInvitation(candidates, parsed.data);

    if (matched) {
      const { invitation, preferredEmail } = matched;
      const cooldownKey = `${staticDemoScope}:${invitation.id}`;
      if (!isHouseholdOnRecoveryCooldown(cooldownKey)) {
        const adultMembers = invitation.members.filter((m) => m.role !== 'CHILD');
        const resolvedEmail =
          preferredEmail ||
          (invitation.email && invitation.email.trim() ? invitation.email.trim() : null) ||
          adultMembers.find((m) => m.email && m.email.trim())?.email?.trim() ||
          null;
        const resolvedPhone =
          adultMembers.find((m) => m.phone && m.phone.trim())?.phone?.trim() || null;

        const channel: 'EMAIL' | 'SMS' | null =
          emailActive && resolvedEmail
            ? 'EMAIL'
            : smsActive && resolvedPhone
              ? 'SMS'
              : null;
        const destination = channel === 'EMAIL' ? resolvedEmail : resolvedPhone;

        if (channel && destination) {
          const activeConfig = getActiveAppConfig(snapshot);
          const fallbackOrigin = new URL(request.url).origin;
          const cleanBaseUrl = (activeConfig.baseUrl || fallbackOrigin).replace(/\/+$/, '');
          const rsvpUrl = `${cleanBaseUrl}/guest?code=${encodeURIComponent(invitation.code)}`;
          const coupleLabel =
            activeConfig.heroTitle ||
            [activeConfig.partner1Name, activeConfig.partner2Name].filter(Boolean).join(' & ') ||
            'Our Wedding';

          store.mutate((draft) => {
            const nowIso = new Date().toISOString();
            const broadcastId = generateDemoId('broadcast-recovery');
            draft.broadcastMessage.unshift({
              id: broadcastId,
              channel,
              subject:
                channel === 'EMAIL'
                  ? `Your Guest Portal Sign-In Link — ${coupleLabel}`
                  : null,
              body:
                channel === 'EMAIL'
                  ? `Hello ${invitation.guestName},\n\nHere is your personal one-click sign-in link for ${coupleLabel}:\n\n${rsvpUrl}`
                  : `${coupleLabel}: Open your personal one-click Guest Portal & RSVP sign-in link for ${invitation.guestName}: ${rsvpUrl}`,
              targetFilters: { recovery: true, invitationCodeId: invitation.id },
              status: 'COMPLETED',
              totalRecipients: 1,
              sentCount: 1,
              failedCount: 0,
              scheduledFor: null,
              sentAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            draft.broadcastRecipient.unshift({
              id: generateDemoId('brecip-recovery'),
              broadcastId,
              invitationCodeId: invitation.id,
              guestName: invitation.guestName,
              destination,
              status: 'SENT',
              error: null,
              sentAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
          });
          markHouseholdRecoverySent(cooldownKey);
          claimRecoveryCooldown({
            householdKey: cooldownKey,
            parsedIdentifier: parsed.data,
            invitation,
            scopePrefix: staticDemoScope,
          });
        }
      }
    }

    return wrapMiddlewareJson(
      {
        success: true,
        message: RECOVERY_CONFIRMATION_MESSAGE,
      },
      {
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }

  if (pathname === '/api/guest/lookup' && method === 'POST') {
    const body = await readJsonBody(request);
    const query =
      typeof body.query === 'string'
        ? body.query.trim()
        : typeof body.name === 'string'
          ? body.name.trim()
          : typeof body.email === 'string'
            ? body.email.trim()
            : '';

    if (!query) {
      return errorJson(400, 'Please enter your name or email.');
    }

    const snapshot = store.getSnapshot();
    const lowered = query.toLowerCase();
    const found = snapshot.invitationCode.find((inv) => {
      if (hasUnpromotedAddressCollectionTag(inv.partyTags)) return false;
      if (
        inv.guestName.toLowerCase().includes(lowered) ||
        (inv.email && inv.email.toLowerCase() === lowered) ||
        inv.code.toLowerCase() === lowered
      ) {
        return true;
      }
      return (snapshot.householdMember ?? []).some(
        (m) =>
          m.invitationCodeId === inv.id &&
          m.role !== 'CHILD' &&
          (m.fullName.toLowerCase().includes(lowered) ||
            (m.email && m.email.toLowerCase() === lowered)),
      );
    });

    if (!found) {
      return errorJson(404, 'No invitation found matching the provided details.');
    }

    store.mutate((draft) => {
      draft.guestSession = {
        code: found.code,
        guestName: found.guestName,
        sessionType: 'invite',
      };
    });

    return wrapMiddlewareJson({
      success: true,
      guestName: found.guestName,
      code: found.code,
      data: {
        guestName: found.guestName,
        code: found.code,
      },
    });
  }

  if (pathname === '/api/guest/name-lookup' && method === 'POST') {
    const snapshot = store.getSnapshot();
    const config = getActiveAppConfig(snapshot);
    const rsvpAccessMode = config.rsvpAccessMode ?? 'PASSCODE_AND_NAME';

    if (rsvpAccessMode === 'CODE_ONLY') {
      return errorJson(
        403,
        'Household name lookup is disabled for this event. Please enter your personal invitation code.',
      );
    }

    if (rsvpAccessMode === 'PASSCODE_AND_NAME') {
      const hasPasscode =
        snapshot.guestSession?.sessionType === 'guest' ||
        Boolean(snapshot.guestSession?.hasPasscodeSession);
      const isAdmin = snapshot.isAdminAuthenticated;
      const existingInvite = snapshot.guestSession?.sessionType === 'invite';

      if (!hasPasscode && !isAdmin && !existingInvite) {
        return errorJson(
          401,
          'Please sign in with the shared event passcode first, or enter your personal invitation code.',
        );
      }
    }

    const body = await readJsonBody(request);
    const rawFullName = typeof body.fullName === 'string' ? body.fullName : '';
    const parsedName = parseGuestLookupFullName(rawFullName);
    if (!parsedName.ok) {
      return errorJson(400, parsedName.error);
    }

    const eligibleInvitations = snapshot.invitationCode.filter(
      (inv) => Boolean(inv.code.trim()) && !hasUnpromotedAddressCollectionTag(inv.partyTags),
    );
    const candidates = eligibleInvitations.map((inv) => ({
      ...inv,
      isSample: false,
      members: getOrderedDemoHouseholdMembers(snapshot, inv),
    }));

    const matchedInvitations = findMatchingInvitationsByName(candidates, parsedName.data);
    const notFoundMessage =
      'We could not find a matching household. Please check the spelling of your first and last name, or enter your personal invitation code.';

    if (matchedInvitations.length === 0) {
      return errorJson(404, notFoundMessage);
    }

    let selectedCandidate = matchedInvitations.length === 1 ? matchedInvitations[0] : null;
    if (matchedInvitations.length > 1) {
      const rawVerifier = typeof body.verifier === 'string' ? body.verifier.trim() : '';
      if (!rawVerifier) {
        return wrapMiddlewareJson({
          success: false,
          status: 'disambiguation_required',
          requiresVerifier: true,
          message:
            'Multiple households match that name. Please enter one additional detail—such as a partner or co-guest name, email address, or postal code—to confirm your household.',
        });
      }
      const narrowed = filterInvitationsByVerifier(
        matchedInvitations,
        rawVerifier,
        parsedName.data,
      );
      if (narrowed.length !== 1) {
        return errorJson(404, notFoundMessage);
      }
      selectedCandidate = narrowed[0];
    }

    const selectedInvite = eligibleInvitations.find((inv) => inv.id === selectedCandidate?.id);
    if (!selectedInvite) {
      return errorJson(404, notFoundMessage);
    }

    store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const hadPasscode =
        draft.guestSession?.sessionType === 'guest' ||
        Boolean(draft.guestSession?.hasPasscodeSession);
      draft.guestSession = {
        code: selectedInvite.code,
        guestName: selectedInvite.guestName,
        sessionType: 'invite',
        ...(hadPasscode ? { hasPasscodeSession: true } : {}),
      };
      for (const rec of draft.broadcastRecipient) {
        if (rec.invitationCodeId === selectedInvite.id && rec.status === 'SENT') {
          rec.status = 'VIEWED';
          rec.updatedAt = nowIso;
        }
      }
    });

    const includeBootstrap = isBootstrapFlagEnabled(searchParams.get('bootstrap'));
    return wrapMiddlewareJson({
      success: true,
      status: 'authenticated',
      valid: true,
      guestName: selectedInvite.guestName,
      code: selectedInvite.code,
      ...(includeBootstrap
        ? { bootstrap: buildStaticDemoGuestBootstrap(store.getSnapshot(), selectedInvite) }
        : {}),
    });
  }

  if (pathname === '/api/guest/address' && (method === 'GET' || method === 'PUT')) {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const invite = resolveActiveInvitation(snapshot);
      if (!invite) {
        return errorJson(401, 'Unauthorized. Please enter your invitation code.');
      }
      return wrapMiddlewareJson({
        guestName: invite.guestName,
        householdName: invite.householdName || '',
        code: invite.code,
        addressLine1: invite.addressLine1 || '',
        addressLine2: invite.addressLine2 || '',
        city: invite.city || '',
        state: invite.state || '',
        zipCode: invite.zipCode || '',
        country: invite.country || '',
        members: getOrderedDemoHouseholdMembers(snapshot, invite),
        rsvpDraft: extractRsvpDraft(invite.extraFields),
      });
    }

    const body = await readJsonBody(request);
    if (Array.isArray(body.plusOneNames)) {
      for (const rawName of body.plusOneNames) {
        const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
        if (!trimmed || isPlaceholderPlusOneName(trimmed)) {
          return errorJson(
            400,
            'Please enter a real full name instead of a placeholder like "Plus-One #1".',
          );
        }
      }
    }
    if (Array.isArray(body.members)) {
      const snap = store.getSnapshot();
      const currentInvite = resolveActiveInvitation(snap);
      const existingMembers = currentInvite
        ? getOrderedDemoHouseholdMembers(snap, currentInvite)
        : [];
      const existingById = new Map(existingMembers.map((m) => [m.id, m]));
      if (currentInvite) {
        const hasExtraOrUnknown =
          body.members.length > existingMembers.length ||
          body.members.some(
            (raw) =>
              !raw ||
              typeof raw !== 'object' ||
              typeof (raw as Record<string, unknown>).id !== 'string' ||
              !existingById.has(String((raw as Record<string, unknown>).id))
          );
        if (hasExtraOrUnknown) {
          return errorJson(
            400,
            'Cannot add household members beyond your allocated invitation slots.'
          );
        }
      }
      for (const rawMember of body.members) {
        if (!rawMember || typeof rawMember !== 'object') continue;
        const rec = rawMember as Record<string, unknown>;
        const existing = typeof rec.id === 'string' ? existingById.get(rec.id) : undefined;
        const role = existing?.role ?? 'PLUS_ONE';
        const fullName = String(rec.fullName ?? '').trim();
        const isAllowedOpenSlot = role === 'PLUS_ONE' && fullName === 'Open Plus-One Slot';
        if (fullName && !isAllowedOpenSlot && isPlaceholderPlusOneName(fullName)) {
          return errorJson(
            400,
            'Please enter a real full name instead of a placeholder like "Plus-One #1".',
          );
        }
      }
    }
    const updated = store.mutate((draft) => {
      const invite = resolveActiveInvitation(draft);
      if (!invite) return null;
      const nowIso = new Date().toISOString();
      invite.addressLine1 =
        typeof body.addressLine1 === 'string'
          ? body.addressLine1
          : invite.addressLine1;
      invite.addressLine2 =
        typeof body.addressLine2 === 'string'
          ? body.addressLine2
          : invite.addressLine2;
      invite.city = typeof body.city === 'string' ? body.city : invite.city;
      invite.state = typeof body.state === 'string' ? body.state : invite.state;
      invite.zipCode =
        typeof body.zipCode === 'string' ? body.zipCode : invite.zipCode;
      invite.country =
        typeof body.country === 'string' ? body.country : invite.country;
      if (typeof body.householdName === 'string') {
        invite.householdName = body.householdName.trim() || null;
      }

      if (Array.isArray(body.members) && body.members.length > 0) {
        const existingMembers = getOrderedDemoHouseholdMembers(draft, invite);
        const existingById = new Map(existingMembers.map((m) => [m.id, m]));
        const nextMembers: DemoHouseholdMemberRecord[] = [];
        body.members.forEach((raw, idx) => {
          if (!raw || typeof raw !== 'object') return;
          const rec = raw as Record<string, unknown>;
          const existing =
            typeof rec.id === 'string' ? existingById.get(rec.id) : undefined;
          const rawName =
            typeof rec.fullName === 'string' ? rec.fullName.trim() : '';
          const fullName =
            !rawName && existing?.role === 'PLUS_ONE'
              ? 'Open Plus-One Slot'
              : rawName;
          if (!fullName) return;
          const isOpenPlusOne = isPlaceholderPlusOneName(fullName);
          const parts = isOpenPlusOne
            ? { firstName: '', lastName: '' }
            : splitMemberFullName(fullName);
          const roleRaw = typeof rec.role === 'string' ? rec.role.toUpperCase() : '';
          const role: DemoHouseholdRole =
            idx === 0
              ? 'PRIMARY'
              : roleRaw === 'PARTNER' || roleRaw === 'CHILD' || roleRaw === 'PLUS_ONE'
                ? roleRaw
                : (existing?.role && existing.role !== 'PRIMARY'
                  ? existing.role
                  : 'PLUS_ONE');
          nextMembers.push({
            id: existing?.id ?? generateDemoId('member'),
            invitationCodeId: invite.id,
            firstName:
              typeof rec.firstName === 'string' && rec.firstName.trim()
                ? rec.firstName.trim()
                : parts.firstName,
            lastName:
              typeof rec.lastName === 'string' && rec.lastName.trim()
                ? rec.lastName.trim()
                : parts.lastName,
            fullName,
            role,
            email:
              rec.email !== undefined
                ? typeof rec.email === 'string' && rec.email.trim()
                  ? rec.email.trim()
                  : null
                : (existing?.email ?? null),
            phone:
              rec.phone !== undefined
                ? typeof rec.phone === 'string' && rec.phone.trim()
                  ? rec.phone.trim()
                  : null
                : (existing?.phone ?? null),
            dietaryNotes:
              rec.dietaryNotes !== undefined
                ? typeof rec.dietaryNotes === 'string' && rec.dietaryNotes.trim()
                  ? rec.dietaryNotes.trim()
                  : null
                : (existing?.dietaryNotes ?? null),
            tags: existing?.tags ?? [],
            displayOrder: idx,
            seatNumber: existing?.seatNumber ?? null,
            createdAt: existing?.createdAt ?? nowIso,
            updatedAt: nowIso,
          });
        });

        if (nextMembers.length > 0) {
          draft.householdMember = draft.householdMember
            .filter((m) => m.invitationCodeId !== invite.id)
            .concat(nextMembers);
          const primary = nextMembers[0];
          invite.guestName = primary.fullName;
          invite.email = primary.email;
          invite.dietaryNotes = primary.dietaryNotes;
          invite.plusOneAllocations = Math.max(
            invite.plusOneAllocations,
            nextMembers.length - 1,
          );
          const namedCompanion = nextMembers.find(
            (m) => m.role !== 'PRIMARY' && !isPlaceholderPlusOneName(m.fullName),
          );
          invite.plusOneFirstName = namedCompanion?.firstName ?? null;
          invite.plusOneLastName = namedCompanion?.lastName ?? null;
        }
      }

      if (invite.extraFields && typeof invite.extraFields === 'object') {
        const prevDraft = extractRsvpDraft(invite.extraFields);
        const nextExtra = { ...invite.extraFields };
        if (prevDraft?.events && Object.keys(prevDraft.events).length > 0) {
          nextExtra.rsvpDraft = {
            updatedAt: nowIso,
            events: prevDraft.events,
          };
        } else {
          delete nextExtra.rsvpDraft;
        }
        invite.extraFields = nextExtra;
      }

      invite.updatedAt = nowIso;
      return {
        guestName: invite.guestName,
        householdName: invite.householdName || '',
        code: invite.code,
        addressLine1: invite.addressLine1 || '',
        addressLine2: invite.addressLine2 || '',
        city: invite.city || '',
        state: invite.state || '',
        zipCode: invite.zipCode || '',
        country: invite.country || '',
        members: getOrderedDemoHouseholdMembers(draft, invite),
        rsvpDraft: extractRsvpDraft(invite.extraFields),
      };
    });

    if (!updated) {
      return errorJson(404, 'Invitation code not found.');
    }
    return wrapMiddlewareJson(updated);
  }

  if (pathname === '/api/guest/address/public' && method === 'POST') {
    const body = await readJsonBody(request);
    const honeypotVal =
      body.website || body.honeypot || body.hp_field || body.confirm_email;
    if (typeof honeypotVal === 'string' && honeypotVal.trim().length > 0) {
      return wrapMiddlewareJson({
        success: true,
        message: 'Address submitted successfully.',
      });
    }

    const guestName =
      typeof body.guestName === 'string'
        ? body.guestName.trim()
        : typeof body.name === 'string'
          ? body.name.trim()
          : '';
    const addressLine1 =
      typeof body.addressLine1 === 'string'
        ? body.addressLine1.trim()
        : typeof body.streetAddress === 'string'
          ? body.streetAddress.trim()
          : '';
    const city = typeof body.city === 'string' ? body.city.trim() : '';
    const state = typeof body.state === 'string' ? body.state.trim() : '';
    const zipCode =
      typeof body.zipCode === 'string'
        ? body.zipCode.trim()
        : typeof body.postalCode === 'string'
          ? body.postalCode.trim()
          : '';

    if (!guestName) {
      return errorJson(400, 'Please enter your full name.');
    }
    if (!addressLine1) {
      return errorJson(400, 'Street address is required.', {
        details: {
          _errors: [],
          addressLine1: { _errors: ['Street address is required.'] },
        },
      });
    }
    if (!city) {
      return errorJson(400, 'City is required.', {
        details: {
          _errors: [],
          city: { _errors: ['City is required.'] },
        },
      });
    }
    if (!state) {
      return errorJson(400, 'State / Province is required.', {
        details: {
          _errors: [],
          state: { _errors: ['State / Province is required.'] },
        },
      });
    }
    if (!zipCode) {
      return errorJson(400, 'ZIP / Postal code is required.', {
        details: {
          _errors: [],
          zipCode: { _errors: ['ZIP / Postal code is required.'] },
        },
      });
    }
    const rawEmail = typeof body.email === 'string' ? body.email.trim() : '';
    if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      return errorJson(400, 'Invalid email address.', {
        details: {
          _errors: [],
          email: { _errors: ['Invalid email address.'] },
        },
      });
    }

    const rawPhone =
      typeof body.phone === 'string' && body.phone.trim()
        ? body.phone.trim()
        : typeof body.mobile === 'string' && body.mobile.trim()
          ? body.mobile.trim()
          : typeof body.phoneNumber === 'string' && body.phoneNumber.trim()
            ? body.phoneNumber.trim()
            : '';
    const rawNotes =
      typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim()
        : typeof body.householdNotes === 'string' && body.householdNotes.trim()
          ? body.householdNotes.trim()
          : '';

    const rawDietaryNotes =
      typeof body.dietaryNotes === 'string' && body.dietaryNotes.trim()
        ? body.dietaryNotes.trim()
        : '';
    const rawPartner =
      body.partner && typeof body.partner === 'object' && !Array.isArray(body.partner)
        ? (body.partner as Record<string, unknown>)
        : null;
    const partnerFullName =
      rawPartner && typeof rawPartner.fullName === 'string'
        ? rawPartner.fullName.trim()
        : '';
    const partnerEmail =
      rawPartner && typeof rawPartner.email === 'string'
        ? rawPartner.email.trim()
        : '';
    if (partnerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(partnerEmail)) {
      return errorJson(400, 'Invalid partner email address.');
    }
    const partnerPhone =
      rawPartner && typeof rawPartner.phone === 'string'
        ? rawPartner.phone.trim()
        : '';
    const partnerDietary =
      rawPartner && typeof rawPartner.dietaryNotes === 'string'
        ? rawPartner.dietaryNotes.trim()
        : '';
    const parsedChildren = Array.isArray(body.children)
      ? body.children
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .map((c) => ({
          fullName: typeof c.fullName === 'string' ? c.fullName.trim() : '',
          dietaryNotes:
            typeof c.dietaryNotes === 'string' ? c.dietaryNotes.trim() : '',
        }))
        .filter((c) => c.fullName.length > 0)
      : [];

    const outcome = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const appendSubmittedMembers = (targetInvite: DemoInvitationCodeRecord) => {
        if (!draft.householdMember.some((m) => m.invitationCodeId === targetInvite.id)) {
          draft.householdMember.push(
            ...synthesizeDemoHouseholdMembersFromInvitations([targetInvite], nowIso),
          );
        }
        const existingForInvite = draft.householdMember
          .filter((m) => m.invitationCodeId === targetInvite.id)
          .sort((a, b) => a.displayOrder - b.displayOrder);
        const primaryMember = existingForInvite[0];
        if (primaryMember) {
          if (!primaryMember.email && rawEmail) primaryMember.email = rawEmail;
          if (!primaryMember.phone && rawPhone) primaryMember.phone = rawPhone;
          if (!primaryMember.dietaryNotes && rawDietaryNotes) {
            primaryMember.dietaryNotes = rawDietaryNotes;
          }
          primaryMember.updatedAt = nowIso;
        }
        let nextOrder = existingForInvite.length;
        const hasName = (candidate: string) =>
          draft.householdMember.some(
            (m) =>
              m.invitationCodeId === targetInvite.id &&
              m.fullName.trim().toLowerCase() === candidate.toLowerCase(),
          );
        if (partnerFullName && !hasName(partnerFullName)) {
          const pParts = splitMemberFullName(partnerFullName);
          draft.householdMember.push({
            id: generateDemoId('member'),
            invitationCodeId: targetInvite.id,
            firstName: pParts.firstName,
            lastName: pParts.lastName,
            fullName: partnerFullName,
            role: 'PARTNER',
            email: partnerEmail || null,
            phone: partnerPhone || null,
            dietaryNotes: partnerDietary || null,
            tags: [],
            displayOrder: nextOrder++,
            seatNumber: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
          if (!targetInvite.plusOneFirstName && !targetInvite.plusOneLastName) {
            targetInvite.plusOneFirstName = pParts.firstName;
            targetInvite.plusOneLastName = pParts.lastName;
          }
        }
        for (const child of parsedChildren) {
          if (hasName(child.fullName)) continue;
          const cParts = splitMemberFullName(child.fullName);
          draft.householdMember.push({
            id: generateDemoId('member'),
            invitationCodeId: targetInvite.id,
            firstName: cParts.firstName,
            lastName: cParts.lastName,
            fullName: child.fullName,
            role: 'CHILD',
            email: null,
            phone: null,
            dietaryNotes: child.dietaryNotes || null,
            tags: ['kid'],
            displayOrder: nextOrder++,
            seatNumber: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
        const totalMembers = draft.householdMember.filter(
          (m) => m.invitationCodeId === targetInvite.id,
        ).length;
        targetInvite.plusOneAllocations = Math.max(
          targetInvite.plusOneAllocations,
          totalMembers - 1,
        );
      };

      const matchedRecord = draft.invitationCode.find((inv) => {
        if (inv.isSample) return false;
        if (rawEmail && inv.email && inv.email.toLowerCase() === rawEmail.toLowerCase()) {
          return true;
        }
        return inv.guestName.trim().toLowerCase() === guestName.toLowerCase();
      });

      const existingAddressLine1 = matchedRecord?.addressLine1?.trim() ?? '';
      const hasAddressConflict = Boolean(
        matchedRecord &&
          existingAddressLine1 &&
          addressLine1 &&
          existingAddressLine1.toLowerCase() !== addressLine1.toLowerCase(),
      );

      if (matchedRecord && !hasAddressConflict) {
        if (!matchedRecord.email?.trim() && rawEmail) {
          matchedRecord.email = rawEmail;
        }
        if (
          !matchedRecord.householdName?.trim() &&
          typeof body.householdName === 'string' &&
          body.householdName.trim()
        ) {
          matchedRecord.householdName = body.householdName.trim();
        }
        if (!existingAddressLine1 && addressLine1) {
          matchedRecord.addressLine1 = addressLine1;
        }
        if (
          !matchedRecord.addressLine2?.trim() &&
          typeof body.addressLine2 === 'string' &&
          body.addressLine2.trim()
        ) {
          matchedRecord.addressLine2 = body.addressLine2.trim();
        }
        if (!matchedRecord.city?.trim() && city) {
          matchedRecord.city = city;
        }
        if (!matchedRecord.state?.trim() && state) {
          matchedRecord.state = state;
        }
        if (!matchedRecord.zipCode?.trim() && zipCode) {
          matchedRecord.zipCode = zipCode;
        }
        if (
          !matchedRecord.country?.trim() &&
          typeof body.country === 'string' &&
          body.country.trim()
        ) {
          matchedRecord.country = body.country.trim();
        }
        if (rawPhone || rawNotes) {
          const nextExtra: Record<string, unknown> =
            matchedRecord.extraFields && typeof matchedRecord.extraFields === 'object'
              ? { ...matchedRecord.extraFields }
              : {};
          if (rawPhone) {
            if (!nextExtra.phone) nextExtra.phone = rawPhone;
            if (!nextExtra.mobile) nextExtra.mobile = rawPhone;
          }
          if (rawNotes) {
            nextExtra.householdNotes = nextExtra.householdNotes
              ? `${String(nextExtra.householdNotes)}; ${rawNotes}`
              : rawNotes;
          }
          matchedRecord.extraFields = nextExtra;
        }
        if (!matchedRecord.dietaryNotes?.trim() && rawDietaryNotes) {
          matchedRecord.dietaryNotes = rawDietaryNotes;
        }
        appendSubmittedMembers(matchedRecord);
        matchedRecord.updatedAt = nowIso;
        pushAuditVersion(draft, 'InvitationCode', matchedRecord.id, matchedRecord, guestName);
        return { record: matchedRecord, status: 200 as const };
      }

      const existingCodes = new Set(
        draft.invitationCode.map((i) => i.code.toUpperCase()),
      );
      const code = generateRandomInviteCode(existingCodes);
      const extraFields: Record<string, unknown> = {};
      if (rawPhone) {
        extraFields.phone = rawPhone;
        extraFields.mobile = rawPhone;
      }
      if (rawNotes) {
        extraFields.householdNotes = rawNotes;
      }

      const newInvite: DemoInvitationCodeRecord = {
        id: generateDemoId('inv'),
        code,
        guestName,
        householdName:
          typeof body.householdName === 'string' && body.householdName.trim()
            ? body.householdName.trim()
            : guestName,
        email: rawEmail || null,
        addressLine1,
        addressLine2:
          typeof body.addressLine2 === 'string' ? body.addressLine2.trim() : null,
        city,
        state: state || null,
        zipCode: zipCode || null,
        country:
          typeof body.country === 'string' && body.country.trim()
            ? body.country.trim()
            : 'United States',
        dietaryNotes: rawDietaryNotes || null,
        plusOneAllocations: (partnerFullName ? 1 : 0) + parsedChildren.length,
        plusOneFirstName: partnerFullName ? splitMemberFullName(partnerFullName).firstName : null,
        plusOneLastName: partnerFullName ? splitMemberFullName(partnerFullName).lastName : null,
        partyGroup: 'Address Book',
        partyTags: ['Submitted Address', 'address-collection'],
        extraFields: Object.keys(extraFields).length > 0 ? extraFields : null,
        used: false,
        usedAt: null,
        tableId: null,
        seatNumber: null,
        plusOneSeatNumbers: [],
        isSample: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      draft.invitationCode.unshift(newInvite);
      const primaryParts = splitMemberFullName(guestName);
      draft.householdMember.push({
        id: generateDemoId('member'),
        invitationCodeId: newInvite.id,
        firstName: primaryParts.firstName,
        lastName: primaryParts.lastName,
        fullName: guestName,
        role: 'PRIMARY',
        email: rawEmail || null,
        phone: rawPhone || null,
        dietaryNotes: rawDietaryNotes || null,
        tags: [...newInvite.partyTags],
        displayOrder: 0,
        seatNumber: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      appendSubmittedMembers(newInvite);
      pushAuditVersion(draft, 'InvitationCode', newInvite.id, newInvite, guestName);
      return { record: newInvite, status: 201 as const };
    });

    return wrapMiddlewareJson(
      {
        success: true,
        message: 'Address submitted successfully.',
        code: outcome.record.code,
        data: {
          id: outcome.record.id,
          code: outcome.record.code,
          guestName: outcome.record.guestName,
        },
      },
      { status: outcome.status },
    );
  }

  return null;
}
