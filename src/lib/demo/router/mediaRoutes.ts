import type { DemoRouteContext } from './http';
import { handleDemoAdminPhotoModerationRoutes } from './media/adminPhotoModerationRoutes';
import { handleDemoGuestPhotoUploadRoutes } from './media/guestPhotoUploadRoutes';
import { handleDemoMediaLibraryAndExportRoutes } from './media/mediaLibraryAndExportRoutes';
export { getDemoPhotoQrTokenVersion } from './media/shared';

type DemoMediaRouteHandler = (ctx: DemoRouteContext) => Promise<Response | null>;

const DEMO_MEDIA_AND_PHOTO_HANDLERS: readonly DemoMediaRouteHandler[] = [
  handleDemoGuestPhotoUploadRoutes,
  handleDemoMediaLibraryAndExportRoutes,
  handleDemoAdminPhotoModerationRoutes,
];

export async function handleMediaAndPhotoRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  for (const handler of DEMO_MEDIA_AND_PHOTO_HANDLERS) {
    const response = await handler(ctx);
    if (response) {
      return response;
    }
  }
  return null;
}
