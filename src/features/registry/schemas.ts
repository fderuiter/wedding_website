import { z } from 'zod';
import { INVITATION_MAX_CATALOG_LIMIT } from '@/utils/invitationPagination';
// eslint-disable-next-line no-restricted-imports
import { createMediaAssociationSchema } from '@/features/media/schemas';
import {
  createLaxUrlSchema,
  deriveAdminInputSchema,
  optionalMemberPhoneField,
  optionalNullableEmailField,
  trimmedEmailPipe,
} from '@/utils/validationPrimitives';
import { parseOptionalDate } from '@/lib/backupPersistence';
import {
  INVITATION_CODE_MAX_LENGTH,
  GUEST_NAME_MAX_LENGTH,
  ADDRESS_LINE_MAX_LENGTH,
  CITY_MAX_LENGTH,
  STATE_MAX_LENGTH,
  ZIP_CODE_MAX_LENGTH,
  COUNTRY_MAX_LENGTH,
  PLUS_ONE_NAME_MAX_LENGTH,
  HOUSEHOLD_NAME_MAX_LENGTH,
  PARTY_GROUP_MAX_LENGTH,
  INVITATION_COLLISION_STRATEGIES,
  HOUSEHOLD_MEMBER_ROLES,
  normalizePartyTags,
  type BatchInvitationCodeRecord,
  type HouseholdMemberRole,
} from '@/utils/invitationValidation';
import {
  REGISTRY_DEFAULT_PAGE_LIMIT,
  REGISTRY_MAX_CATALOG_LIMIT,
} from '@/utils/registryPagination';
import {
  OPEN_PLUS_ONE_PLACEHOLDER,
  isPlaceholderPlusOneName,
  PlusOneNamesSubmissionSchema,
} from '@/utils/rsvpPrompts';
import {
  EXTERNAL_REGISTRY_PROVIDERS,
  isValidExternalRegistryUrl,
  sanitizeExternalRegistryHref,
} from '@/utils/externalRegistryPresets';

const trimmedMaxString = (max: number, label: string) =>
  z.string().trim().max(max, `${label} must be under ${max} characters.`);
const optionalNullableTrimmedField = (max: number, label: string) =>
  trimmedMaxString(max, label).optional().or(z.literal('')).nullable();
const nullableOptionalTrimmedField = (max: number, label: string) =>
  trimmedMaxString(max, label).nullable().optional().or(z.literal(''));
const requiredGuestNameField = z
  .string({ message: 'Guest name is required.' })
  .trim()
  .min(
    1,
    `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
  )
  .max(
    GUEST_NAME_MAX_LENGTH,
    `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
  );
const optionalAddressFields = {
  addressLine1: optionalNullableTrimmedField(
    ADDRESS_LINE_MAX_LENGTH,
    'Address Line 1',
  ),
  addressLine2: optionalNullableTrimmedField(
    ADDRESS_LINE_MAX_LENGTH,
    'Address Line 2',
  ),
  city: optionalNullableTrimmedField(CITY_MAX_LENGTH, 'City'),
  state: optionalNullableTrimmedField(STATE_MAX_LENGTH, 'State'),
  zipCode: optionalNullableTrimmedField(ZIP_CODE_MAX_LENGTH, 'Zip Code'),
  country: optionalNullableTrimmedField(COUNTRY_MAX_LENGTH, 'Country'),
};

const optionalQueryBooleanSchema = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((val) => val === true || val === 'true' || val === '1')
  .optional();

export const RegistryQuerySchema = z.object({
  page: z.coerce
    .number()
    .int({ message: 'Page must be an integer.' })
    .min(1, 'Page must be at least 1.')
    .default(1),
  limit: z.coerce
    .number()
    .int({ message: 'Limit must be an integer.' })
    .min(1, 'Limit must be at least 1.')
    .max(
      REGISTRY_MAX_CATALOG_LIMIT,
      `Limit cannot exceed ${REGISTRY_MAX_CATALOG_LIMIT}.`,
    )
    .default(REGISTRY_DEFAULT_PAGE_LIMIT),
  category: z.string().optional(),
  categories: z.union([z.string(), z.array(z.string())]).optional(),
  minPrice: z.coerce
    .number({ message: 'minPrice must be a number.' })
    .min(0, 'minPrice must be non-negative.')
    .optional(),
  maxPrice: z.coerce
    .number({ message: 'maxPrice must be a number.' })
    .min(0, 'maxPrice must be non-negative.')
    .optional(),
  giftType: z.enum(['ALL', 'PHYSICAL', 'FUND']).optional(),
  groupGiftsOnly: optionalQueryBooleanSchema,
  availableOnly: optionalQueryBooleanSchema,
  search: z.string().trim().max(200, 'Search query must be under 200 characters.').optional(),
  includeFacets: optionalQueryBooleanSchema,
  sortBy: z.string().optional(),
  sort: z.string().optional(),
  mode: z.enum(['full', 'lookup']).optional(),
});

export type RegistryQueryParams = z.infer<typeof RegistryQuerySchema>;

export const ContributorStatusEnum = z.enum(['RESERVED', 'CONFIRMED', 'CANCELLED', 'REFUNDED']);
export type ContributorStatus = z.infer<typeof ContributorStatusEnum>;

export const ContributorSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  email: z.string().nullable().optional(),
  addressLine1: z.string().nullable().optional(),
  addressLine2: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  state: z.string().nullable().optional(),
  zipCode: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  isPlusOne: z.boolean().optional().default(false),
  amount: z.coerce
    .number({ message: 'Contribution amount must be a positive number.' })
    .positive('Contribution amount must be a positive number.'),
  unitCount: z.coerce
    .number({ message: 'Unit count must be a positive integer.' })
    .int('Unit count must be a positive integer.')
    .positive('Unit count must be a positive integer.')
    .nullable()
    .optional(),
  refundedAmount: z.coerce
    .number()
    .min(0, 'Refunded amount cannot be negative.')
    .optional()
    .default(0),
  status: ContributorStatusEnum.optional().default('CONFIRMED'),
  coverFee: z.boolean().optional().default(false),
  feeAmount: z.coerce.number().optional().default(0),
  message: z.string().nullable().optional(),
  date: z
    .union([z.string(), z.date()])
    .transform((d) => new Date(d).toISOString()),
  thankYouStatus: z.string().optional().default('Unsent'),
  thankYouSentAt: z
    .union([z.string(), z.date()])
    .nullable()
    .optional()
    .transform((d) => (d ? new Date(d).toISOString() : null)),
  thankYouEmailSentAt: z
    .union([z.string(), z.date()])
    .transform((d) => new Date(d).toISOString())
    .nullable()
    .optional(),
  thankYouNote: z.string().nullable().optional(),
  stripePaymentIntentId: z.string().nullable().optional(),
  stripeChargeId: z.string().nullable().optional(),
  retailerOrderNumber: z.string().nullable().optional(),
  carrier: z.string().nullable().optional(),
  trackingNumber: z.string().nullable().optional(),
  transactionTimestamp: z
    .union([z.string(), z.date()])
    .nullable()
    .optional()
    .transform((d) => (d ? new Date(d).toISOString() : null)),
  confirmationEmailSentAt: z
    .union([z.string(), z.date()])
    .transform((d) => new Date(d).toISOString())
    .nullable()
    .optional(),
  alertEmailSentAt: z
    .union([z.string(), z.date()])
    .transform((d) => new Date(d).toISOString())
    .nullable()
    .optional(),
  reminderEmailSentAt: z
    .union([z.string(), z.date()])
    .transform((d) => new Date(d).toISOString())
    .nullable()
    .optional(),
  registryItemId: z.string().nullable().optional(),
  registryItem: z
    .object({
      id: z.string(),
      name: z.string(),
      category: z.string().optional(),
    })
    .nullable()
    .optional(),
  invitationCodeId: z.string().nullable().optional(),
  invitationCode: z
    .object({
      id: z.string().optional(),
      code: z.string().optional(),
      guestName: z.string().optional(),
      email: z.string().nullable().optional(),
      householdName: z.string().nullable().optional(),
      addressLine1: z.string().nullable().optional(),
      addressLine2: z.string().nullable().optional(),
      city: z.string().nullable().optional(),
      state: z.string().nullable().optional(),
      zipCode: z.string().nullable().optional(),
      country: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});

