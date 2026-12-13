import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { prisma } from '@/lib/prisma';
import { escapeCsvCell } from '@/utils/csv';
import { resolveRequestOrigin } from '@/utils/hostValidation';
import {
  matchDietaryCategory,
  getAttendanceStatus,
  formatAttendanceLabel,
  formatGuestPlusOneNames,
  formatGuestMealSelections,
  formatGuestCustomAnswers,
  isAddressComplete,
} from '@/features/registry';

const EXPORT_BATCH_SIZE = 500;

const INVITATION_CODE_EXPORT_SELECT = {
  id: true,
  code: true,
  guestName: true,
  email: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  state: true,
  zipCode: true,
  country: true,
  dietaryNotes: true,
  plusOneAllocations: true,
  plusOneFirstName: true,
  plusOneLastName: true,
  householdName: true,
  partyGroup: true,
  partyTags: true,
  extraFields: true,
  used: true,
} as const;

type InvitationCodeExportRow = Prisma.InvitationCodeGetPayload<{
  select: typeof INVITATION_CODE_EXPORT_SELECT;
}>;

function parseExtraFieldsRecord(extraFields: unknown): Record<string, unknown> | null {
  if (!extraFields) return null;

  let parsed: unknown = extraFields;
  if (typeof extraFields === 'string') {
    try {
      parsed = JSON.parse(extraFields);
    } catch {
      return null;
    }
  }

  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }

  return null;
}

