import type { z } from 'zod';
import type {
  AdminUpdateContributorInput,
  ContributorSchema,
  ContributorStatus,
  ExternalRegistryCreateInput,
  ExternalRegistryDTO,
  RegistryItemDTO,
} from './schemas';
import { formatCurrency } from '@/utils/intl';

export type RegistryItem = RegistryItemDTO;
export type ExternalRegistry = ExternalRegistryDTO;
export type ContributorRecord = z.infer<typeof ContributorSchema>;

export type RegistryGiftAccessTier = 'PASSCODE_GUESTS' | 'INVITED_HOUSEHOLDS';
export type ShippingDisclosureTier =
  | 'PASSCODE_GUESTS'
  | 'INVITED_HOUSEHOLDS'
  | 'POST_CLAIM_ONLY';

export interface RegistryCapabilitiesData {
  cardCheckoutEnabled: boolean;
  stripePublishableKey: string | null;
  groupGiftingEnabled: boolean;
  giftAccessTier: RegistryGiftAccessTier;
  shippingDisclosureTier: ShippingDisclosureTier;
  maxPendingReservations: number;
  hasShippingAddress: boolean;
  defaultPaymentHandle?: string | null;
  defaultPaymentHandleType?: string | null;
  shippingAddress?: RegistryShippingAddress | null;
}

export interface GuestClaimActions {
  confirmToken: string;
  cancelToken: string;
  status?: ContributorStatus;
  shippingAddress?: RegistryShippingAddress | null;
}

export interface ClaimHubHold {
  contributorId: string;
  confirmToken: string;
  cancelToken: string;
  action?: 'confirm' | 'cancel';
  status: ContributorStatus;
  amount: number;
  unitCount?: number | null;
  unitPrice?: number;
  requestedUnits?: number;
  itemId: string;
  itemName: string;
  itemDescription: string;
  itemImageUrl?: string | null;
  itemCategory?: string | null;
  itemType: 'PHYSICAL' | 'CASH_FUND' | 'EXPERIENCE_FUND';
  isGroupGift: boolean;
  vendorUrl: string | null;
  paymentHandle: string | null;
  paymentHandleType: string | null;
  retailerOrderNumber?: string | null;
  carrier?: string | null;
  trackingNumber?: string | null;
  createdAt?: string | null;
}

export interface ContributorWithItemRecord {
  contributor: ContributorRecord;
  item: RegistryItemDTO | null;
}

export interface ClaimHubResponse {
  holds: ClaimHubHold[];
  maxPendingReservations: number;
  coupleNames: string;
  shippingAddress?: RegistryShippingAddress | null;
  selectedContributorId?: string | null;
  selectedAction?: 'confirm' | 'cancel';
}

export interface ContributorLifecycleResult {
  contributor: ContributorRecord;
  item: RegistryItemDTO | null;
  previousStatus: ContributorStatus;
  changed: boolean;
}

export interface ContributorDeleteResult {
  deletedId: string;
  item: RegistryItemDTO | null;
}

export interface StripeLedgerReconciliationResult {
  matched: boolean;
  changed: boolean;
  contributor: ContributorRecord | null;
  item: RegistryItemDTO | null;
  previousStatus: ContributorStatus | null;
  previousRefundedAmount: number;
  refundedAmount: number;
}

export interface ThankYouTemplateTokens {
  guestName?: string | null;
  giftName?: string | null;
  amount?: number | string | null;
}

interface ThankYouTemplate {
  id: string;
  name: string;
  template: string;
}

export const THANK_YOU_TEMPLATES: ThankYouTemplate[] = [
  {
    id: 'physical-gift',
    name: 'Physical Gift',
    template:
      'Dear {{guestName}}, thank you so much for the wonderful {{giftName}}! We are so grateful for your thoughtfulness and love.',
  },
  {
    id: 'monetary-contribution',
    name: 'Monetary Contribution',
    template:
      'Dear {{guestName}}, thank you so much for your generous gift of {{amount}} towards our {{giftName}}! Your support means the world to us.',
  },
  {
    id: 'general-appreciation',
    name: 'General Appreciation',
    template:
      'Dear {{guestName}}, thank you so much for celebrating with us and for your generous {{giftName}}! We are so blessed to have you in our lives.',
  },
];

