import {
  extractSnapshotSummaryLabel,
  isBatchSummaryEntityId,
  isSnapshotRestorable,
  sanitizeDemoVersionData,
  shouldIncludeSnapshotData,
  toSnapshotSummaryData,
} from '@/utils/versionSnapshots';
import {
  getActiveAppConfig,
  pushAuditVersion,
  recalculateRegistryItemTotals,
} from '../../dtoMappers';
import {
  buildBackupExportPayload,
  isDemoLandmarkShape,
} from '../../exporters';
import {
  binaryResponse,
  errorJson,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import {
  synthesizeDemoHouseholdMembersFromInvitations,
  synthesizeDemoSubEventMemberRsvps,
} from '../../seeds';
import {
  STATIC_DEMO_BACKUP_SCHEMA_VERSION,
  STATIC_DEMO_STORE_VERSION,
  type NormalizedDemoRequest,
  type StaticDemoSnapshot,
  type StaticDemoStore,
} from '../../types';

export async function handleMaintenanceWorkflowRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  // --- Version History & Audit Restore ---
  if (pathname === '/api/admin/versions' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const entityType = searchParams.get('entityType')?.trim() || '';
    const entityId = searchParams.get('entityId')?.trim() || '';
    const includeData = shouldIncludeSnapshotData(
      searchParams.get('includeData'),
      entityId,
    );
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
    const limit = Math.min(
      100,
      Math.max(1, parseInt(searchParams.get('limit') || '50', 10) || 50),
    );

    const filtered = snapshot.snapshotVersion.filter((v) => {
      if (entityType && v.entityType !== entityType) return false;
      if (entityId && v.entityId !== entityId) return false;
      return true;
    });

    const total = filtered.length;
    const totalPages = limit > 0 ? Math.ceil(total / limit) : 0;
    const items = filtered
      .slice((page - 1) * limit, page * limit)
      .map((v) => ({
        ...v,
        restorable: isSnapshotRestorable(v.entityType, v.entityId),
        summaryLabel: extractSnapshotSummaryLabel(v.entityType, v.entityId, v.data),
        data: includeData
          ? sanitizeDemoVersionData(v.data, v.entityType)
          : toSnapshotSummaryData(v.data),
      }));

    return wrapMiddlewareJson({
      items,
      pagination: {
        total,
        totalCount: total,
        page,
        currentPage: page,
        limit,
        pageSize: limit,
        totalPages,
        isPaginated: true,
      },
    });
  }

  const versionRestoreMatch = pathname.match(
    /^\/api\/admin\/versions\/([^/]+)\/restore$/,
  );
  if (versionRestoreMatch && method === 'POST') {
    const versionId = decodeURIComponent(versionRestoreMatch[1]);
    const preCheck = store
      .getSnapshot()
      .snapshotVersion.find((v) => v.id === versionId);
    if (preCheck && isBatchSummaryEntityId(preCheck.entityId)) {
      return errorJson(
        400,
        'Batch operation snapshots cannot be restored as a single record',
      );
    }
    const restored = store.mutate((draft) => {
      const version = draft.snapshotVersion.find((v) => v.id === versionId);
      if (!version) return null;
      const rawData = version.data;
      const payload =
        rawData.deleted &&
        rawData.previous &&
        typeof rawData.previous === 'object'
          ? (rawData.previous as Record<string, unknown>)
          : rawData;
      const nowIso = new Date().toISOString();

      const upsertById = <T extends { id: string }>(arr: T[], item: T) => {
        const idx = arr.findIndex((x) => x.id === item.id);
        if (idx >= 0) arr[idx] = item;
        else arr.push(item);
      };

      switch (version.entityType) {
        case 'AppConfig': {
          const cfg = getActiveAppConfig(draft);
          if (Array.isArray(payload.current) && !('partner1Name' in payload)) {
            cfg.features = payload.current as typeof cfg.features;
          } else {
            Object.assign(cfg, payload, { id: cfg.id, updatedAt: nowIso });
          }
          break;
        }
        case 'ContentNode':
        case 'ContentNode:Photo':
          upsertById(draft.contentNode, {
            ...(payload as unknown as StaticDemoSnapshot['contentNode'][number]),
            type:
              typeof payload.type === 'string' && payload.type.trim().length > 0
                ? payload.type
                : version.entityType === 'ContentNode:Photo'
                  ? 'Photo'
                  : (payload.type as string),
            id: version.entityId,
            updatedAt: nowIso,
          });
          break;
        case 'RegistryItem':
          upsertById(draft.registryItem, {
            ...(payload as unknown as StaticDemoSnapshot['registryItem'][number]),
            id: version.entityId,
            updatedAt: nowIso,
          });
          break;
        case 'ExternalRegistry':
          if (!Array.isArray(draft.externalRegistry)) {
            draft.externalRegistry = [];
          }
          upsertById(draft.externalRegistry, {
            ...(payload as unknown as StaticDemoSnapshot['externalRegistry'][number]),
            id: version.entityId,
            updatedAt: nowIso,
          });
          break;
        case 'Contributor': {
          const contrib = {
            ...(payload as unknown as StaticDemoSnapshot['contributor'][number]),
            id: version.entityId,
            updatedAt: nowIso,
          };
          upsertById(draft.contributor, contrib);
          if (contrib.registryItemId) {
            recalculateRegistryItemTotals(draft, contrib.registryItemId);
          }
          break;
        }
        case 'InvitationCode': {
          const rawInv = payload as unknown as StaticDemoSnapshot['invitationCode'][number] & {
            action?: string;
            members?: StaticDemoSnapshot['householdMember'];
          };
          const validTableId =
            rawInv.tableId &&
            draft.seatingTable.some(
              (t) => t.id === rawInv.tableId && !isDemoLandmarkShape(t.shape),
            )
              ? rawInv.tableId
              : null;
          const nextSeatNumber = validTableId ? (rawInv.seatNumber ?? null) : null;
          const nextPlusOneSeatNumbers =
            validTableId && Array.isArray(rawInv.plusOneSeatNumbers)
              ? rawInv.plusOneSeatNumbers.filter(
                (n): n is number => typeof n === 'number' && Number.isInteger(n),
              )
              : [];
          const seatDeltaActions = new Set([
            'assignSeat',
            'autoAssign',
            'assignBatch',
            'clearTable',
            'undo',
            'repackSeats',
          ]);
          const existingInv = draft.invitationCode.find(
            (inv) => inv.id === version.entityId,
          );
          if (
            typeof rawInv.action === 'string' &&
            seatDeltaActions.has(rawInv.action) &&
            typeof rawInv.code !== 'string' &&
            existingInv
          ) {
            existingInv.tableId = validTableId;
            existingInv.seatNumber = nextSeatNumber;
            existingInv.plusOneSeatNumbers = nextPlusOneSeatNumbers;
            existingInv.updatedAt = nowIso;
          } else {
            upsertById(draft.invitationCode, {
              ...rawInv,
              tableId: validTableId,
              seatNumber: nextSeatNumber,
              plusOneSeatNumbers: nextPlusOneSeatNumbers,
              id: version.entityId,
              updatedAt: nowIso,
            });
          }

          const seatSeq: Array<number | null> = validTableId
            ? [nextSeatNumber, ...nextPlusOneSeatNumbers]
            : [];
          const existingMembers = draft.householdMember
            .filter((hm) => hm.invitationCodeId === version.entityId)
            .sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
          if (existingMembers.length === 0) {
            const restoredInvRecord = draft.invitationCode.find(
              (inv) => inv.id === version.entityId,
            );
            if (Array.isArray(rawInv.members) && rawInv.members.length > 0) {
              rawInv.members.forEach((m, idx) => {
                draft.householdMember.push({
                  ...m,
                  invitationCodeId: version.entityId,
                  displayOrder: m.displayOrder ?? idx,
                  seatNumber: validTableId
                    ? (m.seatNumber ?? seatSeq[idx] ?? null)
                    : null,
                  updatedAt: nowIso,
                });
              });
            } else if (restoredInvRecord) {
              const synthesized = synthesizeDemoHouseholdMembersFromInvitations(
                [restoredInvRecord],
                nowIso,
              );
              draft.householdMember.push(...synthesized);
            }
          } else {
            existingMembers.forEach((member, idx) => {
              member.seatNumber = validTableId ? (seatSeq[idx] ?? null) : null;
              member.updatedAt = nowIso;
            });
          }
          break;
        }
        case 'SeatingTable':
          upsertById(draft.seatingTable, {
            ...(payload as unknown as StaticDemoSnapshot['seatingTable'][number]),
            id: version.entityId,
            updatedAt: nowIso,
          });
          break;
        case 'WeddingPartyMember':
          upsertById(draft.weddingPartyMember, {
            ...(payload as unknown as StaticDemoSnapshot['weddingPartyMember'][number]),
            id: version.entityId,
            updatedAt: nowIso,
          });
          break;
        case 'Attraction':
          upsertById(draft.attraction, {
            ...(payload as unknown as StaticDemoSnapshot['attraction'][number]),
            id: version.entityId,
            updatedAt: nowIso,
          });
          break;
        case 'SubEvent':
          upsertById(draft.subEvent, {
            ...(payload as unknown as StaticDemoSnapshot['subEvent'][number]),
            id: version.entityId,
            updatedAt: nowIso,
          });
          break;
        case 'Media':
          upsertById(draft.media, {
            ...(payload as unknown as StaticDemoSnapshot['media'][number]),
            id: version.entityId,
            updatedAt: nowIso,
          });
          break;
        default:
          break;
      }

      pushAuditVersion(
        draft,
        version.entityType === 'ContentNode:Photo'
          ? 'ContentNode'
          : version.entityType,
        version.entityId,
        payload,
        'Version Restore',
      );
      return {
        restored: true,
        versionId: version.id,
        entityType: version.entityType,
        entityId: version.entityId,
      };
    });

    if (!restored) {
      return errorJson(404, 'Version snapshot not found');
    }
    return wrapMiddlewareJson(restored);
  }

  // --- Backup Maintenance Export & Import ---
  if (pathname === '/api/admin/maintenance/export' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const backup = buildBackupExportPayload(snapshot);
    const jsonText = JSON.stringify(backup, null, 2);
    const dateStamp = new Date().toISOString().slice(0, 10);
    return binaryResponse(jsonText, 'application/json; charset=utf-8', {
      'Content-Disposition': `attachment; filename="wedding-backup-${dateStamp}.json"`,
    });
  }

  if (pathname === '/api/admin/maintenance/import' && method === 'POST') {
    const contentType = request.headers.get('content-type') || '';
    let parsedBackup: Record<string, unknown> | null = null;

    if (contentType.includes('multipart/form-data')) {
      try {
        const formData = await request.formData();
        const file = formData.get('file') ?? formData.get('backup');
        if (file && typeof file === 'object' && 'text' in file) {
          const text = await (file as Blob).text();
          const raw: unknown = JSON.parse(text);
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            parsedBackup = raw as Record<string, unknown>;
          }
        }
      } catch {
        return errorJson(400, 'Invalid backup JSON file.');
      }
    } else {
      const body = await readJsonBody(request);
      parsedBackup =
        body.data && typeof body.data === 'object' && !Array.isArray(body.data)
          ? (body.data as Record<string, unknown>)
          : body.tables &&
              typeof body.tables === 'object' &&
              !Array.isArray(body.tables)
            ? (body.tables as Record<string, unknown>)
            : body;
    }

    if (
      !parsedBackup ||
      !Array.isArray(parsedBackup.appConfig) ||
      parsedBackup.appConfig.length === 0
    ) {
      return errorJson(
        400,
        'Invalid v2.0 backup payload: missing required appConfig array.',
      );
    }

    const current = store.getSnapshot();
    const nowIso = new Date().toISOString();
    const restoredInvitations: StaticDemoSnapshot['invitationCode'] = Array.isArray(
      parsedBackup.invitationCode,
    )
      ? (() => {
        const nextTables = Array.isArray(parsedBackup.seatingTable)
          ? (parsedBackup.seatingTable as StaticDemoSnapshot['seatingTable'])
          : current.seatingTable;
        const validTableIds = new Set(
          nextTables
            .filter((t) => !isDemoLandmarkShape(t.shape))
            .map((t) => t.id),
        );
        return (
          parsedBackup.invitationCode as StaticDemoSnapshot['invitationCode']
        ).map((inv) => {
          const hasValidTable = Boolean(inv.tableId && validTableIds.has(inv.tableId));
          return {
            ...inv,
            tableId: hasValidTable ? inv.tableId : null,
            seatNumber: hasValidTable ? (inv.seatNumber ?? null) : null,
            plusOneSeatNumbers:
              hasValidTable && Array.isArray(inv.plusOneSeatNumbers)
                ? inv.plusOneSeatNumbers.filter(
                  (n): n is number => typeof n === 'number' && Number.isInteger(n),
                )
                : [],
          };
        });
      })()
      : current.invitationCode;

    const restoredSubEventRsvps: StaticDemoSnapshot['subEventRsvp'] = Array.isArray(
      parsedBackup.subEventRsvp,
    )
      ? (parsedBackup.subEventRsvp as StaticDemoSnapshot['subEventRsvp'])
      : current.subEventRsvp;

    const validInviteIds = new Set(restoredInvitations.map((inv) => inv.id));
    const unseatedInviteIds = new Set(
      restoredInvitations.filter((inv) => !inv.tableId).map((inv) => inv.id),
    );
    const restoredHouseholdMembers: StaticDemoSnapshot['householdMember'] =
      Array.isArray(parsedBackup.householdMember)
        ? (parsedBackup.householdMember as StaticDemoSnapshot['householdMember'])
          .filter((hm) => validInviteIds.has(hm.invitationCodeId))
          .map((hm) => ({
            ...hm,
            seatNumber: unseatedInviteIds.has(hm.invitationCodeId)
              ? null
              : (hm.seatNumber ?? null),
          }))
        : synthesizeDemoHouseholdMembersFromInvitations(restoredInvitations, nowIso);

    const validMemberIds = new Set(restoredHouseholdMembers.map((m) => m.id));
    const validRsvpIds = new Set(restoredSubEventRsvps.map((r) => r.id));
    const restoredSubEventMemberRsvps: StaticDemoSnapshot['subEventMemberRsvp'] =
      Array.isArray(parsedBackup.subEventMemberRsvp)
        ? (
          parsedBackup.subEventMemberRsvp as StaticDemoSnapshot['subEventMemberRsvp']
        ).filter(
          (mr) =>
            validRsvpIds.has(mr.subEventRsvpId) &&
              validMemberIds.has(mr.householdMemberId),
        )
        : synthesizeDemoSubEventMemberRsvps(
          restoredSubEventRsvps,
          restoredHouseholdMembers,
          nowIso,
        );

    const nextSnapshot: StaticDemoSnapshot = {
      storeVersion: STATIC_DEMO_STORE_VERSION,
      schemaVersion: STATIC_DEMO_BACKUP_SCHEMA_VERSION,
      activeArchetype: current.activeArchetype,
      isSetupMode: false,
      isAdminAuthenticated: true,
      persona: 'admin',
      themePreset: current.themePreset,
      isToolbarCollapsed: current.isToolbarCollapsed,
      setupAuthenticated: false,
      activeModules: current.activeModules,
      configOverrides: current.configOverrides,
      resetCounter: current.resetCounter,
      guestSession: current.guestSession,
      storageWarning: null,
      updatedAt: nowIso,
      appConfig: parsedBackup.appConfig as StaticDemoSnapshot['appConfig'],
      contentNode: Array.isArray(parsedBackup.contentNode)
        ? (parsedBackup.contentNode as StaticDemoSnapshot['contentNode'])
        : current.contentNode,
      media: Array.isArray(parsedBackup.media)
        ? (parsedBackup.media as StaticDemoSnapshot['media'])
        : current.media,
      seatingTable: Array.isArray(parsedBackup.seatingTable)
        ? (parsedBackup.seatingTable as StaticDemoSnapshot['seatingTable'])
        : current.seatingTable,
      invitationCode: restoredInvitations,
      householdMember: restoredHouseholdMembers,
      weddingPartyMember: Array.isArray(parsedBackup.weddingPartyMember)
        ? (parsedBackup.weddingPartyMember as StaticDemoSnapshot['weddingPartyMember'])
        : current.weddingPartyMember,
      attraction: Array.isArray(parsedBackup.attraction)
        ? (parsedBackup.attraction as StaticDemoSnapshot['attraction'])
        : current.attraction,
      registryItem: Array.isArray(parsedBackup.registryItem)
        ? (parsedBackup.registryItem as StaticDemoSnapshot['registryItem'])
        : current.registryItem,
      externalRegistry: Array.isArray(parsedBackup.externalRegistry)
        ? (parsedBackup.externalRegistry as StaticDemoSnapshot['externalRegistry'])
        : (current.externalRegistry ?? []),
      contributor: Array.isArray(parsedBackup.contributor)
        ? (parsedBackup.contributor as StaticDemoSnapshot['contributor']).map((c) => ({
          ...c,
          addressLine1: c.addressLine1 ?? null,
          addressLine2: c.addressLine2 ?? null,
          city: c.city ?? null,
          state: c.state ?? null,
          zipCode: c.zipCode ?? null,
          country: c.country ?? null,
          thankYouEmailSentAt: c.thankYouEmailSentAt ?? null,
        }))
        : current.contributor,
      subEvent: Array.isArray(parsedBackup.subEvent)
        ? (parsedBackup.subEvent as StaticDemoSnapshot['subEvent'])
        : current.subEvent,
      subEventAccess: Array.isArray(parsedBackup.subEventAccess)
        ? (parsedBackup.subEventAccess as StaticDemoSnapshot['subEventAccess'])
        : current.subEventAccess,
      subEventRsvp: restoredSubEventRsvps,
      subEventMemberRsvp: restoredSubEventMemberRsvps,
      broadcastMessage: Array.isArray(parsedBackup.broadcastMessage)
        ? (parsedBackup.broadcastMessage as StaticDemoSnapshot['broadcastMessage'])
        : current.broadcastMessage,
      broadcastRecipient: Array.isArray(parsedBackup.broadcastRecipient)
        ? (parsedBackup.broadcastRecipient as StaticDemoSnapshot['broadcastRecipient'])
        : current.broadcastRecipient,
      snapshotVersion: Array.isArray(parsedBackup.snapshotVersion)
        ? (parsedBackup.snapshotVersion as StaticDemoSnapshot['snapshotVersion'])
        : current.snapshotVersion,
    };

    store.replaceSnapshot(nextSnapshot);

    return wrapMiddlewareJson({
      success: true,
      message: 'Database backup imported successfully.',
      restoredCounts: {
        appConfig: nextSnapshot.appConfig.length,
        registryItem: nextSnapshot.registryItem.length,
        externalRegistry: nextSnapshot.externalRegistry.length,
        invitationCode: nextSnapshot.invitationCode.length,
        seatingTable: nextSnapshot.seatingTable.length,
        subEvent: nextSnapshot.subEvent.length,
        contentNode: nextSnapshot.contentNode.length,
      },
    });
  }

  return null;
}
