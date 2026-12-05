import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  decodeWeightCheck,
  runWeightCheck,
  WeightCheckError,
  type WeightCheckOutcome,
} from '@/features/weight-findings/api';
import { FAILURE_TEXT, formatGrams, RETRYABLE } from '@/features/weight-findings/labels';
import { WeightCheckResult } from '@/features/weight-findings/WeightCheckResult';
import { WeightFindingsPanel } from '@/features/weight-findings/WeightFindingsPanel';

// FEAT-AUD-04 Slice B: the SCR-AUD-01 weight findings screen (D10–D14) over the A1 answer.
const IMPORT = 'aaaaaaaa-0000-4000-8000-000000000001';
const SHIP = 'dddddddd-0000-4000-8000-000000000004';
const finding = (row: number, over: Record<string, unknown> = {}) => ({
  row_number: row,
  waybill: `GHN${row}`,
  shipment_id: SHIP,
  outcome: 'WEIGHT_SUSPECTED',
  carrier_weight_g: 1500,
  declared_weight_g: 1200,
  excess_weight_g: 300,
  ...over,
});
const data = (over: Record<string, unknown> = {}) => ({
  import_id: IMPORT,
  carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
  line_count: 6,
  counts: { WEIGHT_SUSPECTED: 2, WITHIN_DECLARED: 2, NO_SHIPMENT: 1, UNVERIFIABLE: 1 },
  findings: [finding(2), finding(5, { carrier_weight_g: 2001, excess_weight_g: 801 })],
  findings_truncated: false,
  checked_by: 'cccccccc-0000-4000-8000-000000000003',
  checked_at: '2026-12-04T03:00:00.000Z',
  ...over,
});
const body = (over: Record<string, unknown> = {}) => ({
  data: data(over),
  meta: { correlation_id: 'corr-1' },
});
const many = (n: number) => Array.from({ length: n }, (_, i) => finding(i + 1));
const bigCounts = (suspected: number) => ({
  WEIGHT_SUSPECTED: suspected,
  WITHIN_DECLARED: 0,
  NO_SHIPMENT: 0,
  UNVERIFIABLE: 0,
});

test('AC-AUD-04-06: a closed answer for the sent import decodes, also with a truncated list', () => {
  assert.deepEqual(decodeWeightCheck(body(), IMPORT), data());
  assert.deepEqual(decodeWeightCheck(body(), IMPORT.toUpperCase()), data());
  const big = body({
    line_count: 150,
    counts: bigCounts(150),
    findings: many(100),
    findings_truncated: true,
  });
  assert.equal(decodeWeightCheck(big, IMPORT)?.findings.length, 100);
});

test('AC-AUD-04-07: an off-contract answer never decodes', () => {
  const counts = data().counts;
  const broken: unknown[] = [
    null,
    { data: data() },
    { ...body(), extra: 1 },
    { data: data(), meta: { correlation_id: 'c', page: 1 } },
    body({ import_id: 'aaaaaaaa-0000-4000-8000-000000000009' }),
    body({ counts: { ...counts, UNVERIFIABLE: 0 } }),
    body({ counts: { ...counts, OTHER: 0 } }),
    body({ counts: { ...counts, WITHIN_DECLARED: 3, UNVERIFIABLE: -0.5, NO_SHIPMENT: 0.5 } }),
    body({ line_count: 0, counts: bigCounts(0), findings: [] }),
    body({ findings: [finding(2), finding(5, { excess_weight_g: 301 })] }),
    body({ findings: [finding(2), finding(5, { outcome: 'WITHIN_DECLARED' })] }),
    body({ findings: [finding(2), finding(5, { declared_weight_g: 0, excess_weight_g: 1500 })] }),
    body({ findings: [finding(5), finding(2)] }),
    body({ findings: [finding(2), finding(2)] }),
    body({ findings: [finding(2)] }),
    body({ findings: [finding(2), { ...finding(5), amount_vnd: 1000 }] }),
    body({ findings_truncated: true }),
    body({
      line_count: 150,
      counts: bigCounts(150),
      findings: many(100),
      findings_truncated: false,
    }),
    body({ line_count: 150, counts: bigCounts(150), findings: many(99), findings_truncated: true }),
    body({ checked_by: 'someone' }),
    body({ checked_at: '2026-02-30T00:00:00Z' }),
  ];
  for (const b of broken)
    assert.equal(decodeWeightCheck(b, IMPORT), null, JSON.stringify(b).slice(0, 300));
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const reply = (status: number, json: unknown, headers: Record<string, string> = {}) => {
  const sent: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify(json), { status, headers });
  }) as typeof fetch;
  return sent;
};
const run = (onStatus: (s: number) => void = () => {}) =>
  runWeightCheck('tok', IMPORT, onStatus, new AbortController().signal);
