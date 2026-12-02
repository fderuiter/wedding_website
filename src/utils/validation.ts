import { z } from 'zod';
import { ModuleConfigSchema } from '@/lib/modules';
import { MAX_PASSWORD_LENGTH } from './password';
import {
  ACCEPTED_IMAGE_TYPES,
  ALLOWED_EXTENSIONS,
  FeatureSchema,
  GUEST_PHOTO_ACCEPTED_TYPES,
  GUEST_PHOTO_ALLOWED_EXTENSIONS,
  HEIC_EXTENSIONS,
  MAX_GUEST_PHOTO_SIZE,
  MAX_UPLOAD_SIZE,
  MIME_TO_EXTENSIONS,
  coordinateSchema,
  decodeUrlPathSafely,
  formatZodError,
  getFileExtension,
  getNormalizedExtension,
  isHeicExtension,
  isSafeMediaOrPhotoUrl,
  safeUrlSchema,
  sanitizeUrl,
} from './validationPrimitives';

export {
  ACCEPTED_IMAGE_TYPES,
  ALLOWED_EXTENSIONS,
  GUEST_PHOTO_ACCEPTED_TYPES,
  GUEST_PHOTO_ALLOWED_EXTENSIONS,
  HEIC_EXTENSIONS,
  MAX_GUEST_PHOTO_SIZE,
  MAX_UPLOAD_SIZE,
  coordinateSchema,
  decodeUrlPathSafely,
  formatZodError,
  getFileExtension,
  getNormalizedExtension,
  isHeicExtension,
  isSafeMediaOrPhotoUrl,
  safeUrlSchema,
  sanitizeUrl,
};

export const AdminLoginSchema = z.object({
  password: z.string({ message: 'Password is required' }).min(1, 'Password cannot be empty').max(MAX_PASSWORD_LENGTH, `Password must be at most ${MAX_PASSWORD_LENGTH} characters`),
});

export const GuestLoginSchema = z.object({
  passcode: z.string({ message: 'Passcode is required' }).min(1, 'Passcode cannot be empty').max(MAX_PASSWORD_LENGTH, `Passcode must be at most ${MAX_PASSWORD_LENGTH} characters`),
});

export const ValidateInvitationCodeSchema = z.object({
  code: z
    .string({ message: 'Code is required.' })
    .trim()
    .min(1, 'Code is required.')
    .max(MAX_PASSWORD_LENGTH, `Code must be at most ${MAX_PASSWORD_LENGTH} characters.`),
});

/**
 * Schema for guest self-service invitation lookup.
 * Note: Lookup route requires exact case-insensitive matching; partial substring queries are rejected with 404.
 */
export const GuestLookupSchema = z.object({
  query: z.string().trim().optional(),
  name: z.string().trim().optional(),
  email: z.string().trim().optional(),
}).superRefine((data, ctx) => {
  const query = data.query?.trim();
  const name = data.name?.trim();
  const email = data.email?.trim();

  if (!query && !name && !email) {
    ctx.addIssue({
      code: 'custom',
      message: 'Name or email is required.',
    });
    return;
  }

  if (email !== undefined && email !== '') {
    const emailResult = z.email().safeParse(email);
    if (!emailResult.success) {
      ctx.addIssue({
        code: 'custom',
        path: ['email'],
        message: 'Invalid email format.',
      });
    }
  }

  if (name !== undefined && name !== '') {
    if (name.length < 2) {
      ctx.addIssue({
        code: 'custom',
        path: ['name'],
        message: 'Name must be at least 2 characters.',
      });
    }
  }

  if (query !== undefined && query !== '') {
    if (query.includes('@')) {
      const emailResult = z.email().safeParse(query);
      if (!emailResult.success) {
        ctx.addIssue({
          code: 'custom',
          path: ['query'],
          message: 'Invalid email format.',
        });
      }
    } else if (query.length < 2) {
      ctx.addIssue({
        code: 'custom',
        path: ['query'],
        message: 'Name must be at least 2 characters.',
      });
    }
  }
}).meta({
  description:
    'Guest self-service invitation lookup payload. Requires at least one of query (min 2 characters or valid email), name (min 2 characters), or email (valid email address).',
  anyOf: [
    {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 2 },
      },
    },
    {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', minLength: 2 },
      },
    },
    {
      type: 'object',
      required: ['email'],
      properties: {
        email: { type: 'string', format: 'email', minLength: 3 },
      },
    },
  ],
});

