import { z } from 'zod';
import {
  extractRsvpDraft,
  isPlaceholderPlusOneName,
} from '@/utils/rsvpPrompts';
import {
  ADDRESS_LINE_MAX_LENGTH,
  CITY_MAX_LENGTH,
  COUNTRY_MAX_LENGTH,
  GUEST_NAME_MAX_LENGTH,
  HOUSEHOLD_NAME_MAX_LENGTH,
  PHONE_MAX_LENGTH,
  splitMemberFullName,
  STATE_MAX_LENGTH,
  ZIP_CODE_MAX_LENGTH,
} from '@/utils/invitationValidation';
import type { HouseholdMemberDTO, InvitationCodeDTO } from '@/features/registry';
import { buildDemoHouseholdMembersForGuest } from '../../demoSeed';
import {
  findDemoGuestByCode,
  getActiveArchetypeDataset,
  getDemoState,
  mutateActiveDataset,
  recordDemoAuditVersion,
  updateDemoGuestAddress,
} from '../../demoStore';
import {
  type DemoRouteContext,
  jsonResponse,
  nextDemoId,
  parseJsonBody,
  upsertInvitationsIntoStaticDemoStore,
} from '../http';
import { activeGuestCode, generateDemoInvitationCode } from './shared';

const DISALLOWED_DEMO_PUBLIC_TEXT_PATTERN = /[<>]|[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const DEMO_PHONE_PATTERN = /^\+?[\d\s()./-]{7,30}$/;

function createRequiredDemoPostalField(max: number, label: string) {
  return z
    .string({ message: `${label} is required.` })
    .refine((val) => !DISALLOWED_DEMO_PUBLIC_TEXT_PATTERN.test(val), {
      message: `${label} cannot contain HTML brackets or control characters.`,
    })
    .trim()
    .min(1, `${label} is required and must be under ${max} characters.`)
    .max(max, `${label} is required and must be under ${max} characters.`);
}

function createOptionalDemoPostalField(max: number, label: string) {
  return z
    .string()
    .refine((val) => !DISALLOWED_DEMO_PUBLIC_TEXT_PATTERN.test(val), {
      message: `${label} cannot contain HTML brackets or control characters.`,
    })
    .trim()
    .max(max, `${label} must be under ${max} characters.`)
    .optional()
    .or(z.literal(''))
    .nullable();
}

const DemoPublicPartnerSchema = z.object({
  fullName: createRequiredDemoPostalField(GUEST_NAME_MAX_LENGTH, 'Partner name'),
  email: z.string().trim().email('Invalid partner email.').optional().or(z.literal('')).nullable(),
  phone: z.string().trim().max(PHONE_MAX_LENGTH).optional().or(z.literal('')).nullable(),
  dietaryNotes: createOptionalDemoPostalField(500, 'Partner dietary notes'),
});

const DemoPublicChildSchema = z.object({
  fullName: createRequiredDemoPostalField(GUEST_NAME_MAX_LENGTH, 'Child name'),
  dietaryNotes: createOptionalDemoPostalField(500, 'Child dietary notes'),
  isKidsMeal: z.boolean().optional(),
});

const DemoPublicAddressCollectSchema = z.object({
  guestName: createRequiredDemoPostalField(GUEST_NAME_MAX_LENGTH, 'Guest name'),
  email: z.string().trim().email('Invalid email address.').optional().or(z.literal('')).nullable(),
  phone: z
    .string()
    .trim()
    .max(PHONE_MAX_LENGTH, `Phone number must be under ${PHONE_MAX_LENGTH} characters.`)
    .refine(
      (val) => {
        if (!val) return true;
        if (!DEMO_PHONE_PATTERN.test(val)) return false;
        return val.replace(/\D/g, '').length >= 7;
      },
      { message: 'Invalid phone number format.' },
    )
    .optional()
    .nullable(),
  dietaryNotes: createOptionalDemoPostalField(500, 'Dietary notes'),
  addressLine1: createRequiredDemoPostalField(ADDRESS_LINE_MAX_LENGTH, 'Street address'),
  addressLine2: createOptionalDemoPostalField(ADDRESS_LINE_MAX_LENGTH, 'Address Line 2'),
  city: createRequiredDemoPostalField(CITY_MAX_LENGTH, 'City'),
  state: createRequiredDemoPostalField(STATE_MAX_LENGTH, 'State / Province'),
  zipCode: createRequiredDemoPostalField(ZIP_CODE_MAX_LENGTH, 'ZIP / Postal code'),
  country: createOptionalDemoPostalField(COUNTRY_MAX_LENGTH, 'Country'),
  householdName: createOptionalDemoPostalField(HOUSEHOLD_NAME_MAX_LENGTH, 'Household name'),
  notes: z
    .string()
    .trim()
    .max(1000, 'Notes must be under 1000 characters.')
    .optional()
    .or(z.literal(''))
    .nullable(),
  partner: DemoPublicPartnerSchema.optional().nullable(),
  children: z.array(DemoPublicChildSchema).max(10).optional(),
});

export async function handleDemoGuestAddressRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { path, method, init, rawInput } = ctx;

  // 5. Public Address Collection
  if (path === '/api/guest/address/public' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    if (!body.guestName && typeof body.name === 'string') body.guestName = body.name;
    if (!body.addressLine1 && typeof body.streetAddress === 'string') {
      body.addressLine1 = body.streetAddress;
    }
    if (!body.zipCode && typeof body.postalCode === 'string') body.zipCode = body.postalCode;
    if (!body.notes && typeof body.householdNotes === 'string') body.notes = body.householdNotes;
    if (!body.phone && typeof body.mobile === 'string') body.phone = body.mobile;
    if (!body.phone && typeof body.phoneNumber === 'string') body.phone = body.phoneNumber;

    const honeypotVal = body.website || body.honeypot || body.hp_field || body.confirm_email;
    if (typeof honeypotVal === 'string' && honeypotVal.trim().length > 0) {
      return jsonResponse({ success: true, message: 'Address submitted successfully.' });
    }

    const parseResult = DemoPublicAddressCollectSchema.safeParse(body);
    if (!parseResult.success) {
      const errorMsg = parseResult.error.issues[0]?.message || 'Invalid address input.';
      return jsonResponse(
        { success: false, error: errorMsg, details: z.formatError(parseResult.error) },
        400,
      );
    }

    const payload = parseResult.data;
    const existingCodes = new Set(
      getActiveArchetypeDataset().guests.map((g) => g.code.toUpperCase()),
    );
    let uniqueCode = generateDemoInvitationCode();
    let attempts = 0;
    while (existingCodes.has(uniqueCode.toUpperCase()) && attempts < 10) {
      uniqueCode = generateDemoInvitationCode();
      attempts += 1;
    }

    const extraFields: Record<string, string> = {};
    if (payload.phone?.trim()) {
      extraFields.phone = payload.phone.trim();
      extraFields.mobile = payload.phone.trim();
    }
    if (payload.notes?.trim()) {
      extraFields.householdNotes = payload.notes.trim();
    }

    const guestId = nextDemoId('demo-collect');
    const nowIso = new Date().toISOString();
    const primarySplit = splitMemberFullName(payload.guestName.trim());
    const collectedMembers: HouseholdMemberDTO[] = [
      {
        id: `${guestId}-member-1`,
        invitationCodeId: guestId,
        fullName: payload.guestName.trim(),
        firstName: primarySplit.firstName,
        lastName: primarySplit.lastName,
        role: 'PRIMARY',
        email: payload.email?.trim() || null,
        phone: payload.phone?.trim() || null,
        dietaryNotes: payload.dietaryNotes?.trim() || null,
        tags: ['address-collection'],
        displayOrder: 0,
        seatNumber: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    if (payload.partner && payload.partner.fullName.trim()) {
      const pSplit = splitMemberFullName(payload.partner.fullName.trim());
      collectedMembers.push({
        id: `${guestId}-member-2`,
        invitationCodeId: guestId,
        fullName: payload.partner.fullName.trim(),
        firstName: pSplit.firstName,
        lastName: pSplit.lastName,
        role: 'PARTNER',
        email: payload.partner.email?.trim() || null,
        phone: payload.partner.phone?.trim() || null,
        dietaryNotes: payload.partner.dietaryNotes?.trim() || null,
        tags: [],
        displayOrder: collectedMembers.length,
        seatNumber: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
    if (Array.isArray(payload.children)) {
      for (const child of payload.children) {
        if (!child.fullName.trim()) continue;
        const cSplit = splitMemberFullName(child.fullName.trim());
        collectedMembers.push({
          id: `${guestId}-member-${collectedMembers.length + 1}`,
          invitationCodeId: guestId,
          fullName: child.fullName.trim(),
          firstName: cSplit.firstName,
          lastName: cSplit.lastName,
          role: 'CHILD',
          email: null,
          phone: null,
          dietaryNotes: child.dietaryNotes?.trim() || null,
          tags: child.isKidsMeal !== false ? ['kids'] : [],
          displayOrder: collectedMembers.length,
          seatNumber: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
    }

    const companionNames = collectedMembers.slice(1).map((m) => m.fullName);
    const extraFieldsWithMembers: Record<string, unknown> = {
      ...extraFields,
      ...(companionNames.length > 0 ? { plusOneNames: companionNames } : {}),
    };

    const createdGuest: InvitationCodeDTO = {
      id: guestId,
      code: uniqueCode,
      guestName: payload.guestName.trim(),
      email: payload.email?.trim() || null,
      addressLine1: payload.addressLine1 || null,
      addressLine2: payload.addressLine2 || null,
      city: payload.city || null,
      state: payload.state || null,
      zipCode: payload.zipCode || null,
      country: payload.country || null,
      householdName: payload.householdName || '',
      dietaryNotes: payload.dietaryNotes?.trim() || null,
      ...(Object.keys(extraFieldsWithMembers).length > 0
        ? { extraFields: extraFieldsWithMembers }
        : {}),
      partyGroup: '',
      partyTags: ['address-collection'],
      plusOneAllocations: Math.max(0, collectedMembers.length - 1),
      plusOneFirstName: collectedMembers[1]?.firstName ?? null,
      plusOneLastName: collectedMembers[1]?.lastName ?? null,
      members: collectedMembers,
      used: false,
      isSample: false,
    };

    mutateActiveDataset((current) => ({
      ...current,
      guests: [...current.guests, createdGuest],
    }));
    upsertInvitationsIntoStaticDemoStore([createdGuest]);
    recordDemoAuditVersion(
      'InvitationCode',
      createdGuest.id,
      'CREATE',
      `Public mailing address collected for ${createdGuest.guestName}`,
      createdGuest as unknown as Record<string, unknown>,
      'Guest Portal',
    );

    return jsonResponse({
      success: true,
      message: 'Address submitted successfully.',
    });
  }

  // 6. Authenticated Guest Mailing Address
  if (path === '/api/guest/address') {
    const session = getDemoState().guestSession;
    const guest = session ? findDemoGuestByCode(session.invitationCode) : null;
    if (!session || !guest) {
      return jsonResponse({ success: false, error: 'Authentication required.' }, 401);
    }
    if (method === 'GET') {
      const members = buildDemoHouseholdMembersForGuest(guest);
      return jsonResponse({
        success: true,
        data: {
          guestName: guest.guestName || session.guestName,
          householdName: guest.householdName || '',
          code: activeGuestCode(guest, session.invitationCode),
          addressLine1: guest.addressLine1 || '',
          addressLine2: guest.addressLine2 || '',
          city: guest.city || '',
          state: guest.state || '',
          zipCode: guest.zipCode || '',
          country: guest.country || '',
          members,
          rsvpDraft: extractRsvpDraft(guest.extraFields),
        },
      });
    }
    if (method === 'PUT' || method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      const existingMembers = buildDemoHouseholdMembersForGuest(guest);
      const existingById = new Map(existingMembers.map((m) => [m.id, m]));
      if (Array.isArray(body.plusOneNames)) {
        for (const rawName of body.plusOneNames) {
          const trimmed = typeof rawName === 'string' ? rawName.trim() : '';
          if (!trimmed || isPlaceholderPlusOneName(trimmed)) {
            return jsonResponse(
              {
                success: false,
                error:
                  'Please enter a real full name instead of a placeholder like "Plus-One #1".',
              },
              400,
            );
          }
        }
      }
      if (Array.isArray(body.members)) {
        if (body.members.length > existingMembers.length) {
          return jsonResponse(
            {
              success: false,
              error: 'Cannot add household members beyond your allocated invitation slots.',
            },
            400,
          );
        }
        const unknownMember = body.members.some(
          (m) =>
            !m ||
            typeof m !== 'object' ||
            typeof (m as Record<string, unknown>).id !== 'string' ||
            !existingById.has(String((m as Record<string, unknown>).id)),
        );
        if (unknownMember) {
          return jsonResponse(
            {
              success: false,
              error: 'Cannot add household members beyond your allocated invitation slots.',
            },
            400,
          );
        }
        for (const rawMember of body.members) {
          if (!rawMember || typeof rawMember !== 'object') continue;
          const rec = rawMember as Record<string, unknown>;
          const existing = typeof rec.id === 'string' ? existingById.get(rec.id) : undefined;
          const role = existing?.role ?? 'PLUS_ONE';
          const fullName = String(rec.fullName ?? '').trim();
          const isAllowedOpenSlot = role === 'PLUS_ONE' && fullName === 'Open Plus-One Slot';
          if (fullName && !isAllowedOpenSlot && isPlaceholderPlusOneName(fullName)) {
            return jsonResponse(
              {
                success: false,
                error:
                  'Please enter a real full name instead of a placeholder like "Plus-One #1".',
              },
              400,
            );
          }
        }
      }
      const rawMembers = Array.isArray(body.members)
        ? body.members
          .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
          .map((m) => {
            const existing = typeof m.id === 'string' ? existingById.get(m.id) : undefined;
            const role = existing?.role ?? 'PLUS_ONE';
            const trimmedName = String(m.fullName ?? '').trim();
            const resolvedFullName =
              role === 'PLUS_ONE' && !trimmedName ? 'Open Plus-One Slot' : trimmedName;
            return {
              ...(typeof m.id === 'string' ? { id: m.id } : {}),
              fullName: resolvedFullName,
              ...(typeof m.firstName === 'string' || m.firstName === null
                ? { firstName: m.firstName }
                : {}),
              ...(typeof m.lastName === 'string' || m.lastName === null
                ? { lastName: m.lastName }
                : {}),
              role,
              ...(typeof m.email === 'string' || m.email === null ? { email: m.email } : {}),
              ...(typeof m.phone === 'string' || m.phone === null ? { phone: m.phone } : {}),
              ...(typeof m.dietaryNotes === 'string' || m.dietaryNotes === null
                ? { dietaryNotes: m.dietaryNotes }
                : {}),
              ...(Array.isArray(m.tags) ? { tags: m.tags.map(String) } : {}),
            };
          })
          .filter((m) => m.fullName.length > 0)
        : undefined;
      if (Array.isArray(body.members) && (!rawMembers || rawMembers.length === 0)) {
        return jsonResponse(
          { success: false, error: 'At least one household member with a name is required.' },
          400,
        );
      }
      const updated = updateDemoGuestAddress(session.invitationCode, {
        ...(typeof body.addressLine1 === 'string' ? { addressLine1: body.addressLine1 } : {}),
        ...(typeof body.addressLine2 === 'string' ? { addressLine2: body.addressLine2 } : {}),
        ...(typeof body.city === 'string' ? { city: body.city } : {}),
        ...(typeof body.state === 'string' ? { state: body.state } : {}),
        ...(typeof body.zipCode === 'string' ? { zipCode: body.zipCode } : {}),
        ...(typeof body.country === 'string' ? { country: body.country } : {}),
        ...(typeof body.householdName === 'string' ? { householdName: body.householdName } : {}),
        ...(rawMembers ? { members: rawMembers } : {}),
      });
      if (updated) {
        upsertInvitationsIntoStaticDemoStore([updated]);
      }
      const members = updated ? buildDemoHouseholdMembersForGuest(updated) : [];
      return jsonResponse({
        success: true,
        data: {
          guestName: updated?.guestName || session.guestName,
          householdName: updated?.householdName || '',
          code: activeGuestCode(updated, session.invitationCode),
          addressLine1: updated?.addressLine1 || '',
          addressLine2: updated?.addressLine2 || '',
          city: updated?.city || '',
          state: updated?.state || '',
          zipCode: updated?.zipCode || '',
          country: updated?.country || '',
          members,
          rsvpDraft: extractRsvpDraft(updated?.extraFields),
        },
      });
    }
  }

  return null;
}
