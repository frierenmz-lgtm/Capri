/**
 * Bounded retries for direct Groq HTTP calls (voice: Whisper and TTS use
 * raw fetch, so the AI SDK's retry does not cover them).
 *
 * The AI SDK already retries the model calls: `streamText` retries the
 * initial request twice by default (`maxRetries: 2`, 2s then 4s backoff,
 * respecting Retry-After) for retryable provider errors, and Capri passes
 * `streamRetries: 2` for errors that arrive after streaming starts. This
 * helper mirrors that policy for fetch: retry 408/409/429/5xx and network
 * errors, at most twice, with exponential backoff. Never retries aborts or
 * other 4xx.
 */

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}

const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_INITIAL_DELAY_MS = 500;
const DEFAULT_BACKOFF_FACTOR = 2;
const MAX_RETRY_AFTER_MS = 60_000;

export type FetchWithRetryOptions = {
  maxRetries?: number;
  initialDelayMs?: number;
  backoffFactor?: number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    // Match what fetch throws on abort so callers keep their 499 handling.
    throw new DOMException("The operation was aborted.", "AbortError");
  }
}

/** Delay before the next attempt: the upstream Retry-After wins when it is sane, else exponential backoff. */
function retryDelayMs(
  response: Response,
  attempt: number,
  initialDelayMs: number,
  backoffFactor: number,
): number {
  const retryAfter = response.headers?.get?.("retry-after");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0)
      return Math.min(MAX_RETRY_AFTER_MS, seconds * 1000);
  }
  return initialDelayMs * Math.pow(backoffFactor, attempt);
}

/**
 * fetch with bounded retries for transient failures. A retried response is
 * returned unread, so the caller can still read its body on the final
 * attempt; the last response is returned (not thrown) so the caller keeps
 * its existing error mapping.
 */
export async function fetchWithRetry(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  options: FetchWithRetryOptions = {},
): Promise<Response> {
  const {
    maxRetries = DEFAULT_MAX_RETRIES,
    initialDelayMs = DEFAULT_INITIAL_DELAY_MS,
    backoffFactor = DEFAULT_BACKOFF_FACTOR,
    sleep = defaultSleep,
    signal,
  } = options;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    throwIfAborted(signal);
    let response: Response;
    try {
      response = await fetch(input, init);
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError" || signal?.aborted) throw e;
      if (attempt < maxRetries) {
        await sleep(initialDelayMs * Math.pow(backoffFactor, attempt));
        continue;
      }
      throw e;
    }
    if (response.ok || !isRetryableStatus(response.status) || attempt === maxRetries)
      return response;
    await sleep(retryDelayMs(response, attempt, initialDelayMs, backoffFactor));
  }
  // Unreachable: every path above returns or throws on the last attempt.
  throw new Error("fetchWithRetry: sin respuesta");
}
