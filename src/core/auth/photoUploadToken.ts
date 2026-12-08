import { NextRequest, type NextResponse } from 'next/server';
import {
  isHostAllowed,
  normalizeTenantSubdomain,
  resolveRequestHost,
  resolveRequestProtocol,
} from '@/utils/hostValidation';
import { getGuestSessionSecret } from './guestInviteToken';
import {
  resolveEdgeRequestSubdomain,
  type TenantTokenClaims,
  verifyEdgeTenantClaims,
} from './tenantClaims';
import {
  clearSessionCookie,
  getSessionCookieOptions,
  readRequestCookieCandidates,
  resolveSessionCookieName,
  signCompactToken,
  verifyCompactToken,
} from './tokenCookieHelpers';

export const GUEST_PHOTO_COOKIE = 'guest_photo_session';
export const PHOTO_QR_QUERY_PARAM = 'qr';
export const PHOTO_QR_EXCHANGE_HEADER = 'x-photo-qr-exchange';
export const PHOTO_QR_LINK_TTL_MS = 180 * 24 * 60 * 60 * 1000; // 180 days for printed reception cards
export const GUEST_PHOTO_SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days

export interface PhotoQrLinkPayload extends TenantTokenClaims {
  purpose: 'photo_qr_link';
  v: number;
  iat: number;
  exp: number;
}

export interface PhotoUploadSessionPayload extends TenantTokenClaims {
  purpose: 'photo_upload_session';
  v: number;
  iat: number;
  exp: number;
}

function normalizeTokenVersion(version?: number): number {
  if (typeof version === 'number' && Number.isInteger(version) && version >= 1) {
    return version;
  }
  return 1;
}

/**
 * Signs a shareable/printable QR link token scoped strictly to photo gallery access & uploads.
 */
export async function signPhotoQrLinkToken(options?: {
  v?: number;
  siteId?: string;
  subdomain?: string | null;
  iat?: number;
  exp?: number;
}): Promise<string> {
  const iat = options?.iat ?? Date.now();
  const exp = options?.exp ?? iat + PHOTO_QR_LINK_TTL_MS;
  const payload: PhotoQrLinkPayload = {
    purpose: 'photo_qr_link',
    v: normalizeTokenVersion(options?.v),
    ...(options?.siteId !== undefined ? { siteId: options.siteId } : {}),
    ...(options && 'subdomain' in options && options.subdomain !== undefined
      ? { subdomain: normalizeTenantSubdomain(options.subdomain) }
      : {}),
    iat,
    exp,
  };
  const secret = await getGuestSessionSecret();
  return signCompactToken(payload, secret);
}

/**
 * Verifies a signed QR link token's HMAC signature, purpose claim, and expiration (Edge-compatible).
 */
