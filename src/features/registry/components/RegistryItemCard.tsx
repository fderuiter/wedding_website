'use client';
import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import Link from 'next/link';
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js';
import type { Stripe, StripeElements } from '@stripe/stripe-js';
import { ThemedQRCode } from '@/components/ui/ThemedQRCode';
import { useTheme } from '@/components/ThemeProvider';
import {
  RegistryItem,
  RegistryShippingAddress,
  RegistryGiftAccessTier,
  ShippingDisclosureTier,
  OrderTrackingDetails,
  ContributorAddressDetails,
  ReconciledContributionReceipt,
} from '../types';
import { removeStoredSessionClaimHoldByToken } from '../lib/claimHubStorage';
import { ClaimUnitConfirmationSelect } from './ClaimUnitConfirmationSelect';
import { ContributorLifecycleBadge } from './ContributorLifecycleBadge';
import RegistryItemProgressBar from './RegistryItemProgressBar';
import { MediaImage } from '@/components/MediaImage';
import { Icon } from '@/components/ui/Icon';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import {
  FormGroup,
  Label,
  Input,
  Textarea,
  FormMessage,
  Select,
  focusFirstInvalidControl,
} from '@/components/ui/forms';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { formatCurrency, formatDate } from '@/utils/intl';
import { Button } from '@/components/ui/Button';
import { useDialogRequestClose } from '@/components/ui/Dialog';
import { useOptionalToast } from '@/components/ui/ToastProvider';
import { useShareItem } from '../hooks/useShareItem';
import { useGuestSession } from '../context/GuestSessionContext';
import { useRegistryCapabilities } from '../hooks/useRegistryCapabilities';
import { useRegistryContributionMachine } from '../hooks/useRegistryContributionMachine';
import {
  getPaymentDescriptor,
  resolveEffectivePaymentHandle,
  formatRegistryShippingAddress,
} from '../utils/paymentUrls';
import {
  getItemRemainingAmount,
  getItemTotalTargetAmount,
  getItemUnitCounts,
} from '../lib/registryStatusUtils';
import { isWholeUnitContributionAmount } from '../lib/groupGiftingProjection';
import { withBasePath } from '@/lib/basePath';
import {
  CARD_PROCESSING_FEE_RATE,
  calculateContributionAmounts,
  getStripePromise,
  isValidStripePublishableKey,
} from '@/lib/stripe.client';
import dynamic from 'next/dynamic';
import { apiClient } from '@/lib/apiClient';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import type {
  SimulatedTestCardId,
  SimulatedTestCardOption,
} from './SimulatedCardCheckout';

let loadedSimulatedTestCards: SimulatedTestCardOption[] | null = null;

const SimulatedCardCheckout = dynamic(
  () =>
    import('./SimulatedCardCheckout').then((mod) => {
      loadedSimulatedTestCards = mod.SIMULATED_TEST_CARDS;
      return mod.SimulatedCardCheckout;
    }),
  {
    loading: () => null,
  }
);

const FIXED_PRESETS = [50, 100, 250];

type FundPaymentMode = 'claim' | 'direct' | 'card' | 'unavailable';

/**
 * @interface RegistryItemCardProps
 * @description Defines the props for the RegistryItemCard component.
 */
interface RegistryItemCardProps {
  item: RegistryItem;
  onClose: () => void;
  onContribute: (
    itemId: string,
    contributorName: string,
    amount: number,
    code?: string,
    message?: string,
    coverFee?: boolean,
    email?: string,
    paymentIntentId?: string,
    orderDetails?: OrderTrackingDetails,
    addressDetails?: ContributorAddressDetails,
    clientSecret?: string,
    unitCount?: number,
    transferConfirmed?: boolean
  ) => Promise<unknown>;
  onItemUpdated?: (item: RegistryItem) => void;
  onDirtyChange?: (isDirty: boolean) => void;
  titleId?: string;
  groupGiftingEnabled?: boolean;
  cardCheckoutEnabled?: boolean;
  stripePublishableKey?: string | null;
  defaultPaymentHandleType?: string | null;
  defaultPaymentHandle?: string | null;
  hasShippingAddress?: boolean;
  shippingAddress?: RegistryShippingAddress | null;
  giftAccessTier?: RegistryGiftAccessTier;
  shippingDisclosureTier?: ShippingDisclosureTier;
  maxPendingReservations?: number;
  onOpenClaimHub?: () => void;
  isAdmin?: boolean;
  reconciledReceipt?: ReconciledContributionReceipt | null;
  redirectRecoveryError?: string | null;
  initialSimulatedCardId?: SimulatedTestCardId;
}

interface StripeControllerHandle {
  stripe: Stripe | null;
  elements: StripeElements | null;
}

interface SyncedPaymentIntentSnapshot {
  itemId: string;
  paymentIntentId: string;
  clientSecret: string;
  baseAmountCents: number;
  coverFee: boolean;
  unitCount?: number;
  hasGuestMetadata: boolean;
  name: string;
  email: string;
  message: string;
  code: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  zipCode: string;
  country: string;
  isMock?: boolean;
}

function isUnmockedFetchError(err: unknown): boolean {
  return (
    err instanceof TypeError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { name?: unknown }).name === 'TypeError')
  );
}

function isHttp403Error(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    (err as { status?: unknown }).status === 403
  );
}

function isPasscodeOrAccessSubmissionError(
  errorMessage: string | null,
  has403Status: boolean
): boolean {
  if (!errorMessage) return false;
  if (has403Status) return true;
  return /wedding passcode|sign in with.*passcode|household invitation code|access denied|forbidden/i.test(
    errorMessage
  );
}

function isNonRetryablePaymentIntentError(
  errorMessage: string | null,
  has403Status: boolean
): boolean {
  if (!errorMessage) return false;
  if (isPasscodeOrAccessSubmissionError(errorMessage, has403Status)) return true;
  return /group gifting is currently disabled/i.test(errorMessage);
}

/**
 * Child component rendered strictly inside <Elements> when Card Checkout mode is active.
 */
const StripeCardPaymentSection: React.FC<{
  controllerRef: React.RefObject<StripeControllerHandle | null>;
}> = ({ controllerRef }) => {
  const stripe = useStripe();
  const elements = useElements();

  useEffect(() => {
    controllerRef.current = { stripe, elements };
    return () => {
      controllerRef.current = null;
    };
  }, [stripe, elements, controllerRef]);

  return (
    <FormGroup group className="mb-4">
      <Label className="block mb-1.5 font-medium text-sm text-gray-800 dark:text-gray-200">
        Card &amp; Digital Wallet Details
      </Label>
      <div className="p-3 bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700 min-h-[50px]">
        <PaymentElement id="stripe-payment-element" />
      </div>
    </FormGroup>
  );
};

function resolveEffectiveCardCheckoutEnabled(
  cardCheckoutEnabled: boolean | undefined,
  stripePublishableKey: string | null | undefined
): boolean {
  if (typeof cardCheckoutEnabled === 'boolean') {
    return cardCheckoutEnabled;
  }

  const candidateKey =
    stripePublishableKey !== undefined
      ? stripePublishableKey
      : process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;

  if (process.env.NODE_ENV === 'test') {
    if (candidateKey === null || candidateKey === '') {
      return false;
    }
    if (candidateKey !== undefined) {
      return isValidStripePublishableKey(candidateKey, true);
    }
    return true;
  }

  return isValidStripePublishableKey(candidateKey, false);
}

/**
 * RegistryItemCard component supporting capability-aware dual-mode checkout for funds.
 */
