import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildRoleDashboardUrl,
  businessDateOf,
  decodeRoleDashboard,
  failureOf,
  fetchRoleDashboard,
  isQuietDay,
  RoleDashboardError,
} from '@/features/role-dashboard/api';

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      business_date: '2026-12-05',
      time_zone: 'Asia/Ho_Chi_Minh',
      scope: 'SHOP',
      orders: {
        created_today: 12,
        created_last_7_days: 84,
        created_by_day: [10, 12, 9, 14, 11, 16, 12],
      },
      exceptions: { open: 7, overdue: 2, due_soon: 1, opened_today: 3 },
      returns: { expected: 5, received_today: 1 },
      ...overrides,
    },
    meta: {
      correlation_id: 'corr-dash-1',
      evaluated_at: '2026-12-05T05:30:00.000Z',
    },
  };
}

test('AC-DASH-01-07: businessDateOf resolves fixed UTC+7 Ho Chi Minh boundary accurately', () => {
  // 2026-12-04T16:59:59.999Z -> 2026-12-04 23:59:59.999+07:00
  assert.equal(businessDateOf(Date.parse('2026-12-04T16:59:59.999Z')), '2026-12-04');
  // 2026-12-04T17:00:00.000Z -> 2026-12-05 00:00:00.000+07:00 (HCM midnight)
  assert.equal(businessDateOf(Date.parse('2026-12-04T17:00:00.000Z')), '2026-12-05');
});

test('AC-DASH-01-07 & AC-DASH-01-08: decodeRoleDashboard accepts full and partial authorized payloads', () => {
  const full = decodeRoleDashboard(validBody());
  assert.ok(full);
  assert.equal(full.data.scope, 'SHOP');
  assert.equal(full.data.orders.created_today, 12);
  assert.equal(full.data.exceptions?.overdue, 2);
  assert.equal(full.data.returns?.expected, 5);
  assert.equal(full.correlationId, 'corr-dash-1');

  const partial = decodeRoleDashboard(
    validBody({ scope: 'GRANTED', exceptions: null, returns: null })
  );
  assert.ok(partial);
  assert.equal(partial.data.scope, 'GRANTED');
  assert.equal(partial.data.exceptions, null);
  assert.equal(partial.data.returns, null);
});

test('AC-DASH-01-10: decodeRoleDashboard fails closed on off-contract shapes and invariant violations', () => {
  const base = validBody();

  // Extra top-level, data, meta or section keys
  assert.equal(decodeRoleDashboard({ ...base, extra: 1 }), null);
  assert.equal(decodeRoleDashboard(validBody({ extra: 1 })), null);
  assert.equal(decodeRoleDashboard({ ...base, meta: { ...base.meta, extra: 'x' } }), null);
  assert.equal(
    decodeRoleDashboard(
      validBody({
        orders: {
          created_today: 1,
          created_last_7_days: 1,
          created_by_day: [0, 0, 0, 0, 0, 0, 1],
          x: 0,
        },
      })
    ),
    null
  );

  // Time zone, scope and date/clock consistency (D2)
  assert.equal(decodeRoleDashboard(validBody({ time_zone: 'UTC' })), null);
  assert.equal(decodeRoleDashboard(validBody({ scope: 'TENANT' })), null);
  assert.equal(decodeRoleDashboard(validBody({ business_date: '2026-12-04' })), null);
  assert.equal(
    decodeRoleDashboard({
      ...base,
      meta: { correlation_id: 'c', evaluated_at: '2026-02-30T00:00:00Z' },
    }),
    null
  );
  assert.equal(
    decodeRoleDashboard({
      ...base,
      meta: { correlation_id: '   ', evaluated_at: base.meta.evaluated_at },
    }),
    null
  );

  // Numeric & subset invariants (D2, D8)
  assert.equal(
    decodeRoleDashboard(
      validBody({
        orders: {
          created_today: 10,
          created_last_7_days: 9,
          created_by_day: [0, 0, 0, 0, 0, 0, 10],
        },
      })
    ),
    null
  );
  assert.equal(
    decodeRoleDashboard(
      validBody({
        orders: {
          created_today: -1,
          created_last_7_days: 5,
          created_by_day: [6, 0, 0, 0, 0, 0, -1],
        },
      })
    ),
    null
  );
  assert.equal(
    decodeRoleDashboard(
      validBody({
        orders: {
          created_today: 1.5,
          created_last_7_days: 5,
          created_by_day: [3.5, 0, 0, 0, 0, 0, 1.5],
        },
      })
    ),
    null
  );
  assert.equal(
    decodeRoleDashboard(
      validBody({ exceptions: { open: 3, overdue: 2, due_soon: 2, opened_today: 0 } })
    ),
    null
  );
  assert.equal(
    decodeRoleDashboard(validBody({ returns: { expected: -1, received_today: 0 } })),
    null
  );
  // D21: seven daily counts ending with today and adding up to the seven-day count
  const orders = (created_by_day: unknown) =>
    validBody({ orders: { created_today: 12, created_last_7_days: 84, created_by_day } });
  assert.ok(decodeRoleDashboard(orders([10, 12, 9, 14, 11, 16, 12])));
  assert.equal(decodeRoleDashboard(orders([10, 12, 9, 14, 11, 12])), null);
  assert.equal(decodeRoleDashboard(orders([0, 10, 12, 9, 14, 11, 16, 12])), null);
  assert.equal(decodeRoleDashboard(orders([10, 12, 9, 14, 11, 12, 16])), null);
  assert.equal(decodeRoleDashboard(orders([10, 12, 9, 14, 11, 15, 12])), null);
  assert.equal(decodeRoleDashboard(orders([10, 12, 9, 14, 11, 16, '12'])), null);
  assert.equal(decodeRoleDashboard(orders(null)), null);
  assert.equal(
    decodeRoleDashboard(validBody({ orders: { created_today: 12, created_last_7_days: 84 } })),
    null
  );
  // Missing optional sections must be null, never undefined
  assert.equal(decodeRoleDashboard(validBody({ exceptions: undefined })), null);
});

