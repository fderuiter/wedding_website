import {
  compareFaqNodesByOrder as compareFaqNodesByOrderFromBarrel,
  isFaqNodeVisible as isFaqNodeVisibleFromBarrel,
  isPrivateContentNode as isPrivateContentNodeFromBarrel,
} from '@/features/content';
import {
  compareFaqNodesByOrder,
  isFaqNodeVisible,
  isPrivateContentNode,
} from '@/features/content/faqRuntime';
import {
  CustomRsvpQuestionSchema,
  MealOptionSchema,
  normalizeCustomQuestions as normalizeCustomQuestionsFromRsvpPrompts,
  normalizeMealOptions as normalizeMealOptionsFromRsvpPrompts,
  type CustomRsvpQuestionDTO,
  type MealOptionDTO,
} from '@/utils/rsvpPrompts';
import {
  normalizeCustomQuestions,
  normalizeMealOptions,
} from '@/utils/rsvpPromptsRuntime';

function zodNormalizeMealOptions(raw: unknown): MealOptionDTO[] {
  if (!Array.isArray(raw)) return [];
  const parsed: MealOptionDTO[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const result = MealOptionSchema.safeParse(entry);
    if (!result.success) continue;
    const id = result.data.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const uniqueTags = Array.from(
      new Set(
        result.data.dietaryTags
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean),
      ),
    );
    parsed.push({
      id,
      label: result.data.label.trim(),
      description: (result.data.description ?? '').trim(),
      dietaryTags: uniqueTags,
    });
  }
  return parsed;
}

function zodNormalizeCustomQuestions(raw: unknown): CustomRsvpQuestionDTO[] {
  if (!Array.isArray(raw)) return [];
  const parsed: CustomRsvpQuestionDTO[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const result = CustomRsvpQuestionSchema.safeParse(entry);
    if (!result.success) continue;
    const id = result.data.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const uniqueOptions =
      result.data.type === 'choice'
        ? Array.from(new Set(result.data.options.map((o) => o.trim()).filter(Boolean)))
        : [];
    if (result.data.type === 'choice' && uniqueOptions.length === 0) continue;
    parsed.push({
      id,
      prompt: result.data.prompt.trim(),
      type: result.data.type,
      required: Boolean(result.data.required),
      options: uniqueOptions,
    });
  }
  return parsed;
}

