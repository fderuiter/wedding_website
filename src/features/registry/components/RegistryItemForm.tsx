'use client';
import React, { useContext, useMemo, useState, useRef } from 'react';
import Link from 'next/link';
import { RegistryItem } from '../types';
import { Icon } from '@/components/ui/Icon';
import { Button } from '@/components/ui/Button';
import { RegistryItemBaseSchema } from '../schemas';
import { apiClient } from '@/lib/apiClient';
import { FormGroup, Label, Input, FormMessage, Textarea, Checkbox, Select } from '@/components/ui/forms';
import { ToastContext, type ToastContextValue } from '@/components/ui/ToastProvider';
import { useFormPersist } from '@/hooks/useFormPersist';
import {
  matchPartnerStoreRegistryUrl,
  type ExternalRegistryProvider,
} from '@/utils/externalRegistryPresets';

const FallbackToastContext = React.createContext<ToastContextValue | null>(null);
import { formatCurrency } from '@/utils/intl';
import { useRegistryCapabilities } from '../hooks/useRegistryCapabilities';
import { getItemUnitCounts } from '../lib/registryStatusUtils';

/**
 * Props for the RegistryItemForm component.
 */
interface RegistryItemFormProps {
  /** Specifies whether the form is for adding a new item or editing an existing one. */
  mode: 'add' | 'edit';
  /** Initial values to populate the form fields, used in 'edit' mode. */
  initialValues?: Partial<RegistryItem>;
  /** The function to call when the form is submitted. */
  onSubmit: (values: Partial<RegistryItem>) => Promise<void> | void;
  /** Optional flag to indicate that the form is currently being submitted. */
  isSubmitting?: boolean;
  /** Optional custom label for the submit button. */
  submitLabel?: string;
  /** Optional callback invoked when the user cancels editing or adding an item. */
  onCancel?: () => void;
  /** Optional runtime flag indicating whether the groupGifting module is enabled. */
  groupGiftingEnabled?: boolean;
  /** Optional runtime flag indicating whether Stripe card processing is configured. */
  cardCheckoutEnabled?: boolean;
  /** Optional site-wide default payment handle type fallback. */
  defaultPaymentHandleType?: string | null;
  /** Optional site-wide default payment handle fallback. */
  defaultPaymentHandle?: string | null;
  /** Optional server-side submission error to display inline in the form. */
  submitError?: string | null;
  /** Optional callback to switch to the Store Link tab when a partner store registry URL is detected. */
  onSwitchToStoreLink?: (_prefill: {
    url: string;
    provider: ExternalRegistryProvider;
    name: string;
  }) => void;
}

const defaultValues: Partial<RegistryItem> = {
  itemType: 'PHYSICAL',
  name: '',
  description: '',
  category: '',
  price: 0,
  imageUrl: '',
  vendorUrl: '',
  quantity: 1,
  isGroupGift: false,
  isMostWanted: false,
  displayOrder: 0,
  paymentHandleType: '',
  paymentHandle: '',
};

interface RegistryItemFormPersistedState {
  values: Partial<RegistryItem>;
  scrapeUrl: string;
}

/**
 * @function RegistryItemForm
 * @description A form for adding or editing a registry item. It includes fields for physical items,
 * cash funds, and experience funds, with conditional scraper support for physical products.
 *
 * @param {RegistryItemFormProps} props - The props for the component.
 * @returns {JSX.Element} The rendered registry item form.
 */
