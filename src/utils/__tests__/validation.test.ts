import {
  AdminEntityBatchUpdateSchema,
  AdminLoginSchema,
  AdminSetupSchema,
  AdminUploadSchema,
  GuestLoginSchema,
  GuestPhotoBatchEnvelopeSchema,
  ScrapeUrlSchema,
  safeUrlSchema,
  validateSingleGuestPhotoFile,
} from '../validation';
import { sanitizeUrl } from '../urlSafety';
import { isHeicExtension } from '../validationPrimitives';

test('AdminLoginSchema is defined', () => {
  expect(AdminLoginSchema).toBeDefined();
});

describe('Password and Passcode 256-character caps', () => {
  it('accepts secrets up to 256 characters and rejects 257+ characters across login and setup schemas', () => {
    expect(AdminLoginSchema.safeParse({ password: 'a'.repeat(256) }).success).toBe(true);
    expect(AdminLoginSchema.safeParse({ password: 'a'.repeat(257) }).success).toBe(false);

    expect(GuestLoginSchema.safeParse({ passcode: 'p'.repeat(256) }).success).toBe(true);
    expect(GuestLoginSchema.safeParse({ passcode: 'p'.repeat(257) }).success).toBe(false);

    expect(AdminSetupSchema.safeParse({ password: 's'.repeat(256) }).success).toBe(true);
    expect(AdminSetupSchema.safeParse({ password: 's'.repeat(257) }).success).toBe(false);
  });
});

