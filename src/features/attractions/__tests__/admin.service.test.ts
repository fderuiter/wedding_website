import { AttractionAdminService } from '../admin.service';
import { geocodeBestMatch } from '@/lib/geocoding';
import { getAppConfig } from '@/lib/config';

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockFindUnique = jest.fn();
const mockUpdateManyAndReturn = jest.fn();
const mockTransaction = jest.fn();

const createDefaultTxRepo = () => ({
  client: {
    snapshotVersion: {
      create: jest.fn(),
      createMany: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
    },
  },
  create: (...args: unknown[]) => mockCreate(...args),
  update: (...args: unknown[]) => mockUpdate(...args),
  findUnique: (...args: unknown[]) => mockFindUnique(...args),
  updateManyAndReturn: (...args: unknown[]) => mockUpdateManyAndReturn(...args),
});

jest.mock('@/core/infrastructure/repository', () => ({
  BaseRepository: jest.fn().mockImplementation(() => ({
    create: (...args: unknown[]) => mockCreate(...args),
    update: (...args: unknown[]) => mockUpdate(...args),
    findUnique: (...args: unknown[]) => mockFindUnique(...args),
    transaction: (fn: (txRepo: unknown) => Promise<unknown>) => mockTransaction(fn),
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
    mockUpdateManyAndReturn.mockImplementation(async ({ where, data }: any) =>
      (where?.id?.in ?? []).map((id: string) => ({
        id,
        ...data,
      }))
    );
    mockTransaction.mockImplementation(async (fn: (txRepo: unknown) => Promise<unknown>) =>
      fn(createDefaultTxRepo())
    );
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
      expect.objectContaining({ cutoffDate: null })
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

  describe('transaction boundaries', () => {
    const mockGeocodedResult = {
      displayName: 'The Drake Hotel, 140 E Walton Pl, Chicago, IL 60611, USA',
      name: 'The Drake Hotel',
      streetAddress: '140 E Walton Pl',
      city: 'Chicago',
      state: 'IL',
      zip: '60611',
      country: 'USA',
      latitude: 41.8998,
      longitude: -87.6233,
    };

    it('finishes geocodeBestMatch before starting repo.transaction on create without mutating input', async () => {
      const events: string[] = [];
      mockGeocodeBestMatch.mockImplementationOnce(async () => {
        events.push('geocode:start');
        await new Promise((resolve) => setTimeout(resolve, 25));
        events.push('geocode:end');
        return mockGeocodedResult;
      });
      mockTransaction.mockImplementationOnce(async (fn: (txRepo: unknown) => Promise<unknown>) => {
        events.push('tx:start');
        const result = await fn(createDefaultTxRepo());
        events.push('tx:end');
        return result;
      });

      const input = {
        name: 'The Drake Hotel',
        description: 'Historic lakeside hotel',
        category: 'hotel',
        directions: '140 E Walton Pl, Chicago, IL',
        latitude: 0,
        longitude: 0,
        isVisible: true,
      };

      const service = new AttractionAdminService();
      await service.create(input);

      expect(events).toEqual(['geocode:start', 'geocode:end', 'tx:start', 'tx:end']);
      expect(input.latitude).toBe(0);
      expect(input.longitude).toBe(0);
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          latitude: 41.8998,
          longitude: -87.6233,
        })
      );
    });

    it('reads existing row and finishes geocodeBestMatch before starting repo.transaction on update', async () => {
      const events: string[] = [];
      mockFindUnique.mockImplementationOnce(async () => {
        events.push('findUnique');
        return {
          id: 'attr-1',
          name: 'The Drake Hotel',
          directions: '140 E Walton Pl, Chicago, IL',
          latitude: 41.8998,
          longitude: -87.6233,
        };
      });
      mockGeocodeBestMatch.mockImplementationOnce(async () => {
        events.push('geocode:start');
        await new Promise((resolve) => setTimeout(resolve, 25));
        events.push('geocode:end');
        return {
          ...mockGeocodedResult,
          name: 'The Langham',
          latitude: 41.8886,
          longitude: -87.6276,
        };
      });
      mockTransaction.mockImplementationOnce(async (fn: (txRepo: unknown) => Promise<unknown>) => {
        events.push('tx:start');
        const result = await fn(createDefaultTxRepo());
        events.push('tx:end');
        return result;
      });

      const input = {
        name: 'The Langham',
        description: 'Riverside hotel',
        category: 'hotel',
        directions: '330 N Wabash Ave, Chicago, IL',
        latitude: 41.8998,
        longitude: -87.6233,
        isVisible: true,
      };

      const service = new AttractionAdminService();
      await service.update('attr-1', input);

      expect(events).toEqual(['findUnique', 'geocode:start', 'geocode:end', 'tx:start', 'tx:end']);
      expect(input.latitude).toBe(41.8998);
      expect(input.longitude).toBe(-87.6233);
      expect(mockUpdate).toHaveBeenCalledWith(
        'attr-1',
        expect.objectContaining({
          latitude: 41.8886,
          longitude: -87.6276,
        })
      );
    });

    it('finishes geocodeBestMatch before starting repo.transaction on updateBatch without mutating input', async () => {
      const events: string[] = [];
      mockGeocodeBestMatch.mockImplementationOnce(async () => {
        events.push('geocode:start');
        await new Promise((resolve) => setTimeout(resolve, 25));
        events.push('geocode:end');
        return mockGeocodedResult;
      });
      mockTransaction.mockImplementationOnce(async (fn: (txRepo: unknown) => Promise<unknown>) => {
        events.push('tx:start');
        const result = await fn(createDefaultTxRepo());
        events.push('tx:end');
        return result;
      });

      const input = {
        name: 'The Drake Hotel',
        directions: '140 E Walton Pl, Chicago, IL',
        latitude: 0,
        longitude: 0,
      };

      const service = new AttractionAdminService();
      const records = await service.updateBatch(['attr-1', 'attr-2'], input);

      expect(events).toEqual(['geocode:start', 'geocode:end', 'tx:start', 'tx:end']);
      expect(input.latitude).toBe(0);
      expect(input.longitude).toBe(0);
      expect(mockUpdateManyAndReturn).toHaveBeenCalledWith({
        where: { id: { in: ['attr-1', 'attr-2'] } },
        data: expect.objectContaining({
          latitude: 41.8998,
          longitude: -87.6233,
        }),
      });
      expect(records).toHaveLength(2);
    });

    it('skips geocoding and transactions when create, update, or updateBatch payloads are invalid', async () => {
      const service = new AttractionAdminService();

      await expect(
        service.create({
          name: 'Bad URL Hotel',
          website: 'javascript:alert(1)',
          directions: '140 E Walton Pl, Chicago, IL',
          latitude: 0,
          longitude: 0,
        })
      ).rejects.toThrow(/Validation Error/);

      mockFindUnique.mockResolvedValueOnce({
        id: 'attr-1',
        name: 'Old Name',
        directions: '100 Old St',
        latitude: 41.89,
        longitude: -87.62,
      });
      await expect(
        service.update('attr-1', {
          name: 'New Name',
          website: 'javascript:alert(1)',
          directions: '200 New St',
          latitude: 41.89,
          longitude: -87.62,
        })
      ).rejects.toThrow(/Validation Error/);

      await expect(
        service.updateBatch(['attr-1'], {
          name: 'Bad Batch Hotel',
          website: 'javascript:alert(1)',
          directions: '140 E Walton Pl, Chicago, IL',
          latitude: 0,
          longitude: 0,
        })
      ).rejects.toThrow(/Validation Error/);

      expect(mockGeocodeBestMatch).not.toHaveBeenCalled();
      expect(mockTransaction).not.toHaveBeenCalled();
    });

    it('skips geocoding and transactions when updateBatch ids are empty or exceed the 100-item limit', async () => {
      const service = new AttractionAdminService();
      const validPayload = {
        name: 'The Drake Hotel',
        directions: '140 E Walton Pl, Chicago, IL',
        latitude: 0,
        longitude: 0,
      };

      await expect(service.updateBatch([], validPayload)).rejects.toThrow(
        'Validation Error: At least one ID is required.'
      );

      const tooManyIds = Array.from({ length: 101 }, (_, index) => `attr-${index}`);
      await expect(service.updateBatch(tooManyIds, validPayload)).rejects.toThrow(
        'Validation Error: Maximum of 100 items allowed per batch request.'
      );

      expect(mockGeocodeBestMatch).not.toHaveBeenCalled();
      expect(mockTransaction).not.toHaveBeenCalled();
    });
  });
});
