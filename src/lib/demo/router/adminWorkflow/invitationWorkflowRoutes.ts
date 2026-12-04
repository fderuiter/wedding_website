import type {
  HouseholdMemberDTO,
  HouseholdMemberRole,
  InvitationCodeDTO,
} from '@/features/registry';
import type {
  AccessMatrixGuestEventRsvp,
  RsvpDietaryBreakdown,
  RsvpSummaryResponse,
  SubEventRsvpSummaryItem,
} from '@/features/sub-events';
import { splitMemberFullName } from '@/utils/invitationValidation';
import {
  buildDemoHouseholdMembersForGuest,
  type DemoSubEventMemberRsvpRecord,
  type DemoSubEventRsvpRecord,
} from '../../demoSeed';
import {
  getActiveArchetypeDataset,
  mutateActiveDataset,
  recordDemoAuditVersion,
} from '../../demoStore';
import {
  type DemoRouteContext,
  binaryResponse,
  buildDemoCsv,
  buildPaginationHeaders,
  jsonResponse,
  nextDemoId,
  parseJsonBody,
  upsertInvitationsIntoStaticDemoStore,
} from '../http';
import { isDemoAddressCollectionOnly } from './shared';

function createEmptyDietary(): RsvpDietaryBreakdown {
  return {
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
}

export async function handleDemoInvitationWorkflowRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  const { url, path, method, init, rawInput } = ctx;

  // 6. Invitation Codes Workflows (Catalog, Validate, Import, Export, Merge, RSVPs)
  if (path === '/api/admin/invitation-codes/catalog' && method === 'GET') {
    const search = (url.searchParams.get('search') || url.searchParams.get('q') || '')
      .trim()
      .toLowerCase();
    const limitParam = Number(url.searchParams.get('limit') || '0');
    let guests = getActiveArchetypeDataset().guests;
    if (search) {
      guests = guests.filter(
        (g) =>
          g.guestName.toLowerCase().includes(search) ||
          (g.householdName || '').toLowerCase().includes(search) ||
          g.code.toLowerCase().includes(search) ||
          (g.email || '').toLowerCase().includes(search) ||
          (g.members ?? []).some(
            (m) =>
              m.fullName.toLowerCase().includes(search) ||
              (m.email || '').toLowerCase().includes(search) ||
              (m.phone || '').toLowerCase().includes(search),
          ),
      );
    }
    const effectiveLimit = limitParam > 0 ? limitParam : Math.max(50, guests.length);
    const items = limitParam > 0 ? guests.slice(0, limitParam) : guests;
    return jsonResponse(
      {
        success: true,
        data: {
          items,
          total: guests.length,
          page: 1,
          limit: effectiveLimit,
          totalPages: 1,
        },
      },
      200,
      buildPaginationHeaders(guests.length, 1, effectiveLimit),
    );
  }

  if (
    (path === '/api/admin/invitation-codes/validate' ||
      path === '/api/admin/invitation-codes/batch/validate') &&
    method === 'POST'
  ) {
    const body = await parseJsonBody(init, rawInput);
    const records = Array.isArray(body.records)
      ? body.records
      : Array.isArray(body.items)
        ? body.items
        : [];
    return jsonResponse({
      success: true,
      valid: true,
      validCount: records.length,
      invalidCount: 0,
      duplicateCount: 0,
      issues: [],
      data: {
        valid: true,
        validCount: records.length,
        invalidCount: 0,
        duplicateCount: 0,
        issues: [],
      },
    });
  }

  if (path === '/api/admin/invitation-codes/import' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const records = Array.isArray(body.records)
      ? (body.records as Array<Record<string, unknown>>)
      : Array.isArray(body.items)
        ? (body.items as Array<Record<string, unknown>>)
        : [];
    const nowIso = new Date().toISOString();
    const created: InvitationCodeDTO[] = records.map((rec, idx) => {
      const invId = `${nextDemoId('demo-imported')}-${idx}`;
      const rawMembers = Array.isArray(rec.members)
        ? (rec.members as Array<Record<string, unknown>>)
        : null;
      const explicitMembers: HouseholdMemberDTO[] | undefined =
        rawMembers && rawMembers.length > 0
          ? rawMembers.map((m, mIdx) => {
            const fullName = String(m.fullName || `Guest #${mIdx + 1}`).trim();
            const split = splitMemberFullName(fullName);
            const role: HouseholdMemberRole =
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
          : undefined;
      const base: InvitationCodeDTO = {
        id: invId,
        code: String(rec.code || `IMPORT${100 + idx}`).toUpperCase(),
        guestName: String(rec.guestName || `Imported Guest ${idx + 1}`),
        householdName: typeof rec.householdName === 'string' ? rec.householdName : '',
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
        ...(rec.extraFields && typeof rec.extraFields === 'object'
          ? { extraFields: rec.extraFields as Record<string, unknown> }
          : {}),
        used: false,
        isSample: false,
      };
      return {
        ...base,
        members: explicitMembers ?? buildDemoHouseholdMembersForGuest(base),
      };
    });
    if (created.length > 0) {
      mutateActiveDataset((current) => ({
        ...current,
        guests: [...current.guests, ...created],
      }));
      upsertInvitationsIntoStaticDemoStore(created);
    }
    return jsonResponse({
      success: true,
      count: created.length,
      imported: created.length,
      records: created,
      data: {
        importedCount: created.length,
        createdCount: created.length,
        updatedCount: 0,
        skippedCount: 0,
        items: created,
      },
    });
  }

  if (path === '/api/admin/invitation-codes/export' && method === 'GET') {
    const dataset = getActiveArchetypeDataset();
    const tableById = new Map(dataset.seatingTables.map((t) => [t.id, t.name]));
    const idsFilter = (url.searchParams.get('ids') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const search = (url.searchParams.get('search') || url.searchParams.get('q') || '')
      .trim()
      .toLowerCase();
    const statusFilter = (url.searchParams.get('status') || '').trim().toLowerCase();
    const partyGroupFilter = (url.searchParams.get('partyGroup') || '').trim().toLowerCase();
    const partyTagsFilter = (url.searchParams.get('partyTags') || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);

    let guests = dataset.guests;
    if (idsFilter.length > 0) {
      const idSet = new Set(idsFilter);
      guests = guests.filter((g) => idSet.has(g.id));
    }
    if (search) {
      guests = guests.filter(
        (g) =>
          g.guestName.toLowerCase().includes(search) ||
          (g.householdName || '').toLowerCase().includes(search) ||
          g.code.toLowerCase().includes(search),
      );
    }
    if (statusFilter === 'used' || statusFilter === 'redeemed') {
      guests = guests.filter(
        (g) => Boolean(g.used) || dataset.subEventRsvps.some((r) => r.invitationCodeId === g.id),
      );
    } else if (statusFilter === 'unused') {
      guests = guests.filter(
        (g) => !g.used && !dataset.subEventRsvps.some((r) => r.invitationCodeId === g.id),
      );
    }
    if (partyGroupFilter && partyGroupFilter !== 'all') {
      guests = guests.filter((g) => (g.partyGroup || '').toLowerCase() === partyGroupFilter);
    }
    if (partyTagsFilter.length > 0) {
      guests = guests.filter((g) =>
        (g.partyTags || []).some((t) => partyTagsFilter.includes(t.toLowerCase())),
      );
    }

    const csv = buildDemoCsv(
      [
        'Code',
        'Guest Name',
        'Email',
        'Household',
        'Party Group',
        'Party Tags',
        'Plus Ones',
        'Dietary Notes',
        'Table',
        'Seat',
        'Used',
        'Address Line 1',
        'City',
        'State',
        'Zip',
        'Country',
      ],
      guests.map((g) => {
        const guestRsvps = dataset.subEventRsvps.filter((r) => r.invitationCodeId === g.id);
        const extraRecord =
          g.extraFields && typeof g.extraFields === 'object' ? g.extraFields : null;
        const isDeclined =
          (guestRsvps.length > 0 && guestRsvps.every((r) => r.status === 'DECLINED')) ||
          (typeof extraRecord?.attendanceStatus === 'string' &&
            extraRecord.attendanceStatus.trim().toLowerCase() === 'declined');
        const confirmedPlusOnes =
          guestRsvps.length > 0
            ? guestRsvps.reduce(
              (max, r) => (r.status === 'ATTENDING' ? Math.max(max, r.plusOneCount ?? 0) : max),
              0,
            )
            : typeof extraRecord?.plusOneCount === 'number'
              ? extraRecord.plusOneCount
              : null;
        const rsvpDietary = Array.from(
          new Set(guestRsvps.map((r) => (r.dietaryNotes || '').trim()).filter(Boolean)),
        ).join('; ');
        const resolvedDietary = rsvpDietary || (g.dietaryNotes ?? '');
        const isUsed = Boolean(g.used) || guestRsvps.length > 0;

        return [
          g.code,
          g.guestName,
          g.email ?? '',
          g.householdName ?? '',
          g.partyGroup ?? '',
          (g.partyTags ?? []).join('; '),
          isDeclined ? 0 : (confirmedPlusOnes ?? g.plusOneAllocations ?? 0),
          resolvedDietary,
          g.tableId ? (tableById.get(g.tableId) ?? '') : '',
          g.seatNumber ?? '',
          isUsed ? 'Yes' : 'No',
          g.addressLine1 ?? '',
          g.city ?? '',
          g.state ?? '',
          g.zipCode ?? '',
          g.country ?? '',
        ];
      }),
    );
    return binaryResponse(
      csv,
      'text/csv; charset=utf-8',
      `invitation-codes-${new Date().toISOString().slice(0, 10)}.csv`,
    );
  }

  if (path === '/api/admin/invitation-codes/merge' && method === 'POST') {
    const body = await parseJsonBody(init, rawInput);
    const primaryId = typeof body.primaryId === 'string' ? body.primaryId.trim() : '';
    const secondaryIds = Array.isArray(body.secondaryIds)
      ? body.secondaryIds.filter((id): id is string => typeof id === 'string' && id !== primaryId)
      : [];

    if (!primaryId || secondaryIds.length === 0) {
      return jsonResponse(
        { success: false, error: 'Primary ID and at least one secondary ID are required.' },
        400,
      );
    }

    const secSet = new Set(secondaryIds);

    if (body.dryRun === true) {
      const snapshot = getActiveArchetypeDataset();
      const primary = snapshot.guests.find((g) => g.id === primaryId);
      if (!primary) {
        return jsonResponse({ success: false, error: 'Primary guest record not found.' }, 404);
      }
      const secondaries = snapshot.guests.filter((g) => secSet.has(g.id));
      const primaryMembers = buildDemoHouseholdMembersForGuest(primary);
      const resolvedTableId =
        body.targetTableId !== undefined
          ? (typeof body.targetTableId === 'string' ? body.targetTableId : null)
          : (primary.tableId ?? secondaries.find((s) => Boolean(s.tableId))?.tableId ?? null);
      const availableTables = (snapshot.seatingTables ?? []).map((t) => ({
        id: t.id,
        name: t.name,
        capacity: t.capacity,
      }));
      const resolvedTable = availableTables.find((t) => t.id === resolvedTableId) ?? null;

      const previewMembers = [
        ...primaryMembers.map((pm) => ({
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
          resolvedSeatNumber: primary.tableId === resolvedTableId ? (pm.seatNumber ?? null) : null,
          seatRemapped: false,
          crossTableCleared: Boolean(primary.tableId && primary.tableId !== resolvedTableId),
          rsvps: [],
        })),
        ...secondaries.flatMap((sec) =>
          buildDemoHouseholdMembersForGuest(sec).map((sm) => {
            const matchedPrimary = primaryMembers.find(
              (pm) => pm.fullName.trim().toLowerCase() === sm.fullName.trim().toLowerCase(),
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
              crossTableCleared: Boolean(sec.tableId && sec.tableId !== resolvedTableId),
              rsvps: [],
            };
          }),
        ),
      ];

      return jsonResponse({
        success: true,
        data: {
          success: true,
          dryRun: true,
          primaryId,
          secondaryIds,
          resolvedTableId,
          resolvedTableName: resolvedTable?.name ?? null,
          resolvedTableCapacity: resolvedTable?.capacity ?? null,
          availableTables,
          members: previewMembers,
          rsvpConflicts: [],
        },
      });
    }

    let mergedPrimary: InvitationCodeDTO | null = null;
    let mergedCount = 0;
    const transferredCounts = {
      contributors: 0,
      subEventAccesses: 0,
      subEventRsvps: 0,
      broadcastRecipients: 0,
      seatTransferred: false,
    };

    mutateActiveDataset((current) => {
      const primary = current.guests.find((g) => g.id === primaryId);
      if (!primary) return current;

      let nextPrimary: InvitationCodeDTO = { ...primary };
      const secondaries = current.guests.filter((g) => secSet.has(g.id));
      mergedCount = secondaries.length;

      const mergedMembers: HouseholdMemberDTO[] = [...buildDemoHouseholdMembersForGuest(primary)];
      const seenMemberKeys = new Set(
        mergedMembers.map((m) => `${m.fullName.toLowerCase()}::${(m.email || '').toLowerCase()}`),
      );

      for (const sec of secondaries) {
        if (!nextPrimary.email && sec.email) nextPrimary.email = sec.email;
        if (!nextPrimary.addressLine1 && sec.addressLine1) {
          nextPrimary.addressLine1 = sec.addressLine1;
          nextPrimary.addressLine2 = sec.addressLine2;
          nextPrimary.city = sec.city;
          nextPrimary.state = sec.state;
          nextPrimary.zipCode = sec.zipCode;
          nextPrimary.country = sec.country;
        }
        if (!nextPrimary.tableId && sec.tableId) {
          nextPrimary.tableId = sec.tableId;
          nextPrimary.seatNumber = sec.seatNumber;
          nextPrimary.plusOneSeatNumbers = sec.plusOneSeatNumbers ?? [];
          transferredCounts.seatTransferred = true;
        }
        for (const sm of buildDemoHouseholdMembersForGuest(sec)) {
          const key = `${sm.fullName.toLowerCase()}::${(sm.email || '').toLowerCase()}`;
          if (seenMemberKeys.has(key)) continue;
          seenMemberKeys.add(key);
          mergedMembers.push({
            ...sm,
            id: `${primaryId}-member-${mergedMembers.length + 1}`,
            invitationCodeId: primaryId,
            role: sm.role === 'PRIMARY' ? 'PARTNER' : sm.role,
            displayOrder: mergedMembers.length,
          });
        }
        nextPrimary = {
          ...nextPrimary,
          plusOneAllocations: Math.max(
            nextPrimary.plusOneAllocations ?? 0,
            sec.plusOneAllocations ?? 0,
            Math.max(0, mergedMembers.length - 1),
          ),
          partyTags: Array.from(
            new Set([...(nextPrimary.partyTags ?? []), ...(sec.partyTags ?? [])]),
          ),
          members: mergedMembers,
        };
      }
      mergedPrimary = nextPrimary;

      const nextRegistryItems = current.registryItems.map((item) => ({
        ...item,
        contributors: (item.contributors || []).map((c) => {
          if (c.invitationCodeId && secSet.has(c.invitationCodeId)) {
            transferredCounts.contributors += 1;
            return { ...c, invitationCodeId: primaryId };
          }
          return c;
        }),
      }));

      const nextOffline = current.offlineContributors.map((c) => {
        if (c.invitationCodeId && secSet.has(c.invitationCodeId)) {
          transferredCounts.contributors += 1;
          return { ...c, invitationCodeId: primaryId };
        }
        return c;
      });

      const primaryAccessEvents = new Set(
        current.subEventAccess
          .filter((a) => a.invitationCodeId === primaryId)
          .map((a) => a.subEventId),
      );
      const nextSubEventAccess = current.subEventAccess.flatMap((a) => {
        if (!secSet.has(a.invitationCodeId)) return [a];
        if (primaryAccessEvents.has(a.subEventId)) return [];
        primaryAccessEvents.add(a.subEventId);
        transferredCounts.subEventAccesses += 1;
        return [{ ...a, invitationCodeId: primaryId }];
      });

      const primaryRsvpEvents = new Set(
        current.subEventRsvps
          .filter((r) => r.invitationCodeId === primaryId)
          .map((r) => r.subEventId),
      );
      const nextSubEventRsvps = current.subEventRsvps.flatMap((r) => {
        if (!secSet.has(r.invitationCodeId)) return [r];
        if (primaryRsvpEvents.has(r.subEventId)) return [];
        primaryRsvpEvents.add(r.subEventId);
        transferredCounts.subEventRsvps += 1;
        return [
          {
            ...r,
            invitationCodeId: primaryId,
            guestCode: nextPrimary.code,
            guestName: nextPrimary.guestName,
          },
        ];
      });

      const nextBroadcasts = current.broadcastMessages.map((b) => ({
        ...b,
        recipients: b.recipients.map((rcpt) => {
          if (rcpt.invitationCodeId && secSet.has(rcpt.invitationCodeId)) {
            transferredCounts.broadcastRecipients += 1;
            return { ...rcpt, invitationCodeId: primaryId };
          }
          return rcpt;
        }),
      }));

      const nextGuests = current.guests
        .filter((g) => !secSet.has(g.id))
        .map((g) => (g.id === primaryId ? nextPrimary : g));

      return {
        ...current,
        guests: nextGuests,
        registryItems: nextRegistryItems,
        offlineContributors: nextOffline,
        subEventAccess: nextSubEventAccess,
        subEventRsvps: nextSubEventRsvps,
        broadcastMessages: nextBroadcasts,
      };
    });

    if (!mergedPrimary) {
      return jsonResponse({ success: false, error: 'Primary invitation code not found.' }, 404);
    }

    const finalPrimary: InvitationCodeDTO = mergedPrimary;
    recordDemoAuditVersion(
      'InvitationCode',
      finalPrimary.id,
      'MERGE',
      `Merged ${mergedCount} duplicate household record(s) into ${finalPrimary.guestName}`,
      finalPrimary as unknown as Record<string, unknown>,
    );

    const resultPayload = {
      success: true,
      record: finalPrimary,
      primary: finalPrimary,
      mergedCount,
      transferredCounts,
    };
    return jsonResponse({ ...resultPayload, data: resultPayload });
  }

  if (path === '/api/admin/invitation-codes/rsvps') {
    if (method === 'GET') {
      const dataset = getActiveArchetypeDataset();
      const invitationCodeId = (url.searchParams.get('invitationCodeId') || '').trim();
      const targetGuest = invitationCodeId
        ? dataset.guests.find((g) => g.id === invitationCodeId) ?? null
        : null;

      if (!invitationCodeId) {
        const allClientRsvps = dataset.subEventRsvps.map((r) => ({
          ...r,
          status: r.status.toLowerCase(),
        }));
        return jsonResponse({
          success: true,
          items: allClientRsvps,
          data: allClientRsvps,
        });
      }

      const targetMembers = targetGuest ? buildDemoHouseholdMembersForGuest(targetGuest) : [];
      const inviteDto = targetGuest
        ? {
          id: targetGuest.id,
          code: targetGuest.code,
          guestName: targetGuest.guestName,
          used: Boolean(targetGuest.used),
          plusOneAllocations: targetGuest.plusOneAllocations ?? 0,
          plusOneFirstName: targetGuest.plusOneFirstName ?? null,
          plusOneLastName: targetGuest.plusOneLastName ?? null,
          dietaryNotes: targetGuest.dietaryNotes ?? null,
          extraFields: targetGuest.extraFields ?? null,
          members: targetMembers,
        }
        : {
          id: invitationCodeId,
          code: 'DEMO',
          guestName: 'Invited Guest',
          used: false,
          plusOneAllocations: 0,
          plusOneFirstName: null,
          plusOneLastName: null,
          dietaryNotes: null,
          extraFields: null,
          members: [],
        };

      const accessSet = new Set(
        dataset.subEventAccess
          .filter((a) => a.invitationCodeId === invitationCodeId)
          .map((a) => a.subEventId),
      );
      const subEvents = dataset.subEvents.map((ev) => ({
        id: ev.id,
        title: ev.title,
        isPrivate: Boolean(ev.isPrivate),
        hasAccess: !ev.isPrivate || accessSet.has(ev.id),
        mealOptions: ev.mealOptions ?? [],
        customQuestions: ev.customQuestions ?? [],
      }));
      const rsvps = dataset.subEventRsvps
        .filter((r) => r.invitationCodeId === invitationCodeId)
        .map((r) => ({
          id: r.id,
          subEventId: r.subEventId,
          status: r.status.toLowerCase() as 'attending' | 'declined' | 'pending',
          plusOneCount: r.plusOneCount,
          plusOneNames: r.plusOneNames,
          mealSelections: r.mealSelections,
          dietaryNotes: r.dietaryNotes || null,
          customAnswers: r.customAnswers,
          memberRsvps: (r.memberRsvps ?? []).map((mr) => ({
            id: mr.id,
            subEventRsvpId: mr.subEventRsvpId ?? r.id,
            householdMemberId: mr.householdMemberId,
            status: mr.status,
            mealOptionId: mr.mealOptionId ?? null,
            dietaryNotes: mr.dietaryNotes ?? null,
          })),
        }));

      const detail = { invitationCode: inviteDto, subEvents, rsvps };
      return jsonResponse({ success: true, ...detail, data: detail });
    }

    if (method === 'PUT' || method === 'POST') {
      const body = await parseJsonBody(init, rawInput);
      const nowIso = new Date().toISOString();

      if (Array.isArray(body.invitationCodeIds)) {
        const ids = body.invitationCodeIds.filter((id): id is string => typeof id === 'string');
        const idSet = new Set(ids);
        const rawStatus = String(body.status ?? 'attending').toLowerCase();
        const targetEventIds = Array.isArray(body.subEventIds)
          ? body.subEventIds.map(String)
          : getActiveArchetypeDataset().subEvents.map((e) => e.id);

        mutateActiveDataset((current) => {
          let nextRsvps = [...current.subEventRsvps];
          if (rawStatus === 'clear') {
            nextRsvps = nextRsvps.filter(
              (r) => !(idSet.has(r.invitationCodeId) && targetEventIds.includes(r.subEventId)),
            );
          } else {
            const storedStatus: DemoSubEventRsvpRecord['status'] =
              rawStatus === 'declined'
                ? 'DECLINED'
                : rawStatus === 'pending'
                  ? 'PENDING'
                  : 'ATTENDING';
            for (const invId of ids) {
              const guest = current.guests.find((g) => g.id === invId);
              if (!guest) continue;
              for (const evId of targetEventIds) {
                const idx = nextRsvps.findIndex(
                  (r) => r.invitationCodeId === invId && r.subEventId === evId,
                );
                const rec: DemoSubEventRsvpRecord = {
                  id: idx >= 0 ? nextRsvps[idx].id : nextDemoId('demo-rsvp'),
                  subEventId: evId,
                  invitationCodeId: invId,
                  guestCode: guest.code,
                  guestName: guest.guestName,
                  status: storedStatus,
                  plusOneCount: idx >= 0 ? nextRsvps[idx].plusOneCount : 0,
                  plusOneNames: idx >= 0 ? nextRsvps[idx].plusOneNames : [],
                  mealSelection: idx >= 0 ? nextRsvps[idx].mealSelection : null,
                  mealSelections: idx >= 0 ? nextRsvps[idx].mealSelections : [],
                  dietaryNotes: idx >= 0 ? nextRsvps[idx].dietaryNotes : '',
                  customAnswers: idx >= 0 ? nextRsvps[idx].customAnswers : {},
                  respondedAt: idx >= 0 ? nextRsvps[idx].respondedAt : nowIso,
                  updatedAt: nowIso,
                };
                if (idx >= 0) nextRsvps[idx] = rec;
                else nextRsvps.push(rec);
              }
            }
          }
          return {
            ...current,
            subEventRsvps: nextRsvps,
            guests: current.guests.map((g) =>
              idSet.has(g.id)
                ? { ...g, used: rawStatus !== 'pending' && rawStatus !== 'clear' }
                : g,
            ),
          };
        });
        return jsonResponse({
          success: true,
          updatedCount: ids.length,
          data: { updatedCount: ids.length },
        });
      }

      const invitationCodeId = String(body.invitationCodeId ?? '').trim();
      if (!invitationCodeId) {
        return jsonResponse({ success: false, error: 'invitationCodeId is required.' }, 400);
      }

      mutateActiveDataset((current) => {
        const guest = current.guests.find((g) => g.id === invitationCodeId);
        if (!guest) return current;
        let nextRsvps = [...current.subEventRsvps];
        if (body.clearAll === true) {
          nextRsvps = nextRsvps.filter((r) => r.invitationCodeId !== invitationCodeId);
        } else if (Array.isArray(body.rsvps)) {
          for (const entry of body.rsvps as Array<Record<string, unknown>>) {
            const evId = String(entry.subEventId ?? '').trim();
            if (!evId) continue;
            const st = String(entry.status ?? 'attending').toLowerCase();
            if (st === 'clear') {
              nextRsvps = nextRsvps.filter(
                (r) => !(r.invitationCodeId === invitationCodeId && r.subEventId === evId),
              );
              continue;
            }
            const idx = nextRsvps.findIndex(
              (r) => r.invitationCodeId === invitationCodeId && r.subEventId === evId,
            );
            const rsvpId = idx >= 0 ? nextRsvps[idx].id : nextDemoId('demo-rsvp');
            const guestMembers = buildDemoHouseholdMembersForGuest(guest);
            const memberById = new Map(guestMembers.map((m) => [m.id, m]));
            let storedStatus: DemoSubEventRsvpRecord['status'] =
              st === 'declined' ? 'DECLINED' : st === 'pending' ? 'PENDING' : 'ATTENDING';
            let plusOneCount = Math.max(0, Number(entry.plusOneCount ?? 0) || 0);
            let meals = Array.isArray(entry.mealSelections)
              ? entry.mealSelections.map(String)
              : [];
            let plusOneNames = Array.isArray(entry.plusOneNames)
              ? entry.plusOneNames.map(String)
              : [];
            let memberRsvps: DemoSubEventMemberRsvpRecord[] | undefined;

            if (Array.isArray(entry.memberRsvps) && entry.memberRsvps.length > 0) {
              memberRsvps = (entry.memberRsvps as Array<Record<string, unknown>>)
                .filter((mr) => typeof mr.householdMemberId === 'string')
                .map((mr, mIdx) => {
                  const rawMst = String(mr.status ?? 'pending').toLowerCase();
                  const mst: 'attending' | 'declined' | 'pending' =
                    rawMst === 'attending'
                      ? 'attending'
                      : rawMst === 'declined'
                        ? 'declined'
                        : 'pending';
                  return {
                    id: `${rsvpId}-mr-${mIdx + 1}`,
                    subEventRsvpId: rsvpId,
                    householdMemberId: String(mr.householdMemberId),
                    status: mst,
                    mealOptionId:
                      mst === 'attending' && typeof mr.mealOptionId === 'string' && mr.mealOptionId
                        ? mr.mealOptionId
                        : null,
                    dietaryNotes:
                      mst !== 'declined' && typeof mr.dietaryNotes === 'string'
                        ? mr.dietaryNotes
                        : null,
                  };
                });
              const attendingMr = memberRsvps.filter((mr) => mr.status === 'attending');
              const anyPending = memberRsvps.some((mr) => mr.status === 'pending');
              storedStatus =
                attendingMr.length > 0
                  ? 'ATTENDING'
                  : anyPending
                    ? 'PENDING'
                    : 'DECLINED';
              plusOneCount =
                storedStatus === 'ATTENDING' ? Math.max(0, attendingMr.length - 1) : 0;
              meals = attendingMr
                .map((mr) => mr.mealOptionId)
                .filter((id): id is string => Boolean(id));
              plusOneNames = attendingMr
                .map((mr) => memberById.get(mr.householdMemberId))
                .filter((m): m is HouseholdMemberDTO => Boolean(m && m.role !== 'PRIMARY'))
                .map((m) => m.fullName);
            }

            const rec: DemoSubEventRsvpRecord = {
              id: rsvpId,
              subEventId: evId,
              invitationCodeId,
              guestCode: guest.code,
              guestName: guest.guestName,
              status: storedStatus,
              plusOneCount,
              plusOneNames,
              mealSelection: meals[0] ?? null,
              mealSelections: meals,
              dietaryNotes: typeof entry.dietaryNotes === 'string' ? entry.dietaryNotes : '',
              customAnswers:
                entry.customAnswers && typeof entry.customAnswers === 'object'
                  ? (entry.customAnswers as Record<string, string>)
                  : {},
              ...(memberRsvps ? { memberRsvps } : {}),
              respondedAt: idx >= 0 ? nextRsvps[idx].respondedAt : nowIso,
              updatedAt: nowIso,
            };
            if (idx >= 0) nextRsvps[idx] = rec;
            else nextRsvps.push(rec);
          }
        }
        return {
          ...current,
          subEventRsvps: nextRsvps,
          guests: current.guests.map((g) =>
            g.id === invitationCodeId ? { ...g, used: !body.clearAll } : g,
          ),
        };
      });

      return jsonResponse({ success: true, data: { invitationCodeId } });
    }
  }

  // 7. Sub-Events Access Matrix & RSVP Summary
  if (path === '/api/admin/sub-events/rsvp-summary' && method === 'GET') {
    const dataset = getActiveArchetypeDataset();
    const invitations = dataset.guests.filter(
      (inv) => !inv.isSample && !isDemoAddressCollectionOnly(inv.partyTags),
    );
    const activePool = invitations.length > 0
      ? invitations
      : dataset.guests.filter((inv) => !isDemoAddressCollectionOnly(inv.partyTags));
    const eligibleIds = new Set(activePool.map((g) => g.id));

    let attendingHouseholds = 0;
    let declinedHouseholds = 0;
    let pendingHouseholds = 0;
    let attendingHeadcount = 0;
    let attendingPlusOnes = 0;
    let declinedHeadcount = 0;
    let pendingHeadcount = 0;
    const globalDietary = createEmptyDietary();

    for (const inv of activePool) {
      const invRsvps = dataset.subEventRsvps.filter((r) => r.invitationCodeId === inv.id);
      const hasAttending = invRsvps.some((r) => r.status === 'ATTENDING');
      const allDeclined =
        invRsvps.length > 0 && invRsvps.every((r) => r.status === 'DECLINED');
      const maxPlusOnes = invRsvps.reduce(
        (mx, r) => (r.status === 'ATTENDING' ? Math.max(mx, r.plusOneCount) : mx),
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

      const notes = [inv.dietaryNotes, ...invRsvps.map((r) => r.dietaryNotes)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (notes.trim()) {
        globalDietary.totalWithRestrictions += 1;
        if (notes.includes('gluten')) globalDietary.glutenFree += 1;
        if (notes.includes('vegetarian')) globalDietary.vegetarian += 1;
        if (notes.includes('vegan')) globalDietary.vegan += 1;
        if (notes.includes('dairy')) globalDietary.dairyFree += 1;
        if (notes.includes('nut') || notes.includes('allergy')) globalDietary.nutFree += 1;
      }
    }

    const subEventItems: SubEventRsvpSummaryItem[] = dataset.subEvents.map((ev) => {
      const invitedCount = ev.isPrivate
        ? dataset.subEventAccess.filter(
          (a) => a.subEventId === ev.id && eligibleIds.has(a.invitationCodeId),
        ).length
        : activePool.length;
      const rsvps = dataset.subEventRsvps.filter(
        (r) => r.subEventId === ev.id && eligibleIds.has(r.invitationCodeId),
      );
      const attending = rsvps.filter((r) => r.status === 'ATTENDING');
      const declined = rsvps.filter((r) => r.status === 'DECLINED');
      const plusOnes = attending.reduce((sum, r) => sum + r.plusOneCount, 0);
      const mealOptions = ev.mealOptions ?? [];
      const mealCounts = mealOptions.map((opt) => ({
        optionId: opt.id,
        label: opt.label,
        dietaryTags: opt.dietaryTags ?? [],
        count: attending.reduce(
          (sum, r) => sum + r.mealSelections.filter((m) => m === opt.id).length,
          0,
        ),
      }));

      return {
        subEventId: ev.id,
        title: ev.title,
        isPrivate: Boolean(ev.isPrivate),
        invitedCount,
        attendingCount: attending.length,
        attendingPlusOnes: plusOnes,
        attendingHeadcount: attending.length + plusOnes,
        declinedCount: declined.length,
        pendingCount: Math.max(0, invitedCount - attending.length - declined.length),
        kidsCount: 0,
        mealCounts,
        dietaryCounts: createEmptyDietary(),
        questionBreakdowns: [],
      };
    });

    const summary: RsvpSummaryResponse = {
      global: {
        totalInvitations: activePool.length,
        attendingHouseholds,
        declinedHouseholds,
        pendingHouseholds,
        attendingHeadcount,
        attendingPlusOnes,
        declinedHeadcount,
        pendingHeadcount,
        dietary: globalDietary,
        mealTotals: subEventItems.flatMap((item) =>
          item.mealCounts.map((mc) => ({
            ...mc,
            subEventId: item.subEventId,
            subEventTitle: item.title,
          })),
        ),
        questionBreakdowns: [],
      },
      subEvents: subEventItems,
    };

    return jsonResponse({ success: true, data: summary });
  }

  if (
    path === '/api/admin/sub-events/access' ||
    path === '/api/admin/sub-events/access/batch'
  ) {
    if (method === 'GET') {
      const dataset = getActiveArchetypeDataset();
      const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
      const limit = Math.max(1, parseInt(url.searchParams.get('limit') || '25', 10) || 25);
      const search = (url.searchParams.get('search') || '').trim().toLowerCase();
      const partyTag = (url.searchParams.get('partyTag') || '').trim().toLowerCase();
      const partyGroup = (url.searchParams.get('partyGroup') || '').trim().toLowerCase();
      const householdName = (url.searchParams.get('householdName') || '').trim().toLowerCase();

      const nonAddressGuests = dataset.guests.filter(
        (g) => !isDemoAddressCollectionOnly(g.partyTags),
      );
      const filterOptions = {
        partyTags: Array.from(
          new Set(nonAddressGuests.flatMap((g) => g.partyTags || []).filter(Boolean)),
        ),
        partyGroups: Array.from(
          new Set(nonAddressGuests.map((g) => g.partyGroup || '').filter(Boolean)),
        ),
        householdNames: Array.from(
          new Set(nonAddressGuests.map((g) => g.householdName || '').filter(Boolean)),
        ),
      };

      const filteredGuests = nonAddressGuests.filter((g) => {
        if (
          search &&
          !g.guestName.toLowerCase().includes(search) &&
          !g.code.toLowerCase().includes(search) &&
          !(g.householdName || '').toLowerCase().includes(search)
        ) {
          return false;
        }
        if (
          partyTag &&
          !(g.partyTags || []).some((t) => t.toLowerCase() === partyTag)
        ) {
          return false;
        }
        if (partyGroup && (g.partyGroup || '').toLowerCase() !== partyGroup) {
          return false;
        }
        if (householdName && (g.householdName || '').toLowerCase() !== householdName) {
          return false;
        }
        return true;
      });

      const total = filteredGuests.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const pagedGuests = filteredGuests.slice((page - 1) * limit, page * limit);

      const invitationCodes = pagedGuests.map((g) => {
        const allowedSubEventIds = dataset.subEvents
          .filter(
            (ev) =>
              !ev.isPrivate ||
              dataset.subEventAccess.some(
                (a) => a.subEventId === ev.id && a.invitationCodeId === g.id,
              ),
          )
          .map((ev) => ev.id);

        const eventRsvps: Record<string, AccessMatrixGuestEventRsvp> = {};
        for (const ev of dataset.subEvents) {
          const rsvp = dataset.subEventRsvps.find(
            (r) => r.subEventId === ev.id && r.invitationCodeId === g.id,
          );
          if (!rsvp) continue;
          const mealMap = new Map((ev.mealOptions ?? []).map((m) => [m.id, m]));
          eventRsvps[ev.id] = {
            status: rsvp.status.toLowerCase() as 'attending' | 'declined' | 'pending',
            plusOneCount: rsvp.plusOneCount,
            plusOneNames: rsvp.plusOneNames,
            dietaryNotes: rsvp.dietaryNotes || null,
            meals: rsvp.mealSelections.map((optId, idx) => {
              const meal = mealMap.get(optId);
              return {
                attendee: idx === 0 ? g.guestName : rsvp.plusOneNames[idx - 1] || `Guest +${idx}`,
                optionId: optId,
                label: meal?.label || optId,
                dietaryTags: meal?.dietaryTags ?? [],
              };
            }),
            answers: Object.entries(rsvp.customAnswers || {}).map(([qId, ans]) => {
              const q = (ev.customQuestions ?? []).find((cq) => cq.id === qId);
              return {
                questionId: qId,
                prompt: q?.prompt || qId,
                answer: ans,
              };
            }),
          };
        }

        return {
          id: g.id,
          code: g.code,
          guestName: g.guestName,
          householdName: g.householdName ?? null,
          partyGroup: g.partyGroup ?? null,
          partyTags: g.partyTags ?? [],
          allowedSubEventIds,
          eventRsvps,
        };
      });

      return jsonResponse({
        success: true,
        data: {
          subEvents: dataset.subEvents,
          invitationCodes,
          pagination: {
            total,
            page,
            limit,
            totalPages,
          },
          filterOptions,
        },
      });
    }

    if (method === 'PUT' && path === '/api/admin/sub-events/access') {
      const body = await parseJsonBody(init, rawInput);
      const invitationCodeId = String(body.invitationCodeId ?? '').trim();
      const allowedSubEventIds = Array.isArray(body.allowedSubEventIds)
        ? body.allowedSubEventIds.map(String)
        : null;

      if (!invitationCodeId) {
        return jsonResponse({ success: false, error: 'invitationCodeId is required.' }, 400);
      }

      const nowIso = new Date().toISOString();
      mutateActiveDataset((current) => {
        if (allowedSubEventIds) {
          const allowedSet = new Set(allowedSubEventIds);
          const privateEventIds = new Set(
            current.subEvents.filter((e) => e.isPrivate).map((e) => e.id),
          );
          const filteredExisting = current.subEventAccess.filter(
            (a) => a.invitationCodeId !== invitationCodeId,
          );
          const additions = Array.from(allowedSet)
            .filter((evId) => privateEventIds.has(evId))
            .map((evId) => ({
              id: nextDemoId('demo-access'),
              subEventId: evId,
              invitationCodeId,
              createdAt: nowIso,
            }));
          return {
            ...current,
            subEventAccess: [...filteredExisting, ...additions],
          };
        }
        return current;
      });

      return jsonResponse({
        success: true,
        data: { invitationCodeId, allowedSubEventIds: allowedSubEventIds ?? [] },
      });
    }

    if (method === 'POST' || method === 'PUT') {
      const body = await parseJsonBody(init, rawInput);
      const subEventIds = Array.isArray(body.subEventIds)
        ? body.subEventIds.map(String)
        : typeof body.subEventId === 'string' && body.subEventId
          ? [body.subEventId]
          : [];
      const action = body.action === 'revoke' || body.grant === false ? 'revoke' : 'grant';
      const explicitGuestIds = Array.isArray(body.invitationCodeIds)
        ? new Set(body.invitationCodeIds.map(String))
        : typeof body.invitationCodeId === 'string'
          ? new Set([body.invitationCodeId])
          : null;

      let updatedCount = 0;
      const nowIso = new Date().toISOString();

      mutateActiveDataset((current) => {
        const targetGuests = current.guests.filter((g) => {
          if (isDemoAddressCollectionOnly(g.partyTags)) return false;
          if (explicitGuestIds && !explicitGuestIds.has(g.id)) return false;
          return true;
        });

        let nextAccess = [...current.subEventAccess];
        for (const guest of targetGuests) {
          for (const evId of subEventIds) {
            const existingIdx = nextAccess.findIndex(
              (a) => a.subEventId === evId && a.invitationCodeId === guest.id,
            );
            if (action === 'grant' && existingIdx === -1) {
              nextAccess.push({
                id: nextDemoId('demo-access'),
                subEventId: evId,
                invitationCodeId: guest.id,
                createdAt: nowIso,
              });
              updatedCount += 1;
            } else if (action === 'revoke' && existingIdx !== -1) {
              nextAccess = nextAccess.filter((_, idx) => idx !== existingIdx);
              updatedCount += 1;
            }
          }
        }
        return {
          ...current,
          subEventAccess: nextAccess,
        };
      });

      return jsonResponse({
        success: true,
        count: updatedCount,
        updatedCount,
        data: { count: updatedCount, updatedCount },
      });
    }

    if (method === 'DELETE') {
      const body = await parseJsonBody(init, rawInput);
      const subEventId = url.searchParams.get('subEventId') || String(body.subEventId ?? '');
      const invitationCodeId =
        url.searchParams.get('invitationCodeId') || String(body.invitationCodeId ?? '');
      mutateActiveDataset((current) => ({
        ...current,
        subEventAccess: current.subEventAccess.filter(
          (a) => !(a.subEventId === subEventId && a.invitationCodeId === invitationCodeId),
        ),
      }));
      return jsonResponse({ success: true });
    }
  }

  return null;
}
