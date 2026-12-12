/** @jest-environment node */

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invitationCode: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
  },
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn(),
}));

jest.mock('@/features/sub-events', () => {
  const actual = jest.requireActual('@/features/sub-events');
  return {
    ...actual,
    subEventService: {
      getRsvpStatus: jest.fn(),
      submitSubEventRsvps: jest.fn(),
    },
  };
});

import { NextRequest } from 'next/server';
import { GET as recoverGet, POST as recoverPost } from '../route';
import { POST as guestLoginPost } from '@/app/api/guest/login/route';
import { POST as validateCodePost } from '@/app/api/registry/validate-code/route';
import { POST as rsvpPost } from '@/app/api/rsvp/route';
import { middleware } from '@/middleware';
import { env } from '@/env';
import { prisma } from '@/lib/prisma';
import { getAppConfig } from '@/lib/config';
import { BroadcastService, MultiChannelMessagingProvider } from '@/features/broadcast';
import { subEventService } from '@/features/sub-events';
import { signGuestToken, GUEST_COOKIE } from '@/core/auth/guest.server';
import {
  signGuestInviteSessionToken,
  GUEST_INVITE_COOKIE,
} from '@/core/auth/guestInviteSession';
import {
  GUEST_PHOTO_COOKIE,
  signPhotoUploadSessionToken,
} from '@/core/auth/photoUploadToken';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';
import {
  RECOVERY_CONFIRMATION_MESSAGE,
  markHouseholdRecoverySent,
} from '@/utils/guestSignInRecovery';

const TEST_HOUSEHOLD_RECOVERY_COOLDOWN_MS = 10 * 60 * 1000;

function expireHouseholdRecoveryCooldowns(): void {
  markHouseholdRecoverySent('__test_prune__', 0, Number.MAX_SAFE_INTEGER);
  markHouseholdRecoverySent('__test_prune__', 0, 0);
}

const mockFindMany = prisma.invitationCode.findMany as jest.Mock;
const mockFindUnique = prisma.invitationCode.findUnique as jest.Mock;
const mockUpdate = prisma.invitationCode.update as jest.Mock;
const mockGetAppConfig = getAppConfig as jest.Mock;
const mockGetRsvpStatus = subEventService.getRsvpStatus as jest.Mock;
const mockSubmitSubEventRsvps = subEventService.submitSubEventRsvps as jest.Mock;

const ACTIVE_EMAIL_CONFIG = {
  partner1Name: 'Eleanor',
  partner2Name: 'Arthur',
  heroTitle: 'Eleanor & Arthur',
  baseUrl: 'https://wedding.example.org',
  emailProvider: 'resend',
  resendApiKey: 're_test_123',
  resendFrom: 'Eleanor & Arthur <rsvp@wedding.example.org>',
  smsProvider: 'none',
};

const ACTIVE_SMS_ONLY_CONFIG = {
  partner1Name: 'Eleanor',
  partner2Name: 'Arthur',
  heroTitle: 'Eleanor & Arthur',
  baseUrl: 'https://wedding.example.org',
  emailProvider: 'smtp',
  smtpHost: '',
  smsProvider: 'twilio',
  twilioAccountSid: 'AC1234567890abcdef',
  twilioAuthToken: 'twilio_secret_token',
  twilioFromNumber: '+15550001111',
};

const INACTIVE_MESSAGING_CONFIG = {
  partner1Name: 'Eleanor',
  partner2Name: 'Arthur',
  heroTitle: 'Eleanor & Arthur',
  baseUrl: 'https://wedding.example.org',
  emailProvider: 'smtp',
  smtpHost: '',
  smsProvider: 'none',
};