const failsAs = (kind: string, cid?: string | null) => (e: unknown) =>
  e instanceof WeightCheckError &&
  e.kind === kind &&
  (cid === undefined || e.correlationId === cid);

test('AC-AUD-04-06: 201 is a fresh run, 200 the stored result; the POST has no body', async () => {
  const sent = reply(201, body());
  const fresh = await run();
  assert.equal(fresh.created, true);
  assert.equal(fresh.correlationId, 'corr-1');
  assert.match(
    sent[0].url,
    /\/api\/v1\/carrier-statements\/imports\/aaaaaaaa-[^/]+\/weight-findings$/
  );
  assert.equal(sent[0].init.method, 'POST');
  assert.equal(sent[0].init.body, undefined);
  reply(200, body());
  assert.equal((await run()).created, false);
});

test('AC-AUD-04-08: each failure maps to its kind; the status is seen before the body', async () => {
  const err = (code: string, cid = 'corr-e') => ({
    error: { code, message: 'server text' },
    meta: { correlation_id: cid },
  });
  const seen: number[] = [];
  reply(401, err('SESSION_INVALID', 'corr-401'));
  await assert.rejects(
    run((s) => seen.push(s)),
    failsAs('expired', 'corr-401')
  );
  assert.deepEqual(seen, [401]);
  reply(403, err('FORBIDDEN'));
  await assert.rejects(run(), failsAs('forbidden', 'corr-e'));
  reply(404, err('NOT_FOUND'));
  await assert.rejects(run(), failsAs('not_found'));
  reply(409, err('IMPORT_NOT_STAGED'));
  await assert.rejects(run(), failsAs('not_staged'));
  reply(409, err('CONFLICT'));
  await assert.rejects(run(), failsAs('busy'));
  reply(500, null, { 'x-correlation-id': 'corr-h' });
  await assert.rejects(run(), failsAs('unknown', 'corr-h'));
  reply(201, body({ line_count: 9 }));
  await assert.rejects(run(), failsAs('unknown', 'corr-1'));
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as unknown as typeof fetch;
  await assert.rejects(run(), failsAs('unknown', null));
  assert.deepEqual([...RETRYABLE].sort(), ['busy', 'unknown']);
  for (const text of Object.values(FAILURE_TEXT)) assert.doesNotMatch(text, /server text/);
});

const render = (outcome: WeightCheckOutcome) =>
  renderToStaticMarkup(<WeightCheckResult outcome={outcome} />);
const outcome = (over: Record<string, unknown> = {}, created = true): WeightCheckOutcome => ({
  check: decodeWeightCheck(body(over), IMPORT) ?? assert.fail('fixture must decode'),
  created,
  correlationId: 'corr-1',
});

test('AC-AUD-04-06: the result shows counts and grams per suspected line, and no money', () => {
  const html = render(outcome());
  assert.match(html, /Đã kiểm tra cân nặng của bảng kê/);
  assert.match(html, /data-testid="weight-count-WEIGHT_SUSPECTED"[^]*?>2</);
  assert.match(html, /data-testid="weight-count-UNVERIFIABLE"[^]*?>1</);
  assert.match(html, /data-testid="weight-row-5"[^]*?GHN5[^]*?1\.200 g[^]*?2\.001 g[^]*?\+801 g/);
  assert.match(html, /data-testid="weight-unchecked"[^]*?2 dòng/);
  assert.doesNotMatch(html, /VND|₫|đồng|weight-truncated|weight-none/);
  assert.match(render(outcome({}, false)), /đã được kiểm tra cân nặng trước đó/);
  assert.equal(formatGrams(1234567), '1.234.567 g');
});

test('AC-AUD-04-09: no suspected line is an empty state; over 100 shows the truncation notice', () => {
  const none = render(
    outcome({
      counts: { WEIGHT_SUSPECTED: 0, WITHIN_DECLARED: 6, NO_SHIPMENT: 0, UNVERIFIABLE: 0 },
      findings: [],
    })
  );
  assert.match(none, /data-testid="weight-none"/);
  assert.doesNotMatch(none, /weight-findings"|weight-unchecked|weight-truncated/);
  const big = render(
    outcome({
      line_count: 150,
      counts: bigCounts(150),
      findings: many(100),
      findings_truncated: true,
    })
  );
  assert.match(big, /data-testid="weight-truncated"[^]*?100[^]*?150/);
  assert.equal((big.match(/data-testid="weight-row-/g) ?? []).length, 100);
});

test('AC-AUD-04-06: the screen does not post on load; it offers one run button', () => {
  const sent = reply(201, body());
  const html = renderToStaticMarkup(
    <WeightFindingsPanel importId={IMPORT} token="tok" onExpired={() => {}} />
  );
  assert.match(html, /data-testid="weight-run"[^>]*>Kiểm tra cân nặng</);
  assert.equal(sent.length, 0);
});
