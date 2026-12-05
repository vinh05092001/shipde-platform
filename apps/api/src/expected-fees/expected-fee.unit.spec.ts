import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import {
  chargeableWeight,
  pickTier,
  routeType,
  vietnamDate,
  volumetricGrams,
  type TierRow,
} from './expected-fee-calc';
import { registerExpectedFeeBodyGuard } from './expected-fee-body-guard';
import { ExpectedFeeService } from './expected-fee.service';
import { expectedFeeView, type FeeShipmentRow, type RateCardRow } from './expected-fee-view';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SHIPMENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const CARD = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const NOW = new Date('2026-12-03T10:00:00Z');
const AUDIT = 'reconciliation:run_review_audit';
const RATES = 'reconciliation:view_contract_rates';

const tier = (from: number, to: number, base: bigint, step = 0n, stepG = 0): TierRow => ({
  weight_from_g: from,
  weight_to_g: to,
  base_fee: base,
  step_fee: step,
  step_weight_g: stepG,
});
const TIERS = [
  tier(0, 500, 16_500n),
  tier(500, 3000, 22_000n),
  tier(3000, 50_000, 30_000n, 2_500n, 500),
];
const card: RateCardRow = {
  id: CARD,
  version: 2,
  effective_from: new Date('2026-11-01T00:00:00Z'),
  effective_to: null,
  volumetric_divisor: 5000,
};
const shipment: FeeShipmentRow = {
  id: SHIPMENT,
  carrier_code: 'GHN',
  tracking_code: 'GHN123',
  charged_weight_g: null,
  declared_weight_g: 1200,
  dimensions: null,
};

