import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { onlyIntegerLiterals, parseTrackingBody, rewriteTrackingPath } from './claim-tracking-http';
import { trackingInput, type TrackingCommand } from './claim-tracking-input';
import { nextState, vndOut, type ClaimFacts } from './claim-tracking-state';

const CLAIM = '33333333-3333-4333-8333-333333333333';
const KEY = 'tracking-key-0000000001';
const REF: TrackingCommand = { kind: 'CARRIER_REFERENCE', carrier_reference: 'GHN-1' };
const FULL: TrackingCommand = {
  kind: 'CARRIER_RESPONSE',
  outcome: 'ACCEPTED_FULL',
  accepted_amount: null,
};
const REJECT: TrackingCommand = { ...FULL, outcome: 'REJECTED' };
const partial = (n: number): TrackingCommand => ({
  kind: 'CARRIER_RESPONSE',
  outcome: 'ACCEPTED_PARTIAL',
  accepted_amount: n,
});
const SUPPLEMENT: TrackingCommand = { kind: 'SUPPLEMENT' };

/** status, ticket, accepted total; the requested amount is 500 000 unless stated. */
function facts(status: string, ticket: string | null, accepted = 0, requested = 500_000) {
  const f: ClaimFacts = {
    status,
    carrier_ticket: ticket,
    requested_amount: BigInt(requested),
    accepted_amount: BigInt(accepted),
  };
  return f;
}

/** The transition as `STATUS accepted` or the error as `HTTP CODE`. */
function outcome(f: ClaimFacts, command: TrackingCommand): string {
  try {
    const t = nextState(f, command);
    return `${t.status_after} ${t.accepted_amount ?? '-'}`;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return `${err.getStatus()} ${err.code}`;
  }
}

function fields(body: unknown, key: unknown): string[] {
  try {
    trackingInput(body, key);
    return [];
  } catch (err) {
    const res = (err as CanonicalApiException).getResponse() as {
      error: { fields: { field: string; code: string }[] };
    };
    return res.error.fields.map((f) => `${f.field}:${f.code}`);
  }
}

