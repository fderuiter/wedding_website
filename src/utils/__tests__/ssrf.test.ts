
import {
  parseIPv4ToBigInt,
  parseIPv6ToBigInt,
  validateAndResolveHost,
} from '../ssrf';
import dns from 'dns';

// Mock dns.promises.lookup
jest.mock('dns', () => ({
  promises: {
    lookup: jest.fn(),
  },
}));

describe('parseIPv4ToBigInt & parseIPv6ToBigInt', () => {
  it('parses canonical decimal IPv4 addresses and rejects non-canonical or invalid strings', () => {
    expect(parseIPv4ToBigInt('0.0.0.0')).toBe(BigInt(0));
    expect(parseIPv4ToBigInt('127.0.0.1')).toBe(BigInt(0x7f000001));
    expect(parseIPv4ToBigInt('255.255.255.255')).toBe(BigInt(0xffffffff));

    expect(parseIPv4ToBigInt('')).toBeNull();
    expect(parseIPv4ToBigInt('0177.0.0.1')).toBeNull();
    expect(parseIPv4ToBigInt('0x7f.0.0.1')).toBeNull();
    expect(parseIPv4ToBigInt('256.0.0.1')).toBeNull();
    expect(parseIPv4ToBigInt('127.0.1')).toBeNull();
    expect(parseIPv4ToBigInt('127.0.0.1.2')).toBeNull();
  });

  it('parses compressed, expanded, bracketed, and IPv4-embedded IPv6 literals into 128-bit BigInts', () => {
    expect(parseIPv6ToBigInt('::1')).toBe(BigInt(1));
    expect(parseIPv6ToBigInt('0:0:0:0:0:0:0:1')).toBe(BigInt(1));
    expect(parseIPv6ToBigInt('[0000:0000:0000:0000:0000:0000:0000:0001]')).toBe(BigInt(1));
    expect(parseIPv6ToBigInt('::ffff:127.0.0.1')).toBe(
      parseIPv6ToBigInt('0:0:0:0:0:ffff:7f00:0001')
    );

    expect(parseIPv6ToBigInt('')).toBeNull();
    expect(parseIPv6ToBigInt('fe80::1%eth0')).toBeNull();
    expect(parseIPv6ToBigInt('2001:::1')).toBeNull();
    expect(parseIPv6ToBigInt(':1:2:3:4:5:6:7')).toBeNull();
    expect(parseIPv6ToBigInt('1:2:3:4:5:6:7:')).toBeNull();
    expect(parseIPv6ToBigInt('1:2:3:4:5:6:7:8:9')).toBeNull();
  });
});

describe('validateAndResolveHost CIDR & DNS boundary coverage', () => {
  const mockLookup = dns.promises.lookup as jest.Mock;
  const blockedMessage = 'Blocked: URL resolves to a private or restricted IP address';

  beforeEach(() => {
    mockLookup.mockReset();
  });

  it('rejects hostnames resolving to private IPv4 and IPv6 addresses', async () => {
    for (const [host, resolved] of [
      ['localhost', { address: '127.0.0.1', family: 4 }],
      ['internal-service', { address: '10.0.0.1', family: 4 }],
      ['router', { address: '192.168.1.1', family: 4 }],
      ['metadata', { address: '169.254.169.254', family: 4 }],
      ['localhost-v6', { address: '::1', family: 6 }],
      ['private-v6', { address: 'fc00::1', family: 6 }],
    ] as const) {
      mockLookup.mockResolvedValueOnce(resolved);
      await expect(validateAndResolveHost(host)).rejects.toThrow(blockedMessage);
    }
  });

  it('resolves hostnames returning public IPv4 addresses', async () => {
    mockLookup.mockResolvedValueOnce({ address: '8.8.8.8', family: 4 });
    expect(await validateAndResolveHost('google.com')).toEqual({ address: '8.8.8.8', family: 4 });

    mockLookup.mockResolvedValueOnce({ address: '1.1.1.1', family: 4 });
    expect(await validateAndResolveHost('cloudflare.com')).toEqual({ address: '1.1.1.1', family: 4 });
  });

  it('blocks private, special-purpose, and benchmarking IPv4 addresses with exact CIDR boundaries', async () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.1',
      '192.168.1.1',
      '172.16.0.1',
      '172.31.255.255',
      '169.254.169.254',
      '100.64.0.1',
      '100.127.255.254',
      '192.0.0.1',
      '192.0.2.1',
      '198.18.0.1',
      '198.19.255.254',
      '198.51.100.1',
      '203.0.113.1',
      '0.0.0.0',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
    ]) {
      await expect(validateAndResolveHost(ip)).rejects.toThrow(blockedMessage);
    }

    // Adjacent public CIDR boundary checks
    for (const ip of [
      '8.8.8.8',
      '1.1.1.1',
      '93.184.216.34',
      '100.63.255.254',
      '100.128.0.1',
      '172.15.255.254',
      '172.32.0.1',
      '198.17.255.254',
      '198.20.0.1',
    ]) {
      await expect(validateAndResolveHost(ip)).resolves.toEqual({ address: ip, family: 4 });
    }
    expect(mockLookup).not.toHaveBeenCalled();
  });

  it('blocks private, non-canonical, NAT64, transitional, and benchmarking IPv6 addresses', async () => {
    for (const ip of [
      '::1',
      '[::1]',
      '0:0:0:0:0:0:0:1',
      '0000:0000:0000:0000:0000:0000:0000:0001',
      '::',
      '0:0:0:0:0:0:0:0',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      '[fe80::1]',
      'fe80::1%eth0',
      '::ffff:127.0.0.1',
      '0:0:0:0:0:ffff:127.0.0.1',
      '::ffff:7f00:1',
      '0:0:0:0:0:ffff:169.254.169.254',
      '::ffff:0:a9fe:a9fe',
      '::7f00:1',
      '64:ff9b::1',
      '64:ff9b::a9fe:a9fe',
      '64:ff9b:1::1',
      '2001::1',
      '2001:2::1',
      '2001:db8::1',
      '2002:7f00:1::',
      '2002:5db8:d822::1',
      'ff02::1',
    ]) {
      await expect(validateAndResolveHost(ip)).rejects.toThrow(blockedMessage);
    }

    await expect(validateAndResolveHost('2606:4700:4700::1111')).resolves.toEqual({
      address: '2606:4700:4700::1111',
      family: 6,
    });
    await expect(validateAndResolveHost('[2606:4700:4700::1111]')).resolves.toEqual({
      address: '2606:4700:4700::1111',
      family: 6,
    });
    await expect(
      validateAndResolveHost('2001:4860:4860:0000:0000:0000:0000:8888')
    ).resolves.toEqual({
      address: '2001:4860:4860::8888',
      family: 6,
    });
    expect(mockLookup).not.toHaveBeenCalled();
  });
});

