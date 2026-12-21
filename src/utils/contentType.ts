import { ApiError } from './ApiError';
import {
  BoundedStreamOverflowError,
  parseExceededContentLength,
  readBoundedRequestText,
} from './boundedStream';

interface HeaderAwareRequest {
  headers?: {
    get?: (_name: string) => string | null;
  };
  body?: unknown;
  json?: () => Promise<unknown>;
  text?: () => Promise<string>;
  clone?: () => HeaderAwareRequest;
}

export interface ParseJsonBodyOptions {
  allowEmpty?: boolean;
  invalidJsonMessage?: string;
  maxBytes?: number;
}

export const DEFAULT_MAX_JSON_BODY_BYTES = 256 * 1024;
export const UNSUPPORTED_JSON_MEDIA_TYPE_MESSAGE =
  'Unsupported Media Type: Content-Type must be application/json';
const REQUEST_BODY_TOO_LARGE_MESSAGE = 'Request body too large';

/**
 * Extracts the lowercase media-type essence (e.g. `application/json`) from a request's
 * `Content-Type` header, stripping optional parameters such as `; charset=utf-8`.
 */
export function getRequestMediaType(req: {
  headers?: { get?: (_name: string) => string | null };
}): string | null {
  const raw = typeof req?.headers?.get === 'function' ? req.headers.get('content-type') : null;
  if (!raw || !raw.trim()) {
    return null;
  }
  const essence = raw.split(';')[0]?.trim().toLowerCase() || '';
  return essence || null;
}

export function isJsonMediaType(mediaType: string | null): boolean {
  return mediaType === 'application/json';
}

/**
 * Requires `Content-Type: application/json` before parsing a JSON request body,
 * throwing `ApiError(415)` otherwise.
 */
export function assertJsonContentType(req: {
  headers?: { get?: (_name: string) => string | null };
}): void {
  const mediaType = getRequestMediaType(req);
  if (!isJsonMediaType(mediaType)) {
    throw new ApiError(415, UNSUPPORTED_JSON_MEDIA_TYPE_MESSAGE);
  }
}

/**
 * Validates `Content-Type: application/json` and parses the JSON body while enforcing
 * a strict byte ceiling (defaulting to 256 KiB).
 * When `allowEmpty` is `true`, requests with no `Content-Type` header and an empty body
 * resolve to `{}` while non-empty bodies or non-JSON media types still throw `ApiError(415)`
 * and oversized bodies throw `ApiError(413)`.
 */
export async function parseJsonRequestBody<T = unknown>(
  req: HeaderAwareRequest,
  options?: ParseJsonBodyOptions
): Promise<T> {
  const mediaType = getRequestMediaType(req);
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_JSON_BODY_BYTES;

  if (options?.allowEmpty && mediaType === null) {
    const contentLength =
      typeof req?.headers?.get === 'function' ? req.headers.get('content-length')?.trim() : null;
    if (contentLength === '0') {
      return {} as T;
    }

    const hasReadableStreamBody =
      Boolean(req.body) && typeof (req.body as { getReader?: unknown }).getReader === 'function';
    if (hasReadableStreamBody || typeof req.text === 'function') {
      let rawText: string;
      try {
        rawText = await readBoundedRequestText(req as unknown as Request, { maxBytes });
      } catch (err: unknown) {
        if (err instanceof BoundedStreamOverflowError) {
          throw new ApiError(413, REQUEST_BODY_TOO_LARGE_MESSAGE);
        }
        return {} as T;
      }
      if (!rawText || !rawText.trim()) {
        return {} as T;
      }
      throw new ApiError(415, UNSUPPORTED_JSON_MEDIA_TYPE_MESSAGE);
    }

    if (parseExceededContentLength(req.headers as Headers | undefined, maxBytes) !== null) {
      throw new ApiError(413, REQUEST_BODY_TOO_LARGE_MESSAGE);
    }

    if (typeof req.json === 'function') {
      try {
        const rawText = await readBoundedRequestText(req as unknown as Request, { maxBytes });
        if (!rawText || !rawText.trim()) {
          return {} as T;
        }
        const parsed: unknown = JSON.parse(rawText);
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          Object.keys(parsed as Record<string, unknown>).length === 0
        ) {
          return {} as T;
        }
      } catch (err: unknown) {
        if (err instanceof BoundedStreamOverflowError) {
          throw new ApiError(413, REQUEST_BODY_TOO_LARGE_MESSAGE);
        }
        return {} as T;
      }

      throw new ApiError(415, UNSUPPORTED_JSON_MEDIA_TYPE_MESSAGE);
    }

    return {} as T;
  }

  assertJsonContentType(req);

  let rawText: string;
  try {
    rawText = await readBoundedRequestText(req as unknown as Request, { maxBytes });
  } catch (err: unknown) {
    if (err instanceof BoundedStreamOverflowError) {
      throw new ApiError(413, REQUEST_BODY_TOO_LARGE_MESSAGE);
    }
    throw new ApiError(400, options?.invalidJsonMessage ?? 'Invalid JSON payload');
  }

  if (options?.allowEmpty && !rawText.trim()) {
    return {} as T;
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new ApiError(400, options?.invalidJsonMessage ?? 'Invalid JSON payload');
  }
}
