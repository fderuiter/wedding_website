const SAFE_URL_SENTINEL_ORIGIN = 'https://local.invalid';
const ASCII_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

/**
 * Sanitizes a URL string for safe usage in HTML anchor href attributes.
 * Allows valid http://, https://, mailto:, and tel: URLs and verified same-origin relative paths.
 * Rejects ASCII control characters, dangerous URI schemes (javascript:, data:, vbscript:, etc.),
 * backslashes in relative paths, and protocol-relative URLs (//) to prevent XSS and open redirects.
 */
export function sanitizeUrl(url?: string | null): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  if (ASCII_CONTROL_CHAR_RE.test(url)) return undefined;

  const trimmed = url.trim();
  if (!trimmed) return undefined;

  // Block protocol-relative URLs
  if (trimmed.startsWith('//')) {
    return undefined;
  }

  const lower = trimmed.toLowerCase();
  // Block dangerous schemes explicitly
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:')
  ) {
    return undefined;
  }

  // Allow safe relative paths starting with /, #, or ? verified against a sentinel origin
  if (trimmed.startsWith('/') || trimmed.startsWith('#') || trimmed.startsWith('?')) {
    if (trimmed.includes('\\')) {
      return undefined;
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed, SAFE_URL_SENTINEL_ORIGIN);
    } catch {
      return undefined;
    }

    if (parsed.origin !== SAFE_URL_SENTINEL_ORIGIN || parsed.pathname.startsWith('//')) {
      return undefined;
    }

    return trimmed;
  }

  // Validate http:// and https:// URLs with the standard WHATWG URL parser
  if (lower.startsWith('http://') || lower.startsWith('https://')) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return undefined;
    }

    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      !parsed.hostname
    ) {
      return undefined;
    }

    return trimmed;
  }

  // Preserve valid mailto: and tel: links after the control-character check
  if (lower.startsWith('mailto:') || lower.startsWith('tel:')) {
    return trimmed;
  }

  return undefined;
}
