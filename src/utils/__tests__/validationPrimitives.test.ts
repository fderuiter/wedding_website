/** @jest-environment node */

import { z } from 'zod';
import {
  TWILIO_ACCOUNT_SID_REGEX,
  deriveAdminInputSchema,
  isValidTwilioAccountSid,
  makePartialWithoutDefaults,
  optionalTwilioAccountSidSchema,
} from '../validationPrimitives';

describe('deriveAdminInputSchema & makePartialWithoutDefaults', () => {
  const SampleEntitySchema = z.object({
    id: z.string(),
    name: z.string().min(1),
    isVisible: z.boolean().default(true),
    tags: z.array(z.string()).optional().default([]),
    notes: z.string().nullable().default(null),
    isSample: z.boolean().default(false),
    createdAt: z.date(),
    updatedAt: z.date(),
  });

  it('omits id, createdAt, updatedAt, and isSample in both create and partial update modes', () => {
    const createSchema = deriveAdminInputSchema(SampleEntitySchema, false);
    const updateSchema = deriveAdminInputSchema(SampleEntitySchema, true);

    const parsedCreate = createSchema.parse({
      id: 'injected-id',
      isSample: true,
      createdAt: new Date('2020-01-01T00:00:00Z'),
      updatedAt: new Date('2020-01-01T00:00:00Z'),
      unknownKey: 'evil',
      name: 'Valid Name',
    });

    expect(parsedCreate).toEqual({
      name: 'Valid Name',
      isVisible: true,
      tags: [],
      notes: null,
    });
    expect(parsedCreate).not.toHaveProperty('id');
    expect(parsedCreate).not.toHaveProperty('isSample');
    expect(parsedCreate).not.toHaveProperty('createdAt');
    expect(parsedCreate).not.toHaveProperty('updatedAt');
    expect(parsedCreate).not.toHaveProperty('unknownKey');

    const parsedUpdate = updateSchema.parse({
      id: 'injected-id',
      isSample: true,
      createdAt: new Date('2020-01-01T00:00:00Z'),
      updatedAt: new Date('2020-01-01T00:00:00Z'),
      unknownKey: 'evil',
      name: 'Updated Name',
    });

    expect(parsedUpdate).toEqual({ name: 'Updated Name' });
    expect(parsedUpdate).not.toHaveProperty('id');
    expect(parsedUpdate).not.toHaveProperty('isSample');
    expect(parsedUpdate).not.toHaveProperty('isVisible');
    expect(parsedUpdate).not.toHaveProperty('tags');
    expect(parsedUpdate).not.toHaveProperty('notes');
  });

  it('never injects .default() values for omitted keys in partial update schemas', () => {
    const updateSchema = deriveAdminInputSchema(SampleEntitySchema, true);
    expect(updateSchema.parse({})).toEqual({});

    const partialNoDefaults = makePartialWithoutDefaults(SampleEntitySchema);
    expect(partialNoDefaults.parse({})).toEqual({});
    expect(partialNoDefaults.parse({ isVisible: false })).toEqual({ isVisible: false });
  });
});

describe('Twilio Account SID validation primitives', () => {
  const HEX_16_LOWER = '0123456789abcdef';
  const HEX_16_UPPER = '0123456789ABCDEF';
  const VALID_LOWER = `AC${HEX_16_LOWER.repeat(2)}`;
  const VALID_UPPER = `AC${HEX_16_UPPER.repeat(2)}`;
  const VALID_MIXED = `AC${'a1B2c3D4'.repeat(4)}`;

  const MALFORMED_SIDS = [
    `../Accounts/${VALID_LOWER}`,
    `AC${'0'.repeat(30)}/..`,
    `AC${'0'.repeat(30)}/foo`,
    `AC${'0'.repeat(30)}?a=1`,
    `AC${'0'.repeat(30)}#frag`,
    `AC${'0'.repeat(31)}g`, // non-hex 'g'
    'AC12345', // too short
    `${VALID_LOWER}00`, // too long
    `SK${HEX_16_LOWER.repeat(2)}`, // wrong prefix
    `ac${HEX_16_LOWER.repeat(2)}`, // lowercase prefix
  ];

  it('matches only canonical AC + 32 hex character SIDs', () => {
    expect(TWILIO_ACCOUNT_SID_REGEX.test(VALID_LOWER)).toBe(true);
    expect(TWILIO_ACCOUNT_SID_REGEX.test(VALID_UPPER)).toBe(true);
    expect(TWILIO_ACCOUNT_SID_REGEX.test(VALID_MIXED)).toBe(true);
    expect(isValidTwilioAccountSid(VALID_LOWER)).toBe(true);
    expect(isValidTwilioAccountSid(`  ${VALID_UPPER}  `)).toBe(true);
    expect(isValidTwilioAccountSid('')).toBe(false);
    expect(isValidTwilioAccountSid('   ')).toBe(false);

    for (const invalid of MALFORMED_SIDS) {
      expect(isValidTwilioAccountSid(invalid)).toBe(false);
    }
  });

  it('optionalTwilioAccountSidSchema trims valid SIDs, allows empty/null/undefined, and rejects malformed SIDs', () => {
    expect(optionalTwilioAccountSidSchema.parse(undefined)).toBeUndefined();
    expect(optionalTwilioAccountSidSchema.parse(null)).toBeNull();
    expect(optionalTwilioAccountSidSchema.parse('')).toBe('');
    expect(optionalTwilioAccountSidSchema.parse('   ')).toBe('');
    expect(optionalTwilioAccountSidSchema.parse(`  ${VALID_LOWER}  `)).toBe(VALID_LOWER);
    expect(optionalTwilioAccountSidSchema.parse(VALID_MIXED)).toBe(VALID_MIXED);

    for (const invalid of MALFORMED_SIDS) {
      expect(optionalTwilioAccountSidSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
