'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FormGroup,
  Label,
  Input,
  Textarea,
  FormMessage,
  focusFirstInvalidControl,
} from '@/components/ui/forms';
import { Button } from '@/components/ui/Button';
import { Container } from '@/components/ui/Layout';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { GuestHelpTrigger } from '@/components/guest/GuestHelpModal';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import { withBasePath } from '@/lib/basePath';
import {
  safeReadSessionJson,
  safeWriteSessionJson,
  setGuestSurfaceDirty,
  useGuestBeforeUnloadGuard,
} from '@/utils/guestDraftSync';
import {
  validatePublicAddressCollectInput,
  type PublicAddressFieldKey,
} from '@/utils/publicAddressValidation';

type AddressFieldKey = PublicAddressFieldKey;

interface ChildMemberFormItem {
  id: string;
  fullName: string;
  dietaryNotes: string;
}

const MAIN_ADDRESS_FIELD_KEYS = [
  'guestName',
  'householdName',
  'email',
  'phone',
  'dietaryNotes',
  'addressLine1',
  'addressLine2',
  'city',
  'state',
  'zipCode',
  'country',
  'notes',
] as const;

const ADDRESS_FIELD_KEYS: ReadonlyArray<AddressFieldKey> = MAIN_ADDRESS_FIELD_KEYS;

const PARTNER_FIELD_KEYS = ['fullName', 'email', 'phone', 'dietaryNotes'] as const;
const CHILD_FIELD_KEYS = ['fullName', 'dietaryNotes'] as const;

const PUBLIC_ADDRESS_COLLECT_DRAFT_KEY = 'wedding_public_address_collect_draft_v1';
const PUBLIC_ADDRESS_COLLECT_SURFACE_ID = 'guest-public-address-collect';
const PUBLIC_ADDRESS_SERVER_ERROR_MESSAGE =
  'We ran into a temporary server issue while saving your mailing address. Your entries are still here—please try again.';

interface PublicAddressCollectDraft {
  formData?: Partial<Record<AddressFieldKey, string>>;
  showPartner?: boolean;
  partnerData?: Partial<Record<(typeof PARTNER_FIELD_KEYS)[number], string>>;
  childrenList?: Array<{
    id?: string;
    fullName?: string;
    dietaryNotes?: string;
  }>;
}

function asDraftString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function extractErrorsList(node: unknown): string[] {
  if (!node || typeof node !== 'object') return [];
  const errs = (node as { _errors?: unknown })._errors;
  return Array.isArray(errs)
    ? errs.filter((m: unknown): m is string => typeof m === 'string' && Boolean(m.trim()))
    : [];
}

function extractFieldErrors(details: unknown): Partial<Record<AddressFieldKey, string>> {
  if (!details || typeof details !== 'object') return {};
  const record = details as Record<string, unknown>;
  const mapped: Partial<Record<AddressFieldKey, string>> = {};

  const assignIfValid = (key: AddressFieldKey, rawEntry: unknown) => {
    if (!rawEntry || mapped[key]) return;
    if (typeof rawEntry === 'string' && rawEntry.trim()) {
      mapped[key] = rawEntry;
      return;
    }
    if (Array.isArray(rawEntry) && typeof rawEntry[0] === 'string' && rawEntry[0].trim()) {
      mapped[key] = rawEntry[0];
      return;
    }
    if (typeof rawEntry === 'object') {
      const errs = (rawEntry as { _errors?: unknown })._errors;
      if (Array.isArray(errs) && typeof errs[0] === 'string' && errs[0].trim()) {
        mapped[key] = errs[0];
      }
    }
  };

  for (const field of ADDRESS_FIELD_KEYS) {
    assignIfValid(field, record[field]);
  }
  assignIfValid('phone', record.mobile);
  assignIfValid('phone', record.phoneNumber);

  if (record.partner && typeof record.partner === 'object' && !Array.isArray(record.partner)) {
    const partnerRecord = record.partner as Record<string, unknown>;
    for (const field of PARTNER_FIELD_KEYS) {
      assignIfValid(`partner.${field}`, partnerRecord[field]);
    }
  }

  if (record.children && typeof record.children === 'object') {
    const childrenRecord = record.children as Record<string, unknown>;
    for (const [rawIdx, childEntry] of Object.entries(childrenRecord)) {
      if (!/^\d+$/.test(rawIdx)) continue;
      if (!childEntry || typeof childEntry !== 'object' || Array.isArray(childEntry)) continue;
      const idx = Number(rawIdx);
      const childRecord = childEntry as Record<string, unknown>;
      for (const field of CHILD_FIELD_KEYS) {
        assignIfValid(`children.${idx}.${field}`, childRecord[field]);
      }
    }
  }

  return mapped;
}

