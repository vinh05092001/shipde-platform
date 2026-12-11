import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { loadAccountPeriods, promoteStatement } from '@/features/carrier-statements/promotion-api';
import type { SessionOwner } from '@/features/claim-policies/session-request';

// FEAT-IMP-04 Slice B3: period list & promotion HTTP behavior, strict identity, errors, zero auto-retry.
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const IMPORT_ID = '22222222-2222-4222-8222-222222222222';
const PERIOD_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_PERIOD = '77777777-7777-4777-8777-777777777777';
const BATCH_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const OWNER: SessionOwner = { token: 'tok-live', merchantId: 'shop-1' };

const realFetch = globalThis.fetch;
const realWindow = (globalThis as { window?: unknown }).window;

function installWindow(owner: SessionOwner | null) {
  const store = new Map<string, string>();
  if (owner) {
    store.set('shipde_session_ref', owner.token);
    store.set('shipde_merchant', JSON.stringify({ id: owner.merchantId }));
  }
  const listeners = new Map<string, Set<(event: Event) => void>>();
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
    addEventListener: (type: string, fn: (event: Event) => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: (event: Event) => void) => {
      listeners.get(type)?.delete(fn);
    },
  };
  return store;
}

const VALID_PROMOTION = {
  import_id: IMPORT_ID,
  revision: 2,
  period_id: PERIOD_ID,
  raw_source_file_id: null,
  promoted_by: ACTOR_ID,
  promoted_at: '2026-12-06T04:00:00.000Z',
  batches: [
    {
      settlement_batch_id: BATCH_ID,
      external_batch_ref: 'LOT-01',
      line_count: 2,
      carrier_reported_amount_vnd: 250_000,
      outcome: 'CREATED',
      superseded_import_id: null,
    },
  ],
};

afterEach(() => {
  globalThis.fetch = realFetch;
  (globalThis as { window?: unknown }).window = realWindow;
});

test('AC-IMP-04-26/27: promoteStatement sends exact {period_id}, handles 201 created and 200 duplicate replay without auto-retry', async () => {
  installWindow(OWNER);
  const calls: { url: string; method?: string; body?: string; auth?: string }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      method: init?.method,
      body: typeof init?.body === 'string' ? init.body : undefined,
      auth: (init?.headers as Record<string, string>)?.Authorization,
    });
    const status = calls.length === 1 ? 201 : 200;
    return new Response(
      JSON.stringify({ data: VALID_PROMOTION, meta: { correlation_id: `corr-${status}` } }),
      { status, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const target = { importId: IMPORT_ID, revision: 2, periodId: PERIOD_ID.toUpperCase() };
  const first = await promoteStatement(OWNER, target, new AbortController().signal);
  assert.equal(first.kind, 'promoted');
  assert.equal(first.replay, false);
  assert.equal(first.correlationId, 'corr-201');
  assert.equal(calls.length, 1);
  assert.match(
    calls[0].url,
    new RegExp(`/api/v1/carrier-statements/imports/${IMPORT_ID}/promotion$`)
  );
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].auth, 'Bearer tok-live');
  assert.equal(calls[0].body, JSON.stringify({ period_id: PERIOD_ID }));

  const replay = await promoteStatement(OWNER, target, new AbortController().signal);
  assert.equal(replay.kind, 'promoted');
  assert.equal(replay.replay, true);
  assert.equal(replay.correlationId, 'corr-200');
  assert.equal(calls.length, 2);
});

