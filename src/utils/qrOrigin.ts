import { withBasePath } from '@/lib/basePath';

export interface DualOriginQrInput {
  uploadUrl?: string | null;
  configuredUploadUrl?: string | null;
  activeUploadUrl?: string | null;
  browserOrigin?: string;
}

export interface ResolvedDualOriginQrUrls {
  resolvedConfiguredUrl: string;
  resolvedActiveUrl: string;
  configuredOrigin: string;
  activeOrigin: string;
  hasOriginMismatch: boolean;
  hasSignedToken: boolean;
}

export function hasSignedQrToken(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || !rawUrl.trim()) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl, 'http://placeholder.invalid');
    const token = parsed.searchParams.get('qr');
    return typeof token === 'string' && token.trim().length > 0;
  } catch {
    return false;
  }
}

export function extractUrlOrigin(rawUrl: string | null | undefined): string {
  if (!rawUrl || rawUrl.startsWith('/')) {
    return '';
  }
  try {
    return new URL(rawUrl).origin;
  } catch {
    return '';
  }
}

export function swapUrlOrigin(rawUrl: string, nextOrigin: string): string {
  const cleanOrigin = nextOrigin.trim().replace(/\/+$/, '');
  if (!cleanOrigin) {
    return rawUrl;
  }
  if (!rawUrl) {
    return '';
  }
  if (rawUrl.startsWith('/')) {
    return `${cleanOrigin}${withBasePath(rawUrl)}`;
  }
  try {
    const parsed = new URL(rawUrl);
    return `${cleanOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return rawUrl;
  }
}

/**
 * Returns a structural fingerprint (origin + pathname + whether a `qr` token param is present)
 * so polling can detect host/baseUrl/stale-fallback changes without churning on fresh `iat` tokens
 * of the same rotation version.
 */
export function extractQrUrlOriginKey(rawUrl: string | null | undefined): string {
  if (!rawUrl) {
    return '';
  }
  try {
    const parsed = new URL(rawUrl, 'http://placeholder.invalid');
    const origin = rawUrl.startsWith('/') ? '' : parsed.origin;
    const hasQr = parsed.searchParams.has('qr') ? '1' : '0';
    return `${origin}${parsed.pathname}|qr=${hasQr}`;
  } catch {
    return rawUrl;
  }
}

/**
 * Resolves configured and active QR upload URLs against the current browser origin,
 * aligning `resolvedActiveUrl` with `browserOrigin` whenever a protocol/host mismatch exists.
 * Never fabricates an unsigned fallback URL when signing data is absent.
 */
export function resolveDualOriginQrUrls({
  uploadUrl,
  configuredUploadUrl,
  activeUploadUrl,
  browserOrigin = '',
}: DualOriginQrInput): ResolvedDualOriginQrUrls {
  const rawConfigured = (configuredUploadUrl || uploadUrl || '').trim();
  const rawActive = (activeUploadUrl || '').trim();

  let normalizedConfigured = '';
  if (rawConfigured) {
    if (rawConfigured.startsWith('/')) {
      const prefixed = withBasePath(rawConfigured);
      normalizedConfigured = browserOrigin ? `${browserOrigin}${prefixed}` : prefixed;
    } else {
      normalizedConfigured = rawConfigured;
    }
  }

  let normalizedActive = '';
  if (rawActive) {
    if (rawActive.startsWith('/')) {
      const prefixed = withBasePath(rawActive);
      normalizedActive = browserOrigin ? `${browserOrigin}${prefixed}` : prefixed;
    } else {
      normalizedActive = rawActive;
    }
  } else if (normalizedConfigured) {
    normalizedActive = browserOrigin
      ? swapUrlOrigin(normalizedConfigured, browserOrigin)
      : normalizedConfigured;
  }

  const cfgOrigin = extractUrlOrigin(normalizedConfigured);
  const actOrigin = normalizedActive
    ? browserOrigin || extractUrlOrigin(normalizedActive)
    : '';
  const alignedActiveUrl =
    normalizedActive && browserOrigin && extractUrlOrigin(normalizedActive) !== browserOrigin
      ? swapUrlOrigin(normalizedActive, browserOrigin)
      : normalizedActive;

  const hasSignedToken =
    hasSignedQrToken(normalizedConfigured) || hasSignedQrToken(alignedActiveUrl);

  return {
    resolvedConfiguredUrl: normalizedConfigured,
    resolvedActiveUrl: alignedActiveUrl,
    configuredOrigin: cfgOrigin,
    activeOrigin: actOrigin,
    hasOriginMismatch: Boolean(cfgOrigin && actOrigin && cfgOrigin !== actOrigin),
    hasSignedToken,
  };
}
