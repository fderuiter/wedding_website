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

  const formattedMin = formatCurrency(minValue);
  const formattedMax = formatCurrency(maxValue);
  const priceDisplay =
    minValue === maxValue
      ? formattedMin
      : `${formattedMin} – ${formattedMax}`;

  return (
    <FormGroup group className="flex flex-col gap-1.5 mb-4 space-y-0">
      <Label className="text-sm font-medium text-foreground">
        Price range: {priceDisplay}
      </Label>
      <div className="flex items-center gap-2">
        <input
          type="range"
          min={min}
          max={max}
          value={minValue}
          onChange={handleMinChange}
          className="accent-primary-border focus-visible:ring-2 focus-visible:ring-primary-border focus-visible:outline-none focus-visible:ring-offset-2"
          aria-label="Minimum price"
          aria-valuetext={formattedMin}
        />
        <input
          type="range"
          min={min}
          max={max}
          value={maxValue}
          onChange={handleMaxChange}
          className="accent-primary-border focus-visible:ring-2 focus-visible:ring-primary-border focus-visible:outline-none focus-visible:ring-offset-2"
          aria-label="Maximum price"
          aria-valuetext={formattedMax}
        />
      </div>
    </FormGroup>
  );
};
