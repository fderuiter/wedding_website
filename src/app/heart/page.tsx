import type { Metadata } from 'next';
import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { getPresetTokens } from '@/lib/theme/presets';
import {
  DEFAULT_SCENE_3D,
  mapLegacyScene3dConfigToScene3D,
  resolveScene3DConfig,
} from '@/lib/theme/scene3d';
import { notFound } from 'next/navigation';
import { isAdminRequest } from '@/core/auth/auth.server';
import { enforceActiveGuestPageSession } from '@/core/auth/guestInviteSession';
import { getAssetMetadata } from './registry';
import HeartClient from './HeartClient';

export async function generateMetadata(): Promise<Metadata> {
  const config = await getAppConfig();
  const basePresetTokens = getPresetTokens(config?.themePreset, 'light');
  const presetDefaults = resolveScene3DConfig(basePresetTokens, DEFAULT_SCENE_3D);
  const legacyFallbacks = mapLegacyScene3dConfigToScene3D(config?.scene3dConfig);
  const resolvedScene3d = resolveScene3DConfig(config?.themeTokens, {
    ...presetDefaults,
    ...legacyFallbacks,
  });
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
  await enforceActiveGuestPageSession();
  const isStaticExport =
    process.env.STATIC_EXPORT === 'true' ||
    process.env.STATIC_EXPORT === '1' ||
    process.env.npm_lifecycle_event === 'build:export';
  const [config, resolvedSearchParams] = await Promise.all([
    getAppConfig(),
    isStaticExport || !props?.searchParams
      ? Promise.resolve(undefined)
      : props.searchParams,
  ]);

  if (!isFeatureEnabled('interactive3D', config.modules)) {
    const previewParam = resolvedSearchParams?.preview;
    const isPreviewRequest = Array.isArray(previewParam)
      ? previewParam.includes('true')
      : previewParam === 'true';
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
    />
  );
}
