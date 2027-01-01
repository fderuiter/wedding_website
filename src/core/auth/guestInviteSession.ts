import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { NextRequest, NextResponse, after } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  getAuthoritativeAppConfig,
  getAuthoritativeSessionVersions,
} from '@/lib/config';
import {
  buildHydratedGuestInvitation,
  getOrLoadGuestSession,
  setHydratedGuestInvitation,
} from '@/lib/requestContext';
import {
  isBootstrapFlagEnabled,
  type GuestWorkspaceBootstrapSnapshot,
} from '@/types/guestBootstrap';
import { hasAddressCollectionTag } from '@/utils/addressCollectionTag';
import { getSafeCallbackUrl, normalizeSafeCallbackPath } from '@/utils/safeCallbackUrl';
import { isStaticExportBuild } from '@/lib/staticExport';
import { redirectWithSeeOther } from './adminPageGuard';
import { getRawSignedAdminSession, isAdminRequest } from './auth.server';
import { getRawSignedGuestSession, isGuestRequest } from './guest.server';
import { verifyGuestInternalHeaders } from './guestHeaderSignature';
import {
  GUEST_INVITE_COOKIE,
  type GuestInviteSessionPayload,
  clearGuestInviteSessionCookie,
  getSignedGuestInviteSession,
  setGuestInviteSessionCookie,
  signGuestInviteSessionToken,
  verifyGuestInviteSessionToken,
} from './guestInviteToken';
import {
  GUEST_PHOTO_COOKIE,
  PHOTO_QR_QUERY_PARAM,
  type PhotoUploadSessionPayload,
  clearPhotoUploadSessionCookie,
  isPhotoScopedPagePath,
  setPhotoUploadSessionCookie,
  signPhotoUploadSessionToken,
  verifyPhotoQrLinkToken,
  verifyPhotoUploadSessionToken,
} from './photoUploadToken';
import {
  resolveEdgeRequestSubdomain,
  verifyEdgeTenantClaims,
} from './tenantClaims';
import {
  resolveTenantClaimsForSigning,
  verifyNodeTenantClaims,
} from './tenantClaims.node';
import {
  readRequestCookie,
  readRequestCookieCandidates,
} from './tokenCookieHelpers';

export const PRIVATE_SESSION_HEADERS = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
} as const;

export {
  GUEST_INVITE_COOKIE,
  type GuestInviteSessionPayload,
  clearGuestInviteSessionCookie,
  setGuestInviteSessionCookie,
  signGuestInviteSessionToken,
  verifyGuestInviteSessionToken,
};

interface InvitationLookupRecord extends Record<string, unknown> {
  code?: string;
  guestName?: string;
  email?: string | null;
  isSample?: boolean;
  partyTags?: unknown;
  sessionVersion?: number;
}

interface InvitationCodeLookupDelegate {
  findUnique?: (args: {
    where: { code: string; isSample: boolean };
    include?: { members: { orderBy: { displayOrder: 'asc' } } };
  }) => Promise<InvitationLookupRecord | null | undefined>;
  findFirst?: (args: {
    where: { code: { equals: string; mode: 'insensitive' }; isSample: boolean };
    include?: { members: { orderBy: { displayOrder: 'asc' } } };
  }) => Promise<InvitationLookupRecord | null | undefined>;
}

async function runAfterOrInline(task: () => Promise<void>): Promise<void> {
  let taskPromise: Promise<void> | undefined;
  const run = () => (taskPromise ??= task());
  if (typeof after === 'function') {
    try {
      after(run);
      return;
    } catch {
      // Fall back to inline execution when called outside an active Next.js request scope
    }
  }
  await run();
}

const ORDERED_MEMBERS_INCLUDE = {
  members: {
    orderBy: { displayOrder: 'asc' as const },
  },
};

