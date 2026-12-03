import { normalizePartyTags } from '@/utils/invitationValidation';
import type { DemoInvitationCodeRecord, StaticDemoSnapshot } from '../../types';

export function hasUnpromotedAddressCollectionTag(partyTags: unknown): boolean {
  return normalizePartyTags(partyTags).includes('address-collection');
}

export function resolveActiveInvitation(
  snapshot: StaticDemoSnapshot,
): DemoInvitationCodeRecord | null {
  if (snapshot.guestSession?.code) {
    const exact = snapshot.invitationCode.find(
      (inv) => inv.code.toUpperCase() === snapshot.guestSession?.code.toUpperCase(),
    );
    if (exact) {
      return hasUnpromotedAddressCollectionTag(exact.partyTags) ? null : exact;
    }
  }
  return (
    snapshot.invitationCode.find(
      (inv) => !inv.isSample && !hasUnpromotedAddressCollectionTag(inv.partyTags),
    ) ??
    snapshot.invitationCode.find(
      (inv) => !hasUnpromotedAddressCollectionTag(inv.partyTags),
    ) ??
    null
  );
}

export function resolveAuthenticatedGuestInvitation(
  snapshot: StaticDemoSnapshot,
): DemoInvitationCodeRecord | null {
  if (!snapshot.guestSession || snapshot.guestSession.sessionType !== 'invite') {
    return null;
  }
  const code = snapshot.guestSession.code?.trim();
  if (!code) return null;
  const exact = snapshot.invitationCode.find(
    (inv) => inv.code.toUpperCase() === code.toUpperCase(),
  );
  if (!exact || hasUnpromotedAddressCollectionTag(exact.partyTags)) {
    return null;
  }
  return exact;
}
