import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CarrierPerformanceResponse, CarrierPerformanceRow } from '@shipde/contracts';
import {
  buildCarrierPerformanceUrl,
  CarrierPerformanceError,
  decodeCarrierPerformance,
  expectedBps,
  failureOf,
  fetchCarrierPerformance,
  parseCalendarDateMs,
  validateWindowInput,
} from '@/features/carrier-performance/api';
import {
  describeWindowIssue,
  FAILURE_TEXT,
  formatBps,
  formatCount,
  formatDate,
  formatVariance,
  formatVnd,
} from '@/features/carrier-performance/labels';

function makeRow(over: Partial<CarrierPerformanceRow> = {}): CarrierPerformanceRow {
  return {
    carrier_code: 'GHN',
    shipments: 10,
    outcomes: {
      in_progress: 1,
      delivered: 7,
      returned: 1,
      cancelled: 1,
      lost_or_damaged: 0,
    },
    settled: 8,
    delivery_success_bps: 8750,
    return_bps: 1250,
    with_exception: 2,
    exception_bps: 2000,
    cost: {
      charged_shipments: 8,
      charged_fee_total: 240_000,
      average_charged_fee: 30_000,
      quoted_fee_of_charged: 225_000,
      fee_variance_total: 15_000,
    },
    ...over,
  };
}

function makeResponse(
  overData: Partial<CarrierPerformanceResponse['data']> = {},
  overMeta: Partial<CarrierPerformanceResponse['meta']> = {}
): CarrierPerformanceResponse {
  return {
    data: {
      from: '2026-11-01',
      to: '2026-11-30',
      time_zone: 'Asia/Ho_Chi_Minh',
      scope: 'SHOP',
      carriers: [makeRow()],
      ...overData,
    },
    meta: {
      correlation_id: 'corr-report-1',
      evaluated_at: '2026-12-05T05:00:00.000Z',
      ...overMeta,
    },
  };
}

test('AC-DASH-02-07: date window validation enforces 1970-01-01 floor, real dates, order and 92-day cap', () => {
  assert.deepEqual(validateWindowInput('', ''), { ok: true, window: null });
  assert.deepEqual(validateWindowInput('2026-11-01', '2026-11-30'), {
    ok: true,
    window: { from: '2026-11-01', to: '2026-11-30' },
  });
  assert.deepEqual(validateWindowInput('2026-09-01', '2026-12-01'), {
    ok: true,
    window: { from: '2026-09-01', to: '2026-12-01' },
  });
  assert.deepEqual(validateWindowInput('1970-01-01', '1970-01-10'), {
    ok: true,
    window: { from: '1970-01-01', to: '1970-01-10' },
  });
  assert.deepEqual(validateWindowInput('', '2026-11-30'), {
    ok: true,
    window: { to: '2026-11-30' },
  });

  // Invalid calendar dates (Feb 30 must never roll over)
  assert.equal(parseCalendarDateMs('2026-02-30'), null);
  assert.deepEqual(validateWindowInput('2026-02-30', '2026-03-01'), {
    ok: false,
    issues: [{ field: 'from', code: 'INVALID_DATE' }],
  });

  // Early years and dates before 1970-01-01 must report OUT_OF_RANGE (no Date.UTC 00-99 mapping)
  assert.deepEqual(validateWindowInput('0000-02-29', '0000-02-29'), {
    ok: false,
    issues: [
      { field: 'from', code: 'OUT_OF_RANGE' },
      { field: 'to', code: 'OUT_OF_RANGE' },
    ],
  });
  assert.deepEqual(validateWindowInput('0099-12-31', '2026-11-30'), {
    ok: false,
    issues: [{ field: 'from', code: 'OUT_OF_RANGE' }],
  });
  assert.deepEqual(validateWindowInput('1969-12-31', '1970-01-10'), {
    ok: false,
    issues: [{ field: 'from', code: 'OUT_OF_RANGE' }],
  });

  // Reversed and > 92 days
  assert.deepEqual(validateWindowInput('2026-11-30', '2026-11-01'), {
    ok: false,
    issues: [{ field: 'from', code: 'AFTER_TO' }],
  });
  assert.deepEqual(validateWindowInput('2026-09-01', '2026-12-02'), {
    ok: false,
    issues: [{ field: 'to', code: 'RANGE_TOO_LONG' }],
  });
});

