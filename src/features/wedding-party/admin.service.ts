import { BaseService } from '@/core/infrastructure/service';
import { BaseRepository } from '@/core/infrastructure/repository';
import { handleMediaFields } from '@/features/admin';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { WeddingPartyInputSchema, WeddingPartyUpdateInputSchema } from './schemas';

function hasPhotoBindingInput(data: any): boolean {
  if (!data || typeof data !== 'object') {
    return false;
  }
  return (
    'photoId' in data ||
    'photoUrl' in data ||
    'photoAlt' in data ||
    'photoDecorative' in data
  );
}

export class WeddingPartyAdminService extends BaseService<any> {
  static ENTITY_KEY = 'wedding-party';

  protected override reorderColumn = 'order' as const;
  protected override reorderEntityLabel = 'member';

  protected defaultQueryArgs = {
    orderBy: [{ order: 'asc' }],
    include: { photo: true },
  };

  constructor(dbClient?: any) {
    super(
      dbClient
        ? new BaseRepository('weddingPartyMember', dbClient)
        : new BaseRepository('weddingPartyMember'),
      'WeddingPartyMember',
      {
        createSchema: WeddingPartyInputSchema,
        updateSchema: WeddingPartyUpdateInputSchema,
      }
    );
  }

  protected async preSave(data: any, client?: any, author?: string): Promise<any> {
    return await handleMediaFields(data, 'photoId', 'photoUrl', 'photoAlt', 'photoDecorative', client, author);
  }

  override async create(data: any, author: string = 'Admin'): Promise<any> {
    const record = await super.create(data, author);
    if (record?.photoId || hasPhotoBindingInput(data)) {
      invalidatePhotoPollSnapshotCache();
    }
    return record;
  }

  override async update(id: string, data: any, author: string = 'Admin'): Promise<any> {
    const record = await super.update(id, data, author);
    if (hasPhotoBindingInput(data)) {
      invalidatePhotoPollSnapshotCache();
    }
    return record;
  }

  override async updateBatch(ids: string[], data: any, author: string = 'Admin'): Promise<any[]> {
    const records = await super.updateBatch(ids, data, author);
    if (hasPhotoBindingInput(data)) {
      invalidatePhotoPollSnapshotCache();
    }
    return records;
  }

  override async delete(id: string, author: string = 'Admin'): Promise<any> {
    const record = await super.delete(id, author);
    if (record?.photoId) {
      invalidatePhotoPollSnapshotCache();
    }
    return record;
  }

  override async deleteBatch(ids: string[], author: string = 'Admin'): Promise<any[]> {
    const records = await super.deleteBatch(ids, author);
    if (records.some((record) => Boolean(record?.photoId))) {
      invalidatePhotoPollSnapshotCache();
    }
    return records;
  }
}