test('AC-AUD-01-01 a tier covers (from, to]; steps count every started step above from', () => {
  const at = (g: number) => {
    const pick = pickTier(TIERS, g);
    assert.ok(pick.ok, String(g));
    return [pick.amount, pick.steps];
  };
  assert.deepEqual(at(1), [16_500, 0]);
  assert.deepEqual(at(500), [16_500, 0]);
  assert.deepEqual(at(501), [22_000, 0]);
  assert.deepEqual(at(3000), [22_000, 0]);
  assert.deepEqual(at(3001), [32_500, 1]);
  assert.deepEqual(at(3500), [32_500, 1]);
  assert.deepEqual(at(3501), [35_000, 2]);
  // Money above MAX_SAFE_INTEGER fails closed (non-retryable 500), never rounded.
  const huge = [tier(0, 5000, BigInt(Number.MAX_SAFE_INTEGER) + 1n)];
  assert.throws(
    () => pickTier(huge, 1000),
    (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 500 && !e.retryable
  );
});

test('AC-AUD-01-02 BR-AUD-04 carrier weight wins; else the larger of declared and volumetric', () => {
  const dims = { length: 30, width: 20, height: 20 };
  assert.equal(volumetricGrams(dims, 5000), 2400);
  assert.equal(volumetricGrams({ length: 1, width: 1, height: 1 }, 6000), 1);
  for (const bad of [[], 'x', { length: 30, width: 20 }, { length: 1.5, width: 1, height: 1 }])
    assert.equal(volumetricGrams(bad, 5000), 'INVALID');
  const w = (charged: number | null, declared: number, dimensions: unknown = dims) =>
    chargeableWeight({ charged_weight_g: charged, declared_weight_g: declared, dimensions }, 5000);
  assert.deepEqual([w(900, 1200).basis, w(900, 1200).chargeable_g], ['CARRIER_CHARGED', 900]);
  assert.deepEqual([w(null, 1200).basis, w(null, 1200).chargeable_g], ['VOLUMETRIC', 2400]);
  assert.deepEqual([w(null, 3000).basis, w(null, 3000).chargeable_g], ['SHOP_DECLARED', 3000]);
  assert.equal(w(null, 0, null).chargeable_g, null);
  assert.equal(w(0, 0, null).basis, null);
});

test('AC-AUD-01-03 route compares known provinces by code and others by bare folded name', () => {
  assert.equal(routeType('TP. Hồ Chí Minh', 'Ho Chi Minh'), 'INTRA_PROVINCE');
  assert.equal(routeType('Thành phố Hà Nội', 'hn'), 'INTRA_PROVINCE');
  assert.equal(routeType('Tỉnh Bình Dương', 'Bình Dương'), 'INTRA_PROVINCE');
  assert.equal(routeType('Hà Nội', 'Đà Nẵng'), 'INTER_PROVINCE');
  assert.equal(routeType('Hà Nội', 'Bình Dương'), 'INTER_PROVINCE');
  assert.equal(routeType(null, 'Hà Nội'), null);
  assert.equal(routeType('Hà Nội', '  '), null);
});

test('AC-AUD-01-01 a calculated result lists the base freight and the uncovered components', () => {
  const view = expectedFeeView({ shipment, cards: [card], route: 'INTER_PROVINCE', tiers: TIERS });
  assert.equal(view.status, 'CALCULATED');
  assert.equal(view.authoritative, false);
  assert.deepEqual(view.reasons, []);
  assert.equal(view.expected_total, 22_000);
  assert.deepEqual(view.components, [
    {
      code: 'BASE_FREIGHT',
      amount: 22_000,
      tier: {
        weight_from_g: 500,
        weight_to_g: 3000,
        base_fee: 22_000,
        step_fee: 0,
        step_weight_g: 0,
        steps: 0,
      },
    },
  ]);
  assert.ok(view.uncovered_components.includes('COD_FEE'));
  assert.equal(view.rate_card?.effective_from, '2026-11-01');
});

test('AC-AUD-01-04 missing or ambiguous inputs are never guessed around', () => {
  const run = (over: Partial<Parameters<typeof expectedFeeView>[0]>) => {
    const v = expectedFeeView({
      shipment,
      cards: [card],
      route: 'INTRA_PROVINCE',
      tiers: TIERS,
      ...over,
    });
    assert.equal(v.expected_total, null);
    assert.deepEqual(v.components, []);
    return [v.status, ...v.reasons];
  };
  assert.deepEqual(run({ cards: [] }), ['NO_RATE', 'NO_RATE_CARD']);
  assert.deepEqual(run({ cards: [card, { ...card, id: WH_A }] }), [
    'RATE_AMBIGUOUS',
    'RATE_CARD_OVERLAP',
  ]);
  assert.deepEqual(run({ route: null }), ['DATA_INCOMPLETE', 'ROUTE_UNRESOLVED']);
  assert.deepEqual(run({ shipment: { ...shipment, declared_weight_g: 0 } }), [
    'DATA_INCOMPLETE',
    'WEIGHT_MISSING',
  ]);
  assert.deepEqual(run({ tiers: [tier(0, 1000, 1n)] }), ['NO_RATE', 'NO_TIER']);
  assert.deepEqual(run({ tiers: [tier(0, 2000, 1n), tier(1000, 3000, 2n)] }), [
    'RATE_AMBIGUOUS',
    'TIER_OVERLAP',
  ]);
  assert.deepEqual(run({ tiers: [tier(0, 2000, 1n, 5n, 0)] }), ['RATE_AMBIGUOUS', 'TIER_INVALID']);
  assert.deepEqual(run({ tiers: [tier(0, 2000, -1n)] }), ['RATE_AMBIGUOUS', 'TIER_INVALID']);
});

/** One shop: an ACCOUNTANT granted WH_A; the shipment is stored at `wh`. */
function fixture(wh: string, permissions = [AUDIT, RATES]) {
  const audits: unknown[] = [];
  const cardWheres: unknown[] = [];
  const tierWheres: unknown[] = [];
  const userRow = { role: 'ACCOUNTANT', custom_role_id: null, merchant_id: SHOP, status: 'active' };
  Object.assign(userRow, { store_scopes: ['*'], warehouse_scopes: [WH_A] });
  // A2: no carrier account grant, so the approved path is skipped and the card result is shown.
  Object.assign(userRow, { carrier_account_scopes: [] });
  const userLookup = async ({ where }: { where: { merchant_id?: string } }) =>
    where.merchant_id === SHOP ? userRow : null;
  const rows = [
    { id: WH_A, code: 'HN-01', city: 'Hà Nội' },
    { id: WH_B, code: 'HCM-01', city: 'TP. Hồ Chí Minh' },
  ];
  type Where = { OR?: Array<{ id?: { in: string[] }; code?: { in: string[] } }>; id?: string };
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findUnique: userLookup, findFirst: userLookup },
    warehouse: {
      findMany: async ({ where }: { where: Where }) =>
        rows.filter((r) =>
          where.OR?.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code))
        ),
      findFirst: async ({ where }: { where: Where }) => rows.find((r) => r.id === where.id) ?? null,
    },
    branch: { findMany: async () => [] },
    shipment: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        where.id === SHIPMENT && where.merchant_id === SHOP
          ? {
              ...shipment,
              ...{ order_id: USER, carrier_account_id: CARD, branch_id: null },
              warehouse_id: wh,
              created_at: NOW,
            }
          : null,
    },
    order: { findFirst: async () => ({ recipient_province: 'Đà Nẵng' }) },
    rateCard: { findMany: async (args: unknown) => (cardWheres.push(args), [card]) },
    rateTier: { findMany: async (args: unknown) => (tierWheres.push(args), TIERS) },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = {
    extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) },
    auditLog: { create: async (args: unknown) => void audits.push(args) },
  };
  const rbac = { getActorPermissions: async () => permissions };
  const service = new ExpectedFeeService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  return { service, actor, audits, cardWheres, tierWheres };
}

