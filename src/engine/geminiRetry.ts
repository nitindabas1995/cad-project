import { ThinkingLevel } from '@google/genai';

export function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|RESOURCE_EXHAUSTED|quota/i.test(msg);
}

export function isDailyQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /PerDay|requests per day|FreeTier/i.test(msg);
}

let sharedPrimaryQuotaCooldownUntilMs = 0;

export function isPrimaryQuotaCooledDown(nowMs: number = Date.now()): boolean {
  return nowMs < sharedPrimaryQuotaCooldownUntilMs;
}

export function markPrimaryQuotaExhausted(err?: unknown, nowMs: number = Date.now()): void {
  const cooldownMs = err && isDailyQuotaError(err) ? 10 * 60_000 : 60_000;
  sharedPrimaryQuotaCooldownUntilMs = Math.max(sharedPrimaryQuotaCooldownUntilMs, nowMs + cooldownMs);
}

export function resetPrimaryQuotaCooldown(): void {
  sharedPrimaryQuotaCooldownUntilMs = 0;
}

export function isAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /403|PERMISSION_DENIED|API_KEY_INVALID/i.test(msg);
}

export function isTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /timed out|AbortError|aborted|ETIMEDOUT/i.test(msg);
}

export function isHighDemandError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /503|UNAVAILABLE|high demand|overloaded/i.test(msg);
}

export function isRetryableGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|500|502|503|504|RESOURCE_EXHAUSTED|UNAVAILABLE|INTERNAL|high demand|overloaded|quota|timed out|AbortError|aborted|ECONNRESET|ETIMEDOUT|fetch failed/i.test(
    msg,
  );
}

export function formatGeminiApiError(err: unknown, fallback: string): string {
  if (isQuotaError(err)) {
    return 'Gemini API daily quota reached (429 RESOURCE_EXHAUSTED). Select a billing-enabled API key in Settings > Secrets for higher limits, or use .DXF / .STEP upload or the Equations / Inverse NSGA-II tabs.';
  }
  if (isAuthError(err)) {
    return 'Gemini API key is invalid or lacks permission. Please verify your key in Settings > Secrets.';
  }
  if (isTimeoutError(err)) {
    return 'Gemini request timed out under load. Please retry in a few seconds.';
  }
  const msg = err instanceof Error ? err.message : String(err || fallback);
  if (msg.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(msg) as { error?: { message?: string } };
      if (parsed?.error?.message) return parsed.error.message.slice(0, 260);
    } catch {
      // keep fallback
    }
  }
  return msg || fallback;
}

/**
 * Runs an async operation with a hard timeout AND an AbortSignal so timed-out
 * HTTP calls are actively canceled instead of leaking sockets and timers.
 */
