import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { isAdminRequest } from '@/core/auth/auth.server';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { prisma } from '@/lib/prisma';
import { subEventService, type OverviewRsvpSummary } from '@/features/sub-events';
import { thankYouService, type ProgressMetrics } from '@/features/registry';

interface OverviewRegistrySummary {
  totalItems: number;
  claimedItems: number;
  mostWantedCount: number;
  totalFundedAmount: number;
  pendingHoldsCount: number;
}

interface OverviewSummaryResponse {
  success: true;
  registryEnabled: boolean;
  rsvp: OverviewRsvpSummary;
  registry: OverviewRegistrySummary | null;
  thankYou: ProgressMetrics | null;
}

/**
 * Aggregates live couple-planning KPIs (RSVP attendance, gift funding, pending RESERVED holds,
 * and thank-you note progress) in parallel for the Admin Overview dashboard.
 */
export const GET = withApiMiddleware(async (req: NextRequest) => {
  const isAdmin = await isAdminRequest(req);
  if (!isAdmin) {
    throw new ApiError(401, 'Unauthorized');
  }

  const config = await getAppConfig();
  const registryEnabled = isFeatureEnabled('registry', config?.modules);

  const [
    rsvpCounts,
    registryGroups,
    pendingHoldsCount,
    thankYouMetrics,
  ] = await Promise.all([
    subEventService.getRsvpOverviewCounts(),
    registryEnabled
      ? prisma.registryItem.groupBy({
        by: ['purchased', 'isMostWanted'],
        where: { isSample: false },
        _count: { _all: true },
        _sum: { amountContributed: true },
      })
      : Promise.resolve([]),
    registryEnabled
      ? prisma.contributor.count({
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
      })
      : Promise.resolve(0),
    registryEnabled ? thankYouService.getProgressMetrics() : Promise.resolve(null),
  ]);

  const rsvp: OverviewRsvpSummary = {
    totalInvitations: rsvpCounts.totalInvitations,
    attendingHouseholds: rsvpCounts.attendingHouseholds,
    declinedHouseholds: rsvpCounts.declinedHouseholds,
    pendingHouseholds: rsvpCounts.pendingHouseholds,
    attendingHeadcount: rsvpCounts.attendingHeadcount,
    declinedHeadcount: rsvpCounts.declinedHeadcount,
    pendingHeadcount: rsvpCounts.pendingHeadcount,
  };

  let totalItems = 0;
  let claimedItems = 0;
  let mostWantedCount = 0;
  let totalFundedRaw = 0;

  for (const group of registryGroups) {
    const count = group._count?._all ?? 0;
    totalItems += count;
    if (group.purchased) {
      claimedItems += count;
    }
    if (group.isMostWanted) {
      mostWantedCount += count;
    }
    const groupAmount = Number(group._sum?.amountContributed ?? 0);
    if (Number.isFinite(groupAmount)) {
      totalFundedRaw += groupAmount;
    }
  }

  const totalFundedAmount = Number.isFinite(totalFundedRaw)
    ? Math.round(totalFundedRaw * 100) / 100
    : 0;

  const registry: OverviewRegistrySummary | null = registryEnabled
    ? {
      totalItems,
      claimedItems,
      mostWantedCount,
      totalFundedAmount,
      pendingHoldsCount,
    }
    : null;

  const payload: OverviewSummaryResponse = {
    success: true,
    registryEnabled,
    rsvp,
    registry,
    thankYou: registryEnabled ? thankYouMetrics : null,
  };

  return apiJson(payload, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
});
