/**
 * Zod-free optional contact field validators for public client RSVP forms.
 *
 * Mirrors `optionalNullableEmailField` (`z.email().safeParse(trimmed).success`)
 * and `optionalMemberPhoneField` in `src/utils/validationPrimitives.ts`
 * without pulling `zod` into public route bundles.
 */

// Mirrors Zod v4 `z.regexes.email` used by `z.email()`.
const ZOD_EMAIL_PATTERN =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

const OPTIONAL_MEMBER_PHONE_PATTERN = /^\+?[\d\s().\/-]{7,30}$/;

export function validateOptionalContactEmail(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return ZOD_EMAIL_PATTERN.test(trimmed) ? null : 'Invalid email address.';
}

export function validateOptionalContactPhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 30) {
    return 'Phone number must be under 30 characters.';
  }
  if (!OPTIONAL_MEMBER_PHONE_PATTERN.test(trimmed)) {
    return 'Invalid phone number format.';
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) {
    return 'Invalid phone number format.';
  }
  return null;
}
