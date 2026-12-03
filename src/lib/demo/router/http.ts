import type { InvitationCodeDTO } from '@/features/registry';
import { stripBasePath } from '@/lib/basePath';
import { buildSimplePdfBytes } from '@/lib/staticDemo/exporters';

export interface DemoRouteContext {
  url: URL;
  path: string;
  method: string;
  init?: RequestInit;
  rawInput?: RequestInfo | URL;
}

let demoIdSequence = 0;

export function nextDemoId(prefix: string): string {
  demoIdSequence += 1;
  return `${prefix}-${Date.now()}-${demoIdSequence}`;
}

export function jsonResponse(
  payload: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });
}

export function binaryResponse(
  body: BodyInit | Uint8Array,
  contentType: string,
  filename: string,
  status = 200
): Response {
  const normalizedBody: BodyInit =
    body instanceof Uint8Array
      ? new Blob([new Uint8Array(body)], { type: contentType })
      : body;
  return new Response(normalizedBody, {
    status,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}

function escapeDemoCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  const formulaSafe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export function buildDemoCsv(headers: string[], rows: Array<Array<unknown>>): string {
  return [
    headers.map(escapeDemoCsvCell).join(','),
    ...rows.map((row) => row.map(escapeDemoCsvCell).join(',')),
  ].join('\r\n');
}

export async function parseJsonBody(
  init?: RequestInit,
  rawInput?: RequestInfo | URL
): Promise<Record<string, unknown>> {
  const candidateBody = init?.body;
  if (candidateBody) {
    if (typeof FormData !== 'undefined' && candidateBody instanceof FormData) {
      const obj: Record<string, unknown> = {};
      candidateBody.forEach((val, key) => {
        if (typeof val === 'string') {
          obj[key] = val;
        }
      });
      return obj;
    }
    if (typeof candidateBody === 'string') {
      try {
        const parsed: unknown = JSON.parse(candidateBody);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return {};
      }
      return {};
    }
    if (typeof Blob !== 'undefined' && candidateBody instanceof Blob) {
      try {
        const text = await candidateBody.text();
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return {};
      }
    }
  }

  if (typeof Request !== 'undefined' && rawInput instanceof Request) {
    try {
      const cloned = rawInput.clone();
      const parsed: unknown = await cloned.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }

  return {};
}

export async function parseRawJsonValue(
  init?: RequestInit,
  rawInput?: RequestInfo | URL
): Promise<unknown> {
  if (typeof init?.body === 'string') {
    try {
      return JSON.parse(init.body);
    } catch {
      return null;
    }
  }
  if (typeof Request !== 'undefined' && rawInput instanceof Request) {
    try {
      return await rawInput.clone().json();
    } catch {
      return null;
    }
  }
  return null;
}

export async function parseFormData(
  init?: RequestInit,
  rawInput?: RequestInfo | URL
): Promise<FormData | null> {
  if (typeof FormData !== 'undefined' && init?.body instanceof FormData) {
    return init.body;
  }
  if (typeof Request !== 'undefined' && rawInput instanceof Request) {
    try {
      return await rawInput.clone().formData();
    } catch {
      return null;
    }
  }
  return null;
}

export function resolveApiPathname(input: RequestInfo | URL): URL | null {
  if (typeof window === 'undefined') return null;
  let rawUrl = '';
  if (typeof input === 'string') {
    rawUrl = input;
  } else if (input instanceof URL) {
    rawUrl = input.toString();
  } else if (typeof Request !== 'undefined' && input instanceof Request) {
    rawUrl = input.url;
  }
  if (!rawUrl) return null;

  try {
    const url = new URL(rawUrl, window.location.origin);
    if (url.origin !== window.location.origin) return null;
    let path = stripBasePath(url.pathname);
    if (!path.startsWith('/api/')) {
      const apiIdx = path.indexOf('/api/');
      if (apiIdx > 0) {
        path = path.slice(apiIdx);
      }
    }
    if (!path.startsWith('/api/')) return null;
    if (path.length > 1 && path.endsWith('/')) {
      path = path.replace(/\/+$/, '');
    }
    const normalized = new URL(url.toString());
    normalized.pathname = path;
    return normalized;
  } catch {
    return null;
  }
}

export function buildPaginationHeaders(
  total: number,
  page: number,
  limit: number
): Record<string, string> {
  const safeLimit = Math.max(1, limit);
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));
  return {
    'X-Total-Count': String(total),
    'X-Page': String(page),
    'X-Limit': String(safeLimit),
    'X-Total-Pages': String(totalPages),
  };
}

export function createMinimalPdfBytes(title: string, lines: string[]): Uint8Array {
  return buildSimplePdfBytes(title, lines);
}

export function upsertInvitationsIntoStaticDemoStore(records: InvitationCodeDTO[]): void {
  if (typeof window === 'undefined' || records.length === 0) return;
  const store = (
    window as Window & {
      __STATIC_DEMO_INSTALLED__?: {
        store?: {
          mutate?: (
            mutator: (draft: {
              invitationCode: Array<Record<string, unknown>>;
              householdMember?: Array<Record<string, unknown>>;
            }) => void
          ) => void;
        };
      };
    }
  ).__STATIC_DEMO_INSTALLED__?.store;
  if (typeof store?.mutate !== 'function') return;
  const nowIso = new Date().toISOString();
  store.mutate((draft) => {
    for (const dto of records) {
      const existing = draft.invitationCode.find(
        (inv) =>
          inv.id === dto.id || String(inv.code || '').toUpperCase() === dto.code.toUpperCase()
      );
      const resolvedInviteId = existing ? String(existing.id) : dto.id;
      if (existing) {
        existing.guestName = dto.guestName;
        existing.householdName = dto.householdName ?? '';
        existing.email = dto.email ?? null;
        existing.addressLine1 = dto.addressLine1 ?? null;
        existing.addressLine2 = dto.addressLine2 ?? null;
        existing.city = dto.city ?? null;
        existing.state = dto.state ?? null;
        existing.zipCode = dto.zipCode ?? null;
        existing.country = dto.country ?? null;
        existing.dietaryNotes = dto.dietaryNotes ?? null;
        existing.partyGroup = dto.partyGroup ?? '';
        existing.partyTags = [...(dto.partyTags ?? [])];
        existing.plusOneAllocations = dto.plusOneAllocations ?? 0;
        if (dto.extraFields !== undefined) {
          existing.extraFields = dto.extraFields;
        }
        existing.updatedAt = nowIso;
      } else {
        draft.invitationCode.push({
          id: dto.id,
          code: dto.code,
          guestName: dto.guestName,
          householdName: dto.householdName ?? '',
          email: dto.email ?? null,
          addressLine1: dto.addressLine1 ?? null,
          addressLine2: dto.addressLine2 ?? null,
          city: dto.city ?? null,
          state: dto.state ?? null,
          zipCode: dto.zipCode ?? null,
          country: dto.country ?? null,
          dietaryNotes: dto.dietaryNotes ?? null,
          plusOneAllocations: dto.plusOneAllocations ?? 0,
          plusOneFirstName: null,
          plusOneLastName: null,
          partyGroup: dto.partyGroup ?? '',
          partyTags: [...(dto.partyTags ?? [])],
          extraFields: dto.extraFields ?? null,
          used: Boolean(dto.used),
          usedAt: null,
          tableId: dto.tableId ?? null,
          seatNumber: dto.seatNumber ?? null,
          plusOneSeatNumbers: dto.plusOneSeatNumbers ?? [],
          isSample: Boolean(dto.isSample),
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
      if (Array.isArray(draft.householdMember) && Array.isArray(dto.members) && dto.members.length > 0) {
        draft.householdMember = draft.householdMember.filter(
          (m) => m.invitationCodeId !== resolvedInviteId
        );
        for (const [mIdx, m] of dto.members.entries()) {
          draft.householdMember.push({
            id: m.id || `${resolvedInviteId}-member-${mIdx + 1}`,
            invitationCodeId: resolvedInviteId,
            firstName: m.firstName ?? null,
            lastName: m.lastName ?? null,
            fullName: m.fullName,
            role: m.role,
            email: m.email ?? null,
            phone: m.phone ?? null,
            dietaryNotes: m.dietaryNotes ?? null,
            tags: [...(m.tags ?? [])],
            displayOrder: m.displayOrder ?? mIdx,
            seatNumber: m.seatNumber ?? null,
            createdAt: nowIso,
            updatedAt: nowIso,
          });
        }
      }
    }
  });
}
