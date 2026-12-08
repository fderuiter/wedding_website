import { NextRequest, NextResponse } from 'next/server';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { isAdminRequest } from '@/core/auth/auth.server';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { prisma } from '@/lib/prisma';
import { subEventService } from '@/features/sub-events';
import { thankYouService, type ProgressMetrics } from '@/features/registry';

interface OverviewRsvpSummary {
  totalInvitations: number;
  attendingHouseholds: number;
  declinedHouseholds: number;
  pendingHouseholds: number;
  attendingHeadcount: number;
  declinedHeadcount: number;
  pendingHeadcount: number;
}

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
    rsvpSummary,
    registryAggregate,
    claimedItemsCount,
    mostWantedCount,
    pendingHoldsCount,
    thankYouMetrics,
  ] = await Promise.all([
    subEventService.getRsvpSummary(),
    registryEnabled
      ? prisma.registryItem.aggregate({
        where: { isSample: false },
        _sum: { amountContributed: true },
        _count: { _all: true },
      })
      : Promise.resolve(null),
    registryEnabled
      ? prisma.registryItem.count({
        where: { isSample: false, purchased: true },
      })
      : Promise.resolve(0),
    registryEnabled
      ? prisma.registryItem.count({
        where: { isSample: false, isMostWanted: true },
      })
      : Promise.resolve(0),
    registryEnabled
      ? prisma.contributor.count({
        where: {
          status: { equals: 'RESERVED', mode: 'insensitive' },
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
    totalInvitations: rsvpSummary.global.totalInvitations,
    attendingHouseholds: rsvpSummary.global.attendingHouseholds,
    declinedHouseholds: rsvpSummary.global.declinedHouseholds,
    pendingHouseholds: rsvpSummary.global.pendingHouseholds,
    attendingHeadcount: rsvpSummary.global.attendingHeadcount,
    declinedHeadcount: rsvpSummary.global.declinedHeadcount,
    pendingHeadcount: rsvpSummary.global.pendingHeadcount,
  };

  const totalFundedRaw = Number(registryAggregate?._sum?.amountContributed ?? 0);
  const totalFundedAmount = Number.isFinite(totalFundedRaw)
    ? Math.round(totalFundedRaw * 100) / 100
    : 0;

  const registry: OverviewRegistrySummary | null = registryEnabled
    ? {
      totalItems: registryAggregate?._count?._all ?? 0,
      claimedItems: claimedItemsCount,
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

  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
});
