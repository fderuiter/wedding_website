import {
  hydrateDemoStateFromStorage,
  isDemoRuntimeActive,
  setDemoRuntimeActive,
} from './demoStore';
import {
  type DemoRouteContext,
  jsonResponse,
  resolveApiPathname,
} from './router/http';
import { handlePublicAndWeatherRoutes } from './router/publicWeatherRoutes';
import { handleGuestRoutes } from './router/guestRoutes';
import { handleRegistryAndThankYouRoutes } from './router/registryRoutes';
import { handleMediaAndPhotoRoutes } from './router/mediaRoutes';
import { handleAdminWorkflowRoutes } from './router/adminWorkflowRoutes';
import { handleAdminEntityRoutes } from './router/entityEngine';

type DemoRouteHandler = (ctx: DemoRouteContext) => Promise<Response | null>;

const DEMO_ROUTE_PIPELINE: ReadonlyArray<DemoRouteHandler> = [
  handlePublicAndWeatherRoutes,
  handleGuestRoutes,
  handleRegistryAndThankYouRoutes,
  handleMediaAndPhotoRoutes,
  handleAdminWorkflowRoutes,
  handleAdminEntityRoutes,
];

async function routeDemoApiUrl(
  url: URL,
  init?: RequestInit,
  rawInput?: RequestInfo | URL
): Promise<Response> {
  const method = (init?.method || (rawInput instanceof Request ? rawInput.method : 'GET') || 'GET')
    .toUpperCase();
  const ctx: DemoRouteContext = {
    url,
    path: url.pathname,
    method,
    init,
    rawInput,
  };

  for (const handler of DEMO_ROUTE_PIPELINE) {
    const response = await handler(ctx);
    if (response) {
      return response;
    }
  }

  return jsonResponse(
    {
      success: false,
      error: `Demo endpoint not implemented: ${method} ${url.pathname}`,
    },
    404
  );
}

let activeInterceptCount = 0;
let originalFetchRef: typeof window.fetch | null = null;
let primedInterceptorCleanup: (() => void) | null = null;
let primedForMount = false;

export async function dispatchDemoApiRequest(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response | null> {
  if (!isDemoRuntimeActive()) {
    if (!primedForMount) return null;
    primedForMount = false;
    hydrateDemoStateFromStorage();
    setDemoRuntimeActive(true);
  }
  const apiUrl = resolveApiPathname(input);
  if (!apiUrl) return null;
  if (init?.signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  return routeDemoApiUrl(apiUrl, init, input);
}

declare global {
  interface Window {
    __DEMO_API_DISPATCH__?: typeof dispatchDemoApiRequest;
  }
}

export function installDemoFetchInterceptor(): () => void {
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
    return () => {};
  }

  activeInterceptCount += 1;
  if (activeInterceptCount === 1) {
    originalFetchRef = window.fetch.bind(window);
    const fallbackFetch = originalFetchRef;
    window.__DEMO_API_DISPATCH__ = dispatchDemoApiRequest;

    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const demoResponse = await dispatchDemoApiRequest(input, init);
      if (demoResponse) {
        return demoResponse;
      }
      return fallbackFetch(input, init);
    };
  }

  return () => {
    activeInterceptCount = Math.max(0, activeInterceptCount - 1);
    if (activeInterceptCount === 0) {
      primedForMount = false;
      primedInterceptorCleanup = null;
      delete window.__DEMO_API_DISPATCH__;
      if (originalFetchRef) {
        window.fetch = originalFetchRef;
        originalFetchRef = null;
      }
    }
  };
}

export function primeDemoRuntimeForMount(): void {
  if (typeof window === 'undefined') return;
  if (!isDemoRuntimeActive()) {
    primedForMount = true;
  }
  if (!primedInterceptorCleanup && activeInterceptCount === 0) {
    primedInterceptorCleanup = installDemoFetchInterceptor();
  }
}

export function consumePrimedDemoFetchInterceptor(): (() => void) | null {
  primedForMount = false;
  const cleanup = primedInterceptorCleanup;
  primedInterceptorCleanup = null;
  return cleanup;
}
