'use client';

import React, { useState } from 'react';
import type { AttractionDTO } from '@/features/attractions';
import { Button } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { FormGroup, Label, Input, Textarea, Select, Checkbox } from '@/components/ui/forms';
import {
  AddressLookupInput,
  type CoordinateBadgeState,
} from '@/components/admin/AddressLookupInput';
import { cn } from '@/utils/cn';
import { isHotelCategory, hasHotelBlockDetails } from '@/utils/attractions';
import { formatCategoryLabel, normalizeCategoryKey } from '@/utils/category';
import { hasValidCoordinates, isNonPlaceholderVenueText } from '@/utils/maps';
import { parseHotelCutoffDate } from '@/utils/hotelCutoff';
import { withBasePath } from '@/lib/basePath';

const BUILT_IN_CATEGORY_OPTIONS = [
  { value: 'food', label: 'Food' },
  { value: 'coffee', label: 'Coffee' },
  { value: 'park', label: 'Park' },
  { value: 'museum', label: 'Museum' },
  { value: 'hotel', label: 'Hotel' },
  { value: 'venue', label: 'Venue' },
] as const;

interface AttractionEditorFormProps {
  values: Partial<AttractionDTO>;
  onChange: (_updatedFields: Partial<AttractionDTO>) => void;
  onSubmit: (_e: React.SubmitEvent<HTMLFormElement>) => void;
  onCancel: () => void;
  bindFieldIds?: boolean;
  requireName?: boolean;
  submitLabel?: string;
  saving?: boolean;
  cancelVariant?: 'ghost' | 'secondary';
  actionsAlign?: 'start' | 'end';
  heading?: string;
  className?: string;
  ref?: React.Ref<HTMLFormElement>;
}