describe('sanitizeUrl', () => {
  it('allows safe http, https, mailto, tel, and relative URLs', () => {
    expect(sanitizeUrl('https://example.com')).toBe('https://example.com');
    expect(sanitizeUrl('http://example.com/path?query=1')).toBe('http://example.com/path?query=1');
    expect(sanitizeUrl('mailto:test@example.com')).toBe('mailto:test@example.com');
    expect(sanitizeUrl('tel:+1234567890')).toBe('tel:+1234567890');
    expect(sanitizeUrl('/relative/path')).toBe('/relative/path');
    expect(sanitizeUrl('/relative/path?a=1#top')).toBe('/relative/path?a=1#top');
    expect(sanitizeUrl('/relative/path%20with%20spaces?a=1%262#top')).toBe(
      '/relative/path%20with%20spaces?a=1%262#top'
    );
    expect(sanitizeUrl('#section')).toBe('#section');
    expect(sanitizeUrl('?tab=info')).toBe('?tab=info');
    expect(sanitizeUrl('  /relative/path?a=1#top  ')).toBe('/relative/path?a=1#top');
  });

  it('rejects javascript, data, vbscript, protocol-relative, backslash, and control-character URLs', () => {
    expect(sanitizeUrl('javascript:alert(1)')).toBeUndefined();
    expect(sanitizeUrl('JAVASCRIPT:alert(1)')).toBeUndefined();
    expect(sanitizeUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(sanitizeUrl('vbscript:msgbox(1)')).toBeUndefined();
    expect(sanitizeUrl('//malicious.example.com')).toBeUndefined();
    expect(sanitizeUrl('//evil.com')).toBeUndefined();
    expect(sanitizeUrl('/\\evil.com')).toBeUndefined();
    expect(sanitizeUrl('\\/evil.com')).toBeUndefined();
    expect(sanitizeUrl('/\t/evil.com')).toBeUndefined();
    expect(sanitizeUrl('/\n/evil.com')).toBeUndefined();
    expect(sanitizeUrl('/\r/evil.com')).toBeUndefined();
    expect(sanitizeUrl('/path\0')).toBeUndefined();
    expect(sanitizeUrl('https://example.com/\nfoo')).toBeUndefined();
    expect(sanitizeUrl('https://')).toBeUndefined();
    expect(sanitizeUrl('/..//evil.com')).toBeUndefined();
    expect(sanitizeUrl('#\\evil.com')).toBeUndefined();
    expect(sanitizeUrl('?\\evil.com')).toBeUndefined();
    expect(sanitizeUrl('mailto:test@example.com\nBcc:evil@example.com')).toBeUndefined();
    expect(sanitizeUrl('   ')).toBeUndefined();
    expect(sanitizeUrl(null)).toBeUndefined();
  });
});

describe('safeUrlSchema', () => {
  it('validates safe URLs and rejects dangerous protocol, backslash, and control-character URLs', () => {
    expect(safeUrlSchema.safeParse('https://example.com').success).toBe(true);
    expect(safeUrlSchema.safeParse('/path').success).toBe(true);
    expect(safeUrlSchema.safeParse('/relative/path?a=1#top').success).toBe(true);
    expect(safeUrlSchema.safeParse('#section').success).toBe(true);
    expect(safeUrlSchema.safeParse('?tab=info').success).toBe(true);
    expect(safeUrlSchema.safeParse('').success).toBe(true);
    expect(safeUrlSchema.safeParse(null).success).toBe(true);
    expect(safeUrlSchema.safeParse('javascript:alert(1)').success).toBe(false);
    for (const bypassUrl of [
      '//evil.com',
      '/\\evil.com',
      '\\/evil.com',
      '/\t/evil.com',
      '/\n/evil.com',
      '/\r/evil.com',
      '/path\0',
      'https://example.com/\nfoo',
    ]) {
      expect(safeUrlSchema.safeParse(bypassUrl).success).toBe(false);
    }
  });
});

describe('GuestPhotoBatchEnvelopeSchema & validateSingleGuestPhotoFile', () => {
  it('validates valid 10MB JPEG, PNG, WebP, and HEIC/HEIF files', () => {
    const validPng = { size: 1024, type: 'image/png', name: 'photo.png' };
    const validJpeg = { size: 1024, type: 'image/jpeg', name: 'photo.jpg' };
    const validWebp = { size: 1024, type: 'image/webp', name: 'photo.webp' };
    const validHeic = { size: 1024, type: 'image/heic', name: 'IMG_1234.HEIC' };
    const validHeif = { size: 1024, type: 'image/heif', name: 'IMG_1235.heif' };
    const emptyMimeHeic = { size: 1024, type: '', name: 'IMG_1236.heic' };
    const octetStreamHeic = { size: 1024, type: 'application/octet-stream', name: 'IMG_1237.HEIF' };

    expect(isHeicExtension('.heic')).toBe(true);
    expect(isHeicExtension('.heif')).toBe(true);
    expect(isHeicExtension('.jpg')).toBe(false);

    for (const file of [
      validPng,
      validJpeg,
      validWebp,
      validHeic,
      validHeif,
      emptyMimeHeic,
      octetStreamHeic,
    ]) {
      expect(GuestPhotoBatchEnvelopeSchema.safeParse({ file }).success).toBe(true);
      expect(validateSingleGuestPhotoFile(file).ok).toBe(true);
    }
  });

  it('trims optional uploaderName and caption and enforces length limits', () => {
    const validJpeg = { size: 1024, type: 'image/jpeg', name: 'photo.jpg' };

    const parsed = GuestPhotoBatchEnvelopeSchema.safeParse({
      file: validJpeg,
      uploaderName: '  Aunt Clara  ',
      caption: '  Sparkler send-off!  ',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.uploaderName).toBe('Aunt Clara');
      expect(parsed.data.caption).toBe('Sparkler send-off!');
    }

    const blankOptional = GuestPhotoBatchEnvelopeSchema.safeParse({
      file: validJpeg,
      uploaderName: '   ',
      caption: '',
    });
    expect(blankOptional.success).toBe(true);
    if (blankOptional.success) {
      expect(blankOptional.data.uploaderName).toBeUndefined();
      expect(blankOptional.data.caption).toBeUndefined();
    }

    const longName = GuestPhotoBatchEnvelopeSchema.safeParse({
      file: validJpeg,
      uploaderName: 'a'.repeat(101),
    });
    expect(longName.success).toBe(false);

    const longCaption = GuestPhotoBatchEnvelopeSchema.safeParse({
      file: validJpeg,
      caption: 'c'.repeat(501),
    });
    expect(longCaption.success).toBe(false);
  });

  it('validates batch uploads with array of 1 to 10 photos', () => {
    const validPng = { size: 1024, type: 'image/png', name: 'photo.png' };
    const validJpeg = { size: 2048, type: 'image/jpeg', name: 'photo.jpg' };

    const batchResult = GuestPhotoBatchEnvelopeSchema.safeParse({ files: [validPng, validJpeg] });
    expect(batchResult.success).toBe(true);
    if (batchResult.success) {
      expect(batchResult.data.files).toHaveLength(2);
    }
  });

  it('rejects batch payloads exceeding 10 files limit', () => {
    const validPng = { size: 1024, type: 'image/png', name: 'photo.png' };
    const elevenFiles = Array(11).fill(validPng);

    const result = GuestPhotoBatchEnvelopeSchema.safeParse({ files: elevenFiles });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toBe('Maximum 10 photos allowed per upload');
    }
  });

  it('rejects empty file payloads', () => {
    const result = GuestPhotoBatchEnvelopeSchema.safeParse({ files: [] });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0].message).toBe('No file provided');
    }
  });

  it('rejects files exceeding 10MB', () => {
    const oversized = { size: 10 * 1024 * 1024 + 1, type: 'image/png', name: 'photo.png' };
    const result = validateSingleGuestPhotoFile(oversized);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.canonicalError).toBe('File size exceeds 10MB limit');
    }
  });

  it('rejects unsupported file formats', () => {
    const pdfFile = { size: 1024, type: 'application/pdf', name: 'doc.pdf' };
    const result = validateSingleGuestPhotoFile(pdfFile);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.canonicalError).toBe(
        'Invalid file format. Only JPEG, PNG, WebP, and HEIC images are allowed'
      );
    }
  });

  it('rejects file whose extension does not match declared MIME type', () => {
    const mismatched = { size: 1024, type: 'image/jpeg', name: 'photo.png' };
    const result = validateSingleGuestPhotoFile(mismatched);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.canonicalError).toBe('File extension does not match the declared MIME type');
    }
  });
});

