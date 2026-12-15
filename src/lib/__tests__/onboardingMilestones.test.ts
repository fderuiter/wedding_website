import {
  evaluateOnboardingMilestones,
  isNonSampleVisibleFaqRecord,
  isScheduleContentNodeRecord,
  type EvaluateOnboardingMilestonesInput,
} from '@/lib/onboardingMilestones';

function createBaseInput(
  overrides: Partial<EvaluateOnboardingMilestonesInput> = {},
): EvaluateOnboardingMilestonesInput {
  return {
    config: {
      partner1Name: 'Taylor',
      partner2Name: 'Jordan',
      baseUrl: 'https://taylorandjordan.example.org',
      weddingDate: '2027-06-20T16:00:00.000Z',
      venueName: 'The Botanical Conservatory',
      venueCity: 'Austin',
      venueState: 'TX',
      storyText: 'We met at a neighborhood coffee shop in 2020 and got engaged under the oaks.',
      modules: { registry: true },
    },
    isSiteInitialized: true,
    guestCount: 5,
    registryItemCount: 2,
    externalRegistryCount: 0,
    seatingCount: 3,
    publicSubEventCount: 1,
    candidateContentNodes: [
      {
        type: 'FAQ',
        tags: ['FAQ'],
        data: {
          question: 'What is the dress code?',
          answer: 'Cocktail attire.',
          isVisible: true,
          isSample: false,
        },
      },
    ],
    ...overrides,
  };
}

