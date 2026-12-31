import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import {
  clearGuestInviteSessionCookie,
  getActivePhotoUploadSession,
  getGuestInviteSession,
  GUEST_INVITE_COOKIE,
  maybeHandleNodePhotoQrExchange,
} from '@/core/auth/guestInviteSession';
import {
  GUEST_PHOTO_COOKIE,
  clearPhotoUploadSessionCookie,
} from '@/core/auth/photoUploadToken';
import {
  clearGuestAuthCookie,
  isGuestRequest,
} from '@/core/auth/guest.server';
import {
  incrementInvitationSessionVersion,
  incrementTenantSessionVersion,
} from '@/core/auth/sessionVersion.node';
import { resolveTenantClaimsForSigning } from '@/core/auth/tenantClaims.node';
import { readRequestCookie } from '@/core/auth/tokenCookieHelpers';
import {
  buildGuestWorkspaceBootstrap,
  isBootstrapFlagEnabled,
} from '@/lib/guestPortalBootstrap';
import { isStaticExportBuild } from '@/lib/staticExport';
import type { GuestPortalSessionStatus } from '@/types/guestBootstrap';

const PRIVATE_SESSION_HEADERS = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
} as const;

async function hasActivePhotoQrSession(request: NextRequest): Promise<boolean> {
  if (typeof getActivePhotoUploadSession !== 'function') {
    return false;
  }
  const photoSession = await getActivePhotoUploadSession(request);
  return Boolean(photoSession);
}

function requestCarriesPhotoCookie(request: NextRequest, cookieVal: string | undefined): boolean {
  if (!cookieVal) return false;
  const rawHeader = request.headers?.get?.('cookie') ?? '';
  if (rawHeader.includes(GUEST_PHOTO_COOKIE)) {
    return true;
  }
  const hasDirectCookie = Boolean(
    request.cookies?.get?.(GUEST_PHOTO_COOKIE)?.value ||
      request.cookies?.get?.(`__Host-${GUEST_PHOTO_COOKIE}`)?.value
  );
  return hasDirectCookie || rawHeader === '';
}

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const { searchParams } = new URL(request.url);
  const bootstrapParam = searchParams.get('bootstrap');
  const includeBootstrap = isBootstrapFlagEnabled(bootstrapParam);

  if (isStaticExportBuild()) {
    return NextResponse.json(
      {
        status: 'none' as GuestPortalSessionStatus,
        isVerified: false,
        invitationCode: null,
        code: null,
        guestName: null,
        hasPasscodeSession: false,
      },
      { headers: PRIVATE_SESSION_HEADERS }
    );
  }

  if (typeof maybeHandleNodePhotoQrExchange === 'function') {
    const qrExchangeResponse = await maybeHandleNodePhotoQrExchange(request);
    if (qrExchangeResponse) {
      return qrExchangeResponse;
    }
  }

  const [existingInviteCookie, rawPhotoCookie] = await Promise.all([
    readRequestCookie(GUEST_INVITE_COOKIE, request, { suppressErrors: true }),
    readRequestCookie(GUEST_PHOTO_COOKIE, request, { suppressErrors: true }),
  ]);
  const existingPhotoCookie = requestCarriesPhotoCookie(request, rawPhotoCookie)
    ? rawPhotoCookie
    : undefined;

  const [inviteSession, hasPasscodeSession] = await Promise.all([
    getGuestInviteSession(request),
    isGuestRequest(request),
  ]);

  if (inviteSession) {
    const bootstrap = includeBootstrap
      ? await buildGuestWorkspaceBootstrap(inviteSession.code, request)
      : undefined;

    const inviteResponse = NextResponse.json(
      {
        status: 'invitation' as GuestPortalSessionStatus,
        isVerified: true,
        invitationCode: inviteSession.code,
        code: inviteSession.code,
        guestName: inviteSession.guestName,
        hasPasscodeSession,
        ...(bootstrap ? { bootstrap } : {}),
      },
      { headers: PRIVATE_SESSION_HEADERS }
    );
    if (
      existingPhotoCookie &&
      Boolean(request.headers?.get?.('cookie')?.includes(GUEST_PHOTO_COOKIE)) &&
      !(await hasActivePhotoQrSession(request))
    ) {
      clearPhotoUploadSessionCookie(inviteResponse, request);
    }
    return inviteResponse;
  }

  const activePhotoQr = await hasActivePhotoQrSession(request);
  const hasPhotoQrSession = hasPasscodeSession ? false : activePhotoQr;
  const status: GuestPortalSessionStatus = hasPasscodeSession
    ? 'passcode'
    : hasPhotoQrSession
      ? 'photo_qr'
      : 'none';

  const response = NextResponse.json(
    {
      status,
      isVerified: false,
      invitationCode: null,
      code: null,
      guestName: null,
      hasPasscodeSession,
    },
    { headers: PRIVATE_SESSION_HEADERS }
  );

  if (existingInviteCookie) {
    clearGuestInviteSessionCookie(response, request);
  }
  if (
    existingPhotoCookie &&
    Boolean(request.headers?.get?.('cookie')?.includes(GUEST_PHOTO_COOKIE)) &&
    !activePhotoQr
  ) {
    clearPhotoUploadSessionCookie(response, request);
  }

  return response;
});