function extractPhoneNumber(extraFields: unknown): string {
  const record = parseExtraFieldsRecord(extraFields);
  if (!record) return '';

  const candidate = [
    record.phone,
    record.mobile,
    record.phoneNumber,
    record['Phone Number'],
  ].find(
    (val) => (typeof val === 'string' && val.trim().length > 0) || typeof val === 'number'
  );
  if (typeof candidate === 'string') {
    return candidate.trim().replace(/^'(?=[+\d(])/, '').trim();
  }
  if (typeof candidate === 'number') return String(candidate);

  return '';
}

function resolveExportPlusOneCount(item: {
  used?: boolean | null;
  plusOneAllocations?: number | null;
  extraFields?: unknown;
}): number {
  const attendanceStatus = getAttendanceStatus(item as any);
  if (attendanceStatus === 'declined') {
    return 0;
  }

  const record = parseExtraFieldsRecord(item.extraFields);
  const hasResponded = Boolean(item.used) || attendanceStatus === 'attending';

  if (record && record.plusOneCount !== undefined && record.plusOneCount !== null) {
    const numericCount =
      typeof record.plusOneCount === 'number'
        ? record.plusOneCount
        : typeof record.plusOneCount === 'string' && record.plusOneCount.trim() !== ''
          ? Number(record.plusOneCount)
          : Number.NaN;
    if (Number.isFinite(numericCount)) {
      return Math.max(0, Math.trunc(numericCount));
    }
  }

  if (hasResponded && record && Array.isArray(record.plusOneNames)) {
    return record.plusOneNames.filter((n) => typeof n === 'string' && n.trim().length > 0).length;
  }

  return item.plusOneAllocations ?? 0;
}

const HEADERS = [
  'Guest Name',
  'Invitation Code',
  'RSVP Link',
  'Email',
  'Phone Number',
  'Plus-One Name',
  'Household Name',
  'Party Group',
  'Party Tags',
  'Address Line 1',
  'Address Line 2',
  'City',
  'State',
  'ZIP Code',
  'Country',
  'Dietary Notes',
  'Plus Ones',
  'Status',
  'Attendance',
  'Meal Selections',
  'Custom Answers',
];

function serializeExportRow(item: InvitationCodeExportRow, baseUrl: string): string {
  const plusOneName = formatGuestPlusOneNames(item);
  const rsvpLink = item.code ? `${baseUrl}/guest?code=${encodeURIComponent(item.code)}` : '';
  const phoneNumber = extractPhoneNumber(item.extraFields);

  return (
    [
      escapeCsvCell(item.guestName || ''),
      escapeCsvCell(item.code || ''),
      escapeCsvCell(rsvpLink),
      escapeCsvCell(item.email || ''),
      escapeCsvCell(phoneNumber),
      escapeCsvCell(plusOneName),
      escapeCsvCell(item.householdName || ''),
      escapeCsvCell(item.partyGroup || ''),
      escapeCsvCell(Array.isArray(item.partyTags) ? item.partyTags.join(', ') : ''),
      escapeCsvCell(item.addressLine1 || ''),
      escapeCsvCell(item.addressLine2 || ''),
      escapeCsvCell(item.city || ''),
      escapeCsvCell(item.state || ''),
      escapeCsvCell(item.zipCode || ''),
      escapeCsvCell(item.country || ''),
      escapeCsvCell(item.dietaryNotes || ''),
      escapeCsvCell(resolveExportPlusOneCount(item)),
      escapeCsvCell(item.used ? 'Redeemed' : 'Unused'),
      escapeCsvCell(formatAttendanceLabel(item as any)),
      escapeCsvCell(formatGuestMealSelections(item)),
      escapeCsvCell(formatGuestCustomAnswers(item)),
    ].join(',') + '\n'
  );
}

export const GET = withApiMiddleware(async (request: NextRequest) => {
  const url = new URL(request.url);
  const searchParams = url.searchParams;

  const searchQuery = (searchParams.get('search') || searchParams.get('searchQuery') || searchParams.get('q') || '').trim();
  const statusFilter = (searchParams.get('status') || 'all').trim().toLowerCase();
  const householdFilter = (searchParams.get('household') || searchParams.get('householdName') || 'all').trim();
  const partyGroupFilter = (searchParams.get('partyGroup') || 'all').trim();
  const partyTagsParam = (searchParams.get('partyTags') || searchParams.get('tags') || searchParams.get('tag') || '').trim();
  const dietaryFilter = (searchParams.get('dietary') || 'all').trim().toLowerCase();
  const attendanceFilter = (searchParams.get('attendance') || 'all').trim().toLowerCase();
  const addressFilter = (searchParams.get('address') || 'all').trim().toLowerCase();
  const idsParam = (searchParams.get('ids') || '').trim();

  const where: Prisma.InvitationCodeWhereInput = {};

  // Filter by IDs if specified
  if (idsParam) {
    const idList = idsParam.split(',').map((id) => id.trim()).filter(Boolean);
    if (idList.length > 0) {
      where.id = { in: idList };
    }
  }

  // Filter by status (redeemed vs unused)
  if (statusFilter === 'redeemed') {
    where.used = true;
  } else if (statusFilter === 'unused') {
    where.used = false;
  }

  // Filter by household
  if (householdFilter && householdFilter !== 'all') {
    where.householdName = { contains: householdFilter, mode: 'insensitive' };
  }

  // Filter by party group
  if (partyGroupFilter && partyGroupFilter !== 'all') {
    where.partyGroup = { equals: partyGroupFilter, mode: 'insensitive' };
  }

  // Filter by party tags
  if (partyTagsParam && partyTagsParam !== 'all') {
    const tagList = partyTagsParam.split(',').map((t) => t.trim()).filter(Boolean);
    if (tagList.length > 0) {
      where.partyTags = { hasSome: tagList };
    }
  }

  // Filter by search query
  if (searchQuery) {
    where.OR = [
      { guestName: { contains: searchQuery, mode: 'insensitive' } },
      { code: { contains: searchQuery, mode: 'insensitive' } },
      { email: { contains: searchQuery, mode: 'insensitive' } },
      { householdName: { contains: searchQuery, mode: 'insensitive' } },
      { partyGroup: { contains: searchQuery, mode: 'insensitive' } },
      { plusOneFirstName: { contains: searchQuery, mode: 'insensitive' } },
      { plusOneLastName: { contains: searchQuery, mode: 'insensitive' } },
      { partyTags: { has: searchQuery } },
    ];
  }

  // Pre-filter non-null, non-empty required address columns in SQL when address=complete
  // (whitespace-only values are still caught by isAddressComplete below)
  if (addressFilter === 'complete') {
    const existingAnd = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : [];
    where.AND = [
      ...existingAnd,
      { addressLine1: { not: null } },
      { addressLine1: { not: '' } },
      { city: { not: null } },
      { city: { not: '' } },
      { state: { not: null } },
      { state: { not: '' } },
      { zipCode: { not: null } },
      { zipCode: { not: '' } },
    ];
  }

  // Determine validated base URL for complete RSVP links
  const baseUrl = resolveRequestOrigin(request);
  const todayStr = new Date().toISOString().split('T')[0];

  const encoder = new TextEncoder();
  let headerSent = false;
  let cursor: string | undefined = undefined;
  let done = false;
  let cancelled = false;

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (cancelled || done) {
        return;
      }

      try {
        if (!headerSent) {
          headerSent = true;
          const headerRow = HEADERS.map(escapeCsvCell).join(',') + '\n';
          controller.enqueue(encoder.encode(headerRow));
          return;
        }

        while (!cancelled) {
          const batch = await prisma.invitationCode.findMany({
            where,
            select: INVITATION_CODE_EXPORT_SELECT,
            take: EXPORT_BATCH_SIZE,
            orderBy: [{ guestName: 'asc' }, { id: 'asc' }],
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          });

          if (cancelled) {
            return;
          }

          if (!batch || batch.length === 0) {
            done = true;
            controller.close();
            return;
          }

          // Advance cursor from the last raw database row BEFORE applying secondary filters
          const lastId = batch[batch.length - 1]?.id;
          const hasMore =
            batch.length >= EXPORT_BATCH_SIZE &&
            typeof lastId === 'string' &&
            Boolean(lastId) &&
            lastId !== cursor;

          if (hasMore) {
            cursor = lastId;
          } else {
            done = true;
          }

          // Apply secondary in-memory filters for dietary, attendance, and address
          let filtered = batch;
          if (dietaryFilter && dietaryFilter !== 'all') {
            filtered = filtered.filter((item) =>
              matchDietaryCategory(item.dietaryNotes, dietaryFilter, item.extraFields)
            );
          }

          if (attendanceFilter && attendanceFilter !== 'all') {
            filtered = filtered.filter((item) => getAttendanceStatus(item as any) === attendanceFilter);
          }

          if (addressFilter === 'complete') {
            filtered = filtered.filter((item) => isAddressComplete(item));
          } else if (addressFilter === 'missing') {
            filtered = filtered.filter((item) => !isAddressComplete(item));
          }

          if (filtered.length > 0) {
            let chunkCsv = '';
            for (const item of filtered) {
              chunkCsv += serializeExportRow(item, baseUrl);
            }
            controller.enqueue(encoder.encode(chunkCsv));
            if (done) {
              controller.close();
            }
            return;
          }

          if (done) {
            controller.close();
            return;
          }
        }
      } catch (err) {
        if (!cancelled) {
          controller.error(err);
        }
      }
    },
    cancel() {
      cancelled = true;
    },
  });

  return new NextResponse(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="invitation-codes-${todayStr}.csv"`,
    },
  });
});