export const GuestSignInRecoverySchema = z
  .object({
    identifier: z.string().trim().max(255, 'Input must be at most 255 characters.').optional(),
    query: z.string().trim().max(255, 'Input must be at most 255 characters.').optional(),
    name: z.string().trim().max(255, 'Input must be at most 255 characters.').optional(),
    email: z.string().trim().max(255, 'Input must be at most 255 characters.').optional(),
    website: z.string().max(255).optional(),
    honeypot: z.string().max(255).optional(),
    hp_field: z.string().max(255).optional(),
    confirm_email: z.string().max(255).optional(),
  })
  .meta({
    description:
      'Public guest sign-in link recovery request payload accepting an email address or full first and last name plus optional honeypot fields.',
  });

const SingleGuestPhotoSchema = z.any()
  .refine((val) => val !== null && val !== undefined, { message: 'No file provided' })
  .refine((file) => typeof file === 'object' && typeof file?.size === 'number' && file?.size <= MAX_GUEST_PHOTO_SIZE, { message: 'File size exceeds 10MB limit' })
  .refine((file) => {
    const ext = getFileExtension(file?.name);
    const mime = typeof file?.type === 'string' ? file.type.toLowerCase() : '';
    if (isHeicExtension(ext) && (mime === '' || mime === 'application/octet-stream')) {
      return true;
    }
    return GUEST_PHOTO_ACCEPTED_TYPES.includes(mime);
  }, { message: 'Invalid file format. Only JPEG, PNG, WebP, and HEIC images are allowed' })
  .refine((file) => {
    const ext = getFileExtension(file?.name);
    return GUEST_PHOTO_ALLOWED_EXTENSIONS.includes(ext);
  }, { message: 'Invalid file extension. Only JPEG, PNG, WebP, and HEIC images are allowed' })
  .refine((file) => {
    const ext = getFileExtension(file?.name);
    const mime = typeof file?.type === 'string' ? file.type.toLowerCase() : '';
    if (isHeicExtension(ext) && (mime === '' || mime === 'application/octet-stream')) {
      return true;
    }
    const allowedExts = MIME_TO_EXTENSIONS[mime] || [];
    return allowedExts.includes(ext);
  }, { message: 'File extension does not match the declared MIME type' });

export type GuestPhotoValidationCode =
  | 'MISSING_FILE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_FORMAT'
  | 'UNSUPPORTED_EXTENSION'
  | 'MIME_EXTENSION_MISMATCH';

export interface GuestPhotoFileValidationFailure {
  ok: false;
  code: GuestPhotoValidationCode;
  filename: string;
  canonicalError: string;
  error: string;
  recoveryHint: string;
}

export type GuestPhotoFileValidationResult =
  | { ok: true; filename: string }
  | GuestPhotoFileValidationFailure;

