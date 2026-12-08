import { formatCategoryLabel, normalizeCategoryKey } from '../category';

describe('category utilities', () => {
  describe('normalizeCategoryKey', () => {
    it('trims, collapses whitespace, and lowercases category strings', () => {
      expect(normalizeCategoryKey('Hotel')).toBe('hotel');
      expect(normalizeCategoryKey('  food   &  drink  ')).toBe('food & drink');
      expect(normalizeCategoryKey('DINING')).toBe('dining');
    });

    it('returns empty string for nullish or blank inputs', () => {
      expect(normalizeCategoryKey('')).toBe('');
      expect(normalizeCategoryKey('   ')).toBe('');
      expect(normalizeCategoryKey(null)).toBe('');
      expect(normalizeCategoryKey(undefined)).toBe('');
    });
  });

  describe('formatCategoryLabel', () => {
    it('formats lowercase and uppercase category strings into title case', () => {
      expect(formatCategoryLabel('hotel')).toBe('Hotel');
      expect(formatCategoryLabel('HOTEL')).toBe('Hotel');
      expect(formatCategoryLabel('dining')).toBe('Dining');
      expect(formatCategoryLabel('activities')).toBe('Activities');
      expect(formatCategoryLabel('food & drink')).toBe('Food & Drink');
      expect(formatCategoryLabel('fine-dining')).toBe('Fine-Dining');
      expect(formatCategoryLabel('  coffee   shop  ')).toBe('Coffee Shop');
    });

    it('preserves short uppercase acronyms and intentional mixed-case words', () => {
      expect(formatCategoryLabel('RSVP')).toBe('RSVP');
      expect(formatCategoryLabel('FAQ')).toBe('FAQ');
      expect(formatCategoryLabel('VIP')).toBe('VIP');
      expect(formatCategoryLabel('BBQ')).toBe('BBQ');
      expect(formatCategoryLabel('Home & Kitchen')).toBe('Home & Kitchen');
      expect(formatCategoryLabel('iPhone')).toBe('iPhone');
    });

    it('returns empty string for nullish or blank inputs', () => {
      expect(formatCategoryLabel('')).toBe('');
      expect(formatCategoryLabel('   ')).toBe('');
      expect(formatCategoryLabel(null)).toBe('');
      expect(formatCategoryLabel(undefined)).toBe('');
    });
  });
});
