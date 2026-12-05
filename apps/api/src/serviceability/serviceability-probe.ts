import type { Candidate } from './evaluate';
import type { ServiceabilityInput } from './serviceability-input';

/**
 * One account and service to ask the carrier about, with the exact inputs (BR-AVL-01). Plain data
 * only: the credential expiry is an ISO string, so no Date (or other mutable built-in) is shared.
 */
export type ProbeRequest = {
  account: Omit<Candidate['account'], 'expires_at'> & { expires_at: string | null };
  service: Candidate['service'];
  input: ServiceabilityInput;
};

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

const OUTCOME_KINDS = new Set<string>([
  'SUPPORTED',
  'REJECTED',
  'TIMEOUT',
  'PROVIDER_ERROR',
  'AUTH_ERROR',
  'NOT_CONNECTED',
]);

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

/**
 * A deep-frozen plain-data copy: an adapter can neither change the caller's data nor another
 * probe's. The JSON round trip leaves only plain objects, arrays and primitives (a Date becomes
 * its ISO string; Map, Set and typed arrays cannot survive), so freezing really is deep.
 */
export function frozenCopy<T>(value: T): T {
  const freeze = (v: unknown): unknown => {
    if (typeof v === 'object' && v !== null) {
      for (const member of Object.values(v)) freeze(member);
      Object.freeze(v);
    }
    return v;
  };
  return freeze(JSON.parse(JSON.stringify(value))) as T;
}

/** The request one probe receives, as plain data. */
export function probeRequest(candidate: Candidate, input: ServiceabilityInput): ProbeRequest {
  const { account, service } = candidate;
  return frozenCopy({
    account: { ...account, expires_at: account.expires_at?.toISOString() ?? null },
    service,
    input,
  });
}

/** The outcome as it was when answered: a new frozen object, never the adapter's own. */
function snapshot(outcome: unknown): ProbeOutcome {
  try {
    const kind: unknown = (outcome as { kind?: unknown } | null)?.kind;
    if (typeof kind === 'string' && OUTCOME_KINDS.has(kind))
      return Object.freeze({ kind }) as ProbeOutcome;
  } catch {
    // A throwing getter is a broken answer.
  }
  return Object.freeze({ kind: 'PROVIDER_ERROR' });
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
      const timer = setTimeout(() => finish(Object.freeze({ kind: 'TIMEOUT' })), timeoutMs);
      // The first call claims the probe before its argument is touched, so a getter that re-enters
      // answer() is ignored; time and outcome are taken inside the call, later changes are ignored.
      let answered = false;
      const answer: ProbeAnswer = (outcome) => {
        if (answered) return;
        answered = true;
        const late = Date.now() > deadline;
        finish(late ? Object.freeze({ kind: 'TIMEOUT' }) : snapshot(outcome));
      };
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