export function validateSingleGuestPhotoFile(file: unknown, index = 0): GuestPhotoFileValidationResult {
  const candidate = file as { name?: unknown; size?: unknown; type?: unknown } | null | undefined;
  const rawName = typeof candidate?.name === 'string' && candidate.name.trim()
    ? candidate.name.trim()
    : `photo-${index + 1}`;

  if (candidate === null || candidate === undefined || typeof candidate !== 'object') {
    return {
      ok: false,
      code: 'MISSING_FILE',
      filename: rawName,
      canonicalError: 'No file provided',
      error: `${rawName} could not be uploaded because no file data was received.`,
      recoveryHint: 'Select a JPEG, PNG, WebP, or HEIC photo under 10 MB and try again.',
    };
  }

  if (typeof candidate.size !== 'number' || candidate.size > MAX_GUEST_PHOTO_SIZE) {
    const sizeMb =
      typeof candidate.size === 'number'
        ? ` (${(candidate.size / (1024 * 1024)).toFixed(1)} MB)`
        : '';
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      filename: rawName,
      canonicalError: 'File size exceeds 10MB limit',
      error: `${rawName} exceeds the 10 MB limit${sizeMb}.`,
      recoveryHint: 'Export or resize the photo under 10 MB, or choose another JPEG, PNG, WebP, or HEIC image.',
    };
  }

  const ext = getFileExtension(typeof candidate.name === 'string' ? candidate.name : '');
  const mime = typeof candidate.type === 'string' ? candidate.type.toLowerCase() : '';
  const isHeicFallback = isHeicExtension(ext) && (mime === '' || mime === 'application/octet-stream');

  if (!isHeicFallback && !GUEST_PHOTO_ACCEPTED_TYPES.includes(mime)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_FORMAT',
      filename: rawName,
      canonicalError: 'Invalid file format. Only JPEG, PNG, WebP, and HEIC images are allowed',
      error: `${rawName} uses an unsupported file format.`,
      recoveryHint: 'Convert or choose a JPEG, PNG, WebP, or HEIC photo under 10 MB.',
    };
  }

  if (!GUEST_PHOTO_ALLOWED_EXTENSIONS.includes(ext)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_EXTENSION',
      filename: rawName,
      canonicalError: 'Invalid file extension. Only JPEG, PNG, WebP, and HEIC images are allowed',
      error: `${rawName} has an unsupported file extension.`,
      recoveryHint: 'Rename or export the image as .jpg, .png, .webp, or .heic under 10 MB.',
    };
  }

  if (!isHeicFallback) {
    const allowedExts = MIME_TO_EXTENSIONS[mime] || [];
    if (!allowedExts.includes(ext)) {
      return {
        ok: false,
        code: 'MIME_EXTENSION_MISMATCH',
        filename: rawName,
        canonicalError: 'File extension does not match the declared MIME type',
        error: `${rawName} has a file extension that does not match its image format.`,
        recoveryHint: 'Re-save the photo as a standard JPEG, PNG, WebP, or HEIC file and retry.',
      };
    }
  }

  return { ok: true, filename: rawName };
}

function normalizeOptionalGuestText(raw: unknown): unknown {
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return raw;
}

function normalizeOptionalGuestCaptions(raw: unknown): unknown {
  if (raw === null || raw === undefined) return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((entry) => (typeof entry === 'string' ? entry.trim() : entry));
}

function normalizeGuestUploadPayload(val: any): unknown {
  if (!val) return { files: [] };
  if (Array.isArray(val)) return { files: val };
  if (typeof val === 'object') {
    const uploaderName = normalizeOptionalGuestText(val.uploaderName);
    const caption = normalizeOptionalGuestText(val.caption);
    const captions = normalizeOptionalGuestCaptions(val.captions);
    const idempotencyKeys = normalizeOptionalGuestCaptions(val.idempotencyKeys);
    const metadata = {
      ...(uploaderName !== undefined ? { uploaderName } : {}),
      ...(caption !== undefined ? { caption } : {}),
      ...(captions !== undefined ? { captions } : {}),
      ...(idempotencyKeys !== undefined ? { idempotencyKeys } : {}),
    };
    if (val.files !== undefined) {
      return {
        files: Array.isArray(val.files) ? val.files : (val.files ? [val.files] : []),
        ...metadata,
      };
    }
    if (val.file !== undefined) {
      return {
        files: val.file ? [val.file] : [],
        ...metadata,
      };
    }
    return {
      ...val,
      uploaderName,
      caption,
      ...(captions !== undefined ? { captions } : {}),
      ...(idempotencyKeys !== undefined ? { idempotencyKeys } : {}),
    };
  }
  return val;
}

export const GuestPhotoBatchEnvelopeSchema = z.preprocess(
  normalizeGuestUploadPayload,
  z.object({
    files: z.array(z.any())
      .min(1, 'No file provided')
      .max(10, 'Maximum 10 photos allowed per upload'),
    uploaderName: z.string().trim().max(100, 'Uploader name must be 100 characters or fewer').optional(),
    caption: z.string().trim().max(500, 'Caption must be 500 characters or fewer').optional(),
    captions: z
      .array(z.string().trim().max(500, 'Caption must be 500 characters or fewer'))
      .max(10, 'Maximum 10 captions allowed per upload')
      .optional(),
    idempotencyKeys: z
      .array(z.string().trim().max(128, 'Idempotency key must be 128 characters or fewer'))
      .max(10, 'Maximum 10 idempotency keys allowed per upload')
      .optional(),
  })
);

