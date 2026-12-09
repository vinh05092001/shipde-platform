import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { RoutingPolicyVersion } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { toWeights } from '../recommendation-weights/recommendation-weights.service';
import { EDIT_PERMISSION, type WeightsActor } from '../recommendation-weights/weights-access';
import { parseWeightsBody } from '../recommendation-weights/weights-body-parser';
import type { QuotedOption } from './carrier-quote-client';
import { compareQuotes } from './quote-comparison';
import type { AccountQuoteResult } from './quote-fanout';
import { decideRoute } from './routing-decision';
import { routingPolicyInput } from './routing-policy-input';
import { RoutingPolicyService } from './routing-policy.service';
import {
  balancedWeights,
  readRoutingSettings,
  routeStrategy,
  toPolicy,
  weightsUsed,
} from './routing-settings';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const valid = { expected_version: 0, enabled: true, strategy: 'FASTEST' };

function failure(fn: () => unknown): CanonicalApiException | undefined {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err;
  }
  return undefined;
}

function fieldOf(body: unknown): string | undefined {
  const err = failure(() => routingPolicyInput(body));
  if (!err) return undefined;
  assert.equal(err.getStatus(), 400);
  assert.equal(err.code, 'VALIDATION_ERROR');
  assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
  return err.fields?.[0]?.field;
}

test('AC-SEL-03-11 rejects each invalid policy save body by field name without echoing values', () => {
  const cases: [unknown, string][] = [
    [{ ...valid, merchant_id: 'SECRET-MARKER' }, 'merchant_id'],
    [JSON.parse('{"__proto__":{"x":1},"expected_version":0,"enabled":true}'), '__proto__'],
    [{ ...valid, '': 1 }, ''],
    [{ ...valid, enabled: 'SECRET-MARKER' }, 'enabled'],
    [{ ...valid, enabled: 1 }, 'enabled'],
    [{ ...valid, strategy: 'SECRET-MARKER' }, 'strategy'],
    [{ ...valid, strategy: null }, 'strategy'],
    [{ ...valid, expected_version: -1 }, 'expected_version'],
    [{ ...valid, expected_version: 1.5 }, 'expected_version'],
    [{ enabled: true, strategy: 'FASTEST' }, 'expected_version'],
    [[valid], 'body'],
    [null, 'body'],
  ];
  for (const [body, field] of cases) assert.equal(fieldOf(body), field, field);
  // The shared SEL-02 reader turns a fractional literal JSON.parse would round into NaN.
  const raw = parseWeightsBody(
    'application/json',
    Buffer.from('{"expected_version":1.0,"enabled":false,"strategy":"CHEAPEST"}')
  );
  assert.equal(fieldOf(raw), 'expected_version');
  assert.deepEqual(routingPolicyInput({ ...valid, expected_version: 4 }), {
    expected_version: 4,
    enabled: true,
    strategy: 'FASTEST',
  });
});

const NOW = new Date('2026-12-04T03:00:00Z');
const row = (version: number, enabled: boolean, strategy: string): RoutingPolicyVersion => ({
  id: randomUUID(),
  merchant_id: 'm1',
  version,
  enabled,
  strategy,
  created_by: 'u1',
  created_at: NOW,
});

