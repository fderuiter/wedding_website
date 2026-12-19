/**
 * Zod-free upload validation constants for client dropzone and settings components.
 *
 * Re-exported from `src/utils/validationPrimitives.ts` and `src/utils/validation.ts`
 * for backwards compatibility with server callers.
 */

export const MAX_UPLOAD_SIZE = 5 * 1024 * 1024;

export const ACCEPTED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
];

export const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.ico'];
