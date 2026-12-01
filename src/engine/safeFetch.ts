export interface SafeJsonError extends Error {
  status?: number;
  isServerStarting?: boolean;
}

export interface ApiFetchJsonOptions {
  fallbackError?: string;
  maxRetries?: number;
  onRetry?: (attempt: number, maxRetries: number, reason: string) => void;
}

/**
 * Strips `<style>`, `<script>`, and HTML tags so raw CSS/markup (e.g., proxy splash pages)
 * never leaks into user-facing error messages.
 */
function stripHtmlToPlainText(raw: string): string {
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detects AI Studio / Cloud Run dev-proxy "Starting Server..." HTML interstitials
 * (which often arrive with HTTP 200 and Content-Type: text/html while the container boots).
 */
export function isGatewayStartingHtml(raw: string, contentType = ''): boolean {
  const ct = contentType.toLowerCase();
  const sample = raw.slice(0, 1200).toLowerCase();
  if (/starting server|waking up|booting server|please wait while.*server/i.test(sample)) {
    return true;
  }
  if (ct.includes('text/html') && (sample.includes('<!doctype html') || sample.includes('<html'))) {
    return true;
  }
  return false;
}

/**
 * Safely reads a Fetch Response as JSON.
 * Handles non-JSON HTML error/splash pages (e.g., "Starting Server...", 502/504/413)
 * cleanly without leaking raw CSS or throwing cryptic `Unexpected token '<'` SyntaxErrors.
 */
export async function safeReadJsonResponse<T = Record<string, unknown>>(
  res: Response,
  fallbackError = 'Server returned an unexpected response.',
): Promise<T> {
  const raw = await res.text();
  const contentType = res.headers.get('content-type') || '';
  let parsed: unknown = null;

  if (raw.trim().length > 0) {
    try {
      parsed = JSON.parse(raw);
    } catch {
      const starting = isGatewayStartingHtml(raw, contentType);
      const compact = stripHtmlToPlainText(raw).slice(0, 160);
      const message = starting
        ? 'Backend server is starting up or restarting. Please wait a few seconds and retry.'
        : `Server HTTP ${res.status}: ${compact || fallbackError}`;
      const err: SafeJsonError = new Error(message);
      err.status = res.status;
      err.isServerStarting = starting;
      throw err;
    }
  }

  if (!res.ok) {
    const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as {
      error?: unknown;
      message?: unknown;
    };
    const msg =
      typeof obj.error === 'string' && obj.error.trim().length > 0
        ? obj.error
        : typeof obj.message === 'string' && obj.message.trim().length > 0
          ? obj.message
          : `${fallbackError} (HTTP ${res.status})`;
    const err: SafeJsonError = new Error(msg);
    err.status = res.status;
    throw err;
  }

  if (parsed === null) {
    const err: SafeJsonError = new Error(`${fallbackError} (empty response body)`);
    err.status = res.status;
    throw err;
  }

  return parsed as T;
}

async function sleepWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Resilient API JSON fetch wrapper:
 * Automatically detects AI Studio gateway "Starting Server..." HTML interstitials or
 * cold-start 502/503/504 non-JSON responses, polls `/api/health` briefly, and retries
 * cleanly before surfacing an error to the user.
 */
export async function apiFetchJson<T = Record<string, unknown>>(
  url: string,
  init: RequestInit = {},
  options: ApiFetchJsonOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 4;
  const fallbackError = options.fallbackError ?? 'Server request failed.';
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, init);
      return await safeReadJsonResponse<T>(res, fallbackError);
    } catch (err) {
      lastErr = err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      if (init.signal?.aborted) {
        throw err;
      }

      const safeErr = err as SafeJsonError;
      const isNetworkDrop =
        err instanceof TypeError && /fetch|network|load failed/i.test(err.message);
      const shouldRetry = Boolean(safeErr?.isServerStarting) || isNetworkDrop;

      if (!shouldRetry || attempt >= maxRetries) {
        throw err;
      }

      const delayMs = 1500 + attempt * 1200;
      options.onRetry?.(
        attempt + 1,
        maxRetries,
        `Server warming up — waiting for backend (${attempt + 1}/${maxRetries})...`,
      );

      // Probe /api/health to wait for Express to finish booting before re-uploading payload
      await sleepWithAbort(delayMs, init.signal);
      try {
        const healthRes = await fetch('/api/health', {
          method: 'GET',
          signal: init.signal,
        });
        const healthText = await healthRes.text();
        if (isGatewayStartingHtml(healthText, healthRes.headers.get('content-type') || '')) {
          await sleepWithAbort(1200, init.signal);
        }
      } catch {
        // Proceed to next retry attempt cleanly
      }
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(fallbackError);
}
