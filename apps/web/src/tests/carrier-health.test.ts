import * as assert from 'node:assert';
import type { CarrierAccountSummary } from '@/features/carriers/accounts/api';
import {
  HEALTH_LABEL,
  type HealthState,
  PAGE_SIZE,
  cellOf,
  healthFailureOf,
  listHealth,
  metricsOf,
} from '@/features/carriers/accounts/health';

/** FEAT-CAR-07 Slice B (AC-CAR-07-09/10): the SCR-CAR-01 health column and its read states. */

const A = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const B = '0f8fad5b-d9cb-469f-a165-70867728950e';
const account = (id: string, health: CarrierAccountSummary['health']): CarrierAccountSummary => ({
  id,
  carrier_code: 'GHN',
  alias: 'GHN Kho Hà Nội',
  environment: 'sandbox',
  permission_profile: 'OBSERVE',
  scope: { shop_id: B, warehouse_id: null },
  status: 'ACTIVE',
  health,
  created_at: '2026-12-02T00:00:00.000Z',
});
const row = <Status extends string>(
  id: string,
  status: Status,
  last_success_at: string | null
) => ({
  carrier_account_id: id,
  carrier_code: 'GHN',
  alias: 'GHN Kho Hà Nội',
  environment: 'sandbox',
  status,
  calls: 6,
  failures: 0,
  error_rate: 0,
  latency_p50_ms: 500,
  latency_p95_ms: 1000,
  last_success_at,
  last_failure_at: null,
  data_freshness_seconds: last_success_at === null ? null : 60,
});

// AC-CAR-07-09: every status has its own Vietnamese text (D12); UNKNOWN reads "Chưa có dữ liệu".
assert.deepStrictEqual(HEALTH_LABEL, {
  HEALTHY: 'Hoạt động tốt',
  DEGRADED: 'Chậm hoặc lỗi một phần',
  DOWN: 'Gián đoạn',
  STALE: 'Lâu chưa gọi thành công',
  UNKNOWN: 'Chưa có dữ liệu',
});
assert.strictEqual(new Set(Object.values(HEALTH_LABEL)).size, 5);

// D11: the health row decides status and last success together, in business time (UTC+7).
const ready: HealthState = {
  phase: 'ready',
  rows: new Map([[A, row(A, 'DOWN', '2026-12-04T01:30:00.000Z')]]),
};
const down = cellOf(account(A, 'HEALTHY'), ready);
assert.strictEqual(down.status, 'DOWN');
assert.strictEqual(down.label, 'Gián đoạn');
assert.strictEqual(down.tone, 'risk');
// 01:30 UTC is 08:30 in Asia/Ho_Chi_Minh; ICU decides the date/time order.
assert.match(down.lastSuccess, /^Gọi thành công gần nhất: .*\(giờ Việt Nam\)$/);
assert.ok(down.lastSuccess.includes('04/12/2026') && down.lastSuccess.includes('08:30:00'));
// An account without a row keeps the list status (A2 computes it with the same policy).
assert.deepStrictEqual(cellOf(account(B, 'STALE'), ready), {
  status: 'STALE',
  label: 'Lâu chưa gọi thành công',
  tone: 'warn',
  lastSuccess: 'Chưa có dữ liệu cuộc gọi.',
});
const never: HealthState = {
  phase: 'ready',
  rows: new Map([
    [
      B,
      {
        ...row(B, 'UNKNOWN', null),
        calls: 0,
        error_rate: null,
        latency_p50_ms: null,
        latency_p95_ms: null,
        data_freshness_seconds: null,
      },
    ],
  ]),
};
assert.strictEqual(
  cellOf(account(B, 'UNKNOWN'), never).lastSuccess,
  'Chưa có lần gọi thành công trong 7 ngày qua.'
);
assert.deepStrictEqual(metricsOf(A, ready), {
  errorRate: '0% (0/6 lỗi)',
  latencyP50: '500 ms',
  latencyP95: '1.000 ms',
  freshness: '1 phút trước',
  lastFailure: 'Không ghi nhận lỗi trong 7 ngày qua',
});
assert.deepStrictEqual(metricsOf(B, never), {
  errorRate: 'Chưa có cuộc gọi trong kỳ đo',
  latencyP50: 'Chưa có mẫu độ trễ',
  latencyP95: 'Chưa có mẫu độ trễ',
  freshness: 'Chưa có dữ liệu thành công',
  lastFailure: 'Không ghi nhận lỗi trong 7 ngày qua',
});
assert.strictEqual(metricsOf(A, never), null);
assert.strictEqual(metricsOf(A, { phase: 'loading' }), null);

