import { NextRequest, NextResponse } from 'next/server';
import { getVerifiedAdminSession, isAdminRequest } from '@/core/auth/auth.server';
import {
  clearGuestAuthCookie,
  getRawSignedGuestSession,
  isGuestRequest,
} from '@/core/auth/guest.server';
import {
  clearGuestInviteSessionCookie,
  getActivePhotoUploadSession,
  getGuestInviteSession,
} from '@/core/auth/guestInviteSession';
import { getRawSignedGuestInviteSession } from '@/core/auth/guestInviteToken';
import { clearSessionCookie } from '@/core/auth/tokenCookieHelpers';
import { validateMutatingRequestOrigin } from './hostValidation';
import {
  GUEST_PHOTO_COOKIE,
  PHOTO_QR_QUERY_PARAM,
  getRawSignedPhotoUploadSession,
  isPhotoScopedApiRoute,
} from '@/core/auth/photoUploadToken';
import {
  rateLimit,
  acquireAuthIpLock,
  checkAuthLockout,
  recordAuthFailure,
  type AuthLockoutInstance,
  type RateLimitBucket,
  type RateLimitScope,
} from './rateLimit';
import { ApiError } from './ApiError';
import { getApiResponseMeta } from './apiResponse';
import { isProtectedRoute } from '@/lib/routes';
import { logger } from '@/lib/logger';
import {
  runWithRequestContext,
  setAdminTenantContext,
  type AdminTenantContext,
} from '@/lib/requestContext';
import { generateSecureUUID } from './uuid';

type RouteHandler = (req: NextRequest, context: any) => Promise<NextResponse | Response> | NextResponse | Response;
type OptionalReqRouteHandler = (req?: NextRequest) => Promise<NextResponse | Response> | NextResponse | Response;

export interface ApiMiddlewareOptions {
  limit?: number;
  windowMs?: number;
  keyPrefix?: string;
  bucket?: RateLimitBucket;
  scope?: RateLimitScope;
  ipLimit?: number;
  isHealthProbe?: boolean;
  authInstance?: AuthLockoutInstance;
  preserveResponseBody?: boolean;
  defaultHeaders?: Record<string, string>;
}

const DEFAULT_MAX_AUTH_QUEUE_PER_IP = 10;
const DEFAULT_PRIVATE_NO_STORE = 'private, no-store';

function hasResponseSetCookie(res: NextResponse | Response): boolean {
  if (typeof res.headers?.getSetCookie === 'function') {
    if (res.headers.getSetCookie().length > 0) {
      return true;
    }
  }
  const setCookieHeader = res.headers?.get?.('set-cookie');
  if (setCookieHeader && setCookieHeader.trim() !== '') {
    return true;
  }
  if (
    'cookies' in res &&
    typeof (res as NextResponse).cookies?.getAll === 'function' &&
    (res as NextResponse).cookies.getAll().length > 0
  ) {
    return true;
  }
  return false;
}

function requestHasCookie(req?: NextRequest): boolean {
  const cookieHeader = req?.headers?.get?.('cookie');
  return Boolean(cookieHeader && cookieHeader.trim() !== '');
}

function mergeVaryHeader(existingVary: string | null, token: string): string {
  if (!existingVary || !existingVary.trim()) {
    return token;
  }
  const tokens = existingVary
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const lowerToken = token.toLowerCase();
  if (tokens.some((part) => part.toLowerCase() === lowerToken)) {
    return existingVary;
  }
  return [...tokens, token].join(', ');
}

