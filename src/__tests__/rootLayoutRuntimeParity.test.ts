import { z } from 'zod';
import {
  DEFAULT_MODULE_CONFIG,
  ModuleConfigSchema,
  isFeatureEnabled as isFeatureEnabledFromModules,
  resolveModuleConfig as resolveModuleConfigFromModules,
} from '@/lib/modules';
import {
  isFeatureEnabled,
  resolveModuleConfig,
  type FeatureId,
} from '@/lib/modulesRuntime';
import {
  DEFAULT_SCENE3D_CONFIG,
  SCENE3D_ANIMATION_IDS,
  SCENE3D_ASSET_IDS,
  SCENE3D_BACKDROP_IDS,
  SCENE3D_LIGHTING_IDS,
  Scene3dConfigSchema,
  adaptLegacyScene3dObject,
  normalizeScene3dConfig as normalizeScene3dConfigFromScene3d,
} from '@/lib/scene3d';
import { normalizeScene3dConfig } from '@/lib/scene3dRuntime';
import {
  DEFAULT_SCENE_3D,
  SCENE_3D_TOKEN_KEYS,
  resolveScene3DConfig,
  validate3DTokenValue,
} from '@/lib/theme/scene3d';
import { parseRecoveryIdentifier } from '@/utils/guestSignInRecovery';
import { sanitizeUrl } from '@/utils/urlSafety';
import {
  GUEST_PHOTO_ACCEPTED_TYPES,
  GUEST_PHOTO_ALLOWED_EXTENSIONS,
  HEIC_EXTENSIONS,
  MAX_GUEST_PHOTO_SIZE,
  getFileExtension,
  isHeicExtension,
} from '@/utils/guestPhotoValidation';
import {
  validateOptionalContactEmail,
  validateOptionalContactPhone,
} from '@/utils/contactValidation';
import {
  GUEST_PHOTO_ACCEPTED_TYPES as GUEST_PHOTO_ACCEPTED_TYPES_FROM_PRIMITIVES,
  GUEST_PHOTO_ALLOWED_EXTENSIONS as GUEST_PHOTO_ALLOWED_EXTENSIONS_FROM_PRIMITIVES,
  HEIC_EXTENSIONS as HEIC_EXTENSIONS_FROM_PRIMITIVES,
  MAX_GUEST_PHOTO_SIZE as MAX_GUEST_PHOTO_SIZE_FROM_PRIMITIVES,
  getFileExtension as getFileExtensionFromPrimitives,
  isHeicExtension as isHeicExtensionFromPrimitives,
  optionalMemberPhoneField,
  optionalNullableEmailField,
  sanitizeUrl as sanitizeUrlFromPrimitives,
  validateOptionalContactEmail as validateOptionalContactEmailFromPrimitives,
  validateOptionalContactPhone as validateOptionalContactPhoneFromPrimitives,
} from '@/utils/validationPrimitives';
import {
  MAX_RSVP_PLUS_ONE_COUNT,
  filterActiveCustomAnswers,
  isPlaceholderPlusOneName,
  normalizeCustomAnswers,
  normalizeCustomQuestions,
  normalizeMealOptions,
  normalizeMealSelections,
  normalizePlusOneNames,
} from '@/utils/rsvpPromptsRuntime';
import {
  MAX_RSVP_PLUS_ONE_COUNT as MAX_RSVP_PLUS_ONE_COUNT_FROM_PROMPTS,
  filterActiveCustomAnswers as filterActiveCustomAnswersFromPrompts,
  isPlaceholderPlusOneName as isPlaceholderPlusOneNameFromPrompts,
  normalizeCustomAnswers as normalizeCustomAnswersFromPrompts,
  normalizeCustomQuestions as normalizeCustomQuestionsFromPrompts,
  normalizeMealOptions as normalizeMealOptionsFromPrompts,
  normalizeMealSelections as normalizeMealSelectionsFromPrompts,
  normalizePlusOneNames as normalizePlusOneNamesFromPrompts,
} from '@/utils/rsvpPrompts';
import { deriveBrandMonogram } from '@/features/content/brandMonogram';
import { deriveBrandMonogram as deriveBrandMonogramFromBarrel } from '@/features/content';
import { validateContributionInput } from '@/utils/contributionValidation';
// eslint-disable-next-line no-restricted-imports
import { ContributionSchema } from '@/features/registry/schemas';

