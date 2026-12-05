import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SettlementPolicy } from '@shipde/contracts';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import {
  EMPTY_DRAFT,
  createOutcome,
  draftBody,
  fieldProblems,
  type DraftValues,
} from '@/features/settlement-policies/draft-rules';

// FEAT-SET-01 Slice B2 (D20): the create rules checked in the browser, the body sent and the fixed
// outcome per answer.
const ACCOUNT = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
const valid: DraftValues = {
  carrier_account_id: ACCOUNT,
  eligibility_days_after_delivery: '2',
  batch_weekdays: [5, 1, 3],
  batch_cutoff_time: '17:00',
  transfer_lag_business_days: '1',
  holidays: ['2027-01-01', '2026-12-25'],
  source_reference: '  Hợp đồng GHN 2026, Phụ lục 4  ',
  effective_from: '2026-12-01',
  effective_to: '',
};
const SECRET = 'internal detail: relation settlement_policy_versions';

function stored(over: Partial<SettlementPolicy> = {}): SettlementPolicy {
  return {
    id: '00000000-0000-4000-8000-000000000007',
    carrier_account_id: ACCOUNT.toLowerCase(),
    version: 7,
    status: 'DRAFT',
    eligibility_days_after_delivery: 2,
    batch_weekdays: [1, 3, 5],
    batch_cutoff_time: '17:00',
    transfer_lag_business_days: 1,
    holidays: ['2026-12-25', '2027-01-01'],
    source_reference: 'Hợp đồng GHN 2026, Phụ lục 4',
    effective_from: '2026-12-01',
    effective_to: null,
    created_by: '11111111-1111-4111-8111-111111111111',
    created_at: '2026-12-02T03:00:00.000Z',
    submitted_by: null,
    submitted_at: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    ...over,
  };
}
const answer = (status: number, body: unknown): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: 'corr-header',
});
const failure = (status: number, code: string, fields?: unknown[]) => ({
  error: { code, message: SECRET, retryable: false, fields },
  meta: { correlation_id: `corr-${status}` },
});

test('AC-SET-01-20: a valid form sends the closed input, sorted, trimmed and open-ended', () => {
  assert.deepEqual(fieldProblems(valid), {});
  assert.deepEqual(draftBody(valid), {
    carrier_account_id: ACCOUNT.toLowerCase(),
    eligibility_days_after_delivery: 2,
    batch_weekdays: [1, 3, 5],
    batch_cutoff_time: '17:00',
    transfer_lag_business_days: 1,
    holidays: ['2026-12-25', '2027-01-01'],
    source_reference: 'Hợp đồng GHN 2026, Phụ lục 4',
    effective_from: '2026-12-01',
    effective_to: null,
  });
  assert.equal(draftBody({ ...valid, effective_to: '2026-12-31' })?.effective_to, '2026-12-31');
  assert.deepEqual(fieldProblems({ ...valid, eligibility_days_after_delivery: '0' }), {});
  assert.deepEqual(fieldProblems({ ...valid, effective_to: '2026-12-01' }), {});
});