const RegistryItemForm: React.FC<RegistryItemFormProps> = ({
  mode,
  initialValues = {},
  onSubmit,
  isSubmitting = false,
  submitLabel,
  onCancel,
  groupGiftingEnabled,
  cardCheckoutEnabled,
  defaultPaymentHandleType,
  defaultPaymentHandle,
  submitError = null,
  onSwitchToStoreLink,
}) => {
  const toastContext = useContext(ToastContext ?? FallbackToastContext);
  const storageKey =
    mode === 'edit' && initialValues?.id
      ? `registry_item_form_edit_${initialValues.id}`
      : 'registry_item_form_add';

  const [formState, setFormState, clearPersistedFormState] = useFormPersist<RegistryItemFormPersistedState>(
    storageKey,
    {
      values: { ...defaultValues, ...initialValues },
      scrapeUrl: '',
    }
  );

  const { values, scrapeUrl } = formState;

  const setValues = (
    val: Partial<RegistryItem> | ((prev: Partial<RegistryItem>) => Partial<RegistryItem>)
  ) => {
    setFormState((prev) => ({
      ...prev,
      values: typeof val === 'function' ? val(prev.values) : val,
    }));
  };

  const setScrapeUrl = (val: string | ((prev: string) => string)) => {
    setFormState((prev) => ({
      ...prev,
      scrapeUrl: typeof val === 'function' ? val(prev.scrapeUrl) : val,
    }));
  };

  const [scrapeLoading, setScrapeLoading] = useState(false);
  const [scrapeError, setScrapeError] = useState<string | null>(null);
  const [scrapeErrorDomain, setScrapeErrorDomain] = useState<'BLOCKED_BY_VENDOR' | 'URL_NOT_FOUND' | 'NETWORK_TIMEOUT' | null>(null);
  const [scrapeWarning, setScrapeWarning] = useState<string | null>(null);
  const [scrapedFaviconUrl, setScrapedFaviconUrl] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const nameInputRef = useRef<HTMLInputElement>(null);
  const categoryInputRef = useRef<HTMLInputElement>(null);
  const priceInputRef = useRef<HTMLInputElement>(null);
  const imageUrlInputRef = useRef<HTMLInputElement>(null);

  const isFund = values.itemType === 'CASH_FUND' || values.itemType === 'EXPERIENCE_FUND';
  const isPayableGroupGift = Boolean(isFund || values.isGroupGift);

  const activeClaimedUnits = React.useMemo(() => {
    if (isFund || initialValues?.isSample || !initialValues) {
      return 0;
    }
    const { claimedUnits } = getItemUnitCounts({
      price: Number(initialValues.price) || 0,
      quantity: Number(initialValues.quantity) || 1,
      amountContributed: Number(initialValues.amountContributed) || 0,
      purchased: Boolean(initialValues.purchased),
      itemType: initialValues.itemType,
      isGroupGift: initialValues.isGroupGift,
      contributors: initialValues.contributors,
    });
    return claimedUnits;
  }, [initialValues, isFund]);

  const numericQuantity = Math.floor(Number(values.quantity));
  const quantityBelowClaimedError =
    !isFund &&
    !initialValues?.isSample &&
    activeClaimedUnits > 0 &&
    Number.isFinite(numericQuantity) &&
    numericQuantity < activeClaimedUnits
      ? `Quantity cannot be lower than the ${activeClaimedUnits} already claimed ${activeClaimedUnits === 1 ? 'unit' : 'units'}.`
      : null;

  const activeDollarOnlyContributedCents = React.useMemo(() => {
    const contributors = initialValues?.contributors;
    if (Array.isArray(contributors) && contributors.length > 0) {
      return contributors.reduce((sum, contributor) => {
        const status = String(contributor?.status || 'CONFIRMED').toUpperCase();
        if (status !== 'RESERVED' && status !== 'CONFIRMED') return sum;
        if (
          typeof contributor?.unitCount === 'number' &&
          Number.isInteger(contributor.unitCount) &&
          contributor.unitCount > 0
        ) {
          return sum;
        }
        const grossCents = Math.max(0, Math.round((Number(contributor?.amount) || 0) * 100));
        const refundedCents = Math.max(
          0,
          Math.round((Number(contributor?.refundedAmount) || 0) * 100)
        );
        return sum + Math.max(0, grossCents - refundedCents);
      }, 0);
    }
    return Math.max(0, Math.round((Number(initialValues?.amountContributed) || 0) * 100));
  }, [initialValues?.amountContributed, initialValues?.contributors]);

  const numericPrice = Number(values.price);
  const unitPriceCents = Number.isFinite(numericPrice) ? Math.round(numericPrice * 100) : 0;
  const hasFractionalActiveContributions =
    !isFund &&
    !initialValues?.isSample &&
    activeDollarOnlyContributedCents > 0 &&
    (unitPriceCents <= 0 || activeDollarOnlyContributedCents % unitPriceCents !== 0);
  const groupGiftGuardrailMessage = hasFractionalActiveContributions
    ? `Cannot disable group gifting while partial contributions (${formatCurrency(activeDollarOnlyContributedCents / 100)}) do not match whole item units (${formatCurrency(numericPrice > 0 ? numericPrice : 0)} each). Keep group gifting enabled, adjust the unit price to divide evenly into ${formatCurrency(activeDollarOnlyContributedCents / 100)}, or reset claims from the Registry Dashboard first.`
    : null;
  const {
    groupGiftingEnabled: detectedGroupGiftingEnabled,
    cardCheckoutEnabled: detectedCardCheckoutEnabled,
    defaultPaymentHandleType: detectedDefaultPaymentHandleType,
    defaultPaymentHandle: detectedDefaultPaymentHandle,
    isCapabilitiesLoading,
  } = useRegistryCapabilities({
    enabled:
      (cardCheckoutEnabled === undefined ||
        defaultPaymentHandle === undefined ||
        groupGiftingEnabled === undefined) &&
      isPayableGroupGift,
  });
  const effectiveGroupGiftingEnabled =
    groupGiftingEnabled !== undefined
      ? groupGiftingEnabled
      : isCapabilitiesLoading
        ? undefined
        : detectedGroupGiftingEnabled;
  const effectiveCardCheckoutEnabled =
    cardCheckoutEnabled !== undefined
      ? cardCheckoutEnabled
      : isCapabilitiesLoading
        ? undefined
        : detectedCardCheckoutEnabled;
  const effectiveDefaultHandle =
    defaultPaymentHandle !== undefined
      ? defaultPaymentHandle
      : isCapabilitiesLoading
        ? null
        : detectedDefaultPaymentHandle;
  const effectiveDefaultHandleType =
    defaultPaymentHandleType !== undefined
      ? defaultPaymentHandleType
      : isCapabilitiesLoading
        ? null
        : detectedDefaultPaymentHandleType;

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value, type } = e.target;
    const checked = (e.target as HTMLInputElement).checked;

    setValues((prev) => {
      const updated = {
        ...prev,
        [name]: type === 'checkbox' ? checked : value,
      };

      if (name === 'itemType') {
        const newItemType = value as 'PHYSICAL' | 'CASH_FUND' | 'EXPERIENCE_FUND';
        if (newItemType === 'CASH_FUND' || newItemType === 'EXPERIENCE_FUND') {
          updated.isGroupGift = true;
          updated.quantity = 1;
          if (!updated.category || updated.category === 'Uncategorized') {
            updated.category = newItemType === 'CASH_FUND' ? 'Cash Fund' : 'Honeymoon & Experiences';
          }
        }
      }

      return updated;
    });
  };

  const handleApplyFallbackImage = (imgUrl: string) => {
    setValues((prev) => ({ ...prev, imageUrl: imgUrl }));
    setScrapeWarning(null);

    setTimeout(() => {
      if (!values.name) {
        nameInputRef.current?.focus();
      } else if (!values.category) {
        categoryInputRef.current?.focus();
      } else if (values.price === undefined || values.price === null || values.price === 0) {
        priceInputRef.current?.focus();
      }
    }, 50);
  };

  const handleScrape = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (isFund) return; // Bypass scraper for cash or experience funds

    if (mode === 'edit') {
      const hasExistingDetails = Boolean(
        (values.name && values.name.trim()) ||
          (typeof values.price === 'number' && values.price > 0) ||
          (typeof values.price === 'string' && Number(values.price) > 0) ||
          (values.category && values.category.trim()) ||
          (values.description && values.description.trim()) ||
          (values.imageUrl && values.imageUrl.trim()) ||
          (values.image as { url?: string } | null | undefined)?.url
      );

      if (hasExistingDetails) {
        const overwritePrompt =
          'Importing from this product URL will overwrite existing item details (name, price, description, or image). Continue?';
        const confirmed =
          typeof toastContext?.confirm === 'function'
            ? await toastContext.confirm(overwritePrompt)
            : typeof window !== 'undefined' && typeof window.confirm === 'function'
              ? window.confirm(overwritePrompt)
              : true;
        if (!confirmed) {
          return;
        }
      }
    }

    setScrapeLoading(true);
    setScrapeError(null);
    setScrapeErrorDomain(null);
    setScrapeWarning(null);
    setScrapedFaviconUrl(null);

    try {
      const data = await apiClient.post('/api/registry/scrape', { url: scrapeUrl });
      
      setValues((prev) => ({
        ...prev,
        ...data,
        name: data.name ?? prev.name ?? '',
        description: data.description ?? prev.description ?? '',
        imageUrl: data.imageUrl ?? prev.imageUrl ?? '',
        imageAlt: data.imageAlt ?? prev.imageAlt ?? '',
        vendorUrl: data.vendorUrl ?? prev.vendorUrl ?? scrapeUrl ?? '',
        quantity: data.quantity ?? prev.quantity ?? 1,
      }));

      if (data.faviconUrl) {
        setScrapedFaviconUrl(data.faviconUrl);
      }

      if (!data.imageUrl) {
        setScrapeWarning('Product image was not found on the retailer website. You can apply a default placeholder image or site favicon below.');
      }

      // Move focus to first empty field
      setTimeout(() => {
        if (!data.name) {
          nameInputRef.current?.focus();
        } else if (!data.category) {
          categoryInputRef.current?.focus();
        } else if (data.price === undefined || data.price === null || data.price === 0) {
          priceInputRef.current?.focus();
        } else if (!data.imageUrl) {
          imageUrlInputRef.current?.focus();
        }
      }, 50);

    } catch (err: unknown) {
      let domain: 'BLOCKED_BY_VENDOR' | 'URL_NOT_FOUND' | 'NETWORK_TIMEOUT' | null = null;
      let message = 'An unknown error occurred during scraping.';

      if (err && typeof err === 'object') {
        const apiErr = err as any;
        message = apiErr.message || message;
        domain = apiErr.data?.details?.errorDomain || apiErr.details?.errorDomain || null;
      }

      if (!domain) {
        if (message.includes('BLOCKED_BY_VENDOR')) domain = 'BLOCKED_BY_VENDOR';
        else if (message.includes('URL_NOT_FOUND')) domain = 'URL_NOT_FOUND';
        else if (message.includes('NETWORK_TIMEOUT')) domain = 'NETWORK_TIMEOUT';
      }

      setScrapeErrorDomain(domain);

      let friendlyMessage = message;
      if (domain === 'BLOCKED_BY_VENDOR') {
        const lowerUrl = scrapeUrl.toLowerCase();
        if (lowerUrl.includes('costco.com')) {
          friendlyMessage = 'Costco blocks automated product imports. Please enter item details manually below.';
        } else if (lowerUrl.includes('target.com')) {
          friendlyMessage = 'Target blocks automated product imports. Please enter item details manually below.';
        } else if (lowerUrl.includes('amazon.com')) {
          friendlyMessage = 'Amazon restricted access to this item. Please enter item details manually below.';
        } else {
          friendlyMessage = 'This retailer website blocked automated scraping. Please enter item details manually below.';
        }
      } else if (domain === 'URL_NOT_FOUND') {
        friendlyMessage = 'The product page could not be found (404). Please verify the URL or enter details manually.';
      } else if (domain === 'NETWORK_TIMEOUT') {
        friendlyMessage = 'The retailer website took too long to respond or experienced a network error. Please try again or enter details manually.';
      }

      setScrapeError(friendlyMessage);

      setValues((prev) => ({
        ...prev,
        vendorUrl: prev.vendorUrl && prev.vendorUrl.trim() !== '' ? prev.vendorUrl : (scrapeUrl || ''),
      }));

      // Focus on Item Name input so user can enter details manually
      setTimeout(() => {
        nameInputRef.current?.focus();
      }, 50);
    } finally {
      setScrapeLoading(false);
    }
  };

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError(null);

    const currentItemType = values.itemType || 'PHYSICAL';
    const fundType = currentItemType === 'CASH_FUND' || currentItemType === 'EXPERIENCE_FUND';
    const groupGiftEnabled = fundType ? true : !!values.isGroupGift;

    const dataToValidate = {
      ...values,
      itemType: currentItemType,
      quantity: fundType ? 1 : (values.quantity ?? 1),
      isGroupGift: groupGiftEnabled,
      isMostWanted: !!values.isMostWanted,
      displayOrder: values.displayOrder ? Number(values.displayOrder) : 0,
      vendorUrl: fundType ? (values.vendorUrl || undefined) : values.vendorUrl,
      paymentHandleType: groupGiftEnabled ? (values.paymentHandleType || undefined) : undefined,
      paymentHandle: groupGiftEnabled ? (values.paymentHandle || undefined) : undefined,
    };

    const parseResult = RegistryItemBaseSchema.safeParse(dataToValidate);
    if (!parseResult.success) {
      setFormError(parseResult.error.issues[0]?.message || 'Invalid form input.');
      return;
    }

    if (quantityBelowClaimedError) {
      setFormError(quantityBelowClaimedError);
      return;
    }

    if (hasFractionalActiveContributions && !groupGiftEnabled && groupGiftGuardrailMessage) {
      setFormError(groupGiftGuardrailMessage);
      return;
    }

    try {
      await onSubmit(parseResult.data as Partial<RegistryItem>);
      clearPersistedFormState();
    } catch (err: unknown) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : typeof err === 'object' && err !== null && 'message' in err
            ? String((err as { message?: unknown }).message || 'Failed to save item.')
            : 'Failed to save item.';
      setFormError(message);
    }
  };

  const handleResetDraft = () => {
    setFormState({
      values: { ...defaultValues, ...initialValues },
      scrapeUrl: '',
    });
    setFormError(null);
    setScrapeError(null);
    setScrapeErrorDomain(null);
    setScrapeWarning(null);
    setScrapedFaviconUrl(null);
    clearPersistedFormState();
  };

  const handleCancel = () => {
    clearPersistedFormState();
    onCancel?.();
  };

  const matchedStoreRegistry = useMemo(
    () => matchPartnerStoreRegistryUrl(scrapeUrl),
    [scrapeUrl]
  );

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-2 gap-4" data-testid="form">
      <FormGroup className="col-span-1 md:col-span-2">
        <Label>Item Type <span className="text-red-700 dark:text-red-400">*</span></Label>
        <Select
          name="itemType"
          value={values.itemType || 'PHYSICAL'}
          onChange={handleChange}
          required
        >
          <option value="PHYSICAL">Physical Item</option>
          <option value="CASH_FUND">Cash Fund</option>
          <option value="EXPERIENCE_FUND">Experience Fund</option>
        </Select>
      </FormGroup>

      {!isFund && (
        <div className="col-span-1 md:col-span-2 mb-2">
          <FormGroup state={scrapeError ? 'error' : scrapeWarning ? 'warning' : 'default'}>
            <Label>Import from Product URL:</Label>
            <div className="flex gap-2 mt-1">
              <Input
                type="url"
                name="scrapeUrl"
                value={scrapeUrl}
                onChange={e => setScrapeUrl(e.target.value)}
                placeholder="https://..."
                className="flex-1"
                disabled={scrapeLoading}
              />
              <Button
                type="button"
                variant="primary"
                onClick={handleScrape}
                className="flex items-center justify-center"
                disabled={scrapeLoading || !scrapeUrl}
                aria-busy={scrapeLoading}
              >
                {scrapeLoading ? (
                  <>
                    <Icon name="Loader2" className="animate-spin mr-2 h-4 w-4" />
                    Importing...
                  </>
                ) : (
                  'Import'
                )}
              </Button>
            </div>
            {matchedStoreRegistry && onSwitchToStoreLink && (
              <div
                data-testid="store-link-handoff-banner"
                className="mt-2 p-3 rounded-md bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-100 text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
              >
                <p className="text-xs leading-relaxed">
                  This looks like a partner store registry link ({matchedStoreRegistry.label}). Link it directly under{' '}
                  <span className="font-semibold">Store Link</span> without product scraping.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="switch-to-store-link-button"
                  onClick={() =>
                    onSwitchToStoreLink({
                      url: matchedStoreRegistry.normalizedUrl,
                      provider: matchedStoreRegistry.provider,
                      name: matchedStoreRegistry.defaultTitle,
                    })
                  }
                  className="shrink-0"
                >
                  Switch to Store Link
                </Button>
              </div>
            )}
            {scrapeError && (
              <div className="mt-2 p-3 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 text-sm flex flex-col gap-1" data-testid="scrape-error-banner" data-error-domain={scrapeErrorDomain || undefined}>
                <div className="font-semibold flex items-center gap-1.5">
                  <Icon name="AlertTriangle" className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>Import Guidance:</span>
                </div>
                <FormMessage>{scrapeError}</FormMessage>
              </div>
            )}
            {scrapeWarning && (
              <div className="mt-2 p-3 rounded-md bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-800 dark:text-blue-300 text-sm flex flex-col gap-2" data-testid="scrape-warning-banner">
                <div className="font-semibold flex items-center gap-1.5">
                  <Icon name="Info" className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
                  <span>Missing Image Metadata</span>
                </div>
                <p className="text-xs text-blue-700 dark:text-blue-300">{scrapeWarning}</p>
                <div className="flex flex-wrap gap-2 mt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleApplyFallbackImage('/images/placeholder.png')}
                    data-testid="btn-apply-placeholder-image"
                  >
                    Use Default Image
                  </Button>
                  {scrapedFaviconUrl && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleApplyFallbackImage(scrapedFaviconUrl)}
                      data-testid="btn-apply-favicon-image"
                    >
                      Use Site Favicon
                    </Button>
                  )}
                </div>
              </div>
            )}
          </FormGroup>
        </div>
      )}

      <FormGroup>
        <Label>Item Name <span className="text-red-700 dark:text-red-400">*</span></Label>
        <Input ref={nameInputRef} type="text" name="name" value={values.name || ''} onChange={handleChange} required aria-required="true" />
      </FormGroup>

      <FormGroup>
        <Label>Category <span className="text-red-700 dark:text-red-400">*</span></Label>
        <Input ref={categoryInputRef} type="text" name="category" value={values.category || ''} onChange={handleChange} required aria-required="true" />
      </FormGroup>

      <FormGroup>
        <Label>{isFund ? 'Target Goal Amount ($)' : 'Price ($)'} <span className="text-red-700 dark:text-red-400">*</span></Label>
        <Input ref={priceInputRef} type="number" name="price" value={values.price ?? ''} onChange={handleChange} step="0.01" required aria-required="true" />
      </FormGroup>

      {!isFund && (
        <FormGroup state={quantityBelowClaimedError ? 'error' : 'default'}>
          <Label>Quantity <span className="text-red-700 dark:text-red-400">*</span></Label>
          <Input
            type="number"
            name="quantity"
            value={values.quantity ?? 1}
            onChange={handleChange}
            min={Math.max(1, activeClaimedUnits)}
            required
            aria-required="true"
          />
          {quantityBelowClaimedError && (
            <div
              role="alert"
              data-testid="quantity-floor-error"
              className="mt-1.5 text-xs text-red-700 dark:text-red-300 font-medium"
            >
              {quantityBelowClaimedError}
            </div>
          )}
        </FormGroup>
      )}

      {isPayableGroupGift && (
        <>
          <FormGroup>
            <Label>Payment Service / Handle Type:</Label>
            <Select
              name="paymentHandleType"
              value={values.paymentHandleType || ''}
              onChange={handleChange}
            >
              <option value="">Select Payment Service...</option>
              <option value="Venmo">Venmo</option>
              <option value="PayPal">PayPal</option>
              <option value="Cash App">Cash App</option>
              <option value="Zelle">Zelle</option>
              <option value="Custom">Custom / Other</option>
            </Select>
          </FormGroup>

          <FormGroup>
            <Label>Payment Handle / Username:</Label>
            <Input
              type="text"
              name="paymentHandle"
              value={values.paymentHandle || ''}
              onChange={handleChange}
              placeholder={
                effectiveDefaultHandle
                  ? `Leave blank to use default (${effectiveDefaultHandle})`
                  : 'e.g. @couple-username or paypal.me/handle'
              }
            />
            {!(values.paymentHandle && values.paymentHandle.trim()) &&
              effectiveDefaultHandle &&
              effectiveDefaultHandle.trim() && (
              <p
                data-testid="default-payment-handle-hint"
                className="text-xs text-gray-500 dark:text-gray-400 mt-1"
              >
                Uses site-wide default handle (
                {effectiveDefaultHandleType ? `${effectiveDefaultHandleType}: ` : ''}
                {effectiveDefaultHandle.trim()}) when left blank.
              </p>
            )}
          </FormGroup>

          {effectiveGroupGiftingEnabled === false && (
            <div
              role="alert"
              data-testid="group-gifting-disabled-form-warning"
              className="col-span-1 md:col-span-2 p-3.5 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100 text-sm"
            >
              <div className="font-semibold flex items-center gap-1.5 mb-1">
                <Icon name="AlertTriangle" className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Group Gifting Is Currently Disabled</span>
              </div>
              <p className="text-xs leading-relaxed">
                {isFund
                  ? 'You can still save this cash/experience fund, but it will remain hidden from guests while Group Gifting is disabled.'
                  : 'You can still save this physical item with Group Gifting checked, but guests will see it as a standard single-buyer gift (without partial contributions or payment handles) while Group Gifting is disabled.'}{' '}
                Enable Group Gifting in{' '}
                <Link
                  href="/admin/dashboard/settings"
                  className="font-semibold underline hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                >
                  Site Settings
                </Link>{' '}
                to make group gifting and funds live for guests.
              </p>
            </div>
          )}

          {effectiveGroupGiftingEnabled !== false &&
            effectiveCardCheckoutEnabled === false &&
            !(values.paymentHandle && values.paymentHandle.trim()) &&
            !(effectiveDefaultHandle && effectiveDefaultHandle.trim()) && (
            <div
              role="alert"
              data-testid="unconfigured-fund-form-warning"
              className="col-span-1 md:col-span-2 p-3.5 rounded-md bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100 text-sm"
            >
              <div className="font-semibold flex items-center gap-1.5 mb-1">
                <Icon name="AlertTriangle" className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Guest Checkout Will Be Disabled</span>
              </div>
              <p className="text-xs leading-relaxed">
                Online card processing is not configured on this site, and no item or default direct transfer handle is configured. Provide a payment handle (Venmo, PayPal, Cash App, Zelle, or custom), set a site-wide default handle in Settings, or configure Stripe card credentials so guests can contribute to this {isFund ? 'fund' : 'group gift'}.
              </p>
            </div>
          )}
        </>
      )}

      <FormGroup>
        <div className="flex items-center justify-between mb-1">
          <Label>Image URL:</Label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => handleApplyFallbackImage('/images/placeholder.png')}
            className="text-xs text-primary font-normal p-0 h-auto underline hover:bg-transparent"
            data-testid="btn-quick-placeholder"
          >
            Use Default Image
          </Button>
        </div>
        <Input ref={imageUrlInputRef} type="url" name="imageUrl" value={values.imageUrl || (values.image as any)?.url || ''} onChange={handleChange} placeholder="https://..." />
      </FormGroup>

      <FormGroup>
        <Label>Image Alt Text:</Label>
        <Input type="text" name="imageAlt" value={values.imageAlt || (values.image as any)?.altText || ''} onChange={handleChange} placeholder="A descriptive text for screen readers..." disabled={!!(values.imageDecorative || (values.image as any)?.isDecorative)} />
      </FormGroup>

      <FormGroup>
        <div className="flex items-center mt-8">
          <Checkbox name="imageDecorative" checked={values.imageDecorative || (values.image as any)?.isDecorative || false} onChange={handleChange} />
          <Label className="ml-2 font-normal">Decorative (no alt text)</Label>
        </div>
      </FormGroup>

      {!isFund && (
        <FormGroup>
          <Label>Vendor/Product URL:</Label>
          <Input type="url" name="vendorUrl" value={values.vendorUrl || ''} onChange={handleChange} placeholder="https://..." />
        </FormGroup>
      )}

      <FormGroup className="col-span-1 md:col-span-2">
        <Label>Description:</Label>
        <Textarea name="description" value={values.description || ''} onChange={handleChange} rows={3} />
      </FormGroup>

      {!isFund && (
        <FormGroup
          className="col-span-1 md:col-span-2"
          state={hasFractionalActiveContributions && !values.isGroupGift ? 'error' : 'default'}
        >
          <div className="flex items-center">
            <Checkbox name="isGroupGift" checked={!!values.isGroupGift} onChange={handleChange} />
            <Label className="ml-2 font-normal">Allow Group Gifting?</Label>
          </div>
          {hasFractionalActiveContributions && values.isGroupGift && (
            <p
              data-testid="group-gift-lock-hint"
              className="mt-1.5 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5"
            >
              <Icon name="Lock" className="h-3.5 w-3.5 shrink-0" />
              <span>
                Group mode is required while partial contributions (
                {formatCurrency(activeDollarOnlyContributedCents / 100)}) do not divide evenly into{' '}
                {formatCurrency(numericPrice > 0 ? numericPrice : 0)} units. Adjust the unit price
                or reset claims from the Registry Dashboard before disabling.
              </span>
            </p>
          )}
          {hasFractionalActiveContributions && !values.isGroupGift && groupGiftGuardrailMessage && (
            <div
              role="alert"
              data-testid="group-gift-guardrail-error"
              className="mt-2 p-3 rounded-md bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 text-red-800 dark:text-red-200 text-xs leading-relaxed"
            >
              {groupGiftGuardrailMessage}
            </div>
          )}
        </FormGroup>
      )}

      <FormGroup>
        <div className="flex items-center mt-2">
          <Checkbox name="isMostWanted" checked={!!values.isMostWanted} onChange={handleChange} />
          <Label className="ml-2 font-normal">Mark as Most Wanted</Label>
        </div>
      </FormGroup>

      <FormGroup>
        <Label>Display Position / Order</Label>
        <Input type="number" name="displayOrder" value={values.displayOrder ?? 0} onChange={handleChange} min={0} />
      </FormGroup>

      <div className="col-span-1 md:col-span-2 mt-4">
        {(formError || submitError) && (
          <FormGroup state="error">
            <FormMessage>{formError || submitError}</FormMessage>
          </FormGroup>
        )}
        <div className="mt-2 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-3">
          {onCancel || isSubmitting ? (
            <Button
              type="button"
              variant="ghost"
              onClick={handleCancel}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
          ) : (
            <Link
              href="/admin/dashboard/registry"
              onClick={clearPersistedFormState}
              className="inline-flex items-center justify-center rounded-md px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800 transition-colors"
            >
              Cancel
            </Link>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={handleResetDraft}
            disabled={isSubmitting}
          >
            Reset Draft
          </Button>
          <Button
            type="submit"
            variant="primary"
            className="flex-1 sm:flex-initial flex items-center justify-center"
            disabled={isSubmitting}
            aria-busy={isSubmitting}
          >
            {isSubmitting && <Icon name="Loader2" className="animate-spin mr-2 h-4 w-4" />}
            {submitLabel || (mode === 'add' ? 'Add Item' : 'Save Changes')}
          </Button>
        </div>
      </div>
    </form>
  );
};

export default RegistryItemForm;