export const DELETE = withApiMiddleware(async (request: NextRequest) => {
  const staticExport = isStaticExportBuild();
  const rawPhotoCookie = staticExport
    ? undefined
    : await readRequestCookie(GUEST_PHOTO_COOKIE, request, { suppressErrors: true });
  const existingPhotoCookie = requestCarriesPhotoCookie(request, rawPhotoCookie)
    ? rawPhotoCookie
    : undefined;

  const { searchParams } = new URL(request.url);
  const scopeParam = (searchParams.get('scope') ?? '').trim().toLowerCase();
  const revokePasscodeRequested =
    scopeParam === 'all' ||
    scopeParam === 'passcode' ||
    searchParams.get('revokePasscode') === '1';

  const [activeInvite, initialHasPasscodeSession, activePhotoQr] = staticExport
    ? [null, false, false]
    : await Promise.all([
      getGuestInviteSession(request),
      isGuestRequest(request),
      hasActivePhotoQrSession(request),
    ]);

  if (!staticExport && activeInvite?.code) {
    await incrementInvitationSessionVersion(activeInvite.code);
  }

  let hasPasscodeSession = initialHasPasscodeSession;
  if (!staticExport && revokePasscodeRequested && initialHasPasscodeSession) {
    const tenantClaims = await resolveTenantClaimsForSigning(request);
    await incrementTenantSessionVersion('guest', {
      siteId: tenantClaims.siteId,
      subdomain: tenantClaims.subdomain,
    });
    hasPasscodeSession = false;
  }

  const hasPhotoQrSession = hasPasscodeSession ? false : activePhotoQr;
  const status: GuestPortalSessionStatus = hasPasscodeSession
    ? 'passcode'
    : hasPhotoQrSession
      ? 'photo_qr'
      : 'none';

  const response = NextResponse.json(
    {
      status,
      isVerified: false,
      invitationCode: null,
      code: null,
      guestName: null,
      hasPasscodeSession,
    },
    { headers: PRIVATE_SESSION_HEADERS }
  );

  clearGuestInviteSessionCookie(response, request);
  if (revokePasscodeRequested && typeof clearGuestAuthCookie === 'function') {
    clearGuestAuthCookie(response, request);
  }
  if (
    existingPhotoCookie &&
    Boolean(request.headers?.get?.('cookie')?.includes(GUEST_PHOTO_COOKIE)) &&
    !activePhotoQr
  ) {
    clearPhotoUploadSessionCookie(response, request);
  }

  return response;
});