function shouldHydrateMembersForRequest(req?: NextRequest): boolean {
  if (!req) {
    return false;
  }
  const method = typeof req.method === 'string' ? req.method.toUpperCase() : 'GET';
  if (method !== 'GET') {
    return false;
  }
  let pathname: string | undefined;
  let searchParams: URLSearchParams | undefined;
  if (req.nextUrl && typeof req.nextUrl.pathname === 'string') {
    pathname = req.nextUrl.pathname;
    searchParams = req.nextUrl.searchParams;
  } else if (typeof req.url === 'string' && req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      pathname = parsed.pathname;
      searchParams = parsed.searchParams;
    } catch {
      return false;
    }
  }
  if (!pathname) {
    return false;
  }
  const normalizedPathname = pathname.replace(/\/+$/, '') || '/';
  if (normalizedPathname === '/api/schedule') {
    return true;
  }
  if (normalizedPathname === '/api/guest/session') {
    return isBootstrapFlagEnabled(searchParams?.get('bootstrap'));
  }
  return false;
}

async function resolveActiveInvitationSession(
  payload: GuestInviteSessionPayload,
  req?: NextRequest
): Promise<GuestInviteSessionPayload | null> {
  const normalizedCode = payload.code.trim().toUpperCase();
  if (!normalizedCode) {
    return null;
  }

  try {
    const delegate = (prisma as unknown as { invitationCode?: InvitationCodeLookupDelegate })
      ?.invitationCode;
    if (!delegate) {
      return null;
    }

    const includeMembers = shouldHydrateMembersForRequest(req);
    let invite: InvitationLookupRecord | null | undefined;
    if (typeof delegate.findUnique === 'function') {
      invite = await delegate.findUnique({
        where: {
          code: normalizedCode,
          isSample: false,
        },
        ...(includeMembers ? { include: ORDERED_MEMBERS_INCLUDE } : {}),
      });
    }

    if (invite === undefined && typeof delegate.findFirst === 'function') {
      invite = await delegate.findFirst({
        where: {
          code: { equals: normalizedCode, mode: 'insensitive' },
          isSample: false,
        },
        ...(includeMembers ? { include: ORDERED_MEMBERS_INCLUDE } : {}),
      });
    }

    if (!invite || invite.isSample === true || hasAddressCollectionTag(invite.partyTags)) {
      return null;
    }

    const activeSessionVersion =
      typeof invite.sessionVersion === 'number' &&
      Number.isInteger(invite.sessionVersion) &&
      invite.sessionVersion >= 1
        ? invite.sessionVersion
        : invite.sessionVersion === undefined
          ? 1
          : null;
    if (
      activeSessionVersion === null ||
      typeof payload.sv !== 'number' ||
      !Number.isInteger(payload.sv) ||
      payload.sv < 1 ||
      payload.sv !== activeSessionVersion
    ) {
      return null;
    }

    const resolvedGuestName =
      typeof invite.guestName === 'string' && invite.guestName.trim()
        ? invite.guestName
        : payload.guestName;
    const resolvedEmail =
      typeof invite.email === 'string' && invite.email.trim()
        ? invite.email.trim()
        : null;

    setHydratedGuestInvitation(
      buildHydratedGuestInvitation(invite, normalizedCode, resolvedGuestName),
      req
    );

    return {
      ...payload,
      code: payload.code,
      guestName: resolvedGuestName,
      email: resolvedEmail,
    };
  } catch {
    return null;
  }
}

function buildGuestSessionCacheKey(payload: GuestInviteSessionPayload): string {
  return `${payload.code}:${payload.guestName}:${payload.sv ?? ''}:${payload.siteId ?? ''}:${payload.subdomain ?? ''}:${payload.exp ?? ''}`;
}

const getCachedVerifiedInviteToken = cache((cookieValue: string) =>
  verifyGuestInviteSessionToken(cookieValue)
);
const getCachedVerifiedPhotoUploadSession = cache((cookieValue: string) =>
  verifyPhotoUploadSessionToken(cookieValue)
);

