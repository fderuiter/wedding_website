/**
 * Canonical tag marking unpromoted public address-collection submissions.
 * Zero-import leaf module safe for client, server, and static demo bundles.
 */
export const ADDRESS_COLLECTION_TAG = 'address-collection';

/**
 * Checks whether a single tag value matches the canonical `address-collection` tag
 * (trimmed, case-insensitive).
 */
export function isAddressCollectionTag(tag: unknown): boolean {
  return typeof tag === 'string' && tag.trim().toLowerCase() === ADDRESS_COLLECTION_TAG;
}

/**
 * Checks whether a `partyTags` list includes the unpromoted `address-collection` tag
 * (trimmed, case-insensitive). Returns `false` for non-array inputs.
 */
export function hasAddressCollectionTag(partyTags?: unknown): boolean {
  if (!Array.isArray(partyTags)) return false;
  return partyTags.some(isAddressCollectionTag);
}

/**
 * Returns string items from `partyTags` with any `address-collection` tag removed
 * (trimmed, case-insensitive). Returns `[]` for non-array inputs and drops non-string entries.
 */
export function stripAddressCollectionTag(partyTags?: unknown): string[] {
  if (!Array.isArray(partyTags)) return [];
  return partyTags.filter(
    (tag): tag is string => typeof tag === 'string' && !isAddressCollectionTag(tag),
  );
}
