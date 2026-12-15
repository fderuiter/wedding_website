import { prisma } from '@/lib/prisma';
import { BroadcastService } from '../service';
import {
  buildBroadcastAudienceCountQuery,
  buildBroadcastPreviewAggregateQuery,
} from '../audienceSql';

jest.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    invitationCode: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
    },
    householdMember: {
      findMany: jest.fn(),
    },
    subEvent: {
      findUnique: jest.fn(),
    },
    broadcastMessage: {
      create: jest.fn(),
    },
  },
}));

jest.mock('@/lib/config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({
    weddingDate: new Date('2026-10-25'),
    venueName: 'Grand Hall',
    baseUrl: 'https://example.wedding',
    emailProvider: 'none',
    broadcastBatchSize: 50,
    broadcastBatchDelayMs: 0,
  }),
}));

describe('BroadcastService PostgreSQL aggregate path (Unit Regression)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('executes a single $queryRaw aggregate query for SMS preview without falling back to findMany', async () => {
    const queryRawMock = (prisma as unknown as { $queryRaw: jest.Mock }).$queryRaw;
    queryRawMock.mockResolvedValueOnce([
      {
        matchedCount: 42,
        missingContactCount: 7,
        sampleGuestId: 'guest-sms-1',
      },
    ]);
    (prisma.invitationCode.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'guest-sms-1',
      code: 'SMS123',
      guestName: 'Alex Rivera',
      householdName: 'Rivera Household',
      email: 'alex@example.com',
      extraFields: { phone: '+15551234567' },
      members: [],
    });

    const result = await BroadcastService.renderPreview({
      channel: 'SMS',
      body: 'Hello {{guestName}}',
      targetFilters: {
        attendanceStatus: 'attending',
        addressStatus: 'complete',
        dietaryCategory: 'nut-free',
        searchQuery: 'rivera',
      },
    });

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(prisma.invitationCode.findMany).not.toHaveBeenCalled();
    expect(prisma.invitationCode.count).not.toHaveBeenCalled();
    expect(prisma.invitationCode.findFirst).not.toHaveBeenCalled();
    expect(prisma.invitationCode.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.invitationCode.findUnique).toHaveBeenCalledWith({
      where: { id: 'guest-sms-1' },
      select: expect.objectContaining({
        id: true,
        code: true,
        guestName: true,
        householdName: true,
        email: true,
        extraFields: true,
        members: expect.any(Object),
      }),
    });
    expect(result.matchedCount).toBe(42);
    expect(result.missingContactCount).toBe(7);
    expect(result.body).toContain('Alex Rivera');
  });

  it('skips sample guest findUnique when sampleGuestId is already supplied or matchedCount is 0', async () => {
    const queryRawMock = (prisma as unknown as { $queryRaw: jest.Mock }).$queryRaw;

    // Case 1: matchedCount === 0
    queryRawMock.mockResolvedValueOnce([
      {
        matchedCount: 0,
        missingContactCount: 0,
        sampleGuestId: null,
      },
    ]);

    const emptyPreview = await BroadcastService.renderPreview({
      channel: 'SMS',
      body: 'Hello {{guestName}}',
      targetFilters: { attendanceStatus: 'declined' },
    });

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(prisma.invitationCode.findUnique).not.toHaveBeenCalled();
    expect(prisma.invitationCode.findMany).not.toHaveBeenCalled();
    expect(emptyPreview.matchedCount).toBe(0);
    expect(emptyPreview.missingContactCount).toBe(0);

    // Case 2: explicit sampleGuestId already fetched before resolvePreviewAudienceSummary
    jest.clearAllMocks();
    (prisma.invitationCode.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'explicit-guest',
      code: 'EXP1',
      guestName: 'Jordan Lee',
      householdName: 'Lee Household',
      email: 'jordan@example.com',
      extraFields: { phone: '+15550001111' },
      members: [],
    });
    queryRawMock.mockResolvedValueOnce([
      {
        matchedCount: 15,
        missingContactCount: 2,
        sampleGuestId: null,
      },
    ]);

    const explicitPreview = await BroadcastService.renderPreview({
      channel: 'EMAIL',
      subject: 'Update',
      body: 'Hi {{guestName}}',
      sampleGuestId: 'explicit-guest',
      targetFilters: { dietaryCategory: 'vegan' },
    });

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(prisma.invitationCode.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.invitationCode.findMany).not.toHaveBeenCalled();
    expect(explicitPreview.matchedCount).toBe(15);
    expect(explicitPreview.missingContactCount).toBe(2);
  });

  it('executes a single $queryRaw count query for filtered scheduled broadcasts without falling back to findMany', async () => {
    const queryRawMock = (prisma as unknown as { $queryRaw: jest.Mock }).$queryRaw;
    queryRawMock.mockResolvedValueOnce([{ count: 19 }]);
    const scheduledFor = new Date(Date.now() + 3_600_000).toISOString();
    (prisma.broadcastMessage.create as jest.Mock).mockResolvedValueOnce({
      id: 'sched-1',
      channel: 'SMS',
      body: 'See you soon',
      status: 'SCHEDULED',
      scheduledFor: new Date(scheduledFor),
      totalRecipients: 19,
    });

    const created = await BroadcastService.sendBroadcast({
      channel: 'SMS',
      body: 'See you soon',
      scheduledFor,
      targetFilters: {
        attendanceStatus: 'pending',
        addressStatus: 'missing',
        dietaryCategory: 'gluten-free',
        searchQuery: 'smith',
      },
    });

    expect(queryRawMock).toHaveBeenCalledTimes(1);
    expect(prisma.invitationCode.findMany).not.toHaveBeenCalled();
    expect(prisma.invitationCode.count).not.toHaveBeenCalled();
    expect(created.totalRecipients).toBe(19);
    expect(prisma.broadcastMessage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        status: 'SCHEDULED',
        totalRecipients: 19,
      }),
    });
  });

  it('parameterizes all user-supplied filter values in Prisma.sql fragments to prevent SQL injection', () => {
    const maliciousSearch = '\'; DROP TABLE "InvitationCode"; --';
    const maliciousHousehold = 'O\'Reilly\' OR 1=1 --';
    const maliciousGroup = 'VIP\' UNION SELECT 1 --';
    const maliciousTag = 'family\'; DELETE FROM "InvitationCode"; --';
    const maliciousSubEvent = 'se-1\' OR \'1\'=\'1';
    const maliciousDietary = 'halal\'; DROP TABLE "HouseholdMember"; --';

    const countQuery = buildBroadcastAudienceCountQuery({
      filters: {
        searchQuery: maliciousSearch,
        householdName: maliciousHousehold,
        partyGroup: maliciousGroup,
        partyTags: [maliciousTag],
        subEventId: maliciousSubEvent,
        subEventRsvpStatus: 'attending',
        dietaryCategory: maliciousDietary,
        attendanceStatus: 'attending',
        addressStatus: 'complete',
      },
      excludeSampleGuests: true,
      isPublicSubEvent: false,
      hasHouseholdMembers: true,
    });

    expect(Array.isArray(countQuery.strings)).toBe(true);
    expect(Array.isArray(countQuery.values)).toBe(true);
    const rawSqlTemplate = countQuery.strings.join(' ');
    expect(rawSqlTemplate).not.toContain('DROP TABLE');
    expect(rawSqlTemplate).not.toContain('DELETE FROM');
    expect(rawSqlTemplate).not.toContain('UNION SELECT');
    expect(rawSqlTemplate).not.toContain("O'Reilly");

    expect(countQuery.values).toContain(maliciousSearch.toLowerCase());
    expect(countQuery.values).toContain(maliciousHousehold.toLowerCase());
    expect(countQuery.values).toContain(maliciousGroup);
    expect(countQuery.values).toContain(maliciousSubEvent);
    expect(countQuery.values).toContain(maliciousDietary.toLowerCase());

    const previewQuery = buildBroadcastPreviewAggregateQuery({
      filters: {
        selectedIds: ['id-1\' OR 1=1 --'],
        attendanceStatus: 'declined',
      },
      channel: 'SMS',
      needSampleGuest: true,
      excludeSampleGuests: true,
      isPublicSubEvent: false,
      hasHouseholdMembers: true,
    });
    expect(previewQuery.strings.join(' ')).not.toContain('OR 1=1');
    expect(previewQuery.values).toEqual(
      expect.arrayContaining([['id-1\' OR 1=1 --'], 'declined'])
    );
  });
});
