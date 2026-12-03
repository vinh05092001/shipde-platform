import { formatStructuredLog } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { invalid, type TrackingCommand } from './claim-tracking-input';

/** The claim facts a tracking step depends on, read under the claim row lock. */
export interface ClaimFacts {
  status: string;
  carrier_ticket: string | null;
  requested_amount: bigint;
  accepted_amount: bigint;
}

export type StatusAfter = 'SUBMITTED' | 'IN_REVIEW' | 'ACCEPTED' | 'REJECTED';

/** What the step writes: the new claim status and, for a carrier response, the accepted total. */
export interface Transition {
  status_after: StatusAfter;
  accepted_amount: bigint | null;
}

const conflict = (code: string, message: string): never => {
  throw new CanonicalApiException(409, code, message, false);
};
const invalidState = () =>
  conflict('INVALID_STATE_TRANSITION', 'Trạng thái hồ sơ khiếu nại không cho phép bước này');

/**
 * D3, the tracking transitions on the merged claim states (PR-06 steps 6 and 7):
 * - CARRIER_REFERENCE: SUBMITTED without a ticket -> IN_REVIEW, storing the carrier's ticket; any
 *   claim that already has a ticket gets CLAIM_REFERENCE_ALREADY_SET.
 * - CARRIER_RESPONSE: SUBMITTED or IN_REVIEW with a ticket -> ACCEPTED (full or partial total)
 *   or REJECTED.
 * - SUPPLEMENT: REJECTED, or ACCEPTED below the requested amount -> SUBMITTED (re-filed).
 * D5: the carrier-accepted total never decreases. A partial total below the one already recorded,
 * or a rejection after an acceptance, is refused instead of erasing an accepted amount.
 */
export function nextState(claim: ClaimFacts, command: TrackingCommand): Transition {
  if (command.kind === 'CARRIER_REFERENCE') {
    // AC-CLM-04-01: a claim that already holds a carrier reference answers ALREADY_SET whatever
    // its later status (recording moves it to IN_REVIEW), so this check precedes the status check.
    if (claim.carrier_ticket !== null)
      conflict('CLAIM_REFERENCE_ALREADY_SET', 'Hồ sơ khiếu nại đã có mã tiếp nhận của hãng');
    if (claim.status !== 'SUBMITTED') invalidState();
    return { status_after: 'IN_REVIEW', accepted_amount: null };
  }
  if (command.kind === 'SUPPLEMENT') {
    const partial = claim.status === 'ACCEPTED' && claim.accepted_amount < claim.requested_amount;
    if (claim.status !== 'REJECTED' && !partial) invalidState();
    return { status_after: 'SUBMITTED', accepted_amount: null };
  }
  if (claim.status !== 'SUBMITTED' && claim.status !== 'IN_REVIEW') invalidState();
  if (claim.carrier_ticket === null)
    conflict('CLAIM_REFERENCE_REQUIRED', 'Cần ghi mã tiếp nhận của hãng trước phản hồi');
  if (claim.requested_amount <= 0n)
    conflict('CLAIM_INCOMPLETE', 'Hồ sơ khiếu nại chưa có số tiền yêu cầu');
  const total =
    command.outcome === 'ACCEPTED_FULL'
      ? claim.requested_amount
      : command.outcome === 'REJECTED'
        ? 0n
        : BigInt(command.accepted_amount ?? 0);
  if (command.outcome === 'ACCEPTED_PARTIAL' && total >= claim.requested_amount)
    invalid([{ field: 'accepted_amount', code: 'OUT_OF_RANGE' }]);
  if (total < claim.accepted_amount)
    conflict('CLAIM_ACCEPTANCE_DECREASE', 'Không thể giảm số tiền hãng đã chấp nhận');
  return {
    status_after: command.outcome === 'REJECTED' ? 'REJECTED' : 'ACCEPTED',
    accepted_amount: total,
  };
}

/**
 * Money leaves as integer VND numbers in 0..MAX_SAFE_INTEGER. Anything else cannot be shown
 * exactly, so the request fails closed (500, not retryable) instead of rounding.
 */
export function vndOut(value: bigint): number {
  if (value >= 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value);
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message: 'Claim amount outside the safe integer range',
      metadata: { error: 'RangeError' },
    })
  );
  throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Hệ thống đang gặp sự cố', false);
}