async function status(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus();
  }
  return 200;
}

test('AC-AUD-01-05 a granted warehouse reads its fee; rate rows are pinned to the shop', async () => {
  const f = fixture('HN-01');
  const { view, evaluated_at } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(evaluated_at, NOW.toISOString());
  // D3: the card date is the shipment's Vietnam calendar date.
  assert.equal(vietnamDate(new Date('2026-11-30T16:59:59Z')), '2026-11-30');
  assert.equal(vietnamDate(new Date('2026-11-30T17:00:00Z')), '2026-12-01');
  assert.equal(view.route_type, 'INTER_PROVINCE');
  assert.equal(view.expected_total, 22_000);
  assert.equal(view.rate_version_status, 'NOT_GRANTED');
  const cardArgs = f.cardWheres[0] as { where: Record<string, unknown> };
  assert.equal(cardArgs.where.merchant_id, SHOP);
  assert.equal(cardArgs.where.carrier_account_id, CARD);
  assert.deepEqual(cardArgs.where.effective_from, { lte: new Date('2026-12-03T00:00:00Z') });
  const tierArgs = f.tierWheres[0] as { where: Record<string, unknown> };
  assert.deepEqual(tierArgs.where.rate_card, { merchant_id: SHOP });
  assert.equal(tierArgs.where.route_type, 'INTER_PROVINCE');
});

test('AC-AUD-01-05 another warehouse, an unknown or a malformed id is the same audited 404', async () => {
  for (const [wh, id] of [
    [WH_B, SHIPMENT],
    [WH_A, WH_B],
    [WH_A, 'invalid'],
  ]) {
    const f = fixture(wh);
    // A client correlation id may be a phone number: only a UUID reaches the audit row.
    assert.equal(await status(f.service.read(f.actor, id, '0912345678')), 404);
    assert.equal(f.audits.length, 1);
    const row = f.audits[0] as { data: { new_value: unknown } };
    assert.deepEqual(row.data.new_value, { correlation_id: null });
    assert.equal(f.cardWheres.length, 0);
  }
});

test('AC-AUD-01-06 either missing permission is refused before any lookup', async () => {
  for (const perms of [
    ['reconciliation:run_review_audit'],
    ['reconciliation:view_contract_rates'],
  ]) {
    const f = fixture(WH_A, perms);
    assert.equal(await status(f.service.read(f.actor, SHIPMENT, 'c1')), 403);
    assert.equal(f.audits.length, 0);
  }
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

test('AC-AUD-01-06 the first middleware rewrites an undecodable expected-fee id', () => {
  const chain: unknown[][] = [];
  const app = {
    set: () => undefined,
    use: (...args: unknown[]) => void chain.push(args),
    useBodyParser: () => undefined,
  };
  applyBodyParsers(app as never, 1024);
  const first = chain[0][0] as Middleware;
  const req = { method: 'GET', url: '/api/v1/shipments/%FF/expected-fee?x=1', headers: {} };
  first(req, {}, () => undefined);
  assert.equal(req.url, '/api/v1/shipments/invalid/expected-fee?x=1');
});

test('AC-AUD-01-06 the expected-fee GET refuses a body without reading it', () => {
  const ok = `/api/v1/shipments/${SHIPMENT}/expected-fee`;
  const run = (url: string, headers: Record<string, string> = {}) => {
    let status = 0;
    let passed = false;
    const app = {
      use: (fn: Middleware) =>
        fn(
          { method: 'GET', url, headers, resume: () => undefined },
          { writeHead: (s: number) => void (status = s), end: () => undefined },
          () => (passed = true)
        ),
    };
    registerExpectedFeeBodyGuard(app);
    return passed ? 0 : status;
  };
  assert.equal(run(ok), 0);
  assert.equal(run(ok, { 'content-length': '00' }), 0);
  assert.equal(run(ok, { 'content-length': '2' }), 400);
  assert.equal(run(`${ok}/`, { 'transfer-encoding': 'chunked' }), 400);
  assert.equal(run(`/api/v1/shipments/${SHIPMENT}/tracking`, { 'content-length': '2' }), 0);
});
