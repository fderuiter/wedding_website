import { FAQNodeSchema, LogisticsNodeSchema, ScheduleNodeSchema, GenericNodeSchema, ContentNodeSchema, isPrivateContentNode, isValidCssTokenValue, translateAppConfigSnapshot, RawUpdateAppConfigSchema, UpdateAppConfigSchema, CreateAppConfigProfileSchema, AppConfigSchema, layoutTokenSchema, fontTokenSchema, deriveBrandMonogram, ThemeTokensSchema, TypographyScaleSchema, SpacingScaleSchema, BorderTreatmentSchema, BrandDimensionsSchema } from '../schemas';
import { ContentNodeAdminService } from '../admin.service';

describe('Content Node Schema Validation', () => {
  describe('FAQNodeSchema', () => {
    it('accepts valid FAQ node payload', () => {
      const validFAQ = {
        id: 'faq-1',
        type: 'FAQ',
        tags: ['homepage', 'general'],
        data: {
          question: 'What is the dress code?',
          answer: 'Black tie optional.',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = FAQNodeSchema.safeParse(validFAQ);
      expect(result.success).toBe(true);
    });

    it('accepts FAQ node with empty/optional data fields', () => {
      const minimalFAQ = {
        id: 'faq-2',
        type: 'FAQ',
        tags: [],
        data: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = FAQNodeSchema.safeParse(minimalFAQ);
      expect(result.success).toBe(true);
    });

    it('accepts FAQ node with category, categoryTags, and keywords', () => {
      const extendedFAQ = {
        id: 'faq-ext-1',
        type: 'FAQ',
        tags: ['homepage'],
        data: {
          question: 'Is there a shuttle service?',
          answer: 'Yes, shuttles will run every 15 minutes.',
          category: 'Travel',
          categoryTags: ['Shuttle', 'Transport'],
          keywords: ['bus', 'shuttle', 'timing'],
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = FAQNodeSchema.safeParse(extendedFAQ);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data.category).toBe('Travel');
        expect(result.data.data.categoryTags).toEqual(['Shuttle', 'Transport']);
        expect(result.data.data.keywords).toEqual(['bus', 'shuttle', 'timing']);
      }
    });

    it('validates displayOrder, isVisible, and isSample inside FAQNodeSchema JSONB data', () => {
      const orderedFaq = {
        id: 'faq-order-1',
        type: 'FAQ',
        tags: ['Homepage', 'FAQ'],
        data: {
          question: 'When should we arrive?',
          answer: 'Doors open 30 minutes prior to the ceremony.',
          displayOrder: 3,
          isVisible: false,
          isSample: true,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = FAQNodeSchema.safeParse(orderedFaq);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data.displayOrder).toBe(3);
        expect(result.data.data.isVisible).toBe(false);
        expect(result.data.data.isSample).toBe(true);
      }

      const negativeOrderFaq = {
        ...orderedFaq,
        data: { ...orderedFaq.data, displayOrder: -1 },
      };
      expect(FAQNodeSchema.safeParse(negativeOrderFaq).success).toBe(false);
    });

    it('rejects FAQ node with mismatched type or invalid data structure', () => {
      const invalidTypeFAQ = {
        id: 'faq-3',
        type: 'Logistics',
        tags: ['faq'],
        data: { question: 'Q?' },
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      expect(FAQNodeSchema.safeParse(invalidTypeFAQ).success).toBe(false);

      const invalidDataFAQ = {
        id: 'faq-4',
        type: 'FAQ',
        tags: ['faq'],
        data: 'not an object',
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      expect(FAQNodeSchema.safeParse(invalidDataFAQ).success).toBe(false);
    });
  });

  describe('LogisticsNodeSchema', () => {
    it('accepts valid Logistics node payload', () => {
      const validLogistics = {
        id: 'log-1',
        type: 'Logistics',
        tags: ['wedding-day'],
        data: {
          title: 'Ceremony & Reception',
          description: 'Join us at the main venue.',
          ceremonyTitle: 'Wedding Ceremony',
          ceremonyTime: '4:00 PM',
          receptionTitle: 'Evening Reception',
          receptionTime: '6:00 PM',
          receptionDetails: 'Dinner and drinks served.',
          receptionAttire: 'Formal',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = LogisticsNodeSchema.safeParse(validLogistics);
      expect(result.success).toBe(true);
    });

    it('allows additional custom keys via passthrough in Logistics data', () => {
      const passthroughLogistics = {
        id: 'log-2',
        type: 'Logistics',
        tags: ['hotel'],
        data: {
          title: 'Accommodations',
          hotelName: 'Grand Hotel',
          shuttleAvailable: true,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = LogisticsNodeSchema.safeParse(passthroughLogistics);
      expect(result.success).toBe(true);
      if (result.success) {
        expect((result.data.data as any).hotelName).toBe('Grand Hotel');
      }
    });

    it('rejects Logistics node with incorrect type or invalid data', () => {
      const invalidType = {
        id: 'log-3',
        type: 'FAQ',
        tags: [],
        data: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      expect(LogisticsNodeSchema.safeParse(invalidType).success).toBe(false);

      const invalidTags = {
        id: 'log-4',
        type: 'Logistics',
        tags: 'not-an-array',
        data: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      expect(LogisticsNodeSchema.safeParse(invalidTags).success).toBe(false);
    });
  });

  describe('ScheduleNodeSchema', () => {
    it('accepts structured schedule node with start and end ISO timestamps, category tags, location, and attire rules', () => {
      const validScheduleNode = {
        id: 'sched-1',
        type: 'Schedule',
        tags: ['Homepage', 'Schedule'],
        data: {
          title: 'Rehearsal Dinner',
          startTime: '2026-06-19T18:00:00.000Z',
          endTime: '2026-06-19T21:00:00.000Z',
          categoryTags: ['Rehearsal', 'VIP'],
          category: 'Rehearsal',
          locationName: 'The Grand Ballroom',
          attireRules: 'Smart Casual',
          description: 'Dinner for wedding party and family.',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = ScheduleNodeSchema.safeParse(validScheduleNode);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data.title).toBe('Rehearsal Dinner');
        expect(result.data.data.categoryTags).toEqual(['Rehearsal', 'VIP']);
      }
    });

    it('rejects schedule node with non-ISO timestamps', () => {
      const invalidScheduleNode = {
        id: 'sched-2',
        type: 'Schedule',
        tags: ['Schedule'],
        data: {
          title: 'Ceremony',
          startTime: '3 PM',
          endTime: '2026-06-20T16:00:00Z',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = ScheduleNodeSchema.safeParse(invalidScheduleNode);
      expect(result.success).toBe(false);
    });

    it('rejects schedule node when endTime is before startTime', () => {
      const reversedScheduleNode = {
        id: 'sched-3',
        type: 'Schedule',
        tags: ['Schedule'],
        data: {
          title: 'Reception',
          startTime: '2026-06-20T18:00:00.000Z',
          endTime: '2026-06-20T12:00:00.000Z',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = ScheduleNodeSchema.safeParse(reversedScheduleNode);
      expect(result.success).toBe(false);
    });

    it('accepts schedule node with startTime and omitted endTime', () => {
      const openEndedNode = {
        id: 'sched-4',
        type: 'Schedule',
        tags: ['Schedule'],
        data: {
          title: 'Welcome Toast',
          startTime: '2026-06-20T17:00:00.000Z',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = ScheduleNodeSchema.safeParse(openEndedNode);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data.title).toBe('Welcome Toast');
        expect(result.data.data.endTime).toBeUndefined();
      }
    });

    it('validates schedule node with categoryColors and structured categoryTags', () => {
      const structuredScheduleNode = {
        id: 'sched-5',
        type: 'Schedule',
        tags: ['Schedule'],
        data: {
          title: 'Ceremony',
          startTime: '2026-06-20T15:00:00.000Z',
          categoryTags: [
            'General',
            { name: 'Ceremony', bg: '#fef3c7', text: '#92400e', border: '#f59e0b' },
          ],
          categoryColors: {
            Reception: { bg: '#fee2e2', text: '#991b1b' },
          },
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = ScheduleNodeSchema.safeParse(structuredScheduleNode);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.data.categoryTags).toEqual(['General', 'Ceremony']);
        expect(result.data.data.categoryColors).toEqual({
          Reception: { bg: '#fee2e2', text: '#991b1b' },
          Ceremony: { bg: '#fef3c7', text: '#92400e', border: '#f59e0b' },
        });
      }
    });

    it('accepts content nodes with ISO string createdAt/updatedAt dates from JSON payloads', () => {
      const jsonNode = {
        id: 'sched-5',
        type: 'Schedule',
        tags: ['Schedule'],
        data: {
          title: 'Late Night Snack',
          startTime: '2026-06-20T23:00:00.000Z',
          endTime: '',
        },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };

      const result = ScheduleNodeSchema.safeParse(jsonNode);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.createdAt).toBeInstanceOf(Date);
        expect(result.data.updatedAt).toBeInstanceOf(Date);
      }
    });

    it('accepts schedule node with nullish startTime and endTime', () => {
      const nullishNode = {
        id: 'sched-6',
        type: 'Schedule',
        tags: ['Schedule'],
        data: {
          title: 'Flexible Activity',
          startTime: null,
          endTime: null,
        },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };

      const result = ScheduleNodeSchema.safeParse(nullishNode);
      expect(result.success).toBe(true);
    });
  });

  describe('GenericNodeSchema', () => {
    it('accepts custom generic node variant structure', () => {
      const validGeneric = {
        id: 'gen-1',
        type: 'AnnouncementCard',
        tags: ['news', 'homepage'],
        data: {
          headline: 'Welcome to our wedding website!',
          body: 'We cannot wait to celebrate with you.',
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = GenericNodeSchema.safeParse(validGeneric);
      expect(result.success).toBe(true);
    });

    it('rejects generic node with missing system attributes', () => {
      const missingTags = {
        id: 'gen-2',
        type: 'CustomCard',
        data: { message: 'hello' },
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      expect(GenericNodeSchema.safeParse(missingTags).success).toBe(false);
    });
  });

  describe('ContentNodeSchema (Union)', () => {
    it('parses FAQ, Logistics, and Generic nodes successfully', () => {
      const faqNode = {
        id: '1',
        type: 'FAQ',
        tags: ['faq'],
        data: { question: 'Q', answer: 'A' },
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const logisticsNode = {
        id: '2',
        type: 'Logistics',
        tags: ['log'],
        data: { title: 'L' },
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const genericNode = {
        id: '3',
        type: 'Photo',
        tags: ['photo'],
        data: { url: 'pic.jpg' },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      expect(ContentNodeSchema.safeParse(faqNode).success).toBe(true);
      expect(ContentNodeSchema.safeParse(logisticsNode).success).toBe(true);
      expect(ContentNodeSchema.safeParse(genericNode).success).toBe(true);
    });
  });

  describe('ContentNodeAdminService Input Validation', () => {
    let adminService: ContentNodeAdminService;

    beforeEach(() => {
      adminService = new ContentNodeAdminService();
    });

    it('validates valid input payloads without id, createdAt, or updatedAt', async () => {
      const validFAQInput = {
        type: 'FAQ',
        tags: ['general'],
        data: { question: 'Parking?', answer: 'Free parking on site.' },
      };

      const validLogisticsInput = {
        type: 'Logistics',
        tags: ['schedule'],
        data: { ceremonyTitle: 'Ceremony', ceremonyTime: '3 PM' },
      };

      const validGenericInput = {
        type: 'CustomBanner',
        tags: ['banner'],
        data: { bannerText: 'Welcome' },
      };

      await expect(adminService['validate'](validFAQInput)).resolves.not.toThrow();
      await expect(adminService['validate'](validLogisticsInput)).resolves.not.toThrow();
      await expect(adminService['validate'](validGenericInput)).resolves.not.toThrow();
    });

    it('rejects invalid input payloads and throws clear validation error', async () => {
      const invalidInput = {
        type: 'FAQ',
        tags: 'invalid-tags-string',
        data: 'invalid-data',
      };

      await expect(adminService['validate'](invalidInput)).rejects.toThrow(/Validation Error/);
    });
  });

  describe('ThemeTokensSchema Validation', () => {
    it('accepts valid CSS token keys and safe CSS values', () => {
      const validTokens = {
        '--btn-radius': '0.5rem',
        '--custom-bg-color': '#123456',
        '--heading_font_size': '24px',
        '--shadow-layer': '0 4px 6px rgba(0, 0, 0, 0.1)',
      };

      const result = ThemeTokensSchema.safeParse(validTokens);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toEqual(validTokens);
      }
    });

    it('rejects CSS token keys that do not start with "--"', () => {
      const invalidKeyTokens = {
        'btn-radius': '0.5rem',
      };

      const result = ThemeTokensSchema.safeParse(invalidKeyTokens);
      expect(result.success).toBe(false);
    });

    it('rejects CSS token values containing injection characters (; { } < > newlines comments)', () => {
      const semicolonInjection = { '--btn-radius': '0.5rem; color: red;' };
      const braceInjection = { '--btn-radius': '0.5rem } body { display: none }' };
      const tagInjection = { '--btn-radius': '0.5rem </style><script>alert(1)</script>' };
      const commentInjection = { '--btn-radius': '0.5rem /* comment */' };
      const newlineInjection = { '--btn-radius': '0.5rem\ncolor: red' };

      expect(ThemeTokensSchema.safeParse(semicolonInjection).success).toBe(false);
      expect(ThemeTokensSchema.safeParse(braceInjection).success).toBe(false);
      expect(ThemeTokensSchema.safeParse(tagInjection).success).toBe(false);
      expect(ThemeTokensSchema.safeParse(commentInjection).success).toBe(false);
      expect(ThemeTokensSchema.safeParse(newlineInjection).success).toBe(false);
    });

    it('parses JSON string themeTokens in AppConfigSchema', () => {
      const configWithJsonStringTokens = {
        id: 'cfg-tokens-1',
        weddingDate: new Date(),
        baseUrl: 'https://example.com',
        venueName: 'Venue',
        venueAddress: '123 St',
        venueCity: 'City',
        venueState: 'ST',
        venueZip: '12345',
        latitude: 0,
        longitude: 0,
        storyText: 'Story',
        venueDescription: 'Desc',
        travelAdvice: 'Advice',
        heroTitle: 'Hero',
        heroSubtitle: 'Sub',
        seoTitle: 'SEO',
        seoDescription: 'Desc',
        faviconUrl: '',
        ogImageUrl: '',
        seoKeywords: '',
        features: [],
        themeTokens: '{"--btn-radius": "1rem", "--card-bg": "#f0f0f0"}',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = AppConfigSchema.safeParse(configWithJsonStringTokens);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.themeTokens).toEqual({
          '--btn-radius': '1rem',
          '--card-bg': '#f0f0f0',
        });
      }
    });
  });

  describe('Layout Token & AppConfig Schema Validation', () => {
    it('validates valid CSS length units in layoutTokenSchema', () => {
      expect(layoutTokenSchema.safeParse('64rem').success).toBe(true);
      expect(layoutTokenSchema.safeParse('1.5rem').success).toBe(true);
      expect(layoutTokenSchema.safeParse('20px').success).toBe(true);
      expect(layoutTokenSchema.safeParse('100%').success).toBe(true);
      expect(layoutTokenSchema.safeParse('2.5em').success).toBe(true);
      expect(layoutTokenSchema.safeParse('80ch').success).toBe(true);
      expect(layoutTokenSchema.safeParse('0.5rem').success).toBe(true);
    });

    it('rejects invalid CSS length units or malicious values in layoutTokenSchema', () => {
      expect(layoutTokenSchema.safeParse('invalid').success).toBe(false);
      expect(layoutTokenSchema.safeParse('20').success).toBe(false);
      expect(layoutTokenSchema.safeParse('100vh').success).toBe(false);
      expect(layoutTokenSchema.safeParse('10px; color: red;').success).toBe(false);
      expect(layoutTokenSchema.safeParse('</style>').success).toBe(false);
    });

    it('accepts optional layout scale properties in RawUpdateAppConfigSchema', () => {
      const basePayload = {
        venueName: 'Venue',
        venueAddress: '123 St',
        venueCity: 'City',
        venueState: 'ST',
        venueZip: '12345',
        latitude: 0,
        longitude: 0,
        storyText: 'Story',
        venueDescription: 'Desc',
        travelAdvice: 'Advice',
        heroTitle: 'Hero',
        heroSubtitle: 'Sub',
        seoTitle: 'SEO',
        seoDescription: 'Desc',
        faviconUrl: '',
        ogImageUrl: '',
        seoKeywords: '',
        baseUrl: 'https://example.com',
        weddingDate: '2026-12-31',
      };

      const result = RawUpdateAppConfigSchema.safeParse({
        ...basePayload,
        layoutContainerMaxWidth: '80rem',
        layoutGridGap: '2rem',
        layoutCardPadding: '2.5rem',
        layoutBorderRadius: '0.75rem',
      });

      expect(result.success).toBe(true);
    });

    it('populates default layout scale properties in AppConfigSchema', () => {
      const minimalAppConfig = {
        id: 'cfg-1',
        weddingDate: new Date(),
        baseUrl: 'https://example.com',
        venueName: 'Venue',
        venueAddress: '123 St',
        venueCity: 'City',
        venueState: 'ST',
        venueZip: '12345',
        latitude: 0,
        longitude: 0,
        storyText: 'Story',
        venueDescription: 'Desc',
        travelAdvice: 'Advice',
        heroTitle: 'Hero',
        heroSubtitle: 'Sub',
        seoTitle: 'SEO',
        seoDescription: 'Desc',
        faviconUrl: '',
        ogImageUrl: '',
        seoKeywords: '',
        features: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = AppConfigSchema.safeParse(minimalAppConfig);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.layoutContainerMaxWidth).toBe('64rem');
        expect(result.data.layoutGridGap).toBe('1.5rem');
        expect(result.data.layoutCardPadding).toBe('2rem');
        expect(result.data.layoutBorderRadius).toBe('1rem');
      }
    });

    it('validates font token overrides in fontTokenSchema, RawUpdateAppConfigSchema and AppConfigSchema', () => {
      expect(fontTokenSchema.safeParse('Playfair Display, serif').success).toBe(true);
      expect(fontTokenSchema.safeParse('var(--font-heading)').success).toBe(true);
      expect(fontTokenSchema.safeParse(null).success).toBe(true);
      expect(fontTokenSchema.safeParse(undefined).success).toBe(true);
      expect(fontTokenSchema.safeParse('').success).toBe(true);

      // Malicious/invalid font token values containing semicolons, angle brackets, or curly braces
      expect(fontTokenSchema.safeParse('Playfair; body { display: none }').success).toBe(false);
      expect(fontTokenSchema.safeParse('<script>alert("xss")</script>').success).toBe(false);
      expect(fontTokenSchema.safeParse('font-family: Arial;').success).toBe(false);

      const basePayload = {
        venueName: 'Venue',
        venueAddress: '123 St',
        venueCity: 'City',
        venueState: 'ST',
        venueZip: '12345',
        latitude: 0,
        longitude: 0,
        storyText: 'Story',
        venueDescription: 'Desc',
        travelAdvice: 'Advice',
        heroTitle: 'Hero',
        heroSubtitle: 'Sub',
        seoTitle: 'SEO',
        seoDescription: 'Desc',
        faviconUrl: '',
        ogImageUrl: '',
        seoKeywords: '',
        baseUrl: 'https://example.com',
        weddingDate: '2026-12-31',
      };

      const rawResult = RawUpdateAppConfigSchema.safeParse({
        ...basePayload,
        fontHeading: 'Cinzel, serif',
        fontBody: 'Lora, sans-serif',
        fontMono: 'var(--font-mono)',
      });
      expect(rawResult.success).toBe(true);

      const fullConfig = {
        id: 'cfg-font',
        weddingDate: new Date(),
        baseUrl: 'https://example.com',
        venueName: 'Venue',
        venueAddress: '123 St',
        venueCity: 'City',
        venueState: 'ST',
        venueZip: '12345',
        latitude: 0,
        longitude: 0,
        storyText: 'Story',
        venueDescription: 'Desc',
        travelAdvice: 'Advice',
        heroTitle: 'Hero',
        heroSubtitle: 'Sub',
        seoTitle: 'SEO',
        seoDescription: 'Desc',
        faviconUrl: '',
        ogImageUrl: '',
        seoKeywords: '',
        features: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        fontHeading: 'Cinzel, serif',
        fontBody: 'Lora, sans-serif',
        fontMono: 'var(--font-mono)',
      };

      const appConfigResult = AppConfigSchema.safeParse(fullConfig);
      expect(appConfigResult.success).toBe(true);
      if (appConfigResult.success) {
        expect(appConfigResult.data.fontHeading).toBe('Cinzel, serif');
        expect(appConfigResult.data.fontBody).toBe('Lora, sans-serif');
        expect(appConfigResult.data.fontMono).toBe('var(--font-mono)');
      }
    });

    it('validates contactEmail in RawUpdateAppConfigSchema and AppConfigSchema', () => {
      const basePayload = {
        venueName: 'Venue',
        venueAddress: '123 St',
        venueCity: 'City',
        venueState: 'ST',
        venueZip: '12345',
        latitude: 0,
        longitude: 0,
        storyText: 'Story',
        venueDescription: 'Desc',
        travelAdvice: 'Advice',
        heroTitle: 'Hero',
        heroSubtitle: 'Sub',
        seoTitle: 'SEO',
        seoDescription: 'Desc',
        faviconUrl: '',
        ogImageUrl: '',
        seoKeywords: '',
        baseUrl: 'https://example.com',
        weddingDate: '2026-12-31',
      };

      const validEmailResult = RawUpdateAppConfigSchema.safeParse({
        ...basePayload,
        contactEmail: 'contact@wedding.example',
      });
      expect(validEmailResult.success).toBe(true);

      const emptyEmailResult = RawUpdateAppConfigSchema.safeParse({
        ...basePayload,
        contactEmail: '',
      });
      expect(emptyEmailResult.success).toBe(true);

      const invalidEmailResult = RawUpdateAppConfigSchema.safeParse({
        ...basePayload,
        contactEmail: 'invalid-email-address',
      });
      expect(invalidEmailResult.success).toBe(false);

      const fullConfig = {
        id: 'cfg-email',
        weddingDate: new Date(),
        baseUrl: 'https://example.com',
        venueName: 'Venue',
        venueAddress: '123 St',
        venueCity: 'City',
        venueState: 'ST',
        venueZip: '12345',
        latitude: 0,
        longitude: 0,
        storyText: 'Story',
        venueDescription: 'Desc',
        travelAdvice: 'Advice',
        heroTitle: 'Hero',
        heroSubtitle: 'Sub',
        seoTitle: 'SEO',
        seoDescription: 'Desc',
        faviconUrl: '',
        ogImageUrl: '',
        seoKeywords: '',
        contactEmail: 'hosts@wedding.example',
        features: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const appConfigResult = AppConfigSchema.safeParse(fullConfig);
      expect(appConfigResult.success).toBe(true);
      if (appConfigResult.success) {
        expect(appConfigResult.data.contactEmail).toBe('hosts@wedding.example');
      }
    });

    it('validates brandMonogram, brandLogoUrl, and brandLogoAlt in RawUpdateAppConfigSchema', () => {
      const basePayload = {
        venueName: 'Venue',
        venueAddress: '123 St',
        venueCity: 'City',
        venueState: 'ST',
        venueZip: '12345',
        latitude: 0,
        longitude: 0,
        storyText: 'Story',
        venueDescription: 'Desc',
        travelAdvice: 'Advice',
        heroTitle: 'Hero',
        heroSubtitle: 'Sub',
        seoTitle: 'SEO',
        seoDescription: 'Desc',
        faviconUrl: '',
        ogImageUrl: '',
        seoKeywords: '',
        baseUrl: 'https://example.com',
        weddingDate: '2026-12-31',
      };

      const validResult = RawUpdateAppConfigSchema.safeParse({
        ...basePayload,
        brandMonogram: 'C & D',
        brandLogoUrl: '/images/custom-logo.png',
        brandLogoAlt: 'Custom Brand Logo',
        heroImageUrl: '/images/hero.jpg',
        heroImageAlt: 'Custom Hero Background',
        brandWatermarkUrl: 'https://cdn.example.com/watermark.png',
        brandWatermarkAlt: 'Brand Watermark Logo',
        badgeGraphicUrl: '/images/badge.png',
        badgeGraphicAlt: 'Badge Graphic',
      });
      expect(validResult.success).toBe(true);

      const invalidLogoUrlResult = RawUpdateAppConfigSchema.safeParse({
        ...basePayload,
        brandLogoUrl: 'javascript:alert("xss")',
      });
      expect(invalidLogoUrlResult.success).toBe(false);

      const invalidHeroUrlResult = RawUpdateAppConfigSchema.safeParse({
        ...basePayload,
        heroImageUrl: 'javascript:alert("xss")',
      });
      expect(invalidHeroUrlResult.success).toBe(false);

      const invalidProtocolRelativeResult = RawUpdateAppConfigSchema.safeParse({
        ...basePayload,
        brandLogoUrl: '//malicious.com/logo.png',
      });
      expect(invalidProtocolRelativeResult.success).toBe(false);
    });
  });

  describe('deriveBrandMonogram', () => {
    it('returns explicit brandMonogram when configured', () => {
      expect(deriveBrandMonogram({ brandMonogram: 'X & Y', partner1Name: 'Alice', partner2Name: 'Bob' })).toBe('X & Y');
    });

    it('derives monogram initials from partner1Name and partner2Name', () => {
      expect(deriveBrandMonogram({ partner1Name: 'Alice', partner2Name: 'Bob' })).toBe('A & B');
      expect(deriveBrandMonogram({ partner1Name: 'charlie', partner2Name: 'david' })).toBe('C & D');
    });

    it('derives monogram initials from legacy brideName and groomName', () => {
      expect(deriveBrandMonogram({ brideName: 'Emily', groomName: 'Frank' })).toBe('E & F');
    });

    it('handles single partner name', () => {
      expect(deriveBrandMonogram({ partner1Name: 'Zoe' })).toBe('Z');
    });

    it('falls back to default when config or partner names are missing', () => {
      expect(deriveBrandMonogram(null)).toBe('A & F');
      expect(deriveBrandMonogram({})).toBe('A & F');
    });
  });

  describe('Non-Color Theme Token Schemas', () => {
    describe('TypographyScaleSchema', () => {
      it('provides default values when empty object is passed', () => {
        const result = TypographyScaleSchema.parse({});
        expect(result.fontSizeBase).toBe('1rem');
        expect(result.fontWeightNormal).toBe('400');
        expect(result.lineHeightNormal).toBe('1.5');
      });

      it('accepts valid CSS length units for font sizes', () => {
        const validPayload = {
          fontSizeXs: '12px',
          fontSizeBase: '1.1rem',
          fontWeightBold: '800',
        };
        const result = TypographyScaleSchema.safeParse(validPayload);
        expect(result.success).toBe(true);
      });

      it('rejects invalid length unit strings', () => {
        const invalidPayload = {
          fontSizeBase: '16invalidUnit',
        };
        const result = TypographyScaleSchema.safeParse(invalidPayload);
        expect(result.success).toBe(false);
      });
    });

    describe('SpacingScaleSchema', () => {
      it('provides default values when empty object is passed', () => {
        const result = SpacingScaleSchema.parse({});
        expect(result.spacingMd).toBe('1rem');
        expect(result.containerMaxWidth).toBe('64rem');
        expect(result.gridGap).toBe('1.5rem');
      });

      it('accepts custom valid spacing units', () => {
        const validPayload = {
          spacingSm: '8px',
          containerMaxWidth: '1200px',
        };
        const result = SpacingScaleSchema.safeParse(validPayload);
        expect(result.success).toBe(true);
      });

      it('rejects invalid spacing unit formats', () => {
        const invalidPayload = {
          spacingMd: '100bad',
        };
        const result = SpacingScaleSchema.safeParse(invalidPayload);
        expect(result.success).toBe(false);
      });
    });

    describe('BorderTreatmentSchema', () => {
      it('provides default values when empty object is passed', () => {
        const result = BorderTreatmentSchema.parse({});
        expect(result.borderRadiusMd).toBe('0.5rem');
        expect(result.borderWidthThin).toBe('1px');
        expect(result.borderStyleDefault).toBe('solid');
      });

      it('accepts custom border dimensions', () => {
        const validPayload = {
          borderRadiusLg: '16px',
          borderWidthThick: '3px',
        };
        const result = BorderTreatmentSchema.safeParse(validPayload);
        expect(result.success).toBe(true);
      });

      it('rejects invalid border radius formats', () => {
        const invalidPayload = {
          borderRadiusSm: 'invalid_radius',
        };
        const result = BorderTreatmentSchema.safeParse(invalidPayload);
        expect(result.success).toBe(false);
      });
    });

    describe('BrandDimensionsSchema', () => {
      it('provides default values when empty object is passed', () => {
        const result = BrandDimensionsSchema.parse({});
        expect(result.logoWidth).toBe('120px');
        expect(result.heroHeight).toBe('400px');
        expect(result.watermarkOpacity).toBe('0.1');
      });

      it('accepts custom brand dimensions', () => {
        const validPayload = {
          logoWidth: '150px',
          heroHeight: '500px',
          watermarkOpacity: '0.25',
        };
        const result = BrandDimensionsSchema.safeParse(validPayload);
        expect(result.success).toBe(true);
      });

      it('rejects invalid dimension unit formats', () => {
        const invalidPayload = {
          logoWidth: '150notaunit',
        };
        const result = BrandDimensionsSchema.safeParse(invalidPayload);
        expect(result.success).toBe(false);
      });
    });
  });

  describe('Local URL Path Traversal Guards', () => {
    const baseConfigPayload = {
      venueName: 'Venue',
      venueAddress: '123 St',
      venueCity: 'City',
      venueState: 'ST',
      venueZip: '12345',
      latitude: 0,
      longitude: 0,
      storyText: 'Story',
      venueDescription: 'Desc',
      travelAdvice: 'Advice',
      heroTitle: 'Hero',
      heroSubtitle: 'Sub',
      seoTitle: 'SEO',
      seoDescription: 'Desc',
      faviconUrl: '/assets/favicon.png',
      ogImageUrl: '/images/placeholder.png',
      seoKeywords: '',
      baseUrl: 'https://example.com',
      weddingDate: '2026-12-31',
    };

    it('rejects parent traversal, encoded traversal, double slashes, backslashes, and null bytes in RawUpdateAppConfigSchema URL fields', () => {
      const unsafeLocalUrls = [
        '/../canary-outside-public.svg',
        '/%2e%2e/canary-outside-public.svg',
        '/%252e%252e/canary-outside-public.svg',
        '//evil.example.com/og.svg',
        '/uploads//cover.jpg',
        '/uploads\\cover.jpg',
        '/uploads/%5ccover.jpg',
        '/uploads/cover.jpg\0.png',
        '/uploads/cover.jpg%00.png',
      ];

      const urlFields = [
        'faviconUrl',
        'ogImageUrl',
        'brandLogoUrl',
        'heroImageUrl',
        'brandWatermarkUrl',
        'badgeGraphicUrl',
      ] as const;

      for (const field of urlFields) {
        for (const badUrl of unsafeLocalUrls) {
          const res = RawUpdateAppConfigSchema.safeParse({
            ...baseConfigPayload,
            [field]: badUrl,
          });
          expect(res.success).toBe(false);
        }
      }

      const validRes = RawUpdateAppConfigSchema.safeParse({
        ...baseConfigPayload,
        ogImageUrl: '/uploads/cover.jpg',
        faviconUrl: '/assets/favicon.png',
      });
      expect(validRes.success).toBe(true);
    });

    it('rejects Photo nodes with traversal or percent-encoded traversal URLs in ContentNodeSchema and ContentNodeAdminService', async () => {
      const adminService = new ContentNodeAdminService();

      for (const badUrl of [
        '/../canary-outside-public.txt',
        '/%2e%2e/canary-outside-public.txt',
        '//evil.example.com/photo.jpg',
        '/uploads\\photo.jpg',
        '/uploads/photo.jpg\0',
      ]) {
        const nodePayload = {
          id: 'photo-bad',
          type: 'Photo',
          tags: ['gallery'],
          data: { url: badUrl, status: 'PENDING', isVisible: false },
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        expect(ContentNodeSchema.safeParse(nodePayload).success).toBe(false);

        await expect(
          adminService['validate']({
            type: 'Photo',
            tags: ['gallery'],
            data: { url: badUrl, status: 'PENDING', isVisible: false },
          })
        ).rejects.toThrow(/Validation Error/);
      }

      await expect(
        adminService['validate']({
          type: 'Photo',
          tags: ['gallery'],
          data: { url: '/uploads/photos/valid.jpg', status: 'PENDING', isVisible: false },
        })
      ).resolves.not.toThrow();
    });
  });

  describe('isPrivateContentNode', () => {
    it('returns true for boolean true and case-insensitive "true" strings', () => {
      expect(isPrivateContentNode({ data: { isPrivate: true } })).toBe(true);
      expect(isPrivateContentNode({ data: { isPrivate: 'true' } })).toBe(true);
      expect(isPrivateContentNode({ data: { isPrivate: 'TRUE' } })).toBe(true);
      expect(isPrivateContentNode({ data: { isPrivate: ' True ' } })).toBe(true);
    });

    it('returns false for boolean false, "false" strings, missing fields, and non-object data', () => {
      expect(isPrivateContentNode({ data: { isPrivate: false } })).toBe(false);
      expect(isPrivateContentNode({ data: { isPrivate: 'false' } })).toBe(false);
      expect(isPrivateContentNode({ data: { isPrivate: 'FALSE' } })).toBe(false);
      expect(isPrivateContentNode({ data: { isPrivate: '' } })).toBe(false);
      expect(isPrivateContentNode({ data: {} })).toBe(false);
      expect(isPrivateContentNode({ data: null })).toBe(false);
      expect(isPrivateContentNode({ data: ['true'] })).toBe(false);
      expect(isPrivateContentNode(null)).toBe(false);
      expect(isPrivateContentNode(undefined)).toBe(false);
    });
  });

  describe('URL, CSS Token, and Snapshot Hardening', () => {
    it('restricts baseUrl in RawUpdateAppConfigSchema and AppConfigSchema to empty string, http:, or https: origins', () => {
      for (const allowedUrl of [
        '',
        'http://localhost:3000',
        'https://wedding.example.com',
        'https://wedding.example.com/celebration',
      ]) {
        expect(
          RawUpdateAppConfigSchema.shape.baseUrl.safeParse(allowedUrl).success,
        ).toBe(true);
        expect(
          AppConfigSchema.shape.baseUrl.safeParse(allowedUrl).success,
        ).toBe(true);
      }

      for (const disallowedUrl of [
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'vbscript:msgbox(1)',
        'ftp://files.example.com',
        'mailto:couple@example.com',
        'tel:+15551234567',
        '//evil.example.com',
        '/relative/path',
        ' https://wedding.example.com ',
      ]) {
        expect(
          RawUpdateAppConfigSchema.shape.baseUrl.safeParse(disallowedUrl)
            .success,
        ).toBe(false);
        expect(
          AppConfigSchema.shape.baseUrl.safeParse(disallowedUrl).success,
        ).toBe(false);
      }
    });

    it('rejects url(, @import, expression(, and backslashes in isValidCssTokenValue and ThemeTokensSchema', () => {
      for (const safeValue of [
        '#B91C1C',
        'rgba(15, 23, 42, 0.72)',
        'linear-gradient(135deg, #fff, #000)',
        '0 10px 25px -5px rgba(0, 0, 0, 0.1)',
        'var(--custom-url-hint)',
        '0.75rem',
      ]) {
        expect(isValidCssTokenValue(safeValue)).toBe(true);
        expect(
          ThemeTokensSchema.safeParse({ '--card-bg': safeValue }).success,
        ).toBe(true);
      }

      for (const unsafeValue of [
        'url(https://evil.example/exfil.png)',
        'URL ("https://evil.example/exfil.png")',
        '#fff url(https://evil.example/bg.svg)',
        'image-set(url("x.png") 1x)',
        '@import "https://evil.example/inject.css"',
        '@IMPORT url(https://evil.example/inject.css)',
        'expression(alert(1))',
        'width:expression(alert(1))',
        '\\75\\72\\6c(https://evil.example/escaped)',
        'Inter\\27, sans-serif',
      ]) {
        expect(isValidCssTokenValue(unsafeValue)).toBe(false);
        expect(
          ThemeTokensSchema.safeParse({ '--card-bg': unsafeValue }).success,
        ).toBe(false);
      }
    });

    it('sanitizes unsafe URLs, colors, presets, layout tokens, and CSS tokens in translateAppConfigSnapshot', () => {
      const translated = translateAppConfigSnapshot(
        {
          baseUrl: 'javascript:alert(1)',
          photoAlbumUrl: 'ftp://evil.example/photos',
          contactEmail: 'not-an-email',
          faviconUrl: 'javascript:alert(1)',
          ogImageUrl: '//evil.example/og.png',
          brandLogoUrl: 'data:text/html,<script>alert(1)</script>',
          colorPrimary: 'red; background: url(x)',
          themePreset: 'unknown-preset',
          layoutContainerMaxWidth: '100px; color: red',
          themeTokens: {
            '--btn-radius': '0.75rem',
            '--card-bg': 'url(https://evil.example/bg.png)',
            '--bad-expr': 'expression(alert(1))',
            '--bad-slash': '\\75\\72\\6c(x)',
            invalidKey: '12px',
          },
        },
        'global',
      );

      expect(translated).not.toBeNull();
      expect(translated!.update).toMatchObject({
        baseUrl: '',
        photoAlbumUrl: '',
        contactEmail: '',
        faviconUrl: '/assets/favicon.png',
        ogImageUrl: '/images/placeholder.png',
        brandLogoUrl: null,
        colorPrimary: '#B91C1C',
        themePreset: 'classic',
        layoutContainerMaxWidth: '64rem',
        themeTokens: {
          '--btn-radius': '0.75rem',
        },
      });
    });

    it('normalizes date-only strings, explicit ceremonyTime, and legacy T00:00:00.000Z timestamps in UpdateAppConfigSchema, CreateAppConfigProfileSchema, and translateAppConfigSnapshot', () => {
      const baseUpdateInput = {
        partner1Name: 'Maya',
        partner2Name: 'Liam',
        weddingDate: '2027-06-20',
        ceremonyTime: '16:00',
        timezone: 'America/Chicago',
        baseUrl: 'https://mayaliam.example.com',
        venueName: 'Grand Hall',
        venueAddress: '100 Main St',
        venueCity: 'Chicago',
        venueState: 'IL',
        venueZip: '60601',
        latitude: 41.88,
        longitude: -87.63,
        storyText: 'Story',
        venueDescription: 'Venue',
        travelAdvice: 'Travel',
        heroTitle: 'Maya & Liam',
        heroSubtitle: 'Welcome',
        seoTitle: 'Wedding',
        seoDescription: 'Desc',
        faviconUrl: '/assets/favicon.png',
        ogImageUrl: '/images/placeholder.png',
        seoKeywords: 'wedding',
        colorPrimary: '#B91C1C',
        colorSecondary: '#B45309',
        showCountdown: true,
        showAddToCalendar: true,
        rsvpOpen: true,
      };

      const chicagoParsed = UpdateAppConfigSchema.safeParse(baseUpdateInput);
      expect(chicagoParsed.success).toBe(true);
      if (chicagoParsed.success) {
        expect(chicagoParsed.data.weddingDate.toISOString()).toBe('2027-06-20T21:00:00.000Z');
      }

      const laEveningParsed = UpdateAppConfigSchema.safeParse({
        ...baseUpdateInput,
        weddingDate: '2027-06-20',
        ceremonyTime: '19:30',
        timezone: 'America/Los_Angeles',
      });
      expect(laEveningParsed.success).toBe(true);
      if (laEveningParsed.success) {
        expect(laEveningParsed.data.weddingDate.toISOString()).toBe('2027-06-21T02:30:00.000Z');
      }

      const legacyProfile = CreateAppConfigProfileSchema.safeParse({
        weddingDate: '2027-06-20T00:00:00.000Z',
        timezone: 'America/Los_Angeles',
      });
      expect(legacyProfile.success).toBe(true);
      if (legacyProfile.success) {
        expect(legacyProfile.data.weddingDate.toISOString()).toBe('2027-06-20T23:00:00.000Z');
      }

      const healedSnapshot = translateAppConfigSnapshot(
        {
          weddingDate: '2027-06-20T00:00:00.000Z',
          timezone: 'America/Chicago',
        },
        'global',
      );
      expect((healedSnapshot!.update.weddingDate as Date).toISOString()).toBe(
        '2027-06-20T21:00:00.000Z',
      );
    });
  });

  describe('Twilio Account SID validation in AppConfig schemas', () => {
    const VALID_SID = `AC${'0123456789abcdef'.repeat(2)}`;
    const MALFORMED_SIDS = [
      '../Accounts/other',
      `AC${'0'.repeat(30)}/extra`,
      `AC${'0'.repeat(30)}?query=1`,
      `AC${'0'.repeat(30)}#frag`,
      `AC${'0'.repeat(31)}g`,
      'AC12345',
    ];

    const baseUpdateInput = {
      partner1Name: 'Maya',
      partner2Name: 'Liam',
      weddingDate: '2027-06-20',
      ceremonyTime: '16:00',
      timezone: 'America/Chicago',
      baseUrl: 'https://mayaliam.example.com',
      venueName: 'Grand Hall',
      venueAddress: '100 Main St',
      venueCity: 'Chicago',
      venueState: 'IL',
      venueZip: '60601',
      latitude: 41.88,
      longitude: -87.63,
      storyText: 'Story',
      venueDescription: 'Venue',
      travelAdvice: 'Travel',
      heroTitle: 'Maya & Liam',
      heroSubtitle: 'Welcome',
      seoTitle: 'Wedding',
      seoDescription: 'Desc',
      faviconUrl: '/assets/favicon.png',
      ogImageUrl: '/images/placeholder.png',
      seoKeywords: 'wedding',
      colorPrimary: '#B91C1C',
      colorSecondary: '#B45309',
      showCountdown: true,
      showAddToCalendar: true,
      rsvpOpen: true,
    };

    it('accepts valid, trimmed, empty, null, and undefined twilioAccountSid in UpdateAppConfigSchema', () => {
      for (const [input, expected] of [
        ['', ''],
        [null, null],
        [undefined, ''],
      ] as const) {
        const parsed = UpdateAppConfigSchema.safeParse({
          ...baseUpdateInput,
          twilioAccountSid: input,
        });
        expect(parsed.success).toBe(true);
        if (parsed.success) {
          expect(parsed.data.twilioAccountSid).toBe(expected);
        }
      }

      const validParsed = UpdateAppConfigSchema.safeParse({
        ...baseUpdateInput,
        twilioAccountSid: `  ${VALID_SID}  `,
      });
      expect(validParsed.success).toBe(true);
      if (validParsed.success) {
        expect(validParsed.data.twilioAccountSid).toBe(VALID_SID);
      }
    });

    it('rejects malformed twilioAccountSid values in UpdateAppConfigSchema', () => {
      for (const invalidSid of MALFORMED_SIDS) {
        const parsed = UpdateAppConfigSchema.safeParse({
          ...baseUpdateInput,
          twilioAccountSid: invalidSid,
        });
        expect(parsed.success).toBe(false);
      }
    });

    it('keeps read-time AppConfigSchema permissive for legacy database rows with malformed twilioAccountSid', () => {
      const legacyParsed = AppConfigSchema.safeParse({
        ...baseUpdateInput,
        id: 'global',
        weddingDate: new Date('2027-06-20T21:00:00.000Z'),
        features: [],
        createdAt: new Date(),
        updatedAt: new Date(),
        twilioAccountSid: 'AC_LEGACY_SHORT',
      });
      expect(legacyParsed.success).toBe(true);
      if (legacyParsed.success) {
        expect(legacyParsed.data.twilioAccountSid).toBe('AC_LEGACY_SHORT');
      }
    });
  });
});
