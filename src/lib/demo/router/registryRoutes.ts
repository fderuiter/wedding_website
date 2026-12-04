import type { DemoRouteContext } from './http';
import { handleDemoRegistryCatalogAndScrapeRoutes } from './registry/catalogAndScrapeRoutes';
import { handleDemoRegistryCheckoutAndSessionRoutes } from './registry/checkoutClaimAndSessionRoutes';
import { handleDemoContributorAndThankYouRoutes } from './registry/contributorAndThankYouRoutes';

type DemoRegistryRouteHandler = (ctx: DemoRouteContext) => Promise<Response | null>;

const DEMO_REGISTRY_ROUTE_HANDLERS: readonly DemoRegistryRouteHandler[] = [
  handleDemoRegistryCatalogAndScrapeRoutes,
  handleDemoRegistryCheckoutAndSessionRoutes,
  handleDemoContributorAndThankYouRoutes,
];

export async function handleRegistryAndThankYouRoutes(
  ctx: DemoRouteContext,
): Promise<Response | null> {
  for (const handler of DEMO_REGISTRY_ROUTE_HANDLERS) {
    const response = await handler(ctx);
    if (response) {
      return response;
    }
  }
  return null;
}
