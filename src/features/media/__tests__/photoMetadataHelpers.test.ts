/** @jest-environment node */

import { isManagedStorageAssetUrl } from '../photoMetadataHelpers';

describe('isManagedStorageAssetUrl', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.S3_BUCKET;
    delete process.env.S3_REGION;
    delete process.env.S3_ENDPOINT;
    delete process.env.S3_PUBLIC_URL;
  });

  afterAll(() => {
    process.env = { ...originalEnv };
  });

  it('accepts valid relative /uploads/* and uploads/* paths and rejects bare uploads, non-uploads, data URLs, and traversal paths', () => {
    expect(isManagedStorageAssetUrl('/uploads/photo.jpg')).toBe(true);
    expect(isManagedStorageAssetUrl('uploads/photos/2026/a.png')).toBe(true);
    expect(isManagedStorageAssetUrl('/uploads/photo.jpg?v=1')).toBe(true);

    expect(isManagedStorageAssetUrl(null)).toBe(false);
    expect(isManagedStorageAssetUrl(undefined)).toBe(false);
    expect(isManagedStorageAssetUrl('')).toBe(false);
    expect(isManagedStorageAssetUrl('data:image/png;base64,abc')).toBe(false);
    expect(isManagedStorageAssetUrl('/uploads')).toBe(false);
    expect(isManagedStorageAssetUrl('/uploads/')).toBe(false);
    expect(isManagedStorageAssetUrl('uploads/')).toBe(false);
    expect(isManagedStorageAssetUrl('/uploads-other/photo.jpg')).toBe(false);
    expect(isManagedStorageAssetUrl('/images/placeholder.png')).toBe(false);
    expect(isManagedStorageAssetUrl('/uploads/../secret.txt')).toBe(false);
    expect(isManagedStorageAssetUrl('/uploads/%2e%2e/secret.txt')).toBe(false);
    expect(isManagedStorageAssetUrl('/uploads//photo.jpg')).toBe(false);
  });

  it('rejects third-party /uploads/ URLs when no S3 config or different S3 origins are configured', () => {
    expect(isManagedStorageAssetUrl('https://evil.example.com/uploads/photo.jpg')).toBe(false);

    process.env.S3_BUCKET = 'wedding-bucket';
    process.env.S3_REGION = 'us-east-1';
    process.env.S3_PUBLIC_URL = 'https://cdn.wedding.example.com/';

    expect(isManagedStorageAssetUrl('https://evil.example.com/uploads/photo.jpg')).toBe(false);
    expect(isManagedStorageAssetUrl('https://other-bucket.s3.us-east-1.amazonaws.com/uploads/photo.jpg')).toBe(false);
    expect(isManagedStorageAssetUrl('http://cdn.wedding.example.com/uploads/photo.jpg')).toBe(false);
  });

  it('accepts configured S3_PUBLIC_URL (with base path, trailing slash, and outer quotes), S3_ENDPOINT/bucket, and AWS bucket host strictly under /uploads/', () => {
    process.env.S3_BUCKET = '"wedding-bucket"';
    process.env.S3_REGION = "'us-west-2'";
    process.env.S3_ENDPOINT = '"https://r2.example.com/"';
    process.env.S3_PUBLIC_URL = '"https://cdn.wedding.example.com/assets/"';

    expect(
      isManagedStorageAssetUrl('https://cdn.wedding.example.com/assets/uploads/photos/img.jpg')
    ).toBe(true);
    expect(
      isManagedStorageAssetUrl('https://r2.example.com/wedding-bucket/uploads/photos/img.jpg')
    ).toBe(true);
    expect(
      isManagedStorageAssetUrl('https://wedding-bucket.s3.us-west-2.amazonaws.com/uploads/photos/img.jpg')
    ).toBe(true);

    // Reject non-upload paths, bare uploads, wrong base path, wrong bucket, and traversal
    expect(
      isManagedStorageAssetUrl('https://cdn.wedding.example.com/assets/private/secret.jpg')
    ).toBe(false);
    expect(
      isManagedStorageAssetUrl('https://cdn.wedding.example.com/assets/uploads/')
    ).toBe(false);
    expect(
      isManagedStorageAssetUrl('https://cdn.wedding.example.com/uploads/photos/img.jpg')
    ).toBe(false);
    expect(
      isManagedStorageAssetUrl('https://cdn.wedding.example.com/assets-other/uploads/photos/img.jpg')
    ).toBe(false);
    expect(
      isManagedStorageAssetUrl('https://r2.example.com/other-bucket/uploads/photos/img.jpg')
    ).toBe(false);
    expect(
      isManagedStorageAssetUrl('https://r2.example.com/wedding-bucket/secrets/backup.sql')
    ).toBe(false);
    expect(
      isManagedStorageAssetUrl('https://wedding-bucket.s3.us-west-2.amazonaws.com/secrets/backup.sql')
    ).toBe(false);
    expect(
      isManagedStorageAssetUrl('https://cdn.wedding.example.com/assets/uploads/../secrets/backup.sql')
    ).toBe(false);
  });
});
