import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeResponse,
  FindingsError,
  fetchFindings,
} from '@/features/audit-findings/findings-api';
import { formatAmount, formatFigure, observedSource } from '@/features/audit-findings/labels';
import { settleAnswer } from '@/features/audit-findings/useShipmentFindings';

// FEAT-AUD-07 Slice B (AC-AUD-07-04…06): the closed listShipmentFindings decoder, figures, states.
const SHIPMENT = '00000000-0000-4000-8000-000000000001';
const STATEMENT = '00000000-0000-4000-8000-000000000003';
const finding = (n: number, extra: object = {}, evidence: object = {}) => ({
  finding_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  rule: { code: 'D1_WEIGHT', title: 'Chênh lệch khối lượng', description: 'Mô tả' },
  status: 'OPEN',
  amount_vnd: 12000,
  created_at: '2026-12-03T01:00:00Z',
  resolved_at: null,
  evidence: {
    metric: 'WEIGHT_G',
    expected: 1000,
    observed: 1500,
    observed_source: 'STATEMENT_ROW',
    statement_row: { statement_id: STATEMENT, line_number: 7, fee_type: 'FREIGHT' },
    ...evidence,
  },
  ...extra,
});
const data = (extra: object = {}) => ({
  shipment_id: SHIPMENT,
  tracking_code: 'GHN123',
  order_code: 'ORD-1',
  carrier_code: 'GHN',
  finding_count: 1,
  findings_truncated: false,
  findings: [finding(1)],
  ...extra,
});
const body = (d: object = data(), meta: object = {}) => ({
  data: d,
  meta: { correlation_id: 'corr-1', ...meta },
});

test('AC-AUD-07-04: several findings, none, and a truncated list decode as served', () => {
  const two = data({
    finding_count: 2,
    findings: [
      finding(1),
      finding(
        2,
        {
          rule: { code: 'D4_DUPLICATE', title: 'Trừ phí trùng', description: 'x' },
          amount_vnd: -5,
        },
        {
          metric: 'FEE_VND',
          expected: null,
          observed: 30000,
          observed_source: 'SHIPMENT',
          statement_row: null,
        }
      ),
    ],
  });
  const read = decodeResponse(body(two), SHIPMENT.toUpperCase());
  assert.equal(read?.correlationId, 'corr-1');
  assert.deepEqual(
    read?.findings.findings.map((f) => f.rule.code),
    ['D1_WEIGHT', 'D4_DUPLICATE']
  );
  assert.ok(decodeResponse(body(data({ finding_count: 0, findings: [] })), SHIPMENT));
  const many = Array.from({ length: 200 }, (_, i) => finding(i));
  const truncated = data({ finding_count: 250, findings_truncated: true, findings: many });
  assert.equal(decodeResponse(body(truncated), SHIPMENT)?.findings.finding_count, 250);
  const missing = finding(
    3,
    { rule: { code: 'D7_MISSING', title: 't', description: 'd' } },
    {
      metric: 'STATEMENT_ROW',
      expected: null,
      observed: null,
      observed_source: null,
      statement_row: null,
    }
  );
  assert.ok(decodeResponse(body(data({ findings: [missing] })), SHIPMENT));
});

test('AC-AUD-07-05: off-contract answers are refused, never shown in part', () => {
  const bad: [string, unknown][] = [
    ['other shipment', body(data({ shipment_id: '00000000-0000-4000-8000-000000000009' }))],
    ['extra key', body(data({ extra: 1 }))],
    ['extra finding key', body(data({ findings: [finding(1, { reason: 'x' })] }))],
    ['unsafe amount', body(data({ findings: [finding(1, { amount_vnd: 2 ** 53 })] }))],
    ['fractional amount', body(data({ findings: [finding(1, { amount_vnd: 1.5 })] }))],
    ['negative figure', body(data({ findings: [finding(1, {}, { expected: -1 })] }))],
    ['source without figure', body(data({ findings: [finding(1, {}, { observed: null })] }))],
    [
      'figure without source',
      body(data({ findings: [finding(1, {}, { observed_source: null })] })),
    ],
    [
      'unknown rule',
      body(
        data({
          findings: [
            finding(1, { rule: { code: 'R1_RETURN_GOODS', title: 't', description: 'd' } }),
          ],
        })
      ),
    ],
    ['unknown status', body(data({ findings: [finding(1, { status: 'GONE' })] }))],
    ['bad time', body(data({ findings: [finding(1, { created_at: '2026-02-30T00:00:00Z' })] }))],
    ['duplicate ids', body(data({ finding_count: 2, findings: [finding(1), finding(1)] }))],
    ['count below list', body(data({ finding_count: 0 }))],
    ['empty page for a nonzero total', body(data({ findings: [], findings_truncated: true }))],
    ['short truncated page', body(data({ finding_count: 201, findings_truncated: true }))],
    ['wrong truncation flag', body(data({ finding_count: 2 }))],
    ['flag without more', body(data({ findings_truncated: true }))],
    [
      'over 200',
      body(
        data({ finding_count: 201, findings: Array.from({ length: 201 }, (_, i) => finding(i)) })
      ),
    ],
    ['unknown carrier', body(data({ carrier_code: 'DHL' }))],
    ['no correlation id', body(data(), { correlation_id: '' })],
    ['no data', { meta: { correlation_id: 'c' } }],
  ];
  for (const [name, value] of bad) assert.equal(decodeResponse(value, SHIPMENT), null, name);
});