export const GuestClaimQuerySchema = z.object({
  hub: z.enum(['1', 'true'], {
    message: 'GET /api/registry/claim only supports cookie-authenticated hub reads (?hub=1).',
  }),
});

export const GuestClaimPreviewSchema = z
  .object({
    action: z.literal('preview'),
    hub: z.boolean().optional(),
    token: z.string().trim().optional(),
    tokens: z.union([z.array(z.string().trim()), z.string().trim()]).optional(),
  })
  .superRefine((data, ctx) => {
    const hasToken = Boolean(data.token && data.token.length > 0);
    if (!data.hub && !hasToken) {
      ctx.addIssue({
        code: 'custom',
        path: ['token'],
        message: 'Missing or invalid claim token.',
      });
    }
  });

export const GuestClaimActionSchema = z.object({
  token: z.string({ message: 'Missing or invalid claim token.' }).trim().min(1, 'Missing or invalid claim token.'),
  confirmedUnitCount: z.coerce
    .number({ message: 'Confirmed unit count must be a positive integer.' })
    .int('Confirmed unit count must be a positive integer.')
    .positive('Confirmed unit count must be a positive integer.')
    .optional(),
  retailerOrderNumber: optionalNullableTrimmedField(
    120,
    'Retailer order number',
  ),
  carrier: optionalNullableTrimmedField(100, 'Carrier'),
  trackingNumber: optionalNullableTrimmedField(120, 'Tracking number'),
});

export const AdminContributorActionSchema = z.object({
  action: z.enum(['confirm', 'remind', 'void']),
});

export const AdminUnclaimRegistryItemSchema = z.object({
  confirmVerifiedPayment: z.boolean().optional().default(false),
});

export const AdminUpdateContributorSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Contributor name must be between 1 and 100 characters.')
      .max(100, 'Contributor name must be between 1 and 100 characters.')
      .optional(),
    email: optionalNullableEmailField,
    amount: z.coerce
      .number({ message: 'Contribution amount must be a positive number.' })
      .positive('Contribution amount must be a positive number.')
      .optional(),
    status: ContributorStatusEnum.optional(),
    message: z.string().max(1000, 'Personal note must be under 1000 characters.').nullable().optional(),
    confirmVerifiedPayment: z.boolean().optional().default(false),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.email !== undefined ||
      data.amount !== undefined ||
      data.status !== undefined ||
      data.message !== undefined,
    { message: 'At least one editable contributor field is required.' }
  )
  .meta({
    description:
      'Partial contributor update requiring at least one editable field (name, email, amount, status, or message).',
    anyOf: [
      { type: 'object', required: ['name'] },
      { type: 'object', required: ['email'] },
      { type: 'object', required: ['amount'] },
      { type: 'object', required: ['status'] },
      { type: 'object', required: ['message'] },
    ],
  });

export type AdminUpdateContributorInput = z.infer<typeof AdminUpdateContributorSchema>;

export const AdminDeleteContributorSchema = z.object({
  confirmVerifiedPayment: z.boolean().optional().default(false),
});

export const CreateOfflineThankYouNoteSchema = z.object({
  name: z
    .string({ message: 'Contributor name is required.' })
    .trim()
    .min(1, 'Contributor name is required and must be under 100 characters.')
    .max(100, 'Contributor name is required and must be under 100 characters.'),
  email: optionalNullableEmailField,
  amount: z.coerce
    .number({ message: 'Contribution amount must be a positive number.' })
    .positive('Contribution amount must be a positive number.'),
  date: z.union([z.string(), z.date()]).optional(),
  message: z.string().max(1000, 'Personal note must be under 1000 characters.').nullable().optional(),
  registryItemId: z
    .string()
    .trim()
    .transform((val) => (val === '' ? null : val))
    .nullable()
    .optional(),
  invitationCodeId: z
    .string()
    .trim()
    .transform((val) => (val === '' ? null : val))
    .nullable()
    .optional(),
  thankYouStatus: z.enum(['Unsent', 'Sent', 'Not Needed']).optional().default('Unsent'),
  thankYouNote: z.string().max(2000, 'Thank-you note must be under 2000 characters.').nullable().optional(),
  ...optionalAddressFields,
});

export const UpdateThankYouNoteSchema = z.object({
  thankYouStatus: z.enum(['Unsent', 'Sent', 'Not Needed']).optional(),
  thankYouSentAt: z.union([z.string(), z.date()]).nullable().optional(),
  thankYouNote: z
    .string()
    .max(2000, 'Thank-you note must be under 2000 characters.')
    .nullable()
    .optional(),
  invitationCodeId: z
    .string()
    .trim()
    .max(255)
    .transform((val) => (val === '' ? null : val))
    .nullable()
    .optional(),
  addressLine1: nullableOptionalTrimmedField(ADDRESS_LINE_MAX_LENGTH, 'Address Line 1'),
  addressLine2: nullableOptionalTrimmedField(ADDRESS_LINE_MAX_LENGTH, 'Address Line 2'),
  city: nullableOptionalTrimmedField(CITY_MAX_LENGTH, 'City'),
  state: nullableOptionalTrimmedField(STATE_MAX_LENGTH, 'State'),
  zipCode: nullableOptionalTrimmedField(ZIP_CODE_MAX_LENGTH, 'Zip Code'),
  country: nullableOptionalTrimmedField(COUNTRY_MAX_LENGTH, 'Country'),
  syncAddressToGuest: z.boolean().optional(),
});

export type UpdateThankYouNoteDTO = z.infer<typeof UpdateThankYouNoteSchema>;

export const SendThankYouEmailSchema = z.object({
  mode: z.enum(['preview', 'test', 'send']),
  subject: z.string().trim().max(200, 'Subject must be under 200 characters.').optional().or(z.literal('')),
  body: z.string().trim().min(1, 'Message body is required.').max(5000, 'Message body must be under 5000 characters.'),
  recipientEmail: optionalNullableEmailField,
});

export type SendThankYouEmailDTO = z.infer<typeof SendThankYouEmailSchema>;

export const BatchUpdateThankYouNotesSchema = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1, 'At least one contributor record is required.'),
  status: z.enum(['Unsent', 'Sent', 'Not Needed']),
  thankYouSentAt: z.union([z.string(), z.date()]).nullable().optional(),
  thankYouNote: z
    .string()
    .max(2000, 'Thank-you note must be under 2000 characters.')
    .nullable()
    .optional(),
});

