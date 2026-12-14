import { z } from 'zod';
import { PublicAddressCollectSchema } from '@/features/registry';
import {
  validatePublicAddressCollectInput,
  type PublicAddressFieldKey,
} from '../publicAddressValidation';

const VALID_BASE_INPUT = {
  guestName: 'Jane Doe',
  addressLine1: '123 Main St',
  city: 'Denver',
  state: 'CO',
  zipCode: '80202',
};

const TOP_LEVEL_KEYS: ReadonlyArray<PublicAddressFieldKey> = [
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
];

const PARTNER_KEYS = ['fullName', 'email', 'phone', 'dietaryNotes'] as const;
const CHILD_KEYS = ['fullName', 'dietaryNotes'] as const;

function extractSchemaFieldErrors(
  error: z.ZodError,
): Partial<Record<PublicAddressFieldKey, string>> {
  const formatted = z.formatError(error) as Record<string, unknown>;
  const mapped: Partial<Record<PublicAddressFieldKey, string>> = {};
  for (const key of TOP_LEVEL_KEYS) {
    const entry = formatted[key] as { _errors?: string[] } | undefined;
    const first = entry?._errors?.[0];
    if (first) {
      mapped[key] = first;
    }
  }

  const partnerFormatted = formatted.partner as Record<string, { _errors?: string[] } | undefined> | undefined;
  if (partnerFormatted && typeof partnerFormatted === 'object') {
    for (const key of PARTNER_KEYS) {
      const first = partnerFormatted[key]?._errors?.[0];
      if (first) {
        mapped[`partner.${key}`] = first;
      }
    }
  }

  const childrenFormatted = formatted.children as Record<string, unknown> | undefined;
  if (childrenFormatted && typeof childrenFormatted === 'object') {
    for (const [rawIdx, entry] of Object.entries(childrenFormatted)) {
      if (!/^\d+$/.test(rawIdx) || !entry || typeof entry !== 'object') continue;
      const idx = Number(rawIdx);
      const childEntry = entry as Record<string, { _errors?: string[] } | undefined>;
      for (const key of CHILD_KEYS) {
        const first = childEntry[key]?._errors?.[0];
        if (first) {
          mapped[`children.${idx}.${key}`] = first;
        }
      }
    }
  }

  return mapped;
}

function expectSchemaParity(payload: Record<string, unknown>) {
  const schemaResult = PublicAddressCollectSchema.safeParse(payload);
  const helperResult = validatePublicAddressCollectInput(payload);

  expect(helperResult.valid).toBe(schemaResult.success);

  if (!schemaResult.success) {
    const expectedFieldErrors = extractSchemaFieldErrors(schemaResult.error);
    expect(helperResult.fieldErrors).toEqual(expectedFieldErrors);

    const formatted = z.formatError(schemaResult.error) as {
      children?: { _errors?: string[] };
    };
    const arrayLevelError = formatted.children?._errors?.[0] ?? null;
    const fieldCount = Object.keys(expectedFieldErrors).length;
    if (arrayLevelError) {
      expect(helperResult.rootError).toBe(arrayLevelError);
    } else if (fieldCount > 1) {
      expect(helperResult.rootError).toBe(
        'Please correct the highlighted fields before submitting.',
      );
    } else if (fieldCount === 1) {
      expect(helperResult.rootError).toBeNull();
    } else {
      expect(helperResult.rootError).toBe(
        schemaResult.error.issues[0]?.message || 'Please check your address details.',
      );
    }
  } else {
    expect(helperResult.fieldErrors).toEqual({});
    expect(helperResult.rootError).toBeNull();
  }
}

