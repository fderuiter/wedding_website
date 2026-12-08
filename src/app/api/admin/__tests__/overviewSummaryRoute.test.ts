/** @jest-environment node */

import { NextRequest } from 'next/server';
import { GET } from '../overview-summary/route';
import { resetRateLimitsForTesting } from '@/utils/rateLimit';
import type { AppConfigDTO } from '@/features/content';

jest.mock('@/core/auth/auth.server', () => ({
  isAdminRequest: jest.fn(),
}));

jest.mock('@/lib/config', () => {
  const actual = jest.requireActual('@/lib/config');
  return {
    ...actual,
    getAppConfig: jest.fn(),
  };
});

jest.mock('@/features/sub-events', () => ({
  subEventService: {
    getRsvpOverviewCounts: jest.fn(),
    getRsvpSummary: jest.fn(),
  },
}));

jest.mock('@/features/registry', () => ({
  thankYouService: {
    getProgressMetrics: jest.fn(),
  },
}));

jest.mock('@/lib/prisma', () => ({
  prisma: {
    registryItem: {
      groupBy: jest.fn(),
      aggregate: jest.fn(),
      count: jest.fn(),
    },
    contributor: {
      count: jest.fn(),
    },
  },
}));

import { isAdminRequest } from '@/core/auth/auth.server';
import { getAppConfig } from '@/lib/config';
import { prisma } from '@/lib/prisma';
import { subEventService } from '@/features/sub-events';
import { thankYouService } from '@/features/registry';

const mockIsAdminRequest = isAdminRequest as jest.MockedFunction<typeof isAdminRequest>;
const mockGetAppConfig = getAppConfig as jest.MockedFunction<typeof getAppConfig>;
const mockGetRsvpOverviewCounts = subEventService.getRsvpOverviewCounts as jest.Mock;
const mockGetRsvpSummary = subEventService.getRsvpSummary as jest.Mock;
const mockGetProgressMetrics = thankYouService.getProgressMetrics as jest.Mock;

function makeRequest(authenticated = true) {
  return new NextRequest('http://localhost/api/admin/overview-summary', {
    method: 'GET',
    headers: authenticated ? { cookie: 'admin_auth=valid-token' } : undefined,
  });
}

describe('GET /api/admin/overview-summary', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetRateLimitsForTesting();
    mockGetRsvpOverviewCounts.mockResolvedValue({
      totalInvitations: 40,
      attendingHouseholds: 28,
      declinedHouseholds: 4,
      pendingHouseholds: 8,
      attendingHeadcount: 54,
      declinedHeadcount: 6,
      pendingHeadcount: 14,
    });
  });

  it('rejects unauthenticated requests with 401 Unauthorized', async () => {
    mockIsAdminRequest.mockResolvedValue(false);

    const res = await GET(makeRequest(false), {});
    expect(res.status).toBe(401);

    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe('Unauthorized');
    expect(mockGetRsvpOverviewCounts).not.toHaveBeenCalled();
    expect(mockGetRsvpSummary).not.toHaveBeenCalled();
    expect(mockGetProgressMetrics).not.toHaveBeenCalled();
  });

  it('aggregates RSVP, registry, pending holds, and thank-you metrics in parallel with Cache-Control: no-store', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      modules: { registry: true },
    } as unknown as AppConfigDTO);

    (prisma.registryItem.groupBy as jest.Mock).mockResolvedValue([
      { purchased: true, isMostWanted: true, _count: { _all: 1 }, _sum: { amountContributed: 500 } },
      { purchased: true, isMostWanted: false, _count: { _all: 2 }, _sum: { amountContributed: 750.25 } },
      { purchased: false, isMostWanted: true, _count: { _all: 1 }, _sum: { amountContributed: 150.25 } },
      { purchased: false, isMostWanted: false, _count: { _all: 1 }, _sum: { amountContributed: 50 } },
    ]);
    (prisma.contributor.count as jest.Mock).mockResolvedValue(2);
    mockGetProgressMetrics.mockResolvedValue({
      total: 6,
      sent: 4,
      unsent: 2,
      notNeeded: 0,
      thanked: 4,
      completionPercentage: 67,
    });

    const res = await GET(makeRequest(true), {});
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const body = await res.json();
    const data = body.data ?? body;

    expect(mockGetRsvpOverviewCounts).toHaveBeenCalledTimes(1);
    expect(mockGetRsvpSummary).not.toHaveBeenCalled();
    expect(prisma.registryItem.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.registryItem.groupBy).toHaveBeenCalledWith({
      by: ['purchased', 'isMostWanted'],
      where: { isSample: false },
      _count: { _all: true },
      _sum: { amountContributed: true },
    });
    expect(prisma.registryItem.aggregate).not.toHaveBeenCalled();
    expect(prisma.registryItem.count).not.toHaveBeenCalled();
    expect(prisma.contributor.count).toHaveBeenCalledWith({
      where: {
        status: 'RESERVED',
        NOT: {
          OR: [
            { registryItem: { isSample: true } },
            { invitationCode: { isSample: true } },
            { id: { startsWith: 'sample-contributor-' } },
          ],
        },
      },
    });

    expect(data.registryEnabled).toBe(true);
    expect(data.rsvp).toEqual({
      totalInvitations: 40,
      attendingHouseholds: 28,
      declinedHouseholds: 4,
      pendingHouseholds: 8,
      attendingHeadcount: 54,
      declinedHeadcount: 6,
      pendingHeadcount: 14,
    });
    expect(data.registry).toEqual({
      totalItems: 5,
      claimedItems: 3,
      mostWantedCount: 2,
      totalFundedAmount: 1450.5,
      pendingHoldsCount: 2,
    });
    expect(data.thankYou).toEqual({
      total: 6,
      sent: 4,
      unsent: 2,
      notNeeded: 0,
      thanked: 4,
      completionPercentage: 67,
    });
  });

  it('returns zeroed registry metrics when no non-sample registry items exist', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      modules: { registry: true },
    } as unknown as AppConfigDTO);

    (prisma.registryItem.groupBy as jest.Mock).mockResolvedValue([]);
    (prisma.contributor.count as jest.Mock).mockResolvedValue(0);
    mockGetProgressMetrics.mockResolvedValue({
      total: 0,
      sent: 0,
      unsent: 0,
      notNeeded: 0,
      thanked: 0,
      completionPercentage: 0,
    });

    const res = await GET(makeRequest(true), {});
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const body = await res.json();
    const data = body.data ?? body;

    expect(data.registry).toEqual({
      totalItems: 0,
      claimedItems: 0,
      mostWantedCount: 0,
      totalFundedAmount: 0,
      pendingHoldsCount: 0,
    });
  });

  it('skips registry and thank-you queries when the registry module is disabled', async () => {
    mockIsAdminRequest.mockResolvedValue(true);
    mockGetAppConfig.mockResolvedValue({
      id: 'global',
      modules: { registry: false },
    } as unknown as AppConfigDTO);

    const res = await GET(makeRequest(true), {});
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const body = await res.json();
    const data = body.data ?? body;

    expect(data.registryEnabled).toBe(false);
    expect(data.rsvp.attendingHeadcount).toBe(54);
    expect(data.registry).toBeNull();
    expect(data.thankYou).toBeNull();
    expect(prisma.registryItem.groupBy).not.toHaveBeenCalled();
    expect(prisma.registryItem.aggregate).not.toHaveBeenCalled();
    expect(prisma.registryItem.count).not.toHaveBeenCalled();
    expect(prisma.contributor.count).not.toHaveBeenCalled();
    expect(mockGetProgressMetrics).not.toHaveBeenCalled();
  });
});
