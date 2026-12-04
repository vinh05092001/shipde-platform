import { createHash } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';

/** D3: the modes and carrier outcomes A1 writes; the SQL CHECK lists exactly these. */
export type SubmissionMode = 'CONFIRMED';
export type CarrierSubmissionStatus = 'MANUAL_REQUIRED';

/** D2: printable ASCII is 0x20–0x7E, space included; control characters and non-ASCII are refused. */
const KEY = /^[\x20-\x7e]{16,128}$/;

function invalid(fields: { field: string; code: string }[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu gửi khiếu nại không hợp lệ',
    false,
    undefined,
    fields.map((f) => ({ ...f, message: 'Kiểm tra trường này' }))
  );
}

/**
 * D2: the closed body `{ "confirm": true }` and a 16–128 character printable ASCII Idempotency-Key.
 * Field names only: submitted values never enter an error body.
 */
export function submitInput(body: unknown, key: unknown): { key: string } {
  const fields: { field: string; code: string }[] = [];
  if (typeof key !== 'string' || !KEY.test(key))
    fields.push({
      field: 'Idempotency-Key',
      code: key === undefined ? 'REQUIRED' : 'INVALID_VALUE',
    });
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    fields.push({ field: 'body', code: 'INVALID_VALUE' });
  } else {
    const record = body as Record<string, unknown>;
    for (const name of Object.keys(record))
      if (name !== 'confirm') fields.push({ field: name, code: 'UNKNOWN_FIELD' });
    if (!Object.hasOwn(record, 'confirm')) fields.push({ field: 'confirm', code: 'REQUIRED' });
    else if (record.confirm !== true) fields.push({ field: 'confirm', code: 'INVALID_VALUE' });
  }
  if (fields.length) invalid(fields);
  return { key: key as string };
}

/** D4: what the key is bound to. The body is fixed, so the claim id is the whole request. */
export function submitRequestHash(claimId: string): string {
  return createHash('sha256').update(`claim-submit:v1:${claimId.toLowerCase()}`).digest('hex');
}

/** BR-CLM-02 inputs for automatic submission; a missing fact is never assumed true. */
export interface AutoSubmitFacts {
  claimType: string;
  requestedAmount: number;
  evidenceComplete: boolean;
  policyVerified: boolean;
  deadlineAt: Date;
  now: Date;
}

/** A shop's opt-in. No shop can hold one yet (D6), so every shop gets the disabled default. */
export interface AutoSubmitPolicy {
  enabled: boolean;
  claimTypes: readonly string[];
  maxAmount: number;
}

export const AUTO_SUBMIT_DISABLED: AutoSubmitPolicy = Object.freeze({
  enabled: false,
  claimTypes: Object.freeze([]),
  maxAmount: 0,
});

export type SubmissionDecision =
  | 'NEEDS_EVIDENCE'
  | 'MANUAL_REVIEW'
  | 'EXPIRED_DO_NOT_PROMISE_RECOVERY'
  | 'READY_FOR_CONFIRMATION'
  | 'AUTO_SUBMIT_ELIGIBLE';

/**
 * D6, the claim submission decision table (BR-CLM-02): automatic submission needs shop opt-in, an
 * eligible claim type, verified rules, complete evidence, an amount within the limit and an
 * unexpired deadline. Anything else waits for a person to confirm, or is not submittable.
 */
export function submissionDecision(
  facts: AutoSubmitFacts,
  policy: AutoSubmitPolicy = AUTO_SUBMIT_DISABLED
): SubmissionDecision {
  if (!facts.evidenceComplete) return 'NEEDS_EVIDENCE';
  if (!facts.policyVerified) return 'MANUAL_REVIEW';
  if (!(facts.deadlineAt.getTime() > facts.now.getTime())) return 'EXPIRED_DO_NOT_PROMISE_RECOVERY';
  const auto =
    policy.enabled &&
    policy.claimTypes.includes(facts.claimType) &&
    Number.isSafeInteger(facts.requestedAmount) &&
    facts.requestedAmount > 0 &&
    facts.requestedAmount <= policy.maxAmount;
  return auto ? 'AUTO_SUBMIT_ELIGIBLE' : 'READY_FOR_CONFIRMATION';
}
