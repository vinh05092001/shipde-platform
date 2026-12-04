import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  BatchReadError,
  fetchBatches,
  fetchPeriods,
  fetchWaybills,
  isBatch,
  isPeriod,
  isWaybill,
  isWaybillTotals,
} from '@/features/settlement-batches/batch-api';
import {
  BATCH_ID,
  PERIOD_ID,
  batch,
  line,
  lineTotals,
  listBody,
  period,
  periodTotals,
} from './settlement-batches-fixtures';

// FEAT-BAT-01 Slice B: the three SCR-BATCH-01 reads decode strictly (D23) and map failures (D24).
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Answer = { status: number; body: unknown; header?: string } | 'network';
function answer(reply: Answer, seen: string[] = []) {
  globalThis.fetch = (async (url: string) => {
    seen.push(String(url));
    if (reply === 'network') throw new TypeError('offline');
    const headers = new Headers(reply.header ? { 'x-correlation-id': reply.header } : {});
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers });
  }) as typeof fetch;
}
const signal = () => new AbortController().signal;
async function failure(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof BatchReadError);
    return { kind: error.kind, id: error.correlationId };
  }
  assert.fail('expected a failure');
}

test('AC-BAT-01-16: periods and batches decode; each status must agree with its own columns', () => {
  assert.ok(isPeriod(period()));
  assert.ok(
    isPeriod(period({ status: 'CLOSED', closed_at: '2026-12-01T00:00:00Z', closed_by: BATCH_ID }))
  );
  for (const bad of [
    { status: 'CLOSED' },
    { closed_at: '2026-12-01T00:00:00Z' },
    { period_end: '2026-10-31' },
    { period_start: '2026-02-30' },
    { extra: 1 },
  ])
    assert.equal(isPeriod(period(bad)), false, JSON.stringify(bad));

  assert.ok(isBatch(batch(), PERIOD_ID));
  assert.ok(
    isBatch(
      batch({
        carrier_transfer_status: 'NOT_REPORTED',
        carrier_reported_on: null,
        bank_status: 'NO_DATA',
        bank_received_amount_vnd: null,
        carrier_reported_waybill_count: null,
      }),
      PERIOD_ID
    )
  );
  assert.ok(isBatch(batch({ bank_status: 'UNMATCHED', bank_received_amount_vnd: 0 }), PERIOD_ID));
  for (const bad of [
    { carrier_transfer_status: 'NOT_REPORTED' },
    { carrier_reported_on: null },
    { bank_status: 'MATCHED_FULL' },
    { bank_status: 'NO_DATA' },
    { carrier_reported_amount_vnd: 1.5 },
    { carrier_reported_waybill_count: 1_000_001 },
    { period_id: BATCH_ID },
    { carrier_transfer_status: 'TRANSFERRED' },
  ])
    assert.equal(isBatch(batch(bad), PERIOD_ID), false, JSON.stringify(bad));
});

test('AC-BAT-01-17: lines and whole-batch totals follow the A3 rules', () => {
  assert.ok(isWaybill(line()));
  assert.ok(isWaybill(line({ cod_vnd: 0, fee_total_vnd: 20_000, net_vnd: -20_000 })));
  assert.equal(isWaybill(line({ net_vnd: 500_000 })), false);
  assert.ok(isWaybillTotals(lineTotals()));
  assert.ok(
    isWaybillTotals(
      lineTotals({
        fee_total_vnd: 0,
        net_vnd: 1_500_000,
        difference_vnd: 0,
        control_status: 'MATCHED',
      })
    )
  );
  assert.ok(
    isWaybillTotals(
      lineTotals({
        line_count: 0,
        cod_vnd: 0,
        fee_total_vnd: 0,
        net_vnd: 0,
        difference_vnd: -1_500_000,
        control_status: 'NO_LINES',
        carrier_reported_waybill_count: null,
        waybill_count_status: 'NOT_STATED',
      })
    )
  );
  for (const bad of [
    { control_status: 'MATCHED' },
    { difference_vnd: 90_000 },
    { waybill_count_status: 'MISMATCH' },
    { carrier_reported_waybill_count: null },
    { line_count: 0 },
  ])
    assert.equal(isWaybillTotals(lineTotals(bad)), false, JSON.stringify(bad));
});

test('AC-BAT-01-17: each read asks the page it shows and needs that page echoed', async () => {
  const seen: string[] = [];
  answer({ status: 200, body: listBody([line()], 3, 50, lineTotals()) }, seen);
  const page = await fetchWaybills('t', PERIOD_ID, BATCH_ID, 3, signal());
  assert.equal(page.items.length, 1);
  assert.equal(page.totals.control_status, 'MISMATCH');
  assert.match(
    seen[0],
    new RegExp(
      `/api/v1/audit-periods/${PERIOD_ID}/settlement-batches/${BATCH_ID}/waybills\\?page=3&page_size=50$`
    )
  );

  answer({ status: 200, body: listBody([batch()], 1, 50, periodTotals()) }, seen);
  assert.equal((await fetchBatches('t', PERIOD_ID, 1, signal())).totals.batch_count, 2);
  answer({ status: 200, body: listBody([period()], 1, 200) }, seen);
  assert.equal((await fetchPeriods('t', signal())).items[0].id, PERIOD_ID);
  assert.match(seen[2], /\/api\/v1\/audit-periods\?page=1&page_size=200$/);

  // A page the API did not echo, a missing totals object or an extra key is no answer.
  for (const body of [
    listBody([batch()], 2, 50, periodTotals()),
    listBody([batch()], 1, 50),
    { ...listBody([batch()], 1, 50, periodTotals()), note: 'x' },
    listBody([batch()], 1, 50, periodTotals({ batches_without_bank_data: 3 })),
  ]) {
    answer({ status: 200, body });
    assert.deepEqual(await failure(() => fetchBatches('t', PERIOD_ID, 1, signal())), {
      kind: 'unavailable',
      id: 'corr-1',
    });
  }
});

test('AC-BAT-01-18: statuses map to fixed failure kinds with the lookup code, never server text', async () => {
  const cases: [Answer, string, string | null][] = [
    [
      { status: 401, body: { error: { message: 'boom' }, meta: { correlation_id: 'c-401' } } },
      'session',
      'c-401',
    ],
    [{ status: 403, body: null, header: 'h-403' }, 'forbidden', 'h-403'],
    [{ status: 404, body: { meta: { correlation_id: 'c-404' } } }, 'not-found', 'c-404'],
    [{ status: 400, body: { meta: { correlation_id: 'c-400' } } }, 'invalid', 'c-400'],
    [
      { status: 503, body: { meta: { correlation_id: 'bad id with spaces' } } },
      'unavailable',
      null,
    ],
    [{ status: 206, body: listBody([batch()], 1, 50, periodTotals()) }, 'unavailable', 'corr-1'],
    ['network', 'unavailable', null],
  ];
  for (const [reply, kind, id] of cases) {
    answer(reply);
    const got = await failure(() => fetchBatches('t', PERIOD_ID, 1, signal()));
    assert.deepEqual(got, { kind, id }, JSON.stringify(reply));
  }
  // A batch of another period inside this period's answer is off-contract.
  answer({ status: 200, body: listBody([batch({ period_id: BATCH_ID })], 1, 50, periodTotals()) });
  assert.equal(
    (await failure(() => fetchBatches('t', PERIOD_ID, 1, signal()))).kind,
    'unavailable'
  );
});
