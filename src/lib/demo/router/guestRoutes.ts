import type { DemoRouteContext } from './http';
import { handleDemoGuestAddressRoutes } from './guest/addressRoutes';
import { handleDemoScheduleAndRsvpRoutes } from './guest/scheduleAndRsvpRoutes';
import { handleDemoGuestSessionAndAuthRoutes } from './guest/sessionAndAuthRoutes';
export { buildDemoGuestBootstrap } from './guest/shared';

type DemoGuestRouteHandler = (ctx: DemoRouteContext) => Promise<Response | null>;

const DEMO_GUEST_ROUTE_HANDLERS: readonly DemoGuestRouteHandler[] = [
  handleDemoGuestSessionAndAuthRoutes,
  handleDemoGuestAddressRoutes,
  handleDemoScheduleAndRsvpRoutes,
];

export async function handleGuestRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  for (const handler of DEMO_GUEST_ROUTE_HANDLERS) {
    const response = await handler(ctx);
    if (response) {
      return response;
    }
  }
  return null;
}
