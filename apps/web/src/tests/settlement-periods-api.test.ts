import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  createPeriod,
  failureOf,
  keepsKey,
  keyFor,
  listPeriods,
  noteProblem,
  PeriodError,
  reloadsList,
  sendCommand,
} from '@/features/settlement-periods/period-api';

// FEAT-BAT-03 Slice B: strict answers, failure kinds, the held key and the note rule (D14–D17).
const ID = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const period = (extra: object = {}) => ({
  id: ID,
  carrier_account_id: '33333333-3333-4333-8333-333333333333',
  period_start: '2026-11-01',
  period_end: '2026-11-30',
  status: 'CLOSED',
  closed_at: '2026-12-04T03:00:00.000Z',
  closed_by: USER,
  created_by: USER,
  created_at: '2026-12-01T01:00:00.000Z',
  ...extra,
});
const OPEN = { status: 'OPEN', closed_at: null, closed_by: null };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const sent: RequestInit[] = [];
function answer(status: number, body: unknown) {
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent.push(init);
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}
const signal = () => new AbortController().signal;
async function kindOf(run: Promise<unknown>) {
  try {
    await run;
  } catch (e) {
    return e instanceof PeriodError ? [e.kind, e.correlationId] : ['thrown', null];
  }
  return ['resolved', null];
}

test('AC-BAT-03-08: the list shows only an on-contract page', async () => {
  const meta = { correlation_id: 'c-1', page: 1, page_size: 50 };
  answer(200, { data: [period(), period({ id: USER, ...OPEN })], meta });
  assert.equal((await listPeriods('t', 1, signal())).length, 2);
  for (const bad of [
    { data: [period({ closed_at: null })], meta },
    { data: [period({ ...OPEN, closed_by: USER })], meta },
    { data: [period({ extra: 1 })], meta },
    { data: [period({ period_end: '2026-10-01' })], meta },
    { data: [], meta: { ...meta, page: 2 } },
  ]) {
    answer(200, bad);
    assert.deepEqual(await kindOf(listPeriods('t', 1, signal())), ['unavailable', 'c-1']);
  }
  answer(403, { error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'c-2' } });
  assert.deepEqual(await kindOf(listPeriods('t', 1, signal())), ['forbidden', 'c-2']);
  answer(401, { error: { code: 'SESSION_INVALID' } });
  assert.deepEqual(await kindOf(listPeriods('t', 1, signal())), ['session', null]);
});

test('AC-BAT-03-09: close posts an empty body with the key and needs a CLOSED answer', async () => {
  sent.length = 0;
  answer(200, { data: period(), meta: { correlation_id: 'c-3' } });
  const done = await sendCommand(
    't',
    ID,
    { action: 'close' },
    'web-period-0123456789abcdef',
    signal()
  );
  assert.equal(done.period.status, 'CLOSED');
  assert.equal(done.correlationId, 'c-3');
  assert.equal(sent[0]?.body, '{}');
  assert.equal(
    (sent[0]?.headers as Record<string, string>)['Idempotency-Key'],
    'web-period-0123456789abcdef'
  );
  answer(409, { error: { code: 'PERIOD_CLOSED' }, meta: { correlation_id: 'c-4' } });
  assert.deepEqual(
    await kindOf(sendCommand('t', ID, { action: 'close' }, 'k'.repeat(16), signal())),
    ['already-closed', 'c-4']
  );
  assert.equal(reloadsList('already-closed'), true);
  assert.equal(keepsKey('already-closed'), false);
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as unknown as typeof fetch;
  assert.deepEqual(
    await kindOf(sendCommand('t', ID, { action: 'close' }, 'k'.repeat(16), signal())),
    ['unavailable', null]
  );
  assert.equal(keepsKey('unavailable'), true);
});