function zodResolveModuleConfig(input?: unknown) {
  let parsedInput: Record<string, unknown> = {};
  if (typeof input === 'string') {
    try {
      parsedInput = JSON.parse(input);
    } catch {
      parsedInput = {};
    }
  } else if (input && typeof input === 'object') {
    parsedInput = input as Record<string, unknown>;
  }

  const parsed = ModuleConfigSchema.safeParse(parsedInput);
  const config = parsed.success ? parsed.data : { ...DEFAULT_MODULE_CONFIG };
  if (!config.registry) {
    config.groupGifting = false;
  }
  return config;
}

function zodNormalizeScene3dConfig(input: unknown) {
  let candidate: unknown = input;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return { ...DEFAULT_SCENE3D_CONFIG };
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { ...DEFAULT_SCENE3D_CONFIG };
  }
  const parsed = Scene3dConfigSchema.safeParse(
    adaptLegacyScene3dObject(candidate as Record<string, unknown>),
  );
  return parsed.success ? parsed.data : { ...DEFAULT_SCENE3D_CONFIG };
}

describe('Root-layout pure runtime guards parity with authoritative Zod schemas', () => {
  describe('re-export identity', () => {
    it('re-exports identical function and constant references from legacy barrels and schema modules', () => {
      expect(sanitizeUrlFromPrimitives).toBe(sanitizeUrl);
      expect(deriveBrandMonogramFromBarrel).toBe(deriveBrandMonogram);
      expect(resolveModuleConfigFromModules).toBe(resolveModuleConfig);
      expect(isFeatureEnabledFromModules).toBe(isFeatureEnabled);
      expect(normalizeScene3dConfigFromScene3d).toBe(normalizeScene3dConfig);

      // RSVP runtime helpers and constants re-exported from src/utils/rsvpPrompts.ts
      expect(MAX_RSVP_PLUS_ONE_COUNT_FROM_PROMPTS).toBe(MAX_RSVP_PLUS_ONE_COUNT);
      expect(isPlaceholderPlusOneNameFromPrompts).toBe(isPlaceholderPlusOneName);
      expect(normalizeMealOptionsFromPrompts).toBe(normalizeMealOptions);
      expect(normalizeCustomQuestionsFromPrompts).toBe(normalizeCustomQuestions);
      expect(normalizeMealSelectionsFromPrompts).toBe(normalizeMealSelections);
      expect(normalizeCustomAnswersFromPrompts).toBe(normalizeCustomAnswers);
      expect(normalizePlusOneNamesFromPrompts).toBe(normalizePlusOneNames);
      expect(filterActiveCustomAnswersFromPrompts).toBe(filterActiveCustomAnswers);

      // Guest photo constants and helpers re-exported from src/utils/validationPrimitives.ts
      expect(MAX_GUEST_PHOTO_SIZE_FROM_PRIMITIVES).toBe(MAX_GUEST_PHOTO_SIZE);
      expect(GUEST_PHOTO_ACCEPTED_TYPES_FROM_PRIMITIVES).toBe(GUEST_PHOTO_ACCEPTED_TYPES);
      expect(GUEST_PHOTO_ALLOWED_EXTENSIONS_FROM_PRIMITIVES).toBe(GUEST_PHOTO_ALLOWED_EXTENSIONS);
      expect(HEIC_EXTENSIONS_FROM_PRIMITIVES).toBe(HEIC_EXTENSIONS);
      expect(isHeicExtensionFromPrimitives).toBe(isHeicExtension);
      expect(getFileExtensionFromPrimitives).toBe(getFileExtension);

      // Contact validators re-exported from src/utils/validationPrimitives.ts
      expect(validateOptionalContactEmailFromPrimitives).toBe(validateOptionalContactEmail);
      expect(validateOptionalContactPhoneFromPrimitives).toBe(validateOptionalContactPhone);
    });
  });

  describe('resolveModuleConfig & isFeatureEnabled parity with ModuleConfigSchema', () => {
    const moduleCases: unknown[] = [
      undefined,
      null,
      '',
      '{}',
      'not-json',
      'null',
      '[]',
      '123',
      '"hello"',
      [],
      42,
      true,
      {},
      { registry: false },
      { registry: false, groupGifting: true },
      { registry: true, groupGifting: false },
      { weather: false, gallery: false, interactive3D: false },
      { registry: true, unknownExtraKey: 'ignored' },
      { registry: 'false' },
      { weather: null },
      { gallery: 0 },
      { countdown: undefined, addToCalendar: false },
      JSON.stringify({ registry: false, groupGifting: true, weather: false }),
      JSON.stringify({ registry: 'invalid' }),
    ];

    it.each(moduleCases)('matches ModuleConfigSchema for input %p', (input) => {
      expect(resolveModuleConfig(input)).toEqual(zodResolveModuleConfig(input));
    });

    it('matches FeatureIdSchema membership for valid and invalid feature IDs', () => {
      const FeatureIdSchema = z.enum([
        'registry',
        'groupGifting',
        'weather',
        'weddingParty',
        'attractions',
        'gallery',
        'countdown',
        'addToCalendar',
        'interactive3D',
      ]);

      const featureCandidates: unknown[] = [
        'registry',
        'groupGifting',
        'weather',
        'weddingParty',
        'attractions',
        'gallery',
        'countdown',
        'addToCalendar',
        'interactive3D',
        'unknownFeature',
        '',
        '__proto__',
        'toString',
        123,
        null,
        undefined,
      ];

      const config = { registry: false, groupGifting: true, weather: true };
      for (const candidate of featureCandidates) {
        const expected = FeatureIdSchema.safeParse(candidate).success
          ? Boolean(zodResolveModuleConfig(config)[candidate as FeatureId])
          : false;
        expect(isFeatureEnabled(candidate as FeatureId, config)).toBe(expected);
      }
    });
  });

  describe('normalizeScene3dConfig parity with Scene3dConfigSchema', () => {
    const sceneCases: unknown[] = [
      undefined,
      null,
      '',
      '{}',
      'not-json',
      'null',
      '[]',
      [],
      123,
      {},
      { schemaVersion: 1 },
      { schemaVersion: 2 },
      { schemaVersion: '1' },
      { schemaVersion: undefined, asset: 'floral-crest' },
      {
        schemaVersion: 1,
        asset: 'interlocked-rings',
        animation: 'waltz-orbit',
        lightingPreset: 'moonlit-ballroom',
        backdrop: 'midnight-petals',
        material: { metalness: 0, roughness: 1, envMapIntensity: 3 },
        extrusion: {
          depth: 0.5,
          bevelEnabled: false,
          bevelThickness: 0.6,
          bevelSize: 0.5,
          bevelSegments: 8,
        },
        lighting: { ambientIntensity: 2, directionalIntensity: 0 },
        physics: {
          accessibilityImpulse: 5,
          dragVelocityMultiplier: 50,
          bumpImpulseY: 0,
          bumpImpulseRandomMultiplier: 30,
          breakForceThreshold: 500,
          explosionImpulseLeft: { x: -50, y: 0, z: 50 },
          explosionImpulseRight: { x: 10, y: -10, z: 0 },
          explosionTorqueStrength: 100,
          returnForceMultiplier: 1,
          pulseSpeedDragging: 10,
          pulseSpeedIdle: 3,
          pulseScaleMultiplier: 0.2,
          idleRotationSpeed: 0.02,
        },
      },
      // Legacy aliases and legacy wider bounds
      {
        asset: 'heart',
        animation: 'pulse',
        lightingPreset: 'warm-sunset',
        environmentPreset: 'champagne-hall',
        extrusion: { depth: 3.5, bevelSegments: 0 },
        physics: { explosionImpulseLeft: { x: -60, y: 60 } },
      },
      { environmentPreset: 'none' },
      // Unknown keys (top-level and nested, including undefined values)
      { asset: 'extruded-heart', meshUrl: 'https://evil.example/mesh.glb' },
      { asset: 'extruded-heart', unknownUndef: undefined },
      { material: { metalness: 0.5, customShader: 'void main(){}' } },
      { extrusion: { depth: 1, extra: true } },
      { lighting: { ambientIntensity: 1, shadowMap: 4096 } },
      { physics: { gravity: -9.8 } },
      { physics: { explosionImpulseLeft: { x: 1, w: 2 } } },
      // Non-finite numbers, wrong types, out-of-bounds, non-integer bevelSegments
      { material: { metalness: Number.NaN } },
      { material: { roughness: Number.POSITIVE_INFINITY } },
      { material: { envMapIntensity: -0.1 } },
      { material: { metalness: 2.5 } },
      { extrusion: { bevelSegments: 2.5 } },
      { extrusion: { bevelSegments: 42 } },
      { extrusion: { bevelEnabled: 'true' } },
      { lighting: { directionalIntensity: 99 } },
      { physics: { explosionImpulseRight: { x: Number.NEGATIVE_INFINITY } } },
      { physics: { explosionImpulseLeft: 'invalid' } },
      { asset: 'unknown-asset' },
      { animation: 'unknown-animation' },
      { lightingPreset: 'unknown-lighting' },
      { backdrop: 'unknown-backdrop' },
      // Explicit undefined on valid optional fields
      { asset: undefined, material: { metalness: undefined } },
      // JSON string input
      JSON.stringify({
        schemaVersion: 1,
        asset: 'champagne-flutes',
        material: { metalness: 0.8 },
      }),
    ];

    it.each(sceneCases)('matches Scene3dConfigSchema for input %p', (input) => {
      expect(normalizeScene3dConfig(input)).toEqual(zodNormalizeScene3dConfig(input));
    });
  });

  describe('resolveScene3DConfig & validate3DTokenValue parity with z.enum', () => {
    const assetSchema = z.enum(SCENE3D_ASSET_IDS);
    const animationSchema = z.enum(SCENE3D_ANIMATION_IDS);
    const lightingSchema = z.enum(SCENE3D_LIGHTING_IDS);
    const backdropSchema = z.enum(SCENE3D_BACKDROP_IDS);

    it('matches z.enum allowlists for resolveScene3DConfig across valid, padded, and invalid values', () => {
      const tokenInputs = [
        null,
        undefined,
        {},
        {
          [SCENE_3D_TOKEN_KEYS.asset]: '  monogram-medallion  ',
          [SCENE_3D_TOKEN_KEYS.animation]: 'heartbeat-pulse',
          [SCENE_3D_TOKEN_KEYS.lighting]: 'minimal-gallery',
          [SCENE_3D_TOKEN_KEYS.backdrop]: 'blush-velvet',
        },
        {
          [SCENE_3D_TOKEN_KEYS.asset]: 'invalid-asset',
          [SCENE_3D_TOKEN_KEYS.animation]: 123,
          [SCENE_3D_TOKEN_KEYS.lighting]: '',
          [SCENE_3D_TOKEN_KEYS.backdrop]: 'invalid-backdrop',
        },
      ];

      const parseWithSchema = <T extends string>(
        schema: z.ZodType<T>,
        raw: unknown,
        fallback: T,
      ): T => {
        if (typeof raw !== 'string') return fallback;
        const parsed = schema.safeParse(raw.trim());
        return parsed.success ? parsed.data : fallback;
      };

      for (const tokens of tokenInputs) {
        const expected = {
          asset: parseWithSchema(assetSchema, tokens?.[SCENE_3D_TOKEN_KEYS.asset], DEFAULT_SCENE_3D.asset),
          animation: parseWithSchema(animationSchema, tokens?.[SCENE_3D_TOKEN_KEYS.animation], DEFAULT_SCENE_3D.animation),
          lighting: parseWithSchema(lightingSchema, tokens?.[SCENE_3D_TOKEN_KEYS.lighting], DEFAULT_SCENE_3D.lighting),
          backdrop: parseWithSchema(backdropSchema, tokens?.[SCENE_3D_TOKEN_KEYS.backdrop], DEFAULT_SCENE_3D.backdrop),
        };

        expect(resolveScene3DConfig(tokens)).toEqual(expected);
      }
    });

    it('matches z.enum allowlists for validate3DTokenValue', () => {
      const checks: Array<[string, z.ZodType<string>, string[]]> = [
        [SCENE_3D_TOKEN_KEYS.asset, assetSchema, [...SCENE3D_ASSET_IDS, '  floral-crest ', 'heart', '']],
        [SCENE_3D_TOKEN_KEYS.animation, animationSchema, [...SCENE3D_ANIMATION_IDS, 'spin', '']],
        [SCENE_3D_TOKEN_KEYS.lighting, lightingSchema, [...SCENE3D_LIGHTING_IDS, 'studio', '']],
        [SCENE_3D_TOKEN_KEYS.backdrop, backdropSchema, [...SCENE3D_BACKDROP_IDS, 'none', '']],
      ];

      for (const [key, schema, values] of checks) {
        for (const value of values) {
          const expectedValid = schema.safeParse(value.trim()).success;
          const result = validate3DTokenValue(key, value);
          expect(result === null).toBe(expectedValid);
        }
      }
    });
  });

  describe('parseRecoveryIdentifier email validation parity with z.email()', () => {
    const emailCandidates = [
      'guest@example.com',
      '  GUEST.Name+tag@sub.example.co.uk  ',
      "o'reilly_1@example-domain.org",
      'a@b.co',
      'invalid-at@',
      '@example.com',
      'double..dot@example.com',
      '.leading@example.com',
      'trailing.@example.com',
      'spaces in@example.com',
      'missing-tld@localhost',
      'single-char-tld@example.c',
      'user@-bad-host.com',
      'user@bad_host.com',
      `${'a'.repeat(245)}@example.com`, // > 254 chars
      `${'a'.repeat(240)}@example.com`, // <= 254 chars
    ];

    it.each(emailCandidates)('matches z.email() for %p', (rawEmail) => {
      const normalized = rawEmail.trim().toLowerCase();
      const expectedOk = normalized.length <= 254 && z.email().safeParse(normalized).success;
      const result = parseRecoveryIdentifier({ email: rawEmail, mode: 'email' });
      expect(result.ok).toBe(expectedOk);
      if (result.ok) {
        expect(result.data).toEqual({ kind: 'email', email: normalized });
      }
    });
  });

  describe('validateOptionalContactEmail parity with optionalNullableEmailField', () => {
    const contactEmailCandidates = [
      '',
      '   ',
      '\t\n',
      'guest@example.com',
      '  GUEST.Name+tag@sub.example.co.uk  ',
      "o'reilly_1@example-domain.org",
      'a@b.co',
      'üser@example.com',
      'user@münchen.de',
      'invalid-at@',
      '@example.com',
      'double..dot@example.com',
      '.leading@example.com',
      'trailing.@example.com',
      'spaces in@example.com',
      'missing-tld@localhost',
      'single-char-tld@example.c',
      'user@-bad-host.com',
      'user@bad_host.com',
      `${'a'.repeat(245)}@example.com`, // > 254 chars (z.email() has no length cap)
      `${'a'.repeat(240)}@example.com`,
    ];

    it.each(contactEmailCandidates)('matches optionalNullableEmailField for %p', (rawEmail) => {
      const trimmed = rawEmail.trim();
      let expected: string | null = null;
      if (trimmed) {
        const parsed = optionalNullableEmailField.safeParse(trimmed);
        expected = parsed.success
          ? null
          : parsed.error.issues[0]?.message || 'Invalid email address.';
      }

      expect(validateOptionalContactEmail(rawEmail)).toBe(expected);
    });
  });

  describe('validateOptionalContactPhone parity with optionalMemberPhoneField', () => {
    const contactPhoneCandidates = [
      '',
      '   ',
      '\t\n',
      '555-123-4567',
      '  +1 (555) 123-4567  ',
      '555.123.4567',
      '555/123-4567',
      '+44 20 7946 0958',
      '1234567',
      '123456789012345', // 15 digits
      '1234567890123456', // 16 digits (too many)
      '123456', // 6 digits (too few)
      '123----', // 7 chars but only 3 digits
      'abc-def-ghij',
      '+1 (555) 123-4567 ext. 89',
      '1'.repeat(31), // > 30 chars
      `+${'1'.repeat(30)}`, // 31 chars total (> 30)
      'a'.repeat(35), // > 30 chars with invalid chars (max length error takes precedence)
      '   ' + '1'.repeat(30) + '   ', // 30 chars after trim (16+ digits -> format error)
    ];

    it.each(contactPhoneCandidates)('matches optionalMemberPhoneField for %p', (rawPhone) => {
      const trimmed = rawPhone.trim();
      let expected: string | null = null;
      if (trimmed) {
        const parsed = optionalMemberPhoneField.safeParse(trimmed);
        expected = parsed.success
          ? null
          : parsed.error.issues[0]?.message || 'Invalid phone number format.';
      }

      expect(validateOptionalContactPhone(rawPhone)).toBe(expected);
    });
  });

  describe('validateContributionInput parity with ContributionSchema', () => {
    const baseValid = {
      itemId: 'item-123',
      name: 'Alex Rivera',
      amount: 75,
    };

    const contributionCases: Array<[string, unknown]> = [
      ['minimal valid payload', baseValid],
      [
        'full valid payload with trimming, coercion, and optional fields',
        {
          itemId: 'item-456',
          name: '  Jordan Taylor  ',
          purchaserName: '  Backup Name  ',
          email: '  jordan.taylor+gift@example.com  ',
          amount: ' 125.50 ',
          unitCount: '3',
          code: '  INVITE26  ',
          message: '  Wishing you both a lifetime of joy!  ',
          coverFee: true,
          transferConfirmed: true,
          paymentIntentId: '  pi_12345  ',
          clientSecret: '  pi_12345_secret_abc  ',
          retailerOrderNumber: '  ORD-98765  ',
          carrier: '  UPS  ',
          trackingNumber: '  1Z999AA10123456784  ',
          addressLine1: '  123 Main St  ',
          addressLine2: '  Apt 4B  ',
          city: '  Portland  ',
          state: '  OR  ',
          zipCode: '  97201  ',
          country: '  USA  ',
        },
      ],
      [
        'valid payload using purchaserName when name is omitted',
        {
          itemId: 'item-1',
          purchaserName: '  Morgan Lee  ',
          amount: 50,
        },
      ],
      [
        'valid payload using purchaserName when name is whitespace',
        {
          itemId: 'item-1',
          name: '   ',
          purchaserName: 'Morgan Lee',
          amount: 50,
        },
      ],
      [
        'valid payload with nullable fields set to null or empty string',
        {
          ...baseValid,
          email: null,
          unitCount: null,
          message: null,
          retailerOrderNumber: null,
          carrier: '',
          trackingNumber: '   ',
          addressLine1: null,
          addressLine2: '',
          city: null,
          state: '',
          zipCode: null,
          country: '',
        },
      ],
      [
        'valid payload with empty email string',
        {
          ...baseValid,
          email: '',
        },
      ],
      [
        'valid boundary lengths for name, message, tracking, and address fields',
        {
          itemId: 'x',
          name: '  ' + 'a'.repeat(100) + '  ',
          amount: 0.01,
          unitCount: 1,
          message: 'm'.repeat(1000),
          retailerOrderNumber: '  ' + 'r'.repeat(120) + '  ',
          carrier: '  ' + 'c'.repeat(100) + '  ',
          trackingNumber: '  ' + 't'.repeat(120) + '  ',
          addressLine1: '  ' + 'a'.repeat(150) + '  ',
          addressLine2: '  ' + 'b'.repeat(150) + '  ',
          city: '  ' + 'c'.repeat(100) + '  ',
          state: '  ' + 's'.repeat(100) + '  ',
          zipCode: '  ' + 'z'.repeat(20) + '  ',
          country: '  ' + 'u'.repeat(100) + '  ',
        },
      ],
      ['null body', null],
      ['undefined body', undefined],
      ['primitive body', 'not-an-object'],
      ['array body', []],
      ['missing itemId', { name: 'Alex', amount: 50 }],
      ['empty itemId', { itemId: '', name: 'Alex', amount: 50 }],
      ['numeric itemId', { itemId: 123, name: 'Alex', amount: 50 }],
      ['missing both name and purchaserName', { itemId: 'item-1', amount: 50 }],
      ['whitespace-only name', { itemId: 'item-1', name: '   ', amount: 50 }],
      ['name exceeding 100 chars', { itemId: 'item-1', name: 'a'.repeat(101), amount: 50 }],
      ['purchaserName exceeding 100 chars', { itemId: 'item-1', purchaserName: 'a'.repeat(101), amount: 50 }],
      ['non-string name', { itemId: 'item-1', name: 42, amount: 50 }],
      ['whitespace-only email', { ...baseValid, email: '   ' }],
      ['invalid email', { ...baseValid, email: 'not-an-email' }],
      ['non-string email', { ...baseValid, email: 12345 }],
      ['zero amount', { ...baseValid, amount: 0 }],
      ['negative amount', { ...baseValid, amount: -25 }],
      ['empty string amount', { ...baseValid, amount: '' }],
      ['non-numeric string amount', { ...baseValid, amount: 'abc' }],
      ['NaN amount', { ...baseValid, amount: Number.NaN }],
      ['Infinity amount', { ...baseValid, amount: Number.POSITIVE_INFINITY }],
      ['missing amount', { itemId: 'item-1', name: 'Alex' }],
      ['zero unitCount', { ...baseValid, unitCount: 0 }],
      ['negative unitCount', { ...baseValid, unitCount: -1 }],
      ['fractional unitCount', { ...baseValid, unitCount: 1.5 }],
      ['non-numeric string unitCount', { ...baseValid, unitCount: 'two' }],
      ['empty string unitCount', { ...baseValid, unitCount: '' }],
      ['message exceeding 1000 chars', { ...baseValid, message: 'm'.repeat(1001) }],
      ['message with trailing spaces exceeding 1000 chars (untrimmed)', { ...baseValid, message: 'm'.repeat(999) + '  ' }],
      ['non-boolean coverFee', { ...baseValid, coverFee: 'true' }],
      ['non-boolean transferConfirmed', { ...baseValid, transferConfirmed: 1 }],
      ['retailerOrderNumber exceeding 120 chars', { ...baseValid, retailerOrderNumber: 'r'.repeat(121) }],
      ['carrier exceeding 100 chars', { ...baseValid, carrier: 'c'.repeat(101) }],
      ['trackingNumber exceeding 120 chars', { ...baseValid, trackingNumber: 't'.repeat(121) }],
      ['addressLine1 exceeding 150 chars', { ...baseValid, addressLine1: 'a'.repeat(151) }],
      ['addressLine2 exceeding 150 chars', { ...baseValid, addressLine2: 'b'.repeat(151) }],
      ['city exceeding 100 chars', { ...baseValid, city: 'c'.repeat(101) }],
      ['state exceeding 100 chars', { ...baseValid, state: 's'.repeat(101) }],
      ['zipCode exceeding 20 chars', { ...baseValid, zipCode: 'z'.repeat(21) }],
      ['country exceeding 100 chars', { ...baseValid, country: 'u'.repeat(101) }],
      [
        'multiple simultaneous errors including superRefine name check',
        {
          itemId: '',
          name: '   ',
          email: 'bad-email',
          amount: 0,
          unitCount: 1.5,
          message: 'm'.repeat(1001),
          zipCode: 'z'.repeat(21),
        },
      ],
    ];

    it.each(contributionCases)('matches ContributionSchema.safeParse for %s', (_label, payload) => {
      const expected = ContributionSchema.safeParse(payload);
      const actual = validateContributionInput(payload);

      expect(actual.success).toBe(expected.success);

      if (expected.success) {
        expect(actual.success).toBe(true);
        if (actual.success) {
          expect(actual.data).toEqual(expected.data);
        }
      } else {
        expect(actual.success).toBe(false);
        if (!actual.success) {
          const expectedFieldMap = new Map<string, string>();
          for (const issue of expected.error.issues) {
            const key = issue.path.join('.');
            if (!expectedFieldMap.has(key)) {
              expectedFieldMap.set(key, issue.message);
            }
          }
          const actualFieldMap = new Map<string, string>();
          for (const issue of actual.error.issues) {
            const key = issue.path.join('.');
            if (!actualFieldMap.has(key)) {
              actualFieldMap.set(key, issue.message);
            }
          }

          expect(Array.from(actualFieldMap.keys())).toEqual(Array.from(expectedFieldMap.keys()));

          for (const [field, expectedMsg] of expectedFieldMap.entries()) {
            // For custom messages defined in ContributionSchema, verify exact message parity.
            if (
              expectedMsg.startsWith('Missing or invalid') ||
              expectedMsg.startsWith('Contribution amount') ||
              expectedMsg.startsWith('Unit count') ||
              expectedMsg.startsWith('Personal note') ||
              expectedMsg.startsWith('Name is required') ||
              expectedMsg.startsWith('Invalid email') ||
              expectedMsg.startsWith('Invalid request body') ||
              expectedMsg.includes('must be under')
            ) {
              expect(actualFieldMap.get(field)).toBe(expectedMsg);
            }
          }
        }
      }
    });
  });
});