export const ContributionSchema = z
  .object(
    {
      itemId: z
        .string({ message: 'Missing or invalid itemId.' })
        .min(1, 'Missing or invalid itemId.'),
      name: z.string().trim().optional(),
      purchaserName: z.string().trim().optional(),
      email: optionalNullableEmailField,
      amount: z.coerce
        .number({ message: 'Contribution amount must be a positive number.' })
        .positive('Contribution amount must be a positive number.'),
      unitCount: z.coerce
        .number({ message: 'Unit count must be a positive integer.' })
        .int('Unit count must be a positive integer.')
        .positive('Unit count must be a positive integer.')
        .nullable()
        .optional(),
      code: z.string().trim().optional(),
      message: z
        .string()
        .max(1000, 'Personal note must be under 1000 characters.')
        .optional()
        .nullable(),
      coverFee: z.boolean().optional().default(false),
      transferConfirmed: z.boolean().optional().default(false),
      paymentIntentId: z.string().trim().optional(),
      clientSecret: z.string().trim().optional(),
      retailerOrderNumber: optionalNullableTrimmedField(
        120,
        'Retailer order number',
      ),
      carrier: optionalNullableTrimmedField(100, 'Carrier'),
      trackingNumber: optionalNullableTrimmedField(120, 'Tracking number'),
      ...optionalAddressFields,
    },
    { message: 'Invalid request body.' },
  )
  .superRefine((data, ctx) => {
    const resolvedName = data.name || data.purchaserName;
    if (
      !resolvedName ||
      resolvedName.trim().length === 0 ||
      resolvedName.trim().length > 100
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Name is required and must be under 100 characters.',
        path: ['name'],
      });
    }
  })
  .meta({
    description:
      'Gift contribution payload requiring itemId, a positive amount, and a contributor name (name or purchaserName, 1-100 characters).',
    anyOf: [
      {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100 },
        },
      },
      {
        type: 'object',
        required: ['purchaserName'],
        properties: {
          purchaserName: { type: 'string', minLength: 1, maxLength: 100 },
        },
      },
    ],
  })
  .transform((data) => {
    const resolvedName = (data.name || data.purchaserName || '').trim();
    const normalizeOptional = (value?: string | null) =>
      value && value.trim().length > 0 ? value.trim() : undefined;
    return {
      ...data,
      name: resolvedName,
      ...(data.clientSecret !== undefined
        ? { clientSecret: normalizeOptional(data.clientSecret) }
        : {}),
      ...(data.retailerOrderNumber !== undefined
        ? { retailerOrderNumber: normalizeOptional(data.retailerOrderNumber) }
        : {}),
      ...(data.carrier !== undefined
        ? { carrier: normalizeOptional(data.carrier) }
        : {}),
      ...(data.trackingNumber !== undefined
        ? { trackingNumber: normalizeOptional(data.trackingNumber) }
        : {}),
      ...(data.addressLine1 !== undefined
        ? { addressLine1: normalizeOptional(data.addressLine1) }
        : {}),
      ...(data.addressLine2 !== undefined
        ? { addressLine2: normalizeOptional(data.addressLine2) }
        : {}),
      ...(data.city !== undefined
        ? { city: normalizeOptional(data.city) }
        : {}),
      ...(data.state !== undefined
        ? { state: normalizeOptional(data.state) }
        : {}),
      ...(data.zipCode !== undefined
        ? { zipCode: normalizeOptional(data.zipCode) }
        : {}),
      ...(data.country !== undefined
        ? { country: normalizeOptional(data.country) }
        : {}),
    };
  });

export const PaymentIntentRequestSchema = z.object({
  itemId: z
    .string({ message: 'Missing or invalid itemId.' })
    .min(1, 'Missing or invalid itemId.'),
  amount: z.coerce
    .number({ message: 'Contribution amount must be a positive number.' })
    .positive('Contribution amount must be a positive number.'),
  unitCount: z.coerce
    .number({ message: 'Unit count must be a positive integer.' })
    .int('Unit count must be a positive integer.')
    .positive('Unit count must be a positive integer.')
    .nullable()
    .optional(),
  coverFee: z.boolean().optional().default(false),
  paymentIntentId: z.string().trim().optional(),
  clientSecret: z.string().trim().optional(),
  name: z.string().trim().optional(),
  email: optionalNullableEmailField,
  message: z
    .string()
    .max(1000, 'Personal note must be under 1000 characters.')
    .optional()
    .nullable(),
  code: z.string().trim().optional(),
  ...optionalAddressFields,
});

export const ReconcilePaymentIntentSchema = z.object({
  paymentIntentId: z
    .string({ message: 'Missing or invalid paymentIntentId.' })
    .trim()
    .min(1, 'Missing or invalid paymentIntentId.'),
  clientSecret: z
    .string({ message: 'Missing or invalid clientSecret.' })
    .trim()
    .min(1, 'Missing or invalid clientSecret.'),
  itemId: z.string().trim().min(1).optional(),
});

export const ItemTypeEnum = z.enum([
  'PHYSICAL',
  'CASH_FUND',
  'EXPERIENCE_FUND',
]);

export const RegistryItemBaseSchema = z
  .object(
    {
      itemType: ItemTypeEnum.optional().default('PHYSICAL'),
      name: z
        .string({
          message: 'Item name is required and must be under 255 characters.',
        })
        .trim()
        .min(1, 'Item name is required and must be under 255 characters.')
        .max(255, 'Item name is required and must be under 255 characters.'),
      price: z.coerce
        .number({ message: 'Price must be a positive number.' })
        .positive('Price must be a positive number.'),
      quantity: z.coerce
        .number({ message: 'Quantity must be a positive integer.' })
        .int('Quantity must be a positive integer.')
        .positive('Quantity must be a positive integer.')
        .optional()
        .default(1),
      category: z
        .string({
          message: 'Category is required and must be under 255 characters.',
        })
        .trim()
        .min(1, 'Category is required and must be under 255 characters.')
        .max(255, 'Category is required and must be under 255 characters.'),
      description: z
        .string()
        .max(2000, 'Description must be under 2000 characters.')
        .optional()
        .or(z.literal('')),
      vendorUrl: createLaxUrlSchema('Vendor URL'),
      isGroupGift: z
        .union([z.boolean(), z.literal('on'), z.literal('off'), z.string()])
        .optional()
        .transform((v) => v === true || v === 'on' || v === 'true'),
      isMostWanted: z
        .union([z.boolean(), z.literal('on'), z.literal('off'), z.string()])
        .optional()
        .transform((v) => v === true || v === 'on' || v === 'true')
        .default(false),
      displayOrder: z.coerce
        .number({ message: 'Display order must be an integer.' })
        .int('Display order must be an integer.')
        .optional()
        .default(0),
      paymentHandleType: z
        .string()
        .max(100, 'Payment handle type must be under 100 characters.')
        .optional()
        .nullable()
        .or(z.literal('')),
      paymentHandle: z
        .string()
        .max(255, 'Payment handle must be under 255 characters.')
        .optional()
        .nullable()
        .or(z.literal('')),
    },
    { message: 'Invalid request body.' },
  )
  .extend(createMediaAssociationSchema('image').shape);

export const RegistryItemSchema = RegistryItemBaseSchema.extend({
  id: z.string(),
  itemType: ItemTypeEnum.default('PHYSICAL'),
  paymentHandleType: z.string().nullable().optional(),
  paymentHandle: z.string().nullable().optional(),
  isMostWanted: z.boolean().default(false),
  displayOrder: z.number().int().default(0),
  purchased: z.boolean().default(false),
  purchaserName: z.string().nullable().optional(),
  amountContributed: z.coerce.number().default(0),
  isSample: z.boolean().default(false),
  contributors: z.array(ContributorSchema).default([]),
});

export type RegistryItemDTO = z.infer<typeof RegistryItemSchema>;

export const RegistryItemCreateInputSchema = deriveAdminInputSchema(
  RegistryItemBaseSchema,
  false,
).omit({ image: true });
export const RegistryItemUpdateInputSchema = deriveAdminInputSchema(
  RegistryItemBaseSchema,
  true,
).omit({ image: true });

export const ExternalRegistryProviderEnum = z.enum(EXTERNAL_REGISTRY_PROVIDERS);

export const ExternalRegistryUrlSchema = z
  .string({ message: 'Registry URL is required.' })
  .trim()
  .min(1, 'Registry URL is required.')
  .max(2000, 'Registry URL must be under 2000 characters.')
  .refine((val) => isValidExternalRegistryUrl(val), {
    message: 'Registry URL must be a valid domain or start with https:// or http://.',
  })
  .transform((val) => sanitizeExternalRegistryHref(val) ?? val);