test('AC-AUD-07-04: figures keep their unit, sign and source; null is a dash', () => {
  assert.equal(formatFigure('FEE_VND', 1234567), '1.234.567 ₫');
  assert.equal(formatFigure('COD_VND', 0), '0 ₫');
  assert.equal(formatFigure('WEIGHT_G', 1250), '1.250 g');
  assert.equal(formatFigure('WEIGHT_G', null), '—');
  assert.equal(formatFigure('FEE_VND', Number.MAX_SAFE_INTEGER), '9.007.199.254.740.991 ₫');
  assert.equal(formatAmount(12000), '+12.000 ₫');
  assert.equal(formatAmount(-500), '-500 ₫');
  assert.equal(formatAmount(0), '0 ₫');
  const evidence = finding(1).evidence as Parameters<typeof observedSource>[0];
  assert.equal(observedSource(evidence), 'Dòng 7 trên đối soát của hãng');
  assert.equal(
    observedSource({ ...evidence, observed_source: 'SHIPMENT' }),
    'Số liệu lưu trên vận đơn'
  );
  assert.equal(
    observedSource({ ...evidence, observed: null, observed_source: null }),
    'Không có số liệu từ hãng'
  );
});

test('AC-AUD-07-05: failures are decided on the status line; server text is never read', async () => {
  const original = globalThis.fetch;
  const answer = (status: number, text = '{"error":') =>
    (async () =>
      new Response(text, {
        status,
        headers: { 'x-correlation-id': `corr-${status}` },
      })) as typeof fetch;
  try {
    const cases: [number, string][] = [
      [401, 'session'],
      [403, 'forbidden'],
      [404, 'not_found'],
      [500, 'unavailable'],
      [409, 'unavailable'],
    ];
    for (const [status, kind] of cases) {
      globalThis.fetch = answer(status);
      const caught = await fetchFindings('t', SHIPMENT, new AbortController().signal).catch(
        (e) => e
      );
      assert.ok(caught instanceof FindingsError);
      assert.equal(caught.kind, kind);
      assert.equal(caught.correlationId, `corr-${status}`);
    }
    globalThis.fetch = answer(200, '{"data":{}}');
    const off = await fetchFindings('t', SHIPMENT, new AbortController().signal).catch((e) => e);
    assert.equal(off.kind, 'unavailable');
    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const down = await fetchFindings('t', SHIPMENT, new AbortController().signal).catch((e) => e);
    assert.equal(down.kind, 'unavailable');
    let url = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      url = String(input);
      return new Response(JSON.stringify(body()), { status: 200 });
    }) as typeof fetch;
    const read = await fetchFindings('t', SHIPMENT, new AbortController().signal);
    assert.equal(read.findings.tracking_code, 'GHN123');
    assert.ok(url.endsWith(`/api/v1/shipments/${SHIPMENT}/findings`));
  } finally {
    globalThis.fetch = original;
  }
});

const storage = new Map<string, string>();
Object.assign(globalThis, {
  window: globalThis,
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  },
});

test('AC-AUD-07-06: a stale answer of any kind shows session changed with no lookup code', () => {
  storage.set('shipde_session_ref', 'token-b');
  const session = { token: 'token-a', generation: 1 };
  const read = decodeResponse(body(), SHIPMENT);
  assert.ok(read);
  const never = () => assert.fail('a stale 401 must not reach the session handler');
  const answers: [string, { read: NonNullable<typeof read> } | { caught: unknown }][] = [
    ['success', { read }],
    ['401', { caught: new FindingsError('session', 'corr-old') }],
    ['403', { caught: new FindingsError('forbidden', 'corr-403') }],
    ['network', { caught: new TypeError('fetch failed') }],
  ];
  for (const [name, answer] of answers) {
    const settled = settleAnswer(answer, session, never);
    assert.equal(settled.read, null, name);
    assert.equal(settled.error?.kind, 'session_changed', name);
    assert.equal(settled.error?.correlationId, null, name);
  }
  storage.set('shipde_session_ref', 'token-a');
  const refused = settleAnswer({ caught: new FindingsError('session', 'c') }, session, () => false);
  assert.equal(refused.error?.kind, 'session_changed');
  let handed: string | null = null;
  const current = settleAnswer(
    { caught: new FindingsError('session', 'corr-401') },
    session,
    (id) => ((handed = id), true)
  );
  assert.equal(current.error?.kind, 'session');
  assert.equal(handed, 'corr-401');
  const network = settleAnswer({ caught: new TypeError('x') }, session, never);
  assert.equal(network.error?.kind, 'unavailable');
  assert.equal(settleAnswer({ read }, session, never).read, read);
});
