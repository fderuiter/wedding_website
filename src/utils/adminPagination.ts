const STRICT_INTEGER_PATTERN = /^-?\d+$/;
const DEFAULT_ADMIN_LIMIT = 50;
const DEFAULT_MAX_ADMIN_LIMIT = 100;
const MAX_PG_INT32 = 2147483647;

const BASE_EXPOSED_HEADERS =
  'X-Total-Count, X-Page, X-Limit, X-Total-Pages, X-Per-Page, X-Current-Page, X-Has-Next-Page, X-Has-Prev-Page';
const CURSOR_EXPOSED_HEADERS = `${BASE_EXPOSED_HEADERS}, X-Next-Cursor`;

type ParseAdminPaginationOptions = {
  defaultLimit?: number;
  maxLimit?: number;
  includeSkip?: boolean;
};

type ParseAdminPaginationResult =
  | {
    ok: true;
    limit: number;
    page: number;
    skip: number | undefined;
  }
  | {
    ok: false;
    error: string;
  };

type BuildAdminPaginationHeadersOptions = {
  total: number;
  page: number;
  limit: number;
  itemCount?: number;
  lastItemId?: unknown;
  includeNextCursor?: boolean;
};

function parseStrictInteger(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === '' || !STRICT_INTEGER_PATTERN.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    return null;
  }
  return parsed;
}

export function parseAdminPaginationParams(
  searchParams: URLSearchParams,
  options: ParseAdminPaginationOptions = {},
): ParseAdminPaginationResult {
  const maxLimit = options.maxLimit ?? DEFAULT_MAX_ADMIN_LIMIT;
  const defaultLimit = Math.min(options.defaultLimit ?? DEFAULT_ADMIN_LIMIT, maxLimit);
  const includeSkip = options.includeSkip === true;

  let limit = defaultLimit;
  if (searchParams.has('limit')) {
    const parsedLimit = parseStrictInteger(searchParams.get('limit'));
    if (parsedLimit === null || parsedLimit < 1) {
      return { ok: false, error: 'Invalid limit parameter' };
    }
    limit = Math.min(parsedLimit, maxLimit);
  }

  let page = 1;
  if (searchParams.has('page')) {
    const parsedPage = parseStrictInteger(searchParams.get('page'));
    if (parsedPage === null || parsedPage < 1 || (parsedPage - 1) * limit > MAX_PG_INT32) {
      return { ok: false, error: 'Invalid page parameter' };
    }
    page = parsedPage;
  }

  let skip: number | undefined;
  if (includeSkip && searchParams.has('skip')) {
    const parsedSkip = parseStrictInteger(searchParams.get('skip'));
    if (parsedSkip === null || parsedSkip < 0 || parsedSkip > MAX_PG_INT32) {
      return { ok: false, error: 'Invalid skip parameter' };
    }
    skip = parsedSkip;
  }

  return { ok: true, limit, page, skip };
}

export function buildAdminPaginationHeaders(
  options: BuildAdminPaginationHeadersOptions,
): Record<string, string> {
  const {
    total,
    page,
    limit,
    itemCount = 0,
    lastItemId,
    includeNextCursor = true,
  } = options;

  const totalPages = total > 0 && limit > 0 ? Math.ceil(total / limit) : 0;

  const headers: Record<string, string> = {
    'X-Total-Count': String(total),
    'X-Page': String(page),
    'X-Limit': String(limit),
    'X-Total-Pages': String(totalPages),
    'X-Per-Page': String(limit),
    'X-Current-Page': String(page),
    'X-Has-Next-Page': String(page < totalPages),
    'X-Has-Prev-Page': String(page > 1),
    'Access-Control-Expose-Headers': includeNextCursor
      ? CURSOR_EXPOSED_HEADERS
      : BASE_EXPOSED_HEADERS,
  };

  if (
    includeNextCursor &&
    total > 0 &&
    itemCount > 0 &&
    (itemCount === limit || page < totalPages) &&
    typeof lastItemId === 'string' &&
    lastItemId.trim().length > 0
  ) {
    headers['X-Next-Cursor'] = lastItemId;
  }

  return headers;
}
