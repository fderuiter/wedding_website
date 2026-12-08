import {
  getPaymentDescriptor,
  getPaymentUrl,
} from '../paymentUrls';

describe('paymentUrls utility', () => {
  describe('handle sanitization via getPaymentDescriptor', () => {
    it('returns empty sanitizedHandle for null, undefined, or empty handles', () => {
      expect(getPaymentDescriptor('Venmo', null).sanitizedHandle).toBe('');
      expect(getPaymentDescriptor('Venmo', undefined).sanitizedHandle).toBe('');
      expect(getPaymentDescriptor('Venmo', '   ').sanitizedHandle).toBe('');
    });

    it('sanitizes Venmo handles by removing leading @ and u/', () => {
      expect(getPaymentDescriptor('Venmo', '@happy-couple').sanitizedHandle).toBe('happy-couple');
      expect(getPaymentDescriptor('venmo', 'u/happy-couple').sanitizedHandle).toBe('happy-couple');
      expect(getPaymentDescriptor('Venmo', 'happy-couple').sanitizedHandle).toBe('happy-couple');
    });

    it('sanitizes Cash App handles by removing leading $ and @', () => {
      expect(getPaymentDescriptor('Cash App', '$happycouple').sanitizedHandle).toBe('happycouple');
      expect(getPaymentDescriptor('cashapp', '@happycouple').sanitizedHandle).toBe('happycouple');
      expect(getPaymentDescriptor('Cash App', 'happycouple').sanitizedHandle).toBe('happycouple');
    });

    it('sanitizes PayPal handles by removing leading @ and paypal.me/', () => {
      expect(getPaymentDescriptor('PayPal', '@happycouple').sanitizedHandle).toBe('happycouple');
      expect(getPaymentDescriptor('paypal', 'paypal.me/happycouple').sanitizedHandle).toBe('happycouple');
      expect(getPaymentDescriptor('PayPal', 'happycouple').sanitizedHandle).toBe('happycouple');
    });

    it('preserves full URLs without modification', () => {
      expect(
        getPaymentDescriptor('Venmo', 'https://venmo.com/u/happy-couple').sanitizedHandle
      ).toBe('https://venmo.com/u/happy-couple');
      expect(getPaymentDescriptor('Custom', 'https://example.com/pay').sanitizedHandle).toBe(
        'https://example.com/pay'
      );
    });
  });

  describe('getPaymentUrl & getPaymentDescriptor', () => {
    it('returns null for null, undefined, empty, or whitespace handles', () => {
      expect(getPaymentUrl('Venmo', null)).toBeNull();
      expect(getPaymentUrl('Venmo', undefined)).toBeNull();
      expect(getPaymentUrl('Venmo', '')).toBeNull();
      expect(getPaymentUrl('Venmo', '   ')).toBeNull();
      expect(getPaymentDescriptor('Venmo', '   ')).toMatchObject({
        kind: 'none',
        url: null,
        supportsQrCode: false,
      });
    });

    it('returns null for dangerous URL protocols (XSS prevention)', () => {
      expect(getPaymentUrl('Custom', 'javascript:alert(1)')).toBeNull();
      expect(getPaymentUrl('Custom', 'data:text/html,<script></script>')).toBeNull();
      expect(getPaymentUrl('Custom', 'vbscript:msgbox(1)')).toBeNull();
    });

    it('formats Venmo payment URLs and appends positive contribution amounts', () => {
      expect(getPaymentUrl('Venmo', '@happy-couple')).toBe('https://venmo.com/u/happy-couple');
      expect(getPaymentUrl('venmo', 'happy-couple')).toBe('https://venmo.com/u/happy-couple');
      expect(getPaymentUrl('Venmo', 'u/happy-couple')).toBe('https://venmo.com/u/happy-couple');
      expect(getPaymentUrl('Venmo', 'https://venmo.com/u/happy-couple')).toBe(
        'https://venmo.com/u/happy-couple'
      );
      expect(getPaymentUrl('Venmo', '@happy-couple', 50)).toBe(
        'https://venmo.com/u/happy-couple?txn=pay&amount=50.00'
      );
      expect(getPaymentUrl('Venmo', 'https://venmo.com/u/happy-couple', 75.5)).toBe(
        'https://venmo.com/u/happy-couple?txn=pay&amount=75.50'
      );
      expect(getPaymentUrl('Venmo', '@happy-couple', 0)).toBe('https://venmo.com/u/happy-couple');
      expect(getPaymentUrl('Venmo', '@happy-couple', -10)).toBe('https://venmo.com/u/happy-couple');
    });

    it('formats Cash App payment URLs and appends positive contribution amounts', () => {
      expect(getPaymentUrl('Cash App', '$happycouple')).toBe('https://cash.app/$happycouple');
      expect(getPaymentUrl('cashapp', 'happycouple')).toBe('https://cash.app/$happycouple');
      expect(getPaymentUrl('Cash App', 'https://cash.app/$happycouple')).toBe(
        'https://cash.app/$happycouple'
      );
      expect(getPaymentUrl('Cash App', '$happycouple', 125)).toBe(
        'https://cash.app/$happycouple/125.00'
      );
      expect(getPaymentUrl('Cash App', 'https://cash.app/$happycouple/', 42.25)).toBe(
        'https://cash.app/$happycouple/42.25'
      );
      expect(getPaymentUrl('Cash App', '$happycouple', 0)).toBe('https://cash.app/$happycouple');
    });

    it('formats PayPal payment URLs and appends positive contribution amounts', () => {
      expect(getPaymentUrl('PayPal', '@happycouple')).toBe('https://paypal.me/happycouple');
      expect(getPaymentUrl('paypal', 'paypal.me/happycouple')).toBe(
        'https://paypal.me/happycouple'
      );
      expect(getPaymentUrl('PayPal', 'happycouple')).toBe('https://paypal.me/happycouple');
      expect(getPaymentUrl('PayPal', 'https://paypal.me/happycouple')).toBe(
        'https://paypal.me/happycouple'
      );
      expect(getPaymentUrl('PayPal', '@happycouple', 80)).toBe(
        'https://paypal.me/happycouple/80.00'
      );
      expect(getPaymentUrl('PayPal', 'https://paypal.me/happycouple/', 19.99)).toBe(
        'https://paypal.me/happycouple/19.99'
      );
    });

    it('distinguishes manual Zelle email/phone handles from deep links and omits tel:/mailto: URLs and QR codes', () => {
      expect(getPaymentUrl('Zelle', 'couple@example.com')).toBeNull();
      expect(getPaymentUrl('Zelle', '(555) 123-4567')).toBeNull();
      expect(getPaymentUrl('Zelle', 'Zelle Account')).toBeNull();

      const emailDescriptor = getPaymentDescriptor('Zelle', 'couple@example.com', 100);
      expect(emailDescriptor).toEqual({
        kind: 'manual_zelle',
        providerLabel: 'Zelle',
        rawHandle: 'couple@example.com',
        sanitizedHandle: 'couple@example.com',
        copyValue: 'couple@example.com',
        url: null,
        supportsQrCode: false,
        instructions: expect.stringMatching(/bank's app|banking app|Zelle/i),
      });

      const phoneDescriptor = getPaymentDescriptor('Zelle', '(555) 123-4567', 100);
      expect(phoneDescriptor.kind).toBe('manual_zelle');
      expect(phoneDescriptor.url).toBeNull();
      expect(phoneDescriptor.supportsQrCode).toBe(false);
      expect(phoneDescriptor.copyValue).toBe('(555) 123-4567');

      // Explicit HTTP(S) enrollment URL remains linkable if configured
      expect(getPaymentUrl('Zelle', 'https://enroll.zellepay.com/qr-codes?data=abc')).toBe(
        'https://enroll.zellepay.com/qr-codes?data=abc'
      );
    });

    it('handles Custom and unlisted handle types', () => {
      expect(getPaymentUrl('Custom', 'https://example.com/pay')).toBe('https://example.com/pay');
      expect(getPaymentUrl('Custom', 'gift@example.com')).toBe(
        'mailto:gift@example.com?subject=Wedding%20Gift'
      );
      expect(getPaymentUrl('Custom', 'random-username')).toBeNull();
      expect(getPaymentUrl(null, 'https://example.com/pay')).toBe('https://example.com/pay');
    });

    it('routes PayPal email and phone handles to manual_handle while keeping PayPal.me usernames on https://paypal.me/', () => {
      const emailDescriptor = getPaymentDescriptor(
        'PayPal',
        'couple@example.com',
        100,
        'Honeymoon Fund'
      );
      expect(emailDescriptor).toMatchObject({
        kind: 'manual_handle',
        providerLabel: 'PayPal',
        url: null,
        supportsQrCode: false,
        copyValue: 'couple@example.com',
      });

      const phoneDescriptor = getPaymentDescriptor('PayPal', '(555) 234-5678', 50, 'Honeymoon Fund');
      expect(phoneDescriptor).toMatchObject({
        kind: 'manual_handle',
        providerLabel: 'PayPal',
        url: null,
        supportsQrCode: false,
        copyValue: '(555) 234-5678',
      });

      const meDescriptor = getPaymentDescriptor('PayPal', 'happycouple', 100, 'Honeymoon Fund');
      expect(meDescriptor).toMatchObject({
        kind: 'deep_link',
        url: 'https://paypal.me/happycouple/100.00',
        supportsQrCode: true,
      });
    });

    it('appends note query parameter alongside txn=pay and amount on Venmo deep links', () => {
      const descriptor = getPaymentDescriptor('Venmo', '@alex-and-taylor', 100, 'Stand Mixer');
      expect(descriptor.kind).toBe('deep_link');
      expect(descriptor.url).toBe(
        'https://venmo.com/u/alex-and-taylor?txn=pay&amount=100.00&note=Stand+Mixer'
      );

      const withoutAmount = getPaymentDescriptor('Venmo', '@alex-and-taylor', 0, 'Honeymoon Fund');
      expect(withoutAmount.url).toBe('https://venmo.com/u/alex-and-taylor');
    });
  });
});
