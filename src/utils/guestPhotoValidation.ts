/**
 * Zod-free guest photo validation constants and filename extension helpers
 * for public client upload components.
 *
 * Re-exported from `src/utils/validationPrimitives.ts` for backwards compatibility.
 */

export const MAX_GUEST_PHOTO_SIZE = 10 * 1024 * 1024;

export const GUEST_PHOTO_ACCEPTED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/heic-sequence',
  'image/heif-sequence',
];

export const GUEST_PHOTO_ALLOWED_EXTENSIONS = [
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.heic',
  '.heif',
];

export const HEIC_EXTENSIONS = ['.heic', '.heif'];

export function isHeicExtension(ext?: string | null): boolean {
  if (!ext || typeof ext !== 'string') return false;
  return HEIC_EXTENSIONS.includes(ext.toLowerCase());
}

export function getFileExtension(filename?: string | null): string {
  if (!filename || typeof filename !== 'string') return '';
  const lastDot = filename.lastIndexOf('.');
  if (lastDot === -1 || lastDot === filename.length - 1) return '';
  return filename.substring(lastDot).toLowerCase();
}
