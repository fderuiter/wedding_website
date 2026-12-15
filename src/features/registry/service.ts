import { registryRepository } from './repository';
import type {
  AdminUpdateContributorInput,
  ExternalRegistryCreateInput,
  ExternalRegistryDTO,
} from './schemas';
import type {
  ActiveCatalogCapabilitiesSummary,
  ContributorDeleteResult,
  ContributorLifecycleResult,
  ContributorRecord,
  CreateRegistryItemInput,
  GetCatalogMetadataOptions,
  GetClaimHubContributionsParams,
  GetExternalRegistriesOptions,
  GetItemLookupsOptions,
  GetItemsOptions,
  IRegistryRepository,
  OrderTrackingDetails,
  PaginatedRegistryItemLookups,
  PaginatedRegistryItems,
  RegistryCatalogMetadata,
  RegistryItem,
  StripeLedgerReconciliationResult,
} from './types';

/**
 * Handles business logic for registry-related operations.
 * All methods interact with the database via the injected RegistryRepository.
 */
class RegistryService {
  private repository: IRegistryRepository;

  constructor(repository: IRegistryRepository) {
    this.repository = repository;
  }

  /**
   * Retrieves paginated registry items.
   * @param options - Optional query parameters, e.g. pagination, filters, includeContributors.
   * @returns A promise that resolves to paginated registry items with metadata.
   */
  async getAllItems(options?: GetItemsOptions): Promise<PaginatedRegistryItems> {
    return this.repository.getAllItems(options);
  }

  /**
   * Retrieves lightweight paginated registry item lookups (`id`, `name`, `category`).
   */
  async getItemLookups(options?: GetItemLookupsOptions): Promise<PaginatedRegistryItemLookups> {
    if (typeof this.repository.getItemLookups === 'function') {
      return this.repository.getItemLookups(options);
    }
    return registryRepository.getItemLookups!(options);
  }

  /**
   * Retrieves a single registry item by its unique ID.
   * @param id - The UUID of the item to retrieve.
   * @param options - Optional query parameters, e.g. includeContributors.
   * @returns A promise that resolves to the registry item object or null if not found.
   */
  async getItemById(id: string, options?: { includeContributors?: boolean }) {
    return this.repository.getItemById(id, options);
  }

  /**
   * Summarizes whether the active (non-sample, unclaimed) catalog currently
   * contains direct-claim physical gifts or payable funds/group gifts.
   */
  async getActiveCatalogCapabilitiesSummary(): Promise<ActiveCatalogCapabilitiesSummary> {
    if (typeof this.repository.getActiveCatalogCapabilitiesSummary === 'function') {
      return this.repository.getActiveCatalogCapabilitiesSummary();
    }
    if (typeof registryRepository.getActiveCatalogCapabilitiesSummary === 'function') {
      return registryRepository.getActiveCatalogCapabilitiesSummary();
    }
    return {
      hasActivePhysicalItems: true,
      hasActiveFundsOrGroupGifts: true,
      hasActiveExternalRegistries: true,
    };
  }

  /**
   * Computes lightweight full-catalog facets and optional capability flags.
   */
  async getCatalogMetadata(
    options?: GetCatalogMetadataOptions
  ): Promise<RegistryCatalogMetadata> {
    if (typeof this.repository.getCatalogMetadata === 'function') {
      return this.repository.getCatalogMetadata(options);
    }
    if (typeof registryRepository.getCatalogMetadata === 'function') {
      return registryRepository.getCatalogMetadata(options);
    }
    return {
      facets: {
        categories: [],
        minPrice: null,
        maxPrice: null,
        hasPhysicalItems: false,
      },
      hasActivePhysicalItems: Boolean(options?.includePhysicalCapabilityCheck),
      hasActiveFundsOrGroupGifts: Boolean(options?.includeFundsOrGroupGiftsCapabilityCheck),
    };
  }

  async getExternalRegistries(
    options?: GetExternalRegistriesOptions
  ): Promise<ExternalRegistryDTO[]> {
    if (typeof this.repository.getExternalRegistries === 'function') {
      return this.repository.getExternalRegistries(options);
    }
    if (typeof registryRepository.getExternalRegistries === 'function') {
      return registryRepository.getExternalRegistries(options);
    }
    return [];
  }

