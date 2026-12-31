import { NextRequest } from 'next/server';
import { apiJson } from '@/utils/apiResponse';
import { withApiMiddleware } from '@/utils/withApiMiddleware';
import { ApiError } from '@/utils/ApiError';
import { isAdminRequest } from '@/core/auth/auth.server';
import { getAppConfig, isSiteInitialized } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modulesRuntime';
import { evaluateOnboardingMilestones } from '@/lib/onboardingMilestones';
import { prisma } from '@/lib/prisma';

/**
 * Evaluates administrative onboarding setup milestones using aggregate database counts
 * and application configuration checks, excluding sample records (`isSample: true`).
 */
export const GET = withApiMiddleware(async (req: NextRequest) => {
  const isAdmin = await isAdminRequest(req);
  if (!isAdmin) {
    throw new ApiError(401, 'Unauthorized');
  }

  const config = await getAppConfig();
  const registryEnabled = isFeatureEnabled('registry', config?.modules);

  const [
    guestCount,
    registryItemCount,
    externalRegistryCount,
    seatingCount,
    publicSubEventCount,
    candidateContentNodes,
  ] = await Promise.all([
    prisma.invitationCode.count({
      where: {
        isSample: false,
        NOT: {
          partyTags: {
            has: 'address-collection',
          },
        },
      },
    }),
    registryEnabled
      ? prisma.registryItem.count({ where: { isSample: false } })
      : Promise.resolve(0),
    registryEnabled && typeof prisma.externalRegistry?.count === 'function'
      ? prisma.externalRegistry.count({ where: { isSample: false } })
      : Promise.resolve(0),
    prisma.seatingTable.count({ where: { isSample: false } }),
    prisma.subEvent?.count
      ? prisma.subEvent.count({ where: { isPrivate: false } })
      : Promise.resolve(0),
    prisma.contentNode?.findMany
      ? prisma.contentNode.findMany({
        where: {
          OR: [
            { type: 'FAQ' },
            { type: 'Schedule' },
            { type: 'Logistics' },
            { tags: { has: 'Schedule' } },
            { tags: { has: 'schedule' } },
          ],
        },
        select: { type: true, tags: true, data: true },
      })
      : Promise.resolve([]),
  ]);

  const payload = evaluateOnboardingMilestones({
    config,
    isSiteInitialized: isSiteInitialized(config),
    guestCount,
    registryItemCount,
    externalRegistryCount,
    seatingCount,
    publicSubEventCount,
    candidateContentNodes,
    registryEnabled,
  });

  return apiJson(payload, {
    headers: {
      'Cache-Control': 'no-store',
    },
  });
});
