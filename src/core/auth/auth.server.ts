import { NextRequest, NextResponse } from 'next/server';
import { env } from '@/env';
import { deriveAdminSigningKey } from '@/utils/crypto';
import { normalizeTenantSubdomain } from '@/utils/hostValidation';
import {
  isMultisiteAuthEnabled,
  resolveEdgeRequestSubdomain,
  type VerifiedAdminSession,
  verifyEdgeTenantClaims,
} from './tenantClaims';

export type { VerifiedAdminSession };
import {
  clearSessionCookie,
  findVerifiedRequestCookie,
  getSessionCookieOptions,
  resolveSessionCookieName,
  signCompactToken,
  verifyCompactToken,
} from './tokenCookieHelpers';

export const ADMIN_COOKIE = 'admin_auth';

/**
 * Return default cookie options for admin authentication.
 *
 * @param maxAge - Optional cookie expiration in seconds (defaults to 8 hours: 28800 seconds).
 * @param req - Optional request used to determine HTTPS production `__Host-` context.
 * @returns Standard cookie options object.
 */
export function getAdminCookieOptions(
  maxAge: number = 60 * 60 * 8,
  req?: NextRequest | Request
) {
  return getSessionCookieOptions(maxAge, req);
}

/**
 * Sets the admin authentication cookie on a response object (`__Host-admin_auth` over HTTPS in production).
 *
 * @param response - The NextResponse instance to set the cookie on.
 * @param token - The token string to store.
 * @param maxAge - Optional maxAge override in seconds.
 * @param req - Optional request used to determine HTTPS production `__Host-` context.
 * @returns The response instance.
 */
export function setAdminAuthCookie(
  response: NextResponse,
  token: string,
  maxAge?: number,
  req?: NextRequest | Request
): NextResponse {
  if (maxAge === 0) {
    return clearSessionCookie(response, ADMIN_COOKIE, req);
  }
  const cookieName = resolveSessionCookieName(ADMIN_COOKIE, req);
  response.cookies.set(cookieName, token, getAdminCookieOptions(maxAge, req));
  return response;
}

/**
 * Clears the admin authentication cookie (`__Host-admin_auth` over HTTPS in production,
 * plus any stale unprefixed `admin_auth` counterpart cookie present on the request).
 */
export function clearAdminAuthCookie(
  response: NextResponse,
  req?: NextRequest | Request
): NextResponse {
  return clearSessionCookie(response, ADMIN_COOKIE, req);
}

async function getSecret(): Promise<string> {
  return deriveAdminSigningKey(env.ADMIN_PASSWORD, env.ADMIN_SESSION_SECRET);
}

interface AdminTokenPayload {
  isAdmin: boolean;
  sv?: number;
  siteId?: string;
  subdomain?: string | null;
  iat?: number;
  exp?: number;
  [key: string]: unknown;
}

function resolveSigningSessionVersion(sv: unknown): number {
  return typeof sv === 'number' && Number.isInteger(sv) && sv >= 1 ? sv : 1;
}

/**
 * Signs an admin payload and returns a compact token.
 */
export async function signAdminToken(payload: AdminTokenPayload): Promise<string> {
  const secret = await getSecret();
  if (!secret) {
    throw new Error('Admin auth secret is not configured');
  }

  const normalizedPayload: AdminTokenPayload = {
    ...payload,
    sv: resolveSigningSessionVersion(payload.sv),
    ...('subdomain' in payload && payload.subdomain !== undefined
      ? { subdomain: normalizeTenantSubdomain(payload.subdomain) }
      : {}),
  };

  return signCompactToken(normalizedPayload, secret);
}

function isAdminPayloadExpired(payload: AdminTokenPayload, now: number = Date.now()): boolean {
  if (payload.exp && payload.exp < now) {
    return true;
  }

  if (!payload.exp && payload.iat) {
    const defaultExp = payload.iat + 60 * 60 * 8 * 1000;
    if (defaultExp < now) {
      return true;
    }
  }

  return false;
}

/**
 * Validate a base64url-signed admin token and return its decoded payload.
 */