export function substituteThankYouTemplateTokens(
  template: string,
  tokens: ThankYouTemplateTokens
): string {
  const guestName = tokens.guestName?.trim() || 'Friend';
  const giftName = tokens.giftName?.trim() || 'wedding gift';
  const formattedAmount =
    typeof tokens.amount === 'number'
      ? formatCurrency(tokens.amount)
      : tokens.amount?.trim() || '$0.00';

  return template
    .replace(/\{\{\s*guestName\s*\}\}/g, guestName)
    .replace(/\{\{\s*giftName\s*\}\}/g, giftName)
    .replace(/\{\{\s*amount\s*\}\}/g, formattedAmount);
}

export type RegistryGiftTypeFilter = 'ALL' | 'PHYSICAL' | 'FUND';

export interface RegistryCatalogFacets {
  categories: string[];
  minPrice: number | null;
  maxPrice: number | null;
  hasPhysicalItems?: boolean;
}

export interface GetCatalogMetadataOptions {
  excludeGroupGiftingRestricted?: boolean;
  includePhysicalCapabilityCheck?: boolean;
  includeFundsOrGroupGiftsCapabilityCheck?: boolean;
}

export interface RegistryCatalogMetadata {
  facets: RegistryCatalogFacets;
  hasActivePhysicalItems: boolean;
  hasActiveFundsOrGroupGifts: boolean;
}

export interface GetItemsOptions {
  page?: number;
  limit?: number;
  category?: string;
  categories?: string[];
  minPrice?: number;
  maxPrice?: number;
  giftType?: RegistryGiftTypeFilter;
  groupGiftsOnly?: boolean;
  availableOnly?: boolean;
  search?: string;
  excludeGroupGiftingRestricted?: boolean;
  includeContributors?: boolean;
  sortBy?: string;
}

