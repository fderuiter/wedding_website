import { BaseService } from '@/core/infrastructure/service';
import { BaseRepository } from '@/core/infrastructure/repository';
import { handleMediaFields } from '@/features/admin';
import { getAppConfig } from '@/lib/config';
import { geocodeBestMatch } from '@/lib/geocoding';
import { hasValidCoordinates, isNonPlaceholderVenueText } from '@/utils/maps';
import { parseHotelCutoffDate } from '@/utils/hotelCutoff';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { AttractionCreateInputSchema, AttractionInputSchema, AttractionDTO } from './schemas';

function hasImageBindingInput(data: any): boolean {
  if (!data || typeof data !== 'object') {
    return false;
  }
  return (
    'imageId' in data ||
    'imageUrl' in data ||
    'imageAlt' in data ||
    'imageDecorative' in data
  );
}

async function resolveAttractionCoordinates(
  data: any,
  existing?: Partial<AttractionDTO> | null,
): Promise<any> {
  if (!data || typeof data !== 'object') {
    return data;
  }

  const effectiveLat = data.latitude !== undefined ? data.latitude : existing?.latitude;
  const effectiveLng = data.longitude !== undefined ? data.longitude : existing?.longitude;
  const incomingHasValidCoords = hasValidCoordinates(effectiveLat, effectiveLng);

  const nameChanged = Boolean(
    existing &&
      typeof data.name === 'string' &&
      data.name.trim() !== (existing.name ?? '').trim(),
  );
  const directionsChanged = Boolean(
    existing &&
      typeof data.directions === 'string' &&
      data.directions.trim() !== (existing.directions ?? '').trim(),
  );
  const addressChanged = nameChanged || directionsChanged;
  const coordsExplicitlyChanged = Boolean(
    existing &&
      incomingHasValidCoords &&
      data.latitude !== undefined &&
      data.longitude !== undefined &&
      (data.latitude !== existing.latitude || data.longitude !== existing.longitude),
  );

  const shouldGeocode =
    (data.latitude !== undefined &&
      data.longitude !== undefined &&
      !incomingHasValidCoords) ||
    (addressChanged && !coordsExplicitlyChanged);

  if (!shouldGeocode) {
    return { ...data };
  }

  const effectiveName = typeof data.name === 'string' ? data.name : (existing?.name ?? '');
  const rawDirections =
    typeof data.directions === 'string'
      ? data.directions.trim()
      : typeof existing?.directions === 'string'
        ? existing.directions.trim()
        : '';
  const isDirectionsText =
    isNonPlaceholderVenueText(rawDirections) &&
    !rawDirections.startsWith('http://') &&
    !rawDirections.startsWith('https://') &&
    !rawDirections.startsWith('//') &&
    !rawDirections.startsWith('/');

  let venueCity = '';
  let venueState = '';
  if (!isDirectionsText && isNonPlaceholderVenueText(effectiveName)) {
    try {
      const config = await getAppConfig();
      venueCity = config.venueCity || '';
      venueState = config.venueState || '';
    } catch {
      // Ignore config lookup errors in isolated contexts
    }
  }

  const match = await geocodeBestMatch(
    isDirectionsText
      ? [effectiveName, rawDirections]
      : [effectiveName, venueCity, venueState]
  );

  return {
    ...data,
    latitude: match ? match.latitude : 0,
    longitude: match ? match.longitude : 0,
  };
}

export class AttractionAdminService extends BaseService<AttractionDTO> {
  static ENTITY_KEY = 'attractions';

  protected override reorderColumn = null;
  
  protected defaultQueryArgs = {
    include: { image: true }
  };
    
  constructor() {
    super(new BaseRepository<AttractionDTO>('attraction'), 'Attraction', {
      createSchema: AttractionCreateInputSchema,
      updateSchema: AttractionInputSchema,
    });
  }

  protected async preSave(data: any, client?: any, author?: string): Promise<any> {
    return await handleMediaFields(data, 'imageId', 'imageUrl', 'imageAlt', 'imageDecorative', client, author);
  }

  override async create(data: any, author: string = 'Admin'): Promise<AttractionDTO> {
    const validated = await this.validate(data, undefined, 'create');
    const dataWithCoordinates = await resolveAttractionCoordinates(validated);
    const record = await super.create(dataWithCoordinates, author);
    if (record?.imageId || hasImageBindingInput(validated)) {
      invalidatePhotoPollSnapshotCache();
    }
    return record;
  }

  override async update(id: string, data: any, author: string = 'Admin'): Promise<AttractionDTO> {
    const existing =
      typeof this.repo.findUnique === 'function'
        ? await this.repo.findUnique(id)
        : null;
    const previousImageId = existing?.imageId;
    let updatePayload = data;
    if (
      data &&
      typeof data === 'object' &&
      typeof data.cutoffDate === 'string' &&
      typeof existing?.cutoffDate === 'string'
    ) {
      const incomingCutoff = data.cutoffDate.trim();
      const existingCutoff = existing.cutoffDate.trim();
      if (
        incomingCutoff &&
        incomingCutoff === existingCutoff &&
        !parseHotelCutoffDate(existingCutoff)
      ) {
        const rest = { ...data };
        delete rest.cutoffDate;
        updatePayload = rest;
      }
    }
    const validated = await this.validate(updatePayload, undefined, 'update');
    const dataWithCoordinates = await resolveAttractionCoordinates(validated, existing);
    const record = await this.repo.transaction(async (txRepo) => {
      const processedData = await this.preSave(dataWithCoordinates, txRepo.client, author);
      const updated = await txRepo.update(id, processedData);
      await this.createSnapshot(updated.id, updated, author, txRepo.client);
      return updated;
    });
    if (hasImageBindingInput(validated) || record?.imageId !== previousImageId) {
      invalidatePhotoPollSnapshotCache();
    }
    return record;
  }

  override async updateBatch(ids: string[], data: any, author: string = 'Admin'): Promise<AttractionDTO[]> {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new Error('Validation Error: At least one ID is required.');
    }
    if (ids.length > 100) {
      throw new Error('Validation Error: Maximum of 100 items allowed per batch request.');
    }
    const validated = await this.validate(data, undefined, 'update');
    if (!this.hasDefinedUpdateKeys(validated)) {
      throw new Error('Validation Error: At least one valid field is required for batch update.');
    }
    const dataWithCoordinates = await resolveAttractionCoordinates(validated);
    const records = await super.updateBatch(ids, dataWithCoordinates, author);
    if (hasImageBindingInput(validated)) {
      invalidatePhotoPollSnapshotCache();
    }
    return records;
  }

  override async delete(id: string, author: string = 'Admin'): Promise<AttractionDTO> {
    const record = await super.delete(id, author);
    if (record?.imageId) {
      invalidatePhotoPollSnapshotCache();
    }
    return record;
  }

  override async deleteBatch(ids: string[], author: string = 'Admin'): Promise<AttractionDTO[]> {
    const records = await super.deleteBatch(ids, author);
    if (records.some((record) => Boolean(record?.imageId))) {
      invalidatePhotoPollSnapshotCache();
    }
    return records;
  }
}
