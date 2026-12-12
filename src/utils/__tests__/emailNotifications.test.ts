import {
  escapeRegExp,
  isEmailProviderActive,
  isValidEmail,
  preloadBroadcastMessagingHelpers,
  sanitizeEmailFailureReason,
} from '@/utils/emailNotifications';

describe('emailNotifications shared helpers', () => {
  describe('isEmailProviderActive', () => {
    it('returns false for null, undefined, unknown providers, or none', () => {
      expect(isEmailProviderActive(null)).toBe(false);
      expect(isEmailProviderActive(undefined)).toBe(false);
      expect(isEmailProviderActive({ emailProvider: 'none' })).toBe(false);
      expect(isEmailProviderActive({ emailProvider: 'mailgun' })).toBe(false);
    });

    it('returns false for default unconfigured SMTP config with empty host', () => {
      expect(
        isEmailProviderActive({
          emailProvider: 'smtp',
          smtpHost: '',
          smtpPort: 587,
          smtpUser: '',
          smtpPass: '',
        }),
      ).toBe(false);
      expect(isEmailProviderActive({})).toBe(false);
    });

    it('validates SMTP host, allowed ports, and user/password pairing', () => {
      expect(
        isEmailProviderActive({
          emailProvider: 'smtp',
          smtpHost: 'smtp.example.org',
          smtpPort: 587,
        }),
      ).toBe(true);
      expect(
        isEmailProviderActive({
          emailProvider: 'smtp',
          smtpHost: 'smtp.example.org',
          smtpPort: '465',
        }),
      ).toBe(true);
      expect(
        isEmailProviderActive({
          emailProvider: 'smtp',
          smtpHost: 'smtp.example.org',
          smtpPort: '',
        }),
      ).toBe(true);
      expect(
        isEmailProviderActive({
          emailProvider: 'smtp',
          smtpHost: 'smtp.example.org',
          smtpPort: 22,
        }),
      ).toBe(false);
      expect(
        isEmailProviderActive({
          emailProvider: 'smtp',
          smtpHost: 'smtp.example.org',
          smtpPort: 587,
          smtpUser: 'mailer',
          smtpPass: '',
        }),
      ).toBe(false);
      expect(
        isEmailProviderActive({
          emailProvider: 'smtp',
          smtpHost: 'smtp.example.org',
          smtpPort: 587,
          smtpUser: 'mailer',
          hasSmtpPass: true,
        }),
      ).toBe(true);
    });

    it('validates resend and sendgrid credentials including masked has* flags', () => {
      expect(isEmailProviderActive({ emailProvider: 'resend' })).toBe(false);
      expect(isEmailProviderActive({ emailProvider: 'resend', resendApiKey: 're_123' })).toBe(true);
      expect(isEmailProviderActive({ emailProvider: 'resend', hasResendApiKey: true })).toBe(true);

      expect(isEmailProviderActive({ emailProvider: 'sendgrid' })).toBe(false);
      expect(isEmailProviderActive({ emailProvider: 'sendgrid', sendgridApiKey: 'SG.123' })).toBe(
        true,
      );
      expect(isEmailProviderActive({ emailProvider: 'sendgrid', hasSendgridApiKey: true })).toBe(
        true,
      );
    });
  });

  describe('isValidEmail', () => {
    it('accepts valid trimmed emails and rejects invalid or empty values', () => {
      expect(isValidEmail('guest@example.com')).toBe(true);
      expect(isValidEmail('  guest+tag@sub.example.org  ')).toBe(true);
      expect(isValidEmail('')).toBe(false);
      expect(isValidEmail('   ')).toBe(false);
      expect(isValidEmail(null)).toBe(false);
      expect(isValidEmail(undefined)).toBe(false);
      expect(isValidEmail('not-an-email')).toBe(false);
      expect(isValidEmail('missing@domain')).toBe(false);
    });
  });

  describe('escapeRegExp', () => {
    it('escapes all regular expression metacharacters', () => {
      const raw = 'a.b*c+d?e^f$g{1}(2)|[3]\\4';
      const escaped = escapeRegExp(raw);
      expect(new RegExp(escaped).test(raw)).toBe(true);
      expect(escaped).toBe('a\\.b\\*c\\+d\\?e\\^f\\$g\\{1\\}\\(2\\)\\|\\[3\\]\\\\4');
    });
  });

  describe('sanitizeEmailFailureReason', () => {
    it('redacts emails and sensitive literals including regex metacharacters', () => {
      const reason = sanitizeEmailFailureReason(
        new Error('SMTP rejected guest@example.com for Alex (VIP)+1 with order #ORD-99'),
        ['Alex (VIP)+1', '#ORD-99', 'x', null, undefined],
      );
      expect(reason).toBe('SMTP rejected [REDACTED_EMAIL] for [REDACTED] with order [REDACTED]');
    });

    it('falls back to default message for non-string, non-Error values', () => {
      expect(sanitizeEmailFailureReason({ code: 500 }, [])).toBe('Email dispatch failed');
      expect(sanitizeEmailFailureReason(null, [])).toBe('Email dispatch failed');
    });

    it('truncates to 300 characters by default and respects custom maxLength', () => {
      const longMessage = 'A'.repeat(400);
      expect(sanitizeEmailFailureReason(longMessage, [])).toHaveLength(300);
      expect(sanitizeEmailFailureReason(longMessage, [], 240)).toHaveLength(240);
      expect(sanitizeEmailFailureReason(longMessage, [], 50)).toHaveLength(50);
    });
  });

  describe('preloadBroadcastMessagingHelpers', () => {
    it('resolves broadcast helpers and caches the resolved promise', async () => {
      const first = preloadBroadcastMessagingHelpers();
      const second = preloadBroadcastMessagingHelpers();
      expect(second).toBe(first);

      const loaded = await first;
      expect(typeof loaded.MultiChannelMessagingProvider).toBe('function');
      expect(typeof loaded.escapeHtmlEntities).toBe('function');
      expect(typeof loaded.sanitizeEmailSubject).toBe('function');
    });

    it('clears the cached promise after a failed dynamic import so a retry succeeds', async () => {
      jest.resetModules();

      let shouldFail = true;
      jest.doMock('@/features/broadcast', () => {
        if (shouldFail) {
          throw new Error('Transient broadcast import failure');
        }
        return {
          MultiChannelMessagingProvider: jest.fn(),
          escapeHtmlEntities: (v: string) => v,
          sanitizeEmailSubject: (v: string) => v,
        };
      });

      try {
        const isolated = await import('@/utils/emailNotifications');
        await expect(isolated.preloadBroadcastMessagingHelpers()).rejects.toThrow(
          'Transient broadcast import failure',
        );

        shouldFail = false;
        const retried = await isolated.preloadBroadcastMessagingHelpers();
        expect(typeof retried.MultiChannelMessagingProvider).toBe('function');
      } finally {
        jest.dontMock('@/features/broadcast');
      }
    });
  });
});