const ExternalRegistryBaseSchema = z.object(
  {
    name: z
      .string({
        message: 'Store title is required and must be under 255 characters.',
      })
      .trim()
      .min(1, 'Store title is required and must be under 255 characters.')
      .max(255, 'Store title is required and must be under 255 characters.'),
    provider: ExternalRegistryProviderEnum.optional().default('custom'),
    url: ExternalRegistryUrlSchema,
    note: z
      .string()
      .trim()
      .max(500, 'Guest note must be under 500 characters.')
      .nullable()
      .optional()
      .transform((v) => v ?? ''),
    displayOrder: z.coerce
      .number({ message: 'Display order must be an integer.' })
      .int('Display order must be an integer.')
      .min(0, 'Display order must be non-negative.')
      .optional()
      .default(0),
    isVisible: z
      .union([z.boolean(), z.literal('on'), z.literal('off'), z.string()])
      .optional()
      .transform((v) =>
        v === undefined ? true : v === true || v === 'on' || v === 'true',
      )
      .default(true),
    isSample: z.boolean().optional().default(false),
  },
  { message: 'Invalid request body.' },
);

export const ExternalRegistrySchema = ExternalRegistryBaseSchema.extend({
  id: z.string(),
  createdAt: z.union([z.date(), z.string()]).optional(),
  updatedAt: z.union([z.date(), z.string()]).optional(),
});

export type ExternalRegistryDTO = z.infer<typeof ExternalRegistrySchema>;

export const ExternalRegistryCreateInputSchema = ExternalRegistryBaseSchema.omit({
  isSample: true,
});

export const ExternalRegistryUpdateInputSchema = z.object({
  name: z
    .string({ message: 'Store title must be under 255 characters.' })
    .trim()
    .min(1, 'Store title cannot be empty.')
    .max(255, 'Store title must be under 255 characters.')
    .optional(),
  provider: ExternalRegistryProviderEnum.optional(),
  url: ExternalRegistryUrlSchema.optional(),
  note: z
    .string()
    .trim()
    .max(500, 'Guest note must be under 500 characters.')
    .nullable()
    .optional()
    .transform((v) => (v === null ? '' : v)),
  displayOrder: z.coerce
    .number({ message: 'Display order must be an integer.' })
    .int('Display order must be an integer.')
    .min(0, 'Display order must be non-negative.')
    .optional(),
  isVisible: z.boolean().optional(),
});

export type ExternalRegistryCreateInput = z.input<
  typeof ExternalRegistryCreateInputSchema
>;
export type ExternalRegistryUpdateInput = z.input<
  typeof ExternalRegistryUpdateInputSchema
>;

export function translateExternalRegistrySnapshot(
  snapshotData: Record<string, unknown> | null | undefined,
) {
  if (!snapshotData) return null;
  const rawUrl = typeof snapshotData.url === 'string' ? snapshotData.url : '';
  const safeUrl = sanitizeExternalRegistryHref(rawUrl);
  if (!safeUrl) return null;

  const rawProvider =
    typeof snapshotData.provider === 'string' ? snapshotData.provider : 'custom';
  const parsedProvider = ExternalRegistryProviderEnum.safeParse(rawProvider);

  return {
    name:
      typeof snapshotData.name === 'string' && snapshotData.name.trim()
        ? snapshotData.name.trim()
        : 'Store Registry',
    provider: parsedProvider.success ? parsedProvider.data : 'custom',
    url: safeUrl,
    note: typeof snapshotData.note === 'string' ? snapshotData.note.trim() : '',
    displayOrder:
      typeof snapshotData.displayOrder === 'number' &&
      Number.isInteger(snapshotData.displayOrder)
        ? Math.max(0, snapshotData.displayOrder)
        : 0,
    isVisible:
      typeof snapshotData.isVisible === 'boolean' ? snapshotData.isVisible : true,
    isSample:
      typeof snapshotData.isSample === 'boolean' ? snapshotData.isSample : false,
  };
}

export function translateSnapshotToActive(snapshotData: any) {
  if (!snapshotData) return null;
  return {
    itemType: snapshotData.itemType ?? 'PHYSICAL',
    paymentHandleType: snapshotData.paymentHandleType ?? null,
    paymentHandle: snapshotData.paymentHandle ?? null,
    name:
      snapshotData.name ??
      snapshotData.legacy_name ??
      snapshotData.title ??
      snapshotData.itemName ??
      '',
    description:
      snapshotData.description ??
      snapshotData.legacy_description ??
      snapshotData.details ??
      '',
    category:
      snapshotData.category ??
      snapshotData.legacy_category ??
      snapshotData.group ??
      'Uncategorized',
    price:
      snapshotData.price ??
      snapshotData.legacy_price ??
      snapshotData.cost ??
      snapshotData.priceAmount ??
      0,
    imageId:
      snapshotData.imageId ??
      snapshotData.legacy_imageId ??
      snapshotData.mediaId ??
      '',
    vendorUrl: snapshotData.vendorUrl ?? snapshotData.legacy_vendorUrl ?? null,
    quantity:
      snapshotData.quantity ??
      snapshotData.legacy_quantity ??
      snapshotData.qty ??
      snapshotData.itemCount ??
      1,
    isGroupGift:
      snapshotData.isGroupGift ?? snapshotData.legacy_isGroupGift ?? false,
    isMostWanted:
      snapshotData.isMostWanted ?? snapshotData.legacy_isMostWanted ?? false,
    displayOrder:
      snapshotData.displayOrder ?? snapshotData.legacy_displayOrder ?? 0,
    purchased: snapshotData.purchased || false,
    purchaserName: snapshotData.purchaserName,
    amountContributed: snapshotData.amountContributed || 0,
  };
}

const CONTRIBUTOR_NULLABLE_STRING_COLUMNS = [
  'email',
  'addressLine1',
  'addressLine2',
  'city',
  'state',
  'zipCode',
  'country',
  'message',
  'thankYouNote',
  'stripePaymentIntentId',
  'stripeChargeId',
  'retailerOrderNumber',
  'carrier',
  'trackingNumber',
] as const;

const CONTRIBUTOR_NULLABLE_DATE_COLUMNS = [
  'thankYouSentAt',
  'thankYouEmailSentAt',
  'transactionTimestamp',
  'confirmationEmailSentAt',
  'alertEmailSentAt',
  'reminderEmailSentAt',
] as const;

/**
 * Translate a persisted `Contributor` snapshot into separate Prisma `update`
 * and `create` payloads across all 31 mutable columns while keeping omitted
 * (`undefined`) fields `undefined` on `update` to preserve live DB values.
 */
