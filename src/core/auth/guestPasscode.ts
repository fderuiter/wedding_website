import crypto from 'node:crypto';

/**
 * Constant-time passcode comparison across arbitrary string lengths using SHA-256 digests.
 */
export function safeComparePasscode(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}
