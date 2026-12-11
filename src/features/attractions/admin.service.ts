import { BaseService } from '@/core/infrastructure/service';
import { BaseRepository } from '@/core/infrastructure/repository';
import { handleMediaFields } from '@/features/admin';
import { getAppConfig } from '@/lib/config';
import { geocodeBestMatch } from '@/lib/geocoding';
import { hasValidCoordinates, isNonPlaceholderVenueText } from '@/utils/maps';
import { parseHotelCutoffDate } from '@/utils/hotelCutoff';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { AttractionInputSchema, AttractionDTO } from './schemas';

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

async function mapAttractionData(
  data: any,
  client?: any,
  author?: string,
  existing?: Partial<AttractionDTO> | null,
): Promise<any> {
  const mapped = await handleMediaFields(data, 'imageId', 'imageUrl', 'imageAlt', 'imageDecorative', client, author);

  if (mapped && typeof mapped === 'object') {
    const effectiveLat = mapped.latitude !== undefined ? mapped.latitude : existing?.latitude;
    const effectiveLng = mapped.longitude !== undefined ? mapped.longitude : existing?.longitude;
    const incomingHasValidCoords = hasValidCoordinates(effectiveLat, effectiveLng);

    const nameChanged = Boolean(
      existing &&
        typeof mapped.name === 'string' &&
        mapped.name.trim() !== (existing.name ?? '').trim(),
    );
    const directionsChanged = Boolean(
      existing &&
        typeof mapped.directions === 'string' &&
        mapped.directions.trim() !== (existing.directions ?? '').trim(),
    );
    const addressChanged = nameChanged || directionsChanged;
    const coordsExplicitlyChanged = Boolean(
      existing &&
        incomingHasValidCoords &&
        mapped.latitude !== undefined &&
        mapped.longitude !== undefined &&
        (mapped.latitude !== existing.latitude || mapped.longitude !== existing.longitude),
    );

    const shouldGeocode =
      (mapped.latitude !== undefined &&
        mapped.longitude !== undefined &&
        !incomingHasValidCoords) ||
      (addressChanged && !coordsExplicitlyChanged);

    if (shouldGeocode) {
      const effectiveName = typeof mapped.name === 'string' ? mapped.name : (existing?.name ?? '');
      const rawDirections =
        typeof mapped.directions === 'string'
          ? mapped.directions.trim()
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

      if (match) {
        mapped.latitude = match.latitude;
        mapped.longitude = match.longitude;
      } else {
        mapped.latitude = 0;
        mapped.longitude = 0;
      }
    }
  }

  return mapped;
}

export class AttractionAdminService extends BaseService<AttractionDTO> {
  static ENTITY_KEY = 'attractions';

  protected override reorderColumn = null;
  
  protected defaultQueryArgs = {
    include: { image: true }
  };
    
  constructor() {
    super(new BaseRepository<AttractionDTO>('attraction'), 'Attraction', AttractionInputSchema);
  }

  protected async preSave(data: any, client?: any, author?: string): Promise<any> {
    return await mapAttractionData(data, client, author);
  }

  override async create(data: any, author: string = 'Admin'): Promise<AttractionDTO> {
    const record = await super.create(data, author);
    if (record?.imageId || hasImageBindingInput(data)) {
      invalidatePhotoPollSnapshotCache();
    }
    return record;
  }

  override async update(id: string, data: any, author: string = 'Admin'): Promise<AttractionDTO> {
    let previousImageId: string | null | undefined;
    const record = await this.repo.transaction(async (txRepo) => {
      const existing =
        typeof txRepo.findUnique === 'function'
          ? await txRepo.findUnique(id)
          : typeof this.repo.findUnique === 'function'
            ? await this.repo.findUnique(id)
            : null;
      previousImageId = existing?.imageId;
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
      await this.validate(updatePayload, txRepo.client);
      const processedData = await mapAttractionData(updatePayload, txRepo.client, author, existing);
      const updated = await txRepo.update(id, processedData);
      await this.createSnapshot(updated.id, updated, author, txRepo.client);
      return updated;
    });
    if (hasImageBindingInput(data) || record?.imageId !== previousImageId) {
      invalidatePhotoPollSnapshotCache();
    }
    return record;
  }

  override async updateBatch(ids: string[], data: any, author: string = 'Admin'): Promise<AttractionDTO[]> {
    const records = await super.updateBatch(ids, data, author);
    if (hasImageBindingInput(data)) {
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
