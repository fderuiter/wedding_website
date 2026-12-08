import React, { useMemo } from 'react';
import { FormGroup, Checkbox, Label } from './forms';
import { cn } from '@/utils/cn';
import { formatCategoryLabel, normalizeCategoryKey } from '@/utils/category';

/**
 * Props for the CategoryFilter component.
 */
export interface CategoryFilterProps extends Omit<React.ComponentPropsWithRef<'div'>, 'onChange'> {
  /** A list of all available category strings. */
  categories: string[];
  /** A list of the currently selected category strings. */
  selected: string[];
  /** Callback function that is invoked when the selection changes. */
  onChange: (selected: string[]) => void;
  /** Optional accessible label for the group of category filters. */
  label?: string;
}

interface NormalizedCategoryOption {
  key: string;
  label: string;
  values: string[];
}

/**
 * @function CategoryFilter
 * @description A component that renders a list of checkboxes for filtering items by category.
 * It allows users to select multiple categories to filter a list of items, deduplicating
 * case-variant category names and rendering consistent title-cased labels.
 */
export function CategoryFilter({
  categories,
  selected,
  onChange,
  className,
  label,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  role = 'group',
  ref,
  ...props
}: CategoryFilterProps) {
  const normalizedOptions = useMemo<NormalizedCategoryOption[]>(() => {
    const grouped = new Map<string, NormalizedCategoryOption>();
    for (const rawCategory of categories) {
      const key = normalizeCategoryKey(rawCategory);
      if (!key) continue;
      const existing = grouped.get(key);
      if (existing) {
        if (!existing.values.includes(rawCategory)) {
          existing.values.push(rawCategory);
        }
      } else {
        grouped.set(key, {
          key,
          label: formatCategoryLabel(rawCategory),
          values: [rawCategory],
        });
      }
    }
    return Array.from(grouped.values());
  }, [categories]);

  const selectedKeys = useMemo(
    () => new Set(selected.map((category) => normalizeCategoryKey(category)).filter(Boolean)),
    [selected]
  );

  const handleToggle = (option: NormalizedCategoryOption) => {
    if (selectedKeys.has(option.key)) {
      onChange(selected.filter((c) => normalizeCategoryKey(c) !== option.key));
    } else {
      const nextValue = option.values.length === 1 ? option.values[0] : option.label;
      onChange([...selected, nextValue]);
    }
  };

  const computedAriaLabel = ariaLabelledBy
    ? undefined
    : (ariaLabel || label || 'Filter by category');

  return (
    <div
      ref={ref}
      role={role}
      aria-label={computedAriaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cn('flex flex-wrap gap-2 mb-4', className)}
      {...props}
    >
      {normalizedOptions.map((option) => (
        <FormGroup key={option.key} className="inline-flex items-center space-y-0 mr-2">
          <div className="flex items-center space-x-2">
            <Checkbox
              checked={selectedKeys.has(option.key)}
              onChange={() => handleToggle(option)}
            />
            <Label className="font-normal cursor-pointer">{option.label}</Label>
          </div>
        </FormGroup>
      ))}
    </div>
  );
}

