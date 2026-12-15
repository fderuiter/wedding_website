import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { createPageMetadata } from '@/app/metadata';
import { isStaticExportBuild } from '@/core/auth/adminPageGuard';
import { isAdminRequest } from '@/core/auth/auth.server';
import { isGuestRequest } from '@/core/auth/guest.server';
import { getGuestInviteSession } from '@/core/auth/guestInviteSession';
import {
  buildRegistryCapabilities,
  formatRegistryItemsForViewer,
  RegistryPage,
  registryService,
  resolveRegistryCapabilityQueryNeeds,
  type InitialGuestSession,
  type RegistryPageProps,
} from '@/features/registry';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { REGISTRY_INITIAL_VISIBLE_ITEMS } from '@/utils/registryPagination';

export const metadata: Metadata = createPageMetadata({
  title: 'Gift Registry',
  description: 'Browse our wedding gift registry, cash funds, and group gifting options.',
  canonical: '/registry',
});

interface Wave1Context {
  config: Awaited<ReturnType<typeof getAppConfig>>;
  isAdmin: boolean;
  hasPasscodeSession: boolean;
  inviteSession: Awaited<ReturnType<typeof getGuestInviteSession>>;
}

async function loadRegistryServerProps({
  config,
  isAdmin,
  hasPasscodeSession,
  inviteSession,
}: Wave1Context): Promise<RegistryPageProps | null> {
  try {
    const groupGiftingEnabled = isFeatureEnabled('groupGifting', config.modules);
    const excludeGroupGiftingRestricted = !isAdmin && !groupGiftingEnabled;
    const capabilityNeeds = resolveRegistryCapabilityQueryNeeds({
      config,
      isAdmin,
      isPasscodeGuest: hasPasscodeSession,
      guestSession: inviteSession,
    });

    const [rawItemsResult, initialStores, catalogMetadata] = await Promise.all([
      registryService.getAllItems({
        page: 1,
        limit: REGISTRY_INITIAL_VISIBLE_ITEMS,
        includeContributors: isAdmin,
        ...(excludeGroupGiftingRestricted ? { excludeGroupGiftingRestricted: true } : {}),
      }),
      registryService.getExternalRegistries({
        includeHidden: false,
        includeSample: isAdmin,
      }),
      registryService.getCatalogMetadata({
        excludeGroupGiftingRestricted,
        includePhysicalCapabilityCheck: capabilityNeeds.needsPhysicalItemsCheck,
        includeFundsOrGroupGiftsCapabilityCheck: capabilityNeeds.needsFundsOrGroupGiftsCheck,
      }),
    ]);

    const initialItems = formatRegistryItemsForViewer(rawItemsResult, {
      isAdmin,
      groupGiftingEnabled,
      fallbackLimit: REGISTRY_INITIAL_VISIBLE_ITEMS,
    });
    const hasActiveExternalRegistries = initialStores.some(
      (store) => !store.isSample && store.isVisible !== false
    );
    const initialCapabilities = buildRegistryCapabilities({
      config,
      isAdmin,
      isPasscodeGuest: hasPasscodeSession,
      guestSession: inviteSession,
      catalogSummary: {
        hasActivePhysicalItems: catalogMetadata.hasActivePhysicalItems,
        hasActiveFundsOrGroupGifts: catalogMetadata.hasActiveFundsOrGroupGifts,
        hasActiveExternalRegistries,
      },
    });
    const initialSession: InitialGuestSession = inviteSession
      ? {
        isVerified: true,
        invitationCode: inviteSession.code,
        guestName: inviteSession.guestName,
        email: inviteSession.email ?? null,
        hasPasscodeSession,
      }
      : {
        isVerified: false,
        invitationCode: null,
        guestName: null,
        email: null,
        hasPasscodeSession,
      };

    return {
      initialItems,
      initialFacets: catalogMetadata.facets,
      initialStores,
      initialCapabilities,
      initialSession,
      initialIsAdmin: isAdmin,
      initialDataUpdatedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

export default async function Page() {
  if (isStaticExportBuild()) {
    return <RegistryPage />;
  }

  const [config, isAdmin, hasPasscodeSession, inviteSession] = await Promise.all([
    getAppConfig(),
    isAdminRequest().catch(() => false),
    isGuestRequest().catch(() => false),
    getGuestInviteSession().catch(() => null),
  ]);

  if (!isFeatureEnabled('registry', config.modules)) {
    notFound();
  }

  const serverProps = await loadRegistryServerProps({
    config,
    isAdmin,
    hasPasscodeSession,
    inviteSession,
  });
  if (!serverProps) {
    return <RegistryPage />;
  }

  return <RegistryPage {...serverProps} />;
}
