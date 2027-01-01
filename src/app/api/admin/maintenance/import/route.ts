import { ImportBackupSchema, formatZodError } from '@/utils/validation';
import { DatabaseBackupSchema, reviveDates } from '@/utils/backupValidation';
export { reviveDates };
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { NextRequest } from 'next/server';
import { prisma, withPostgresQueryTimeout } from '@/lib/prisma';
import { env } from '@/env';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { MAX_REMOTE_EXPORT_BYTES } from '@/utils/boundedStream';
import { parseJsonRequestBody } from '@/utils/contentType';
import {
  generateMonotonicSnapshotMetadata,
  pruneSnapshotsBulk,
} from '@/lib/audit';
import {
  buildBackupTruncateSql,
  buildTieredBackupInsertQueries,
  mergeAppConfigSecrets,
  parseOptionalDate,
  sanitizeAppConfigForBackup,
  sanitizeInvitationCodeForBackup,
  sanitizeSnapshotForBackup,
  type BackupRestoreRow,
} from '@/lib/backupPersistence';
import { resolveModuleConfig } from '@/lib/modules';
import { deriveHouseholdMembersFromInvitation } from '@/features/registry';
import { computeGuestSearchNameKeys } from '@/utils/guestSignInRecovery';
import { generateSecureUUID } from '@/utils/uuid';
import { clearUploadAccessCache } from '@/lib/uploadAccessCache';
import { invalidatePhotoPollSnapshotCache } from '@/lib/photoPollSnapshotCache';
import { clearAppConfigCache, isMultisiteEnabled } from '@/lib/config';
import { getAdminTenantContext } from '@/lib/requestContext';

function serializeDatesForJson(value: unknown): Prisma.InputJsonValue {
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((entry) => serializeDatesForJson(entry));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, Prisma.InputJsonValue> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = serializeDatesForJson(v);
      }
    }
    return out;
  }
  return value as Prisma.InputJsonValue;
}

