import type { NormalizedDemoRequest, StaticDemoStore } from '../types';
import { handleGuestPortalPublicRoutes } from './public/guestPortalHandlers';
import { handlePhotoPublicRoutes } from './public/photoPublicHandlers';
import { handleRsvpPublicRoutes } from './public/rsvpPublicHandlers';
import { handleSchedulePublicRoutes } from './public/schedulePublicHandlers';
import { handleSystemAndAssetPublicRoutes } from './public/systemAndAssetHandlers';

type StaticDemoPublicHandler = (
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
) => Promise<Response | null>;

const PUBLIC_ROUTE_HANDLERS: readonly StaticDemoPublicHandler[] = [
  handleSystemAndAssetPublicRoutes,
  handleSchedulePublicRoutes,
  handleRsvpPublicRoutes,
  handlePhotoPublicRoutes,
  handleGuestPortalPublicRoutes,
];

export async function handlePublicRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
): Promise<Response | null> {
  for (const handler of PUBLIC_ROUTE_HANDLERS) {
    const response = await handler(req, store);
    if (response) {
      return response;
    }
  }
  return null;
}