export async function runWithAbortTimeout<T>(
  timeoutMs: number,
  runner: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error(`Gemini request timed out after ${Math.round(timeoutMs / 1000)}s.`);
      reject(err);
      controller.abort(err);
    }, timeoutMs);
  });

  const runnerPromise = Promise.resolve().then(() => runner(controller.signal));
  runnerPromise.catch(() => {
    // Suppress late abort rejections when timeoutPromise already rejected
  });

  try {
    return await Promise.race([runnerPromise, timeoutPromise]);
  } catch (err) {
    if (timedOut) {
      throw new Error(`Gemini request timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    throw err;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export interface GeminiGenerateClientLike {
  models: {
    generateContent: (params: {
      model: string;
      contents: unknown;
      config?: Record<string, unknown>;
    }) => Promise<{ text?: string }>;
  };
}

export interface FallbackCallerOptions {
  primaryModel?: string;
  fallbackModel?: string;
  fallbackBackoffMs?: number[];
  quotaCooldownMs?: number;
  highDemandCooldownMs?: number;
  minFallbackTimeoutMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Creates a resilient Gemini caller with:
 * - Active AbortSignal cancellation & guaranteed timer cleanup
 * - Short circuit-breaker cooldowns on 429/503 so multi-pass pipelines stay fast
 * - Explicit ThinkingLevel.MINIMAL on gemini-3.1-flash-lite fallback
 * - Automatic responseSchema relaxation if fallback #1 stalls on constrained JSON decoding
 * - Zero noisy stderr/warn spam for handled transient failovers
 */
export function createGeminiFallbackCaller(options: FallbackCallerOptions = {}) {
  const primaryModel = options.primaryModel ?? 'gemini-4-hydrogen';
  const fallbackModel = options.fallbackModel ?? 'gemini-3.1-flash-lite';
  const fallbackBackoffMs = options.fallbackBackoffMs ?? [0, 1200];
  const quotaCooldownMs = options.quotaCooldownMs ?? 60_000;
  const highDemandCooldownMs = options.highDemandCooldownMs ?? 12_000;
  const minFallbackTimeoutMs = options.minFallbackTimeoutMs ?? 45_000;
  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let primaryCooldownUntilMs = 0;

  async function call<TResponse extends { text?: string } = { text?: string }>(
    ai: GeminiGenerateClientLike,
    contents: unknown,
    config: Record<string, unknown> = {},
    thinkingLevel: ThinkingLevel = ThinkingLevel.LOW,
    timeoutMs = 25_000,
  ): Promise<TResponse> {
    let primaryErr: unknown = null;

    const nowMs = now();
    const useSharedCooldown = !options.now;
    if (nowMs >= primaryCooldownUntilMs && (!useSharedCooldown || !isPrimaryQuotaCooledDown(nowMs))) {
      try {
        return (await runWithAbortTimeout(timeoutMs, (abortSignal) =>
          ai.models.generateContent({
            model: primaryModel,
            contents,
            config: {
              ...config,
              abortSignal,
              thinkingConfig: { thinkingLevel },
            },
          }),
        )) as TResponse;
      } catch (err) {
        primaryErr = err;
        if (isQuotaError(err)) {
          primaryCooldownUntilMs = now() + quotaCooldownMs;
          if (useSharedCooldown) markPrimaryQuotaExhausted(err, now());
        } else if (isHighDemandError(err)) {
          primaryCooldownUntilMs = now() + highDemandCooldownMs;
        }
        if (isAuthError(err) || !isRetryableGeminiError(err)) {
          throw err;
        }
      }
    }

    // Fallback to gemini-3.1-flash-lite (separate capacity bucket, MINIMAL thinking for fast response)
    let lastFallbackErr: unknown = primaryErr;
    let stripSchemaOnNextAttempt = false;

    for (let i = 0; i < fallbackBackoffMs.length; i++) {
      if (fallbackBackoffMs[i] > 0) {
        await sleep(fallbackBackoffMs[i]);
      }

      const attemptConfig: Record<string, unknown> = { ...config };
      if (stripSchemaOnNextAttempt && 'responseSchema' in attemptConfig) {
        delete attemptConfig.responseSchema;
        if (!attemptConfig.responseMimeType) {
          attemptConfig.responseMimeType = 'application/json';
        }
      }

      const attemptTimeoutMs = stripSchemaOnNextAttempt
        ? Math.max(timeoutMs, minFallbackTimeoutMs + 5_000)
        : Math.max(timeoutMs, minFallbackTimeoutMs);

      try {
        return (await runWithAbortTimeout(attemptTimeoutMs, (abortSignal) =>
          ai.models.generateContent({
            model: fallbackModel,
            contents,
            config: {
              ...attemptConfig,
              abortSignal,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            },
          }),
        )) as TResponse;
      } catch (fallbackErr) {
        lastFallbackErr = fallbackErr;
        if (isAuthError(fallbackErr) || !isRetryableGeminiError(fallbackErr)) {
          throw fallbackErr;
        }
        // If constrained responseSchema decoding timed out on attempt #1, relax schema on attempt #2
        if (isTimeoutError(fallbackErr) && 'responseSchema' in config) {
          stripSchemaOnNextAttempt = true;
        }
      }
    }

    throw lastFallbackErr instanceof Error
      ? lastFallbackErr
      : new Error('Gemini service is temporarily overloaded. Please retry in a few seconds.');
  }

  return {
    call,
    resetCooldowns() {
      primaryCooldownUntilMs = 0;
    },
  };
}
