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
  type InitialGuestSession,
  type RegistryPageProps,
} from '@/features/registry';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { REGISTRY_MAX_CATALOG_LIMIT } from '@/utils/registryPagination';

export const metadata: Metadata = createPageMetadata({
  title: 'Gift Registry',
  description: 'Browse our wedding gift registry, cash funds, and group gifting options.',
  canonical: '/registry',
});

async function loadRegistryServerProps(
  config: Awaited<ReturnType<typeof getAppConfig>>
): Promise<RegistryPageProps | null> {
  try {
    const [isAdmin, hasPasscodeSession, inviteSession, catalogSummary] = await Promise.all([
      isAdminRequest().catch(() => false),
      isGuestRequest().catch(() => false),
      getGuestInviteSession().catch(() => null),
      registryService.getActiveCatalogCapabilitiesSummary(),
    ]);

    const [rawItemsResult, initialStores] = await Promise.all([
      registryService.getAllItems({
        page: 1,
        limit: REGISTRY_MAX_CATALOG_LIMIT,
        includeContributors: isAdmin,
      }),
      registryService.getExternalRegistries({
        includeHidden: false,
        includeSample: isAdmin,
      }),
    ]);

    const groupGiftingEnabled = isFeatureEnabled('groupGifting', config.modules);
    const initialItems = formatRegistryItemsForViewer(rawItemsResult, {
      isAdmin,
      groupGiftingEnabled,
      fallbackLimit: REGISTRY_MAX_CATALOG_LIMIT,
    });
    const initialCapabilities = buildRegistryCapabilities({
      config,
      isAdmin,
      isPasscodeGuest: hasPasscodeSession,
      guestSession: inviteSession,
      catalogSummary,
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
  const config = await getAppConfig();
  if (!isFeatureEnabled('registry', config.modules)) {
    notFound();
  }

  if (isStaticExportBuild()) {
    return <RegistryPage />;
  }

  const serverProps = await loadRegistryServerProps(config);
  if (!serverProps) {
    return <RegistryPage />;
  }

  return <RegistryPage {...serverProps} />;
}
