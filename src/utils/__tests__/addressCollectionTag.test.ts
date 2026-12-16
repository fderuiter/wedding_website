import {
  ADDRESS_COLLECTION_TAG,
  hasAddressCollectionTag,
  isAddressCollectionTag,
  stripAddressCollectionTag,
} from '@/utils/addressCollectionTag';

describe('addressCollectionTag utilities', () => {
  describe('ADDRESS_COLLECTION_TAG', () => {
    it('exports the canonical lowercase tag constant', () => {
      expect(ADDRESS_COLLECTION_TAG).toBe('address-collection');
    });
  });

  describe('isAddressCollectionTag', () => {
    it('matches canonical, mixed-case, and whitespace-padded strings', () => {
      expect(isAddressCollectionTag('address-collection')).toBe(true);
      expect(isAddressCollectionTag(' Address-Collection ')).toBe(true);
      expect(isAddressCollectionTag('\tADDRESS-COLLECTION\n')).toBe(true);
    });

    it('rejects non-matching strings and non-string values', () => {
      expect(isAddressCollectionTag('vip')).toBe(false);
      expect(isAddressCollectionTag('address-collection-extra')).toBe(false);
      expect(isAddressCollectionTag('')).toBe(false);
      expect(isAddressCollectionTag(null)).toBe(false);
      expect(isAddressCollectionTag(undefined)).toBe(false);
      expect(isAddressCollectionTag(123)).toBe(false);
      expect(isAddressCollectionTag(true)).toBe(false);
      expect(isAddressCollectionTag({})).toBe(false);
      expect(isAddressCollectionTag(['address-collection'])).toBe(false);
    });
  });

  describe('hasAddressCollectionTag', () => {
    it('returns true when array contains canonical, mixed-case, or whitespace-padded tag', () => {
      expect(hasAddressCollectionTag(['address-collection'])).toBe(true);
      expect(hasAddressCollectionTag(['VIP', ' Address-Collection '])).toBe(true);
      expect(hasAddressCollectionTag(['ADDRESS-COLLECTION'])).toBe(true);
    });

    it('returns false for empty arrays and arrays without the tag', () => {
      expect(hasAddressCollectionTag([])).toBe(false);
      expect(hasAddressCollectionTag(['VIP', 'Family'])).toBe(false);
    });

    it('returns false for null, undefined, plain strings, and other non-arrays', () => {
      expect(hasAddressCollectionTag(null)).toBe(false);
      expect(hasAddressCollectionTag(undefined)).toBe(false);
      expect(hasAddressCollectionTag()).toBe(false);
      expect(hasAddressCollectionTag('address-collection')).toBe(false);
      expect(hasAddressCollectionTag(' Address-Collection ')).toBe(false);
      expect(hasAddressCollectionTag(42)).toBe(false);
      expect(hasAddressCollectionTag({ tag: 'address-collection' })).toBe(false);
    });

    it('handles arrays containing non-string items safely', () => {
      expect(hasAddressCollectionTag([null, undefined, 42, {}, 'VIP'])).toBe(false);
      expect(hasAddressCollectionTag([null, 42, ' Address-Collection ', {}])).toBe(true);
    });
  });

  describe('stripAddressCollectionTag', () => {
    it('removes canonical, mixed-case, and whitespace-padded tags while preserving other string tags', () => {
      expect(stripAddressCollectionTag(['address-collection'])).toEqual([]);
      expect(stripAddressCollectionTag(['VIP', ' Address-Collection ', 'Family'])).toEqual([
        'VIP',
        'Family',
      ]);
      expect(stripAddressCollectionTag(['ADDRESS-COLLECTION', 'Submitted Address'])).toEqual([
        'Submitted Address',
      ]);
    });

    it('returns an empty array for empty arrays, null, undefined, plain strings, and non-arrays', () => {
      expect(stripAddressCollectionTag([])).toEqual([]);
      expect(stripAddressCollectionTag(null)).toEqual([]);
      expect(stripAddressCollectionTag(undefined)).toEqual([]);
      expect(stripAddressCollectionTag()).toEqual([]);
      expect(stripAddressCollectionTag('address-collection')).toEqual([]);
      expect(stripAddressCollectionTag('VIP')).toEqual([]);
      expect(stripAddressCollectionTag(123)).toEqual([]);
      expect(stripAddressCollectionTag({ tags: ['VIP'] })).toEqual([]);
    });

    it('drops non-string items while keeping non-quarantine string tags', () => {
      expect(
        stripAddressCollectionTag([null, undefined, 42, true, {}, 'VIP', ' Address-Collection ']),
      ).toEqual(['VIP']);
    });
  });
});
