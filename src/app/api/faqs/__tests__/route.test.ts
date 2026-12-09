import { NextRequest } from 'next/server';
import { GET } from '../route';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { logisticsService } from '@/features/logistics';

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

jest.mock('@/core/auth/guest.server', () => ({
  isGuestRequest: jest.fn(),
}));

jest.mock('@/core/auth/guestInviteSession', () => ({
  getGuestInviteSession: jest.fn(),
  clearGuestInviteSessionCookie: jest.fn(),
  getActivePhotoUploadSession: jest.fn().mockResolvedValue(null),
}));

jest.mock('@/features/logistics', () => ({
  logisticsService: {
    getVisibleGuestHelpFaqs: jest.fn(),
  },
}));

describe('GET /api/faqs', () => {
  const mockIsAdmin = jest.mocked(isAdminRequest);
  const mockIsGuest = jest.mocked(isGuestRequest);
  const mockGetInvite = jest.mocked(getGuestInviteSession);
  const mockGetVisibleGuestHelpFaqs = jest.mocked(logisticsService.getVisibleGuestHelpFaqs);

  const projectedFaqs = [
    {
      id: 'faq-1',
      question: 'Where is parking?',
      answer: 'Complimentary valet at the north entrance.',
      category: 'Logistics',
      isVisible: true,
      displayOrder: 0,
    },
    {
      id: 'faq-2',
      question: 'What is the dress code?',
      answer: 'Black tie optional.',
      category: 'Attire',
      isVisible: true,
      displayOrder: 1,
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsAdmin.mockResolvedValue(false);
    mockIsGuest.mockResolvedValue(false);
    mockGetInvite.mockResolvedValue(null);
    mockGetVisibleGuestHelpFaqs.mockResolvedValue(projectedFaqs);
  });

  it('returns 401 when request has no active admin, guest passcode, or invite session', async () => {
    const req = new NextRequest('http://localhost/api/faqs');
    const res = await GET(req);

    expect(res.status).toBe(401);
    expect(mockGetVisibleGuestHelpFaqs).not.toHaveBeenCalled();
  });

  it('returns 200 with projected 6-field GuestHelpFaqItem[] and private cache headers for admin sessions', async () => {
    mockIsAdmin.mockResolvedValue(true);

    const req = new NextRequest('http://localhost/api/faqs');
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=300');
    expect(res.headers.get('vary')).toBe('Cookie');
    expect(body).toEqual({
      success: true,
      data: projectedFaqs,
    });
    expect(Object.keys(body.data[0]).sort()).toEqual([
      'answer',
      'category',
      'displayOrder',
      'id',
      'isVisible',
      'question',
    ]);
  });

  it('returns 200 with projected FAQs for guest passcode sessions', async () => {
    mockIsGuest.mockResolvedValue(true);

    const req = new NextRequest('http://localhost/api/faqs');
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual(projectedFaqs);
  });

  it('returns 200 with projected FAQs for active guest invite sessions', async () => {
    mockGetInvite.mockResolvedValue({
      code: 'INVITE2026',
      guestName: 'Alex & Taylor',
      exp: Date.now() + 60_000,
    });

    const req = new NextRequest('http://localhost/api/faqs');
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toEqual(projectedFaqs);
  });

  it('returns 401 when invite session is revoked or sample (getGuestInviteSession resolves null)', async () => {
    mockGetInvite.mockResolvedValue(null);

    const req = new NextRequest('http://localhost/api/faqs', {
      headers: { cookie: 'guest_invite_session=revoked-or-sample-token' },
    });
    const res = await GET(req);

    expect(res.status).toBe(401);
    expect(mockGetVisibleGuestHelpFaqs).not.toHaveBeenCalled();
  });
});
