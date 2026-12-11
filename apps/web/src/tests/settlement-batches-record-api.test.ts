import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { type BatchCommand, sendBatchCommand } from '@/features/settlement-batches/batch-write-api';
import {
  RESENT_EXISTS_TEXT,
  parseBank,
  parseRegister,
  parseTransfer,
} from '@/features/settlement-batches/record-labels';
import { settle } from '@/features/settlement-batches/record-state';
import { BATCH_ID, PERIOD_ID, batch } from './settlement-batches-fixtures';

// FEAT-BAT-02 Slice B: the three record commands, their answers and the unknown-outcome rule.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Seen = { url: string; method?: string; body?: string; headers: Headers };
type Answer = { status: number; body: unknown } | 'network';
function answer(reply: Answer, seen: Seen[] = []) {
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    seen.push({
      url: String(url),
      method: init.method,
      body: init.body as string,
      headers: new Headers(init.headers),
    });
    if (reply === 'network') throw new TypeError('offline');
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }) as typeof fetch;
  return seen;
}
const ok = (data: unknown) => ({ data, meta: { correlation_id: 'corr-ok' } });
const error = (code: string, fields?: unknown[]) => ({
  error: { code, message: 'server words <b>', retryable: false, ...(fields ? { fields } : {}) },
  meta: { correlation_id: 'corr-err' },
});

const register: BatchCommand = {
  kind: 'register',
  periodId: PERIOD_ID,
  body: { external_batch_ref: 'GHN-LOT-9', carrier_reported_amount_vnd: 2_000_000 },
};
const transfer: BatchCommand = {
  kind: 'transfer',
  periodId: PERIOD_ID,
  batchId: BATCH_ID,
  body: { reported_on: '2026-11-21' },
};
const bank: BatchCommand = {
  kind: 'bank',
  periodId: PERIOD_ID,
  batchId: BATCH_ID,
  body: { received_amount_vnd: 1_500_000, reason: 'Kiểm tra', expected_version: 1 },
};
const registered = batch({
  id: '77777777-7777-4777-8777-777777777777',
  external_batch_ref: 'GHN-LOT-9',
  carrier_reported_amount_vnd: 2_000_000,
  carrier_transfer_status: 'NOT_REPORTED',
  carrier_reported_on: null,
  bank_status: 'NO_DATA',
  bank_received_amount_vnd: null,
});

test('AC-BAT-02-08: register is checked in the browser, then sent as the strict create body', async () => {
  assert.deepEqual(parseRegister(' GHN-LOT-9 ', '2.000.000', ''), {
    ok: true,
    body: register.body,
  });
  assert.deepEqual(parseRegister('GHN-LOT-9', '2000000', '3'), {
    ok: true,
    body: { ...register.body, carrier_reported_waybill_count: 3 },
  });
  const field = (r: ReturnType<typeof parseRegister>) => (r.ok ? null : r.field);
  assert.equal(field(parseRegister('-lot', '1', '')), 'external_batch_ref');
  assert.equal(field(parseRegister('A'.repeat(65), '1', '')), 'external_batch_ref');
  for (const amount of ['', '-1', '1,5', '1e3', '9007199254740993'])
    assert.equal(field(parseRegister('L1', amount, '')), 'carrier_reported_amount_vnd', amount);
  assert.equal(field(parseRegister('L1', '1', '1000001')), 'carrier_reported_waybill_count');

  const seen = answer({ status: 201, body: ok(registered) });
  const out = await sendBatchCommand('tok', register);
  assert.equal(out.status, 'done');
  assert.equal(seen[0].method, 'POST');
  assert.ok(seen[0].url.endsWith(`/api/v1/audit-periods/${PERIOD_ID}/settlement-batches`));
  assert.equal(seen[0].body, JSON.stringify(register.body));
  assert.equal(seen[0].headers.get('authorization'), 'Bearer tok');
  assert.equal(seen[0].headers.get('idempotency-key'), null);
  // A 200 is not the 201 a register answers: the outcome stays unknown.
  answer({ status: 200, body: ok(registered) });
  assert.equal((await sendBatchCommand('tok', register)).status, 'unknown');
});

