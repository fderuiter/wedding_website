import { NextRequest, NextResponse } from 'next/server';
import { normalizeTenantSubdomain } from '@/utils/hostValidation';
import { resolveGuestSigningSecret } from './guestHeaderSignature';
import {
  resolveEdgeRequestSubdomain,
  verifyEdgeTenantClaims,
} from './tenantClaims';
import {
  clearSessionCookie,
  findVerifiedRequestCookie,
  getSessionCookieOptions,
  resolveSessionCookieName,
  signCompactToken,
  verifyCompactToken,
} from './tokenCookieHelpers';

export const GUEST_COOKIE = 'guest_auth';

export function setGuestAuthCookie(
  response: NextResponse,
  token: string,
  req?: NextRequest | Request,
  maxAge: number = 7 * 24 * 60 * 60
): NextResponse {
  if (maxAge === 0) {
    return clearSessionCookie(response, GUEST_COOKIE, req);
  }
  const cookieName = resolveSessionCookieName(GUEST_COOKIE, req);
  response.cookies.set(cookieName, token, getSessionCookieOptions(maxAge, req));
  return response;
}

export function clearGuestAuthCookie(
  response: NextResponse,
  req?: NextRequest | Request
): NextResponse {
  return clearSessionCookie(response, GUEST_COOKIE, req);
}

interface GuestTokenPayload {
  guest: boolean;
  sv?: number;
  jti?: string;
  siteId?: string;
  subdomain?: string | null;
  iat?: number;
  exp?: number;
}

function resolveSigningSessionVersion(sv: unknown): number {
  return typeof sv === 'number' && Number.isInteger(sv) && sv >= 1 ? sv : 1;
}

function createPerLoginTokenId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function signGuestToken(payload: GuestTokenPayload): Promise<string> {
  const secret = resolveGuestSigningSecret();
  if (!secret) {
    throw new Error('Guest auth secret is not configured');
  }
  const normalizedPayload: GuestTokenPayload = {
    ...payload,
    sv: resolveSigningSessionVersion(payload.sv),
    jti: payload.jti ?? createPerLoginTokenId(),
    ...('subdomain' in payload && payload.subdomain !== undefined
      ? { subdomain: normalizeTenantSubdomain(payload.subdomain) }
      : {}),
  };
  return signCompactToken(normalizedPayload, secret);
}

export async function verifyGuestToken(token: string): Promise<GuestTokenPayload | null> {
  if (!token || typeof token !== 'string') return null;

  try {
    const secret = resolveGuestSigningSecret();
    if (!secret) return null;
    const payload = await verifyCompactToken<GuestTokenPayload>(token, secret);
    if (!payload || payload.guest !== true) {
      return null;
    }

    const now = Date.now();
    if (payload.exp && payload.exp < now) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

const requestVerifiedGuestTokenCache = new WeakMap<
  object,
  Map<string, Promise<GuestTokenPayload | null>>
>();

/**
 * Verifies a `guest_auth` cookie candidate with per-`NextRequest` WeakMap memoization
 * and re-checks token expiration on every read.
 */
export async function verifyCachedGuestCookieCandidate(
  cookieValue: string,
  req?: NextRequest
): Promise<GuestTokenPayload | null> {
  if (req && typeof req === 'object') {
    let secret = '';
    try {
      secret = resolveGuestSigningSecret();
    } catch {
      return null;
    }
    if (!secret) {
      return null;
    }

    const cacheKey = `${secret}\0${cookieValue}`;
    let byCookie = requestVerifiedGuestTokenCache.get(req);
    let cached = byCookie?.get(cacheKey);
    if (!cached) {
      if (!byCookie) {
        byCookie = new Map();
        requestVerifiedGuestTokenCache.set(req, byCookie);
      }
      const targetMap = byCookie;
      const pending: Promise<GuestTokenPayload | null> = verifyGuestToken(cookieValue).catch((err) => {
        if (targetMap.get(cacheKey) === pending) {
          targetMap.delete(cacheKey);
        }
        throw err;
      });
      targetMap.set(cacheKey, pending);
      cached = pending;
    }

    try {
      const payload = await cached;
      return payload && (!payload.exp || payload.exp >= Date.now()) ? payload : null;
    } catch {
      return null;
    }
  }

  return verifyGuestToken(cookieValue);
}

/**
 * Reads and verifies the HMAC signature and expiration of the `guest_auth` cookie
 * without performing database lookups (stateless check).
 */
export async function getRawSignedGuestSession(
  req?: NextRequest
): Promise<GuestTokenPayload | null> {
  const verified = await findVerifiedRequestCookie(
    GUEST_COOKIE,
    req,
    async (token) => {
      const payload = await verifyCachedGuestCookieCandidate(token, req);
      return payload && payload.guest === true ? payload : null;
    },
    { suppressErrors: true }
  );
  return verified?.payload ?? null;
}

export async function isGuestRequest(
  req?: NextRequest,
  options?: { edgeOnly?: boolean }
): Promise<boolean> {
  const verified = await findVerifiedRequestCookie(
    GUEST_COOKIE,
    req,
    async (token) => {
      const payload = await verifyCachedGuestCookieCandidate(token, req);
      if (!payload || payload.guest !== true) {
        return null;
      }

      if (process.env.NEXT_RUNTIME !== 'edge' && !options?.edgeOnly) {
        const [{ resolveVerifiedNodeTenantSession }, { isValidSessionVersion, resolveActiveTenantSessionVersion }] =
          await Promise.all([
            import('./tenantClaims.node'),
            import('./sessionVersion.node'),
          ]);
        const verifiedTenant = await resolveVerifiedNodeTenantSession(payload, req);
        if (!verifiedTenant) {
          return null;
        }
        if (!isValidSessionVersion(payload.sv)) {
          return null;
        }
        const activeVersion = await resolveActiveTenantSessionVersion(
          'guest',
          verifiedTenant.siteId
        );
        if (activeVersion === null || payload.sv !== activeVersion) {
          return null;
        }
        return payload;
      }

      const requestSubdomain = await resolveEdgeRequestSubdomain(req);
      return verifyEdgeTenantClaims(payload, requestSubdomain) ? payload : null;
    },
    { suppressErrors: true }
  );

  return Boolean(verified);
}
