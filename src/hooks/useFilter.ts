import { useState, useMemo } from 'react';
import { formatCategoryLabel, normalizeCategoryKey } from '@/utils/category';

/**
 * A generic hook for extracting categories and filtering items based on multiple selected categories.
 * Normalizes category keys case-insensitively and returns deduplicated, title-cased display labels.
 *
 * @param items The array of items to filter.
 * @param categoryExtractor A function to extract the category from an item.
 * @returns An object containing the available categories, selected categories state, and the filtered items.
 */
export function useFilter<T>(items: T[], categoryExtractor: (item: T) => string) {
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const safeItems = useMemo(() => (Array.isArray(items) ? items : []), [items]);

  const categories = useMemo(() => {
    const labelByKey = new Map<string, string>();
    safeItems.forEach((item) => {
      const rawCategory = categoryExtractor(item);
      const key = normalizeCategoryKey(rawCategory);
      if (key && !labelByKey.has(key)) {
        labelByKey.set(key, formatCategoryLabel(rawCategory));
      }
    });
    return Array.from(labelByKey.values()).sort((a, b) => a.localeCompare(b));
  }, [safeItems, categoryExtractor]);

  const filteredItems = useMemo(() => {
    if (selectedCategories.length === 0) {
      return safeItems;
    }
    const selectedKeys = new Set(
      selectedCategories.map((category) => normalizeCategoryKey(category)).filter(Boolean)
    );
    return safeItems.filter((item) => {
      const key = normalizeCategoryKey(categoryExtractor(item));
      return key ? selectedKeys.has(key) : false;
    });
  }, [safeItems, selectedCategories, categoryExtractor]);

  return {
    categories,
    selectedCategories,
    setSelectedCategories,
    filteredItems,
  };
}
