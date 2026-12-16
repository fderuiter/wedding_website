import { SendBroadcastSchema } from '../schemas';
import { BroadcastService } from '../service';
import { MultiChannelMessagingProvider } from '../providers';
import { prisma } from '@/lib/prisma';
import { getAppConfig } from '@/lib/config';
import { GET as cronGET, POST as cronPOST } from '@/app/api/cron/broadcasts/route';
import { DELETE as scheduleDELETE } from '@/app/api/admin/broadcast/schedule/[id]/route';
import { NextRequest } from 'next/server';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invitationCode: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    broadcastMessage: {
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    broadcastRecipient: {
      create: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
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

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn().mockResolvedValue(true),
  checkAdminAuth: jest.fn().mockResolvedValue(true),
}));

describe('Scheduled Broadcast Dispatch Suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('SendBroadcastSchema Validation', () => {
    it('validates payloads containing a future ISO-8601 scheduledFor timestamp', () => {
      const futureDate = new Date(Date.now() + 86400000).toISOString();
      const payload = {
        channel: 'EMAIL',
        subject: 'Rehearsal Dinner Update',
        body: 'Reminder for rehearsal dinner',
        scheduledFor: futureDate,
      };

      const result = SendBroadcastSchema.safeParse(payload);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.scheduledFor).toBe(futureDate);
      }
    });

    it('rejects payloads with invalid scheduledFor date string', () => {
      const payload = {
        channel: 'EMAIL',
        subject: 'Test',
        body: 'Test body',
        scheduledFor: 'not-a-valid-date',
      };

      const result = SendBroadcastSchema.safeParse(payload);
      expect(result.success).toBe(false);
    });

    it('rejects payloads passing deprecated scheduledAt instead of scheduledFor', () => {
      const futureDate = new Date(Date.now() + 86400000).toISOString();
      const payload = {
        channel: 'EMAIL',
        subject: 'Future Broadcast',
        body: 'Do not dispatch immediately',
        scheduledAt: futureDate,
      };

      const result = SendBroadcastSchema.safeParse(payload);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.some(
            (issue) =>
              issue.code === 'unrecognized_keys' &&
              'keys' in issue &&
              Array.isArray(issue.keys) &&
              issue.keys.includes('scheduledAt'),
          ),
        ).toBe(true);
      }
    });
  });

  describe('BroadcastService.sendBroadcast', () => {
    it('creates a record with SCHEDULED status and skips immediate dispatch when scheduledFor is in the future', async () => {
      const futureTime = new Date(Date.now() + 3600000).toISOString();

      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
        { id: 'guest1', guestName: 'Alice', code: 'A1', email: 'alice@example.com' },
      ]);

      (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
        id: 'msg1',
        channel: 'EMAIL',
        subject: 'Scheduled Reminder',
        body: 'Hi {{guestName}}',
        status: 'SCHEDULED',
        scheduledFor: new Date(futureTime),
        totalRecipients: 1,
        recipients: [],
      });

      const message = await BroadcastService.sendBroadcast({
        channel: 'EMAIL',
        subject: 'Scheduled Reminder',
        body: 'Hi {{guestName}}',
        scheduledFor: futureTime,
      });

      expect(message.status).toBe('SCHEDULED');
      expect(prisma.broadcastMessage.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          status: 'SCHEDULED',
          scheduledFor: new Date(futureTime),
        }),
      });
      // Ensure recipient creation was NOT called during schedule phase
      expect(prisma.broadcastRecipient.create).not.toHaveBeenCalled();
    });

    it('returns baseUrlWarning without include: { recipients: true } when AppConfig.baseUrl is blank for scheduled and immediate sends', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const futureTime = new Date(Date.now() + 3600000).toISOString();

      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
        { id: 'guest1', guestName: 'Alice', code: 'A1', email: 'alice@example.com' },
      ]);
      (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
        id: 'msg-sched-warn',
        status: 'SCHEDULED',
        scheduledFor: new Date(futureTime),
        totalRecipients: 1,
      });

      try {
        const scheduledResult = await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'Scheduled Warning Check',
          body: 'RSVP: {{rsvpUrl}}',
          scheduledFor: futureTime,
        });

        expect((scheduledResult as { baseUrlWarning?: string }).baseUrlWarning).toContain(
          'http://localhost:3000'
        );
        expect((prisma.broadcastMessage.create as jest.Mock).mock.calls[0][0]).not.toHaveProperty(
          'include'
        );

        (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
          id: 'msg-imm-warn',
          status: 'SENDING',
        });
        (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValueOnce({
          id: 'rec-imm-warn',
          status: 'PENDING',
        });
        (prisma.broadcastMessage.update as jest.Mock).mockResolvedValueOnce({
          id: 'msg-imm-warn',
          status: 'SENT',
          sentCount: 1,
          failedCount: 0,
        });

        const immediateResult = await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'Immediate Warning Check',
          body: 'RSVP: {{rsvpUrl}}',
        });

        expect((immediateResult as { baseUrlWarning?: string }).baseUrlWarning).toContain(
          'http://localhost:3000'
        );
        expect((prisma.broadcastMessage.update as jest.Mock).mock.calls[0][0]).not.toHaveProperty(
          'include'
        );
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('dispatches immediately when scheduledFor is not provided', async () => {
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
        { id: 'guest1', guestName: 'Alice', code: 'A1', email: 'alice@example.com' },
      ]);

      (prisma.broadcastMessage.create as jest.Mock).mockResolvedValue({
        id: 'msg2',
        channel: 'EMAIL',
        subject: 'Immediate Announcement',
        body: 'Hello {{guestName}}',
        status: 'SENDING',
      });

      (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValue({
        id: 'rec1',
        broadcastId: 'msg2',
        destination: 'alice@example.com',
        status: 'PENDING',
      });

      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'msg2',
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
      });

      await BroadcastService.sendBroadcast({
        channel: 'EMAIL',
        subject: 'Immediate Announcement',
        body: 'Hello {{guestName}}',
      });

      expect(prisma.broadcastRecipient.create).toHaveBeenCalled();
      expect(prisma.broadcastMessage.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'SENT',
          }),
        })
      );
    });
  });

  describe('BroadcastService.processScheduledBroadcasts', () => {
    it('processes due SCHEDULED broadcasts atomically and resolves dynamic recipients', async () => {
      const pastTime = new Date(Date.now() - 3600000);

      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'msg-due-1',
          channel: 'EMAIL',
          subject: 'Due Announcement',
          body: 'Hi {{guestName}}',
          status: 'SCHEDULED',
          scheduledFor: pastTime,
          targetFilters: {},
        },
      ]);

      (prisma.broadcastMessage.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
        { id: 'guest1', guestName: 'Alice', code: 'A1', email: 'alice@example.com' },
      ]);

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'msg-due-1',
        channel: 'EMAIL',
        subject: 'Due Announcement',
        body: 'Hi {{guestName}}',
        status: 'SENDING',
      });

      (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValue({
        id: 'rec1',
        broadcastId: 'msg-due-1',
        destination: 'alice@example.com',
        status: 'PENDING',
      });

      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'msg-due-1',
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
      });

      const processed = await BroadcastService.processScheduledBroadcasts();

      expect(prisma.broadcastMessage.updateMany).toHaveBeenCalledWith({
        where: { id: 'msg-due-1', status: 'SCHEDULED' },
        data: { status: 'SENDING' },
      });
      expect(processed).toHaveLength(1);
      expect(processed[0].status).toBe('SENT');
    });

    it('skips broadcast if atomic updateMany returns count 0 (concurrent worker lock)', async () => {
      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'msg-locked',
          channel: 'EMAIL',
          subject: 'Locked',
          body: 'Body',
          status: 'SCHEDULED',
          scheduledFor: new Date(),
        },
      ]);

      (prisma.broadcastMessage.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

      const processed = await BroadcastService.processScheduledBroadcasts();
      expect(processed).toHaveLength(0);
    });

    it('re-evaluates saved targetFilters at dispatch time so updated guest responses and addresses take effect', async () => {
      const pastTime = new Date(Date.now() - 60000);

      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'msg-dynamic-filters',
          channel: 'EMAIL',
          subject: 'Address & RSVP Reminder',
          body: 'Hi {{guestName}}, please submit your RSVP and mailing address!',
          status: 'SCHEDULED',
          scheduledFor: pastTime,
          targetFilters: {
            status: 'unused',
            addressStatus: 'missing',
            attendanceStatus: 'pending',
            partyGroup: 'Bride',
          },
        },
      ]);

      (prisma.broadcastMessage.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      // Between schedule time and dispatch time, Alice completed her address & RSVP, while Clara still matches
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'guest-updated',
          guestName: 'Alice Completed',
          code: 'A1',
          email: 'alice@example.com',
          used: false,
          addressLine1: '10 Main St',
          city: 'Seattle',
          state: 'WA',
          zipCode: '98101',
          partyGroup: 'Bride',
          extraFields: { attendanceStatus: 'attending' },
        },
        {
          id: 'guest-still-pending',
          guestName: 'Clara Pending',
          code: 'C1',
          email: 'clara@example.com',
          used: false,
          addressLine1: '',
          city: '',
          state: '',
          zipCode: '',
          partyGroup: 'Bride',
          extraFields: { attendanceStatus: 'pending' },
        },
      ]);

      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'msg-dynamic-filters',
        channel: 'EMAIL',
        subject: 'Address & RSVP Reminder',
        body: 'Hi {{guestName}}, please submit your RSVP and mailing address!',
        status: 'SENDING',
      });

      (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValue({
        id: 'rec-clara',
        broadcastId: 'msg-dynamic-filters',
        destination: 'clara@example.com',
        status: 'PENDING',
      });

      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'msg-dynamic-filters',
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
        totalRecipients: 1,
      });

      const processed = await BroadcastService.processScheduledBroadcasts();

      expect(processed).toHaveLength(1);
      expect(prisma.broadcastRecipient.create).toHaveBeenCalledTimes(1);
      expect(prisma.broadcastRecipient.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            guestName: 'Clara Pending',
            destination: 'clara@example.com',
          }),
        })
      );
      expect(prisma.broadcastMessage.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            totalRecipients: 1,
            sentCount: 1,
          }),
        })
      );
    });

    it('falls back to broadcastRecipient.update capped at concurrency 2 when partial mocks omit updateMany', async () => {
      const pastTime = new Date(Date.now() - 60000);

      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValue([
        {
          id: 'msg-fallback',
          channel: 'EMAIL',
          subject: 'Fallback Concurrency Test',
          body: 'Hi {{guestName}}',
          status: 'SCHEDULED',
          scheduledFor: pastTime,
          targetFilters: {},
        },
      ]);
      (prisma.broadcastMessage.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
      (prisma.invitationCode.findMany as jest.Mock).mockResolvedValue(
        Array.from({ length: 6 }, (_, i) => ({
          id: `g-fb-${i}`,
          guestName: `Guest ${i}`,
          code: `FB${i}`,
          email: `g${i}@example.com`,
        }))
      );
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'msg-fallback',
        channel: 'EMAIL',
        subject: 'Fallback Concurrency Test',
        body: 'Hi {{guestName}}',
        status: 'SENDING',
      });
      (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValue({ status: 'PENDING' });
      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'msg-fallback',
        status: 'SENT',
        sentCount: 6,
        failedCount: 0,
      });

      let inFlight = 0;
      let maxInFlight = 0;
      (prisma.broadcastRecipient.update as jest.Mock).mockImplementation(async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return {};
      });

      try {
        const processed = await BroadcastService.processScheduledBroadcasts();
        expect(processed).toHaveLength(1);
        expect(prisma.broadcastRecipient.update).toHaveBeenCalledTimes(6);
        expect(maxInFlight).toBe(2);
        expect((prisma.broadcastMessage.update as jest.Mock).mock.calls[0][0]).not.toHaveProperty(
          'include'
        );
      } finally {
        (prisma.broadcastRecipient.update as jest.Mock).mockReset();
      }
    });

    it('dispatches multiple due broadcasts concurrently up to a configurable limit, isolates failures, and skips redundant findUnique', async () => {
      const pastTime = new Date(Date.now() - 60000);
      const dueBroadcasts = Array.from({ length: 5 }, (_, i) => ({
        id: `msg-conc-${i}`,
        channel: 'EMAIL',
        subject: `Concurrent Broadcast ${i}`,
        body: 'Hi {{guestName}}',
        status: 'SCHEDULED',
        scheduledFor: pastTime,
        targetFilters: { partyGroup: `Group${i}` },
      }));

      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce(dueBroadcasts);
      (prisma.broadcastMessage.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

      let inFlight = 0;
      let maxInFlight = 0;
      (prisma.invitationCode.findMany as jest.Mock).mockImplementation(async ({ where }: any) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;

        if (where?.partyGroup === 'Group2') {
          throw new Error('Simulated DB error for broadcast 2');
        }
        return [
          {
            id: `guest-${where?.partyGroup}`,
            guestName: `Guest ${where?.partyGroup}`,
            code: 'CODE1',
            email: `guest-${where?.partyGroup}@example.com`,
          },
        ];
      });

      (prisma.broadcastRecipient.create as jest.Mock).mockResolvedValue({ status: 'PENDING' });
      (prisma.broadcastRecipient.update as jest.Mock).mockResolvedValue({ status: 'SENT' });
      (prisma.broadcastMessage.update as jest.Mock).mockImplementation(async ({ where }: any) => ({
        id: where.id,
        status: 'SENT',
        sentCount: 1,
        failedCount: 0,
      }));

      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      try {
        const processed = await BroadcastService.processScheduledBroadcasts(undefined, {
          concurrency: 3,
        });

        // 4 of 5 succeed while broadcast 2 fails in isolation without aborting siblings
        expect(processed).toHaveLength(4);
        expect(processed.map((b) => b.id)).toEqual([
          'msg-conc-0',
          'msg-conc-1',
          'msg-conc-3',
          'msg-conc-4',
        ]);
        expect(maxInFlight).toBeGreaterThan(1);
        expect(maxInFlight).toBeLessThanOrEqual(3);
        // Must skip redundant broadcastMessage.findUnique lookup
        expect(prisma.broadcastMessage.findUnique).not.toHaveBeenCalled();
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining('msg-conc-2'),
          expect.any(Error)
        );
      } finally {
        errorSpy.mockRestore();
        (prisma.invitationCode.findMany as jest.Mock).mockReset();
        (prisma.broadcastMessage.update as jest.Mock).mockReset();
      }
    });

    it('uses prisma.invitationCode.count for future-scheduled sendBroadcast without hydrating guest rows', async () => {
      const futureTime = new Date(Date.now() + 3600000).toISOString();
      const countMock = jest.fn().mockResolvedValueOnce(42);
      (prisma.invitationCode as unknown as { count?: jest.Mock }).count = countMock;

      (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
        id: 'msg-sched-count',
        channel: 'EMAIL',
        subject: 'Future Count-Only',
        body: 'Hi {{guestName}}',
        status: 'SCHEDULED',
        scheduledFor: new Date(futureTime),
        totalRecipients: 42,
      });

      try {
        const message = await BroadcastService.sendBroadcast({
          channel: 'EMAIL',
          subject: 'Future Count-Only',
          body: 'Hi {{guestName}}',
          targetFilters: { status: 'unused', partyGroup: 'Bride' },
          scheduledFor: futureTime,
        });

        expect(countMock).toHaveBeenCalledWith({
          where: {
            isSample: false,
            used: false,
            partyGroup: 'Bride',
            NOT: { partyTags: { has: 'address-collection' } },
          },
        });
        expect(prisma.invitationCode.findMany).not.toHaveBeenCalled();
        expect(message.totalRecipients).toBe(42);
        expect(prisma.broadcastMessage.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            status: 'SCHEDULED',
            totalRecipients: 42,
          }),
        });
      } finally {
        delete (prisma.invitationCode as unknown as { count?: jest.Mock }).count;
      }
    });

    it('starts getAppConfig and due broadcastMessage.findMany concurrently in processScheduledBroadcasts', async () => {
      let resolveConfig!: (value: unknown) => void;
      let resolveFindMany!: (value: unknown) => void;

      (getAppConfig as jest.Mock).mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveConfig = resolve;
        })
      );
      (prisma.broadcastMessage.findMany as jest.Mock).mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveFindMany = resolve;
        })
      );

      const pending = BroadcastService.processScheduledBroadcasts();

      // Both startup reads must be initiated before either resolves
      expect(getAppConfig).toHaveBeenCalledWith('global');
      expect(prisma.broadcastMessage.findMany).toHaveBeenCalledTimes(1);

      resolveConfig({
        weddingDate: new Date('2026-10-25'),
        venueName: 'Grand Hall',
        emailProvider: 'none',
        broadcastBatchSize: 50,
        broadcastBatchDelayMs: 0,
      });
      resolveFindMany([]);

      const processed = await pending;
      expect(processed).toEqual([]);
    });

    it('streams cursor-paginated guest pages during processScheduledBroadcasts and reuses one provider across pages', async () => {
      const pastTime = new Date(Date.now() - 60000);
      const page1 = Array.from({ length: 250 }, (_, i) => ({
        id: `sched-guest-${String(i).padStart(3, '0')}`,
        guestName: `Guest ${i}`,
        code: `SC${i}`,
        email: `sched${i}@example.com`,
      }));
      const page2 = Array.from({ length: 40 }, (_, i) => ({
        id: `sched-guest-${String(250 + i).padStart(3, '0')}`,
        guestName: `Guest ${250 + i}`,
        code: `SC${250 + i}`,
        email: `sched${250 + i}@example.com`,
      }));

      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValueOnce([
        {
          id: 'msg-sched-stream',
          channel: 'EMAIL',
          subject: 'Streamed Scheduled',
          body: 'Hi {{guestName}}',
          status: 'SCHEDULED',
          scheduledFor: pastTime,
          targetFilters: {},
        },
      ]);
      (prisma.broadcastMessage.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
      (prisma.invitationCode.findMany as jest.Mock)
        .mockResolvedValueOnce(page1)
        .mockResolvedValueOnce(page2);
      const createManyMock = jest.fn().mockResolvedValue({ count: 0 });
      (prisma.broadcastRecipient as unknown as { createMany?: jest.Mock }).createMany =
        createManyMock;
      (prisma.broadcastRecipient.update as jest.Mock).mockResolvedValue({ status: 'SENT' });
      (prisma.broadcastMessage.update as jest.Mock).mockImplementationOnce(
        async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'msg-sched-stream',
          ...data,
        })
      );

      const enablePoolSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'enableSmtpPool');
      const closeSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'close');
      const sendEmailSpy = jest
        .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
        .mockResolvedValue({ success: true });

      try {
        const processed = await BroadcastService.processScheduledBroadcasts();

        expect(processed).toHaveLength(1);
        expect(processed[0].totalRecipients).toBe(290);
        expect(processed[0].sentCount).toBe(290);
        expect(processed[0].failedCount).toBe(0);

        expect(prisma.invitationCode.findMany).toHaveBeenCalledTimes(2);
        expect(prisma.invitationCode.findMany).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            orderBy: { id: 'asc' },
            take: 250,
          })
        );
        expect(prisma.invitationCode.findMany).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({
            orderBy: { id: 'asc' },
            take: 250,
            cursor: { id: 'sched-guest-249' },
            skip: 1,
          })
        );
        expect(createManyMock).toHaveBeenCalledTimes(2);
        expect(createManyMock.mock.calls[0][0].data).toHaveLength(250);
        expect(createManyMock.mock.calls[1][0].data).toHaveLength(40);
        expect(enablePoolSpy).toHaveBeenCalledTimes(1);
        expect(closeSpy).toHaveBeenCalledTimes(1);
        expect(sendEmailSpy).toHaveBeenCalledTimes(290);
      } finally {
        enablePoolSpy.mockRestore();
        closeSpy.mockRestore();
        sendEmailSpy.mockRestore();
        delete (prisma.broadcastRecipient as unknown as { createMany?: jest.Mock }).createMany;
      }
    });
  });

  describe('BroadcastService.cancelScheduledBroadcast', () => {
    it('cancels a pending SCHEDULED broadcast', async () => {
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'msg-sched',
        status: 'SCHEDULED',
      });

      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'msg-sched',
        status: 'CANCELLED',
      });

      const result = await BroadcastService.cancelScheduledBroadcast('msg-sched');
      expect(result.status).toBe('CANCELLED');
      expect(prisma.broadcastMessage.update).toHaveBeenCalledWith({
        where: { id: 'msg-sched' },
        data: { status: 'CANCELLED' },
      });
    });

    it('throws error if broadcast is not in SCHEDULED status', async () => {
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'msg-sent',
        status: 'SENT',
      });

      await expect(
        BroadcastService.cancelScheduledBroadcast('msg-sent')
      ).rejects.toThrow('Only pending scheduled broadcasts can be cancelled.');
    });
  });

  describe('API Endpoint Requirements', () => {
    const originalSecret = process.env.CRON_SECRET;

    beforeEach(() => {
      process.env.CRON_SECRET = 'test-cron-secret-123';
    });

    afterAll(() => {
      process.env.CRON_SECRET = originalSecret;
    });

    it('GET /api/cron/broadcasts rejects unauthorized triggers without proper secret', async () => {
      const req = new NextRequest('http://localhost:3000/api/cron/broadcasts', {
        headers: { authorization: 'Bearer wrong-secret' },
      });

      const response = await cronGET(req);
      expect(response.status).toBe(401);
    });

    it('POST /api/cron/broadcasts processes due broadcasts with valid authorization header', async () => {
      (prisma.broadcastMessage.findMany as jest.Mock).mockResolvedValue([]);

      const req = new NextRequest('http://localhost:3000/api/cron/broadcasts', {
        method: 'POST',
        headers: { authorization: 'Bearer test-cron-secret-123' },
      });

      const response = await cronPOST(req);
      expect(response.status).toBe(200);

      const json = await response.json();
      expect(json.success).toBe(true);
      expect(json.processedCount).toBe(0);
    });

    it('DELETE /api/admin/broadcast/schedule/[id] cancels a scheduled broadcast', async () => {
      (prisma.broadcastMessage.findUnique as jest.Mock).mockResolvedValue({
        id: 'sched-1',
        status: 'SCHEDULED',
      });

      (prisma.broadcastMessage.update as jest.Mock).mockResolvedValue({
        id: 'sched-1',
        status: 'CANCELLED',
      });

      const req = new NextRequest('http://localhost:3000/api/admin/broadcast/schedule/sched-1', {
        method: 'DELETE',
      });

      const response = await scheduleDELETE(req, {
        params: Promise.resolve({ id: 'sched-1' }),
      });

      expect(response.status).toBe(200);
      const json = await response.json();
      const cancelledMsg = json.data || json;
      expect(cancelledMsg.status).toBe('CANCELLED');
    });
  });
});