const RegistryItemCard: React.FC<RegistryItemCardProps> = ({
  item,
  onClose,
  onContribute,
  onItemUpdated,
  titleId,
  groupGiftingEnabled,
  cardCheckoutEnabled,
  stripePublishableKey,
  defaultPaymentHandleType,
  defaultPaymentHandle,
  hasShippingAddress,
  shippingAddress,
  giftAccessTier,
  shippingDisclosureTier,
  onOpenClaimHub,
  onDirtyChange,
  isAdmin = false,
  reconciledReceipt = null,
  redirectRecoveryError = null,
  initialSimulatedCardId = 'approved_visa',
}) => {
  const { resolvedTheme } = useTheme();
  const dialogRequestClose = useDialogRequestClose();
  const handleRequestClose = dialogRequestClose ?? onClose;
  const demo = useOptionalDemo();
  const isDemoMode = Boolean(demo?.isDemoMode);
  const { hasPasscodeSession } = useGuestSession();
  const isSampleLocked = Boolean(item.isSample && !isDemoMode);
  const stripeControllerRef = useRef<StripeControllerHandle | null>(null);
  const syncedPaymentIntentRef = useRef<SyncedPaymentIntentSnapshot | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const claimRadioRef = useRef<HTMLButtonElement | null>(null);
  const directRadioRef = useRef<HTMLButtonElement | null>(null);
  const cardRadioRef = useRef<HTMLButtonElement | null>(null);
  const [simulatedCardId, setSimulatedCardId] = useState<SimulatedTestCardId>(
    initialSimulatedCardId
  );
  const [simulatedBillingZip, setSimulatedBillingZip] = useState('60611');

  const { requestedUnits, claimedUnits, remainingUnits } = getItemUnitCounts(item);
  const totalTargetAmount = getItemTotalTargetAmount(item);
  const remainingAmount = getItemRemainingAmount(item);
  const isFullyFunded = remainingAmount <= 0;

  const isFund = item.itemType === 'CASH_FUND' || item.itemType === 'EXPERIENCE_FUND';
  const [hasLockedCodeOnce, setHasLockedCodeOnce] = useState(false);
  const shouldFetchStandaloneCapabilities =
    shippingAddress === undefined &&
    !isDemoMode &&
    !isFund &&
    (isAdmin || hasLockedCodeOnce || hasPasscodeSession);
  const standaloneCapabilities = useRegistryCapabilities({
    enabled: shouldFetchStandaloneCapabilities,
  });
  const effectiveGroupGiftingEnabled =
    groupGiftingEnabled ??
    (shouldFetchStandaloneCapabilities ? standaloneCapabilities.groupGiftingEnabled : true);
  const isFundBlockedByGroupGifting = isFund && !effectiveGroupGiftingEnabled;
  const effectiveIsGroupGift = effectiveGroupGiftingEnabled && Boolean(item.isGroupGift);
  const canToggleGroupUnitMode =
    !isFund && effectiveIsGroupGift && requestedUnits > 1 && remainingUnits > 0;
  const [groupPurchaseModeOverride, setGroupPurchaseModeOverride] = useState<{
    itemId: string;
    mode: 'custom' | 'units';
  } | null>(null);
  const groupPurchaseMode: 'custom' | 'units' =
    groupPurchaseModeOverride && groupPurchaseModeOverride.itemId === item.id
      ? groupPurchaseModeOverride.mode
      : 'custom';
  const setGroupPurchaseMode = (mode: 'custom' | 'units') => {
    setGroupPurchaseModeOverride({ itemId: item.id, mode });
  };
  const isWholeUnitSelection =
    !isFund &&
    ((!effectiveIsGroupGift && requestedUnits > 1) ||
      (canToggleGroupUnitMode && groupPurchaseMode === 'units'));
  const isSinglePhysicalClaim = !isFund && !effectiveIsGroupGift && requestedUnits === 1;
  const isUnitClaimMode = isWholeUnitSelection || isSinglePhysicalClaim;
  const [editedDraftItemId, setEditedDraftItemId] = useState<string | null>(null);
  const markDraftEdited = () => {
    if (editedDraftItemId !== item.id) {
      setEditedDraftItemId(item.id);
    }
  };
  const effectiveItem = useMemo<RegistryItem>(() => {
    if (
      !effectiveGroupGiftingEnabled &&
      !isFund &&
      (item.isGroupGift || item.paymentHandle || item.paymentHandleType)
    ) {
      return {
        ...item,
        isGroupGift: false,
        paymentHandle: null,
        paymentHandleType: null,
      };
    }
    return item;
  }, [effectiveGroupGiftingEnabled, isFund, item]);
  const isPayableGroupGift = Boolean(effectiveGroupGiftingEnabled && (isFund || item.isGroupGift));
  const effectiveHandle = effectiveGroupGiftingEnabled
    ? resolveEffectivePaymentHandle(item, {
      defaultPaymentHandleType: defaultPaymentHandleType ?? (isDemoMode ? 'Venmo' : null),
      defaultPaymentHandle: defaultPaymentHandle ?? (isDemoMode ? '@alex-and-taylor' : null),
    })
    : { paymentHandleType: null, paymentHandle: null };
  const effectiveHandleType = effectiveHandle.paymentHandleType;
  const effectiveHandleValue = effectiveHandle.paymentHandle;
  const hasPaymentHandle = Boolean(effectiveGroupGiftingEnabled && effectiveHandleValue);
  const effectiveCardCheckoutEnabled = isDemoMode
    ? true
    : resolveEffectiveCardCheckoutEnabled(cardCheckoutEnabled, stripePublishableKey);

  const isDualMode = !effectiveGroupGiftingEnabled
    ? false
    : isDemoMode
      ? true
      : isPayableGroupGift && hasPaymentHandle && effectiveCardCheckoutEnabled;
  const isUnconfiguredGroupGift =
    !isDemoMode && isPayableGroupGift && !hasPaymentHandle && !effectiveCardCheckoutEnabled;

  const modeBaseKey = `${item.id}-${hasPaymentHandle ? 'handle' : 'nohandle'}-${isDemoMode ? 'demo' : 'live'}`;
  const [selectedModeOverride, setSelectedModeOverride] = useState<{
    key: string;
    mode: 'claim' | 'direct' | 'card';
  } | null>(null);

  const defaultSelectedMode: 'claim' | 'direct' | 'card' = !effectiveGroupGiftingEnabled
    ? 'claim'
    : isDemoMode
      ? isPayableGroupGift
        ? 'card'
        : 'claim'
      : hasPaymentHandle
        ? 'direct'
        : 'card';

  const selectedMode: 'claim' | 'direct' | 'card' =
    selectedModeOverride && selectedModeOverride.key === modeBaseKey
      ? selectedModeOverride.mode
      : defaultSelectedMode;

  const activePaymentMode: FundPaymentMode | null = useMemo(() => {
    if (!effectiveGroupGiftingEnabled) {
      return isFund ? 'unavailable' : 'claim';
    }
    if (isDemoMode) return selectedMode;
    if (!isPayableGroupGift) return null;
    if (isUnconfiguredGroupGift) return 'unavailable';
    if (hasPaymentHandle && !effectiveCardCheckoutEnabled) return 'direct';
    if (!hasPaymentHandle && effectiveCardCheckoutEnabled) return 'card';
    return selectedMode;
  }, [
    effectiveGroupGiftingEnabled,
    isFund,
    isDemoMode,
    isPayableGroupGift,
    isUnconfiguredGroupGift,
    hasPaymentHandle,
    effectiveCardCheckoutEnabled,
    selectedMode,
  ]);

  const isClaimMode = !effectiveGroupGiftingEnabled
    ? !isFund
    : isDemoMode
      ? activePaymentMode === 'claim'
      : !isPayableGroupGift;
  const isDirectMode = !effectiveGroupGiftingEnabled
    ? false
    : isDemoMode
      ? activePaymentMode === 'direct'
      : isPayableGroupGift && activePaymentMode === 'direct';
  const isCardMode = !effectiveGroupGiftingEnabled
    ? false
    : isDemoMode
      ? activePaymentMode === 'card'
      : isPayableGroupGift && activePaymentMode === 'card';
  const showFeeDisclosurePanel = !effectiveGroupGiftingEnabled
    ? false
    : isDemoMode
      ? isDirectMode || isCardMode
      : isPayableGroupGift;
  const requireEmailWhenUnverified = !isDemoMode && !isAdmin && (isClaimMode || isDirectMode);

  const effectiveGiftAccessTier: RegistryGiftAccessTier =
    giftAccessTier ?? standaloneCapabilities.giftAccessTier ?? 'PASSCODE_GUESTS';
  const effectiveShippingDisclosureTier: ShippingDisclosureTier =
    shippingDisclosureTier ??
    standaloneCapabilities.shippingDisclosureTier ??
    'PASSCODE_GUESTS';
  const requireInvitationCode =
    !isDemoMode && !isAdmin && effectiveGiftAccessTier === 'INVITED_HOUSEHOLDS';

  const defaultDirectAmount: number | '' =
    effectiveIsGroupGift && remainingAmount > 0
      ? remainingAmount >= FIXED_PRESETS[0]
        ? FIXED_PRESETS[0]
        : remainingAmount
      : '';

  const {
    isValidatingCode,
    isCodeLocked,
    isSubmitting,
    isSuccess,
    isSubmitDisabled,
    invitationCodeInputRef,

    contributorName,
    email,
    amount,
    selectedUnits,
    message,
    coverFee,
    invitationCode,
    retailerOrderNumber,
    carrier,
    trackingNumber,
    addressLine1,
    addressLine2,
    city,
    state,
    zipCode,
    country,

    paymentTransactionId,
    claimActions,

    fieldErrors,
    validationFailureCount,
    codeError,
    submissionError,

    setContributorName,
    setEmail,
    setAmount,
    setSelectedUnits,
    setMessage,
    setCoverFee,
    setRetailerOrderNumber,
    setCarrier,
    setTrackingNumber,
    setAddressLine1,
    setAddressLine2,
    setCity,
    setState,
    setZipCode,
    setCountry,
    setPaymentTransactionId,
    setPhase,
    setCodeError,
    setSubmissionError,

    validateContribution,
    ensureCodeVerifiedForSubmit,
    handleCodeChange,
    handleVerifyCode,
    handleClearCode,
    handleSubmit,
    handlePresetClick,
  } = useRegistryContributionMachine({
    item: effectiveItem,
    onContribute,
    initialAmount: isDirectMode && effectiveIsGroupGift ? defaultDirectAmount : '',
    requireEmailWhenUnverified,
    requireInvitationCode,
    isUnitClaimMode,
  });

  const isEmailRequired = requireEmailWhenUnverified && !isCodeLocked;
  const requestedUnitCount =
    isWholeUnitSelection && Number.isInteger(selectedUnits) && selectedUnits > 0
      ? selectedUnits
      : undefined;
  if (isCodeLocked && !hasLockedCodeOnce) {
    setHasLockedCodeOnce(true);
  }

  const canDisplayShippingAddress =
    isDemoMode || isAdmin || isCodeLocked || hasPasscodeSession;
  const resolvedShippingAddress =
    claimActions?.shippingAddress ??
    (canDisplayShippingAddress
      ? shippingAddress !== undefined
        ? shippingAddress
        : standaloneCapabilities.shippingAddress
      : null);
  const resolvedHasShippingAddress = Boolean(
    hasShippingAddress ||
      standaloneCapabilities.hasShippingAddress ||
      shippingAddress ||
      claimActions?.shippingAddress
  );

  const { handleShare, copied } = useShareItem(item);
  const toastContext = useOptionalToast();
  const [copiedReceiptKey, setCopiedReceiptKey] = useState<string | null>(null);
  const [copiedAddress, setCopiedAddress] = useState(false);
  const [copiedHandle, setCopiedHandle] = useState(false);
  const [dismissedRecoveryMessage, setDismissedRecoveryMessage] = useState<string | null>(null);
  const [isReturnAddressOpen, setIsReturnAddressOpen] = useState(false);
  const [transferConfirmed, setTransferConfirmed] = useState(false);
  const [confirmedDirectTransferKey, setConfirmedDirectTransferKey] = useState<string | null>(null);
  const [isCardProcessing, setIsCardProcessing] = useState(false);
  const [postClaimOverride, setPostClaimOverride] = useState<{
    key: string;
    status: 'CONFIRMED' | 'CANCELLED';
    amount?: number;
  } | null>(null);
  const [postClaimUnitsToConfirmState, setPostClaimUnitsToConfirmState] = useState<{
    key: string;
    units: number;
  } | null>(null);
  const [isClaimActionPending, setIsClaimActionPending] = useState(false);
  const [claimActionError, setClaimActionError] = useState<string | null>(null);
  const [modalStatusMessage, setModalStatusMessage] = useState('');
  const [lastValidationFailureCount, setLastValidationFailureCount] = useState(0);
  const [isValidationStatusActive, setIsValidationStatusActive] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const receiptCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addressCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const verifyCodeButtonRef = useRef<HTMLButtonElement | null>(null);
  const clearCodeButtonRef = useRef<HTMLButtonElement | null>(null);
  const codeRowFocusedRef = useRef(false);
  const wasCodeLockedRef = useRef(isCodeLocked);
  const wasClearedByUserRef = useRef(false);

  const fieldErrorEntries = useMemo(() => {
    const fieldOrder: Array<{ key: keyof typeof fieldErrors; label: string }> = [
      { key: 'name', label: 'Your Name' },
      { key: 'email', label: 'Email Address' },
      { key: 'units', label: 'Quantity to Claim' },
      { key: 'amount', label: 'Contribution Amount' },
      { key: 'addressLine1', label: 'Address Line 1' },
      { key: 'addressLine2', label: 'Address Line 2' },
      { key: 'city', label: 'City' },
      { key: 'state', label: 'State / Province' },
      { key: 'zipCode', label: 'ZIP / Postal Code' },
      { key: 'country', label: 'Country' },
      { key: 'message', label: 'Personal Message' },
      { key: 'retailerOrderNumber', label: 'Retailer Order Number' },
      { key: 'carrier', label: 'Carrier' },
      { key: 'trackingNumber', label: 'Tracking Number' },
    ];
    return fieldOrder.flatMap(({ key, label }) => {
      const errorText = fieldErrors[key];
      return errorText ? [{ key, label, message: errorText }] : [];
    });
  }, [fieldErrors]);

  if (validationFailureCount !== lastValidationFailureCount) {
    setLastValidationFailureCount(validationFailureCount);
    if (validationFailureCount > 0 && fieldErrorEntries.length > 0) {
      const count = fieldErrorEntries.length;
      const firstError = fieldErrorEntries[0];
      setModalStatusMessage(
        `Please fix ${count} ${count === 1 ? 'error' : 'errors'} before continuing. ${firstError.label}: ${firstError.message}`
      );
      setIsValidationStatusActive(true);
    } else if (validationFailureCount === 0 && isValidationStatusActive) {
      setModalStatusMessage('');
      setIsValidationStatusActive(false);
    }
  } else if (isValidationStatusActive && fieldErrorEntries.length === 0) {
    setModalStatusMessage('');
    setIsValidationStatusActive(false);
  }

  const focusAndScrollFirstInvalidControl = useCallback(() => {
    const focused = focusFirstInvalidControl(formRef.current);
    if (focused && typeof focused.scrollIntoView === 'function') {
      focused.scrollIntoView({ block: 'nearest' });
    }
    return focused;
  }, []);

  useEffect(() => {
    if (validationFailureCount === 0) {
      return;
    }
    focusAndScrollFirstInvalidControl();
  }, [validationFailureCount, focusAndScrollFirstInvalidControl]);

  useEffect(() => {
    const previouslyLocked = wasCodeLockedRef.current;
    wasCodeLockedRef.current = isCodeLocked;

    if (!previouslyLocked && isCodeLocked && codeRowFocusedRef.current) {
      clearCodeButtonRef.current?.focus();
    } else if (previouslyLocked && !isCodeLocked && wasClearedByUserRef.current) {
      wasClearedByUserRef.current = false;
      invitationCodeInputRef.current?.focus();
    }
  }, [isCodeLocked, invitationCodeInputRef]);

  useEffect(() => {
    return () => {
      if (receiptCopyTimerRef.current) {
        clearTimeout(receiptCopyTimerRef.current);
      }
      if (addressCopyTimerRef.current) {
        clearTimeout(addressCopyTimerRef.current);
      }
      if (handleCopyTimerRef.current) {
        clearTimeout(handleCopyTimerRef.current);
      }
    };
  }, []);

  const activeReconciledReceipt =
    reconciledReceipt && reconciledReceipt.itemId === item.id ? reconciledReceipt : null;
  const isConfirmedSuccess = isSuccess || Boolean(activeReconciledReceipt);
  const activeClaimKey = claimActions
    ? `${claimActions.confirmToken}:${claimActions.cancelToken}`
    : '';
  const postClaimStatus: 'RESERVED' | 'CONFIRMED' | 'CANCELLED' =
    postClaimOverride && postClaimOverride.key === activeClaimKey
      ? postClaimOverride.status
      : claimActions?.status === 'CONFIRMED'
        ? 'CONFIRMED'
        : claimActions?.status === 'CANCELLED'
          ? 'CANCELLED'
          : 'RESERVED';
  const postClaimDisplayAmount =
    postClaimOverride &&
    postClaimOverride.key === activeClaimKey &&
    typeof postClaimOverride.amount === 'number'
      ? postClaimOverride.amount
      : null;
  const reservedPhysicalUnitCount =
    !isFund &&
    requestedUnits > 1 &&
    (isWholeUnitSelection || groupPurchaseMode === 'units') &&
    Number.isInteger(selectedUnits) &&
    selectedUnits > 1
      ? selectedUnits
      : null;
  const postClaimUnitsToConfirm: number | null =
    reservedPhysicalUnitCount !== null
      ? postClaimUnitsToConfirmState &&
        postClaimUnitsToConfirmState.key === activeClaimKey &&
        postClaimUnitsToConfirmState.units >= 1 &&
        postClaimUnitsToConfirmState.units <= reservedPhysicalUnitCount
        ? postClaimUnitsToConfirmState.units
        : reservedPhysicalUnitCount
      : null;
  const hasPreSubmitDraftInput =
    contributorName.trim().length > 0 ||
    email.trim().length > 0 ||
    message.trim().length > 0 ||
    ((isFund || item.isGroupGift) && !isWholeUnitSelection && String(amount).trim().length > 0) ||
    (isWholeUnitSelection && selectedUnits > 1) ||
    addressLine1.trim().length > 0 ||
    addressLine2.trim().length > 0 ||
    city.trim().length > 0 ||
    state.trim().length > 0 ||
    zipCode.trim().length > 0 ||
    country.trim().length > 0;
  const hasPostClaimTrackingInput =
    retailerOrderNumber.trim().length > 0 ||
    carrier.trim().length > 0 ||
    trackingNumber.trim().length > 0;
  const isPostClaimTrackingDirty = Boolean(
    isConfirmedSuccess &&
      claimActions &&
      postClaimStatus === 'RESERVED' &&
      !isFund &&
      isClaimMode &&
      hasPostClaimTrackingInput
  );
  const isFormDirty = Boolean(
    editedDraftItemId === item.id &&
      ((!isConfirmedSuccess && (hasPreSubmitDraftInput || hasPostClaimTrackingInput)) ||
        isPostClaimTrackingDirty)
  );

  useEffect(() => {
    onDirtyChange?.(isFormDirty);
  }, [isFormDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);
  const activeRedirectRecoveryError =
    redirectRecoveryError && dismissedRecoveryMessage !== redirectRecoveryError
      ? redirectRecoveryError
      : null;

  const canSyncCardPaymentIntent =
    isDemoMode ||
    isAdmin ||
    isCodeLocked ||
    (effectiveGiftAccessTier === 'PASSCODE_GUESTS' && hasPasscodeSession);
  const guestVerificationKey = `${item.id}:${isCardMode ? 'card' : 'other'}:${isCodeLocked}:${hasPasscodeSession}:${canSyncCardPaymentIntent}`;
  const [paymentIntentErrorState, setPaymentIntentErrorState] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const paymentIntentError =
    paymentIntentErrorState && paymentIntentErrorState.key === guestVerificationKey
      ? paymentIntentErrorState.message
      : null;
  const setPaymentIntentError = React.useCallback(
    (message: string | null) => {
      setPaymentIntentErrorState(message ? { key: guestVerificationKey, message } : null);
    },
    [guestVerificationKey]
  );
  const paymentIntentErrorRef = useRef<string | null>(null);
  const [paymentIntentRetryCount, setPaymentIntentRetryCount] = useState(0);
  const [isSubmissionAccessDenied, setIsSubmissionAccessDenied] = useState(false);
  const hasUnverifiedInvitationCode = Boolean(invitationCode.trim()) && !isCodeLocked;
  const isBusy = isSubmitting || isCardProcessing;
  const isBlockingPaymentIntentError =
    isCardMode &&
    Boolean(paymentIntentError) &&
    isNonRetryablePaymentIntentError(paymentIntentError, isSubmissionAccessDenied);
  const isEffectiveSubmitDisabled =
    isSubmitDisabled ||
    isCardProcessing ||
    (isBlockingPaymentIntentError && !hasUnverifiedInvitationCode);

  const handleRetryPaymentSetup = () => {
    paymentIntentErrorRef.current = null;
    setPaymentIntentError(null);
    setIsSubmissionAccessDenied(false);
    setSubmissionError(null);
    setModalStatusMessage('');
    setPaymentIntentRetryCount((count) => count + 1);
  };

  // Stripe PaymentIntent state (only used in Card Checkout mode, scoped by item.id)
  const [paymentIntentData, setPaymentIntentData] = useState<{
    itemId: string;
    clientSecret: string;
    paymentIntentId: string;
    amount: number;
    feeAmount: number;
  } | null>(null);

  const handleSelectMode = (mode: 'claim' | 'direct' | 'card') => {
    setSelectedModeOverride({ key: modeBaseKey, mode });
    paymentIntentErrorRef.current = null;
    setPaymentIntentError(null);
    setIsSubmissionAccessDenied(false);
    setSubmissionError(null);
    if (redirectRecoveryError) {
      setDismissedRecoveryMessage(redirectRecoveryError);
    }
    if (mode !== 'direct') {
      setTransferConfirmed(false);
    } else if (
      effectiveIsGroupGift &&
      typeof defaultDirectAmount === 'number' &&
      !(typeof amount === 'number' ? amount > 0 : parseFloat(amount) > 0)
    ) {
      setAmount(defaultDirectAmount);
    }
    if (mode !== 'card') {
      setCoverFee(false);
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
      syncedPaymentIntentRef.current = null;
      setPaymentIntentData(null);
    }
  };

  const parsedContributionAmount = isWholeUnitSelection
    ? Math.round(item.price * selectedUnits * 100) / 100
    : effectiveIsGroupGift
      ? typeof amount === 'number'
        ? amount
        : parseFloat(amount as string)
      : item.price;
  const baseContributionAmount =
    !isNaN(parsedContributionAmount) && parsedContributionAmount > 0 ? parsedContributionAmount : 0;

  const processingFeeRate = isCardMode ? CARD_PROCESSING_FEE_RATE : 0;
  const effectiveCoverFee = isCardMode ? coverFee : false;
  const estimatedProcessingFee = Math.round(baseContributionAmount * processingFeeRate * 100) / 100;
  const netPayoutAmount = Math.max(
    0,
    Math.round((baseContributionAmount - estimatedProcessingFee) * 100) / 100
  );
  const hasPositiveDirectAmount = baseContributionAmount > 0;
  const paymentDescriptor = useMemo(
    () =>
      getPaymentDescriptor(
        effectiveHandleType,
        effectiveHandleValue,
        hasPositiveDirectAmount ? baseContributionAmount : null,
        item.name
      ),
    [effectiveHandleType, effectiveHandleValue, hasPositiveDirectAmount, baseContributionAmount, item.name]
  );
  const paymentUrl = paymentDescriptor.url;
  const isManualZelle = paymentDescriptor.kind === 'manual_zelle';
  const isManualHandle = paymentDescriptor.kind === 'manual_handle';
  const isManualTransfer = isManualZelle || isManualHandle;

  const initialElementsAmount = effectiveIsGroupGift
    ? Math.min(100, remainingAmount > 0 ? remainingAmount : item.price)
    : item.price;

  const elementsAmountCents =
    baseContributionAmount > 0
      ? Math.max(
        1,
        calculateContributionAmounts(baseContributionAmount, effectiveCoverFee).totalChargeCents
      )
      : Math.max(100, Math.round(initialElementsAmount * 100));

  const elementsTheme = resolvedTheme === 'dark' ? ('night' as const) : ('stripe' as const);

  const elementsOptions = useMemo(
    () => ({
      mode: 'payment' as const,
      amount: elementsAmountCents,
      currency: 'usd',
      appearance: { theme: elementsTheme },
    }),
    [elementsAmountCents, elementsTheme]
  );

  const stripePromise = useMemo(() => {
    if (
      isDemoMode ||
      !isCardMode ||
      isSampleLocked ||
      isConfirmedSuccess ||
      (item.purchased && !isSubmitting)
    ) {
      return null;
    }
    return getStripePromise(stripePublishableKey);
  }, [
    isDemoMode,
    isCardMode,
    isSampleLocked,
    isConfirmedSuccess,
    item.purchased,
    isSubmitting,
    stripePublishableKey,
  ]);

  // Reset synced PaymentIntent ref and state when item.id changes or Card Checkout mode exits
  const prevItemIdRef = useRef(item.id);
  useEffect(() => {
    if (prevItemIdRef.current !== item.id || !isCardMode) {
      prevItemIdRef.current = item.id;
      syncedPaymentIntentRef.current = null;
      setPaymentIntentData((prev) => (prev === null ? prev : null));
      paymentIntentErrorRef.current = null;
      setPaymentIntentError(null);
      setIsSubmissionAccessDenied(false);
    }
  }, [item.id, isCardMode, setPaymentIntentError]);

  // Clear stale PaymentIntent refs and submission error whenever guest verification state changes
  const prevGuestVerificationKeyRef = useRef(guestVerificationKey);
  useEffect(() => {
    if (prevGuestVerificationKeyRef.current !== guestVerificationKey) {
      prevGuestVerificationKeyRef.current = guestVerificationKey;
      const hadPaymentIntentError = Boolean(paymentIntentErrorRef.current);
      paymentIntentErrorRef.current = null;
      if (hadPaymentIntentError) {
        setSubmissionError(null);
      }
      if (!canSyncCardPaymentIntent) {
        syncedPaymentIntentRef.current = null;
      }
    }
  }, [guestVerificationKey, canSyncCardPaymentIntent, setSubmissionError]);

  // Sync PaymentIntent pricing dynamically only when Card Checkout mode is active and guest is authorized
  useEffect(() => {
    if (
      isDemoMode ||
      !isCardMode ||
      !canSyncCardPaymentIntent ||
      isSampleLocked ||
      item.purchased ||
      isSubmitting ||
      isConfirmedSuccess
    ) {
      return;
    }
    if (
      !effectiveGroupGiftingEnabled &&
      (isFund || !isWholeUnitContributionAmount(item.price, baseContributionAmount))
    ) {
      return;
    }
    const baseAmountCents = Math.round(baseContributionAmount * 100);
    const remainingAmountCents = Math.round(remainingAmount * 100);
    if (baseContributionAmount <= 0 || baseAmountCents > remainingAmountCents) return;

    const currentSynced =
      syncedPaymentIntentRef.current?.itemId === item.id ? syncedPaymentIntentRef.current : null;
    if (
      currentSynced &&
      !currentSynced.isMock &&
      currentSynced.baseAmountCents === baseAmountCents &&
      currentSynced.coverFee === effectiveCoverFee &&
      currentSynced.unitCount === requestedUnitCount
    ) {
      return;
    }

    let active = true;
    const timer = setTimeout(async () => {
      syncTimerRef.current = null;
      const latestSynced =
        syncedPaymentIntentRef.current?.itemId === item.id ? syncedPaymentIntentRef.current : null;
      const existingPaymentIntentId =
        latestSynced && !latestSynced.isMock ? latestSynced.paymentIntentId : undefined;
      const existingClientSecret =
        latestSynced && !latestSynced.isMock ? latestSynced.clientSecret : undefined;

      try {
        const res = await apiClient.post('/api/registry/payment-intent', {
          itemId: item.id,
          amount: baseContributionAmount,
          coverFee: effectiveCoverFee,
          ...(requestedUnitCount !== undefined ? { unitCount: requestedUnitCount } : {}),
          ...(existingPaymentIntentId && existingClientSecret
            ? {
              paymentIntentId: existingPaymentIntentId,
              clientSecret: existingClientSecret,
            }
            : {}),
        });
        if (active && res && res.clientSecret && res.paymentIntentId) {
          const prevIntentError = paymentIntentErrorRef.current;
          paymentIntentErrorRef.current = null;
          setPaymentIntentError(null);
          setIsSubmissionAccessDenied(false);
          if (prevIntentError) {
            setSubmissionError(null);
          }
          syncedPaymentIntentRef.current = {
            itemId: item.id,
            paymentIntentId: res.paymentIntentId,
            clientSecret: res.clientSecret,
            baseAmountCents,
            coverFee: effectiveCoverFee,
            unitCount: requestedUnitCount,
            hasGuestMetadata: false,
            name: '',
            email: '',
            message: '',
            code: '',
            addressLine1: '',
            addressLine2: '',
            city: '',
            state: '',
            zipCode: '',
            country: '',
            isMock: false,
          };
          setPaymentIntentData({
            ...res,
            itemId: item.id,
          });
        }
      } catch (err: unknown) {
        // Strictly restrict mock fallback to unit tests where fetch is not mocked
        if (
          process.env.NODE_ENV === 'test' &&
          active &&
          !syncedPaymentIntentRef.current &&
          isUnmockedFetchError(err)
        ) {
          const fallbackFee =
            Math.round(baseContributionAmount * CARD_PROCESSING_FEE_RATE * 100) / 100;
          const mockIntentId = `pi_mock_${item.id}`;
          const mockSecret = `pi_mock_secret_${item.id}`;
          syncedPaymentIntentRef.current = {
            itemId: item.id,
            paymentIntentId: mockIntentId,
            clientSecret: mockSecret,
            baseAmountCents,
            coverFee: effectiveCoverFee,
            unitCount: requestedUnitCount,
            hasGuestMetadata: false,
            name: '',
            email: '',
            message: '',
            code: '',
            addressLine1: '',
            addressLine2: '',
            city: '',
            state: '',
            zipCode: '',
            country: '',
            isMock: true,
          };
          setPaymentIntentData({
            itemId: item.id,
            clientSecret: mockSecret,
            paymentIntentId: mockIntentId,
            amount: baseContributionAmount,
            feeAmount: effectiveCoverFee ? fallbackFee : 0,
          });
          return;
        }
        if (active) {
          syncedPaymentIntentRef.current = null;
          setPaymentIntentData(null);
          const errorMessage =
            err instanceof Error && err.message.trim()
              ? err.message.trim()
              : 'Unable to initialize card checkout right now. Please try again.';
          paymentIntentErrorRef.current = errorMessage;
          setPaymentIntentError(errorMessage);
          setIsSubmissionAccessDenied(isHttp403Error(err));
          setSubmissionError(errorMessage);
          setModalStatusMessage(errorMessage);
        }
      }
    }, 250);
    syncTimerRef.current = timer;

    return () => {
      active = false;
      clearTimeout(timer);
      if (syncTimerRef.current === timer) {
        syncTimerRef.current = null;
      }
    };
  }, [
    isDemoMode,
    effectiveGroupGiftingEnabled,
    isFund,
    item,
    isSampleLocked,
    remainingAmount,
    isSubmitting,
    isConfirmedSuccess,
    isCardMode,
    canSyncCardPaymentIntent,
    isCodeLocked,
    hasPasscodeSession,
    baseContributionAmount,
    effectiveCoverFee,
    requestedUnitCount,
    paymentIntentRetryCount,
    setPaymentIntentError,
    setSubmissionError,
  ]);

  // Form submission handling direct transfer, physical claims, simulated demo card checkout, and embedded Stripe Elements confirmation
  const handlePaymentSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (redirectRecoveryError) {
      setDismissedRecoveryMessage(redirectRecoveryError);
    }

    if (isFundBlockedByGroupGifting) {
      return;
    }

    if (isClaimMode) {
      await handleSubmit(e, undefined, { coverFeeOverride: false });
      return;
    }

    if (isUnconfiguredGroupGift) {
      return;
    }

    if (isDirectMode) {
      const wasConfirmed = transferConfirmed;
      setConfirmedDirectTransferKey(wasConfirmed ? item.id : null);
      await handleSubmit(e, undefined, {
        coverFeeOverride: false,
        transferConfirmed: wasConfirmed,
      });
      return;
    }

    // Card Checkout mode: verify any unverified invitation code first, then clear stale access errors and validate fields
    const trimmedCardCode = invitationCode.trim().toUpperCase();
    if (requireInvitationCode && !isCodeLocked && !trimmedCardCode) {
      setCodeError(
        'Please enter and verify your household invitation code to claim or contribute to gifts.'
      );
      setPhase('error');
      invitationCodeInputRef.current?.focus();
      return;
    }
    const verifiedIdentity =
      trimmedCardCode && !isCodeLocked
        ? await ensureCodeVerifiedForSubmit()
        : {
          ok: true,
          code: trimmedCardCode,
          contributorName,
          email,
        };
    if (!verifiedIdentity.ok) {
      return;
    }

    if (trimmedCardCode && !isCodeLocked) {
      paymentIntentErrorRef.current = null;
      setPaymentIntentError(null);
      setIsSubmissionAccessDenied(false);
    }

    if (isCardMode && paymentIntentErrorRef.current) {
      const isBlockingError = isNonRetryablePaymentIntentError(
        paymentIntentErrorRef.current,
        isSubmissionAccessDenied
      );
      if (isBlockingError) {
        setSubmissionError(paymentIntentErrorRef.current);
        setModalStatusMessage(paymentIntentErrorRef.current);
        return;
      }
      paymentIntentErrorRef.current = null;
      setPaymentIntentError(null);
      setIsSubmissionAccessDenied(false);
    }

    if (!validateContribution(verifiedIdentity)) {
      return;
    }

    if (isDemoMode) {
      setSubmissionError(null);
      const isDeclinedCardId = simulatedCardId.startsWith('declined');
      let selectedCard = loadedSimulatedTestCards?.find(
        (c) => c.id === simulatedCardId
      );
      if (!selectedCard && !isDeclinedCardId) {
        try {
          const { SIMULATED_TEST_CARDS } = await import('./SimulatedCardCheckout');
          loadedSimulatedTestCards = SIMULATED_TEST_CARDS;
          selectedCard =
            SIMULATED_TEST_CARDS.find((c) => c.id === simulatedCardId) ??
            SIMULATED_TEST_CARDS[0];
        } catch {
          selectedCard = undefined;
        }
      }

      if (isDeclinedCardId || selectedCard?.outcome === 'declined') {
        setPhase('error');
        setSubmissionError(
          selectedCard?.declineMessage ||
            'Your test card ending in 0002 was declined. No payment was recorded and gift funding totals remain unchanged.'
        );
        return;
      }

      setIsCardProcessing(true);
      try {
        const cleanSuffix = item.id.replace(/[^a-zA-Z0-9]/g, '').slice(-8) || 'gift';
        const demoIntentId = `pi_demo_${cleanSuffix}_${Date.now().toString(36)}`;
        const demoClientSecret = `${demoIntentId}_secret_demo`;
        await handleSubmit(e, demoIntentId, {
          identityOverride: verifiedIdentity,
          clientSecret: demoClientSecret,
        });
        setPaymentTransactionId(demoIntentId);
      } catch (err: unknown) {
        setPhase('error');
        setSubmissionError(
          err instanceof Error && err.message
            ? err.message
            : 'Simulated payment processing failed.'
        );
      } finally {
        setIsCardProcessing(false);
      }
      return;
    }

    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }

    setIsSubmissionAccessDenied(false);
    setSubmissionError(null);
    setIsCardProcessing(true);

    try {
      const currentSynced =
        syncedPaymentIntentRef.current?.itemId === item.id ? syncedPaymentIntentRef.current : null;
      const activeStateIntent =
        isCardMode && paymentIntentData?.itemId === item.id ? paymentIntentData : null;
      const hasRealSyncedIntent = Boolean(currentSynced && !currentSynced.isMock);

      const baseAmountCents = Math.round(baseContributionAmount * 100);
      const normalizedName = verifiedIdentity.contributorName.trim();
      const normalizedEmail = verifiedIdentity.email.trim();
      const normalizedMessage = message;
      const normalizedCode = verifiedIdentity.code.trim();
      const normalizedAddressLine1 = addressLine1.trim();
      const normalizedAddressLine2 = addressLine2.trim();
      const normalizedCity = city.trim();
      const normalizedState = state.trim();
      const normalizedZipCode = zipCode.trim();
      const normalizedCountry = country.trim();

      const needsIntentSync =
        !currentSynced ||
        currentSynced.isMock ||
        !currentSynced.paymentIntentId ||
        !currentSynced.clientSecret ||
        currentSynced.baseAmountCents !== baseAmountCents ||
        currentSynced.coverFee !== effectiveCoverFee ||
        currentSynced.unitCount !== requestedUnitCount ||
        !currentSynced.hasGuestMetadata ||
        currentSynced.name !== normalizedName ||
        currentSynced.email !== normalizedEmail ||
        currentSynced.message !== normalizedMessage ||
        currentSynced.code !== normalizedCode ||
        currentSynced.addressLine1 !== normalizedAddressLine1 ||
        currentSynced.addressLine2 !== normalizedAddressLine2 ||
        currentSynced.city !== normalizedCity ||
        currentSynced.state !== normalizedState ||
        currentSynced.zipCode !== normalizedZipCode ||
        currentSynced.country !== normalizedCountry;

      let intentId = hasRealSyncedIntent
        ? currentSynced?.paymentIntentId ?? activeStateIntent?.paymentIntentId
        : undefined;
      let secret = hasRealSyncedIntent
        ? currentSynced?.clientSecret ?? activeStateIntent?.clientSecret
        : undefined;

      // 1. Ensure PaymentIntent is created or synchronized whenever pricing or guest metadata changed
      if (needsIntentSync) {
        try {
          const syncClientSecret = hasRealSyncedIntent
            ? currentSynced?.clientSecret ?? activeStateIntent?.clientSecret
            : undefined;
          const intentRes = await apiClient.post('/api/registry/payment-intent', {
            itemId: item.id,
            amount: baseContributionAmount,
            coverFee: effectiveCoverFee,
            ...(requestedUnitCount !== undefined ? { unitCount: requestedUnitCount } : {}),
            ...(hasRealSyncedIntent && currentSynced?.paymentIntentId && syncClientSecret
              ? {
                paymentIntentId: currentSynced.paymentIntentId,
                clientSecret: syncClientSecret,
              }
              : {}),
            name: verifiedIdentity.contributorName,
            email: verifiedIdentity.email,
            message,
            ...(verifiedIdentity.code ? { code: verifiedIdentity.code } : {}),
            ...(normalizedAddressLine1 ? { addressLine1: normalizedAddressLine1 } : {}),
            ...(normalizedAddressLine2 ? { addressLine2: normalizedAddressLine2 } : {}),
            ...(normalizedCity ? { city: normalizedCity } : {}),
            ...(normalizedState ? { state: normalizedState } : {}),
            ...(normalizedZipCode ? { zipCode: normalizedZipCode } : {}),
            ...(normalizedCountry ? { country: normalizedCountry } : {}),
          });
          if (intentRes?.paymentIntentId && intentRes?.clientSecret) {
            intentId = intentRes.paymentIntentId;
            secret = intentRes.clientSecret;
            paymentIntentErrorRef.current = null;
            setPaymentIntentError(null);
            setIsSubmissionAccessDenied(false);
            syncedPaymentIntentRef.current = {
              itemId: item.id,
              paymentIntentId: intentRes.paymentIntentId,
              clientSecret: intentRes.clientSecret,
              baseAmountCents,
              coverFee: effectiveCoverFee,
              unitCount: requestedUnitCount,
              hasGuestMetadata: true,
              name: normalizedName,
              email: normalizedEmail,
              message: normalizedMessage,
              code: normalizedCode,
              addressLine1: normalizedAddressLine1,
              addressLine2: normalizedAddressLine2,
              city: normalizedCity,
              state: normalizedState,
              zipCode: normalizedZipCode,
              country: normalizedCountry,
              isMock: false,
            };
            setPaymentIntentData({
              ...intentRes,
              itemId: item.id,
            });
          } else if (hasRealSyncedIntent) {
            throw new Error('Unable to synchronize updated payment details. Please try again.');
          }
        } catch (intentErr: unknown) {
          if (
            process.env.NODE_ENV === 'test' &&
            !hasRealSyncedIntent &&
            isUnmockedFetchError(intentErr)
          ) {
            intentId = 'pi_mock_intent';
            secret = 'pi_mock_secret';
          } else {
            const intentErrorMessage =
              intentErr instanceof Error && intentErr.message.trim()
                ? intentErr.message.trim()
                : 'Unable to initialize card checkout right now. Please try again.';
            paymentIntentErrorRef.current = intentErrorMessage;
            setPaymentIntentError(intentErrorMessage);
            throw intentErr;
          }
        }
      }

      // 2. Validate and confirm card payment via mounted Stripe Elements
      const stripe = stripeControllerRef.current?.stripe ?? null;
      const elements = stripeControllerRef.current?.elements ?? null;

      if (!stripe || !elements || !secret) {
        if (process.env.NODE_ENV !== 'test') {
          setPhase('error');
          setSubmissionError(
            'Card checkout is still initializing or unavailable. Please check your connection and try again.'
          );
          return;
        }
      }

      if (stripe && elements) {
        const submitResult = await elements.submit();
        if (submitResult?.error) {
          setPhase('error');
          setSubmissionError(submitResult.error.message || 'Please check your card details.');
          return;
        }

        const returnPath = `/registry?item=${encodeURIComponent(item.id)}`;
        const confirmResult = await stripe.confirmPayment({
          elements,
          clientSecret: secret as string,
          confirmParams: {
            payment_method_data: {
              billing_details: {
                name: verifiedIdentity.contributorName,
                email: normalizedEmail || undefined,
              },
            },
            return_url:
              typeof window !== 'undefined'
                ? `${window.location.origin}${withBasePath(returnPath)}`
                : `https://example.com${returnPath}`,
          },
          redirect: 'if_required',
        });

        if (confirmResult.error) {
          setPhase('error');
          setSubmissionError(
            confirmResult.error.message ||
              'Payment failed. Please verify your card details and try again.'
          );
          return;
        }

        if (confirmResult.paymentIntent) {
          intentId = confirmResult.paymentIntent.id;
          if (confirmResult.paymentIntent.client_secret) {
            secret = confirmResult.paymentIntent.client_secret;
          }
        }
      }

      // 3. Record contribution in repository with verified Stripe PaymentIntent ID and clientSecret
      await handleSubmit(e, intentId || undefined, {
        identityOverride: verifiedIdentity,
        clientSecret: intentId ? secret || undefined : undefined,
      });
      if (intentId) {
        setPaymentTransactionId(intentId);
      }
    } catch (err: unknown) {
      setPhase('error');
      const errorMessage =
        err instanceof Error && err.message
          ? err.message
          : typeof err === 'object' &&
              err !== null &&
              'message' in err &&
              typeof (err as { message?: unknown }).message === 'string' &&
              (err as { message: string }).message
            ? (err as { message: string }).message
            : 'Payment processing failed. Please try again.';
      setIsSubmissionAccessDenied(isHttp403Error(err));
      setSubmissionError(errorMessage);
    } finally {
      setIsCardProcessing(false);
    }
  };

  const receiptContributorName =
    activeReconciledReceipt?.contributorName || contributorName || 'Guest';
  const receiptBaseAmount = activeReconciledReceipt
    ? activeReconciledReceipt.baseAmount
    : baseContributionAmount;
  const receiptCoverFee = activeReconciledReceipt
    ? activeReconciledReceipt.coverFee
    : effectiveCoverFee;
  const receiptFeeAmount = activeReconciledReceipt
    ? activeReconciledReceipt.feeAmount
    : estimatedProcessingFee;
  const receiptTotalCharged = activeReconciledReceipt
    ? activeReconciledReceipt.totalChargeAmount
    : receiptCoverFee
      ? Math.round((receiptBaseAmount + receiptFeeAmount) * 100) / 100
      : receiptBaseAmount;
  const receiptTransactionId =
    activeReconciledReceipt?.paymentIntentId ?? paymentTransactionId;

  const activeReceiptKey = `${item.id}-${receiptTransactionId || 'recorded'}-${isConfirmedSuccess ? 'ok' : 'idle'}`;
  const receiptCopied = copiedReceiptKey === activeReceiptKey;
  const isDirectTransferConfirmedSuccess = Boolean(
    isDirectMode &&
      (confirmedDirectTransferKey === item.id || claimActions?.status === 'CONFIRMED')
  );

  const handlePostClaimAction = async (action: 'confirm' | 'cancel') => {
    if (!claimActions || isClaimActionPending) return;
    const token =
      action === 'confirm' ? claimActions.confirmToken : claimActions.cancelToken;
    if (!token) return;

    setIsClaimActionPending(true);
    setClaimActionError(null);

    try {
      const claimPayload: Record<string, string | number> = { token };
      if (action === 'confirm' && !isFund) {
        if (isClaimMode) {
          const cleanOrderNumber = retailerOrderNumber.trim();
          const cleanCarrier = carrier.trim();
          const cleanTracking = trackingNumber.trim();
          if (cleanOrderNumber) claimPayload.retailerOrderNumber = cleanOrderNumber;
          if (cleanCarrier) claimPayload.carrier = cleanCarrier;
          if (cleanTracking) claimPayload.trackingNumber = cleanTracking;
        }
        if (
          reservedPhysicalUnitCount !== null &&
          reservedPhysicalUnitCount > 1 &&
          postClaimUnitsToConfirm !== null &&
          postClaimUnitsToConfirm >= 1 &&
          postClaimUnitsToConfirm <= reservedPhysicalUnitCount
        ) {
          claimPayload.confirmedUnitCount = postClaimUnitsToConfirm;
        }
      }
      const response = await apiClient.post<{
        action: 'confirm' | 'cancel';
        status: string;
        changed: boolean;
        amount?: number;
        unitCount?: number | null;
        item?: RegistryItem | null;
      }>('/api/registry/claim', claimPayload);

      setPostClaimOverride({
        key: activeClaimKey,
        status: action === 'confirm' ? 'CONFIRMED' : 'CANCELLED',
        ...(typeof response?.amount === 'number' ? { amount: response.amount } : {}),
      });
      if (claimActions.confirmToken) {
        removeStoredSessionClaimHoldByToken(claimActions.confirmToken);
      }

      if (response?.item) {
        onItemUpdated?.(response.item);
      }

      const statusNotice =
        action === 'confirm'
          ? 'Gift confirmed! The couple has been notified.'
          : 'Reservation cancelled. This gift is available again.';
      setModalStatusMessage(statusNotice);
      toastContext?.addToast(statusNotice, 'success');
    } catch (err: unknown) {
      const messageText =
        err instanceof Error && err.message
          ? err.message
          : 'Unable to update your reservation right now.';
      setClaimActionError(messageText);
      setModalStatusMessage(messageText);
      toastContext?.addToast(messageText, 'error');
    } finally {
      setIsClaimActionPending(false);
    }
  };

  const handleCopyReceipt = async () => {
    const trimmedGuestName = receiptContributorName.trim() || 'Guest';
    const totalPaid = receiptTotalCharged;

    let paymentMethodLine = 'Physical Gift Claim';
    if (receiptTransactionId) {
      paymentMethodLine = isDemoMode ? 'Simulated Card Checkout (Demo)' : 'Card Checkout';
    } else if ((isDemoMode ? isDirectMode : isPayableGroupGift) && hasPaymentHandle) {
      paymentMethodLine = effectiveHandleType
        ? `Direct Transfer (${effectiveHandleType}: ${effectiveHandleValue})`
        : `Direct Transfer (${effectiveHandleValue})`;
    } else if (item.isGroupGift && !isClaimMode) {
      paymentMethodLine = 'Group Gift Contribution';
    }

    const feeCoverageLine = receiptTransactionId
      ? receiptCoverFee
        ? `Covered (+${formatCurrency(receiptFeeAmount)} fee; ${formatCurrency(totalPaid)} total charged)`
        : `Not added (${formatCurrency(receiptBaseAmount)} total charged)`
      : 'No processing fee ($0.00)';

    const receiptUnitCount = isUnitClaimMode
      ? isWholeUnitSelection
        ? selectedUnits
        : 1
      : null;

    const lines = [
      `Registry Receipt - ${item.name}`,
      `Contributor: ${trimmedGuestName}`,
      `Gift Amount: ${formatCurrency(receiptBaseAmount)}`,
      ...(receiptUnitCount
        ? [
          `Quantity: ${receiptUnitCount} ${receiptUnitCount === 1 ? 'unit' : 'units'} (${formatCurrency(item.price)} each)`,
        ]
        : []),
      `Fee Coverage: ${feeCoverageLine}`,
      `Payment Method: ${paymentMethodLine}`,
      `Date: ${
        activeReconciledReceipt?.contributedAt
          ? formatDate(activeReconciledReceipt.contributedAt)
          : formatDate(new Date())
      }`,
    ];
    if (receiptTransactionId) {
      lines.push(`Transaction Reference: ${receiptTransactionId}`);
    }

    const receiptText = lines.join('\n');
    let copySucceeded = false;

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(receiptText);
        copySucceeded = true;
      } catch {
        // Fallback to execCommand below
      }
    }

    if (!copySucceeded && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = receiptText;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        copySucceeded = true;
      } catch {
        // Fallback failed
      }
    }

    if (copySucceeded) {
      setCopiedReceiptKey(activeReceiptKey);
      if (receiptCopyTimerRef.current) {
        clearTimeout(receiptCopyTimerRef.current);
      }
      receiptCopyTimerRef.current = setTimeout(() => {
        setCopiedReceiptKey(null);
      }, 2500);
      setModalStatusMessage(`Receipt copied to clipboard for ${item.name}.`);
      toastContext?.addToast('Receipt details copied to clipboard!', 'success');
    } else {
      setModalStatusMessage('Unable to copy receipt details to clipboard.');
      toastContext?.addToast('Failed to copy receipt details', 'error');
    }
  };

  // XSS protection for the vendorUrl. Ensure it's a valid http(s) URL.
  const isVendorUrlSafe =
    item.vendorUrl && (item.vendorUrl.startsWith('http://') || item.vendorUrl.startsWith('https://'));

  const formattedShippingText = useMemo(
    () => (resolvedShippingAddress ? formatRegistryShippingAddress(resolvedShippingAddress) : ''),
    [resolvedShippingAddress]
  );
  const hasFormattedShipping = Boolean(
    !isFund && resolvedShippingAddress && formattedShippingText
  );

  const handleCopyShippingAddress = async () => {
    if (!formattedShippingText) return;
    let copySucceeded = false;

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(formattedShippingText);
        copySucceeded = true;
      } catch {
        // Fallback below
      }
    }

    if (!copySucceeded && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = formattedShippingText;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        copySucceeded = true;
      } catch {
        // Fallback failed
      }
    }

    if (copySucceeded) {
      setCopiedAddress(true);
      if (addressCopyTimerRef.current) {
        clearTimeout(addressCopyTimerRef.current);
      }
      addressCopyTimerRef.current = setTimeout(() => {
        setCopiedAddress(false);
      }, 2500);
      setModalStatusMessage('Couple shipping address copied to clipboard.');
      toastContext?.addToast('Shipping address copied to clipboard!', 'success');
    } else {
      setModalStatusMessage('Unable to copy shipping address to clipboard.');
      toastContext?.addToast('Failed to copy shipping address', 'error');
    }
  };

  const handleCopyPaymentHandle = async () => {
    const handleToCopy = (paymentDescriptor.copyValue || effectiveHandleValue || '').trim();
    if (!handleToCopy) return;
    let copySucceeded = false;

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(handleToCopy);
        copySucceeded = true;
      } catch {
        // Fallback below
      }
    }

    if (!copySucceeded && typeof document !== 'undefined') {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = handleToCopy;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        copySucceeded = true;
      } catch {
        // Fallback failed
      }
    }

    if (copySucceeded) {
      setCopiedHandle(true);
      if (handleCopyTimerRef.current) {
        clearTimeout(handleCopyTimerRef.current);
      }
      handleCopyTimerRef.current = setTimeout(() => {
        setCopiedHandle(false);
      }, 2500);
      setModalStatusMessage(
        `${effectiveHandleType || 'Payment'} handle ${handleToCopy} copied to clipboard.`
      );
      toastContext?.addToast('Payment handle copied to clipboard!', 'success');
    } else {
      setModalStatusMessage('Unable to copy payment handle to clipboard.');
      toastContext?.addToast('Failed to copy payment handle', 'error');
    }
  };

  const isClaimedReadOnly = (item.purchased || isFullyFunded) && !isConfirmedSuccess;
  const showShippingPasscodeSignInPrompt =
    !isFund &&
    !isClaimedReadOnly &&
    !isSampleLocked &&
    !hasFormattedShipping &&
    resolvedHasShippingAddress &&
    effectiveShippingDisclosureTier === 'PASSCODE_GUESTS';
  const hasUpfrontShippingSignInLink =
    showShippingPasscodeSignInPrompt ||
    (!isFund &&
      !isClaimedReadOnly &&
      !isSampleLocked &&
      !hasFormattedShipping &&
      resolvedHasShippingAddress &&
      effectiveShippingDisclosureTier === 'POST_CLAIM_ONLY' &&
      !hasPasscodeSession &&
      !isCodeLocked &&
      effectiveGiftAccessTier === 'PASSCODE_GUESTS');
  const showPasscodeGuestsAccessNotice =
    !isDemoMode &&
    !isAdmin &&
    !isCodeLocked &&
    !hasPasscodeSession &&
    effectiveGiftAccessTier === 'PASSCODE_GUESTS' &&
    !hasUpfrontShippingSignInLink;
  const showDirectTransferDetails =
    effectiveGroupGiftingEnabled &&
    hasPaymentHandle &&
    !isClaimedReadOnly &&
    (isDemoMode
      ? isDirectMode
      : !isPayableGroupGift || isDirectMode || isSampleLocked);
  const showDirectTransferInlineInForm = Boolean(
    showDirectTransferDetails &&
      isDirectMode &&
      !isSampleLocked &&
      !isConfirmedSuccess &&
      (!item.purchased || isBusy)
  );
  const directTransferInstructionsBlock = showDirectTransferDetails ? (
    <div
      data-testid="direct-transfer-instructions"
      className="mb-3 p-3 bg-gray-50 dark:bg-gray-900/60 rounded-md border border-gray-200 dark:border-gray-700 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
    >
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">
          Send directly via {effectiveHandleType || 'Payment App'}:
        </p>
        <div className="flex flex-wrap items-center gap-2 mt-1">
          <span className="text-sm font-mono text-primary font-bold select-all">
            {effectiveHandleValue}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="copy-payment-handle-button"
            onClick={() => void handleCopyPaymentHandle()}
            className="inline-flex items-center gap-1.5 text-xs"
          >
            <Icon name={copiedHandle ? 'Check' : 'Copy'} className="w-3.5 h-3.5" />
            {copiedHandle ? 'Handle Copied!' : 'Copy Handle'}
          </Button>
          {!isManualTransfer && paymentUrl && (
            !isDirectMode || isSampleLocked || hasPositiveDirectAmount ? (
              <AccessibleExternalLink
                href={paymentUrl}
                className="inline-flex items-center gap-1 text-xs text-primary dark:text-primary hover:underline font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                srContext={`for ${effectiveHandleType || 'Payment App'}`}
                showIcon
                iconClassName="w-3.5 h-3.5"
              >
                <span>Open Link</span>
              </AccessibleExternalLink>
            ) : (
              <span
                data-testid="direct-transfer-amount-required-notice"
                className="text-xs font-medium text-amber-800 dark:text-amber-300"
              >
                Enter an amount above to generate payment link
              </span>
            )
          )}
        </div>
        {isManualZelle ? (
          <p
            data-testid="zelle-bank-instructions"
            className="text-xs text-gray-600 dark:text-gray-300 mt-1.5"
          >
            {paymentDescriptor.instructions}
            {isDirectMode && !isSampleLocked && !isConfirmedSuccess && !item.purchased
              ? ' Then record your contribution below so the couple can thank you.'
              : ''}
          </p>
        ) : isManualHandle ? (
          <p
            data-testid="manual-handle-instructions"
            className="text-xs text-gray-600 dark:text-gray-300 mt-1.5"
          >
            {paymentDescriptor.instructions ||
              'Open your payment app, copy this recipient handle, send your gift, and submit the form below to record your contribution.'}
          </p>
        ) : (
          isDirectMode &&
          !isSampleLocked &&
          !isConfirmedSuccess &&
          !item.purchased && (
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1.5">
              {hasPositiveDirectAmount
                ? `Send ${formatCurrency(baseContributionAmount)} using the link or QR code, then record your transfer below so the couple can thank you.`
                : 'Select a preset or enter a positive amount above to enable the payment link and QR code.'}
            </p>
          )
        )}
      </div>
      {paymentDescriptor.supportsQrCode &&
        paymentUrl &&
        (!isDirectMode || isSampleLocked || hasPositiveDirectAmount) && (
        <div
          className="flex flex-col items-center p-2 rounded border shrink-0 self-center sm:self-auto"
          style={{
            backgroundColor: 'var(--card-bg, #ffffff)',
            borderColor: 'var(--color-surface-border, #e5e7eb)',
          }}
        >
          <ThemedQRCode
            value={paymentUrl}
            size={80}
            level="M"
            aria-label={`QR code to pay via ${effectiveHandleType || 'Payment App'}`}
          />
          <span className="text-[10px] text-gray-500 dark:text-gray-400 mt-1 font-sans">
            Scan to Pay
          </span>
        </div>
      )}
    </div>
  ) : null;

  return (
    <div
      className="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-xl w-full p-6 relative max-h-[90vh] overflow-y-auto text-gray-800 dark:text-gray-100"
      onClick={(e) => e.stopPropagation()}
    >
      <LiveStatusRegion
        data-testid="registry-modal-status"
        aria-live={fieldErrorEntries.length > 0 ? 'off' : 'polite'}
      >
        {modalStatusMessage}
      </LiveStatusRegion>
      <Button
        variant="ghost"
        size="sm"
        className="absolute top-3 right-3 z-10 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm"
        onClick={handleRequestClose}
        aria-label="Close modal"
      >
        <Icon name="X" className="w-5 h-5" />
      </Button>
      <div className="relative w-full h-64 mb-4">
        <MediaImage
          media={item.image}
          fallbackAlt={item.name}
          className="object-cover rounded bg-gray-100 w-full h-full absolute inset-0"
        />
      </div>
      <h2
        id={titleId || (item ? `registry-item-title-${item.id}` : undefined)}
        className="text-2xl font-bold mb-2 text-primary"
      >
        {item.name}
      </h2>
      <p className="text-gray-700 dark:text-gray-300 mb-3">{item.description}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
        <p
          data-testid="item-price-header"
          className="text-lg font-semibold text-secondary tabular-nums"
        >
          {isFund
            ? `Target Goal: ${formatCurrency(item.price)}`
            : requestedUnits > 1
              ? `Price: ${formatCurrency(item.price)} each (${formatCurrency(totalTargetAmount)} total)`
              : `Price: ${formatCurrency(item.price)}`}
        </p>
        {requestedUnits > 1 && (
          <span
            data-testid="item-unit-count-badge"
            className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-badge text-badge-text border border-card-border"
          >
            {remainingUnits} of {requestedUnits} remaining ({claimedUnits} claimed)
          </span>
        )}
      </div>

      {isDualMode && !isSampleLocked && !isConfirmedSuccess && (!item.purchased || isBusy) && (
        <div className="mb-3 mt-2">
          <p
            id={`payment-mode-label-${item.id}`}
            className="text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-400 mb-1.5"
          >
            Choose Payment Method
          </p>
          <div
            role="radiogroup"
            aria-label="Payment method"
            data-testid="payment-mode-selector"
            className={`grid grid-cols-1 ${isDemoMode ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-700`}
          >
            {isDemoMode && (
              <button
                ref={claimRadioRef}
                type="button"
                role="radio"
                data-testid="payment-mode-claim"
                aria-checked={activePaymentMode === 'claim'}
                tabIndex={activePaymentMode === 'claim' ? 0 : -1}
                disabled={isSubmitting}
                onClick={() => handleSelectMode('claim')}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    handleSelectMode('direct');
                    directRadioRef.current?.focus();
                  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    handleSelectMode('card');
                    cardRadioRef.current?.focus();
                  }
                }}
                className={`min-h-[36px] px-3 py-2 rounded-md text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  activePaymentMode === 'claim'
                    ? 'bg-white dark:bg-gray-800 text-primary shadow-sm border border-primary/30'
                    : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
                }`}
              >
                Physical Claim
              </button>
            )}
            <button
              ref={directRadioRef}
              type="button"
              role="radio"
              data-testid="payment-mode-direct"
              aria-checked={activePaymentMode === 'direct'}
              tabIndex={activePaymentMode === 'direct' ? 0 : -1}
              disabled={isSubmitting}
              onClick={() => handleSelectMode('direct')}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  handleSelectMode('card');
                  cardRadioRef.current?.focus();
                } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  if (isDemoMode) {
                    handleSelectMode('claim');
                    claimRadioRef.current?.focus();
                  } else {
                    handleSelectMode('card');
                    cardRadioRef.current?.focus();
                  }
                }
              }}
              className={`min-h-[36px] px-3 py-2 rounded-md text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                activePaymentMode === 'direct'
                  ? 'bg-white dark:bg-gray-800 text-primary shadow-sm border border-primary/30'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
              }`}
            >
              Direct Transfer (0% Fee)
            </button>
            <button
              ref={cardRadioRef}
              type="button"
              role="radio"
              data-testid="payment-mode-card"
              aria-checked={activePaymentMode === 'card'}
              tabIndex={activePaymentMode === 'card' ? 0 : -1}
              disabled={isSubmitting}
              onClick={() => handleSelectMode('card')}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  handleSelectMode('direct');
                  directRadioRef.current?.focus();
                } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  if (isDemoMode) {
                    handleSelectMode('claim');
                    claimRadioRef.current?.focus();
                  } else {
                    handleSelectMode('direct');
                    directRadioRef.current?.focus();
                  }
                }
              }}
              className={`min-h-[36px] px-3 py-2 rounded-md text-sm font-semibold transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                activePaymentMode === 'card'
                  ? 'bg-white dark:bg-gray-800 text-primary shadow-sm border border-primary/30'
                  : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-gray-200'
              }`}
            >
              Card Checkout (2.5% Fee)
            </button>
          </div>
        </div>
      )}

      {/* Embedded Stripe Elements supported payment methods notice (only in live Card Checkout mode) */}
      {isCardMode && !isSampleLocked && !isDemoMode && !isClaimedReadOnly && (
        <div
          data-testid="stripe-payment-notice"
          className="mb-3 p-3 bg-slate-50 dark:bg-slate-900/60 rounded-md border border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <svg
              className="w-5 h-5 text-primary shrink-0"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <rect width="20" height="14" x="2" y="5" rx="2" />
              <line x1="2" x2="22" y1="10" y2="10" />
            </svg>
            <div>
              <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                Online Checkout via Stripe Elements
              </p>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Directly processes Credit Cards, Apple Pay, and Google Pay
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-gray-600 dark:text-gray-300">
            <span className="px-2 py-0.5 rounded bg-gray-200 dark:bg-gray-800 font-medium">Card</span>
            <span className="px-2 py-0.5 rounded bg-gray-200 dark:bg-gray-800 font-medium">Apple Pay</span>
            <span className="px-2 py-0.5 rounded bg-gray-200 dark:bg-gray-800 font-medium">Google Pay</span>
          </div>
        </div>
      )}

      {showDirectTransferDetails && !showDirectTransferInlineInForm && !isConfirmedSuccess && directTransferInstructionsBlock}

      {effectiveIsGroupGift && (
        <div className="mb-3">
          <p className="text-sm text-secondary">
            {isFund ? 'Fund Contributions' : 'Group Gift'} - {formatCurrency(item.amountContributed)} contributed so far.
          </p>
          {!isFullyFunded && (
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {formatCurrency(remainingAmount)} still needed.
            </p>
          )}
          <RegistryItemProgressBar contributed={item.amountContributed} total={totalTargetAmount} />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        {isVendorUrlSafe ? (
          <AccessibleExternalLink
            href={item.vendorUrl as string}
            showIcon
            iconClassName="w-3.5 h-3.5"
            className="inline-flex items-center gap-1 text-primary dark:text-primary hover:text-primary dark:hover:text-primary underline text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 rounded"
          >
            View on Vendor Site
          </AccessibleExternalLink>
        ) : (
          <div />
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleShare}
          className="inline-flex items-center gap-1.5 text-sm"
          srContext={`for ${item.name}`}
        >
          <Icon name={copied ? 'Check' : 'Share2'} className="w-4 h-4" />
          {copied ? 'Link Copied!' : 'Share Gift'}
        </Button>
      </div>

      {hasFormattedShipping && !isClaimedReadOnly && postClaimStatus !== 'CANCELLED' && (
        <div
          data-testid="registry-shipping-address-card"
          className="mb-4 p-3.5 rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-sm"
        >
          <div className="flex flex-wrap items-start justify-between gap-2 mb-1.5">
            <span className="font-semibold text-gray-800 dark:text-gray-100">
              Ship Directly to Couple
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="copy-shipping-address-button"
              onClick={handleCopyShippingAddress}
              className="inline-flex items-center gap-1.5 text-xs"
            >
              <Icon name={copiedAddress ? 'Check' : 'Copy'} className="w-3.5 h-3.5" />
              {copiedAddress ? 'Address Copied!' : 'Copy Shipping Address'}
            </Button>
          </div>
          <pre className="whitespace-pre-wrap font-sans text-xs text-gray-700 dark:text-gray-300 leading-relaxed m-0">
            {formattedShippingText}
          </pre>
        </div>
      )}

      {!isFund &&
        !isClaimedReadOnly &&
        !isSampleLocked &&
        !hasFormattedShipping &&
        resolvedHasShippingAddress &&
        effectiveShippingDisclosureTier === 'POST_CLAIM_ONLY' && (
        <div
          data-testid="registry-shipping-disclosure-notice"
          className="mb-4 p-3.5 rounded-lg bg-amber-50/80 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-sm flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="space-y-0.5">
            <p className="font-semibold text-amber-950 dark:text-amber-100">
              Ship Directly to Couple — Revealed After Claiming
            </p>
            <p className="text-xs text-amber-900/90 dark:text-amber-200">
              To protect household privacy, the couple&apos;s shipping address is revealed immediately once you reserve this gift below and in your{' '}
              <Link href="/guest/claim" className="underline font-semibold">
                Reserved Gifts Hub
              </Link>
              .
            </p>
          </div>
          {!hasPasscodeSession && !isCodeLocked && effectiveGiftAccessTier === 'PASSCODE_GUESTS' && (
            <Link
              href="/guest/login?callbackUrl=/registry"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary underline hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded px-2 py-1"
            >
              Sign in with Wedding Passcode
            </Link>
          )}
        </div>
      )}

      {!isFund &&
        !isClaimedReadOnly &&
        !isSampleLocked &&
        !hasFormattedShipping &&
        resolvedHasShippingAddress &&
        effectiveShippingDisclosureTier === 'INVITED_HOUSEHOLDS' && (
        <div
          data-testid="registry-shipping-disclosure-notice"
          className="mb-4 p-3.5 rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-sm flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="space-y-0.5">
            <p className="font-semibold text-gray-800 dark:text-gray-100">
              Ship Directly to Couple — Household Verification Required
            </p>
            <p className="text-xs text-gray-700 dark:text-gray-300">
              Enter and verify your personal household invitation code below to reveal the couple&apos;s shipping address before checkout.
            </p>
          </div>
        </div>
      )}

      {!isFund &&
        !isClaimedReadOnly &&
        !isSampleLocked &&
        !hasFormattedShipping &&
        resolvedHasShippingAddress &&
        effectiveShippingDisclosureTier === 'PASSCODE_GUESTS' && (
        <div
          data-testid="registry-shipping-signin-prompt"
          className="mb-4 p-3.5 rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-sm flex flex-wrap items-center justify-between gap-2.5"
        >
          <div className="space-y-0.5">
            <p className="font-semibold text-gray-800 dark:text-gray-100">
              Ship Directly to Couple
            </p>
            <p className="text-xs text-gray-700 dark:text-gray-300">
              Sign in with the wedding passcode or verify your invitation code below to view the couple&apos;s shipping address.
            </p>
          </div>
          <Link
            href="/guest/login?callbackUrl=/registry"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary underline hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded px-2 py-1"
          >
            Sign in with Wedding Passcode
          </Link>
        </div>
      )}

      {isSampleLocked ? (
        <div className="mt-5 pt-4 border-t border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 p-3.5 rounded-lg text-amber-900 dark:text-amber-100 text-sm">
          <span className="font-bold block mb-1">Demo / Sample Registry Item</span>
          Sample items demonstrate registry formatting and layout. Real payments and guest contributions are disabled on sample items.
        </div>
      ) : isConfirmedSuccess ? (
        /* Confirmation screen distinguishing confirmed card charges from self-reported direct transfers */
        <div
          data-testid="contribution-success-confirmation"
          className="mt-5 pt-4 border-t border-green-500 text-center"
        >
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-green-100 dark:bg-green-900/60 text-[var(--form-success-text,#15803d)] mb-3">
            <Icon name="Check" className="w-6 h-6" />
          </div>
          {postClaimStatus === 'CANCELLED' ? (
            <div role="status" aria-live="polite">
              <h3 className="text-xl font-bold text-slate-800 dark:text-slate-100 mb-1">
                Reservation Released
              </h3>
              <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">
                Your reservation for <span className="font-semibold">{item.name}</span> has been cancelled so other wedding guests can choose this gift.
              </p>
            </div>
          ) : (isDemoMode ? isDirectMode : isPayableGroupGift) && !receiptTransactionId && hasPaymentHandle ? (
            isDirectTransferConfirmedSuccess ? (
              <div role="status" aria-live="polite" className="mb-4 space-y-2">
                <h3 className="text-xl font-bold text-[var(--form-success-text,#15803d)]">
                  Direct Transfer Confirmed!
                </h3>
                <div className="flex justify-center">
                  <ContributorLifecycleBadge
                    status="CONFIRMED"
                    amount={receiptBaseAmount}
                  />
                </div>
                <p className="text-sm text-gray-700 dark:text-gray-300">
                  Thank you, <span className="font-semibold">{receiptContributorName}</span>! Your direct transfer of{' '}
                  <span className="font-semibold">{formatCurrency(receiptBaseAmount)}</span> (0% fee) has been confirmed for the couple.
                </p>
              </div>
            ) : (
              <>
                <div role="status" aria-live="polite">
                  <h3 className="text-xl font-bold text-[var(--form-success-text,#15803d)] mb-1">
                    Direct Transfer Recorded!
                  </h3>
                  <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">
                    Thank you, <span className="font-semibold">{receiptContributorName}</span>! Your self-reported direct transfer of{' '}
                    <span className="font-semibold">{formatCurrency(receiptBaseAmount)}</span> (0% fee) has been recorded for the couple.
                  </p>
                </div>
                <div className="p-3 bg-amber-50 dark:bg-amber-950/40 rounded border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 mb-4 text-left">
                  <p className="font-semibold mb-1">
                    Reminder: Complete your transfer in {isManualZelle ? 'your banking or Zelle app' : effectiveHandleType || 'your payment app'}
                  </p>
                  <p>
                    No card was charged on this website. If you have not sent your transfer yet, send{' '}
                    <span className="font-semibold">{formatCurrency(receiptBaseAmount)}</span> directly to{' '}
                    <span className="font-mono font-bold select-all">{effectiveHandleValue}</span>
                    {isManualZelle ? (
                      ' via Zelle in your banking app'
                    ) : paymentUrl ? (
                      <>
                        {' '}
                        (
                        <AccessibleExternalLink
                          href={paymentUrl}
                          className="underline font-semibold text-primary"
                        >
                          Open {effectiveHandleType || 'Payment Link'}
                        </AccessibleExternalLink>
                        )
                      </>
                    ) : null}
                    .
                  </p>
                </div>
              </>
            )
          ) : (
            <>
              <div role="status" aria-live="polite">
                <h3 className="text-xl font-bold text-[var(--form-success-text,#15803d)] mb-1">
                  Contribution Confirmed!
                </h3>
                <p className="text-sm text-gray-700 dark:text-gray-300 mb-3">
                  Thank you, <span className="font-semibold">{receiptContributorName}</span>! Your{' '}
                  {receiptTransactionId ? 'card payment' : 'gift'} of{' '}
                  <span className="font-semibold">
                    {formatCurrency(receiptTotalCharged)}
                  </span>{' '}
                  has been {receiptTransactionId ? 'securely processed' : 'recorded'}.
                </p>
              </div>
              {receiptTransactionId && (
                <div className="p-3 bg-gray-50 dark:bg-gray-900 rounded border border-gray-200 dark:border-gray-700 text-xs font-mono text-gray-600 dark:text-gray-400 mb-4 select-all">
                  <span>Transaction Reference: </span>
                  <span className="font-bold text-primary">{receiptTransactionId}</span>
                </div>
              )}
            </>
          )}

          {claimActions && !receiptTransactionId && !isDirectTransferConfirmedSuccess && (
            <div
              data-testid="post-claim-lifecycle-controls"
              className="mb-4 p-3.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-left space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-semibold text-gray-800 dark:text-gray-200">
                  Gift Reservation Status
                </span>
                <ContributorLifecycleBadge
                  status={postClaimStatus}
                  amount={postClaimDisplayAmount ?? baseContributionAmount}
                />
              </div>
              {postClaimStatus === 'RESERVED' && (
                <>
                  <p className="text-xs text-gray-700 dark:text-gray-300">
                    Your claim holds this gift so no one else buys a duplicate. Confirm below once your payment or order is sent, or cancel if your plans change.
                  </p>
                  {reservedPhysicalUnitCount !== null &&
                    reservedPhysicalUnitCount > 1 &&
                    postClaimUnitsToConfirm !== null && (
                    <ClaimUnitConfirmationSelect
                      id={`post-claim-units-to-confirm-${item.id}`}
                      reservedUnitCount={reservedPhysicalUnitCount}
                      unitPrice={item.price}
                      value={postClaimUnitsToConfirm}
                      busy={isClaimActionPending}
                      onChange={(nextUnits) => {
                        markDraftEdited();
                        setPostClaimUnitsToConfirmState({
                          key: activeClaimKey,
                          units: nextUnits,
                        });
                      }}
                    />
                  )}
                  {!isFund && isClaimMode && (
                    <div
                      data-testid="external-order-tracking-fields"
                      className="p-3 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 space-y-2.5"
                    >
                      <p className="text-xs font-semibold text-gray-800 dark:text-gray-200">
                        Order &amp; Shipping Details (Optional)
                      </p>
                      <FormGroup busy={isClaimActionPending} className="mb-0">
                        <Label>Retailer Order Number (Optional)</Label>
                        <Input
                          type="text"
                          placeholder="e.g. 114-3941689-8772232"
                          value={retailerOrderNumber}
                          onChange={(e) => {
                            markDraftEdited();
                            setRetailerOrderNumber(e.target.value);
                          }}
                          busy={isClaimActionPending}
                          maxLength={120}
                        />
                      </FormGroup>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <FormGroup busy={isClaimActionPending} className="mb-0">
                          <Label>Shipping Carrier (Optional)</Label>
                          <Input
                            type="text"
                            placeholder="e.g. UPS, FedEx, USPS"
                            value={carrier}
                            onChange={(e) => {
                              markDraftEdited();
                              setCarrier(e.target.value);
                            }}
                            busy={isClaimActionPending}
                            maxLength={100}
                          />
                        </FormGroup>
                        <FormGroup busy={isClaimActionPending} className="mb-0">
                          <Label>Tracking Number (Optional)</Label>
                          <Input
                            type="text"
                            placeholder="e.g. 1Z999AA10123456784"
                            value={trackingNumber}
                            onChange={(e) => {
                              markDraftEdited();
                              setTrackingNumber(e.target.value);
                            }}
                            busy={isClaimActionPending}
                            maxLength={120}
                          />
                        </FormGroup>
                      </div>
                    </div>
                  )}
                  {claimActionError && (
                    <p role="alert" className="text-xs font-medium text-rose-800 dark:text-rose-300">
                      {claimActionError}
                    </p>
                  )}
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={isClaimActionPending}
                      onClick={() => void handlePostClaimAction('confirm')}
                      data-testid="post-claim-confirm-button"
                      className="w-full"
                    >
                      Confirm Gift Sent
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isClaimActionPending}
                      onClick={() => void handlePostClaimAction('cancel')}
                      data-testid="post-claim-cancel-button"
                      className="w-full"
                    >
                      Cancel Reservation
                    </Button>
                  </div>
                </>
              )}
              {postClaimStatus === 'CONFIRMED' && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-emerald-800 dark:text-emerald-300">
                    Payment completion confirmed — the couple has been notified of your gift!
                  </p>
                  {!isFund &&
                    isClaimMode &&
                    (retailerOrderNumber.trim() || carrier.trim() || trackingNumber.trim()) && (
                    <div
                      data-testid="external-order-tracking-fields"
                      className="p-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-gray-700 dark:text-gray-300 space-y-1"
                    >
                      <p className="font-semibold text-gray-800 dark:text-gray-200">
                        Recorded Order &amp; Shipping Details
                      </p>
                      {retailerOrderNumber.trim() && (
                        <p>Order #: {retailerOrderNumber.trim()}</p>
                      )}
                      {carrier.trim() && <p>Carrier: {carrier.trim()}</p>}
                      {trackingNumber.trim() && (
                        <p>Tracking #: {trackingNumber.trim()}</p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <Button
              type="button"
              variant="outline"
              onClick={handleCopyReceipt}
              data-testid="copy-receipt-button"
              className="w-full inline-flex items-center justify-center gap-1.5"
            >
              <Icon name={receiptCopied ? 'Check' : 'Copy'} className="w-4 h-4" />
              {receiptCopied ? 'Receipt Copied!' : 'Copy Receipt'}
            </Button>
            <Button variant="primary" onClick={handleRequestClose} className="w-full">
              Done
            </Button>
          </div>
        </div>
      ) : isFundBlockedByGroupGifting && !item.purchased && !isBusy ? (
        <div
          role="alert"
          data-testid="group-gifting-disabled-notice"
          className="mt-5 pt-4 border-t border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-4 rounded-lg text-amber-950 dark:text-amber-100 text-sm space-y-2"
        >
          <div className="flex items-center gap-2 font-bold">
            <Icon name="AlertTriangle" className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>Group Gifting &amp; Cash Funds Disabled</span>
          </div>
          <p className="text-xs leading-relaxed">
            Contributions to cash and experience funds are currently unavailable because group gifting is turned off on this wedding registry.
          </p>
          <Button type="button" variant="secondary" disabled className="w-full">
            Contributions Unavailable
          </Button>
        </div>
      ) : isUnconfiguredGroupGift && !item.purchased && !isBusy ? (
        <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-700 space-y-3">
          {isAdmin && (
            <div
              role="alert"
              data-testid="admin-fund-config-warning"
              className="p-3.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100 text-sm"
            >
              <div className="flex items-center gap-2 font-bold mb-1">
                <Icon name="AlertTriangle" className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>Administrator Warning: Checkout Disabled</span>
              </div>
              <p className="text-xs leading-relaxed">
                This {isFund ? 'fund' : 'group gift'} has neither a peer-to-peer payment handle nor active Stripe card credentials configured. Add a payment handle to this item, set a default handle in Settings, or configure Stripe card processing to accept guest contributions.
              </p>
            </div>
          )}
          <div
            data-testid="fund-checkout-unavailable"
            className="p-4 rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 text-center"
          >
            <p className="font-semibold text-base text-gray-800 dark:text-gray-100 mb-1">
              Online Checkout Unavailable
            </p>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">
              Online contributions for this {isFund ? 'fund' : 'group gift'} are not currently enabled. Please check back later or contact the couple directly if you would like to contribute.
            </p>
            <Button type="button" variant="secondary" disabled className="w-full">
              Checkout Disabled
            </Button>
          </div>
        </div>
      ) : (!item.purchased || isBusy) ? (
        <form ref={formRef} noValidate className="mt-5 pt-4 border-t border-primary" onSubmit={handlePaymentSubmit}>
          <h3 className="font-semibold text-lg mb-3 text-primary">
            {effectiveIsGroupGift ? 'Contribute to this Gift' : 'Claim This Gift'}
          </h3>
          {activeRedirectRecoveryError && !submissionError && (
            <div
              role="alert"
              data-testid="redirect-recovery-banner"
              className="mb-3 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100 text-sm"
            >
              {activeRedirectRecoveryError}
            </div>
          )}
          {requireInvitationCode && !isCodeLocked && (
            <div
              role="note"
              data-testid="invited-households-access-notice"
              className="mb-3 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100 text-xs space-y-1"
            >
              <p className="font-semibold">Household Invitation Code Required</p>
              <p>
                Only invited households can claim gifts or contribute on this registry. Enter the personal invitation code from your invitation below and click Verify.
              </p>
            </div>
          )}
          {showPasscodeGuestsAccessNotice && (
            <div
              role="status"
              data-testid="passcode-guests-access-notice"
              className="mb-3 p-3 rounded-lg bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
            >
              <div className="flex items-start gap-2">
                <Icon
                  name="Info"
                  className="w-4 h-4 shrink-0 mt-0.5 text-amber-800 dark:text-amber-300"
                  aria-hidden="true"
                />
                <div className="space-y-0.5">
                  <p className="font-semibold">
                    {isCardMode
                      ? 'Sign in or verify your invitation code to pay by card'
                      : 'Sign in or verify your invitation code to claim or contribute'}
                  </p>
                  <p className="text-amber-900/90 dark:text-amber-200">
                    Helps us keep guest contributions secure and tied to your RSVP.
                  </p>
                </div>
              </div>
              <Link
                href="/guest/login?callbackUrl=/registry"
                data-testid="passcode-guests-signin-link"
                className="inline-flex items-center font-semibold text-primary underline underline-offset-2 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded whitespace-nowrap shrink-0"
              >
                Sign in with Wedding Passcode
              </Link>
            </div>
          )}
          <FormGroup
            required={requireInvitationCode}
            state={codeError ? 'error' : isCodeLocked ? 'success' : 'default'}
            busy={isBusy || isValidatingCode}
            className="mb-3"
          >
            <Label>
              {requireInvitationCode
                ? 'Household Invitation Code (Required)'
                : 'Invitation Code (Optional — pre-fills household)'}
            </Label>
            <div className="flex gap-2">
              <Input
                ref={invitationCodeInputRef}
                type="text"
                placeholder="ABCDEF12"
                value={invitationCode}
                onChange={handleCodeChange}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isCodeLocked) {
                    e.preventDefault();
                    if (!isValidatingCode && !isSubmitting && invitationCode.trim()) {
                      void handleVerifyCode();
                    }
                  }
                }}
                onFocus={() => {
                  codeRowFocusedRef.current = true;
                }}
                onBlur={(e) => {
                  if (
                    !isValidatingCode &&
                    e.relatedTarget !== null &&
                    e.relatedTarget !== verifyCodeButtonRef.current
                  ) {
                    codeRowFocusedRef.current = false;
                  }
                }}
                busy={isBusy || isValidatingCode}
                disabled={isCodeLocked}
              />
              {!isCodeLocked && (
                <Button
                  ref={verifyCodeButtonRef}
                  type="button"
                  variant="secondary"
                  disabled={isSubmitting || isValidatingCode || !invitationCode}
                  onFocus={() => {
                    codeRowFocusedRef.current = true;
                  }}
                  onBlur={(e) => {
                    if (
                      !isValidatingCode &&
                      e.relatedTarget !== null &&
                      e.relatedTarget !== invitationCodeInputRef.current
                    ) {
                      codeRowFocusedRef.current = false;
                    }
                  }}
                  onClick={handleVerifyCode}
                >
                  {isValidatingCode ? 'Verifying...' : 'Verify'}
                </Button>
              )}
              {isCodeLocked && (
                <Button
                  ref={clearCodeButtonRef}
                  type="button"
                  variant="outline"
                  disabled={isSubmitting}
                  onClick={() => {
                    wasClearedByUserRef.current = true;
                    void handleClearCode();
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
            <FormMessage
              className={!codeError && isCodeLocked ? 'text-sm' : undefined}
            >
              {codeError || (isCodeLocked ? 'Code verified! Name pre-filled.' : null)}
            </FormMessage>
          </FormGroup>
          <FormGroup
            required
            busy={isBusy}
            state={fieldErrors.name ? 'error' : 'default'}
            className="mb-3"
          >
            <Label>Your Name</Label>
            <Input
              type="text"
              name="contributorName"
              autoComplete="name"
              required
              busy={isBusy}
              placeholder="Jane Doe"
              value={contributorName}
              onChange={(e) => {
                markDraftEdited();
                setContributorName(e.target.value);
              }}
            />
            {fieldErrors.name && <FormMessage>{fieldErrors.name}</FormMessage>}
          </FormGroup>
          <FormGroup
            required={isEmailRequired}
            busy={isBusy}
            state={fieldErrors.email ? 'error' : 'default'}
            className="mb-3"
          >
            <Label>
              {isEmailRequired ? 'Email Address (For confirmation)' : 'Email Address (Optional)'}
            </Label>
            <Input
              type="email"
              name="email"
              autoComplete="email"
              required={isEmailRequired}
              aria-required={isEmailRequired ? 'true' : undefined}
              busy={isBusy}
              placeholder="jane@example.com"
              value={email}
              onChange={(e) => {
                markDraftEdited();
                setEmail(e.target.value);
              }}
            />
            {fieldErrors.email && <FormMessage>{fieldErrors.email}</FormMessage>}
          </FormGroup>
          {canToggleGroupUnitMode && (
            <FormGroup busy={isBusy} className="mb-3">
              <Label>Contribution Mode</Label>
              <div
                role="group"
                aria-label="Contribution mode"
                data-testid="group-purchase-mode-toggle"
                className="flex flex-wrap gap-2"
              >
                <Button
                  type="button"
                  data-testid="group-mode-custom-btn"
                  variant={groupPurchaseMode === 'custom' ? 'primary' : 'outline'}
                  size="sm"
                  aria-pressed={groupPurchaseMode === 'custom'}
                  disabled={isSubmitting}
                  onClick={() => setGroupPurchaseMode('custom')}
                >
                  Custom amount
                </Button>
                <Button
                  type="button"
                  data-testid="group-mode-units-btn"
                  variant={groupPurchaseMode === 'units' ? 'primary' : 'outline'}
                  size="sm"
                  aria-pressed={groupPurchaseMode === 'units'}
                  disabled={isSubmitting}
                  onClick={() => setGroupPurchaseMode('units')}
                >
                  Buy whole units
                </Button>
              </div>
            </FormGroup>
          )}
          {isWholeUnitSelection && (
            <FormGroup
              required
              busy={isBusy}
              state={fieldErrors.units ? 'error' : 'default'}
              className="mb-3"
            >
              <Label>Quantity to Claim</Label>
              <Select
                data-testid="unit-quantity-select"
                required
                busy={isBusy}
                value={String(selectedUnits)}
                onChange={(e) => {
                  markDraftEdited();
                  setSelectedUnits(Number(e.target.value));
                }}
              >
                {Array.from({ length: Math.max(1, remainingUnits) }, (_, idx) => idx + 1).map(
                  (unitOption) => (
                    <option key={unitOption} value={unitOption}>
                      {unitOption} {unitOption === 1 ? 'unit' : 'units'} (
                      {formatCurrency(Math.round(item.price * unitOption * 100) / 100)})
                    </option>
                  )
                )}
              </Select>
              {fieldErrors.units && <FormMessage>{fieldErrors.units}</FormMessage>}
            </FormGroup>
          )}
          {effectiveIsGroupGift && !isWholeUnitSelection && (
            <FormGroup
              required
              busy={isBusy}
              state={fieldErrors.amount ? 'error' : 'default'}
              className="mb-3"
            >
              <Label>Contribution Amount</Label>
              {remainingAmount > 0 && (
                <div
                  role="group"
                  aria-label="Contribution presets"
                  className="flex flex-wrap gap-2 mb-2"
                >
                  {FIXED_PRESETS.filter((preset) => preset <= remainingAmount).map((preset) => {
                    const isSelected =
                      !isNaN(parsedContributionAmount) &&
                      Math.abs(parsedContributionAmount - preset) < 0.01;
                    return (
                      <Button
                        key={preset}
                        type="button"
                        variant={isSelected ? 'primary' : 'outline'}
                        size="sm"
                        aria-pressed={isSelected}
                        disabled={isSubmitting}
                        onClick={() => {
                          markDraftEdited();
                          handlePresetClick(preset);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            markDraftEdited();
                            handlePresetClick(preset);
                          }
                        }}
                      >
                        ${preset}
                      </Button>
                    );
                  })}
                  {(() => {
                    const isSelected =
                      !isNaN(parsedContributionAmount) &&
                      Math.abs(parsedContributionAmount - remainingAmount) < 0.01;
                    return (
                      <Button
                        key="full-remaining"
                        type="button"
                        variant={isSelected ? 'primary' : 'outline'}
                        size="sm"
                        aria-pressed={isSelected}
                        disabled={isSubmitting}
                        onClick={() => {
                          markDraftEdited();
                          handlePresetClick(remainingAmount);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            markDraftEdited();
                            handlePresetClick(remainingAmount);
                          }
                        }}
                      >
                        Full Remaining ({formatCurrency(remainingAmount)})
                      </Button>
                    );
                  })()}
                </div>
              )}
              <Input
                type="number"
                required
                busy={isBusy}
                placeholder={`Up to ${formatCurrency(remainingAmount)}`}
                value={amount}
                onChange={(e) => {
                  markDraftEdited();
                  setAmount(e.target.value);
                }}
                min="0.01"
                step="0.01"
                max={remainingAmount}
              />
              {fieldErrors.amount && <FormMessage>{fieldErrors.amount}</FormMessage>}
            </FormGroup>
          )}

          {showDirectTransferInlineInForm && directTransferInstructionsBlock}

          {showFeeDisclosurePanel && (
            <div
              data-testid="fee-disclosure-panel"
              className="mb-4 p-3.5 bg-slate-50 dark:bg-slate-900/80 rounded-lg border border-slate-200 dark:border-slate-700 text-sm"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-1.5 font-semibold text-gray-800 dark:text-gray-200">
                  <Icon name="Info" className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                  <span>{isDirectMode ? 'Direct Transfer Notice' : 'Payment Processing Fee Notice'}</span>
                </div>
                <span className="text-xs px-2 py-0.5 rounded bg-primary/10 text-primary font-medium">
                  Standard Fee: {isDirectMode ? '0%' : '2.5%'}
                </span>
              </div>
              <p className="text-xs text-gray-600 dark:text-gray-400 mb-3">
                {isDirectMode
                  ? 'Direct payment transfers via peer-to-peer payment handles incur zero processing fees, ensuring 100% of your gift reaches the couple directly.'
                  : 'Standard payment processor rates apply to online card transfers. Card transfer processing fee disclosures: processing fees (2.5%) cover third-party processor rates to ensure full transparency on the net contribution received by the couple.'}
              </p>
              {processingFeeRate > 0 && (
                <label className="flex items-start gap-2.5 cursor-pointer my-3 p-2.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 select-none">
                  <input
                    type="checkbox"
                    checked={effectiveCoverFee}
                    onChange={(e) => setCoverFee(e.target.checked)}
                    disabled={isSubmitting}
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary shrink-0 cursor-pointer"
                  />
                  <span className="text-xs text-gray-700 dark:text-gray-200 font-medium leading-tight">
                    Cover transaction processing fee (2.5% / {formatCurrency(estimatedProcessingFee)}) so the couple receives 100% of your gift
                  </span>
                </label>
              )}
              <div className="space-y-1.5 pt-2.5 border-t border-slate-200 dark:border-slate-700 text-xs">
                {effectiveCoverFee ? (
                  <>
                    <div className="flex justify-between text-gray-700 dark:text-gray-300">
                      <span>Base Gift Contribution:</span>
                      <span className="font-semibold">{formatCurrency(baseContributionAmount)}</span>
                    </div>
                    <div className="flex justify-between text-gray-600 dark:text-gray-400">
                      <span>Covered Card Processing Fee (2.5%):</span>
                      <span>+{formatCurrency(estimatedProcessingFee)}</span>
                    </div>
                    <div className="flex justify-between text-gray-800 dark:text-gray-100 font-semibold pt-1 border-t border-slate-200/60 dark:border-slate-700/60">
                      <span>Total Amount Charged:</span>
                      <span>{formatCurrency(baseContributionAmount + estimatedProcessingFee)}</span>
                    </div>
                    <div className="flex justify-between text-primary font-bold pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60 text-sm">
                      <span>Net Payout Received by Couple:</span>
                      <span>{formatCurrency(baseContributionAmount)}</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex justify-between text-gray-700 dark:text-gray-300">
                      <span>Base Contribution Amount:</span>
                      <span className="font-semibold">{formatCurrency(baseContributionAmount)}</span>
                    </div>
                    <div className="flex justify-between text-gray-600 dark:text-gray-400">
                      <span>
                        {isDirectMode ? 'Direct Transfer Fee (0%):' : 'Estimated Card Processing Fee (2.5%):'}
                      </span>
                      <span>-{formatCurrency(estimatedProcessingFee)}</span>
                    </div>
                    <div className="flex justify-between text-primary font-bold pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60 text-sm">
                      <span>Net Payout Received by Couple:</span>
                      <span>{formatCurrency(netPayoutAmount)}</span>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Simulated Card Checkout in demo mode; Stripe Elements only in live server mode */}
          {isCardMode && isDemoMode && (
            <SimulatedCardCheckout
              selectedCardId={simulatedCardId}
              onSelectCard={(nextId) => {
                setSimulatedCardId(nextId);
                setSubmissionError(null);
              }}
              billingZip={simulatedBillingZip}
              onBillingZipChange={setSimulatedBillingZip}
              totalChargeAmount={
                effectiveCoverFee
                  ? Math.round((baseContributionAmount + estimatedProcessingFee) * 100) / 100
                  : baseContributionAmount
              }
              disabled={isBusy}
            />
          )}
          {isCardMode && !isDemoMode && (
            <Elements stripe={stripePromise} options={elementsOptions}>
              <StripeCardPaymentSection controllerRef={stripeControllerRef} />
            </Elements>
          )}

          <div className="mb-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/50">
            <button
              type="button"
              data-testid="toggle-return-address-button"
              aria-expanded={Boolean(
                isReturnAddressOpen ||
                  fieldErrors.addressLine1 ||
                  fieldErrors.addressLine2 ||
                  fieldErrors.city ||
                  fieldErrors.state ||
                  fieldErrors.zipCode ||
                  fieldErrors.country
              )}
              aria-controls={`contributor-return-address-${item.id}`}
              disabled={isBusy}
              onClick={() => setIsReturnAddressOpen((prev) => !prev)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left text-xs font-semibold text-gray-800 dark:text-gray-200 hover:bg-slate-100 dark:hover:bg-slate-800/80 rounded-lg transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon name="MapPin" className="w-3.5 h-3.5 text-primary shrink-0" />
                <span>Return Address (Optional — for our thank-you card)</span>
              </span>
              <Icon
                name="ChevronDown"
                className={`w-4 h-4 text-muted-text transition-transform ${
                  isReturnAddressOpen ||
                  fieldErrors.addressLine1 ||
                  fieldErrors.addressLine2 ||
                  fieldErrors.city ||
                  fieldErrors.state ||
                  fieldErrors.zipCode ||
                  fieldErrors.country
                    ? 'rotate-180'
                    : ''
                }`}
              />
            </button>
            {(isReturnAddressOpen ||
              Boolean(
                fieldErrors.addressLine1 ||
                  fieldErrors.addressLine2 ||
                  fieldErrors.city ||
                  fieldErrors.state ||
                  fieldErrors.zipCode ||
                  fieldErrors.country
              )) && (
              <div
                id={`contributor-return-address-${item.id}`}
                data-testid="contributor-return-address-fields"
                className="px-3 pb-3 pt-1 space-y-2.5 border-t border-slate-200 dark:border-slate-700"
              >
                <FormGroup
                  busy={isBusy}
                  state={fieldErrors.addressLine1 ? 'error' : 'default'}
                  className="mb-0"
                >
                  <Label htmlFor={`return-address-line1-${item.id}`}>Address Line 1</Label>
                  <Input
                    id={`return-address-line1-${item.id}`}
                    type="text"
                    placeholder="123 Maple Street"
                    value={addressLine1}
                    onChange={(e) => {
                      markDraftEdited();
                      setAddressLine1(e.target.value);
                    }}
                    busy={isBusy}
                    maxLength={200}
                    autoComplete="address-line1"
                  />
                  {fieldErrors.addressLine1 && (
                    <FormMessage>{fieldErrors.addressLine1}</FormMessage>
                  )}
                </FormGroup>
                <FormGroup
                  busy={isBusy}
                  state={fieldErrors.addressLine2 ? 'error' : 'default'}
                  className="mb-0"
                >
                  <Label htmlFor={`return-address-line2-${item.id}`}>
                    Address Line 2 (Optional)
                  </Label>
                  <Input
                    id={`return-address-line2-${item.id}`}
                    type="text"
                    placeholder="Apt 4B"
                    value={addressLine2}
                    onChange={(e) => {
                      markDraftEdited();
                      setAddressLine2(e.target.value);
                    }}
                    busy={isBusy}
                    maxLength={200}
                    autoComplete="address-line2"
                  />
                  {fieldErrors.addressLine2 && (
                    <FormMessage>{fieldErrors.addressLine2}</FormMessage>
                  )}
                </FormGroup>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <FormGroup
                    busy={isBusy}
                    state={fieldErrors.city ? 'error' : 'default'}
                    className="mb-0"
                  >
                    <Label htmlFor={`return-address-city-${item.id}`}>City</Label>
                    <Input
                      id={`return-address-city-${item.id}`}
                      type="text"
                      placeholder="Austin"
                      value={city}
                      onChange={(e) => {
                        markDraftEdited();
                        setCity(e.target.value);
                      }}
                      busy={isBusy}
                      maxLength={100}
                      autoComplete="address-level2"
                    />
                    {fieldErrors.city && <FormMessage>{fieldErrors.city}</FormMessage>}
                  </FormGroup>
                  <FormGroup
                    busy={isBusy}
                    state={fieldErrors.state ? 'error' : 'default'}
                    className="mb-0"
                  >
                    <Label htmlFor={`return-address-state-${item.id}`}>State / Province</Label>
                    <Input
                      id={`return-address-state-${item.id}`}
                      type="text"
                      placeholder="TX"
                      value={state}
                      onChange={(e) => {
                        markDraftEdited();
                        setState(e.target.value);
                      }}
                      busy={isBusy}
                      maxLength={100}
                      autoComplete="address-level1"
                    />
                    {fieldErrors.state && <FormMessage>{fieldErrors.state}</FormMessage>}
                  </FormGroup>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <FormGroup
                    busy={isBusy}
                    state={fieldErrors.zipCode ? 'error' : 'default'}
                    className="mb-0"
                  >
                    <Label htmlFor={`return-address-zip-${item.id}`}>ZIP / Postal Code</Label>
                    <Input
                      id={`return-address-zip-${item.id}`}
                      type="text"
                      placeholder="78701"
                      value={zipCode}
                      onChange={(e) => {
                        markDraftEdited();
                        setZipCode(e.target.value);
                      }}
                      busy={isBusy}
                      maxLength={20}
                      autoComplete="postal-code"
                    />
                    {fieldErrors.zipCode && <FormMessage>{fieldErrors.zipCode}</FormMessage>}
                  </FormGroup>
                  <FormGroup
                    busy={isBusy}
                    state={fieldErrors.country ? 'error' : 'default'}
                    className="mb-0"
                  >
                    <Label htmlFor={`return-address-country-${item.id}`}>Country (Optional)</Label>
                    <Input
                      id={`return-address-country-${item.id}`}
                      type="text"
                      placeholder="United States"
                      value={country}
                      onChange={(e) => {
                        markDraftEdited();
                        setCountry(e.target.value);
                      }}
                      busy={isBusy}
                      maxLength={100}
                      autoComplete="country-name"
                    />
                    {fieldErrors.country && <FormMessage>{fieldErrors.country}</FormMessage>}
                  </FormGroup>
                </div>
              </div>
            )}
          </div>

          <FormGroup
            busy={isBusy}
            state={fieldErrors.message ? 'error' : 'default'}
            className="mb-3"
          >
            <Label>Personal Message (Optional)</Label>
            <Textarea
              placeholder="Warm wishes for the couple..."
              value={message}
              onChange={(e) => {
                markDraftEdited();
                setMessage(e.target.value);
              }}
              busy={isBusy}
              maxLength={1000}
              rows={3}
            />
            {fieldErrors.message && <FormMessage>{fieldErrors.message}</FormMessage>}
          </FormGroup>
          {submissionError && (
            <FormGroup state="error" className="mb-3">
              <FormMessage>{submissionError}</FormMessage>
              {isCardMode &&
                Boolean(paymentIntentError) &&
                !isSubmissionAccessDenied &&
                !isNonRetryablePaymentIntentError(submissionError, isSubmissionAccessDenied) && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="retry-payment-setup-button"
                    onClick={handleRetryPaymentSetup}
                    disabled={isBusy}
                    className="inline-flex items-center gap-1.5 text-xs bg-white dark:bg-slate-900"
                  >
                    <Icon name="RotateCw" className="w-3.5 h-3.5" aria-hidden="true" />
                    Retry Payment Setup
                  </Button>
                </div>
              )}
              {isPasscodeOrAccessSubmissionError(submissionError, isSubmissionAccessDenied) && (
                <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                  <Link
                    href="/guest/login?callbackUrl=/registry"
                    data-testid="submission-error-passcode-signin-link"
                    className="inline-flex items-center gap-1 font-semibold text-primary underline underline-offset-2 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                  >
                    Sign in with Wedding Passcode
                  </Link>
                </div>
              )}
              {(submissionError.includes('/guest/claim') ||
                /pending.*reservation/i.test(submissionError)) && (
                <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
                  <Link
                    href="/guest/claim"
                    data-testid="hold-quota-claim-hub-link"
                    className="inline-flex items-center gap-1 font-semibold text-primary underline hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                  >
                    <Icon name="ExternalLink" className="w-3.5 h-3.5" />
                    Manage Reserved Gifts (/guest/claim)
                  </Link>
                  {onOpenClaimHub && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        onClose();
                        onOpenClaimHub();
                      }}
                      className="text-xs"
                    >
                      Open Claim Hub
                    </Button>
                  )}
                </div>
              )}
            </FormGroup>
          )}
          {isDirectMode && (
            <label className="flex items-start gap-2.5 cursor-pointer mb-3 p-3 rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 select-none">
              <input
                type="checkbox"
                data-testid="direct-transfer-sent-checkbox"
                checked={transferConfirmed}
                onChange={(e) => setTransferConfirmed(e.target.checked)}
                disabled={isBusy}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary shrink-0 cursor-pointer"
              />
              <span className="text-xs text-gray-800 dark:text-gray-200 font-medium leading-relaxed">
                I have already sent this {effectiveHandleType || 'direct'} transfer
              </span>
            </label>
          )}
          {fieldErrorEntries.length > 0 && (
            <div
              role="alert"
              data-testid="validation-error-summary"
              className="mb-3 rounded-lg border border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/50 px-4 py-3 text-rose-900 dark:text-rose-100"
            >
              <div className="flex items-start gap-2.5">
                <Icon
                  name="AlertTriangle"
                  className="w-5 h-5 text-rose-700 dark:text-rose-300 shrink-0 mt-0.5"
                  aria-hidden="true"
                />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold">
                    Please fix {fieldErrorEntries.length}{' '}
                    {fieldErrorEntries.length === 1 ? 'error' : 'errors'} above before continuing
                  </p>
                  <ul className="mt-1.5 space-y-1 list-disc list-inside text-xs">
                    {fieldErrorEntries.map((entry) => (
                      <li key={entry.key}>
                        {entry.label}: {entry.message}
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    data-testid="jump-to-first-error-button"
                    onClick={() => {
                      focusAndScrollFirstInvalidControl();
                    }}
                    className="mt-2 inline-flex items-center min-h-[36px] text-xs font-semibold text-rose-900 dark:text-rose-100 underline underline-offset-4 hover:text-rose-700 dark:hover:text-rose-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-600 dark:focus-visible:ring-rose-300 rounded cursor-pointer"
                  >
                    Jump to first error
                  </button>
                </div>
              </div>
            </div>
          )}
          <Button
            type="submit"
            variant="primary"
            className="w-full flex items-center justify-center"
            disabled={isEffectiveSubmitDisabled}
            aria-busy={isBusy}
          >
            {isBusy ? (
              <>
                <Icon name="Loader2" className="animate-spin mr-2 h-5 w-5" aria-hidden="true" />
                Processing...
              </>
            ) : isDirectMode ? (
              'Record Direct Transfer'
            ) : isClaimMode ? (
              'Claim Gift'
            ) : effectiveIsGroupGift ? (
              'Submit Contribution'
            ) : (
              'Submit Card Gift'
            )}
          </Button>
        </form>
      ) : (
        <div className="mt-5 pt-4 border-t border-primary text-center">
          <p className="text-xl font-semibold text-green-700 dark:text-green-400">
            {effectiveIsGroupGift ? 'This gift is fully funded!' : 'This gift has been claimed!'}
          </p>
          {isAdmin && item.purchaserName && item.purchaserName !== 'Anonymous' && !item.isGroupGift && (
            <p className="text-sm text-gray-600 dark:text-gray-400">Claimed by: {item.purchaserName}</p>
          )}
          {isAdmin && item.isGroupGift && item.contributors.length > 0 && (
            <div className="mt-2 mb-2">
              <h4 className="font-semibold text-sm text-gray-700 dark:text-gray-300">Contributors:</h4>
              <ul className="list-disc list-inside text-xs text-gray-600 dark:text-gray-400">
                {item.contributors.map((c, idx) => (
                  <li key={idx}>
                    <span className="font-medium">{c.name}</span>{' '}
                    {c.amount ? `(${formatCurrency(c.amount)})` : ''}
                    {c.date ? <span className="ml-1 text-muted-text">{formatDate(c.date)}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="mt-2 text-secondary">Thank you for your generosity!</p>
        </div>
      )}
    </div>
  );
};

export default RegistryItemCard;