async function resolveServerSignedPhotoUploadSession(): Promise<PhotoUploadSessionPayload | null> {
  const candidates = await readRequestCookieCandidates(GUEST_PHOTO_COOKIE, undefined, {
    suppressErrors: true,
  });
  for (const cookieValue of candidates) {
    const payload = await getCachedVerifiedPhotoUploadSession(cookieValue);
    if (payload && payload.exp >= Date.now()) {
      return payload;
    }
  }
  return null;
}

const getCachedServerRawVerifiedInviteToken = cache(async () => {
  const candidates = await readRequestCookieCandidates(GUEST_INVITE_COOKIE, undefined, {
    suppressErrors: true,
  });
  for (const cookieValue of candidates) {
    const payload = await getCachedVerifiedInviteToken(cookieValue);
    if (payload && (!payload.exp || payload.exp >= Date.now())) {
      return payload;
    }
  }
  return null;
});

async function resolveServerCookieGuestInviteSession(): Promise<GuestInviteSessionPayload | null> {
  if (isStaticExportBuild()) {
    return null;
  }

  const candidates = await readRequestCookieCandidates(GUEST_INVITE_COOKIE, undefined, {
    suppressErrors: true,
  });
  if (candidates.length === 0) {
    return null;
  }

  let resolvedSubdomain: string | null | undefined;
  for (const cookieValue of candidates) {
    const signedPayload = await getCachedVerifiedInviteToken(cookieValue);
    if (!signedPayload || (signedPayload.exp && signedPayload.exp < Date.now())) {
      continue;
    }

    if (resolvedSubdomain === undefined) {
      resolvedSubdomain = await resolveEdgeRequestSubdomain();
    }
    if (!verifyEdgeTenantClaims(signedPayload, resolvedSubdomain)) {
      continue;
    }

    if (!(await verifyNodeTenantClaims(signedPayload))) {
      continue;
    }

    const cacheKey = buildGuestSessionCacheKey(signedPayload);
    const active = await getOrLoadGuestSession(undefined, cacheKey, () =>
      resolveActiveInvitationSession(signedPayload)
    );
    if (active) {
      return active;
    }
  }

  return null;
}

interface GuestInviteSessionSubject {
  id?: string | null;
  code: string;
  guestName: string;
  sessionVersion?: number;
}

interface IssueGuestInviteSessionOptions {
  includeBootstrap?: boolean;
}

interface IssuedGuestInviteSession {
  token: string;
  bootstrap?: GuestWorkspaceBootstrapSnapshot;
}

/**
 * Issues a fresh guest invitation session token for a verified household record:
 * marks SENT broadcast recipients as VIEWED, always signs a fresh token with
 * updated `iat` and the household's active `sessionVersion` (`sv`), and
 * optionally hydrates and builds the guest workspace bootstrap snapshot.
 */
export async function issueGuestInviteSession<T extends GuestInviteSessionSubject>(
  invite: T,
  request: NextRequest,
  options?: IssueGuestInviteSessionOptions
): Promise<IssuedGuestInviteSession> {
  if (invite.id && typeof prisma.broadcastRecipient?.updateMany === 'function') {
    const invitationCodeId = invite.id;
    await runAfterOrInline(async () => {
      try {
        await prisma.broadcastRecipient.updateMany({
          where: {
            invitationCodeId,
            status: 'SENT',
          },
          data: {
            status: 'VIEWED',
          },
        });
      } catch {
        // Ignore broadcast tracking failures so login responses never fail or reject in background
      }
    });
  }

  const activeSessionVersion =
    typeof invite.sessionVersion === 'number' &&
    Number.isInteger(invite.sessionVersion) &&
    invite.sessionVersion >= 1
      ? invite.sessionVersion
      : 1;
  const tenantClaims = await resolveTenantClaimsForSigning(request);
  const iat = Date.now();
  const exp = iat + 7 * 24 * 60 * 60 * 1000;
  const token = await signGuestInviteSessionToken({
    code: invite.code,
    guestName: invite.guestName,
    sv: activeSessionVersion,
    ...tenantClaims,
    iat,
    exp,
  });

  let bootstrap: GuestWorkspaceBootstrapSnapshot | undefined;
  if (options?.includeBootstrap) {
    setHydratedGuestInvitation(
      buildHydratedGuestInvitation(
        invite as unknown as Record<string, unknown>,
        invite.code,
        invite.guestName
      ),
      request
    );
    const { buildGuestWorkspaceBootstrap } = await import('@/lib/guestPortalBootstrap');
    bootstrap = await buildGuestWorkspaceBootstrap(invite.code, request);
  }

  return { token, bootstrap };
}

