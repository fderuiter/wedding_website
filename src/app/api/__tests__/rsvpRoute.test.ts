import { POST } from '../rsvp/route';
import { NextRequest } from 'next/server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { subEventService, sendRsvpConfirmationEmail } from '@/features/sub-events';

jest.mock('@/core/auth/guestInviteSession');
jest.mock('@/features/sub-events/service');
jest.mock('@/features/sub-events/notifications', () => ({
  sendRsvpConfirmationEmail: jest.fn(),
}));

describe('POST /api/rsvp Route', () => {
  const mockGetGuestInviteSession = getGuestInviteSession as jest.MockedFunction<typeof getGuestInviteSession>;
  const mockSubmitSubEventRsvps = subEventService.submitSubEventRsvps as jest.MockedFunction<typeof subEventService.submitSubEventRsvps>;
  const mockSendRsvpConfirmationEmail = sendRsvpConfirmationEmail as jest.MockedFunction<
    typeof sendRsvpConfirmationEmail
  >;

  beforeEach(() => {
    jest.clearAllMocks();
    mockSendRsvpConfirmationEmail.mockResolvedValue({ status: 'skipped_unconfigured' });
  });

  it('returns 401 Unauthorized if guest session cookie is missing', async () => {
    mockGetGuestInviteSession.mockResolvedValue(null);

    const req = new NextRequest('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subEventId: 'se-1', status: 'attending' }),
    });

    const res = await POST(req, {});
    const json = await res.json();

    expect(res.status).toBe(401);
    expect(json.success).toBe(false);
    expect(json.error).toMatch(/Unauthorized/i);
  });

  it('returns 400 Bad Request for invalid RSVP payload format', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VALIDCODE',
      guestName: 'Jane Smith',
    });

    const req = new NextRequest('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ invalidField: 123 }),
    });

    const res = await POST(req, {});
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.success).toBe(false);
  });

  it('successfully records sub-event RSVP for authenticated guest', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VALIDCODE',
      guestName: 'Jane Smith',
    });

    mockSubmitSubEventRsvps.mockResolvedValue([
      {
        id: 'rsvp-1',
        subEventId: 'se-1',
        invitationCodeId: 'inv-123',
        status: 'attending',
        plusOneCount: 1,
        dietaryNotes: 'Gluten-free',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const req = new NextRequest('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subEventId: 'se-1',
        status: 'attending',
        plusOneCount: 1,
        dietaryNotes: 'Gluten-free',
      }),
    });

    const res = await POST(req, {});
    const json = await res.json();

    expect(json.success).toBe(true);
    expect(json.data).toHaveLength(1);
    expect(json.data[0].status).toBe('attending');
    expect(mockSubmitSubEventRsvps).toHaveBeenCalledWith(
      'VALIDCODE',
      [
        {
          subEventId: 'se-1',
          status: 'attending',
          plusOneCount: 1,
          dietaryNotes: 'Gluten-free',
        },
      ],
      undefined,
      {
        onReceiptSnapshot: expect.any(Function),
      }
    );
  });

  it('returns 400 when plusOneCount exceeds guest allocation or targets read-only fallback', async () => {
    const { ApiError } = await import('@/utils/ApiError');
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VALIDCODE',
      guestName: 'Jane Smith',
    });
    mockSubmitSubEventRsvps.mockRejectedValue(
      new ApiError(400, 'Plus-one count (3) exceeds your allocated limit of 1.')
    );

    const req = new NextRequest('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subEventId: 'se-1',
        status: 'attending',
        plusOneCount: 3,
      }),
    });

    const res = await POST(req, {});
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.error).toBe('Plus-one count (3) exceeds your allocated limit of 1.');
  });

  it('returns 400 when single or batch plusOneCount exceeds schema maximum of 20', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'SOLO-GUEST',
      guestName: 'Solo Guest',
    });

    const singleReq = new NextRequest('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subEventId: 'sub-ceremony-1',
        status: 'attending',
        plusOneCount: 25,
        dietaryNotes: 'None',
      }),
    });

    const singleRes = await POST(singleReq, {});
    const singleJson = await singleRes.json();

    expect(singleRes.status).toBe(400);
    expect(singleJson.success).toBe(false);
    expect(singleJson.error).toContain('Plus-one count cannot exceed 20.');

    const batchReq = new NextRequest('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        rsvps: [
          { subEventId: 'sub-ceremony-1', status: 'attending', plusOneCount: 0 },
          { subEventId: 'sub-reception-1', status: 'attending', plusOneCount: 21 },
        ],
      }),
    });

    const batchRes = await POST(batchReq, {});
    const batchJson = await batchRes.json();

    expect(batchRes.status).toBe(400);
    expect(batchJson.success).toBe(false);
    expect(batchJson.error).toContain('Plus-one count cannot exceed 20.');
    expect(mockSubmitSubEventRsvps).not.toHaveBeenCalled();
  });

  it('returns 403 with closing message when RSVPs are manually closed or past grace window', async () => {
    const { ApiError } = await import('@/utils/ApiError');
    const mockGetRsvpStatus = subEventService.getRsvpStatus as jest.MockedFunction<
      typeof subEventService.getRsvpStatus
    >;
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VALIDCODE',
      guestName: 'Jane Smith',
    });
    mockSubmitSubEventRsvps.mockRejectedValue(
      new ApiError(403, 'Online RSVPs are locked. Please email hosts@example.com.')
    );

    const req = new NextRequest('http://localhost:3000/api/rsvp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subEventId: 'se-1',
        status: 'attending',
        plusOneCount: 0,
        dietaryNotes: 'No dairy',
      }),
    });

    const res = await POST(req, {});
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.success).toBe(false);
    expect(json.error).toBe('Online RSVPs are locked. Please email hosts@example.com.');
    expect(mockGetRsvpStatus).not.toHaveBeenCalled();
    expect(mockSubmitSubEventRsvps).toHaveBeenCalledTimes(1);
  });

  it('returns 400 when single or batch RSVP attempts to submit pending status', async () => {
    const mockGetRsvpStatus = subEventService.getRsvpStatus as jest.MockedFunction<
      typeof subEventService.getRsvpStatus
    >;
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VALIDCODE',
      guestName: 'Jane Smith',
    });

    const singleRes = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subEventId: 'se-1',
          status: 'pending',
          plusOneCount: 0,
        }),
      }),
      {}
    );
    const singleJson = await singleRes.json();
    expect(singleRes.status).toBe(400);
    expect(singleJson.success).toBe(false);
    expect(singleJson.error).toContain('Please select Attending or Declined before saving.');

    const batchRes = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rsvps: [
            { subEventId: 'se-1', status: 'attending', plusOneCount: 0 },
            { subEventId: 'se-2', status: 'pending', plusOneCount: 0 },
          ],
        }),
      }),
      {}
    );
    const batchJson = await batchRes.json();
    expect(batchRes.status).toBe(400);
    expect(batchJson.success).toBe(false);
    expect(batchJson.error).toContain('Please select Attending or Declined before saving.');
    expect(mockGetRsvpStatus).not.toHaveBeenCalled();
    expect(mockSubmitSubEventRsvps).not.toHaveBeenCalled();
  });

  it('returns emailReceipt from confirmation helper and succeeds even when email helper rejects', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'VALIDCODE',
      guestName: 'Jane Smith',
    });
    mockSubmitSubEventRsvps.mockResolvedValue([
      {
        id: 'rsvp-1',
        subEventId: 'se-1',
        invitationCodeId: 'inv-123',
        status: 'attending',
        plusOneCount: 0,
        dietaryNotes: '',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockSendRsvpConfirmationEmail.mockResolvedValueOnce({
      status: 'sent',
      maskedEmail: 'j***e@example.com',
    });

    const sentRes = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subEventId: 'se-1', status: 'attending' }),
      }),
      {}
    );
    const sentJson = await sentRes.json();
    expect(sentRes.status).toBe(200);
    expect(sentJson.success).toBe(true);
    expect(sentJson.emailReceipt).toEqual({
      status: 'sent',
      maskedEmail: 'j***e@example.com',
    });

    mockSendRsvpConfirmationEmail.mockRejectedValueOnce(new Error('SMTP timeout'));
    const failedEmailRes = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subEventId: 'se-1', status: 'attending' }),
      }),
      {}
    );
    const failedEmailJson = await failedEmailRes.json();
    expect(failedEmailRes.status).toBe(200);
    expect(failedEmailJson.success).toBe(true);
    expect(failedEmailJson.data).toHaveLength(1);
    expect(failedEmailJson.emailReceipt).toEqual({ status: 'failed' });
  });

  it('passes validated partyMembers email and normalized phone to submitSubEventRsvps and rejects invalid contact edits with 400', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'RIVERA99',
      guestName: 'Alex Rivera',
    });

    const invalidEmailRes = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rsvps: [{ subEventId: 'se-1', status: 'attending', plusOneCount: 0 }],
          partyMembers: [
            {
              id: 'm-primary',
              fullName: 'Alex Rivera',
              email: 'not-an-email',
              phone: '+1 555-0199',
            },
          ],
        }),
      }),
      {}
    );
    const invalidEmailJson = await invalidEmailRes.json();
    expect(invalidEmailRes.status).toBe(400);
    expect(invalidEmailJson.success).toBe(false);
    expect(invalidEmailJson.error).toContain('Invalid email address.');
    expect(mockSubmitSubEventRsvps).not.toHaveBeenCalled();
    expect(mockSendRsvpConfirmationEmail).not.toHaveBeenCalled();

    const invalidPhoneRes = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rsvps: [{ subEventId: 'se-1', status: 'attending', plusOneCount: 0 }],
          partyMembers: [
            {
              id: 'm-primary',
              fullName: 'Alex Rivera',
              email: 'alex.rivera@example.com',
              phone: '123',
            },
          ],
        }),
      }),
      {}
    );
    const invalidPhoneJson = await invalidPhoneRes.json();
    expect(invalidPhoneRes.status).toBe(400);
    expect(invalidPhoneJson.success).toBe(false);
    expect(invalidPhoneJson.error).toContain('Invalid phone number format.');
    expect(mockSubmitSubEventRsvps).not.toHaveBeenCalled();

    mockSubmitSubEventRsvps.mockResolvedValueOnce([
      {
        id: 'rsvp-1',
        subEventId: 'se-1',
        invitationCodeId: 'inv-rivera',
        status: 'attending',
        plusOneCount: 0,
        dietaryNotes: '',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    mockSendRsvpConfirmationEmail.mockResolvedValueOnce({
      status: 'sent',
      maskedEmail: 'a***a@example.com',
    });

    const validRes = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rsvps: [{ subEventId: 'se-1', status: 'attending', plusOneCount: 0 }],
          partyMembers: [
            {
              id: 'm-primary',
              fullName: 'Alex Rivera',
              email: ' alex.rivera@example.com ',
              phone: '+1 555-0199',
              dietaryNotes: 'Vegetarian',
            },
          ],
        }),
      }),
      {}
    );
    const validJson = await validRes.json();
    expect(validRes.status).toBe(200);
    expect(validJson.success).toBe(true);
    expect(validJson.emailReceipt).toEqual({
      status: 'sent',
      maskedEmail: 'a***a@example.com',
    });
    expect(mockSubmitSubEventRsvps).toHaveBeenCalledWith(
      'RIVERA99',
      [{ subEventId: 'se-1', status: 'attending', plusOneCount: 0, dietaryNotes: '' }],
      undefined,
      {
        partyMembers: [
          {
            id: 'm-primary',
            fullName: 'Alex Rivera',
            email: 'alex.rivera@example.com',
            phone: '+15550199',
            dietaryNotes: 'Vegetarian',
          },
        ],
        onReceiptSnapshot: expect.any(Function),
      }
    );
  });

  it('captures receiptSnapshot from submitSubEventRsvps and passes deliveryMode: after to sendRsvpConfirmationEmail', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'SNAP26',
      guestName: 'Elena Rivera',
    });

    const emittedSnapshot = {
      id: 'inv-snap',
      code: 'SNAP26',
      guestName: 'Elena Rivera',
      householdName: 'The Rivera Family',
      email: 'elena@example.com',
      members: [
        { id: 'm-1', fullName: 'Elena Rivera', role: 'PRIMARY', email: 'elena@example.com' },
      ],
      subEventRsvps: [
        {
          subEventId: 'se-1',
          status: 'attending',
          subEvent: {
            id: 'se-1',
            title: 'Wedding Ceremony',
            startTime: '2026-10-17T20:00:00.000Z',
            locationName: 'Conservatory',
          },
          memberRsvps: [{ householdMemberId: 'm-1', status: 'attending', mealOptionId: null }],
        },
      ],
    };

    const savedRows = [
      {
        id: 'rsvp-1',
        subEventId: 'se-1',
        invitationCodeId: 'inv-snap',
        status: 'attending',
        plusOneCount: 0,
        dietaryNotes: '',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    mockSubmitSubEventRsvps.mockImplementationOnce(async (_code, _subs, _now, options) => {
      options?.onReceiptSnapshot?.(emittedSnapshot);
      return savedRows;
    });
    mockSendRsvpConfirmationEmail.mockResolvedValueOnce({
      status: 'queued',
      maskedEmail: 'e***a@example.com',
    });

    const res = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subEventId: 'se-1', status: 'attending' }),
      }),
      {}
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.emailReceipt).toEqual({
      status: 'queued',
      maskedEmail: 'e***a@example.com',
    });
    expect(mockSendRsvpConfirmationEmail).toHaveBeenCalledWith({
      invitationCode: 'SNAP26',
      submittedRsvps: savedRows,
      receiptSnapshot: emittedSnapshot,
      deliveryMode: 'after',
    });
  });

  it('accepts unnamed PLUS_ONE dietary updates (empty string or OPEN_PLUS_ONE_PLACEHOLDER) in batch partyMembers', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'PLUS1OPEN26',
      guestName: 'Alex Rivera',
    });
    mockSubmitSubEventRsvps.mockResolvedValue([
      {
        id: 'rsvp-open-1',
        subEventId: 'se-1',
        invitationCodeId: 'inv-open',
        status: 'attending',
        plusOneCount: 0,
        dietaryNotes: '',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const res = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rsvps: [{ subEventId: 'se-1', status: 'attending' }],
          partyMembers: [
            {
              id: 'm-plus1',
              fullName: '',
              dietaryNotes: 'Vegetarian, Nut-Free',
            },
            {
              id: 'm-plus2',
              fullName: 'Open Plus-One Slot',
              dietaryNotes: 'Gluten-Free',
            },
          ],
        }),
      }),
      {}
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(mockSubmitSubEventRsvps).toHaveBeenCalledWith(
      'PLUS1OPEN26',
      [{ subEventId: 'se-1', status: 'attending', plusOneCount: 0, dietaryNotes: '' }],
      undefined,
      {
        partyMembers: [
          {
            id: 'm-plus1',
            fullName: '',
            dietaryNotes: 'Vegetarian, Nut-Free',
          },
          {
            id: 'm-plus2',
            fullName: 'Open Plus-One Slot',
            dietaryNotes: 'Gluten-Free',
          },
        ],
        onReceiptSnapshot: expect.any(Function),
      }
    );
  });

  it('rejects placeholder names like Plus-One #1 in batch partyMembers', async () => {
    mockGetGuestInviteSession.mockResolvedValue({
      code: 'PLACEHOLDER26',
      guestName: 'Alex Rivera',
    });

    const res = await POST(
      new NextRequest('http://localhost:3000/api/rsvp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rsvps: [{ subEventId: 'se-1', status: 'attending' }],
          partyMembers: [
            {
              id: 'm-plus1',
              fullName: 'Plus-One #1',
              dietaryNotes: 'Nut-Free',
            },
          ],
        }),
      }),
      {}
    );
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.success).toBe(false);
    expect(json.error).toMatch(/real full name/i);
    expect(mockSubmitSubEventRsvps).not.toHaveBeenCalled();
  });
});
