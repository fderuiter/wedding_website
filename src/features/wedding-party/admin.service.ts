import { BaseService } from '@/core/infrastructure/service';
import { BaseRepository } from '@/core/infrastructure/repository';
import { handleMediaFields } from '@/features/admin';
import { WeddingPartyInputSchema } from './schemas';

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
      WeddingPartyInputSchema
    );
  }

  protected async preSave(data: any, client?: any, author?: string): Promise<any> {
    return await handleMediaFields(data, 'photoId', 'photoUrl', 'photoAlt', 'photoDecorative', client, author);
  }
}