test('AC-SEL-03-12 default and stored policies; a save writes the next version with a masked audit', async () => {
  assert.deepEqual(toPolicy(null), {
    id: null,
    version: 0,
    source: 'DEFAULT',
    enabled: false,
    strategy: 'BALANCED',
    created_by: null,
    created_at: null,
  });
  const stored = row(3, true, 'CHEAPEST');
  assert.deepEqual(toPolicy(stored), {
    id: stored.id,
    version: 3,
    source: 'SHOP',
    enabled: true,
    strategy: 'CHEAPEST',
    created_by: 'u1',
    created_at: NOW.toISOString(),
  });

  let latest: number | null = null;
  const created: Record<string, unknown>[] = [];
  const audits: { action: string; new_value: Record<string, unknown>; reason: string | null }[] =
    [];
  const tx = {
    productCapability: capabilities,
    $queryRaw: async () => [],
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        is_revoked: false,
        expires_at: new Date(Date.now() + 86_400_000),
        last_active_at: new Date(),
      }),
    },
    user: { findFirst: async () => ({ status: 'active' }) },
    routingPolicyVersion: {
      findFirst: async () => (latest === null ? null : { version: latest }),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        latest = data.version as number;
        return { ...data, id: randomUUID(), created_at: NOW };
      },
    },
    auditLog: { create: async ({ data }: { data: (typeof audits)[number] }) => audits.push(data) },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = { lockAndAuthorizeActor: async () => ({ permSet: new Set([EDIT_PERMISSION]) }) };
  const service = new RoutingPolicyService(db as never, rbac as never);
  const actor: WeightsActor = { userId: 'u1', merchantId: 'm1', sessionId: 's1' };
  const uuid = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';

  const first = await service.save(
    actor,
    { expected_version: 0, enabled: true, strategy: 'FASTEST' },
    '0912345678'
  );
  assert.deepEqual(
    [first.version, first.source, first.enabled, first.strategy],
    [1, 'SHOP', true, 'FASTEST']
  );
  await service.save(actor, { expected_version: 1, enabled: false, strategy: 'BALANCED' }, uuid);
  const stale = await service
    .save(actor, { expected_version: 1, enabled: true, strategy: 'CHEAPEST' }, uuid)
    .then(() => null)
    .catch((err: unknown) => err);
  assert.ok(stale instanceof CanonicalApiException);
  assert.deepEqual([stale.getStatus(), stale.code], [409, 'CONFLICT']);
  assert.equal(created.length, 2, 'a stale save writes nothing');
  assert.equal(audits.length, 2);
  const [phone, server] = audits;
  assert.equal(phone.action, 'routing_policy.version_saved');
  assert.doesNotMatch(JSON.stringify(phone), /0912345678/);
  assert.equal(phone.new_value.correlation_id, null);
  assert.deepEqual(
    [server.new_value.previous_version, server.new_value.version, server.new_value.enabled],
    [1, 2, false]
  );
  assert.equal(server.reason, `correlation_id:${uuid}`);
  // FEAT-ADM-06 D4: without AUTO_ROUTING the policy can be saved off, never on.
  capabilities.disable('AUTO_ROUTING');
  try {
    const refused = await service
      .save({ ...actor }, { expected_version: 2, enabled: true, strategy: 'CHEAPEST' }, uuid)
      .then(() => null)
      .catch((err: unknown) => err);
    assert.ok(refused instanceof CanonicalApiException);
    assert.deepEqual([refused.getStatus(), refused.code], [403, 'CAPABILITY_DISABLED']);
    assert.equal(created.length, 2, 'a refused save writes nothing');
    const off = await service.save(
      { ...actor },
      { expected_version: 2, enabled: false, strategy: 'CHEAPEST' },
      uuid
    );
    assert.equal(off.version, 3);
  } finally {
    capabilities.reset();
  }
});