export const GuestPhotoUploadSchema = z.preprocess(
  normalizeGuestUploadPayload,
  z.object({
    files: z.array(SingleGuestPhotoSchema)
      .min(1, 'No file provided')
      .max(10, 'Maximum 10 photos allowed per upload'),
    uploaderName: z.string().trim().max(100, 'Uploader name must be 100 characters or fewer').optional(),
    caption: z.string().trim().max(500, 'Caption must be 500 characters or fewer').optional(),
    captions: z
      .array(z.string().trim().max(500, 'Caption must be 500 characters or fewer'))
      .max(10, 'Maximum 10 captions allowed per upload')
      .optional(),
    idempotencyKeys: z
      .array(z.string().trim().max(128, 'Idempotency key must be 128 characters or fewer'))
      .max(10, 'Maximum 10 idempotency keys allowed per upload')
      .optional(),
  })
);

export const AdminUploadSchema = z.object({
  file: z.any()
    .refine((val) => val !== null && val !== undefined, { message: 'No file provided' })
    .refine((file) => file?.size <= MAX_UPLOAD_SIZE, { message: 'File size exceeds 5MB limit' })
    .refine((file) => ACCEPTED_IMAGE_TYPES.includes(file?.type), { message: 'Invalid file format. Only JPG, PNG, and ICO are supported' })
    .refine((file) => {
      const ext = getFileExtension(file?.name);
      return ALLOWED_EXTENSIONS.includes(ext);
    }, { message: 'Invalid file extension. Only JPG, PNG, and ICO are supported' })
    .refine((file) => {
      const ext = getFileExtension(file?.name);
      const allowedExts = MIME_TO_EXTENSIONS[file?.type] || [];
      return allowedExts.includes(ext);
    }, { message: 'File extension does not match the declared MIME type' })
});

export const AdminLogoutSchema = z.object({});

export const AdminEntityBatchUpdateSchema = z.object({
  ids: z.array(z.string().min(1, 'Record identifier cannot be empty')).min(1, 'At least one record identifier is required').max(100, 'Maximum of 100 record identifiers allowed per batch request'),
}).loose();

export const AdminEntityBatchDeleteSchema = z.object({
  ids: z.array(z.string().min(1, 'Record identifier cannot be empty')).min(1, 'At least one record identifier is required').max(100, 'Maximum of 100 record identifiers allowed per batch request'),
});

export const MediaExportSchema = z.object({
  ids: z.union([z.array(z.string()), z.string()]).optional(),
  tag: z.string().optional(),
  category: z.string().optional(),
  filename: z.string().optional(),
  preflight: z.union([z.boolean(), z.string()]).optional(),
});

