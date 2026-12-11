/** @jest-environment node */

import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/prisma';
import { geocodeBestMatch } from '@/lib/geocoding';
import { logger } from '@/lib/logger';
import { scheduleVenueCoordinateBackfill } from '../venueCoordinateBackfill';

jest.mock('next/cache', () => ({
  revalidatePath: jest.fn(),
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    appConfig: {
      updateMany: jest.fn(),
    },
  },
}));

jest.mock('@/lib/geocoding', () => ({
  geocodeBestMatch: jest.fn(),
}));

const mockRevalidatePath = revalidatePath as jest.MockedFunction<typeof revalidatePath>;
const mockUpdateMany = prisma.appConfig.updateMany as jest.Mock;
const mockGeocodeBestMatch = geocodeBestMatch as jest.MockedFunction<typeof geocodeBestMatch>;

describe('src/lib/venueCoordinateBackfill', () => {
  const originalStaticExport = process.env.STATIC_EXPORT;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.STATIC_EXPORT;
  });

  afterAll(() => {
    if (originalStaticExport === undefined) {
      delete process.env.STATIC_EXPORT;
    } else {
      process.env.STATIC_EXPORT = originalStaticExport;
    }
  });

  it('persists resolved coordinates when AppConfig still has (0, 0) and revalidates /things-to-do', async () => {
    mockGeocodeBestMatch.mockResolvedValueOnce({
      displayName: 'Austin, TX, USA',
      name: 'Lakeside Pavilion',
      streetAddress: '100 Lake Dr',
      city: 'Austin',
      state: 'TX',
      zip: '78701',
      country: 'USA',
      latitude: 30.2672,
      longitude: -97.7431,
    });
    mockUpdateMany.mockResolvedValueOnce({ count: 1 });

    const task = scheduleVenueCoordinateBackfill({
      configId: 'global',
      venueName: 'Lakeside Pavilion',
      venueAddress: '100 Lake Dr',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
    });

    expect(task).not.toBeNull();
    await task;

    expect(mockGeocodeBestMatch).toHaveBeenCalledWith([
      'Lakeside Pavilion',
      '100 Lake Dr',
      'Austin',
      'TX',
      '78701',
    ]);
    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'global',
        latitude: 0,
        longitude: 0,
      },
      data: {
        latitude: 30.2672,
        longitude: -97.7431,
      },
    });
    expect(mockRevalidatePath).toHaveBeenCalledWith('/things-to-do');
    expect(mockRevalidatePath).toHaveBeenCalledWith('/');
  });

  it('skips revalidation and does not overwrite when an admin already saved valid coordinates', async () => {
    mockGeocodeBestMatch.mockResolvedValueOnce({
      displayName: 'Austin, TX, USA',
      name: 'Lakeside Pavilion',
      streetAddress: '100 Lake Dr',
      city: 'Austin',
      state: 'TX',
      zip: '78701',
      country: 'USA',
      latitude: 30.2672,
      longitude: -97.7431,
    });
    mockUpdateMany.mockResolvedValueOnce({ count: 0 });

    const task = scheduleVenueCoordinateBackfill({
      configId: 'global',
      venueName: 'Lakeside Pavilion',
      venueAddress: '100 Lake Dr',
      venueCity: 'Austin',
      venueState: 'TX',
      venueZip: '78701',
    });

    await task;

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: {
        id: 'global',
        latitude: 0,
        longitude: 0,
      },
      data: {
        latitude: 30.2672,
        longitude: -97.7431,
      },
    });
    expect(mockRevalidatePath).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent background backfill requests for the same config and address', async () => {
    let resolveGeocode!: (value: Awaited<ReturnType<typeof geocodeBestMatch>>) => void;
    mockGeocodeBestMatch.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveGeocode = resolve;
      })
    );
    mockUpdateMany.mockResolvedValueOnce({ count: 1 });

    const first = scheduleVenueCoordinateBackfill({
      configId: 'global',
      venueName: 'Sunset Barn',
      venueCity: 'Napa',
      venueState: 'CA',
    });
    const second = scheduleVenueCoordinateBackfill({
      configId: 'global',
      venueName: '  sunset barn  ',
      venueCity: 'Napa',
      venueState: 'CA',
    });

    expect(first).toBe(second);
    expect(mockGeocodeBestMatch).toHaveBeenCalledTimes(1);

    resolveGeocode({
      displayName: 'Napa, CA, USA',
      name: 'Sunset Barn',
      streetAddress: '',
      city: 'Napa',
      state: 'CA',
      zip: '',
      country: 'USA',
      latitude: 38.2975,
      longitude: -122.2869,
    });

    await Promise.all([first, second]);
    expect(mockUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockRevalidatePath).toHaveBeenCalledTimes(2);
    expect(mockRevalidatePath).toHaveBeenCalledWith('/things-to-do');
    expect(mockRevalidatePath).toHaveBeenCalledWith('/');
  });

  it('logs a warning and resolves cleanly when DB write or revalidatePath fails', async () => {
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});

    mockGeocodeBestMatch.mockResolvedValueOnce({
      displayName: 'Seattle, WA, USA',
      name: 'Botanical Hall',
      streetAddress: '',
      city: 'Seattle',
      state: 'WA',
      zip: '',
      country: 'USA',
      latitude: 47.6062,
      longitude: -122.3321,
    });
    mockUpdateMany.mockRejectedValueOnce(new Error('DB write timeout'));

    await expect(
      scheduleVenueCoordinateBackfill({
        configId: 'global',
        venueName: 'Botanical Hall',
        venueCity: 'Seattle',
        venueState: 'WA',
      })
    ).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalledWith(
      'Background venue coordinate backfill failed:',
      'DB write timeout'
    );

    warnSpy.mockClear();

    mockGeocodeBestMatch.mockResolvedValueOnce({
      displayName: 'Seattle, WA, USA',
      name: 'Botanical Hall',
      streetAddress: '',
      city: 'Seattle',
      state: 'WA',
      zip: '',
      country: 'USA',
      latitude: 47.6062,
      longitude: -122.3321,
    });
    mockUpdateMany.mockResolvedValueOnce({ count: 1 });
    mockRevalidatePath.mockImplementationOnce(() => {
      throw new Error('Static generation store unavailable');
    });

    await expect(
      scheduleVenueCoordinateBackfill({
        configId: 'global',
        venueName: 'Botanical Hall',
        venueCity: 'Seattle',
        venueState: 'WA',
      })
    ).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to revalidate /things-to-do after venue coordinate backfill:',
      'Static generation store unavailable'
    );

    warnSpy.mockRestore();
  });

  it('skips scheduling when STATIC_EXPORT is true or all venue parts are placeholders', () => {
    expect(
      scheduleVenueCoordinateBackfill({
        configId: 'global',
        venueName: 'TBD',
        venueAddress: 'N/A',
        venueCity: '',
      })
    ).toBeNull();

    process.env.STATIC_EXPORT = 'true';
    expect(
      scheduleVenueCoordinateBackfill({
        configId: 'global',
        venueName: 'Lakeside Pavilion',
        venueCity: 'Austin',
      })
    ).toBeNull();
    expect(mockGeocodeBestMatch).not.toHaveBeenCalled();
  });
});
