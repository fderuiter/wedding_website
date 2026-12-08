/**
 * Normalizes a category string into a canonical lowercase key for
 * case-insensitive deduplication and matching.
 */
export function normalizeCategoryKey(category?: string | null): string {
  if (typeof category !== 'string') {
    return '';
  }
  return category.trim().replace(/\s+/g, ' ').toLowerCase();
}

const UPPERCASE_WORD_MAX_LENGTH = 4;

function formatWordSegment(segment: string): string {
  if (!segment) return segment;
  const hasLower = /[a-z]/.test(segment);
  const hasUpper = /[A-Z]/.test(segment);

  // Preserve short all-uppercase acronyms (e.g. RSVP, FAQ, VIP, BBQ)
  if (hasUpper && !hasLower && segment.length <= UPPERCASE_WORD_MAX_LENGTH) {
    return segment;
  }

  // Preserve intentional mixed-case words (e.g. Kitchen, iPhone, McDonalds)
  if (hasUpper && hasLower) {
    return segment;
  }

  // Title-case all-lowercase or long all-uppercase words
  return segment.charAt(0).toUpperCase() + segment.slice(1).toLowerCase();
}

/**
 * Formats a raw category string into a consistent, user-facing title-cased label.
 * Preserves short uppercase acronyms (e.g. RSVP, FAQ) and intentional mixed-case words.
 */
export function formatCategoryLabel(category?: string | null): string {
  if (typeof category !== 'string') {
    return '';
  }
  const collapsed = category.trim().replace(/\s+/g, ' ');
  if (!collapsed) {
    return '';
  }

  return collapsed
    .split(' ')
    .map((word) =>
      word
        .split(/([-/'&])/)
        .map((part) => (/^[-/'&]$/.test(part) ? part : formatWordSegment(part)))
        .join('')
    )
    .join(' ');
}
