/**
 * Shared blocked admin and session secret placeholders.
 *
 * Intentionally zero-dependency (no imports) and authored as plain ESM JS
 * (with a companion `.d.ts`) so it can be safely imported from native Node ESM
 * (`src/env.ts`), Next.js Edge runtimes (`src/utils/crypto.ts`), server
 * components, and tests without pulling Zod, Prisma, or Node-only modules.
 */

export const BUILD_FALLBACK_ADMIN_PASSWORD =
  'scrypt:AAAAAAAAAAAAAAAAAAAAAA==:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';

export const ALWAYS_BLOCKED_PROD_ADMIN_HASHES = new Set([
  'scrypt:c2FsdA==:aGFzaA==',
  BUILD_FALLBACK_ADMIN_PASSWORD,
]);

export const E2E_FALLBACK_ADMIN_HASHES = new Set([
  'scrypt:d2VkZGluZy1lMmUtc2FsdA==:q++ok9TyDBa8bSKUlVR+j/tjiVTGj95CWT5HK8KkpIHzWRnv2t2hAhDz2PkdPUDsMO+ulGpXGCFQAqDKwK7Lxw==',
]);

export const ALWAYS_BLOCKED_PROD_SESSION_SECRETS = new Set([
  'default-guest-session-secret',
  'your-dedicated-guest-session-secret',
  'replace-with-random-secret-at-least-32-characters',
]);

export const E2E_FALLBACK_SESSION_SECRETS = new Set([
  'playwright-e2e-session-secret-32-chars-min',
  'test-guest-session-secret-key-at-least-32-chars',
  'test-standalone-guest-session-secret-32chars',
]);

export const ALWAYS_BLOCKED_PROD_ADMIN_SESSION_SECRETS = new Set([
  'default-admin-session-secret',
  'your-dedicated-admin-session-secret',
  ...ALWAYS_BLOCKED_PROD_SESSION_SECRETS,
]);
