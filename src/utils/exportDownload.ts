import { withBasePath } from '@/lib/basePath';

interface NativeExportDownloadPayload {
  ids?: string[];
  urls?: string[];
  tag?: string;
  category?: string;
}

interface NativeExportDownloadOptions {
  url: string;
  filename: string;
  payload?: NativeExportDownloadPayload;
}

interface AnchorDownloadOptions {
  ariaLabel?: string;
  staticDemoBypass?: boolean;
}

interface BlobDownloadOptions extends AnchorDownloadOptions {
  revokeDelayMs?: number;
}

function safeRevokeObjectUrl(objectUrl: string): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') {
    return;
  }
  try {
    URL.revokeObjectURL(objectUrl);
  } catch {
    // Ignore object URL revocation errors in test runners
  }
}

/**
 * Triggers a synthetic hidden anchor download and ensures DOM cleanup in a `finally` block.
 * Marks the anchor with `data-static-demo-bypass="true"` by default so the static demo
 * document click interceptor does not hijack blob or data-URL downloads.
 */
export function triggerAnchorDownload(
  href: string,
  filename: string,
  options?: AnchorDownloadOptions
): void {
  if (typeof document === 'undefined' || !document.body) {
    return;
  }

  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  if (options?.staticDemoBypass !== false) {
    link.dataset.staticDemoBypass = 'true';
  }
  if (options?.ariaLabel) {
    link.setAttribute('aria-label', options.ariaLabel);
  }
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    if (link.parentNode === document.body) {
      document.body.removeChild(link);
    } else if (link.parentNode) {
      link.parentNode.removeChild(link);
    }
  }
}

/**
 * Creates a temporary object URL for a Blob, triggers a hidden anchor download,
 * and revokes the object URL in a `finally` block (optionally delayed by `revokeDelayMs`).
 */
export function downloadBlob(
  blob: Blob,
  filename: string,
  options?: BlobDownloadOptions
): boolean {
  if (typeof document === 'undefined' || !document.body) {
    return false;
  }
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false;
  }

  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(blob);
    triggerAnchorDownload(objectUrl, filename, options);
    return true;
  } finally {
    if (objectUrl) {
      const urlToRevoke = objectUrl;
      const delayMs = options?.revokeDelayMs;
      if (typeof delayMs === 'number' && delayMs > 0) {
        setTimeout(() => safeRevokeObjectUrl(urlToRevoke), delayMs);
      } else {
        safeRevokeObjectUrl(urlToRevoke);
      }
    }
  }
}

async function extractExportErrorMessage(res: Response, fallback: string): Promise<string> {
  let errorMessage = fallback;
  try {
    const contentType = res.headers?.get?.('content-type') || '';
    if (contentType.includes('application/json') && typeof res.json === 'function') {
      const payload: unknown = await res.json();
      const extracted =
        payload && typeof payload === 'object'
          ? (payload as { error?: unknown; message?: unknown }).error ??
            (payload as { error?: unknown; message?: unknown }).message
          : null;
      if (typeof extracted === 'string' && extracted.trim()) {
        errorMessage = extracted.trim();
      }
    } else if (typeof res.text === 'function') {
      const rawText = await res.text();
      if (rawText.trim()) {
        try {
          const parsed = JSON.parse(rawText) as { error?: unknown; message?: unknown };
          const extracted = parsed?.error ?? parsed?.message;
          if (typeof extracted === 'string' && extracted.trim()) {
            errorMessage = extracted.trim();
          }
        } catch {
          if (rawText.trim().length < 200) {
            errorMessage = rawText.trim();
          }
        }
      }
    }
  } catch {
    // Preserve HTTP status fallback message
  }
  return errorMessage;
}

/**
 * Validates export readiness via a lightweight preflight request, then triggers
 * a native browser download (via `<a download>` for GET or a hidden `<form method="POST">`
 * for selective POST exports) so the browser streams the ZIP directly to disk without
 * buffering `Response.blob()` in RAM.
 */
