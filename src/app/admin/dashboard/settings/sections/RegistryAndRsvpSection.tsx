'use client';

import React from 'react';
import Link from 'next/link';
import { FormGroup, Label, Input, Textarea, Select, FormMessage } from '@/components/ui/forms';
import { Button } from '@/components/ui/Button';
import {
  DEFAULT_RSVP_CLOSED_MESSAGE,
  RSVP_GRACE_PERIOD_HOURS_OPTIONS,
} from '@/utils/rsvpDeadline';
import type { SettingsFieldChangeHandler } from './types';

interface RegistryShippingAndAccessSectionProps {
  shippingRecipientName: string;
  shippingPhone: string;
  shippingAddressLine1: string;
  shippingAddressLine2: string;
  shippingCity: string;
  shippingState: string;
  shippingZip: string;
  shippingCountry: string;
  shippingDeliveryNotes: string;
  defaultPaymentHandleType: string;
  defaultPaymentHandle: string;
  registryGiftAccessTier: string;
  shippingDisclosureTier: string;
  maxPendingReservations: number | string;
  onChange: SettingsFieldChangeHandler;
}

export const RegistryShippingAndAccessSection = React.memo(
  function RegistryShippingAndAccessSection({
    shippingRecipientName,
    shippingPhone,
    shippingAddressLine1,
    shippingAddressLine2,
    shippingCity,
    shippingState,
    shippingZip,
    shippingCountry,
    shippingDeliveryNotes,
    defaultPaymentHandleType,
    defaultPaymentHandle,
    registryGiftAccessTier,
    shippingDisclosureTier,
    maxPendingReservations,
    onChange,
  }: RegistryShippingAndAccessSectionProps) {
    return (
      <section
        aria-labelledby="registry-shipping-settings-heading"
        className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4"
      >
        <div>
          <h2 id="registry-shipping-settings-heading" className="text-xl font-semibold">
            Registry Shipping &amp; Payment Defaults
          </h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
            Share a private delivery address with authenticated guests on external store gifts and
            set a site-wide fallback peer-to-peer payment handle for cash funds and group gifts.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormGroup>
            <Label htmlFor="shipping-recipient-name">Shipping Recipient Name</Label>
            <Input
              id="shipping-recipient-name"
              type="text"
              name="shippingRecipientName"
              maxLength={255}
              value={shippingRecipientName}
              onChange={onChange}
              placeholder="e.g. Alex & Jordan Rivera"
            />
          </FormGroup>

          <FormGroup>
            <Label htmlFor="shipping-phone">Delivery Phone Number</Label>
            <Input
              id="shipping-phone"
              type="tel"
              name="shippingPhone"
              maxLength={50}
              value={shippingPhone}
              onChange={onChange}
              placeholder="e.g. (555) 234-5678"
            />
            <FormMessage>
              Optional carrier contact phone shown only to authenticated guests and admins.
            </FormMessage>
          </FormGroup>

          <FormGroup>
            <Label htmlFor="shipping-address-line1">Shipping Street Address</Label>
            <Input
              id="shipping-address-line1"
              type="text"
              name="shippingAddressLine1"
              maxLength={255}
              value={shippingAddressLine1}
              onChange={onChange}
              placeholder="e.g. 742 Evergreen Terrace"
            />
          </FormGroup>

          <FormGroup>
            <Label htmlFor="shipping-address-line2">Apartment, Suite, or Unit</Label>
            <Input
              id="shipping-address-line2"
              type="text"
              name="shippingAddressLine2"
              maxLength={255}
              value={shippingAddressLine2}
              onChange={onChange}
              placeholder="e.g. Apt 4B (optional)"
            />
          </FormGroup>

          <FormGroup>
            <Label htmlFor="shipping-city">Shipping City</Label>
            <Input
              id="shipping-city"
              type="text"
              name="shippingCity"
              maxLength={120}
              value={shippingCity}
              onChange={onChange}
              placeholder="e.g. Portland"
            />
          </FormGroup>

          <FormGroup>
            <Label htmlFor="shipping-state">Shipping State / Province</Label>
            <Input
              id="shipping-state"
              type="text"
              name="shippingState"
              maxLength={120}
              value={shippingState}
              onChange={onChange}
              placeholder="e.g. OR"
            />
          </FormGroup>

          <FormGroup>
            <Label htmlFor="shipping-zip">Shipping Postal / Zip Code</Label>
            <Input
              id="shipping-zip"
              type="text"
              name="shippingZip"
              maxLength={40}
              value={shippingZip}
              onChange={onChange}
              placeholder="e.g. 97205"
            />
          </FormGroup>

          <FormGroup>
            <Label htmlFor="shipping-country">Shipping Country</Label>
            <Input
              id="shipping-country"
              type="text"
              name="shippingCountry"
              maxLength={120}
              value={shippingCountry}
              onChange={onChange}
              placeholder="e.g. United States"
            />
          </FormGroup>
        </div>

        <FormGroup>
          <Label htmlFor="shipping-delivery-notes">Delivery Notes &amp; Gate Instructions</Label>
          <Textarea
            id="shipping-delivery-notes"
            name="shippingDeliveryNotes"
            rows={2}
            maxLength={500}
            value={shippingDeliveryNotes}
            onChange={onChange}
            placeholder="e.g. Leave packages on covered front porch; gate code #1234"
          />
          <FormMessage>
            Included when authenticated guests view or copy your shipping address on external
            registry items.
          </FormMessage>
        </FormGroup>

        <div className="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-3">
          <div>
            <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              Default Peer-to-Peer Payment Handle
            </h3>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              Used automatically for cash funds and physical group gifts that do not define a custom
              item-level handle.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormGroup>
              <Label htmlFor="default-payment-handle-type">Default Payment Service</Label>
              <Select
                id="default-payment-handle-type"
                name="defaultPaymentHandleType"
                value={defaultPaymentHandleType}
                onChange={onChange}
              >
                <option value="">None</option>
                <option value="Venmo">Venmo</option>
                <option value="PayPal">PayPal</option>
                <option value="Cash App">Cash App</option>
                <option value="Zelle">Zelle</option>
                <option value="Custom">Custom Link</option>
              </Select>
            </FormGroup>

            <FormGroup>
              <Label htmlFor="default-payment-handle">Default Payment Handle / Link</Label>
              <Input
                id="default-payment-handle"
                type="text"
                name="defaultPaymentHandle"
                maxLength={255}
                value={defaultPaymentHandle}
                onChange={onChange}
                placeholder="e.g. @couple-venmo or https://paypal.me/couple"
              />
            </FormGroup>
          </div>
        </div>

        <div className="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-3">
          <div>
            <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              Registry Access Tiers &amp; Reservation Limits
            </h3>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              Control who can claim registry gifts, when your private shipping address is disclosed,
              and how many pending physical gift holds each guest or household can keep open at
              once.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormGroup>
              <Label htmlFor="registry-gift-access-tier">Registry Gift Access Tier</Label>
              <Select
                id="registry-gift-access-tier"
                name="registryGiftAccessTier"
                value={registryGiftAccessTier}
                onChange={onChange}
              >
                <option value="PASSCODE_GUESTS">
                  All Passcode Guests (site passcode or household code)
                </option>
                <option value="INVITED_HOUSEHOLDS">
                  Invited Households Only (requires household invitation code)
                </option>
              </Select>
              <FormMessage>
                Determines whether site-passcode guests can reserve gifts or if a verified household
                invitation code is required.
              </FormMessage>
            </FormGroup>

            <FormGroup>
              <Label htmlFor="shipping-disclosure-tier">Shipping Address Disclosure Tier</Label>
              <Select
                id="shipping-disclosure-tier"
                name="shippingDisclosureTier"
                value={shippingDisclosureTier}
                onChange={onChange}
              >
                <option value="PASSCODE_GUESTS">
                  All Passcode Guests (shown on physical gifts)
                </option>
                <option value="INVITED_HOUSEHOLDS">
                  Invited Households Only (requires household invitation code)
                </option>
                <option value="POST_CLAIM_ONLY">
                  Post-Claim Only (revealed after claiming a physical gift)
                </option>
              </Select>
              <FormMessage>
                Controls when your delivery address is revealed to guests browsing or claiming
                physical items.
              </FormMessage>
            </FormGroup>

            <FormGroup>
              <Label htmlFor="max-pending-reservations">
                Maximum Pending Physical Reservations
              </Label>
              <Input
                id="max-pending-reservations"
                type="number"
                name="maxPendingReservations"
                min={1}
                max={100}
                step={1}
                value={maxPendingReservations}
                onChange={onChange}
              />
              <FormMessage>
                Maximum simultaneous unconfirmed physical gift holds per household or email (1–100).
                Peer-to-peer cash and experience funds do not count against physical holds.
              </FormMessage>
            </FormGroup>
          </div>
        </div>
      </section>
    );
  }
);