describe('validatePublicAddressCollectInput parity with PublicAddressCollectSchema', () => {
  it('accepts valid minimal and complete payloads including partner and children', () => {
    expectSchemaParity(VALID_BASE_INPUT);
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      householdName: 'The Doe Family',
      email: 'jane@example.com',
      phone: '+1 (555) 123-4567',
      dietaryNotes: 'Vegetarian',
      addressLine2: 'Apt 4B',
      country: 'United States',
      notes: 'Ring the side bell <please>',
      partner: {
        fullName: 'Alex Doe',
        email: 'alex@example.com',
        phone: '555-987-6543',
        dietaryNotes: 'Tree nut allergy',
      },
      children: [
        { fullName: 'Leo Doe', dietaryNotes: 'Dairy-free' },
        { fullName: 'Maya Doe' },
      ],
      website: '',
    });
  });

  it('preserves exact required-field error copy for empty strings vs undefined', () => {
    // Empty string for guestName (matches formData.guestName.trim())
    expectSchemaParity({ ...VALID_BASE_INPUT, guestName: '' });
    // Undefined for guestName
    expectSchemaParity({ ...VALID_BASE_INPUT, guestName: undefined });

    // Undefined for postal fields (matches formData.<field>.trim() || undefined)
    expectSchemaParity({
      guestName: 'Jane Doe',
      addressLine1: undefined,
      city: undefined,
      state: undefined,
      zipCode: undefined,
    });

    // Empty strings for postal fields
    expectSchemaParity({
      guestName: 'Jane Doe',
      addressLine1: '',
      city: '',
      state: '',
      zipCode: '',
    });

    // All 5 required fields missing as in empty form submit
    expectSchemaParity({
      guestName: '',
      addressLine1: undefined,
      city: undefined,
      state: undefined,
      zipCode: undefined,
    });
  });

  it('enforces max lengths across required and optional text fields', () => {
    expectSchemaParity({ ...VALID_BASE_INPUT, guestName: 'a'.repeat(101) });
    expectSchemaParity({ ...VALID_BASE_INPUT, householdName: 'a'.repeat(101) });
    expectSchemaParity({ ...VALID_BASE_INPUT, dietaryNotes: 'a'.repeat(501) });
    expectSchemaParity({ ...VALID_BASE_INPUT, addressLine1: 'a'.repeat(151) });
    expectSchemaParity({ ...VALID_BASE_INPUT, addressLine2: 'a'.repeat(151) });
    expectSchemaParity({ ...VALID_BASE_INPUT, city: 'a'.repeat(101) });
    expectSchemaParity({ ...VALID_BASE_INPUT, state: 'a'.repeat(101) });
    expectSchemaParity({ ...VALID_BASE_INPUT, zipCode: 'a'.repeat(21) });
    expectSchemaParity({ ...VALID_BASE_INPUT, country: 'a'.repeat(101) });
    expectSchemaParity({ ...VALID_BASE_INPUT, notes: 'a'.repeat(1001) });
  });

  it('rejects HTML brackets and control characters on checked fields', () => {
    expectSchemaParity({ ...VALID_BASE_INPUT, guestName: '<script>alert(1)</script>' });
    expectSchemaParity({ ...VALID_BASE_INPUT, householdName: 'The <Does>' });
    expectSchemaParity({ ...VALID_BASE_INPUT, dietaryNotes: 'Nut\u0000allergy' });
    expectSchemaParity({ ...VALID_BASE_INPUT, addressLine1: '123 Main > St' });
    expectSchemaParity({ ...VALID_BASE_INPUT, addressLine2: 'Apt\n2' });
    expectSchemaParity({ ...VALID_BASE_INPUT, city: 'Denver<CO>' });
    expectSchemaParity({ ...VALID_BASE_INPUT, state: 'CO\t' });
    expectSchemaParity({ ...VALID_BASE_INPUT, zipCode: '80202<' });
    expectSchemaParity({ ...VALID_BASE_INPUT, country: 'US>' });
  });

  it('validates email syntax matching optionalNullableEmailField', () => {
    expectSchemaParity({ ...VALID_BASE_INPUT, email: '' });
    expectSchemaParity({ ...VALID_BASE_INPUT, email: null });
    expectSchemaParity({ ...VALID_BASE_INPUT, email: undefined });
    expectSchemaParity({ ...VALID_BASE_INPUT, email: '   ' });
    expectSchemaParity({ ...VALID_BASE_INPUT, email: 'not-an-email' });
    expectSchemaParity({ ...VALID_BASE_INPUT, email: 'jane@example' });
    expectSchemaParity({ ...VALID_BASE_INPUT, email: 'jane.doe+wedding@sub.example.com' });
  });

  it('validates phone numbers matching PublicAddressCollectSchema', () => {
    expectSchemaParity({ ...VALID_BASE_INPUT, phone: '' });
    expectSchemaParity({ ...VALID_BASE_INPUT, phone: null });
    expectSchemaParity({ ...VALID_BASE_INPUT, phone: undefined });
    expectSchemaParity({ ...VALID_BASE_INPUT, phone: '+1 (555) 123-4567' });
    expectSchemaParity({ ...VALID_BASE_INPUT, phone: '123-45' });
    expectSchemaParity({ ...VALID_BASE_INPUT, phone: 'abc-def-ghij' });
    expectSchemaParity({ ...VALID_BASE_INPUT, phone: '1'.repeat(31) });
  });

  it('validates optional partner fields into nested fieldErrors with single-vs-multi rootError semantics', () => {
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      partner: { fullName: 'Alex <Doe>' },
    });
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      partner: { fullName: 'Alex Doe', email: 'bad-email' },
    });
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      partner: { fullName: 'Alex Doe', phone: '123' },
    });
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      partner: { fullName: 'Alex Doe', phone: '1234567890123456' },
    });
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      partner: { fullName: 'Alex Doe', dietaryNotes: 'No <nuts>' },
    });
    // Multiple partner errors -> summary rootError
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      partner: { fullName: 'Alex Doe', email: 'bad-email', phone: '123' },
    });
    // Combined top-level + partner error -> summary rootError
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      email: 'not-an-email',
      partner: { fullName: 'Alex Doe', phone: '123' },
    });
  });

  it('validates optional children array into indexed fieldErrors and keeps array-level errors in rootError', () => {
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      children: [{ fullName: '' }],
    });
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      children: [{ fullName: 'Leo <Doe>' }],
    });
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      children: [{ fullName: 'Leo Doe', dietaryNotes: 'a'.repeat(501) }],
    });
    // Multiple child errors across indices -> summary rootError
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      children: [
        { fullName: 'Leo <Doe>' },
        { fullName: 'Maya Doe', dietaryNotes: 'No <dairy>' },
      ],
    });
    // Array-level > 15 children error alone -> array-level rootError
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      children: Array.from({ length: 16 }, (_, idx) => ({ fullName: `Child ${idx + 1}` })),
    });
    // Array-level > 15 children error combined with field errors -> array-level rootError + fieldErrors
    expectSchemaParity({
      ...VALID_BASE_INPUT,
      email: 'bad-email',
      children: [
        { fullName: 'Child <1>' },
        ...Array.from({ length: 15 }, (_, idx) => ({ fullName: `Child ${idx + 2}` })),
      ],
    });
  });
});
