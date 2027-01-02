import { prisma } from '@/lib/prisma';
import { getAppConfig } from '@/lib/config';
import { BroadcastService } from '../service';
import { MultiChannelMessagingProvider } from '../providers';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invitationCode: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    broadcastMessage: {
      create: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
    },
    broadcastRecipient: {
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
      findMany: jest.fn(),
      groupBy: jest.fn(),
    },
  },
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({
    weddingDate: new Date('2026-10-25'),
    venueName: 'Grand Hall',
    emailProvider: 'none',
    broadcastBatchSize: 50,
    broadcastBatchDelayMs: 0,
  }),
}));

describe('BroadcastService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('resolveTargetGuests', () => {
    it('queries invitation codes with selectedIds filter', async () => {
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
        { id: '1', guestName: 'Alice' },
      ]);

      const res = await BroadcastService.resolveTargetGuests({ selectedIds: ['1'] });
      expect(prisma.invitationCode.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['1'] }, isSample: false },
        select: expect.objectContaining({
          id: true,
          code: true,
          guestName: true,
          householdName: true,
          email: true,
          extraFields: true,
          partyTags: true,
          isSample: true,
        }),
      });
      expect(res).toHaveLength(1);
    });

    it('queries invitation codes with partyTags filter', async () => {
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
        { id: '2', guestName: 'Bob', partyTags: ['VIP'] },
      ]);

      await BroadcastService.resolveTargetGuests({ partyTags: ['VIP'] });
      expect(prisma.invitationCode.findMany).toHaveBeenCalledWith({
        where: {
          partyTags: { hasSome: ['VIP'] },
          isSample: false,
          NOT: { partyTags: { has: 'address-collection' } },
        },
        select: expect.objectContaining({
          id: true,
          code: true,
          guestName: true,
          partyTags: true,
          isSample: true,
        }),
      });
    });

    it('excludes isSample: true records in live server mode while preserving them when STATIC_EXPORT=true', async () => {
      const mixedSampleAndLive = [
        { id: 'live-1', guestName: 'Real Guest', email: 'real@example.com', isSample: false },
        { id: 'sample-1', guestName: 'Sample Guest', email: 'sample@example.com', isSample: true },
      ];
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(mixedSampleAndLive);

      const originalStaticExport = process.env.STATIC_EXPORT;
      try {
        delete process.env.STATIC_EXPORT;
        const unfilteredLive = await BroadcastService.resolveTargetGuests();
        expect(unfilteredLive.map((g) => g.id)).toEqual(['live-1']);

        const filteredLive = await BroadcastService.resolveTargetGuests({
          selectedIds: ['live-1', 'sample-1'],
        });
        expect(filteredLive.map((g) => g.id)).toEqual(['live-1']);

        process.env.STATIC_EXPORT = 'true';
        const showcaseUnfiltered = await BroadcastService.resolveTargetGuests();
        expect(showcaseUnfiltered.map((g) => g.id)).toEqual(['live-1', 'sample-1']);

        const showcaseFiltered = await BroadcastService.resolveTargetGuests({
          selectedIds: ['live-1', 'sample-1'],
        });
        expect(showcaseFiltered.map((g) => g.id)).toEqual(['live-1', 'sample-1']);
      } finally {
        if (originalStaticExport === undefined) {
          delete process.env.STATIC_EXPORT;
        } else {
          process.env.STATIC_EXPORT = originalStaticExport;
        }
      }
    });

    describe('attendance status filtering via domain utility', () => {
      const mockGuestList = [
        // Attending guests
        { id: 'g1', guestName: 'Alice Attending', used: true, extraFields: null },
        { id: 'g2', guestName: 'Bob Confirmed', used: false, extraFields: { attendanceStatus: 'attending' } },
        { id: 'g3', guestName: 'Charlie Yes', used: true, extraFields: { rsvpStatus: 'yes' } },
        // Declined guests
        { id: 'g4', guestName: 'David Declined', used: false, extraFields: { attendanceStatus: 'declined' } },
        { id: 'g5', guestName: 'Eve No', used: false, extraFields: { rsvp: 'no' } },
        { id: 'g6', guestName: 'Frank Rejected', used: true, extraFields: { attendanceStatus: false } },
        // Pending guests
        { id: 'g7', guestName: 'Grace Pending Unused', used: false, extraFields: null },
        { id: 'g8', guestName: 'Heidi Explicit Pending', used: false, extraFields: { status: 'pending' } },
      ];

      beforeEach(() => {
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(mockGuestList);
      });

      it('excludes declined and attending guests when filtering by pending status', async () => {
        const res = await BroadcastService.resolveTargetGuests({ attendanceStatus: 'pending' });

        expect(prisma.invitationCode.findMany).toHaveBeenCalledWith({
          where: {
            isSample: false,
            NOT: { partyTags: { has: 'address-collection' } },
          },
          select: expect.objectContaining({
            id: true,
            used: true,
            extraFields: true,
            partyTags: true,
            isSample: true,
          }),
        });
        const ids = res.map((g) => g.id);
        expect(ids).toEqual(['g7', 'g8']);
        expect(res.every((g) => ['Grace Pending Unused', 'Heidi Explicit Pending'].includes(g.guestName))).toBe(true);
        // Explicitly verify zero declined guests are returned
        expect(res.some((g) => ['David Declined', 'Eve No', 'Frank Rejected'].includes(g.guestName))).toBe(false);
      });

      it('excludes pending and attending guests when filtering by declined status', async () => {
        const res = await BroadcastService.resolveTargetGuests({ attendanceStatus: 'declined' });

        const ids = res.map((g) => g.id);
        expect(ids).toEqual(['g4', 'g5', 'g6']);
        expect(res.every((g) => ['David Declined', 'Eve No', 'Frank Rejected'].includes(g.guestName))).toBe(true);
        // Explicitly verify zero pending guests are returned
        expect(res.some((g) => ['Grace Pending Unused', 'Heidi Explicit Pending'].includes(g.guestName))).toBe(false);
      });

      it('returns attending guests when filtering by attending status', async () => {
        const res = await BroadcastService.resolveTargetGuests({ attendanceStatus: 'attending' });

        const ids = res.map((g) => g.id);
        expect(ids).toEqual(['g1', 'g2', 'g3']);
        expect(res.every((g) => ['Alice Attending', 'Bob Confirmed', 'Charlie Yes'].includes(g.guestName))).toBe(true);
        expect(res.some((g) => ['David Declined', 'Grace Pending Unused'].includes(g.guestName))).toBe(false);
      });

      it('returns all guests without attendance filtering when attendanceStatus is all', async () => {
        const res = await BroadcastService.resolveTargetGuests({ attendanceStatus: 'all' });
        expect(res).toHaveLength(mockGuestList.length);
      });

      it('returns all guests when filters is undefined', async () => {
        const res = await BroadcastService.resolveTargetGuests();
        expect(res).toHaveLength(mockGuestList.length);
      });

      it('filters attendance within selectedIds when both are supplied', async () => {
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
          { id: 'g4', guestName: 'David Declined', used: false, extraFields: { attendanceStatus: 'declined' } },
          { id: 'g7', guestName: 'Grace Pending Unused', used: false, extraFields: null },
        ]);

        const res = await BroadcastService.resolveTargetGuests({
          selectedIds: ['g4', 'g7'],
          attendanceStatus: 'pending',
        });

        expect(prisma.invitationCode.findMany).toHaveBeenCalledWith({
          where: { id: { in: ['g4', 'g7'] }, isSample: false },
          select: expect.objectContaining({
            id: true,
            used: true,
            extraFields: true,
          }),
        });
        expect(res).toHaveLength(1);
        expect(res[0].id).toBe('g7');
      });

      it('partitions 200 wedding guests in under 10 milliseconds', async () => {
        const largeGuestList = Array.from({ length: 200 }, (_, i) => {
          if (i % 3 === 0) {
            return { id: `id-${i}`, guestName: `Guest ${i}`, used: true, extraFields: null };
          }
          if (i % 3 === 1) {
            return { id: `id-${i}`, guestName: `Guest ${i}`, used: false, extraFields: { attendanceStatus: 'declined' } };
          }
          return { id: `id-${i}`, guestName: `Guest ${i}`, used: false, extraFields: null };
        });

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(largeGuestList);

        const start = performance.now();
        const pending = await BroadcastService.resolveTargetGuests({ attendanceStatus: 'pending' });
        const declined = await BroadcastService.resolveTargetGuests({ attendanceStatus: 'declined' });
        const attending = await BroadcastService.resolveTargetGuests({ attendanceStatus: 'attending' });
        const elapsed = performance.now() - start;

        expect(pending.length + declined.length + attending.length).toBe(200);
        expect(elapsed).toBeLessThan(10);
      });
    });

    describe('public address-collection isolation', () => {
      const mixedGuestList = [
        { id: 'invited-1', guestName: 'Invited Alice', partyTags: ['VIP'] },
        { id: 'invited-2', guestName: 'Invited Bob', partyTags: [] },
        { id: 'public-1', guestName: 'Public Respondent', partyTags: ['address-collection'] },
        { id: 'public-2', guestName: 'Tagged Public Respondent', partyTags: ['VIP', 'address-collection'] },
      ];

      beforeEach(() => {
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(mixedGuestList);
      });

      it('excludes address-collection records by default when filters are omitted or empty', async () => {
        const resNoFilters = await BroadcastService.resolveTargetGuests();
        expect(resNoFilters.map((g) => g.id)).toEqual(['invited-1', 'invited-2']);

        const resEmptyFilters = await BroadcastService.resolveTargetGuests({});
        expect(resEmptyFilters.map((g) => g.id)).toEqual(['invited-1', 'invited-2']);
      });

      it('excludes address-collection records when filtering by other partyTags or searchQuery', async () => {
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
          mixedGuestList[0],
          mixedGuestList[3],
        ]);
        const resVip = await BroadcastService.resolveTargetGuests({ partyTags: ['VIP'] });
        expect(resVip.map((g) => g.id)).toEqual(['invited-1']);

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
          mixedGuestList[2],
          mixedGuestList[3],
        ]);
        const resSearch = await BroadcastService.resolveTargetGuests({ searchQuery: 'Respondent' });
        expect(resSearch).toEqual([]);
      });

      it('includes address-collection records when targetFilters.partyTags includes address-collection', async () => {
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
          mixedGuestList[2],
          mixedGuestList[3],
        ]);

        const res = await BroadcastService.resolveTargetGuests({
          partyTags: ['address-collection'],
        });
        expect(res.map((g) => g.id)).toEqual(['public-1', 'public-2']);
      });

      it('includes address-collection records when targetFilters.selectedIds explicitly names them', async () => {
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
          mixedGuestList[0],
          mixedGuestList[2],
        ]);

        const res = await BroadcastService.resolveTargetGuests({
          selectedIds: ['invited-1', 'public-1'],
        });
        expect(res.map((g) => g.id)).toEqual(['invited-1', 'public-1']);
      });
    });

    describe('all seven guest list filters parity', () => {
      const comprehensiveGuests = [
        {
          id: 'match-1',
          guestName: 'Elena Gilbert',
          code: 'ELENA1',
          email: 'elena@example.com',
          used: false,
          addressLine1: '',
          city: '',
          state: '',
          zipCode: '',
          dietaryNotes: 'Gluten-free',
          partyGroup: 'Bride',
          partyTags: ['Bridal Party', 'Out of Town'],
          plusOneFirstName: 'Stefan',
          plusOneLastName: 'Salvatore',
          extraFields: { attendanceStatus: 'pending', phone: '+15552223333' },
        },
        {
          id: 'nonmatch-redeemed',
          guestName: 'Elena Redeemed',
          code: 'ELENA2',
          email: 'elena2@example.com',
          used: true,
          addressLine1: '',
          city: '',
          state: '',
          zipCode: '',
          dietaryNotes: 'Gluten-free',
          partyGroup: 'Bride',
          partyTags: ['Bridal Party'],
          plusOneFirstName: 'Stefan',
          extraFields: { attendanceStatus: 'pending' },
        },
        {
          id: 'nonmatch-complete-addr',
          guestName: 'Elena CompleteAddr',
          code: 'ELENA3',
          email: 'elena3@example.com',
          used: false,
          addressLine1: '100 Oak Rd',
          city: 'Mystic Falls',
          state: 'VA',
          zipCode: '22901',
          dietaryNotes: 'Gluten-free',
          partyGroup: 'Bride',
          partyTags: ['Bridal Party'],
          plusOneFirstName: 'Stefan',
          extraFields: { attendanceStatus: 'pending' },
        },
        {
          id: 'nonmatch-dietary',
          guestName: 'Elena Vegan',
          code: 'ELENA4',
          email: 'elena4@example.com',
          used: false,
          addressLine1: '',
          city: '',
          state: '',
          zipCode: '',
          dietaryNotes: 'Vegan',
          partyGroup: 'Bride',
          partyTags: ['Bridal Party'],
          plusOneFirstName: 'Stefan',
          extraFields: { attendanceStatus: 'pending' },
        },
        {
          id: 'nonmatch-group',
          guestName: 'Elena GroomSide',
          code: 'ELENA5',
          email: 'elena5@example.com',
          used: false,
          addressLine1: '',
          city: '',
          state: '',
          zipCode: '',
          dietaryNotes: 'Gluten-free',
          partyGroup: 'Groom',
          partyTags: ['Bridal Party'],
          plusOneFirstName: 'Stefan',
          extraFields: { attendanceStatus: 'pending' },
        },
        {
          id: 'public-addr-col',
          guestName: 'Elena Public',
          code: 'ELENA6',
          email: 'elena6@example.com',
          used: false,
          addressLine1: '',
          city: '',
          state: '',
          zipCode: '',
          dietaryNotes: 'Gluten-free',
          partyGroup: 'Bride',
          partyTags: ['Bridal Party', 'address-collection'],
          plusOneFirstName: 'Stefan',
          extraFields: { attendanceStatus: 'pending' },
        },
      ];

      it('evaluates status, addressStatus, attendanceStatus, dietaryCategory, partyGroup, partyTags, and searchQuery simultaneously', async () => {
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(comprehensiveGuests);

        const res = await BroadcastService.resolveTargetGuests({
          searchQuery: 'Stefan',
          status: 'unused',
          addressStatus: 'missing',
          attendanceStatus: 'pending',
          dietaryCategory: 'gluten-free',
          partyGroup: 'Bride',
          partyTags: ['Bridal Party'],
        });

        expect(prisma.invitationCode.findMany).toHaveBeenCalledWith({
          where: {
            partyTags: { hasSome: ['Bridal Party'] },
            used: false,
            partyGroup: 'Bride',
            isSample: false,
            NOT: { partyTags: { has: 'address-collection' } },
          },
          select: expect.objectContaining({
            id: true,
            used: true,
            partyGroup: true,
            addressLine1: true,
            dietaryNotes: true,
            plusOneFirstName: true,
          }),
        });
        expect(res.map((g) => g.id)).toEqual(['match-1']);
      });
    });
  });

  describe('renderPreview', () => {
    it('renders preview with sample guest details', async () => {
      (prisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
        id: '1',
        guestName: 'Charlie',
        code: 'CHARLIE2026',
        householdName: 'Charlie Family',
        email: 'charlie@example.com',
      });

      const preview = await BroadcastService.renderPreview({
        channel: 'EMAIL',
        subject: 'Hello {{guestName}}',
        body: 'Welcome to {{venueName}}, {{guestName}}! Your code is {{code}}.',
        sampleGuestId: '1',
      });

      expect(preview.subject).toBe('Hello Charlie');
      expect(preview.body).toBe('Welcome to Grand Hall, Charlie! Your code is CHARLIE2026.');
      expect(preview.destination).toBe('charlie@example.com');
    });

    it('displays sample recipient data matching the selected attendance status filter', async () => {
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
        // g1 is declined, g2 is pending
        { id: 'g1', guestName: 'Declined Guest', code: 'DEC1', email: 'dec@example.com', used: false, extraFields: { attendanceStatus: 'declined' } },
        { id: 'g2', guestName: 'Pending Guest', code: 'PEN1', email: 'pen@example.com', used: false, extraFields: null },
      ]);

      const preview = await BroadcastService.renderPreview({
        channel: 'EMAIL',
        subject: 'Reminder for {{guestName}}',
        body: 'Please RSVP {{guestName}} using {{code}}!',
        targetFilters: { attendanceStatus: 'pending' },
      });

      expect(preview.sampleGuestName).toBe('Pending Guest');
      expect(preview.subject).toBe('Reminder for Pending Guest');
      expect(preview.body).toContain('Pending Guest using PEN1');
      expect(preview.destination).toBe('pen@example.com');
    });

    it('returns unescaped preview body strings for both EMAIL and SMS while sanitizing CR/LF/<> in EMAIL subjects', async () => {
      (prisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
        id: 'canary-1',
        guestName: 'Sean O\'Connor\r\nInjected',
        code: 'CANARY1',
        householdName: '<i data-canary="household-html-marker">O\'Connor & Family</i>',
        email: 'oconnor@example.com',
        extraFields: { phone: '+15550001111' },
      });

      const emailPreview = await BroadcastService.renderPreview({
        channel: 'EMAIL',
        subject: 'Event update for {{guestName}} ({{householdName}})',
        body: 'Dear {{guestName}} ({{householdName}}), we can\'t wait & hope to see you!',
        sampleGuestId: 'canary-1',
      });

      expect(emailPreview.body).toBe(
        'Dear Sean O\'Connor\r\nInjected (<i data-canary="household-html-marker">O\'Connor & Family</i>), we can\'t wait & hope to see you!'
      );
      expect(emailPreview.body).not.toContain('&#39;');
      expect(emailPreview.body).not.toContain('&amp;');
      expect(emailPreview.subject).toBe(
        'Event update for Sean O\'ConnorInjected (i data-canary="household-html-marker"O\'Connor & Family/i)'
      );
      expect(emailPreview.subject).not.toMatch(/[\r\n<>]/);

      const smsPreview = await BroadcastService.renderPreview({
        channel: 'SMS',
        body: 'Hi {{householdName}}!',
        sampleGuestId: 'canary-1',
      });
      expect(smsPreview.body).toBe('Hi <i data-canary="household-html-marker">O\'Connor & Family</i>!');
    });

    it('includes matchedCount and missingContactCount when targetFilters are provided', async () => {
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
        { id: 'g1', guestName: 'Alice', code: 'A1', email: 'alice@example.com', used: false, extraFields: { phone: '+15551112222' } },
        { id: 'g2', guestName: 'Bob', code: 'B1', email: null, used: false, extraFields: {} },
      ]);

      const smsPreview = await BroadcastService.renderPreview({
        channel: 'SMS',
        body: 'Reminder for {{guestName}}',
        targetFilters: { status: 'unused' },
      });

      expect(smsPreview.matchedCount).toBe(2);
      expect(smsPreview.missingContactCount).toBe(1);
    });
  });

  describe('sendBroadcast', () => {
    it('creates message, creates recipients, dispatches, and returns updated broadcast', async () => {
      const mockGuests = [
        { id: 'g1', guestName: 'David', code: 'D123', email: 'david@example.com', householdName: 'David HH' },
      ];
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(mockGuests);
      (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
        id: 'bm1',
        status: 'SENDING',
      });
      (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValue({
        id: 'br1',
        broadcastId: 'bm1',
        destination: 'david@example.com',
        status: 'PENDING',
      });
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'bm1',
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
      });

      const result = await BroadcastService.sendBroadcast({
        channel: 'EMAIL',
        subject: 'Subject for {{guestName}}',
        body: 'Body for {{guestName}}',
        targetFilters: { selectedIds: ['g1'] },
      });

      expect(prisma.broadcastMessage.create).toHaveBeenCalled();
      expect(prisma.broadcastRecipient.create).toHaveBeenCalled();
      expect(result.status).toBe('SENT');
      expect(result.sentCount).toBe(1);
    });

    it('escapes HTML placeholders and sanitizes subjects during EMAIL dispatch while keeping SMS plain text', async () => {
      const mockGuests = [
        {
          id: 'g-html',
          guestName: '<b data-canary="guest-html-marker">O\'Connor</b>',
          code: 'OC2026',
          email: 'oconnor@example.com',
          householdName: "O'Connor & Family",
          extraFields: { phone: '+15551112222' },
        },
      ];
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(mockGuests);
      (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
        id: 'bm-escape',
        status: 'SENDING',
      });
      (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValue({
        id: 'br-escape',
        broadcastId: 'bm-escape',
        destination: 'oconnor@example.com',
        status: 'PENDING',
      });
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'bm-escape',
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
      });

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });
      const sendSmsSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendSms')
        .mockResolvedValue({ success: true });

      await BroadcastService.sendBroadcast({
        channel: 'EMAIL',
        subject: 'Update for {{guestName}} ({{householdName}})\r\nBcc: bad@example.invalid',
        body: '<p>Hello {{guestName}} of {{householdName}}</p>',
        targetFilters: { selectedIds: ['g-html'] },
      });

      expect(sendEmailSpy).toHaveBeenCalledWith({
        to: 'oconnor@example.com',
        subject: 'Update for b data-canary="guest-html-marker"O\'Connor/b (O\'Connor & Family)Bcc: bad@example.invalid',
        body: '<p>Hello &lt;b data-canary=&quot;guest-html-marker&quot;&gt;O&#39;Connor&lt;/b&gt; of O&#39;Connor &amp; Family</p>',
      });

      await BroadcastService.sendBroadcast({
        channel: 'SMS',
        body: 'Hello {{householdName}}!',
        targetFilters: { selectedIds: ['g-html'] },
      });

      expect(sendSmsSpy).toHaveBeenCalledWith({
        to: '+15551112222',
        body: "Hello O'Connor & Family!",
      });

      sendEmailSpy.mockRestore();
      sendSmsSpy.mockRestore();
    });

    describe('transactional bulk recipient insertion and chunking', () => {
      beforeEach(() => {
        (prisma as any).$transaction = jest.fn(async (cb: any) => cb(prisma));
        (prisma.broadcastRecipient as any).createMany = jest.fn().mockResolvedValue({ count: 0 });
      });

      afterEach(() => {
        delete (prisma as any).$transaction;
        delete (prisma.broadcastRecipient as any).createMany;
      });

      it('persists 150 recipient records in a single database round trip using createMany in a transaction', async () => {
        const guests = Array.from({ length: 150 }, (_, i) => ({
          id: `guest-${i}`,
          guestName: `Guest ${i}`,
          code: `CODE${i}`,
          email: `guest${i}@example.com`,
          householdName: `Household ${i}`,
        }));

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(guests);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
          id: 'bm-bulk-150',
          status: 'SENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
          id: 'bm-bulk-150',
          status: 'SENT',
          sentCount: 150,
          failedCount: 0,
        });

        const start = Date.now();
        await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'Big announcement',
          body: 'Hello everyone!',
        });
        const duration = Date.now() - start;

        // Metric 2: Recipient record insertion completes quickly
        expect(duration).toBeLessThan(1000);

        // Criterion 1: persists 150 recipient records in a single database round trip (1 createMany call)
        expect((prisma as any).$transaction).toHaveBeenCalledTimes(1);
        expect((prisma.broadcastRecipient as any).createMany).toHaveBeenCalledTimes(1);

        const createManyArg = (prisma.broadcastRecipient as any).createMany.mock.calls[0][0];
        expect(createManyArg.data).toHaveLength(150);
        expect(createManyArg.data[0]).toEqual(
          expect.objectContaining({
            broadcastId: 'bm-bulk-150',
            invitationCodeId: 'guest-0',
            guestName: 'Guest 0',
            destination: 'guest0@example.com',
            status: 'PENDING',
            error: null,
          })
        );
        expect(createManyArg.data[0].id).toBeDefined();
        expect(typeof createManyArg.data[0].id).toBe('string');

        // All IDs must be unique
        const ids = new Set(createManyArg.data.map((r: any) => r.id));
        expect(ids.size).toBe(150);
      });

      it('executes at most two database queries to persist up to 200 recipient records', async () => {
        const guests = Array.from({ length: 200 }, (_, i) => ({
          id: `guest-200-${i}`,
          guestName: `Guest ${i}`,
          code: `CODE${i}`,
          email: `guest${i}@example.com`,
        }));

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(guests);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
          id: 'bm-bulk-200',
          status: 'SENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
          id: 'bm-bulk-200',
          status: 'SENT',
          sentCount: 200,
          failedCount: 0,
        });

        await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: '200 Guests',
          body: 'Hello!',
        });

        // Metric 1: At most two queries for up to 200 recipients (here 1 query with chunk size 250)
        expect((prisma.broadcastRecipient as any).createMany.mock.calls.length).toBeLessThanOrEqual(2);
      });

      it('chunks large recipient lists into fixed blocks under 500 records to respect parameter limits', async () => {
        const guests = Array.from({ length: 600 }, (_, i) => ({
          id: `guest-600-${i}`,
          guestName: `Guest ${i}`,
          code: `CODE${i}`,
          email: `guest${i}@example.com`,
        }));

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(guests);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
          id: 'bm-bulk-600',
          status: 'SENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
          id: 'bm-bulk-600',
          status: 'SENT',
          sentCount: 600,
          failedCount: 0,
        });

        await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: '600 Guests',
          body: 'Hello!',
        });

        expect((prisma as any).$transaction).toHaveBeenCalledTimes(1);
        // With chunk size 250, 600 records requires 3 chunks (250, 250, 100)
        expect((prisma.broadcastRecipient as any).createMany).toHaveBeenCalledTimes(3);

        const chunk1 = (prisma.broadcastRecipient as any).createMany.mock.calls[0][0].data;
        const chunk2 = (prisma.broadcastRecipient as any).createMany.mock.calls[1][0].data;
        const chunk3 = (prisma.broadcastRecipient as any).createMany.mock.calls[2][0].data;

        expect(chunk1.length).toBe(250);
        expect(chunk2.length).toBe(250);
        expect(chunk3.length).toBe(100);

        // Constraint: each chunk must be under 500 records
        expect(chunk1.length).toBeLessThan(500);
        expect(chunk2.length).toBeLessThan(500);
        expect(chunk3.length).toBeLessThan(500);
      });

      it('preserves individual recipient tracking identifiers for all downstream dispatches', async () => {
        const guests = [
          { id: 'g1', guestName: 'Alice', code: 'A1', email: 'alice@example.com' },
          { id: 'g2', guestName: 'Bob', code: 'B2', email: 'bob@example.com' },
        ];

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(guests);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
          id: 'bm-tracking',
          status: 'SENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
          id: 'bm-tracking',
          status: 'SENT',
          sentCount: 2,
          failedCount: 0,
        });

        await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'Tracking Test',
          body: 'Hello!',
        });

        const createdRecipients = (prisma.broadcastRecipient as any).createMany.mock.calls[0][0].data;
        expect(createdRecipients).toHaveLength(2);
        const [r1, r2] = createdRecipients;

        // Verify downstream updates grouped the exact assigned recipient IDs via updateMany
        expect(prisma.broadcastRecipient.update).not.toHaveBeenCalled();
        expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledTimes(1);
        expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith({
          where: { id: { in: [r1.id, r2.id] } },
          data: {
            status: 'SENT',
            error: null,
            sentAt: expect.any(Date),
          },
        });
      });

      it('marks dispatches with invalid contact details as FAILED without interrupting the bulk insert', async () => {
        const guests = [
          { id: 'g-valid', guestName: 'Valid Guest', code: 'V1', email: 'valid@example.com' },
          { id: 'g-invalid-1', guestName: 'No Email Guest', code: 'INV1', email: '' },
          { id: 'g-invalid-2', guestName: 'Undefined Email Guest', code: 'INV2', email: undefined },
        ];

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(guests);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
          id: 'bm-invalid',
          status: 'SENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
          id: 'bm-invalid',
          status: 'PARTIALLY_SENT',
          sentCount: 1,
          failedCount: 2,
        });

        await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'Invalid Contact Test',
          body: 'Hello!',
        });

        // 1 single bulk insert with all 3 recipients
        expect((prisma.broadcastRecipient as any).createMany).toHaveBeenCalledTimes(1);
        const insertedData = (prisma.broadcastRecipient as any).createMany.mock.calls[0][0].data;
        expect(insertedData).toHaveLength(3);

        const validItem = insertedData.find((r: any) => r.guestName === 'Valid Guest');
        expect(validItem.status).toBe('PENDING');
        expect(validItem.error).toBeNull();
        expect(validItem.destination).toBe('valid@example.com');

        const invalidItem1 = insertedData.find((r: any) => r.guestName === 'No Email Guest');
        expect(invalidItem1.status).toBe('FAILED');
        expect(invalidItem1.error).toBe('Missing email address');
        expect(invalidItem1.destination).toBe('Missing Contact Info');

        const invalidItem2 = insertedData.find((r: any) => r.guestName === 'Undefined Email Guest');
        expect(invalidItem2.status).toBe('FAILED');
        expect(invalidItem2.error).toBe('Missing email address');
        expect(invalidItem2.destination).toBe('Missing Contact Info');

        // Only valid recipient dispatched via grouped updateMany
        expect(prisma.broadcastRecipient.update).not.toHaveBeenCalled();
        expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledTimes(1);
        expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: { in: [validItem.id] } },
            data: expect.objectContaining({ status: 'SENT' }),
          })
        );
      });

      it('aborts and propagates error if transactional bulk insert fails', async () => {
        const guests = [{ id: 'g1', guestName: 'Alice', code: 'A1', email: 'alice@example.com' }];

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(guests);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
          id: 'bm-fail',
          status: 'SENDING',
        });
        (prisma as any).$transaction = jest.fn().mockRejectedValue(new Error('Transaction deadlock'));

        await expect(
          BroadcastService.sendBroadcast({
            channel: 'EMAIL',
            subject: 'Fail Test',
            body: 'Hello!',
          })
        ).rejects.toThrow('Transaction deadlock');
      });

      it('dispatches SMS broadcast to guests using phone numbers stored in extraFields', async () => {
        const guests = [
          {
            id: 'g-sms-1',
            guestName: 'Phone Guest',
            code: 'SMS1',
            extraFields: { phone: '+15551234567', mobile: '+15551234567' },
          },
          {
            id: 'g-sms-2',
            guestName: 'Serialized Phone Guest',
            code: 'SMS2',
            extraFields: JSON.stringify({ phone: '+15559876543', mobile: '+15559876543' }),
          },
          {
            id: 'g-sms-3',
            guestName: 'Missing Phone Guest',
            code: 'SMS3',
            extraFields: null,
          },
        ];

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(guests);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
          id: 'bm-sms-test',
          status: 'SENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
          id: 'bm-sms-test',
          status: 'PARTIALLY_SENT',
          sentCount: 2,
          failedCount: 1,
        });

        await BroadcastService.sendBroadcast({
          channel: 'SMS',
          body: 'Wedding update for {{guestName}}!',
        });

        expect((prisma.broadcastRecipient as any).createMany).toHaveBeenCalledTimes(1);
        const insertedData = (prisma.broadcastRecipient as any).createMany.mock.calls[0][0].data;
        expect(insertedData).toHaveLength(3);

        const guest1 = insertedData.find((r: any) => r.guestName === 'Phone Guest');
        expect(guest1.status).toBe('PENDING');
        expect(guest1.error).toBeNull();
        expect(guest1.destination).toBe('+15551234567');

        const guest2 = insertedData.find((r: any) => r.guestName === 'Serialized Phone Guest');
        expect(guest2.status).toBe('PENDING');
        expect(guest2.error).toBeNull();
        expect(guest2.destination).toBe('+15559876543');

        const guest3 = insertedData.find((r: any) => r.guestName === 'Missing Phone Guest');
        expect(guest3.status).toBe('FAILED');
        expect(guest3.error).toBe('Missing phone number');
        expect(guest3.destination).toBe('Missing Contact Info');

        // Verify valid recipients were updated to SENT in a single grouped updateMany
        expect(prisma.broadcastRecipient.update).not.toHaveBeenCalled();
        expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledTimes(1);
        expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { id: { in: [guest1.id, guest2.id] } },
            data: expect.objectContaining({ status: 'SENT' }),
          })
        );
      });

      it('persists a 300-guest send in 6 grouped updateMany writes across 50-recipient batches and returns scalar BroadcastMessage fields', async () => {
        const guests = Array.from({ length: 300 }, (_, i) => ({
          id: `guest-300-${i}`,
          guestName: `Guest ${i}`,
          code: `CODE300_${i}`,
          email: `guest${i}@example.com`,
        }));

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(guests);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
          id: 'bm-300',
          status: 'SENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
          id: 'bm-300',
          status: 'SENT',
          sentCount: 300,
          failedCount: 0,
          totalRecipients: 300,
        });

        await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: '300 Guest Send',
          body: 'Hello {{guestName}}!',
        });

        expect(prisma.broadcastRecipient.update).not.toHaveBeenCalled();
        expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledTimes(6);
        for (const [callArg] of (prisma.broadcastRecipient.updateMany as jest.Mock).mock.calls) {
          expect(callArg.where.id.in).toHaveLength(50);
          expect(callArg.data).toEqual({
            status: 'SENT',
            error: null,
            sentAt: expect.any(Date),
          });
        }

        const messageUpdateArg = (prisma.broadcastMessage.update as jest.Mock).mock.calls[0][0];
        expect(messageUpdateArg).not.toHaveProperty('include');
      });

      it('groups FAILED outcomes by error message into updateMany writes and caps concurrent DB writes at 2 per batch', async () => {
        const guests = Array.from({ length: 12 }, (_, i) => ({
          id: `g-cap-${i}`,
          guestName: `Guest ${i}`,
          code: `CAP${i}`,
          email: `guest${i}@example.com`,
        }));

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(guests);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
          id: 'bm-cap',
          status: 'SENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
          id: 'bm-cap',
          status: 'PARTIALLY_SENT',
          sentCount: 3,
          failedCount: 9,
          totalRecipients: 12,
        });

        // 3 SENT + 3 sharing 'SMTP timeout' + 6 distinct bounce errors = 1 + 1 + 6 = 8 updateMany queries
        const sendEmailSpy = jest
          .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
          .mockImplementation(async (opts: { to?: string }) => {
            const match = opts.to?.match(/guest(\d+)@/);
            const idx = match ? Number(match[1]) : 0;
            if (idx < 3) {
              return { success: true };
            }
            if (idx < 6) {
              return { success: false, error: 'SMTP timeout' };
            }
            return { success: false, error: `550 recipient ${idx} rejected` };
          });

        let inFlight = 0;
        let maxInFlight = 0;
        (prisma.broadcastRecipient.updateMany as jest.Mock).mockImplementation(async () => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          inFlight -= 1;
          return { count: 1 };
        });

        try {
          await BroadcastService.sendBroadcast({
            channel: 'EMAIL',
            subject: 'Concurrency Cap Test',
            body: 'Hello!',
          });

          expect(prisma.broadcastRecipient.update).not.toHaveBeenCalled();
          expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledTimes(8);
          expect(maxInFlight).toBe(2);

          const inserted = (prisma.broadcastRecipient as any).createMany.mock.calls[0][0].data;
          expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith({
            where: { id: { in: [inserted[0].id, inserted[1].id, inserted[2].id] } },
            data: {
              status: 'SENT',
              error: null,
              sentAt: expect.any(Date),
            },
          });
          expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith({
            where: { id: { in: [inserted[3].id, inserted[4].id, inserted[5].id] } },
            data: {
              status: 'FAILED',
              error: 'SMTP timeout',
            },
          });
        } finally {
          sendEmailSpy.mockRestore();
          (prisma.broadcastRecipient.updateMany as jest.Mock).mockReset();
        }
      });
    });
  });

  describe('sendTestBroadcast', () => {
    it('dispatches test email with [TEST] prefix and sample placeholders without touching guest records or DB tables', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        contactEmail: 'host@example.com',
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'none',
      });

      const res = await BroadcastService.sendTestBroadcast({
        channel: 'EMAIL',
        subject: 'Reminder for {{guestName}}',
        body: 'Welcome to {{venueName}}, {{guestName}}! Your code is {{code}}.',
      });

      expect(res.success).toBe(true);
      expect(res.destination).toBe('host@example.com');
      expect(res.subject).toBe('[TEST] Reminder for Jane Doe');
      expect(res.body).toContain('Welcome to Grand Hall, Jane Doe! Your code is SAMPLE2026.');

      // Guardrail: must NEVER read guest records or insert broadcast records
      expect(prisma.invitationCode.findMany).not.toHaveBeenCalled();
      expect(prisma.invitationCode.findUnique).not.toHaveBeenCalled();
      expect(prisma.broadcastMessage.create).not.toHaveBeenCalled();
      expect(prisma.broadcastRecipient.create).not.toHaveBeenCalled();
    });

    it('does not duplicate [TEST] prefix if subject already has it', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        contactEmail: 'host@example.com',
        emailProvider: 'none',
      });

      const res = await BroadcastService.sendTestBroadcast({
        channel: 'EMAIL',
        subject: '[TEST] Already prefixed subject',
        body: 'Test body',
      });

      expect(res.subject).toBe('[TEST] Already prefixed subject');
    });

    it('supports custom override destination for test dispatch', async () => {
      const res = await BroadcastService.sendTestBroadcast({
        channel: 'EMAIL',
        subject: 'Custom test',
        body: 'Testing override',
        destination: 'assistant@example.com',
      });

      expect(res.destination).toBe('assistant@example.com');
      expect(prisma.invitationCode.findMany).not.toHaveBeenCalled();
    });

    it('supports SMS test dispatch to E.164 phone number', async () => {
      const res = await BroadcastService.sendTestBroadcast({
        channel: 'SMS',
        body: 'Hello {{guestName}}, wedding test SMS!',
        destination: '+15551234567',
      });

      expect(res.success).toBe(true);
      expect(res.destination).toBe('+15551234567');
      expect(res.body).toContain('Hello Jane Doe, wedding test SMS!');
      expect(res.subject).toBeUndefined();
    });

    it('rejects invalid email destination', async () => {
      await expect(
        BroadcastService.sendTestBroadcast({
          channel: 'EMAIL',
          subject: 'Test',
          body: 'Test',
          destination: 'not-an-email',
        })
      ).rejects.toThrow('Invalid email address format for test destination.');
    });

    it('rejects non-E.164 phone destination', async () => {
      await expect(
        BroadcastService.sendTestBroadcast({
          channel: 'SMS',
          body: 'Test',
          destination: '555-1234',
        })
      ).rejects.toThrow('Invalid phone number format. Must be in E.164 format');
    });

    it('throws error when provider dispatch fails', async () => {
      const spy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail').mockResolvedValueOnce({
        success: false,
        error: 'Resend API Key is missing in settings',
      });

      await expect(
        BroadcastService.sendTestBroadcast({
          channel: 'EMAIL',
          subject: 'Fail test',
          body: 'Fail body',
          destination: 'host@example.com',
        })
      ).rejects.toThrow('Resend API Key is missing in settings');

      spy.mockRestore();
    });

    it('escapes HTML placeholders in EMAIL test broadcasts and strips CR/LF/<> from test subjects', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        contactEmail: 'host@example.com',
        weddingDate: new Date('2026-10-25'),
        venueName: '<script>alert("xss")</script> & O\'Connor Hall',
        emailProvider: 'smtp',
      });

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValueOnce({ success: true });

      const res = await BroadcastService.sendTestBroadcast({
        channel: 'EMAIL',
        subject: 'Venue: {{venueName}}\r\nInjected',
        body: '<p>Welcome to {{venueName}}</p>',
      });

      expect(res.body).toBe(
        '<p>Welcome to &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; O&#39;Connor Hall</p>'
      );
      expect(res.subject).toBe('[TEST] Venue: scriptalert("xss")/script & O\'Connor HallInjected');
      expect(sendEmailSpy).toHaveBeenCalledWith({
        to: 'host@example.com',
        subject: '[TEST] Venue: scriptalert("xss")/script & O\'Connor HallInjected',
        body: '<p>Welcome to &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; O&#39;Connor Hall</p>',
      });

      sendEmailSpy.mockRestore();
    });
  });

  describe('retryFailedRecipients', () => {
    it('returns broadcast immediately without dispatch or recounting when failed recipients list is empty', async () => {
      const broadcast = {
        id: 'b-empty',
        channel: 'EMAIL',
        body: 'Hello',
      };
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue(broadcast);
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce([
        { id: 'r1', status: 'SENT', destination: 'r1@example.com' },
      ]);

      const res = await BroadcastService.retryFailedRecipients('b-empty');
      expect(res).toBe(broadcast);
      expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledWith({
        where: { id: 'b-empty', siteId: 'global' },
      });
      expect(prisma.broadcastRecipient.updateMany).not.toHaveBeenCalled();
      expect(prisma.broadcastRecipient.update).not.toHaveBeenCalled();
      expect(prisma.broadcastRecipient.count).not.toHaveBeenCalled();
      expect(prisma.broadcastMessage.update).not.toHaveBeenCalled();
    });

    it('throws error when broadcast is not found', async () => {
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue(null);

      await expect(
        BroadcastService.retryFailedRecipients('nonexistent-id')
      ).rejects.toThrow('Broadcast message not found.');
    });

    it('dispatches failed recipients in bounded concurrent batches according to broadcastBatchSize', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 2,
        broadcastBatchDelayMs: 0,
      });

      const recipients = Array.from({ length: 5 }, (_, i) => ({
        id: `r-${i}`,
        guestName: `Guest ${i}`,
        destination: `guest${i}@example.com`,
        status: 'FAILED',
        invitationCode: null,
      }));

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'b-batch',
        channel: 'EMAIL',
        body: 'Hello {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail').mockResolvedValue({ success: true });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 2 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(5)
        .mockResolvedValueOnce(0);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'b-batch',
        status: 'SENT',
        sentCount: 5,
        failedCount: 0,
        recipients,
      });

      const res = await BroadcastService.retryFailedRecipients('b-batch');

      expect(sendEmailSpy).toHaveBeenCalledTimes(5);
      expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledTimes(3);
      expect(prisma.broadcastRecipient.updateMany).toHaveBeenNthCalledWith(1, {
        where: { id: { in: ['r-0', 'r-1'] } },
        data: {
          status: 'SENT',
          error: null,
          sentAt: expect.any(Date),
        },
      });
      expect(prisma.broadcastRecipient.updateMany).toHaveBeenNthCalledWith(2, {
        where: { id: { in: ['r-2', 'r-3'] } },
        data: {
          status: 'SENT',
          error: null,
          sentAt: expect.any(Date),
        },
      });
      expect(prisma.broadcastRecipient.updateMany).toHaveBeenNthCalledWith(3, {
        where: { id: { in: ['r-4'] } },
        data: {
          status: 'SENT',
          error: null,
          sentAt: expect.any(Date),
        },
      });

      expect(res.status).toBe('SENT');
      sendEmailSpy.mockRestore();
    });

    it('applies configured rate limit delay between successive batches', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 2,
        broadcastBatchDelayMs: 20,
      });

      const recipients = [
        { id: 'r-0', guestName: 'G0', destination: 'g0@example.com', status: 'FAILED' },
        { id: 'r-1', guestName: 'G1', destination: 'g1@example.com', status: 'FAILED' },
        { id: 'r-2', guestName: 'G2', destination: 'g2@example.com', status: 'FAILED' },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'b-delay',
        channel: 'EMAIL',
        body: 'Hello {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail').mockResolvedValue({ success: true });
      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 2 });
      (prisma.broadcastRecipient.count as jest.Mock).mockResolvedValue(0);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({ id: 'b-delay' });

      await BroadcastService.retryFailedRecipients('b-delay');

      expect(sendEmailSpy).toHaveBeenCalledTimes(3);
      expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 20);

      setTimeoutSpy.mockRestore();
      sendEmailSpy.mockRestore();
    });

    it('persists successful dispatches via updateMany and writes failed errors concurrently', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        { id: 'r-ok-1', guestName: 'Alice', destination: 'alice@example.com', status: 'FAILED' },
        { id: 'r-fail-1', guestName: 'Bob', destination: 'bob@example.com', status: 'FAILED' },
        { id: 'r-ok-2', guestName: 'Carol', destination: 'carol@example.com', status: 'FAILED' },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'b-mixed',
        channel: 'EMAIL',
        body: 'Hello {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail').mockImplementation(async (opts: { to?: string }) => {
        if (opts.to === 'bob@example.com') {
          return { success: false, error: 'Mailbox full' };
        }
        return { success: true };
      });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 2 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(1);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'b-mixed',
        status: 'PARTIALLY_SENT',
        sentCount: 2,
        failedCount: 1,
      });

      const res = await BroadcastService.retryFailedRecipients('b-mixed');

      expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledWith({
        where: { id: 'b-mixed', siteId: 'global' },
      });

      expect(prisma.broadcastRecipient.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.broadcastRecipient.findMany).toHaveBeenCalledWith({
        where: {
          broadcastId: 'b-mixed',
          status: { in: ['FAILED', 'PENDING'] },
        },
        select: {
          id: true,
          invitationCodeId: true,
          destination: true,
          guestName: true,
          status: true,
          invitationCode: {
            select: {
              code: true,
              householdName: true,
              email: true,
              members: {
                where: { role: { not: 'CHILD' } },
                select: {
                  role: true,
                  email: true,
                  displayOrder: true,
                },
                orderBy: { displayOrder: 'asc' },
              },
            },
          },
        },
        orderBy: { id: 'asc' },
        take: 250,
      });

      expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['r-ok-1', 'r-ok-2'] } },
        data: {
          status: 'SENT',
          error: null,
          sentAt: expect.any(Date),
        },
      });

      expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['r-fail-1'] } },
        data: {
          status: 'FAILED',
          error: 'Mailbox full',
        },
      });
      expect(prisma.broadcastRecipient.update).not.toHaveBeenCalled();

      expect(prisma.broadcastRecipient.count).toHaveBeenCalledWith({
        where: { broadcastId: 'b-mixed', status: { in: ['SENT', 'VIEWED'] } },
      });
      expect(prisma.broadcastRecipient.count).toHaveBeenCalledWith({
        where: { broadcastId: 'b-mixed', status: 'FAILED' },
      });

      expect(prisma.broadcastMessage.update).toHaveBeenCalledWith({
        where: { id: 'b-mixed', siteId: 'global' },
        data: {
          status: 'PARTIALLY_SENT',
          sentCount: 2,
          failedCount: 1,
        },
      });

      expect(res.status).toBe('PARTIALLY_SENT');
      sendEmailSpy.mockRestore();
    });

    it('sets status to FAILED when all retried dispatches fail', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        { id: 'r-fail-1', guestName: 'Alice', destination: 'alice@example.com', status: 'FAILED' },
        { id: 'r-fail-2', guestName: 'Bob', destination: 'bob@example.com', status: 'FAILED' },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'b-all-fail',
        channel: 'EMAIL',
        body: 'Hello {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail').mockResolvedValue({
        success: false,
        error: 'SMTP timeout',
      });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 2 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(2);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'b-all-fail',
        status: 'FAILED',
        sentCount: 0,
        failedCount: 2,
      });

      const res = await BroadcastService.retryFailedRecipients('b-all-fail');

      expect(prisma.broadcastRecipient.update).not.toHaveBeenCalled();
      expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledTimes(1);
      expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['r-fail-1', 'r-fail-2'] } },
        data: {
          status: 'FAILED',
          error: 'SMTP timeout',
        },
      });
      expect(prisma.broadcastMessage.update).toHaveBeenCalledWith({
        where: { id: 'b-all-fail', siteId: 'global' },
        data: { status: 'FAILED', sentCount: 0, failedCount: 2 },
      });
      expect(res.status).toBe('FAILED');
      sendEmailSpy.mockRestore();
    });

    it('filters retries by recipientIds when specified', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        { id: 'r-1', guestName: 'Alice', destination: 'alice@example.com', status: 'FAILED' },
        { id: 'r-2', guestName: 'Bob', destination: 'bob@example.com', status: 'FAILED' },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'b-filtered',
        channel: 'EMAIL',
        body: 'Hello {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail').mockResolvedValue({ success: true });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(1);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'b-filtered',
        status: 'PARTIALLY_SENT',
        sentCount: 1,
        failedCount: 1,
      });

      await BroadcastService.retryFailedRecipients('b-filtered', ['r-1']);

      expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledWith({
        where: { id: 'b-filtered', siteId: 'global' },
      });
      expect(prisma.broadcastRecipient.findMany).toHaveBeenCalledWith({
        where: {
          broadcastId: 'b-filtered',
          id: { in: ['r-1'] },
        },
        select: {
          id: true,
          invitationCodeId: true,
          destination: true,
          guestName: true,
          status: true,
          invitationCode: {
            select: {
              code: true,
              householdName: true,
              email: true,
              members: {
                where: { role: { not: 'CHILD' } },
                select: {
                  role: true,
                  email: true,
                  displayOrder: true,
                },
                orderBy: { displayOrder: 'asc' },
              },
            },
          },
        },
        orderBy: { id: 'asc' },
      });
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
      expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['r-1'] } },
        data: expect.objectContaining({ status: 'SENT' }),
      });

      sendEmailSpy.mockRestore();
    });

    it('dispatches SMS channel retries via sendSms', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        smsProvider: 'twilio',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        { id: 'r-sms-1', guestName: 'Alice', destination: '+15551234567', status: 'FAILED' },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'b-sms',
        channel: 'SMS',
        body: 'SMS Alert for {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendSmsSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'sendSms').mockResolvedValue({ success: true });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'b-sms',
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
      });

      await BroadcastService.retryFailedRecipients('b-sms');

      expect(sendSmsSpy).toHaveBeenCalledWith({
        to: '+15551234567',
        body: 'SMS Alert for Alice',
      });

      sendSmsSpy.mockRestore();
    });

    it('escapes HTML placeholders and strips CR/LF/<> from subjects when retrying EMAIL recipients', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        {
          id: 'r-email-escape',
          guestName: '<b data-canary="guest-html-marker">CanaryGuest</b>',
          destination: 'canary@example.com',
          status: 'FAILED',
          invitationCode: {
            code: 'C1',
            householdName: '<i data-canary="household-html-marker">O\'Connor & Family</i>',
          },
        },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'b-retry-escape',
        channel: 'EMAIL',
        subject: 'Retry for {{guestName}}\r\nHeader: injected',
        body: '<p>Dear {{guestName}} ({{householdName}})</p>',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'b-retry-escape',
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
      });

      await BroadcastService.retryFailedRecipients('b-retry-escape');

      expect(sendEmailSpy).toHaveBeenCalledWith({
        to: 'canary@example.com',
        subject: 'Retry for b data-canary="guest-html-marker"CanaryGuest/bHeader: injected',
        body: '<p>Dear &lt;b data-canary=&quot;guest-html-marker&quot;&gt;CanaryGuest&lt;/b&gt; (&lt;i data-canary=&quot;household-html-marker&quot;&gt;O&#39;Connor &amp; Family&lt;/i&gt;)</p>',
      });

      sendEmailSpy.mockRestore();
    });

    it('resolves {{rsvpUrl}} across retryFailedRecipients and falls back to requestOrigin with baseUrlWarning when AppConfig.baseUrl is empty', async () => {
      const originalAllowedHosts = process.env.ALLOWED_HOSTS;
      process.env.ALLOWED_HOSTS = `${originalAllowedHosts || 'localhost'},wedding.host.example`;
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        baseUrl: '',
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const recipients = [
        {
          id: 'r-rsvp-retry',
          guestName: 'Jordan Lee',
          destination: 'jordan@example.com',
          status: 'FAILED',
          invitationCode: {
            code: 'JORDAN 2026',
            householdName: 'Lee Household',
          },
        },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'b-retry-url',
        channel: 'EMAIL',
        subject: 'RSVP for {{guestName}}',
        body: 'Hi {{guestName}}, RSVP here: {{rsvpUrl}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'b-retry-url',
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
      });

      try {
        const result = await BroadcastService.retryFailedRecipients(
          'b-retry-url',
          undefined,
          'https://wedding.host.example'
        );

        expect(sendEmailSpy).toHaveBeenCalledWith({
          to: 'jordan@example.com',
          subject: 'RSVP for Jordan Lee',
          body: 'Hi Jordan Lee, RSVP here: https://wedding.host.example/guest?code=JORDAN%202026',
        });
        expect((result as any).baseUrlWarning).toContain('https://wedding.host.example');
        expect(warnSpy).toHaveBeenCalled();
      } finally {
        sendEmailSpy.mockRestore();
        warnSpy.mockRestore();
        if (originalAllowedHosts === undefined) {
          delete process.env.ALLOWED_HOSTS;
        } else {
          process.env.ALLOWED_HOSTS = originalAllowedHosts;
        }
      }
    });

    it('refreshes live guest email from InvitationCode and adult HouseholdMember, updates destination, and reports retrySummary', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        {
          id: 'r-updated-primary',
          invitationCodeId: 'inv-1',
          guestName: 'Elena Vance',
          destination: 'Missing Contact Info',
          status: 'FAILED',
          invitationCode: {
            code: 'ELENA26',
            householdName: 'Vance Household',
            email: 'elena.updated@example.com',
            extraFields: null,
            members: [],
          },
        },
        {
          id: 'r-updated-member',
          invitationCodeId: 'inv-2',
          guestName: 'Marcus Chen',
          destination: 'stale@example.com',
          status: 'FAILED',
          invitationCode: {
            code: 'MARCUS26',
            householdName: 'Chen Household',
            email: null,
            extraFields: null,
            members: [
              { role: 'CHILD', email: 'kid@example.com', phone: null, displayOrder: 0 },
              { role: 'ADULT', email: 'partner@example.com', phone: null, displayOrder: 1 },
            ],
          },
        },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-live-email',
        channel: 'EMAIL',
        subject: 'Shuttle Update',
        body: 'Hi {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      (prisma.broadcastRecipient.update as jest.Mock).mockResolvedValueOnce({}).mockResolvedValueOnce({});
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(0);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-live-email',
        status: 'SENT',
        sentCount: 2,
        failedCount: 0,
      });

      const res = await BroadcastService.retryFailedRecipients('b-live-email');

      expect(sendEmailSpy).toHaveBeenCalledTimes(2);
      expect(sendEmailSpy).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'elena.updated@example.com' })
      );
      expect(sendEmailSpy).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'partner@example.com' })
      );
      expect(prisma.broadcastRecipient.update).toHaveBeenCalledWith({
        where: { id: 'r-updated-primary' },
        data: {
          destination: 'elena.updated@example.com',
          status: 'SENT',
          error: null,
          sentAt: expect.any(Date),
        },
      });
      expect(prisma.broadcastRecipient.update).toHaveBeenCalledWith({
        where: { id: 'r-updated-member' },
        data: {
          destination: 'partner@example.com',
          status: 'SENT',
          error: null,
          sentAt: expect.any(Date),
        },
      });
      expect((res as any).retrySummary).toEqual({
        attemptedCount: 2,
        sentCount: 2,
        failedCount: 0,
        missingContactCount: 0,
      });

      sendEmailSpy.mockRestore();
    });

    it('refreshes live SMS phone from extraFields/members and updates destination in database', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        smsProvider: 'twilio',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        {
          id: 'r-sms-live',
          invitationCodeId: 'inv-sms',
          guestName: 'Alex Rivera',
          destination: 'Missing Contact Info',
          status: 'FAILED',
          invitationCode: {
            code: 'ALEX26',
            householdName: 'Rivera Household',
            email: null,
            extraFields: { phone: '+15559876543' },
            members: [],
          },
        },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-live-sms',
        channel: 'SMS',
        body: 'Shuttle update for {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendSmsSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendSms')
        .mockResolvedValue({ success: true });

      (prisma.broadcastRecipient.update as jest.Mock).mockResolvedValueOnce({});
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(0);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-live-sms',
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
      });

      const res = await BroadcastService.retryFailedRecipients('b-live-sms');

      expect(sendSmsSpy).toHaveBeenCalledWith({
        to: '+15559876543',
        body: 'Shuttle update for Alex Rivera',
      });
      expect(prisma.broadcastRecipient.update).toHaveBeenCalledWith({
        where: { id: 'r-sms-live' },
        data: {
          destination: '+15559876543',
          status: 'SENT',
          error: null,
          sentAt: expect.any(Date),
        },
      });
      expect((res as any).retrySummary).toEqual({
        attemptedCount: 1,
        sentCount: 1,
        failedCount: 0,
        missingContactCount: 0,
      });

      sendSmsSpy.mockRestore();
    });

    it('skips provider dispatch for recipients still missing contact info or with Missing Contact Info placeholder', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        {
          id: 'r-missing-linked',
          invitationCodeId: 'inv-missing',
          guestName: 'No Email Guest',
          destination: 'Missing Contact Info',
          status: 'FAILED',
          invitationCode: {
            code: 'NOEMAIL',
            householdName: 'Empty HH',
            email: null,
            extraFields: null,
            members: [],
          },
        },
        {
          id: 'r-missing-unlinked',
          invitationCodeId: null,
          guestName: 'Orphan Placeholder',
          destination: 'Missing Contact Info',
          status: 'FAILED',
          invitationCode: null,
        },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-all-missing',
        channel: 'EMAIL',
        subject: 'Reminder',
        body: 'Hello {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValueOnce({ count: 2 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(2);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-all-missing',
        status: 'FAILED',
        sentCount: 0,
        failedCount: 2,
      });

      const res = await BroadcastService.retryFailedRecipients('b-all-missing');

      expect(sendEmailSpy).not.toHaveBeenCalled();
      expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['r-missing-linked', 'r-missing-unlinked'] } },
        data: {
          status: 'FAILED',
          error: 'Missing email address',
        },
      });
      expect((res as any).retrySummary).toEqual({
        attemptedCount: 2,
        sentCount: 0,
        failedCount: 2,
        missingContactCount: 2,
      });

      sendEmailSpy.mockRestore();
    });

    it('recovers interrupted SENDING broadcasts by retrying both PENDING and FAILED recipients with mixed outcomes', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        {
          id: 'r-pending-ok',
          invitationCodeId: 'inv-p1',
          guestName: 'David Brooks',
          destination: 'david@example.com',
          status: 'PENDING',
          invitationCode: {
            code: 'DAVID26',
            householdName: 'Brooks',
            email: 'david@example.com',
            extraFields: null,
            members: [],
          },
        },
        {
          id: 'r-failed-provider',
          invitationCodeId: 'inv-f1',
          guestName: 'Priya Patel',
          destination: 'priya@invalid.test',
          status: 'FAILED',
          invitationCode: {
            code: 'PRIYA26',
            householdName: 'Patel',
            email: 'priya@invalid.test',
            extraFields: null,
            members: [],
          },
        },
        {
          id: 'r-pending-missing',
          invitationCodeId: 'inv-p2',
          guestName: 'Marcus Chen',
          destination: 'Missing Contact Info',
          status: 'PENDING',
          invitationCode: {
            code: 'MARCUS26',
            householdName: 'Chen',
            email: null,
            extraFields: null,
            members: [],
          },
        },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-interrupted',
        channel: 'EMAIL',
        subject: 'Shuttle Schedule',
        body: 'Hi {{guestName}}',
        status: 'SENDING',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockImplementation(async (opts: { to?: string }) => {
          if (opts.to === 'david@example.com') {
            return { success: true };
          }
          return { success: false, error: 'SMTP 550 mailbox unavailable' };
        });

      (prisma.broadcastRecipient.updateMany as jest.Mock)
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 })
        .mockResolvedValueOnce({ count: 1 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(2);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-interrupted',
        status: 'PARTIALLY_SENT',
        sentCount: 1,
        failedCount: 2,
      });

      const res = await BroadcastService.retryFailedRecipients('b-interrupted');

      expect(sendEmailSpy).toHaveBeenCalledTimes(2);
      expect(sendEmailSpy).toHaveBeenCalledWith(expect.objectContaining({ to: 'david@example.com' }));
      expect(sendEmailSpy).toHaveBeenCalledWith(expect.objectContaining({ to: 'priya@invalid.test' }));
      expect((res as any).status).toBe('PARTIALLY_SENT');
      expect((res as any).retrySummary).toEqual({
        attemptedCount: 3,
        sentCount: 1,
        failedCount: 2,
        missingContactCount: 1,
      });

      sendEmailSpy.mockRestore();
    });

    it('streams >250 failed recipients across sequential keyset pages using id: { gt: lastId }, reuses one provider, and aggregates retrySummary', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        baseUrl: 'https://wedding.example.com',
        emailProvider: 'smtp',
        broadcastBatchSize: 250,
        broadcastBatchDelayMs: 5,
      });

      const makePage = (start: number, count: number) =>
        Array.from({ length: count }, (_, idx) => {
          const n = start + idx;
          const id = `rec-${String(n).padStart(4, '0')}`;
          return {
            id,
            invitationCodeId: `inv-${n}`,
            guestName: `Guest ${n}`,
            destination: n === 0 ? 'Missing Contact Info' : `guest${n}@example.com`,
            status: n % 2 === 0 ? 'FAILED' : 'PENDING',
            invitationCode: {
              code: `CODE${n}`,
              householdName: `HH ${n}`,
              email: n === 0 ? null : `guest${n}@example.com`,
              members: [],
            },
          };
        });

      const page1 = makePage(0, 250);
      const page2 = makePage(250, 250);
      const page3 = makePage(500, 1);

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-multipage',
        channel: 'EMAIL',
        subject: 'Multi-Page Retry',
        body: 'Hi {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock)
        .mockResolvedValueOnce(page1)
        .mockResolvedValueOnce(page2)
        .mockResolvedValueOnce(page3);

      const enablePoolSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'enableSmtpPool')
        .mockImplementation(() => {});
      const closeSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'close')
        .mockResolvedValue(undefined);
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockImplementation(async (opts: { to?: string }) => {
          if (opts.to === 'guest500@example.com') {
            return { success: false, error: 'Transient 421' };
          }
          return { success: true };
        });
      const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([
        { status: 'SENT', _count: { _all: 499 } },
        { status: 'FAILED', _count: { _all: 2 } },
      ]);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-multipage',
        status: 'PARTIALLY_SENT',
        sentCount: 499,
        failedCount: 2,
      });

      try {
        const res = await BroadcastService.retryFailedRecipients('b-multipage');

        expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledWith({
          where: { id: 'b-multipage', siteId: 'global' },
        });
        expect(prisma.broadcastRecipient.findMany).toHaveBeenCalledTimes(3);
        expect(prisma.broadcastRecipient.findMany).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            where: {
              broadcastId: 'b-multipage',
              status: { in: ['FAILED', 'PENDING'] },
            },
            orderBy: { id: 'asc' },
            take: 250,
          })
        );
        expect(prisma.broadcastRecipient.findMany).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            where: {
              broadcastId: 'b-multipage',
              status: { in: ['FAILED', 'PENDING'] },
              id: { gt: 'rec-0249' },
            },
            orderBy: { id: 'asc' },
            take: 250,
          })
        );
        expect(prisma.broadcastRecipient.findMany).toHaveBeenNthCalledWith(
          3,
          expect.objectContaining({
            where: {
              broadcastId: 'b-multipage',
              status: { in: ['FAILED', 'PENDING'] },
              id: { gt: 'rec-0499' },
            },
            orderBy: { id: 'asc' },
            take: 250,
          })
        );

        expect(enablePoolSpy).toHaveBeenCalledTimes(1);
        expect(closeSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy).toHaveBeenCalledTimes(500);
        expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 5);
        expect((res as any).retrySummary).toEqual({
          attemptedCount: 501,
          sentCount: 499,
          failedCount: 2,
          missingContactCount: 1,
        });
      } finally {
        enablePoolSpy.mockRestore();
        closeSpy.mockRestore();
        sendEmailSpy.mockRestore();
        setTimeoutSpy.mockRestore();
      }
    });

    it('avoids cursor drift when page 1 rows transition from FAILED to SENT before page 2 is queried', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        baseUrl: 'https://wedding.example.com',
        emailProvider: 'smtp',
        broadcastBatchSize: 250,
        broadcastBatchDelayMs: 0,
      });

      const dbRows = Array.from({ length: 260 }, (_, idx) => ({
        id: `rec-${String(idx).padStart(4, '0')}`,
        invitationCodeId: `inv-${idx}`,
        guestName: `Guest ${idx}`,
        destination: `guest${idx}@example.com`,
        status: 'FAILED',
        invitationCode: {
          code: `C${idx}`,
          householdName: `HH ${idx}`,
          email: `guest${idx}@example.com`,
          members: [],
        },
      }));

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-mutation-safe',
        channel: 'EMAIL',
        subject: 'Status Mutation Safety',
        body: 'Hi {{guestName}}',
      });

      (prisma.broadcastRecipient.findMany as jest.Mock).mockImplementation(async (args: any) => {
        const gtId: string | undefined = args.where?.id?.gt;
        const allowedStatuses: string[] = args.where?.status?.in ?? [];
        const take: number = args.take ?? 250;
        return dbRows
          .filter((row) => allowedStatuses.includes(row.status) && (!gtId || row.id > gtId))
          .slice(0, take);
      });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockImplementation(async (args: any) => {
        const ids = new Set<string>(args.where?.id?.in ?? []);
        for (const row of dbRows) {
          if (ids.has(row.id)) {
            row.status = args.data.status;
          }
        }
        return { count: ids.size };
      });

      const sentAddresses: string[] = [];
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockImplementation(async (opts: { to: string }) => {
          sentAddresses.push(opts.to);
          return { success: true };
        });

      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([
        { status: 'SENT', _count: { _all: 260 } },
      ]);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-mutation-safe',
        status: 'SENT',
        sentCount: 260,
        failedCount: 0,
      });

      try {
        const res = await BroadcastService.retryFailedRecipients('b-mutation-safe');

        expect(prisma.broadcastRecipient.findMany).toHaveBeenCalledTimes(2);
        expect(sentAddresses).toHaveLength(260);
        expect(new Set(sentAddresses).size).toBe(260);
        expect(dbRows.every((row) => row.status === 'SENT')).toBe(true);
        expect((res as any).retrySummary).toEqual({
          attemptedCount: 260,
          sentCount: 260,
          failedCount: 0,
          missingContactCount: 0,
        });
      } finally {
        sendEmailSpy.mockRestore();
      }
    });

    it('narrows invitationCode and adult-only members projections by broadcast channel (EMAIL vs SMS)', async () => {
      (getAppConfig as jest.Mock).mockResolvedValue({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        baseUrl: 'https://wedding.example.com',
        emailProvider: 'smtp',
        smsProvider: 'twilio',
        broadcastBatchSize: 50,
        broadcastBatchDelayMs: 0,
      });

      // 1. EMAIL retry omits extraFields and members.phone, excludes CHILD members
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-proj-email',
        channel: 'EMAIL',
        subject: 'Email Projection',
        body: 'Hi',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce([]);

      await BroadcastService.retryFailedRecipients('b-proj-email');

      const emailCallArg = (prisma.broadcastRecipient.findMany as jest.Mock).mock.calls[0][0];
      expect(emailCallArg.select.invitationCode.select).toEqual({
        code: true,
        householdName: true,
        email: true,
        members: {
          where: { role: { not: 'CHILD' } },
          select: {
            role: true,
            email: true,
            displayOrder: true,
          },
          orderBy: { displayOrder: 'asc' },
        },
      });
      expect(emailCallArg.select.invitationCode.select).not.toHaveProperty('extraFields');
      expect(emailCallArg.select.invitationCode.select.members.select).not.toHaveProperty('phone');

      // 2. SMS retry omits email and members.email, excludes CHILD members
      (prisma.broadcastRecipient.findMany as jest.Mock).mockClear();
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-proj-sms',
        channel: 'SMS',
        body: 'Hi',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce([]);

      await BroadcastService.retryFailedRecipients('b-proj-sms');

      const smsCallArg = (prisma.broadcastRecipient.findMany as jest.Mock).mock.calls[0][0];
      expect(smsCallArg.select.invitationCode.select).toEqual({
        code: true,
        householdName: true,
        extraFields: true,
        members: {
          where: { role: { not: 'CHILD' } },
          select: {
            role: true,
            phone: true,
            displayOrder: true,
          },
          orderBy: { displayOrder: 'asc' },
        },
      });
      expect(smsCallArg.select.invitationCode.select).not.toHaveProperty('email');
      expect(smsCallArg.select.invitationCode.select.members.select).not.toHaveProperty('email');
    });

    it('deduplicates explicit recipientIds into a Set, queries in 250-ID chunks, and filters with Set.has', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        baseUrl: 'https://wedding.example.com',
        emailProvider: 'smtp',
        broadcastBatchSize: 250,
        broadcastBatchDelayMs: 0,
      });

      const uniqueIds = Array.from({ length: 260 }, (_, i) => `explicit-${String(i).padStart(4, '0')}`);
      const duplicatedInput = [...uniqueIds, ...uniqueIds.slice(0, 50)];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-explicit-chunks',
        channel: 'EMAIL',
        subject: 'Explicit Chunks',
        body: 'Hi {{guestName}}',
      });

      (prisma.broadcastRecipient.findMany as jest.Mock)
        .mockResolvedValueOnce([
          ...uniqueIds.slice(0, 250).map((id, idx) => ({
            id,
            guestName: `Guest ${idx}`,
            destination: `guest${idx}@example.com`,
            status: 'SENT',
            invitationCode: null,
          })),
          {
            id: 'unrequested-row',
            guestName: 'Should Be Filtered Out',
            destination: 'ignore@example.com',
            status: 'FAILED',
            invitationCode: null,
          },
        ])
        .mockResolvedValueOnce(
          uniqueIds.slice(250).map((id, idx) => ({
            id,
            guestName: `Guest ${250 + idx}`,
            destination: `guest${250 + idx}@example.com`,
            status: 'FAILED',
            invitationCode: null,
          }))
        );

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });
      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([
        { status: 'SENT', _count: { _all: 260 } },
      ]);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-explicit-chunks',
        status: 'SENT',
        sentCount: 260,
        failedCount: 0,
      });

      try {
        const res = await BroadcastService.retryFailedRecipients(
          'b-explicit-chunks',
          duplicatedInput
        );

        expect(prisma.broadcastRecipient.findMany).toHaveBeenCalledTimes(2);
        expect(prisma.broadcastRecipient.findMany).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            where: {
              broadcastId: 'b-explicit-chunks',
              id: { in: uniqueIds.slice(0, 250) },
            },
            orderBy: { id: 'asc' },
          })
        );
        expect(prisma.broadcastRecipient.findMany).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            where: {
              broadcastId: 'b-explicit-chunks',
              id: { in: uniqueIds.slice(250) },
            },
            orderBy: { id: 'asc' },
          })
        );
        expect(sendEmailSpy).toHaveBeenCalledTimes(260);
        expect(sendEmailSpy).not.toHaveBeenCalledWith(
          expect.objectContaining({ to: 'ignore@example.com' })
        );
        expect((res as any).retrySummary).toEqual({
          attemptedCount: 260,
          sentCount: 260,
          failedCount: 0,
          missingContactCount: 0,
        });
      } finally {
        sendEmailSpy.mockRestore();
      }
    });
  });

  describe('sub-event pending invitees, dashboard filter parity, and {{rsvpUrl}} across all context builders', () => {
    it('matches unresponded invitees (missing SubEventRsvp rows or pending status) for private and public sub-events', async () => {
      const subEventFindUnique = jest.fn();
      (prisma as any).subEvent = { findUnique: subEventFindUnique };

      const guests = [
        {
          id: 'g-no-row',
          guestName: 'Unresponded Invitee',
          code: 'NORESPONSE',
          subEventAccesses: [{ subEventId: 'rehearsal-private' }],
          subEventRsvps: [],
        },
        {
          id: 'g-pending-row',
          guestName: 'Explicit Pending Invitee',
          code: 'PENDINGROW',
          subEventAccesses: [{ subEventId: 'rehearsal-private' }],
          subEventRsvps: [{ subEventId: 'rehearsal-private', status: 'pending' }],
        },
        {
          id: 'g-attending-row',
          guestName: 'Attending Invitee',
          code: 'ATTENDING1',
          subEventAccesses: [{ subEventId: 'rehearsal-private' }],
          subEventRsvps: [{ subEventId: 'rehearsal-private', status: 'attending' }],
        },
        {
          id: 'g-uninvited',
          guestName: 'Ceremony Only Guest',
          code: 'CEREMONY1',
          subEventAccesses: [],
          subEventRsvps: [],
        },
      ];

      // 1. Private sub-event with pending status
      subEventFindUnique.mockResolvedValueOnce({ id: 'rehearsal-private', isPrivate: true });
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce(guests);

      const privatePending = await BroadcastService.resolveTargetGuests({
        subEventId: 'rehearsal-private',
        subEventRsvpStatus: 'pending',
      });

      expect(prisma.invitationCode.findMany).toHaveBeenCalledWith({
        where: {
          isSample: false,
          NOT: { partyTags: { has: 'address-collection' } },
          AND: [
            { subEventAccesses: { some: { subEventId: 'rehearsal-private' } } },
            {
              OR: [
                { subEventRsvps: { none: { subEventId: 'rehearsal-private' } } },
                {
                  subEventRsvps: {
                    some: { subEventId: 'rehearsal-private', status: 'pending' },
                  },
                },
              ],
            },
          ],
        },
        select: expect.objectContaining({
          id: true,
          code: true,
          guestName: true,
        }),
      });
      expect(privatePending.map((g) => g.id)).toEqual(['g-no-row', 'g-pending-row']);

      // 2. Public sub-event with pending status (all invited guests have access without SubEventAccess rows)
      subEventFindUnique.mockResolvedValueOnce({ id: 'welcome-public', isPrivate: false });
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
        {
          id: 'pub-no-row',
          guestName: 'Public Unresponded',
          code: 'PUB1',
          subEventAccesses: [],
          subEventRsvps: [],
        },
        {
          id: 'pub-declined',
          guestName: 'Public Declined',
          code: 'PUB2',
          subEventAccesses: [],
          subEventRsvps: [{ subEventId: 'welcome-public', status: 'declined' }],
        },
      ]);

      const publicPending = await BroadcastService.resolveTargetGuests({
        subEventId: 'welcome-public',
        subEventRsvpStatus: 'pending',
      });

      expect(prisma.invitationCode.findMany).toHaveBeenLastCalledWith({
        where: {
          isSample: false,
          NOT: { partyTags: { has: 'address-collection' } },
          AND: [
            {
              OR: [
                { subEventRsvps: { none: { subEventId: 'welcome-public' } } },
                {
                  subEventRsvps: {
                    some: { subEventId: 'welcome-public', status: 'pending' },
                  },
                },
              ],
            },
          ],
        },
        select: expect.objectContaining({
          id: true,
          code: true,
          guestName: true,
        }),
      });
      expect(publicPending.map((g) => g.id)).toEqual(['pub-no-row']);

      delete (prisma as any).subEvent;
    });

    it('filters by partyGroup, status, addressFilter, dietaryFilter, and multi-field searchQuery matching dashboard table', async () => {
      const records = [
        {
          id: 'c1',
          guestName: 'Maya Lin',
          code: 'MAYA26',
          email: 'maya@example.com',
          plusOneFirstName: 'Alex',
          plusOneLastName: 'Rivera',
          partyGroup: 'Bride Side',
          partyTags: ['bridal-party'],
          dietaryNotes: 'Gluten-free',
          addressLine1: '100 Market St',
          city: 'San Francisco',
          state: 'CA',
          zipCode: '94105',
          used: false,
        },
        {
          id: 'c2',
          guestName: 'Noah Patel',
          code: 'NOAH26',
          email: 'noah@example.com',
          partyGroup: 'Bride Side',
          partyTags: ['college'],
          dietaryNotes: 'Gluten-free',
          addressLine1: '',
          city: '',
          state: '',
          zipCode: '',
          used: false,
        },
        {
          id: 'c3',
          guestName: 'Liam Chen',
          code: 'LIAM26',
          email: 'liam@example.com',
          partyGroup: 'Groom Side',
          partyTags: ['bridal-party'],
          dietaryNotes: 'Vegan',
          addressLine1: '',
          city: '',
          state: '',
          zipCode: '',
          used: true,
        },
      ];

      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(records);

      const missingAddressMatches = await BroadcastService.resolveTargetGuests({
        partyGroup: 'Bride Side',
        status: 'unused',
        addressFilter: 'missing',
        dietaryFilter: 'gluten-free',
      });
      expect(missingAddressMatches.map((r) => r.id)).toEqual(['c2']);

      const multiFieldPlusOneMatches = await BroadcastService.resolveTargetGuests({
        searchQuery: 'rivera',
        addressFilter: 'complete',
      });
      expect(multiFieldPlusOneMatches.map((r) => r.id)).toEqual(['c1']);
    });

    it('renders {{rsvpUrl}} across renderPreview, sendTestBroadcast, and sendBroadcast using AppConfig.baseUrl or requestOrigin fallback', async () => {
      // 1. Configured AppConfig.baseUrl in renderPreview
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        baseUrl: 'https://celebrate.example.com/',
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
      });
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
        {
          id: 'g-url-1',
          guestName: 'Clara Oswald',
          code: 'CLARA+1',
          email: 'clara@example.com',
        },
      ]);

      const preview = await BroadcastService.renderPreview({
        channel: 'EMAIL',
        subject: 'RSVP for {{guestName}}',
        body: 'Link: {{rsvpUrl}}',
        targetFilters: { searchQuery: 'Clara' },
      });

      expect(preview.body).toBe('Link: https://celebrate.example.com/guest?code=CLARA%2B1');
      expect(preview.recipientCount).toBe(1);
      expect(preview.baseUrlWarning).toBeUndefined();

      // 2. Empty AppConfig.baseUrl in sendTestBroadcast -> falls back to allowed requestOrigin with warning
      const originalAllowedHosts = process.env.ALLOWED_HOSTS;
      process.env.ALLOWED_HOSTS = `${originalAllowedHosts || 'localhost'},selfhosted.wedding.local`;
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      try {
        (getAppConfig as jest.Mock).mockResolvedValueOnce({
          baseUrl: '   ',
          contactEmail: 'host@example.com',
          weddingDate: new Date('2026-10-25'),
          venueName: 'Grand Hall',
          emailProvider: 'smtp',
        });

        const testRes = await BroadcastService.sendTestBroadcast({
          channel: 'EMAIL',
          subject: 'Test for {{guestName}}',
          body: 'Tap {{rsvpUrl}}',
          requestOrigin: 'https://selfhosted.wedding.local',
        });

        expect(testRes.body).toBe('Tap https://selfhosted.wedding.local/guest?code=SAMPLE2026');
        expect(testRes.baseUrlWarning).toContain('https://selfhosted.wedding.local');

        // 2b. Unapproved requestOrigin (not in ALLOWED_HOSTS) falls back safely to http://localhost:3000
        (getAppConfig as jest.Mock).mockResolvedValueOnce({
          baseUrl: '',
          contactEmail: 'host@example.com',
          weddingDate: new Date('2026-10-25'),
          venueName: 'Grand Hall',
          emailProvider: 'smtp',
        });

        const unapprovedRes = await BroadcastService.sendTestBroadcast({
          channel: 'EMAIL',
          subject: 'Test for {{guestName}}',
          body: 'Tap {{rsvpUrl}}',
          requestOrigin: 'https://untrusted.attacker.example',
        });

        expect(unapprovedRes.body).toBe('Tap http://localhost:3000/guest?code=SAMPLE2026');
        expect(unapprovedRes.baseUrlWarning).toContain('http://localhost:3000');

        // 3. Dispatch via sendBroadcast resolves personalized {{rsvpUrl}} per recipient
        (getAppConfig as jest.Mock).mockResolvedValueOnce({
          baseUrl: 'https://celebrate.example.com',
          weddingDate: new Date('2026-10-25'),
          venueName: 'Grand Hall',
          emailProvider: 'smtp',
          broadcastBatchSize: 10,
          broadcastBatchDelayMs: 0,
        });
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
          {
            id: 'g-disp-1',
            guestName: 'Rory Williams',
            code: 'RORY2026',
            email: 'rory@example.com',
          },
        ]);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
          id: 'bm-url-1',
          status: 'SENDING',
        });
        (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValueOnce({
          id: 'br-url-1',
        });
        (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
          id: 'bm-url-1',
          status: 'SENT',
          sentCount: 1,
          failedCount: 0,
        });

        await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'Reminder for {{guestName}}',
          body: 'Confirm at {{rsvpUrl}}',
        });

        expect(sendEmailSpy).toHaveBeenLastCalledWith({
          to: 'rory@example.com',
          subject: 'Reminder for Rory Williams',
          body: 'Confirm at https://celebrate.example.com/guest?code=RORY2026',
        });
      } finally {
        sendEmailSpy.mockRestore();
        warnSpy.mockRestore();
        if (originalAllowedHosts === undefined) {
          delete process.env.ALLOWED_HOSTS;
        } else {
          process.env.ALLOWED_HOSTS = originalAllowedHosts;
        }
      }
    });

    it('renders themed htmlBody in EMAIL renderPreview for stationery cards and strips [CARD:...] directive on SMS', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        partner1Name: 'Sarah',
        partner2Name: 'Dan',
        weddingDate: new Date('2026-10-25T16:00:00Z'),
        venueName: 'Grand Hall',
        venueCity: 'Austin',
        venueState: 'TX',
        colorPrimary: '#2C3E50',
        colorSecondary: '#B8860B',
        baseUrl: 'https://celebrate.example.com',
        emailProvider: 'none',
      });
      (prisma.invitationCode.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'card-guest-1',
        guestName: 'Alice Smith',
        code: 'ALICE2026',
        householdName: 'Smith Family',
        email: 'alice@example.com',
      });

      const emailCardPreview = await BroadcastService.renderPreview({
        channel: 'EMAIL',
        subject: 'You Are Invited: {{coupleNames}}',
        body: '[CARD:formal-invitation]\nDear {{guestName}},\n\nRSVP: {{rsvpUrl}}',
        sampleGuestId: 'card-guest-1',
      });

      expect(emailCardPreview.subject).toBe('You Are Invited: Sarah & Dan');
      expect(emailCardPreview.htmlBody).toBeDefined();
      expect(emailCardPreview.htmlBody).toContain('Sarah &amp; Dan');
      expect(emailCardPreview.htmlBody).toContain('https://calendar.google.com/calendar/render');
      expect(emailCardPreview.htmlBody).toContain('https://celebrate.example.com/guest?code=ALICE2026');

      (prisma.invitationCode.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'card-guest-1',
        guestName: 'Alice Smith',
        code: 'ALICE2026',
        extraFields: { phone: '+15551112222' },
      });

      const smsPreview = await BroadcastService.renderPreview({
        channel: 'SMS',
        body: '[CARD:save-the-date]\nSave the Date, {{guestName}}! {{rsvpUrl}}',
        sampleGuestId: 'card-guest-1',
      });
      expect(smsPreview.body).not.toContain('[CARD:save-the-date]');
      expect(smsPreview.htmlBody).toBeUndefined();
    });

    it('marks recipients FAILED when emailProvider is smtp with blank smtpHost and counts VIEWED recipients in sentCount during per-recipient resend', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        smtpHost: '   ',
        broadcastBatchSize: 10,
        broadcastBatchDelayMs: 0,
      });
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
        { id: 'g-smtp-missing', guestName: 'Unconfigured Guest', code: 'U1', email: 'u@example.com' },
      ]);
      (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
        id: 'bm-smtp-fail',
        status: 'SENDING',
      });
      (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValueOnce({
        id: 'br-smtp-fail',
      });
      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'bm-smtp-fail',
        status: 'FAILED',
        sentCount: 0,
        failedCount: 1,
      });

      await BroadcastService.sendBroadcast({
        channel: 'EMAIL',
        subject: 'Hello',
        body: 'Test',
      });

      expect(prisma.broadcastRecipient.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: { in: [expect.any(String)] } },
          data: expect.objectContaining({
            status: 'FAILED',
            error: expect.stringMatching(/SMTP Host is missing/i),
          }),
        })
      );

      // Per-recipient resend preserves VIEWED rows inside sentCount query
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'bm-resend-single',
        channel: 'EMAIL',
        subject: 'Formal Invite',
        body: 'Welcome {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce([
        {
          id: 'rec-target',
          guestName: 'Resend Target',
          destination: 'target@example.com',
          status: 'SENT',
          invitationCode: { code: 'TARGET26', householdName: 'Target HH' },
        },
      ]);
      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(3)
        .mockResolvedValueOnce(0);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'bm-resend-single',
        status: 'SENT',
        sentCount: 3,
        failedCount: 0,
      });

      await BroadcastService.retryFailedRecipients('bm-resend-single', ['rec-target']);

      expect(prisma.broadcastRecipient.count).toHaveBeenCalledWith({
        where: { broadcastId: 'bm-resend-single', status: { in: ['SENT', 'VIEWED'] } },
      });
    });
  });

  describe('getBroadcastHistory, countBroadcastHistory, and getBroadcastById', () => {
    it('queries BroadcastMessage summary rows without recipients join and defaults to limit=50, page=1', async () => {
      const mockRows = [
        {
          id: 'bc-1',
          channel: 'EMAIL',
          subject: 'Welcome Update',
          body: 'See you soon!',
          status: 'SENT',
          totalRecipients: 400,
          sentCount: 398,
          failedCount: 2,
          createdAt: new Date('2026-06-01T12:00:00Z'),
        },
      ];
      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce(mockRows);

      const history = await BroadcastService.getBroadcastHistory();

      expect(prisma.broadcastMessage.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.broadcastMessage.findMany).toHaveBeenCalledWith({
        where: { siteId: 'global' },
        orderBy: { createdAt: 'desc' },
        take: 50,
        skip: 0,
      });
      expect(prisma.broadcastRecipient.findMany).not.toHaveBeenCalled();
      expect(history).toEqual(mockRows);
      expect(history[0].recipients).toBeUndefined();
    });

    it('caps getBroadcastHistory limit at 100 and computes page offset accurately', async () => {
      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce([]);

      await BroadcastService.getBroadcastHistory({ page: 2, limit: 250 });

      expect(prisma.broadcastMessage.findMany).toHaveBeenCalledWith({
        where: { siteId: 'global' },
        orderBy: { createdAt: 'desc' },
        take: 100,
        skip: 100,
      });
    });

    it('counts total BroadcastMessage rows via countBroadcastHistory', async () => {
      (prisma.broadcastMessage.count as jest.Mock).mockResolvedValueOnce(42);

      const total = await BroadcastService.countBroadcastHistory();

      expect(prisma.broadcastMessage.count).toHaveBeenCalledTimes(1);
      expect(total).toBe(42);
    });

    it('fetches paginated, projected broadcast details with aggregate counts via getBroadcastById', async () => {
      const detailRecord = {
        id: 'bc-detail-1',
        channel: 'EMAIL',
        subject: 'Shuttle Departure',
        body: 'Full body text',
        status: 'PARTIALLY_SENT',
        totalRecipients: 2,
        sentCount: 1,
        failedCount: 1,
        createdAt: new Date('2026-06-01T12:00:00Z'),
        recipients: [
          {
            id: 'r-fail',
            guestName: 'Aaron',
            destination: 'aaron@example.com',
            status: 'FAILED',
            error: 'Mailbox unavailable',
          },
          {
            id: 'r-sent',
            guestName: 'Zoe',
            destination: 'zoe@example.com',
            status: 'SENT',
            error: null,
          },
        ],
      };
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce(detailRecord);
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([
        { status: 'FAILED', _count: { _all: 1 } },
        { status: 'SENT', _count: { _all: 1 } },
      ]);

      const result = await BroadcastService.getBroadcastById('bc-detail-1');

      expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledWith({
        where: { id: 'bc-detail-1', siteId: 'global' },
        include: {
          recipients: {
            select: {
              id: true,
              guestName: true,
              destination: true,
              status: true,
              error: true,
            },
            orderBy: [
              { status: 'asc' },
              { guestName: 'asc' },
              { createdAt: 'asc' },
            ],
            take: 50,
            skip: 0,
          },
        },
      });
      expect(prisma.broadcastRecipient.groupBy).toHaveBeenCalledWith({
        by: ['status'],
        where: { broadcastId: 'bc-detail-1' },
        _count: { _all: true },
      });
      expect(result).toEqual({
        ...detailRecord,
        viewedCount: 0,
        pendingCount: 0,
        recipientsPagination: {
          page: 1,
          limit: 50,
          total: 2,
          totalPages: 1,
        },
      });
    });

    it('clamps limit to 100, applies page offset and status filter, and computes cross-page counts in getBroadcastById', async () => {
      const detailRecord = {
        id: 'bc-detail-paged',
        channel: 'EMAIL',
        subject: 'Reception Update',
        body: 'Full body text',
        status: 'PARTIALLY_SENT',
        totalRecipients: 250,
        sentCount: 200,
        failedCount: 30,
        createdAt: new Date('2026-06-01T12:00:00Z'),
        recipients: [
          {
            id: 'r-fail-101',
            guestName: 'Taylor',
            destination: 'taylor@example.com',
            status: 'FAILED',
            error: 'Bounce',
          },
        ],
      };
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce(detailRecord);
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([
        { status: 'FAILED', _count: { _all: 30 } },
        { status: 'PENDING', _count: { _all: 20 } },
        { status: 'SENT', _count: { _all: 140 } },
        { status: 'VIEWED', _count: { _all: 60 } },
      ]);

      const result = await BroadcastService.getBroadcastById('bc-detail-paged', {
        page: 2,
        limit: 500,
        status: 'FAILED',
      });

      expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledWith({
        where: { id: 'bc-detail-paged', siteId: 'global' },
        include: {
          recipients: {
            where: { status: 'FAILED' },
            select: {
              id: true,
              guestName: true,
              destination: true,
              status: true,
              error: true,
            },
            orderBy: [
              { status: 'asc' },
              { guestName: 'asc' },
              { createdAt: 'asc' },
            ],
            take: 100,
            skip: 100,
          },
        },
      });
      expect(result).toEqual({
        ...detailRecord,
        viewedCount: 60,
        pendingCount: 20,
        recipientsPagination: {
          page: 2,
          limit: 100,
          total: 30,
          totalPages: 1,
        },
      });
    });

    it('returns empty recipients and zero pagination totals when a broadcast has zero matching recipients', async () => {
      const emptyRecord = {
        id: 'bc-empty',
        channel: 'SMS',
        subject: null,
        body: 'No recipients yet',
        status: 'SENT',
        totalRecipients: 0,
        sentCount: 0,
        failedCount: 0,
        createdAt: new Date('2026-06-01T12:00:00Z'),
        recipients: [],
      };
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce(emptyRecord);
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([]);

      const result = await BroadcastService.getBroadcastById('bc-empty', {
        page: 1,
        limit: 50,
        status: 'FAILED',
      });

      expect(result).toEqual({
        ...emptyRecord,
        viewedCount: 0,
        pendingCount: 0,
        recipientsPagination: {
          page: 1,
          limit: 50,
          total: 0,
          totalPages: 0,
        },
      });
    });

    it('reconciles failedCount from groupBy for interrupted SENDING broadcasts and falls back when allTotal is 0', async () => {
      const interruptedRecord = {
        id: 'bc-interrupted-sending',
        channel: 'EMAIL',
        subject: 'Interrupted Send',
        body: 'Body text',
        status: 'SENDING',
        totalRecipients: 10,
        sentCount: 4,
        failedCount: 0,
        createdAt: new Date('2026-06-01T12:00:00Z'),
        recipients: [
          {
            id: 'r-fail-1',
            guestName: 'Alex',
            destination: 'alex@example.com',
            status: 'FAILED',
            error: 'SMTP timeout',
          },
        ],
      };
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce(interruptedRecord);
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([
        { status: 'FAILED', _count: { _all: 4 } },
        { status: 'PENDING', _count: { _all: 2 } },
        { status: 'SENT', _count: { _all: 4 } },
      ]);

      const reconciled = await BroadcastService.getBroadcastById('bc-interrupted-sending');
      expect(reconciled?.failedCount).toBe(4);
      expect(reconciled?.pendingCount).toBe(2);
      expect(reconciled?.viewedCount).toBe(0);

      const fallbackRecord = {
        ...interruptedRecord,
        id: 'bc-no-rows',
        failedCount: 3,
        recipients: [],
      };
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce(fallbackRecord);
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([]);

      const fallbackResult = await BroadcastService.getBroadcastById('bc-no-rows');
      expect(fallbackResult?.failedCount).toBe(3);
    });

    it('bounds serialized detail payload for a 400-recipient broadcast far below the unbounded baseline', async () => {
      const unboundedRecipients = Array.from({ length: 400 }, (_, i) => ({
        id: `rec-400-${i}`,
        broadcastId: 'bc-400',
        invitationCodeId: `inv-400-${i}`,
        guestName: `Guest Number ${i + 1}`,
        destination: `guest-${i + 1}@example.com`,
        status: i < 20 ? 'FAILED' : i < 40 ? 'PENDING' : i < 120 ? 'VIEWED' : 'SENT',
        error: i < 20 ? '550 5.1.1 The email account that you tried to reach does not exist' : null,
        sentAt: new Date('2026-06-01T12:05:00Z'),
        createdAt: new Date('2026-06-01T12:00:00Z'),
        updatedAt: new Date('2026-06-01T12:05:00Z'),
      }));
      const baseBroadcast = {
        id: 'bc-400',
        channel: 'EMAIL',
        subject: 'Wedding Weekend Logistics',
        body: 'Dear {{guestName}}, welcome to the wedding weekend!',
        status: 'PARTIALLY_SENT',
        totalRecipients: 400,
        sentCount: 360,
        failedCount: 20,
        createdAt: new Date('2026-06-01T12:00:00Z'),
      };

      const unboundedPayloadBytes = Buffer.byteLength(
        JSON.stringify({ ...baseBroadcast, recipients: unboundedRecipients }),
        'utf8'
      );

      const projectedSlice = unboundedRecipients.slice(0, 50).map((r) => ({
        id: r.id,
        guestName: r.guestName,
        destination: r.destination,
        status: r.status,
        error: r.error,
      }));
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        ...baseBroadcast,
        recipients: projectedSlice,
      });
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([
        { status: 'FAILED', _count: { _all: 20 } },
        { status: 'PENDING', _count: { _all: 20 } },
        { status: 'VIEWED', _count: { _all: 80 } },
        { status: 'SENT', _count: { _all: 280 } },
      ]);

      const boundedResult = await BroadcastService.getBroadcastById('bc-400');
      const boundedPayloadBytes = Buffer.byteLength(JSON.stringify(boundedResult), 'utf8');

      expect(boundedResult?.recipients).toHaveLength(50);
      expect(boundedResult?.recipientsPagination).toEqual({
        page: 1,
        limit: 50,
        total: 400,
        totalPages: 8,
      });
      expect(boundedResult?.viewedCount).toBe(80);
      expect(boundedResult?.pendingCount).toBe(20);
      expect(unboundedPayloadBytes).toBeGreaterThan(90_000);
      expect(boundedPayloadBytes).toBeLessThan(15_000);
      expect(boundedPayloadBytes).toBeLessThan(unboundedPayloadBytes / 6);
    });

    it('keeps serialized summary payload for 25 broadcasts of 400 guests well under 90 KB', async () => {
      const summaryRows = Array.from({ length: 25 }, (_, i) => ({
        id: `bc-bench-${i}`,
        channel: i % 2 === 0 ? 'EMAIL' : 'SMS',
        subject: `Wedding Announcement #${i + 1}: Shuttle & Welcome Reception Details`,
        body: 'Dear {{guestName}}, our shuttle leaves the Grand Hotel lobby promptly at 4:15 PM. Please confirm your seat at {{rsvpUrl}}.',
        targetFilters: { attendanceStatus: 'attending', partyTags: ['Out of Town'] },
        status: 'PARTIALLY_SENT',
        totalRecipients: 400,
        sentCount: 396,
        failedCount: 4,
        scheduledFor: null,
        sentAt: '2026-06-01T18:00:00.000Z',
        createdAt: '2026-06-01T17:59:00.000Z',
        updatedAt: '2026-06-01T18:00:00.000Z',
      }));

      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce(summaryRows);

      const history = await BroadcastService.getBroadcastHistory({ page: 1, limit: 50 });
      const payloadBytes = Buffer.byteLength(
        JSON.stringify({ success: true, data: history }),
        'utf8'
      );

      expect(payloadBytes).toBeLessThan(90 * 1024);
    });

    it('attaches aggregated viewedCount via broadcastRecipient.groupBy when VIEWED recipients exist without joining recipient rows', async () => {
      const mockRows = [
        {
          id: 'bc-viewed-1',
          channel: 'EMAIL',
          subject: 'Formal Invitation',
          body: 'You are invited!',
          status: 'SENT',
          totalRecipients: 10,
          sentCount: 10,
          failedCount: 0,
          createdAt: new Date('2026-06-01T12:00:00Z'),
        },
        {
          id: 'bc-viewed-2',
          channel: 'EMAIL',
          subject: 'Shuttle Update',
          body: 'Bus leaves at 4 PM',
          status: 'SENT',
          totalRecipients: 5,
          sentCount: 5,
          failedCount: 0,
          createdAt: new Date('2026-06-01T11:00:00Z'),
        },
      ];
      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce(mockRows);
      const groupByMock = jest
        .fn()
        .mockResolvedValueOnce([{ broadcastId: 'bc-viewed-1', _count: { _all: 4 } }]);
      (prisma.broadcastRecipient as unknown as { groupBy?: jest.Mock }).groupBy = groupByMock;

      try {
        const history = await BroadcastService.getBroadcastHistory();

        expect(groupByMock).toHaveBeenCalledWith({
          by: ['broadcastId'],
          where: {
            broadcastId: { in: ['bc-viewed-1', 'bc-viewed-2'] },
            status: 'VIEWED',
          },
          _count: { _all: true },
        });
        expect(prisma.broadcastRecipient.findMany).not.toHaveBeenCalled();
        expect(history).toEqual([
          { ...mockRows[0], viewedCount: 4 },
          mockRows[1],
        ]);
      } finally {
        delete (prisma.broadcastRecipient as unknown as { groupBy?: jest.Mock }).groupBy;
      }
    });
  });

  describe('dispatch-scoped SMTP pool lifecycle', () => {
    it('activates enableSmtpPool for EMAIL runs across sendBroadcast, processScheduledBroadcasts, and retryFailedRecipients and closes in finally', async () => {
      const enablePoolSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'enableSmtpPool');
      const closeSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'close');
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });
      const sendSmsSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendSms')
        .mockResolvedValue({ success: true });

      try {
        // 1. Immediate EMAIL sendBroadcast
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
          { id: 'g1', guestName: 'Alice', code: 'A1', email: 'alice@example.com' },
          { id: 'g2', guestName: 'Bob', code: 'B2', email: 'bob@example.com' },
        ]);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
          id: 'bm-pool-1',
          status: 'SENDING',
        });
        (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValue({ status: 'PENDING' });
        (prisma.broadcastRecipient.update as jest.Mock).mockResolvedValue({ status: 'SENT' });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
          id: 'bm-pool-1',
          status: 'SENT',
          sentCount: 2,
          failedCount: 0,
        });

        await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'Pooled Email Broadcast',
          body: 'Hello {{guestName}}',
        });

        expect(enablePoolSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy).toHaveBeenCalledTimes(2);
        expect(closeSpy).toHaveBeenCalledTimes(1);

        // 2. Scheduled EMAIL processScheduledBroadcasts
        enablePoolSpy.mockClear();
        closeSpy.mockClear();
        sendEmailSpy.mockClear();

        (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce([
          {
            id: 'bm-sched-pool',
            channel: 'EMAIL',
            subject: 'Scheduled Pooled Email',
            body: 'Hello {{guestName}}',
            status: 'SCHEDULED',
            scheduledFor: new Date(Date.now() - 1000),
            targetFilters: {},
          },
        ]);
        (prisma.broadcastMessage as unknown as { updateMany: jest.Mock }).updateMany = jest
          .fn()
          .mockResolvedValueOnce({ count: 1 });
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
          { id: 'g1', guestName: 'Alice', code: 'A1', email: 'alice@example.com' },
        ]);
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
          id: 'bm-sched-pool',
          status: 'SENT',
          sentCount: 1,
          failedCount: 0,
        });

        await BroadcastService.processScheduledBroadcasts();

        expect(prisma.broadcastMessage.findUnique).not.toHaveBeenCalled();
        expect(enablePoolSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        expect(closeSpy).toHaveBeenCalledTimes(1);

        // 3. Failed EMAIL retryFailedRecipients
        enablePoolSpy.mockClear();
        closeSpy.mockClear();
        sendEmailSpy.mockClear();

        (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
          id: 'bm-retry-pool',
          channel: 'EMAIL',
          subject: 'Retry Pooled Email',
          body: 'Retry {{guestName}}',
        });
        (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce([
          { id: 'r1', guestName: 'Alice', destination: 'alice@example.com', status: 'FAILED' },
        ]);
        (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
        (prisma.broadcastRecipient.count as jest.Mock)
          .mockResolvedValueOnce(1)
          .mockResolvedValueOnce(0);
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
          id: 'bm-retry-pool',
          status: 'SENT',
          sentCount: 1,
          failedCount: 0,
        });

        await BroadcastService.retryFailedRecipients('bm-retry-pool');

        expect(enablePoolSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        expect(closeSpy).toHaveBeenCalledTimes(1);

        // 4. SMS broadcast does not activate SMTP pool while still calling close() cleanly
        enablePoolSpy.mockClear();
        closeSpy.mockClear();

        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
          {
            id: 'g-sms',
            guestName: 'Phone Guest',
            code: 'P1',
            extraFields: { phone: '+15551234567' },
          },
        ]);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
          id: 'bm-sms-pool-check',
          status: 'SENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
          id: 'bm-sms-pool-check',
          status: 'SENT',
          sentCount: 1,
          failedCount: 0,
        });

        await BroadcastService.sendBroadcast({
          channel: 'SMS',
          body: 'SMS check',
        });

        expect(enablePoolSpy).not.toHaveBeenCalled();
        expect(sendSmsSpy).toHaveBeenCalledTimes(1);
        expect(closeSpy).toHaveBeenCalledTimes(1);

        // 5. Single-message sendTestBroadcast does not activate SMTP pool
        enablePoolSpy.mockClear();
        sendEmailSpy.mockClear();
        await BroadcastService.sendTestBroadcast({
          channel: 'EMAIL',
          subject: 'Single Test',
          body: 'Hello test',
          destination: 'host@example.com',
        });
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        expect(enablePoolSpy).not.toHaveBeenCalled();
      } finally {
        enablePoolSpy.mockRestore();
        closeSpy.mockRestore();
        sendEmailSpy.mockRestore();
        sendSmsSpy.mockRestore();
        delete (prisma.broadcastMessage as unknown as { updateMany?: jest.Mock }).updateMany;
      }
    });

    it('awaits provider.close() in finally even when batch persistence throws mid-broadcast', async () => {
      const enablePoolSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'enableSmtpPool');
      const closeSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'close');
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      try {
        (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
          { id: 'g1', guestName: 'Alice', code: 'A1', email: 'alice@example.com' },
        ]);
        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
          id: 'bm-abort-pool',
          status: 'SENDING',
        });
        (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValueOnce({
          id: 'r1',
          status: 'PENDING',
        });
        (prisma.broadcastRecipient.updateMany as jest.Mock).mockRejectedValueOnce(
          new Error('Database connection lost during persistDispatchBatch')
        );

        await expect(
          BroadcastService.sendBroadcast({
            channel: 'EMAIL',
            subject: 'Abort Cleanup Check',
            body: 'Hello {{guestName}}',
          })
        ).rejects.toThrow('Database connection lost during persistDispatchBatch');

        expect(enablePoolSpy).toHaveBeenCalledTimes(1);
        expect(closeSpy).toHaveBeenCalledTimes(1);
      } finally {
        enablePoolSpy.mockRestore();
        closeSpy.mockRestore();
        sendEmailSpy.mockRestore();
      }
    });
  });

  describe('SQL pushdown, minimal select projections, count-only preview, and bulk SQL retries', () => {
    it('pushes isSample: false and minimal HouseholdMember select projection in resolveTargetGuests when householdMember delegate exists', async () => {
      (prisma as unknown as { householdMember?: { findMany: jest.Mock } }).householdMember = {
        findMany: jest.fn(),
      };
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([
        { id: 'g1', guestName: 'Alice', code: 'A1', email: 'alice@example.com', isSample: false, partyTags: [] },
      ]);

      try {
        await BroadcastService.resolveTargetGuests({ partyGroup: 'Bride' });
        const callArg = (prisma.invitationCode.findMany as jest.Mock).mock.calls[0][0];
        expect(callArg.where).toEqual({
          isSample: false,
          partyGroup: 'Bride',
          NOT: { partyTags: { has: 'address-collection' } },
        });
        expect(callArg).not.toHaveProperty('include');
        expect(callArg.select).toEqual({
          id: true,
          code: true,
          guestName: true,
          householdName: true,
          email: true,
          extraFields: true,
          partyTags: true,
          isSample: true,
          partyGroup: true,
          members: {
            orderBy: { displayOrder: 'asc' },
            select: {
              role: true,
              email: true,
              phone: true,
              displayOrder: true,
            },
          },
        });
        // Unused filter columns should NOT be selected
        expect(callArg.select.addressLine1).toBeUndefined();
        expect(callArg.select.dietaryNotes).toBeUndefined();
        expect(callArg.select.plusOneFirstName).toBeUndefined();
      } finally {
        delete (prisma as unknown as { householdMember?: unknown }).householdMember;
      }
    });

    it('omits isSample: false from SQL where when STATIC_EXPORT=true', async () => {
      const originalStaticExport = process.env.STATIC_EXPORT;
      process.env.STATIC_EXPORT = 'true';
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValueOnce([]);

      try {
        await BroadcastService.resolveTargetGuests({ partyTags: ['VIP'] });
        const callArg = (prisma.invitationCode.findMany as jest.Mock).mock.calls[0][0];
        expect(callArg.where).not.toHaveProperty('isSample');
      } finally {
        if (originalStaticExport === undefined) {
          delete process.env.STATIC_EXPORT;
        } else {
          process.env.STATIC_EXPORT = originalStaticExport;
        }
      }
    });

    it('uses prisma.invitationCode.count and findFirst (at most 1 row) in renderPreview for SQL-expressible EMAIL filters without calling findMany', async () => {
      const countMock = jest.fn().mockResolvedValueOnce(120).mockResolvedValueOnce(5);
      const findFirstMock = jest.fn().mockResolvedValueOnce({
        id: 'g-first',
        guestName: 'First Guest',
        code: 'FIRST26',
        householdName: 'First Family',
        email: 'first@example.com',
      });
      (prisma.invitationCode as unknown as { count?: jest.Mock }).count = countMock;
      (prisma.invitationCode as unknown as { findFirst?: jest.Mock }).findFirst = findFirstMock;

      try {
        const preview = await BroadcastService.renderPreview({
          channel: 'EMAIL',
          subject: 'Hello {{guestName}}',
          body: 'Welcome {{guestName}}!',
          targetFilters: { status: 'unused', partyGroup: 'Bride' },
        });

        expect(countMock).toHaveBeenCalledTimes(2);
        expect(countMock).toHaveBeenNthCalledWith(1, {
          where: {
            isSample: false,
            used: false,
            partyGroup: 'Bride',
            NOT: { partyTags: { has: 'address-collection' } },
          },
        });
        expect(findFirstMock).toHaveBeenCalledTimes(1);
        expect(prisma.invitationCode.findMany).not.toHaveBeenCalled();
        expect(preview.matchedCount).toBe(120);
        expect(preview.recipientCount).toBe(120);
        expect(preview.missingContactCount).toBe(5);
        expect(preview.sampleGuestName).toBe('First Guest');
        expect(preview.destination).toBe('first@example.com');
      } finally {
        delete (prisma.invitationCode as unknown as { count?: jest.Mock }).count;
        delete (prisma.invitationCode as unknown as { findFirst?: jest.Mock }).findFirst;
      }
    });

    it('short-circuits renderPreview with default sample guest when SQL count returns 0', async () => {
      const countMock = jest.fn().mockResolvedValueOnce(0);
      const findFirstMock = jest.fn();
      (prisma.invitationCode as unknown as { count?: jest.Mock }).count = countMock;
      (prisma.invitationCode as unknown as { findFirst?: jest.Mock }).findFirst = findFirstMock;

      try {
        const preview = await BroadcastService.renderPreview({
          channel: 'EMAIL',
          subject: 'Hi {{guestName}}',
          body: 'Test body',
          targetFilters: { partyGroup: 'NonExistent' },
        });

        expect(countMock).toHaveBeenCalledTimes(1);
        expect(findFirstMock).not.toHaveBeenCalled();
        expect(prisma.invitationCode.findMany).not.toHaveBeenCalled();
        expect(preview.matchedCount).toBe(0);
        expect(preview.missingContactCount).toBe(0);
        expect(preview.sampleGuestName).toBe('Jane Doe');
      } finally {
        delete (prisma.invitationCode as unknown as { count?: jest.Mock }).count;
        delete (prisma.invitationCode as unknown as { findFirst?: jest.Mock }).findFirst;
      }
    });

    it('persists changed-destination retry successes and failures in at most 2 bulk $executeRaw SQL queries per batch', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 50,
        broadcastBatchDelayMs: 0,
      });

      const recipients = [
        {
          id: 'r-ok-1',
          invitationCodeId: 'inv-1',
          guestName: 'Alice',
          destination: 'Missing Contact Info',
          status: 'FAILED',
          invitationCode: { code: 'A1', householdName: 'A', email: 'alice.new@example.com', extraFields: null, members: [] },
        },
        {
          id: 'r-ok-2',
          invitationCodeId: 'inv-2',
          guestName: 'Bob',
          destination: 'old@example.com',
          status: 'FAILED',
          invitationCode: { code: 'B1', householdName: 'B', email: 'bob.new@example.com', extraFields: null, members: [] },
        },
        {
          id: 'r-fail-1',
          invitationCodeId: 'inv-3',
          guestName: 'Cara',
          destination: 'old-cara@example.com',
          status: 'FAILED',
          invitationCode: { code: 'C1', householdName: 'C', email: 'cara.bad@example.com', extraFields: null, members: [] },
        },
        {
          id: 'r-fail-2',
          invitationCodeId: 'inv-4',
          guestName: 'Dan',
          destination: 'old-dan@example.com',
          status: 'FAILED',
          invitationCode: { code: 'D1', householdName: 'D', email: 'dan.bad@example.com', extraFields: null, members: [] },
        },
      ];

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-bulk-raw-retry',
        channel: 'EMAIL',
        subject: 'Update',
        body: 'Hi {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const executeRawMock = jest.fn().mockResolvedValue(2);
      (prisma as unknown as { $executeRaw?: jest.Mock }).$executeRaw = executeRawMock;

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockImplementation(async (opts: { to?: string }) => {
          if (opts.to?.includes('.bad@')) {
            return { success: false, error: `550 bounced ${opts.to}` };
          }
          return { success: true };
        });

      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(2);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-bulk-raw-retry',
        status: 'PARTIALLY_SENT',
        sentCount: 2,
        failedCount: 2,
      });

      try {
        const res = await BroadcastService.retryFailedRecipients('b-bulk-raw-retry');

        expect(res.status).toBe('PARTIALLY_SENT');
        expect(prisma.broadcastRecipient.update).not.toHaveBeenCalled();
        expect(executeRawMock).toHaveBeenCalledTimes(2);

        const sqlQueries = executeRawMock.mock.calls.map(([query]) => ({
          text: query.strings.join('?'),
          values: query.values,
        }));

        const sentQuery = sqlQueries.find((q) => q.text.includes('"status" = \'SENT\''));
        const failedQuery = sqlQueries.find((q) => q.text.includes('"status" = \'FAILED\''));

        expect(sentQuery).toBeDefined();
        expect(sentQuery!.text).toContain('UPDATE "BroadcastRecipient"');
        expect(sentQuery!.text).toContain('FROM (VALUES');
        expect(sentQuery!.values).toEqual(
          expect.arrayContaining(['r-ok-1', 'alice.new@example.com', 'r-ok-2', 'bob.new@example.com'])
        );

        expect(failedQuery).toBeDefined();
        expect(failedQuery!.text).toContain('UPDATE "BroadcastRecipient"');
        expect(failedQuery!.text).toContain('FROM (VALUES');
        expect(failedQuery!.values).toEqual(
          expect.arrayContaining([
            'r-fail-1',
            'cara.bad@example.com',
            '550 bounced cara.bad@example.com',
            'r-fail-2',
            'dan.bad@example.com',
            '550 bounced dan.bad@example.com',
          ])
        );
      } finally {
        sendEmailSpy.mockRestore();
        delete (prisma as unknown as { $executeRaw?: jest.Mock }).$executeRaw;
      }
    });

    it('falls back to broadcastRecipient.update with higher bounded concurrency when $executeRaw is unavailable for changed-destination retries', async () => {
      (getAppConfig as jest.Mock).mockResolvedValueOnce({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'smtp',
        broadcastBatchSize: 50,
        broadcastBatchDelayMs: 0,
      });

      const recipients = Array.from({ length: 10 }, (_, i) => ({
        id: `r-fb-${i}`,
        invitationCodeId: `inv-fb-${i}`,
        guestName: `Guest ${i}`,
        destination: 'Missing Contact Info',
        status: 'FAILED',
        invitationCode: {
          code: `C${i}`,
          householdName: `HH${i}`,
          email: `new${i}@example.com`,
          extraFields: null,
          members: [],
        },
      }));

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'b-retry-fb',
        channel: 'EMAIL',
        subject: 'Fallback Retry',
        body: 'Hi {{guestName}}',
      });
      (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce(recipients);

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      let inFlight = 0;
      let maxInFlight = 0;
      (prisma.broadcastRecipient.update as jest.Mock).mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return {};
      });

      (prisma.broadcastRecipient.count as jest.Mock)
        .mockResolvedValueOnce(10)
        .mockResolvedValueOnce(0);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-retry-fb',
        status: 'SENT',
        sentCount: 10,
        failedCount: 0,
      });

      try {
        await BroadcastService.retryFailedRecipients('b-retry-fb');
        expect(prisma.broadcastRecipient.update).toHaveBeenCalledTimes(10);
        expect(maxInFlight).toBeGreaterThan(2);
        expect(maxInFlight).toBeLessThanOrEqual(8);
      } finally {
        sendEmailSpy.mockRestore();
        (prisma.broadcastRecipient.update as jest.Mock).mockReset();
      }
    });
  });

  describe('parallel startup reads, grouped retry status counts, and cursor-paginated streaming', () => {
    let originalGroupBy: unknown;

    beforeEach(() => {
      originalGroupBy = (prisma.broadcastRecipient as unknown as { groupBy?: unknown }).groupBy;
      (prisma.broadcastRecipient as unknown as { groupBy?: jest.Mock }).groupBy = jest.fn();
    });

    afterEach(() => {
      if (originalGroupBy === undefined) {
        delete (prisma.broadcastRecipient as unknown as { groupBy?: unknown }).groupBy;
      } else {
        (prisma.broadcastRecipient as unknown as { groupBy?: unknown }).groupBy = originalGroupBy;
      }
    });

    it('starts broadcastMessage.findUnique and broadcastRecipient.groupBy concurrently in getBroadcastById and returns null when missing', async () => {
      let resolveFindUnique!: (value: unknown) => void;
      let resolveGroupBy!: (value: unknown) => void;

      (prisma.broadcastMessage.findUnique as jest.Mock).mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveFindUnique = resolve;
        })
      );
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveGroupBy = resolve;
        })
      );

      const pendingResult = BroadcastService.getBroadcastById('bc-parallel-missing');

      // Both queries must be initiated before either resolves
      expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledTimes(1);
      expect(prisma.broadcastRecipient.groupBy).toHaveBeenCalledTimes(1);
      expect(prisma.broadcastRecipient.groupBy).toHaveBeenCalledWith({
        by: ['status'],
        where: { broadcastId: 'bc-parallel-missing' },
        _count: { _all: true },
      });

      resolveFindUnique(null);
      resolveGroupBy([]);

      const result = await pendingResult;
      expect(result).toBeNull();
    });

    it('starts getAppConfig and broadcastMessage.findUnique concurrently in retryFailedRecipients and uses a single groupBy query for post-retry status counts', async () => {
      let resolveConfig!: (value: unknown) => void;
      let resolveFindUnique!: (value: unknown) => void;

      (getAppConfig as jest.Mock).mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveConfig = resolve;
        })
      );
      (prisma.broadcastMessage.findUnique as jest.Mock).mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveFindUnique = resolve;
        })
      );

      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValueOnce({ count: 2 });
      (prisma.broadcastRecipient.groupBy as jest.Mock).mockResolvedValueOnce([
        { status: 'SENT', _count: { _all: 3 } },
        { status: 'VIEWED', _count: { _all: 2 } },
        { status: 'FAILED', _count: { _all: 1 } },
      ]);
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
        id: 'b-retry-grouped',
        status: 'PARTIALLY_SENT',
        sentCount: 5,
        failedCount: 1,
      });

      try {
        const pendingRetry = BroadcastService.retryFailedRecipients('b-retry-grouped');

        // Both startup reads must be initiated before either resolves
        expect(getAppConfig).toHaveBeenCalledWith('global');
        expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledTimes(1);

        resolveConfig({
          weddingDate: new Date('2026-10-25'),
          venueName: 'Grand Hall',
          baseUrl: 'https://wedding.example.com',
          emailProvider: 'smtp',
          broadcastBatchSize: 50,
          broadcastBatchDelayMs: 0,
        });
        resolveFindUnique({
          id: 'b-retry-grouped',
          channel: 'EMAIL',
          subject: 'Retry Grouped',
          body: 'Hi {{guestName}}',
        });
        (prisma.broadcastRecipient.findMany as jest.Mock).mockResolvedValueOnce([
          { id: 'r-1', guestName: 'Alice', destination: 'alice@example.com', status: 'FAILED' },
          { id: 'r-2', guestName: 'Bob', destination: 'bob@example.com', status: 'PENDING' },
        ]);

        const result = await pendingRetry;

        expect(prisma.broadcastRecipient.groupBy).toHaveBeenCalledTimes(1);
        expect(prisma.broadcastRecipient.groupBy).toHaveBeenCalledWith({
          by: ['status'],
          where: { broadcastId: 'b-retry-grouped' },
          _count: { _all: true },
        });
        expect(prisma.broadcastRecipient.count).not.toHaveBeenCalled();
        expect(prisma.broadcastMessage.update).toHaveBeenCalledWith({
          where: { id: 'b-retry-grouped', siteId: 'global' },
          data: {
            status: 'PARTIALLY_SENT',
            sentCount: 5,
            failedCount: 1,
          },
        });
        expect(result.status).toBe('PARTIALLY_SENT');
        expect(result.sentCount).toBe(5);
        expect(result.failedCount).toBe(1);
      } finally {
        sendEmailSpy.mockRestore();
      }
    });

    it('streams target guests in bounded cursor-paginated pages during sendBroadcast and reuses one provider across all pages', async () => {
      const page1 = Array.from({ length: 250 }, (_, i) => ({
        id: `guest-${String(i).padStart(3, '0')}`,
        guestName: `Guest ${i}`,
        code: `CODE${i}`,
        email: i === 0 ? null : `guest${i}@example.com`,
        householdName: `HH ${i}`,
      }));
      const page2 = Array.from({ length: 75 }, (_, i) => ({
        id: `guest-${String(250 + i).padStart(3, '0')}`,
        guestName: `Guest ${250 + i}`,
        code: `CODE${250 + i}`,
        email: `guest${250 + i}@example.com`,
        householdName: `HH ${250 + i}`,
      }));

      (prisma as unknown as { $transaction?: jest.Mock }).$transaction = jest.fn(
        async (cb: (tx: typeof prisma) => Promise<unknown>) => cb(prisma)
      );
      const createManyMock = jest.fn().mockResolvedValue({ count: 0 });
      (prisma.broadcastRecipient as unknown as { createMany?: jest.Mock }).createMany =
        createManyMock;

      (prisma.invitationCode.findMany as jest.Mock)
        .mockResolvedValueOnce(page1)
        .mockResolvedValueOnce(page2);
      (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
        id: 'bm-streamed',
        status: 'SENDING',
      });
      (prisma.broadcastRecipient.updateMany as jest.Mock).mockResolvedValue({ count: 50 });
      (prisma.broadcastMessage.update as jest.Mock).mockImplementationOnce(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'bm-streamed',
          ...data,
        })
      );

      const enablePoolSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'enableSmtpPool');
      const closeSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'close');
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      try {
        const result = await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'Streamed Broadcast',
          body: 'Hello {{guestName}}',
        });

        // Two cursor-paginated queries bounded to RECIPIENT_CHUNK_SIZE (250)
        expect(prisma.invitationCode.findMany).toHaveBeenCalledTimes(2);
        expect(prisma.invitationCode.findMany).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            orderBy: { id: 'asc' },
            take: 250,
          })
        );
        expect((prisma.invitationCode.findMany as jest.Mock).mock.calls[0][0]).not.toHaveProperty(
          'cursor'
        );
        expect(prisma.invitationCode.findMany).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            orderBy: { id: 'asc' },
            take: 250,
            cursor: { id: 'guest-249' },
            skip: 1,
          })
        );

        // Each page persisted separately with chunk size <= 250
        expect(createManyMock).toHaveBeenCalledTimes(2);
        expect(createManyMock.mock.calls[0][0].data).toHaveLength(250);
        expect(createManyMock.mock.calls[1][0].data).toHaveLength(75);

        // Single provider lifecycle shared across both pages
        expect(enablePoolSpy).toHaveBeenCalledTimes(1);
        expect(closeSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy).toHaveBeenCalledTimes(324);

        expect(prisma.broadcastMessage.update).toHaveBeenCalledWith({
          where: { id: 'bm-streamed' },
          data: expect.objectContaining({
            status: 'PARTIALLY_SENT',
            totalRecipients: 325,
            sentCount: 324,
            failedCount: 1,
          }),
        });
        expect(result.totalRecipients).toBe(325);
        expect(result.sentCount).toBe(324);
        expect(result.failedCount).toBe(1);
      } finally {
        enablePoolSpy.mockRestore();
        closeSpy.mockRestore();
        sendEmailSpy.mockRestore();
        delete (prisma as unknown as { $transaction?: jest.Mock }).$transaction;
        delete (prisma.broadcastRecipient as unknown as { createMany?: jest.Mock }).createMany;
      }
    });

    it('preserves zero-recipient validation without creating a broadcast record when streamed pages yield no matching guests', async () => {
      // Page 1 returns 250 declined guests; page 2 returns 10 declined guests.
      // With attendanceStatus: 'pending', all rows filter out in memory.
      const page1 = Array.from({ length: 250 }, (_, i) => ({
        id: `declined-${String(i).padStart(3, '0')}`,
        guestName: `Declined ${i}`,
        used: false,
        extraFields: { attendanceStatus: 'declined' },
      }));
      const page2 = Array.from({ length: 10 }, (_, i) => ({
        id: `declined-${String(250 + i).padStart(3, '0')}`,
        guestName: `Declined ${250 + i}`,
        used: false,
        extraFields: { attendanceStatus: 'declined' },
      }));

      (prisma.invitationCode.findMany as jest.Mock)
        .mockResolvedValueOnce(page1)
        .mockResolvedValueOnce(page2);

      await expect(
        BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'No Match',
          body: 'Hello {{guestName}}',
          targetFilters: { attendanceStatus: 'pending' },
        })
      ).rejects.toThrow('No target recipients found matching the filter criteria.');

      expect(prisma.invitationCode.findMany).toHaveBeenCalledTimes(2);
      expect(prisma.broadcastMessage.create).not.toHaveBeenCalled();
    });
  });

  describe('tenant-scoped broadcast queries and mutations', () => {
    it('scopes getBroadcastHistory and countBroadcastHistory to the caller siteId', async () => {
      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce([]);
      (prisma.broadcastMessage.count as jest.Mock).mockResolvedValueOnce(3);

      await BroadcastService.getBroadcastHistory({ page: 1, limit: 25, siteId: 'tenant-a' });
      const total = await BroadcastService.countBroadcastHistory('tenant-a');

      expect(prisma.broadcastMessage.findMany).toHaveBeenCalledWith({
        where: { siteId: 'tenant-a' },
        orderBy: { createdAt: 'desc' },
        take: 25,
        skip: 0,
      });
      expect(prisma.broadcastMessage.count).toHaveBeenCalledWith({
        where: { siteId: 'tenant-a' },
      });
      expect(total).toBe(3);
    });

    it('returns null from getBroadcastById when a broadcast belongs to another tenant', async () => {
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'bc-tenant-b',
        siteId: 'tenant-b',
        channel: 'EMAIL',
        body: 'Private',
        status: 'SENT',
        totalRecipients: 1,
        sentCount: 1,
        failedCount: 0,
        createdAt: new Date('2026-06-01T12:00:00Z'),
        recipients: [],
      });

      const result = await BroadcastService.getBroadcastById('bc-tenant-b', {
        siteId: 'tenant-a',
      });

      expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'bc-tenant-b', siteId: 'tenant-a' },
        })
      );
      expect(result).toBeNull();
    });

    it('rejects retryFailedRecipients with 404 when a broadcast belongs to another tenant', async () => {
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValueOnce({
        id: 'bc-tenant-b',
        siteId: 'tenant-b',
        channel: 'EMAIL',
        body: 'Private',
        status: 'FAILED',
      });

      await expect(
        BroadcastService.retryFailedRecipients('bc-tenant-b', undefined, undefined, 'tenant-a')
      ).rejects.toMatchObject({
        statusCode: 404,
        message: 'Broadcast message not found.',
      });
      expect(prisma.broadcastMessage.findUnique).toHaveBeenCalledWith({
        where: { id: 'bc-tenant-b', siteId: 'tenant-a' },
      });
    });
  });
});
