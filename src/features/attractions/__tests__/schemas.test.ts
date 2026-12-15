import { AttractionSchema } from '../schemas';
import { AttractionAdminService } from '../admin.service';

describe('AttractionSchema', () => {
  it('validates a basic attraction without hotel block fields', () => {
    const validData = {
      id: 'attr-1',
      name: 'Downtown Museum',
      description: 'A great art museum',
      category: 'museum',
      website: 'https://museum.example.com',
      directions: 'https://maps.example.com/directions',
      latitude: 40.7128,
      longitude: -74.006,
      isVisible: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const parsed = AttractionSchema.safeParse(validData);
    expect(parsed.success).toBe(true);
  });

  it('validates an attraction with structured hotel block fields', () => {
    const hotelData = {
      id: 'hotel-1',
      name: 'Grand Hyatt Hotel',
      description: 'Official wedding room block hotel',
      category: 'hotel',
      website: 'https://hyatt.example.com',
      directions: 'https://maps.example.com/hyatt',
      latitude: 40.7128,
      longitude: -74.006,
      isVisible: true,
      promoCode: 'WED2026',
      bookingUrl: 'https://hyatt.example.com/group/WED2026',
      roomRate: '$149/night',
      cutoffDate: '2026-10-15',
      shuttleInfo: 'Shuttle leaves every 30 minutes from main lobby',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const parsed = AttractionSchema.safeParse(hotelData);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.promoCode).toBe('WED2026');
      expect(parsed.data.bookingUrl).toBe('https://hyatt.example.com/group/WED2026');
      expect(parsed.data.roomRate).toBe('$149/night');
      expect(parsed.data.cutoffDate).toBe('2026-10-15');
      expect(parsed.data.shuttleInfo).toBe('Shuttle leaves every 30 minutes from main lobby');
    }
  });

  it('allows null or empty hotel block fields', () => {
    const hotelDataWithNulls = {
      id: 'hotel-2',
      name: 'Boutique Inn',
      description: 'Charming local inn',
      category: 'hotel',
      website: '',
      directions: 'https://maps.example.com/inn',
      latitude: 40.7128,
      longitude: -74.006,
      isVisible: true,
      promoCode: null,
      bookingUrl: '',
      roomRate: null,
      cutoffDate: null,
      shuttleInfo: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const parsed = AttractionSchema.safeParse(hotelDataWithNulls);
    expect(parsed.success).toBe(true);
  });

  it('normalizes blank and legacy readable cutoffDate strings and rejects invalid dates', () => {
    const baseHotel = {
      id: 'hotel-3',
      name: 'Napa Resort',
      description: 'Vineyard resort',
      category: 'hotel',
      website: '',
      directions: '123 Main St',
      latitude: 38.2975,
      longitude: -122.2869,
      isVisible: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const parsedLegacy = AttractionSchema.safeParse({
      ...baseHotel,
      cutoffDate: 'October 15, 2026',
    });
    expect(parsedLegacy.success).toBe(true);
    if (parsedLegacy.success) {
      expect(parsedLegacy.data.cutoffDate).toBe('2026-10-15');
    }

    const parsedEmpty = AttractionSchema.safeParse({
      ...baseHotel,
      cutoffDate: '   ',
    });
    expect(parsedEmpty.success).toBe(true);
    if (parsedEmpty.success) {
      expect(parsedEmpty.data.cutoffDate).toBeNull();
    }

    const parsedInvalid = AttractionSchema.safeParse({
      ...baseHotel,
      cutoffDate: '2026-02-31',
    });
    expect(parsedInvalid.success).toBe(false);

    const parsedUnparseable = AttractionSchema.safeParse({
      ...baseHotel,
      cutoffDate: 'not-a-date',
    });
    expect(parsedUnparseable.success).toBe(false);
  });

  describe('AttractionAdminService Input Validation', () => {
    let adminService: AttractionAdminService;

    beforeEach(() => {
      adminService = new AttractionAdminService();
    });

    it('validates valid attraction input payloads', async () => {
      const validData = {
        name: 'Downtown Museum',
        description: 'A great art museum',
        category: 'museum',
        directions: 'https://maps.example.com',
        latitude: 40.7128,
        longitude: -74.006,
        isVisible: true,
      };
      await expect(adminService['validate'](validData)).resolves.not.toThrow();
    });

    it('rejects invalid attraction input payloads and throws clear validation error', async () => {
      const invalidData = {
        name: 12345,
        website: 'javascript:alert(1)',
      };
      await expect(adminService['validate'](invalidData)).rejects.toThrow(/Validation Error/);
    });

    it('permits unchanged unparseable legacy cutoffDate on update while rejecting modified invalid dates', async () => {
      const mockTxUpdate = jest.fn(async (id: string, payload: Record<string, unknown>) => ({
        id,
        cutoffDate: 'TBD',
        ...payload,
      }));
      const mockTxFindUnique = jest.fn(async () => ({
        id: 'hotel-legacy',
        name: 'Oceanview Palms Resort & Spa',
        directions: '100 Ocean Blvd',
        latitude: 44.97,
        longitude: -93.289,
        cutoffDate: 'TBD',
      }));
      const mockCreateSnapshot = jest
        .spyOn(adminService as unknown as { createSnapshot: () => Promise<void> }, 'createSnapshot')
        .mockResolvedValue(undefined);
      const mockRepoFindUnique = jest
        .spyOn(adminService.repo, 'findUnique')
        .mockImplementation(mockTxFindUnique as never);

      jest.spyOn(adminService.repo, 'transaction').mockImplementation(async (fn: any) =>
        fn({
          client: {
            snapshotVersion: {
              create: jest.fn(),
              findMany: jest.fn().mockResolvedValue([]),
              deleteMany: jest.fn(),
            },
          },
          findUnique: mockTxFindUnique,
          update: mockTxUpdate,
        })
      );

      await expect(
        adminService.update('hotel-legacy', {
          name: 'Oceanview Palms Resort & Spa',
          imageId: 'img-1',
          roomRate: '$240/night',
          cutoffDate: 'TBD',
        })
      ).resolves.toMatchObject({ id: 'hotel-legacy', roomRate: '$240/night' });

      expect(mockTxUpdate).toHaveBeenCalledWith(
        'hotel-legacy',
        expect.not.objectContaining({ cutoffDate: 'TBD' })
      );

      await expect(
        adminService.update('hotel-legacy', {
          name: 'Oceanview Palms Resort & Spa',
          imageId: 'img-1',
          cutoffDate: '2026-02-31',
        })
      ).rejects.toThrow(/Validation Error/);

      mockRepoFindUnique.mockRestore();
      mockCreateSnapshot.mockRestore();
    });
  });
});
