import type { NormalizedDemoRequest, StaticDemoStore } from '../types';
import { handleRegistryCatalogAndScrapeRoutes } from './registry/catalogAndScrapeHandlers';
import { handleRegistryCheckoutAndSessionRoutes } from './registry/checkoutClaimAndSessionHandlers';

export async function handleRegistryRoutes(
  req: NormalizedDemoRequest,
  store: StaticDemoStore,
  mode: 'browser' | 'msw',
): Promise<Response | null> {
  const catalogResponse = await handleRegistryCatalogAndScrapeRoutes(
    req,
    store,
    mode,
  );
  if (catalogResponse) {
    return catalogResponse;
  }

  const checkoutResponse = await handleRegistryCheckoutAndSessionRoutes(
    req,
    store,
  );
  if (checkoutResponse) {
    return checkoutResponse;
  }

  return null;
}
