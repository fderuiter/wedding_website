'use client';

import {
  memo,
  Profiler,
  type ProfilerOnRenderCallback,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useId,
} from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@/components/ui/ToastProvider';
import { Button } from '@/components/ui/Button';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import {
  Dialog,
  DEFAULT_CONFIRM_DISCARD_MESSAGE,
  useDialogRequestClose,
} from '@/components/ui/Dialog';
import { Input, Label, Textarea, FormGroup } from '@/components/ui/forms';
import { Switch } from '@/components/ui/Switch';
import { SegmentedTabs, SegmentedTabPanel } from '@/components/ui/SegmentedTabs';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/Table';
import { formatCurrency, formatDate } from '@/utils/intl';
import type { ProgressMetrics } from '@/features/registry';
import {
  ContributorLifecycleBadge,
  THANK_YOU_TEMPLATES,
  hasAddressCollectionTag,
  substituteThankYouTemplateTokens,
} from '@/features/registry';
import {
  resolveAddressCollectionMatches,
  type AddressCollectionMatchResult,
} from '@/utils/invitationValidation';
import { useMenuPopup } from '@/hooks/useMenuPopup';
import { useMenuNavigation } from '@/hooks/useMenuNavigation';
import { useFocusHandoff } from '@/hooks/useFocusHandoff';
import { withBasePath } from '@/lib/basePath';
import { downloadExportBlob } from '@/utils/exportDownload';

interface ThankYouContributorItem {
  id: string;
  name: string;
  email?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
  country?: string | null;
  message?: string | null;
  amount: number;
  refundedAmount?: number;
  status?: string;
  reminderEmailSentAt?: string | null;
  date: string;
  thankYouStatus: 'Unsent' | 'Sent' | 'Not Needed' | string;
  thankYouSentAt?: string | null;
  thankYouEmailSentAt?: string | null;
  thankYouNote?: string | null;
  stripePaymentIntentId?: string | null;
  stripeChargeId?: string | null;
  transactionTimestamp?: string | null;
  retailerOrderNumber?: string | null;
  carrier?: string | null;
  trackingNumber?: string | null;
  registryItemId?: string | null;
  registryItem?: {
    id: string;
    name: string;
    category?: string;
  } | null;
  invitationCodeId?: string | null;
  invitationCode?: {
    id?: string;
    code?: string;
    guestName?: string;
    email?: string | null;
    householdName?: string | null;
    addressLine1?: string | null;
    addressLine2?: string | null;
    city?: string | null;
    state?: string | null;
    zipCode?: string | null;
    country?: string | null;
  } | null;
}

interface InvitationHouseholdOption {
  id: string;
  code: string;
  guestName: string;
  email?: string | null;
  householdName?: string | null;
  partyTags?: string[] | null;
  isSample?: boolean;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
  country?: string | null;
}

interface RegistryItemOption {
  id: string;
  name: string;
  category?: string;
}

function resolveDisplayAddress(item: ThankYouContributorItem): {
  summary: string | null;
  source: 'contributor' | 'household' | 'none';
} {
  const contribParts = [
    item.addressLine1?.trim(),
    item.addressLine2?.trim(),
    item.city?.trim(),
    item.state?.trim(),
    item.zipCode?.trim(),
    item.country?.trim(),
  ].filter(Boolean);

  if (contribParts.length > 0) {
    const cityState = [item.city?.trim(), item.state?.trim()].filter(Boolean).join(', ');
    const line = [
      item.addressLine1?.trim(),
      item.addressLine2?.trim(),
      [cityState, item.zipCode?.trim()].filter(Boolean).join(' '),
    ]
      .filter(Boolean)
      .join(', ');
    return { summary: line || contribParts.join(', '), source: 'contributor' };
  }

  const invite = item.invitationCode;
  const inviteParts = [
    invite?.addressLine1?.trim(),
    invite?.addressLine2?.trim(),
    invite?.city?.trim(),
    invite?.state?.trim(),
    invite?.zipCode?.trim(),
    invite?.country?.trim(),
  ].filter(Boolean);

  if (inviteParts.length > 0) {
    const cityState = [invite?.city?.trim(), invite?.state?.trim()].filter(Boolean).join(', ');
    const line = [
      invite?.addressLine1?.trim(),
      invite?.addressLine2?.trim(),
      [cityState, invite?.zipCode?.trim()].filter(Boolean).join(' '),
    ]
      .filter(Boolean)
      .join(', ');
    return { summary: line || inviteParts.join(', '), source: 'household' };
  }

  return { summary: null, source: 'none' };
}

type ThankYouMetrics = ProgressMetrics;

type ThankYouStatusFilter = 'All' | 'Unsent' | 'Sent' | 'Not Needed';
type ContributorLifecycleFilter = 'CONFIRMED' | 'ALL' | 'RESERVED' | 'CANCELLED' | 'REFUNDED';

const STATUS_TAB_IDS: Record<ThankYouStatusFilter, string> = {
  All: 'thank-you-status-tab-all',
  Unsent: 'thank-you-status-tab-unsent',
  Sent: 'thank-you-status-tab-sent',
  'Not Needed': 'thank-you-status-tab-not-needed',
};

interface ThankYouPagination {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

interface ThankYouNotesQuery {
  statusFilter: ThankYouStatusFilter;
  contributorStatusFilter: ContributorLifecycleFilter;
  searchQuery: string;
  page: number;
  pageSize: number;
}

interface ThankYouNotesSnapshot {
  items: ThankYouContributorItem[];
  metrics: ThankYouMetrics;
  pagination: ThankYouPagination | null;
}

interface ThankYouNotesSetters {
  setItems: React.Dispatch<React.SetStateAction<ThankYouContributorItem[]>>;
  setMetrics: React.Dispatch<React.SetStateAction<ThankYouMetrics>>;
  setPagination: React.Dispatch<React.SetStateAction<ThankYouPagination>>;
  setError: React.Dispatch<React.SetStateAction<string | null>>;
}

const SEARCH_DEBOUNCE_MS = 250;

const DEFAULT_THANK_YOU_METRICS: ThankYouMetrics = {
  total: 0,
  sent: 0,
  unsent: 0,
  notNeeded: 0,
  thanked: 0,
  completionPercentage: 0,
};

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

async function requestThankYouNotes(
  query: ThankYouNotesQuery,
  signal?: AbortSignal
): Promise<ThankYouNotesSnapshot> {
  const params = new URLSearchParams();
  if (query.statusFilter !== 'All') {
    params.set('status', query.statusFilter);
  }
  if (query.contributorStatusFilter !== 'CONFIRMED') {
    params.set('contributorStatus', query.contributorStatusFilter);
  }
  if (query.searchQuery.trim()) {
    params.set('search', query.searchQuery.trim());
  }
  params.set('page', query.page.toString());
  params.set('pageSize', query.pageSize.toString());

  const url = withBasePath(`/api/admin/thank-you-notes?${params.toString()}`);
  const res = signal ? await fetch(url, { signal }) : await fetch(url);
  if (!res.ok) {
    throw new Error('Failed to fetch thank-you notes.');
  }
  const data = await res.json();
  return {
    items: data.items || [],
    metrics: data.metrics || DEFAULT_THANK_YOU_METRICS,
    pagination: data.pagination || null,
  };
}

function applyThankYouNotesSnapshot(
  snapshot: ThankYouNotesSnapshot,
  setters: ThankYouNotesSetters
): void {
  setters.setItems(snapshot.items);
  setters.setMetrics(snapshot.metrics);
  if (snapshot.pagination) {
    setters.setPagination(snapshot.pagination);
  }
  setters.setError(null);
}

function formatThankYouNotesError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const candidate = (err as { message?: unknown }).message;
    if (typeof candidate === 'string' && candidate) {
      return candidate;
    }
  }
  return 'An error occurred while loading thank-you notes.';
}

function normalizeThankYouStatus(status: string | undefined): 'Unsent' | 'Sent' | 'Not Needed' {
  if (status === 'Sent' || status === 'Not Needed') {
    return status;
  }
  return 'Unsent';
}

function getStatusBadge(status: string) {
  const st = (status || 'Unsent').trim();
  if (st === 'Sent') {
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300 border border-green-300 dark:border-green-700">
        Sent
      </span>
    );
  }
  if (st === 'Not Needed') {
    return (
      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300 border border-blue-300 dark:border-blue-700">
        Not Needed
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
      Unsent
    </span>
  );
}

function getInitialComposerBody(item: ThankYouContributorItem): string {
  return (
    item.thankYouNote?.trim() ||
    substituteThankYouTemplateTokens(THANK_YOU_TEMPLATES[0].template, {
      guestName: item.name || item.invitationCode?.guestName,
      giftName: item.registryItem?.name || 'wedding gift',
      amount: item.amount,
    })
  );
}

interface OfflineGiftFormProps {
  registryItemOptions: RegistryItemOption[];
  invitedHouseholdOptions: InvitationHouseholdOption[];
  onClose: () => void;
  onCreated: () => Promise<void>;
}