interface RsvpAccessControlSectionProps {
  rsvpOpen: boolean;
  rsvpDeadlineDate: string;
  rsvpGracePeriodHours: number;
  rsvpClosedMessage: string;
  rsvpAccessMode: string;
  timezone: string;
  onChange: SettingsFieldChangeHandler;
  onToggleRsvpOpen: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onClearCutoffDate: () => void;
  onGracePeriodChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
}

export const RsvpAccessControlSection = React.memo(function RsvpAccessControlSection({
  rsvpOpen,
  rsvpDeadlineDate,
  rsvpGracePeriodHours,
  rsvpClosedMessage,
  rsvpAccessMode,
  timezone,
  onChange,
  onToggleRsvpOpen,
  onClearCutoffDate,
  onGracePeriodChange,
}: RsvpAccessControlSectionProps) {
  return (
    <section
      aria-labelledby="rsvp-access-control-heading"
      className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4"
    >
      <div>
        <h2 id="rsvp-access-control-heading" className="text-xl font-semibold">
          RSVP Deadline &amp; Access Control
        </h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
          Configure a global midnight RSVP cutoff in your venue timezone, an optional silent grace
          window, or manually lock online RSVP edits while keeping all saved guest responses.
        </p>
      </div>

      <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50/60 dark:bg-gray-900/40 flex items-start justify-between gap-4">
        <div>
          <label
            htmlFor="rsvp-open-toggle"
            className="font-semibold text-gray-900 dark:text-gray-100 cursor-pointer"
          >
            Accept Online RSVPs
          </label>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            Turn off to freeze online RSVP submissions and edits immediately while keeping all
            stored guest responses intact.
          </p>
        </div>
        <input
          id="rsvp-open-toggle"
          name="rsvpOpen"
          type="checkbox"
          checked={rsvpOpen}
          onChange={onToggleRsvpOpen}
          className="h-5 w-5 rounded border-gray-300 text-rose-600 focus:ring-rose-500 cursor-pointer mt-1"
        />
      </div>

      <FormGroup>
        <Label htmlFor="rsvp-access-mode">RSVP Entry Policy</Label>
        <Select
          id="rsvp-access-mode"
          name="rsvpAccessMode"
          value={rsvpAccessMode}
          onChange={onChange}
        >
          <option value="PASSCODE_AND_NAME">
            Passcode + Name Lookup (Passcode visitors can find their household by full name or invite code)
          </option>
          <option value="CODE_ONLY">
            Invitation Code Only (Requires personal household invitation code)
          </option>
          <option value="OPEN_NAME_LOOKUP">
            Open Name Lookup (Allows full-name household lookup without shared event passcode)
          </option>
        </Select>
        <FormMessage>
          Controls whether invited households can unlock their RSVP workspace by full name on the
          Guest Portal, or strictly with a personal invitation code.
        </FormMessage>
      </FormGroup>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormGroup>
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="rsvp-deadline-date" className="mb-0">
              Global RSVP Cutoff Date
            </Label>
            {rsvpDeadlineDate && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onClearCutoffDate}
              >
                Clear Cutoff Date
              </Button>
            )}
          </div>
          <Input
            id="rsvp-deadline-date"
            type="date"
            name="rsvpDeadlineDate"
            value={rsvpDeadlineDate}
            onChange={onChange}
          />
          <FormMessage>
            Closes online RSVPs at midnight at the end of this date in {timezone || 'UTC'}. Leave
            blank for no automatic deadline.
          </FormMessage>
        </FormGroup>

        <FormGroup>
          <Label htmlFor="rsvp-grace-period-hours">Silent Grace Period</Label>
          <Select
            id="rsvp-grace-period-hours"
            name="rsvpGracePeriodHours"
            value={String(rsvpGracePeriodHours)}
            onChange={onGracePeriodChange}
          >
            {RSVP_GRACE_PERIOD_HOURS_OPTIONS.map((hours) => {
              const label =
                hours === 0
                  ? '0 hours (close immediately at midnight)'
                  : hours === 24
                    ? '24 hours (1 day)'
                    : hours === 48
                      ? '48 hours (2 days)'
                      : hours === 72
                        ? '72 hours (3 days)'
                        : hours === 168
                          ? '168 hours (7 days)'
                          : `${hours} hours`;
              return (
                <option key={hours} value={String(hours)}>
                  {label}
                </option>
              );
            })}
          </Select>
          <FormMessage>
            Silently accepts late responses after the published cutoff date without revealing the
            grace window to guests.
          </FormMessage>
        </FormGroup>
      </div>

      <FormGroup>
        <Label htmlFor="rsvp-closed-message">RSVP Closed Message</Label>
        <Textarea
          id="rsvp-closed-message"
          name="rsvpClosedMessage"
          rows={3}
          maxLength={500}
          value={rsvpClosedMessage}
          onChange={onChange}
          placeholder={DEFAULT_RSVP_CLOSED_MESSAGE}
        />
        <FormMessage>
          Shown to guests once RSVPs close so late guests know how to reach the hosts for urgent
          changes.
        </FormMessage>
      </FormGroup>
    </section>
  );
});