describe('Public-route pure runtime helpers parity with authoritative Zod schemas', () => {
  describe('re-export identity', () => {
    it('re-exports identical function references from legacy barrels and schema modules', () => {
      expect(isPrivateContentNodeFromBarrel).toBe(isPrivateContentNode);
      expect(isFaqNodeVisibleFromBarrel).toBe(isFaqNodeVisible);
      expect(compareFaqNodesByOrderFromBarrel).toBe(compareFaqNodesByOrder);
      expect(normalizeMealOptionsFromRsvpPrompts).toBe(normalizeMealOptions);
      expect(normalizeCustomQuestionsFromRsvpPrompts).toBe(normalizeCustomQuestions);
    });
  });

  describe('normalizeMealOptions parity with MealOptionSchema', () => {
    const mealCases: unknown[] = [
      undefined,
      null,
      '',
      'not-an-array',
      123,
      {},
      [],
      [null, undefined, 'fish', 42, []],
      // Valid entries with trimming, optional defaults, case-insensitive tag dedupe, extra keys
      [
        {
          id: '  salmon  ',
          label: '  Pan-Seared Salmon  ',
          description: '  With herb butter  ',
          dietaryTags: ['  Gluten-Free ', 'gluten-free', 'DAIRY-FREE'],
          extraIgnoredKey: true,
        },
        {
          id: 'vegan',
          label: 'Roasted Cauliflower',
        },
      ],
      // Duplicate IDs after trimming
      [
        { id: 'beef', label: 'First Beef', description: 'Primary' },
        { id: '  beef  ', label: 'Duplicate Beef', description: 'Ignored' },
      ],
      // Exact boundary lengths (including surrounding whitespace trimmed before length check)
      [
        {
          id: `  ${'i'.repeat(100)}  `,
          label: `  ${'l'.repeat(120)}  `,
          description: `  ${'d'.repeat(300)}  `,
          dietaryTags: [`  ${'t'.repeat(50)}  `],
        },
        {
          id: 'empty-desc',
          label: 'Empty Description Allowed',
          description: '   ',
          dietaryTags: [],
        },
      ],
      // Over-length and empty/whitespace-only violations
      [
        { id: '', label: 'Empty ID' },
        { id: '   ', label: 'Whitespace ID' },
        { id: 'i'.repeat(101), label: 'Too long ID' },
        { id: 'ok-1', label: '' },
        { id: 'ok-2', label: '   ' },
        { id: 'ok-3', label: 'l'.repeat(121) },
        { id: 'ok-4', label: 'Too long desc', description: 'd'.repeat(301) },
        { id: 'ok-5', label: 'Too long tag', dietaryTags: ['t'.repeat(51)] },
        { id: 'ok-6', label: 'Empty tag', dietaryTags: ['vegan', '   '] },
      ],
      // Malformed field types (null, non-string, non-array tags)
      [
        { id: 123, label: 'Numeric ID' },
        { id: 'bad-label', label: null },
        { id: 'bad-desc', label: 'Null description', description: null },
        { id: 'bad-desc-num', label: 'Numeric description', description: 99 },
        { id: 'bad-tags-null', label: 'Null tags', dietaryTags: null },
        { id: 'bad-tags-str', label: 'String tags', dietaryTags: 'vegan' },
        { id: 'bad-tags-elem', label: 'Non-string tag element', dietaryTags: ['vegan', 123] },
      ],
      // Explicit undefined on optional fields
      [
        {
          id: 'explicit-undef',
          label: 'Explicit Undefined',
          description: undefined,
          dietaryTags: undefined,
        },
      ],
    ];

    it.each(mealCases)('matches MealOptionSchema for input %p', (input) => {
      expect(normalizeMealOptions(input)).toEqual(zodNormalizeMealOptions(input));
    });
  });

  describe('normalizeCustomQuestions parity with CustomRsvpQuestionSchema', () => {
    const questionCases: unknown[] = [
      undefined,
      null,
      '',
      'not-an-array',
      42,
      {},
      [],
      [null, undefined, 'q1', 123, []],
      // Valid text and choice questions with defaults, trimming, option deduplication
      [
        {
          id: '  song  ',
          prompt: '  Favorite dance song?  ',
        },
        {
          id: 'shuttle',
          prompt: 'Which shuttle do you need?',
          type: 'choice',
          required: true,
          options: ['  Hotel A ', 'Hotel B', 'Hotel A'],
          extraIgnored: 'noop',
        },
      ],
      // Text question with valid options clears options in output
      [
        {
          id: 'text-with-opts',
          prompt: 'Any notes?',
          type: 'text',
          options: ['Ignored Option'],
        },
      ],
      // Text question with INVALID options must still be rejected just like Zod schema
      [
        {
          id: 'text-bad-opts-empty',
          prompt: 'Any notes?',
          type: 'text',
          options: ['   '],
        },
        {
          id: 'text-bad-opts-type',
          prompt: 'Any notes?',
          type: 'text',
          options: 'not-an-array',
        },
        {
          id: 'text-bad-opts-elem',
          prompt: 'Any notes?',
          type: 'text',
          options: [123],
        },
      ],
      // Duplicate IDs after trimming
      [
        { id: 'q1', prompt: 'First question' },
        { id: '  q1  ', prompt: 'Duplicate question' },
      ],
      // Choice question without options (superRefine rejection)
      [
        { id: 'empty-choice-1', prompt: 'Pick one', type: 'choice' },
        { id: 'empty-choice-2', prompt: 'Pick one', type: 'choice', options: [] },
        { id: 'empty-choice-3', prompt: 'Pick one', type: 'choice', options: ['   '] },
      ],
      // Exact boundary lengths (with whitespace trimmed before length validation)
      [
        {
          id: `  ${'q'.repeat(100)}  `,
          prompt: `  ${'p'.repeat(300)}  `,
          type: 'choice',
          required: false,
          options: [`  ${'o'.repeat(150)}  `],
        },
      ],
      // Over-length and empty violations
      [
        { id: '', prompt: 'Empty ID' },
        { id: '   ', prompt: 'Whitespace ID' },
        { id: 'q'.repeat(101), prompt: 'Too long ID' },
        { id: 'q-ok-1', prompt: '' },
        { id: 'q-ok-2', prompt: '   ' },
        { id: 'q-ok-3', prompt: 'p'.repeat(301) },
        { id: 'q-ok-4', prompt: 'Too long option', type: 'choice', options: ['o'.repeat(151)] },
      ],
      // Malformed enum/boolean/field types
      [
        { id: 'bad-type', prompt: 'Prompt', type: 'radio' },
        { id: 'bad-type-null', prompt: 'Prompt', type: null },
        { id: 'bad-required-str', prompt: 'Prompt', required: 'true' },
        { id: 'bad-required-null', prompt: 'Prompt', required: null },
        { id: 'bad-options-null', prompt: 'Prompt', type: 'choice', options: null },
      ],
      // Explicit undefined on defaulted/optional fields
      [
        {
          id: 'explicit-undef',
          prompt: 'Defaults apply',
          type: undefined,
          required: undefined,
          options: undefined,
        },
      ],
    ];

    it.each(questionCases)('matches CustomRsvpQuestionSchema for input %p', (input) => {
      expect(normalizeCustomQuestions(input)).toEqual(zodNormalizeCustomQuestions(input));
    });
  });

  describe('isPrivateContentNode & isFaqNodeVisible', () => {
    it('treats boolean true and case-insensitive "true" strings as private and hidden', () => {
      const privateNodes = [
        { data: { isPrivate: true } },
        { data: { isPrivate: true, isVisible: true } },
        { data: { isPrivate: 'true', isVisible: 'true' } },
        { data: { isPrivate: ' TRUE ' } },
      ];
      for (const node of privateNodes) {
        expect(isPrivateContentNode(node)).toBe(true);
        expect(isFaqNodeVisible(node)).toBe(false);
      }
    });

    it('defaults visibility to true when omitted and respects false / "false" strings', () => {
      expect(isFaqNodeVisible(null)).toBe(false);
      expect(isFaqNodeVisible(undefined)).toBe(false);
      expect(isFaqNodeVisible({})).toBe(true);
      expect(isFaqNodeVisible({ data: null })).toBe(true);
      expect(isFaqNodeVisible({ data: [] })).toBe(true);
      expect(isFaqNodeVisible({ data: {} })).toBe(true);
      expect(isFaqNodeVisible({ data: { isVisible: true } })).toBe(true);
      expect(isFaqNodeVisible({ data: { isVisible: 'true' } })).toBe(true);
      expect(isFaqNodeVisible({ data: { isVisible: '' } })).toBe(true);
      expect(isFaqNodeVisible({ data: { isVisible: false } })).toBe(false);
      expect(isFaqNodeVisible({ data: { isVisible: 'false' } })).toBe(false);
      expect(isFaqNodeVisible({ data: { isVisible: ' FALSE ' } })).toBe(false);
      expect(isFaqNodeVisible({ data: { isPrivate: 'false', isVisible: true } })).toBe(true);
    });
  });

  describe('compareFaqNodesByOrder', () => {
    it('sorts by numeric and string displayOrder ascending, placing missing/non-finite last', () => {
      const nodes = [
        { id: 'missing', data: {}, createdAt: '2026-01-01T00:00:00Z' },
        { id: 'nan', data: { displayOrder: Number.NaN }, createdAt: '2026-01-02T00:00:00Z' },
        { id: 'inf', data: { displayOrder: Number.POSITIVE_INFINITY }, createdAt: '2026-01-03T00:00:00Z' },
        { id: 'blank-str', data: { displayOrder: '   ' }, createdAt: '2026-01-04T00:00:00Z' },
        { id: 'bad-str', data: { displayOrder: 'abc' }, createdAt: '2026-01-05T00:00:00Z' },
        { id: 'order-10', data: { displayOrder: '10' }, createdAt: '2026-01-06T00:00:00Z' },
        { id: 'order-2', data: { displayOrder: 2 }, createdAt: '2026-01-07T00:00:00Z' },
        { id: 'order-neg', data: { displayOrder: -1 }, createdAt: '2026-01-08T00:00:00Z' },
        { id: 'order-0', data: { displayOrder: ' 0 ' }, createdAt: '2026-01-09T00:00:00Z' },
      ];

      const sorted = [...nodes].sort(compareFaqNodesByOrder).map((n) => n.id);
      expect(sorted).toEqual([
        'order-neg',
        'order-0',
        'order-2',
        'order-10',
        'missing',
        'nan',
        'inf',
        'blank-str',
        'bad-str',
      ]);
    });

    it('breaks equal displayOrder ties by createdAt ascending and handles invalid/missing dates safely', () => {
      const later = { data: { displayOrder: 1 }, createdAt: new Date('2026-05-02T00:00:00Z') };
      const earlier = { data: { displayOrder: 1 }, createdAt: new Date('2026-05-01T00:00:00Z') };
      const invalidDate = { data: { displayOrder: 1 }, createdAt: 'not-a-date' };
      const missingDate = { data: { displayOrder: 1 }, createdAt: null };
      const malformedData = { data: ['array'], createdAt: null };

      expect(compareFaqNodesByOrder(earlier, later)).toBeLessThan(0);
      expect(compareFaqNodesByOrder(later, earlier)).toBeGreaterThan(0);
      expect(compareFaqNodesByOrder(invalidDate, missingDate)).toBe(0);
      expect(compareFaqNodesByOrder(earlier, malformedData)).toBeLessThan(0);
    });
  });
});