export default function GuestAddressCollectPage() {
  const [formData, setFormData] = useState({
    guestName: '',
    householdName: '',
    email: '',
    phone: '',
    dietaryNotes: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    zipCode: '',
    country: '',
    notes: '',
    website: '', // Honeypot field
  });
  const [showPartner, setShowPartner] = useState(false);
  const [partnerData, setPartnerData] = useState({
    fullName: '',
    email: '',
    phone: '',
    dietaryNotes: '',
  });
  const [childrenList, setChildrenList] = useState<ChildMemberFormItem[]>([]);
  const nextChildSeqRef = useRef(1);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRetryableError, setIsRetryableError] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<AddressFieldKey, string>>>({});
  const [invalidFocusTick, setInvalidFocusTick] = useState(0);
  const [statusAnnouncement, setStatusAnnouncement] = useState('');
  const formRef = useRef<HTMLFormElement | null>(null);
  const resetButtonRef = useRef<HTMLButtonElement | null>(null);
  const retryButtonRef = useRef<HTMLButtonElement | null>(null);
  const isSubmittingRef = useRef(false);
  const hasRestoredDraftRef = useRef(false);
  const { requestFocusHandoff } = useFocusHandoff();

  const isDirty = useMemo(() => {
    if (submitted) return false;
    const hasMainData = MAIN_ADDRESS_FIELD_KEYS.some((key) => Boolean(formData[key]));
    const hasPartnerData = PARTNER_FIELD_KEYS.some((key) => Boolean(partnerData[key]));
    const hasChildrenData =
      childrenList.length > 0 &&
      childrenList.some((child) => Boolean(child.fullName || child.dietaryNotes));
    return hasMainData || hasPartnerData || hasChildrenData;
  }, [childrenList, formData, partnerData, submitted]);

  useEffect(() => {
    const stored = safeReadSessionJson<PublicAddressCollectDraft>(PUBLIC_ADDRESS_COLLECT_DRAFT_KEY);
    if (!stored || typeof stored !== 'object') {
      hasRestoredDraftRef.current = true;
      return;
    }

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      const storedForm = stored.formData;
      if (storedForm && typeof storedForm === 'object') {
        const restoredMain = {
          guestName: asDraftString(storedForm.guestName),
          householdName: asDraftString(storedForm.householdName),
          email: asDraftString(storedForm.email),
          phone: asDraftString(storedForm.phone),
          dietaryNotes: asDraftString(storedForm.dietaryNotes),
          addressLine1: asDraftString(storedForm.addressLine1),
          addressLine2: asDraftString(storedForm.addressLine2),
          city: asDraftString(storedForm.city),
          state: asDraftString(storedForm.state),
          zipCode: asDraftString(storedForm.zipCode),
          country: asDraftString(storedForm.country),
          notes: asDraftString(storedForm.notes),
          website: '', // Never restore honeypot field
        };
        if (MAIN_ADDRESS_FIELD_KEYS.some((key) => Boolean(restoredMain[key]))) {
          setFormData(restoredMain);
        }
      }

      const storedPartner = stored.partnerData;
      if (storedPartner && typeof storedPartner === 'object') {
        const restoredPartner = {
          fullName: asDraftString(storedPartner.fullName),
          email: asDraftString(storedPartner.email),
          phone: asDraftString(storedPartner.phone),
          dietaryNotes: asDraftString(storedPartner.dietaryNotes),
        };
        const hasPartnerValues = PARTNER_FIELD_KEYS.some((key) => Boolean(restoredPartner[key]));
        if (stored.showPartner || hasPartnerValues) {
          setShowPartner(true);
          setPartnerData(restoredPartner);
        }
      } else if (stored.showPartner) {
        setShowPartner(true);
      }

      if (Array.isArray(stored.childrenList) && stored.childrenList.length > 0) {
        let maxSeq = nextChildSeqRef.current - 1;
        const restoredChildren: ChildMemberFormItem[] = stored.childrenList
          .slice(0, 10)
          .filter((item): item is NonNullable<PublicAddressCollectDraft['childrenList']>[number] =>
            Boolean(item && typeof item === 'object')
          )
          .map((item, idx) => {
            const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `child-${idx + 1}`;
            const seqMatch = /^child-(\d+)$/.exec(rawId);
            if (seqMatch) {
              maxSeq = Math.max(maxSeq, Number(seqMatch[1]));
            }
            return {
              id: rawId,
              fullName: asDraftString(item.fullName),
              dietaryNotes: asDraftString(item.dietaryNotes),
            };
          });
        nextChildSeqRef.current = Math.max(nextChildSeqRef.current, maxSeq + 1, restoredChildren.length + 1);
        if (restoredChildren.length > 0) {
          setChildrenList(restoredChildren);
        }
      }
      hasRestoredDraftRef.current = true;
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hasRestoredDraftRef.current) return;
    if (submitted || !isDirty) {
      safeWriteSessionJson(PUBLIC_ADDRESS_COLLECT_DRAFT_KEY, null);
      return;
    }
    const { website: _honeypot, ...draftFormData } = formData;
    safeWriteSessionJson<PublicAddressCollectDraft>(PUBLIC_ADDRESS_COLLECT_DRAFT_KEY, {
      formData: draftFormData,
      showPartner,
      partnerData,
      childrenList,
    });
  }, [childrenList, formData, isDirty, partnerData, showPartner, submitted]);

  useEffect(() => {
    setGuestSurfaceDirty(PUBLIC_ADDRESS_COLLECT_SURFACE_ID, isDirty);
    return () => {
      setGuestSurfaceDirty(PUBLIC_ADDRESS_COLLECT_SURFACE_ID, false);
    };
  }, [isDirty]);

  useGuestBeforeUnloadGuard(!submitted);

  useEffect(() => {
    if (invalidFocusTick === 0) return;
    focusFirstInvalidControl(formRef.current);
  }, [invalidFocusTick]);

  const clearFieldError = (field: AddressFieldKey) => {
    if (fieldErrors[field]) {
      const nextFieldErrors = { ...fieldErrors };
      delete nextFieldErrors[field];
      setFieldErrors(nextFieldErrors);
      if (Object.keys(nextFieldErrors).length === 0 && errorMessage) {
        setErrorMessage(null);
        setIsRetryableError(false);
      }
    } else if (errorMessage && Object.keys(fieldErrors).length === 0) {
      setErrorMessage(null);
      setIsRetryableError(false);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (isSubmitting || isSubmittingRef.current) return;
    const { name, value } = e.target;
    const field = name as AddressFieldKey;
    setFormData((prev) => ({ ...prev, [name]: value }));
    clearFieldError(field);
  };

  const handlePartnerFieldChange = (
    field: (typeof PARTNER_FIELD_KEYS)[number],
    value: string
  ) => {
    if (isSubmitting || isSubmittingRef.current) return;
    setPartnerData((prev) => ({ ...prev, [field]: value }));
    clearFieldError(`partner.${field}`);
  };

  const handleChildFieldChange = (
    childId: string,
    idx: number,
    field: (typeof CHILD_FIELD_KEYS)[number],
    value: string
  ) => {
    if (isSubmitting || isSubmittingRef.current) return;
    setChildrenList((prev) =>
      prev.map((item) => (item.id === childId ? { ...item, [field]: value } : item))
    );
    clearFieldError(`children.${idx}.${field}`);
  };

  const submitAddressForm = async () => {
    if (isSubmitting || isSubmittingRef.current) {
      return;
    }

    setErrorMessage(null);
    setIsRetryableError(false);
    setFieldErrors({});

    const hasPartnerValues =
      showPartner &&
      Boolean(
        partnerData.fullName.trim() ||
          partnerData.email.trim() ||
          partnerData.phone.trim() ||
          partnerData.dietaryNotes.trim()
      );

    const rawPayload = {
      guestName: formData.guestName.trim(),
      householdName: formData.householdName.trim() || undefined,
      email: formData.email.trim() || undefined,
      phone: formData.phone.trim() || undefined,
      dietaryNotes: formData.dietaryNotes.trim() || undefined,
      addressLine1: formData.addressLine1.trim() || undefined,
      addressLine2: formData.addressLine2.trim() || undefined,
      city: formData.city.trim() || undefined,
      state: formData.state.trim() || undefined,
      zipCode: formData.zipCode.trim() || undefined,
      country: formData.country.trim() || undefined,
      notes: formData.notes.trim() || undefined,
      ...(showPartner && partnerData.fullName.trim()
        ? {
          partner: {
            fullName: partnerData.fullName.trim(),
            email: partnerData.email.trim() || undefined,
            phone: partnerData.phone.trim() || undefined,
            dietaryNotes: partnerData.dietaryNotes.trim() || undefined,
          },
        }
        : {}),
      ...(childrenList.length > 0
        ? {
          children: childrenList.map((child) => ({
            fullName: child.fullName.trim(),
            dietaryNotes: child.dietaryNotes.trim() || undefined,
          })),
        }
        : {}),
      website: formData.website, // Honeypot
    };

    if (!formData.website.trim()) {
      const manualErrors: Partial<Record<AddressFieldKey, string>> = {};
      if (showPartner && hasPartnerValues && !partnerData.fullName.trim()) {
        manualErrors['partner.fullName'] =
          'Please enter your partner or spouse’s full name, or remove the partner section.';
      }
      for (let idx = 0; idx < childrenList.length; idx++) {
        if (!childrenList[idx].fullName.trim()) {
          manualErrors[`children.${idx}.fullName`] =
            `Please enter a full name for Child #${idx + 1}, or remove the row.`;
        }
      }

      const validationInput =
        showPartner && hasPartnerValues && !partnerData.fullName.trim()
          ? {
            ...rawPayload,
            partner: {
              fullName: '',
              email: partnerData.email.trim() || undefined,
              phone: partnerData.phone.trim() || undefined,
              dietaryNotes: partnerData.dietaryNotes.trim() || undefined,
            },
          }
          : rawPayload;

      const validation = validatePublicAddressCollectInput(validationInput);
      const mergedFieldErrors: Partial<Record<AddressFieldKey, string>> = {
        ...validation.fieldErrors,
        ...manualErrors,
      };
      const mergedCount = Object.keys(mergedFieldErrors).length;

      if (!validation.valid || mergedCount > 0) {
        setFieldErrors(mergedFieldErrors);
        const arrayLevelError =
          validation.rootError &&
          validation.rootError !== 'Please correct the highlighted fields before submitting.'
            ? validation.rootError
            : null;
        if (arrayLevelError) {
          setErrorMessage(arrayLevelError);
        } else if (mergedCount > 1) {
          setErrorMessage('Please correct the highlighted fields before submitting.');
        }
        setInvalidFocusTick((prev) => prev + 1);
        return;
      }
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const response = await fetch(withBasePath('/api/guest/address/public'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(rawPayload),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok || !data?.success) {
        const mappedErrors = extractFieldErrors(data?.details);
        const detailsRecord =
          data?.details && typeof data.details === 'object'
            ? (data.details as Record<string, unknown>)
            : undefined;
        const rootErrors = [
          ...extractErrorsList(data?.details),
          ...extractErrorsList(detailsRecord?.children),
          ...extractErrorsList(detailsRecord?.partner),
        ];
        const mappedCount = Object.keys(mappedErrors).length;

        if (mappedCount > 0) {
          setFieldErrors(mappedErrors);
          const fieldMessages = new Set(Object.values(mappedErrors).filter(Boolean));
          if (rootErrors.length > 0) {
            setErrorMessage(rootErrors[0]);
          } else if (mappedCount > 1) {
            setErrorMessage(
              data?.error && !fieldMessages.has(data.error)
                ? data.error
                : 'Please correct the highlighted fields before submitting.'
            );
          }
          setInvalidFocusTick((prev) => prev + 1);
          return;
        }

        if (rootErrors.length > 0) {
          setErrorMessage(rootErrors[0]);
          requestFocusHandoff('input[name="guestName"]');
          return;
        }

        const serverFallback =
          response.status >= 500 || !data
            ? PUBLIC_ADDRESS_SERVER_ERROR_MESSAGE
            : 'Failed to submit address. Please try again.';
        const resolvedError =
          typeof data?.error === 'string' && data.error.trim()
            ? data.error
            : serverFallback;
        const shouldAllowRetry = response.status >= 500 || response.status === 429 || !data;
        setErrorMessage(resolvedError);
        setIsRetryableError(shouldAllowRetry);
        if (shouldAllowRetry) {
          requestFocusHandoff(() => retryButtonRef.current, {
            fallback: 'input[name="guestName"]',
          });
        } else {
          requestFocusHandoff('input[name="guestName"]');
        }
        return;
      }

      safeWriteSessionJson(PUBLIC_ADDRESS_COLLECT_DRAFT_KEY, null);
      setGuestSurfaceDirty(PUBLIC_ADDRESS_COLLECT_SURFACE_ID, false);
      requestFocusHandoff(() => resetButtonRef.current);
      setStatusAnnouncement('Mailing address submitted successfully.');
      setSubmitted(true);
    } catch (err: unknown) {
      const isSyntaxErr = err instanceof SyntaxError;
      const errMsg =
        !isSyntaxErr && err instanceof Error && err.message.trim()
          ? err.message
          : PUBLIC_ADDRESS_SERVER_ERROR_MESSAGE;
      setErrorMessage(errMsg);
      setIsRetryableError(true);
      requestFocusHandoff(() => retryButtonRef.current, {
        fallback: 'input[name="guestName"]',
      });
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    await submitAddressForm();
  };

  const handleReset = () => {
    safeWriteSessionJson(PUBLIC_ADDRESS_COLLECT_DRAFT_KEY, null);
    setGuestSurfaceDirty(PUBLIC_ADDRESS_COLLECT_SURFACE_ID, false);
    setFormData({
      guestName: '',
      householdName: '',
      email: '',
      phone: '',
      dietaryNotes: '',
      addressLine1: '',
      addressLine2: '',
      city: '',
      state: '',
      zipCode: '',
      country: '',
      notes: '',
      website: '',
    });
    setShowPartner(false);
    setPartnerData({
      fullName: '',
      email: '',
      phone: '',
      dietaryNotes: '',
    });
    setChildrenList([]);
    setSubmitted(false);
    setErrorMessage(null);
    setIsRetryableError(false);
    setFieldErrors({});
    setStatusAnnouncement('Mailing address form reset. Ready for another household.');
    requestFocusHandoff('input[name="guestName"]');
  };

  return (
    <Container className="max-w-none py-12 px-4 sm:px-6 bg-container">
      <LiveStatusRegion data-testid="address-collect-status">
        {statusAnnouncement}
      </LiveStatusRegion>
      {submitted ? (
        <div className="max-w-md w-full bg-card rounded-2xl shadow-card p-8 border border-card-border text-center">
          <div className="w-16 h-16 bg-green-100 dark:bg-green-900/50 text-green-600 dark:text-green-400 rounded-full flex items-center justify-center mx-auto mb-4 text-3xl">
            ✓
          </div>
          <h1 className="text-2xl font-extrabold text-heading mb-2">
            Address Received!
          </h1>
          <p className="text-muted text-sm mb-6">
            Thank you for providing your mailing details. The couple looks forward to sending your save-the-date or invitation!
          </p>
          <Button ref={resetButtonRef} variant="primary" onClick={handleReset} className="w-full">
            Submit Another Address
          </Button>
          <div className="mt-4 flex justify-center">
            <GuestHelpTrigger defaultCategory="passcode" label="Need Help?" />
          </div>
        </div>
      ) : (
        <div className="max-w-lg w-full bg-card rounded-2xl shadow-card p-8 border border-card-border">
          <div className="text-center mb-8">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-heading">
              Mailing Address Form
            </h1>
            <p className="text-sm text-muted mt-2">
              Please share your physical postal address so the couple can send invitations and wedding updates.
            </p>
            <div className="mt-3 flex justify-center">
              <GuestHelpTrigger defaultCategory="passcode" label="Need Help?" />
            </div>
          </div>

          {errorMessage && (
            <div
              id="address-collect-error"
              role="alert"
              aria-live="assertive"
              aria-atomic="true"
              className="mb-6 p-4 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 text-sm font-medium flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
            >
              <span>{errorMessage}</span>
              {isRetryableError && (
                <Button
                  ref={retryButtonRef}
                  type="button"
                  variant="outline"
                  size="sm"
                  busy={isSubmitting}
                  onClick={() => void submitAddressForm()}
                  className="shrink-0 self-start sm:self-center"
                >
                  Retry Submission
                </Button>
              )}
            </div>
          )}

          <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-4">
            {/* Honeypot Field (Hidden from human users) */}
            <div className="hidden" aria-hidden="true" style={{ display: 'none' }}>
              <label htmlFor="website">Website</label>
              <input
                type="text"
                id="website"
                name="website"
                value={formData.website}
                onChange={handleChange}
                tabIndex={-1}
                autoComplete="off"
              />
            </div>

            <FormGroup
              required
              busy={isSubmitting}
              state={fieldErrors.guestName ? 'error' : 'default'}
            >
              <Label>Full Name</Label>
              <Input
                type="text"
                name="guestName"
                placeholder="e.g. Jane Doe"
                value={formData.guestName}
                onChange={handleChange}
                autoComplete="name"
                busy={isSubmitting}
                maxLength={100}
              />
              {fieldErrors.guestName && (
                <FormMessage
                  id="guestName-error"
                  role={errorMessage ? 'none' : undefined}
                >
                  {fieldErrors.guestName}
                </FormMessage>
              )}
            </FormGroup>

            <FormGroup
              busy={isSubmitting}
              state={fieldErrors.householdName ? 'error' : 'default'}
            >
              <Label>Household Name (Optional)</Label>
              <Input
                type="text"
                name="householdName"
                placeholder="e.g. The Doe Family"
                value={formData.householdName}
                onChange={handleChange}
                autoComplete="organization"
                busy={isSubmitting}
                maxLength={100}
              />
              {fieldErrors.householdName && (
                <FormMessage
                  id="householdName-error"
                  role={errorMessage ? 'none' : undefined}
                >
                  {fieldErrors.householdName}
                </FormMessage>
              )}
            </FormGroup>

            <FormGroup
              busy={isSubmitting}
              state={fieldErrors.email ? 'error' : 'default'}
            >
              <Label>Email Address (Optional)</Label>
              <Input
                type="email"
                name="email"
                placeholder="jane@example.com"
                value={formData.email}
                onChange={handleChange}
                autoComplete="email"
                busy={isSubmitting}
              />
              {fieldErrors.email && (
                <FormMessage
                  id="email-error"
                  role={errorMessage ? 'none' : undefined}
                >
                  {fieldErrors.email}
                </FormMessage>
              )}
            </FormGroup>

            <FormGroup
              busy={isSubmitting}
              state={fieldErrors.phone ? 'error' : 'default'}
            >
              <Label>Phone Number (Optional)</Label>
              <Input
                type="tel"
                name="phone"
                placeholder="+1 (555) 123-4567"
                value={formData.phone}
                onChange={handleChange}
                autoComplete="tel"
                busy={isSubmitting}
                maxLength={30}
              />
              {fieldErrors.phone && (
                <FormMessage
                  id="phone-error"
                  role={errorMessage ? 'none' : undefined}
                >
                  {fieldErrors.phone}
                </FormMessage>
              )}
            </FormGroup>

            <FormGroup
              busy={isSubmitting}
              state={fieldErrors.dietaryNotes ? 'error' : 'default'}
            >
              <Label>Standing Allergies / Dietary Restrictions (Optional)</Label>
              <Input
                type="text"
                name="dietaryNotes"
                placeholder="e.g. Nut allergy, Gluten-Free, Vegetarian"
                value={formData.dietaryNotes}
                onChange={handleChange}
                busy={isSubmitting}
                maxLength={500}
              />
              {fieldErrors.dietaryNotes && (
                <FormMessage
                  id="dietaryNotes-error"
                  role={errorMessage ? 'none' : undefined}
                >
                  {fieldErrors.dietaryNotes}
                </FormMessage>
              )}
            </FormGroup>

            {/* Optional Partner / Spouse & Children Household Roster */}
            <div
              data-testid="collect-household-members-section"
              className="rounded-xl border border-gray-200 dark:border-zinc-700 bg-gray-50 dark:bg-zinc-900/50 p-4 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-bold text-gray-900 dark:text-zinc-100">
                    Partner &amp; Children (Optional)
                  </h2>
                  <p className="text-xs text-gray-600 dark:text-zinc-300">
                    Include your spouse/partner or children living in your household.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {!showPartner && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isSubmitting}
                      data-testid="collect-add-partner-button"
                      onClick={() => {
                        setShowPartner(true);
                        setStatusAnnouncement('Partner or spouse section added.');
                        requestFocusHandoff('#partner-fullName');
                      }}
                    >
                      + Add Partner / Spouse
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isSubmitting || childrenList.length >= 10}
                    data-testid="collect-add-child-button"
                    onClick={() => {
                      const id = `child-${nextChildSeqRef.current++}`;
                      const nextNumber = childrenList.length + 1;
                      setChildrenList((prev) => [...prev, { id, fullName: '', dietaryNotes: '' }]);
                      setStatusAnnouncement(`Added Child #${nextNumber}.`);
                      requestFocusHandoff(`#child-fullName-${id}`);
                    }}
                  >
                    + Add Child
                  </Button>
                </div>
              </div>

              {showPartner && (
                <div
                  data-testid="collect-partner-section"
                  className="rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 p-3.5 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-zinc-200">
                      Partner / Spouse Details
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={isSubmitting}
                      onClick={() => {
                        setShowPartner(false);
                        setPartnerData({ fullName: '', email: '', phone: '', dietaryNotes: '' });
                        const nextFieldErrors = { ...fieldErrors };
                        for (const field of PARTNER_FIELD_KEYS) {
                          delete nextFieldErrors[`partner.${field}`];
                        }
                        setFieldErrors(nextFieldErrors);
                        if (Object.keys(nextFieldErrors).length === 0 && errorMessage) {
                          setErrorMessage(null);
                        }
                        setStatusAnnouncement('Partner or spouse section removed.');
                        requestFocusHandoff('[data-testid="collect-add-partner-button"]');
                      }}
                    >
                      Remove Partner
                    </Button>
                  </div>

                  <FormGroup
                    busy={isSubmitting}
                    state={fieldErrors['partner.fullName'] ? 'error' : 'default'}
                  >
                    <Label htmlFor="partner-fullName">Partner Full Name</Label>
                    <Input
                      id="partner-fullName"
                      type="text"
                      sizeVariant="compact"
                      placeholder="e.g. Alex Doe"
                      value={partnerData.fullName}
                      onChange={(e) => handlePartnerFieldChange('fullName', e.target.value)}
                      busy={isSubmitting}
                      maxLength={100}
                    />
                    {fieldErrors['partner.fullName'] && (
                      <FormMessage
                        id="partner-fullName-error"
                        role={errorMessage ? 'none' : undefined}
                      >
                        {fieldErrors['partner.fullName']}
                      </FormMessage>
                    )}
                  </FormGroup>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <FormGroup
                      busy={isSubmitting}
                      state={fieldErrors['partner.email'] ? 'error' : 'default'}
                    >
                      <Label htmlFor="partner-email">Partner Email (Optional)</Label>
                      <Input
                        id="partner-email"
                        type="email"
                        sizeVariant="compact"
                        placeholder="alex@example.com"
                        value={partnerData.email}
                        onChange={(e) => handlePartnerFieldChange('email', e.target.value)}
                        busy={isSubmitting}
                      />
                      {fieldErrors['partner.email'] && (
                        <FormMessage
                          id="partner-email-error"
                          role={errorMessage ? 'none' : undefined}
                        >
                          {fieldErrors['partner.email']}
                        </FormMessage>
                      )}
                    </FormGroup>

                    <FormGroup
                      busy={isSubmitting}
                      state={fieldErrors['partner.phone'] ? 'error' : 'default'}
                    >
                      <Label htmlFor="partner-phone">Partner Phone (Optional)</Label>
                      <Input
                        id="partner-phone"
                        type="tel"
                        sizeVariant="compact"
                        placeholder="+1 (555) 987-6543"
                        value={partnerData.phone}
                        onChange={(e) => handlePartnerFieldChange('phone', e.target.value)}
                        busy={isSubmitting}
                        maxLength={30}
                      />
                      {fieldErrors['partner.phone'] && (
                        <FormMessage
                          id="partner-phone-error"
                          role={errorMessage ? 'none' : undefined}
                        >
                          {fieldErrors['partner.phone']}
                        </FormMessage>
                      )}
                    </FormGroup>
                  </div>

                  <FormGroup
                    busy={isSubmitting}
                    state={fieldErrors['partner.dietaryNotes'] ? 'error' : 'default'}
                  >
                    <Label htmlFor="partner-dietaryNotes">
                      Partner Standing Allergies (Optional)
                    </Label>
                    <Input
                      id="partner-dietaryNotes"
                      type="text"
                      sizeVariant="compact"
                      placeholder="e.g. Tree nut allergy"
                      value={partnerData.dietaryNotes}
                      onChange={(e) => handlePartnerFieldChange('dietaryNotes', e.target.value)}
                      busy={isSubmitting}
                      maxLength={500}
                    />
                    {fieldErrors['partner.dietaryNotes'] && (
                      <FormMessage
                        id="partner-dietaryNotes-error"
                        role={errorMessage ? 'none' : undefined}
                      >
                        {fieldErrors['partner.dietaryNotes']}
                      </FormMessage>
                    )}
                  </FormGroup>
                </div>
              )}

              {childrenList.length > 0 && (
                <div className="space-y-3">
                  {childrenList.map((child, idx) => (
                    <div
                      key={child.id}
                      data-testid={`collect-child-row-${idx}`}
                      className="rounded-lg border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 p-3.5 space-y-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-zinc-200">
                          {`Child #${idx + 1}`}
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove Child #${idx + 1}`}
                          disabled={isSubmitting}
                          onClick={() => {
                            const nextLength = childrenList.length - 1;
                            setChildrenList((prev) => prev.filter((item) => item.id !== child.id));
                            const nextFieldErrors: Partial<Record<AddressFieldKey, string>> = {};
                            for (const [key, msg] of Object.entries(fieldErrors) as Array<
                              [AddressFieldKey, string | undefined]
                            >) {
                              if (!msg) continue;
                              const match = /^children\.(\d+)\.(fullName|dietaryNotes)$/.exec(key);
                              if (!match) {
                                nextFieldErrors[key] = msg;
                                continue;
                              }
                              const errIdx = Number(match[1]);
                              const errField = match[2] as (typeof CHILD_FIELD_KEYS)[number];
                              if (errIdx === idx) {
                                continue;
                              }
                              if (errIdx > idx) {
                                const shiftedMessage =
                                  errField === 'fullName' &&
                                  msg ===
                                    `Please enter a full name for Child #${errIdx + 1}, or remove the row.`
                                    ? `Please enter a full name for Child #${errIdx}, or remove the row.`
                                    : msg;
                                nextFieldErrors[`children.${errIdx - 1}.${errField}`] =
                                  shiftedMessage;
                              } else {
                                nextFieldErrors[key] = msg;
                              }
                            }
                            setFieldErrors(nextFieldErrors);
                            if (Object.keys(nextFieldErrors).length === 0 && errorMessage) {
                              setErrorMessage(null);
                            }
                            setStatusAnnouncement(`Removed Child #${idx + 1}.`);
                            if (nextLength > 0) {
                              const successorIdx = Math.min(idx, nextLength - 1);
                              requestFocusHandoff(
                                `[data-testid="collect-child-row-${successorIdx}"] button`,
                                { fallback: '[data-testid="collect-add-child-button"]' }
                              );
                            } else {
                              requestFocusHandoff('[data-testid="collect-add-child-button"]');
                            }
                          }}
                        >
                          Remove
                        </Button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <FormGroup
                          busy={isSubmitting}
                          state={fieldErrors[`children.${idx}.fullName`] ? 'error' : 'default'}
                        >
                          <Label htmlFor={`child-fullName-${child.id}`}>
                            {`Child #${idx + 1} Full Name`}
                          </Label>
                          <Input
                            id={`child-fullName-${child.id}`}
                            type="text"
                            sizeVariant="compact"
                            placeholder="e.g. Leo Doe"
                            value={child.fullName}
                            onChange={(e) =>
                              handleChildFieldChange(child.id, idx, 'fullName', e.target.value)
                            }
                            busy={isSubmitting}
                            maxLength={100}
                          />
                          {fieldErrors[`children.${idx}.fullName`] && (
                            <FormMessage
                              id={`child-fullName-${child.id}-error`}
                              role={errorMessage ? 'none' : undefined}
                            >
                              {fieldErrors[`children.${idx}.fullName`]}
                            </FormMessage>
                          )}
                        </FormGroup>

                        <FormGroup
                          busy={isSubmitting}
                          state={fieldErrors[`children.${idx}.dietaryNotes`] ? 'error' : 'default'}
                        >
                          <Label htmlFor={`child-dietary-${child.id}`}>
                            {`Child #${idx + 1} Standing Allergies (Optional)`}
                          </Label>
                          <Input
                            id={`child-dietary-${child.id}`}
                            type="text"
                            sizeVariant="compact"
                            placeholder="e.g. Dairy-Free, Kids meal"
                            value={child.dietaryNotes}
                            onChange={(e) =>
                              handleChildFieldChange(child.id, idx, 'dietaryNotes', e.target.value)
                            }
                            busy={isSubmitting}
                            maxLength={500}
                          />
                          {fieldErrors[`children.${idx}.dietaryNotes`] && (
                            <FormMessage
                              id={`child-dietary-${child.id}-error`}
                              role={errorMessage ? 'none' : undefined}
                            >
                              {fieldErrors[`children.${idx}.dietaryNotes`]}
                            </FormMessage>
                          )}
                        </FormGroup>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <FormGroup
              required
              busy={isSubmitting}
              state={fieldErrors.addressLine1 ? 'error' : 'default'}
            >
              <Label>Street Address Line 1</Label>
              <Input
                type="text"
                name="addressLine1"
                placeholder="123 Main Street"
                value={formData.addressLine1}
                onChange={handleChange}
                autoComplete="address-line1"
                busy={isSubmitting}
                maxLength={150}
              />
              {fieldErrors.addressLine1 && (
                <FormMessage
                  id="addressLine1-error"
                  role={errorMessage ? 'none' : undefined}
                >
                  {fieldErrors.addressLine1}
                </FormMessage>
              )}
            </FormGroup>

            <FormGroup
              busy={isSubmitting}
              state={fieldErrors.addressLine2 ? 'error' : 'default'}
            >
              <Label>Address Line 2 (Optional)</Label>
              <Input
                type="text"
                name="addressLine2"
                placeholder="Apt, Suite, Unit, etc."
                value={formData.addressLine2}
                onChange={handleChange}
                autoComplete="address-line2"
                busy={isSubmitting}
                maxLength={150}
              />
              {fieldErrors.addressLine2 && (
                <FormMessage
                  id="addressLine2-error"
                  role={errorMessage ? 'none' : undefined}
                >
                  {fieldErrors.addressLine2}
                </FormMessage>
              )}
            </FormGroup>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormGroup
                required
                busy={isSubmitting}
                state={fieldErrors.city ? 'error' : 'default'}
              >
                <Label>City</Label>
                <Input
                  type="text"
                  name="city"
                  placeholder="San Francisco"
                  value={formData.city}
                  onChange={handleChange}
                  autoComplete="address-level2"
                  busy={isSubmitting}
                  maxLength={100}
                />
                {fieldErrors.city && (
                  <FormMessage
                    id="city-error"
                    role={errorMessage ? 'none' : undefined}
                  >
                    {fieldErrors.city}
                  </FormMessage>
                )}
              </FormGroup>

              <FormGroup
                required
                busy={isSubmitting}
                state={fieldErrors.state ? 'error' : 'default'}
              >
                <Label>State / Province</Label>
                <Input
                  type="text"
                  name="state"
                  placeholder="CA"
                  value={formData.state}
                  onChange={handleChange}
                  autoComplete="address-level1"
                  busy={isSubmitting}
                  maxLength={100}
                />
                {fieldErrors.state && (
                  <FormMessage
                    id="state-error"
                    role={errorMessage ? 'none' : undefined}
                  >
                    {fieldErrors.state}
                  </FormMessage>
                )}
              </FormGroup>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FormGroup
                required
                busy={isSubmitting}
                state={fieldErrors.zipCode ? 'error' : 'default'}
              >
                <Label>ZIP / Postal Code</Label>
                <Input
                  type="text"
                  name="zipCode"
                  placeholder="94102"
                  value={formData.zipCode}
                  onChange={handleChange}
                  autoComplete="postal-code"
                  busy={isSubmitting}
                  maxLength={20}
                />
                {fieldErrors.zipCode && (
                  <FormMessage
                    id="zipCode-error"
                    role={errorMessage ? 'none' : undefined}
                  >
                    {fieldErrors.zipCode}
                  </FormMessage>
                )}
              </FormGroup>

              <FormGroup
                busy={isSubmitting}
                state={fieldErrors.country ? 'error' : 'default'}
              >
                <Label>Country (Optional)</Label>
                <Input
                  type="text"
                  name="country"
                  placeholder="United States"
                  value={formData.country}
                  onChange={handleChange}
                  autoComplete="country-name"
                  busy={isSubmitting}
                  maxLength={100}
                />
                {fieldErrors.country && (
                  <FormMessage
                    id="country-error"
                    role={errorMessage ? 'none' : undefined}
                  >
                    {fieldErrors.country}
                  </FormMessage>
                )}
              </FormGroup>
            </div>

            <FormGroup
              busy={isSubmitting}
              state={fieldErrors.notes ? 'error' : 'default'}
            >
              <Label>Household Notes (Optional)</Label>
              <Textarea
                name="notes"
                rows={3}
                placeholder="Family members, children names, or mailing instructions (please save dietary needs for your RSVP)"
                value={formData.notes}
                onChange={handleChange}
                busy={isSubmitting}
                maxLength={1000}
              />
              {fieldErrors.notes && (
                <FormMessage
                  id="notes-error"
                  role={errorMessage ? 'none' : undefined}
                >
                  {fieldErrors.notes}
                </FormMessage>
              )}
            </FormGroup>

            <Button
              type="submit"
              variant="primary"
              className="w-full mt-6 py-3 font-bold text-base"
              busy={isSubmitting}
            >
              {isSubmitting ? 'Submitting Address...' : 'Submit Address'}
            </Button>
          </form>
        </div>
      )}
    </Container>
  );
}