export async function verifyPhotoQrLinkToken(
  token: string | null | undefined
): Promise<PhotoQrLinkPayload | null> {
  if (!token || typeof token !== 'string') {
    return null;
  }

  try {
    const secret = await getGuestSessionSecret();
    const payload = await verifyCompactToken<Partial<PhotoQrLinkPayload>>(token, secret);
    if (
      !payload ||
      payload.purpose !== 'photo_qr_link' ||
      typeof payload.v !== 'number' ||
      !Number.isInteger(payload.v) ||
      payload.v < 1 ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }

    if (payload.exp < Date.now()) {
      return null;
    }

    return {
      purpose: 'photo_qr_link',
      v: payload.v,
      ...(typeof payload.siteId === 'string' ? { siteId: payload.siteId } : {}),
      ...('subdomain' in payload &&
      (payload.subdomain === null || typeof payload.subdomain === 'string')
        ? { subdomain: normalizeTenantSubdomain(payload.subdomain) }
        : {}),
      iat: payload.iat,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

let fallbackNonceCounter = 0;

function generatePhotoSessionNonce(): string {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(12);
    globalThis.crypto.getRandomValues(bytes);
    let hex = '';
    for (let i = 0; i < bytes.length; i += 1) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  fallbackNonceCounter += 1;
  return `${Date.now().toString(36)}-${fallbackNonceCounter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Signs an HttpOnly photo-scoped session cookie token carrying the QR rotation version.
 */
export async function signPhotoUploadSessionToken(options?: {
  v?: number;
  siteId?: string;
  subdomain?: string | null;
  iat?: number;
  exp?: number;
  jti?: string;
}): Promise<string> {
  const iat = options?.iat ?? Date.now();
  const exp = options?.exp ?? iat + GUEST_PHOTO_SESSION_MAX_AGE_SECONDS * 1000;
  const payload = {
    purpose: 'photo_upload_session' as const,
    v: normalizeTokenVersion(options?.v),
    jti: options?.jti ?? generatePhotoSessionNonce(),
    ...(options?.siteId !== undefined ? { siteId: options.siteId } : {}),
    ...(options && 'subdomain' in options && options.subdomain !== undefined
      ? { subdomain: normalizeTenantSubdomain(options.subdomain) }
      : {}),
    iat,
    exp,
  };
  const secret = await getGuestSessionSecret();
  return signCompactToken(payload, secret);
}

/**
 * Verifies the HMAC signature, purpose claim, and expiration of a photo-scoped session token.
 */
export async function verifyPhotoUploadSessionToken(
  token: string | null | undefined
): Promise<PhotoUploadSessionPayload | null> {
  if (!token || typeof token !== 'string') {
    return null;
  }

  try {
    const secret = await getGuestSessionSecret();
    const payload = await verifyCompactToken<Partial<PhotoUploadSessionPayload>>(token, secret);
    if (
      !payload ||
      payload.purpose !== 'photo_upload_session' ||
      typeof payload.v !== 'number' ||
      !Number.isInteger(payload.v) ||
      payload.v < 1 ||
      typeof payload.iat !== 'number' ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }

    if (payload.exp < Date.now()) {
      return null;
    }

    return {
      purpose: 'photo_upload_session',
      v: payload.v,
      ...(typeof payload.siteId === 'string' ? { siteId: payload.siteId } : {}),
      ...('subdomain' in payload &&
      (payload.subdomain === null || typeof payload.subdomain === 'string')
        ? { subdomain: normalizeTenantSubdomain(payload.subdomain) }
        : {}),
      iat: payload.iat,
      exp: payload.exp,
    };
  } catch {
    return null;
  }
}

const requestSignedPhotoSessionCache = new WeakMap<
  object,
  Map<string, Promise<PhotoUploadSessionPayload | null>>
>();

async function verifyCachedPhotoCookieCandidate(
  cookieValue: string,
  req?: NextRequest
): Promise<PhotoUploadSessionPayload | null> {
  if (req && typeof req === 'object') {
    let byCookie = requestSignedPhotoSessionCache.get(req);
    let cached = byCookie?.get(cookieValue);
    if (!cached) {
      cached = verifyPhotoUploadSessionToken(cookieValue).catch((err) => {
        byCookie?.delete(cookieValue);
        throw err;
      });
      if (!byCookie) {
        byCookie = new Map();
        requestSignedPhotoSessionCache.set(req, byCookie);
      }
      byCookie.set(cookieValue, cached);
    }

    try {
      const payload = await cached;
      return payload && payload.exp >= Date.now() ? payload : null;
    } catch {
      return null;
    }
  }

  return verifyPhotoUploadSessionToken(cookieValue);
}

/**
 * Reads and verifies the HMAC signature and expiration of the `guest_photo_session`
 * cookie with per-request WeakMap deduplication, prior to tenant claim filtering.
 */
export async function getRawSignedPhotoUploadSession(
  req?: NextRequest
): Promise<PhotoUploadSessionPayload | null> {
  const candidates = await readRequestCookieCandidates(GUEST_PHOTO_COOKIE, req, {
    suppressErrors: true,
  });
  if (candidates.length === 0) {
    return null;
  }

  for (const cookieValue of candidates) {
    const payload = await verifyCachedPhotoCookieCandidate(cookieValue, req);
    if (payload) {
      return payload;
    }
  }

  return null;
}

/**
 * Reads and verifies the HMAC signature, expiration, and Edge tenant claims of the
 * `guest_photo_session` cookie (Edge-compatible), returning both the verified payload
 * and the matched raw cookie string.
 */
export async function getSignedPhotoUploadSessionWithToken(
  req?: NextRequest
): Promise<{ payload: PhotoUploadSessionPayload; token: string } | null> {
  const candidates = await readRequestCookieCandidates(GUEST_PHOTO_COOKIE, req, {
    suppressErrors: true,
  });
  if (candidates.length === 0) {
    return null;
  }

  let resolvedSubdomain: string | null | undefined;
  for (const cookieValue of candidates) {
    const payload = await verifyCachedPhotoCookieCandidate(cookieValue, req);
    if (!payload) {
      continue;
    }

    if (resolvedSubdomain === undefined) {
      resolvedSubdomain = await resolveEdgeRequestSubdomain(req);
    }
    if (!verifyEdgeTenantClaims(payload, resolvedSubdomain)) {
      continue;
    }

    return { payload, token: cookieValue };
  }

  return null;
}

/**
 * Reads and verifies the HMAC signature, expiration, and Edge tenant claims of the
 * `guest_photo_session` cookie (Edge-compatible), evaluating every matching candidate.
 */
export async function getSignedPhotoUploadSession(
  req?: NextRequest
): Promise<PhotoUploadSessionPayload | null> {
  const verified = await getSignedPhotoUploadSessionWithToken(req);
  return verified ? verified.payload : null;
}

/**
 * Builds a signed deep-linked photo upload URL for QR codes on slideshows and printed cards.
 */
export async function buildSignedPhotoUploadUrl(
  baseUrl: string | null | undefined,
  tokenVersion?: number,
  tenantClaims?: TenantTokenClaims
): Promise<{ token: string; uploadUrl: string }> {
  const token = await signPhotoQrLinkToken({
    v: tokenVersion,
    ...(tenantClaims?.siteId !== undefined ? { siteId: tenantClaims.siteId } : {}),
    ...(tenantClaims && 'subdomain' in tenantClaims && tenantClaims.subdomain !== undefined
      ? { subdomain: tenantClaims.subdomain }
      : {}),
  });
  const cleanBaseUrl = (baseUrl ?? '').trim().replace(/\/+$/, '');
  const uploadUrl = `${cleanBaseUrl}/photos?${PHOTO_QR_QUERY_PARAM}=${encodeURIComponent(token)}`;
  return { token, uploadUrl };
}

interface HeaderLike {
  get(name: string): string | null | undefined;
}

export interface DualOriginPhotoQrUrlsResult {
  uploadUrl: string;
  activeUploadUrl: string;
  configuredUploadUrl: string | null;
}

function resolveActiveOriginFromHeaders(
  headerStore: HeaderLike | null | undefined,
  fallbackHost?: string,
  fallbackProtocol?: string
): string {
  if (!headerStore || typeof headerStore.get !== 'function') {
    return '';
  }
  const candidateHost = resolveRequestHost(headerStore, fallbackHost);
  if (candidateHost && isHostAllowed(candidateHost)) {
    const protocol = resolveRequestProtocol(headerStore, fallbackProtocol) ?? 'http';
    return `${protocol}://${candidateHost}`;
  }
  return '';
}

function resolveActiveRequestOrigin(req: NextRequest): string {
  try {
    const parsedUrl = new URL(req.url);
    return resolveActiveOriginFromHeaders(req.headers, parsedUrl.host, parsedUrl.protocol);
  } catch {
    // Fallback to empty origin when request URL cannot be parsed
  }

  return '';
}

function formatPhotoQrUrl(origin: string, token: string): string {
  const cleanOrigin = origin.trim().replace(/\/+$/, '');
  const query = `${PHOTO_QR_QUERY_PARAM}=${encodeURIComponent(token)}`;
  return cleanOrigin ? `${cleanOrigin}/photos?${query}` : `/photos?${query}`;
}

/**
 * Signs a QR deep-link URL using request headers (e.g., from Next.js `headers()`)
 * and resolves both the validated request-derived origin and optional configured `baseUrl` origin.
 */
export async function buildDualOriginPhotoQrUrlsFromHeaders(options: {
  headers?: HeaderLike | null;
  fallbackHost?: string;
  fallbackProtocol?: string;
  configuredBaseUrl?: string | null;
  version: number;
  tenantClaims: TenantTokenClaims;
}): Promise<DualOriginPhotoQrUrlsResult> {
  const token = await signPhotoQrLinkToken({
    v: options.version,
    ...options.tenantClaims,
  });
  const cleanConfigured = options.configuredBaseUrl?.trim().replace(/\/+$/, '') || '';
  const activeOrigin = resolveActiveOriginFromHeaders(
    options.headers,
    options.fallbackHost,
    options.fallbackProtocol
  );
  const configuredUploadUrl = cleanConfigured
    ? formatPhotoQrUrl(cleanConfigured, token)
    : null;
  const activeUploadUrl = formatPhotoQrUrl(activeOrigin, token);
  const uploadUrl = configuredUploadUrl ?? activeUploadUrl;

  return {
    uploadUrl,
    activeUploadUrl,
    configuredUploadUrl,
  };
}

/**
 * Signs a QR deep-link URL using the active database token version and resolves both
 * the request-derived origin and optional configured `baseUrl` origin.
 */
export async function buildDualOriginPhotoQrUrls(
  req: NextRequest,
  configuredBaseUrl: string | undefined,
  version: number,
  tenantClaims: TenantTokenClaims
): Promise<DualOriginPhotoQrUrlsResult> {
  const token = await signPhotoQrLinkToken({
    v: version,
    ...tenantClaims,
  });
  const cleanConfigured = configuredBaseUrl?.trim().replace(/\/+$/, '') || '';
  const activeOrigin = resolveActiveRequestOrigin(req);
  const configuredUploadUrl = cleanConfigured
    ? formatPhotoQrUrl(cleanConfigured, token)
    : null;
  const activeUploadUrl = formatPhotoQrUrl(activeOrigin, token);
  const uploadUrl = configuredUploadUrl ?? activeUploadUrl;

  return {
    uploadUrl,
    activeUploadUrl,
    configuredUploadUrl,
  };
}

/**
 * Writes the signed `guest_photo_session` (`__Host-guest_photo_session` over HTTPS in production)
 * HttpOnly cookie onto a `NextResponse`.
 */
export function setPhotoUploadSessionCookie(
  response: NextResponse,
  sessionToken: string,
  req?: NextRequest
): NextResponse {
  const cookieName = resolveSessionCookieName(GUEST_PHOTO_COOKIE, req);
  const options = getSessionCookieOptions(GUEST_PHOTO_SESSION_MAX_AGE_SECONDS, req);
  if (response.cookies && typeof response.cookies.set === 'function') {
    response.cookies.set(cookieName, sessionToken, options);
    return response;
  }
  const cookieParts = [
    `${cookieName}=${sessionToken}`,
    'Path=/',
    `Max-Age=${GUEST_PHOTO_SESSION_MAX_AGE_SECONDS}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(options.secure ? ['Secure'] : []),
  ];
  response.headers.append('set-cookie', cookieParts.join('; '));
  return response;
}

/**
 * Expires the `guest_photo_session` (`__Host-guest_photo_session` and unprefixed fallback)
 * cookie on a `NextResponse`.
 */
export function clearPhotoUploadSessionCookie(
  response: NextResponse,
  req?: NextRequest
): NextResponse {
  if (response.cookies && typeof response.cookies.set === 'function') {
    return clearSessionCookie(response, GUEST_PHOTO_COOKIE, req);
  }
  const cookieName = resolveSessionCookieName(GUEST_PHOTO_COOKIE, req);
  const options = getSessionCookieOptions(0, req);
  const cookieParts = [
    `${cookieName}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    'SameSite=Lax',
    ...(options.secure ? ['Secure'] : []),
  ];
  response.headers.append('set-cookie', cookieParts.join('; '));
  return response;
}

/**
 * Checks whether a normalized UI page pathname is accessible to photo-scoped sessions.
 */
export function isPhotoScopedPagePath(normalizedPath: string): boolean {
  return normalizedPath === '/photos' || normalizedPath === '/photos/slideshow';
}

/**
 * Checks whether a normalized API pathname + HTTP method is accessible to photo-scoped sessions.
 */
export function isPhotoScopedApiRoute(normalizedPath: string, method?: string): boolean {
  const upperMethod = (method || 'GET').toUpperCase();
  if (normalizedPath === '/api/photos' && (upperMethod === 'GET' || upperMethod === 'HEAD')) {
    return true;
  }
  if (
    (normalizedPath === '/api/uploads' || normalizedPath.startsWith('/api/uploads/')) &&
    (upperMethod === 'GET' || upperMethod === 'HEAD')
  ) {
    return true;
  }
  if (
    (normalizedPath === '/api/guest/photos/upload' || normalizedPath === '/api/photos/upload') &&
    upperMethod === 'POST'
  ) {
    return true;
  }
  return false;
}

/**
 * Checks whether a normalized path + HTTP method is accessible to photo-scoped sessions.
 */
export function isPhotoScopedRoute(normalizedPath: string, method?: string): boolean {
  const upperMethod = (method || 'GET').toUpperCase();
  const isUploadAssetRead =
    (normalizedPath === '/uploads' || normalizedPath.startsWith('/uploads/')) &&
    (upperMethod === 'GET' || upperMethod === 'HEAD');
  return (
    isPhotoScopedPagePath(normalizedPath) ||
    isPhotoScopedApiRoute(normalizedPath, method) ||
    isUploadAssetRead
  );
}