export async function verifyAdminToken(token: string): Promise<AdminTokenPayload | null> {
  if (!token || typeof token !== 'string') return null;

  try {
    const secret = await getSecret();
    if (!secret) return null;

    const payload = await verifyCompactToken<AdminTokenPayload>(token, secret);
    if (!payload) {
      return null;
    }

    if (isAdminPayloadExpired(payload)) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

const requestVerifiedAdminTokenCache = new WeakMap<
  object,
  Map<string, Promise<AdminTokenPayload | null>>
>();

/**
 * Verifies an `admin_auth` cookie candidate with per-`NextRequest` WeakMap memoization
 * and re-checks token expiration on every read.
 */
export async function verifyCachedAdminCookieCandidate(
  cookieValue: string,
  req?: NextRequest
): Promise<AdminTokenPayload | null> {
  if (req && typeof req === 'object') {
    const cacheKey = `${process.env.NODE_ENV ?? ''}\0${env.ADMIN_SESSION_SECRET ?? ''}\0${env.ADMIN_PASSWORD ?? ''}\0${cookieValue}`;
    let byCookie = requestVerifiedAdminTokenCache.get(req);
    let cached = byCookie?.get(cacheKey);
    if (!cached) {
      if (!byCookie) {
        byCookie = new Map();
        requestVerifiedAdminTokenCache.set(req, byCookie);
      }
      const targetMap = byCookie;
      const pending: Promise<AdminTokenPayload | null> = verifyAdminToken(cookieValue).catch((err) => {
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
      return payload && !isAdminPayloadExpired(payload) ? payload : null;
    } catch {
      return null;
    }
  }

  return verifyAdminToken(cookieValue);
}

/**
 * Reads and verifies the HMAC signature and expiration of the `admin_auth` cookie
 * without performing database lookups (stateless check).
 */
export async function getRawSignedAdminSession(
  req?: NextRequest
): Promise<AdminTokenPayload | null> {
  const verified = await findVerifiedRequestCookie(
    ADMIN_COOKIE,
    req,
    async (token) => {
      const payload = await verifyCachedAdminCookieCandidate(token, req);
      return payload && payload.isAdmin === true ? payload : null;
    },
    { suppressErrors: true }
  );
  return verified?.payload ?? null;
}

/**
 * Verifies the admin session cookie and returns the resolved tenant context
 * (`{ siteId, subdomain, isGlobalAdmin }`) or `null` when unauthenticated or mismatched.
 * In Edge middleware (`NEXT_RUNTIME === 'edge'` or `edgeOnly: true`), verifies the
 * stateless `subdomain` claim without database access; in Node API/SSR contexts,
 * verifies tenant claims and the authoritative `AppConfig.adminSessionVersion`.
 */
export async function getVerifiedAdminSession(
  req?: NextRequest,
  options?: { edgeOnly?: boolean }
): Promise<VerifiedAdminSession | null> {
  const verified = await findVerifiedRequestCookie(
    ADMIN_COOKIE,
    req,
    async (token) => {
      const payload = await verifyCachedAdminCookieCandidate(token, req);
      if (!payload || payload.isAdmin !== true) {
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
          'admin',
          verifiedTenant.siteId
        );
        if (activeVersion === null || payload.sv !== activeVersion) {
          return null;
        }
        return verifiedTenant;
      }

      if (!isMultisiteAuthEnabled()) {
        return {
          siteId: 'global',
          subdomain: null,
          isGlobalAdmin: true,
        };
      }

      const requestSubdomain = await resolveEdgeRequestSubdomain(req);
      if (!verifyEdgeTenantClaims(payload, requestSubdomain)) {
        return null;
      }

      const siteId = typeof payload.siteId === 'string' ? payload.siteId : 'global';
      const subdomain = normalizeTenantSubdomain(payload.subdomain);
      return {
        siteId,
        subdomain,
        isGlobalAdmin: siteId === 'global' && subdomain === null,
      };
    },
    { suppressErrors: true }
  );

  return verified?.payload ?? null;
}

/**
 * Determine whether the current request/session represents an authenticated admin.
 * In Edge middleware (`NEXT_RUNTIME === 'edge'` or `edgeOnly: true`), verifies the
 * stateless `subdomain` claim without database access; in Node API/SSR contexts,
 * verifies both `siteId` and `subdomain` against `AppConfig` when `MULTISITE_ENABLED` is active.
 */
export async function isAdminRequest(
  req?: NextRequest,
  options?: { edgeOnly?: boolean }
): Promise<boolean> {
  return Boolean(await getVerifiedAdminSession(req, options));
}