function parseCoordinateInput(rawValue: string): number {
  const parsed = parseFloat(rawValue);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function AttractionEditorForm({
  values,
  onChange,
  onSubmit,
  onCancel,
  bindFieldIds = false,
  requireName = false,
  submitLabel = 'Save',
  saving = false,
  cancelVariant = 'secondary',
  actionsAlign = 'start',
  heading,
  className,
  ref,
}: AttractionEditorFormProps) {
  const labelIdProps = (fieldId: string) => (bindFieldIds ? { htmlFor: fieldId } : {});
  const inputIdProps = (fieldId: string) => (bindFieldIds ? { id: fieldId } : {});

  const isDecorative = Boolean(values.imageDecorative ?? values.image?.isDecorative ?? false);
  const resolvedImageUrl = values.imageUrl ?? values.image?.url ?? '';
  const resolvedImageAlt = values.imageAlt ?? values.image?.altText ?? '';
  const resolvedLatitude =
    values.latitude !== undefined && !Number.isNaN(values.latitude) ? values.latitude : 0;
  const resolvedLongitude =
    values.longitude !== undefined && !Number.isNaN(values.longitude) ? values.longitude : 0;
  const hasStoredCoords = hasValidCoordinates(resolvedLatitude, resolvedLongitude);

  const [pendingState, setPendingState] = useState<{
    entityKey: string;
    isPending: boolean;
  }>({
    entityKey: values.id ?? '__new__',
    isPending: false,
  });
  const currentEntityKey = values.id ?? '__new__';
  const isAddressPending =
    pendingState.entityKey === currentEntityKey && pendingState.isPending;

  const setAddressPending = (nextPending: boolean) => {
    setPendingState({ entityKey: currentEntityKey, isPending: nextPending });
  };

  const trimmedDirections = (values.directions ?? '').trim();
  const isDirectionsAddressText =
    isNonPlaceholderVenueText(trimmedDirections) &&
    !trimmedDirections.startsWith('http://') &&
    !trimmedDirections.startsWith('https://') &&
    !trimmedDirections.startsWith('//') &&
    !trimmedDirections.startsWith('/');
  const reverifyQuery = [
    isNonPlaceholderVenueText(values.name) ? values.name!.trim() : '',
    isDirectionsAddressText ? trimmedDirections : '',
  ]
    .filter(Boolean)
    .join(', ');

  const coordinateStatus: CoordinateBadgeState | undefined = isAddressPending
    ? 'pending'
    : hasStoredCoords
      ? 'verified'
      : reverifyQuery
        ? 'unverified'
        : undefined;

  const handleAddressTextChange = (field: 'name' | 'directions', nextValue: string) => {
    setAddressPending(true);
    if (hasStoredCoords) {
      onChange({ [field]: nextValue, latitude: 0, longitude: 0 });
    } else {
      onChange({ [field]: nextValue });
    }
  };

  const handleFormSubmit = (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAddressPending(false);
    onSubmit(e);
  };

  const HotelSubheadingTag = heading ? 'h4' : 'h3';
  const rawCategory = typeof values.category === 'string' ? values.category.trim() : '';
  const normalizedCategory = normalizeCategoryKey(rawCategory);
  const matchedBuiltInCategory = BUILT_IN_CATEGORY_OPTIONS.find(
    (option) => option.value === normalizedCategory
  );
  const selectedCategoryValue = matchedBuiltInCategory
    ? matchedBuiltInCategory.value
    : rawCategory || 'food';
  const customCategoryOption =
    rawCategory && !matchedBuiltInCategory
      ? { value: rawCategory, label: formatCategoryLabel(rawCategory) }
      : null;
  const showHotelBlockDetails = isHotelCategory(values.category) || hasHotelBlockDetails(values);
  const rawCutoffDate = typeof values.cutoffDate === 'string' ? values.cutoffDate.trim() : '';
  const normalizedCutoffDate = parseHotelCutoffDate(rawCutoffDate);
  const hasUnparseableLegacyCutoff = Boolean(rawCutoffDate && !normalizedCutoffDate);

  return (
    <form ref={ref} onSubmit={handleFormSubmit} className={className}>
      {heading && (
        <h3 className="font-semibold text-lg">
          {heading}
        </h3>
      )}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="md:col-span-2">
          <AddressLookupInput
            id={bindFieldIds ? 'attractionAddressLookup' : undefined}
            label="Search Address"
            placeholder="Search hotel, restaurant, or street address..."
            helperText="Select a place to populate verified map coordinates automatically."
            verifiedCoordinates={{
              latitude: resolvedLatitude,
              longitude: resolvedLongitude,
            }}
            coordinateStatus={coordinateStatus}
            reverifyQuery={reverifyQuery}
            onSelect={(match) => {
              const nextPatch: Partial<AttractionDTO> = {
                latitude: match.latitude,
                longitude: match.longitude,
              };
              if (match.name) {
                nextPatch.name = match.name;
              }
              const formattedAddr =
                [
                  match.streetAddress,
                  match.city,
                  [match.state, match.zip].filter(Boolean).join(' '),
                ]
                  .filter(Boolean)
                  .join(', ') || match.displayName;
              if (formattedAddr) {
                nextPatch.directions = formattedAddr;
              }
              setAddressPending(false);
              onChange(nextPatch);
            }}
          />
        </div>
        <FormGroup>
          <Label {...labelIdProps('attractionName')}>Name</Label>
          <Input
            {...inputIdProps('attractionName')}
            type="text"
            value={values.name ?? ''}
            onChange={(e) => handleAddressTextChange('name', e.target.value)}
            required={requireName}
          />
        </FormGroup>
        <FormGroup>
          <Label {...labelIdProps('attractionCategory')}>Category</Label>
          <Select
            {...inputIdProps('attractionCategory')}
            value={selectedCategoryValue}
            onChange={(e) => onChange({ category: e.target.value })}
          >
            {BUILT_IN_CATEGORY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            {customCategoryOption && (
              <option value={customCategoryOption.value}>{customCategoryOption.label}</option>
            )}
          </Select>
        </FormGroup>
        <FormGroup className="md:col-span-2">
          <Label {...labelIdProps('attractionDescription')}>Description</Label>
          <Textarea
            {...inputIdProps('attractionDescription')}
            value={values.description ?? ''}
            onChange={(e) => onChange({ description: e.target.value })}
          />
        </FormGroup>
        <FormGroup>
          <Label {...labelIdProps('attractionImageUrl')}>Image URL</Label>
          <Input
            {...inputIdProps('attractionImageUrl')}
            type="text"
            value={resolvedImageUrl}
            onChange={(e) => onChange({ imageUrl: e.target.value })}
          />
        </FormGroup>
        <FormGroup>
          <Label {...labelIdProps('attractionImageAlt')}>Image Alt Text</Label>
          <Input
            {...inputIdProps('attractionImageAlt')}
            type="text"
            value={resolvedImageAlt}
            onChange={(e) => onChange({ imageAlt: e.target.value })}
            disabled={isDecorative}
          />
        </FormGroup>
        <FormGroup className="md:col-span-2">
          <div className="flex items-center">
            <Checkbox
              {...inputIdProps('attractionImageDecorative')}
              checked={isDecorative}
              onChange={(e) => onChange({ imageDecorative: e.target.checked })}
              className="mr-2"
            />
            <Label {...labelIdProps('attractionImageDecorative')} className="mb-0">
              Decorative (no alt text)
            </Label>
          </div>
        </FormGroup>
        <FormGroup>
          <Label {...labelIdProps('attractionWebsite')}>Website URL</Label>
          <Input
            {...inputIdProps('attractionWebsite')}
            type="text"
            value={values.website ?? ''}
            onChange={(e) => onChange({ website: e.target.value })}
          />
        </FormGroup>
        <FormGroup>
          <Label {...labelIdProps('attractionDirections')}>Directions URL</Label>
          <Input
            {...inputIdProps('attractionDirections')}
            type="text"
            value={values.directions ?? ''}
            onChange={(e) => handleAddressTextChange('directions', e.target.value)}
          />
        </FormGroup>
        <FormGroup className="md:col-span-2">
          <div className="flex items-center">
            <Checkbox
              {...inputIdProps('attractionIsVisible')}
              checked={values.isVisible !== false}
              onChange={(e) => onChange({ isVisible: e.target.checked })}
              className="mr-2"
            />
            <Label {...labelIdProps('attractionIsVisible')} className="mb-0">
              Visible to public guests
            </Label>
          </div>
        </FormGroup>
        <details className="md:col-span-2 rounded-lg border border-gray-200 dark:border-zinc-700 bg-gray-50/60 dark:bg-zinc-900/40 p-3">
          <summary className="cursor-pointer select-none font-medium text-sm text-gray-700 dark:text-gray-200 min-h-11 flex flex-wrap items-center justify-between gap-2">
            <span>Manual Coordinates (Optional)</span>
            <span className="text-xs text-gray-500 dark:text-gray-400">
              Override decimal latitude &amp; longitude
            </span>
          </summary>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3">
            <FormGroup>
              <Label {...labelIdProps('attractionLatitude')}>Latitude</Label>
              <Input
                {...inputIdProps('attractionLatitude')}
                type="number"
                step="any"
                value={resolvedLatitude}
                onChange={(e) => {
                  setAddressPending(false);
                  onChange({ latitude: parseCoordinateInput(e.target.value) });
                }}
              />
            </FormGroup>
            <FormGroup>
              <Label {...labelIdProps('attractionLongitude')}>Longitude</Label>
              <Input
                {...inputIdProps('attractionLongitude')}
                type="number"
                step="any"
                value={resolvedLongitude}
                onChange={(e) => {
                  setAddressPending(false);
                  onChange({ longitude: parseCoordinateInput(e.target.value) });
                }}
              />
            </FormGroup>
          </div>
        </details>

        {showHotelBlockDetails && (
          <div className="md:col-span-2 border-t border-gray-200 dark:border-zinc-700 pt-4 mt-2 grid grid-cols-1 md:grid-cols-2 gap-4">
            <HotelSubheadingTag className="md:col-span-2 text-md font-semibold text-gray-900 dark:text-gray-100">
              Hotel Block Details
            </HotelSubheadingTag>
            <FormGroup>
              <Label {...labelIdProps('promoCode')}>Promo / Group Discount Code</Label>
              <Input
                {...inputIdProps('promoCode')}
                type="text"
                placeholder="e.g. WEDDING2026"
                value={values.promoCode ?? ''}
                onChange={(e) => onChange({ promoCode: e.target.value })}
              />
            </FormGroup>
            <FormGroup>
              <Label {...labelIdProps('roomRate')}>Room Rate</Label>
              <Input
                {...inputIdProps('roomRate')}
                type="text"
                placeholder="e.g. $149/night"
                value={values.roomRate ?? ''}
                onChange={(e) => onChange({ roomRate: e.target.value })}
              />
            </FormGroup>
            <FormGroup>
              <Label {...labelIdProps('cutoffDate')}>Cutoff Date</Label>
              <Input
                {...inputIdProps('cutoffDate')}
                type="date"
                value={normalizedCutoffDate ?? ''}
                onChange={(e) => onChange({ cutoffDate: e.target.value })}
              />
              {hasUnparseableLegacyCutoff && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded border border-amber-200 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 px-2 py-1 text-xs text-amber-800 dark:text-amber-200">
                  <span>
                    Previously saved as &ldquo;{rawCutoffDate}&rdquo;. Select a valid date or clear it.
                  </span>
                  <button
                    type="button"
                    onClick={() => onChange({ cutoffDate: '' })}
                    className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-600 bg-white dark:bg-zinc-900 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-900 dark:text-amber-100 font-medium text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                  >
                    Clear legacy date
                  </button>
                </div>
              )}
            </FormGroup>
            <FormGroup>
              <Label {...labelIdProps('bookingUrl')}>Booking Link</Label>
              <Input
                {...inputIdProps('bookingUrl')}
                type="text"
                placeholder="https://..."
                value={values.bookingUrl ?? ''}
                onChange={(e) => onChange({ bookingUrl: e.target.value })}
              />
            </FormGroup>
            <FormGroup className="md:col-span-2">
              <Label {...labelIdProps('shuttleInfo')}>Shuttle Details</Label>
              <Textarea
                {...inputIdProps('shuttleInfo')}
                placeholder="e.g. Free shuttle running to/from reception every 30 minutes"
                value={values.shuttleInfo ?? ''}
                onChange={(e) => onChange({ shuttleInfo: e.target.value })}
              />
            </FormGroup>
          </div>
        )}
      </div>

      {actionsAlign === 'end' ? (
        <div className="flex flex-wrap gap-3 justify-end pt-2">
          <Button type="button" variant={cancelVariant} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Saving...' : submitLabel}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-4 mt-6">
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? 'Saving...' : submitLabel}
          </Button>
          <Button type="button" variant={cancelVariant} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
    </form>
  );
}

interface AttractionCardProps {
  attraction: AttractionDTO;
  onEdit: (_attraction: AttractionDTO) => void;
  onDelete: (_id: string, _e: React.MouseEvent<HTMLButtonElement>) => void;
  showSampleBadge?: boolean;
  unnamedAriaFallback?: boolean;
  className?: string;
  ref?: React.Ref<HTMLDivElement>;
}

export function AttractionCard({
  attraction,
  onEdit,
  onDelete,
  showSampleBadge = false,
  unnamedAriaFallback = false,
  className,
  ref,
}: AttractionCardProps) {
  const isTemp = attraction.id.startsWith('temp-');
  const editAriaLabel = unnamedAriaFallback
    ? (attraction.name ? `Edit attraction: ${attraction.name}` : 'Edit unnamed item')
    : `Edit attraction: ${attraction.name}`;
  const deleteAriaLabel = unnamedAriaFallback
    ? (attraction.name ? `Delete attraction: ${attraction.name}` : 'Delete unnamed item')
    : `Delete attraction: ${attraction.name}`;

  return (
    <div
      ref={ref}
      className={cn(
        'bg-white dark:bg-zinc-800 p-4 rounded-lg shadow-sm border border-gray-200 dark:border-zinc-700 flex flex-wrap justify-between items-center gap-4',
        !attraction.isVisible && 'border-dashed border-gray-300 dark:border-zinc-600',
        className
      )}
    >
      <div className="flex items-center gap-3 min-w-0">
        {attraction.image && (
        // eslint-disable-next-line @next/next/no-img-element
          <img
            src={withBasePath(attraction.image.url || '/images/placeholder.png')}
            alt={attraction.image.isDecorative ? '' : (attraction.image.altText || attraction.name)}
            className={cn(
              'w-12 h-12 shrink-0 rounded-lg object-cover bg-gray-100',
              !attraction.isVisible && 'opacity-60'
            )}
          />
        )}
        <div className="min-w-0">
          <div className="font-semibold text-gray-900 dark:text-gray-100 flex flex-wrap items-center gap-2">
            <span className="break-words">{attraction.name}</span>
            {showSampleBadge && attraction.isSample && (
              <span className="px-2 py-0.5 rounded text-xs bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200 font-semibold border border-amber-300 dark:border-amber-700">
                Sample
              </span>
            )}
            {!attraction.isVisible && (
              <StatusBadge tone="danger" variant="subtle" size="xs">
                (Hidden)
              </StatusBadge>
            )}
          </div>
          <div className="text-xs text-secondary font-medium uppercase">{attraction.category}</div>
          {attraction.description && (
            <div className="text-xs text-gray-600 dark:text-gray-400 line-clamp-1 mt-0.5">
              {attraction.description}
            </div>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          aria-label={editAriaLabel}
          disabled={isTemp}
          onClick={() => onEdit(attraction)}
        >
          Edit
        </Button>
        <Button
          variant="danger"
          size="sm"
          aria-label={deleteAriaLabel}
          disabled={isTemp}
          onClick={(e) => onDelete(attraction.id, e)}
        >
          Delete
        </Button>
      </div>
    </div>
  );
}
