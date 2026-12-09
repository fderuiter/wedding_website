import { env } from '@/env';
import {
  base64urlDecodeToBytes,
  hmacSha256,
  timingSafeEqualJS,
} from '@/utils/crypto';
import type { HeadersLookup } from '@/utils/hostValidation';

export const GUEST_GATED_PAGE_HEADER = 'x-guest-gated-page';
export const GUEST_CALLBACK_URL_HEADER = 'x-guest-callback-url';
export const GUEST_HEADER_SIGNATURE_HEADER = 'x-guest-header-signature';

const GUEST_INTERNAL_HEADER_DOMAIN = 'wedding-website:guest-internal-headers:v1';

export function resolveGuestSigningSecret(): string {
  const isProduction = (process.env.NODE_ENV || env.NODE_ENV) === 'production';
  const fallback = isProduction ? '' : 'default-guest-session-secret';
  const secret = isProduction
    ? (process.env.GUEST_SESSION_SECRET || fallback)
    : (env.GUEST_SESSION_SECRET || process.env.GUEST_SESSION_SECRET || fallback);
  const passcode = isProduction
    ? (process.env.GUEST_PASSCODE || 'wedding2026')
    : (env.GUEST_PASSCODE || process.env.GUEST_PASSCODE || 'wedding2026');

  if (isProduction) {
    if (!secret || secret === 'default-guest-session-secret') {
      throw new Error('GUEST_SESSION_SECRET must be configured with a distinct secret in production');
    }
    if (secret.length < 32) {
      throw new Error('GUEST_SESSION_SECRET must be at least 32 characters long in production');
    }
  }

  if (secret === passcode) {
    throw new Error('GUEST_SESSION_SECRET must not use the value of GUEST_PASSCODE');
  }

  return secret;
}

function buildGuestHeaderSigningPayload(gatedPage: '0' | '1', callbackUrl: string): string {
  return `${GUEST_INTERNAL_HEADER_DOMAIN}\n${gatedPage}\n${callbackUrl}`;
}

/**
 * Strips any untrusted client-supplied `x-guest-*` headers before middleware sets internal
 * gating metadata.
 */
export function stripClientGuestHeaders(headers: Headers): void {
  const keysToDelete: string[] = [];
  headers.forEach((_value, key) => {
    const lower = key.toLowerCase();
    if (lower.startsWith('x-guest-') || lower === 'x-photo-qr-exchange') {
      keysToDelete.push(key);
    }
  });
  for (const key of keysToDelete) {
    headers.delete(key);
  }
}

/**
 * Signs internal `x-guest-gated-page` and `x-guest-callback-url` headers with `GUEST_SESSION_SECRET`.
 */
export async function signGuestInternalHeaders(
  gatedPage: '0' | '1',
  callbackUrl: string
): Promise<string | null> {
  try {
    const secret = resolveGuestSigningSecret();
    if (!secret) {
      return null;
    }
    return await hmacSha256(secret, buildGuestHeaderSigningPayload(gatedPage, callbackUrl));
  } catch {
    return null;
  }
}

interface VerifiedGuestInternalHeaders {
  valid: boolean;
  gatedPage: '0' | '1' | null;
  callbackUrl: string | null;
}

const INVALID_GUEST_INTERNAL_HEADERS: VerifiedGuestInternalHeaders = {
  valid: false,
  gatedPage: null,
  callbackUrl: null,
};

const verifiedGuestHeadersCache = new WeakMap<
  object,
  Map<string, Promise<VerifiedGuestInternalHeaders>>
>();

async function verifyGuestInternalHeadersUncached(
  rawGatedPage: '0' | '1',
  rawCallbackUrl: string,
  trimmedSignature: string
): Promise<VerifiedGuestInternalHeaders> {
  try {
    const expectedSignature = await signGuestInternalHeaders(rawGatedPage, rawCallbackUrl);
    if (!expectedSignature) {
      return INVALID_GUEST_INTERNAL_HEADERS;
    }

    const actualBytes = base64urlDecodeToBytes(trimmedSignature);
    const expectedBytes = base64urlDecodeToBytes(expectedSignature);
    if (!timingSafeEqualJS(actualBytes, expectedBytes)) {
      return INVALID_GUEST_INTERNAL_HEADERS;
    }

    return {
      valid: true,
      gatedPage: rawGatedPage,
      callbackUrl: rawCallbackUrl || null,
    };
  } catch {
    return INVALID_GUEST_INTERNAL_HEADERS;
  }
}

/**
 * Verifies the HMAC stamp over `x-guest-gated-page` and `x-guest-callback-url` using constant-time
 * comparison. Returns `valid: false` whenever headers or signature are missing or forged.
 * Memoizes verification results per header store object in a WeakMap.
 */
export async function verifyGuestInternalHeaders(
  headers: HeadersLookup | null | undefined
): Promise<VerifiedGuestInternalHeaders> {
  if (!headers || typeof headers.get !== 'function') {
    return INVALID_GUEST_INTERNAL_HEADERS;
  }

  const rawGatedPage = headers.get(GUEST_GATED_PAGE_HEADER);
  const rawCallbackUrl = headers.get(GUEST_CALLBACK_URL_HEADER) ?? '';
  const rawSignature = headers.get(GUEST_HEADER_SIGNATURE_HEADER);
  const trimmedSignature = typeof rawSignature === 'string' ? rawSignature.trim() : '';

  if ((rawGatedPage !== '0' && rawGatedPage !== '1') || !trimmedSignature) {
    return INVALID_GUEST_INTERNAL_HEADERS;
  }

  let secret = '';
  try {
    secret = resolveGuestSigningSecret();
  } catch {
    return INVALID_GUEST_INTERNAL_HEADERS;
  }
  if (!secret) {
    return INVALID_GUEST_INTERNAL_HEADERS;
  }

  const cacheKey = `${secret}\0${rawGatedPage}\0${rawCallbackUrl}\0${trimmedSignature}`;
  let bySignature = verifiedGuestHeadersCache.get(headers);
  let cached = bySignature?.get(cacheKey);
  if (!cached) {
    if (!bySignature) {
      bySignature = new Map();
      verifiedGuestHeadersCache.set(headers, bySignature);
    }
    const targetMap = bySignature;
    const pending: Promise<VerifiedGuestInternalHeaders> = verifyGuestInternalHeadersUncached(
      rawGatedPage,
      rawCallbackUrl,
      trimmedSignature
    ).catch((err) => {
      if (targetMap.get(cacheKey) === pending) {
        targetMap.delete(cacheKey);
      }
      throw err;
    });
    targetMap.set(cacheKey, pending);
    cached = pending;
  }

  return cached;
}
