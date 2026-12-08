import {
  extractQrUrlOriginKey,
  extractUrlOrigin,
  resolveDualOriginQrUrls,
  swapUrlOrigin,
} from '../qrOrigin';

describe('qrOrigin utilities', () => {
  it('extractUrlOrigin returns origin for absolute URLs and empty string for relative or invalid URLs', () => {
    expect(extractUrlOrigin('https://wedding.example.com/photos?qr=abc')).toBe(
      'https://wedding.example.com'
    );
    expect(extractUrlOrigin('http://192.168.1.50:3000/photos')).toBe('http://192.168.1.50:3000');
    expect(extractUrlOrigin('/photos?tab=guest')).toBe('');
    expect(extractUrlOrigin('')).toBe('');
    expect(extractUrlOrigin(undefined)).toBe('');
  });

  it('swapUrlOrigin preserves pathname, query, and hash across origins', () => {
    expect(
      swapUrlOrigin('https://wedding.example.com/photos?qr=signed.token#upload', 'http://192.168.1.50:3000/')
    ).toBe('http://192.168.1.50:3000/photos?qr=signed.token#upload');
    expect(swapUrlOrigin('/photos?qr=abc', 'http://localhost:3000')).toBe(
      'http://localhost:3000/photos?qr=abc'
    );
  });

  it('extractQrUrlOriginKey detects origin and qr-param changes without churning on fresh iat tokens', () => {
    const token1 = extractQrUrlOriginKey('https://wedding.example.com/photos?qr=token-iat-1');
    const token2 = extractQrUrlOriginKey('https://wedding.example.com/photos?qr=token-iat-2');
    const httpHost = extractQrUrlOriginKey('http://192.168.1.50:3000/photos?qr=token-iat-2');
    const unsigned = extractQrUrlOriginKey('https://wedding.example.com/photos?tab=guest');

    expect(token1).toBe(token2);
    expect(token1).not.toBe(httpHost);
    expect(token1).not.toBe(unsigned);
  });

  it('resolveDualOriginQrUrls aligns resolvedActiveUrl with browserOrigin on protocol/host mismatches', () => {
    const resolved = resolveDualOriginQrUrls({
      configuredUploadUrl: 'https://wedding.example.com/photos?qr=signed.v1',
      activeUploadUrl: 'https://wedding.example.com/photos?qr=signed.v1',
      browserOrigin: 'http://192.168.1.50:3000',
    });

    expect(resolved.resolvedConfiguredUrl).toBe('https://wedding.example.com/photos?qr=signed.v1');
    expect(resolved.resolvedActiveUrl).toBe('http://192.168.1.50:3000/photos?qr=signed.v1');
    expect(resolved.configuredOrigin).toBe('https://wedding.example.com');
    expect(resolved.activeOrigin).toBe('http://192.168.1.50:3000');
    expect(resolved.hasOriginMismatch).toBe(true);
  });

  it('resolveDualOriginQrUrls reports no mismatch when origins match', () => {
    const resolved = resolveDualOriginQrUrls({
      configuredUploadUrl: 'http://localhost:3000/photos?qr=signed.v1',
      activeUploadUrl: 'http://localhost:3000/photos?qr=signed.v1',
      browserOrigin: 'http://localhost:3000',
    });

    expect(resolved.hasOriginMismatch).toBe(false);
    expect(resolved.resolvedActiveUrl).toBe('http://localhost:3000/photos?qr=signed.v1');
  });
});
