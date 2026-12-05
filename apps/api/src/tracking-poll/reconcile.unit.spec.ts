import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { EXPEDITE_COOLDOWN_MS } from './poll-store';
import { RECONCILE_AUDIT_ACTION, TrackingReconcileService } from './reconcile.service';
import type { TrackingPoller } from './tracking-poller';

const SHOP = '7d0f5c1e-2b4a-4c8e-9f3d-1a2b3c4d5e6f';
const ACTOR = { userId: '11111111-2222-4333-8444-555555555555', sessionId: SHOP };
const CORRELATION = '22222222-3333-4444-8555-666666666666';

type World = {
  session?: boolean;
  role?: string;
  userShop?: string | null;
  shop?: boolean;
  polling?: boolean;
};

function harness(world: World = {}) {
  const log: string[] = [];
  const sql: { text: string; values: unknown[] }[] = [];
  const audits: Record<string, unknown>[] = [];
  const runs: unknown[] = [];
  const tx = {
    $queryRaw: async () => {
      log.push('lock-user');
      return [];
    },
    deviceSession: {
      findFirst: async () => (world.session === false ? null : { id: ACTOR.sessionId }),
    },
    user: {
      findUnique: async () => {
        log.push('authorize');
        return {
          role: world.role ?? 'PLATFORM_ADMIN',
          status: 'ACTIVE',
          merchant_id: world.userShop ?? null,
        };
      },
    },
    merchant: {
      findUnique: async () => {
        log.push('shop');
        return world.shop === false ? null : { id: SHOP };
      },
    },
    $executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      log.push('expedite');
      sql.push({ text: strings.join('?'), values });
      return 3;
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        log.push('audit');
        audits.push(data);
      },
    },
  };
  const db = {
    $transaction: async (fn: (t: typeof tx) => Promise<unknown>, opts: unknown) => {
      log.push(`tx:${JSON.stringify(opts)}`);
      const out = await fn(tx);
      log.push('commit');
      return out;
    },
  } as unknown as PrismaService;
  const poller = {
    polling: world.polling ?? true,
    run: async (options: unknown) => {
      log.push('run');
      runs.push(options);
      return {
        runId: CORRELATION,
        seeded: 1,
        claimed: 4,
        stored: 7,
        unmapped: 1,
        lost: 0,
        outcomes: { SUCCEEDED: 3, DEFERRED: 1 },
      };
    },
  } as unknown as TrackingPoller;
  const service = new TrackingReconcileService(db, poller);
  const call = (...args: unknown[]) =>
    service.reconcile(ACTOR, {
      merchantId: args.length ? args[0] : SHOP,
      correlationId: CORRELATION,
    });
  return { log, sql, audits, runs, call };
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (e) {
    assert.ok(e instanceof HttpException);
    return `${e.getStatus()} ${(e.getResponse() as { error: { code: string } }).error.code}`;
  }
  return 'no error';
}

test('AC-TRK-02-11 an operator reconciles one shop: pull forward and audit commit before the run', async () => {
  const h = harness();
  const result = await h.call(SHOP.toUpperCase());
  assert.deepEqual(h.log, [
    'tx:{"isolationLevel":"ReadCommitted"}',
    'lock-user',
    'authorize',
    'shop',
    'expedite',
    'audit',
    'commit',
    'run',
  ]);
  assert.deepEqual(h.runs, [{ merchantId: SHOP }]);
  assert.deepEqual(h.audits, [
    {
      merchant_id: SHOP,
      user_id: ACTOR.userId,
      actor: ACTOR.userId,
      action: RECONCILE_AUDIT_ACTION,
      entity_type: 'Merchant',
      entity_id: SHOP,
      new_value: { expedited: 3 },
      reason: `correlation_id:${CORRELATION}`,
    },
  ]);
  assert.deepEqual(result, {
    merchant_id: SHOP,
    run_id: CORRELATION,
    expedited: 3,
    seeded: 1,
    claimed: 4,
    stored: 7,
    unmapped: 1,
    lost: 0,
    outcomes: { SUCCEEDED: 3, DEFERRED: 1 },
  });
});

test('AC-TRK-02-12 only an active platform operator; the shop id is checked after authorization', async () => {
  const cases: [World, unknown, string][] = [
    [{ session: false }, SHOP, '401 SESSION_INVALID'],
    [{ role: 'SHOP_OWNER', userShop: SHOP }, SHOP, '403 FORBIDDEN'],
    [{ userShop: SHOP }, SHOP, '403 FORBIDDEN'],
    [{ role: 'SHOP_OWNER', userShop: SHOP }, 'invalid', '403 FORBIDDEN'],
    [{}, 'invalid', '404 SHOP_NOT_FOUND'],
    [{}, ['x'], '404 SHOP_NOT_FOUND'],
    [{}, undefined, '404 SHOP_NOT_FOUND'],
    [{ shop: false }, SHOP, '404 SHOP_NOT_FOUND'],
  ];
  for (const [world, id, expected] of cases) {
    const h = harness(world);
    assert.equal(await failure(h.call(id)), expected, JSON.stringify([world, id]));
    assert.equal(h.log.includes('expedite'), false);
    assert.equal(h.audits.length, 0);
    assert.equal(h.runs.length, 0);
    if (expected !== '401 SESSION_INVALID') assert.ok(h.log.includes('authorize'));
  }
});

test('AC-TRK-02-13 no source: 409 with no write; the pull-forward spares backoff, leases, FINAL and recent polls', async () => {
  const off = harness({ polling: false });
  assert.equal(await failure(off.call()), '409 TRACKING_POLL_UNAVAILABLE');
  assert.equal(off.log.includes('expedite'), false);
  assert.equal(off.audits.length, 0);
  assert.equal(off.runs.length, 0);

  const h = harness();
  await h.call();
  const [{ text, values }] = h.sql;
  const flat = text.replace(/\s+/g, ' ');
  assert.match(flat, /UPDATE tracking_poll_states AS t SET next_poll_at = now\(\)/);
  assert.match(flat, /s\.merchant_id = \?::uuid/);
  assert.match(flat, /\(t\.last_outcome IS NULL OR t\.last_outcome = 'SUCCEEDED'\)/);
  assert.match(flat, /t\.claim_token IS NULL AND t\.next_poll_at > now\(\)/);
  assert.match(flat, /t\.last_polled_at <= now\(\) - \?::int \* interval '1 millisecond'/);
  assert.deepEqual(values, [SHOP, EXPEDITE_COOLDOWN_MS]);
  assert.equal(EXPEDITE_COOLDOWN_MS, 5 * 60_000);
});