export interface PaginatedRegistryItems {
  items: RegistryItemDTO[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  facets?: RegistryCatalogFacets;
}

export interface RegistryItemLookup {
  id: string;
  name: string;
  category: string;
}

export interface PaginatedRegistryItemLookups {
  items: RegistryItemLookup[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface GetItemLookupsOptions {
  page?: number;
  limit?: number;
  category?: string;
  categories?: string[];
  minPrice?: number;
  maxPrice?: number;
  giftType?: RegistryGiftTypeFilter;
  groupGiftsOnly?: boolean;
  availableOnly?: boolean;
  search?: string;
  sortBy?: string;
  excludeGroupGiftingRestricted?: boolean;
}

export type CreateRegistryItemInput = Omit<
  RegistryItemDTO,
  'id' | 'contributors' | 'createdAt' | 'updatedAt' | 'amountContributed' | 'purchased' | 'isSample'
> & {
  isSample?: boolean;
  imageUrl?: string;
  imageAlt?: string | null;
  imageDecorative?: boolean;
};

export interface RegistryShippingAddress {
  recipientName: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  phone: string;
  deliveryNotes: string;
}

export interface OrderTrackingDetails {
  retailerOrderNumber?: string | null;
  carrier?: string | null;
  trackingNumber?: string | null;
  confirmedUnitCount?: number;
}

export interface ContributorAddressDetails {
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
  country?: string | null;
}

export interface ActiveCatalogCapabilitiesSummary {
  hasActivePhysicalItems: boolean;
  hasActiveFundsOrGroupGifts: boolean;
  hasActiveExternalRegistries: boolean;
}

export interface GetExternalRegistriesOptions {
  includeHidden?: boolean;
  includeSample?: boolean;
}

export interface GetClaimHubContributionsParams {
  primaryContributorId?: string | null;
  extraContributorIds?: string[];
  invitationCode?: string | null;
}

export interface IRegistryRepository {
  getAllItems(options?: GetItemsOptions): Promise<PaginatedRegistryItems>;
  getItemLookups?(options?: GetItemLookupsOptions): Promise<PaginatedRegistryItemLookups>;
  getItemById(id: string, options?: { includeContributors?: boolean }): Promise<RegistryItemDTO | null>;
  getActiveCatalogCapabilitiesSummary?(): Promise<ActiveCatalogCapabilitiesSummary>;
  getCatalogMetadata?(options?: GetCatalogMetadataOptions): Promise<RegistryCatalogMetadata>;
  getExternalRegistries?(options?: GetExternalRegistriesOptions): Promise<ExternalRegistryDTO[]>;
  createExternalRegistry?(
    data: ExternalRegistryCreateInput,
    author?: string
  ): Promise<ExternalRegistryDTO>;
  createItem(data: CreateRegistryItemInput): Promise<RegistryItemDTO>;
  createBatchItems(items: CreateRegistryItemInput[]): Promise<RegistryItemDTO[]>;
  updateItem(id: string, data: Partial<RegistryItemDTO> & { imageUrl?: string; imageAlt?: string | null; imageDecorative?: boolean }): Promise<RegistryItemDTO>;
  deleteItem(id: string, author?: string): Promise<RegistryItemDTO>;
  contributeToItem(itemId: string, contribution: {
    name: string;
    email?: string | null;
    amount: number;
    unitCount?: number | null;
    code?: string;
    message?: string | null;
    coverFee?: boolean;
    transferConfirmed?: boolean;
    stripePaymentIntentId?: string | null;
    stripeChargeId?: string | null;
    transactionTimestamp?: Date | string | null;
    retailerOrderNumber?: string | null;
    carrier?: string | null;
    trackingNumber?: string | null;
    addressLine1?: string | null;
    addressLine2?: string | null;
    city?: string | null;
    state?: string | null;
    zipCode?: string | null;
    country?: string | null;
    maxPendingReservations?: number;
  }): Promise<RegistryItemDTO>;
  claimContributorEmailSend?(
    contributorId: string,
    kind: 'confirmation' | 'alert'
  ): Promise<boolean>;
  releaseContributorEmailSend?(
    contributorId: string,
    kind: 'confirmation' | 'alert'
  ): Promise<void>;
  confirmContribution?(
    contributorId: string,
    author?: string,
    orderDetails?: OrderTrackingDetails
  ): Promise<ContributorLifecycleResult>;
  cancelReservedContribution?(
    contributorId: string,
    author?: string
  ): Promise<ContributorLifecycleResult>;
  voidContribution?(
    contributorId: string,
    author?: string
  ): Promise<ContributorLifecycleResult>;
  getContributorWithItem?(
    contributorId: string
  ): Promise<{ contributor: ContributorRecord; item: RegistryItemDTO | null } | null>;
  getReservedContributionsByInvitationCode?(
    code: string
  ): Promise<Array<{ contributor: ContributorRecord; item: RegistryItemDTO }>>;
  getClaimHubContributions?(
    params: GetClaimHubContributionsParams
  ): Promise<Array<{ contributor: ContributorRecord; item: RegistryItemDTO }>>;
  markContributorReminderSent?(
    contributorId: string
  ): Promise<ContributorRecord>;
  reconcileStripeAdjustment?(params: {
    stripeChargeId?: string | null;
    stripePaymentIntentId?: string | null;
    refundedCents: number;
    forceFullReversal?: boolean;
  }): Promise<StripeLedgerReconciliationResult>;
  unclaimItem?(
    itemId: string,
    options?: { confirmVerifiedPayment?: boolean },
    author?: string
  ): Promise<RegistryItemDTO>;
  updateContributor?(
    contributorId: string,
    data: Partial<AdminUpdateContributorInput>,
    author?: string
  ): Promise<{ contributor: ContributorRecord; item: RegistryItemDTO | null }>;
  deleteContributor?(
    contributorId: string,
    options?: { confirmVerifiedPayment?: boolean },
    author?: string
  ): Promise<ContributorDeleteResult>;
}

export interface ReconciledContributionReceipt {
  itemId: string;
  paymentIntentId: string;
  contributorName: string;
  contributorEmail: string | null;
  baseAmount: number;
  feeAmount: number;
  coverFee: boolean;
  totalChargeAmount: number;
  message: string | null;
  contributedAt?: string | null;
}

export interface ReconcilePaymentIntentResponse {
  reconciled: boolean;
  status: string;
  itemId: string;
  item?: RegistryItem;
  receipt?: ReconciledContributionReceipt;
  error?: string;
}

