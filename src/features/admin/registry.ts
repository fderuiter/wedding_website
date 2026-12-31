import type { ZodType } from 'zod';

interface AdminEntityRegistration {
  service: any;
  createSchema?: ZodType;
  updateSchema?: ZodType;
  allowedOrderByFields?: ReadonlySet<string>;
}

export const ADMIN_ENTITY_ORDER_BY_FIELDS: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  'content-nodes': new Set<string>([
    'id',
    'type',
    'createdAt',
    'updatedAt',
  ]),
  'wedding-party': new Set<string>([
    'id',
    'name',
    'role',
    'bio',
    'side',
    'photoId',
    'link',
    'order',
    'isSample',
    'createdAt',
    'updatedAt',
  ]),
  attractions: new Set<string>([
    'id',
    'name',
    'description',
    'imageId',
    'category',
    'website',
    'directions',
    'latitude',
    'longitude',
    'isVisible',
    'promoCode',
    'bookingUrl',
    'roomRate',
    'cutoffDate',
    'shuttleInfo',
    'isSample',
    'createdAt',
    'updatedAt',
  ]),
  'registry-items': new Set<string>([
    'id',
    'itemType',
    'paymentHandleType',
    'paymentHandle',
    'name',
    'description',
    'category',
    'price',
    'imageId',
    'vendorUrl',
    'quantity',
    'isGroupGift',
    'isMostWanted',
    'displayOrder',
    'purchased',
    'purchaserName',
    'amountContributed',
    'isSample',
    'createdAt',
    'updatedAt',
  ]),
  'external-registries': new Set<string>([
    'id',
    'name',
    'provider',
    'url',
    'note',
    'displayOrder',
    'isVisible',
    'isSample',
    'createdAt',
    'updatedAt',
  ]),
  'invitation-codes': new Set<string>([
    'id',
    'code',
    'guestName',
    'email',
    'addressLine1',
    'addressLine2',
    'city',
    'state',
    'zipCode',
    'country',
    'dietaryNotes',
    'plusOneAllocations',
    'plusOneFirstName',
    'plusOneLastName',
    'householdName',
    'partyGroup',
    'used',
    'usedAt',
    'tableId',
    'seatNumber',
    'isSample',
    'createdAt',
    'updatedAt',
  ]),
  'seating-tables': new Set<string>([
    'id',
    'name',
    'shape',
    'capacity',
    'x',
    'y',
    'width',
    'height',
    'rotation',
    'isSample',
    'createdAt',
    'updatedAt',
  ]),
  'sub-events': new Set<string>([
    'id',
    'title',
    'description',
    'startTime',
    'endTime',
    'locationName',
    'location',
    'category',
    'attireRules',
    'isPrivate',
    'createdAt',
    'updatedAt',
  ]),
});

let serviceMap: Record<string, AdminEntityRegistration> | null = null;

async function getServiceMap(): Promise<Record<string, AdminEntityRegistration>> {
  if (!serviceMap) {
    const [
      { ContentNodeAdminService, ContentNodeInputSchema, ContentNodeUpdateInputSchema },
      { WeddingPartyAdminService, WeddingPartyInputSchema, WeddingPartyUpdateInputSchema },
      { AttractionAdminService, AttractionCreateInputSchema, AttractionInputSchema },
      {
        RegistryItemAdminService,
        RegistryItemCreateInputSchema,
        RegistryItemUpdateInputSchema,
        ExternalRegistryAdminService,
        ExternalRegistryCreateInputSchema,
        ExternalRegistryUpdateInputSchema,
        InvitationCodeAdminService,
        InvitationCodeInputSchema,
        InvitationCodeUpdateInputSchema,
      },
      { SeatingTableAdminService, SeatingTableInputSchema, SeatingTableUpdateInputSchema },
      { SubEventAdminService, SubEventInputSchema, SubEventUpdateInputSchema },
    ] = await Promise.all([
      import('@/features/content'),
      import('@/features/wedding-party'),
      import('@/features/attractions'),
      import('@/features/registry'),
      import('@/features/seating'),
      import('@/features/sub-events'),
    ]);

    serviceMap = {
      [ContentNodeAdminService.ENTITY_KEY]: {
        service: new ContentNodeAdminService(),
        createSchema: ContentNodeInputSchema,
        updateSchema: ContentNodeUpdateInputSchema,
        allowedOrderByFields: ADMIN_ENTITY_ORDER_BY_FIELDS[ContentNodeAdminService.ENTITY_KEY],
      },
      [WeddingPartyAdminService.ENTITY_KEY]: {
        service: new WeddingPartyAdminService(),
        createSchema: WeddingPartyInputSchema,
        updateSchema: WeddingPartyUpdateInputSchema,
        allowedOrderByFields: ADMIN_ENTITY_ORDER_BY_FIELDS[WeddingPartyAdminService.ENTITY_KEY],
      },
      [AttractionAdminService.ENTITY_KEY]: {
        service: new AttractionAdminService(),
        createSchema: AttractionCreateInputSchema,
        updateSchema: AttractionInputSchema,
        allowedOrderByFields: ADMIN_ENTITY_ORDER_BY_FIELDS[AttractionAdminService.ENTITY_KEY],
      },
      [RegistryItemAdminService.ENTITY_KEY]: {
        service: new RegistryItemAdminService(),
        createSchema: RegistryItemCreateInputSchema,
        updateSchema: RegistryItemUpdateInputSchema,
        allowedOrderByFields: ADMIN_ENTITY_ORDER_BY_FIELDS[RegistryItemAdminService.ENTITY_KEY],
      },
      [ExternalRegistryAdminService.ENTITY_KEY]: {
        service: new ExternalRegistryAdminService(),
        createSchema: ExternalRegistryCreateInputSchema,
        updateSchema: ExternalRegistryUpdateInputSchema,
        allowedOrderByFields: ADMIN_ENTITY_ORDER_BY_FIELDS[ExternalRegistryAdminService.ENTITY_KEY],
      },
      [InvitationCodeAdminService.ENTITY_KEY]: {
        service: new InvitationCodeAdminService(),
        createSchema: InvitationCodeInputSchema,
        updateSchema: InvitationCodeUpdateInputSchema,
        allowedOrderByFields: ADMIN_ENTITY_ORDER_BY_FIELDS[InvitationCodeAdminService.ENTITY_KEY],
      },
      [SeatingTableAdminService.ENTITY_KEY]: {
        service: new SeatingTableAdminService(),
        createSchema: SeatingTableInputSchema,
        updateSchema: SeatingTableUpdateInputSchema,
        allowedOrderByFields: ADMIN_ENTITY_ORDER_BY_FIELDS[SeatingTableAdminService.ENTITY_KEY],
      },
      [SubEventAdminService.ENTITY_KEY]: {
        service: new SubEventAdminService(),
        createSchema: SubEventInputSchema,
        updateSchema: SubEventUpdateInputSchema,
        allowedOrderByFields: ADMIN_ENTITY_ORDER_BY_FIELDS[SubEventAdminService.ENTITY_KEY],
      },
    };
  }
  return serviceMap;
}

export async function getEntityService(entityKey: string) {
  const map = await getServiceMap();
  const entry = map[entityKey];
  if (!entry) return null;

  return entry;
}