const OfflineGiftForm = memo(function OfflineGiftForm({
  registryItemOptions,
  invitedHouseholdOptions,
  onClose,
  onCreated,
}: OfflineGiftFormProps) {
  const { addToast } = useToast();

  const [offlineName, setOfflineName] = useState('');
  const [offlineEmail, setOfflineEmail] = useState('');
  const [offlineAmount, setOfflineAmount] = useState('');
  const [offlineRegistryItemId, setOfflineRegistryItemId] = useState('');
  const [offlineInvitationCodeId, setOfflineInvitationCodeId] = useState('');
  const [offlineStatus, setOfflineStatus] = useState<'Unsent' | 'Sent' | 'Not Needed'>('Unsent');
  const [offlineMessage, setOfflineMessage] = useState('');
  const [offlineNote, setOfflineNote] = useState('');
  const [offlineAddressLine1, setOfflineAddressLine1] = useState('');
  const [offlineAddressLine2, setOfflineAddressLine2] = useState('');
  const [offlineCity, setOfflineCity] = useState('');
  const [offlineState, setOfflineState] = useState('');
  const [offlineZipCode, setOfflineZipCode] = useState('');
  const [offlineCountry, setOfflineCountry] = useState('');
  const [isCreatingOffline, setIsCreatingOffline] = useState(false);

  const registryOptionElements = useMemo(
    () =>
      registryItemOptions.map((regItem) => (
        <option key={regItem.id} value={regItem.id}>
          {regItem.name}
          {regItem.category ? ` (${regItem.category})` : ''}
        </option>
      )),
    [registryItemOptions]
  );

  const householdOptionElements = useMemo(
    () =>
      invitedHouseholdOptions.map((inv) => (
        <option key={inv.id} value={inv.id}>
          {inv.householdName || inv.guestName} ({inv.code})
          {inv.addressLine1
            ? ` — ${inv.addressLine1}${inv.city ? `, ${inv.city}` : ''}`
            : ' — No address'}
        </option>
      )),
    [invitedHouseholdOptions]
  );

  const handleCreateOfflineGift = async (e: React.SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedName = offlineName.trim();
    const parsedAmount = Number(offlineAmount);

    if (!trimmedName) {
      addToast('Contributor name is required.', 'error');
      return;
    }
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      addToast('Gift value must be a positive number.', 'error');
      return;
    }

    setIsCreatingOffline(true);
    try {
      const res = await fetch(withBasePath('/api/admin/thank-you-notes'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          email: offlineEmail.trim() || null,
          amount: parsedAmount,
          registryItemId: offlineRegistryItemId || null,
          invitationCodeId: offlineInvitationCodeId || null,
          thankYouStatus: offlineStatus,
          message: offlineMessage.trim() || null,
          thankYouNote: offlineNote.trim() || null,
          addressLine1: offlineAddressLine1.trim() || null,
          addressLine2: offlineAddressLine2.trim() || null,
          city: offlineCity.trim() || null,
          state: offlineState.trim() || null,
          zipCode: offlineZipCode.trim() || null,
          country: offlineCountry.trim() || null,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to record offline gift.');
      }

      addToast('Offline gift recorded successfully.', 'success');
      await onCreated();
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message ? err.message : 'Failed to record offline gift.',
        'error'
      );
    } finally {
      setIsCreatingOffline(false);
    }
  };

  return (
    <section
      aria-labelledby="offline-gift-heading"
      className="bg-white dark:bg-gray-800 rounded-xl shadow p-6 border border-primary/40 dark:border-gray-700 space-y-4"
    >
      <div>
        <h2 id="offline-gift-heading" className="text-lg font-bold text-gray-900 dark:text-white">
          Record Offline Gift
        </h2>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Log cash, check, or off-registry physical gifts and optionally link them to a household mailing address.
        </p>
      </div>
      <form onSubmit={handleCreateOfflineGift} className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FormGroup>
          <Label htmlFor="offline-gift-name">Contributor Name</Label>
          <Input
            id="offline-gift-name"
            type="text"
            value={offlineName}
            onChange={(e) => setOfflineName(e.target.value)}
            placeholder="e.g., Aunt Clara & Uncle Bob"
            required
          />
        </FormGroup>
        <FormGroup>
          <Label htmlFor="offline-gift-amount">Gift Value ($)</Label>
          <Input
            id="offline-gift-amount"
            type="number"
            step="0.01"
            min="0.01"
            value={offlineAmount}
            onChange={(e) => setOfflineAmount(e.target.value)}
            placeholder="e.g., 100.00"
            required
          />
        </FormGroup>
        <FormGroup>
          <Label htmlFor="offline-gift-email">Contributor Email (Optional)</Label>
          <Input
            id="offline-gift-email"
            type="email"
            value={offlineEmail}
            onChange={(e) => setOfflineEmail(e.target.value)}
            placeholder="clara@example.com"
          />
        </FormGroup>
        <FormGroup>
          <Label htmlFor="offline-gift-item">Registry Item (Optional)</Label>
          <select
            id="offline-gift-item"
            value={offlineRegistryItemId}
            onChange={(e) => setOfflineRegistryItemId(e.target.value)}
            className="w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2 text-sm text-gray-900 dark:text-white"
          >
            <option value="">Off-Registry / Cash or Check Gift</option>
            {registryOptionElements}
          </select>
        </FormGroup>
        <FormGroup>
          <Label htmlFor="offline-gift-household">Household Mailing Address (Optional)</Label>
          <select
            id="offline-gift-household"
            value={offlineInvitationCodeId}
            onChange={(e) => setOfflineInvitationCodeId(e.target.value)}
            className="w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2 text-sm text-gray-900 dark:text-white"
          >
            <option value="">No linked household — enter return address below</option>
            {householdOptionElements}
          </select>
        </FormGroup>
        <FormGroup>
          <Label htmlFor="offline-gift-status">Thank-You Status</Label>
          <select
            id="offline-gift-status"
            value={offlineStatus}
            onChange={(e) => setOfflineStatus(normalizeThankYouStatus(e.target.value))}
            className="w-full rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 px-3 py-2 text-sm text-gray-900 dark:text-white"
          >
            <option value="Unsent">Unsent</option>
            <option value="Sent">Sent</option>
            <option value="Not Needed">Not Needed</option>
          </select>
        </FormGroup>
        <div className="md:col-span-2 bg-gray-50/80 dark:bg-gray-900/40 rounded-xl p-4 border border-gray-200 dark:border-gray-700 space-y-3">
          <h3 className="text-xs font-semibold text-gray-800 dark:text-gray-200 uppercase tracking-wider">
            Guest Physical Address for Label Printing
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-6 gap-3">
            <FormGroup className="md:col-span-4">
              <Label htmlFor="offline-gift-address-line1">Address Line 1</Label>
              <Input
                id="offline-gift-address-line1"
                type="text"
                value={offlineAddressLine1}
                onChange={(e) => setOfflineAddressLine1(e.target.value)}
                placeholder="418 Maple Avenue"
              />
            </FormGroup>
            <FormGroup className="md:col-span-2">
              <Label htmlFor="offline-gift-address-line2">Address Line 2</Label>
              <Input
                id="offline-gift-address-line2"
                type="text"
                value={offlineAddressLine2}
                onChange={(e) => setOfflineAddressLine2(e.target.value)}
                placeholder="Apt 3B"
              />
            </FormGroup>
            <FormGroup className="md:col-span-2">
              <Label htmlFor="offline-gift-city">City</Label>
              <Input
                id="offline-gift-city"
                type="text"
                value={offlineCity}
                onChange={(e) => setOfflineCity(e.target.value)}
                placeholder="Burlington"
              />
            </FormGroup>
            <FormGroup className="md:col-span-2">
              <Label htmlFor="offline-gift-state">State</Label>
              <Input
                id="offline-gift-state"
                type="text"
                value={offlineState}
                onChange={(e) => setOfflineState(e.target.value)}
                placeholder="VT"
              />
            </FormGroup>
            <FormGroup className="md:col-span-1">
              <Label htmlFor="offline-gift-zip">ZIP Code</Label>
              <Input
                id="offline-gift-zip"
                type="text"
                value={offlineZipCode}
                onChange={(e) => setOfflineZipCode(e.target.value)}
                placeholder="05401"
              />
            </FormGroup>
            <FormGroup className="md:col-span-1">
              <Label htmlFor="offline-gift-country">Country</Label>
              <Input
                id="offline-gift-country"
                type="text"
                value={offlineCountry}
                onChange={(e) => setOfflineCountry(e.target.value)}
                placeholder="USA"
              />
            </FormGroup>
          </div>
        </div>
        <FormGroup className="md:col-span-2">
          <Label htmlFor="offline-gift-message">Gift Description / Card Message (Optional)</Label>
          <Textarea
            id="offline-gift-message"
            rows={2}
            value={offlineMessage}
            onChange={(e) => setOfflineMessage(e.target.value)}
            placeholder="e.g., Crystal vase brought to reception"
          />
        </FormGroup>
        <FormGroup className="md:col-span-2">
          <Label htmlFor="offline-gift-note">Thank-You Note Draft (Optional)</Label>
          <Textarea
            id="offline-gift-note"
            rows={2}
            value={offlineNote}
            onChange={(e) => setOfflineNote(e.target.value)}
            placeholder="Draft a thank-you note..."
          />
        </FormGroup>
        <div className="md:col-span-2 flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={isCreatingOffline}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={isCreatingOffline}>
            {isCreatingOffline ? 'Saving...' : 'Save Offline Gift'}
          </Button>
        </div>
      </form>
    </section>
  );
});

interface ThankYouEmailComposerFormProps {
  composerItem: ThankYouContributorItem;
  onClose: () => void;
  onSent: () => Promise<void>;
  onDirtyChange: (isDirty: boolean) => void;
}

const DEFAULT_COMPOSER_SUBJECT = 'Thank you for your generous gift!';

