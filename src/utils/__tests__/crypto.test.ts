import {
  ALWAYS_BLOCKED_PROD_ADMIN_HASHES,
  ALWAYS_BLOCKED_PROD_ADMIN_SESSION_SECRETS,
  BUILD_FALLBACK_ADMIN_PASSWORD,
  E2E_FALLBACK_ADMIN_HASHES,
  E2E_FALLBACK_SESSION_SECRETS,
} from '../../lib/blockedAdminSecrets.js';
import {
  base64urlEncode,
  base64urlEncodeBytes,
  base64urlDecode,
  base64urlDecodeToBytes,
  deriveAdminSigningKey,
  hmacSha256,
  timingSafeEqualJS,
} from '../crypto';

describe('src/utils/crypto', () => {
  describe('base64url encoding and decoding', () => {
    test('base64urlEncode and base64urlDecode roundtrip for standard text', () => {
      const input = 'Hello, World!';
      const encoded = base64urlEncode(input);
      expect(encoded).not.toContain('+');
      expect(encoded).not.toContain('/');
      expect(encoded).not.toContain('=');

      const decoded = base64urlDecode(encoded);
      expect(decoded).toBe(input);
    });

    test('base64urlEncode produces correct base64url characters for known input requiring + and / in standard base64', () => {
      // JSON strings often produce '+' and '/' in standard base64
      const jsonString = JSON.stringify({ isAdmin: true, iat: 1700000000, exp: 1700028800 });
      const encoded = base64urlEncode(jsonString);

      expect(encoded).not.toMatch(/[+/=]/);
      const decoded = base64urlDecode(encoded);
      expect(decoded).toBe(jsonString);
    });

    test('base64urlDecode handles padding variations', () => {
      const input = 'test-string-padding';
      const encoded = base64urlEncode(input);
      const decoded = base64urlDecode(encoded);
      expect(decoded).toBe(input);
    });

    test('base64urlEncodeBytes and base64urlDecodeToBytes roundtrip for binary Uint8Array', () => {
      const bytes = new Uint8Array([0, 1, 127, 128, 254, 255]);
      const encoded = base64urlEncodeBytes(bytes);
      expect(encoded).not.toMatch(/[+/=]/);

      const decodedBytes = base64urlDecodeToBytes(encoded);
      expect(Array.from(decodedBytes)).toEqual(Array.from(bytes));
    });

    test('handles empty strings and empty byte arrays', () => {
      expect(base64urlEncode('')).toBe('');
      expect(base64urlDecode('')).toBe('');

      const emptyBytes = new Uint8Array([]);
      expect(base64urlEncodeBytes(emptyBytes)).toBe('');
      expect(base64urlDecodeToBytes('')).toEqual(new Uint8Array(0));
    });
  });

  describe('hmacSha256', () => {
    test('computes deterministic HMAC-SHA256 signature in base64url format', async () => {
      const secret = 'supersecretkey';
      const data = 'payload-data-to-sign';

      const sig1 = await hmacSha256(secret, data);
      const sig2 = await hmacSha256(secret, data);

      expect(typeof sig1).toBe('string');
      expect(sig1.length).toBeGreaterThan(0);
      expect(sig1).toBe(sig2);
      expect(sig1).not.toMatch(/[+/=]/);
    });

    test('produces different HMAC signature for different secrets or payloads', async () => {
      const secret1 = 'key1';
      const secret2 = 'key2';
      const data1 = 'message1';
      const data2 = 'message2';

      const sig1 = await hmacSha256(secret1, data1);
      const sig2 = await hmacSha256(secret2, data1);
      const sig3 = await hmacSha256(secret1, data2);

      expect(sig1).not.toBe(sig2);
      expect(sig1).not.toBe(sig3);
    });

    test('reuses cached CryptoKey for repeated calls with the same secret', async () => {
      const importKeySpy = jest.spyOn(globalThis.crypto.subtle, 'importKey');
      try {
        const secret = 'cache-hit-secret-unique-1';
        const sig1 = await hmacSha256(secret, 'payload-a');
        const sig2 = await hmacSha256(secret, 'payload-b');

        expect(sig1).not.toBe(sig2);
        expect(importKeySpy).toHaveBeenCalledTimes(1);
      } finally {
        importKeySpy.mockRestore();
      }
    });

    test('evicts least-recently-used CryptoKey entries once bounded LRU capacity (16) is exceeded', async () => {
      const importKeySpy = jest.spyOn(globalThis.crypto.subtle, 'importKey');
      try {
        const baseSecret = 'lru-eviction-secret-0';
        await hmacSha256(baseSecret, 'msg');
        expect(importKeySpy).toHaveBeenCalledTimes(1);

        // Insert 15 more distinct secrets to fill the 16-entry cache without evicting baseSecret
        for (let i = 1; i <= 15; i++) {
          await hmacSha256(`lru-eviction-secret-${i}`, 'msg');
        }
        expect(importKeySpy).toHaveBeenCalledTimes(16);

        // Accessing baseSecret promotes it to MRU and hits cache
        await hmacSha256(baseSecret, 'msg-2');
        expect(importKeySpy).toHaveBeenCalledTimes(16);

        // Inserting a 17th secret evicts lru-eviction-secret-1 (now LRU), not baseSecret
        await hmacSha256('lru-eviction-secret-16', 'msg');
        expect(importKeySpy).toHaveBeenCalledTimes(17);

        // baseSecret is still cached
        await hmacSha256(baseSecret, 'msg-3');
        expect(importKeySpy).toHaveBeenCalledTimes(17);

        // lru-eviction-secret-1 was evicted and must be re-imported
        await hmacSha256('lru-eviction-secret-1', 'msg-2');
        expect(importKeySpy).toHaveBeenCalledTimes(18);
      } finally {
        importKeySpy.mockRestore();
      }
    });

    test('evicts rejected importKey promises so subsequent calls retry cleanly', async () => {
      const secret = 'retry-after-import-failure-secret';
      const originalImportKey = globalThis.crypto.subtle.importKey.bind(globalThis.crypto.subtle);
      const importKeySpy = jest
        .spyOn(globalThis.crypto.subtle, 'importKey')
        .mockRejectedValueOnce(new Error('Transient WebCrypto failure'))
        .mockImplementation((...args) => originalImportKey(...args));

      try {
        await expect(hmacSha256(secret, 'payload')).rejects.toThrow('Transient WebCrypto failure');
        const sig = await hmacSha256(secret, 'payload');
        expect(sig).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(importKeySpy).toHaveBeenCalledTimes(2);

        // Subsequent call hits cache
        const sig2 = await hmacSha256(secret, 'payload');
        expect(sig2).toBe(sig);
        expect(importKeySpy).toHaveBeenCalledTimes(2);
      } finally {
        importKeySpy.mockRestore();
      }
    });
  });

  describe('deriveAdminSigningKey', () => {
    const savedNodeEnv = process.env.NODE_ENV;
    const savedE2ETest = process.env.E2E_TEST;

    afterEach(() => {
      (process.env as { NODE_ENV?: string }).NODE_ENV = savedNodeEnv;
      if (savedE2ETest === undefined) {
        delete process.env.E2E_TEST;
      } else {
        process.env.E2E_TEST = savedE2ETest;
      }
    });

    test('caches derived admin signing keys per (NODE_ENV, adminPassword) and invalidates on secret or env change', async () => {
      const importKeySpy = jest.spyOn(globalThis.crypto.subtle, 'importKey');
      try {
        (process.env as { NODE_ENV?: string }).NODE_ENV = 'test';
        const derived1 = await deriveAdminSigningKey('derive-cache-password-a');
        const derived2 = await deriveAdminSigningKey('derive-cache-password-a');
        expect(derived1).toBe(derived2);
        expect(derived1).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(importKeySpy).toHaveBeenCalledTimes(1);

        // Secret rotation misses cache and derives a distinct key
        const derivedRotated = await deriveAdminSigningKey('derive-cache-password-b');
        expect(derivedRotated).not.toBe(derived1);
        expect(importKeySpy).toHaveBeenCalledTimes(2);

        // Changing NODE_ENV to production rejects plaintext admin password rather than returning cached test key
        (process.env as { NODE_ENV?: string }).NODE_ENV = 'production';
        await expect(deriveAdminSigningKey('derive-cache-password-a')).resolves.toBe('');
      } finally {
        importKeySpy.mockRestore();
      }
    });

    test('evicts rejected deriveAdminSigningKey promises on WebCrypto failure', async () => {
      const password = 'derive-retry-failure-password';
      const originalImportKey = globalThis.crypto.subtle.importKey.bind(globalThis.crypto.subtle);
      const importKeySpy = jest
        .spyOn(globalThis.crypto.subtle, 'importKey')
        .mockRejectedValueOnce(new Error('Derive failure'))
        .mockImplementation((...args) => originalImportKey(...args));

      try {
        (process.env as { NODE_ENV?: string }).NODE_ENV = 'test';
        await expect(deriveAdminSigningKey(password)).rejects.toThrow('Derive failure');
        const derived = await deriveAdminSigningKey(password);
        expect(derived).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(importKeySpy).toHaveBeenCalledTimes(2);

        // Cached on retry success
        await expect(deriveAdminSigningKey(password)).resolves.toBe(derived);
        expect(importKeySpy).toHaveBeenCalledTimes(2);
      } finally {
        importKeySpy.mockRestore();
      }
    });

    test('derives stateless HMAC signing key from ADMIN_SESSION_SECRET (32+ chars in prod) and rejects short secrets in prod', async () => {
      const validSessionSecret = 'a-dedicated-admin-session-secret-32-chars-min!';
      (process.env as { NODE_ENV?: string }).NODE_ENV = 'production';

      // Valid 32+ char ADMIN_SESSION_SECRET succeeds in production even without ADMIN_PASSWORD
      const derivedFromSession = await deriveAdminSigningKey(undefined, validSessionSecret);
      expect(derivedFromSession).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // Distinct from a key derived solely from a valid scrypt ADMIN_PASSWORD
      const scryptHash =
        'scrypt:dW5pdC10ZXN0LXNhbHQxNg==:PxxxlLtwOUqVGvw72ACcfwWGGFau07MUM+msUoc1D7VCuwBRorFQiYrVmcl29ZeTYQoAfO/azRoQ1cQKvm9Tmw==';
      const derivedFromPassword = await deriveAdminSigningKey(scryptHash, undefined);
      expect(derivedFromPassword).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(derivedFromSession).not.toBe(derivedFromPassword);

      // Short (<32 chars) ADMIN_SESSION_SECRET is rejected in production
      await expect(deriveAdminSigningKey(undefined, 'too-short-secret')).resolves.toBe('');
    });

    test('rejects BUILD_FALLBACK_ADMIN_PASSWORD and all ALWAYS_BLOCKED_PROD_ADMIN_HASHES in production even when E2E_TEST=true', async () => {
      (process.env as { NODE_ENV?: string }).NODE_ENV = 'production';
      delete process.env.E2E_TEST;

      await expect(deriveAdminSigningKey(BUILD_FALLBACK_ADMIN_PASSWORD)).resolves.toBe('');
      for (const blockedHash of ALWAYS_BLOCKED_PROD_ADMIN_HASHES) {
        await expect(deriveAdminSigningKey(blockedHash)).resolves.toBe('');
      }

      process.env.E2E_TEST = 'true';
      await expect(deriveAdminSigningKey(BUILD_FALLBACK_ADMIN_PASSWORD)).resolves.toBe('');
      for (const blockedHash of ALWAYS_BLOCKED_PROD_ADMIN_HASHES) {
        await expect(deriveAdminSigningKey(blockedHash)).resolves.toBe('');
      }
    });

    test('rejects all ALWAYS_BLOCKED_PROD_ADMIN_SESSION_SECRETS in production even when >= 32 chars or E2E_TEST=true', async () => {
      (process.env as { NODE_ENV?: string }).NODE_ENV = 'production';
      delete process.env.E2E_TEST;

      for (const blockedSecret of ALWAYS_BLOCKED_PROD_ADMIN_SESSION_SECRETS) {
        await expect(deriveAdminSigningKey(undefined, blockedSecret)).resolves.toBe('');
      }

      process.env.E2E_TEST = 'true';
      for (const blockedSecret of ALWAYS_BLOCKED_PROD_ADMIN_SESSION_SECRETS) {
        await expect(deriveAdminSigningKey(undefined, blockedSecret)).resolves.toBe('');
      }
    });

    test('gates E2E fallback admin hashes and session secrets on E2E_TEST=true without leaking cached keys across transitions', async () => {
      (process.env as { NODE_ENV?: string }).NODE_ENV = 'production';

      for (const e2eHash of E2E_FALLBACK_ADMIN_HASHES) {
        // Allowed when E2E_TEST=true (populates cache)
        process.env.E2E_TEST = 'true';
        const derivedInE2E = await deriveAdminSigningKey(e2eHash);
        expect(derivedInE2E).toMatch(/^[A-Za-z0-9_-]{43}$/);

        // Transitioning out of E2E_TEST must fail closed rather than returning cached key
        delete process.env.E2E_TEST;
        await expect(deriveAdminSigningKey(e2eHash)).resolves.toBe('');
      }

      for (const e2eSecret of E2E_FALLBACK_SESSION_SECRETS) {
        // Allowed when E2E_TEST=true (populates cache)
        process.env.E2E_TEST = 'true';
        const derivedInE2E = await deriveAdminSigningKey(undefined, e2eSecret);
        expect(derivedInE2E).toMatch(/^[A-Za-z0-9_-]{43}$/);

        // Transitioning out of E2E_TEST must fail closed rather than returning cached key
        delete process.env.E2E_TEST;
        await expect(deriveAdminSigningKey(undefined, e2eSecret)).resolves.toBe('');
      }
    });
  });

  describe('timingSafeEqualJS', () => {
    test('returns true for matching Uint8Array buffers', () => {
      const a = new Uint8Array([10, 20, 30, 40]);
      const b = new Uint8Array([10, 20, 30, 40]);
      expect(timingSafeEqualJS(a, b)).toBe(true);
    });

    test('returns true for empty Uint8Array buffers', () => {
      const a = new Uint8Array([]);
      const b = new Uint8Array([]);
      expect(timingSafeEqualJS(a, b)).toBe(true);
    });

    test('returns false for buffers with mismatched lengths', () => {
      const a = new Uint8Array([10, 20, 30]);
      const b = new Uint8Array([10, 20, 30, 40]);
      expect(timingSafeEqualJS(a, b)).toBe(false);
    });

    test('returns false for buffers with same length but differing content', () => {
      const a = new Uint8Array([10, 20, 30, 40]);
      const b = new Uint8Array([10, 20, 30, 41]);
      expect(timingSafeEqualJS(a, b)).toBe(false);

      const c = new Uint8Array([11, 20, 30, 40]);
      expect(timingSafeEqualJS(a, c)).toBe(false);
    });
  });
});
