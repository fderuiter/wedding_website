/**
 * Cryptographic and binary encoding/decoding utilities.
 * Designed for Edge runtime and Node.js compatibility using standard Web Crypto APIs.
 */

import {
  ALWAYS_BLOCKED_PROD_ADMIN_HASHES,
  ALWAYS_BLOCKED_PROD_ADMIN_SESSION_SECRETS,
  E2E_FALLBACK_ADMIN_HASHES,
  E2E_FALLBACK_SESSION_SECRETS,
} from '../lib/blockedAdminSecrets.js';

/**
 * Encodes a Uint8Array byte array into a URL-safe base64 string (base64url).
 *
 * @param bytes - Byte array to encode
 * @returns Base64url encoded string without padding
 */
export function base64urlEncodeBytes(bytes: Uint8Array): string {
  let binString = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binString += String.fromCharCode(bytes[i]);
  }
  return btoa(binString)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const MAX_CRYPTO_CACHE_ENTRIES = 16;

const hmacKeyCache = new Map<string, Promise<CryptoKey>>();
const derivedAdminKeyCache = new Map<string, Promise<string>>();

function getLruEntry<T>(cache: Map<string, T>, key: string): T | undefined {
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
  }
  return cached;
}

function setLruEntry<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CRYPTO_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

/**
 * Encodes a UTF-8 string into a URL-safe base64 string (base64url).
 *
 * @param str - String to encode
 * @returns Base64url encoded string without padding
 */
export function base64urlEncode(str: string): string {
  const bytes = textEncoder.encode(str);
  return base64urlEncodeBytes(bytes);
}

/**
 * Decodes a base64url encoded string into a Uint8Array byte array.
 *
 * @param str - Base64url encoded string
 * @returns Decoded byte array
 */
export function base64urlDecodeToBytes(str: string): Uint8Array {
  const base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const binString = atob(base64 + padding);
  const bytes = new Uint8Array(binString.length);
  for (let i = 0; i < binString.length; i++) {
    bytes[i] = binString.charCodeAt(i);
  }
  return bytes;
}

/**
 * Decodes a base64url encoded string into a UTF-8 decoded string.
 *
 * @param str - Base64url encoded string
 * @returns Decoded UTF-8 string
 */
export function base64urlDecode(str: string): string {
  const bytes = base64urlDecodeToBytes(str);
  return textDecoder.decode(bytes);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

function getCachedHmacKey(secret: string): Promise<CryptoKey> {
  const cached = getLruEntry(hmacKeyCache, secret);
  if (cached) {
    return cached;
  }

  const pending: Promise<CryptoKey> = importHmacKey(secret).catch((err) => {
    if (hmacKeyCache.get(secret) === pending) {
      hmacKeyCache.delete(secret);
    }
    throw err;
  });

  setLruEntry(hmacKeyCache, secret, pending);
  return pending;
}

/**
 * Computes an HMAC-SHA256 signature for data using Web Crypto API (`globalThis.crypto.subtle`).
 *
 * @param secret - Secret key used for signing
 * @param data - Message string to sign
 * @returns Promise resolving to the base64url-encoded HMAC signature
 */
export async function hmacSha256(secret: string, data: string): Promise<string> {
  const cryptoKey = await getCachedHmacKey(secret);
  const messageData = textEncoder.encode(data);

  const signature = await globalThis.crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    messageData
  );

  return base64urlEncodeBytes(new Uint8Array(signature));
}

