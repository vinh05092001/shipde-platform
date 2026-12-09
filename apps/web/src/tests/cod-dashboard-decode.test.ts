import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodDashboard } from '@shipde/contracts';
import {
  decodeDashboard,
  fetchCodDashboard,
  isDay,
  ledgerHref,
  queryFromSearch,
  querySearch,
} from '@/features/cod-dashboard/cod-dashboard-api';
import { CodLedgerApiError, carrierFromSearch } from '@/features/cod-ledger/cod-ledger-api';

// FEAT-DASH-04 Slice B: strict dashboard decoding (D10, D13) and the ledger drill-down (D12).
const STATEMENT = 'aaaaaaaa-0000-4000-8000-000000000001';
const DEFAULT = { from: '', to: '', carrier: '' as const };

function noBankEvidence(count: number, expected: number): CodDashboard['bank'] {
  const statuses = [
    'NOT_IN_BATCH',
    'MULTIPLE_BATCHES',
    'RESTRICTED',
    'NO_TRANSFER_DUE',
    'AWAITING_BANK',
    'PARTIALLY_RECEIVED',
    'RECEIVED',
  ] as const;
  return {
    status: 'NO_EVIDENCE',
    received_cod_vnd: null,
    received_count: 0,
    statuses: statuses.map((bank_status) => ({
      bank_status,
      shipment_count: bank_status === 'NOT_IN_BATCH' ? count : 0,
      expected_cod_vnd: bank_status === 'NOT_IN_BATCH' ? expected : 0,
    })),
  };
}

/** GHN: one MATCHED 250 000 and one SHORT 300 000 reported 200 000; JT: one awaiting 100 000. */
function dashboard(): CodDashboard {
  return {
    from: '2026-11-05',
    to: '2026-12-04',
    carrier_code: null,
    totals: {
      shipment_count: 3,
      expected_cod_vnd: 650000,
      carrier_reported_cod_vnd: 450000,
      difference_vnd: -100000,
      awaiting_report_count: 1,
    },
    bank: noBankEvidence(3, 650000),
    states: [
      { state: 'AWAITING_CARRIER_REPORT', shipment_count: 1, expected_cod_vnd: 100000 },
      { state: 'MATCHED', shipment_count: 1, expected_cod_vnd: 250000 },
      { state: 'SHORT', shipment_count: 1, expected_cod_vnd: 300000 },
      { state: 'OVER', shipment_count: 0, expected_cod_vnd: 0 },
      { state: 'MULTIPLE_STATEMENTS', shipment_count: 0, expected_cod_vnd: 0 },
    ],
    carriers: [
      {
        carrier_code: 'GHN',
        shipment_count: 2,
        expected_cod_vnd: 550000,
        carrier_reported_cod_vnd: 450000,
        difference_vnd: -100000,
        awaiting_report_count: 0,
      },
      {
        carrier_code: 'JT',
        shipment_count: 1,
        expected_cod_vnd: 100000,
        carrier_reported_cod_vnd: 0,
        difference_vnd: 0,
        awaiting_report_count: 1,
      },
    ],
    batch_count: 1,
    batches: [
      {
        statement_id: STATEMENT,
        carrier_code: 'GHN',
        period_start: '2026-11-01',
        period_end: '2026-11-30',
        statement_status: 'RECONCILED',
        shipment_count: 2,
        carrier_reported_cod_vnd: 450000,
        bank_status: 'NO_EVIDENCE',
        bank_received_count: 0,
        bank_received_vnd: null,
      },
    ],
  };
}
const body = (data: unknown) => ({ data, meta: { correlation_id: 'corr-dash' } });
const mutate = (change: (d: Record<string, any>) => void) => {
  const d = dashboard() as unknown as Record<string, any>;
  change(d);
  return body(d);
};

test('AC-DASH-04-07: a consistent dashboard decodes with its bank leg as NO_EVIDENCE', () => {
  assert.deepEqual(decodeDashboard(body(dashboard()), DEFAULT), dashboard());
});

test('decodes only the bank-evidenced part of the window and the statement', () => {
  const payload = dashboard();
  payload.bank = {
    ...noBankEvidence(2, 400000),
    status: 'PARTLY_EVIDENCED',
    received_count: 1,
    received_cod_vnd: 230000,
  };
  payload.bank.statuses[6] = {
    bank_status: 'RECEIVED',
    shipment_count: 1,
    expected_cod_vnd: 250000,
  };
  payload.batches[0] = {
    ...payload.batches[0],
    bank_status: 'PARTLY_EVIDENCED',
    bank_received_count: 1,
    bank_received_vnd: 230000,
  };
  assert.deepEqual(decodeDashboard(body(payload), DEFAULT), payload);
  payload.bank.received_count = 2;
  assert.equal(decodeDashboard(body(payload), DEFAULT), null);
});