describe('onboardingMilestones', () => {
  describe('isScheduleContentNodeRecord', () => {
    it('excludes sample and private records for both boolean and string "true" flags', () => {
      expect(
        isScheduleContentNodeRecord({
          type: 'Schedule',
          data: { isSample: true },
        }),
      ).toBe(false);
      expect(
        isScheduleContentNodeRecord({
          type: 'Schedule',
          data: { isSample: 'true' },
        }),
      ).toBe(false);
      expect(
        isScheduleContentNodeRecord({
          type: 'Schedule',
          data: { isPrivate: true },
        }),
      ).toBe(false);
      expect(
        isScheduleContentNodeRecord({
          type: 'Schedule',
          data: { isPrivate: 'true' },
        }),
      ).toBe(false);
    });

    it('matches Schedule type, Schedule/schedule tags, startTime, and Logistics with ceremonyTitle', () => {
      expect(
        isScheduleContentNodeRecord({
          type: 'Schedule',
          data: { isSample: 'false', isPrivate: 'false' },
        }),
      ).toBe(true);
      expect(
        isScheduleContentNodeRecord({
          type: 'Custom',
          tags: ['schedule'],
          data: {},
        }),
      ).toBe(true);
      expect(
        isScheduleContentNodeRecord({
          type: 'Custom',
          tags: [],
          data: { startTime: ' 4:00 PM ' },
        }),
      ).toBe(true);
      expect(
        isScheduleContentNodeRecord({
          type: 'Logistics',
          data: { ceremonyTitle: 'Garden Ceremony' },
        }),
      ).toBe(true);
      expect(
        isScheduleContentNodeRecord({
          type: 'Logistics',
          data: { ceremonyTitle: '   ' },
        }),
      ).toBe(false);
    });
  });

  describe('isNonSampleVisibleFaqRecord', () => {
    it('handles boolean and string "true"/"false" flags for isSample and isVisible', () => {
      expect(
        isNonSampleVisibleFaqRecord({
          type: 'FAQ',
          data: {
            question: 'Can I bring kids?',
            answer: 'Yes!',
            isSample: 'true',
            isVisible: 'true',
          },
        }),
      ).toBe(false);
      expect(
        isNonSampleVisibleFaqRecord({
          type: 'FAQ',
          data: {
            question: 'Can I bring kids?',
            answer: 'Yes!',
            isSample: 'false',
            isVisible: 'false',
          },
        }),
      ).toBe(false);
      expect(
        isNonSampleVisibleFaqRecord({
          type: 'FAQ',
          data: {
            question: 'Can I bring kids?',
            answer: 'Yes!',
            isSample: false,
            isVisible: false,
          },
        }),
      ).toBe(false);
      expect(
        isNonSampleVisibleFaqRecord({
          type: 'FAQ',
          data: {
            question: 'Can I bring kids?',
            answer: 'Yes!',
            isSample: 'false',
            isVisible: 'true',
          },
        }),
      ).toBe(true);
    });

    it('rejects whitespace-only question or answer fields and non-FAQ types', () => {
      expect(
        isNonSampleVisibleFaqRecord({
          type: 'FAQ',
          data: { question: '   ', answer: 'Valid answer', isVisible: true },
        }),
      ).toBe(false);
      expect(
        isNonSampleVisibleFaqRecord({
          type: 'FAQ',
          data: { question: 'Valid question?', answer: '\t\n  ', isVisible: true },
        }),
      ).toBe(false);
      expect(
        isNonSampleVisibleFaqRecord({
          type: 'Schedule',
          data: { question: 'Valid?', answer: 'Yes' },
        }),
      ).toBe(false);
      expect(
        isNonSampleVisibleFaqRecord({
          data: { question: '  Valid?  ', answer: '  Yes  ' },
        }),
      ).toBe(true);
    });
  });

  describe('evaluateOnboardingMilestones', () => {
    it('supports legacy brideName and groomName fallbacks when partner1Name/partner2Name are empty', () => {
      const result = evaluateOnboardingMilestones(
        createBaseInput({
          config: {
            partner1Name: '',
            partner2Name: '',
            brideName: 'Alex',
            groomName: 'Sam',
            baseUrl: 'https://alexandsam.example.org',
            weddingDate: '2027-09-12T16:00:00.000Z',
            venueName: 'The Botanical Conservatory',
            venueCity: 'Austin',
            venueState: 'TX',
            storyText: 'Custom story for Alex and Sam.',
          },
        }),
      );

      const weddingDetails = result.milestones.find((m) => m.id === 'wedding-details');
      expect(weddingDetails?.completed).toBe(true);
      expect(result.allComplete).toBe(true);
      expect(result.completedCount).toBe(7);
      expect(result.pendingCount).toBe(0);
      expect(result.totalCount).toBe(7);
    });

    it('marks wedding-details incomplete when isSiteInitialized is false or weddingDate is invalid', () => {
      const uninitialized = evaluateOnboardingMilestones(
        createBaseInput({ isSiteInitialized: false }),
      );
      expect(
        uninitialized.milestones.find((m) => m.id === 'wedding-details')?.completed,
      ).toBe(false);

      const invalidDate = evaluateOnboardingMilestones(
        createBaseInput({
          config: {
            ...createBaseInput().config,
            weddingDate: 'not-a-date',
          },
        }),
      );
      expect(
        invalidDate.milestones.find((m) => m.id === 'wedding-details')?.completed,
      ).toBe(false);
    });

    it('marks faq-setup incomplete when FAQs have string "true"/"false" exclusions or whitespace-only fields', () => {
      const result = evaluateOnboardingMilestones(
        createBaseInput({
          candidateContentNodes: [
            {
              type: 'FAQ',
              data: {
                question: 'Sample?',
                answer: 'Yes',
                isSample: 'true',
                isVisible: 'true',
              },
            },
            {
              type: 'FAQ',
              data: {
                question: 'Hidden?',
                answer: 'Yes',
                isSample: 'false',
                isVisible: 'false',
              },
            },
            {
              type: 'FAQ',
              data: {
                question: '   ',
                answer: 'Trimmed empty question',
                isVisible: true,
              },
            },
            {
              type: 'FAQ',
              data: {
                question: 'Trimmed empty answer?',
                answer: '   ',
                isVisible: true,
              },
            },
          ],
        }),
      );

      const faq = result.milestones.find((m) => m.id === 'faq-setup');
      expect(faq?.completed).toBe(false);
      expect(faq?.actionLabel).toBe('Add Starter FAQs');
      expect(result.completedCount).toBe(6);
      expect(result.pendingCount).toBe(1);
      expect(result.allComplete).toBe(false);
    });

    it('omits registry milestone and recalculates rollup totals when registry module is disabled', () => {
      const result = evaluateOnboardingMilestones(
        createBaseInput({
          config: {
            ...createBaseInput().config,
            modules: { registry: false },
          },
          registryItemCount: 0,
          externalRegistryCount: 0,
        }),
      );

      expect(result.milestones.map((m) => m.id)).toEqual([
        'wedding-details',
        'venue-details',
        'story-and-schedule',
        'guest-list',
        'seating-layout',
        'faq-setup',
      ]);
      expect(result.totalCount).toBe(6);
      expect(result.completedCount).toBe(6);
      expect(result.pendingCount).toBe(0);
      expect(result.allComplete).toBe(true);
    });

    it('completes registry milestone when only external registries exist and routes story-and-schedule CTA appropriately', () => {
      const result = evaluateOnboardingMilestones(
        createBaseInput({
          registryItemCount: 0,
          externalRegistryCount: 1,
          publicSubEventCount: 0,
          candidateContentNodes: [],
        }),
      );

      const registry = result.milestones.find((m) => m.id === 'registry');
      expect(registry?.completed).toBe(true);

      const storyAndSchedule = result.milestones.find(
        (m) => m.id === 'story-and-schedule',
      );
      expect(storyAndSchedule?.completed).toBe(false);
      expect(storyAndSchedule?.href).toBe('/admin/dashboard/sub-events');
      expect(storyAndSchedule?.actionLabel).toBe('Add Schedule Event');
    });
  });
});
