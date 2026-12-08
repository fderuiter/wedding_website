import { isBootstrapFlagEnabled } from '@/types/guestBootstrap';
import { buildDemoHouseholdMembersForGuest } from '../../demoSeed';
import {
  findDemoGuestByCode,
  getActiveArchetypeDataset,
  getDemoState,
  getEffectiveDemoSettings,
  mutateActiveDataset,
  setDemoGuestSession,
} from '../../demoStore';
import {
  type DemoRouteContext,
  jsonResponse,
  nextDemoId,
  parseJsonBody,
} from '../http';
import {
  SHARED_DEMO_PASSCODES,
  buildDemoGuestBootstrap,
  isAddressCollectionOnly,
} from './shared';

export async function handleDemoGuestSessionAndAuthRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { path, method, init, rawInput, url } = ctx;

  // 1. Unified Guest Session Endpoint (#1277)
  if (path === '/api/guest/session') {
    if (method === 'DELETE') {
      const currentSession = getDemoState().guestSession;
      const hadPasscode =
        currentSession?.sessionType === 'passcode' ||
        Boolean(currentSession?.hasPasscodeSession);
      if (hadPasscode) {
        setDemoGuestSession({
          invitationCode: '',
          guestName: 'Wedding Guest',
          sessionType: 'passcode',
          hasPasscodeSession: true,
        });
        return jsonResponse({
          status: 'passcode',
          isVerified: false,
          invitationCode: null,
          code: null,
          guestName: null,
          hasPasscodeSession: true,
        });
      }
      setDemoGuestSession(null);
      return jsonResponse({
        status: 'none',
        isVerified: false,
        invitationCode: null,
        code: null,
        guestName: null,
        hasPasscodeSession: false,
      });
    }
    if (method === 'GET') {
      const includeBootstrap = isBootstrapFlagEnabled(url.searchParams.get('bootstrap'));
      const session = getDemoState().guestSession;
      if (session?.sessionType === 'passcode') {
        return jsonResponse({
          status: 'passcode',
          isVerified: false,
          invitationCode: null,
          code: null,
          guestName: null,
          hasPasscodeSession: true,
        });
      }
      const activeGuest = session?.invitationCode
        ? findDemoGuestByCode(session.invitationCode)
        : null;
      if (!session || !activeGuest) {
        if (session?.hasPasscodeSession) {
          return jsonResponse({
            status: 'passcode',
            isVerified: false,
            invitationCode: null,
            code: null,
            guestName: null,
            hasPasscodeSession: true,
          });
        }
        return jsonResponse({
          status: 'none',
          isVerified: false,
          invitationCode: null,
          code: null,
          guestName: null,
          hasPasscodeSession: false,
        });
      }
      return jsonResponse({
        status: 'invitation',
        isVerified: true,
        invitationCode: activeGuest.code,
        code: activeGuest.code,
        guestName: activeGuest.guestName || session.guestName,
        hasPasscodeSession: Boolean(session.hasPasscodeSession),
        ...(includeBootstrap ? { bootstrap: buildDemoGuestBootstrap(activeGuest) } : {}),
      });
    }
  }

  // 2. Guest Login & Passcode / Invite Session
  if (path === '/api/guest/login' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const rawCode = String(body.passcode ?? body.code ?? '').trim();
    if (!rawCode) {
      return jsonResponse(
        { success: false, error: 'Invitation code or passcode is required.' },
        400,
      );
    }

    const matchedGuest = findDemoGuestByCode(rawCode);
    if (matchedGuest) {
      setDemoGuestSession({
        invitationCode: matchedGuest.code,
        guestName: matchedGuest.guestName,
      });
      const nowIso = new Date().toISOString();
      mutateActiveDataset((current) => ({
        ...current,
        broadcastMessages: current.broadcastMessages.map((msg) => {
          let changed = false;
          const nextRecipients = msg.recipients.map((rcpt) => {
            if (
              rcpt.invitationCodeId === matchedGuest.id &&
              (rcpt.status === 'SENT' || rcpt.status === 'DELIVERED')
            ) {
              changed = true;
              return { ...rcpt, status: 'VIEWED' as const, viewedAt: nowIso };
            }
            return rcpt;
          });
          if (!changed) return msg;
          return {
            ...msg,
            recipients: nextRecipients,
            viewedCount: nextRecipients.filter((r) => r.status === 'VIEWED').length,
          };
        }),
      }));

      const payload = {
        success: true,
        authenticated: true,
        sessionType: 'invite' as const,
        code: matchedGuest.code,
        guestName: matchedGuest.guestName,
      };
      return jsonResponse({ ...payload, data: payload });
    }

    const upperCode = rawCode.toUpperCase();
    if (SHARED_DEMO_PASSCODES.has(upperCode)) {
      const firstInvitee = getActiveArchetypeDataset().guests.find(
        (g) => !isAddressCollectionOnly(g.partyTags),
      );
      if (firstInvitee) {
        setDemoGuestSession({
          invitationCode: firstInvitee.code,
          guestName: firstInvitee.guestName,
          sessionType: 'invite',
          hasPasscodeSession: true,
        });
      } else {
        setDemoGuestSession({
          invitationCode: '',
          guestName: 'Wedding Guest',
          sessionType: 'passcode',
          hasPasscodeSession: true,
        });
      }
      const payload = {
        success: true,
        authenticated: true,
        sessionType: 'shared' as const,
        code: firstInvitee?.code ?? upperCode,
        guestName: firstInvitee?.guestName ?? 'Invited Guest',
      };
      return jsonResponse({ ...payload, data: payload });
    }

    return jsonResponse(
      {
        success: false,
        error: 'Invalid invitation code or passcode.',
      },
      401,
    );
  }

  // 2b. Guest Sign-In Link Recovery (simulated locally without external traffic)
  if (path === '/api/guest/recover' && (method === 'GET' || method === 'POST')) {
    const {
      RECOVERY_CONFIRMATION_MESSAGE,
      claimRecoveryCooldown,
      findUnambiguousRecoverableInvitation,
      hasRecoveryHoneypotTripped,
      isHouseholdOnRecoveryCooldown,
      isRecoveryIdentifierOnCooldown,
      parseRecoveryIdentifier,
    } = await import('@/utils/guestSignInRecovery');

    if (method === 'GET') {
      const capability = {
        messagingActive: true,
        emailActive: true,
        smsActive: false,
      };
      return jsonResponse({ success: true, data: capability });
    }

    const body = await parseJsonBody(init, rawInput);
    if (hasRecoveryHoneypotTripped(body)) {
      return jsonResponse({
        success: true,
        message: RECOVERY_CONFIRMATION_MESSAGE,
      });
    }

    const parsed = parseRecoveryIdentifier({
      identifier: typeof body.identifier === 'string' ? body.identifier : undefined,
      query: typeof body.query === 'string' ? body.query : undefined,
      email: typeof body.email === 'string' ? body.email : undefined,
      name: typeof body.name === 'string' ? body.name : undefined,
    });
    if (!parsed.ok) {
      return jsonResponse({ success: false, error: parsed.error }, 400);
    }

    const dataset = getActiveArchetypeDataset();
    const demoScope = 'demo';
    if (isRecoveryIdentifierOnCooldown(parsed.data, undefined, demoScope)) {
      return jsonResponse({
        success: true,
        message: RECOVERY_CONFIRMATION_MESSAGE,
      });
    }

    const candidates = dataset.guests.map((g) => ({
      id: g.id,
      code: g.code,
      guestName: g.guestName,
      householdName: g.householdName,
      email: g.email,
      plusOneFirstName: g.plusOneFirstName,
      plusOneLastName: g.plusOneLastName,
      partyTags: g.partyTags,
      isSample: false,
      members: buildDemoHouseholdMembersForGuest(g),
    }));

    const matched = findUnambiguousRecoverableInvitation(candidates, parsed.data);
    if (matched) {
      const cooldownKey = `demo:${matched.invitation.id}`;
      if (!isHouseholdOnRecoveryCooldown(cooldownKey)) {
        const emailDest =
          matched.preferredEmail ||
          matched.invitation.email ||
          matched.invitation.members?.find((m) => m.role !== 'CHILD' && m.email)?.email ||
          null;
        const phoneDest =
          matched.invitation.members?.find((m) => m.role !== 'CHILD' && m.phone)?.phone || null;
        const channel: 'EMAIL' | 'SMS' | null = emailDest ? 'EMAIL' : phoneDest ? 'SMS' : null;
        const destination = channel === 'EMAIL' ? emailDest : phoneDest;

        if (channel && destination) {
          const settings = getEffectiveDemoSettings();
          const cleanBaseUrl = String(
            settings.baseUrl || 'https://showcase.wedding-demo.org',
          ).replace(/\/+$/, '');
          const rsvpUrl = `${cleanBaseUrl}/guest?code=${encodeURIComponent(matched.invitation.code)}`;
          const coupleNames =
            String(settings.heroTitle || '') ||
            [settings.partner1Name, settings.partner2Name].filter(Boolean).join(' & ') ||
            'Our Wedding';
          const nowIso = new Date().toISOString();
          const broadcastId = nextDemoId('demo-bcast-recover');

          mutateActiveDataset((current) => ({
            ...current,
            broadcastMessages: [
              {
                id: broadcastId,
                subject:
                  channel === 'EMAIL'
                    ? `Your Guest Portal Sign-In Link — ${coupleNames}`
                    : '',
                body:
                  channel === 'EMAIL'
                    ? `Hello ${matched.invitation.guestName},\n\nHere is your personal one-click sign-in link for ${coupleNames}:\n\n${rsvpUrl}`
                    : `${coupleNames}: Open your personal one-click Guest Portal & RSVP sign-in link for ${matched.invitation.guestName}: ${rsvpUrl}`,
                channel,
                status: 'SENT',
                audienceLabel: 'Sign-In Link Recovery',
                recipientCount: 1,
                sentCount: 1,
                failedCount: 0,
                viewedCount: 0,
                scheduledAt: null,
                sentAt: nowIso,
                createdBy: 'Guest Self-Service Recovery',
                createdAt: nowIso,
                updatedAt: nowIso,
                recipients: [
                  {
                    id: `${broadcastId}-r1`,
                    broadcastId,
                    invitationCodeId: matched.invitation.id,
                    recipientName: matched.invitation.guestName,
                    recipientEmail: channel === 'EMAIL' ? destination : null,
                    recipientPhone: channel === 'SMS' ? destination : null,
                    channel,
                    status: 'SENT',
                    sentAt: nowIso,
                    viewedAt: null,
                    errorMessage: null,
                  },
                ],
              },
              ...current.broadcastMessages,
            ],
          }));
          claimRecoveryCooldown({
            householdKey: cooldownKey,
            parsedIdentifier: parsed.data,
            invitation: matched.invitation,
            scopePrefix: demoScope,
          });
        }
      }
    }

    return jsonResponse({
      success: true,
      message: RECOVERY_CONFIRMATION_MESSAGE,
    });
  }

  // 3. Guest Invitation Lookup (by name, email, or household)
  if (path === '/api/guest/lookup' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const rawEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const rawName = String(
      body.name ?? body.guestName ?? body.fullName ?? body.query ?? '',
    )
      .trim()
      .toLowerCase();

    if (!rawEmail && rawName.length < 2) {
      return jsonResponse(
        {
          success: false,
          error: 'Please enter your full name or email address to look up your invitation.',
        },
        400,
      );
    }

    const candidates = getActiveArchetypeDataset().guests.filter(
      (g) => !isAddressCollectionOnly(g.partyTags),
    );
    const matches = candidates.filter((g) => {
      const adultMembers = buildDemoHouseholdMembersForGuest(g).filter(
        (m) => m.role !== 'CHILD',
      );
      if (rawEmail) {
        if (g.email && g.email.trim().toLowerCase() === rawEmail) {
          return true;
        }
        if (adultMembers.some((m) => m.email && m.email.trim().toLowerCase() === rawEmail)) {
          return true;
        }
      }
      if (rawName) {
        const guestName = g.guestName.toLowerCase();
        const householdName = (g.householdName || '').toLowerCase();
        if (guestName.includes(rawName) || householdName.includes(rawName)) {
          return true;
        }
        if (adultMembers.some((m) => m.fullName.toLowerCase().includes(rawName))) {
          return true;
        }
      }
      return false;
    });
    const matched = matches[0];

    if (!matched) {
      return jsonResponse(
        {
          success: false,
          error:
            'No matching invitation was found. Please check your spelling or contact the couple.',
        },
        404,
      );
    }

    const matchSummaries = matches.map((g) => ({
      code: g.code,
      guestName: g.guestName,
      householdName: g.householdName ?? '',
    }));
    const payload = {
      found: true,
      code: matched.code,
      guestName: matched.guestName,
      householdName: matched.householdName ?? '',
      matches: matchSummaries,
    };
    return jsonResponse({
      success: true,
      ...payload,
      data: payload,
    });
  }

  // 3b. Guest Name Lookup (host-configurable RSVP entry policy)
  if (path === '/api/guest/name-lookup' && method === 'POST') {
    const settings = getEffectiveDemoSettings();
    const rsvpAccessMode = settings.rsvpAccessMode ?? 'PASSCODE_AND_NAME';
    if (rsvpAccessMode === 'CODE_ONLY') {
      return jsonResponse(
        {
          success: false,
          error:
            'Household name lookup is disabled for this event. Please enter your personal invitation code.',
        },
        403,
      );
    }

    if (rsvpAccessMode === 'PASSCODE_AND_NAME') {
      const state = getDemoState();
      const hasPasscode =
        state.guestSession?.sessionType === 'passcode' ||
        Boolean(state.guestSession?.hasPasscodeSession);
      const isAdmin = state.persona === 'admin';
      const existingInvite = Boolean(
        state.guestSession?.invitationCode &&
          findDemoGuestByCode(state.guestSession.invitationCode),
      );

      if (!hasPasscode && !isAdmin && !existingInvite) {
        return jsonResponse(
          {
            success: false,
            error:
              'Please sign in with the shared event passcode first, or enter your personal invitation code.',
          },
          401,
        );
      }
    }

    const {
      filterInvitationsByVerifier,
      findMatchingInvitationsByName,
      parseGuestLookupFullName,
    } = await import('@/utils/guestSignInRecovery');

    const body = await parseJsonBody(init, rawInput);
    const rawFullName = typeof body.fullName === 'string' ? body.fullName : '';
    const parsedName = parseGuestLookupFullName(rawFullName);
    if (!parsedName.ok) {
      return jsonResponse({ success: false, error: parsedName.error }, 400);
    }

    const dataset = getActiveArchetypeDataset();
    const eligibleGuests = dataset.guests.filter(
      (g) => Boolean(g.code.trim()) && !isAddressCollectionOnly(g.partyTags),
    );
    const candidates = eligibleGuests.map((g) => ({
      id: g.id,
      code: g.code,
      guestName: g.guestName,
      householdName: g.householdName,
      email: g.email,
      zipCode: g.zipCode,
      plusOneFirstName: g.plusOneFirstName,
      plusOneLastName: g.plusOneLastName,
      partyTags: g.partyTags,
      isSample: false,
      members: buildDemoHouseholdMembersForGuest(g),
    }));

    const matchedInvitations = findMatchingInvitationsByName(candidates, parsedName.data);
    const notFoundMessage =
      'We could not find a matching household. Please check the spelling of your first and last name, or enter your personal invitation code.';

    if (matchedInvitations.length === 0) {
      return jsonResponse({ success: false, error: notFoundMessage }, 404);
    }

    let selectedCandidate = matchedInvitations.length === 1 ? matchedInvitations[0] : null;
    if (matchedInvitations.length > 1) {
      const rawVerifier = typeof body.verifier === 'string' ? body.verifier.trim() : '';
      if (!rawVerifier) {
        return jsonResponse({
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
        return jsonResponse({ success: false, error: notFoundMessage }, 404);
      }
      selectedCandidate = narrowed[0];
    }

    const selectedGuest = eligibleGuests.find((g) => g.id === selectedCandidate?.id);
    if (!selectedGuest) {
      return jsonResponse({ success: false, error: notFoundMessage }, 404);
    }

    const previousSession = getDemoState().guestSession;
    const hadPasscode =
      previousSession?.sessionType === 'passcode' ||
      Boolean(previousSession?.hasPasscodeSession);
    setDemoGuestSession({
      invitationCode: selectedGuest.code,
      guestName: selectedGuest.guestName,
      sessionType: 'invite',
      ...(hadPasscode ? { hasPasscodeSession: true } : {}),
    });

    const nowIso = new Date().toISOString();
    mutateActiveDataset((current) => ({
      ...current,
      broadcastMessages: current.broadcastMessages.map((msg) => {
        let changed = false;
        const nextRecipients = msg.recipients.map((rcpt) => {
          if (
            rcpt.invitationCodeId === selectedGuest.id &&
            (rcpt.status === 'SENT' || rcpt.status === 'DELIVERED')
          ) {
            changed = true;
            return { ...rcpt, status: 'VIEWED' as const, viewedAt: nowIso };
          }
          return rcpt;
        });
        if (!changed) return msg;
        return {
          ...msg,
          recipients: nextRecipients,
          viewedCount: nextRecipients.filter((r) => r.status === 'VIEWED').length,
        };
      }),
    }));

    const includeBootstrap = isBootstrapFlagEnabled(url.searchParams.get('bootstrap'));
    return jsonResponse({
      success: true,
      status: 'authenticated',
      valid: true,
      guestName: selectedGuest.guestName,
      code: selectedGuest.code,
      ...(includeBootstrap ? { bootstrap: buildDemoGuestBootstrap(selectedGuest) } : {}),
    });
  }

  // 4. Guest Logout
  if (path === '/api/guest/logout' && method === 'POST') {
    setDemoGuestSession(null);
    return jsonResponse({ success: true, data: { success: true } });
  }

  return null;
}
