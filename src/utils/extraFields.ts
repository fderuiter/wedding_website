/**
 * Browser-safe parsers for `InvitationCode.extraFields` JSON values.
 *
 * Pure JavaScript with zero Node.js, Prisma, or Zod dependencies so it can be
 * shared safely across server routes, services, `src/lib/staticDemo`, and
 * client bundles.
 */

/**
 * Parses a raw `extraFields` value (object or JSON string) into a plain record,
 * returning `null` for falsy values, arrays, non-objects, or invalid/non-object JSON strings.
 */
export function parseExtraFieldsOrNull(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;

  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }

  return null;
}

/**
 * Parses a raw `extraFields` value into a plain record, defaulting to `{}` when
 * the input is missing, invalid, or not a plain object.
 *
 * Pass `{ clone: true }` at call sites that mutate the returned record so
 * cached or hydrated `InvitationCode.extraFields` objects are never mutated in place.
 */
export function parseExtraFields(
  raw: unknown,
  options?: { clone?: boolean }
): Record<string, unknown> {
  const parsed = parseExtraFieldsOrNull(raw);
  if (!parsed) return {};
  return options?.clone ? { ...parsed } : parsed;
}