describe('FEAT-CLM-04 A1 claim tracking rules', () => {
  it('AC-CLM-04-01..03 the transition table (D3) and the non-decreasing accepted total (D5)', () => {
    const cases: [ClaimFacts, TrackingCommand, string][] = [
      [facts('SUBMITTED', null), REF, 'IN_REVIEW -'],
      [facts('SUBMITTED', 'T'), REF, '409 CLAIM_REFERENCE_ALREADY_SET'],
      [facts('DRAFT', null), REF, '409 INVALID_STATE_TRANSITION'],
      [facts('IN_REVIEW', 'T'), REF, '409 CLAIM_REFERENCE_ALREADY_SET'],
      [facts('ACCEPTED', 'T'), REF, '409 CLAIM_REFERENCE_ALREADY_SET'],
      [facts('IN_REVIEW', 'T'), FULL, 'ACCEPTED 500000'],
      [facts('IN_REVIEW', 'T'), partial(200_000), 'ACCEPTED 200000'],
      [facts('SUBMITTED', 'T'), REJECT, 'REJECTED 0'],
      [facts('IN_REVIEW', 'T'), partial(500_000), '400 VALIDATION_ERROR'],
      [facts('IN_REVIEW', null), FULL, '409 CLAIM_REFERENCE_REQUIRED'],
      [facts('ACCEPTED', 'T'), FULL, '409 INVALID_STATE_TRANSITION'],
      [facts('IN_REVIEW', 'T', 0, 0), FULL, '409 CLAIM_INCOMPLETE'],
      [facts('REJECTED', 'T'), SUPPLEMENT, 'SUBMITTED -'],
      [facts('ACCEPTED', 'T', 200_000), SUPPLEMENT, 'SUBMITTED -'],
      [facts('ACCEPTED', 'T', 500_000), SUPPLEMENT, '409 INVALID_STATE_TRANSITION'],
      [facts('IN_REVIEW', 'T'), SUPPLEMENT, '409 INVALID_STATE_TRANSITION'],
      [facts('SUBMITTED', 'T', 200_000), REJECT, '409 CLAIM_ACCEPTANCE_DECREASE'],
      [facts('SUBMITTED', 'T', 200_000), partial(100_000), '409 CLAIM_ACCEPTANCE_DECREASE'],
      [facts('SUBMITTED', 'T', 200_000), partial(200_000), 'ACCEPTED 200000'],
      [facts('SUBMITTED', 'T', 200_000), FULL, 'ACCEPTED 500000'],
    ];
    for (const [f, command, expected] of cases)
      assert.equal(outcome(f, command), expected, `${f.status} ${command.kind}`);
  });

  it('AC-CLM-04-07 closed bodies per kind and a strict Idempotency-Key', () => {
    assert.deepEqual(trackingInput({ kind: 'SUPPLEMENT' }, KEY).command, SUPPLEMENT);
    const body = { kind: 'CARRIER_RESPONSE', outcome: 'ACCEPTED_PARTIAL', accepted_amount: 5 };
    assert.deepEqual(trackingInput(body, KEY).command, partial(5));
    const response = (extra: object) => ({ kind: 'CARRIER_RESPONSE', ...extra });
    const cases: [unknown, unknown, string[]][] = [
      [{}, undefined, ['Idempotency-Key:REQUIRED', 'kind:REQUIRED']],
      [{ kind: 'SUPPLEMENT' }, 'short', ['Idempotency-Key:INVALID']],
      [{ kind: 'CLOSE' }, KEY, ['kind:INVALID']],
      [{ kind: 'SUPPLEMENT', note: 'x' }, KEY, ['note:UNKNOWN_FIELD']],
      [{ kind: 'CARRIER_REFERENCE', carrier_reference: 'a b' }, KEY, ['carrier_reference:INVALID']],
      [{ kind: 'CARRIER_REFERENCE' }, KEY, ['carrier_reference:REQUIRED']],
      [response({ outcome: 'REJECTED', accepted_amount: 1 }), KEY, ['accepted_amount:NOT_ALLOWED']],
      [response({ outcome: 'ACCEPTED_PARTIAL' }), KEY, ['accepted_amount:REQUIRED']],
      [
        response({ outcome: 'ACCEPTED_PARTIAL', accepted_amount: 2 ** 53 }),
        KEY,
        ['accepted_amount:INVALID'],
      ],
      [
        response({ outcome: 'ACCEPTED_PARTIAL', accepted_amount: '5' }),
        KEY,
        ['accepted_amount:INVALID'],
      ],
      [response({ outcome: 'MAYBE' }), KEY, ['outcome:INVALID']],
      [[1], KEY, ['body:INVALID']],
    ];
    for (const [b, k, expected] of cases)
      assert.deepEqual(fields(b, k), expected, JSON.stringify(b));
  });

  it('AC-CLM-04-07 strict JSON, integer literals, the path guard and safe money output', () => {
    const json = 'application/json';
    assert.deepEqual(parseTrackingBody(undefined, Buffer.alloc(0)), {});
    for (const text of ['{"kind":"SUPPLEMENT","kind":"X"}', '{"a":1.0}', '{"a":1e3}', '{"a":'])
      assert.throws(() => parseTrackingBody(json, Buffer.from(text)), text);
    assert.throws(() => parseTrackingBody('text/plain', Buffer.from('{"kind":"SUPPLEMENT"}')));
    assert.ok(onlyIntegerLiterals('{"a":"1.5e3","b":[0,-12],"c":"\\"9.5"}'));
    const path = (id: string) => `/api/v1/claims/${id}/tracking-events`;
    assert.equal(rewriteTrackingPath(path('%FF')), path('invalid'));
    assert.equal(rewriteTrackingPath(path(CLAIM)), path(CLAIM));
    assert.equal(vndOut(9_007_199_254_740_991n), Number.MAX_SAFE_INTEGER);
    for (const bad of [9_007_199_254_740_992n, -1n])
      assert.throws(
        () => vndOut(bad),
        (e: unknown) => (e as CanonicalApiException).getStatus() === 500
      );
  });
});