test('AC-DASH-01-09: isQuietDay checks only authorized non-null sections', () => {
  const quietAll = decodeRoleDashboard(
    validBody({
      orders: { created_today: 0, created_last_7_days: 0, created_by_day: [0, 0, 0, 0, 0, 0, 0] },
      exceptions: { open: 0, overdue: 0, due_soon: 0, opened_today: 0 },
      returns: { expected: 0, received_today: 0 },
    })
  )!;
  assert.equal(isQuietDay(quietAll.data), true);

  const quietOrdersOnly = decodeRoleDashboard(
    validBody({
      orders: { created_today: 0, created_last_7_days: 0, created_by_day: [0, 0, 0, 0, 0, 0, 0] },
      exceptions: null,
      returns: null,
    })
  )!;
  assert.equal(isQuietDay(quietOrdersOnly.data), true);

  const activeException = decodeRoleDashboard(
    validBody({
      orders: { created_today: 0, created_last_7_days: 0, created_by_day: [0, 0, 0, 0, 0, 0, 0] },
      exceptions: { open: 0, overdue: 0, due_soon: 0, opened_today: 1 },
      returns: null,
    })
  )!;
  assert.equal(isQuietDay(activeException.data), false);

  const activeReturn = decodeRoleDashboard(
    validBody({
      orders: { created_today: 0, created_last_7_days: 0, created_by_day: [0, 0, 0, 0, 0, 0, 0] },
      exceptions: null,
      returns: { expected: 1, received_today: 0 },
    })
  )!;
  assert.equal(isQuietDay(activeReturn.data), false);
});

test('AC-DASH-01-10 & AC-DASH-01-11: fetchRoleDashboard sends Bearer GET no-store, calls onStatus early and maps failures without server text', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const seen: { url: string; method?: string; cache?: string; auth?: string }[] = [];
    let statusSeen = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.push({
        url: String(input),
        method: init?.method,
        cache: init?.cache,
        auth: headers.get('authorization') ?? undefined,
      });
      return new Response(JSON.stringify(validBody()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const payload = await fetchRoleDashboard(
      'tok-1',
      (s) => {
        statusSeen = s;
      },
      new AbortController().signal
    );
    assert.equal(statusSeen, 200);
    assert.equal(payload.data.orders.created_today, 12);
    assert.equal(seen[0]?.url, buildRoleDashboardUrl());
    assert.equal(seen[0]?.method, 'GET');
    assert.equal(seen[0]?.cache, 'no-store');
    assert.equal(seen[0]?.auth, 'Bearer tok-1');

    // 401 fires onStatus immediately and maps to 'expired'
    let expiredStatus = 0;
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: { code: 'SESSION_INVALID', message: 'SECRET_SERVER_TEXT' },
          meta: { correlation_id: 'corr-401' },
        }),
        { status: 401 }
      )) as typeof fetch;

    await assert.rejects(
      fetchRoleDashboard(
        'tok-1',
        (s) => {
          expiredStatus = s;
        },
        new AbortController().signal
      ),
      (err: unknown) =>
        err instanceof RoleDashboardError &&
        err.kind === 'expired' &&
        err.correlationId === 'corr-401' &&
        !err.message.includes('SECRET_SERVER_TEXT')
    );
    assert.equal(expiredStatus, 401);

    // 403, 503, 500 and off-contract 200 map cleanly
    assert.equal(failureOf(403, 'c1').kind, 'forbidden');
    assert.equal(failureOf(503, 'c2').kind, 'busy');
    assert.equal(failureOf(500, 'c3').kind, 'unavailable');

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ data: { wrong: true }, meta: { correlation_id: 'corr-bad' } }),
        {
          status: 200,
        }
      )) as typeof fetch;
    await assert.rejects(
      fetchRoleDashboard('tok-1', () => {}, new AbortController().signal),
      (err: unknown) =>
        err instanceof RoleDashboardError &&
        err.kind === 'unavailable' &&
        err.correlationId === 'corr-bad'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