describe('validateAndResolveHost', () => {
  const mockLookup = dns.promises.lookup as jest.Mock;

  beforeEach(() => {
    mockLookup.mockReset();
  });

  it('validates canonical and non-canonical IP literals directly without DNS lookup', async () => {
    for (const blockedLiteral of [
      '127.0.0.1',
      '127.0.0.1.',
      '0177.0.0.1',
      '0x7f000001',
      '2130706433',
      '198.18.0.1',
      '[::1]',
      '[0:0:0:0:0:0:0:1]',
      '[0:0:0:0:0:ffff:127.0.0.1]',
      '[0:0:0:0:0:ffff:169.254.169.254]',
      '[64:ff9b::a9fe:a9fe]',
      '[::7f00:1]',
      '[2002:7f00:1::]',
      '[2001::1]',
      '[2001:2::1]',
      '[fe80::1%eth0]',
    ]) {
      await expect(validateAndResolveHost(blockedLiteral)).rejects.toThrow(
        'Blocked: URL resolves to a private or restricted IP address'
      );
    }
    expect(mockLookup).not.toHaveBeenCalled();

    const publicV4 = await validateAndResolveHost('93.184.216.34');
    expect(publicV4).toEqual({ address: '93.184.216.34', family: 4 });

    const trailingDotPublicV4 = await validateAndResolveHost('93.184.216.34.');
    expect(trailingDotPublicV4).toEqual({ address: '93.184.216.34', family: 4 });

    const publicV6 = await validateAndResolveHost('[2606:4700:4700::1111]');
    expect(publicV6).toEqual({ address: '2606:4700:4700::1111', family: 6 });

    const expandedPublicV6 = await validateAndResolveHost(
      '[2001:4860:4860:0000:0000:0000:0000:8888]'
    );
    expect(expandedPublicV6).toEqual({ address: '2001:4860:4860::8888', family: 6 });
    expect(mockLookup).not.toHaveBeenCalled();
  });

  it('resolves hostnames and returns the first public address', async () => {
    mockLookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '93.184.216.35', family: 4 },
    ]);

    const result = await validateAndResolveHost('example.com');
    expect(result).toEqual({ address: '93.184.216.34', family: 4 });
  });

  it('rejects hostnames if any resolved record is private (including non-canonical IPv6 AAAA records)', async () => {
    mockLookup.mockResolvedValue([
      { address: '93.184.216.34', family: 4 },
      { address: '0:0:0:0:0:ffff:169.254.169.254', family: 6 },
    ]);

    await expect(validateAndResolveHost('mixed.example.com')).rejects.toThrow(
      'Blocked: URL resolves to a private or restricted IP address'
    );
  });

  it('rejects hostnames when DNS lookup fails', async () => {
    mockLookup.mockRejectedValue(new Error('ENOTFOUND'));

    await expect(validateAndResolveHost('unresolvable.test')).rejects.toThrow(
      'Blocked: URL resolves to a private or restricted IP address'
    );
  });
});
