import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { computeGuestSearchNameKeys } from '@/utils/guestSignInRecovery';
import { clearUploadAccessCache } from '@/lib/uploadAccessCache';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { ARCHETYPE_PRESETS, type ArchetypeId } from './archetypes';
import {
  SAMPLE_SUBEVENT_ID_PREFIX,
  buildArchetypeSeedData,
} from './builder';

export interface GenerateSampleDataOptions {
  archetype?: ArchetypeId;
  modules?: string[];
}

export interface SampleDataStatus {
  hasSampleData: boolean;
  counts: {
    registry: number;
    externalRegistries: number;
    guests: number;
    seating: number;
    weddingParty: number;
    attractions: number;
    faqs: number;
    photos: number;
    subEvents: number;
  };
}

export async function getSampleDataStatus(): Promise<SampleDataStatus> {
  const [
    registry,
    externalRegistries,
    guests,
    seating,
    weddingParty,
    attractions,
    faqs,
    photos,
    subEvents,
  ] = await Promise.all([
    prisma.registryItem.count({ where: { isSample: true } }),
    prisma.externalRegistry?.count
      ? prisma.externalRegistry.count({ where: { isSample: true } })
      : Promise.resolve(0),
    prisma.invitationCode.count({ where: { isSample: true } }),
    prisma.seatingTable.count({ where: { isSample: true } }),
    prisma.weddingPartyMember.count({ where: { isSample: true } }),
    prisma.attraction.count({ where: { isSample: true } }),
    prisma.contentNode?.count
      ? prisma.contentNode.count({
        where: {
          type: 'FAQ',
          data: { path: ['isSample'], equals: true },
        },
      })
      : Promise.resolve(0),
    prisma.contentNode?.count
      ? prisma.contentNode.count({
        where: {
          type: 'Photo',
          data: { path: ['isSample'], equals: true },
        },
      })
      : Promise.resolve(0),
    prisma.subEvent?.count
      ? prisma.subEvent.count({
        where: {
          id: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX },
        },
      })
      : Promise.resolve(0),
  ]);

  const counts = {
    registry,
    externalRegistries,
    guests,
    seating,
    weddingParty,
    attractions,
    faqs,
    photos,
    subEvents,
  };
  const hasSampleData = Object.values(counts).some((count) => count > 0);

  return {
    hasSampleData,
    counts,
  };
}

async function purgeSampleDataInTx(tx: Prisma.TransactionClient): Promise<void> {
  // 1. Delete Contributors linked to sample registry items, sample invitation codes, or sample IDs
  await tx.contributor.deleteMany({
    where: {
      OR: [
        { registryItem: { isSample: true } },
        { invitationCode: { isSample: true } },
        { id: { startsWith: 'sample-contributor-' } },
      ],
    },
  });

  // 2. Delete SubEventMemberRsvp / SubEventAccess / SubEventRsvp for sample invitation codes or sample sub-events
  if (tx.subEventMemberRsvp?.deleteMany) {
    await tx.subEventMemberRsvp.deleteMany({
      where: {
        OR: [
          { householdMember: { invitationCode: { isSample: true } } },
          { subEventRsvp: { subEventId: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX } } },
        ],
      },
    });
  }
  await tx.subEventAccess.deleteMany({
    where: {
      OR: [
        { invitationCode: { isSample: true } },
        { subEventId: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX } },
      ],
    },
  });
  await tx.subEventRsvp.deleteMany({
    where: {
      OR: [
        { invitationCode: { isSample: true } },
        { subEventId: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX } },
      ],
    },
  });

  if (tx.subEvent?.deleteMany) {
    await tx.subEvent.deleteMany({
      where: {
        id: { startsWith: SAMPLE_SUBEVENT_ID_PREFIX },
      },
    });
  }

  // 3. Delete sample household members, invitation codes, and seating tables
  if (tx.householdMember?.deleteMany) {
    await tx.householdMember.deleteMany({
      where: { invitationCode: { isSample: true } },
    });
  }
  await tx.invitationCode.deleteMany({ where: { isSample: true } });
  await tx.seatingTable.deleteMany({ where: { isSample: true } });

  // 4. Delete sample registry items, external store registries, wedding party members, attractions
  await tx.registryItem.deleteMany({ where: { isSample: true } });
  if (tx.externalRegistry?.deleteMany) {
    await tx.externalRegistry.deleteMany({ where: { isSample: true } });
  }
  await tx.weddingPartyMember.deleteMany({ where: { isSample: true } });
  await tx.attraction.deleteMany({ where: { isSample: true } });

  // 5. Delete sample CMS content nodes (FAQ, Photo, Logistics)
  if (tx.contentNode?.deleteMany) {
    await tx.contentNode.deleteMany({
      where: {
        data: { path: ['isSample'], equals: true },
      },
    });
  }

  // 6. Delete sample media
  await tx.media.deleteMany({ where: { isSample: true } });
}

