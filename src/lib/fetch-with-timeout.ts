/**
 * Client-side request bounds so a stalled server/DB can never leave the UI
 * spinning for minutes (incident 2026-12-27: "Creating Adda..." hung >3min).
 */

export class FetchTimeoutError extends Error {
  constructor(message = "Request timed out") {
    super(message);
    this.name = "FetchTimeoutError";
  }
}

export function isFetchTimeoutError(error: unknown): boolean {
  return error instanceof FetchTimeoutError;
}

/** Human message for timeout failures; safe to show as-is. */
export const REQUEST_TIMEOUT_MESSAGE =
  "This is taking longer than usual. Please check your connection and try again.";

/** Default ceiling for create/join/media/host mutation requests. */
export const MUTATION_TIMEOUT_MS = 15_000;
/** Default ceiling for polling/read requests. */
export const POLL_TIMEOUT_MS = 10_000;

export async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs: number = MUTATION_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new FetchTimeoutError(`Request to ${input} exceeded ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Poll cadence with exponential backoff: healthy polls keep the base
 * interval; consecutive failures stretch it (4s -> 8s -> 16s -> 30s cap)
 * so a stalled backend is not hammered by every participant's browser.
 */
export function pollDelayMs(consecutiveFailures: number, baseMs = 4_000): number {
  if (consecutiveFailures <= 0) return baseMs;
  return Math.min(baseMs * 2 ** consecutiveFailures, 30_000);
}