test('AC-BAT-03-09/10: the held key is reused only for the identical command', () => {
  const close = keyFor(null, { action: 'close' });
  assert.match(close.key, /^web-period-[0-9a-f]{32}$/);
  assert.equal(keyFor(close, { action: 'close' }), close);
  const reopen = keyFor(close, { action: 'reopen', reason: 'BANK_CORRECTION', note: 'Sửa' });
  assert.notEqual(reopen.key, close.key);
  assert.equal(
    keyFor(reopen, { action: 'reopen', reason: 'BANK_CORRECTION', note: 'Sửa' }),
    reopen
  );
  assert.notEqual(
    keyFor(reopen, { action: 'reopen', reason: 'OTHER', note: 'Sửa' }).key,
    reopen.key
  );
  assert.notEqual(
    keyFor(reopen, { action: 'reopen', reason: 'BANK_CORRECTION', note: 'Sửa 2' }).key,
    reopen.key
  );
});

test('AC-BAT-03-10: reopen sends reason and note; 403 and 409 map to fixed kinds', async () => {
  sent.length = 0;
  answer(200, { data: period(OPEN), meta: { correlation_id: 'c-5' } });
  const command = {
    action: 'reopen',
    reason: 'LATE_CARRIER_DATA',
    note: 'Hãng gửi bổ sung',
  } as const;
  assert.equal(
    (await sendCommand('t', ID, command, 'k'.repeat(16), signal())).period.status,
    'OPEN'
  );
  assert.deepEqual(JSON.parse(String(sent[0]?.body)), {
    reason_code: 'LATE_CARRIER_DATA',
    note: 'Hãng gửi bổ sung',
  });
  assert.equal(failureOf(403, { error: { code: 'FORBIDDEN' } }), 'forbidden');
  assert.equal(failureOf(409, { error: { code: 'PERIOD_NOT_CLOSED' } }), 'already-open');
  assert.equal(failureOf(409, { error: { code: 'IDEMPOTENCY_CONFLICT' } }), 'unavailable');
  assert.equal(failureOf(404, null), 'not-found');
  assert.equal(failureOf(400, null), 'invalid');
});

test('AC-BAT-03-10: the note rule names the field and never echoes the note', () => {
  assert.equal(noteProblem('Ngân hàng hoàn tiền'), null);
  assert.equal(noteProblem('😀'.repeat(500)), null);
  for (const bad of ['   ', 'a\nb', 'x\u0007', '😀'.repeat(501)]) {
    const problem = noteProblem(bad);
    assert.match(problem ?? '', /^Ghi chú: /);
    assert.equal(problem?.includes(bad.trim() || '\u0000'), false);
  }
});

test('AC-BAT-03-11: 401 is the session kind; an off-contract 200 is an unknown outcome', async () => {
  answer(401, { error: { code: 'SESSION_INVALID' }, meta: { correlation_id: 'c-6' } });
  assert.equal(
    (await kindOf(sendCommand('t', ID, { action: 'close' }, 'k'.repeat(16), signal())))[0],
    'session'
  );
  answer(200, { data: period({ id: USER }), meta: { correlation_id: 'c-7' } });
  assert.deepEqual(
    await kindOf(sendCommand('t', ID, { action: 'close' }, 'k'.repeat(16), signal())),
    ['unavailable', 'c-7']
  );
  answer(200, { data: period(), meta: { correlation_id: 'c-8' } });
  const reopen = { action: 'reopen', reason: 'OTHER', note: 'x' } as const;
  assert.deepEqual(await kindOf(sendCommand('t', ID, reopen, 'k'.repeat(16), signal())), [
    'unavailable',
    'c-8',
  ]);
});

test('a create accepts only a 201 for the requested open range and maps overlap by code', async () => {
  const input = {
    carrier_account_id: period().carrier_account_id,
    period_start: '2026-11-01',
    period_end: '2026-11-30',
  };
  const meta = { correlation_id: 'create' };
  answer(201, { data: period(OPEN), meta });
  assert.equal((await createPeriod('t', input, 'held-period-key', signal())).period.id, ID);
  assert.deepEqual(JSON.parse(String(sent.at(-1)?.body)), input);
  for (const data of [period(), period({ ...OPEN, period_end: '2026-11-29' })]) {
    answer(201, { data, meta });
    assert.deepEqual(await kindOf(createPeriod('t', input, 'held-period-key', signal())), [
      'unavailable',
      'create',
    ]);
  }
  answer(409, { error: { code: 'PERIOD_OVERLAP', message: 'private' }, meta });
  assert.deepEqual(await kindOf(createPeriod('t', input, 'held-period-key', signal())), [
    'overlap',
    'create',
  ]);
});