test('AC-SEL-03-13 without a strategy only an enabled shop policy routes; a given strategy wins', async () => {
  const enabled = toPolicy(row(2, true, 'FASTEST'));
  assert.deepEqual(routeStrategy(null, enabled), {
    strategy: 'FASTEST',
    policy: { source: 'SHOP', version: 2 },
  });
  assert.deepEqual(routeStrategy('CHEAPEST', enabled), {
    strategy: 'CHEAPEST',
    policy: { source: 'REQUEST', version: null },
  });
  assert.deepEqual(routeStrategy('BALANCED', toPolicy(null)).policy, {
    source: 'REQUEST',
    version: null,
  });
  for (const policy of [toPolicy(null), toPolicy(row(3, false, 'FASTEST'))]) {
    const err = failure(() => routeStrategy(null, policy));
    assert.ok(err);
    assert.deepEqual([err.getStatus(), err.code], [409, 'AUTO_ROUTING_DISABLED']);
    assert.deepEqual(
      err.fields?.map((f) => f.field),
      ['strategy']
    );
  }
  // The settings are the shop's latest policy and weights versions, scoped to its tenant.
  const where: unknown[] = [];
  const tx = {
    productCapability: capabilities,
    routingPolicyVersion: {
      findFirst: async (args: { where: unknown }) => (
        where.push(args.where), row(5, true, 'CHEAPEST')
      ),
    },
    recommendationWeightVersion: {
      findFirst: async (args: { where: unknown }) => (where.push(args.where), null),
    },
  };
  const settings = await readRoutingSettings(tx as never, 'm1');
  assert.deepEqual([settings.policy.version, settings.weights.version], [5, 0]);
  assert.deepEqual(where, [{ merchant_id: 'm1' }, { merchant_id: 'm1' }]);
});

const answer = (options: QuotedOption[]): AccountQuoteResult => ({
  carrier_account_id: randomUUID(),
  carrier_code: 'GHN',
  availability: 'AVAILABLE',
  reason_code: null,
  latency_ms: 10,
  options,
});
// CHEAP: 20k in 5 days; QUICK: 40k in 1 day; MID: 30k in 3 days.
const answers = [
  answer([
    {
      service_code: 'CHEAP',
      total_fee_vnd: 20000,
      sla_days: { min_days: 4, max_days: 5 },
      expires_at: null,
    },
    {
      service_code: 'QUICK',
      total_fee_vnd: 40000,
      sla_days: { min_days: 1, max_days: 1 },
      expires_at: null,
    },
    {
      service_code: 'MID',
      total_fee_vnd: 32000,
      sla_days: { min_days: 3, max_days: 3 },
      expires_at: null,
    },
  ]),
];
const profile = (cost_weight: number, speed_weight: number, reliability_weight: number) =>
  toWeights({
    id: randomUUID(),
    merchant_id: 'm1',
    version: 7,
    cost_weight,
    speed_weight,
    reliability_weight,
    created_by: 'u1',
    created_at: NOW,
  });
function balanced(weights: ReturnType<typeof toWeights>) {
  const { options } = compareQuotes(answers, NOW.getTime(), balancedWeights(weights));
  const d = decideRoute(options, 'BALANCED', null);
  return { pick: d.selected?.service_code, scores: options.map((o) => o.balanced_score) };
}

test('AC-SEL-03-14 BALANCED follows the shop weights; reliability is reported, not applied', () => {
  assert.equal(balanced(profile(90, 10, 0)).pick, 'CHEAP');
  assert.equal(balanced(profile(10, 90, 0)).pick, 'QUICK');
  // 50/50 is exactly SEL-01's fixed score; reliability-only falls back to it.
  const sel01 = compareQuotes(answers, NOW.getTime()).options.map((o) => o.balanced_score);
  assert.deepEqual(balanced(profile(50, 50, 0)).scores, sel01);
  assert.deepEqual(balanced(profile(0, 0, 100)).scores, sel01);
  // Renormalised: 40/20/40 scores like 2:1 cost to speed.
  assert.deepEqual(balanced(profile(40, 20, 40)).scores, balanced(profile(66, 33, 1)).scores);
  const used = weightsUsed(profile(40, 20, 40));
  assert.deepEqual(
    [used.version, used.source, used.reliability_weight, used.reliability_applied],
    [7, 'SHOP', 40, false]
  );
  assert.deepEqual(weightsUsed(toWeights(null)), {
    id: null,
    version: 0,
    source: 'DEFAULT',
    cost_weight: 50,
    speed_weight: 30,
    reliability_weight: 20,
    reliability_applied: false,
  });
});
