import { Prisma } from '@prisma/client';
import type { ParsedRecoveryIdentifier } from '@/utils/guestSignInRecovery';

export const ELIGIBLE_GUEST_INVITATION_WHERE: Prisma.InvitationCodeWhereInput = {
  isSample: false,
  NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
};

export const ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY = {
  where: { role: { not: 'CHILD' } },
  orderBy: { displayOrder: 'asc' as const },
  select: {
    fullName: true,
    firstName: true,
    lastName: true,
    role: true,
    email: true,
    phone: true,
    displayOrder: true,
  },
} satisfies Prisma.InvitationCode$membersArgs;

export function buildGuestNameSearchKeys(
  parsedName: Extract<ParsedRecoveryIdentifier, { kind: 'name' }>
): string[] {
  const keys = new Set<string>();
  if (parsedName.normalizedName) {
    keys.add(parsedName.normalizedName);
  }
  if (
    parsedName.strippedHonorificName &&
    parsedName.strippedHonorificName.split(' ').length >= 2
  ) {
    keys.add(parsedName.strippedHonorificName);
  }
  return Array.from(keys);
}

export function buildGuestNameSearchWhere(
  parsedName: Extract<ParsedRecoveryIdentifier, { kind: 'name' }>
): Prisma.InvitationCodeWhereInput {
  return {
    ...ELIGIBLE_GUEST_INVITATION_WHERE,
    searchNameKeys: {
      hasSome: buildGuestNameSearchKeys(parsedName),
    },
  };
}