test('AC-DASH-04-09: figures that disagree or a bank amount shown as received are rejected', () => {
  const cases: Array<[string, (d: Record<string, any>) => void]> = [
    ['state counts off the totals', (d) => (d.states[1].shipment_count = 2)],
    ['carriers off the totals', (d) => (d.carriers[0].carrier_reported_cod_vnd = 500000)],
    ['awaiting off its state', (d) => (d.totals.awaiting_report_count = 0)],
    ['bank amount while NO_EVIDENCE', (d) => (d.bank.received_cod_vnd = 450000)],
    ['batch bank amount', (d) => (d.batches[0].bank_received_vnd = 450000)],
    ['states out of enum order', (d) => d.states.reverse()],
    ['carriers out of order', (d) => d.carriers.reverse()],
    ['more batches than batch_count', (d) => (d.batch_count = 0)],
    ['extra key', (d) => (d.received_cod_vnd = 0)],
    ['unreal date', (d) => (d.batches[0].period_end = '2026-02-30')],
    ['fractional VND', (d) => (d.totals.expected_cod_vnd = 650000.5)],
    ['from after to', (d) => (d.from = '2026-12-05')],
  ];
  for (const [name, change] of cases)
    assert.equal(decodeDashboard(mutate(change), DEFAULT), null, name);
  assert.equal(decodeDashboard({ data: dashboard(), meta: { correlation_id: '' } }, DEFAULT), null);
});

test('AC-DASH-04-09: an answer for another window or carrier is rejected (D10)', () => {
  const asked = { from: '2026-11-05', to: '2026-12-04', carrier: '' as const };
  assert.ok(decodeDashboard(body(dashboard()), asked));
  assert.equal(decodeDashboard(body(dashboard()), { ...asked, from: '2026-11-06' }), null);
  assert.equal(decodeDashboard(body(dashboard()), { ...asked, carrier: 'GHN' }), null);
});

test('isDay accepts every real calendar date and nothing else', () => {
  for (const day of ['0000-01-01', '0099-06-01', '2024-02-29', '9999-12-31']) assert.ok(isDay(day));
  for (const day of ['2025-02-29', '2026-13-01', '2026-1-01', '+02026-01-01', 20261201])
    assert.equal(isDay(day), false, String(day));
});

test('AC-DASH-04-08: the request carries exactly the applied window and carrier', async () => {
  const seen: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    seen.push(url);
    const data = { ...dashboard(), from: '2026-11-01', to: '2026-11-30', carrier_code: 'GHN' };
    data.carriers = [data.carriers[0]];
    data.states = data.states.map((s) =>
      s.state === 'AWAITING_CARRIER_REPORT' ? { ...s, shipment_count: 0, expected_cod_vnd: 0 } : s
    );
    data.totals = { ...data.carriers[0] } as CodDashboard['totals'];
    delete (data.totals as Record<string, unknown>).carrier_code;
    data.bank = noBankEvidence(2, 550000);
    return new Response(JSON.stringify(body(data)), { status: 200 });
  }) as typeof fetch;
  try {
    const signal = new AbortController().signal;
    const query = { from: '2026-11-01', to: '2026-11-30', carrier: 'GHN' as const };
    const answer = await fetchCodDashboard('t', query, signal);
    assert.equal(answer.dashboard.carrier_code, 'GHN');
    assert.equal(answer.correlationId, 'corr-dash');
    await fetchCodDashboard('t', DEFAULT, signal).then(
      () => assert.fail('a GHN answer to an all-carrier query must be rejected'),
      (e: unknown) => assert.ok(e instanceof CodLedgerApiError && e.kind === 'unavailable')
    );
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.match(
    seen[0],
    /\/api\/v1\/cod-ledger\/dashboard\?from=2026-11-01&to=2026-11-30&carrier_code=GHN$/
  );
  assert.match(seen[1], /\/api\/v1\/cod-ledger\/dashboard$/);
});

test('AC-DASH-04-08: the drill-down link opens the ledger on that carrier only when canonical', () => {
  assert.equal(ledgerHref('VIETTEL_POST'), '/reconciliation/cod-ledger?carrier_code=VIETTEL_POST');
  assert.equal(carrierFromSearch('?carrier_code=VIETTEL_POST'), 'VIETTEL_POST');
  for (const search of ['?carrier_code=VTP', '?carrier_code=ghn', '?carrier_code=', '', null])
    assert.equal(carrierFromSearch(search), '', String(search));
});

test('the URL query keeps only valid filters and leaves unrelated parameters alone', () => {
  assert.deepEqual(
    queryFromSearch('?merchant_id=x&from=2026-11-01&to=2026-02-30&carrier_code=VTP'),
    { from: '2026-11-01', to: '', carrier: '' }
  );
  assert.deepEqual(queryFromSearch('?carrier_code=GHN&to=2026-11-30'), {
    from: '',
    to: '2026-11-30',
    carrier: 'GHN',
  });
  assert.equal(
    querySearch({ from: '', to: '', carrier: 'JT' }, '?page=2&from=2026-11-01').toString(),
    'page=2&carrier_code=JT'
  );
  assert.equal(querySearch(DEFAULT).toString(), '');
});
