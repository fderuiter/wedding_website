const PLACEHOLDER_CONTACT_EMAIL = 'hosts@wedding.example';
const SAFE_EMAIL_PATTERN = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

/**
 * Validates a configured host contact email and returns a scoped `mailto:` URL
 * for the guest login help drawer, rejecting placeholder or malformed values.
 */
export function getSafeGuestLoginMailtoUrl(email: string | null | undefined): string | null {
  if (!email || typeof email !== 'string' || CONTROL_CHAR_PATTERN.test(email)) {
    return null;
  }

  const trimmed = email.trim();
  if (!trimmed || trimmed.toLowerCase() === PLACEHOLDER_CONTACT_EMAIL) {
    return null;
  }

  if (!SAFE_EMAIL_PATTERN.test(trimmed)) {
    return null;
  }

  return `mailto:${trimmed}?subject=Guest%20Portal%20Sign-In%20Help`;
}
