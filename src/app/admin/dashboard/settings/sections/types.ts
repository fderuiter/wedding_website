import type React from 'react';
import { cssTokenKeyRegex, isValidCssTokenValue } from '@/utils/cssTokenValidation';
import type { resolveModuleConfig } from '@/lib/modulesRuntime';
import type { ThemePreset } from '@/lib/theme/presets';

export interface ThemeOverrideRow {
  id: string;
  key: string;
  value: string;
}

export interface SettingsBrandingProfile {
  id: string;
  subdomain?: string | null;
  partner1Name?: string | null;
  partner2Name?: string | null;
  brideName?: string | null;
  groomName?: string | null;
}

export interface SettingsDraftConfig {
  id?: string;
  multisiteEnabled?: boolean;
  subdomain?: string | null;
  partner1Name?: string;
  partner2Name?: string;
  brideName?: string;
  groomName?: string;
  weddingDate?: string;
  ceremonyTime?: string;
  baseUrl?: string;
  contactEmail?: string;
  photoAlbumUrl?: string;
  venueName?: string;
  venueAddress?: string;
  venueCity?: string;
  venueState?: string;
  venueZip?: string;
  timezone?: string;
  latitude?: number | string;
  longitude?: number | string;
  shippingRecipientName?: string;
  shippingPhone?: string;
  shippingAddressLine1?: string;
  shippingAddressLine2?: string;
  shippingCity?: string;
  shippingState?: string;
  shippingZip?: string;
  shippingCountry?: string;
  shippingDeliveryNotes?: string;
  defaultPaymentHandleType?: string;
  defaultPaymentHandle?: string;
  registryGiftAccessTier?: 'PASSCODE_GUESTS' | 'INVITED_HOUSEHOLDS' | string;
  shippingDisclosureTier?: 'PASSCODE_GUESTS' | 'INVITED_HOUSEHOLDS' | 'POST_CLAIM_ONLY' | string;
  maxPendingReservations?: number | string;
  rsvpOpen?: boolean;
  rsvpDeadlineDate?: string;
  rsvpGracePeriodHours?: number;
  rsvpClosedMessage?: string;
  rsvpAccessMode?: 'CODE_ONLY' | 'PASSCODE_AND_NAME' | 'OPEN_NAME_LOOKUP' | string;
  heroTitle?: string;
  heroSubtitle?: string;
  storyText?: string;
  venueDescription?: string;
  travelAdvice?: string;
  colorPrimary?: string;
  colorSecondary?: string;
  themePreset?: ThemePreset | string;
  layoutContainerMaxWidth?: string;
  layoutGridGap?: string;
  layoutCardPadding?: string;
  layoutBorderRadius?: string;
  themeTokens?: Record<string, string>;
  printBg?: string;
  printText?: string;
  printBorder?: string;
  printHeaderBorder?: string;
  printBadgeBg?: string;
  modules?: Parameters<typeof resolveModuleConfig>[0];
  showCountdown?: boolean;
  showAddToCalendar?: boolean;
  emailProvider?: string;
  smsProvider?: string;
  smtpHost?: string;
  smtpPort?: number | string;
  smtpFrom?: string;
  smtpUser?: string;
  smtpPass?: string;
  smtpSecure?: boolean;
  hasSmtpPass?: boolean;
  resendApiKey?: string;
  resendFrom?: string;
  hasResendApiKey?: boolean;
  sendgridApiKey?: string;
  sendgridFrom?: string;
  hasSendgridApiKey?: boolean;
  twilioAccountSid?: string;
  twilioAuthToken?: string;
  twilioFromNumber?: string;
  hasTwilioAuthToken?: boolean;
  broadcastBatchSize?: number | string;
  broadcastBatchDelayMs?: number | string;
  brandMonogram?: string;
  brandLogoAlt?: string;
  brandLogoUrl?: string;
  heroImageAlt?: string;
  heroImageUrl?: string;
  brandWatermarkAlt?: string;
  brandWatermarkUrl?: string;
  badgeGraphicAlt?: string;
  badgeGraphicUrl?: string;
  seoTitle?: string;
  seoDescription?: string;
  seoKeywords?: string;
  faviconUrl?: string;
  ogImageUrl?: string;
  [key: string]: unknown;
}

export type SettingsFieldChangeHandler = (
  e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
) => void;

export type SettingsFileUploadHandler = (
  e: React.ChangeEvent<HTMLInputElement>,
  fieldName: string
) => void;

export function isPrintTokenKey(key: string): boolean {
  return key.startsWith('--print-');
}

export function is3DTokenKey(key: string): boolean {
  return key.startsWith('--3d-');
}

export function validateThemeOverrideRow(row: ThemeOverrideRow): string {
  const trimmedKey = row.key.trim();
  const trimmedValue = row.value.trim();
  if (!trimmedKey && !trimmedValue) return '';
  if (!trimmedKey) {
    return 'Enter an override name starting with -- (for example, --btn-radius).';
  }
  if (!cssTokenKeyRegex.test(trimmedKey)) {
    return 'Override names must start with -- and use only letters, numbers, hyphens, or underscores (for example, --btn-radius).';
  }
  if (!isValidCssTokenValue(row.value)) {
    return 'Enter a clean style value without semicolons or brackets (for example, 0.5rem or #ffffff).';
  }
  return '';
}