// AC-CAR-07-10: loading and failed reads are explicit per row and never invent a time.
assert.strictEqual(
  cellOf(account(A, 'DEGRADED'), { phase: 'loading' }).lastSuccess,
  'Đang tải thời điểm gọi thành công…'
);
const failedCell = cellOf(account(A, 'DEGRADED'), {
  phase: 'failed',
  failure: { kind: 'unknown', correlationId: 'corr-1' },
});
assert.strictEqual(failedCell.label, 'Chậm hoặc lỗi một phần');
assert.strictEqual(failedCell.lastSuccess, 'Chưa tải được thời điểm gọi thành công.');
assert.strictEqual(healthFailureOf({ kind: 'expired', correlationId: null }).action, 'sign-in');
assert.strictEqual(healthFailureOf({ kind: 'forbidden', correlationId: null }).action, null);
assert.strictEqual(healthFailureOf({ kind: 'unknown', correlationId: null }).action, 'retry');
assert.strictEqual(healthFailureOf({ kind: 'rejected', correlationId: null }).action, 'retry');

async function main() {
  const urls: string[] = [];
  let replies: [number, unknown][] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(url);
    const [status, body] = replies.shift() ?? [500, null];
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  const meta = { correlation_id: 'corr-1', page: 1, page_size: PAGE_SIZE };

  // AC-CAR-07-09: a full page is followed by the next; only the shown fields are kept.
  const full = Array.from({ length: PAGE_SIZE }, (_, i) =>
    row(`7c9e6679-7425-40de-944b-${String(i).padStart(12, '0')}`, 'HEALTHY', null)
  );
  replies = [
    [200, { data: full, meta }],
    [200, { data: [row(A, 'DOWN', '2026-12-04T01:30:00.000Z')], meta }],
  ];
  const paged = await listHealth('tok');
  assert.ok(paged.ok);
  assert.strictEqual(paged.data.size, PAGE_SIZE + 1);
  assert.deepStrictEqual(paged.data.get(A), {
    carrier_account_id: A,
    status: 'DOWN',
    last_success_at: '2026-12-04T01:30:00.000Z',
    calls: 6,
    failures: 0,
    error_rate: 0,
    latency_p50_ms: 500,
    latency_p95_ms: 1000,
    last_failure_at: null,
    data_freshness_seconds: 60,
  });
  assert.match(urls[0], /\/api\/v1\/carrier-health\?page=1&page_size=200$/);
  assert.match(urls[1], /\/api\/v1\/carrier-health\?page=2&page_size=200$/);

  // AC-CAR-07-10: forbidden, expired and 503 keep the correlation ID; a malformed 200 is unreadable.
  const cases: [number, unknown, string, string | null][] = [
    [401, { error: { code: 'UNAUTHORIZED' }, meta }, 'expired', 'corr-1'],
    [403, { error: { code: 'FORBIDDEN' }, meta }, 'forbidden', 'corr-1'],
    [503, { error: { code: 'SERVICE_UNAVAILABLE' }, meta }, 'unknown', 'corr-1'],
    [200, { data: [row(A, 'BROKEN', null)], meta }, 'unknown', 'corr-1'],
    [200, { data: [row(A, 'HEALTHY', 'yesterday')], meta }, 'unknown', 'corr-1'],
    [200, { data: [{ ...row(A, 'HEALTHY', null), error_rate: 2 }], meta }, 'unknown', 'corr-1'],
    [
      200,
      { data: [{ ...row(A, 'HEALTHY', null), latency_p95_ms: -1 }], meta },
      'unknown',
      'corr-1',
    ],
    [
      200,
      { data: [{ ...row(A, 'HEALTHY', null), data_freshness_seconds: 30 }], meta },
      'unknown',
      'corr-1',
    ],
    [200, { data: [] }, 'unknown', null],
    [200, '<html>', 'unknown', null],
  ];
  for (const [status, body, kind, correlationId] of cases) {
    replies = [[status, body]];
    const result = await listHealth('tok');
    assert.ok(!result.ok, `${status} ${JSON.stringify(body)}`);
    assert.strictEqual(result.kind, kind);
    assert.strictEqual(result.correlationId, correlationId);
  }
  // A failing later page fails the whole read instead of showing a partial column.
  replies = [
    [200, { data: full, meta }],
    [503, { error: { code: 'SERVICE_UNAVAILABLE' }, meta: { correlation_id: 'corr-2' } }],
  ];
  const partial = await listHealth('tok');
  assert.ok(!partial.ok && partial.correlationId === 'corr-2');
  console.log('carrier-health.test: all assertions passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
