import { after } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAppConfig } from '@/lib/config';
import { logger } from '@/lib/logger';
import { MultiChannelMessagingProvider } from '@/features/broadcast';
import {
  sendRsvpConfirmationEmail,
  type InvitationWithReceiptData,
} from '../notifications';

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

jest.mock('@/lib/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

describe('RSVP confirmation email notifications', () => {
  const mockGetAppConfig = getAppConfig as jest.MockedFunction<typeof getAppConfig>;
  const mockFindFirst = prisma.invitationCode.findFirst as jest.Mock;
  let sendEmailSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    sendEmailSpy = jest.spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail');
  });

  afterEach(() => {
    sendEmailSpy.mockRestore();
  });

  describe('email address masking via sendRsvpConfirmationEmail', () => {
    it('masks local part while preserving domain across email lengths', async () => {
      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'resend',
        resendApiKey: 're_test_key',
        coupleNames: 'Elena & Marcus',
      } as never);
      sendEmailSpy.mockResolvedValue({ success: true });

      const cases = [
        { email: 'elena@example.com', expected: 'e***a@example.com' },
        { email: 'ab@example.com', expected: 'a***@example.com' },
        { email: 'a@example.com', expected: '***@example.com' },
      ];

      for (const { email, expected } of cases) {
        mockFindFirst.mockResolvedValueOnce({
          id: 'inv-mask',
          code: 'MASK26',
          guestName: 'Elena Rivera',
          email,
          members: [],
          subEventRsvps: [],
        });

        const res = await sendRsvpConfirmationEmail({
          invitationCode: 'MASK26',
          submittedRsvps: [],
        });
        expect(res).toEqual({ status: 'sent', maskedEmail: expected });
      }
    });
  });

  describe('sendRsvpConfirmationEmail', () => {
    it('returns skipped_unconfigured when email provider is disabled or missing credentials', async () => {
      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'none',
      } as never);

      const resNone = await sendRsvpConfirmationEmail({
        invitationCode: 'RIVERA26',
        submittedRsvps: [],
      });
      expect(resNone).toEqual({ status: 'skipped_unconfigured' });
      expect(sendEmailSpy).not.toHaveBeenCalled();

      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'smtp',
        smtpHost: '',
        smtpPort: 587,
        smtpUser: '',
        smtpPass: '',
      } as never);

      const resEmptySmtp = await sendRsvpConfirmationEmail({
        invitationCode: 'RIVERA26',
        submittedRsvps: [],
      });
      expect(resEmptySmtp).toEqual({ status: 'skipped_unconfigured' });
      expect(sendEmailSpy).not.toHaveBeenCalled();

      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'smtp',
        smtpHost: 'smtp.example.org',
        smtpPort: 587,
        smtpUser: 'mailer',
        smtpPass: '',
      } as never);

      const resIncompleteSmtpAuth = await sendRsvpConfirmationEmail({
        invitationCode: 'RIVERA26',
        submittedRsvps: [],
      });
      expect(resIncompleteSmtpAuth).toEqual({ status: 'skipped_unconfigured' });
      expect(sendEmailSpy).not.toHaveBeenCalled();
    });

    it('returns skipped_no_email when household has no valid primary or fallback email', async () => {
      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'resend',
        resendApiKey: 're_test_key',
        coupleNames: 'Elena & Marcus',
      } as never);
      mockFindFirst.mockResolvedValue({
        id: 'inv-1',
        code: 'RIVERA26',
        guestName: 'Elena Rivera',
        email: null,
        members: [{ id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY', email: null }],
        subEventRsvps: [],
      });

      const res = await sendRsvpConfirmationEmail({
        invitationCode: 'RIVERA26',
        submittedRsvps: [],
      });

      expect(res).toEqual({ status: 'skipped_no_email' });
      expect(sendEmailSpy).not.toHaveBeenCalled();
    });

    it('sends an HTML confirmation receipt with saved events, members, and meals and returns maskedEmail', async () => {
      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'resend',
        resendApiKey: 're_test_key',
        coupleNames: 'Elena & Marcus',
        timezone: 'America/Los_Angeles',
      } as never);
      mockFindFirst.mockResolvedValue({
        id: 'inv-1',
        code: 'RIVERA26',
        guestName: 'Elena Rivera',
        householdName: 'The Rivera Family',
        email: 'fallback@example.com',
        members: [
          { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY', email: 'elena@example.com' },
          { id: 'm-2', fullName: 'Marco Rivera', role: 'PARTNER', email: null },
        ],
        subEventRsvps: [
          {
            subEventId: 'se-dinner',
            status: 'attending',
            subEvent: {
              id: 'se-dinner',
              title: 'Wedding Reception',
              startTime: '2026-10-17T23:00:00.000Z',
              locationName: 'Grand Conservatory',
              mealOptions: [
                { id: 'meal-salmon', label: 'Herb-Crusted Salmon', dietaryTags: [] },
                { id: 'meal-risotto', label: 'Wild Mushroom Risotto', dietaryTags: ['Vegetarian'] },
              ],
            },
            memberRsvps: [
              { householdMemberId: 'm-1', status: 'attending', mealOptionId: 'meal-salmon' },
              { householdMemberId: 'm-2', status: 'declined', mealOptionId: null },
            ],
          },
        ],
      });
      sendEmailSpy.mockResolvedValue({ success: true });

      const res = await sendRsvpConfirmationEmail({
        invitationCode: 'RIVERA26',
        submittedRsvps: [{ subEventId: 'se-dinner', status: 'attending' }],
      });

      expect(res).toEqual({
        status: 'sent',
        maskedEmail: 'e***a@example.com',
      });
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
      const sentPayload = sendEmailSpy.mock.calls[0][0];
      expect(sentPayload.to).toBe('elena@example.com');
      expect(sentPayload.isHtml).toBe(true);
      expect(sentPayload.subject).toContain('RSVP Confirmation Receipt');
      expect(sentPayload.body).toContain('Wedding Reception');
      expect(sentPayload.body).toContain('Elena Rivera');
      expect(sentPayload.body).toContain('Herb-Crusted Salmon');
      expect(sentPayload.body).toContain('Marco Rivera');
      expect(sentPayload.body).toContain('Declined');
    });

    it('returns failed and logs sanitized warning without throwing when provider returns error or throws', async () => {
      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'sendgrid',
        sendgridApiKey: 'sg_test_key',
        coupleNames: 'Elena & Marcus',
      } as never);
      mockFindFirst.mockResolvedValue({
        id: 'inv-1',
        code: 'RIVERA26',
        guestName: 'Elena Rivera',
        email: 'elena@example.com',
        members: [
          { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY', email: 'elena@example.com' },
        ],
        subEventRsvps: [],
      });
      sendEmailSpy.mockResolvedValue({
        success: false,
        error: 'SMTP rejected elena@example.com for Elena Rivera',
      });

      const resFailed = await sendRsvpConfirmationEmail({
        invitationCode: 'RIVERA26',
        submittedRsvps: [],
      });

      expect(resFailed).toEqual({ status: 'failed' });
      expect(logger.warn).toHaveBeenCalledWith(
        'Failed to send RSVP confirmation receipt email',
        expect.objectContaining({
          reason: expect.not.stringContaining('elena@example.com'),
        })
      );

      sendEmailSpy.mockRejectedValue(new Error('Connection refused for elena@example.com'));
      const resThrown = await sendRsvpConfirmationEmail({
        invitationCode: 'RIVERA26',
        submittedRsvps: [],
      });
      expect(resThrown).toEqual({ status: 'failed' });
    });

    it('reuses receiptSnapshot without querying prisma.invitationCode.findFirst', async () => {
      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'resend',
        resendApiKey: 're_test_key',
        coupleNames: 'Elena & Marcus',
        timezone: 'America/Los_Angeles',
      } as never);
      sendEmailSpy.mockResolvedValue({ success: true });

      const snapshot: InvitationWithReceiptData = {
        id: 'inv-snap-1',
        code: 'SNAP26',
        guestName: 'Elena Rivera',
        householdName: 'The Rivera Family',
        email: 'fallback@example.com',
        members: [
          { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY', email: 'elena@example.com' },
        ],
        subEventRsvps: [
          {
            subEventId: 'se-dinner',
            status: 'attending',
            subEvent: {
              id: 'se-dinner',
              title: 'Wedding Reception',
              startTime: '2026-10-17T23:00:00.000Z',
              locationName: 'Grand Conservatory',
              mealOptions: [
                { id: 'meal-salmon', label: 'Herb-Crusted Salmon', dietaryTags: [] },
              ],
            },
            memberRsvps: [
              { householdMemberId: 'm-1', status: 'attending', mealOptionId: 'meal-salmon' },
            ],
          },
        ],
      };

      const res = await sendRsvpConfirmationEmail({
        invitationCode: 'SNAP26',
        submittedRsvps: [{ subEventId: 'se-dinner', status: 'attending' }],
        receiptSnapshot: snapshot,
      });

      expect(res).toEqual({ status: 'sent', maskedEmail: 'e***a@example.com' });
      expect(mockFindFirst).not.toHaveBeenCalled();
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
      const payload = sendEmailSpy.mock.calls[0][0];
      expect(payload.to).toBe('elena@example.com');
      expect(payload.body).toContain('Wedding Reception');
      expect(payload.body).toContain('Grand Conservatory');
      expect(payload.body).toContain('Herb-Crusted Salmon');
    });

    it('queues delivery via Next.js after() when deliveryMode is after inside a request scope', async () => {
      const runWithAfterScope = (
        globalThis as unknown as {
          __runWithAfterScope: <T>(cb: () => Promise<T>) => Promise<{
            result: T;
            flush: () => Promise<void>;
            pendingCount: () => number;
          }>;
        }
      ).__runWithAfterScope;

      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'resend',
        resendApiKey: 're_test_key',
        coupleNames: 'Elena & Marcus',
      } as never);
      sendEmailSpy.mockResolvedValue({ success: true });

      const snapshot: InvitationWithReceiptData = {
        id: 'inv-after-1',
        code: 'AFTER26',
        guestName: 'Elena Rivera',
        email: 'elena@example.com',
        members: [
          { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY', email: 'elena@example.com' },
        ],
        subEventRsvps: [
          {
            subEventId: 'se-ceremony',
            status: 'attending',
            subEvent: {
              id: 'se-ceremony',
              title: 'Ceremony',
              startTime: '2026-10-17T20:00:00.000Z',
              locationName: 'Rose Garden',
            },
            memberRsvps: [
              { householdMemberId: 'm-1', status: 'attending', mealOptionId: null },
            ],
          },
        ],
      };

      const { result, flush, pendingCount } = await runWithAfterScope(() =>
        sendRsvpConfirmationEmail({
          invitationCode: 'AFTER26',
          submittedRsvps: [{ subEventId: 'se-ceremony', status: 'attending' }],
          receiptSnapshot: snapshot,
          deliveryMode: 'after',
        })
      );

      expect(result).toEqual({ status: 'queued', maskedEmail: 'e***a@example.com' });
      expect(mockFindFirst).not.toHaveBeenCalled();
      expect(after).toHaveBeenCalledTimes(1);
      expect(pendingCount()).toBe(1);
      expect(sendEmailSpy).not.toHaveBeenCalled();

      await flush();
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
      expect(sendEmailSpy.mock.calls[0][0].to).toBe('elena@example.com');
      expect(sendEmailSpy.mock.calls[0][0].body).toContain('Rose Garden');
    });

    it('falls back to inline delivery when deliveryMode is after outside a Next.js request scope', async () => {
      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'resend',
        resendApiKey: 're_test_key',
        coupleNames: 'Elena & Marcus',
      } as never);
      sendEmailSpy.mockResolvedValue({ success: true });

      const snapshot: InvitationWithReceiptData = {
        id: 'inv-fallback-1',
        code: 'FALLBACK26',
        guestName: 'Elena Rivera',
        email: 'elena@example.com',
        members: [
          { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY', email: 'elena@example.com' },
        ],
        subEventRsvps: [],
      };

      const res = await sendRsvpConfirmationEmail({
        invitationCode: 'FALLBACK26',
        submittedRsvps: [],
        receiptSnapshot: snapshot,
        deliveryMode: 'after',
      });

      expect(res).toEqual({ status: 'sent', maskedEmail: 'e***a@example.com' });
      expect(mockFindFirst).not.toHaveBeenCalled();
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
    });

    it('skips synchronously without scheduling after() when unconfigured or missing email', async () => {
      const runWithAfterScope = (
        globalThis as unknown as {
          __runWithAfterScope: <T>(cb: () => Promise<T>) => Promise<{
            result: T;
            flush: () => Promise<void>;
            pendingCount: () => number;
          }>;
        }
      ).__runWithAfterScope;

      mockGetAppConfig.mockResolvedValue({ emailProvider: 'none' } as never);
      const unconfigured = await runWithAfterScope(() =>
        sendRsvpConfirmationEmail({
          invitationCode: 'SKIP26',
          deliveryMode: 'after',
        })
      );
      expect(unconfigured.result).toEqual({ status: 'skipped_unconfigured' });
      expect(unconfigured.pendingCount()).toBe(0);
      expect(after).not.toHaveBeenCalled();

      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'resend',
        resendApiKey: 're_test_key',
      } as never);
      const noEmail = await runWithAfterScope(() =>
        sendRsvpConfirmationEmail({
          invitationCode: 'SKIP26',
          deliveryMode: 'after',
          receiptSnapshot: {
            id: 'inv-no-email',
            code: 'SKIP26',
            guestName: 'No Email Guest',
            email: null,
            members: [{ id: 'm-1', fullName: 'No Email Guest', role: 'PRIMARY', email: null }],
            subEventRsvps: [],
          },
        })
      );
      expect(noEmail.result).toEqual({ status: 'skipped_no_email' });
      expect(noEmail.pendingCount()).toBe(0);
      expect(after).not.toHaveBeenCalled();
    });

    it('catches and logs sanitized background send errors inside after() without unhandled rejection', async () => {
      const runWithAfterScope = (
        globalThis as unknown as {
          __runWithAfterScope: <T>(cb: () => Promise<T>) => Promise<{
            result: T;
            flush: () => Promise<void>;
            pendingCount: () => number;
          }>;
        }
      ).__runWithAfterScope;

      mockGetAppConfig.mockResolvedValue({
        emailProvider: 'sendgrid',
        sendgridApiKey: 'sg_test_key',
        coupleNames: 'Elena & Marcus',
      } as never);
      sendEmailSpy.mockRejectedValueOnce(new Error('SMTP timeout for elena@example.com'));

      const { result, flush } = await runWithAfterScope(() =>
        sendRsvpConfirmationEmail({
          invitationCode: 'ERR26',
          deliveryMode: 'after',
          receiptSnapshot: {
            id: 'inv-err-1',
            code: 'ERR26',
            guestName: 'Elena Rivera',
            email: 'elena@example.com',
            members: [
              { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY', email: 'elena@example.com' },
            ],
            subEventRsvps: [],
          },
        })
      );

      expect(result).toEqual({ status: 'queued', maskedEmail: 'e***a@example.com' });
      await expect(flush()).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        'Unexpected error sending RSVP confirmation receipt email',
        expect.objectContaining({
          reason: expect.not.stringContaining('elena@example.com'),
        })
      );
    });
  });
});
