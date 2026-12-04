import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import {
  clearGuestInviteSessionCookie,
  getActivePhotoUploadSession,
  getGuestInviteSession,
  GUEST_INVITE_COOKIE,
} from '@/core/auth/guestInviteSession';
import { isGuestRequest } from '@/core/auth/guest.server';
import { readRequestCookie } from '@/core/auth/tokenCookieHelpers';
import {
  buildGuestWorkspaceBootstrap,
  isBootstrapFlagEnabled,
} from '@/lib/guestPortalBootstrap';

type GuestPortalSessionStatus = 'invitation' | 'passcode' | 'photo_qr' | 'none';

const PRIVATE_SESSION_HEADERS = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
} as const;

function isStaticExportBuild(): boolean {
  return (
    process.env.STATIC_EXPORT === 'true' ||
    process.env.STATIC_EXPORT === '1' ||
    process.env.npm_lifecycle_event === 'build:export'
  );
}

async function hasActivePhotoQrSession(request: NextRequest): Promise<boolean> {
  if (typeof getActivePhotoUploadSession !== 'function') {
    return false;
  }
  const photoSession = await getActivePhotoUploadSession(request);
  return Boolean(photoSession);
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

  const existingInviteCookie = await readRequestCookie(GUEST_INVITE_COOKIE, request, {
    suppressErrors: true,
  });

  const [inviteSession, hasPasscodeSession] = await Promise.all([
    getGuestInviteSession(request),
    isGuestRequest(request),
  ]);

  if (inviteSession) {
    const bootstrap = includeBootstrap
      ? await buildGuestWorkspaceBootstrap(inviteSession.code, request)
      : undefined;

    return NextResponse.json(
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
  }

  const hasPhotoQrSession = hasPasscodeSession ? false : await hasActivePhotoQrSession(request);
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

  return response;
});

export const DELETE = withApiMiddleware(async (request: NextRequest) => {
  const staticExport = isStaticExportBuild();
  const hasPasscodeSession = staticExport ? false : await isGuestRequest(request);
  const hasPhotoQrSession =
    staticExport || hasPasscodeSession ? false : await hasActivePhotoQrSession(request);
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

  return response;
});
