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

/** Runs one probe within the deadline. A throw or a late answer is never a rejection. */
export async function probeWithDeadline(
  probe: ServiceabilityProbe,
  request: ProbeRequest,
  timeoutMs = PROBE_TIMEOUT_MS
): Promise<ProbeOutcome> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<ProbeOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ kind: 'TIMEOUT' }), timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => probe.check(request))
        .catch((): ProbeOutcome => ({ kind: 'PROVIDER_ERROR' })),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