test('AC-SET-01-21: every invalid value is stopped before sending', () => {
  const holidays61 = Array.from({ length: 61 }, (_, i) =>
    new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10)
  );
  const cases: [Partial<DraftValues>, keyof DraftValues][] = [
    [{ carrier_account_id: '' }, 'carrier_account_id'],
    [{ carrier_account_id: 'GHN-1' }, 'carrier_account_id'],
    [{ eligibility_days_after_delivery: '91' }, 'eligibility_days_after_delivery'],
    [{ eligibility_days_after_delivery: '' }, 'eligibility_days_after_delivery'],
    [{ eligibility_days_after_delivery: '1.5' }, 'eligibility_days_after_delivery'],
    [{ batch_weekdays: [] }, 'batch_weekdays'],
    [{ batch_weekdays: [8] }, 'batch_weekdays'],
    [{ batch_cutoff_time: '24:00' }, 'batch_cutoff_time'],
    [{ batch_cutoff_time: '' }, 'batch_cutoff_time'],
    [{ transfer_lag_business_days: '31' }, 'transfer_lag_business_days'],
    [{ holidays: holidays61 }, 'holidays'],
    [{ holidays: ['2026-12-25', '2026-12-25'] }, 'holidays'],
    [{ holidays: ['2026-02-30'] }, 'holidays'],
    [{ source_reference: '   ' }, 'source_reference'],
    [{ source_reference: 'Phụ lục\u0007 4' }, 'source_reference'],
    [{ source_reference: 'x'.repeat(513) }, 'source_reference'],
    [{ effective_from: '2026-02-30' }, 'effective_from'],
    [{ effective_to: '2026-11-30' }, 'effective_to'],
  ];
  for (const [change, field] of cases) {
    const values = { ...valid, ...change };
    assert.deepEqual(Object.keys(fieldProblems(values)), [field], JSON.stringify(change));
    assert.equal(draftBody(values), null);
  }
  assert.equal(Object.keys(fieldProblems(EMPTY_DRAFT)).length, 7);
  assert.deepEqual(fieldProblems({ ...valid, source_reference: 'x'.repeat(512) }), {});
});

test('AC-SET-01-20: only a closed DRAFT equal to the body sent counts as created', () => {
  const sent = draftBody(valid)!;
  const ok = createOutcome(
    answer(201, { data: stored(), meta: { correlation_id: 'corr-201' } }),
    sent,
    'x'
  );
  assert.equal(ok.kind, 'created');
  assert.equal(ok.created?.version, 7);
  assert.equal(ok.correlationId, 'corr-201');
  assert.equal(ok.reload, true);
  for (const data of [
    stored({ status: 'PENDING_REVIEW' }),
    stored({ batch_cutoff_time: '18:00' }),
    stored({ holidays: ['2026-12-25'] }),
    { ...stored(), extra: 1 },
    null,
  ]) {
    const unknown = createOutcome(answer(201, { data, meta: { correlation_id: 'c' } }), sent, 'x');
    assert.equal(unknown.kind, 'unknown');
    assert.equal(unknown.reload, true);
  }
});

test('AC-SET-01-21: each answer has its fixed message and correlation id, never server text', () => {
  const sent = draftBody(valid)!;
  const fields = [
    { field: 'batch_cutoff_time', code: 'INVALID_VALUE', message: SECRET },
    { field: 'body', code: 'UNKNOWN_FIELD', message: SECRET },
  ];
  const cases: [SessionAnswer | null, string, boolean][] = [
    [answer(400, failure(400, 'VALIDATION_ERROR', fields)), 'invalid', false],
    [answer(409, failure(409, 'CONFLICT')), 'conflict', false],
    [answer(403, failure(403, 'FORBIDDEN')), 'forbidden', false],
    [answer(503, failure(503, 'SERVICE_UNAVAILABLE')), 'unknown', true],
    [answer(500, null), 'unknown', true],
    [null, 'unknown', true],
    [{ ...answer(401, failure(401, 'SESSION_INVALID')), outcome: 'expired' }, 'session', false],
    [{ outcome: 'replaced', status: null, body: null, headerCorrelation: null }, 'replaced', false],
  ];
  for (const [given, kind, reload] of cases) {
    const outcome = createOutcome(given, sent, 'client-id');
    assert.equal(outcome.kind, kind);
    assert.equal(outcome.reload, reload, kind);
    assert.ok(!outcome.message.includes(SECRET));
    assert.ok(outcome.correlationId.length > 0);
  }
  const invalid = createOutcome(answer(400, failure(400, 'VALIDATION_ERROR', fields)), sent, 'x');
  assert.deepEqual(invalid.fields, ['batch_cutoff_time']);
  assert.equal(invalid.correlationId, 'corr-400');
  assert.equal(createOutcome(null, sent, 'client-id').correlationId, 'client-id');
  assert.match(createOutcome(null, sent, 'x').message, /có thể tạo thêm một bản nháp/);
});