describe('/api/guest/recover — Self-Service One-Click Sign-In Link Recovery', () => {
  let sendEmailSpy: jest.SpyInstance;
  let sendSmsSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
    expireHouseholdRecoveryCooldowns();
    mockGetAppConfig.mockResolvedValue(ACTIVE_EMAIL_CONFIG);
    mockFindMany.mockResolvedValue([]);

    sendEmailSpy = jest
      .spyOn(MultiChannelMessagingProvider.prototype, 'sendEmail')
      .mockResolvedValue({ success: true });
    sendSmsSpy = jest
      .spyOn(MultiChannelMessagingProvider.prototype, 'sendSms')
      .mockResolvedValue({ success: true });
  });

  afterEach(async () => {
    await BroadcastService.flushPendingRecoveryDispatches();
    sendEmailSpy.mockRestore();
    sendSmsSpy.mockRestore();
  });

  describe('Middleware & Session Boundary Exemptions', () => {
    it('allows unauthenticated, shared-passcode, photo-QR, and stale/revoked invite cookies without 401 or Set-Cookie', async () => {
      const guestToken = await signGuestToken({
        guest: true,
        exp: Date.now() + 60_000,
      });
      const photoToken = await signPhotoUploadSessionToken({
        v: 1,
        exp: Date.now() + 60_000,
      });
      const staleInviteToken = await signGuestInviteSessionToken({
        code: 'REVOKED99',
        guestName: 'Former Guest',
        exp: Date.now() + 60_000,
      });
      mockFindUnique.mockResolvedValue(null);

      const cookieCases = [
        '',
        `${GUEST_COOKIE}=${guestToken}`,
        `${GUEST_PHOTO_COOKIE}=${photoToken}`,
        `${GUEST_INVITE_COOKIE}=${staleInviteToken}`,
      ];

      for (const [idx, cookieHeader] of cookieCases.entries()) {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          'x-forwarded-for': `198.51.100.${10 + idx}`,
        };
        if (cookieHeader) {
          headers.cookie = cookieHeader;
        }

        const getReq = new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'GET',
          headers,
        });
        const mwGetRes = await middleware(getReq);
        expect(mwGetRes.status).not.toBe(401);
        expect(mwGetRes.status).not.toBe(307);

        const routeGetRes = await recoverGet(getReq);
        expect(routeGetRes.status).toBe(200);
        expect(routeGetRes.headers.get('set-cookie')).toBeNull();

        const postReq = new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers,
          body: JSON.stringify({ identifier: 'Unmatched Person' }),
        });
        const mwPostRes = await middleware(postReq);
        expect(mwPostRes.status).not.toBe(401);
        expect(mwPostRes.status).not.toBe(307);

        const routePostRes = await recoverPost(postReq);
        expect(routePostRes.status).toBe(200);
        expect(routePostRes.headers.get('set-cookie')).toBeNull();
      }
    });
  });

  describe('GET /api/guest/recover Capability Reporting', () => {
    it('reports active email/SMS state without leaking provider credentials', async () => {
      mockGetAppConfig.mockResolvedValueOnce(ACTIVE_EMAIL_CONFIG);
      const emailRes = await recoverGet(
        new NextRequest('http://localhost:3000/api/guest/recover')
      );
      expect(emailRes.status).toBe(200);
      const emailJson = await emailRes.json();
      expect(emailJson.data).toEqual({
        messagingActive: true,
        emailActive: true,
        smsActive: false,
      });
      expect(JSON.stringify(emailJson)).not.toContain('re_test_123');

      mockGetAppConfig.mockResolvedValueOnce(INACTIVE_MESSAGING_CONFIG);
      const inactiveRes = await recoverGet(
        new NextRequest('http://localhost:3000/api/guest/recover')
      );
      const inactiveJson = await inactiveRes.json();
      expect(inactiveJson.data).toEqual({
        messagingActive: false,
        emailActive: false,
        smsActive: false,
      });
    });
  });

  describe('Validation & Provider Guardrails', () => {
    it('returns 400 on invalid JSON, empty input, invalid email, or single-word surname', async () => {
      const badJsonReq = new NextRequest('http://localhost:3000/api/guest/recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{broken',
      });
      expect((await recoverPost(badJsonReq)).status).toBe(400);

      const emptyReq = new NextRequest('http://localhost:3000/api/guest/recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: '   ' }),
      });
      expect((await recoverPost(emptyReq)).status).toBe(400);

      const badEmailReq = new NextRequest('http://localhost:3000/api/guest/recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'not-an-email@' }),
      });
      expect((await recoverPost(badEmailReq)).status).toBe(400);

      const surnameOnlyReq = new NextRequest('http://localhost:3000/api/guest/recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'Mr. Smith' }),
      });
      const surnameRes = await recoverPost(surnameOnlyReq);
      expect(surnameRes.status).toBe(400);
      const surnameJson = await surnameRes.json();
      expect(surnameJson.error).toMatch(/first and last name/i);
      expect(sendEmailSpy).not.toHaveBeenCalled();
    });

    it('returns 503 when neither email nor SMS provider is active', async () => {
      mockGetAppConfig.mockResolvedValueOnce(INACTIVE_MESSAGING_CONFIG);
      const req = new NextRequest('http://localhost:3000/api/guest/recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
      });
      const res = await recoverPost(req);
      expect(res.status).toBe(503);
      expect(sendEmailSpy).not.toHaveBeenCalled();
      expect(sendSmsSpy).not.toHaveBeenCalled();
    });
  });

  describe('Email & SMS One-Click Link Delivery + Anti-Enumeration', () => {
    const invitedHousehold = {
      id: 'inv-vance-1',
      code: 'VANCE2026',
      guestName: 'John & Eleanor Vance',
      householdName: 'The Vance Household',
      email: 'eleanor.vance@example.org',
      plusOneFirstName: 'Clara',
      plusOneLastName: 'Oswald',
      partyTags: ['VIP'],
      extraFields: { phone: '+15552345678' },
      isSample: false,
      members: [
        {
          fullName: 'Eleanor Vance',
          firstName: 'Eleanor',
          lastName: 'Vance',
          role: 'PRIMARY',
          email: 'eleanor.vance@example.org',
          phone: '+15552345678',
          displayOrder: 0,
        },
        {
          fullName: 'Clara Oswald',
          firstName: 'Clara',
          lastName: 'Oswald',
          role: 'PARTNER',
          email: 'clara.oswald@example.org',
          phone: null,
          displayOrder: 1,
        },
        {
          fullName: 'Toby Vance',
          firstName: 'Toby',
          lastName: 'Vance',
          role: 'CHILD',
          email: null,
          phone: null,
          displayOrder: 2,
        },
      ],
    };

    it('sends a personalized /guest?code=<CODE> email link for matched email or adult household name', async () => {
      mockFindMany.mockResolvedValue([invitedHousehold]);

      // 1. Match by adult partner email -> sends directly to partner's email
      const emailReq = new NextRequest('http://localhost:3000/api/guest/recover', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.10',
        },
        body: JSON.stringify({ identifier: 'CLARA.OSWALD@example.org' }),
      });
      const emailRes = await recoverPost(emailReq);
      expect(emailRes.status).toBe(200);
      expect(emailRes.headers.get('set-cookie')).toBeNull();
      const emailJson = await emailRes.json();
      expect(emailJson).toEqual({
        success: true,
        message: RECOVERY_CONFIRMATION_MESSAGE,
      });
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
      expect(sendEmailSpy).toHaveBeenCalledWith({
        to: 'clara.oswald@example.org',
        subject: expect.stringContaining('Eleanor & Arthur'),
        body: expect.stringContaining('https://wedding.example.org/guest?code=VANCE2026'),
      });

      // Reset cooldown to test couple split first+shared-last name ("John Vance" from "John & Eleanor Vance")
      expireHouseholdRecoveryCooldowns();
      sendEmailSpy.mockClear();

      const nameReq = new NextRequest('http://localhost:3000/api/guest/recover', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.11',
        },
        body: JSON.stringify({ identifier: 'John Vance' }),
      });
      const nameRes = await recoverPost(nameReq);
      expect(nameRes.status).toBe(200);
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
      expect(sendEmailSpy).toHaveBeenCalledWith({
        to: 'eleanor.vance@example.org',
        subject: expect.any(String),
        body: expect.stringContaining('https://wedding.example.org/guest?code=VANCE2026'),
      });
    });

    it('dispatches via Twilio SMS when email is unavailable/inactive and SMS is active', async () => {
      mockGetAppConfig.mockResolvedValue(ACTIVE_SMS_ONLY_CONFIG);
      mockFindMany.mockResolvedValue([
        {
          ...invitedHousehold,
          id: 'inv-sms-only',
          code: 'SMSONLY26',
          email: null,
          extraFields: null,
          members: [
            {
              fullName: 'Marcus Sterling',
              firstName: 'Marcus',
              lastName: 'Sterling',
              role: 'PRIMARY',
              email: null,
              phone: '+15559876543',
              displayOrder: 0,
            },
          ],
          guestName: 'Marcus Sterling',
        },
      ]);

      const req = new NextRequest('http://localhost:3000/api/guest/recover', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.12',
        },
        body: JSON.stringify({ identifier: 'Marcus Sterling' }),
      });
      const res = await recoverPost(req);
      expect(res.status).toBe(200);
      expect(sendEmailSpy).not.toHaveBeenCalled();
      expect(sendSmsSpy).toHaveBeenCalledTimes(1);
      expect(sendSmsSpy).toHaveBeenCalledWith({
        to: '+15559876543',
        body: expect.stringContaining('https://wedding.example.org/guest?code=SMSONLY26'),
      });
    });

    it('returns byte-for-byte identical HTTP 200 JSON with zero cookies/leaks across matched, unmatched, honeypot, cooldown, sample, address-collection, child, and ambiguous inputs', async () => {
      const records = [
        invitedHousehold,
        {
          id: 'inv-collect-lead',
          code: 'COLLECT88',
          guestName: 'Prospect Lead',
          email: 'prospect@example.org',
          partyTags: ['address-collection'],
          isSample: false,
          members: [],
        },
        {
          id: 'inv-sample-row',
          code: 'SAMPLE88',
          guestName: 'Sample Household',
          email: 'sample@example.org',
          partyTags: [],
          isSample: true,
          members: [],
        },
        {
          id: 'inv-dup-1',
          code: 'DUPONE26',
          guestName: 'Alex Morgan',
          email: 'alex1@example.org',
          partyTags: [],
          isSample: false,
          members: [],
        },
        {
          id: 'inv-dup-2',
          code: 'DUPTWO26',
          guestName: 'Alex Morgan',
          email: 'alex2@example.org',
          partyTags: [],
          isSample: false,
          members: [],
        },
      ];
      mockFindMany.mockResolvedValue(records);

      const scenarios: Array<{ label: string; body: Record<string, unknown>; expectsSend: boolean }> = [
        {
          label: 'matched household',
          body: { identifier: 'eleanor.vance@example.org' },
          expectsSend: true,
        },
        {
          label: 'cooldown-suppressed repeat household',
          body: { identifier: 'Eleanor Vance' },
          expectsSend: false,
        },
        {
          label: 'unmatched guest',
          body: { identifier: 'nobody.here@example.org' },
          expectsSend: false,
        },
        {
          label: 'honeypot website tripped',
          body: { identifier: 'eleanor.vance@example.org', website: 'https://spam.bot' },
          expectsSend: false,
        },
        {
          label: 'address-collection lead',
          body: { identifier: 'prospect@example.org' },
          expectsSend: false,
        },
        {
          label: 'isSample record',
          body: { identifier: 'sample@example.org' },
          expectsSend: false,
        },
        {
          label: 'child household member name',
          body: { identifier: 'Toby Vance' },
          expectsSend: false,
        },
        {
          label: 'ambiguous duplicate full name',
          body: { identifier: 'Alex Morgan' },
          expectsSend: false,
        },
      ];

      let baselineBodyText: string | null = null;

      for (const [idx, scenario] of scenarios.entries()) {
        resetRateLimitsForTesting();
        sendEmailSpy.mockClear();
        const req = new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': `192.0.2.${20 + idx}`,
          },
          body: JSON.stringify(scenario.body),
        });
        const res = await recoverPost(req);
        expect(res.status).toBe(200);
        expect(res.headers.get('set-cookie')).toBeNull();

        const parsed = await res.json();
        const rawText = JSON.stringify(parsed);
        if (baselineBodyText === null) {
          baselineBodyText = rawText;
        } else {
          expect(rawText).toBe(baselineBodyText);
        }

        expect(parsed).toEqual({
          success: true,
          message: RECOVERY_CONFIRMATION_MESSAGE,
        });
        expect(rawText).not.toContain('VANCE2026');
        expect(rawText).not.toContain('Eleanor Vance');
        expect(sendEmailSpy).toHaveBeenCalledTimes(scenario.expectsSend ? 1 : 0);
      }
    });

    it('allows resending after the per-household cooldown window expires', async () => {
      mockFindMany.mockResolvedValue([invitedHousehold]);
      const baseNow = 1_750_000_000_000;
      const dateSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow);

      try {
        const makeReq = (ip: string) =>
          new NextRequest('http://localhost:3000/api/guest/recover', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': ip,
            },
            body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
          });

        await recoverPost(makeReq('198.51.100.50'));
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);

        // Within 10-minute cooldown window -> suppressed
        dateSpy.mockReturnValue(baseNow + TEST_HOUSEHOLD_RECOVERY_COOLDOWN_MS - 1_000);
        await recoverPost(makeReq('198.51.100.51'));
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);

        // After 10-minute cooldown window -> dispatches again
        dateSpy.mockReturnValue(baseNow + TEST_HOUSEHOLD_RECOVERY_COOLDOWN_MS + 1_000);
        await recoverPost(makeReq('198.51.100.52'));
        expect(sendEmailSpy).toHaveBeenCalledTimes(2);
      } finally {
        dateSpy.mockRestore();
      }
    });

    it('enforces IP AuthLockout (429) on the 6th POST /api/guest/recover attempt even across HTTP 200 responses', async () => {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const req = new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '203.0.113.99',
          },
          body: JSON.stringify({ identifier: `Guest Attempt${attempt}` }),
        });
        const res = await recoverPost(req);
        expect(res.status).toBe(200);
      }

      const sixthReq = new NextRequest('http://localhost:3000/api/guest/recover', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': '203.0.113.99',
        },
        body: JSON.stringify({ identifier: 'Guest AttemptSix' }),
      });
      const sixthRes = await recoverPost(sixthReq);
      expect(sixthRes.status).toBe(429);
    });

    it('completes the one-click /guest?code=<CODE> session exchange and succeeds on POST /api/rsvp', async () => {
      mockFindMany.mockResolvedValue([invitedHousehold]);
      mockFindUnique.mockResolvedValue(invitedHousehold);
      mockUpdate.mockResolvedValue({ ...invitedHousehold, used: true });
      mockGetRsvpStatus.mockResolvedValue({ isOpen: true, closedMessage: '' });
      mockSubmitSubEventRsvps.mockResolvedValue([
        {
          id: 'rsvp-1',
          subEventId: 'sub-ceremony',
          invitationCodeId: invitedHousehold.id,
          status: 'attending',
        },
      ]);

      // Step 1: Request sign-in link via POST /api/guest/recover
      const recoverRes = await recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '203.0.113.77',
          },
          body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
        })
      );
      expect(recoverRes.status).toBe(200);
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);

      // Extract the one-click /guest?code=<CODE> URL from the sent email body
      const sentPayload = sendEmailSpy.mock.calls[0][0] as { body: string };
      const sentBody = String(sentPayload.body);
      const urlMatch = sentBody.match(/https?:\/\/[^\s]+\/guest\?code=([A-Za-z0-9_-]+)/);
      expect(urlMatch).not.toBeNull();
      const extractedCode = decodeURIComponent(urlMatch![1]);
      expect(extractedCode).toBe('VANCE2026');

      // Step 2: Follow /guest?code=<CODE> -> POST /api/registry/validate-code sets guest_invite_session
      const validateRes = await validateCodePost(
        new NextRequest('http://localhost:3000/api/registry/validate-code', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '203.0.113.77',
          },
          body: JSON.stringify({ code: extractedCode }),
        })
      );
      expect(validateRes.status).toBe(200);
      const setCookie = validateRes.headers.get('set-cookie') || '';
      expect(setCookie).toContain(`${GUEST_INVITE_COOKIE}=`);
      const cookiePair = setCookie.split(';')[0];

      // Step 3: Submit POST /api/rsvp using the issued guest_invite_session cookie
      const rsvpRes = await rsvpPost(
        new NextRequest('http://localhost:3000/api/rsvp', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            cookie: cookiePair,
            'x-forwarded-for': '203.0.113.77',
          },
          body: JSON.stringify({
            rsvps: [
              {
                subEventId: '11111111-1111-4111-8111-111111111111',
                status: 'attending',
                plusOneCount: 1,
              },
            ],
          }),
        })
      );
      expect(rsvpRes.status).toBe(200);
      const rsvpJson = await rsvpRes.json();
      expect(rsvpJson.success).toBe(true);
      expect(mockSubmitSubEventRsvps).toHaveBeenCalledWith(
        'VANCE2026',
        expect.arrayContaining([
          expect.objectContaining({
            subEventId: '11111111-1111-4111-8111-111111111111',
            status: 'attending',
          }),
        ]),
        undefined,
        expect.objectContaining({
          onReceiptSnapshot: expect.any(Function),
        })
      );
    });

    it('decouples HTTP 200 response timing from slow outbound providers while reserving cooldown in flight', async () => {
      mockFindMany.mockResolvedValue([invitedHousehold]);
      sendEmailSpy.mockImplementation(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ success: true }), 400);
          })
      );

      const runWithAfterScope = (
        globalThis as unknown as {
          __runWithAfterScope: <T>(cb: () => Promise<T>) => Promise<{
            result: T;
            flush: () => Promise<void>;
            pendingCount: () => number;
          }>;
        }
      ).__runWithAfterScope;

      const backgroundFlushes: Promise<void>[] = [];
      const postTimed = async (identifier: string, ip: string) => {
        const start = performance.now();
        const scoped = await runWithAfterScope(() =>
          recoverPost(
            new NextRequest('http://localhost:3000/api/guest/recover', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-forwarded-for': ip,
              },
              body: JSON.stringify({ identifier }),
            })
          )
        );
        const elapsedMs = performance.now() - start;
        backgroundFlushes.push(scoped.flush());
        const json = await scoped.result.json();
        return { status: scoped.result.status, elapsedMs, json };
      };

      mockFindMany.mockResolvedValueOnce([]);
      const unmatched = await postTimed('nobody.canary@example.org', '198.51.100.61');
      const matched = await postTimed('eleanor.vance@example.org', '198.51.100.62');
      // Sent immediately while the 400ms provider call for the same household is still in flight
      const cooldown = await postTimed('Clara Oswald', '198.51.100.63');

      expect(unmatched.status).toBe(200);
      expect(matched.status).toBe(200);
      expect(cooldown.status).toBe(200);
      expect(matched.json).toEqual({
        success: true,
        message: RECOVERY_CONFIRMATION_MESSAGE,
      });

      expect(matched.elapsedMs).toBeLessThan(200);
      const hasTimingOracle =
        matched.elapsedMs - unmatched.elapsedMs >= 250 &&
        matched.elapsedMs - cooldown.elapsedMs >= 250;
      expect(hasTimingOracle).toBe(false);

      expect(sendEmailSpy).toHaveBeenCalledTimes(1);
      await Promise.all(backgroundFlushes);
      await BroadcastService.flushPendingRecoveryDispatches();
    });

    it('catches background provider errors and clears household cooldown reservations when delivery fails', async () => {
      mockFindMany.mockResolvedValue([invitedHousehold]);
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

      const runWithAfterScope = (
        globalThis as unknown as {
          __runWithAfterScope: <T>(cb: () => Promise<T>) => Promise<{
            result: T;
            flush: () => Promise<void>;
          }>;
        }
      ).__runWithAfterScope;

      try {
        // 1. Provider resolves { success: false } -> cooldown reservation is cleared for retry
        sendEmailSpy.mockResolvedValueOnce({
          success: false,
          error: 'Upstream provider 502 Bad Gateway',
        });

        const failedAttempt = await runWithAfterScope(() =>
          recoverPost(
            new NextRequest('http://localhost:3000/api/guest/recover', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-forwarded-for': '198.51.100.71',
              },
              body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
            })
          )
        );
        expect(failedAttempt.result.status).toBe(200);
        await failedAttempt.flush();
        await BroadcastService.flushPendingRecoveryDispatches();
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);

        // 2. Provider rejects with an exception -> caught internally and cooldown cleared again
        sendEmailSpy.mockRejectedValueOnce(new Error('TLS socket reset'));

        const thrownAttempt = await runWithAfterScope(() =>
          recoverPost(
            new NextRequest('http://localhost:3000/api/guest/recover', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-forwarded-for': '198.51.100.72',
              },
              body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
            })
          )
        );
        expect(thrownAttempt.result.status).toBe(200);
        await thrownAttempt.flush();
        await BroadcastService.flushPendingRecoveryDispatches();
        expect(sendEmailSpy).toHaveBeenCalledTimes(2);

        // 3. Immediate retry succeeds once provider recovers, then enforces cooldown
        sendEmailSpy.mockResolvedValueOnce({ success: true });

        const retrySuccess = await runWithAfterScope(() =>
          recoverPost(
            new NextRequest('http://localhost:3000/api/guest/recover', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-forwarded-for': '198.51.100.73',
              },
              body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
            })
          )
        );
        expect(retrySuccess.result.status).toBe(200);
        await retrySuccess.flush();
        await BroadcastService.flushPendingRecoveryDispatches();
        expect(sendEmailSpy).toHaveBeenCalledTimes(3);

        const postSuccessCooldown = await runWithAfterScope(() =>
          recoverPost(
            new NextRequest('http://localhost:3000/api/guest/recover', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-forwarded-for': '198.51.100.74',
              },
              body: JSON.stringify({ identifier: 'Clara Oswald' }),
            })
          )
        );
        expect(postSuccessCooldown.result.status).toBe(200);
        await postSuccessCooldown.flush();
        await BroadcastService.flushPendingRecoveryDispatches();
        expect(sendEmailSpy).toHaveBeenCalledTimes(3);
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('resolves canonical allowed Host origins when AppConfig.baseUrl is empty, ignores X-Forwarded-Proto when TRUST_PROXY is false, and rejects unapproved fallback origins', async () => {
      const originalAllowedHosts = process.env.ALLOWED_HOSTS;
      const originalTrustProxy = process.env.TRUST_PROXY;
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});

      try {
        mockFindMany.mockResolvedValue([invitedHousehold]);
        mockGetAppConfig.mockResolvedValue({
          ...ACTIVE_EMAIL_CONFIG,
          baseUrl: '',
        });

        process.env.ALLOWED_HOSTS = 'localhost,127.0.0.1,wedding.example.test';
        process.env.TRUST_PROXY = 'false';

        // Simulate standalone server bind URL tainted by untrusted X-Forwarded-Proto: https
        const untrustedProxyReq = new NextRequest('https://0.0.0.0:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            host: 'wedding.example.test',
            'x-forwarded-host': 'attacker.evil.example',
            'x-forwarded-proto': 'https',
            origin: 'https://wedding.example.test',
            'x-forwarded-for': '198.51.100.81',
          },
          body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
        });

        const untrustedRes = await recoverPost(untrustedProxyReq);
        expect(untrustedRes.status).toBe(200);
        await BroadcastService.flushPendingRecoveryDispatches();

        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        const dispatchedUntrustedBody = String(sendEmailSpy.mock.calls[0][0].body);
        expect(dispatchedUntrustedBody).toContain(
          'http://wedding.example.test/guest?code=VANCE2026'
        );
        expect(dispatchedUntrustedBody).not.toContain('0.0.0.0');
        expect(dispatchedUntrustedBody).not.toContain('attacker.evil.example');
        expect(dispatchedUntrustedBody).not.toContain('https://wedding.example.test');

        // Enable TRUST_PROXY=1 -> honors trusted X-Forwarded-Host and X-Forwarded-Proto
        expireHouseholdRecoveryCooldowns();
        sendEmailSpy.mockClear();
        process.env.TRUST_PROXY = '1';

        const trustedProxyReq = new NextRequest('http://127.0.0.1:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            host: '127.0.0.1:3000',
            'x-forwarded-host': 'wedding.example.test',
            'x-forwarded-proto': 'https',
            origin: 'https://wedding.example.test',
            'x-forwarded-for': '198.51.100.82',
          },
          body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
        });

        const trustedRes = await recoverPost(trustedProxyReq);
        expect(trustedRes.status).toBe(200);
        await BroadcastService.flushPendingRecoveryDispatches();
        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        expect(String(sendEmailSpy.mock.calls[0][0].body)).toContain(
          'https://wedding.example.test/guest?code=VANCE2026'
        );

        // Unapproved fallback requestOrigin passed directly to BroadcastService falls back to http://localhost:3000
        expireHouseholdRecoveryCooldowns();
        sendEmailSpy.mockClear();

        await BroadcastService.requestGuestSignInRecoveryLink({
          parsedIdentifier: { kind: 'email', email: 'eleanor.vance@example.org' },
          config: { ...ACTIVE_EMAIL_CONFIG, baseUrl: '' },
          requestOrigin: 'https://unapproved.attacker.example',
          awaitDelivery: true,
        });

        expect(sendEmailSpy).toHaveBeenCalledTimes(1);
        expect(String(sendEmailSpy.mock.calls[0][0].body)).toContain(
          'http://localhost:3000/guest?code=VANCE2026'
        );
        expect(String(sendEmailSpy.mock.calls[0][0].body)).not.toContain(
          'unapproved.attacker.example'
        );
      } finally {
        warnSpy.mockRestore();
        if (originalAllowedHosts === undefined) {
          delete process.env.ALLOWED_HOSTS;
        } else {
          process.env.ALLOWED_HOSTS = originalAllowedHosts;
        }
        if (originalTrustProxy === undefined) {
          delete process.env.TRUST_PROXY;
        } else {
          process.env.TRUST_PROXY = originalTrustProxy;
        }
      }
    });

    it('aborts stalled Twilio SMS fetches via AbortSignal.timeout and clears cooldown for retry', async () => {
      const originalFetch = global.fetch;
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
      sendSmsSpy.mockRestore();

      const smsHousehold = {
        ...invitedHousehold,
        id: 'inv-twilio-timeout',
        code: 'TWILIOTO26',
        email: null,
        extraFields: null,
        guestName: 'Marcus Sterling',
        members: [
          {
            fullName: 'Marcus Sterling',
            firstName: 'Marcus',
            lastName: 'Sterling',
            role: 'PRIMARY',
            email: null,
            phone: '+15559876543',
            displayOrder: 0,
          },
        ],
      };

      try {
        mockFindMany.mockResolvedValue([smsHousehold]);
        mockGetAppConfig.mockResolvedValue({
          ...ACTIVE_SMS_ONLY_CONFIG,
          smsTimeoutMs: 40,
        });

        global.fetch = jest.fn((_url: string | URL | Request, init?: RequestInit) => {
          return new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (signal?.aborted) {
              reject(signal.reason ?? new DOMException('Timed out', 'TimeoutError'));
              return;
            }
            signal?.addEventListener(
              'abort',
              () => {
                reject(signal.reason ?? new DOMException('Timed out', 'TimeoutError'));
              },
              { once: true }
            );
          });
        }) as unknown as typeof fetch;

        const stalledRes = await recoverPost(
          new NextRequest('http://localhost:3000/api/guest/recover', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': '198.51.100.91',
            },
            body: JSON.stringify({ identifier: 'Marcus Sterling' }),
          })
        );
        expect(stalledRes.status).toBe(200);
        expect(timeoutSpy).toHaveBeenCalledWith(40);

        await BroadcastService.flushPendingRecoveryDispatches();
        expect(errorSpy).toHaveBeenCalledWith(
          '[BroadcastService] Guest sign-in link recovery dispatch failed:',
          expect.stringMatching(/Twilio API request timed out after 40ms/i)
        );

        // Cooldown was cleared on timeout, so retry dispatches once Twilio responds 201
        const recoveredFetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 201,
          text: async () => '{}',
        });
        global.fetch = recoveredFetch as unknown as typeof fetch;

        const retryRes = await recoverPost(
          new NextRequest('http://localhost:3000/api/guest/recover', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': '198.51.100.92',
            },
            body: JSON.stringify({ identifier: 'Marcus Sterling' }),
          })
        );
        expect(retryRes.status).toBe(200);
        await BroadcastService.flushPendingRecoveryDispatches();
        expect(recoveredFetch).toHaveBeenCalledTimes(1);
      } finally {
        global.fetch = originalFetch;
        timeoutSpy.mockRestore();
        errorSpy.mockRestore();
        sendSmsSpy = jest
          .spyOn(MultiChannelMessagingProvider.prototype, 'sendSms')
          .mockResolvedValue({ success: true });
      }
    });
  });

  describe('Per-IP Lock Isolation, Early Cooldowns, Targeted Projections & Post-Response after() Dispatch', () => {
    const vanceHousehold = {
      id: 'inv-vance-lock',
      code: 'VANCE2026',
      guestName: 'John & Eleanor Vance',
      householdName: 'The Vance Household',
      email: 'eleanor.vance@example.org',
      plusOneFirstName: 'Clara',
      plusOneLastName: 'Oswald',
      partyTags: ['VIP'],
      extraFields: { phone: '+15552345678' },
      isSample: false,
      members: [
        {
          fullName: 'Eleanor Vance',
          firstName: 'Eleanor',
          lastName: 'Vance',
          role: 'PRIMARY',
          email: 'eleanor.vance@example.org',
          phone: '+15552345678',
          displayOrder: 0,
        },
        {
          fullName: 'Clara Oswald',
          firstName: 'Clara',
          lastName: 'Oswald',
          role: 'PARTNER',
          email: 'clara.oswald@example.org',
          phone: null,
          displayOrder: 1,
        },
      ],
    };

    it('lets 10 concurrent POST /api/guest/login and POST /api/registry/validate-code calls on the same IP succeed without waiting on a slow POST /api/guest/recover request', async () => {
      let releaseSlowRecoveryLookup!: () => void;
      const slowLookupGate = new Promise<void>((resolve) => {
        releaseSlowRecoveryLookup = resolve;
      });

      let recoveryEnteredLookup!: () => void;
      const recoveryStarted = new Promise<void>((resolve) => {
        recoveryEnteredLookup = resolve;
      });

      mockFindMany.mockImplementationOnce(async () => {
        recoveryEnteredLookup();
        await slowLookupGate;
        return [vanceHousehold];
      });
      mockFindUnique.mockResolvedValue(vanceHousehold);

      const sharedVenueIp = '198.51.100.42';
      const slowRecoverPromise = recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            host: 'localhost:3000',
            origin: 'http://localhost:3000',
            'x-forwarded-for': sharedVenueIp,
          },
          body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
        })
      );

      await recoveryStarted;

      let slowRecoveryFinished = false;
      void slowRecoverPromise.then(() => {
        slowRecoveryFinished = true;
      });

      mockFindMany.mockResolvedValue([vanceHousehold]);
      (prisma.invitationCode.findFirst as jest.Mock).mockResolvedValue(vanceHousehold);

      // 10 concurrent POST /api/guest/login requests on the same IP succeed while recovery is still blocked
      const concurrentLoginPromises = Array.from({ length: 10 }, (_, idx) =>
        guestLoginPost(
          new NextRequest('http://localhost:3000/api/guest/login', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              host: 'localhost:3000',
              origin: 'http://localhost:3000',
              'x-forwarded-for': sharedVenueIp,
            },
            body: JSON.stringify({
              passcode: idx % 2 === 0 ? env.GUEST_PASSCODE : 'VANCE2026',
            }),
          })
        )
      );

      const loginResponses = await Promise.all(concurrentLoginPromises);
      expect(slowRecoveryFinished).toBe(false);
      for (const res of loginResponses) {
        expect(res.status).toBe(200);
      }

      // Concurrent POST /api/registry/validate-code requests on the same IP also succeed without waiting on recovery
      const validateCodePromises = Array.from({ length: 10 }, () =>
        validateCodePost(
          new NextRequest('http://localhost:3000/api/registry/validate-code', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              host: 'localhost:3000',
              origin: 'http://localhost:3000',
              'x-forwarded-for': sharedVenueIp,
            },
            body: JSON.stringify({ code: 'VANCE2026' }),
          })
        )
      );

      const validateResponses = await Promise.all(validateCodePromises);
      expect(slowRecoveryFinished).toBe(false);
      for (const res of validateResponses) {
        expect(res.status).toBe(200);
      }

      releaseSlowRecoveryLookup();
      const recoverRes = await slowRecoverPromise;
      expect(recoverRes.status).toBe(200);
    });

    it('preserves TRUST_PROXY=false socket IP anti-spoofing on POST /api/guest/recover without locking out guest logins', async () => {
      const originalTrustProxy = env.TRUST_PROXY;
      (env as { TRUST_PROXY: boolean | number }).TRUST_PROXY = false;
      try {
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          const spoofedReq = new NextRequest('http://localhost:3000/api/guest/recover', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              host: 'localhost:3000',
              origin: 'http://localhost:3000',
              'x-forwarded-for': `203.0.113.${attempt}`,
            },
            body: JSON.stringify({ identifier: `Spoofed Attempt${attempt}` }),
          });
          const res = await recoverPost(spoofedReq);
          expect(res.status).toBe(200);
        }

        // 6th attempt with a fresh spoofed X-Forwarded-For is still blocked on unspoofable loopback socket IP
        const sixthSpoofedReq = new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            host: 'localhost:3000',
            origin: 'http://localhost:3000',
            'x-forwarded-for': '203.0.113.250',
          },
          body: JSON.stringify({ identifier: 'Spoofed AttemptSix' }),
        });
        expect((await recoverPost(sixthSpoofedReq)).status).toBe(429);

        // Meanwhile POST /api/guest/login on the same socket IP still succeeds with 200
        const loginRes = await guestLoginPost(
          new NextRequest('http://localhost:3000/api/guest/login', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              host: 'localhost:3000',
              origin: 'http://localhost:3000',
            },
            body: JSON.stringify({ passcode: env.GUEST_PASSCODE }),
          })
        );
        expect(loginRes.status).toBe(200);
      } finally {
        (env as { TRUST_PROXY: boolean | number }).TRUST_PROXY = originalTrustProxy;
      }
    });

    it('checks identifier and household cooldowns before querying contact data or calling providers', async () => {
      mockFindMany.mockResolvedValue([vanceHousehold]);

      const firstRes = await recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '198.51.100.80',
          },
          body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
        })
      );
      expect(firstRes.status).toBe(200);
      expect(mockFindMany).toHaveBeenCalledTimes(1);
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);

      mockFindMany.mockClear();
      sendEmailSpy.mockClear();

      // Repeat submissions for the same email, honorific/normalized adult name, couple split name, and partner email skip BOTH DB and provider calls
      for (const [idx, repeatIdentifier] of [
        'ELEANOR.VANCE@example.org',
        'Eleanor Vance',
        'Dr. Eleanor Vance',
        'John Vance',
        'clara.oswald@example.org',
      ].entries()) {
        resetRateLimitsForTesting();
        const repeatRes = await recoverPost(
          new NextRequest('http://localhost:3000/api/guest/recover', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': `198.51.100.${81 + idx}`,
            },
            body: JSON.stringify({ identifier: repeatIdentifier }),
          })
        );
        expect(repeatRes.status).toBe(200);
        expect(await repeatRes.json()).toEqual({
          success: true,
          message: RECOVERY_CONFIRMATION_MESSAGE,
        });
      }

      expect(mockFindMany).not.toHaveBeenCalled();
      expect(sendEmailSpy).not.toHaveBeenCalled();
      expect(sendSmsSpy).not.toHaveBeenCalled();

      // Direct household cooldown mark also suppresses outbound provider calls
      resetRateLimitsForTesting();
      expireHouseholdRecoveryCooldowns();
      markHouseholdRecoverySent(vanceHousehold.id);
      const householdCooldownRes = await recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '198.51.100.90',
          },
          body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
        })
      );
      expect(householdCooldownRes.status).toBe(200);
      expect(sendEmailSpy).not.toHaveBeenCalled();
    });

    it('schedules post-response delivery via Next.js after() and clears claimed cooldowns if background delivery fails', async () => {
      mockFindMany.mockResolvedValue([vanceHousehold]);

      const runWithAfterScope = (
        globalThis as unknown as {
          __runWithAfterScope: <T>(cb: () => Promise<T>) => Promise<{
            result: T;
            flush: () => Promise<void>;
            pendingCount: () => number;
          }>;
        }
      ).__runWithAfterScope;

      let resolveProviderCall!: (res: { success: boolean; error?: string }) => void;
      sendEmailSpy.mockImplementationOnce(
        () =>
          new Promise<{ success: boolean; error?: string }>((resolve) => {
            resolveProviderCall = resolve;
          })
      );

      // 1. Response returns HTTP 200 immediately before slow SMTP/API call completes
      const scoped = await runWithAfterScope(() =>
        recoverPost(
          new NextRequest('http://localhost:3000/api/guest/recover', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': '198.51.100.101',
            },
            body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
          })
        )
      );

      expect(scoped.result.status).toBe(200);
      expect(scoped.result.headers.get('set-cookie')).toBeNull();
      expect(await scoped.result.json()).toEqual({
        success: true,
        message: RECOVERY_CONFIRMATION_MESSAGE,
      });
      expect(scoped.pendingCount()).toBe(1);
      expect(sendEmailSpy).not.toHaveBeenCalled();

      // While background task is still queued, duplicate request is already suppressed by claimed cooldown
      mockFindMany.mockClear();
      const duplicateWhilePending = await recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '198.51.100.102',
          },
          body: JSON.stringify({ identifier: 'Eleanor Vance' }),
        })
      );
      expect(duplicateWhilePending.status).toBe(200);
      expect(mockFindMany).not.toHaveBeenCalled();

      // 2. Simulate background provider failure -> cooldown is rolled back so guest can retry immediately
      const flushPromise = scoped.flush();
      resolveProviderCall({ success: false, error: 'SMTP transaction timed out after 5000ms' });
      await flushPromise;
      expect(sendEmailSpy).toHaveBeenCalledTimes(1);

      sendEmailSpy.mockResolvedValueOnce({ success: true });
      const retryAfterFailure = await recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '198.51.100.103',
          },
          body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
        })
      );
      expect(retryAfterFailure.status).toBe(200);
      expect(mockFindMany).toHaveBeenCalledTimes(1);
      expect(sendEmailSpy).toHaveBeenCalledTimes(2);
    });

    it('uses narrow column select projections and targeted PostgreSQL where filters on email and adult names', async () => {
      mockFindMany.mockResolvedValue([]);

      await recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '198.51.100.120',
          },
          body: JSON.stringify({ identifier: 'eleanor.vance@example.org' }),
        })
      );

      expect(mockFindMany).toHaveBeenCalledTimes(1);
      const emailQueryArg = mockFindMany.mock.calls[0][0] as Record<string, unknown>;
      expect(emailQueryArg.include).toBeUndefined();
      expect(emailQueryArg.select).toMatchObject({
        id: true,
        code: true,
        guestName: true,
        householdName: true,
        email: true,
        plusOneFirstName: true,
        plusOneLastName: true,
        partyTags: true,
        extraFields: true,
        isSample: true,
        members: {
          where: { role: { not: 'CHILD' } },
        },
      });
      expect(emailQueryArg.where).toMatchObject({
        isSample: false,
        NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
      });

      mockFindMany.mockClear();
      await recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '198.51.100.121',
          },
          body: JSON.stringify({ identifier: "Dr. Sean O'Connor" }),
        })
      );

      expect(mockFindMany).toHaveBeenCalledTimes(2);
      const nameQueryArg = mockFindMany.mock.calls[0][0] as {
        where: { OR?: Array<{ AND?: unknown[] }> };
      };
      const andClause = nameQueryArg.where.OR?.find((entry) => Array.isArray(entry.AND));
      expect(andClause?.AND).toHaveLength(2);
      expect(JSON.stringify(andClause?.AND)).toContain('"sean"');
      expect(JSON.stringify(andClause?.AND)).toContain('"connor"');
      expect(mockFindMany.mock.calls[1][0]).toEqual(
        expect.objectContaining({
          where: {
            isSample: false,
            NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
          },
          take: 500,
        })
      );
    });

    it('matches accented names via bounded fallback and hyphenated names on /api/guest/recover', async () => {
      const accentedHousehold = {
        id: 'inv-recover-accent',
        code: 'GARCIA26',
        guestName: 'José García',
        householdName: 'García Household',
        email: 'jose.garcia@example.org',
        plusOneFirstName: null,
        plusOneLastName: null,
        partyTags: [],
        extraFields: null,
        isSample: false,
        members: [],
      };
      const hyphenatedHousehold = {
        id: 'inv-recover-hyphen',
        code: 'AMSMITH26',
        guestName: 'Anne-Marie Smith',
        householdName: 'Smith Household',
        email: 'anne.marie@example.org',
        plusOneFirstName: null,
        plusOneLastName: null,
        partyTags: [],
        extraFields: null,
        isSample: false,
        members: [],
      };

      mockFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([accentedHousehold]);
      const accentRes = await recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '198.51.100.130',
          },
          body: JSON.stringify({ identifier: 'Jose Garcia' }),
        })
      );
      expect(accentRes.status).toBe(200);
      await BroadcastService.flushPendingRecoveryDispatches();
      expect(sendEmailSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'jose.garcia@example.org',
        })
      );
      expect(mockFindMany).toHaveBeenCalledTimes(2);
      expect(mockFindMany.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          select: expect.objectContaining({
            members: expect.objectContaining({
              where: { role: { not: 'CHILD' } },
              orderBy: { displayOrder: 'asc' },
            }),
          }),
        })
      );
      expect(mockFindMany.mock.calls[1][0]).toEqual(
        expect.objectContaining({
          where: {
            isSample: false,
            NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
          },
          select: expect.objectContaining({
            members: expect.objectContaining({
              where: { role: { not: 'CHILD' } },
              orderBy: { displayOrder: 'asc' },
            }),
          }),
          take: 500,
        })
      );

      sendEmailSpy.mockClear();
      mockFindMany.mockResolvedValueOnce([hyphenatedHousehold]);
      const hyphenRes = await recoverPost(
        new NextRequest('http://localhost:3000/api/guest/recover', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-forwarded-for': '198.51.100.131',
          },
          body: JSON.stringify({ identifier: 'Anne Marie Smith' }),
        })
      );
      expect(hyphenRes.status).toBe(200);
      await BroadcastService.flushPendingRecoveryDispatches();
      expect(sendEmailSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'anne.marie@example.org',
        })
      );
    });

    it('uses schema-qualified $queryRaw fallback with CHILD exclusion on /api/guest/recover when $queryRaw is available', async () => {
      const accentedHousehold = {
        id: 'inv-recover-accent-raw',
        code: 'RODRIGUEZ26',
        guestName: 'Sofía Rodríguez',
        householdName: 'Rodríguez Household',
        email: 'sofia.rodriguez@example.org',
        plusOneFirstName: null,
        plusOneLastName: null,
        partyTags: [],
        extraFields: null,
        isSample: false,
        members: [],
      };
      const originalDatabaseUrl = process.env.DATABASE_URL;
      const mockQueryRaw = jest.fn().mockResolvedValueOnce([{ id: 'inv-recover-accent-raw' }]);
      (prisma as unknown as { $queryRaw?: jest.Mock }).$queryRaw = mockQueryRaw;
      process.env.DATABASE_URL =
        'postgresql://wedding:secret@localhost:5432/wedding_db?schema=custom_schema';

      try {
        mockFindMany.mockResolvedValueOnce([]).mockResolvedValueOnce([accentedHousehold]);

        const res = await recoverPost(
          new NextRequest('http://localhost:3000/api/guest/recover', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-forwarded-for': '198.51.100.132',
            },
            body: JSON.stringify({ identifier: 'Sofia Rodriguez' }),
          })
        );
        expect(res.status).toBe(200);
        await BroadcastService.flushPendingRecoveryDispatches();
        expect(sendEmailSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            to: 'sofia.rodriguez@example.org',
          })
        );

        expect(mockQueryRaw).toHaveBeenCalledTimes(1);
        const sqlArg = mockQueryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
        expect(sqlArg.sql).toContain('FROM "custom_schema"."InvitationCode" ic');
        expect(sqlArg.sql).toContain('FROM "custom_schema"."HouseholdMember" hm');
        expect(sqlArg.sql).toContain("AND hm.role <> 'CHILD'");
        expect(sqlArg.values).toEqual([500]);

        expect(mockFindMany).toHaveBeenCalledTimes(2);
        expect(mockFindMany.mock.calls[1][0]).toEqual(
          expect.objectContaining({
            where: {
              isSample: false,
              NOT: [{ code: '' }, { partyTags: { has: 'address-collection' } }],
              id: { in: ['inv-recover-accent-raw'] },
            },
            select: expect.objectContaining({
              members: expect.objectContaining({
                where: { role: { not: 'CHILD' } },
                orderBy: { displayOrder: 'asc' },
              }),
            }),
            take: 500,
          })
        );
      } finally {
        delete (prisma as unknown as { $queryRaw?: jest.Mock }).$queryRaw;
        if (originalDatabaseUrl === undefined) {
          delete process.env.DATABASE_URL;
        } else {
          process.env.DATABASE_URL = originalDatabaseUrl;
        }
      }
    });
  });
});
