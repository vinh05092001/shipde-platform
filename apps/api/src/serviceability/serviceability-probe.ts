import type { Candidate } from './evaluate';
import type { ServiceabilityInput } from './serviceability-input';

/** One account and service to ask the carrier about, with the exact inputs (BR-AVL-01). */
export type ProbeRequest = Candidate & { input: ServiceabilityInput };

/**
 * What a carrier adapter observed. REJECTED is an explicit route, parcel or service refusal;
 * everything that is not an answer stays distinct so it can never read as UNSUPPORTED (BR-AVL-02).
 */
export type ProbeOutcome =
  | { kind: 'SUPPORTED' }
  | { kind: 'REJECTED' }
  | { kind: 'TIMEOUT' }
  | { kind: 'PROVIDER_ERROR' }
  | { kind: 'AUTH_ERROR' }
  | { kind: 'NOT_CONNECTED' };

/** Delivers the carrier's answer; the time is taken inside this call (D5). */
export type ProbeAnswer = (outcome: ProbeOutcome) => void;

/**
 * The adapter seam (CARRIER-ADAPTER.md `checkServiceability`). The adapter calls `answer`
 * synchronously from the callback that receives the carrier's response, so the answer time is
 * taken at that moment even if another adapter then blocks the event loop; a promise-based
 * observer could only timestamp it in a later callback. Adapters must not block the event loop.
 * A throw, a rejected promise, or a returned promise that settles without an answer is a provider
 * error.
 */
export interface ServiceabilityProbe {
  check(request: ProbeRequest, answer: ProbeAnswer): void | Promise<void>;
}

export const SERVICEABILITY_PROBE = Symbol('SERVICEABILITY_PROBE');

/** Budget for one carrier answer; a slower one is a timeout, isolated from the other options. */
export const PROBE_TIMEOUT_MS = 5_000;

/**
 * Slice A1 default: no live adapter is merged yet, so no carrier is asked and nothing can be
 * AVAILABLE. FEAT-QTE-01 and the adapter slices bind a real probe to this token (D5).
 */
export class UnconnectedProbe implements ServiceabilityProbe {
  check(_request: ProbeRequest, answer: ProbeAnswer): void {
    answer({ kind: 'NOT_CONNECTED' });
  }
}

/** A deep-frozen copy: an adapter can neither change the caller's data nor another probe's. */
export function frozenCopy<T>(value: T): T {
  const freeze = (v: unknown): unknown => {
    if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
      for (const member of Object.values(v)) freeze(member);
      Object.freeze(v);
    }
    return v;
  };
  return freeze(structuredClone(value)) as T;
}

/**
 * Runs one probe within the deadline. A throw or a late answer is never a rejection. Each probe
 * starts in its own macrotask with its own deadline and timer; the deadline is judged when the
 * adapter calls `answer`, so an overdue answer is a timeout even if it comes before the timer
 * runs, and another adapter blocking the event loop afterwards cannot make it late (D5).
 */
export function probeWithDeadline(
  probe: ServiceabilityProbe,
  request: ProbeRequest,
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<ProbeOutcome> {
  return new Promise<ProbeOutcome>((resolve) => {
    setImmediate(() => {
      const deadline = Date.now() + timeoutMs;
      let done = false;
      const finish = (outcome: ProbeOutcome) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(outcome);
      };
      const timer = setTimeout(() => finish({ kind: 'TIMEOUT' }), timeoutMs);
      const answer: ProbeAnswer = (outcome) =>
        finish(Date.now() > deadline ? { kind: 'TIMEOUT' } : outcome);
      const failed = () => answer({ kind: 'PROVIDER_ERROR' });
      try {
        const pending = probe.check(frozenCopy(request), answer);
        if (pending) Promise.resolve(pending).then(failed, failed);
      } catch {
        failed();
      }
    });
  });
}
