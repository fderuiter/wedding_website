'use client';

import { FormGroup, Label, Select } from '@/components/ui/forms';
import { formatCurrency } from '@/utils/intl';

interface ClaimUnitConfirmationSelectProps {
  id: string;
  reservedUnitCount: number;
  unitPrice: number;
  value: number;
  onChange: (nextUnits: number) => void;
  busy?: boolean;
  selectTestId?: string;
  helperTestId?: string;
  className?: string;
}

export function ClaimUnitConfirmationSelect({
  id,
  reservedUnitCount,
  unitPrice,
  value,
  onChange,
  busy = false,
  selectTestId = 'claim-units-to-confirm-select',
  helperTestId = 'claim-units-helper-text',
  className = 'mb-0',
}: ClaimUnitConfirmationSelectProps) {
  if (!Number.isInteger(reservedUnitCount) || reservedUnitCount <= 1) {
    return null;
  }

  const clampedValue = Math.min(
    reservedUnitCount,
    Math.max(1, Number.isInteger(value) ? value : reservedUnitCount)
  );
  const releasedUnits = reservedUnitCount - clampedValue;
  const releasedAmount = Math.round(releasedUnits * unitPrice * 100) / 100;
  const helperId = `${id}-helper`;

  return (
    <FormGroup busy={busy} className={className}>
      <Label htmlFor={id}>Units to Confirm</Label>
      <Select
        id={id}
        data-testid={selectTestId}
        aria-describedby={helperId}
        busy={busy}
        value={String(clampedValue)}
        onChange={(e) => {
          const nextUnits = Number(e.target.value);
          if (
            Number.isInteger(nextUnits) &&
            nextUnits >= 1 &&
            nextUnits <= reservedUnitCount
          ) {
            onChange(nextUnits);
          }
        }}
      >
        {Array.from(
          { length: reservedUnitCount },
          (_, idx) => reservedUnitCount - idx
        ).map((optionUnits) => {
          const optionTotal = Math.round(unitPrice * optionUnits * 100) / 100;
          return (
            <option key={optionUnits} value={optionUnits}>
              {optionUnits} of {reservedUnitCount} reserved units (
              {formatCurrency(optionTotal)})
            </option>
          );
        })}
      </Select>
      <p
        id={helperId}
        data-testid={helperTestId}
        className="text-xs text-gray-700 dark:text-gray-300 mt-1.5"
      >
        {releasedUnits === 0
          ? `All ${reservedUnitCount} reserved units will be confirmed.`
          : `Release remaining ${releasedUnits} ${
            releasedUnits === 1 ? 'unit' : 'units'
          } (${formatCurrency(releasedAmount)}) back to the registry.`}
      </p>
    </FormGroup>
  );
}