export const AdminSetupSchema = z.object({
  password: z.string().max(MAX_PASSWORD_LENGTH, `Password must be at most ${MAX_PASSWORD_LENGTH} characters`).optional(),
  sampleArchetype: z.enum(['classic', 'destination', 'romantic']).optional(),
  sampleModules: z.array(z.string()).optional(),
  partner1Name: z.string().optional(),
  partner2Name: z.string().optional(),
  brideName: z.string().optional(),
  groomName: z.string().optional(),
  weddingDate: z.string().optional(),
  ceremonyTime: z.string().optional(),
  baseUrl: z.string().optional(),
  contactEmail: z.string().optional(),
  venueName: z.string().optional(),
  venueAddress: z.string().optional(),
  venueCity: z.string().optional(),
  venueState: z.string().optional(),
  venueZip: z.string().optional(),
  latitude: z.union([z.number(), z.string()]).optional(),
  longitude: z.union([z.number(), z.string()]).optional(),
  storyText: z.string().optional(),
  venueDescription: z.string().optional(),
  travelAdvice: z.string().optional(),
  heroTitle: z.string().optional(),
  heroSubtitle: z.string().optional(),
  seoTitle: z.string().optional(),
  seoDescription: z.string().optional(),
  faviconUrl: z.string().optional(),
  ogImageUrl: z.string().optional(),
  brandMonogram: z.string().nullable().optional(),
  brandLogoUrl: z.string().nullable().optional(),
  brandLogoAlt: z.string().nullable().optional(),
  heroImageUrl: z.string().nullable().optional(),
  heroImageAlt: z.string().nullable().optional(),
  brandWatermarkUrl: z.string().nullable().optional(),
  brandWatermarkAlt: z.string().nullable().optional(),
  badgeGraphicUrl: z.string().nullable().optional(),
  badgeGraphicAlt: z.string().nullable().optional(),
  seoKeywords: z.string().optional(),
  colorPrimary: z.string().optional(),
  colorSecondary: z.string().optional(),
  themePreset: z.enum(['classic', 'modern', 'romantic', 'minimal', 'editorial']).optional(),
  themeTokens: z.record(z.string(), z.string()).optional(),
  layoutContainerMaxWidth: z.string().optional(),
  layoutGridGap: z.string().optional(),
  layoutCardPadding: z.string().optional(),
  layoutBorderRadius: z.string().optional(),
  timezone: z.string().optional(),
  showCountdown: z.boolean().optional(),
  showAddToCalendar: z.boolean().optional(),
  setupCompleted: z.boolean().optional(),
  modules: ModuleConfigSchema.partial().optional(),
  subdomain: z.string().nullable().optional(),
}).meta({
  description:
    'First-run site setup, feature module toggles, and authenticated configuration or status check payload. Authenticated callers with an admin_auth session cookie may omit the request body for step-1 status checks or send setupCompleted for wizard completion; unauthenticated callers must provide password (validated against ADMIN_PASSWORD_HASH or ADMIN_PASSWORD), or submit full site initialization fields with optional modules toggles (non-placeholder baseUrl plus partner1Name & partner2Name or legacy brideName & groomName).',
  anyOf: [
    {
      type: 'object',
      required: ['password'],
      properties: {
        password: { type: 'string', minLength: 1, maxLength: MAX_PASSWORD_LENGTH },
      },
    },
    {
      type: 'object',
      required: ['setupCompleted'],
      properties: {
        setupCompleted: { type: 'boolean' },
      },
    },
    {
      type: 'object',
      required: ['baseUrl', 'partner1Name', 'partner2Name'],
      properties: {
        baseUrl: { type: 'string', minLength: 1 },
        partner1Name: { type: 'string', minLength: 1 },
        partner2Name: { type: 'string', minLength: 1 },
      },
    },
    {
      type: 'object',
      required: ['baseUrl', 'brideName', 'groomName'],
      properties: {
        baseUrl: { type: 'string', minLength: 1 },
        brideName: { type: 'string', minLength: 1 },
        groomName: { type: 'string', minLength: 1 },
      },
    },
  ],
});

export const StripeWebhookEventSchema = z.object({
  id: z.string().optional(),
  type: z.string(),
  data: z.object({
    object: z.record(z.string(), z.any()),
  }).loose(),
}).loose();

export const AdminEntityReorderSchema = z.object({
  action: z.literal('reorder'),
  orderedIds: z.array(z.string())
});

export const ScrapeUrlSchema = z.object({
  url: z.url({
    abort: true,
    error: (issue) => typeof issue.input !== 'string' || issue.input.length === 0 ? 'URL is required' : 'Invalid URL format',
  }).min(1, 'URL is required')
});

export const UpdateFeaturesSchema = z.object({
  features: z.array(FeatureSchema)
});

export const AdminGeocodeQuerySchema = z.object({
  q: z
    .string({ message: 'Search query is required.' })
    .trim()
    .min(2, 'Search query must be at least 2 characters.')
    .max(300, 'Search query must be 300 characters or fewer.'),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Limit must be at least 1.')
    .max(10, 'Limit cannot exceed 10.')
    .default(5),
});

export const ImportBackupSchema = z.object({
  version: z.string().optional(),
  schemaVersion: z.string().optional(),
  exportedAt: z.union([z.string(), z.date()]).optional(),
  appConfig: z.array(z.any()).optional(),
  contentNode: z.array(z.any()).optional(),
  media: z.array(z.any()).optional(),
  seatingTable: z.array(z.any()).optional(),
  invitationCode: z.array(z.any()).optional(),
  householdMember: z.array(z.any()).optional(),
  weddingPartyMember: z.array(z.any()).optional(),
  attraction: z.array(z.any()).optional(),
  registryItem: z.array(z.any()).optional(),
  contributor: z.array(z.any()).optional(),
  subEvent: z.array(z.any()).optional(),
  subEventAccess: z.array(z.any()).optional(),
  subEventRsvp: z.array(z.any()).optional(),
  subEventMemberRsvp: z.array(z.any()).optional(),
  broadcastMessage: z.array(z.any()).optional(),
  broadcastRecipient: z.array(z.any()).optional(),
  snapshotVersion: z.array(z.any()).optional(),
});