export async function triggerNativeExportDownload({
  url,
  filename,
  payload,
}: NativeExportDownloadOptions): Promise<void> {
  const resolvedUrl = withBasePath(url);

  if (payload) {
    const preflightRes = await fetch(resolvedUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        filename,
        preflight: true,
      }),
    });

    if (!preflightRes.ok) {
      const errorMessage = await extractExportErrorMessage(
        preflightRes,
        `Export request failed with HTTP ${preflightRes.status}`
      );
      throw new Error(errorMessage);
    }

    const form = document.createElement('form');
    form.method = 'POST';
    form.action = resolvedUrl;
    form.style.display = 'none';

    const appendField = (name: string, value: string) => {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = value;
      form.appendChild(input);
    };

    if (Array.isArray(payload.ids)) {
      for (const id of payload.ids) {
        appendField('ids', id);
      }
    }
    if (Array.isArray(payload.urls)) {
      for (const itemUrl of payload.urls) {
        appendField('urls', itemUrl);
      }
    }
    if (payload.tag) {
      appendField('tag', payload.tag);
    }
    if (payload.category) {
      appendField('category', payload.category);
    }
    appendField('filename', filename);

    document.body.appendChild(form);
    try {
      form.submit();
    } finally {
      document.body.removeChild(form);
    }
    return;
  }

  const parsedUrl = new URL(resolvedUrl, window.location.origin);
  const preflightUrl = new URL(parsedUrl.toString());
  preflightUrl.searchParams.set('preflight', '1');
  preflightUrl.searchParams.set('filename', filename);

  const preflightRes = await fetch(`${preflightUrl.pathname}${preflightUrl.search}`);
  if (!preflightRes.ok) {
    const errorMessage = await extractExportErrorMessage(
      preflightRes,
      `Export request failed with HTTP ${preflightRes.status}`
    );
    throw new Error(errorMessage);
  }

  const downloadUrl = new URL(parsedUrl.toString());
  downloadUrl.searchParams.set('filename', filename);

  triggerAnchorDownload(`${downloadUrl.pathname}${downloadUrl.search}`, filename, {
    staticDemoBypass: false,
  });
}

export function parseDispositionFilename(headerValue: string | null | undefined): string | null {
  if (!headerValue) return null;
  const utf8Match = /filename\*=UTF-8''([^;\r\n]+)/i.exec(headerValue);
  if (utf8Match?.[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim());
      if (decoded) return decoded;
    } catch {
      // Fall back to standard filename parameter
    }
  }
  const match = /filename="?([^";\r\n]+)"?/i.exec(headerValue);
  if (match?.[1]?.trim()) {
    return match[1].trim();
  }
  return null;
}

export async function downloadExportBlob(
  url: string,
  fallbackFilename: string,
  init?: RequestInit
): Promise<{ filename: string; blob: Blob }> {
  const resolvedUrl = withBasePath(url);
  const res = init !== undefined ? await fetch(resolvedUrl, init) : await fetch(resolvedUrl);

  if (!res.ok) {
    const errorMessage = await extractExportErrorMessage(
      res,
      `Export failed (HTTP ${res.status}).`
    );
    throw new Error(errorMessage);
  }

  let blob: Blob;
  if (typeof res.blob === 'function') {
    blob = await res.blob();
  } else if (typeof res.arrayBuffer === 'function') {
    const buffer = await res.arrayBuffer();
    blob = new Blob([buffer], {
      type: res.headers?.get?.('content-type') || 'application/octet-stream',
    });
  } else if (typeof res.text === 'function') {
    const text = await res.text();
    blob = new Blob([text], {
      type: res.headers?.get?.('content-type') || 'text/plain; charset=utf-8',
    });
  } else {
    blob = new Blob([]);
  }

  const headerFilename = parseDispositionFilename(res.headers?.get?.('content-disposition'));
  const filename = headerFilename || fallbackFilename;

  if (!downloadBlob(blob, filename)) {
    triggerAnchorDownload('blob:download', filename);
  }

  return { filename, blob };
}
