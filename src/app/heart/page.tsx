import { getAppConfig } from '@/lib/config';
import { isFeatureEnabled } from '@/lib/modules';
import { notFound } from 'next/navigation';
import { isAdminRequest } from '@/core/auth/auth.server';
import { enforceActiveGuestPageSession } from '@/core/auth/guestInviteSession';
import HeartClient from './HeartClient';

export const metadata = {
  title: 'Interactive Heart',
  description: 'A 3D interactive heart for our wedding.',
};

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