interface NarrativeContentSectionProps {
  heroTitle: string;
  heroSubtitle: string;
  storyText: string;
  venueDescription: string;
  travelAdvice: string;
  derivedHeroTitlePreview?: string;
  derivedHeroSubtitlePreview?: string;
  derivedStoryTextPreview?: string;
  onChange: SettingsFieldChangeHandler;
}

export const NarrativeContentSection = React.memo(function NarrativeContentSection({
  heroTitle,
  heroSubtitle,
  storyText,
  venueDescription,
  travelAdvice,
  derivedHeroTitlePreview,
  derivedHeroSubtitlePreview,
  derivedStoryTextPreview,
  onChange,
}: NarrativeContentSectionProps) {
  return (
    <section className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4">
      <h2 className="text-xl font-semibold mb-4">Narrative Content</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormGroup>
          <Label>Hero Title</Label>
          <Input type="text" name="heroTitle" value={heroTitle} onChange={onChange} />
          {derivedHeroTitlePreview && (
            <FormMessage role="none" data-testid="derived-hero-title-preview">
              Auto-updates on save to: {derivedHeroTitlePreview}
            </FormMessage>
          )}
        </FormGroup>
        <FormGroup>
          <Label>Hero Subtitle</Label>
          <Input type="text" name="heroSubtitle" value={heroSubtitle} onChange={onChange} />
          {derivedHeroSubtitlePreview && (
            <FormMessage role="none" data-testid="derived-hero-subtitle-preview">
              Auto-updates on save to: {derivedHeroSubtitlePreview}
            </FormMessage>
          )}
        </FormGroup>
      </div>
      <FormGroup>
        <Label>Our Story</Label>
        <Textarea name="storyText" value={storyText} onChange={onChange} rows={6} />
        {derivedStoryTextPreview && (
          <FormMessage role="none" data-testid="derived-story-text-preview">
            Auto-updates on save to: {derivedStoryTextPreview}
          </FormMessage>
        )}
      </FormGroup>
      <FormGroup>
        <Label>Venue Description</Label>
        <Textarea name="venueDescription" value={venueDescription} onChange={onChange} rows={4} />
      </FormGroup>
      <FormGroup>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label>Travel Advice</Label>
          <Link
            href="/admin/dashboard/attractions?tab=travel"
            className="text-xs font-semibold text-primary hover:underline"
          >
            Manage travel advice, logistics cards &amp; hotels in Attractions Studio →
          </Link>
        </div>
        <Textarea name="travelAdvice" value={travelAdvice} onChange={onChange} rows={4} />
      </FormGroup>
    </section>
  );
});
