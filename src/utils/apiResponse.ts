import { NextResponse } from 'next/server';

export interface ApiResponseMeta {
  skipAuthLockout?: boolean;
}

export interface ApiJsonInit extends ResponseInit {
  skipAuthLockout?: boolean;
}

const taggedApiResponses = new WeakMap<object, ApiResponseMeta>();
const DEFAULT_API_RESPONSE_META: ApiResponseMeta = Object.freeze({});

/**
 * Builds a standard JSON `NextResponse` carrying an explicit `{ success }` envelope
 * and tags the instance in memory so `withApiMiddleware` can pass 2xx responses
 * through without re-parsing and re-serializing the JSON body.
 */
export function apiJson<T extends { success: boolean }>(
  body: T,
  init?: ApiJsonInit
): NextResponse<T> {
  let response: NextResponse<T>;
  let meta: ApiResponseMeta = DEFAULT_API_RESPONSE_META;

  if (init && 'skipAuthLockout' in init) {
    const { skipAuthLockout, ...responseInit } = init;
    response = NextResponse.json(body, responseInit);
    if (skipAuthLockout) {
      meta = { skipAuthLockout: true };
    }
  } else {
    response = NextResponse.json(body, init);
  }

  taggedApiResponses.set(response, meta);
  return response;
}

/**
 * Builds a standard `{ success: true, data }` JSON `NextResponse` and tags the
 * instance in memory via `apiJson` so `withApiMiddleware` can pass 2xx responses
 * through without re-parsing and re-serializing the JSON body.
 */
export function apiData<T>(
  data: T,
  init?: ApiJsonInit
): NextResponse<{ success: true; data: T }> {
  return apiJson({ success: true as const, data }, init);
}

/**
 * Returns the in-memory passthrough metadata for responses created via `apiJson` or `apiData`,
 * or `undefined` for untagged `Response` / `NextResponse` instances.
 */
export function getApiResponseMeta(
  response: Response | NextResponse
): ApiResponseMeta | undefined {
  if (!response || typeof response !== 'object') {
    return undefined;
  }
  return taggedApiResponses.get(response);
}