  async createExternalRegistry(
    data: ExternalRegistryCreateInput,
    author: string = 'Admin'
  ): Promise<ExternalRegistryDTO> {
    if (typeof this.repository.createExternalRegistry === 'function') {
      return this.repository.createExternalRegistry(data, author);
    }
    return registryRepository.createExternalRegistry!(data, author);
  }

  /**
   * Creates a new registry item.
   * @param data - The data for the new item.
   * @returns A promise that resolves to the newly created registry item.
   */
  async createItem(data: CreateRegistryItemInput) {
    return this.repository.createItem(data);
  }

  /**
   * Creates a batch of registry items within an atomic transaction.
   * @param items - Array of item data objects.
   * @returns A promise that resolves to the array of created registry items.
   */
  async createBatchItems(items: CreateRegistryItemInput[]) {
    return this.repository.createBatchItems(items);
  }

  /**
   * Updates an existing registry item.
   * @param id - The UUID of the item to update.
   * @param data - An object containing the fields to update.
   * @returns A promise that resolves to the updated registry item.
   */
  async updateItem(id: string, data: Partial<RegistryItem> & { imageUrl?: string; imageAlt?: string | null; imageDecorative?: boolean }) {
    return this.repository.updateItem(id, data);
  }

  /**
   * Deletes a registry item.
   * @param id - The UUID of the item to delete.
   * @returns A promise that resolves when the item has been deleted.
   */
  async deleteItem(id: string, author: string = 'Admin') {
    return this.repository.deleteItem(id, author);
  }

  /**
   * Adds a contribution to a registry item.
   * @param itemId - The UUID of the item to contribute to.
   * @param contribution - An object containing the contributor's name and the amount.
   * @returns A promise that resolves to the updated registry item.
   */
  async contributeToItem(
    itemId: string,
    contribution: {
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
    }
  ) {
    if (!contribution || typeof contribution.amount !== 'number' || contribution.amount <= 0) {
      throw new Error('Contribution must be a positive number.');
    }

    return this.repository.contributeToItem(itemId, contribution);
  }

  /**
   * Atomically claims a contributor confirmation or couple alert timestamp.
   */
  async claimContributorEmailSend(
    contributorId: string,
    kind: 'confirmation' | 'alert'
  ): Promise<boolean> {
    if (typeof this.repository.claimContributorEmailSend === 'function') {
      return this.repository.claimContributorEmailSend(contributorId, kind);
    }
    if (typeof registryRepository.claimContributorEmailSend === 'function') {
      return registryRepository.claimContributorEmailSend(contributorId, kind);
    }
    return false;
  }

  /**
   * Clears a claimed contributor confirmation or couple alert timestamp after a failed send.
   */
  async releaseContributorEmailSend(
    contributorId: string,
    kind: 'confirmation' | 'alert'
  ): Promise<void> {
    if (typeof this.repository.releaseContributorEmailSend === 'function') {
      await this.repository.releaseContributorEmailSend(contributorId, kind);
      return;
    }
    if (typeof registryRepository.releaseContributorEmailSend === 'function') {
      await registryRepository.releaseContributorEmailSend(contributorId, kind);
    }
  }

  /**
   * Confirms a RESERVED contributor claim and returns the updated contributor and item.
   */
  async confirmContribution(
    contributorId: string,
    author: string = 'Guest',
    orderDetails?: OrderTrackingDetails
  ): Promise<ContributorLifecycleResult> {
    if (typeof this.repository.confirmContribution === 'function') {
      if (orderDetails !== undefined) {
        return this.repository.confirmContribution(contributorId, author, orderDetails);
      }
      return this.repository.confirmContribution(contributorId, author);
    }
    if (orderDetails !== undefined) {
      return registryRepository.confirmContribution!(contributorId, author, orderDetails);
    }
    return registryRepository.confirmContribution!(contributorId, author);
  }

  /**
   * Cancels a RESERVED contributor claim (guest action) and recalculates item capacity.
   */
  async cancelReservedContribution(
    contributorId: string,
    author: string = 'Guest'
  ): Promise<ContributorLifecycleResult> {
    if (typeof this.repository.cancelReservedContribution === 'function') {
      return this.repository.cancelReservedContribution(contributorId, author);
    }
    return registryRepository.cancelReservedContribution!(contributorId, author);
  }

