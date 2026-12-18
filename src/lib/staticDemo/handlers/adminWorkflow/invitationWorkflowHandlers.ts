import { hasAddressCollectionTag } from '@/utils/addressCollectionTag';
import { splitMemberFullName } from '@/utils/invitationValidation';
import {
  getOrderedDemoHouseholdMembers,
  pushAuditVersion,
  toInvitationCodeDto,
  toInvitationSubEventRsvps,
} from '../../dtoMappers';
import { buildInvitationCodesCsv } from '../../exporters';
import {
  binaryResponse,
  errorJson,
  generateDemoId,
  readJsonBody,
  wrapMiddlewareJson,
} from '../../responseHelpers';
import { synthesizeDemoHouseholdMembersFromInvitations } from '../../seeds';
import type {
  DemoHouseholdMemberRecord,
  DemoHouseholdRole,
  DemoInvitationCodeRecord,
  DemoRsvpStatus,
  DemoSubEventMemberRsvpRecord,
  DemoSubEventRsvpRecord,
  NormalizedDemoRequest,
  StaticDemoStore,
} from '../../types';

export async function handleInvitationWorkflowRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  const { method, pathname, searchParams, request } = req;

  // --- Invitation Codes Workflows ---
  if (pathname === '/api/admin/invitation-codes/catalog' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const search = searchParams.get('search')?.trim().toLowerCase() || '';
    const orderBy = searchParams.get('orderBy')?.trim() || 'createdAt';
    const orderDir =
      searchParams.get('orderDir')?.trim().toLowerCase() === 'asc' ? 'asc' : 'desc';
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
    const limit = Math.min(
      1000,
      Math.max(1, parseInt(searchParams.get('limit') || '1000', 10) || 1000),
    );
    const filtered = snapshot.invitationCode
      .filter((inv) => {
        if (!search) return true;
        if (
          inv.guestName.toLowerCase().includes(search) ||
          inv.code.toLowerCase().includes(search) ||
          (inv.householdName ?? '').toLowerCase().includes(search) ||
          (inv.partyGroup ?? '').toLowerCase().includes(search) ||
          (inv.dietaryNotes ?? '').toLowerCase().includes(search) ||
          (inv.email ?? '').toLowerCase().includes(search)
        ) {
          return true;
        }
        return (snapshot.householdMember ?? []).some(
          (m) =>
            m.invitationCodeId === inv.id &&
            (m.fullName.toLowerCase().includes(search) ||
              (m.email ?? '').toLowerCase().includes(search) ||
              (m.phone ?? '').toLowerCase().includes(search) ||
              (m.dietaryNotes ?? '').toLowerCase().includes(search)),
        );
      })
      .slice()
      .sort((a, b) => {
        const valA =
          orderBy === 'code'
            ? a.code
            : orderBy === 'guestName'
              ? a.guestName
              : orderBy === 'id'
                ? a.id
                : a.createdAt;
        const valB =
          orderBy === 'code'
            ? b.code
            : orderBy === 'guestName'
              ? b.guestName
              : orderBy === 'id'
                ? b.id
                : b.createdAt;
        const cmp = String(valA).localeCompare(String(valB));
        return orderDir === 'asc' ? cmp : -cmp;
      });
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const items = filtered
      .slice((page - 1) * limit, page * limit)
      .map((inv) => ({
        ...inv,
        plusOneSeatNumbers: Array.isArray(inv.plusOneSeatNumbers)
          ? inv.plusOneSeatNumbers
          : [],
        members: getOrderedDemoHouseholdMembers(snapshot, inv),
        subEventRsvps: toInvitationSubEventRsvps(snapshot, inv.id),
      }));
    return wrapMiddlewareJson(
      {
        items,
        total,
        page,
        limit,
        totalPages,
      },
      {
        headers: {
          'X-Total-Count': String(total),
          'X-Page': String(page),
          'X-Limit': String(limit),
          'X-Total-Pages': String(totalPages),
        },
      },
    );
  }

  if (
    (pathname === '/api/admin/invitation-codes/validate' ||
      pathname === '/api/admin/invitation-codes/batch/validate') &&
    method === 'POST'
  ) {
    const body = await readJsonBody(request);
    const records = Array.isArray(body.records) ? body.records : [];
    const snapshot = store.getSnapshot();
    const existingCodes = new Set(
      snapshot.invitationCode.map((i) => i.code.toUpperCase()),
    );
    const seenBatchCodes = new Set<string>();
    let invalidRows = 0;
    let duplicateCodes = 0;
    let dbCollisions = 0;

    const rows = records.map((raw, index) => {
      const rec =
        raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
      const guestName =
        typeof rec.guestName === 'string' ? rec.guestName.trim() : '';
      const code =
        typeof rec.code === 'string' ? rec.code.trim().toUpperCase() : '';
      const errors: string[] = [];
      const warnings: string[] = [];
      if (!guestName) {
        errors.push('Guest name is required.');
      }
      let hasCollision = false;
      if (code) {
        if (seenBatchCodes.has(code)) {
          duplicateCodes += 1;
          warnings.push(`Duplicate code ${code} in batch.`);
        }
        seenBatchCodes.add(code);
        if (existingCodes.has(code)) {
          hasCollision = true;
          dbCollisions += 1;
          warnings.push(`Code ${code} already exists.`);
        }
      }
      const isValid = errors.length === 0;
      if (!isValid) invalidRows += 1;
      return {
        ...rec,
        rowNumber: index + 1,
        isValid,
        errors,
        warnings,
        hasCollision,
      };
    });

    return wrapMiddlewareJson({
      success: true,
      summary: {
        totalRows: rows.length,
        validRows: rows.length - invalidRows,
        invalidRows,
        duplicateCodes,
        dbCollisions,
      },
      rows,
    });
  }

  if (pathname === '/api/admin/invitation-codes/import' && method === 'POST') {
    const body = await readJsonBody(request);
    const records = Array.isArray(body.records)
      ? (body.records as Array<Record<string, unknown>>)
      : Array.isArray(body.items)
        ? (body.items as Array<Record<string, unknown>>)
        : [];
    const createdDtos = store.mutate((draft) => {
      const nowIso = new Date().toISOString();
      const createdInvites: DemoInvitationCodeRecord[] = [];
      records.forEach((rec, idx) => {
        const invId = generateDemoId(`inv-import-${idx}`);
        const rawMembers = Array.isArray(rec.members)
          ? (rec.members as Array<Record<string, unknown>>)
          : null;
        const explicitMembers: DemoHouseholdMemberRecord[] | null =
          rawMembers && rawMembers.length > 0
            ? rawMembers.map((m, mIdx) => {
              const fullName = String(m.fullName || `Guest #${mIdx + 1}`).trim();
              const split = splitMemberFullName(fullName);
              const role: DemoHouseholdRole =
                mIdx === 0
                  ? 'PRIMARY'
                  : m.role === 'PARTNER' || m.role === 'CHILD' || m.role === 'PLUS_ONE'
                    ? m.role
                    : 'PARTNER';
              return {
                id: `${invId}-member-${mIdx + 1}`,
                invitationCodeId: invId,
                fullName,
                firstName: typeof m.firstName === 'string' ? m.firstName : split.firstName,
                lastName: typeof m.lastName === 'string' ? m.lastName : split.lastName,
                role,
                email: typeof m.email === 'string' && m.email.trim() ? m.email.trim() : null,
                phone: typeof m.phone === 'string' && m.phone.trim() ? m.phone.trim() : null,
                dietaryNotes:
                  typeof m.dietaryNotes === 'string' && m.dietaryNotes.trim()
                    ? m.dietaryNotes.trim()
                    : null,
                tags: Array.isArray(m.tags) ? m.tags.map(String) : [],
                displayOrder: mIdx,
                seatNumber: null,
                createdAt: nowIso,
                updatedAt: nowIso,
              };
            })
            : null;
        const inv: DemoInvitationCodeRecord = {
          id: invId,
          code: String(rec.code || `IMPORT${100 + idx}`).toUpperCase(),
          guestName: String(rec.guestName || `Imported Guest ${idx + 1}`),
          householdName: typeof rec.householdName === 'string' ? rec.householdName : null,
          email: typeof rec.email === 'string' && rec.email.trim() ? rec.email.trim() : null,
          addressLine1: typeof rec.addressLine1 === 'string' ? rec.addressLine1 : null,
          addressLine2: typeof rec.addressLine2 === 'string' ? rec.addressLine2 : null,
          city: typeof rec.city === 'string' ? rec.city : null,
          state: typeof rec.state === 'string' ? rec.state : null,
          zipCode: typeof rec.zipCode === 'string' ? rec.zipCode : null,
          country: typeof rec.country === 'string' ? rec.country : null,
          dietaryNotes: typeof rec.dietaryNotes === 'string' ? rec.dietaryNotes : null,
          partyGroup: typeof rec.partyGroup === 'string' ? rec.partyGroup : 'Imported',
          partyTags: Array.isArray(rec.partyTags) ? rec.partyTags.map(String) : [],
          plusOneAllocations: explicitMembers
            ? Math.max(Number(rec.plusOneAllocations || 0), explicitMembers.length - 1)
            : Number(rec.plusOneAllocations || 0),
          plusOneFirstName:
            typeof rec.plusOneFirstName === 'string' ? rec.plusOneFirstName : null,
          plusOneLastName:
            typeof rec.plusOneLastName === 'string' ? rec.plusOneLastName : null,
          extraFields:
            rec.extraFields && typeof rec.extraFields === 'object'
              ? (rec.extraFields as Record<string, unknown>)
              : null,
          used: false,
          usedAt: null,
          tableId: null,
          seatNumber: null,
          plusOneSeatNumbers: [],
          isSample: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        draft.invitationCode.push(inv);
        const membersToInsert =
          explicitMembers ?? synthesizeDemoHouseholdMembersFromInvitations([inv], nowIso);
        draft.householdMember.push(...membersToInsert);
        pushAuditVersion(draft, 'InvitationCode', inv.id, inv);
        createdInvites.push(inv);
      });
      return createdInvites.map((inv) => toInvitationCodeDto(draft, inv));
    });
    return wrapMiddlewareJson({
      success: true,
      count: createdDtos.length,
      imported: createdDtos.length,
      records: createdDtos,
      importedCount: createdDtos.length,
      createdCount: createdDtos.length,
      updatedCount: 0,
      skippedCount: 0,
      items: createdDtos,
    });
  }

  if (pathname === '/api/admin/invitation-codes/batch' && method === 'POST') {
    const body = await readJsonBody(request);
    if (Array.isArray(body.ids)) {
      const ids = body.ids.filter((id): id is string => typeof id === 'string');
      const patch =
        body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
          ? (body.payload as Record<string, unknown>)
          : body;
      const updated = store.mutate((draft) => {
        const list: DemoInvitationCodeRecord[] = [];
        const nowIso = new Date().toISOString();
        for (const id of ids) {
          const inv = draft.invitationCode.find((i) => i.id === id);
          if (!inv) continue;
          if (Array.isArray(patch.partyTags)) {
            inv.partyTags = patch.partyTags.filter(
              (t): t is string => typeof t === 'string',
            );
          } else if (Array.isArray(patch.tags)) {
            const incomingTags = patch.tags
              .filter((t): t is string => typeof t === 'string')
              .map((t) => t.trim())
              .filter(Boolean);
            const incomingLower = new Set(
              incomingTags.map((t) => t.toLowerCase()),
            );
            const tagAction =
              patch.action === 'remove' || patch.action === 'replace'
                ? patch.action
                : 'add';
            if (tagAction === 'replace') {
              inv.partyTags = [...incomingTags];
            } else if (tagAction === 'remove') {
              inv.partyTags = inv.partyTags.filter(
                (existing) => !incomingLower.has(existing.trim().toLowerCase()),
              );
            } else {
              const existingLower = new Set(
                inv.partyTags.map((t) => t.trim().toLowerCase()),
              );
              for (const tag of incomingTags) {
                if (!existingLower.has(tag.toLowerCase())) {
                  inv.partyTags.push(tag);
                  existingLower.add(tag.toLowerCase());
                }
              }
            }
          }
          if (typeof patch.partyGroup === 'string') {
            inv.partyGroup = patch.partyGroup;
          }
          if (patch.plusOneAllocations !== undefined) {
            inv.plusOneAllocations = Math.max(
              0,
              Number(patch.plusOneAllocations) || 0,
            );
          }
          inv.updatedAt = nowIso;
          list.push({ ...inv });
        }
        return list;
      });
      return wrapMiddlewareJson({
        success: true,
        count: ids.length,
        updatedCount: ids.length,
        records: updated,
      });
    }

    const rawRecords = Array.isArray(body.records) ? body.records : [];
    const strategy =
      typeof body.collisionStrategy === 'string'
        ? body.collisionStrategy
        : 'skip';

    const outcome = store.mutate((draft) => {
      let imported = 0;
      let skipped = 0;
      let updatedCount = 0;
      const saved: DemoInvitationCodeRecord[] = [];
      const nowIso = new Date().toISOString();

      rawRecords.forEach((raw, idx) => {
        if (!raw || typeof raw !== 'object') return;
        const entry = raw as Record<string, unknown>;
        const guestName =
          typeof entry.guestName === 'string' && entry.guestName.trim()
            ? entry.guestName.trim()
            : '';
        if (!guestName) {
          skipped += 1;
          return;
        }
        const code =
          typeof entry.code === 'string' && entry.code.trim()
            ? entry.code.trim().toUpperCase()
            : `IMP${Date.now().toString(36).slice(-4).toUpperCase()}${idx + 1}`;

        const existing = draft.invitationCode.find(
          (i) => i.code.toUpperCase() === code,
        );
        if (existing) {
          if (strategy === 'overwrite' || strategy === 'update') {
            existing.guestName = guestName;
            if (typeof entry.email === 'string') existing.email = entry.email;
            if (typeof entry.householdName === 'string') {
              existing.householdName = entry.householdName;
            }
            existing.updatedAt = nowIso;
            updatedCount += 1;
            saved.push({ ...existing });
          } else {
            skipped += 1;
          }
          return;
        }

        const created: DemoInvitationCodeRecord = {
          id: generateDemoId('inv'),
          code,
          guestName,
          email:
            typeof entry.email === 'string' && entry.email.trim()
              ? entry.email.trim()
              : null,
          addressLine1:
            typeof entry.addressLine1 === 'string' ? entry.addressLine1 : null,
          addressLine2:
            typeof entry.addressLine2 === 'string' ? entry.addressLine2 : null,
          city: typeof entry.city === 'string' ? entry.city : null,
          state: typeof entry.state === 'string' ? entry.state : null,
          zipCode: typeof entry.zipCode === 'string' ? entry.zipCode : null,
          country:
            typeof entry.country === 'string' ? entry.country : 'United States',
          dietaryNotes:
            typeof entry.dietaryNotes === 'string' ? entry.dietaryNotes : null,
          plusOneAllocations: Math.max(
            0,
            Number(entry.plusOneAllocations ?? 0) || 0,
          ),
          plusOneFirstName: null,
          plusOneLastName: null,
          householdName:
            typeof entry.householdName === 'string'
              ? entry.householdName
              : guestName,
          partyGroup:
            typeof entry.partyGroup === 'string' ? entry.partyGroup : null,
          partyTags: Array.isArray(entry.partyTags)
            ? entry.partyTags.filter((t): t is string => typeof t === 'string')
            : [],
          extraFields: null,
          used: false,
          usedAt: null,
          tableId: null,
          seatNumber: null,
          plusOneSeatNumbers: [],
          isSample: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        draft.invitationCode.push(created);
        const rawMembers = Array.isArray(entry.members) ? entry.members : [];
        if (rawMembers.length > 0) {
          rawMembers.forEach((rawMember, mIdx) => {
            if (!rawMember || typeof rawMember !== 'object') return;
            const rm = rawMember as Record<string, unknown>;
            const mFullName =
              typeof rm.fullName === 'string' && rm.fullName.trim()
                ? rm.fullName.trim()
                : mIdx === 0
                  ? guestName
                  : '';
            if (!mFullName) return;
            const parts = splitMemberFullName(mFullName);
            const roleRaw = typeof rm.role === 'string' ? rm.role.toUpperCase() : '';
            const role: DemoHouseholdRole =
              mIdx === 0
                ? 'PRIMARY'
                : roleRaw === 'PARTNER' || roleRaw === 'CHILD' || roleRaw === 'PLUS_ONE'
                  ? roleRaw
                  : 'PLUS_ONE';
            draft.householdMember.push({
              id: generateDemoId('member'),
              invitationCodeId: created.id,
              firstName: parts.firstName,
              lastName: parts.lastName,
              fullName: mFullName,
              role,
              email:
                typeof rm.email === 'string' && rm.email.trim()
                  ? rm.email.trim()
                  : mIdx === 0
                    ? created.email
                    : null,
              phone:
                typeof rm.phone === 'string' && rm.phone.trim()
                  ? rm.phone.trim()
                  : null,
              dietaryNotes:
                typeof rm.dietaryNotes === 'string' && rm.dietaryNotes.trim()
                  ? rm.dietaryNotes.trim()
                  : mIdx === 0
                    ? created.dietaryNotes
                    : null,
              tags: Array.isArray(rm.tags)
                ? rm.tags.filter((t): t is string => typeof t === 'string')
                : [],
              displayOrder: mIdx,
              seatNumber: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
          });
          created.plusOneAllocations = Math.max(
            created.plusOneAllocations,
            rawMembers.length - 1,
          );
        } else {
          draft.householdMember.push(
            ...synthesizeDemoHouseholdMembersFromInvitations([created], nowIso),
          );
        }
        imported += 1;
        saved.push(created);
      });

      return { imported, skipped, updatedCount, saved };
    });

    return wrapMiddlewareJson({
      success: true,
      count: outcome.imported + outcome.updatedCount,
      imported: outcome.imported,
      skipped: outcome.skipped,
      updated: outcome.updatedCount,
      records: outcome.saved,
    });
  }

  if (pathname === '/api/admin/invitation-codes/merge' && method === 'POST') {
    const body = await readJsonBody(request);
    const primaryId =
      typeof body.primaryId === 'string' ? body.primaryId.trim() : '';
    const secondaryIds = Array.isArray(body.secondaryIds)
      ? body.secondaryIds.filter((id): id is string => typeof id === 'string')
      : [];

    if (!primaryId) {
      return errorJson(400, 'Primary invitation ID is required');
    }

    if (body.dryRun === true) {
      const snapshot = store.getSnapshot();
      const primary = snapshot.invitationCode.find((i) => i.id === primaryId);
      const distinctSecondaries = secondaryIds.filter((id) => id !== primaryId);
      const secondaries = snapshot.invitationCode.filter((i) =>
        distinctSecondaries.includes(i.id),
      );
      const primaryMembers = primary
        ? getOrderedDemoHouseholdMembers(snapshot, primary)
        : [];
      const resolvedTableId =
        body.targetTableId !== undefined
          ? (typeof body.targetTableId === 'string' ? body.targetTableId : null)
          : (primary?.tableId ??
              secondaries.find((s) => Boolean(s.tableId))?.tableId ??
              null);
      const availableTables = snapshot.seatingTable.map((t) => ({
        id: t.id,
        name: t.name,
        capacity: t.capacity,
      }));
      const resolvedTable = availableTables.find((t) => t.id === resolvedTableId) ?? null;
      const previewMembers = [
        ...(primary
          ? primaryMembers.map((pm) => ({
            id: pm.id,
            invitationCodeId: primary.id,
            invitationCode: primary.code || primary.id,
            isFromPrimary: true,
            fullName: pm.fullName,
            firstName: pm.firstName ?? null,
            lastName: pm.lastName ?? null,
            role: pm.role,
            suggestedAction: 'keep' as const,
            suggestedTargetMemberId: null,
            suggestedRole: pm.role,
            email: pm.email ?? null,
            phone: pm.phone ?? null,
            dietaryNotes: pm.dietaryNotes ?? null,
            sourceTableId: primary.tableId ?? null,
            sourceTableName:
              availableTables.find((t) => t.id === primary.tableId)?.name ?? null,
            sourceSeatNumber: pm.seatNumber ?? null,
            resolvedSeatNumber:
              primary.tableId === resolvedTableId ? (pm.seatNumber ?? null) : null,
            seatRemapped: false,
            crossTableCleared: Boolean(
              primary.tableId && primary.tableId !== resolvedTableId,
            ),
            rsvps: [],
          }))
          : []),
        ...secondaries.flatMap((sec) =>
          getOrderedDemoHouseholdMembers(snapshot, sec).map((sm) => {
            const matchedPrimary = primaryMembers.find(
              (pm) =>
                pm.fullName.trim().toLowerCase() ===
                sm.fullName.trim().toLowerCase(),
            );
            return {
              id: sm.id,
              invitationCodeId: sec.id,
              invitationCode: sec.code || sec.id,
              isFromPrimary: false,
              fullName: sm.fullName,
              firstName: sm.firstName ?? null,
              lastName: sm.lastName ?? null,
              role: sm.role,
              suggestedAction: matchedPrimary ? ('pair' as const) : ('keep' as const),
              suggestedTargetMemberId: matchedPrimary?.id ?? null,
              suggestedRole: sm.role === 'PRIMARY' ? ('PARTNER' as const) : sm.role,
              email: sm.email ?? null,
              phone: sm.phone ?? null,
              dietaryNotes: sm.dietaryNotes ?? null,
              sourceTableId: sec.tableId ?? null,
              sourceTableName:
                availableTables.find((t) => t.id === sec.tableId)?.name ?? null,
              sourceSeatNumber: sm.seatNumber ?? null,
              resolvedSeatNumber:
                sec.tableId === resolvedTableId ? (sm.seatNumber ?? null) : null,
              seatRemapped: false,
              crossTableCleared: Boolean(
                sec.tableId && sec.tableId !== resolvedTableId,
              ),
              rsvps: [],
            };
          }),
        ),
      ];
      return wrapMiddlewareJson({
        success: true,
        dryRun: true,
        primaryId,
        secondaryIds: distinctSecondaries,
        resolvedTableId,
        resolvedTableName: resolvedTable?.name ?? null,
        resolvedTableCapacity: resolvedTable?.capacity ?? null,
        availableTables,
        members: previewMembers,
        rsvpConflicts: [],
      });
    }

    const merged = store.mutate((draft) => {
      const primary = draft.invitationCode.find((i) => i.id === primaryId);
      if (!primary) {
        return {
          record: {
            id: primaryId,
            code: 'MERGED01',
            guestName: 'Merged Guest',
            used: false,
            partyTags: [],
          },
          mergedCount: secondaryIds.length,
          transferredCounts: {
            contributors: 0,
            subEventAccesses: 0,
            subEventRsvps: 0,
            broadcastRecipients: 0,
            seatTransferred: false,
          },
        };
      }

      const secSet = new Set(secondaryIds.filter((id) => id !== primaryId));
      let contributors = 0;
      let subEventAccesses = 0;
      let subEventRsvps = 0;
      let broadcastRecipients = 0;
      let seatTransferred = false;

      for (const secId of secSet) {
        const sec = draft.invitationCode.find((i) => i.id === secId);
        if (!sec) continue;
        if (!primary.email && sec.email) primary.email = sec.email;
        if (!primary.addressLine1 && sec.addressLine1) {
          primary.addressLine1 = sec.addressLine1;
          primary.city = sec.city;
          primary.state = sec.state;
          primary.zipCode = sec.zipCode;
        }
        if (!primary.tableId && sec.tableId) {
          primary.tableId = sec.tableId;
          primary.seatNumber = sec.seatNumber;
          primary.plusOneSeatNumbers = Array.isArray(sec.plusOneSeatNumbers)
            ? [...sec.plusOneSeatNumbers]
            : [];
          seatTransferred = true;
        }
        primary.partyTags = Array.from(
          new Set([...primary.partyTags, ...sec.partyTags]),
        );
      }

      for (const c of draft.contributor) {
        if (c.invitationCodeId && secSet.has(c.invitationCodeId)) {
          c.invitationCodeId = primary.id;
          contributors += 1;
        }
      }
      for (const acc of draft.subEventAccess) {
        if (secSet.has(acc.invitationCodeId)) {
          if (
            !draft.subEventAccess.some(
              (a) =>
                a.subEventId === acc.subEventId &&
                a.invitationCodeId === primary.id,
            )
          ) {
            acc.invitationCodeId = primary.id;
            subEventAccesses += 1;
          }
        }
      }
      for (const rsvp of draft.subEventRsvp) {
        if (secSet.has(rsvp.invitationCodeId)) {
          if (
            !draft.subEventRsvp.some(
              (r) =>
                r.subEventId === rsvp.subEventId &&
                r.invitationCodeId === primary.id,
            )
          ) {
            rsvp.invitationCodeId = primary.id;
            subEventRsvps += 1;
          }
        }
      }
      for (const br of draft.broadcastRecipient) {
        if (br.invitationCodeId && secSet.has(br.invitationCodeId)) {
          br.invitationCodeId = primary.id;
          broadcastRecipients += 1;
        }
      }

      const nowIso = new Date().toISOString();
      if (!draft.householdMember.some((m) => m.invitationCodeId === primary.id)) {
        draft.householdMember.push(
          ...synthesizeDemoHouseholdMembersFromInvitations([primary], nowIso),
        );
      }
      let nextOrder = draft.householdMember.filter(
        (m) => m.invitationCodeId === primary.id,
      ).length;
      for (const secId of secSet) {
        const sec = draft.invitationCode.find((i) => i.id === secId);
        const secMembers = sec ? getOrderedDemoHouseholdMembers(draft, sec) : [];
        for (const sm of secMembers) {
          const alreadyExists = draft.householdMember.some(
            (pm) =>
              pm.invitationCodeId === primary.id &&
              pm.fullName.trim().toLowerCase() === sm.fullName.trim().toLowerCase(),
          );
          if (alreadyExists) continue;
          draft.householdMember.push({
            ...sm,
            id: generateDemoId('member'),
            invitationCodeId: primary.id,
            role: sm.role === 'PRIMARY' ? 'PARTNER' : sm.role,
            displayOrder: nextOrder++,
            seatNumber: null,
            updatedAt: nowIso,
          });
        }
      }
      primary.plusOneAllocations = Math.max(
        primary.plusOneAllocations,
        nextOrder - 1,
      );

      const removedRsvpIds = new Set(
        draft.subEventRsvp
          .filter((r) => secSet.has(r.invitationCodeId))
          .map((r) => r.id),
      );
      const beforeLen = draft.invitationCode.length;
      draft.invitationCode = draft.invitationCode.filter(
        (i) => !secSet.has(i.id),
      );
      draft.householdMember = draft.householdMember.filter(
        (m) => !secSet.has(m.invitationCodeId),
      );
      draft.subEventAccess = draft.subEventAccess.filter(
        (a) => !secSet.has(a.invitationCodeId),
      );
      draft.subEventRsvp = draft.subEventRsvp.filter(
        (r) => !secSet.has(r.invitationCodeId),
      );
      draft.subEventMemberRsvp = draft.subEventMemberRsvp.filter(
        (mr) => !removedRsvpIds.has(mr.subEventRsvpId),
      );
      primary.updatedAt = nowIso;
      pushAuditVersion(draft, 'InvitationCode', primary.id, primary);

      return {
        record: toInvitationCodeDto(draft, primary),
        mergedCount: beforeLen - draft.invitationCode.length,
        transferredCounts: {
          contributors,
          subEventAccesses,
          subEventRsvps,
          broadcastRecipients,
          seatTransferred,
        },
      };
    });

    return wrapMiddlewareJson({
      success: true,
      ...merged,
    });
  }

  if (pathname === '/api/admin/invitation-codes/rsvps') {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const invitationCodeId =
        searchParams.get('invitationCodeId') || 'inv-mock';
      const invite = snapshot.invitationCode.find(
        (i) => i.id === invitationCodeId,
      );
      if (!invite) {
        return wrapMiddlewareJson({
          invitationCode: {
            id: invitationCodeId,
            code: 'MOCKCODE',
            guestName: 'Mock Guest',
            plusOneAllocations: 1,
            dietaryNotes: '',
            used: false,
            partyTags: [],
          },
          subEvents: snapshot.subEvent,
          rsvps: [],
        });
      }
      const members = getOrderedDemoHouseholdMembers(snapshot, invite);
      const memberById = new Map(members.map((m) => [m.id, m]));
      const rsvps = snapshot.subEventRsvp
        .filter((r) => r.invitationCodeId === invite.id)
        .map((r) => ({
          ...r,
          memberRsvps: (snapshot.subEventMemberRsvp ?? [])
            .filter((mr) => mr.subEventRsvpId === r.id)
            .map((mr) => ({
              ...mr,
              member: memberById.get(mr.householdMemberId) ?? undefined,
            })),
        }));
      return wrapMiddlewareJson({
        invitationCode: {
          ...invite,
          members,
        },
        subEvents: snapshot.subEvent,
        rsvps,
      });
    }

    if (method === 'PUT') {
      const body = await readJsonBody(request);
      if (Array.isArray(body.invitationCodeIds)) {
        const ids = body.invitationCodeIds.filter(
          (id): id is string => typeof id === 'string',
        );
        const subEventId =
          typeof body.subEventId === 'string' ? body.subEventId : '';
        const rawStatus =
          typeof body.status === 'string'
            ? body.status.toLowerCase()
            : 'attending';
        const status: DemoRsvpStatus =
          rawStatus === 'declined' || rawStatus === 'pending'
            ? rawStatus
            : 'attending';

        const updatedRecords = store.mutate((draft) => {
          const nowIso = new Date().toISOString();
          const targetEventIds = subEventId
            ? [subEventId]
            : draft.subEvent.map((e) => e.id);
          const touched: DemoSubEventRsvpRecord[] = [];

          for (const invId of ids) {
            const inv = draft.invitationCode.find((i) => i.id === invId);
            if (inv) {
              inv.used = status !== 'pending';
              inv.updatedAt = nowIso;
            }
            for (const evId of targetEventIds) {
              const idx = draft.subEventRsvp.findIndex(
                (r) => r.invitationCodeId === invId && r.subEventId === evId,
              );
              const rec: DemoSubEventRsvpRecord = {
                id: idx >= 0 ? draft.subEventRsvp[idx].id : generateDemoId('rsvp'),
                subEventId: evId,
                invitationCodeId: invId,
                status,
                plusOneCount: idx >= 0 ? draft.subEventRsvp[idx].plusOneCount : 0,
                dietaryNotes: idx >= 0 ? draft.subEventRsvp[idx].dietaryNotes : '',
                mealSelections:
                  idx >= 0 ? draft.subEventRsvp[idx].mealSelections : [],
                customAnswers:
                  idx >= 0 ? draft.subEventRsvp[idx].customAnswers : {},
                plusOneNames: idx >= 0 ? draft.subEventRsvp[idx].plusOneNames : [],
                createdAt:
                  idx >= 0 ? draft.subEventRsvp[idx].createdAt : nowIso,
                updatedAt: nowIso,
              };
              if (idx >= 0) draft.subEventRsvp[idx] = rec;
              else draft.subEventRsvp.push(rec);
              touched.push(rec);
            }
          }
          return touched;
        });

        return wrapMiddlewareJson({
          updatedCount: ids.length,
          records: updatedRecords,
        });
      }

      const invitationCodeId =
        typeof body.invitationCodeId === 'string'
          ? body.invitationCodeId
          : 'inv-mock';
      const result = store.mutate((draft) => {
        const inv = draft.invitationCode.find((i) => i.id === invitationCodeId);
        const nowIso = new Date().toISOString();
        if (inv && !draft.householdMember.some((m) => m.invitationCodeId === inv.id)) {
          draft.householdMember.push(
            ...synthesizeDemoHouseholdMembersFromInvitations([inv], nowIso),
          );
        }
        const inviteMembers = inv ? getOrderedDemoHouseholdMembers(draft, inv) : [];
        const validMemberIds = new Set(inviteMembers.map((m) => m.id));
        const incomingRsvps = Array.isArray(body.rsvps) ? body.rsvps : [];

        for (const raw of incomingRsvps) {
          if (!raw || typeof raw !== 'object') continue;
          const entry = raw as Record<string, unknown>;
          const evId =
            typeof entry.subEventId === 'string' ? entry.subEventId : '';
          if (!evId) continue;

          const rawMemberRsvps = Array.isArray(entry.memberRsvps)
            ? entry.memberRsvps.filter(
              (mr): mr is Record<string, unknown> =>
                Boolean(mr && typeof mr === 'object') &&
                  typeof (mr as Record<string, unknown>).householdMemberId === 'string' &&
                  (validMemberIds.size === 0 ||
                    validMemberIds.has(
                      (mr as Record<string, unknown>).householdMemberId as string,
                    )),
            )
            : [];
          const hasExplicitMembers = rawMemberRsvps.length > 0;
          const attendingMembers = rawMemberRsvps.filter(
            (mr) => String(mr.status ?? '').toLowerCase() === 'attending',
          );
          const allMembersPending =
            hasExplicitMembers &&
            rawMemberRsvps.every(
              (mr) => String(mr.status ?? '').toLowerCase() === 'pending',
            );

          const stRaw =
            typeof entry.status === 'string'
              ? entry.status.toLowerCase()
              : 'attending';
          const status: DemoRsvpStatus = hasExplicitMembers
            ? attendingMembers.length > 0
              ? 'attending'
              : allMembersPending
                ? 'pending'
                : 'declined'
            : stRaw === 'declined' || stRaw === 'pending'
              ? stRaw
              : 'attending';
          const plusOneCount = hasExplicitMembers
            ? Math.max(0, attendingMembers.length - 1)
            : Math.max(0, Number(entry.plusOneCount ?? 0) || 0);
          const idx = draft.subEventRsvp.findIndex(
            (r) =>
              r.invitationCodeId === invitationCodeId && r.subEventId === evId,
          );
          const rsvpId = idx >= 0 ? draft.subEventRsvp[idx].id : generateDemoId('rsvp');
          const mealSelections = hasExplicitMembers
            ? attendingMembers
              .map((mr) =>
                typeof mr.mealOptionId === 'string' ? mr.mealOptionId.trim() : '',
              )
              .filter(Boolean)
            : Array.isArray(entry.mealSelections)
              ? entry.mealSelections.filter(
                (m): m is string => typeof m === 'string',
              )
              : [];
          const plusOneNames = hasExplicitMembers
            ? attendingMembers
              .map((mr) =>
                inviteMembers.find((m) => m.id === mr.householdMemberId),
              )
              .filter(
                (m): m is DemoHouseholdMemberRecord =>
                  Boolean(m && m.role !== 'PRIMARY'),
              )
              .map((m) => m.fullName)
            : Array.isArray(entry.plusOneNames)
              ? entry.plusOneNames.filter(
                (n): n is string => typeof n === 'string',
              )
              : [];

          const rec: DemoSubEventRsvpRecord = {
            id: rsvpId,
            subEventId: evId,
            invitationCodeId,
            status,
            plusOneCount,
            dietaryNotes:
              typeof entry.dietaryNotes === 'string' ? entry.dietaryNotes : '',
            mealSelections,
            customAnswers:
              entry.customAnswers &&
              typeof entry.customAnswers === 'object' &&
              !Array.isArray(entry.customAnswers)
                ? (entry.customAnswers as Record<string, unknown>)
                : {},
            plusOneNames,
            createdAt: idx >= 0 ? draft.subEventRsvp[idx].createdAt : nowIso,
            updatedAt: nowIso,
          };
          if (idx >= 0) draft.subEventRsvp[idx] = rec;
          else draft.subEventRsvp.push(rec);

          draft.subEventMemberRsvp = draft.subEventMemberRsvp.filter(
            (mr) => mr.subEventRsvpId !== rsvpId,
          );
          const nextMemberRsvps: DemoSubEventMemberRsvpRecord[] = hasExplicitMembers
            ? rawMemberRsvps.map((mr) => {
              const memberId = mr.householdMemberId as string;
              const rawMStatus = String(mr.status ?? 'pending').toLowerCase();
              const mStatus: DemoRsvpStatus =
                rawMStatus === 'attending' || rawMStatus === 'declined'
                  ? rawMStatus
                  : 'pending';
              return {
                id: generateDemoId('mrsvp'),
                subEventRsvpId: rsvpId,
                householdMemberId: memberId,
                status: mStatus,
                mealOptionId:
                  mStatus === 'attending' &&
                    typeof mr.mealOptionId === 'string' &&
                    mr.mealOptionId.trim()
                    ? mr.mealOptionId.trim()
                    : null,
                dietaryNotes:
                  typeof mr.dietaryNotes === 'string' && mr.dietaryNotes.trim()
                    ? mr.dietaryNotes.trim()
                    : null,
                createdAt: nowIso,
                updatedAt: nowIso,
              };
            })
            : inviteMembers.map((member, mIdx) => {
              const mStatus: DemoRsvpStatus =
                status === 'declined'
                  ? 'declined'
                  : status === 'attending'
                    ? mIdx <= plusOneCount
                      ? 'attending'
                      : 'declined'
                    : 'pending';
              return {
                id: generateDemoId('mrsvp'),
                subEventRsvpId: rsvpId,
                householdMemberId: member.id,
                status: mStatus,
                mealOptionId:
                  mStatus === 'attending' && mealSelections[mIdx]
                    ? mealSelections[mIdx]
                    : null,
                dietaryNotes: member.dietaryNotes,
                createdAt: nowIso,
                updatedAt: nowIso,
              };
            });
          draft.subEventMemberRsvp.push(...nextMemberRsvps);
        }

        if (inv) {
          inv.used = true;
          if (typeof body.dietaryNotes === 'string') {
            inv.dietaryNotes = body.dietaryNotes;
          }
          inv.updatedAt = nowIso;
        }

        const memberById = new Map(inviteMembers.map((m) => [m.id, m]));
        return {
          invitationCode: inv
            ? { ...inv, members: inviteMembers }
            : {
              id: invitationCodeId,
              code: 'MOCKCODE',
              guestName: 'Mock Guest',
              plusOneAllocations: 1,
              dietaryNotes: '',
              used: true,
              partyTags: [],
              members: [],
            },
          subEvents: draft.subEvent,
          rsvps: draft.subEventRsvp
            .filter((r) => r.invitationCodeId === invitationCodeId)
            .map((r) => ({
              ...r,
              memberRsvps: draft.subEventMemberRsvp
                .filter((mr) => mr.subEventRsvpId === r.id)
                .map((mr) => ({
                  ...mr,
                  member: memberById.get(mr.householdMemberId) ?? undefined,
                })),
            })),
        };
      });

      return wrapMiddlewareJson(result);
    }
  }

  if (pathname === '/api/admin/invitation-codes/export' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const csv = buildInvitationCodesCsv(
      snapshot.invitationCode,
      snapshot.seatingTable,
    );
    return binaryResponse(csv, 'text/csv; charset=utf-8', {
      'Content-Disposition': 'attachment; filename="guest-invitations.csv"',
    });
  }

  // --- Sub-Event Access & RSVP Summary ---
  if (
    pathname === '/api/admin/sub-events/access' ||
    pathname === '/api/admin/sub-events/access/batch'
  ) {
    if (method === 'GET') {
      const snapshot = store.getSnapshot();
      const subEvents = snapshot.subEvent.map((ev) => ({
        ...ev,
        accesses: snapshot.subEventAccess.filter((a) => a.subEventId === ev.id),
      }));
      const invitationCodes = snapshot.invitationCode.map((inv) => {
        const subEventAccesses = snapshot.subEventAccess.filter(
          (a) => a.invitationCodeId === inv.id,
        );
        return {
          ...inv,
          allowedSubEventIds: subEventAccesses.map((a) => a.subEventId),
          subEventAccesses,
        };
      });
      return wrapMiddlewareJson({
        subEvents,
        invitationCodes,
        accesses: snapshot.subEventAccess,
      });
    }

    if (method === 'POST' || method === 'PUT') {
      const body = await readJsonBody(request);
      if (
        method === 'PUT' &&
        typeof body.invitationCodeId === 'string' &&
        Array.isArray(body.allowedSubEventIds)
      ) {
        const invId = body.invitationCodeId;
        const allowedIds = new Set(
          body.allowedSubEventIds.filter((id): id is string => typeof id === 'string'),
        );
        const count = store.mutate((draft) => {
          const nowIso = new Date().toISOString();
          draft.subEventAccess = draft.subEventAccess.filter(
            (a) => a.invitationCodeId !== invId,
          );
          for (const subEventId of allowedIds) {
            draft.subEventAccess.push({
              id: generateDemoId('acc'),
              subEventId,
              invitationCodeId: invId,
              createdAt: nowIso,
            });
          }
          return allowedIds.size;
        });
        return wrapMiddlewareJson({ success: true, count, updatedCount: count });
      }

      const subEventIds = Array.isArray(body.subEventIds)
        ? body.subEventIds.filter((id): id is string => typeof id === 'string' && Boolean(id))
        : typeof body.subEventId === 'string' && body.subEventId
          ? [body.subEventId]
          : [];
      const hasExplicitInvIds = Array.isArray(body.invitationCodeIds) || typeof body.invitationCodeId === 'string';
      const invIds = Array.isArray(body.invitationCodeIds)
        ? body.invitationCodeIds.filter(
          (id): id is string => typeof id === 'string',
        )
        : typeof body.invitationCodeId === 'string'
          ? [body.invitationCodeId]
          : [];
      const partyTags = Array.isArray(body.partyTags)
        ? body.partyTags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : [];
      const partyGroups = Array.isArray(body.partyGroups)
        ? body.partyGroups.filter((g): g is string => typeof g === 'string' && g.trim().length > 0)
        : [];
      const householdNames = Array.isArray(body.householdName)
        ? body.householdName.filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
        : typeof body.householdName === 'string' && body.householdName.trim()
          ? [body.householdName.trim()]
          : [];
      const search = typeof body.search === 'string' ? body.search.trim().toLowerCase() : '';
      const hasAnySelector =
        invIds.length > 0 ||
        partyTags.length > 0 ||
        partyGroups.length > 0 ||
        householdNames.length > 0 ||
        search.length > 0;

      const resolveTargetInvIds = (codes: ReturnType<typeof store.getSnapshot>['invitationCode']): string[] => {
        if (hasAnySelector) {
          const invIdSet = new Set(invIds);
          const tagSet = new Set(partyTags);
          const groupSet = new Set(partyGroups);
          const householdSet = new Set(householdNames);
          return Array.from(
            new Set(
              codes
                .filter((inv) => {
                  if (invIdSet.size > 0 && !invIdSet.has(inv.id)) return false;
                  if (
                    tagSet.size > 0 &&
                    (!Array.isArray(inv.partyTags) || !inv.partyTags.some((t) => tagSet.has(t)))
                  ) {
                    return false;
                  }
                  if (groupSet.size > 0 && (!inv.partyGroup || !groupSet.has(inv.partyGroup))) {
                    return false;
                  }
                  if (
                    householdSet.size > 0 &&
                    (!inv.householdName || !householdSet.has(inv.householdName))
                  ) {
                    return false;
                  }
                  if (search.length > 0) {
                    const nameMatch = inv.guestName?.toLowerCase().includes(search);
                    const codeMatch = inv.code?.toLowerCase().includes(search);
                    const householdMatch = inv.householdName?.toLowerCase().includes(search);
                    if (!nameMatch && !codeMatch && !householdMatch) return false;
                  }
                  return true;
                })
                .map((inv) => inv.id),
            ),
          );
        }
        if (hasExplicitInvIds) {
          return [];
        }
        return codes.map((inv) => inv.id);
      };

      const grant = body.grant !== false && body.action !== 'revoke';
      const action = typeof body.action === 'string' ? body.action : grant ? 'grant' : 'revoke';

      if (body.dryRun === true) {
        const snapshot = store.getSnapshot();
        const targetInvIds = resolveTargetInvIds(snapshot.invitationCode);
        if (targetInvIds.length === 0 || subEventIds.length === 0) {
          return wrapMiddlewareJson({
            success: true,
            dryRun: true,
            count: 0,
            updatedCount: 0,
            targetCodeCount: 0,
            submittedRsvpCount: 0,
            subEventIds,
            action,
          });
        }
        const targetIdSet = new Set(targetInvIds);
        const subEventIdSet = new Set(subEventIds);
        const privateSubEventIdSet = new Set(
          snapshot.subEvent.filter((se) => Boolean(se.isPrivate)).map((se) => se.id),
        );
        const submittedGuestIds = new Set<string>();
        for (const rsvp of snapshot.subEventRsvp) {
          const matchesEvent =
            action === 'set'
              ? privateSubEventIdSet.has(rsvp.subEventId) && !subEventIdSet.has(rsvp.subEventId)
              : subEventIdSet.has(rsvp.subEventId);
          if (
            targetIdSet.has(rsvp.invitationCodeId) &&
            matchesEvent &&
            (rsvp.status === 'attending' || rsvp.status === 'declined')
          ) {
            submittedGuestIds.add(rsvp.invitationCodeId);
          }
        }
        return wrapMiddlewareJson({
          success: true,
          dryRun: true,
          count: 0,
          updatedCount: 0,
          targetCodeCount: targetInvIds.length,
          submittedRsvpCount: submittedGuestIds.size,
          subEventIds,
          action,
        });
      }

      const count = store.mutate((draft) => {
        const nowIso = new Date().toISOString();
        const targetInvIds = resolveTargetInvIds(draft.invitationCode);
        let changed = 0;

        if (action === 'set') {
          const targetIdSet = new Set(targetInvIds);
          const subEventIdSet = new Set(subEventIds);
          draft.subEventAccess = draft.subEventAccess.filter(
            (a) => !(targetIdSet.has(a.invitationCodeId) && !subEventIdSet.has(a.subEventId)),
          );
          for (const subEventId of subEventIds) {
            for (const invId of targetInvIds) {
              const exists = draft.subEventAccess.some(
                (a) => a.subEventId === subEventId && a.invitationCodeId === invId,
              );
              if (!exists && subEventId) {
                draft.subEventAccess.push({
                  id: generateDemoId('acc'),
                  subEventId,
                  invitationCodeId: invId,
                  createdAt: nowIso,
                });
                changed += 1;
              }
            }
          }
          return changed;
        }

        for (const subEventId of subEventIds) {
          for (const invId of targetInvIds) {
            const idx = draft.subEventAccess.findIndex(
              (a) => a.subEventId === subEventId && a.invitationCodeId === invId,
            );
            if (grant && idx < 0 && subEventId) {
              draft.subEventAccess.push({
                id: generateDemoId('acc'),
                subEventId,
                invitationCodeId: invId,
                createdAt: nowIso,
              });
              changed += 1;
            } else if (!grant && idx >= 0) {
              draft.subEventAccess.splice(idx, 1);
              changed += 1;
            }
          }
        }
        return changed;
      });

      return wrapMiddlewareJson({ success: true, count, updatedCount: count });
    }

    if (method === 'DELETE') {
      const body = await readJsonBody(request);
      const subEventId =
        searchParams.get('subEventId') ||
        (typeof body.subEventId === 'string' ? body.subEventId : '');
      const invitationCodeId =
        searchParams.get('invitationCodeId') ||
        (typeof body.invitationCodeId === 'string' ? body.invitationCodeId : '');
      store.mutate((draft) => {
        draft.subEventAccess = draft.subEventAccess.filter(
          (a) =>
            !(
              a.subEventId === subEventId &&
              a.invitationCodeId === invitationCodeId
            ),
        );
      });
      return wrapMiddlewareJson({ success: true });
    }
  }

  if (pathname === '/api/admin/sub-events/rsvp-summary' && method === 'GET') {
    const snapshot = store.getSnapshot();
    const invitations = snapshot.invitationCode.filter(
      (inv) => !inv.isSample && !hasAddressCollectionTag(inv.partyTags),
    );
    const eligibleInviteIds = new Set(invitations.map((inv) => inv.id));
    let attendingHouseholds = 0;
    let declinedHouseholds = 0;
    let pendingHouseholds = 0;
    let attendingHeadcount = 0;
    let attendingPlusOnes = 0;
    let declinedHeadcount = 0;
    let pendingHeadcount = 0;

    const dietary = {
      totalWithRestrictions: 0,
      glutenFree: 0,
      vegetarian: 0,
      vegan: 0,
      dairyFree: 0,
      nutFree: 0,
      halal: 0,
      kosher: 0,
      other: 0,
      kids: 0,
    };

    for (const inv of invitations) {
      const invRsvps = snapshot.subEventRsvp.filter(
        (r) => r.invitationCodeId === inv.id,
      );
      const hasAttending = invRsvps.some((r) => r.status === 'attending');
      const allDeclined =
        invRsvps.length > 0 && invRsvps.every((r) => r.status === 'declined');
      const maxPlusOnes = invRsvps.reduce(
        (mx, r) => (r.status === 'attending' ? Math.max(mx, r.plusOneCount) : mx),
        0,
      );

      if (hasAttending) {
        attendingHouseholds += 1;
        attendingPlusOnes += maxPlusOnes;
        attendingHeadcount += 1 + maxPlusOnes;
      } else if (allDeclined) {
        declinedHouseholds += 1;
        declinedHeadcount += 1;
      } else {
        pendingHouseholds += 1;
        pendingHeadcount += 1 + (inv.plusOneAllocations || 0);
      }

      const invMembers = getOrderedDemoHouseholdMembers(snapshot, inv);
      const childCount = invMembers.filter((m) => m.role === 'CHILD').length;
      if (childCount > 0) {
        dietary.kids += childCount;
      }
      const notes = [
        inv.dietaryNotes,
        ...invMembers.map((m) => m.dietaryNotes),
        ...invRsvps.map((r) => r.dietaryNotes),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (notes.trim()) {
        dietary.totalWithRestrictions += 1;
        if (notes.includes('gluten')) dietary.glutenFree += 1;
        if (notes.includes('vegetarian')) dietary.vegetarian += 1;
        if (notes.includes('vegan')) dietary.vegan += 1;
        if (notes.includes('dairy')) dietary.dairyFree += 1;
        if (notes.includes('nut')) dietary.nutFree += 1;
      }
    }

    const subEventSummaries = snapshot.subEvent.map((ev) => {
      const rsvps = snapshot.subEventRsvp.filter(
        (r) => r.subEventId === ev.id && eligibleInviteIds.has(r.invitationCodeId),
      );
      const attending = rsvps.filter((r) => r.status === 'attending');
      const declined = rsvps.filter((r) => r.status === 'declined');
      const plusOnes = attending.reduce((s, r) => s + r.plusOneCount, 0);
      const invitedCount = ev.isPrivate
        ? snapshot.subEventAccess.filter(
          (a) => a.subEventId === ev.id && eligibleInviteIds.has(a.invitationCodeId),
        ).length
        : invitations.length;
      const pendingCount = Math.max(
        0,
        invitedCount - attending.length - declined.length,
      );
      const mealCounts = (ev.mealOptions ?? []).map((opt) => ({
        optionId: opt.id,
        label: opt.label,
        dietaryTags: opt.dietaryTags ?? [],
        count: attending.reduce(
          (sum, r) =>
            sum + (r.mealSelections ?? []).filter((selId) => selId === opt.id).length,
          0,
        ),
      }));
      return {
        id: ev.id,
        subEventId: ev.id,
        title: ev.title,
        isPrivate: ev.isPrivate,
        invitedCount,
        attendingHouseholds: attending.length,
        attendingCount: attending.length,
        attendingHeadcount: attending.length + plusOnes,
        attendingPlusOnes: plusOnes,
        declinedHouseholds: declined.length,
        declinedCount: declined.length,
        pendingHouseholds: Math.max(
          0,
          invitations.length - attending.length - declined.length,
        ),
        pendingCount,
        kidsCount: 0,
        mealCounts,
        dietaryCounts: {
          totalWithRestrictions: 0,
          glutenFree: 0,
          vegetarian: 0,
          vegan: 0,
          dairyFree: 0,
          nutFree: 0,
          halal: 0,
          kosher: 0,
          other: 0,
          kids: 0,
        },
        questionBreakdowns: [],
      };
    });

    return wrapMiddlewareJson({
      global: {
        totalInvitations: invitations.length,
        attendingHouseholds,
        declinedHouseholds,
        pendingHouseholds,
        attendingHeadcount,
        attendingPlusOnes,
        declinedHeadcount,
        pendingHeadcount,
        dietary,
        mealTotals: [],
        questionBreakdowns: [],
      },
      subEvents: subEventSummaries,
    });
  }

  return null;
}
