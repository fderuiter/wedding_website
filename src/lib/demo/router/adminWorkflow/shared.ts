import { normalizePartyTags } from '@/utils/invitationValidation';

export function isDemoAddressCollectionOnly(partyTags: unknown): boolean {
  return normalizePartyTags(partyTags).includes('address-collection');
}