export async function purgeSampleData() {
  const previousStatus = await getSampleDataStatus();

  await prisma.$transaction(async (tx) => {
    await purgeSampleDataInTx(tx);
  });

  clearUploadAccessCache();
  invalidatePhotoPollSnapshotCache();

  return {
    success: true,
    purgedCounts: previousStatus.counts,
  };
}

export async function generateSampleData(
  options: GenerateSampleDataOptions = {}
) {
  const archetypeId: ArchetypeId =
    options.archetype && ARCHETYPE_PRESETS[options.archetype]
      ? options.archetype
      : 'classic';
  const seed = buildArchetypeSeedData(archetypeId);

  const enabledModules = new Set(
    options.modules || [
      'registry',
      'guests',
      'seating',
      'weddingParty',
      'attractions',
      'faqs',
      'photos',
      'subEvents',
      'logistics',
    ]
  );

  // Build flat row batches in memory before opening the transaction
  const seatingTableRows: Prisma.SeatingTableCreateManyInput[] = [];
  const mediaRows: Prisma.MediaCreateManyInput[] = [];
  const invitationCodeRows: Prisma.InvitationCodeCreateManyInput[] = [];
  const householdMemberRows: Prisma.HouseholdMemberCreateManyInput[] = [];
  const registryItemRows: Prisma.RegistryItemCreateManyInput[] = [];
  const contributorRows: Prisma.ContributorCreateManyInput[] = [];
  const externalRegistryRows: Prisma.ExternalRegistryCreateManyInput[] = [];
  const weddingPartyMemberRows: Prisma.WeddingPartyMemberCreateManyInput[] = [];
  const attractionRows: Prisma.AttractionCreateManyInput[] = [];
  const contentNodeRows: Prisma.ContentNodeCreateManyInput[] = [];
  const subEventRows: Prisma.SubEventCreateManyInput[] = [];
  const subEventAccessRows: Prisma.SubEventAccessCreateManyInput[] = [];
  const subEventRsvpRows: Prisma.SubEventRsvpCreateManyInput[] = [];
  const subEventMemberRsvpRows: Prisma.SubEventMemberRsvpCreateManyInput[] = [];

  const seenMediaIds = new Set<string>();
  const addMediaRow = (row: Prisma.MediaCreateManyInput) => {
    if (!row.id || seenMediaIds.has(row.id)) {
      return;
    }
    seenMediaIds.add(row.id);
    mediaRows.push(row);
  };

  // A. Seating layout
  const createdTableIds = new Set<string>();
  if (enabledModules.has('seating')) {
    for (const table of seed.seatingTables) {
      seatingTableRows.push({
        id: table.id,
        name: table.name,
        shape: table.shape,
        capacity: table.capacity,
        x: table.x,
        y: table.y,
        width: table.width,
        height: table.height,
        rotation: table.rotation,
        isSample: true,
      });
      createdTableIds.add(table.id);
    }
  }

  // B. Guest list & relational HouseholdMember rows
  const createdGuestIds = new Set<string>();
  const createdMemberIds = new Set<string>();
  if (enabledModules.has('guests')) {
    for (const guest of seed.guests) {
      const tableId =
        guest.tableId && createdTableIds.has(guest.tableId)
          ? guest.tableId
          : null;
      invitationCodeRows.push({
        id: guest.id,
        guestName: guest.guestName,
        code: guest.code,
        email: guest.email ?? null,
        addressLine1: guest.addressLine1 ?? null,
        addressLine2: guest.addressLine2 ?? null,
        city: guest.city ?? null,
        state: guest.state ?? null,
        zipCode: guest.zipCode ?? null,
        country: guest.country ?? null,
        dietaryNotes: guest.dietaryNotes ?? null,
        householdName: guest.householdName ?? null,
        partyGroup: guest.partyGroup ?? null,
        partyTags: guest.partyTags ?? [],
        searchNameKeys: computeGuestSearchNameKeys({
          guestName: guest.guestName,
          plusOneFirstName: guest.plusOneFirstName ?? null,
          plusOneLastName: guest.plusOneLastName ?? null,
          members: guest.members,
        }),
        plusOneAllocations: guest.plusOneAllocations ?? 0,
        plusOneFirstName: guest.plusOneFirstName ?? null,
        plusOneLastName: guest.plusOneLastName ?? null,
        extraFields: guest.extraFields
          ? (guest.extraFields as Prisma.InputJsonValue)
          : undefined,
        used: Boolean(guest.used),
        usedAt: guest.usedAt ? new Date(guest.usedAt) : null,
        tableId,
        seatNumber: tableId ? (guest.seatNumber ?? null) : null,
        plusOneSeatNumbers: tableId ? (guest.plusOneSeatNumbers ?? []) : [],
        isSample: true,
      });
      createdGuestIds.add(guest.id);

      if (Array.isArray(guest.members)) {
        for (const member of guest.members) {
          householdMemberRows.push({
            id: member.id,
            invitationCodeId: guest.id,
            firstName: member.firstName ?? null,
            lastName: member.lastName ?? null,
            fullName: member.fullName,
            role: member.role,
            email: member.email ?? null,
            phone: member.phone ?? null,
            dietaryNotes: member.dietaryNotes ?? null,
            tags: member.tags ?? [],
            displayOrder: member.displayOrder,
            seatNumber: tableId ? (member.seatNumber ?? null) : null,
          });
          createdMemberIds.add(member.id);
        }
      }
    }
  }

  // C. Registry items + media + contributors + external store registries
  if (enabledModules.has('registry')) {
    for (const item of seed.registryItems) {
      const imageId =
        item.image?.id ?? `sample-media-registry-fallback-${item.id}`;
      addMediaRow({
        id: imageId,
        url: item.image?.url ?? '/images/placeholder.png',
        altText: item.image?.altText ?? item.name,
        isDecorative: item.image?.isDecorative ?? false,
        isSample: true,
      });

      registryItemRows.push({
        id: item.id,
        name: item.name,
        description: item.description ?? '',
        category: item.category,
        price: item.price,
        quantity: item.quantity,
        itemType: item.itemType,
        isGroupGift: Boolean(item.isGroupGift),
        isMostWanted: Boolean(item.isMostWanted),
        displayOrder: item.displayOrder,
        vendorUrl: item.vendorUrl || null,
        paymentHandleType: item.paymentHandleType ?? null,
        paymentHandle: item.paymentHandle ?? null,
        purchased: item.purchased,
        purchaserName: item.purchaserName ?? null,
        amountContributed: item.amountContributed,
        imageId,
        isSample: true,
      });

      for (const contributor of item.contributors) {
        const linkedGuestId =
          contributor.invitationCodeId &&
          createdGuestIds.has(contributor.invitationCodeId)
            ? contributor.invitationCodeId
            : null;
        contributorRows.push({
          id: contributor.id,
          name: contributor.name,
          email: contributor.email ?? null,
          amount: contributor.amount,
          refundedAmount: contributor.refundedAmount ?? 0,
          status: contributor.status ?? 'CONFIRMED',
          coverFee: contributor.coverFee ?? false,
          feeAmount: contributor.feeAmount ?? 0,
          message: contributor.message ?? null,
          date: new Date(contributor.date),
          thankYouStatus: contributor.thankYouStatus ?? 'Unsent',
          thankYouSentAt: contributor.thankYouSentAt
            ? new Date(contributor.thankYouSentAt)
            : null,
          retailerOrderNumber: contributor.retailerOrderNumber ?? null,
          carrier: contributor.carrier ?? null,
          trackingNumber: contributor.trackingNumber ?? null,
          registryItemId: item.id,
          invitationCodeId: linkedGuestId,
        });
      }
    }

    for (const store of seed.externalRegistries) {
      externalRegistryRows.push({
        id: store.id,
        name: store.name,
        provider: store.provider ?? 'custom',
        url: store.url,
        note: store.note ?? '',
        displayOrder: store.displayOrder,
        isVisible: store.isVisible ?? true,
        isSample: true,
      });
    }
  }

  // D. Wedding party + portrait media
  if (enabledModules.has('weddingParty')) {
    for (const member of seed.weddingParty) {
      let photoId: string | null = null;
      if (member.photo) {
        addMediaRow({
          id: member.photo.id,
          url: member.photo.url,
          altText: member.photo.altText ?? null,
          isDecorative: member.photo.isDecorative,
          isSample: true,
        });
        photoId = member.photo.id;
      }

      weddingPartyMemberRows.push({
        id: member.id,
        name: member.name,
        role: member.role,
        bio: member.bio ?? '',
        side: member.side,
        order: member.order,
        photoId,
        isSample: true,
      });
    }
  }

  // E. Attractions + image media
  if (enabledModules.has('attractions')) {
    for (const attraction of seed.attractions) {
      let imageId: string | null = null;
      if (attraction.image) {
        addMediaRow({
          id: attraction.image.id,
          url: attraction.image.url,
          altText: attraction.image.altText ?? null,
          isDecorative: attraction.image.isDecorative,
          isSample: true,
        });
        imageId = attraction.image.id;
      }

      attractionRows.push({
        id: attraction.id,
        name: attraction.name,
        description: attraction.description ?? '',
        category: attraction.category,
        website: attraction.website ?? '',
        directions: attraction.directions ?? '',
        latitude: attraction.latitude,
        longitude: attraction.longitude,
        isVisible: attraction.isVisible,
        promoCode: attraction.promoCode || null,
        bookingUrl: attraction.bookingUrl || null,
        roomRate: attraction.roomRate || null,
        cutoffDate: attraction.cutoffDate || null,
        shuttleInfo: attraction.shuttleInfo || null,
        imageId,
        isSample: true,
      });
    }
  }

  // F. Starter Wedding Q&A (FAQs)
  let faqCount = 0;
  if (enabledModules.has('faqs')) {
    for (const faq of seed.faqNodes) {
      contentNodeRows.push({
        id: faq.id,
        type: 'FAQ',
        tags: faq.tags,
        data: faq.data as Prisma.InputJsonValue,
      });
      faqCount++;
    }
  }

  // G. Curated gallery photos & guest photo uploads
  let photoCount = 0;
  if (enabledModules.has('photos')) {
    const galleryMediaMap = new Map(
      seed.media
        .filter((m) => m.id.startsWith('sample-media-gallery-'))
        .map((m) => [m.id, m])
    );
    const photoNodes = [...seed.publicPhotos, ...seed.pendingPhotos];
    for (const photoNode of photoNodes) {
      const mediaId = photoNode.data.mediaId;
      if (mediaId && galleryMediaMap.has(mediaId)) {
        const mediaItem = galleryMediaMap.get(mediaId)!;
        addMediaRow({
          id: mediaItem.id,
          url: mediaItem.url,
          altText: mediaItem.altText ?? null,
          isDecorative: mediaItem.isDecorative,
          isSample: true,
        });
      }

      contentNodeRows.push({
        id: photoNode.id,
        type: 'Photo',
        tags: photoNode.tags,
        data: photoNode.data as Prisma.InputJsonValue,
      });
      photoCount++;
    }
  }

  // H. Sub-event schedules, access grants, and RSVPs
  if (enabledModules.has('subEvents')) {
    for (const evt of seed.subEvents) {
      subEventRows.push({
        id: evt.id,
        title: evt.title,
        description: evt.description,
        startTime: evt.startTime,
        endTime: evt.endTime,
        locationName: evt.locationName,
        location: evt.location,
        category: evt.category,
        attireRules: evt.attireRules ?? '',
        isPrivate: evt.isPrivate,
        mealOptions: evt.mealOptions as unknown as Prisma.InputJsonValue,
        customQuestions:
          evt.customQuestions as unknown as Prisma.InputJsonValue,
      });

      for (const access of evt.accesses) {
        if (!createdGuestIds.has(access.invitationCodeId)) continue;
        subEventAccessRows.push({
          id: access.id,
          subEventId: evt.id,
          invitationCodeId: access.invitationCodeId,
        });
      }

      for (const rsvp of evt.rsvps) {
        if (!createdGuestIds.has(rsvp.invitationCodeId)) continue;
        subEventRsvpRows.push({
          id: rsvp.id,
          subEventId: evt.id,
          invitationCodeId: rsvp.invitationCodeId,
          status: rsvp.status,
          plusOneCount: rsvp.plusOneCount,
          plusOneNames: rsvp.plusOneNames as Prisma.InputJsonValue,
          mealSelections: rsvp.mealSelections as Prisma.InputJsonValue,
          dietaryNotes: rsvp.dietaryNotes,
          customAnswers: rsvp.customAnswers as Prisma.InputJsonValue,
        });

        if (Array.isArray(rsvp.memberRsvps)) {
          for (const mr of rsvp.memberRsvps) {
            if (!createdMemberIds.has(mr.householdMemberId)) continue;
            subEventMemberRsvpRows.push({
              id: mr.id,
              subEventRsvpId: rsvp.id,
              householdMemberId: mr.householdMemberId,
              status: mr.status,
              mealOptionId: mr.mealOptionId ?? null,
              dietaryNotes: mr.dietaryNotes ?? null,
            });
          }
        }
      }
    }
  }

  // I. Logistics content nodes
  if (enabledModules.has('logistics')) {
    for (const logisticsNode of seed.logisticsNodes) {
      contentNodeRows.push({
        id: logisticsNode.id,
        type: 'Logistics',
        tags: logisticsNode.tags,
        data: logisticsNode.data as Prisma.InputJsonValue,
      });
    }
  }

  const createdCounts = {
    registry: 0,
    externalRegistries: 0,
    guests: 0,
    seating: 0,
    weddingParty: 0,
    attractions: 0,
    faqs: 0,
    photos: 0,
    subEvents: 0,
  };

  await prisma.$transaction(async (tx) => {
    // First purge any existing sample data atomically in the same transaction
    await purgeSampleDataInTx(tx);

    // Insert parent tables before child tables in batched createMany calls
    if (seatingTableRows.length > 0) {
      await tx.seatingTable.createMany({ data: seatingTableRows });
      createdCounts.seating = seatingTableRows.length;
    }

    if (mediaRows.length > 0) {
      await tx.media.createMany({ data: mediaRows });
    }

    if (invitationCodeRows.length > 0) {
      await tx.invitationCode.createMany({ data: invitationCodeRows });
      createdCounts.guests = invitationCodeRows.length;
    }

    let householdMembersInserted = false;
    if (tx.householdMember?.createMany && householdMemberRows.length > 0) {
      await tx.householdMember.createMany({ data: householdMemberRows });
      householdMembersInserted = true;
    }

    if (registryItemRows.length > 0) {
      await tx.registryItem.createMany({ data: registryItemRows });
      createdCounts.registry = registryItemRows.length;
    }

    if (tx.contributor?.createMany && contributorRows.length > 0) {
      await tx.contributor.createMany({ data: contributorRows });
    }

    if (tx.externalRegistry?.createMany && externalRegistryRows.length > 0) {
      await tx.externalRegistry.createMany({ data: externalRegistryRows });
      createdCounts.externalRegistries = externalRegistryRows.length;
    }

    if (weddingPartyMemberRows.length > 0) {
      await tx.weddingPartyMember.createMany({ data: weddingPartyMemberRows });
      createdCounts.weddingParty = weddingPartyMemberRows.length;
    }

    if (attractionRows.length > 0) {
      await tx.attraction.createMany({ data: attractionRows });
      createdCounts.attractions = attractionRows.length;
    }

    if (tx.contentNode?.createMany && contentNodeRows.length > 0) {
      await tx.contentNode.createMany({ data: contentNodeRows });
      createdCounts.faqs = faqCount;
      createdCounts.photos = photoCount;
    }

    if (tx.subEvent?.createMany && subEventRows.length > 0) {
      await tx.subEvent.createMany({ data: subEventRows });
      createdCounts.subEvents = subEventRows.length;

      if (tx.subEventAccess?.createMany && subEventAccessRows.length > 0) {
        await tx.subEventAccess.createMany({ data: subEventAccessRows });
      }

      if (tx.subEventRsvp?.createMany && subEventRsvpRows.length > 0) {
        await tx.subEventRsvp.createMany({ data: subEventRsvpRows });

        if (
          householdMembersInserted &&
          tx.subEventMemberRsvp?.createMany &&
          subEventMemberRsvpRows.length > 0
        ) {
          await tx.subEventMemberRsvp.createMany({
            data: subEventMemberRsvpRows,
          });
        }
      }
    }
  });

  clearUploadAccessCache();
  invalidatePhotoPollSnapshotCache();

  return {
    success: true,
    archetype: archetypeId,
    createdCounts,
  };
}