describe('ScrapeUrlSchema and AdminEntityBatchUpdateSchema', () => {
  it('returns URL is required for missing or empty URLs and Invalid URL format for malformed URLs', () => {
    const missing = ScrapeUrlSchema.safeParse({});
    expect(missing.success).toBe(false);
    if (!missing.success) {
      expect(missing.error.issues[0].message).toBe('URL is required');
    }

    const empty = ScrapeUrlSchema.safeParse({ url: '' });
    expect(empty.success).toBe(false);
    if (!empty.success) {
      expect(empty.error.issues[0].message).toBe('URL is required');
    }

    const malformed = ScrapeUrlSchema.safeParse({ url: 'not-a-valid-url' });
    expect(malformed.success).toBe(false);
    if (!malformed.success) {
      expect(malformed.error.issues[0].message).toBe('Invalid URL format');
    }

    const valid = ScrapeUrlSchema.safeParse({ url: 'https://example.com/item' });
    expect(valid.success).toBe(true);

    const jsonSchema = ScrapeUrlSchema.toJSONSchema({ unrepresentable: 'any' }) as {
      properties?: { url?: { minLength?: number; format?: string } };
    };
    expect(jsonSchema.properties?.url?.minLength).toBe(1);
    expect(jsonSchema.properties?.url?.format).toBe('uri');
  });

  it('preserves unknown batch update properties via .loose()', () => {
    const parsed = AdminEntityBatchUpdateSchema.safeParse({
      ids: ['id-1', 'id-2'],
      isVisible: true,
      category: 'Featured',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({
        ids: ['id-1', 'id-2'],
        isVisible: true,
        category: 'Featured',
      });
    }
  });
});

describe('AdminUploadSchema', () => {
  it('accepts valid JPG, PNG, WebP, and ICO files up to 5MB', () => {
    const validFiles = [
      { size: 1024, type: 'image/jpeg', name: 'logo.jpg' },
      { size: 1024, type: 'image/png', name: 'logo.png' },
      { size: 1024, type: 'image/webp', name: 'brand-logo.webp' },
      { size: 1024, type: 'image/x-icon', name: 'favicon.ico' },
    ];

    for (const file of validFiles) {
      expect(AdminUploadSchema.safeParse({ file }).success).toBe(true);
    }
  });

  it('rejects SVG files and MIME/extension mismatches with updated format copy', () => {
    const svgResult = AdminUploadSchema.safeParse({
      file: { size: 512, type: 'image/svg+xml', name: 'logo.svg' },
    });
    expect(svgResult.success).toBe(false);
    if (!svgResult.success) {
      expect(svgResult.error.issues[0].message).toBe(
        'Invalid file format. Only JPG, PNG, WebP, and ICO are supported'
      );
    }

    const mismatchResult = AdminUploadSchema.safeParse({
      file: { size: 512, type: 'image/webp', name: 'logo.png' },
    });
    expect(mismatchResult.success).toBe(false);
    if (!mismatchResult.success) {
      expect(mismatchResult.error.issues[0].message).toBe(
        'File extension does not match the declared MIME type'
      );
    }
  });
});