export function translateContributorSnapshot(
  snapshotData: Record<string, unknown> | null | undefined,
  options?: {
    entityId?: string;
    registryItemId?: string | null;
    invitationCodeId?: string | null;
  },
): { update: Record<string, unknown>; create: Record<string, unknown> } | null {
  if (
    !snapshotData ||
    typeof snapshotData !== 'object' ||
    Array.isArray(snapshotData)
  ) {
    return null;
  }

  const update: Record<string, unknown> = {};
  const create: Record<string, unknown> = {
    ...(options?.entityId !== undefined ? { id: options.entityId } : {}),
  };

  if (snapshotData.name !== undefined) {
    const resolvedName =
      snapshotData.name === null ? '' : String(snapshotData.name);
    update.name = resolvedName;
    create.name = resolvedName;
  } else {
    create.name = '';
  }

  if (snapshotData.isPlusOne !== undefined && snapshotData.isPlusOne !== null) {
    const resolvedPlusOne = Boolean(snapshotData.isPlusOne);
    update.isPlusOne = resolvedPlusOne;
    create.isPlusOne = resolvedPlusOne;
  } else {
    create.isPlusOne = false;
  }

  if (snapshotData.amount !== undefined && snapshotData.amount !== null) {
    const resolvedAmount = Number(snapshotData.amount);
    update.amount = resolvedAmount;
    create.amount = resolvedAmount;
  } else {
    create.amount = 0;
  }

  if (snapshotData.unitCount !== undefined) {
    if (snapshotData.unitCount === null) {
      update.unitCount = null;
      create.unitCount = null;
    } else {
      const parsedUnits = Number(snapshotData.unitCount);
      const resolvedUnitCount =
        Number.isInteger(parsedUnits) && parsedUnits > 0 ? parsedUnits : null;
      update.unitCount = resolvedUnitCount;
      create.unitCount = resolvedUnitCount;
    }
  } else {
    create.unitCount = null;
  }

  if (
    snapshotData.refundedAmount !== undefined &&
    snapshotData.refundedAmount !== null
  ) {
    const parsedRefund = Number(snapshotData.refundedAmount);
    const resolvedRefundedAmount =
      Number.isFinite(parsedRefund) && parsedRefund >= 0 ? parsedRefund : 0;
    update.refundedAmount = resolvedRefundedAmount;
    create.refundedAmount = resolvedRefundedAmount;
  } else {
    create.refundedAmount = 0;
  }

  if (snapshotData.status !== undefined && snapshotData.status !== null) {
    const parsedStatus = ContributorStatusEnum.safeParse(
      String(snapshotData.status),
    );
    const resolvedContributorStatus = parsedStatus.success
      ? parsedStatus.data
      : 'CONFIRMED';
    update.status = resolvedContributorStatus;
    create.status = resolvedContributorStatus;
  } else {
    create.status = 'CONFIRMED';
  }

  if (snapshotData.coverFee !== undefined && snapshotData.coverFee !== null) {
    const resolvedCoverFee = Boolean(snapshotData.coverFee);
    update.coverFee = resolvedCoverFee;
    create.coverFee = resolvedCoverFee;
  } else {
    create.coverFee = false;
  }

  if (snapshotData.feeAmount !== undefined && snapshotData.feeAmount !== null) {
    const resolvedFeeAmount = Number(snapshotData.feeAmount);
    update.feeAmount = resolvedFeeAmount;
    create.feeAmount = resolvedFeeAmount;
  } else {
    create.feeAmount = 0;
  }

  if (
    snapshotData.date !== undefined &&
    snapshotData.date !== null &&
    snapshotData.date !== ''
  ) {
    const resolvedDate =
      parseOptionalDate(snapshotData.date) ?? new Date();
    update.date = resolvedDate;
    create.date = resolvedDate;
  } else {
    create.date = new Date();
  }

  if (
    snapshotData.thankYouStatus !== undefined &&
    snapshotData.thankYouStatus !== null
  ) {
    const rawStatus = String(snapshotData.thankYouStatus);
    const resolvedStatus = rawStatus.length > 0 ? rawStatus : 'Unsent';
    update.thankYouStatus = resolvedStatus;
    create.thankYouStatus = resolvedStatus;
  } else {
    create.thankYouStatus = 'Unsent';
  }

  for (const key of CONTRIBUTOR_NULLABLE_STRING_COLUMNS) {
    const raw = snapshotData[key];
    if (raw !== undefined) {
      const resolved = raw === null ? null : String(raw);
      update[key] = resolved;
      create[key] = resolved;
    } else {
      create[key] = null;
    }
  }

  for (const key of CONTRIBUTOR_NULLABLE_DATE_COLUMNS) {
    const raw = snapshotData[key];
    if (raw !== undefined) {
      const resolved = parseOptionalDate(raw);
      update[key] = resolved;
      create[key] = resolved;
    } else {
      create[key] = null;
    }
  }

  const rawRegistryItemId =
    options && 'registryItemId' in options
      ? options.registryItemId
      : snapshotData.registryItemId;
  if (rawRegistryItemId !== undefined) {
    const resolvedRegistryItemId =
      rawRegistryItemId === null ? null : String(rawRegistryItemId);
    update.registryItemId = resolvedRegistryItemId;
    create.registryItemId = resolvedRegistryItemId;
  } else {
    create.registryItemId = null;
  }

  const rawInvitationCodeId =
    options && 'invitationCodeId' in options
      ? options.invitationCodeId
      : snapshotData.invitationCodeId;
  if (rawInvitationCodeId !== undefined) {
    const resolvedInvitationCodeId =
      rawInvitationCodeId === null ? null : String(rawInvitationCodeId);
    update.invitationCodeId = resolvedInvitationCodeId;
    create.invitationCodeId = resolvedInvitationCodeId;
  } else {
    create.invitationCodeId = null;
  }

  return { update, create };
}

const HouseholdMemberRoleSchema = z.enum(HOUSEHOLD_MEMBER_ROLES);
export type { HouseholdMemberRole };

const HouseholdMemberSchema = z.object({
  id: z.string(),
  invitationCodeId: z.string().optional(),
  fullName: requiredGuestNameField,
  firstName: nullableOptionalTrimmedField(PLUS_ONE_NAME_MAX_LENGTH, 'First name'),
  lastName: nullableOptionalTrimmedField(PLUS_ONE_NAME_MAX_LENGTH, 'Last name'),
  role: HouseholdMemberRoleSchema.default('PRIMARY'),
  email: optionalNullableEmailField,
  phone: optionalMemberPhoneField,
  dietaryNotes: z.string().trim().max(500, 'Dietary notes must be under 500 characters.').nullable().optional().or(z.literal('')),
  tags: z.array(z.string().trim()).optional().default([]),
  displayOrder: z.coerce.number().int().nonnegative().default(0),
  tableId: z.string().nullable().optional(),
  seatNumber: z.number().int().positive().nullable().optional(),
  createdAt: z.union([z.string(), z.date()]).optional(),
  updatedAt: z.union([z.string(), z.date()]).optional(),
});

export type HouseholdMemberDTO = z.infer<typeof HouseholdMemberSchema>;

const HouseholdMemberInputSchema = z
  .object({
    id: z.string().trim().optional(),
    fullName: z
      .string({ message: 'Guest name is required.' })
      .trim()
      .max(
        GUEST_NAME_MAX_LENGTH,
        `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
      ),
    firstName: nullableOptionalTrimmedField(PLUS_ONE_NAME_MAX_LENGTH, 'First name'),
    lastName: nullableOptionalTrimmedField(PLUS_ONE_NAME_MAX_LENGTH, 'Last name'),
    role: HouseholdMemberRoleSchema.optional().default('PARTNER'),
    email: optionalNullableEmailField,
    phone: optionalMemberPhoneField,
    dietaryNotes: z.string().trim().max(500, 'Dietary notes must be under 500 characters.').nullable().optional().or(z.literal('')),
    tags: z
      .union([
        z.array(z.string()),
        z.string().transform((val) => normalizePartyTags(val, { dedupe: true })),
      ])
      .optional()
      .default([]),
    displayOrder: z.coerce.number().int().nonnegative().optional(),
    seatNumber: z.coerce.number().int().positive().nullable().optional(),
  })
  .superRefine((member, ctx) => {
    if (!member.fullName && member.role !== 'PLUS_ONE') {
      ctx.addIssue({
        code: 'custom',
        path: ['fullName'],
        message: `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
      });
    }
  });

export type HouseholdMemberInputDTO = z.infer<typeof HouseholdMemberInputSchema>;

