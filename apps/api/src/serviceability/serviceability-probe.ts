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

/** The adapter seam (CARRIER-ADAPTER.md `checkServiceability`). */
export interface ServiceabilityProbe {
  check(request: ProbeRequest): Promise<ProbeOutcome>;
}

export const SERVICEABILITY_PROBE = Symbol('SERVICEABILITY_PROBE');

/** Budget for one carrier answer; a slower one is a timeout, isolated from the other options. */
export const PROBE_TIMEOUT_MS = 5_000;

/**
 * Slice A1 default: no live adapter is merged yet, so no carrier is asked and nothing can be
 * AVAILABLE. FEAT-QTE-01 and the adapter slices bind a real probe to this token (D5).
 */
export class UnconnectedProbe implements ServiceabilityProbe {
  async check(): Promise<ProbeOutcome> {
    return { kind: 'NOT_CONNECTED' };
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
 * starts in its own macrotask, with its own deadline and timer, and its settle time is taken in a
 * callback on the adapter's own promise; so another probe's blocking work cannot turn a timely
 * answer into a timeout, and an overdue answer is a timeout even if it settles before the overdue
 * timer runs (D5).
 */
export function probeWithDeadline(
  probe: ServiceabilityProbe,
  request: ProbeRequest,
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<ProbeOutcome> {
  return new Promise<ProbeOutcome>((resolve) => {
    setImmediate(() => {
      const deadline = Date.now() + timeoutMs;
      const timer = setTimeout(() => resolve({ kind: 'TIMEOUT' }), timeoutMs);
      const settle = (outcome: ProbeOutcome) => {
        clearTimeout(timer);
        resolve(Date.now() > deadline ? { kind: 'TIMEOUT' } : outcome);
      };
      let pending: Promise<ProbeOutcome>;
      try {
        pending = Promise.resolve(probe.check(frozenCopy(request)));
      } catch {
        return settle({ kind: 'PROVIDER_ERROR' });
      }
      pending.then(settle, () => settle({ kind: 'PROVIDER_ERROR' }));
    });
  });
}
