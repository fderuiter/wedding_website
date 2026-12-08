'use client';

import React from 'react';
import Link from 'next/link';
import { FormGroup, Label, Input, Textarea, Select, FormMessage } from '@/components/ui/forms';
import { Button } from '@/components/ui/Button';
import { MediaImage } from '@/components/MediaImage';
import type { SettingsFieldChangeHandler, SettingsFileUploadHandler } from './types';

interface MessagingBroadcastSectionProps {
  testingConnection: boolean;
  emailProvider: string;
  smsProvider: string;
  smtpHost: string;
  smtpPort: number | string;
  smtpFrom: string;
  smtpUser: string;
  smtpPass: string;
  smtpSecure: boolean;
  hasSmtpPass: boolean;
  resendApiKey: string;
  resendFrom: string;
  hasResendApiKey: boolean;
  sendgridApiKey: string;
  sendgridFrom: string;
  hasSendgridApiKey: boolean;
  twilioAccountSid: string;
  twilioAuthToken: string;
  twilioFromNumber: string;
  hasTwilioAuthToken: boolean;
  broadcastBatchSize: number | string;
  broadcastBatchDelayMs: number | string;
  onChange: SettingsFieldChangeHandler;
  onTestEmail: () => void;
  onTestSms: () => void;
  onLogsClick: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}