export const InvitationCodeSchema = z.object({
  id: z.string(),
  code: z
    .string()
    .trim()
    .min(1, 'Code is required.')
    .max(
      INVITATION_CODE_MAX_LENGTH,
      `Code must be under ${INVITATION_CODE_MAX_LENGTH} characters.`,
    ),
  guestName: requiredGuestNameField,
  email: z
    .string()
    .trim()
    .refine((val) => val === '' || z.email().safeParse(val).success, {
      message: 'Invalid email address.',
    })
    .nullable()
    .optional(),
  addressLine1: nullableOptionalTrimmedField(
    ADDRESS_LINE_MAX_LENGTH,
    'Address Line 1',
  ),
  addressLine2: nullableOptionalTrimmedField(
    ADDRESS_LINE_MAX_LENGTH,
    'Address Line 2',
  ),
  city: nullableOptionalTrimmedField(CITY_MAX_LENGTH, 'City'),
  state: nullableOptionalTrimmedField(STATE_MAX_LENGTH, 'State'),
  zipCode: nullableOptionalTrimmedField(ZIP_CODE_MAX_LENGTH, 'Zip Code'),
  country: nullableOptionalTrimmedField(COUNTRY_MAX_LENGTH, 'Country'),
  dietaryNotes: z.string().trim().nullable().optional(),
  plusOneAllocations: z.coerce
    .number()
    .int()
    .nonnegative()
    .optional()
    .default(0),
  plusOneFirstName: nullableOptionalTrimmedField(
    PLUS_ONE_NAME_MAX_LENGTH,
    'Plus-one first name',
  ),
  plusOneLastName: nullableOptionalTrimmedField(
    PLUS_ONE_NAME_MAX_LENGTH,
    'Plus-one last name',
  ),
  householdName: nullableOptionalTrimmedField(
    HOUSEHOLD_NAME_MAX_LENGTH,
    'Household name',
  ),
  partyGroup: nullableOptionalTrimmedField(
    PARTY_GROUP_MAX_LENGTH,
    'Party group',
  ),
  partyTags: z.array(z.string().trim()).optional().default([]),
  extraFields: z.record(z.string(), z.any()).nullable().optional(),
  used: z.boolean().default(false),
  usedAt: z.union([z.string(), z.date()]).nullable().optional(),
  tableId: z.string().nullable().optional(),
  seatNumber: z.number().int().positive().nullable().optional(),
  plusOneSeatNumbers: z.array(z.number().int().positive()).optional(),
  members: z.array(HouseholdMemberSchema).optional(),
  isSample: z.boolean().default(false),
  createdAt: z.union([z.string(), z.date()]).optional(),
  updatedAt: z.union([z.string(), z.date()]).optional(),
});

export type InvitationCodeDTO = z.infer<typeof InvitationCodeSchema> & {
  subEventRsvps?: InvitationSubEventRsvpSummaryDTO[];
};

export const InvitationCodeInputSchema = deriveAdminInputSchema(
  InvitationCodeSchema,
  false,
)
  .extend({
    code: InvitationCodeSchema.shape.code.optional().or(z.literal('')),
    guestName: requiredGuestNameField.optional(),
    members: z.array(HouseholdMemberInputSchema).max(25).optional(),
  })
  .superRefine((data, ctx) => {
    const hasGuestName =
      typeof data.guestName === 'string' && data.guestName.trim().length > 0;
    const hasMembers = Array.isArray(data.members) && data.members.length > 0;
    if (!hasGuestName && !hasMembers) {
      ctx.addIssue({
        code: 'custom',
        path: ['guestName'],
        message: `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
      });
    }
  });
export const InvitationCodeUpdateInputSchema = deriveAdminInputSchema(
  InvitationCodeSchema,
  true,
).extend({
  members: z.array(HouseholdMemberInputSchema).max(25).optional(),
});

const BatchImportInvitationCodeItemSchema = z.object({
  guestName: z
    .string({ message: 'Guest name is required.' })
    .trim()
    .min(1, 'Guest name is required.')
    .max(
      GUEST_NAME_MAX_LENGTH,
      `Guest name must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
    ),
  code: z.string().trim().optional().or(z.literal('')),
  email: z.union([trimmedEmailPipe, z.literal(''), z.null()]).optional(),
  ...optionalAddressFields,
  dietaryNotes: z.string().trim().optional().or(z.literal('')).nullable(),
  plusOneAllocations: z.coerce
    .number()
    .int('Plus-one allocation must be an integer.')
    .nonnegative('Plus-one allocation must be non-negative.')
    .optional(),
  plusOneFirstName: optionalNullableTrimmedField(
    PLUS_ONE_NAME_MAX_LENGTH,
    'Plus-one first name',
  ),
  plusOneLastName: optionalNullableTrimmedField(
    PLUS_ONE_NAME_MAX_LENGTH,
    'Plus-one last name',
  ),
  householdName: optionalNullableTrimmedField(
    HOUSEHOLD_NAME_MAX_LENGTH,
    'Household name',
  ),
  partyGroup: optionalNullableTrimmedField(
    PARTY_GROUP_MAX_LENGTH,
    'Party group',
  ),
  partyTags: z
    .union([
      z.array(z.string()),
      z.string().transform((val) => normalizePartyTags(val)),
    ])
    .optional()
    .default([]),
  extraFields: z.record(z.string(), z.any()).optional().nullable(),
  members: z.array(HouseholdMemberInputSchema).max(25).optional(),
});

export const BatchDeleteInvitationCodesSchema = z.object({
  ids: z
    .array(z.string().min(1, 'ID cannot be empty.'))
    .min(1, 'At least one invitation code ID is required.'),
});

export type BatchDeleteInvitationCodesDTO = z.infer<
  typeof BatchDeleteInvitationCodesSchema
>;

export const BatchUpdateInvitationTagsSchema = z
  .object({
    ids: z
      .array(z.string().trim().min(1, 'ID cannot be empty.'))
      .min(1, 'At least one invitation code ID is required.')
      .max(
        5000,
        'Maximum of 5000 invitation code IDs allowed per batch request.',
      )
      .transform((ids) => Array.from(new Set(ids))),
    tags: z
      .array(z.string())
      .transform((tags) => normalizePartyTags(tags, { dedupe: true })),
    action: z.enum(['add', 'remove', 'replace']).default('add'),
  })
  .superRefine((data, ctx) => {
    if (
      (data.action === 'add' || data.action === 'remove') &&
      data.tags.length === 0
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['tags'],
        message:
          'At least one non-empty tag is required when adding or removing tags.',
      });
    }
  })
  .meta({
    description:
      "Batch party-tag update payload. Requires at least one non-empty tag in tags when action is 'add' (default) or 'remove'; an empty tags array is only permitted when action is 'replace'.",
    anyOf: [
      {
        type: 'object',
        required: ['action'],
        properties: {
          action: { type: 'string', enum: ['replace'] },
        },
      },
      {
        type: 'object',
        required: ['tags'],
        properties: {
          tags: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 1 },
        },
      },
    ],
  });

export type BatchUpdateInvitationTagsDTO = z.infer<
  typeof BatchUpdateInvitationTagsSchema
>;

export const BatchImportInvitationCodesSchema = z.object({
  records: z
    .array(BatchImportInvitationCodeItemSchema)
    .min(1, 'At least one record is required for batch import.'),
  collisionStrategy: z.enum(INVITATION_COLLISION_STRATEGIES).default('skip'),
});

export const DryRunValidateBatchSchema = z.object({
  records: z
    .array(BatchImportInvitationCodeItemSchema)
    .min(1, 'At least one record is required for batch import validation.'),
  collisionStrategy: z.enum(INVITATION_COLLISION_STRATEGIES).default('skip'),
});

export type DryRunValidateBatchDTO = z.infer<typeof DryRunValidateBatchSchema>;

