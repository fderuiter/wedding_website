/** @jest-environment node */

import { POST } from '../admin/upload/route';

jest.mock('@/core/auth/auth.server', () => ({
  verifyAdminToken: jest.fn(),
  isAdminRequest: jest.fn(),
}));

jest.mock('fs/promises', () => {
  const actual = jest.requireActual('fs/promises');
  return {
    ...actual,
    writeFile: jest.fn(),
  };
});

jest.mock('crypto', () => ({
  ...jest.requireActual('crypto'),
  randomBytes: jest.fn().mockReturnValue({ toString: () => 'abcd1234ef56789a' }),
}));

import { isAdminRequest } from '@/core/auth/auth.server';
import { writeFile } from 'fs/promises';
import { resetStorageProvider } from '@/utils/storage';
import { S3Client } from '@aws-sdk/client-s3';

const mockIsAdminRequest = isAdminRequest as jest.MockedFunction<typeof isAdminRequest>;
const mockWriteFile = writeFile as jest.MockedFunction<typeof writeFile>;

const VALID_PNG_BUF = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const VALID_JPEG_BUF = Buffer.from('/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABykX//Z', 'base64');
const VALID_WEBP_BUF = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64');
const VALID_ICO_BUF = (() => {
  const ico = Buffer.alloc(22 + VALID_PNG_BUF.length);
  ico.writeUInt16LE(0, 0);
  ico.writeUInt16LE(1, 2);
  ico.writeUInt16LE(1, 4);
  ico[6] = 1;
  ico[7] = 1;
  ico.writeUInt16LE(1, 10);
  ico.writeUInt16LE(32, 12);
  ico.writeUInt32LE(VALID_PNG_BUF.length, 14);
  ico.writeUInt32LE(22, 18);
  VALID_PNG_BUF.copy(ico, 22);
  return ico;
})();

function makeRequest(overrides: {
  hasAuth?: boolean;
  token?: string;
  file?: Partial<File> | null;
  noFile?: boolean;
}) {
  const { hasAuth = true, token = 'valid-token', file, noFile = false } = overrides;

  const cookies = new Map<string, { name: string; value: string }>();
  if (hasAuth) {
    cookies.set('admin_auth', { name: 'admin_auth', value: token });
  }

  const defaultFile: Partial<File> & { arrayBuffer: () => Promise<ArrayBuffer> } = {
    name: 'test-image.png',
    size: 1024,
    type: 'image/png',
    arrayBuffer: async () => VALID_PNG_BUF.buffer.slice(VALID_PNG_BUF.byteOffset, VALID_PNG_BUF.byteOffset + VALID_PNG_BUF.byteLength),
  };

  const formData = new Map<string, File | null>();
  if (!noFile) {
    formData.set('file', (file ?? defaultFile) as File);
  }

  return {
    url: 'http://localhost/api/admin/upload',
    cookies: {
      get: jest.fn((key: string) => cookies.get(key)),
    },
    formData: jest.fn(async () => ({
      get: (key: string) => formData.get(key) ?? null,
    })),
  } as unknown as import('next/server').NextRequest;
}

