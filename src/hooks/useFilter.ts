import { useState, useMemo } from 'react';

/**
 * A generic hook for extracting categories and filtering items based on multiple selected categories.
 * 
 * @param items The array of items to filter.
 * @param categoryExtractor A function to extract the category from an item.
 * @returns An object containing the available categories, selected categories state, and the filtered items.
 */
export function useFilter<T>(items: T[], categoryExtractor: (item: T) => string) {
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const safeItems = useMemo(() => (Array.isArray(items) ? items : []), [items]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    safeItems.forEach(item => {
      const category = categoryExtractor(item);
      if (category) {
        set.add(category);
      }
    });
    return Array.from(set).sort();
  }, [safeItems, categoryExtractor]);

  const filteredItems = useMemo(() => {
    if (selectedCategories.length === 0) {
      return safeItems;
    }
    const selectedSet = new Set(selectedCategories);
    return safeItems.filter(item => {
      const category = categoryExtractor(item);
      return category ? selectedSet.has(category) : false;
    });
  }, [safeItems, selectedCategories, categoryExtractor]);

  return {
    categories,
    selectedCategories,
    setSelectedCategories,
    filteredItems,
  };
}
