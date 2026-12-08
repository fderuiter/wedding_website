'use client';

import React, { useMemo } from 'react';
import { FormGroup, Label, Input, FormMessage } from '@/components/ui/forms';
import {
  AddressLookupInput,
  type AddressLookupCandidate,
  type CoordinateBadgeState,
} from '@/components/admin/AddressLookupInput';
import { SearchableTimezoneSelect } from '@/components/admin/SearchableTimezoneSelect';
import type { SettingsFieldChangeHandler } from './types';

interface CoreIdentitySectionProps {
  partner1Name: string;
  partner2Name: string;
  weddingDate: string;
  ceremonyTime: string;
  timezone: string;
  ceremonyConfirmation: string | null;
  baseUrl: string;
  contactEmail: string;
  photoAlbumUrl: string;
  showSubdomainField: boolean;
  subdomain: string;
  onChange: SettingsFieldChangeHandler;
  onTimezoneChange: (val: string) => void;
  onSubdomainChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

export const CoreIdentitySection = React.memo(function CoreIdentitySection({
  partner1Name,
  partner2Name,
  weddingDate,
  ceremonyTime,
  timezone,
  ceremonyConfirmation,
  baseUrl,
  contactEmail,
  photoAlbumUrl,
  showSubdomainField,
  subdomain,
  onChange,
  onTimezoneChange,
  onSubdomainChange,
}: CoreIdentitySectionProps) {
  return (
    <section className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4">
      <h2 className="text-xl font-semibold mb-4">Core Identity</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormGroup>
          <Label>Partner 1 Name</Label>
          <Input
            required
            type="text"
            name="partner1Name"
            value={partner1Name}
            onChange={onChange}
          />
        </FormGroup>
        <FormGroup>
          <Label>Partner 2 Name</Label>
          <Input
            required
            type="text"
            name="partner2Name"
            value={partner2Name}
            onChange={onChange}
          />
        </FormGroup>
        <FormGroup>
          <Label>Wedding Date</Label>
          <Input
            required
            type="date"
            name="weddingDate"
            value={weddingDate}
            onChange={onChange}
          />
        </FormGroup>
        <FormGroup>
          <Label>Ceremony Start Time (Optional)</Label>
          <Input
            type="time"
            name="ceremonyTime"
            value={ceremonyTime}
            onChange={onChange}
          />
          <FormMessage>Defaults to 4:00 PM in the venue timezone if left blank.</FormMessage>
        </FormGroup>
        <FormGroup className="md:col-span-2">
          <Label>Venue Timezone</Label>
          <SearchableTimezoneSelect value={timezone} onChange={onTimezoneChange} />
        </FormGroup>
        {ceremonyConfirmation && (
          <div className="md:col-span-2">
            <p
              data-testid="settings-ceremony-confirmation"
              aria-live="polite"
              className="text-sm font-medium text-gray-700 dark:text-gray-200 bg-gray-50 dark:bg-zinc-800/70 border border-gray-200 dark:border-zinc-700 rounded-lg px-3 py-2"
            >
              Ceremony scheduled for {ceremonyConfirmation}
            </p>
          </div>
        )}
        <FormGroup>
          <Label>Base URL</Label>
          <Input required type="url" name="baseUrl" value={baseUrl} onChange={onChange} />
        </FormGroup>
        <FormGroup>
          <Label>Host Contact Email</Label>
          <Input
            type="email"
            name="contactEmail"
            value={contactEmail}
            onChange={onChange}
            placeholder="e.g. hosts@wedding.example"
          />
          <FormMessage>
            Host contact email address used across guest support touchpoints.
          </FormMessage>
        </FormGroup>
        <FormGroup>
          <Label>External Photo Album URL</Label>
          <Input
            type="url"
            name="photoAlbumUrl"
            value={photoAlbumUrl}
            onChange={onChange}
            placeholder="https://photos.example.com/shared-album (optional)"
          />
          <FormMessage>
            Optional external shared photo album link displayed on the public gallery page. Leave
            blank to hide.
          </FormMessage>
        </FormGroup>
        {showSubdomainField && (
          <FormGroup>
            <Label>Subdomain Identifier</Label>
            <Input
              required
              type="text"
              name="subdomain"
              value={subdomain}
              onChange={onSubdomainChange}
              placeholder="e.g. promptops"
            />
            <FormMessage>
              Only lowercase alphanumeric characters and hyphens. Maps to the staging environment.
            </FormMessage>
          </FormGroup>
        )}
      </div>
    </section>
  );
});

interface VenueLocationSectionProps {
  venueName: string;
  venueAddress: string;
  venueCity: string;
  venueState: string;
  venueZip: string;
  latitude: number | string | undefined;
  longitude: number | string | undefined;
  coordinateStatus?: CoordinateBadgeState;
  reverifyQuery?: string;
  starterCopySyncNotice?: string | null;
  onChange: SettingsFieldChangeHandler;
  onAddressSelect: (match: AddressLookupCandidate) => void;
}

export const VenueLocationSection = React.memo(function VenueLocationSection({
  venueName,
  venueAddress,
  venueCity,
  venueState,
  venueZip,
  latitude,
  longitude,
  coordinateStatus,
  reverifyQuery,
  starterCopySyncNotice,
  onChange,
  onAddressSelect,
}: VenueLocationSectionProps) {
  const verifiedCoordinates = useMemo(
    () => ({
      latitude:
        typeof latitude === 'number'
          ? latitude
          : latitude !== undefined && latitude !== ''
            ? Number(latitude)
            : undefined,
      longitude:
        typeof longitude === 'number'
          ? longitude
          : longitude !== undefined && longitude !== ''
            ? Number(longitude)
            : undefined,
    }),
    [latitude, longitude]
  );

  return (
    <section className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4">
      <h2 className="text-xl font-semibold mb-4">Venue &amp; Location</h2>
      <AddressLookupInput
        id="settings-venue-lookup"
        label="Search Address"
        placeholder="Search venue name or street address..."
        helperText="Select a verified location to fill street address, postal code, and map coordinates automatically."
        verifiedCoordinates={verifiedCoordinates}
        coordinateStatus={coordinateStatus}
        reverifyQuery={reverifyQuery}
        onSelect={onAddressSelect}
      />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormGroup>
          <Label>Venue Name</Label>
          <Input type="text" name="venueName" value={venueName} onChange={onChange} />
        </FormGroup>
        <FormGroup>
          <Label>Address</Label>
          <Input type="text" name="venueAddress" value={venueAddress} onChange={onChange} />
        </FormGroup>
        <FormGroup>
          <Label>City</Label>
          <Input type="text" name="venueCity" value={venueCity} onChange={onChange} />
        </FormGroup>
        <FormGroup>
          <Label>State</Label>
          <Input type="text" name="venueState" value={venueState} onChange={onChange} />
        </FormGroup>
        <FormGroup>
          <Label>Zip Code</Label>
          <Input type="text" name="venueZip" value={venueZip} onChange={onChange} />
        </FormGroup>
      </div>
      {starterCopySyncNotice && (
        <div
          data-testid="venue-starter-copy-sync-note"
          className="rounded-lg bg-gray-50 dark:bg-zinc-900/50 border border-gray-200 dark:border-zinc-700 px-3.5 py-2.5 text-xs text-gray-600 dark:text-gray-300"
        >
          {starterCopySyncNotice}
        </div>
      )}
      <details className="mt-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/60 dark:bg-gray-900/40 p-3">
        <summary className="cursor-pointer select-none font-medium text-sm text-gray-700 dark:text-gray-200 min-h-11 flex items-center justify-between gap-2">
          <span>Manual Coordinates (Optional)</span>
          <span className="text-xs text-gray-500 dark:text-gray-400">
            Override decimal latitude &amp; longitude
          </span>
        </summary>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3">
          <FormGroup>
            <Label>Latitude</Label>
            <Input
              type="number"
              step="any"
              name="latitude"
              value={latitude ?? 0}
              onChange={onChange}
            />
          </FormGroup>
          <FormGroup>
            <Label>Longitude</Label>
            <Input
              type="number"
              step="any"
              name="longitude"
              value={longitude ?? 0}
              onChange={onChange}
            />
          </FormGroup>
        </div>
      </details>
    </section>
  );
});
