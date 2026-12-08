import { AttractionAdminService } from '../admin.service';
import { geocodeBestMatch } from '@/lib/geocoding';
import { getAppConfig } from '@/lib/config';

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockFindUnique = jest.fn();

jest.mock('@/core/infrastructure/repository', () => ({
  BaseRepository: jest.fn().mockImplementation(() => ({
    create: (...args: unknown[]) => mockCreate(...args),
    update: (...args: unknown[]) => mockUpdate(...args),
    findUnique: (...args: unknown[]) => mockFindUnique(...args),
    transaction: async (fn: (txRepo: unknown) => Promise<unknown>) =>
      fn({
        client: {
          snapshotVersion: {
            create: jest.fn(),
            findMany: jest.fn().mockResolvedValue([]),
            deleteMany: jest.fn(),
          },
        },
        create: (...args: unknown[]) => mockCreate(...args),
        update: (...args: unknown[]) => mockUpdate(...args),
        findUnique: (...args: unknown[]) => mockFindUnique(...args),
      }),
  })),
}));

jest.mock('@/features/admin', () => ({
  handleMediaFields: jest.fn(async (data: unknown) => ({ ...(data as Record<string, unknown>) })),
}));

jest.mock('@/lib/geocoding', () => ({
  geocodeBestMatch: jest.fn(),
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

const mockGeocodeBestMatch = geocodeBestMatch as jest.MockedFunction<typeof geocodeBestMatch>;
const mockGetAppConfig = getAppConfig as jest.MockedFunction<typeof getAppConfig>;

describe('AttractionAdminService auto-geocoding', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetAppConfig.mockResolvedValue({
      venueCity: 'Chicago',
      venueState: 'IL',
    } as any);
    mockCreate.mockImplementation(async (data: any) => ({
      id: 'attr-created',
      ...data,
    }));
    mockUpdate.mockImplementation(async (id: string, data: any) => ({
      id,
      ...data,
    }));
  });

  it('auto-geocodes non-placeholder name and street directions when coordinates are (0, 0)', async () => {
    mockGeocodeBestMatch.mockResolvedValue({
      displayName: 'The Drake Hotel, 140 E Walton Pl, Chicago, IL 60611, USA',
      name: 'The Drake Hotel',
      streetAddress: '140 E Walton Pl',
      city: 'Chicago',
      state: 'IL',
      zip: '60611',
      country: 'USA',
      latitude: 41.8998,
      longitude: -87.6233,
    });

    const service = new AttractionAdminService();
    await service.create({
      name: 'The Drake Hotel',
      description: 'Historic lakeside hotel',
      category: 'hotel',
      directions: '140 E Walton Pl, Chicago, IL',
      latitude: 0,
      longitude: 0,
      isVisible: true,
    });

    expect(mockGeocodeBestMatch).toHaveBeenCalledWith([
      'The Drake Hotel',
      '140 E Walton Pl, Chicago, IL',
    ]);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'The Drake Hotel',
        latitude: 41.8998,
        longitude: -87.6233,
      })
    );
  });

  it('preserves explicit non-zero coordinates without invoking geocodeBestMatch', async () => {
    mockFindUnique.mockResolvedValueOnce(null);
    const service = new AttractionAdminService();
    await service.update('attr-existing', {
      name: 'Millennium Park',
      description: 'Iconic downtown park',
      category: 'activity',
      latitude: 41.8826,
      longitude: -87.6226,
      isVisible: true,
    });

    expect(mockGeocodeBestMatch).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith(
      'attr-existing',
      expect.objectContaining({
        latitude: 41.8826,
        longitude: -87.6226,
      })
    );
  });

  it('re-geocodes when attraction directions change without manual coordinate edits', async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: 'attr-1',
      name: 'The Drake Hotel',
      directions: '140 E Walton Pl, Chicago, IL',
      latitude: 41.8998,
      longitude: -87.6233,
    });
    mockGeocodeBestMatch.mockResolvedValueOnce({
      displayName: 'The Langham, 330 N Wabash Ave, Chicago, IL 60611, USA',
      name: 'The Langham',
      streetAddress: '330 N Wabash Ave',
      city: 'Chicago',
      state: 'IL',
      zip: '60611',
      country: 'USA',
      latitude: 41.8886,
      longitude: -87.6276,
    });

    const service = new AttractionAdminService();
    await service.update('attr-1', {
      name: 'The Langham',
      description: 'Riverside hotel',
      category: 'hotel',
      directions: '330 N Wabash Ave, Chicago, IL',
      // Stale previous coordinates submitted unchanged
      latitude: 41.8998,
      longitude: -87.6233,
      isVisible: true,
    });

    expect(mockGeocodeBestMatch).toHaveBeenCalledWith([
      'The Langham',
      '330 N Wabash Ave, Chicago, IL',
    ]);
    expect(mockUpdate).toHaveBeenCalledWith(
      'attr-1',
      expect.objectContaining({
        latitude: 41.8886,
        longitude: -87.6276,
      })
    );
  });

  it('resets coordinates to (0, 0) when re-geocoding an edited attraction finds no match', async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: 'attr-2',
      name: 'Old Museum',
      directions: '100 Old Ave, Chicago, IL',
      latitude: 41.8796,
      longitude: -87.6237,
    });
    mockGeocodeBestMatch.mockResolvedValueOnce(null);

    const service = new AttractionAdminService();
    await service.update('attr-2', {
      name: 'Unmapped Secret Spot',
      description: 'Hidden gem',
      category: 'activity',
      directions: '999 Nowhere Rd, Chicago, IL',
      latitude: 41.8796,
      longitude: -87.6237,
      isVisible: true,
    });

    expect(mockGeocodeBestMatch).toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith(
      'attr-2',
      expect.objectContaining({
        latitude: 0,
        longitude: 0,
      })
    );
  });

  it('allows updating other fields when an unparseable legacy cutoffDate is unchanged', async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: 'attr-legacy',
      name: 'Oceanview Palms Resort & Spa',
      directions: '100 Ocean Blvd',
      latitude: 44.97,
      longitude: -93.289,
      cutoffDate: 'TBD',
    });

    const service = new AttractionAdminService();
    await service.update('attr-legacy', {
      name: 'Oceanview Palms Resort & Spa',
      description: 'Updated description',
      category: 'Stay',
      directions: '100 Ocean Blvd',
      latitude: 44.97,
      longitude: -93.289,
      isVisible: true,
      roomRate: '$240/night',
      cutoffDate: 'TBD',
    });

    expect(mockUpdate).toHaveBeenCalledTimes(1);
    const [, updatePayload] = mockUpdate.mock.calls[0];
    expect(updatePayload).toEqual(
      expect.objectContaining({
        description: 'Updated description',
        roomRate: '$240/night',
      })
    );
    expect(updatePayload).not.toHaveProperty('cutoffDate');
  });

  it('allows clearing or replacing an unparseable legacy cutoffDate with a valid date', async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: 'attr-legacy',
      name: 'Oceanview Palms Resort & Spa',
      directions: '100 Ocean Blvd',
      latitude: 44.97,
      longitude: -93.289,
      cutoffDate: 'TBD',
    });

    const service = new AttractionAdminService();
    await service.update('attr-legacy', {
      name: 'Oceanview Palms Resort & Spa',
      cutoffDate: '',
    });

    expect(mockUpdate).toHaveBeenCalledWith(
      'attr-legacy',
      expect.objectContaining({ cutoffDate: '' })
    );

    mockFindUnique.mockResolvedValueOnce({
      id: 'attr-legacy',
      name: 'Oceanview Palms Resort & Spa',
      directions: '100 Ocean Blvd',
      latitude: 44.97,
      longitude: -93.289,
      cutoffDate: 'TBD',
    });

    await service.update('attr-legacy', {
      name: 'Oceanview Palms Resort & Spa',
      cutoffDate: '2026-10-15',
    });

    expect(mockUpdate).toHaveBeenLastCalledWith(
      'attr-legacy',
      expect.objectContaining({ cutoffDate: '2026-10-15' })
    );
  });

  it('rejects modified unparseable strings or newly entered invalid cutoff dates during update', async () => {
    mockFindUnique.mockResolvedValueOnce({
      id: 'attr-legacy',
      name: 'Oceanview Palms Resort & Spa',
      cutoffDate: 'TBD',
    });

    const service = new AttractionAdminService();
    await expect(
      service.update('attr-legacy', {
        name: 'Oceanview Palms Resort & Spa',
        cutoffDate: 'Still TBD',
      })
    ).rejects.toThrow(/Validation Error/);

    mockFindUnique.mockResolvedValueOnce({
      id: 'attr-legacy',
      name: 'Oceanview Palms Resort & Spa',
      cutoffDate: 'TBD',
    });

    await expect(
      service.update('attr-legacy', {
        name: 'Oceanview Palms Resort & Spa',
        cutoffDate: '2026-02-31',
      })
    ).rejects.toThrow(/Validation Error/);

    expect(mockUpdate).not.toHaveBeenCalled();
  });
});
