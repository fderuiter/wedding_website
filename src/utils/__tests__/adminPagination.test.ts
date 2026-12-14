import {
  buildAdminPaginationHeaders,
  parseAdminPaginationParams,
} from '../adminPagination';

describe('adminPagination utility', () => {
  describe('parseAdminPaginationParams', () => {
    it('returns default limit=50, page=1, skip=undefined when parameters are omitted', () => {
      const result = parseAdminPaginationParams(new URLSearchParams());
      expect(result).toEqual({
        ok: true,
        limit: 50,
        page: 1,
        skip: undefined,
      });
    });

    it('clamps defaultLimit when maxLimit is smaller than defaultLimit', () => {
      const result = parseAdminPaginationParams(new URLSearchParams(), {
        defaultLimit: 50,
        maxLimit: 25,
      });
      expect(result).toEqual({
        ok: true,
        limit: 25,
        page: 1,
        skip: undefined,
      });
    });

    it('clamps limit to maxLimit and trims surrounding whitespace on valid integers', () => {
      const standard = parseAdminPaginationParams(
        new URLSearchParams('limit=500&page=3'),
        { maxLimit: 100 },
      );
      expect(standard).toEqual({
        ok: true,
        limit: 100,
        page: 3,
        skip: undefined,
      });

      const catalog = parseAdminPaginationParams(
        new URLSearchParams('limit= 2500 &page= 2 &skip= 10 '),
        { maxLimit: 1000, includeSkip: true },
      );
      expect(catalog).toEqual({
        ok: true,
        limit: 1000,
        page: 2,
        skip: 10,
      });
    });

    it('ignores skip when includeSkip is false', () => {
      const result = parseAdminPaginationParams(
        new URLSearchParams('skip=invalid&limit=10&page=2'),
      );
      expect(result).toEqual({
        ok: true,
        limit: 10,
        page: 2,
        skip: undefined,
      });
    });

    it('accepts skip=0 when includeSkip is true', () => {
      const result = parseAdminPaginationParams(
        new URLSearchParams('skip=0'),
        { includeSkip: true },
      );
      expect(result).toEqual({
        ok: true,
        limit: 50,
        page: 1,
        skip: 0,
      });
    });

    it.each([
      ['empty', 'limit='],
      ['whitespace', 'limit=%20%20'],
      ['non-integer string', 'limit=abc'],
      ['decimal', 'limit=10.5'],
      ['trailing chars', 'limit=10px'],
      ['zero', 'limit=0'],
      ['negative', 'limit=-5'],
      ['non-safe integer', 'limit=99999999999999999999'],
    ])('rejects invalid limit (%s)', (_label, query) => {
      expect(parseAdminPaginationParams(new URLSearchParams(query))).toEqual({
        ok: false,
        error: 'Invalid limit parameter',
      });
    });

    it.each([
      ['empty', 'page='],
      ['whitespace', 'page=%20'],
      ['non-integer string', 'page=abc'],
      ['decimal', 'page=1.5'],
      ['zero', 'page=0'],
      ['negative', 'page=-1'],
      ['non-safe integer', 'page=99999999999999999999'],
      ['32-bit signed skip overflow', 'page=42949674&limit=50'],
    ])('rejects invalid page (%s)', (_label, query) => {
      expect(parseAdminPaginationParams(new URLSearchParams(query))).toEqual({
        ok: false,
        error: 'Invalid page parameter',
      });
    });

    it('allows the maximum non-overflowing 32-bit signed skip boundary', () => {
      const result = parseAdminPaginationParams(
        new URLSearchParams('page=42949673&limit=50'),
      );
      expect(result).toEqual({
        ok: true,
        limit: 50,
        page: 42949673,
        skip: undefined,
      });
    });

    it.each([
      ['empty', 'skip='],
      ['whitespace', 'skip=%20'],
      ['non-integer string', 'skip=abc'],
      ['decimal', 'skip=2.5'],
      ['negative', 'skip=-1'],
      ['non-safe integer', 'skip=99999999999999999999'],
      ['32-bit signed overflow', 'skip=2147483648'],
    ])('rejects invalid skip (%s) when includeSkip is true', (_label, query) => {
      expect(
        parseAdminPaginationParams(new URLSearchParams(query), { includeSkip: true }),
      ).toEqual({
        ok: false,
        error: 'Invalid skip parameter',
      });
    });
  });

  describe('buildAdminPaginationHeaders', () => {
    it('builds all nine pagination headers and attaches X-Next-Cursor when page < totalPages', () => {
      const headers = buildAdminPaginationHeaders({
        total: 120,
        page: 1,
        limit: 50,
        itemCount: 50,
        lastItemId: 'rec-50',
      });

      expect(headers).toEqual({
        'X-Total-Count': '120',
        'X-Page': '1',
        'X-Limit': '50',
        'X-Total-Pages': '3',
        'X-Per-Page': '50',
        'X-Current-Page': '1',
        'X-Has-Next-Page': 'true',
        'X-Has-Prev-Page': 'false',
        'Access-Control-Expose-Headers':
          'X-Total-Count, X-Page, X-Limit, X-Total-Pages, X-Per-Page, X-Current-Page, X-Has-Next-Page, X-Has-Prev-Page, X-Next-Cursor',
        'X-Next-Cursor': 'rec-50',
      });
    });

    it('attaches X-Next-Cursor when itemCount === limit even on the last page', () => {
      const headers = buildAdminPaginationHeaders({
        total: 50,
        page: 1,
        limit: 50,
        itemCount: 50,
        lastItemId: 'rec-50',
      });

      expect(headers['X-Total-Pages']).toBe('1');
      expect(headers['X-Has-Next-Page']).toBe('false');
      expect(headers['X-Next-Cursor']).toBe('rec-50');
    });

    it('attaches X-Next-Cursor when page < totalPages even if itemCount < limit', () => {
      const headers = buildAdminPaginationHeaders({
        total: 100,
        page: 1,
        limit: 50,
        itemCount: 2,
        lastItemId: 'rec-2',
      });

      expect(headers['X-Next-Cursor']).toBe('rec-2');
    });

    it('omits X-Next-Cursor when total === 0 and sets X-Total-Pages to 0', () => {
      const headers = buildAdminPaginationHeaders({
        total: 0,
        page: 1,
        limit: 50,
        itemCount: 0,
        lastItemId: undefined,
      });

      expect(headers['X-Total-Count']).toBe('0');
      expect(headers['X-Total-Pages']).toBe('0');
      expect(headers['X-Has-Next-Page']).toBe('false');
      expect(headers['X-Has-Prev-Page']).toBe('false');
      expect(headers['X-Next-Cursor']).toBeUndefined();
    });

    it('omits X-Next-Cursor when total === 0 even if itemCount and lastItemId are supplied', () => {
      const headers = buildAdminPaginationHeaders({
        total: 0,
        page: 1,
        limit: 10,
        itemCount: 10,
        lastItemId: 'rec-10',
      });

      expect(headers['X-Next-Cursor']).toBeUndefined();
    });

    it('omits X-Next-Cursor on the final partial page', () => {
      const headers = buildAdminPaginationHeaders({
        total: 55,
        page: 2,
        limit: 50,
        itemCount: 5,
        lastItemId: 'rec-55',
      });

      expect(headers['X-Has-Prev-Page']).toBe('true');
      expect(headers['X-Has-Next-Page']).toBe('false');
      expect(headers['X-Next-Cursor']).toBeUndefined();
    });

    it('omits X-Next-Cursor when lastItemId is missing, non-string, or empty/whitespace', () => {
      for (const invalidId of [undefined, null, '', '   ', 123]) {
        const headers = buildAdminPaginationHeaders({
          total: 100,
          page: 1,
          limit: 50,
          itemCount: 50,
          lastItemId: invalidId,
        });
        expect(headers['X-Next-Cursor']).toBeUndefined();
      }
    });

    it('omits X-Next-Cursor and excludes it from Access-Control-Expose-Headers when includeNextCursor is false', () => {
      const headers = buildAdminPaginationHeaders({
        total: 100,
        page: 1,
        limit: 50,
        itemCount: 50,
        lastItemId: 'rec-50',
        includeNextCursor: false,
      });

      expect(headers['X-Next-Cursor']).toBeUndefined();
      expect(headers['Access-Control-Expose-Headers']).toBe(
        'X-Total-Count, X-Page, X-Limit, X-Total-Pages, X-Per-Page, X-Current-Page, X-Has-Next-Page, X-Has-Prev-Page',
      );
    });
  });
});