function ThankYouEmailComposerForm({
  composerItem,
  onClose,
  onSent,
  onDirtyChange,
}: ThankYouEmailComposerFormProps) {
  const { addToast } = useToast();
  const dialogRequestClose = useDialogRequestClose();
  const handleRequestClose = dialogRequestClose ?? onClose;

  const initialRecipientEmail = useMemo(
    () => composerItem.email || composerItem.invitationCode?.email || '',
    [composerItem]
  );
  const initialBody = useMemo(() => getInitialComposerBody(composerItem), [composerItem]);

  const [composerTemplateId, setComposerTemplateId] = useState<string>('');
  const [composerRecipientEmail, setComposerRecipientEmail] = useState<string>(
    () => initialRecipientEmail
  );
  const [composerSubject, setComposerSubject] = useState<string>(DEFAULT_COMPOSER_SUBJECT);
  const [composerBody, setComposerBody] = useState<string>(() => initialBody);
  const [composerPreview, setComposerPreview] = useState<{
    subject: string;
    textBody: string;
    htmlBody: string;
    to: string | null;
    testRecipient: string | null;
  } | null>(null);
  const [composerSubmittingMode, setComposerSubmittingMode] = useState<
    'preview' | 'test' | 'send' | null
  >(null);

  const isDirty =
    composerRecipientEmail !== initialRecipientEmail ||
    composerSubject !== DEFAULT_COMPOSER_SUBJECT ||
    composerBody !== initialBody;

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange(false);
    };
  }, [onDirtyChange]);

  const handleComposerTemplateChange = (templateId: string) => {
    setComposerTemplateId(templateId);
    if (!templateId) return;
    const tmpl = THANK_YOU_TEMPLATES.find((t) => t.id === templateId);
    if (!tmpl) return;
    const populated = substituteThankYouTemplateTokens(tmpl.template, {
      guestName: composerItem.name || composerItem.invitationCode?.guestName,
      giftName: composerItem.registryItem?.name || 'wedding gift',
      amount: composerItem.amount,
    });
    setComposerBody(populated);
    setComposerPreview(null);
  };

  const handleComposerAction = async (mode: 'preview' | 'test' | 'send') => {
    if (!composerBody.trim()) {
      addToast('Please enter a thank-you message body.', 'error');
      return;
    }

    setComposerSubmittingMode(mode);
    try {
      const res = await fetch(
        withBasePath(`/api/admin/thank-you-notes/${encodeURIComponent(composerItem.id)}/send-email`),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode,
            subject: composerSubject.trim() || undefined,
            body: composerBody,
            recipientEmail: composerRecipientEmail.trim() || undefined,
          }),
        }
      );

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMessage =
          (typeof json?.error === 'string' ? json.error : json?.error?.message) ||
          `Failed to ${mode} thank-you email.`;
        throw new Error(errMessage);
      }
      const data = json?.data ?? json;

      if (mode === 'preview') {
        setComposerPreview({
          subject: data.subject || composerSubject,
          textBody: data.textBody || composerBody,
          htmlBody: data.htmlBody || '',
          to: data.to || null,
          testRecipient: data.testRecipient || null,
        });
      } else if (mode === 'test') {
        setComposerPreview({
          subject: data.subject || composerSubject,
          textBody: data.textBody || composerBody,
          htmlBody: data.htmlBody || '',
          to: data.to || null,
          testRecipient: data.testRecipient || null,
        });
        addToast(`Sent test thank-you email to ${data.to || 'couple inbox'}.`, 'success');
      } else {
        addToast(`Thank-you email sent to ${data.to || composerItem.name}.`, 'success');
        onDirtyChange(false);
        onClose();
        await onSent();
      }
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message ? err.message : 'Failed to process thank-you email.',
        'error'
      );
    } finally {
      setComposerSubmittingMode(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label
            htmlFor="thank-you-composer-template"
            className="block text-xs font-semibold text-gray-700 dark:text-gray-200 mb-1"
          >
            Starter Template
          </label>
          <select
            id="thank-you-composer-template"
            value={composerTemplateId}
            onChange={(e) => handleComposerTemplateChange(e.target.value)}
            className="w-full text-sm p-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
          >
            <option value="">Keep current draft...</option>
            {THANK_YOU_TEMPLATES.map((tmpl) => (
              <option key={tmpl.id} value={tmpl.id}>
                {tmpl.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label
            htmlFor="thank-you-composer-recipient"
            className="block text-xs font-semibold text-gray-700 dark:text-gray-200 mb-1"
          >
            Recipient Email
          </label>
          <input
            id="thank-you-composer-recipient"
            type="email"
            value={composerRecipientEmail}
            onChange={(e) => setComposerRecipientEmail(e.target.value)}
            placeholder="guest@example.com"
            className="w-full text-sm p-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
          />
        </div>
      </div>

      <div>
        <label
          htmlFor="thank-you-composer-subject"
          className="block text-xs font-semibold text-gray-700 dark:text-gray-200 mb-1"
        >
          Email Subject
        </label>
        <input
          id="thank-you-composer-subject"
          type="text"
          value={composerSubject}
          onChange={(e) => {
            setComposerSubject(e.target.value);
            setComposerPreview(null);
          }}
          placeholder="Thank you so much for your generous gift!"
          className="w-full text-sm p-2 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
        />
      </div>

      <div>
        <label
          htmlFor="thank-you-composer-body"
          className="block text-xs font-semibold text-gray-700 dark:text-gray-200 mb-1"
        >
          Message Body
        </label>
        <textarea
          id="thank-you-composer-body"
          rows={5}
          value={composerBody}
          onChange={(e) => {
            setComposerBody(e.target.value);
            setComposerPreview(null);
          }}
          placeholder="Write a personal thank-you message..."
          className="w-full text-sm p-2.5 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
        />
        <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">
          Supports placeholders: <code>{'{{guestName}}'}</code>, <code>{'{{giftName}}'}</code>,{' '}
          <code>{'{{amount}}'}</code>
        </p>
      </div>

      {composerPreview && (
        <div
          data-testid="thank-you-email-preview"
          className="rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/70 p-3 space-y-2 text-xs"
        >
          <div className="flex flex-wrap justify-between gap-2 border-b border-gray-200 dark:border-gray-700 pb-1.5">
            <div>
              <span className="font-semibold text-gray-700 dark:text-gray-200">Subject:</span>{' '}
              <span className="text-gray-900 dark:text-white">{composerPreview.subject}</span>
            </div>
            {composerPreview.to && (
              <div>
                <span className="font-semibold text-gray-700 dark:text-gray-200">To:</span>{' '}
                <span className="text-gray-800 dark:text-gray-200">{composerPreview.to}</span>
              </div>
            )}
          </div>
          <div className="whitespace-pre-wrap text-sm text-gray-800 dark:text-gray-100">
            {composerPreview.textBody}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-200 dark:border-gray-700">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={composerSubmittingMode !== null}
            onClick={() => void handleComposerAction('preview')}
          >
            {composerSubmittingMode === 'preview' ? 'Previewing...' : 'Preview Email'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={composerSubmittingMode !== null}
            onClick={() => void handleComposerAction('test')}
          >
            {composerSubmittingMode === 'test' ? 'Sending Test...' : 'Send Test Email'}
          </Button>
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={composerSubmittingMode !== null}
            onClick={handleRequestClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={composerSubmittingMode !== null}
            onClick={() => void handleComposerAction('send')}
          >
            {composerSubmittingMode === 'send' ? 'Sending...' : 'Send Thank-You Email'}
          </Button>
        </div>
      </div>
    </div>
  );
}

interface ThankYouEmailComposerModalProps {
  composerItem: ThankYouContributorItem | null;
  onClose: () => void;
  onSent: () => Promise<void>;
}

const ThankYouEmailComposerModal = memo(function ThankYouEmailComposerModal({
  composerItem,
  onClose,
  onSent,
}: ThankYouEmailComposerModalProps) {
  const [isDirty, setIsDirty] = useState(false);

  const handleClose = useCallback(() => {
    setIsDirty(false);
    onClose();
  }, [onClose]);

  return (
    <Dialog
      isOpen={Boolean(composerItem)}
      onClose={handleClose}
      isDirty={isDirty}
      title={
        composerItem
          ? `Compose Thank-You Email — ${composerItem.name}`
          : 'Compose Thank-You Email'
      }
      description="Select a starter template, customize the subject and message, preview the formatted email, or send a test copy before emailing the contributor."
      className="max-w-2xl"
    >
      {composerItem && (
        <ThankYouEmailComposerForm
          key={composerItem.id}
          composerItem={composerItem}
          onClose={handleClose}
          onSent={onSent}
          onDirtyChange={setIsDirty}
        />
      )}
    </Dialog>
  );
});

type EditTriggerSource = 'edit' | 'link-address';

interface ThankYouContributorRowProps {
  item: ThankYouContributorItem;
  isSelected: boolean;
  isPendingAction: boolean;
  onToggleSelect: (id: string) => void;
  onStartEditing: (item: ThankYouContributorItem, source?: EditTriggerSource) => void;
  onOpenEmailComposer: (item: ThankYouContributorItem) => void;
  onLifecycleAction: (
    item: ThankYouContributorItem,
    action: 'confirm' | 'remind' | 'void'
  ) => Promise<void>;
  onProfilerRender?: ProfilerOnRenderCallback;
}

const ThankYouContributorRow = memo(function ThankYouContributorRow({
  item,
  isSelected,
  isPendingAction,
  onToggleSelect,
  onStartEditing,
  onOpenEmailComposer,
  onLifecycleAction,
  onProfilerRender,
}: ThankYouContributorRowProps) {
  const resolvedAddress = useMemo(() => resolveDisplayAddress(item), [item]);
  const normalizedLifecycleStatus = (item.status || 'CONFIRMED').toUpperCase();

  const rowContent = (
    <TableRow className={isSelected ? 'bg-primary/5 dark:bg-primary/10' : undefined}>
      <TableCell className="text-center">
        <input
          id={`select-contributor-${item.id}`}
          type="checkbox"
          aria-label={`Select contributor ${item.name}`}
          checked={isSelected}
          onChange={() => onToggleSelect(item.id)}
          className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4"
        />
      </TableCell>

      <TableCell className="font-semibold text-gray-900 dark:text-white align-top">
        <div>{item.name}</div>
        {(item.email || item.invitationCode?.email) && (
          <div className="text-xs text-muted-text font-normal">
            {item.email || item.invitationCode?.email}
          </div>
        )}
        {(item.invitationCode?.guestName || item.invitationCode?.householdName) && (
          <div
            data-testid={`linked-household-${item.id}`}
            className="mt-1 inline-flex items-center gap-1 rounded bg-indigo-50 dark:bg-indigo-950/40 px-1.5 py-0.5 text-[11px] font-medium text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800"
          >
            Household: {item.invitationCode.guestName || item.invitationCode.householdName}
            {item.invitationCode.code ? ` (${item.invitationCode.code})` : ''}
          </div>
        )}
        {resolvedAddress.summary ? (
          <div
            data-testid={`resolved-address-${item.id}`}
            className="text-[11px] text-gray-600 dark:text-gray-300 font-normal truncate max-w-xs mt-1"
            title={resolvedAddress.summary}
          >
            📍 {resolvedAddress.summary}
          </div>
        ) : (
          <div className="mt-1 flex flex-wrap items-center gap-1.5 font-normal">
            <span className="text-[11px] text-gray-500 dark:text-gray-400 italic">
              No address on file
            </span>
            <button
              id={`link-address-btn-${item.id}`}
              type="button"
              onClick={() => onStartEditing(item, 'link-address')}
              aria-label={`Link Address for ${item.name}`}
              className="text-[11px] font-medium text-primary underline hover:opacity-80 focus:outline-none focus:ring-2 focus:ring-primary rounded"
            >
              Link Address
            </button>
          </div>
        )}
      </TableCell>

      <TableCell>
        <div className="font-medium text-gray-800 dark:text-gray-200">
          {item.registryItem?.name || 'General Registry'}
        </div>
        {item.registryItem?.category && (
          <div className="text-xs text-muted-text">{item.registryItem.category}</div>
        )}
        {(item.retailerOrderNumber || item.carrier || item.trackingNumber) && (
          <div
            data-testid={`order-tracking-summary-${item.id}`}
            className="mt-1.5 space-y-0.5 rounded border border-sky-200 dark:border-sky-800/60 bg-sky-50/70 dark:bg-sky-950/30 px-2 py-1 text-[11px] text-sky-900 dark:text-sky-200"
          >
            {item.retailerOrderNumber && (
              <div>
                <span className="font-semibold">Order #:</span>{' '}
                <span className="font-mono">{item.retailerOrderNumber}</span>
              </div>
            )}
            {(item.carrier || item.trackingNumber) && (
              <div>
                <span className="font-semibold">Tracking:</span>{' '}
                <span>{[item.carrier, item.trackingNumber].filter(Boolean).join(' • ')}</span>
              </div>
            )}
          </div>
        )}
      </TableCell>

      <TableCell>
        <div
          className={`font-semibold ${
            normalizedLifecycleStatus === 'CANCELLED' || normalizedLifecycleStatus === 'REFUNDED'
              ? 'line-through text-gray-500 dark:text-gray-400'
              : ''
          }`}
        >
          {formatCurrency(item.amount)}
        </div>
        <div className="text-xs text-muted-text">{formatDate(item.date)}</div>
        <div className="mt-1">
          <ContributorLifecycleBadge
            status={item.status}
            amount={item.amount}
            refundedAmount={item.refundedAmount}
            contributorId={item.id}
          />
        </div>
        {(item.stripeChargeId || item.stripePaymentIntentId) && (
          <div
            className="mt-0.5 text-[10px] font-mono text-status-success-text font-medium truncate max-w-[120px]"
            title={`Stripe Ref: ${item.stripeChargeId || item.stripePaymentIntentId}`}
          >
            Ref: {item.stripeChargeId || item.stripePaymentIntentId}
          </div>
        )}
      </TableCell>

      <TableCell>{getStatusBadge(item.thankYouStatus)}</TableCell>

      <TableCell className="text-xs text-gray-600 dark:text-gray-300">
        <div className="space-y-0.5">
          <div>
            {item.thankYouSentAt ? (
              formatDate(item.thankYouSentAt)
            ) : (
              <span className="text-gray-500 dark:text-gray-400">—</span>
            )}
          </div>
          {item.thankYouEmailSentAt && (
            <div className="text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
              Emailed {formatDate(item.thankYouEmailSentAt)}
            </div>
          )}
        </div>
      </TableCell>

      <TableCell className="max-w-xs">
        <div className="text-xs text-gray-700 dark:text-gray-300 space-y-1 max-w-xs">
          {item.message && (
            <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 p-1.5 rounded border border-amber-200 dark:border-amber-800">
              <span className="font-semibold block text-[10px] uppercase text-status-warning-text">
                Guest Message:
              </span>
              <p className="italic whitespace-pre-wrap">{item.message}</p>
            </div>
          )}
          <div className="truncate">
            {item.thankYouNote ? (
              <span title={item.thankYouNote}>{item.thankYouNote}</span>
            ) : (
              <span className="text-muted-text italic">No note added</span>
            )}
          </div>
        </div>
      </TableCell>

      <TableCell className="text-right space-x-2">
        <div className="inline-flex flex-wrap justify-end gap-1.5">
          {normalizedLifecycleStatus === 'RESERVED' && (
            <>
              <Button
                size="sm"
                variant="primary"
                disabled={isPendingAction}
                onClick={() => void onLifecycleAction(item, 'confirm')}
                aria-label={`Confirm contribution from ${item.name}`}
              >
                Confirm
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={isPendingAction}
                onClick={() => void onLifecycleAction(item, 'remind')}
                aria-label={`Send polite reminder to ${item.name}`}
              >
                Polite Reminder
              </Button>
            </>
          )}
          {normalizedLifecycleStatus !== 'CANCELLED' &&
            normalizedLifecycleStatus !== 'REFUNDED' && (
            <Button
              size="sm"
              variant="danger"
              disabled={isPendingAction}
              onClick={() => void onLifecycleAction(item, 'void')}
              aria-label={`Void contribution from ${item.name}`}
            >
              Void
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => onOpenEmailComposer(item)}
            srContext={`for ${item.name}`}
          >
            Send Email
          </Button>
          <Button
            id={`edit-note-btn-${item.id}`}
            size="sm"
            variant="secondary"
            onClick={() => onStartEditing(item, 'edit')}
            aria-label={`Edit thank-you note for ${item.name}`}
          >
            Edit
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );

  return onProfilerRender ? (
    <Profiler id={`thank-you-row-${item.id}`} onRender={onProfilerRender}>
      {rowContent}
    </Profiler>
  ) : (
    rowContent
  );
});

interface ThankYouRowEditorProps {
  item: ThankYouContributorItem;
  isSelected: boolean;
  invitedHouseholdOptions: InvitationHouseholdOption[];
  onToggleSelect: (id: string) => void;
  onCancel: () => void;
  onSaved: () => Promise<void>;
  onDirtyChange?: (isDirty: boolean) => void;
  onProfilerRender?: ProfilerOnRenderCallback;
}

const ThankYouRowEditor = memo(function ThankYouRowEditor({
  item,
  isSelected,
  invitedHouseholdOptions,
  onToggleSelect,
  onCancel,
  onSaved,
  onDirtyChange,
  onProfilerRender,
}: ThankYouRowEditorProps) {
  const { addToast, confirm } = useToast();

  const initialValues = useMemo(
    () => ({
      status: normalizeThankYouStatus(item.thankYouStatus),
      note: item.thankYouNote || '',
      sentAt: item.thankYouSentAt ? new Date(item.thankYouSentAt).toISOString().split('T')[0] : '',
      addressLine1: item.addressLine1 || '',
      addressLine2: item.addressLine2 || '',
      city: item.city || '',
      state: item.state || '',
      zipCode: item.zipCode || '',
      country: item.country || '',
      invitationCodeId: item.invitationCodeId ?? item.invitationCode?.id ?? null,
    }),
    [item]
  );

  const [editStatus, setEditStatus] = useState<'Unsent' | 'Sent' | 'Not Needed'>(
    () => initialValues.status
  );
  const [editNote, setEditNote] = useState<string>(() => initialValues.note);
  const [editSentAt, setEditSentAt] = useState<string>(() => initialValues.sentAt);
  const [editAddressLine1, setEditAddressLine1] = useState<string>(
    () => initialValues.addressLine1
  );
  const [editAddressLine2, setEditAddressLine2] = useState<string>(
    () => initialValues.addressLine2
  );
  const [editCity, setEditCity] = useState<string>(() => initialValues.city);
  const [editState, setEditState] = useState<string>(() => initialValues.state);
  const [editZipCode, setEditZipCode] = useState<string>(() => initialValues.zipCode);
  const [editCountry, setEditCountry] = useState<string>(() => initialValues.country);
  const [editInvitationCodeId, setEditInvitationCodeId] = useState<string | null>(
    () => initialValues.invitationCodeId
  );
  const [editLinkedHouseholdLabel, setEditLinkedHouseholdLabel] = useState<string>(() =>
    item.invitationCode?.guestName || item.invitationCode?.householdName
      ? `${item.invitationCode.householdName || item.invitationCode.guestName}${item.invitationCode.code ? ` (${item.invitationCode.code})` : ''}`
      : ''
  );
  const [syncAddressToGuest, setSyncAddressToGuest] = useState<boolean>(false);
  const [householdSearchQuery, setHouseholdSearchQuery] = useState<string>('');
  const [completedHouseholdSearchQuery, setCompletedHouseholdSearchQuery] = useState<string>('');
  const [householdResults, setHouseholdResults] = useState<InvitationHouseholdOption[]>([]);
  const [isSearchingHouseholds, setIsSearchingHouseholds] = useState<boolean>(false);
  const [selectedTemplate, setSelectedTemplate] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);

  const isDirty = useMemo(
    () =>
      editStatus !== initialValues.status ||
      editNote !== initialValues.note ||
      editSentAt !== initialValues.sentAt ||
      editAddressLine1 !== initialValues.addressLine1 ||
      editAddressLine2 !== initialValues.addressLine2 ||
      editCity !== initialValues.city ||
      editState !== initialValues.state ||
      editZipCode !== initialValues.zipCode ||
      editCountry !== initialValues.country ||
      editInvitationCodeId !== initialValues.invitationCodeId ||
      syncAddressToGuest,
    [
      editStatus,
      editNote,
      editSentAt,
      editAddressLine1,
      editAddressLine2,
      editCity,
      editState,
      editZipCode,
      editCountry,
      editInvitationCodeId,
      syncAddressToGuest,
      initialValues,
    ]
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  const householdSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const householdSearchAbortRef = useRef<AbortController | null>(null);
  const householdSearchRequestIdRef = useRef<number>(0);

  const resolvedAddress = useMemo(() => resolveDisplayAddress(item), [item]);
  const normalizedLifecycleStatus = (item.status || 'CONFIRMED').toUpperCase();

  const invitedHouseholdOptionIdSet = useMemo(
    () => new Set(invitedHouseholdOptions.map((opt) => opt.id)),
    [invitedHouseholdOptions]
  );

  const invitedHouseholdSelectOptions = useMemo(
    () =>
      invitedHouseholdOptions.map((inv) => (
        <option key={inv.id} value={inv.id}>
          {inv.householdName || inv.guestName} ({inv.code})
          {inv.addressLine1
            ? ` — ${inv.addressLine1}${inv.city ? `, ${inv.city}` : ''}`
            : ' — No address'}
        </option>
      )),
    [invitedHouseholdOptions]
  );

  const abortHouseholdSearch = useCallback(() => {
    if (householdSearchTimerRef.current !== null) {
      clearTimeout(householdSearchTimerRef.current);
      householdSearchTimerRef.current = null;
    }
    if (householdSearchAbortRef.current) {
      householdSearchAbortRef.current.abort();
      householdSearchAbortRef.current = null;
    }
    householdSearchRequestIdRef.current += 1;
  }, []);

  useEffect(() => {
    return () => {
      abortHouseholdSearch();
    };
  }, [abortHouseholdSearch]);

  const handleHouseholdSearch = (query: string) => {
    setHouseholdSearchQuery(query);
    abortHouseholdSearch();

    const trimmed = query.trim();
    if (!trimmed) {
      setHouseholdResults([]);
      setCompletedHouseholdSearchQuery('');
      setIsSearchingHouseholds(false);
      return;
    }

    const requestId = householdSearchRequestIdRef.current;
    setCompletedHouseholdSearchQuery('');
    setIsSearchingHouseholds(true);

    householdSearchTimerRef.current = setTimeout(() => {
      householdSearchTimerRef.current = null;
      if (requestId !== householdSearchRequestIdRef.current) {
        return;
      }

      const controller = new AbortController();
      householdSearchAbortRef.current = controller;

      const params = new URLSearchParams({ search: trimmed, limit: '8' });
      void fetch(withBasePath(`/api/admin/invitation-codes/catalog?${params.toString()}`), {
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) {
            throw new Error('Failed to search guest households.');
          }
          const json = await res.json();
          if (controller.signal.aborted || requestId !== householdSearchRequestIdRef.current) {
            return;
          }
          const payload = json?.data ?? json;
          setHouseholdResults(Array.isArray(payload?.items) ? payload.items : []);
          setCompletedHouseholdSearchQuery(trimmed);
        })
        .catch((err: unknown) => {
          if (
            controller.signal.aborted ||
            isAbortError(err) ||
            requestId !== householdSearchRequestIdRef.current
          ) {
            return;
          }
          setHouseholdResults([]);
          setCompletedHouseholdSearchQuery(trimmed);
        })
        .finally(() => {
          if (householdSearchAbortRef.current === controller) {
            householdSearchAbortRef.current = null;
          }
          if (!controller.signal.aborted && requestId === householdSearchRequestIdRef.current) {
            setIsSearchingHouseholds(false);
          }
        });
    }, SEARCH_DEBOUNCE_MS);
  };

  const handleSelectHousehold = (household: InvitationHouseholdOption) => {
    abortHouseholdSearch();
    setIsSearchingHouseholds(false);
    setEditInvitationCodeId(household.id);
    setEditLinkedHouseholdLabel(
      `${household.guestName}${household.code ? ` (${household.code})` : ''}`
    );
    setHouseholdSearchQuery('');
    setCompletedHouseholdSearchQuery('');
    setHouseholdResults([]);
    if (
      !editAddressLine1.trim() &&
      !editCity.trim() &&
      !editState.trim() &&
      !editZipCode.trim() &&
      household.addressLine1
    ) {
      setEditAddressLine1(household.addressLine1 || '');
      setEditAddressLine2(household.addressLine2 || '');
      setEditCity(household.city || '');
      setEditState(household.state || '');
      setEditZipCode(household.zipCode || '');
      setEditCountry(household.country || '');
    }
  };

  const handleUnlinkHousehold = () => {
    setEditInvitationCodeId(null);
    setEditLinkedHouseholdLabel('');
    setSyncAddressToGuest(false);
  };

  const handleTemplateSelect = async (templateId: string) => {
    if (!templateId) {
      setSelectedTemplate('');
      return;
    }

    const templateObj = THANK_YOU_TEMPLATES.find((t) => t.id === templateId);
    if (!templateObj) return;

    if (editNote.trim().length > 0) {
      const isConfirmed = await confirm(
        'Replacing the note with a template will overwrite your existing text. Are you sure you want to proceed?'
      );

      if (!isConfirmed) {
        setSelectedTemplate('');
        return;
      }
    }

    setSelectedTemplate(templateId);
    const populated = substituteThankYouTemplateTokens(templateObj.template, {
      guestName: item.name || item.invitationCode?.guestName,
      giftName: item.registryItem?.name,
      amount: item.amount,
    });
    setEditNote(populated);
  };

  const saveIndividualEdit = async () => {
    setIsSaving(true);
    try {
      const payload: Record<string, unknown> = {
        thankYouStatus: editStatus,
        thankYouNote: editNote.trim() || null,
        thankYouSentAt: editSentAt ? new Date(editSentAt).toISOString() : null,
        invitationCodeId: editInvitationCodeId || null,
        addressLine1: editAddressLine1.trim() || null,
        addressLine2: editAddressLine2.trim() || null,
        city: editCity.trim() || null,
        state: editState.trim() || null,
        zipCode: editZipCode.trim() || null,
        country: editCountry.trim() || null,
        ...(syncAddressToGuest && editInvitationCodeId ? { syncAddressToGuest: true } : {}),
      };

      const res = await fetch(withBasePath(`/api/admin/thank-you-notes/${item.id}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Failed to update thank-you note.');
      }

      addToast('Thank-you note record updated successfully.', 'success');
      abortHouseholdSearch();
      setIsSearchingHouseholds(false);
      onDirtyChange?.(false);
      await onSaved();
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message ? err.message : 'Failed to update record.',
        'error'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const trimmedHouseholdQuery = householdSearchQuery.trim();
  const hasCompletedHouseholdSearch =
    !isSearchingHouseholds &&
    trimmedHouseholdQuery.length > 0 &&
    completedHouseholdSearchQuery === trimmedHouseholdQuery;
  const hasCompletedEmptyHouseholdSearch =
    hasCompletedHouseholdSearch && householdResults.length === 0;
  const householdSearchStatusMessage = isSearchingHouseholds
    ? 'Searching households...'
    : hasCompletedHouseholdSearch
      ? householdResults.length === 0
        ? 'No matching households found'
        : `${householdResults.length} matching ${householdResults.length === 1 ? 'household' : 'households'} found`
      : '';

  const rowContent = (
    <TableRow className={isSelected ? 'bg-primary/5 dark:bg-primary/10' : undefined}>
      <TableCell className="text-center">
        <input
          id={`select-contributor-${item.id}`}
          type="checkbox"
          aria-label={`Select contributor ${item.name}`}
          checked={isSelected}
          onChange={() => onToggleSelect(item.id)}
          className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4"
        />
      </TableCell>

      <TableCell className="font-semibold text-gray-900 dark:text-white align-top">
        <div>{item.name}</div>
        {(item.email || item.invitationCode?.email) && (
          <div className="text-xs text-muted-text font-normal">
            {item.email || item.invitationCode?.email}
          </div>
        )}
        {(item.invitationCode?.guestName || item.invitationCode?.householdName) && (
          <div
            data-testid={`linked-household-${item.id}`}
            className="mt-1 inline-flex items-center gap-1 rounded bg-indigo-50 dark:bg-indigo-950/40 px-1.5 py-0.5 text-[11px] font-medium text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800"
          >
            Household: {item.invitationCode.guestName || item.invitationCode.householdName}
            {item.invitationCode.code ? ` (${item.invitationCode.code})` : ''}
          </div>
        )}
        {resolvedAddress.summary ? (
          <div
            data-testid={`resolved-address-${item.id}`}
            className="text-[11px] text-gray-600 dark:text-gray-300 font-normal truncate max-w-xs mt-1"
            title={resolvedAddress.summary}
          >
            📍 {resolvedAddress.summary}
          </div>
        ) : (
          <div className="mt-1 flex flex-wrap items-center gap-1.5 font-normal">
            <span className="text-[11px] text-gray-500 dark:text-gray-400 italic">
              No address on file
            </span>
          </div>
        )}

        <div className="mt-3 space-y-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/80 p-2.5 font-normal text-xs">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`edit-household-${item.id}`}
                className="font-semibold text-gray-800 dark:text-gray-200"
              >
                Guest Household Link
              </label>
              {editInvitationCodeId && (
                <button
                  type="button"
                  onClick={handleUnlinkHousehold}
                  aria-label={`Unlink household for ${item.name}`}
                  className="text-[11px] font-semibold text-red-700 dark:text-red-400 hover:underline"
                >
                  Unlink
                </button>
              )}
            </div>
            <select
              id={`edit-household-${item.id}`}
              aria-label={`Household address for ${item.name}`}
              value={editInvitationCodeId || ''}
              onChange={(e) => {
                const nextId = e.target.value;
                if (!nextId) {
                  handleUnlinkHousehold();
                  return;
                }
                const matched = invitedHouseholdOptions.find((opt) => opt.id === nextId);
                if (matched) {
                  handleSelectHousehold(matched);
                } else {
                  setEditInvitationCodeId(nextId);
                }
              }}
              className="w-full text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
            >
              <option value="">No linked household</option>
              {item.invitationCode?.id &&
                !invitedHouseholdOptionIdSet.has(item.invitationCode.id) && (
                <option value={item.invitationCode.id}>
                  {item.invitationCode.householdName ||
                    item.invitationCode.guestName ||
                    item.invitationCode.code}
                </option>
              )}
              {editInvitationCodeId &&
                editInvitationCodeId !== item.invitationCode?.id &&
                !invitedHouseholdOptionIdSet.has(editInvitationCodeId) && (
                <option value={editInvitationCodeId}>
                  {editLinkedHouseholdLabel || editInvitationCodeId}
                </option>
              )}
              {invitedHouseholdSelectOptions}
            </select>
            {editInvitationCodeId ? (
              <div className="text-[11px] text-indigo-800 dark:text-indigo-200 bg-indigo-50 dark:bg-indigo-950/40 px-2 py-1 rounded border border-indigo-200 dark:border-indigo-800">
                Linked: {editLinkedHouseholdLabel || editInvitationCodeId}
              </div>
            ) : (
              <div className="text-[11px] text-gray-600 dark:text-gray-400">
                Not linked to a guest household
              </div>
            )}
            <input
              type="text"
              aria-label={`Search guest household for ${item.name}`}
              value={householdSearchQuery}
              onChange={(e) => handleHouseholdSearch(e.target.value)}
              placeholder="Search guest name, code, or email..."
              className="w-full text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
            />
            <LiveStatusRegion
              visuallyHidden={!isSearchingHouseholds && !hasCompletedEmptyHouseholdSearch}
              data-testid={`household-search-status-${item.id}`}
              className={
                isSearchingHouseholds || hasCompletedEmptyHouseholdSearch
                  ? 'text-[11px] text-gray-600 dark:text-gray-400'
                  : undefined
              }
            >
              {householdSearchStatusMessage}
            </LiveStatusRegion>
            {householdResults.length > 0 && (
              <ul
                aria-label={`Household search results for ${item.name}`}
                className="max-h-36 overflow-y-auto divide-y divide-gray-200 dark:divide-gray-700 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800"
              >
                {householdResults.map((option) => (
                  <li key={option.id}>
                    <button
                      type="button"
                      onClick={() => handleSelectHousehold(option)}
                      className="w-full text-left px-2 py-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 text-xs text-gray-800 dark:text-gray-100"
                    >
                      <span className="font-semibold">{option.guestName}</span>{' '}
                      <span className="text-gray-600 dark:text-gray-400">({option.code})</span>
                      {option.addressLine1 && (
                        <span className="block text-[10px] text-gray-600 dark:text-gray-400 truncate">
                          {option.addressLine1}
                          {option.city ? `, ${option.city}` : ''}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-1.5 pt-1 border-t border-gray-200 dark:border-gray-700">
            <span className="font-semibold text-gray-800 dark:text-gray-200 block">
              Contributor Return Address
            </span>
            <input
              type="text"
              aria-label={`Address Line 1 for ${item.name}`}
              value={editAddressLine1}
              onChange={(e) => setEditAddressLine1(e.target.value)}
              placeholder="Street address"
              className="w-full text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
            />
            <input
              type="text"
              aria-label={`Address Line 2 for ${item.name}`}
              value={editAddressLine2}
              onChange={(e) => setEditAddressLine2(e.target.value)}
              placeholder="Apt, suite, unit (optional)"
              className="w-full text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
            />
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                aria-label={`City for ${item.name}`}
                value={editCity}
                onChange={(e) => setEditCity(e.target.value)}
                placeholder="City"
                className="w-full text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
              />
              <input
                type="text"
                aria-label={`State for ${item.name}`}
                value={editState}
                onChange={(e) => setEditState(e.target.value)}
                placeholder="State / Province"
                className="w-full text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="text"
                aria-label={`Zip Code for ${item.name}`}
                value={editZipCode}
                onChange={(e) => setEditZipCode(e.target.value)}
                placeholder="ZIP / Postal"
                className="w-full text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
              />
              <input
                type="text"
                aria-label={`Country for ${item.name}`}
                value={editCountry}
                onChange={(e) => setEditCountry(e.target.value)}
                placeholder="Country"
                className="w-full text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
              />
            </div>
            {editInvitationCodeId && (
              <label className="inline-flex items-center gap-1.5 pt-1 text-[11px] text-gray-700 dark:text-gray-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncAddressToGuest}
                  onChange={(e) => setSyncAddressToGuest(e.target.checked)}
                  className="rounded border-gray-300 text-primary focus:ring-primary h-3.5 w-3.5"
                />
                Sync address to linked guest household
              </label>
            )}
          </div>
        </div>
      </TableCell>

      <TableCell>
        <div className="font-medium text-gray-800 dark:text-gray-200">
          {item.registryItem?.name || 'General Registry'}
        </div>
        {item.registryItem?.category && (
          <div className="text-xs text-muted-text">{item.registryItem.category}</div>
        )}
        {(item.retailerOrderNumber || item.carrier || item.trackingNumber) && (
          <div
            data-testid={`order-tracking-summary-${item.id}`}
            className="mt-1.5 space-y-0.5 rounded border border-sky-200 dark:border-sky-800/60 bg-sky-50/70 dark:bg-sky-950/30 px-2 py-1 text-[11px] text-sky-900 dark:text-sky-200"
          >
            {item.retailerOrderNumber && (
              <div>
                <span className="font-semibold">Order #:</span>{' '}
                <span className="font-mono">{item.retailerOrderNumber}</span>
              </div>
            )}
            {(item.carrier || item.trackingNumber) && (
              <div>
                <span className="font-semibold">Tracking:</span>{' '}
                <span>{[item.carrier, item.trackingNumber].filter(Boolean).join(' • ')}</span>
              </div>
            )}
          </div>
        )}
      </TableCell>

      <TableCell>
        <div
          className={`font-semibold ${
            normalizedLifecycleStatus === 'CANCELLED' || normalizedLifecycleStatus === 'REFUNDED'
              ? 'line-through text-gray-500 dark:text-gray-400'
              : ''
          }`}
        >
          {formatCurrency(item.amount)}
        </div>
        <div className="text-xs text-muted-text">{formatDate(item.date)}</div>
        <div className="mt-1">
          <ContributorLifecycleBadge
            status={item.status}
            amount={item.amount}
            refundedAmount={item.refundedAmount}
            contributorId={item.id}
          />
        </div>
        {(item.stripeChargeId || item.stripePaymentIntentId) && (
          <div
            className="mt-0.5 text-[10px] font-mono text-status-success-text font-medium truncate max-w-[120px]"
            title={`Stripe Ref: ${item.stripeChargeId || item.stripePaymentIntentId}`}
          >
            Ref: {item.stripeChargeId || item.stripePaymentIntentId}
          </div>
        )}
      </TableCell>

      <TableCell>
        <select
          aria-label={`Thank-you status for ${item.name}`}
          value={editStatus}
          onChange={(e) => setEditStatus(normalizeThankYouStatus(e.target.value))}
          className="text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
        >
          <option value="Unsent">Unsent</option>
          <option value="Sent">Sent</option>
          <option value="Not Needed">Not Needed</option>
        </select>
      </TableCell>

      <TableCell className="text-xs text-gray-600 dark:text-gray-300">
        <input
          type="date"
          aria-label={`Sent date for ${item.name}`}
          value={editSentAt}
          onChange={(e) => setEditSentAt(e.target.value)}
          className="text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
        />
      </TableCell>

      <TableCell className="max-w-xs">
        <div className="space-y-1">
          {item.message && (
            <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 p-1.5 rounded border border-amber-200 dark:border-amber-800">
              <span className="font-semibold block text-[10px] uppercase text-status-warning-text">
                Guest Message:
              </span>
              <p className="italic">{item.message}</p>
            </div>
          )}
          <select
            aria-label={`Select thank-you note template for ${item.name}`}
            value={selectedTemplate}
            onChange={(e) => void handleTemplateSelect(e.target.value)}
            className="w-full text-xs p-1.5 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-1 focus:ring-primary"
          >
            <option value="">Choose a starter template...</option>
            {THANK_YOU_TEMPLATES.map((tmpl) => (
              <option key={tmpl.id} value={tmpl.id}>
                {tmpl.name}
              </option>
            ))}
          </select>
          <textarea
            id={`edit-note-${item.id}`}
            aria-label={`Thank-you note message for ${item.name}`}
            rows={2}
            value={editNote}
            onChange={(e) => setEditNote(e.target.value)}
            placeholder="Add custom thank-you note draft..."
            className="w-full text-xs p-2 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-1 focus:ring-primary"
          />
        </div>
      </TableCell>

      <TableCell className="text-right space-x-2">
        <div className="flex justify-end gap-1">
          <Button
            size="sm"
            variant="primary"
            disabled={isSaving}
            onClick={() => void saveIndividualEdit()}
          >
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={isSaving}
            onClick={onCancel}
          >
            Cancel
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );

  return onProfilerRender ? (
    <Profiler id={`thank-you-row-${item.id}`} onRender={onProfilerRender}>
      {rowContent}
    </Profiler>
  ) : (
    rowContent
  );
});

interface ThankYouNotesClientProps {
  onProfilerRender?: ProfilerOnRenderCallback;
}

export default function ThankYouNotesPage({ onProfilerRender }: ThankYouNotesClientProps = {}) {
  const router = useRouter();
  const { addToast, confirm } = useToast();

  const [items, setItems] = useState<ThankYouContributorItem[]>([]);
  const [metrics, setMetrics] = useState<ThankYouMetrics>(DEFAULT_THANK_YOU_METRICS);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<ThankYouStatusFilter>('All');
  const [contributorStatusFilter, setContributorStatusFilter] =
    useState<ContributorLifecycleFilter>('CONFIRMED');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 50;
  const [pagination, setPagination] = useState<ThankYouPagination>({
    page: 1,
    pageSize: 50,
    totalItems: 0,
    totalPages: 1,
  });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // Active row editing, lifecycle action, and modal state
  const [editingId, setEditingId] = useState<string | null>(null);
  const editingIdRef = useRef<string | null>(null);
  const isRowEditorDirtyRef = useRef<boolean>(false);
  const isConfirmingDiscardRef = useRef<boolean>(false);
  const editTriggerSourceRef = useRef<{ itemId: string; source: EditTriggerSource } | null>(null);
  const { requestFocusHandoff } = useFocusHandoff();

  const setEditingRowId = useCallback((nextId: string | null) => {
    editingIdRef.current = nextId;
    if (nextId === null) {
      isRowEditorDirtyRef.current = false;
    }
    setEditingId(nextId);
  }, []);

  const handleRowEditorDirtyChange = useCallback((dirty: boolean) => {
    isRowEditorDirtyRef.current = dirty;
  }, []);

  const confirmDiscardInlineDraft = useCallback(async (): Promise<boolean> => {
    if (!editingIdRef.current || !isRowEditorDirtyRef.current) {
      return true;
    }
    if (isConfirmingDiscardRef.current) {
      return false;
    }
    isConfirmingDiscardRef.current = true;
    try {
      const confirmed = await confirm(DEFAULT_CONFIRM_DISCARD_MESSAGE);
      if (confirmed) {
        isRowEditorDirtyRef.current = false;
      }
      return confirmed;
    } finally {
      isConfirmingDiscardRef.current = false;
    }
  }, [confirm]);
  const [pendingActionId, setPendingActionId] = useState<string | null>(null);
  const [skipUnaddressedLabels, setSkipUnaddressedLabels] = useState<boolean>(true);
  const [composerItem, setComposerItem] = useState<ThankYouContributorItem | null>(null);
  const [isOfflineFormOpen, setIsOfflineFormOpen] = useState(false);

  const [invitationOptions, setInvitationOptions] = useState<InvitationHouseholdOption[]>([]);
  const [registryItemOptions, setRegistryItemOptions] = useState<RegistryItemOption[]>([]);
  const [isAddressMergeModalOpen, setIsAddressMergeModalOpen] = useState(false);
  const [mergingSubmissionId, setMergingSubmissionId] = useState<string | null>(null);
  const [isMergingAllMatches, setIsMergingAllMatches] = useState(false);
  const registryLookupRequestedRef = useRef(false);
  const invitationCatalogLoadedRef = useRef(false);
  const invitationCatalogPromiseRef = useRef<Promise<void> | null>(null);
  const invitationCatalogAbortRef = useRef<AbortController | null>(null);

  const loadInvitationCatalog = useCallback(async (options?: { force?: boolean }) => {
    const force = options?.force === true;
    if (!force) {
      if (invitationCatalogLoadedRef.current) {
        return;
      }
      if (invitationCatalogPromiseRef.current) {
        return invitationCatalogPromiseRef.current;
      }
    } else if (invitationCatalogAbortRef.current) {
      invitationCatalogAbortRef.current.abort();
      invitationCatalogAbortRef.current = null;
    }

    const controller = new AbortController();
    invitationCatalogAbortRef.current = controller;

    let requestPromise: Promise<void> | null = null;
    requestPromise = (async () => {
      try {
        const inviteRes = await fetch(
          withBasePath('/api/admin/invitation-codes/catalog?limit=500'),
          { signal: controller.signal }
        );
        if (controller.signal.aborted) {
          return;
        }
        if (inviteRes.ok) {
          const inviteJson = await inviteRes.json();
          if (controller.signal.aborted) {
            return;
          }
          const invitePayload = inviteJson?.data ?? inviteJson;
          const rawInvites = Array.isArray(invitePayload)
            ? invitePayload
            : Array.isArray(invitePayload?.items)
              ? invitePayload.items
              : [];
          invitationCatalogLoadedRef.current = true;
          setInvitationOptions((prev) =>
            prev.length === 0 && rawInvites.length === 0 ? prev : rawInvites
          );
        }
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortError(err)) {
          return;
        }
        // Optional lookup in isolated environments
      } finally {
        if (invitationCatalogAbortRef.current === controller) {
          invitationCatalogAbortRef.current = null;
        }
        if (invitationCatalogPromiseRef.current === requestPromise) {
          invitationCatalogPromiseRef.current = null;
        }
      }
    })();

    invitationCatalogPromiseRef.current = requestPromise;
    return requestPromise;
  }, []);

  const loadRegistryItemLookups = useCallback(async () => {
    if (registryLookupRequestedRef.current) return;
    registryLookupRequestedRef.current = true;

    try {
      const regRes = await fetch(withBasePath('/api/registry/items?limit=500&mode=lookup'));
      if (!regRes.ok) {
        registryLookupRequestedRef.current = false;
        return;
      }
      const regJson = await regRes.json();
      const regPayload = regJson?.data ?? regJson;
      const rawItems = Array.isArray(regPayload)
        ? regPayload
        : Array.isArray(regPayload?.items)
          ? regPayload.items
          : [];
      setRegistryItemOptions(rawItems);
    } catch {
      registryLookupRequestedRef.current = false;
      // Optional lookup in isolated environments
    }
  }, []);

  const invitedHouseholdOptions = useMemo(
    () => invitationOptions.filter((inv) => !hasAddressCollectionTag(inv.partyTags)),
    [invitationOptions]
  );

  const addressCollectionMatches = useMemo(
    () => resolveAddressCollectionMatches(invitationOptions).matched,
    [invitationOptions]
  );

  const handleStatusFilterChange = (tab: 'All' | 'Unsent' | 'Sent' | 'Not Needed') => {
    if (tab === statusFilter) {
      return;
    }
    const apply = () => {
      if (editingIdRef.current) {
        setEditingRowId(null);
      }
      setIsLoading(true);
      setError(null);
      setStatusFilter(tab);
      setCurrentPage(1);
    };
    if (editingIdRef.current && isRowEditorDirtyRef.current) {
      void confirmDiscardInlineDraft().then((confirmed) => {
        if (confirmed) {
          apply();
        }
      });
      return;
    }
    apply();
  };

  const handleSearchChange = (query: string) => {
    if (editingIdRef.current && isRowEditorDirtyRef.current) {
      void confirmDiscardInlineDraft().then((confirmed) => {
        if (confirmed) {
          setEditingRowId(null);
          setSearchQuery(query);
        }
      });
      return;
    }
    setSearchQuery(query);
  };

  const handleContributorLifecycleChange = (nextFilter: ContributorLifecycleFilter) => {
    if (nextFilter === contributorStatusFilter) {
      return;
    }
    const apply = () => {
      if (editingIdRef.current) {
        setEditingRowId(null);
      }
      setIsLoading(true);
      setError(null);
      setContributorStatusFilter(nextFilter);
      setSelectedIds([]);
      setCurrentPage(1);
    };
    if (editingIdRef.current && isRowEditorDirtyRef.current) {
      void confirmDiscardInlineDraft().then((confirmed) => {
        if (confirmed) {
          apply();
        }
      });
      return;
    }
    apply();
  };

  const handlePageChange = (nextPage: number) => {
    if (nextPage === currentPage) {
      return;
    }
    const apply = () => {
      if (editingIdRef.current) {
        setEditingRowId(null);
      }
      setIsLoading(true);
      setError(null);
      setCurrentPage(nextPage);
    };
    if (editingIdRef.current && isRowEditorDirtyRef.current) {
      void confirmDiscardInlineDraft().then((confirmed) => {
        if (confirmed) {
          apply();
        }
      });
      return;
    }
    apply();
  };

  const handleToggleConfirmedOnly = () => {
    handleContributorLifecycleChange(
      contributorStatusFilter === 'CONFIRMED' ? 'ALL' : 'CONFIRMED'
    );
  };

  const [isLabelDropdownOpen, setIsLabelDropdownOpen] = useState(false);
  const exportTriggerRef = useRef<HTMLButtonElement>(null);
  const labelMenuButtonId = useId();

  const { menuRef: overlayRef } = useMenuPopup(
    isLabelDropdownOpen,
    () => {
      setIsLabelDropdownOpen(false);
    },
    { triggerRef: exportTriggerRef }
  );

  const handleTriggerKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isLabelDropdownOpen) {
        setIsLabelDropdownOpen(true);
      }
    }
  };

  const { handleMenuKeyDown } = useMenuNavigation(overlayRef);

  const handleExportCsv = async () => {
    const params = new URLSearchParams();
    if (statusFilter !== 'All') {
      params.set('status', statusFilter);
    }
    if (contributorStatusFilter !== 'CONFIRMED') {
      params.set('contributorStatus', contributorStatusFilter);
    }
    if (searchQuery.trim()) {
      params.set('search', searchQuery.trim());
    }
    const query = params.toString();
    const url = query ? `/api/admin/thank-you-notes/export?${query}` : '/api/admin/thank-you-notes/export';

    try {
      await downloadExportBlob(url, 'thank-you-notes.csv');
      addToast('Thank-you notes exported to CSV.', 'success');
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to export thank-you notes CSV.',
        'error'
      );
    }
  };

  const handleExportLabels = async (template: 'avery_5160' | 'avery_5163') => {
    setIsLabelDropdownOpen(false);
    if (skipUnaddressedLabels && addressCollectionMatches.length > 0) {
      const matchCount = addressCollectionMatches.length;
      const isConfirmed = await confirm(
        `${matchCount} matched guest address ${matchCount === 1 ? 'submission has' : 'submissions have'} not been merged into invited households yet. Because "Skip unaddressed labels" is enabled, unmerged guests may be omitted from this Avery PDF export. Continue exporting anyway, or cancel to merge them first?`
      );
      if (!isConfirmed) {
        exportTriggerRef.current?.focus();
        return;
      }
    }
    exportTriggerRef.current?.focus();
    const params = new URLSearchParams();
    params.set('template', template);
    if (statusFilter !== 'All') {
      params.set('status', statusFilter);
    }
    if (contributorStatusFilter !== 'CONFIRMED') {
      params.set('contributorStatus', contributorStatusFilter);
    }
    if (searchQuery.trim()) {
      params.set('search', searchQuery.trim());
    }
    params.set('skipUnaddressed', skipUnaddressedLabels ? 'true' : 'false');
    const query = params.toString();
    const url = `/api/admin/thank-you-notes/export-labels?${query}`;

    try {
      await downloadExportBlob(url, `thank-you-labels-${template}.pdf`);
      addToast('Mailing labels PDF exported successfully.', 'success');
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to export mailing labels PDF.',
        'error'
      );
    }
  };

  useEffect(() => {
    if (searchQuery === debouncedSearchQuery) {
      return;
    }
    const timer = setTimeout(() => {
      setIsLoading(true);
      setError(null);
      setDebouncedSearchQuery(searchQuery);
      setCurrentPage(1);
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [searchQuery, debouncedSearchQuery]);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const snapshot = await requestThankYouNotes({
        statusFilter,
        contributorStatusFilter,
        searchQuery: debouncedSearchQuery,
        page: currentPage,
        pageSize,
      });
      applyThankYouNotesSnapshot(snapshot, { setItems, setMetrics, setPagination, setError });
    } catch (err: unknown) {
      setError(formatThankYouNotesError(err));
    } finally {
      setIsLoading(false);
    }
  }, [statusFilter, contributorStatusFilter, debouncedSearchQuery, currentPage, pageSize]);

  useEffect(() => {
    const controller = new AbortController();

    void requestThankYouNotes(
      {
        statusFilter,
        contributorStatusFilter,
        searchQuery: debouncedSearchQuery,
        page: currentPage,
        pageSize,
      },
      controller.signal
    )
      .then((snapshot) => {
        if (controller.signal.aborted) return;
        applyThankYouNotesSnapshot(snapshot, { setItems, setMetrics, setPagination, setError });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) {
          return;
        }
        setError(formatThankYouNotesError(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [
    statusFilter,
    contributorStatusFilter,
    debouncedSearchQuery,
    currentPage,
    pageSize,
  ]);

  // Bulk selection logic
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const isAllSelected = useMemo(() => {
    if (items.length === 0) return false;
    return items.every((item) => selectedIdSet.has(item.id));
  }, [items, selectedIdSet]);

  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(items.map((item) => item.id));
    }
  };

  const toggleSelectItem = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }, []);

  const handleBatchStatusUpdate = async (newStatus: 'Unsent' | 'Sent' | 'Not Needed') => {
    if (selectedIds.length === 0) {
      addToast('Please select at least one contributor record.', 'info');
      return;
    }

    const isConfirmed = await confirm(
      `Are you sure you want to mark ${selectedIds.length} contributor record(s) as "${newStatus}"?`
    );
    if (!isConfirmed) return;

    try {
      const res = await fetch(withBasePath('/api/admin/thank-you-notes/batch'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: selectedIds,
          status: newStatus,
        }),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || 'Batch update failed.');
      }

      addToast(`Updated ${selectedIds.length} record(s) to "${newStatus}".`, 'success');
      setSelectedIds([]);
      await fetchData();
    } catch (err: any) {
      addToast(err.message || 'Batch update failed.', 'error');
    }
  };

  useEffect(() => {
    void loadInvitationCatalog();
    return () => {
      if (invitationCatalogAbortRef.current) {
        invitationCatalogAbortRef.current.abort();
        invitationCatalogAbortRef.current = null;
      }
      invitationCatalogPromiseRef.current = null;
    };
  }, [loadInvitationCatalog]);

  const scheduleFocusReturnToRowTrigger = useCallback(
    (triggerMeta: { itemId: string; source: EditTriggerSource } | null) => {
      const targetId = triggerMeta?.itemId;
      const source = triggerMeta?.source ?? 'edit';
      requestFocusHandoff(
        () => {
          if (!targetId) {
            return null;
          }
          if (source === 'link-address') {
            return (
              document.getElementById(`link-address-btn-${targetId}`) ??
              document.getElementById(`edit-note-btn-${targetId}`)
            );
          }
          return document.getElementById(`edit-note-btn-${targetId}`);
        },
        {
          fallback: () =>
            (targetId ? document.getElementById(`select-contributor-${targetId}`) : null) ??
            document.getElementById('thank-you-notes-table'),
        }
      );
    },
    [requestFocusHandoff]
  );

  const startEditing = useCallback(
    (item: ThankYouContributorItem, source: EditTriggerSource = 'edit') => {
      const openRowEditor = () => {
        void loadInvitationCatalog();
        editTriggerSourceRef.current = { itemId: item.id, source };
        setEditingRowId(item.id);
        requestFocusHandoff(
          () =>
            document.getElementById(
              source === 'link-address' ? `edit-household-${item.id}` : `edit-note-${item.id}`
            ),
          {
            fallback: () =>
              document.getElementById(`edit-household-${item.id}`) ??
              document.getElementById(`select-contributor-${item.id}`),
          }
        );
      };

      if (editingIdRef.current && editingIdRef.current !== item.id && isRowEditorDirtyRef.current) {
        void confirmDiscardInlineDraft().then((confirmed) => {
          if (confirmed) {
            openRowEditor();
          }
        });
        return;
      }

      openRowEditor();
    },
    [confirmDiscardInlineDraft, loadInvitationCatalog, requestFocusHandoff, setEditingRowId]
  );

  const cancelEditing = useCallback(() => {
    const closeRowEditor = () => {
      const triggerMeta = editTriggerSourceRef.current;
      editTriggerSourceRef.current = null;
      setEditingRowId(null);
      scheduleFocusReturnToRowTrigger(triggerMeta);
    };

    if (editingIdRef.current && isRowEditorDirtyRef.current) {
      void confirmDiscardInlineDraft().then((confirmed) => {
        if (confirmed) {
          closeRowEditor();
        }
      });
      return;
    }

    closeRowEditor();
  }, [confirmDiscardInlineDraft, scheduleFocusReturnToRowTrigger, setEditingRowId]);

  const handleRowEditSaved = useCallback(async () => {
    const triggerMeta = editTriggerSourceRef.current;
    editTriggerSourceRef.current = null;
    setEditingRowId(null);
    await fetchData();
    scheduleFocusReturnToRowTrigger(triggerMeta);
  }, [fetchData, scheduleFocusReturnToRowTrigger, setEditingRowId]);

  const openEmailComposer = useCallback((item: ThankYouContributorItem) => {
    setComposerItem(item);
  }, []);

  const closeEmailComposer = useCallback(() => {
    setComposerItem(null);
  }, []);

  const openOfflineGiftForm = () => {
    void loadInvitationCatalog();
    void loadRegistryItemLookups();
    setIsOfflineFormOpen(true);
  };

  const closeOfflineGiftForm = useCallback(() => {
    setIsOfflineFormOpen(false);
  }, []);

  const handleOfflineGiftCreated = useCallback(async () => {
    setIsOfflineFormOpen(false);
    await fetchData();
  }, [fetchData]);

  const handleMergeAddressMatch = async (
    match: AddressCollectionMatchResult<InvitationHouseholdOption>
  ) => {
    setMergingSubmissionId(match.submission.id);
    try {
      const res = await fetch(withBasePath('/api/admin/invitation-codes/merge'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          primaryId: match.matchedHousehold.id,
          secondaryIds: [match.submission.id],
        }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(
          (typeof errJson?.error === 'string' ? errJson.error : errJson?.error?.message) ||
            'Failed to merge guest address into household.'
        );
      }
      addToast(
        `Merged submitted address into ${match.matchedHousehold.householdName || match.matchedHousehold.guestName}.`,
        'success'
      );
      await Promise.all([loadInvitationCatalog({ force: true }), fetchData()]);
      if (addressCollectionMatches.length <= 1) {
        setIsAddressMergeModalOpen(false);
      }
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to merge guest address into household.',
        'error'
      );
    } finally {
      setMergingSubmissionId(null);
    }
  };

  const handleMergeAllAddressMatches = async () => {
    if (addressCollectionMatches.length === 0) return;
    setIsMergingAllMatches(true);
    try {
      const groupedByPrimary = new Map<
        string,
        { householdLabel: string; secondaryIds: string[] }
      >();
      for (const match of addressCollectionMatches) {
        const existing = groupedByPrimary.get(match.matchedHousehold.id);
        if (existing) {
          existing.secondaryIds.push(match.submission.id);
        } else {
          groupedByPrimary.set(match.matchedHousehold.id, {
            householdLabel:
              match.matchedHousehold.householdName || match.matchedHousehold.guestName,
            secondaryIds: [match.submission.id],
          });
        }
      }

      for (const [primaryId, group] of groupedByPrimary.entries()) {
        const res = await fetch(withBasePath('/api/admin/invitation-codes/merge'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            primaryId,
            secondaryIds: group.secondaryIds,
          }),
        });
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(
            (typeof errJson?.error === 'string' ? errJson.error : errJson?.error?.message) ||
              `Failed to merge address into ${group.householdLabel}.`
          );
        }
      }

      addToast(
        `Merged ${addressCollectionMatches.length} guest address submission(s) into invited households.`,
        'success'
      );
      setIsAddressMergeModalOpen(false);
      await Promise.all([loadInvitationCatalog({ force: true }), fetchData()]);
    } catch (err: unknown) {
      addToast(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to merge matched address submissions.',
        'error'
      );
    } finally {
      setIsMergingAllMatches(false);
    }
  };

  const handleLifecycleAction = useCallback(
    async (item: ThankYouContributorItem, action: 'confirm' | 'remind' | 'void') => {
      if (action === 'void') {
        const isConfirmed = await confirm(
          `Void the contribution from ${item.name}? This preserves contributor history while recalculating the gift item balance.`
        );
        if (!isConfirmed) return;
      }

      setPendingActionId(item.id);
      try {
        const res = await fetch(
          withBasePath(`/api/admin/contributors/${encodeURIComponent(item.id)}/action`),
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action }),
          }
        );

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || 'Failed to update contributor lifecycle status.');
        }

        const successMessage =
          action === 'confirm'
            ? `Confirmed contribution from ${item.name}.`
            : action === 'remind'
              ? `Sent polite reminder email to ${item.name}.`
              : `Voided contribution from ${item.name}.`;
        addToast(successMessage, 'success');
        await fetchData();
      } catch (err: unknown) {
        addToast(
          err instanceof Error && err.message
            ? err.message
            : 'Failed to update contributor lifecycle status.',
          'error'
        );
      } finally {
        setPendingActionId(null);
      }
    },
    [confirm, addToast, fetchData]
  );

  return (
    <div className="py-8 max-w-6xl mx-auto space-y-8">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h1 className="text-3xl font-extrabold text-primary tracking-tight">
            Thank-You Note Manager
          </h1>
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
            Track, draft, and organize thank-you notes for all your wedding gift contributors.
          </p>
        </div>
        <div className="flex gap-2 items-center flex-wrap relative">
          <Button variant="primary" onClick={openOfflineGiftForm}>
            Record Offline Gift
          </Button>
          <Button variant="secondary" onClick={handleExportCsv}>
            Export CSV
          </Button>
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-xs font-medium text-gray-700 dark:text-gray-200 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={skipUnaddressedLabels}
              onChange={(e) => setSkipUnaddressedLabels(e.target.checked)}
              className="rounded border-gray-300 text-primary focus:ring-primary h-3.5 w-3.5"
            />
            Skip unaddressed labels
          </label>
          <div className="relative inline-block text-left">
            <Button
              ref={exportTriggerRef}
              id={labelMenuButtonId}
              type="button"
              variant="secondary"
              onClick={() => setIsLabelDropdownOpen((prev) => !prev)}
              onKeyDown={handleTriggerKeyDown}
              aria-expanded={isLabelDropdownOpen}
              aria-haspopup="true"
              aria-controls={isLabelDropdownOpen ? 'export-labels-menu' : undefined}
            >
              Export Address Labels ▾
            </Button>
            {isLabelDropdownOpen && (
              <div
                id="export-labels-menu"
                ref={overlayRef}
                role="menu"
                aria-labelledby={labelMenuButtonId}
                className="origin-top-right absolute right-0 mt-2 w-64 rounded-md shadow-lg bg-white dark:bg-gray-800 ring-1 ring-black ring-opacity-5 z-20 border border-gray-200 dark:border-gray-700 py-1"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleExportLabels('avery_5160')}
                  onKeyDown={handleMenuKeyDown}
                  className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 focus:bg-gray-100 dark:focus:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-focus-ring,var(--color-primary,#B91C1C))] focus-visible:forced-colors:outline focus-visible:forced-colors:outline-2 focus-visible:forced-colors:-outline-offset-2 flex flex-col"
                >
                  <span className="font-semibold">Avery 5160 PDF</span>
                  <span className="text-xs text-gray-500 dark:text-gray-400">Standard Address Labels (30/sheet)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleExportLabels('avery_5163')}
                  onKeyDown={handleMenuKeyDown}
                  className="w-full text-left px-4 py-2 text-sm text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 focus:bg-gray-100 dark:focus:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-focus-ring,var(--color-primary,#B91C1C))] focus-visible:forced-colors:outline focus-visible:forced-colors:outline-2 focus-visible:forced-colors:-outline-offset-2 flex flex-col"
                >
                  <span className="font-semibold">Avery 5163 PDF</span>
                  <span className="text-xs text-gray-500 dark:text-gray-400">Large Shipping Labels (10/sheet)</span>
                </button>
              </div>
            )}
          </div>
          <Button variant="ghost" onClick={() => router.push('/admin/dashboard/registry')}>
            Back to Registry
          </Button>
        </div>
      </div>

      {addressCollectionMatches.length > 0 && (
        <div
          data-testid="matched-households-banner"
          className="bg-[#fef9ec] dark:bg-amber-950/40 border border-[#f2d078] dark:border-amber-700/60 rounded-xl px-4 py-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-sm text-amber-950 dark:text-amber-100 shadow-xs"
        >
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex p-1 bg-amber-200/70 dark:bg-amber-800/50 rounded-full text-amber-900 dark:text-amber-200 shrink-0"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
              </svg>
            </span>
            <p className="font-normal">
              <strong className="font-semibold text-amber-950 dark:text-amber-100">
                {addressCollectionMatches.length} guest address{' '}
                {addressCollectionMatches.length === 1 ? 'submission' : 'submissions'}
              </strong>{' '}
              matched invited households{' '}
              <span className="text-gray-800 dark:text-amber-200">
                (
                {addressCollectionMatches
                  .slice(0, 3)
                  .map((m) => m.matchedHousehold.householdName || m.matchedHousehold.guestName)
                  .join(', ')}
                {addressCollectionMatches.length > 3
                  ? `, +${addressCollectionMatches.length - 3} more`
                  : ''}
                )
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setIsAddressMergeModalOpen(true)}
            className="inline-flex items-center text-xs font-semibold text-amber-950 dark:text-amber-100 hover:bg-amber-100 dark:hover:bg-amber-900/60 bg-white dark:bg-gray-800 border border-amber-400 dark:border-amber-600 px-3.5 py-1.5 rounded-lg shadow-2xs transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Review &amp; Merge into Households
          </button>
        </div>
      )}

      {isOfflineFormOpen && (
        <OfflineGiftForm
          registryItemOptions={registryItemOptions}
          invitedHouseholdOptions={invitedHouseholdOptions}
          onClose={closeOfflineGiftForm}
          onCreated={handleOfflineGiftCreated}
        />
      )}

      {/* Progress & Metrics Dashboard */}
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow p-6 border border-gray-200 dark:border-gray-700 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-gray-900 dark:text-white">
              Thank-You Progress Summary
            </h2>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Overall completion rate for physical and custom gratitude notes
            </p>
          </div>
          <div className="text-right">
            <span className="text-2xl font-black text-primary">
              {metrics.completionPercentage}%
            </span>
            <span className="text-xs text-gray-500 dark:text-gray-400 ml-1">Completed</span>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-3.5 overflow-hidden">
          <div
            className="bg-primary h-3.5 rounded-full transition-all duration-500 ease-out"
            style={{ width: `${metrics.completionPercentage}%` }}
            role="progressbar"
            aria-valuenow={metrics.completionPercentage}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Thank-you note completion progress"
          />
        </div>

        {/* Stat Cards Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2">
          <div className="bg-gray-50 dark:bg-gray-700/50 p-3 rounded-lg border border-gray-100 dark:border-gray-700 text-center">
            <span className="block text-2xl font-bold text-gray-900 dark:text-white">
              {metrics.total}
            </span>
            <span className="text-xs font-medium text-[var(--color-muted-text,#4b5563)]">
              Total Contributions
            </span>
            <span className="block text-[11px] font-normal text-[var(--color-muted-text,#4b5563)]">
              (Confirmed only)
            </span>
          </div>
          <div className="bg-amber-50 dark:bg-amber-950/20 p-3 rounded-lg border border-amber-200/50 dark:border-amber-800/40 text-center">
            <span className="block text-2xl font-bold text-amber-700 dark:text-amber-400">
              {metrics.unsent}
            </span>
            <span className="text-xs font-medium text-[var(--color-status-warning-text,#92400e)]">
              Pending / Unsent
            </span>
          </div>
          <div className="bg-green-50 dark:bg-green-950/20 p-3 rounded-lg border border-green-200/50 dark:border-green-800/40 text-center">
            <span className="block text-2xl font-bold text-green-700 dark:text-green-400">
              {metrics.sent}
            </span>
            <span className="text-xs font-medium text-[var(--color-status-success-text,#166534)]">
              Thank-You Sent
            </span>
          </div>
          <div className="bg-blue-50 dark:bg-blue-950/20 p-3 rounded-lg border border-blue-200/50 dark:border-blue-800/40 text-center">
            <span className="block text-2xl font-bold text-blue-700 dark:text-blue-400">
              {metrics.notNeeded}
            </span>
            <span className="text-xs font-medium text-[var(--color-status-info-text,#1e40af)]">
              Not Needed
            </span>
          </div>
        </div>
      </div>

      {/* Filter, Search & Bulk Toolbar */}
      <div className="flex flex-col md:flex-row gap-4 items-stretch md:items-center justify-between">
        {/* Search */}
        <FormGroup className="relative flex-1 max-w-md space-y-0">
          <Input
            type="text"
            placeholder="Search contributor name or gift item..."
            value={searchQuery}
            onChange={(e) => handleSearchChange(e.target.value)}
            aria-label="Search contributor name or gift item"
            className="w-full"
          />
        </FormGroup>

        <div className="flex flex-wrap items-center gap-3 self-start md:self-auto max-w-full">
          {/* Confirmed Gifts Only Toggle Switch */}
          <div className="inline-flex items-center gap-2 bg-white dark:bg-gray-800 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-xs">
            <Switch
              checked={contributorStatusFilter === 'CONFIRMED'}
              aria-label="Confirmed gifts only"
              size="sm"
              tone="primary"
              onCheckedChange={handleToggleConfirmedOnly}
            />
            <span className="text-gray-700 dark:text-gray-200 font-medium">
              Confirmed gifts only
            </span>
          </div>

          {contributorStatusFilter !== 'CONFIRMED' && (
            <select
              aria-label="Filter by gift lifecycle status"
              value={contributorStatusFilter}
              onChange={(e) =>
                handleContributorLifecycleChange(e.target.value as ContributorLifecycleFilter)
              }
              className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 px-2.5 py-1.5 text-xs font-medium text-gray-700 dark:text-gray-200"
            >
              <option value="ALL">All Lifecycle States</option>
              <option value="RESERVED">Reserved Claims</option>
              <option value="CANCELLED">Cancelled / Voided</option>
              <option value="REFUNDED">Refunded</option>
              <option value="CONFIRMED">Confirmed Only</option>
            </select>
          )}

          {/* Status Filter Tabs */}
          <SegmentedTabs
            idPrefix="thank-you-status"
            panelId="thank-you-notes-panel"
            aria-label="Filter contributors by thank-you status"
            size="sm"
            value={statusFilter}
            onChange={handleStatusFilterChange}
            className="max-w-full"
            tabs={[
              { value: 'All', label: 'All', id: STATUS_TAB_IDS.All },
              { value: 'Unsent', label: 'Unsent', id: STATUS_TAB_IDS.Unsent },
              { value: 'Sent', label: 'Sent', id: STATUS_TAB_IDS.Sent },
              { value: 'Not Needed', label: 'Not Needed', id: STATUS_TAB_IDS['Not Needed'] },
            ]}
          />
        </div>
      </div>

      <SegmentedTabPanel
        id="thank-you-notes-panel"
        tabId={STATUS_TAB_IDS[statusFilter]}
        className="space-y-8"
      >
        {/* Bulk Action Controls */}
        {selectedIds.length > 0 && (
          <div className="bg-primary/10 border border-primary/30 dark:bg-primary/20 dark:border-primary/40 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
            <span className="text-sm font-semibold text-primary dark:text-primary-light">
              {selectedIds.length} contributor record(s) selected
            </span>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="primary"
                onClick={() => handleBatchStatusUpdate('Sent')}
              >
                Mark Selected as Sent
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => handleBatchStatusUpdate('Not Needed')}
              >
                Mark as Not Needed
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => handleBatchStatusUpdate('Unsent')}
              >
                Mark as Unsent
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setSelectedIds([])}
              >
                Deselect All
              </Button>
            </div>
          </div>
        )}

        {/* Main Contributor Table & Editing View */}
        {isLoading ? (
          <LiveStatusRegion
            visuallyHidden={false}
            className="py-12 text-center text-gray-500 dark:text-gray-400"
          >
            Loading contributor records...
          </LiveStatusRegion>
        ) : error ? (
          <div
            role="alert"
            className="py-8 text-center text-red-700 dark:text-red-400 font-medium"
          >
            Error: {error}
          </div>
        ) : items.length === 0 ? (
          <LiveStatusRegion
            visuallyHidden={false}
            className="bg-white dark:bg-gray-800 rounded-xl shadow p-8 text-center border border-gray-200 dark:border-gray-700"
          >
            <p className="text-gray-500 dark:text-gray-400 font-medium">
              No contributor records found matching your current filter criteria.
            </p>
          </LiveStatusRegion>
        ) : (
          <div className="overflow-x-auto rounded-xl shadow bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700">
            <Table id="thank-you-notes-table" aria-label="Gift contributors and thank-you notes">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12 text-center">
                    <input
                      type="checkbox"
                      aria-label="Select all contributors"
                      checked={isAllSelected}
                      onChange={toggleSelectAll}
                      className="rounded border-gray-300 text-primary focus:ring-primary h-4 w-4"
                    />
                  </TableHead>
                  <TableHead>Contributor</TableHead>
                  <TableHead>Gift Item</TableHead>
                  <TableHead>Contribution</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Sent Date</TableHead>
                  <TableHead>Note Draft / Message</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const isSelected = selectedIdSet.has(item.id);
                  return editingId === item.id ? (
                    <ThankYouRowEditor
                      key={item.id}
                      item={item}
                      isSelected={isSelected}
                      invitedHouseholdOptions={invitedHouseholdOptions}
                      onToggleSelect={toggleSelectItem}
                      onCancel={cancelEditing}
                      onSaved={handleRowEditSaved}
                      onDirtyChange={handleRowEditorDirtyChange}
                      onProfilerRender={onProfilerRender}
                    />
                  ) : (
                    <ThankYouContributorRow
                      key={item.id}
                      item={item}
                      isSelected={isSelected}
                      isPendingAction={pendingActionId === item.id}
                      onToggleSelect={toggleSelectItem}
                      onStartEditing={startEditing}
                      onOpenEmailComposer={openEmailComposer}
                      onLifecycleAction={handleLifecycleAction}
                      onProfilerRender={onProfilerRender}
                    />
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}

        {/* Pagination Controls */}
        {!isLoading && !error && pagination.totalItems > 0 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-2 px-2">
            <div className="text-xs text-gray-600 dark:text-gray-400">
              Showing{' '}
              <span className="font-semibold text-gray-900 dark:text-white">
                {(pagination.page - 1) * pagination.pageSize + 1}
              </span>{' '}
              to{' '}
              <span className="font-semibold text-gray-900 dark:text-white">
                {Math.min(pagination.page * pagination.pageSize, pagination.totalItems)}
              </span>{' '}
              of{' '}
              <span className="font-semibold text-gray-900 dark:text-white">
                {pagination.totalItems}
              </span>{' '}
              contributor records
            </div>
            {pagination.totalPages > 1 && (
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={currentPage <= 1 || isLoading}
                  onClick={() => handlePageChange(Math.max(1, currentPage - 1))}
                  aria-label="Previous page"
                >
                  Previous
                </Button>
                <span className="text-xs font-medium text-gray-700 dark:text-gray-300 px-2">
                  Page {pagination.page} of {pagination.totalPages}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={currentPage >= pagination.totalPages || isLoading}
                  onClick={() => handlePageChange(Math.min(pagination.totalPages, currentPage + 1))}
                  aria-label="Next page"
                >
                  Next
                </Button>
              </div>
            )}
          </div>
        )}
      </SegmentedTabPanel>

      {/* Matched Address Submissions Review & Merge Modal */}
      <Dialog
        isOpen={isAddressMergeModalOpen}
        onClose={() => {
          if (!mergingSubmissionId && !isMergingAllMatches) {
            setIsAddressMergeModalOpen(false);
          }
        }}
        title="Review & Merge Matched Guest Addresses"
        description="These /guest/collect address submissions matched existing invited households. Merging copies the submitted mailing address onto the invited household and removes the quarantined duplicate row."
        className="max-w-2xl"
      >
        <div className="space-y-4">
          {addressCollectionMatches.length === 0 ? (
            <p className="text-sm text-gray-600 dark:text-gray-300">
              All matched address submissions have been merged into invited households.
            </p>
          ) : (
            <ul className="space-y-3 max-h-96 overflow-y-auto pr-1">
              {addressCollectionMatches.map((match) => {
                const submittedAddress = [
                  match.submission.addressLine1,
                  match.submission.addressLine2,
                  match.submission.city,
                  match.submission.state,
                  match.submission.zipCode,
                  match.submission.country,
                ]
                  .filter(Boolean)
                  .join(', ');
                const matchReasonLabel =
                  match.matchedBy === 'email'
                    ? 'Matched by Email'
                    : match.matchedBy === 'name_household'
                      ? 'Matched by Name & Household'
                      : 'Matched by Guest Name';
                const householdLabel =
                  match.matchedHousehold.householdName || match.matchedHousehold.guestName;
                const isRowMerging = mergingSubmissionId === match.submission.id;

                return (
                  <li
                    key={match.submission.id}
                    className="rounded-xl border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/80 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-sm text-gray-900 dark:text-white">
                          {match.submission.guestName}
                        </span>
                        <span className="text-gray-500 dark:text-gray-400">→</span>
                        <span className="font-semibold text-sm text-primary dark:text-red-300">
                          {householdLabel} ({match.matchedHousehold.code})
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200 font-medium text-[11px]">
                          {matchReasonLabel}
                        </span>
                      </div>
                      <div className="text-gray-700 dark:text-gray-300">
                        📍 {submittedAddress || 'No street address entered'}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      data-testid={`thank-you-merge-match-${match.submission.id}`}
                      disabled={Boolean(mergingSubmissionId) || isMergingAllMatches}
                      onClick={() => void handleMergeAddressMatch(match)}
                    >
                      {isRowMerging ? 'Merging...' : 'Merge into Household'}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-gray-200 dark:border-gray-700">
            <Button
              type="button"
              variant="secondary"
              disabled={Boolean(mergingSubmissionId) || isMergingAllMatches}
              onClick={() => setIsAddressMergeModalOpen(false)}
            >
              Close
            </Button>
            {addressCollectionMatches.length > 1 && (
              <Button
                type="button"
                variant="primary"
                disabled={Boolean(mergingSubmissionId) || isMergingAllMatches}
                onClick={() => void handleMergeAllAddressMatches()}
              >
                {isMergingAllMatches
                  ? 'Merging All...'
                  : `Merge All (${addressCollectionMatches.length})`}
              </Button>
            )}
          </div>
        </div>
      </Dialog>

      {/* Thank-You Email Composer Modal */}
      <ThankYouEmailComposerModal
        composerItem={composerItem}
        onClose={closeEmailComposer}
        onSent={fetchData}
      />
    </div>
  );
}