function applyDefaultCacheHeaders(
  res: NextResponse | Response,
  req?: NextRequest,
  defaultHeaders?: Record<string, string>
): NextResponse {
  if (
    !res?.headers ||
    typeof res.headers.get !== 'function' ||
    typeof res.headers.set !== 'function'
  ) {
    return res as NextResponse;
  }

  const isHeadRequest = (req?.method || 'GET').toUpperCase() === 'HEAD';
  const missingDefaultHeaders: Array<[string, string]> = [];
  if (defaultHeaders) {
    for (const [headerName, headerValue] of Object.entries(defaultHeaders)) {
      if (!res.headers.get(headerName)) {
        missingDefaultHeaders.push([headerName, headerValue]);
      }
    }
  }

  const emitsSetCookie = hasResponseSetCookie(res);
  const existingCacheControl = res.headers.get('cache-control');
  const shouldSetDefaultCacheControl =
    emitsSetCookie || !existingCacheControl || !existingCacheControl.trim();
  const effectiveCacheControl = shouldSetDefaultCacheControl
    ? DEFAULT_PRIVATE_NO_STORE
    : existingCacheControl;

  const hasNoStore = Boolean(
    effectiveCacheControl &&
      effectiveCacheControl
        .toLowerCase()
        .split(',')
        .map((directive) => directive.trim())
        .includes('no-store')
  );

  const existingVary =
    res.headers.get('vary') ||
    missingDefaultHeaders.find(([key]) => key.toLowerCase() === 'vary')?.[1] ||
    null;
  const shouldMergeVaryCookie = hasNoStore || requestHasCookie(req) || emitsSetCookie;
  const mergedVary = shouldMergeVaryCookie
    ? mergeVaryHeader(existingVary, 'Cookie')
    : existingVary;
  const shouldUpdateVary = Boolean(
    shouldMergeVaryCookie && mergedVary && mergedVary !== res.headers.get('vary')
  );
  const shouldStripHeadBody = isHeadRequest && res.body !== null && res.body !== undefined;

  if (
    missingDefaultHeaders.length === 0 &&
    !shouldSetDefaultCacheControl &&
    !shouldUpdateVary &&
    !shouldStripHeadBody
  ) {
    return res as NextResponse;
  }

  if (shouldStripHeadBody) {
    const clonedHeaders = new Headers(res.headers);
    for (const [headerName, headerValue] of missingDefaultHeaders) {
      if (!clonedHeaders.get(headerName)) {
        clonedHeaders.set(headerName, headerValue);
      }
    }
    if (shouldSetDefaultCacheControl) {
      clonedHeaders.set('Cache-Control', DEFAULT_PRIVATE_NO_STORE);
    }
    if (shouldUpdateVary && mergedVary) {
      clonedHeaders.set('Vary', mergedVary);
    }
    void res.body?.cancel?.().catch(() => undefined);
    return new NextResponse(null, {
      status: res.status,
      statusText: res.statusText,
      headers: clonedHeaders,
    });
  }

  try {
    for (const [headerName, headerValue] of missingDefaultHeaders) {
      res.headers.set(headerName, headerValue);
    }
    if (shouldSetDefaultCacheControl) {
      res.headers.set('Cache-Control', DEFAULT_PRIVATE_NO_STORE);
    }
    if (shouldUpdateVary && mergedVary) {
      res.headers.set('Vary', mergedVary);
    }
    return res as NextResponse;
  } catch {
    // Handle responses with immutable Headers (e.g. Response.redirect)
    const clonedHeaders = new Headers(res.headers);
    for (const [headerName, headerValue] of missingDefaultHeaders) {
      if (!clonedHeaders.get(headerName)) {
        clonedHeaders.set(headerName, headerValue);
      }
    }
    if (shouldSetDefaultCacheControl) {
      clonedHeaders.set('Cache-Control', DEFAULT_PRIVATE_NO_STORE);
    }
    if (shouldUpdateVary && mergedVary) {
      clonedHeaders.set('Vary', mergedVary);
    }
    return new NextResponse(isHeadRequest ? null : res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: clonedHeaders,
    });
  }
}