  /**
   * Voids a contributor claim non-destructively (admin action) and recalculates item capacity.
   */
  async voidContribution(
    contributorId: string,
    author: string = 'Admin'
  ): Promise<ContributorLifecycleResult> {
    if (typeof this.repository.voidContribution === 'function') {
      return this.repository.voidContribution(contributorId, author);
    }
    return registryRepository.voidContribution!(contributorId, author);
  }

  /**
   * Retrieves a contributor alongside its parent RegistryItem.
   */
  async getContributorWithItem(
    contributorId: string
  ): Promise<{ contributor: ContributorRecord; item: RegistryItem | null } | null> {
    if (typeof this.repository.getContributorWithItem === 'function') {
      return this.repository.getContributorWithItem(contributorId);
    }
    return registryRepository.getContributorWithItem!(contributorId);
  }

  /**
   * Lists all active RESERVED contributions linked to a verified household invitation code (read-only).
   */
  async getReservedContributionsByInvitationCode(
    code: string
  ): Promise<Array<{ contributor: ContributorRecord; item: RegistryItem }>> {
    if (typeof this.repository.getReservedContributionsByInvitationCode === 'function') {
      return this.repository.getReservedContributionsByInvitationCode(code);
    }
    if (typeof registryRepository.getReservedContributionsByInvitationCode === 'function') {
      return registryRepository.getReservedContributionsByInvitationCode(code);
    }
    return [];
  }

  /**
   * Batch-loads claim hub contributions for a primary claim token, verified household invitation code,
   * and stored device claim tokens without loading sibling item contributors.
   */
  async getClaimHubContributions(
    params: GetClaimHubContributionsParams
  ): Promise<Array<{ contributor: ContributorRecord; item: RegistryItem }>> {
    if (typeof this.repository.getClaimHubContributions === 'function') {
      return this.repository.getClaimHubContributions(params);
    }
    if (typeof registryRepository.getClaimHubContributions === 'function') {
      return registryRepository.getClaimHubContributions(params);
    }
    return [];
  }

  /**
   * Records that a polite reminder email was sent for a RESERVED contributor.
   */
  async markContributorReminderSent(contributorId: string): Promise<ContributorRecord> {
    if (typeof this.repository.markContributorReminderSent === 'function') {
      return this.repository.markContributorReminderSent(contributorId);
    }
    return registryRepository.markContributorReminderSent!(contributorId);
  }

  /**
   * Reconciles a Stripe partial/full refund or dispute idempotently against the contributor ledger.
   */
  async reconcileStripeAdjustment(params: {
    stripeChargeId?: string | null;
    stripePaymentIntentId?: string | null;
    refundedCents: number;
    forceFullReversal?: boolean;
  }): Promise<StripeLedgerReconciliationResult> {
    if (typeof this.repository.reconcileStripeAdjustment === 'function') {
      return this.repository.reconcileStripeAdjustment(params);
    }
    return registryRepository.reconcileStripeAdjustment!(params);
  }

  /**
   * Releases an item claim and voids active contributor rows in a locked transaction.
   */
  async unclaimItem(
    itemId: string,
    options?: { confirmVerifiedPayment?: boolean },
    author: string = 'Admin'
  ): Promise<RegistryItem> {
    if (typeof this.repository.unclaimItem === 'function') {
      return this.repository.unclaimItem(itemId, options, author);
    }
    return registryRepository.unclaimItem!(itemId, options, author);
  }

  /**
   * Updates a contributor record and recomputes the parent item ledger atomically.
   */
  async updateContributor(
    contributorId: string,
    data: Partial<AdminUpdateContributorInput>,
    author: string = 'Admin'
  ): Promise<{ contributor: ContributorRecord; item: RegistryItem | null }> {
    if (typeof this.repository.updateContributor === 'function') {
      return this.repository.updateContributor(contributorId, data, author);
    }
    return registryRepository.updateContributor!(contributorId, data, author);
  }

  /**
   * Deletes a contributor record and recomputes the parent item ledger atomically.
   */
  async deleteContributor(
    contributorId: string,
    options?: { confirmVerifiedPayment?: boolean },
    author: string = 'Admin'
  ): Promise<ContributorDeleteResult> {
    if (typeof this.repository.deleteContributor === 'function') {
      return this.repository.deleteContributor(contributorId, options, author);
    }
    return registryRepository.deleteContributor!(contributorId, options, author);
  }
}

export const registryService = new RegistryService(registryRepository);

