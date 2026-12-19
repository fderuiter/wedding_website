/**
 * Zod-free CSS custom property token validation helpers for client settings
 * and server schema validation.
 *
 * Re-exported from `src/features/content/schemas.ts` and `src/features/content/index.ts`
 * for backwards compatibility.
 */

export const cssTokenKeyRegex = /^--[a-zA-Z0-9_-]+$/;

const DISALLOWED_CSS_FUNCTION_OR_AT_RULE_REGEX =
  /(?:^|[^a-zA-Z0-9_-])(?:url|expression)\s*\(|@import/i;

export function isValidCssTokenValue(val: string): boolean {
  if (typeof val !== 'string') return false;
  // Disallow CSS code injection characters, escape backslashes, external resource loads, and legacy script expressions
  if (/[;{}<>\\\r\n]|\/\*|\*\//.test(val)) return false;
  if (DISALLOWED_CSS_FUNCTION_OR_AT_RULE_REGEX.test(val)) return false;
  return true;
}