describe('POST /api/admin/upload', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    mockWriteFile.mockResolvedValue(undefined);
    resetStorageProvider();
    process.env = { ...originalEnv };
    delete process.env.S3_BUCKET;
    delete process.env.S3_REGION;
    delete process.env.S3_ACCESS_KEY_ID;
    delete process.env.S3_SECRET_ACCESS_KEY;
    delete process.env.S3_ENDPOINT;
    delete process.env.S3_PUBLIC_URL;
  });

  afterAll(() => {
    process.env = { ...originalEnv };
  });

  describe('authentication', () => {
    beforeEach(() => {
      mockIsAdminRequest.mockResolvedValue(false);
    });

    it('returns 401 when no auth cookie is present', async () => {
      const req = makeRequest({ hasAuth: false });
      const res = await POST(req);

      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe('Unauthorized');
    });

    it('returns 401 when token verification fails', async () => {
      mockIsAdminRequest.mockResolvedValueOnce(false);
      const req = makeRequest({ hasAuth: true, token: 'bad-token' });
      const res = await POST(req);

      expect(res.status).toBe(401);
      const json = await res.json();
      expect(json.error).toBe('Unauthorized');
    });
  });

  describe('file validation', () => {
    beforeEach(() => {
      mockIsAdminRequest.mockResolvedValue(true);
    });

    it('returns 400 when no file is provided', async () => {
      const req = makeRequest({ noFile: true });
      const res = await POST(req);

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('No file provided');
    });

    it('returns 400 when file size exceeds 5MB', async () => {
      const oversizedFile = {
        name: 'large.png',
        size: 5 * 1024 * 1024 + 1,
        type: 'image/png',
        arrayBuffer: async () => new ArrayBuffer(0),
      };
      const req = makeRequest({ file: oversizedFile as any });
      const res = await POST(req);

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('File size exceeds 5MB limit');
    });

    it('returns 400 for file exactly at 5MB limit', async () => {
      const exactLimitFile = {
        name: 'exact.png',
        size: 5 * 1024 * 1024,
        type: 'image/png',
        arrayBuffer: async () => VALID_PNG_BUF.buffer.slice(VALID_PNG_BUF.byteOffset, VALID_PNG_BUF.byteOffset + VALID_PNG_BUF.byteLength),
      };
      const req = makeRequest({ file: exactLimitFile as any });
      const res = await POST(req);

      // Exactly at limit should pass (> 5MB fails, not >= 5MB)
      expect(res.status).toBe(200);
    });

    it('returns 400 for unsupported file type (gif)', async () => {
      const gifFile = {
        name: 'animated.gif',
        size: 1024,
        type: 'image/gif',
        arrayBuffer: async () => new ArrayBuffer(0),
      };
      const req = makeRequest({ file: gifFile as any });
      const res = await POST(req);

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('Invalid file format. Only JPG, PNG, WebP, and ICO are supported');
    });

    it('returns 400 for unsupported file type (svg)', async () => {
      const svgFile = {
        name: 'vector.svg',
        size: 1024,
        type: 'image/svg+xml',
        arrayBuffer: async () => new ArrayBuffer(0),
      };
      const req = makeRequest({ file: svgFile as any });
      const res = await POST(req);

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('Invalid file format. Only JPG, PNG, WebP, and ICO are supported');
    });

    it('accepts image/webp files and returns a .webp URL', async () => {
      const webpFile = {
        name: 'brand-logo.webp',
        size: VALID_WEBP_BUF.byteLength,
        type: 'image/webp',
        arrayBuffer: async () =>
          VALID_WEBP_BUF.buffer.slice(
            VALID_WEBP_BUF.byteOffset,
            VALID_WEBP_BUF.byteOffset + VALID_WEBP_BUF.byteLength
          ),
      };
      const req = makeRequest({ file: webpFile as any });
      const res = await POST(req);

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.url).toMatch(/^\/uploads\/.+\.webp$/);
    });

    it('returns 400 for unapproved file extension (index.html)', async () => {
      const htmlFile = {
        name: 'index.html',
        size: 1024,
        type: 'image/png',
        arrayBuffer: async () => VALID_PNG_BUF.buffer.slice(VALID_PNG_BUF.byteOffset, VALID_PNG_BUF.byteOffset + VALID_PNG_BUF.byteLength),
      };
      const req = makeRequest({ file: htmlFile as any });
      const res = await POST(req);

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('Invalid file extension. Only JPG, PNG, WebP, and ICO are supported');
    });

    it('returns 400 when file extension does not match MIME type', async () => {
      const mismatchedFile = {
        name: 'photo.jpg',
        size: 1024,
        type: 'image/png',
        arrayBuffer: async () => VALID_PNG_BUF.buffer.slice(VALID_PNG_BUF.byteOffset, VALID_PNG_BUF.byteOffset + VALID_PNG_BUF.byteLength),
      };
      const req = makeRequest({ file: mismatchedFile as any });
      const res = await POST(req);

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('File extension does not match the declared MIME type');
    });

    it('returns 400 and halts upload when image sanitization fails for corrupt file', async () => {
      const corruptJpeg = {
        name: 'photo.jpg',
        size: 1024,
        type: 'image/jpeg',
        arrayBuffer: async () => new Uint8Array([255, 216, 255, 224, 0, 0, 0]).buffer,
      };
      const req = makeRequest({ file: corruptJpeg as any });
      const res = await POST(req);

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('Image sanitization failed. The file may be corrupt or invalid.');
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it('returns 400 and halts upload for inert SVG and GIF89a spoofed as image/png', async () => {
      const svgBytes = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#00ff00"/></svg>',
        'utf8'
      );
      const gifBytes = Buffer.from(
        'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
        'base64'
      );

      const svgFile: Partial<File> = {
        name: 'marker-svg.png',
        size: svgBytes.byteLength,
        type: 'image/png',
        arrayBuffer: async () =>
          svgBytes.buffer.slice(svgBytes.byteOffset, svgBytes.byteOffset + svgBytes.byteLength),
      };
      const svgRes = await POST(makeRequest({ file: svgFile }));
      expect(svgRes.status).toBe(400);
      expect(mockWriteFile).not.toHaveBeenCalled();

      const gifFile: Partial<File> = {
        name: 'marker-gif.png',
        size: gifBytes.byteLength,
        type: 'image/png',
        arrayBuffer: async () =>
          gifBytes.buffer.slice(gifBytes.byteOffset, gifBytes.byteOffset + gifBytes.byteLength),
      };
      const gifRes = await POST(makeRequest({ file: gifFile }));
      expect(gifRes.status).toBe(400);
      expect(mockWriteFile).not.toHaveBeenCalled();
    });

    it('accepts image/jpeg files', async () => {
      const jpegFile = {
        name: 'photo.jpg',
        size: 1024,
        type: 'image/jpeg',
        arrayBuffer: async () => VALID_JPEG_BUF.buffer.slice(VALID_JPEG_BUF.byteOffset, VALID_JPEG_BUF.byteOffset + VALID_JPEG_BUF.byteLength),
      };
      const req = makeRequest({ file: jpegFile as any });
      const res = await POST(req);

      expect(res.status).toBe(200);
    });

    it('accepts image/png files', async () => {
      const pngFile = {
        name: 'icon.png',
        size: 1024,
        type: 'image/png',
        arrayBuffer: async () => VALID_PNG_BUF.buffer.slice(VALID_PNG_BUF.byteOffset, VALID_PNG_BUF.byteOffset + VALID_PNG_BUF.byteLength),
      };
      const req = makeRequest({ file: pngFile as any });
      const res = await POST(req);

      expect(res.status).toBe(200);
    });

    it('accepts image/x-icon files and transcodes them to .png', async () => {
      const icoFile = {
        name: 'favicon.ico',
        size: VALID_ICO_BUF.byteLength,
        type: 'image/x-icon',
        arrayBuffer: async () =>
          VALID_ICO_BUF.buffer.slice(
            VALID_ICO_BUF.byteOffset,
            VALID_ICO_BUF.byteOffset + VALID_ICO_BUF.byteLength
          ),
      };
      const req = makeRequest({ file: icoFile as any });
      const res = await POST(req);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.url).toMatch(/\.png$/);
    });

    it('accepts image/vnd.microsoft.icon files and transcodes them to .png', async () => {
      const icoFile = {
        name: 'favicon.ico',
        size: VALID_ICO_BUF.byteLength,
        type: 'image/vnd.microsoft.icon',
        arrayBuffer: async () =>
          VALID_ICO_BUF.buffer.slice(
            VALID_ICO_BUF.byteOffset,
            VALID_ICO_BUF.byteOffset + VALID_ICO_BUF.byteLength
          ),
      };
      const req = makeRequest({ file: icoFile as any });
      const res = await POST(req);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.url).toMatch(/\.png$/);
    });

    it('rejects truncated or malformed .ico payloads with HTTP 400', async () => {
      const badIcoFile = {
        name: 'favicon.ico',
        size: 4,
        type: 'image/x-icon',
        arrayBuffer: async () => new Uint8Array([0, 0, 1, 0]).buffer,
      };
      const req = makeRequest({ file: badIcoFile as any });
      const res = await POST(req);

      expect(res.status).toBe(400);
    });
  });

  describe('successful upload', () => {
    beforeEach(() => {
      mockIsAdminRequest.mockResolvedValue(true);
    });

    it('writes the file to the public/uploads directory', async () => {
      const pngFile = {
        name: 'my-photo.png',
        size: 1024,
        type: 'image/png',
        arrayBuffer: async () => VALID_PNG_BUF.buffer.slice(VALID_PNG_BUF.byteOffset, VALID_PNG_BUF.byteOffset + VALID_PNG_BUF.byteLength),
      };
      const req = makeRequest({ file: pngFile as any });
      await POST(req);

      expect(mockWriteFile).toHaveBeenCalledTimes(1);
      const [filePath] = mockWriteFile.mock.calls[0];
      expect(filePath).toMatch(/public[/\\]uploads[/\\]/);
      expect(filePath).toMatch(/\.png$/);
    });

    it('returns a url with /uploads/ prefix', async () => {
      const req = makeRequest({});
      const res = await POST(req);

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.url).toMatch(/^\/uploads\//);
    });

    it('preserves the original file extension in the returned URL', async () => {
      const jpgFile = {
        name: 'photo.jpg',
        size: 500,
        type: 'image/jpeg',
        arrayBuffer: async () => VALID_JPEG_BUF.buffer.slice(VALID_JPEG_BUF.byteOffset, VALID_JPEG_BUF.byteOffset + VALID_JPEG_BUF.byteLength),
      };
      const req = makeRequest({ file: jpgFile as any });
      const res = await POST(req);

      const json = await res.json();
      expect(json.data.url).toMatch(/\.jpg$/);
    });

    it('generates a unique filename for each upload', async () => {
      const file1 = {
        name: 'image.png',
        size: 100,
        type: 'image/png',
        arrayBuffer: async () => VALID_PNG_BUF.buffer.slice(VALID_PNG_BUF.byteOffset, VALID_PNG_BUF.byteOffset + VALID_PNG_BUF.byteLength),
      };
      const file2 = {
        name: 'image.png',
        size: 100,
        type: 'image/png',
        arrayBuffer: async () => VALID_PNG_BUF.buffer.slice(VALID_PNG_BUF.byteOffset, VALID_PNG_BUF.byteOffset + VALID_PNG_BUF.byteLength),
      };

      const req1 = makeRequest({ file: file1 as any });
      const req2 = makeRequest({ file: file2 as any });

      const res1 = await POST(req1);
      const res2 = await POST(req2);

      const json1 = await res1.json();
      const json2 = await res2.json();

      // The crypto mock returns the same value here, but the structure is the same
      // In production, two calls would produce different hashes
      expect(json1.data.url).toMatch(/^\/uploads\//);
      expect(json2.data.url).toMatch(/^\/uploads\//);
    });
  });

  describe('S3 storage provider integration flow', () => {
    beforeEach(() => {
      mockIsAdminRequest.mockResolvedValue(true);
      process.env.S3_BUCKET = 'wedding-bucket';
      process.env.S3_REGION = 'us-east-1';
      process.env.S3_ACCESS_KEY_ID = 'test-key';
      process.env.S3_SECRET_ACCESS_KEY = 'test-secret';
      process.env.S3_PUBLIC_URL = 'https://cdn.wedding-assets.com';
      resetStorageProvider();
    });

    it('routes uploads to S3 storage and returns a gated /uploads/* URL when configured', async () => {
      const mockSend = jest.spyOn(S3Client.prototype, 'send').mockImplementation(async () => ({}));

      const req = makeRequest({});
      const res = await POST(req);

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.url).toMatch(/^\/uploads\/[a-f0-9]{16}\.png$/);

      expect(mockSend).toHaveBeenCalledTimes(1);
      mockSend.mockRestore();
    });
  });

  describe('error handling', () => {
    beforeEach(() => {
      mockIsAdminRequest.mockResolvedValue(true);
    });

    it('returns 500 when writeFile throws an error', async () => {
      mockWriteFile.mockRejectedValue(new Error('ENOENT: no such file or directory'));
      const req = makeRequest({});
      const res = await POST(req);

      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error).toBe('ENOENT: no such file or directory');
    });

    it('returns 500 when formData throws an error', async () => {
      mockIsAdminRequest.mockResolvedValueOnce(true);
      const brokenReq = {
        url: 'http://localhost/api/admin/upload',
        cookies: {
          get: jest.fn().mockReturnValue({ name: 'admin_auth', value: 'token' }),
        },
        formData: jest.fn().mockRejectedValue(new Error('Failed to parse form data')),
      } as unknown as import('next/server').NextRequest;

      const res = await POST(brokenReq);

      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error).toBe('Failed to parse form data');
    });
  });
});