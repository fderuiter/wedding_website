import React from 'react';
import { FormGroup, Label } from '@/components/ui/forms';
import { formatCurrency } from '@/utils/intl';

/**
 * @interface PriceRangeFilterProps
 * @description Defines the props for the PriceRangeFilter component.
 * @property {number} min - The minimum possible price value.
 * @property {number} max - The maximum possible price value.
 * @property {[number, number]} value - The current selected price range [min, max].
 * @property {(value: [number, number]) => void} onChange - Callback function invoked when the price range changes.
 */
interface PriceRangeFilterProps {
  min: number;
  max: number;
  value: [number, number];
  onChange: (value: [number, number]) => void;
}

/**
 * @function PriceRangeFilter
 * @description A React component that provides a dual-slider for selecting a price range.
 * @param {PriceRangeFilterProps} props - The props for the component.
 * @returns {JSX.Element} The rendered PriceRangeFilter component.
 */
export const PriceRangeFilter: React.FC<PriceRangeFilterProps> = ({ min, max, value, onChange }) => {
  const [minValue, maxValue] = value;

  const handleMinChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newMin = Math.min(Number(e.target.value), maxValue);
    onChange([newMin, maxValue]);
  };

  const handleMaxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newMax = Math.max(Number(e.target.value), minValue);
    onChange([minValue, newMax]);
  };

  const fixedPresetCandidates: Array<{
    id: string;
    label: string;
    rawMin: number;
    rawMax: number;
  }> = [
    { id: 'under-50', label: 'Under $50', rawMin: min, rawMax: 50 },
    { id: '50-150', label: '$50-$150', rawMin: 50, rawMax: 150 },
    { id: '150-plus', label: '$150+', rawMin: 150, rawMax: max },
  ];

  const seenRanges = new Set<string>([`${min}:${max}`]);
  const validFixedPresets: Array<{ id: string; label: string; range: [number, number] }> = [];
  for (const candidate of fixedPresetCandidates) {
    const start = Math.max(min, candidate.rawMin);
    const end = Math.min(max, candidate.rawMax);
    if (start >= end) {
      continue;
    }
    const rangeKey = `${start}:${end}`;
    if (seenRanges.has(rangeKey)) {
      continue;
    }
    seenRanges.add(rangeKey);
    validFixedPresets.push({
      id: candidate.id,
      label: candidate.label,
      range: [start, end],
    });
  }

  const presets: Array<{ id: string; label: string; range: [number, number] }> =
    validFixedPresets.length > 0
      ? [{ id: 'any', label: 'Any', range: [min, max] }, ...validFixedPresets]
      : [];

  const activePresetId =
    presets.find(
      (preset) => preset.range[0] === minValue && preset.range[1] === maxValue
    )?.id ?? null;

  const presetGridClass =
    presets.length === 2
      ? 'grid grid-cols-2 gap-2'
      : presets.length === 3
        ? 'grid grid-cols-3 gap-2'
        : 'grid grid-cols-2 sm:grid-cols-4 gap-2';

  const formattedMin = formatCurrency(minValue);
  const formattedMax = formatCurrency(maxValue);
  const priceDisplay =
    minValue === maxValue
      ? formattedMin
      : `${formattedMin} – ${formattedMax}`;

  return (
    <FormGroup group className="flex flex-col gap-2.5 mb-0 space-y-0">
      <Label className="text-sm font-medium text-foreground">
        Price range: {priceDisplay}
      </Label>
      {presets.length > 0 && (
        <div
          role="group"
          aria-label="Price presets"
          className={presetGridClass}
        >
          {presets.map((preset) => {
            const isActive = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => onChange(preset.range)}
                className={`min-h-9 px-2 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  isActive
                    ? 'bg-primary text-[var(--color-text-on-primary,#ffffff)] border-primary shadow-xs'
                    : 'bg-white dark:bg-gray-900 text-foreground border-stone-300 dark:border-gray-600 hover:bg-stone-100 dark:hover:bg-gray-800'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-0.5">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-text">
            Min {formattedMin}
          </span>
          <input
            type="range"
            min={min}
            max={max}
            value={minValue}
            onChange={handleMinChange}
            className="w-full accent-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none focus-visible:ring-offset-2"
            aria-label="Minimum price"
            aria-valuetext={formattedMin}
          />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-text">
            Max {formattedMax}
          </span>
          <input
            type="range"
            min={min}
            max={max}
            value={maxValue}
            onChange={handleMaxChange}
            className="w-full accent-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none focus-visible:ring-offset-2"
            aria-label="Maximum price"
            aria-valuetext={formattedMax}
          />
        </div>
      </div>
    </FormGroup>
  );
};