export const POST = withApiMiddleware(async (request: NextRequest) => {
  if (isMultisiteEnabled()) {
    const adminContext = getAdminTenantContext(request);
    if (!adminContext?.isGlobalAdmin) {
      throw new ApiError(
        403,
        'Forbidden: Full database import is restricted to global admins in multi-site mode.',
      );
    }
  }

  const rawData = await parseJsonRequestBody(request, { maxBytes: MAX_REMOTE_EXPORT_BYTES });
  ImportBackupSchema.parse(rawData);
  const revivedData = reviveDates(rawData);

  if (!revivedData.appConfig || !revivedData.registryItem) {
    throw new ApiError(400, 'Invalid backup file structure');
  }

  let data: z.infer<typeof DatabaseBackupSchema>;
  try {
    data = DatabaseBackupSchema.parse(revivedData);
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      throw new ApiError(400, `Validation Error: ${formatZodError(err)}`);
    }
    throw err;
  }

  const validTableIds = new Set((data.seatingTable ?? []).map((t) => t.id));
  const validInvitationIds = new Set((data.invitationCode ?? []).map((ic) => ic.id));
  const orphanTableInvitationIds = new Set(
    (data.invitationCode ?? [])
      .filter((inv) => Boolean(inv.tableId && !validTableIds.has(inv.tableId)))
      .map((inv) => inv.id),
  );
  const validRegistryItemIds = new Set((data.registryItem ?? []).map((ri) => ri.id));
  const validSubEventIds = new Set((data.subEvent ?? []).map((se) => se.id));
  const validBroadcastIds = new Set((data.broadcastMessage ?? []).map((bm) => bm.id));

  const normalizedSeatingTables: Prisma.SeatingTableCreateManyInput[] = (data.seatingTable ?? []).map((table) => {
    const { createdAt, updatedAt, ...rest } = table;
    const normalizedCreated = parseOptionalDate(createdAt);
    const normalizedUpdated = parseOptionalDate(updatedAt);
    return {
      ...rest,
      ...(normalizedCreated ? { createdAt: normalizedCreated } : {}),
      ...(normalizedUpdated ? { updatedAt: normalizedUpdated } : {}),
    };
  });

  const normalizedInvitationCodes: Prisma.InvitationCodeCreateManyInput[] = (data.invitationCode ?? []).map((inv) => {
    const { extraFields, tableId, seatNumber, plusOneSeatNumbers, ...rest } = inv;
    const resolvedTableId = tableId && validTableIds.has(tableId) ? tableId : tableId === null ? null : undefined;
    const shouldClearOrphanTable = Boolean(tableId && !validTableIds.has(tableId));
    return {
      ...rest,
      ...(extraFields !== undefined && extraFields !== null
        ? { extraFields: serializeDatesForJson(extraFields) }
        : {}),
      ...(shouldClearOrphanTable
        ? { tableId: null, seatNumber: null, plusOneSeatNumbers: [] }
        : {
          ...(resolvedTableId !== undefined ? { tableId: resolvedTableId } : {}),
          ...(seatNumber !== undefined ? { seatNumber } : {}),
          ...(plusOneSeatNumbers !== undefined ? { plusOneSeatNumbers } : {}),
        }),
    };
  });

  const normalizedAttractions: Prisma.AttractionCreateManyInput[] = (data.attraction ?? []).map((att) => {
    const { cutoffDate, website, ...rest } = att;
    const normalizedCutoff =
      cutoffDate instanceof Date ? cutoffDate.toISOString() : cutoffDate;
    return {
      ...rest,
      website: website ?? '',
      ...(normalizedCutoff !== undefined ? { cutoffDate: normalizedCutoff } : {}),
    };
  });

  const normalizedRegistryItems: Prisma.RegistryItemCreateManyInput[] = (data.registryItem ?? []).map(
    (item) => ({
      ...item,
      description: item.description ?? '',
    }),
  );

  const normalizedExternalRegistries: Prisma.ExternalRegistryCreateManyInput[] = (
    data.externalRegistry ?? []
  ).map((entry, idx) => {
    const { createdAt, updatedAt, ...rest } = entry;
    const normalizedCreated = parseOptionalDate(createdAt);
    const normalizedUpdated = parseOptionalDate(updatedAt);
    return {
      ...rest,
      provider: rest.provider ?? 'custom',
      note: rest.note ?? '',
      displayOrder: rest.displayOrder ?? idx,
      isVisible: rest.isVisible ?? true,
      isSample: rest.isSample ?? false,
      ...(normalizedCreated ? { createdAt: normalizedCreated } : {}),
      ...(normalizedUpdated ? { updatedAt: normalizedUpdated } : {}),
    };
  });

  const normalizedContributors: Prisma.ContributorCreateManyInput[] = (data.contributor ?? []).map((contrib) => {
    const { invitationCodeId, registryItemId, ...rest } = contrib;
    const resolvedInvitationId =
      invitationCodeId === undefined
        ? undefined
        : invitationCodeId && validInvitationIds.has(invitationCodeId)
          ? invitationCodeId
          : null;
    const resolvedRegistryItemId =
      registryItemId === undefined
        ? undefined
        : registryItemId && validRegistryItemIds.has(registryItemId)
          ? registryItemId
          : null;
    return {
      ...rest,
      ...(resolvedRegistryItemId !== undefined ? { registryItemId: resolvedRegistryItemId } : {}),
      ...(resolvedInvitationId !== undefined ? { invitationCodeId: resolvedInvitationId } : {}),
    };
  });

  const normalizedSubEvents: Prisma.SubEventCreateManyInput[] = (data.subEvent ?? []).map((evt) => {
    const { mealOptions, customQuestions, ...rest } = evt;
    return {
      ...rest,
      ...(mealOptions !== undefined ? { mealOptions: serializeDatesForJson(mealOptions) } : {}),
      ...(customQuestions !== undefined ? { customQuestions: serializeDatesForJson(customQuestions) } : {}),
    };
  });

  const normalizedSubEventAccess: Prisma.SubEventAccessCreateManyInput[] = (data.subEventAccess ?? []).filter(
    (entry) => validSubEventIds.has(entry.subEventId) && validInvitationIds.has(entry.invitationCodeId),
  );

  const normalizedSubEventRsvps: Prisma.SubEventRsvpCreateManyInput[] = (data.subEventRsvp ?? [])
    .filter((entry) => validSubEventIds.has(entry.subEventId) && validInvitationIds.has(entry.invitationCodeId))
    .map((rsvp) => {
      const { mealSelections, customAnswers, plusOneNames, ...rest } = rsvp;
      return {
        ...rest,
        ...(mealSelections !== undefined ? { mealSelections: serializeDatesForJson(mealSelections) } : {}),
        ...(customAnswers !== undefined ? { customAnswers: serializeDatesForJson(customAnswers) } : {}),
        ...(plusOneNames !== undefined ? { plusOneNames: serializeDatesForJson(plusOneNames) } : {}),
      };
    });

  // Map normalized InvitationCode tableId for pre-migration v2.0/v1.0 backfill
  const invitationTableIdById = new Map<string, string | null>();
  for (const inv of normalizedInvitationCodes) {
    if (inv.id) {
      invitationTableIdById.set(
        inv.id,
        typeof inv.tableId === 'string' && validTableIds.has(inv.tableId) ? inv.tableId : null
      );
    }
  }

  // Normalize or synthesize HouseholdMember rows (backward-compatible with v2.0 archives omitting householdMember or tableId)
  const normalizedHouseholdMembers: Prisma.HouseholdMemberCreateManyInput[] =
    data.householdMember !== undefined
      ? data.householdMember
        .filter((hm) => validInvitationIds.has(hm.invitationCodeId))
        .map((hm) => {
          const hasExplicitMemberTable = hm.tableId !== undefined;
          let resolvedTableId: string | null;
          let resolvedSeatNumber: number | null;
          if (hasExplicitMemberTable) {
            if (hm.tableId && validTableIds.has(hm.tableId)) {
              resolvedTableId = hm.tableId;
              resolvedSeatNumber = hm.seatNumber ?? null;
            } else {
              // Explicitly null or orphaned table reference -> clear both tableId and seatNumber
              resolvedTableId = null;
              resolvedSeatNumber = null;
            }
          } else {
            const parentTableId = invitationTableIdById.get(hm.invitationCodeId) ?? null;
            resolvedTableId = parentTableId;
            resolvedSeatNumber =
              orphanTableInvitationIds.has(hm.invitationCodeId) || !parentTableId
                ? null
                : (hm.seatNumber ?? null);
          }
          return {
            ...hm,
            role: hm.role ?? 'PRIMARY',
            tags: hm.tags ?? [],
            displayOrder: hm.displayOrder ?? 0,
            tableId: resolvedTableId,
            seatNumber: resolvedSeatNumber,
          };
        })
      : (data.invitationCode ?? []).flatMap((inv) => {
        const clearSeats = orphanTableInvitationIds.has(inv.id);
        const resolvedParentTableId =
          !clearSeats && inv.tableId && validTableIds.has(inv.tableId) ? inv.tableId : null;
        return deriveHouseholdMembersFromInvitation(inv).map((derived, idx) => ({
          id: generateSecureUUID(),
          invitationCodeId: inv.id,
          firstName: derived.firstName ?? null,
          lastName: derived.lastName ?? null,
          fullName: derived.fullName,
          role: derived.role ?? (idx === 0 ? 'PRIMARY' : 'PLUS_ONE'),
          email: derived.email ?? null,
          phone: derived.phone ?? null,
          dietaryNotes: derived.dietaryNotes ?? null,
          tags: derived.tags ?? [],
          displayOrder: derived.displayOrder ?? idx,
          tableId: resolvedParentTableId,
          seatNumber: clearSeats || !resolvedParentTableId ? null : (derived.seatNumber ?? null),
        }));
      });

  const validHouseholdMemberIds = new Set(
    normalizedHouseholdMembers.map((hm) => hm.id).filter((id): id is string => Boolean(id)),
  );
  const validSubEventRsvpIds = new Set(
    normalizedSubEventRsvps.map((r) => r.id).filter((id): id is string => Boolean(id)),
  );

  const membersByInvitationId = new Map<string, Prisma.HouseholdMemberCreateManyInput[]>();
  for (const hm of normalizedHouseholdMembers) {
    const bucket = membersByInvitationId.get(hm.invitationCodeId) ?? [];
    bucket.push(hm);
    membersByInvitationId.set(hm.invitationCodeId, bucket);
  }
  membersByInvitationId.forEach((list) =>
    list.sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)),
  );

  for (const inv of normalizedInvitationCodes) {
    const inviteMembers = inv.id ? (membersByInvitationId.get(inv.id) ?? []) : [];
    inv.searchNameKeys = computeGuestSearchNameKeys({
      guestName: inv.guestName,
      plusOneFirstName: inv.plusOneFirstName ?? null,
      plusOneLastName: inv.plusOneLastName ?? null,
      members: inviteMembers,
    });
  }

  const normalizedSubEventMemberRsvps: Prisma.SubEventMemberRsvpCreateManyInput[] =
    data.subEventMemberRsvp !== undefined
      ? data.subEventMemberRsvp
        .filter(
          (mr) =>
            validSubEventRsvpIds.has(mr.subEventRsvpId) &&
              validHouseholdMemberIds.has(mr.householdMemberId),
        )
        .map((mr) => ({
          ...mr,
          status: mr.status ?? 'pending',
          mealOptionId: mr.mealOptionId ?? null,
          dietaryNotes: mr.dietaryNotes ?? null,
        }))
      : (data.subEventRsvp ?? [])
        .filter(
          (entry) =>
            validSubEventIds.has(entry.subEventId) &&
              validInvitationIds.has(entry.invitationCodeId),
        )
        .flatMap((rsvp) => {
          const inviteMembers = membersByInvitationId.get(rsvp.invitationCodeId) ?? [];
          const normalizedStatus = (rsvp.status ?? 'pending').toLowerCase();
          const plusOneCount = rsvp.plusOneCount ?? 0;
          const rawMeals = Array.isArray(rsvp.mealSelections) ? rsvp.mealSelections : [];
          return inviteMembers
            .filter((hm): hm is Prisma.HouseholdMemberCreateManyInput & { id: string } => Boolean(hm.id))
            .map((hm, idx) => {
              const memberStatus =
                normalizedStatus === 'declined'
                  ? 'declined'
                  : normalizedStatus === 'attending'
                    ? idx <= plusOneCount
                      ? 'attending'
                      : 'declined'
                    : 'pending';
              const mealOpt =
                memberStatus === 'attending' && typeof rawMeals[idx] === 'string' && rawMeals[idx]
                  ? rawMeals[idx]
                  : null;
              return {
                id: generateSecureUUID(),
                subEventRsvpId: rsvp.id,
                householdMemberId: hm.id,
                status: memberStatus,
                mealOptionId: mealOpt,
                dietaryNotes: idx === 0 ? (rsvp.dietaryNotes ?? null) : null,
              };
            });
        });

  const normalizedBroadcastMessages: Prisma.BroadcastMessageCreateManyInput[] = (data.broadcastMessage ?? []).map(
    (msg) => {
      const { targetFilters, siteId, ...rest } = msg;
      return {
        ...rest,
        siteId: typeof siteId === 'string' && siteId.trim() ? siteId.trim() : 'global',
        ...(targetFilters !== undefined && targetFilters !== null
          ? { targetFilters: serializeDatesForJson(targetFilters) }
          : {}),
      };
    },
  );

  const normalizedBroadcastRecipients: Prisma.BroadcastRecipientCreateManyInput[] = (data.broadcastRecipient ?? [])
    .filter((rec) => validBroadcastIds.has(rec.broadcastId))
    .map((rec) => {
      const { invitationCodeId, ...rest } = rec;
      const resolvedInvitationId =
        invitationCodeId === undefined
          ? undefined
          : invitationCodeId && validInvitationIds.has(invitationCodeId)
            ? invitationCodeId
            : null;
      return {
        ...rest,
        ...(resolvedInvitationId !== undefined ? { invitationCodeId: resolvedInvitationId } : {}),
      };
    });

  const normalizedContentNodes: Prisma.ContentNodeCreateManyInput[] = (data.contentNode ?? []).map((node) => ({
    ...node,
    data: serializeDatesForJson(node.data),
  }));

  const normalizedSnapshotVersions: Prisma.SnapshotVersionCreateManyInput[] = (data.snapshotVersion ?? []).map(
    (snap) => {
      const sanitizedSnap = sanitizeSnapshotForBackup(snap);
      return {
        id: sanitizedSnap.id,
        entityType: sanitizedSnap.entityType,
        entityId: sanitizedSnap.entityId,
        data: serializeDatesForJson(sanitizedSnap.data),
        createdAt: sanitizedSnap.createdAt,
        ...(typeof sanitizedSnap.author === 'string' && sanitizedSnap.author.length > 0
          ? { author: sanitizedSnap.author }
          : {}),
      };
    },
  );

  const IMPORT_TRANSACTION_TIMEOUT_MS = 30_000;
  const IMPORT_TRANSACTION_MAX_WAIT_MS = 5_000;

  const toPrismaSql = (
    segments: readonly string[],
    params: readonly string[],
  ): Prisma.Sql => {
    const parts: Prisma.Sql[] = [Prisma.raw(segments[0])];
    for (let i = 0; i < params.length; i++) {
      parts.push(Prisma.sql`${params[i]}`, Prisma.raw(segments[i + 1]));
    }
    return Prisma.join(parts, '');
  };

  let allSnapshotVersions: Prisma.SnapshotVersionCreateManyInput[] = [];

  const runWithRestoreTimeout = <T>(fn: () => Promise<T>): Promise<T> =>
    typeof withPostgresQueryTimeout === 'function'
      ? withPostgresQueryTimeout(IMPORT_TRANSACTION_TIMEOUT_MS, fn)
      : fn();

  await runWithRestoreTimeout(() =>
    prisma.$transaction(
      async (tx) => {
        const hasExecuteRaw =
          typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function';

        if (hasExecuteRaw) {
          await tx.$executeRaw(Prisma.sql`SET LOCAL statement_timeout = '30000ms'`);
        }

        const existingConfigs =
          typeof tx.appConfig?.findMany === 'function'
            ? await tx.appConfig.findMany()
            : [];
        const existingById = new Map(existingConfigs.map((cfg) => [cfg.id, cfg]));
        const fallbackGlobal = existingById.get('global') ?? existingConfigs[0];

        const normalizedAppConfigs: Prisma.AppConfigCreateManyInput[] = (
          data.appConfig ?? []
        ).map((cfg) => {
          const {
            themeTokens,
            features,
            modules,
            smtpPass,
            resendApiKey,
            sendgridApiKey,
            twilioAuthToken,
            ...rest
          } = cfg;
          const existing =
            existingById.get(cfg.id) ??
            (cfg.id === 'global' ? fallbackGlobal : undefined);
          const mergedSecrets = mergeAppConfigSecrets(
            { smtpPass, resendApiKey, sendgridApiKey, twilioAuthToken },
            existing,
          );

          const resolvedImportModules =
            modules !== undefined
              ? resolveModuleConfig(modules)
              : rest.showCountdown !== undefined ||
                  rest.showAddToCalendar !== undefined
                ? resolveModuleConfig({
                  ...(rest.showCountdown !== undefined
                    ? { countdown: rest.showCountdown }
                    : {}),
                  ...(rest.showAddToCalendar !== undefined
                    ? { addToCalendar: rest.showAddToCalendar }
                    : {}),
                })
                : undefined;

          return {
            ...rest,
            ...(modules !== undefined
              ? {
                showCountdown: resolvedImportModules!.countdown,
                showAddToCalendar: resolvedImportModules!.addToCalendar,
              }
              : {}),
            ...(themeTokens !== undefined && themeTokens !== null
              ? { themeTokens: serializeDatesForJson(themeTokens) }
              : {}),
            ...(features !== undefined
              ? { features: serializeDatesForJson(features) }
              : {}),
            ...(resolvedImportModules !== undefined
              ? { modules: serializeDatesForJson(resolvedImportModules) }
              : {}),
            ...mergedSecrets,
          };
        });

        // Build deduplicated fallback Admin/BulkImport snapshots only for entities not covered by data.snapshotVersion
        const coveredEntities = new Set<string>();
        for (const snap of normalizedSnapshotVersions) {
          coveredEntities.add(`${snap.entityType.toLowerCase()}:${snap.entityId}`);
        }

        const fallbackBulkSnapshots: Prisma.SnapshotVersionCreateManyInput[] = [];
        const pushUncoveredSnapshots = (
          entityType: string,
          items: Array<{ id?: string } & Record<string, unknown>> | undefined,
          sanitizeItem?: (item: Record<string, unknown>) => Record<string, unknown>,
        ) => {
          if (!items?.length) return;
          for (const item of items) {
            if (typeof item.id !== 'string' || item.id.length === 0) continue;
            const key = `${entityType.toLowerCase()}:${item.id}`;
            if (coveredEntities.has(key)) continue;
            coveredEntities.add(key);

            const sanitizedPayload = sanitizeItem ? sanitizeItem(item) : item;
            const meta =
              typeof generateMonotonicSnapshotMetadata === 'function'
                ? generateMonotonicSnapshotMetadata()
                : { id: generateSecureUUID(), createdAt: new Date() };
            fallbackBulkSnapshots.push({
              id: meta.id,
              entityType,
              entityId: item.id,
              data: serializeDatesForJson(sanitizedPayload),
              author: 'Admin/BulkImport',
              createdAt: meta.createdAt,
            });
          }
        };

        pushUncoveredSnapshots(
          'AppConfig',
          normalizedAppConfigs as Array<{ id?: string } & Record<string, unknown>>,
          sanitizeAppConfigForBackup,
        );
        pushUncoveredSnapshots(
          'ContentNode',
          normalizedContentNodes as Array<{ id?: string } & Record<string, unknown>>,
        );
        pushUncoveredSnapshots(
          'WeddingPartyMember',
          data.weddingPartyMember as Array<{ id?: string } & Record<string, unknown>> | undefined,
        );
        pushUncoveredSnapshots(
          'Attraction',
          normalizedAttractions as Array<{ id?: string } & Record<string, unknown>>,
        );
        pushUncoveredSnapshots(
          'RegistryItem',
          normalizedRegistryItems as Array<{ id?: string } & Record<string, unknown>>,
        );
        pushUncoveredSnapshots(
          'ExternalRegistry',
          normalizedExternalRegistries as Array<{ id?: string } & Record<string, unknown>>,
        );
        pushUncoveredSnapshots(
          'SeatingTable',
          normalizedSeatingTables as Array<{ id?: string } & Record<string, unknown>>,
        );
        pushUncoveredSnapshots(
          'InvitationCode',
          normalizedInvitationCodes as Array<{ id?: string } & Record<string, unknown>>,
          sanitizeInvitationCodeForBackup,
        );
        pushUncoveredSnapshots(
          'SubEvent',
          normalizedSubEvents as Array<{ id?: string } & Record<string, unknown>>,
        );
        pushUncoveredSnapshots(
          'BroadcastMessage',
          normalizedBroadcastMessages as Array<{ id?: string } & Record<string, unknown>>,
        );

        allSnapshotVersions = [
          ...normalizedSnapshotVersions,
          ...fallbackBulkSnapshots,
        ];

        if (hasExecuteRaw) {
          await tx.$executeRaw(Prisma.raw(buildBackupTruncateSql()));

          const insertPlans = buildTieredBackupInsertQueries({
            appConfig: normalizedAppConfigs as BackupRestoreRow[],
            contentNode: normalizedContentNodes as BackupRestoreRow[],
            media: (data.media ?? []) as BackupRestoreRow[],
            seatingTable: normalizedSeatingTables as BackupRestoreRow[],
            externalRegistry: normalizedExternalRegistries as BackupRestoreRow[],
            subEvent: normalizedSubEvents as BackupRestoreRow[],
            broadcastMessage: normalizedBroadcastMessages as BackupRestoreRow[],
            snapshotVersion: allSnapshotVersions as BackupRestoreRow[],
            invitationCode: normalizedInvitationCodes as BackupRestoreRow[],
            weddingPartyMember: (data.weddingPartyMember ?? []) as BackupRestoreRow[],
            attraction: normalizedAttractions as BackupRestoreRow[],
            registryItem: normalizedRegistryItems as BackupRestoreRow[],
            householdMember: normalizedHouseholdMembers as BackupRestoreRow[],
            contributor: normalizedContributors as BackupRestoreRow[],
            subEventAccess: normalizedSubEventAccess as BackupRestoreRow[],
            subEventRsvp: normalizedSubEventRsvps as BackupRestoreRow[],
            broadcastRecipient: normalizedBroadcastRecipients as BackupRestoreRow[],
            subEventMemberRsvp: normalizedSubEventMemberRsvps as BackupRestoreRow[],
          });

          for (const plan of insertPlans) {
            await tx.$executeRaw(toPrismaSql(plan.segments, plan.params));
          }
          return;
        }

        // Delegate fallback when mocked transaction clients omit tx.$executeRaw
        if (tx.broadcastRecipient?.deleteMany) await tx.broadcastRecipient.deleteMany();
        if (tx.broadcastMessage?.deleteMany) await tx.broadcastMessage.deleteMany();
        if (tx.subEventMemberRsvp?.deleteMany) await tx.subEventMemberRsvp.deleteMany();
        if (tx.subEventRsvp?.deleteMany) await tx.subEventRsvp.deleteMany();
        if (tx.subEventAccess?.deleteMany) await tx.subEventAccess.deleteMany();
        if (tx.subEvent?.deleteMany) await tx.subEvent.deleteMany();
        await tx.contributor.deleteMany();
        await tx.registryItem.deleteMany();
        if (tx.externalRegistry?.deleteMany) await tx.externalRegistry.deleteMany();
        if (tx.householdMember?.deleteMany) await tx.householdMember.deleteMany();
        if (tx.invitationCode?.deleteMany) await tx.invitationCode.deleteMany();
        if (tx.seatingTable?.deleteMany) await tx.seatingTable.deleteMany();
        await tx.attraction.deleteMany();
        await tx.weddingPartyMember.deleteMany();
        await tx.media.deleteMany();
        await tx.contentNode.deleteMany();
        await tx.appConfig.deleteMany();
        if (tx.snapshotVersion?.deleteMany) await tx.snapshotVersion.deleteMany();

        // Insert parent tables before child tables to satisfy foreign-key constraints
        if (normalizedAppConfigs.length) await tx.appConfig.createMany({ data: normalizedAppConfigs });
        if (normalizedContentNodes.length) await tx.contentNode.createMany({ data: normalizedContentNodes });
        if (data.media?.length) await tx.media.createMany({ data: data.media });
        if (normalizedSeatingTables.length && tx.seatingTable?.createMany) {
          await tx.seatingTable.createMany({ data: normalizedSeatingTables });
        }
        if (normalizedInvitationCodes.length && tx.invitationCode?.createMany) {
          await tx.invitationCode.createMany({ data: normalizedInvitationCodes });
        }
        if (normalizedHouseholdMembers.length && tx.householdMember?.createMany) {
          await tx.householdMember.createMany({ data: normalizedHouseholdMembers });
        }
        if (data.weddingPartyMember?.length) {
          await tx.weddingPartyMember.createMany({ data: data.weddingPartyMember });
        }
        if (normalizedAttractions.length) await tx.attraction.createMany({ data: normalizedAttractions });
        if (normalizedRegistryItems.length) await tx.registryItem.createMany({ data: normalizedRegistryItems });
        if (normalizedExternalRegistries.length && tx.externalRegistry?.createMany) {
          await tx.externalRegistry.createMany({ data: normalizedExternalRegistries });
        }
        if (normalizedContributors.length) await tx.contributor.createMany({ data: normalizedContributors });
        if (normalizedSubEvents.length && tx.subEvent?.createMany) {
          await tx.subEvent.createMany({ data: normalizedSubEvents });
        }
        if (normalizedSubEventAccess.length && tx.subEventAccess?.createMany) {
          await tx.subEventAccess.createMany({ data: normalizedSubEventAccess });
        }
        if (normalizedSubEventRsvps.length && tx.subEventRsvp?.createMany) {
          await tx.subEventRsvp.createMany({ data: normalizedSubEventRsvps });
        }
        if (normalizedSubEventMemberRsvps.length && tx.subEventMemberRsvp?.createMany) {
          await tx.subEventMemberRsvp.createMany({ data: normalizedSubEventMemberRsvps });
        }
        if (normalizedBroadcastMessages.length && tx.broadcastMessage?.createMany) {
          await tx.broadcastMessage.createMany({ data: normalizedBroadcastMessages });
        }
        if (normalizedBroadcastRecipients.length && tx.broadcastRecipient?.createMany) {
          await tx.broadcastRecipient.createMany({ data: normalizedBroadcastRecipients });
        }
        if (allSnapshotVersions.length && tx.snapshotVersion?.createMany) {
          await tx.snapshotVersion.createMany({
            data: allSnapshotVersions,
            skipDuplicates: true,
          });
        }
      },
      {
        timeout: IMPORT_TRANSACTION_TIMEOUT_MS,
        maxWait: IMPORT_TRANSACTION_MAX_WAIT_MS,
      },
    ),
  );

  clearUploadAccessCache();
  invalidatePhotoPollSnapshotCache();
  clearAppConfigCache();

  // Prune only entities whose restored snapshot count exceeds HISTORY_VERSION_LIMIT
  const snapshotCountsByEntity = new Map<
    string,
    { entityType: string; entityId: string; count: number }
  >();
  for (const snap of allSnapshotVersions) {
    const key = `${snap.entityType.toLowerCase()}:${snap.entityId}`;
    const existing = snapshotCountsByEntity.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      snapshotCountsByEntity.set(key, {
        entityType: snap.entityType,
        entityId: snap.entityId,
        count: 1,
      });
    }
  }

  const entitiesExceedingLimit: { entityType: string; entityId: string }[] = [];
  for (const entry of snapshotCountsByEntity.values()) {
    if (entry.count > env.HISTORY_VERSION_LIMIT) {
      entitiesExceedingLimit.push({
        entityType: entry.entityType,
        entityId: entry.entityId,
      });
    }
  }

  if (entitiesExceedingLimit.length > 0) {
    await pruneSnapshotsBulk(entitiesExceedingLimit);
  }

  return apiJson({ success: true });
});
