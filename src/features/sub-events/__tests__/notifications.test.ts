import { prisma } from '@/lib/prisma';
import { getAppConfig } from '@/lib/config';
import { logger } from '@/lib/logger';
import { MultiChannelMessagingProvider } from '@/features/broadcast';
import { sendRsvpConfirmationEmail } from '../notifications';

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
  });
});
