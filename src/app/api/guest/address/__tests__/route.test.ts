/** @jest-environment node */

import { GET, PUT } from '../route';
import { NextRequest } from 'next/server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import { prisma } from '@/lib/prisma';

jest.mock('@/core/auth/guestInviteSession', () => ({
  getGuestInviteSession: jest.fn(),
  GUEST_INVITE_COOKIE: 'guest_invite_session',
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    invitationCode: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  },
}));

const mockGetGuestInviteSession = getGuestInviteSession as jest.MockedFunction<typeof getGuestInviteSession>;
const mockPrisma = prisma as jest.Mocked<typeof prisma>;

describe('Guest Postal Address API (/api/guest/address)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('GET', () => {
    test('returns 401 if guest session is missing or invalid', async () => {
      mockGetGuestInviteSession.mockResolvedValue(null);
      const req = new NextRequest('http://localhost/api/guest/address');

      const res = await GET(req);
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toContain('Unauthorized');
    });

    test('returns 404 if invitation code is not found in database', async () => {
      mockGetGuestInviteSession.mockResolvedValue({ code: 'NOTFOUND1', guestName: 'Guest' });
      (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue(null);

      const req = new NextRequest('http://localhost/api/guest/address');
      const res = await GET(req);

      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.success).toBe(false);
    });

    test('returns 404 when session references a sample invitation code', async () => {
      mockGetGuestInviteSession.mockResolvedValue({ code: 'SMITH2026', guestName: 'Mr. & Mrs. Robert Smith' });
      (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
        id: 'sample-1',
        code: 'SMITH2026',
        guestName: 'Mr. & Mrs. Robert Smith',
        isSample: true,
      });

      const req = new NextRequest('http://localhost/api/guest/address');
      const res = await GET(req);

      expect(res.status).toBe(404);
      expect(mockPrisma.invitationCode.findUnique).toHaveBeenCalledWith({
        where: { code: 'SMITH2026', isSample: false },
      });
      const body = await res.json();
      expect(body.success).toBe(false);
    });

    test('returns mailing address for authenticated guest session', async () => {
      mockGetGuestInviteSession.mockResolvedValue({ code: 'VALID100', guestName: 'Alice' });
      (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
        id: 'code-1',
        code: 'VALID100',
        guestName: 'Alice',
        addressLine1: '123 Main St',
        addressLine2: 'Apt 4B',
        city: 'San Francisco',
        state: 'CA',
        zipCode: '94102',
        country: 'United States',
      });

      const req = new NextRequest('http://localhost/api/guest/address');
      const res = await GET(req);

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data).toEqual({
        guestName: 'Alice',
        code: 'VALID100',
        addressLine1: '123 Main St',
        addressLine2: 'Apt 4B',
        city: 'San Francisco',
        state: 'CA',
        zipCode: '94102',
        country: 'United States',
      });
    });
  });

  describe('PUT', () => {
    test('returns 401 if guest session is missing or invalid', async () => {
      mockGetGuestInviteSession.mockResolvedValue(null);
      const req = new NextRequest('http://localhost/api/guest/address', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ addressLine1: '123 Main St' }),
      });

      const res = await PUT(req);
      expect(res.status).toBe(401);
    });

    test('returns 400 if payload fails Zod schema validation (too long)', async () => {
      mockGetGuestInviteSession.mockResolvedValue({ code: 'VALID100', guestName: 'Alice' });
      const req = new NextRequest('http://localhost/api/guest/address', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          addressLine1: 'A'.repeat(200), // Exceeds 150 limit
        }),
      });

      const res = await PUT(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toContain('Address Line 1 must be under 150 characters.');
    });

    test('updates mailing address and returns 200 on valid submission', async () => {
      mockGetGuestInviteSession.mockResolvedValue({ code: 'VALID100', guestName: 'Alice' });
      (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
        id: 'code-1',
        code: 'VALID100',
        guestName: 'Alice',
      });
      (mockPrisma.invitationCode.update as jest.Mock).mockResolvedValue({
        id: 'code-1',
        code: 'VALID100',
        guestName: 'Alice',
        addressLine1: '456 Market St',
        addressLine2: '',
        city: 'Oakland',
        state: 'CA',
        zipCode: '94607',
        country: 'United States',
      });

      const payload = {
        addressLine1: '456 Market St',
        city: 'Oakland',
        state: 'CA',
        zipCode: '94607',
        country: 'United States',
      };

      const req = new NextRequest('http://localhost/api/guest/address', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const res = await PUT(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.addressLine1).toBe('456 Market St');
      expect(body.data.city).toBe('Oakland');
    });

    test('returns 404 and does not update when session references a sample invitation code', async () => {
      mockGetGuestInviteSession.mockResolvedValue({ code: 'SMITH2026', guestName: 'Mr. & Mrs. Robert Smith' });
      (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
        id: 'sample-1',
        code: 'SMITH2026',
        guestName: 'Mr. & Mrs. Robert Smith',
        isSample: true,
      });

      const req = new NextRequest('http://localhost/api/guest/address', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          addressLine1: '789 Sample Ave',
          city: 'Austin',
          state: 'TX',
          zipCode: '78701',
          country: 'United States',
        }),
      });

      const res = await PUT(req);
      expect(res.status).toBe(404);
      expect(mockPrisma.invitationCode.findUnique).toHaveBeenCalledWith({
        where: { code: 'SMITH2026', isSample: false },
      });
      expect(mockPrisma.invitationCode.update).not.toHaveBeenCalled();
    });

    test('hydrates open plus-one slots on GET and strictly caps guest-added companions at plusOneAllocations plus existing PARTNER/CHILD on PUT', async () => {
      const mockMemberDelegate = {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'mem-primary',
            invitationCodeId: 'code-p1',
            fullName: 'Alice Summers',
            firstName: 'Alice',
            lastName: 'Summers',
            role: 'PRIMARY',
            email: 'alice@example.com',
            phone: null,
            dietaryNotes: null,
            tags: [],
            displayOrder: 0,
            seatNumber: null,
          },
        ]),
        update: jest.fn().mockImplementation(async ({ where, data }) => ({
          id: where.id,
          ...data,
        })),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: 'mem-created-p1',
          ...data,
        })),
      };
      (mockPrisma as unknown as Record<string, unknown>).householdMember = mockMemberDelegate;

      try {
        mockGetGuestInviteSession.mockResolvedValue({
          code: 'PLUSONE1',
          guestName: 'Alice Summers',
        });
        (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
          id: 'code-p1',
          code: 'PLUSONE1',
          guestName: 'Alice Summers',
          householdName: 'Summers Party',
          plusOneAllocations: 1,
          isSample: false,
        });

        // GET pads [PRIMARY] to [PRIMARY, PLUS_ONE]
        const getRes = await GET(new NextRequest('http://localhost/api/guest/address'));
        expect(getRes.status).toBe(200);
        const getBody = await getRes.json();
        expect(getBody.data.plusOneAllocations).toBe(1);
        expect(getBody.data.members).toHaveLength(2);
        expect(getBody.data.members[1]).toMatchObject({
          role: 'PLUS_ONE',
          fullName: 'Plus-One #1',
        });

        // PUT exceeding allocated limit (2 plus-ones when plusOneAllocations = 1) returns 400
        const overCapReq = new NextRequest('http://localhost/api/guest/address', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            members: [
              { id: 'mem-primary', fullName: 'Alice Summers', role: 'PRIMARY' },
              { id: 'new-plus-one-1', fullName: 'Jordan Taylor', role: 'PLUS_ONE' },
              { id: 'new-plus-one-2', fullName: 'Morgan Reed', role: 'PLUS_ONE' },
            ],
          }),
        });
        const overCapRes = await PUT(overCapReq);
        expect(overCapRes.status).toBe(400);
        const overCapBody = await overCapRes.json();
        expect(overCapBody.error).toContain('exceeds your allocated plus-one limit of 1');

        // PUT within allocated limit claims & materializes the plus-one slot
        (mockPrisma.invitationCode.update as jest.Mock).mockResolvedValue({
          id: 'code-p1',
          code: 'PLUSONE1',
          guestName: 'Alice Summers',
          householdName: 'Summers Party',
          plusOneAllocations: 1,
          plusOneFirstName: 'Jordan',
          plusOneLastName: 'Taylor',
        });
        const validClaimReq = new NextRequest('http://localhost/api/guest/address', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            members: [
              { id: 'mem-primary', fullName: 'Alice Summers', role: 'PRIMARY' },
              {
                id: 'new-plus-one-1',
                fullName: 'Jordan Taylor',
                role: 'PLUS_ONE',
                dietaryNotes: 'Gluten-Free',
              },
            ],
          }),
        });
        const validClaimRes = await PUT(validClaimReq);
        expect(validClaimRes.status).toBe(200);
        const validClaimBody = await validClaimRes.json();
        expect(mockMemberDelegate.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              invitationCodeId: 'code-p1',
              fullName: 'Jordan Taylor',
              role: 'PLUS_ONE',
              dietaryNotes: 'Gluten-Free',
            }),
          })
        );
        expect(validClaimBody.data.members).toHaveLength(2);
        expect(validClaimBody.data.members[1].fullName).toBe('Jordan Taylor');
      } finally {
        delete (mockPrisma as unknown as Record<string, unknown>).householdMember;
      }
    });
  });
});