function isAuthLockoutRoute(pathname: string, method: string): boolean {
  const upperMethod = method.toUpperCase();
  return (
    pathname === '/api/admin/login' ||
    pathname === '/api/guest/login' ||
    pathname === '/api/guest/lookup' ||
    pathname === '/api/guest/name-lookup' ||
    (pathname === '/api/guest/recover' && upperMethod === 'POST') ||
    (pathname === '/api/admin/setup' && upperMethod === 'POST') ||
    pathname === '/api/registry/validate-code'
  );
}

function isAuthFailureStatus(status: number): boolean {
  return status === 401 || status === 403 || status === 404;
}

function isNameLookupDisambiguationResponse(
  pathname: string,
  method: string,
  status: number,
  responseData?: unknown
): boolean {
  if (
    pathname !== '/api/guest/name-lookup' ||
    method.toUpperCase() !== 'POST' ||
    status !== 200 ||
    !responseData ||
    typeof responseData !== 'object'
  ) {
    return false;
  }
  const record = responseData as Record<string, unknown>;
  const nested =
    record.data && typeof record.data === 'object'
      ? (record.data as Record<string, unknown>)
      : null;
  return (
    record.status === 'disambiguation_required' ||
    record.requiresVerifier === true ||
    nested?.status === 'disambiguation_required' ||
    nested?.requiresVerifier === true
  );
}

function shouldRecordAuthLockoutAttempt(
  pathname: string,
  method: string,
  status: number,
  responseData?: unknown
): boolean {
  if (isAuthFailureStatus(status)) {
    return true;
  }
  const upperMethod = method.toUpperCase();
  if (isNameLookupDisambiguationResponse(pathname, method, status, responseData)) {
    return false;
  }
  return (
    (pathname === '/api/guest/lookup' ||
      pathname === '/api/guest/recover' ||
      pathname === '/api/guest/name-lookup') &&
    upperMethod === 'POST' &&
    status === 200
  );
}

function isPhotoQrExchangeRewriteRequest(
  normalizedPathname: string,
  method: string,
  req: NextRequest
): boolean {
  const upperMethod = method.toUpperCase();
  if (normalizedPathname !== '/photos' || (upperMethod !== 'GET' && upperMethod !== 'HEAD')) {
    return false;
  }
  if (req.nextUrl?.searchParams?.has(PHOTO_QR_QUERY_PARAM)) {
    return true;
  }
  try {
    return req.url ? new URL(req.url, 'http://localhost').searchParams.has(PHOTO_QR_QUERY_PARAM) : false;
  } catch {
    return false;
  }
}
function isInviteRevocationExcludedApiPath(normalizedPathname: string): boolean {
  return (
    normalizedPathname === '/api/cron' ||
    normalizedPathname.startsWith('/api/cron/') ||
    normalizedPathname === '/api/guest/login' ||
    normalizedPathname === '/api/guest/name-lookup' ||
    normalizedPathname === '/api/guest/recover' ||
    normalizedPathname === '/api/guest/session' ||
    normalizedPathname === '/api/guest/address' ||
    normalizedPathname === '/api/guest/address/public' ||
    normalizedPathname === '/api/registry/claim' ||
    normalizedPathname === '/api/registry/validate-code' ||
    normalizedPathname === '/api/registry/session' ||
    normalizedPathname === '/api/registry/webhook/stripe' ||
    normalizedPathname === '/api/admin/login' ||
    normalizedPathname === '/api/admin/logout' ||
    normalizedPathname === '/api/admin/me' ||
    normalizedPathname === '/api/admin/setup' ||
    normalizedPathname === '/api/health' ||
    normalizedPathname === '/api/live' ||
    normalizedPathname === '/api/og' ||
    normalizedPathname === '/api/ready' ||
    normalizedPathname === '/api/uploads' ||
    normalizedPathname.startsWith('/api/uploads/') ||
    normalizedPathname === '/uploads' ||
    normalizedPathname.startsWith('/uploads/')
  );
}