test('AC-DASH-02-06: strict closed-shape decoder accepts valid SHOP/GRANTED, empty, null-rate and uncharged rows', () => {
  const unsettledRow = makeRow({
    carrier_code: 'VIETTEL_POST',
    shipments: 3,
    outcomes: { in_progress: 2, delivered: 0, returned: 0, cancelled: 1, lost_or_damaged: 0 },
    settled: 0,
    delivery_success_bps: null,
    return_bps: null,
    with_exception: 0,
    exception_bps: 0,
    cost: {
      charged_shipments: 0,
      charged_fee_total: 0,
      average_charged_fee: null,
      quoted_fee_of_charged: 0,
      fee_variance_total: 0,
    },
  });
  const negativeVarianceRow = makeRow({
    carrier_code: 'GHTK',
    shipments: 3,
    outcomes: { in_progress: 0, delivered: 2, returned: 1, cancelled: 0, lost_or_damaged: 0 },
    settled: 3,
    delivery_success_bps: expectedBps(2, 3),
    return_bps: expectedBps(1, 3),
    with_exception: 1,
    exception_bps: expectedBps(1, 3),
    cost: {
      charged_shipments: 3,
      charged_fee_total: 80_000,
      average_charged_fee: 26_666,
      quoted_fee_of_charged: 90_000,
      fee_variance_total: -10_000,
    },
  });

  const decoded = decodeCarrierPerformance(
    makeResponse({ scope: 'GRANTED', carriers: [makeRow(), negativeVarianceRow, unsettledRow] }),
    { from: '2026-11-01', to: '2026-11-30' }
  );
  assert.ok(decoded);
  assert.equal(decoded.data.scope, 'GRANTED');
  assert.equal(decoded.data.carriers.length, 3);
  assert.equal(decoded.data.carriers[1]?.delivery_success_bps, 6667);
  assert.equal(decoded.data.carriers[2]?.delivery_success_bps, null);
  assert.equal(decoded.data.carriers[2]?.cost.average_charged_fee, null);

  const emptyDecoded = decodeCarrierPerformance(makeResponse({ carriers: [] }), null);
  assert.ok(emptyDecoded);
  assert.deepEqual(emptyDecoded.data.carriers, []);
});

test('AC-DASH-02-08 & AC-DASH-02-09: decoder fails closed on stale/mismatched window and broken invariants', () => {
  // Stale/mismatched window echo rejected
  assert.equal(
    decodeCarrierPerformance(makeResponse({ from: '2026-10-01', to: '2026-10-30' }), {
      from: '2026-11-01',
      to: '2026-11-30',
    }),
    null
  );

  // Extra top-level key rejected
  assert.equal(decodeCarrierPerformance({ ...makeResponse(), extra: true }, null), null);

  // Wrong carrier order or duplicate carrier rejected
  assert.equal(
    decodeCarrierPerformance(
      makeResponse({
        carriers: [makeRow({ carrier_code: 'GHTK' }), makeRow({ carrier_code: 'GHN' })],
      }),
      null
    ),
    null
  );
  assert.equal(
    decodeCarrierPerformance(makeResponse({ carriers: [makeRow(), makeRow()] }), null),
    null
  );

  // Outcome sum mismatch, bad bps, null rate when settled > 0, bad variance, negative fee
  assert.equal(
    decodeCarrierPerformance(makeResponse({ carriers: [makeRow({ shipments: 11 })] }), null),
    null
  );
  assert.equal(
    decodeCarrierPerformance(
      makeResponse({ carriers: [makeRow({ delivery_success_bps: 8751 })] }),
      null
    ),
    null
  );
  assert.equal(
    decodeCarrierPerformance(
      makeResponse({
        carriers: [
          makeRow({
            cost: {
              charged_shipments: 8,
              charged_fee_total: 240_000,
              average_charged_fee: 30_000,
              quoted_fee_of_charged: 225_000,
              fee_variance_total: 14_000,
            },
          }),
        ],
      }),
      null
    ),
    null
  );
  assert.equal(
    decodeCarrierPerformance(
      makeResponse({
        carriers: [
          makeRow({
            cost: {
              charged_shipments: 1,
              charged_fee_total: -100,
              average_charged_fee: -100,
              quoted_fee_of_charged: 0,
              fee_variance_total: -100,
            },
          }),
        ],
      }),
      null
    ),
    null
  );
});