test('AC-BAT-02-09: each dimension sends only its own field to its own route', async () => {
  assert.deepEqual(parseTransfer('2026-11-21'), { ok: true, body: transfer.body });
  assert.equal(parseTransfer('2026-02-30').ok, false);
  assert.deepEqual(parseBank('1 500 000', ' Kiểm tra ', 1), { ok: true, body: bank.body });
  assert.deepEqual(parseBank('0', 'Kiểm tra', 1), {
    ok: true,
    body: { ...bank.body, received_amount_vnd: 0 },
  });
  assert.equal(parseBank('1.5', 'Kiểm tra', 1).ok, false);
  assert.deepEqual(parseBank('1', '  ', 1), { ok: false, field: 'reason' });

  const reported = batch({ carrier_reported_on: '2026-11-21' });
  let seen = answer({ status: 200, body: ok(reported) });
  assert.equal((await sendBatchCommand('tok', transfer)).status, 'done');
  assert.ok(seen[0].url.endsWith(`/settlement-batches/${BATCH_ID}/carrier-transfer`));
  assert.equal(seen[0].body, '{"reported_on":"2026-11-21"}');

  const full = batch({ bank_observed_amount_vnd: 1_500_000, bank_observation_version: 2 });
  seen = answer({ status: 200, body: ok(full) });
  assert.equal((await sendBatchCommand('tok', bank)).status, 'done');
  assert.ok(seen[0].url.endsWith(`/settlement-batches/${BATCH_ID}/bank-match`));
  assert.equal(seen[0].body, JSON.stringify(bank.body));
  // An answer that does not carry the value just sent is not taken as done.
  answer({ status: 200, body: ok(batch()) });
  assert.equal((await sendBatchCommand('tok', bank)).status, 'unknown');
});

test('AC-BAT-02-10: definite answers map to a fixed reason; 401 only ends the session', async () => {
  const cases: [number, unknown, string, string | null][] = [
    [
      400,
      error('VALIDATION_ERROR', [{ field: 'reported_on', code: 'INVALID_VALUE' }]),
      'invalid',
      'reported_on',
    ],
    [
      400,
      error('VALIDATION_ERROR', [{ field: '<script>', code: 'UNKNOWN_FIELD' }]),
      'invalid',
      null,
    ],
    [403, error('FORBIDDEN'), 'forbidden', null],
    [404, error('NOT_FOUND'), 'not-found', null],
    [409, error('ALREADY_REPORTED'), 'already-reported', null],
    [409, error('PERIOD_CLOSED'), 'period-closed', null],
    [409, error('SOMETHING_NEW'), 'conflict', null],
    [413, error('PAYLOAD_TOO_LARGE'), 'too-large', null],
  ];
  for (const [status, body, reason, field] of cases) {
    answer({ status, body });
    const out = await sendBatchCommand('tok', transfer);
    assert.deepEqual(
      out,
      { status: 'failed', reason, field, correlationId: 'corr-err' },
      `${status}`
    );
    const view = settle(transfer, false, out).view;
    assert.ok(view.phase === 'failed' && !view.text.includes('server words'));
  }
  answer({ status: 401, body: error('SESSION_INVALID') });
  const session = await sendBatchCommand('tok', bank);
  assert.deepEqual(session, { status: 'session' });
  assert.deepEqual(settle(bank, false, session), {
    view: { phase: 'idle' },
    reload: false,
    session: true,
  });
  const closed = settle(bank, false, {
    status: 'failed',
    reason: 'period-closed',
    field: null,
    correlationId: null,
  });
  assert.ok(closed.view.phase === 'failed' && closed.view.periodClosed && closed.reload);
  const forbidden = (kind: BatchCommand) =>
    settle(kind, false, { status: 'failed', reason: 'forbidden', field: null, correlationId: null })
      .view;
  const bankView = forbidden(bank);
  const transferView = forbidden(transfer);
  assert.ok(bankView.phase === 'failed' && /Allocate bank receipt/.test(bankView.text));
  assert.ok(transferView.phase === 'failed' && /Import settlement\/bank/.test(transferView.text));
});

test('AC-BAT-02-11: no answer, 5xx or an unreadable answer keeps the command for a resend', async () => {
  for (const reply of [
    'network',
    { status: 500, body: error('INTERNAL_ERROR') },
    { status: 503, body: null },
    { status: 201, body: { data: {} } },
  ] as Answer[]) {
    answer(reply);
    const out = await sendBatchCommand('tok', register);
    assert.equal(out.status, 'unknown');
    const next = settle(register, false, out);
    assert.equal(next.view.phase, 'unknown');
    assert.ok(next.view.phase === 'unknown' && next.view.command === register);
    assert.equal(next.reload, false);
  }
  // A definite answer drops it; BATCH_EXISTS on a resend may be the earlier send itself.
  const exists = {
    status: 'failed',
    reason: 'batch-exists',
    field: null,
    correlationId: 'c',
  } as const;
  const resent = settle(register, true, exists);
  assert.ok(resent.view.phase === 'failed' && resent.view.text === RESENT_EXISTS_TEXT);
  assert.equal(resent.reload, true);
  const first = settle(register, false, exists);
  assert.ok(first.view.phase === 'failed' && first.view.text !== RESENT_EXISTS_TEXT);
  const done = settle(register, true, {
    status: 'done',
    batch: registered as never,
    correlationId: null,
  });
  assert.deepEqual(done, {
    view: { phase: 'done', kind: 'register', correlationId: null },
    reload: true,
    session: false,
  });
});
