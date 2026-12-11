/**
 * Derive brand monogram text based on explicit brandMonogram token or partner names initials.
 * Example: partner1Name: "Alice", partner2Name: "Bob" -> "A & B"
 */
export function deriveBrandMonogram(
  config:
    | {
      brandMonogram?: string | null;
      partner1Name?: string | null;
      partner2Name?: string | null;
      brideName?: string | null;
      groomName?: string | null;
    }
    | null
    | undefined,
): string {
  if (!config) return 'A & F';
  if (config.brandMonogram && config.brandMonogram.trim() !== '') {
    return config.brandMonogram.trim();
  }
  const p1 = (config.partner1Name || config.brideName || '').trim();
  const p2 = (config.partner2Name || config.groomName || '').trim();

  if (p1 && p2) {
    const i1 = p1.charAt(0).toUpperCase();
    const i2 = p2.charAt(0).toUpperCase();
    return `${i1} & ${i2}`;
  }
  if (p1) return p1.charAt(0).toUpperCase();
  if (p2) return p2.charAt(0).toUpperCase();

  return 'A & F';
}