test('AC-DASH-02-07, 09, 10: failure mapping and fetch never leak server text and fire onStatus before body', async () => {
  assert.equal(failureOf(401, 'cid-1').kind, 'expired');
  assert.equal(failureOf(403, 'cid-2').kind, 'forbidden');
  assert.equal(failureOf(503, 'cid-3').kind, 'busy');
  assert.equal(failureOf(500, 'cid-4').kind, 'unavailable');

  const val = failureOf(400, 'cid-400', {
    error: {
      code: 'VALIDATION_ERROR',
      message: 'SERVER-SECRET-TEXT',
      fields: [
        { field: 'from', code: 'IN_FUTURE', message: 'SERVER-FIELD-TEXT' },
        { field: 'evil', code: 'INVALID_DATE', message: 'IGNORED' },
      ],
    },
  });
  assert.equal(val.kind, 'validation');
  assert.deepEqual(val.issues, [{ field: 'from', code: 'IN_FUTURE' }]);
  assert.doesNotMatch(describeWindowIssue(val.issues[0]!), /SERVER/);
  for (const text of Object.values(FAILURE_TEXT)) {
    assert.doesNotMatch(text, /SERVER|undefined/);
  }

  assert.match(buildCarrierPerformanceUrl(null), /\/api\/v1\/reports\/carrier-performance$/);
  assert.match(
    buildCarrierPerformanceUrl({ from: '2026-11-01', to: '2026-11-30' }),
    /\/api\/v1\/reports\/carrier-performance\?from=2026-11-01&to=2026-11-30$/
  );

  // Verify fetch calls onStatus immediately on 401 and sends Bearer + no-store
  const originalFetch = globalThis.fetch;
  let seenStatus = 0;
  let seenAuth = '';
  let seenCache = '';
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
    seenCache = String(init?.cache ?? '');
    return new Response(
      JSON.stringify({
        error: { code: 'SESSION_INVALID', message: 'SERVER-SECRET-TEXT' },
        meta: { correlation_id: 'corr-401' },
      }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    await assert.rejects(
      fetchCarrierPerformance(
        'tok-1',
        null,
        (status) => {
          seenStatus = status;
        },
        new AbortController().signal
      ),
      (err: unknown) =>
        err instanceof CarrierPerformanceError &&
        err.kind === 'expired' &&
        err.correlationId === 'corr-401'
    );
    assert.equal(seenStatus, 401);
    assert.equal(seenAuth, 'Bearer tok-1');
    assert.equal(seenCache, 'no-store');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('AC-DASH-02-06: integer VND, counts, dates and basis-point formatting stay exact and never show 0% for null', () => {
  assert.equal(formatBps(null), '—');
  assert.equal(formatBps(0), '0,00%');
  assert.equal(formatBps(505), '5,05%');
  assert.equal(formatBps(8525), '85,25%');
  assert.equal(formatBps(10000), '100,00%');
  assert.equal(formatCount(1234567), '1.234.567');
  assert.equal(formatDate('2026-11-05'), '05/11/2026');
  assert.equal(formatVnd(1_250_000), '1.250.000 ₫');

  const over = formatVariance(makeRow().cost);
  assert.equal(over.amountText, '+15.000 ₫');
  assert.equal(over.directionLabel, 'Cao hơn báo giá');
  assert.equal(over.badgeClass, 'badge-risk');

  const under = formatVariance({
    charged_shipments: 2,
    charged_fee_total: 50_000,
    average_charged_fee: 25_000,
    quoted_fee_of_charged: 60_000,
    fee_variance_total: -10_000,
  });
  assert.equal(under.amountText, '-10.000 ₫');
  assert.equal(under.directionLabel, 'Thấp hơn báo giá');
  assert.equal(under.badgeClass, 'badge-ok');

  const uncharged = formatVariance({
    charged_shipments: 0,
    charged_fee_total: 0,
    average_charged_fee: null,
    quoted_fee_of_charged: 0,
    fee_variance_total: 0,
  });
  assert.equal(uncharged.amountText, '—');
  assert.equal(uncharged.directionLabel, 'Chưa có cước hãng');
});

test('report window URL: reads valid windows, drops invalid ones and keeps unrelated params', async () => {
  const { readReportWindow, reportWindowParams } = await import(
    '@/features/carrier-performance/useCarrierPerformance'
  );
  assert.deepEqual(readReportWindow('?from=2026-11-01&to=2026-11-15'), {
    from: '2026-11-01',
    to: '2026-11-15',
  });
  assert.deepEqual(readReportWindow('?from=2026-11-01'), { from: '2026-11-01' });
  assert.equal(readReportWindow(''), null);
  assert.equal(readReportWindow('?from=2026-02-30'), null);
  assert.equal(readReportWindow('?from=2026-11-20&to=2026-11-10'), null);
  assert.equal(readReportWindow('?from=2026-01-01&to=2026-12-31'), null);
  assert.equal(
    reportWindowParams({ from: '2026-11-01', to: '2026-11-15' }, '?tab=x&page=3').toString(),
    'tab=x&page=3&from=2026-11-01&to=2026-11-15'
  );
  assert.equal(reportWindowParams(null, '?tab=x&from=2026-11-01').toString(), 'tab=x');
});
