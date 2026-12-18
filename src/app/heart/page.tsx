import type { Metadata } from 'next';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { resolveActiveScene3D } from '@/lib/theme/scene3d';
import { notFound } from 'next/navigation';
import { isAdminRequest } from '@/core/auth/auth.server';
import { enforceActiveGuestPageSession } from '@/core/auth/guestInviteSession';
import { getAssetMetadata } from './registry';
import HeartClient from './HeartClient';

export async function generateMetadata(): Promise<Metadata> {
  const config = await getAppConfig();
  const resolvedScene3d = resolveActiveScene3D(
    config?.scene3dConfig,
    config?.themeTokens,
    config?.themePreset,
  );
  const asset = getAssetMetadata(resolvedScene3d.asset);

  return {
    title: asset.pageTitle,
    description: asset.isPlural
      ? `Interactive 3D ${asset.noun} for our wedding.`
      : `A 3D interactive ${asset.noun} for our wedding.`,
  };
}

interface HeartPageProps {
  searchParams?: Promise<{ preview?: string | string[] }>;
}

export default async function HeartPage(props?: HeartPageProps) {
  const isStaticExport =
    process.env.STATIC_EXPORT === 'true' ||
    process.env.STATIC_EXPORT === '1' ||
    process.env.npm_lifecycle_event === 'build:export';
  const [, config, resolvedSearchParams] = await Promise.all([
    enforceActiveGuestPageSession(),
    getAppConfig(),
    isStaticExport || !props?.searchParams
      ? Promise.resolve(undefined)
      : props.searchParams,
  ]);

  const previewParam = resolvedSearchParams?.preview;
  const isPreviewRequest = Array.isArray(previewParam)
    ? previewParam.includes('true')
    : previewParam === 'true';

  if (!isFeatureEnabled('interactive3D', config.modules)) {
    const isAuthorizedPreview =
      !isStaticExport && isPreviewRequest && (await isAdminRequest());
    if (!isAuthorizedPreview) {
      notFound();
    }
  }
  
  return (
    <HeartClient 
      partner1Name={config.partner1Name || config.brideName || ''} 
      partner2Name={config.partner2Name || config.groomName || ''} 
      isPreview={isPreviewRequest}
    />
  );
}