/**
 * Retrieve verified guest invitation session from NextRequest or cookieStore,
 * confirming tenant claims (when `MULTISITE_ENABLED` is active) and verifying that
 * the session code still matches an active, non-sample InvitationCode record.
 */
export async function getGuestInviteSession(
  req?: NextRequest
): Promise<GuestInviteSessionPayload | null> {
  if (isStaticExportBuild()) {
    return null;
  }

  if (!req) {
    return resolveServerCookieGuestInviteSession();
  }

  const candidates = await readRequestCookieCandidates(GUEST_INVITE_COOKIE, req, {
    suppressErrors: true,
  });
  if (candidates.length === 0) {
    return null;
  }

  const firstSigned =
    candidates.length === 1 ? await getSignedGuestInviteSession(req) : null;
  if (candidates.length === 1) {
    if (!firstSigned) {
      return null;
    }
    if (!(await verifyNodeTenantClaims(firstSigned, req))) {
      return null;
    }
    const cacheKey = buildGuestSessionCacheKey(firstSigned);
    return getOrLoadGuestSession(req, cacheKey, () =>
      resolveActiveInvitationSession(firstSigned, req)
    );
  }

  let resolvedSubdomain: string | null | undefined;
  for (const cookieValue of candidates) {
    const signedPayload = await verifyGuestInviteSessionToken(cookieValue);
    if (!signedPayload || (signedPayload.exp && signedPayload.exp < Date.now())) {
      continue;
    }

    if (resolvedSubdomain === undefined) {
      resolvedSubdomain = await resolveEdgeRequestSubdomain(req);
    }
    if (!verifyEdgeTenantClaims(signedPayload, resolvedSubdomain)) {
      continue;
    }

    if (!(await verifyNodeTenantClaims(signedPayload, req))) {
      continue;
    }

    const cacheKey = buildGuestSessionCacheKey(signedPayload);
    const active = await getOrLoadGuestSession(req, cacheKey, () =>
      resolveActiveInvitationSession(signedPayload, req)
    );
    if (active) {
      return active;
    }
  }

  return null;
}

function buildGuestLoginRedirectTarget(
  callbackPath: string | null,
  options?: { clearPhotoSession?: boolean }
): string {
  const safeCallbackPath = normalizeSafeCallbackPath(callbackPath);
  const params = new URLSearchParams();
  if (safeCallbackPath) {
    params.set('callbackUrl', safeCallbackPath);
  }
  if (options?.clearPhotoSession) {
    params.set('clearPhotoSession', '1');
  }
  const query = params.toString();
  return query ? `/guest/login?${query}` : '/guest/login';
}

async function tryClearServerPhotoSessionCookie(): Promise<void> {
  try {
    const cookieStore = await cookies();
    if (cookieStore && typeof cookieStore.delete === 'function') {
      cookieStore.delete(GUEST_PHOTO_COOKIE);
      cookieStore.delete(`__Host-${GUEST_PHOTO_COOKIE}`);
    }
  } catch {
    // Server Components cannot mutate response cookies directly; redirect/API handles HTTP Set-Cookie
  }
}

function isExcludedGuestCallbackRoute(callbackUrl: string): boolean {
  return (
    callbackUrl === '/guest' ||
    callbackUrl.startsWith('/guest?') ||
    callbackUrl === '/guest/login' ||
    callbackUrl.startsWith('/guest/login?') ||
    callbackUrl === '/guest/collect' ||
    callbackUrl.startsWith('/guest/collect?') ||
    callbackUrl === '/guest/claim' ||
    callbackUrl.startsWith('/guest/claim?') ||
    callbackUrl === '/admin' ||
    callbackUrl.startsWith('/admin/')
  );
}