export const MessagingBroadcastSection = React.memo(function MessagingBroadcastSection({
  testingConnection,
  emailProvider,
  smsProvider,
  smtpHost,
  smtpPort,
  smtpFrom,
  smtpUser,
  smtpPass,
  smtpSecure,
  hasSmtpPass,
  resendApiKey,
  resendFrom,
  hasResendApiKey,
  sendgridApiKey,
  sendgridFrom,
  hasSendgridApiKey,
  twilioAccountSid,
  twilioAuthToken,
  twilioFromNumber,
  hasTwilioAuthToken,
  broadcastBatchSize,
  broadcastBatchDelayMs,
  onChange,
  onTestEmail,
  onTestSms,
  onLogsClick,
}: MessagingBroadcastSectionProps) {
  return (
    <section className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4">
      <div className="flex justify-between items-center mb-2">
        <div>
          <h2 className="text-xl font-semibold">Messaging &amp; Broadcast Settings</h2>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            Configure delivery providers (SMTP, Resend, SendGrid, Twilio) and rate limits for guest
            broadcast communications.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/admin/dashboard/history?tab=broadcasts"
            prefetch={false}
            onClick={onLogsClick}
            className="inline-flex items-center justify-center h-8 px-3 text-xs font-medium rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 bg-[var(--btn-secondary-bg,var(--color-secondary,#B45309))] text-[var(--btn-secondary-text,#ffffff)] hover:bg-[var(--btn-secondary-hover-bg,var(--color-secondary,#B45309))] border border-[var(--btn-secondary-border,transparent)]"
          >
            Broadcast Delivery Logs
          </Link>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={testingConnection}
            onClick={onTestEmail}
          >
            {testingConnection ? 'Testing...' : 'Test Email Connection'}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={testingConnection}
            onClick={onTestSms}
          >
            {testingConnection ? 'Testing...' : 'Test SMS Connection'}
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t pt-4 border-gray-100 dark:border-gray-700">
        <FormGroup>
          <Label htmlFor="emailProvider">Email Delivery Provider</Label>
          <Select
            id="emailProvider"
            name="emailProvider"
            value={emailProvider || 'smtp'}
            onChange={onChange}
          >
            <option value="smtp">Standard SMTP Server</option>
            <option value="resend">Resend Email API</option>
            <option value="sendgrid">SendGrid Email API</option>
            <option value="none">Disabled / Simulation</option>
          </Select>
        </FormGroup>

        <FormGroup>
          <Label htmlFor="smsProvider">SMS Gateway Provider</Label>
          <Select
            id="smsProvider"
            name="smsProvider"
            value={smsProvider || 'none'}
            onChange={onChange}
          >
            <option value="none">Disabled / Simulation</option>
            <option value="twilio">Twilio Programmable Messaging</option>
          </Select>
        </FormGroup>
      </div>

      {(emailProvider === 'smtp' || !emailProvider) && (
        <div className="p-4 bg-gray-50 dark:bg-gray-900/40 rounded-lg space-y-3 border border-gray-200 dark:border-gray-700">
          <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
            SMTP Credentials
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <FormGroup>
              <Label>SMTP Host</Label>
              <Input
                type="text"
                name="smtpHost"
                value={smtpHost}
                onChange={onChange}
                placeholder="smtp.mailgun.org"
              />
            </FormGroup>
            <FormGroup>
              <Label>SMTP Port</Label>
              <Input
                type="number"
                name="smtpPort"
                value={smtpPort || 587}
                onChange={onChange}
                placeholder="587"
              />
            </FormGroup>
            <FormGroup>
              <Label>From Email Address</Label>
              <Input
                type="email"
                name="smtpFrom"
                value={smtpFrom}
                onChange={onChange}
                placeholder="wedding@example.com"
              />
            </FormGroup>
            <FormGroup>
              <Label>SMTP Username</Label>
              <Input type="text" name="smtpUser" value={smtpUser} onChange={onChange} />
            </FormGroup>
            <FormGroup>
              <Label htmlFor="smtpPass">
                SMTP Password
                {hasSmtpPass && (
                  <span className="ml-2 inline-flex items-center rounded-full bg-emerald-100 dark:bg-emerald-900/50 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                    Configured
                  </span>
                )}
              </Label>
              <Input
                id="smtpPass"
                type="password"
                name="smtpPass"
                autoComplete="new-password"
                value={smtpPass}
                onChange={onChange}
                placeholder={
                  hasSmtpPass ? 'Leave blank to keep saved password' : 'Enter SMTP password'
                }
              />
            </FormGroup>
            <FormGroup className="flex items-end pb-2">
              <label
                htmlFor="smtpSecure"
                className="inline-flex items-center gap-2 text-sm font-medium text-gray-800 dark:text-gray-200 cursor-pointer"
              >
                <input
                  id="smtpSecure"
                  type="checkbox"
                  name="smtpSecure"
                  checked={Boolean(smtpSecure) || Number(smtpPort) === 465}
                  onChange={onChange}
                  className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                />
                <span>Implicit TLS (Port 465 / SMTPS)</span>
              </label>
            </FormGroup>
          </div>
        </div>
      )}

      {emailProvider === 'resend' && (
        <div className="p-4 bg-gray-50 dark:bg-gray-900/40 rounded-lg space-y-3 border border-gray-200 dark:border-gray-700">
          <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
            Resend API Credentials
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <FormGroup>
              <Label htmlFor="resendApiKey">
                Resend API Key
                {hasResendApiKey && (
                  <span className="ml-2 inline-flex items-center rounded-full bg-emerald-100 dark:bg-emerald-900/50 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                    Configured
                  </span>
                )}
              </Label>
              <Input
                id="resendApiKey"
                type="password"
                name="resendApiKey"
                autoComplete="new-password"
                value={resendApiKey}
                onChange={onChange}
                placeholder={
                  hasResendApiKey ? 'Leave blank to keep saved API key' : 're_123456789...'
                }
              />
            </FormGroup>
            <FormGroup>
              <Label>Sender Email Address</Label>
              <Input
                type="email"
                name="resendFrom"
                value={resendFrom}
                onChange={onChange}
                placeholder="wedding@yourdomain.com"
              />
            </FormGroup>
          </div>
        </div>
      )}

      {emailProvider === 'sendgrid' && (
        <div className="p-4 bg-gray-50 dark:bg-gray-900/40 rounded-lg space-y-3 border border-gray-200 dark:border-gray-700">
          <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
            SendGrid API Credentials
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <FormGroup>
              <Label htmlFor="sendgridApiKey">
                SendGrid API Key
                {hasSendgridApiKey && (
                  <span className="ml-2 inline-flex items-center rounded-full bg-emerald-100 dark:bg-emerald-900/50 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                    Configured
                  </span>
                )}
              </Label>
              <Input
                id="sendgridApiKey"
                type="password"
                name="sendgridApiKey"
                autoComplete="new-password"
                value={sendgridApiKey}
                onChange={onChange}
                placeholder={
                  hasSendgridApiKey ? 'Leave blank to keep saved API key' : 'SG.123456789...'
                }
              />
            </FormGroup>
            <FormGroup>
              <Label>Sender Email Address</Label>
              <Input
                type="email"
                name="sendgridFrom"
                value={sendgridFrom}
                onChange={onChange}
                placeholder="wedding@yourdomain.com"
              />
            </FormGroup>
          </div>
        </div>
      )}

      {smsProvider === 'twilio' && (
        <div className="p-4 bg-gray-50 dark:bg-gray-900/40 rounded-lg space-y-3 border border-gray-200 dark:border-gray-700">
          <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
            Twilio SMS Credentials
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <FormGroup>
              <Label>Account SID</Label>
              <Input
                type="text"
                name="twilioAccountSid"
                value={twilioAccountSid}
                onChange={onChange}
                placeholder="AC123456789..."
              />
            </FormGroup>
            <FormGroup>
              <Label htmlFor="twilioAuthToken">
                Auth Token
                {hasTwilioAuthToken && (
                  <span className="ml-2 inline-flex items-center rounded-full bg-emerald-100 dark:bg-emerald-900/50 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                    Configured
                  </span>
                )}
              </Label>
              <Input
                id="twilioAuthToken"
                type="password"
                name="twilioAuthToken"
                autoComplete="new-password"
                value={twilioAuthToken}
                onChange={onChange}
                placeholder={
                  hasTwilioAuthToken ? 'Leave blank to keep saved auth token' : 'Enter auth token'
                }
              />
            </FormGroup>
            <FormGroup>
              <Label>From Phone Number</Label>
              <Input
                type="text"
                name="twilioFromNumber"
                value={twilioFromNumber}
                onChange={onChange}
                placeholder="+15551234567"
              />
            </FormGroup>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
        <FormGroup>
          <Label>Batch Size (Recipients per Chunk)</Label>
          <Input
            type="number"
            name="broadcastBatchSize"
            value={broadcastBatchSize || 50}
            onChange={onChange}
          />
        </FormGroup>
        <FormGroup>
          <Label>Batch Delay (ms between Chunks)</Label>
          <Input
            type="number"
            name="broadcastBatchDelayMs"
            value={broadcastBatchDelayMs || 500}
            onChange={onChange}
          />
        </FormGroup>
      </div>
    </section>
  );
});

interface BrandingAssetsSectionProps {
  brandMonogram: string;
  brandLogoAlt: string;
  brandLogoUrl: string;
  heroImageAlt: string;
  heroImageUrl: string;
  brandWatermarkAlt: string;
  brandWatermarkUrl: string;
  badgeGraphicAlt: string;
  badgeGraphicUrl: string;
  onChange: SettingsFieldChangeHandler;
  onUpload: SettingsFileUploadHandler;
}

export const BrandingAssetsSection = React.memo(function BrandingAssetsSection({
  brandMonogram,
  brandLogoAlt,
  brandLogoUrl,
  heroImageAlt,
  heroImageUrl,
  brandWatermarkAlt,
  brandWatermarkUrl,
  badgeGraphicAlt,
  badgeGraphicUrl,
  onChange,
  onUpload,
}: BrandingAssetsSectionProps) {
  return (
    <section className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4">
      <h2 className="text-xl font-semibold mb-4">Branding &amp; Assets</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormGroup>
          <Label>Brand Monogram</Label>
          <Input
            type="text"
            name="brandMonogram"
            value={brandMonogram}
            onChange={onChange}
            placeholder="e.g. A & F (leave blank for automatic derivation)"
          />
          <FormMessage>
            Custom monogram text displayed in navigation when no custom logo image is provided.
          </FormMessage>
        </FormGroup>
        <FormGroup>
          <Label>Brand Logo Alt Text</Label>
          <Input
            type="text"
            name="brandLogoAlt"
            value={brandLogoAlt}
            onChange={onChange}
            placeholder="e.g. Wedding Logo"
          />
          <FormMessage>
            Accessibility text for screen readers when displaying custom brand logo image.
          </FormMessage>
        </FormGroup>
      </div>
      <div className="space-y-2">
        <FormGroup>
          <Label>Brand Logo Image (Header Navigation)</Label>
          <Input
            type="text"
            name="brandLogoUrl"
            value={brandLogoUrl}
            onChange={onChange}
            placeholder="https://... or /images/logo.png"
          />
        </FormGroup>
        <FormGroup>
          <Label>Upload Brand Logo File</Label>
          <div className="flex items-center gap-4">
            <Input
              type="file"
              accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp"
              onChange={(e) => onUpload(e, 'brandLogoUrl')}
              className="file:pt-1"
            />
            {brandLogoUrl && (
              <div className="flex items-center gap-2">
                <MediaImage
                  src={brandLogoUrl}
                  alt={brandLogoAlt || 'Brand logo preview'}
                  className="h-10 max-h-12 w-auto object-contain bg-gray-100 dark:bg-gray-700 rounded p-1"
                />
                <span className="text-xs text-gray-500 dark:text-gray-400 break-all">
                  {brandLogoUrl}
                </span>
              </div>
            )}
          </div>
        </FormGroup>
      </div>

      <div className="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormGroup>
            <Label>Hero Visual Alt Text</Label>
            <Input
              type="text"
              name="heroImageAlt"
              value={heroImageAlt}
              onChange={onChange}
              placeholder="e.g. Hero background image"
            />
            <FormMessage>Accessibility description for hero visual background media.</FormMessage>
          </FormGroup>
        </div>
        <div className="space-y-2">
          <FormGroup>
            <Label>Hero Visual Background Image</Label>
            <Input
              type="text"
              name="heroImageUrl"
              value={heroImageUrl}
              onChange={onChange}
              placeholder="https://... or /images/hero.jpg"
            />
          </FormGroup>
          <FormGroup>
            <Label>Upload Hero Background File</Label>
            <div className="flex items-center gap-4">
              <Input
                type="file"
                accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp"
                onChange={(e) => onUpload(e, 'heroImageUrl')}
                className="file:pt-1"
              />
              {heroImageUrl && (
                <div className="flex items-center gap-2">
                  <MediaImage
                    src={heroImageUrl}
                    alt={heroImageAlt || 'Hero visual preview'}
                    className="h-12 w-20 object-cover bg-gray-100 dark:bg-gray-700 rounded p-1"
                  />
                  <span className="text-xs text-gray-500 dark:text-gray-400 break-all">
                    {heroImageUrl}
                  </span>
                </div>
              )}
            </div>
          </FormGroup>
        </div>
      </div>

      <div className="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormGroup>
            <Label>Brand Watermark Alt Text</Label>
            <Input
              type="text"
              name="brandWatermarkAlt"
              value={brandWatermarkAlt}
              onChange={onChange}
              placeholder="e.g. Brand watermark logo"
            />
            <FormMessage>Accessibility description for brand watermark visual.</FormMessage>
          </FormGroup>
        </div>
        <div className="space-y-2">
          <FormGroup>
            <Label>Brand Watermark Graphic</Label>
            <Input
              type="text"
              name="brandWatermarkUrl"
              value={brandWatermarkUrl}
              onChange={onChange}
              placeholder="https://... or /images/watermark.png"
            />
          </FormGroup>
          <FormGroup>
            <Label>Upload Brand Watermark File</Label>
            <div className="flex items-center gap-4">
              <Input
                type="file"
                accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp"
                onChange={(e) => onUpload(e, 'brandWatermarkUrl')}
                className="file:pt-1"
              />
              {brandWatermarkUrl && (
                <div className="flex items-center gap-2">
                  <MediaImage
                    src={brandWatermarkUrl}
                    alt={brandWatermarkAlt || 'Brand watermark preview'}
                    className="h-10 max-h-12 w-auto object-contain bg-gray-100 dark:bg-gray-700 rounded p-1"
                  />
                  <span className="text-xs text-gray-500 dark:text-gray-400 break-all">
                    {brandWatermarkUrl}
                  </span>
                </div>
              )}
            </div>
          </FormGroup>
        </div>
      </div>

      <div className="pt-4 border-t border-gray-200 dark:border-gray-700 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormGroup>
            <Label>Badge Graphic Alt Text</Label>
            <Input
              type="text"
              name="badgeGraphicAlt"
              value={badgeGraphicAlt}
              onChange={onChange}
              placeholder="e.g. Special badge graphic"
            />
            <FormMessage>Accessibility description for badge graphic visual.</FormMessage>
          </FormGroup>
        </div>
        <div className="space-y-2">
          <FormGroup>
            <Label>Badge Graphic Image</Label>
            <Input
              type="text"
              name="badgeGraphicUrl"
              value={badgeGraphicUrl}
              onChange={onChange}
              placeholder="https://... or /images/badge.png"
            />
          </FormGroup>
          <FormGroup>
            <Label>Upload Badge Graphic File</Label>
            <div className="flex items-center gap-4">
              <Input
                type="file"
                accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp"
                onChange={(e) => onUpload(e, 'badgeGraphicUrl')}
                className="file:pt-1"
              />
              {badgeGraphicUrl && (
                <div className="flex items-center gap-2">
                  <MediaImage
                    src={badgeGraphicUrl}
                    alt={badgeGraphicAlt || 'Badge graphic preview'}
                    className="h-10 max-h-12 w-auto object-contain bg-gray-100 dark:bg-gray-700 rounded p-1"
                  />
                  <span className="text-xs text-gray-500 dark:text-gray-400 break-all">
                    {badgeGraphicUrl}
                  </span>
                </div>
              )}
            </div>
          </FormGroup>
        </div>
      </div>
    </section>
  );
});

interface SeoMetadataSectionProps {
  seoTitle: string;
  seoDescription: string;
  seoKeywords: string;
  faviconUrl: string;
  ogImageUrl: string;
  derivedSeoTitlePreview?: string;
  derivedSeoDescriptionPreview?: string;
  onChange: SettingsFieldChangeHandler;
  onUpload: SettingsFileUploadHandler;
}

export const SeoMetadataSection = React.memo(function SeoMetadataSection({
  seoTitle,
  seoDescription,
  seoKeywords,
  faviconUrl,
  ogImageUrl,
  derivedSeoTitlePreview,
  derivedSeoDescriptionPreview,
  onChange,
  onUpload,
}: SeoMetadataSectionProps) {
  return (
    <section className="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-md space-y-4">
      <h2 className="text-xl font-semibold mb-4">SEO &amp; Metadata</h2>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormGroup>
          <Label>SEO Title</Label>
          <Input required type="text" name="seoTitle" value={seoTitle} onChange={onChange} />
          {derivedSeoTitlePreview && (
            <FormMessage role="none" data-testid="derived-seo-title-preview">
              Auto-updates on save to: {derivedSeoTitlePreview}
            </FormMessage>
          )}
        </FormGroup>
        <FormGroup>
          <Label>SEO Description</Label>
          <Input
            required
            type="text"
            name="seoDescription"
            value={seoDescription}
            onChange={onChange}
          />
          {derivedSeoDescriptionPreview && (
            <FormMessage role="none" data-testid="derived-seo-description-preview">
              Auto-updates on save to: {derivedSeoDescriptionPreview}
            </FormMessage>
          )}
        </FormGroup>
      </div>
      <FormGroup>
        <Label>SEO Keywords</Label>
        <Textarea
          name="seoKeywords"
          value={seoKeywords}
          onChange={onChange}
          rows={3}
          placeholder="{{partner1Name}} and {{partner2Name}}'s wedding..."
        />
        <FormMessage>
          Comma-separated keywords. Insert placeholders like {'{{partner1Name}}'},{' '}
          {'{{partner2Name}}'}, {'{{venueName}}'}, {'{{venueCity}}'}, or {'{{venueState}}'}.
        </FormMessage>
      </FormGroup>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-gray-200 dark:border-gray-700">
        <FormGroup>
          <Label>Favicon (.ico, .png)</Label>
          <div className="flex flex-col space-y-2">
            <Input
              type="file"
              accept=".ico,.png,image/png,image/x-icon"
              onChange={(e) => onUpload(e, 'faviconUrl')}
              className="file:pt-1"
            />
            {faviconUrl && (
              <div className="flex items-center gap-2">
                <MediaImage
                  src={faviconUrl}
                  alt="Favicon preview"
                  className="w-8 h-8 object-contain bg-gray-100 dark:bg-gray-700 rounded"
                />
                <span className="text-xs text-gray-500 dark:text-gray-400 break-all">
                  {faviconUrl}
                </span>
              </div>
            )}
          </div>
        </FormGroup>
        <FormGroup>
          <Label>Social Sharing Image (OG Image)</Label>
          <div className="flex flex-col space-y-2">
            <Input
              type="file"
              accept=".jpg,.jpeg,.png,image/jpeg,image/png"
              onChange={(e) => onUpload(e, 'ogImageUrl')}
              className="file:pt-1"
            />
            {ogImageUrl && (
              <div className="flex items-center gap-2">
                <MediaImage
                  src={ogImageUrl}
                  alt="OG Image preview"
                  className="w-32 h-auto object-contain bg-gray-100 dark:bg-gray-700 rounded"
                />
                <span className="text-xs text-gray-500 dark:text-gray-400 break-all">
                  {ogImageUrl}
                </span>
              </div>
            )}
          </div>
        </FormGroup>
      </div>
    </section>
  );
});