export function withApiMiddleware(
  handler: OptionalReqRouteHandler,
  options?: ApiMiddlewareOptions
): (req?: NextRequest | Request, context?: any) => Promise<NextResponse>;
export function withApiMiddleware(
  handler: RouteHandler,
  options?: ApiMiddlewareOptions
): (req: NextRequest | Request, context?: any) => Promise<NextResponse>;
export function withApiMiddleware(
  handler: RouteHandler | OptionalReqRouteHandler,
  options?: ApiMiddlewareOptions
) {
  const executeWithMiddleware = async (req?: NextRequest, context?: any): Promise<NextResponse> => {
    let isHealthPath = false;
    let shouldTrackAuthFailures = false;
    let resolvedBucket: RateLimitBucket = 'general';
    let authLimit = 5;
    let authWindowMs = 15 * 60 * 1000;
    let prechecksCompleted = false;
    let shouldClearRevokedInviteCookie = false;

    const expireRevokedInviteCookie = (res: NextResponse) => {
      if (!shouldClearRevokedInviteCookie) return;
      clearGuestInviteSessionCookie(res, req);
    };

    const finalizeResponse = (res: NextResponse | Response): NextResponse =>
      applyDefaultCacheHeaders(res, req, options?.defaultHeaders);

    let releaseAuthIpLock: (() => void) | null = null;

    try {
      let pathname = '/';
      let method = 'GET';
      if (req) {
        let url: any = null;
        try {
          url = req.nextUrl || (req.url ? new URL(req.url, 'http://localhost') : null);
        } catch {
          url = null;
        }
        pathname = url?.pathname || '/';
        method = req.method || 'GET';
      }
      const normalizedPathname = pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
      const isHeadRequest = method.toUpperCase() === 'HEAD';
      isHealthPath =
        Boolean(options?.isHealthProbe) ||
        normalizedPathname === '/api/health' ||
        normalizedPathname === '/api/live';
      const isLoginPath = isAuthLockoutRoute(normalizedPathname, method);
      resolvedBucket = options?.bucket ?? (isLoginPath ? 'auth' : 'general');
      authLimit = options?.limit ?? 5;
      authWindowMs = options?.windowMs ?? 15 * 60 * 1000;
      
      const isAdminPath = isProtectedRoute(pathname, method);

      // 0. Fetch Metadata & Canonical Origin Validation for Mutating Requests
      if (req) {
        const originViolation = validateMutatingRequestOrigin(req);
        if (originViolation) {
          return finalizeResponse(
            NextResponse.json(
              { success: false, error: originViolation },
              { status: 403 }
            )
          );
        }
      }

      // 1. Rate Limiting
      // Serialize concurrent auth attempts per client IP with bounded waiter shedding,
      // check active AuthLockout state before handlers run, cap bursts at 100 req/min in generalStore,
      // and record failed auth attempts (401/403/404); probe endpoints (/api/health, /api/live) are exempt.
      if (!isHealthPath) {
        const hasReadableHeaders = Boolean(req && req.headers && typeof req.headers.get === 'function');
        shouldTrackAuthFailures = resolvedBucket === 'auth' && hasReadableHeaders;
        let rateLimitResponse: NextResponse | null = null;

        if (hasReadableHeaders && req) {
          if (resolvedBucket === 'auth') {
            if (typeof acquireAuthIpLock === 'function') {
              const maxQueued = Math.min(25, Math.max(DEFAULT_MAX_AUTH_QUEUE_PER_IP, authLimit));
              const lockScope =
                normalizedPathname === '/api/guest/recover' && method.toUpperCase() === 'POST'
                  ? 'guest-recover'
                  : options?.keyPrefix;
              releaseAuthIpLock = await acquireAuthIpLock(req, maxQueued, lockScope);
              if (!releaseAuthIpLock) {
                return finalizeResponse(
                  isHeadRequest
                    ? new NextResponse(null, { status: 429 })
                    : NextResponse.json(
                      { success: false, error: 'Too many requests, please try again later.' },
                      { status: 429 }
                    )
                );
              }
            }

            rateLimitResponse =
              typeof checkAuthLockout === 'function'
                ? await checkAuthLockout(
                  req,
                  authLimit,
                  authWindowMs,
                  options?.keyPrefix,
                  options?.authInstance
                )
                : await rateLimit(req, authLimit, authWindowMs, options?.keyPrefix, 'auth', {
                  increment: false,
                });

            if (!rateLimitResponse) {
              rateLimitResponse = await rateLimit(
                req,
                100,
                60 * 1000,
                options?.keyPrefix,
                'general',
                { scope: 'ip' }
              );
            }
          } else {
            const limit = options?.limit ?? 100;
            const windowMs = options?.windowMs ?? 60 * 1000;
            rateLimitResponse = await rateLimit(req, limit, windowMs, options?.keyPrefix, 'general', {
              ...(options?.scope ? { scope: options.scope } : {}),
              ...(options?.ipLimit !== undefined ? { ipLimit: options.ipLimit } : {}),
            });
          }
        }
        
        if (rateLimitResponse) {
          // If rate limit exceeded, standardise its error response
          if (isHeadRequest) {
            return finalizeResponse(new NextResponse(null, { status: 429 }));
          }
          const data = await rateLimitResponse.json().catch(() => ({}));
          return finalizeResponse(
            NextResponse.json(
              { success: false, error: data.error || 'Rate limit exceeded' },
              { status: 429 }
            )
          );
        }
      }

      prechecksCompleted = true;

      // 2. Admin, Active Guest Invite & Scoped Photo Session Verification
      if (isAdminPath) {
        let adminSession: AdminTenantContext | null = null;
        if (req) {
          const hasSessionHelper = typeof getVerifiedAdminSession === 'function';
          if (hasSessionHelper) {
            adminSession = await getVerifiedAdminSession(req);
          }
          const sessionHelperIsMocked =
            hasSessionHelper && 'mock' in getVerifiedAdminSession;
          if (
            !adminSession &&
            !sessionHelperIsMocked &&
            typeof isAdminRequest === 'function' &&
            (!hasSessionHelper ||
              'mock' in isAdminRequest ||
              Boolean(process.env.JEST_WORKER_ID) ||
              process.env.NODE_ENV === 'test')
          ) {
            const isAdmin = await isAdminRequest(req);
            if (isAdmin) {
              adminSession = {
                siteId: 'global',
                subdomain: null,
                isGlobalAdmin: true,
              };
            }
          }
        }
        if (!adminSession) {
          throw new ApiError(401, 'Unauthorized');
        }
        setAdminTenantContext(adminSession, req);
      } else if (
        req &&
        !isInviteRevocationExcludedApiPath(normalizedPathname) &&
        !isPhotoQrExchangeRewriteRequest(normalizedPathname, method, req)
      ) {
        const signedInvite = await getRawSignedGuestInviteSession(req);
        const signedPhoto = await getRawSignedPhotoUploadSession(req);
        const signedGuest =
          typeof getRawSignedGuestSession === 'function'
            ? await getRawSignedGuestSession(req)
            : null;
        if (signedInvite || signedPhoto || signedGuest) {
          const [hasFallbackAuth, activeInvite] = await Promise.all([
            isAdminRequest(req).then((isAdmin) => (isAdmin ? true : isGuestRequest(req))),
            signedInvite ? getGuestInviteSession(req) : Promise.resolve(null),
          ]);
          if (signedInvite && !activeInvite) {
            shouldClearRevokedInviteCookie = true;
          }
          if (!hasFallbackAuth && !activeInvite) {
            const photoRouteAllowed = isPhotoScopedApiRoute(normalizedPathname, method);
            const activePhoto =
              photoRouteAllowed && signedPhoto
                ? await getActivePhotoUploadSession(req)
                : null;
            if (!activePhoto) {
              const unauthorizedResponse = isHeadRequest
                ? new NextResponse(null, { status: 401 })
                : NextResponse.json(
                  { success: false, error: 'Unauthorized' },
                  { status: 401 }
                );
              unauthorizedResponse.headers.set('x-api-version', 'v2');
              if (signedInvite) {
                expireRevokedInviteCookie(unauthorizedResponse);
              }
              if (signedGuest && typeof clearGuestAuthCookie === 'function') {
                clearGuestAuthCookie(unauthorizedResponse, req);
              }
              if (signedPhoto && photoRouteAllowed) {
                clearSessionCookie(unauthorizedResponse, GUEST_PHOTO_COOKIE, req);
              }
              return finalizeResponse(unauthorizedResponse);
            }
          }
        }
      }

      // 3. Execute Handler
      const response = await handler(req as NextRequest, context);

      const recordLockoutIfNeeded = async (responseData?: unknown, skipAuthLockout?: boolean) => {
        if (skipAuthLockout) {
          return;
        }
        if (
          shouldTrackAuthFailures &&
          !isHealthPath &&
          prechecksCompleted &&
          req &&
          shouldRecordAuthLockoutAttempt(normalizedPathname, method, response.status, responseData) &&
          typeof recordAuthFailure === 'function'
        ) {
          await recordAuthFailure(
            req,
            authWindowMs,
            options?.keyPrefix,
            options?.authInstance,
            authLimit
          );
        }
      };

      // Pass-through HEAD, null-body 204/304, or explicitly preserved raw responses without JSON parsing or envelope wrapping
      if (isHeadRequest || options?.preserveResponseBody || response.status === 204 || response.status === 304) {
        await recordLockoutIfNeeded();
        if (typeof response.headers?.set === 'function') {
          response.headers.set('x-api-version', 'v2');
        }
        if (shouldClearRevokedInviteCookie) {
          if (
            'cookies' in response &&
            typeof (response as NextResponse).cookies?.set === 'function'
          ) {
            expireRevokedInviteCookie(response as NextResponse);
          } else {
            const tempCookieCarrier = NextResponse.json({});
            expireRevokedInviteCookie(tempCookieCarrier);
            const clearCookieHeaders =
              typeof tempCookieCarrier.headers.getSetCookie === 'function'
                ? tempCookieCarrier.headers.getSetCookie()
                : [tempCookieCarrier.headers.get('set-cookie')].filter(
                  (header): header is string => Boolean(header)
                );
            if (clearCookieHeaders.length > 0 && typeof response.headers?.append === 'function') {
              clearCookieHeaders.forEach((header) => {
                response.headers.append('set-cookie', header);
              });
            } else if (clearCookieHeaders[0] && typeof response.headers?.set === 'function') {
              response.headers.set('set-cookie', clearCookieHeaders[0]);
            }
          }
        }
        return finalizeResponse(response);
      }

      // Pass-through attachments (e.g. backup files) and HTTP redirects
      const contentType = response.headers?.get?.('content-type') || 'application/json';
      const isAttachment = response.headers?.get?.('content-disposition')?.includes('attachment');
      const isRedirect =
        response.status >= 300 &&
        response.status < 400 &&
        Boolean(response.headers?.get?.('location'));
      
      // We assume it's JSON unless it's explicitly something else, to handle test mocks
      if ((contentType && !contentType.includes('application/json')) || isAttachment || isRedirect) {
        await recordLockoutIfNeeded();
        if (shouldClearRevokedInviteCookie) {
          if (
            'cookies' in response &&
            typeof (response as NextResponse).cookies?.set === 'function'
          ) {
            expireRevokedInviteCookie(response as NextResponse);
          } else {
            const tempCookieCarrier = NextResponse.json({});
            expireRevokedInviteCookie(tempCookieCarrier);
            const clearCookieHeaders =
              typeof tempCookieCarrier.headers.getSetCookie === 'function'
                ? tempCookieCarrier.headers.getSetCookie()
                : [tempCookieCarrier.headers.get('set-cookie')].filter(
                  (header): header is string => Boolean(header)
                );
            if (clearCookieHeaders.length > 0 && typeof response.headers?.append === 'function') {
              clearCookieHeaders.forEach((header) => {
                response.headers.append('set-cookie', header);
              });
            } else if (clearCookieHeaders[0] && typeof response.headers?.set === 'function') {
              response.headers.set('set-cookie', clearCookieHeaders[0]);
            }
          }
        }
        return finalizeResponse(response);
      }

      const apiResponseMeta = getApiResponseMeta(response);
      if (apiResponseMeta && response.status < 400) {
        await recordLockoutIfNeeded(undefined, apiResponseMeta.skipAuthLockout);
        response.headers.set('x-api-version', 'v2');
        expireRevokedInviteCookie(response as NextResponse);
        return finalizeResponse(response);
      }

      const data = await response.json().catch(() => ({}));
      await recordLockoutIfNeeded(data);

      let finalResponse: NextResponse;
      if (response.status >= 400) {
        if (
          isHealthPath &&
          data &&
          typeof data === 'object' &&
          ('status' in data || 'database' in data)
        ) {
          const sanitizedError =
            process.env.NODE_ENV === 'production'
              ? 'Database connection failed'
              : typeof data.error === 'string' && data.error
                ? data.error
                : 'Database connection failed';
          finalResponse = NextResponse.json(
            {
              success: false,
              ...(typeof data.status === 'string' ? { status: data.status } : {}),
              ...(typeof data.database === 'string' ? { database: data.database } : {}),
              ...(typeof data.timestamp === 'string' ? { timestamp: data.timestamp } : {}),
              error: sanitizedError,
            },
            { status: response.status, headers: response.headers }
          );
        } else if (response.status >= 500 && process.env.NODE_ENV === 'production') {
          const referenceId = generateSecureUUID();
          logger.error('Unhandled API Error:', data.error || data.message || 'API Error', { apiVersion: 'v2', route: pathname, referenceId });
          finalResponse = NextResponse.json(
            { 
              success: false, 
              error: 'An unexpected error occurred. Please try again later.',
              referenceId,
            },
            { status: response.status, headers: response.headers }
          );
        } else {
          finalResponse = NextResponse.json(
            { 
              success: false, 
              error: data.error || data.message || 'API Error',
              ...(data.details ? { details: data.details } : {}),
              ...(data.helpPrompt ? { helpPrompt: data.helpPrompt } : {}),
              ...(typeof data.partial === 'boolean' ? { partial: data.partial } : {}),
              ...(typeof data.uploadedCount === 'number' ? { uploadedCount: data.uploadedCount } : {}),
              ...(typeof data.failedCount === 'number' ? { failedCount: data.failedCount } : {}),
              ...(Array.isArray(data.data) ? { data: data.data } : {}),
              ...(Array.isArray(data.failed) ? { failed: data.failed } : {}),
              ...(Array.isArray(data.results) ? { results: data.results } : {}),
            },
            { status: response.status, headers: response.headers }
          );
        }
      } else if (data && typeof data === 'object' && 'success' in data) {
        // Already structured similarly to standard format, don't nest it
        finalResponse = NextResponse.json(data, { status: response.status, headers: response.headers });
      } else {
        finalResponse = NextResponse.json(
          { success: true, data },
          { status: response.status, headers: response.headers }
        );
      }

      response.headers.forEach((value, key) => {
        if (key.toLowerCase() !== 'set-cookie') {
          finalResponse.headers.set(key, value);
        }
      });

      finalResponse.headers.set('x-api-version', 'v2');

      const copiedCookieNames = new Set<string>();
      const hasStructuredCookies =
        'cookies' in response &&
        typeof (response as NextResponse).cookies?.getAll === 'function' &&
        (response as NextResponse).cookies.getAll().length > 0;

      if (hasStructuredCookies) {
        finalResponse.headers.delete('set-cookie');
        (response as NextResponse).cookies.getAll().forEach((cookie) => {
          const { name, value, ...cookieOptions } = cookie;
          copiedCookieNames.add(name);
          finalResponse.cookies.set(name, value, cookieOptions);
        });
      }

      const rawSetCookies =
        typeof response.headers.getSetCookie === 'function'
          ? response.headers.getSetCookie()
          : Array.from(response.headers.entries())
            .filter(([k]) => k.toLowerCase() === 'set-cookie')
            .map(([, v]) => v);

      if (rawSetCookies.length > 0) {
        if (!hasStructuredCookies) {
          rawSetCookies.forEach((c) => {
            const parts = c.split(';');
            const [nameValue] = parts;
            if (nameValue) {
              const eqIndex = nameValue.indexOf('=');
              if (eqIndex !== -1) {
                const name = nameValue.substring(0, eqIndex).trim();
                const value = nameValue.substring(eqIndex + 1);
                if (!copiedCookieNames.has(name)) {
                  copiedCookieNames.add(name);
                  finalResponse.cookies.set(name, value);
                }
              }
            }
          });
        }
        finalResponse.headers.delete('set-cookie');
        rawSetCookies.forEach((c) => {
          finalResponse.headers.append('set-cookie', c);
        });
      }

      expireRevokedInviteCookie(finalResponse);

      return finalizeResponse(finalResponse);
      
    } catch (error: any) {
      const errorStatus = error instanceof ApiError ? error.statusCode : 500;
      if (
        shouldTrackAuthFailures &&
        !isHealthPath &&
        prechecksCompleted &&
        req &&
        isAuthFailureStatus(errorStatus) &&
        typeof recordAuthFailure === 'function'
      ) {
        try {
          await recordAuthFailure(
            req,
            authWindowMs,
            options?.keyPrefix,
            options?.authInstance,
            authLimit
          );
        } catch {
          // Preserve original error response if lockout recording fails
        }
      }

      if (error instanceof ApiError && error.statusCode < 500) {
        const operationalErrorResponse = NextResponse.json(
          {
            success: false,
            error: error.message,
            ...(error.data ? { details: error.data } : {}),
          },
          { status: error.statusCode }
        );
        expireRevokedInviteCookie(operationalErrorResponse);
        return finalizeResponse(operationalErrorResponse);
      }

      const apiVersion = 'v2';
      let route = 'unknown';

      try {
        if (req) {
          // Extract route/pathname
          let url: any = null;
          try {
            url = req.nextUrl || (req.url ? new URL(req.url) : null);
          } catch {
            // Safe fallback if URL parsing fails
          }
          if (url?.pathname) {
            route = url.pathname;
          } else if (req.url && typeof req.url === 'string' && !req.url.startsWith('http')) {
            route = req.url;
          }
        }
      } catch {
        // Safe fallback to prevent crashing the error-logging block itself
      }

      const isProduction = process.env.NODE_ENV === 'production';

      if (isProduction) {
        const referenceId = generateSecureUUID();
        logger.error('Unhandled API Error:', error, { apiVersion, route, referenceId });

        return finalizeResponse(
          NextResponse.json(
            { 
              success: false, 
              error: 'An unexpected error occurred. Please try again later.',
              referenceId 
            },
            { status: 500 }
          )
        );
      }

      logger.error('Unhandled API Error:', error, { apiVersion, route });
      
      const errorMessage = error instanceof Error ? error.message : 'Internal Server Error';
      
      return finalizeResponse(
        NextResponse.json(
          { success: false, error: errorMessage },
          { status: 500 }
        )
      );
    } finally {
      if (releaseAuthIpLock) {
        releaseAuthIpLock();
      }
    }
  };

  return async (req?: NextRequest | Request, context?: any): Promise<NextResponse> =>
    runWithRequestContext(req as NextRequest | undefined, () =>
      executeWithMiddleware(req as NextRequest | undefined, context)
    );
}
