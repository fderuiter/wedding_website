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
    delete (mockPrisma as unknown as Record<string, unknown>).householdMember;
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

    test('allows guest to claim an admin-allocated open PLUS_ONE slot and syncs legacy scalar plus-one names', async () => {
      const mockMemberFindMany = jest.fn().mockResolvedValue([
        {
          id: 'hm-primary',
          invitationCodeId: 'code-1',
          fullName: 'Alice Vance',
          firstName: 'Alice',
          lastName: 'Vance',
          role: 'PRIMARY',
          email: 'alice@example.com',
          phone: null,
          dietaryNotes: null,
          tags: [],
          displayOrder: 0,
          seatNumber: 1,
        },
        {
          id: 'hm-plus-1',
          invitationCodeId: 'code-1',
          fullName: 'Open Plus-One Slot',
          firstName: null,
          lastName: null,
          role: 'PLUS_ONE',
          email: null,
          phone: null,
          dietaryNotes: null,
          tags: [],
          displayOrder: 1,
          seatNumber: 2,
        },
      ]);
      const mockMemberUpdate = jest.fn().mockResolvedValue({});
      (mockPrisma as unknown as Record<string, unknown>).householdMember = {
        findMany: mockMemberFindMany,
        update: mockMemberUpdate,
        create: jest.fn(),
      };

      mockGetGuestInviteSession.mockResolvedValue({ code: 'VALID100', guestName: 'Alice Vance' });
      (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
        id: 'code-1',
        code: 'VALID100',
        guestName: 'Alice Vance',
        plusOneAllocations: 1,
        extraFields: {},
      });
      (mockPrisma.invitationCode.update as jest.Mock).mockImplementation(async ({ data }) => ({
        id: 'code-1',
        code: 'VALID100',
        ...data,
      }));

      const req = new NextRequest('http://localhost/api/guest/address', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          householdName: 'The Vance Household',
          members: [
            { id: 'hm-primary', fullName: 'Alice Vance', email: 'alice@example.com' },
            { id: 'hm-plus-1', fullName: 'Riley Morgan', dietaryNotes: 'Gluten-free' },
          ],
        }),
      });

      const res = await PUT(req);
      expect(res.status).toBe(200);
      expect(mockMemberUpdate).toHaveBeenCalledWith({
        where: { id: 'hm-plus-1' },
        data: expect.objectContaining({
          fullName: 'Riley Morgan',
          firstName: 'Riley',
          lastName: 'Morgan',
          dietaryNotes: 'Gluten-free',
        }),
      });
      expect(mockPrisma.invitationCode.update).toHaveBeenCalledWith({
        where: { code: 'VALID100' },
        data: expect.objectContaining({
          plusOneFirstName: 'Riley',
          plusOneLastName: 'Morgan',
          extraFields: expect.objectContaining({
            plusOneNames: ['Riley Morgan'],
          }),
        }),
      });
    });

    test('rejects attempts to add extra HouseholdMember rows beyond allocated slots with 400', async () => {
      (mockPrisma as unknown as Record<string, unknown>).householdMember = {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'hm-primary',
            invitationCodeId: 'code-solo',
            fullName: 'Solo Guest',
            firstName: 'Solo',
            lastName: 'Guest',
            role: 'PRIMARY',
            email: null,
            phone: null,
            dietaryNotes: null,
            tags: [],
            displayOrder: 0,
            seatNumber: null,
          },
        ]),
        update: jest.fn(),
        create: jest.fn(),
      };

      mockGetGuestInviteSession.mockResolvedValue({ code: 'SOLO100', guestName: 'Solo Guest' });
      (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
        id: 'code-solo',
        code: 'SOLO100',
        guestName: 'Solo Guest',
        plusOneAllocations: 0,
      });

      const req = new NextRequest('http://localhost/api/guest/address', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          members: [
            { id: 'hm-primary', fullName: 'Solo Guest' },
            { id: 'unallocated-plus-one', fullName: 'Sneaky Guest' },
          ],
        }),
      });

      const res = await PUT(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/allocated invitation slots/i);
      expect(mockPrisma.invitationCode.update).not.toHaveBeenCalled();
    });

    test('validates all roster member names before writing any HouseholdMember or InvitationCode updates', async () => {
      const mockMemberUpdate = jest.fn().mockResolvedValue({});
      const mockMemberCreate = jest.fn().mockResolvedValue({});
      (mockPrisma as unknown as Record<string, unknown>).householdMember = {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'hm-primary',
            invitationCodeId: 'code-1',
            fullName: 'Alice Vance',
            firstName: 'Alice',
            lastName: 'Vance',
            role: 'PRIMARY',
            email: 'alice@example.com',
            phone: null,
            dietaryNotes: null,
            tags: [],
            displayOrder: 0,
            seatNumber: 1,
          },
          {
            id: 'hm-plus-1',
            invitationCodeId: 'code-1',
            fullName: 'Open Plus-One Slot',
            firstName: null,
            lastName: null,
            role: 'PLUS_ONE',
            email: null,
            phone: null,
            dietaryNotes: null,
            tags: [],
            displayOrder: 1,
            seatNumber: 2,
          },
        ]),
        update: mockMemberUpdate,
        create: mockMemberCreate,
      };

      mockGetGuestInviteSession.mockResolvedValue({ code: 'VALID100', guestName: 'Alice Vance' });
      (mockPrisma.invitationCode.findUnique as jest.Mock).mockResolvedValue({
        id: 'code-1',
        code: 'VALID100',
        guestName: 'Alice Vance',
        plusOneAllocations: 1,
        extraFields: {},
      });

      const req = new NextRequest('http://localhost/api/guest/address', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          members: [
            { id: 'hm-primary', fullName: 'Alice Updated' },
            { id: 'hm-plus-1', fullName: 'Plus-One #1' },
          ],
        }),
      });

      const res = await PUT(req);
      expect(res.status).toBe(400);
      expect(mockMemberUpdate).not.toHaveBeenCalled();
      expect(mockMemberCreate).not.toHaveBeenCalled();
      expect(mockPrisma.invitationCode.update).not.toHaveBeenCalled();
    });
  });
});
