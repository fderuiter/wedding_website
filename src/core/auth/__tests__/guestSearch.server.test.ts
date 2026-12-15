/** @jest-environment node */

import {
  ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY,
  ELIGIBLE_GUEST_INVITATION_WHERE,
  buildGuestNameSearchKeys,
  buildGuestNameSearchWhere,
} from '@/core/auth/guestSearch.server';
import {
  computeGuestSearchNameKeys,
  findMatchingInvitationsByName,
  parseGuestLookupFullName,
} from '@/utils/guestSignInRecovery';

describe('guestSearch.server', () => {
  describe('ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY', () => {
    it('filters out CHILD members and orders by displayOrder ascending', () => {
      expect(ADULT_HOUSEHOLD_MEMBER_SEARCH_QUERY).toEqual({
        where: { role: { not: 'CHILD' } },
        orderBy: { displayOrder: 'asc' },
        select: {
          fullName: true,
          firstName: true,
          lastName: true,
          role: true,
          email: true,
          phone: true,
          displayOrder: true,
        },
      });
    });
  });

  describe('buildGuestNameSearchKeys & buildGuestNameSearchWhere', () => {
    it('queries searchNameKeys via hasSome with normalized and honorific-stripped keys alongside eligibility filters', () => {
      const parsed = parseGuestLookupFullName("Dr. Sean O'Connor");
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      expect(buildGuestNameSearchKeys(parsed.data)).toEqual([
        'dr sean oconnor',
        'sean oconnor',
      ]);

      const where = buildGuestNameSearchWhere(parsed.data);
      expect(where).toEqual({
        ...ELIGIBLE_GUEST_INVITATION_WHERE,
        searchNameKeys: {
          hasSome: ['dr sean oconnor', 'sean oconnor'],
        },
      });
    });

    it('deduplicates keys when normalizedName and strippedHonorificName are identical', () => {
      const parsed = parseGuestLookupFullName('José García');
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      expect(buildGuestNameSearchKeys(parsed.data)).toEqual(['jose garcia']);
      expect(buildGuestNameSearchWhere(parsed.data)).toEqual({
        ...ELIGIBLE_GUEST_INVITATION_WHERE,
        searchNameKeys: {
          hasSome: ['jose garcia'],
        },
      });
    });

    it('normalizes hyphens and punctuation for searchNameKeys hasSome lookup', () => {
      const parsed = parseGuestLookupFullName('Mary-Jane Smith');
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      expect(buildGuestNameSearchKeys(parsed.data)).toEqual(['mary jane smith']);
    });
  });

  describe('computeGuestSearchNameKeys parity', () => {
    it('captures diacritics, hyphens, apostrophes, honorifics, couples, plus-ones, and adult members while excluding CHILD members', () => {
      const keys = computeGuestSearchNameKeys({
        guestName: "Dr. José & María-Elena O'Connor",
        plusOneFirstName: 'Clara',
        plusOneLastName: 'Oswald',
        members: [
          {
            fullName: "Dr. José O'Connor",
            firstName: 'José',
            lastName: "O'Connor",
            role: 'PRIMARY',
          },
          {
            fullName: 'Renée Dupont',
            firstName: 'Renée',
            lastName: 'Dupont',
            role: 'PARTNER',
          },
          {
            fullName: 'Timmy Child',
            firstName: 'Timmy',
            lastName: 'Child',
            role: 'CHILD',
          },
        ],
      });

      expect(keys).toContain('jose oconnor');
      expect(keys).toContain('dr jose oconnor');
      expect(keys).toContain('maria elena oconnor');
      expect(keys).toContain('clara oswald');
      expect(keys).toContain('renee dupont');
      expect(keys).not.toContain('timmy child');
    });

    it('preserves exact matching parity with findMatchingInvitationsByName and eligibility exclusions', () => {
      const households = [
        {
          id: 'inv-accent',
          code: 'GARCIA26',
          guestName: 'José García',
          isSample: false,
          partyTags: ['invited'],
          members: [],
        },
        {
          id: 'inv-couple',
          code: 'SMITH26',
          guestName: 'John & Mary-Jane Smith',
          isSample: false,
          partyTags: [],
          members: [],
        },
        {
          id: 'inv-sample',
          code: 'SAMPLE26',
          guestName: 'José García',
          isSample: true,
          partyTags: [],
          members: [],
        },
        {
          id: 'inv-addr',
          code: 'ADDR26',
          guestName: 'José García',
          isSample: false,
          partyTags: ['address-collection'],
          members: [],
        },
      ];

      for (const query of ['Jose Garcia', 'John Smith', 'Mary-Jane Smith']) {
        const parsed = parseGuestLookupFullName(query);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) continue;

        const queryKeys = new Set(buildGuestNameSearchKeys(parsed.data));
        const dbCandidates = households.filter((h) => {
          if (h.isSample) return false;
          if (!h.code) return false;
          if (h.partyTags.includes('address-collection')) return false;
          const storedKeys = computeGuestSearchNameKeys(h);
          return storedKeys.some((k) => queryKeys.has(k));
        });

        const matched = findMatchingInvitationsByName(dbCandidates, parsed.data);
        expect(matched).toHaveLength(1);
        expect(matched[0].id).toBe(query === 'Jose Garcia' ? 'inv-accent' : 'inv-couple');
      }
    });
  });
});