test('AC-IMP-04-28: promoteStatement classifies every A3 conflict/error code, wrong identity, and transport failure with exactly one request (no auto-retry)', async () => {
  installWindow(OWNER);
  const target = { importId: IMPORT_ID, revision: 2, periodId: PERIOD_ID };

  const cases: {
    status: number;
    body: unknown;
    expectedKind: string;
    expectedConflict?: string;
    expectedFields?: string[];
  }[] = [
    {
      status: 409,
      body: {
        error: { code: 'PERIOD_CLOSED', message: 'SERVER_SECRET' },
        meta: { correlation_id: 'c1' },
      },
      expectedKind: 'conflict',
      expectedConflict: 'PERIOD_CLOSED',
    },
    {
      status: 409,
      body: {
        error: { code: 'ALREADY_PROMOTED', message: 'SERVER_SECRET' },
        meta: { correlation_id: 'c2' },
      },
      expectedKind: 'conflict',
      expectedConflict: 'ALREADY_PROMOTED',
    },
    {
      status: 409,
      body: {
        error: { code: 'IMPORT_NOT_STAGED', message: 'SERVER_SECRET' },
        meta: { correlation_id: 'c3' },
      },
      expectedKind: 'conflict',
      expectedConflict: 'IMPORT_NOT_STAGED',
    },
    {
      status: 409,
      body: {
        error: { code: 'REVISION_SUPERSEDED', message: 'SERVER_SECRET' },
        meta: { correlation_id: 'c4' },
      },
      expectedKind: 'conflict',
      expectedConflict: 'REVISION_SUPERSEDED',
    },
    {
      status: 409,
      body: {
        error: { code: 'BATCH_EXISTS', message: 'SERVER_SECRET' },
        meta: { correlation_id: 'c5' },
      },
      expectedKind: 'conflict',
      expectedConflict: 'BATCH_EXISTS',
    },
    {
      status: 409,
      body: {
        error: { code: 'BATCH_IN_OTHER_PERIOD', message: 'SERVER_SECRET' },
        meta: { correlation_id: 'c6' },
      },
      expectedKind: 'conflict',
      expectedConflict: 'BATCH_IN_OTHER_PERIOD',
    },
    {
      status: 409,
      body: {
        error: { code: 'BATCH_NET_NEGATIVE', message: 'SERVER_SECRET' },
        meta: { correlation_id: 'c7' },
      },
      expectedKind: 'conflict',
      expectedConflict: 'BATCH_NET_NEGATIVE',
    },
    {
      status: 409,
      body: {
        error: { code: 'CONFLICT', message: 'SERVER_SECRET', retryable: true },
        meta: { correlation_id: 'c8' },
      },
      expectedKind: 'unknown',
    },
    {
      status: 400,
      body: {
        error: {
          code: 'VALIDATION_ERROR',
          fields: [{ field: 'period_id', code: 'NOT_FOUND', message: 'SERVER_SECRET' }],
        },
        meta: { correlation_id: 'c9' },
      },
      expectedKind: 'invalid',
      expectedFields: ['period_id:NOT_FOUND'],
    },
    {
      status: 401,
      body: { error: { code: 'SESSION_INVALID' }, meta: { correlation_id: 'c10' } },
      expectedKind: 'session',
    },
    {
      status: 403,
      body: { error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'c11' } },
      expectedKind: 'forbidden',
    },
    {
      status: 404,
      body: { error: { code: 'RESOURCE_NOT_FOUND' }, meta: { correlation_id: 'c12' } },
      expectedKind: 'not-found',
    },
    {
      status: 413,
      body: { error: { code: 'PAYLOAD_TOO_LARGE' }, meta: { correlation_id: 'c13' } },
      expectedKind: 'too-large',
    },
    {
      status: 503,
      body: { error: { code: 'INTERNAL_ERROR' }, meta: { correlation_id: 'c14' } },
      expectedKind: 'unknown',
    },
    {
      status: 201,
      body: {
        data: { ...VALID_PROMOTION, period_id: OTHER_PERIOD },
        meta: { correlation_id: 'c15' },
      },
      expectedKind: 'identity-mismatch',
    },
  ];

  for (const item of cases) {
    let count = 0;
    globalThis.fetch = (async () => {
      count += 1;
      return new Response(JSON.stringify(item.body), {
        status: item.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const outcome = await promoteStatement(OWNER, target, new AbortController().signal);
    assert.equal(count, 1, `must not auto-retry for ${item.expectedKind}`);
    assert.equal(outcome.kind, item.expectedKind, JSON.stringify(item));
    if (item.expectedConflict && outcome.kind === 'conflict') {
      assert.equal(outcome.conflictCode, item.expectedConflict);
    }
    if (item.expectedFields && outcome.kind === 'invalid') {
      assert.deepEqual(outcome.fields, item.expectedFields);
    }
  }

  // Transport error -> unknown, exactly 1 fetch attempt
  let netCalls = 0;
  globalThis.fetch = (async () => {
    netCalls += 1;
    throw new TypeError('network down');
  }) as typeof fetch;
  const netOutcome = await promoteStatement(OWNER, target, new AbortController().signal);
  assert.equal(netCalls, 1);
  assert.equal(netOutcome.kind, 'unknown');
});

test('AC-IMP-04-28: replaced session sends nothing for both period reads and promotion', async () => {
  const store = installWindow(OWNER);
  store.set('shipde_session_ref', 'other-tab-token');
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  const periods = await loadAccountPeriods(OWNER, ACCOUNT, 1, new AbortController().signal);
  const promo = await promoteStatement(
    OWNER,
    { importId: IMPORT_ID, revision: 2, periodId: PERIOD_ID },
    new AbortController().signal
  );
  assert.equal(periods.kind, 'replaced');
  assert.equal(promo.kind, 'replaced');
  assert.equal(fetchCalls, 0);
});
