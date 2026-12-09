/**
 * Shared deadline for outbound HTTP calls (carrier APIs, webhooks). Every call gets a hard cap even
 * when its caller forgot to pass an AbortSignal; a caller signal still wins when it fires first.
 * See infra/prod/hardening/timeout-budget.md for how the numbers fit the request budget.
 */

/** Default per-call cap; matches the carrier isolation budget (carrier-isolation/isolation-policy). */
export const DEFAULT_OUTBOUND_TIMEOUT_MS = 10_000;
/** Upper bound for any outbound call made from a request path (Cloudflare gives up at 100 s). */
export const MAX_OUTBOUND_TIMEOUT_MS = 60_000;

export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

function assertTimeout(timeoutMs: number): void {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('Outbound timeout must be a positive number of milliseconds');
  }
}

/** A signal that fires at `timeoutMs` or when `signal` fires, whichever is first. */
export function deadlineSignal(
  timeoutMs: number = DEFAULT_OUTBOUND_TIMEOUT_MS,
  signal?: AbortSignal | null
): AbortSignal {
  assertTimeout(timeoutMs);
  const timeout = AbortSignal.timeout(Math.min(Math.ceil(timeoutMs), MAX_OUTBOUND_TIMEOUT_MS));
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Wraps a fetch implementation so every call is bounded by `timeoutMs`. Use it as the default
 * `fetcher` of a carrier adapter: `new GhnProbe(bases, timedFetch())`.
 */
export function timedFetch(
  timeoutMs: number = DEFAULT_OUTBOUND_TIMEOUT_MS,
  fetcher: FetchLike = (input, init) => fetch(input, init)
): FetchLike {
  assertTimeout(timeoutMs);
  return (input, init) =>
    fetcher(input, { ...init, signal: deadlineSignal(timeoutMs, init?.signal) });
}