export interface DryRunValidatedRow extends Omit<
  BatchInvitationCodeRecord,
  'code' | 'partyTags' | 'extraFields'
> {
  rowIndex: number;
  code: string;
  partyTags?: string[];
  extraFields?: Record<string, unknown> | null;
  isValid: boolean;
  errors: string[];
  fieldErrors?: Record<string, string[]>;
  warnings: string[];
  isDuplicate: boolean;
  existingGuestName?: string | null;
  actionOutcome: 'create' | 'update' | 'skip' | 'reject' | 'invalid';
}

export interface DryRunValidationSummary {
  total: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  updatedCount: number;
  skippedCount: number;
  createdCount: number;
}

export interface DryRunValidationResponse {
  success: boolean;
  summary: DryRunValidationSummary;
  rows: DryRunValidatedRow[];
}

const GuestPartyMemberUpdateSchema = z.object({
  id: z.string().trim().min(1, 'Household member ID is required.'),
  fullName: z
    .string({ message: 'Guest name is required.' })
    .trim()
    .max(
      GUEST_NAME_MAX_LENGTH,
      `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
    )
    .refine(
      (val) =>
        val === '' ||
        val === OPEN_PLUS_ONE_PLACEHOLDER ||
        !isPlaceholderPlusOneName(val),
      {
        message: 'Please enter a real full name instead of a placeholder like "Plus-One #1".',
      },
    ),
  email: optionalNullableEmailField,
  phone: optionalMemberPhoneField,
  dietaryNotes: z
    .string()
    .trim()
    .max(500, 'Dietary notes must be under 500 characters.')
    .nullable()
    .optional()
    .or(z.literal('')),
});

export const GuestAddressUpdateSchema = z.object({
  code: z.string().trim().optional(),
  householdName: optionalNullableTrimmedField(HOUSEHOLD_NAME_MAX_LENGTH, 'Household name'),
  members: z.array(GuestPartyMemberUpdateSchema).max(25).optional(),
  plusOneNames: PlusOneNamesSubmissionSchema,
  ...optionalAddressFields,
});

const phonePattern = /^\+?[\d\s().\/-]{7,30}$/;
const disallowedPublicTextPattern = /[<>]|\p{Cc}/u;

const publicGuestNameField = z
  .string({ message: 'Guest name is required.' })
  .refine((val) => !disallowedPublicTextPattern.test(val), {
    message: 'Guest name cannot contain HTML brackets or control characters.',
  })
  .trim()
  .min(
    1,
    `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
  )
  .max(
    GUEST_NAME_MAX_LENGTH,
    `Guest name is required and must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
  );

const publicHouseholdNameField = z
  .string()
  .refine((val) => !disallowedPublicTextPattern.test(val), {
    message:
      'Household name cannot contain HTML brackets or control characters.',
  })
  .trim()
  .max(
    HOUSEHOLD_NAME_MAX_LENGTH,
    `Household name must be under ${HOUSEHOLD_NAME_MAX_LENGTH} characters.`,
  )
  .optional()
  .or(z.literal(''))
  .nullable();

const createRequiredPublicAddressField = (max: number, label: string) =>
  z
    .string({ message: `${label} is required.` })
    .refine((val) => !disallowedPublicTextPattern.test(val), {
      message: `${label} cannot contain HTML brackets or control characters.`,
    })
    .trim()
    .min(1, `${label} is required and must be under ${max} characters.`)
    .max(max, `${label} is required and must be under ${max} characters.`);

const createOptionalPublicAddressField = (max: number, label: string) =>
  z
    .string()
    .refine((val) => !disallowedPublicTextPattern.test(val), {
      message: `${label} cannot contain HTML brackets or control characters.`,
    })
    .trim()
    .max(max, `${label} must be under ${max} characters.`)
    .optional()
    .or(z.literal(''))
    .nullable();

const publicOptionalMemberNameField = z
  .string()
  .refine((val) => !disallowedPublicTextPattern.test(val), {
    message: 'Member name cannot contain HTML brackets or control characters.',
  })
  .trim()
  .max(
    GUEST_NAME_MAX_LENGTH,
    `Member name must be under ${GUEST_NAME_MAX_LENGTH} characters.`,
  )
  .optional()
  .or(z.literal(''))
  .nullable();

const publicOptionalDietaryField = z
  .string()
  .refine((val) => !disallowedPublicTextPattern.test(val), {
    message: 'Dietary notes cannot contain HTML brackets or control characters.',
  })
  .trim()
  .max(500, 'Dietary notes must be under 500 characters.')
  .optional()
  .or(z.literal(''))
  .nullable();

const PublicPartnerCollectSchema = z.object({
  fullName: publicOptionalMemberNameField,
  email: optionalNullableEmailField,
  phone: optionalMemberPhoneField,
  dietaryNotes: publicOptionalDietaryField,
});

const PublicChildCollectSchema = z.object({
  fullName: publicGuestNameField,
  dietaryNotes: publicOptionalDietaryField,
});

export const PublicAddressCollectSchema = z.object({
  guestName: publicGuestNameField,
  email: optionalNullableEmailField,
  phone: z
    .string()
    .trim()
    .max(30, 'Phone number must be under 30 characters.')
    .refine(
      (val) => {
        if (!val) return true;
        if (!phonePattern.test(val)) return false;
        const digits = val.replace(/\D/g, '');
        return digits.length >= 7;
      },
      { message: 'Invalid phone number format.' },
    )
    .transform((val) => {
      if (!val) return val;
      return val.replace(/[^\d+]/g, '');
    })
    .optional()
    .nullable(),
  mobile: z.string().optional().nullable(),
  phoneNumber: z.string().optional().nullable(),
  dietaryNotes: publicOptionalDietaryField,
  addressLine1: createRequiredPublicAddressField(ADDRESS_LINE_MAX_LENGTH, 'Street address'),
  addressLine2: createOptionalPublicAddressField(ADDRESS_LINE_MAX_LENGTH, 'Address Line 2'),
  city: createRequiredPublicAddressField(CITY_MAX_LENGTH, 'City'),
  state: createRequiredPublicAddressField(STATE_MAX_LENGTH, 'State / Province'),
  zipCode: createRequiredPublicAddressField(ZIP_CODE_MAX_LENGTH, 'ZIP / Postal code'),
  country: createOptionalPublicAddressField(COUNTRY_MAX_LENGTH, 'Country'),
  householdName: publicHouseholdNameField,
  partner: PublicPartnerCollectSchema.optional().nullable(),
  children: z.array(PublicChildCollectSchema).max(15, 'Maximum of 15 children per submission.').optional(),
  notes: z
    .string()
    .trim()
    .max(1000, 'Notes must be under 1000 characters.')
    .optional()
    .or(z.literal(''))
    .nullable(),
  website: z.string().optional().nullable(),
  honeypot: z.string().optional().nullable(),
});

export type PublicAddressCollectDTO = z.infer<
  typeof PublicAddressCollectSchema
>;

export const BatchScrapeUrlsSchema = z.object({
  urls: z
    .array(z.string().trim().max(2000, 'URL must be under 2000 characters.'))
    .min(1, 'At least one URL is required.')
    .max(20, 'Maximum of 20 URLs allowed per batch.'),
});

export const BatchCreateRegistryItemsSchema = z.object({
  items: z
    .array(RegistryItemBaseSchema)
    .min(1, 'At least one item is required.')
    .max(100, 'Maximum of 100 items per batch.'),
});

export const MergeMemberResolutionSchema = z.object({
  sourceMemberId: z.string().trim().min(1, 'Source member ID is required.'),
  action: z.enum(['keep', 'pair', 'drop']),
  targetMemberId: z.string().trim().min(1).nullable().optional(),
  role: z.enum(['PRIMARY', 'PARTNER', 'CHILD', 'PLUS_ONE']).optional(),
  seatNumber: z.number().int().min(1).nullable().optional(),
  rsvpWinners: z
    .record(z.string().trim().min(1), z.string().trim().min(1))
    .optional(),
});

export type MergeMemberResolutionInput = z.infer<
  typeof MergeMemberResolutionSchema
>;

export interface MergeDuplicatesOptions {
  dryRun?: boolean;
  targetTableId?: string | null;
  memberResolutions?: MergeMemberResolutionInput[];
  addressSourceId?: string | null;
  contactSourceId?: string | null;
}

export const MergeInvitationCodesSchema = z
  .object({
    primaryId: z
      .string({ message: 'Primary guest ID is required.' })
      .trim()
      .min(1, 'Primary guest ID is required.')
      .describe('Target primary invitation record ID that survives the merge.'),
    secondaryIds: z
      .array(z.string().trim().min(1, 'Secondary guest ID cannot be empty.'))
      .min(1, 'At least one secondary guest ID is required.')
      .max(100, 'Maximum of 100 secondary guest records allowed per merge.')
      .describe(
        'Deduplicated list of 1-100 secondary invitation record IDs to merge into primaryId; must include at least one ID distinct from primaryId.'
      )
      .transform((ids) => Array.from(new Set(ids))),
    dryRun: z
      .boolean()
      .optional()
      .describe(
        'When true, computes a non-destructive member, RSVP, and chair resolution preview without committing database mutations.'
      ),
    targetTableId: z
      .string()
      .trim()
      .min(1)
      .nullable()
      .optional()
      .describe(
        'Optional explicit target SeatingTable ID for the merged household (null clears table assignment).'
      ),
    memberResolutions: z
      .array(MergeMemberResolutionSchema)
      .max(500)
      .optional()
      .describe(
        'Optional interactive member-by-member pairing, role, RSVP winner, and chair resolution overrides.'
      ),
    addressSourceId: z
      .string()
      .trim()
      .min(1)
      .nullable()
      .optional()
      .describe(
        'Optional InvitationCode ID whose complete mailing address block (addressLine1, addressLine2, city, state, zipCode, country) is copied atomically onto the merged household.'
      ),
    contactSourceId: z
      .string()
      .trim()
      .min(1)
      .nullable()
      .optional()
      .describe(
        'Optional InvitationCode ID whose primary contact email and phone are copied onto the merged household.'
      ),
  })
  .superRefine((data, ctx) => {
    const distinctSecondaries = data.secondaryIds.filter(
      (id) => id !== data.primaryId,
    );
    if (distinctSecondaries.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['secondaryIds'],
        message:
          'At least one distinct secondary guest ID is required to merge.',
      });
    }
    const validSourceIds = new Set([data.primaryId, ...distinctSecondaries]);
    if (data.addressSourceId && !validSourceIds.has(data.addressSourceId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['addressSourceId'],
        message:
          'addressSourceId must reference the primary or one of the secondary guest IDs.',
      });
    }
    if (data.contactSourceId && !validSourceIds.has(data.contactSourceId)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contactSourceId'],
        message:
          'contactSourceId must reference the primary or one of the secondary guest IDs.',
      });
    }
  })
  .meta({
    description:
      'Merges duplicate guest invitation records into primaryId (or previews member/RSVP/seat resolutions when dryRun is true). Precondition: secondaryIds must contain at least one guest record ID distinct from primaryId (entries matching primaryId are filtered out before merging).',
  })
  .transform((data) => ({
    primaryId: data.primaryId,
    secondaryIds: data.secondaryIds.filter((id) => id !== data.primaryId),
    ...(data.dryRun !== undefined ? { dryRun: data.dryRun } : {}),
    ...(data.targetTableId !== undefined
      ? { targetTableId: data.targetTableId }
      : {}),
    ...(data.memberResolutions !== undefined
      ? { memberResolutions: data.memberResolutions }
      : {}),
    ...(data.addressSourceId !== undefined
      ? { addressSourceId: data.addressSourceId }
      : {}),
    ...(data.contactSourceId !== undefined
      ? { contactSourceId: data.contactSourceId }
      : {}),
  }));

export type MergeInvitationCodesDTO = z.infer<
  typeof MergeInvitationCodesSchema
>;

export interface MergePreviewMemberRsvpEntry {
  subEventId: string;
  subEventTitle: string;
  status: 'attending' | 'declined' | 'pending';
  mealOptionId: string | null;
  mealLabel: string | null;
  dietaryNotes: string | null;
  sourceMemberId: string;
}

export interface MergePreviewMemberItem {
  id: string;
  invitationCodeId: string;
  invitationCode: string;
  isFromPrimary: boolean;
  fullName: string;
  firstName?: string | null;
  lastName?: string | null;
  role: HouseholdMemberRole;
  suggestedAction: 'keep' | 'pair' | 'drop';
  suggestedTargetMemberId: string | null;
  suggestedRole: HouseholdMemberRole;
  email: string | null;
  phone: string | null;
  dietaryNotes: string | null;
  sourceTableId: string | null;
  sourceTableName: string | null;
  sourceSeatNumber: number | null;
  resolvedSeatNumber: number | null;
  seatRemapped: boolean;
  crossTableCleared: boolean;
  rsvps: MergePreviewMemberRsvpEntry[];
}

export interface MergePreviewConflictItem {
  subEventId: string;
  subEventTitle: string;
  primaryMemberId: string;
  primaryMemberName: string;
  secondaryMemberId: string;
  secondaryMemberName: string;
  primaryStatus: 'attending' | 'declined' | 'pending';
  secondaryStatus: 'attending' | 'declined' | 'pending';
  primaryMealLabel: string | null;
  secondaryMealLabel: string | null;
  defaultWinnerMemberId: string;
}

export interface MergeInvitationCodesPreviewResult {
  success: boolean;
  dryRun: true;
  primaryId: string;
  secondaryIds: string[];
  resolvedTableId: string | null;
  resolvedTableName: string | null;
  resolvedTableCapacity: number | null;
  availableTables: Array<{ id: string; name: string; capacity: number }>;
  members: MergePreviewMemberItem[];
  rsvpConflicts: MergePreviewConflictItem[];
}

export interface MergeInvitationCodesResult {
  success: boolean;
  record: InvitationCodeDTO;
  mergedCount: number;
  transferredCounts: {
    contributors: number;
    subEventAccesses: number;
    subEventRsvps: number;
    broadcastRecipients: number;
    seatTransferred: boolean;
  };
}

export const InvitationCatalogQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(
      INVITATION_MAX_CATALOG_LIMIT,
      `Limit cannot exceed ${INVITATION_MAX_CATALOG_LIMIT}.`,
    )
    .default(INVITATION_MAX_CATALOG_LIMIT),
  search: z.string().trim().max(200).optional(),
  orderBy: z
    .enum([
      'createdAt',
      'guestName',
      'code',
      'householdName',
      'partyGroup',
      'usedAt',
    ])
    .default('createdAt'),
  orderDir: z.enum(['asc', 'desc']).default('desc'),
});

interface InvitationSubEventMemberRsvpSummaryDTO {
  id?: string;
  householdMemberId: string;
  status: 'attending' | 'declined' | 'pending';
  mealOptionId?: string | null;
  dietaryNotes?: string | null;
}

export interface InvitationSubEventRsvpSummaryDTO {
  id: string;
  subEventId: string;
  subEventTitle: string;
  status: 'attending' | 'declined' | 'pending';
  plusOneCount: number;
  plusOneNames: string[];
  mealSelections: string[];
  dietaryNotes: string | null;
  customAnswers: Record<string, string>;
  memberRsvps?: InvitationSubEventMemberRsvpSummaryDTO[];
  updatedAt?: string;
}
