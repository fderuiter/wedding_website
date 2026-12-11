/**
 * Sanitizes a URL string for safe usage in HTML anchor href attributes.
 * Allows valid http://, https://, mailto:, and tel: URLs, safe relative paths, and non-URI strings.
 * Rejects dangerous URI schemes (javascript:, data:, vbscript:, etc.) and protocol-relative URLs (//)
 * to prevent XSS and unvalidated redirects.
 */
export function sanitizeUrl(url?: string | null): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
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

  // Allow safe relative paths starting with /, #, or ?
  if (trimmed.startsWith('/') || trimmed.startsWith('#') || trimmed.startsWith('?')) {
    return trimmed;
  }

  // Explicit check for allowed protocols
  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('tel:')
  ) {
    return trimmed;
  }

  return undefined;
}