async function resolveActivePhotoTokenVersion(
  expectedVersion?: number,
  siteId?: string
): Promise<number | null> {
  if (
    typeof expectedVersion === 'number' &&
    Number.isInteger(expectedVersion) &&
    expectedVersion >= 1
  ) {
    return expectedVersion;
  }

  const versionReader =
    typeof getAuthoritativeSessionVersions === 'function'
      ? getAuthoritativeSessionVersions
      : typeof getAuthoritativeAppConfig === 'function'
        ? getAuthoritativeAppConfig
        : null;
  if (!versionReader) {
    return null;
  }

  try {
    const targetConfigId = siteId && siteId.trim() ? siteId.trim() : undefined;
    const versions = await versionReader(targetConfigId);
    if (!versions) {
      return null;
    }

    const version = versions.guestPhotoQrTokenVersion;
    if (typeof version === 'number' && Number.isInteger(version) && version >= 1) {
      return version;
    }
    if (version === undefined) {
      return 1;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Validates a QR photo deep-link token in Node against tenant claims and the active
 * database `guestPhotoQrTokenVersion` before minting an HttpOnly `guest_photo_session`
 * cookie. Rotated or invalid QR tokens never mint a cookie and clear any stale
 * `guest_photo_session` cookie on the caller.
 */
export async function maybeHandleNodePhotoQrExchange(
  request: NextRequest
): Promise<NextResponse | null> {
  const hasQrParam = request.nextUrl?.searchParams?.has(PHOTO_QR_QUERY_PARAM) ?? false;
  if (!hasQrParam) {
    return null;
  }

  const cleanTargetUrl = new URL('/photos', request.url);
  const remainingParams = new URLSearchParams(request.nextUrl.search);
  remainingParams.delete(PHOTO_QR_QUERY_PARAM);
  if (!remainingParams.has('tab')) {
    remainingParams.set('tab', 'guest');
  }
  cleanTargetUrl.search = remainingParams.toString();

  const rawQrToken = request.nextUrl.searchParams.get(PHOTO_QR_QUERY_PARAM);
  const verifiedQr = await verifyPhotoQrLinkToken(rawQrToken);

  if (verifiedQr) {
    const requestSubdomain = await resolveEdgeRequestSubdomain(request);
    const edgeTenantOk = verifyEdgeTenantClaims(verifiedQr, requestSubdomain);
    const nodeTenantOk = edgeTenantOk && (await verifyNodeTenantClaims(verifiedQr, request));
    if (nodeTenantOk) {
      const activeVersion = await resolveActivePhotoTokenVersion(undefined, verifiedQr.siteId);
      if (activeVersion !== null && verifiedQr.v === activeVersion) {
        const sessionToken = await signPhotoUploadSessionToken({
          v: verifiedQr.v,
          ...(verifiedQr.siteId !== undefined ? { siteId: verifiedQr.siteId } : {}),
          ...('subdomain' in verifiedQr && verifiedQr.subdomain !== undefined
            ? { subdomain: verifiedQr.subdomain }
            : {}),
        });
        const redirectResponse = NextResponse.redirect(cleanTargetUrl, { status: 303 });
        setPhotoUploadSessionCookie(redirectResponse, sessionToken, request);
        return redirectResponse;
      }
    }
  }

  const [isAdmin, isPasscodeGuest, activeInvite, existingPhotoCookie] = await Promise.all([
    isAdminRequest(request),
    isGuestRequest(request),
    getGuestInviteSession(request),
    readRequestCookie(GUEST_PHOTO_COOKIE, request, { suppressErrors: true }),
  ]);

  const activeExistingPhotoSession = existingPhotoCookie
    ? await getActivePhotoUploadSession(request)
    : null;

  if (isAdmin || isPasscodeGuest || activeInvite) {
    const redirectResponse = NextResponse.redirect(cleanTargetUrl, { status: 303 });
    if (existingPhotoCookie && !activeExistingPhotoSession) {
      clearPhotoUploadSessionCookie(redirectResponse, request);
    }
    return redirectResponse;
  }

  if (activeExistingPhotoSession) {
    return NextResponse.redirect(cleanTargetUrl, { status: 303 });
  }

  const loginUrl = new URL('/guest/login', request.url);
  loginUrl.searchParams.set(
    'callbackUrl',
    getSafeCallbackUrl(`${cleanTargetUrl.pathname}${cleanTargetUrl.search}`)
  );
  const redirectResponse = NextResponse.redirect(loginUrl, { status: 303 });
  if (existingPhotoCookie) {
    clearPhotoUploadSessionCookie(redirectResponse, request);
  }
  return redirectResponse;
}

/**
 * Retrieves and verifies the active photo-scoped session cookie against tenant claims
 * (when `MULTISITE_ENABLED` is active) and the current database QR token rotation version.
 * Returns null when missing, expired, cross-tenant, or rotated.
 */
export async function getActivePhotoUploadSession(
  req?: NextRequest,
  expectedVersion?: number
): Promise<PhotoUploadSessionPayload | null> {
  if (isStaticExportBuild()) {
    return null;
  }

  const candidates = await readRequestCookieCandidates(GUEST_PHOTO_COOKIE, req, {
    suppressErrors: true,
  });
  if (candidates.length === 0) {
    return null;
  }

  let resolvedSubdomain: string | null | undefined;
  for (const cookieValue of candidates) {
    const signedPayload = req
      ? await verifyPhotoUploadSessionToken(cookieValue)
      : await getCachedVerifiedPhotoUploadSession(cookieValue);
    if (!signedPayload || signedPayload.exp < Date.now()) {
      continue;
    }

    if (resolvedSubdomain === undefined) {
      resolvedSubdomain = await resolveEdgeRequestSubdomain(req);
    }
    if (!verifyEdgeTenantClaims(signedPayload, resolvedSubdomain)) {
      continue;
    }

    if (!(await verifyNodeTenantClaims(signedPayload, req))) {
      continue;
    }

    const activeVersion = await resolveActivePhotoTokenVersion(
      expectedVersion,
      signedPayload.siteId
    );
    if (activeVersion === null || signedPayload.v !== activeVersion) {
      continue;
    }

    return signedPayload;
  }

  return null;
}

interface EnforcedGuestPageSession {
  isAdmin?: boolean;
  isGuest?: boolean;
  inviteSession?: GuestInviteSessionPayload | null;
  verifiedHeaders?: {
    valid: boolean;
    gatedPage: '0' | '1' | null;
    callbackUrl: string | null;
  } | null;
}

/**
 * Server-side rendering guard for guest-gated pages and layouts that also returns any
 * already-verified session and internal header results so callers like `RootLayout` can
 * reuse them without repeating HMAC or cookie checks.
 */
export async function resolveEnforcedGuestPageSession(): Promise<EnforcedGuestPageSession> {
  if (isStaticExportBuild()) {
    return {};
  }

  const rawVerifiedInvite = await getCachedServerRawVerifiedInviteToken();
  const signedPhoto = await resolveServerSignedPhotoUploadSession();
  const rawVerifiedGuest =
    typeof getRawSignedGuestSession === 'function'
      ? await getRawSignedGuestSession()
      : null;
  const rawVerifiedAdmin =
    typeof getRawSignedAdminSession === 'function'
      ? await getRawSignedAdminSession()
      : null;
  if (!rawVerifiedInvite && !signedPhoto && !rawVerifiedGuest && !rawVerifiedAdmin) {
    return { inviteSession: null };
  }

  let verifiedHeaders: EnforcedGuestPageSession['verifiedHeaders'] = null;
  let verifiedGatedPage: '0' | '1' | null = null;
  let verifiedCallbackUrl: string | null = null;
  try {
    if (typeof headers === 'function') {
      const headerStore = await headers();
      if (headerStore && typeof headerStore.get === 'function') {
        verifiedHeaders = await verifyGuestInternalHeaders(headerStore);
        if (verifiedHeaders.valid) {
          verifiedGatedPage = verifiedHeaders.gatedPage;
          verifiedCallbackUrl = verifiedHeaders.callbackUrl;
        }
      }
    }
  } catch {
    // Request headers may be unavailable in isolated unit test renders
  }

  const rawCallbackPath = verifiedCallbackUrl ? verifiedCallbackUrl.split('?')[0] : null;
  const normalizedCallbackPath =
    rawCallbackPath && rawCallbackPath.length > 1
      ? rawCallbackPath.replace(/\/+$/, '') || '/'
      : rawCallbackPath;

  if (
    normalizedCallbackPath === '/guest' &&
    !verifiedCallbackUrl?.includes('code=') &&
    signedPhoto &&
    !rawVerifiedInvite
  ) {
    const isAdmin = await isAdminRequest();
    if (isAdmin) {
      return { isAdmin: true, inviteSession: null, verifiedHeaders };
    }
    const isGuest = await isGuestRequest();
    if (isGuest) {
      return { isAdmin: false, isGuest: true, inviteSession: null, verifiedHeaders };
    }
    const activePhotoSession = await getActivePhotoUploadSession();
    if (!activePhotoSession) {
      await tryClearServerPhotoSessionCookie();
    }
    redirectWithSeeOther(
      buildGuestLoginRedirectTarget(verifiedCallbackUrl, {
        clearPhotoSession: !activePhotoSession,
      })
    );
    return { isAdmin: false, isGuest: false, inviteSession: null, verifiedHeaders };
  }

  if (verifiedGatedPage === '0') {
    return { verifiedHeaders };
  }

  if (verifiedCallbackUrl && isExcludedGuestCallbackRoute(verifiedCallbackUrl)) {
    return { verifiedHeaders };
  }

  const isAdmin = await isAdminRequest();
  if (isAdmin) {
    return { isAdmin: true, verifiedHeaders };
  }
  const isGuest = await isGuestRequest();
  if (isGuest) {
    return { isAdmin: false, isGuest: true, verifiedHeaders };
  }

  if (rawVerifiedInvite) {
    const activeSession = await getGuestInviteSession();
    if (activeSession) {
      return { isAdmin: false, isGuest: false, inviteSession: activeSession, verifiedHeaders };
    }
  }

  let shouldClearPhotoSession = false;
  if (signedPhoto) {
    const activePhotoSession = await getActivePhotoUploadSession();
    if (
      activePhotoSession &&
      normalizedCallbackPath &&
      isPhotoScopedPagePath(normalizedCallbackPath)
    ) {
      return { isAdmin: false, isGuest: false, inviteSession: null, verifiedHeaders };
    }
    if (!activePhotoSession) {
      shouldClearPhotoSession = true;
      await tryClearServerPhotoSessionCookie();
    }
  }

  redirectWithSeeOther(
    buildGuestLoginRedirectTarget(verifiedCallbackUrl, {
      clearPhotoSession: shouldClearPhotoSession,
    })
  );
  return { isAdmin: false, isGuest: false, inviteSession: null, verifiedHeaders };
}

/**
 * Server-side rendering guard for guest-gated pages and layouts.
 * Requires a valid HMAC stamp on internal `x-guest-gated-page` and `x-guest-callback-url`
 * headers before skipping database revocation verification or trusting `callbackUrl`.
 * Redirects callers holding a revoked, rotated, sample, or cross-tenant `guest_invite_session`
 * cookie or a rotated/out-of-scope `guest_photo_session` cookie (without a valid `guest_auth`
 * or `admin_auth` cookie) to `/guest/login` with HTTP 303.
 */
export async function enforceActiveGuestPageSession(): Promise<void> {
  await resolveEnforcedGuestPageSession();
}