const ADMIN_COOKIE_SIGNING_DOMAIN = 'wedding-website:admin-cookie-signing-key:v1';
const ADMIN_COOKIE_SIGNING_DOMAIN_BYTES = textEncoder.encode(ADMIN_COOKIE_SIGNING_DOMAIN);
const ADMIN_SESSION_SECRET_SIGNING_DOMAIN = 'wedding-website:admin-session-secret-signing-key:v1';
const ADMIN_SESSION_SECRET_SIGNING_DOMAIN_BYTES = textEncoder.encode(
  ADMIN_SESSION_SECRET_SIGNING_DOMAIN
);
const STRICT_BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeStandardBase64ToBytes(b64: string): Uint8Array | null {
  if (!b64 || b64.length % 4 !== 0 || !STRICT_BASE64_PATTERN.test(b64)) {
    return null;
  }
  try {
    const binString = atob(b64);
    const bytes = new Uint8Array(binString.length);
    for (let i = 0; i < binString.length; i++) {
      bytes[i] = binString.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function computeDerivedAdminSigningKey(
  keyMaterial: Uint8Array,
  domainBytes: Uint8Array = ADMIN_COOKIE_SIGNING_DOMAIN_BYTES
): Promise<string> {
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    keyMaterial as Uint8Array<ArrayBuffer>,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const derived = await globalThis.crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    domainBytes as Uint8Array<ArrayBuffer>
  );
  return base64urlEncodeBytes(new Uint8Array(derived));
}

/**
 * Derives a domain-separated HMAC-SHA256 signing secret for `admin_auth` session cookies.
 * When `adminSessionSecret` (`ADMIN_SESSION_SECRET`, 32+ chars in production) is provided,
 * derives the signing key directly from it so Edge middleware remains stateless without
 * querying PostgreSQL for `AppConfig.adminPasswordHash`. Otherwise falls back to deriving
 * from `adminPassword` (`ADMIN_PASSWORD` scrypt hash bytes).
 */
export async function deriveAdminSigningKey(
  adminPassword?: string,
  adminSessionSecret?: string
): Promise<string> {
  const isProduction = process.env.NODE_ENV === 'production';
  const isE2ETestMode = process.env.E2E_TEST === 'true';
  const e2eCacheScope = isProduction && isE2ETestMode ? 'e2e' : '';

  const normalizedSessionSecret =
    typeof adminSessionSecret === 'string' ? adminSessionSecret.trim() : '';

  if (normalizedSessionSecret) {
    if (
      isProduction &&
      (normalizedSessionSecret.length < 32 ||
        ALWAYS_BLOCKED_PROD_ADMIN_SESSION_SECRETS.has(normalizedSessionSecret) ||
        (!isE2ETestMode && E2E_FALLBACK_SESSION_SECRETS.has(normalizedSessionSecret)))
    ) {
      return '';
    }
    const sessionCacheKey = `session\0${process.env.NODE_ENV ?? ''}\0${e2eCacheScope}\0${normalizedSessionSecret}`;
    const cachedSession = getLruEntry(derivedAdminKeyCache, sessionCacheKey);
    if (cachedSession) {
      return cachedSession;
    }

    const keyMaterial = textEncoder.encode(normalizedSessionSecret);
    const pending: Promise<string> = computeDerivedAdminSigningKey(
      keyMaterial,
      ADMIN_SESSION_SECRET_SIGNING_DOMAIN_BYTES
    ).catch((err) => {
      if (derivedAdminKeyCache.get(sessionCacheKey) === pending) {
        derivedAdminKeyCache.delete(sessionCacheKey);
      }
      throw err;
    });

    setLruEntry(derivedAdminKeyCache, sessionCacheKey, pending);
    return pending;
  }

  if (!adminPassword) {
    return '';
  }

  if (isProduction) {
    const trimmedAdminPassword = adminPassword.trim();
    if (
      ALWAYS_BLOCKED_PROD_ADMIN_HASHES.has(trimmedAdminPassword) ||
      (!isE2ETestMode && E2E_FALLBACK_ADMIN_HASHES.has(trimmedAdminPassword))
    ) {
      return '';
    }
  }

  const cacheKey = `${process.env.NODE_ENV ?? ''}\0${e2eCacheScope}\0${adminPassword}`;
  const cached = getLruEntry(derivedAdminKeyCache, cacheKey);
  if (cached) {
    return cached;
  }

  let keyMaterial: Uint8Array;
  if (adminPassword.startsWith('scrypt:')) {
    const parts = adminPassword.split(':');
    if (parts.length !== 3) {
      return '';
    }
    const saltBytes = decodeStandardBase64ToBytes(parts[1]);
    const keyBytes = decodeStandardBase64ToBytes(parts[2]);
    if (!saltBytes || !keyBytes || saltBytes.byteLength !== 16 || keyBytes.byteLength !== 64) {
      return '';
    }
    keyMaterial = new Uint8Array(saltBytes.byteLength + 1 + keyBytes.byteLength);
    keyMaterial.set(saltBytes, 0);
    keyMaterial[saltBytes.byteLength] = 0x3a;
    keyMaterial.set(keyBytes, saltBytes.byteLength + 1);
  } else if (process.env.NODE_ENV === 'test') {
    keyMaterial = textEncoder.encode(adminPassword);
  } else {
    return '';
  }

  const pending: Promise<string> = computeDerivedAdminSigningKey(keyMaterial).catch((err) => {
    if (derivedAdminKeyCache.get(cacheKey) === pending) {
      derivedAdminKeyCache.delete(cacheKey);
    }
    throw err;
  });

  setLruEntry(derivedAdminKeyCache, cacheKey, pending);
  return pending;
}

/**
 * Constant-time byte array comparison to prevent timing side-channel attacks.
 * Returns false immediately if byte lengths differ.
 *
 * @param a - First byte array
 * @param b - Second byte array
 * @returns True if byte arrays are equal in length and content, false otherwise
 */
export function timingSafeEqualJS(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  let result = 0;
  for (let i = 0; i < a.byteLength; i++) {
    result |= a[i] ^ b[i];
  }
  return result === 0;
}
