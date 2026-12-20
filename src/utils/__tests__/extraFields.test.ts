import { parseExtraFields, parseExtraFieldsOrNull } from '@/utils/extraFields';

describe('parseExtraFieldsOrNull', () => {
  it('returns null for null, undefined, and empty or whitespace strings', () => {
    expect(parseExtraFieldsOrNull(null)).toBeNull();
    expect(parseExtraFieldsOrNull(undefined)).toBeNull();
    expect(parseExtraFieldsOrNull('')).toBeNull();
    expect(parseExtraFieldsOrNull('   ')).toBeNull();
  });

  it('returns null for malformed JSON strings', () => {
    expect(parseExtraFieldsOrNull('{invalid')).toBeNull();
    expect(parseExtraFieldsOrNull('{"unclosed": true')).toBeNull();
    expect(parseExtraFieldsOrNull('not-json')).toBeNull();
  });

  it('returns null for JSON arrays and runtime arrays', () => {
    expect(parseExtraFieldsOrNull('[1,2]')).toBeNull();
    expect(parseExtraFieldsOrNull('[]')).toBeNull();
    expect(parseExtraFieldsOrNull([1, 2])).toBeNull();
    expect(parseExtraFieldsOrNull([])).toBeNull();
  });

  it('returns null for JSON primitives and runtime primitives', () => {
    expect(parseExtraFieldsOrNull('42')).toBeNull();
    expect(parseExtraFieldsOrNull('true')).toBeNull();
    expect(parseExtraFieldsOrNull('false')).toBeNull();
    expect(parseExtraFieldsOrNull('"hello"')).toBeNull();
    expect(parseExtraFieldsOrNull('null')).toBeNull();
    expect(parseExtraFieldsOrNull(42)).toBeNull();
    expect(parseExtraFieldsOrNull(0)).toBeNull();
    expect(parseExtraFieldsOrNull(true)).toBeNull();
    expect(parseExtraFieldsOrNull(false)).toBeNull();
    expect(parseExtraFieldsOrNull(Number.NaN)).toBeNull();
  });

  it('returns plain objects as-is by reference', () => {
    const input = { phone: '555-0100', plusOneCount: 1 };
    const result = parseExtraFieldsOrNull(input);
    expect(result).toBe(input);
    expect(result).toEqual({ phone: '555-0100', plusOneCount: 1 });
  });

  it('parses valid JSON object strings', () => {
    expect(parseExtraFieldsOrNull('{"phone":"555-0100","plusOneCount":2}')).toEqual({
      phone: '555-0100',
      plusOneCount: 2,
    });
    expect(parseExtraFieldsOrNull('{}')).toEqual({});
  });
});

describe('parseExtraFields', () => {
  it('returns {} for null, undefined, empty strings, malformed JSON, arrays, and primitives', () => {
    expect(parseExtraFields(null)).toEqual({});
    expect(parseExtraFields(undefined)).toEqual({});
    expect(parseExtraFields('')).toEqual({});
    expect(parseExtraFields('{invalid')).toEqual({});
    expect(parseExtraFields('[1,2]')).toEqual({});
    expect(parseExtraFields([1, 2])).toEqual({});
    expect(parseExtraFields('42')).toEqual({});
    expect(parseExtraFields('true')).toEqual({});
    expect(parseExtraFields('null')).toEqual({});
    expect(parseExtraFields(42)).toEqual({});
    expect(parseExtraFields(true)).toEqual({});
  });

  it('parses valid JSON object strings', () => {
    expect(parseExtraFields('{"phone":"555-0100","rsvpDraft":{"step":2}}')).toEqual({
      phone: '555-0100',
      rsvpDraft: { step: 2 },
    });
  });

  it('returns the same reference for plain objects by default (non-cloning)', () => {
    const input = { phone: '555-0100', attendanceStatus: 'attending' };
    const result = parseExtraFields(input);
    expect(result).toBe(input);
  });

  it('shallow-clones plain objects when { clone: true } is passed so mutations do not leak', () => {
    const original: Record<string, unknown> = {
      phone: '555-0100',
      plusOneNames: ['Alex Smith'],
    };
    const cloned = parseExtraFields(original, { clone: true });

    expect(cloned).not.toBe(original);
    expect(cloned).toEqual(original);

    cloned.phone = '555-9999';
    cloned.addedKey = 'new-value';
    delete cloned.plusOneNames;

    expect(original).toEqual({
      phone: '555-0100',
      plusOneNames: ['Alex Smith'],
    });
  });

  it('returns a fresh object when { clone: true } is passed with a JSON string or nullish input', () => {
    expect(parseExtraFields('{"phone":"555-0100"}', { clone: true })).toEqual({
      phone: '555-0100',
    });
    expect(parseExtraFields(null, { clone: true })).toEqual({});
  });
});
