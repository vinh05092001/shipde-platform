import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import type { RateVersion } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readApprovedVersion } from './expected-fee-approved';
import { approvedFeeView, feeViewWith } from './expected-fee-approved-view';
import type { FeeInputs, FeeShipmentRow, RateCardRow } from './expected-fee-view';

const SHOP = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const USER = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const ACCOUNT = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
const ORDER = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
const VERSION = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
const SHIPMENT = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';

/** FEAT-RATE-02 GOLD-1, approved: divisor 5000, 500 g step, VAT 800 bps on top, HALF_UP. */
const GOLD_1: RateVersion = {
  id: VERSION,
  carrier_account_id: ACCOUNT,
  service_code: 'STANDARD',
  version: 3,
  status: 'APPROVED',
  effective_from: '2026-11-01',
  effective_to: null,
  source_reference: 'Contract annex 2',
  volumetric_divisor: 5000,
  weight_rounding_step_g: 500,
  vat_rate_bps: 800,
  prices_include_vat: false,
  vat_rounding: 'HALF_UP',
  zones: [
    {
      zone: 'INTRA_PROVINCE',
      brackets: [
        { up_to_g: 500, fee_vnd: 15000 },
        { up_to_g: 1000, fee_vnd: 18000 },
        { up_to_g: 2000, fee_vnd: 22000 },
      ],
      extra_step: { step_g: 500, fee_vnd: 2500 },
    },
    {
      zone: 'INTER_REGION',
      brackets: [
        { up_to_g: 500, fee_vnd: 30000 },
        { up_to_g: 1000, fee_vnd: 35000 },
      ],
      extra_step: null,
    },
  ],
  created_by: USER,
  created_at: '2026-10-30T00:00:00.000Z',
  submitted_by: USER,
  submitted_at: '2026-10-30T01:00:00.000Z',
  reviewed_by: SHOP,
  reviewed_at: '2026-10-30T02:00:00.000Z',
  review_note: null,
};
const shipment: FeeShipmentRow = {
  id: SHIPMENT,
  carrier_code: 'GHN',
  tracking_code: 'GHN777',
  charged_weight_g: null,
  declared_weight_g: 1200,
  dimensions: null,
};
const card: RateCardRow = {
  id: VERSION,
  version: 1,
  effective_from: new Date('2026-01-01T00:00:00Z'),
  effective_to: null,
  volumetric_divisor: 5000,
};
const tiers = [
  { weight_from_g: 0, weight_to_g: 5000, base_fee: 9000n, step_fee: 0n, step_weight_g: 0 },
];
const inputs = (over: Partial<FeeShipmentRow> = {}, route: FeeInputs['route'] = 'INTRA_PROVINCE') =>
  ({ shipment: { ...shipment, ...over }, cards: [card], route, tiers }) satisfies FeeInputs;
const view = (
  over: Partial<FeeShipmentRow> = {},
  v: RateVersion = GOLD_1,
  route?: FeeInputs['route']
) => approvedFeeView(inputs(over, route), v);

test('AC-AUD-01-07 an approved version prices base freight and VAT as an authoritative result', () => {
  const r = view();
  assert.equal(r.status, 'CALCULATED');
  assert.equal(r.authoritative, true);
  assert.equal(r.rate_version_status, 'APPLIED');
  assert.equal(r.rate_card, null);
  assert.deepEqual(r.reasons, []);
  assert.deepEqual(r.rate_version, {
    id: VERSION,
    version: 3,
    service_code: 'STANDARD',
    effective_from: '2026-11-01',
    effective_to: null,
    zone: 'INTRA_PROVINCE',
  });
  // 1,200 g rounds up to 1,500 g: the <=2,000 g bracket, 22,000 + 8 % VAT (1,760).
  assert.deepEqual(r.components, [
    {
      code: 'BASE_FREIGHT',
      amount: 22000,
      price_vnd: 22000,
      rounded_g: 1500,
      bracket: { up_to_g: 2000, fee_vnd: 22000 },
      extra_steps: null,
    },
    {
      code: 'VAT',
      amount: 1760,
      vat_rate_bps: 800,
      prices_include_vat: false,
      vat_rounding: 'HALF_UP',
    },
  ]);
  assert.equal(r.expected_total, 23760);
  assert.deepEqual(r.uncovered_components, [
    'SURCHARGE',
    'REMOTE_AREA_SURCHARGE',
    'COD_FEE',
    'INSURANCE_FEE',
    'RETURN_FEE',
    'OTHER_FEE',
  ]);
  // VAT included: the price is split, pre-tax round(22,000 x 10,000 / 10,800) = 20,370.
  const included = view({}, { ...GOLD_1, prices_include_vat: true });
  assert.deepEqual(
    included.components.map((c) => [c.code, c.amount]),
    [
      ['BASE_FREIGHT', 20370],
      ['VAT', 1630],
    ]
  );
  assert.equal(included.expected_total, 22000);
});

test('AC-AUD-01-08 weight: carrier first, else declared or volumetric with the version divisor', () => {
  const carrier = view({ charged_weight_g: 900, declared_weight_g: 3000 });
  assert.deepEqual([carrier.weight.basis, carrier.weight.chargeable_g], ['CARRIER_CHARGED', 900]);
  assert.equal(carrier.expected_total, 18000 + 1440);
  // 30 x 20 x 20 cm / 5000 = 2,400 g > 900 g declared; 2,500 g is one extra 500 g step.
  const dims = { length: 30, width: 20, height: 20 };
  const bulky = view({ declared_weight_g: 900, dimensions: dims });
  assert.deepEqual([bulky.weight.basis, bulky.weight.volumetric_g], ['VOLUMETRIC', 2400]);
  assert.deepEqual(bulky.components[0], {
    code: 'BASE_FREIGHT',
    amount: 24500,
    price_vnd: 24500,
    rounded_g: 2500,
    bracket: { up_to_g: 2000, fee_vnd: 22000 },
    extra_steps: { step_g: 500, fee_vnd: 2500, count: 1 },
  });
  // A version without a divisor prices actual weight only: the dimensions do not count.
  const actual = view(
    { declared_weight_g: 900, dimensions: dims },
    { ...GOLD_1, volumetric_divisor: null }
  );
  assert.deepEqual([actual.weight.basis, actual.weight.volumetric_g], ['SHOP_DECLARED', null]);
  assert.equal(actual.components[0].amount, 18000);
  const none = view({ declared_weight_g: 0 });
  assert.deepEqual(
    [none.status, none.reasons, none.authoritative],
    ['DATA_INCOMPLETE', ['WEIGHT_MISSING'], false]
  );
  assert.deepEqual([none.components, none.expected_total], [[], null]);
  const noStep = {
    ...GOLD_1,
    zones: [{ ...GOLD_1.zones[0], extra_step: null }],
  };
  const above = view({ declared_weight_g: 2100 }, noStep);
  assert.deepEqual(
    [above.status, above.reasons, above.expected_total],
    ['NO_RATE', ['ABOVE_LAST_BRACKET'], null]
  );
  const unpriced = view({}, { ...GOLD_1, zones: [GOLD_1.zones[1]] });
  assert.deepEqual(
    [unpriced.status, unpriced.reasons, unpriced.authoritative],
    ['NO_RATE', ['ZONE_NOT_PRICED'], false]
  );
});

test('AC-AUD-01-09 an inter-province or unknown route has no zone yet: no amount, no card', () => {
  const inter = view({}, GOLD_1, 'INTER_PROVINCE');
  assert.deepEqual([inter.status, inter.reasons], ['DATA_INCOMPLETE', ['ZONE_UNRESOLVED']]);
  assert.deepEqual(
    [inter.expected_total, inter.rate_card, inter.authoritative],
    [null, null, false]
  );
  assert.equal(inter.rate_version?.zone, null);
  const unknown = view({ declared_weight_g: 0 }, GOLD_1, null);
  assert.deepEqual(unknown.reasons, ['WEIGHT_MISSING', 'ROUTE_UNRESOLVED']);
  assert.equal(unknown.components.length, 0);
});

type Call = { model: string; args: Record<string, unknown> };

function fakeTx(scopes: string[], services: string[], versions: number) {
  const calls: Call[] = [];
  const rule = (zone: string, to: number, fee: bigint, step: [number, bigint] | null = null) => ({
    id: `${zone}-${to}`,
    merchant_id: SHOP,
    version_id: VERSION,
    zone,
    weight_from_g: 0,
    weight_to_g: to,
    fee_vnd: fee,
    step_g: step ? step[0] : null,
    step_fee_vnd: step ? step[1] : null,
  });
  const row = {
    ...GOLD_1,
    merchant_id: SHOP,
    effective_from: new Date('2026-11-01T00:00:00Z'),
    effective_to: null,
    created_at: new Date(GOLD_1.created_at),
    submitted_at: new Date('2026-10-30T01:00:00Z'),
    reviewed_at: new Date('2026-10-30T02:00:00Z'),
    rules: [
      rule('INTRA_PROVINCE', 1000, 18000n),
      rule('INTRA_PROVINCE', 500, 15000n, [500, 2500n]),
    ],
  };
  const tx = {
    user: {
      findFirst: async (args: Record<string, unknown>) => {
        calls.push({ model: 'user', args });
        return { role: 'ACCOUNTANT', custom_role_id: null, carrier_account_scopes: scopes };
      },
    },
    quoteSnapshot: {
      findMany: async (args: Record<string, unknown>) => {
        calls.push({ model: 'quoteSnapshot', args });
        return services.map((service_code) => ({ service_code }));
      },
    },
    rateContractVersion: {
      findMany: async (args: Record<string, unknown>) => {
        calls.push({ model: 'rateContractVersion', args });
        return Array.from({ length: versions }, () => row);
      },
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, calls };
}

const actor = { merchantId: SHOP, userId: USER } as Parameters<typeof readApprovedVersion>[1];
const key = { order_id: ORDER, carrier_account_id: ACCOUNT };

test('AC-AUD-01-10 the approved path needs the grant, one quoted service and a covering version', async () => {
  const read = (scopes: string[], services: string[], versions = 1) => {
    const fake = fakeTx(scopes, services, versions);
    return readApprovedVersion(fake.tx, actor, key, '2026-12-03').then((r) => ({
      r,
      calls: fake.calls,
    }));
  };
  const other = await read(['2c2c2c2c-2c2c-4c2c-8c2c-2c2c2c2c2c2c'], ['STANDARD']);
  assert.equal(other.r.status, 'NOT_GRANTED');
  assert.deepEqual(
    other.calls.map((c) => c.model),
    ['user'],
    'no price read outside the grant'
  );
  assert.equal((await read([ACCOUNT], [])).r.status, 'SERVICE_UNRESOLVED');
  assert.equal((await read(['*'], ['EXPRESS', 'STANDARD'])).r.status, 'SERVICE_AMBIGUOUS');
  assert.equal((await read(['*'], ['STANDARD'], 0)).r.status, 'UNCOVERED');
  const applied = await read([ACCOUNT], ['STANDARD']);
  assert.equal(applied.r.status, 'APPLIED');
  if (applied.r.status === 'APPLIED')
    assert.deepEqual(applied.r.version.zones[0].brackets, [
      { up_to_g: 500, fee_vnd: 15000 },
      { up_to_g: 1000, fee_vnd: 18000 },
    ]);
  // Every read is pinned to the session shop; only APPROVED versions covering the date count.
  const [, quotes, versions] = applied.calls;
  assert.deepEqual(quotes.args.where, {
    merchant_id: SHOP,
    order_id: ORDER,
    carrier_account_id: ACCOUNT,
  });
  const where = versions.args.where as Record<string, unknown>;
  assert.deepEqual(
    [where.merchant_id, where.carrier_account_id, where.service_code, where.status],
    [SHOP, ACCOUNT, 'STANDARD', 'APPROVED']
  );
  assert.deepEqual(where.effective_from, { lte: new Date('2026-12-03T00:00:00Z') });
  assert.deepEqual(versions.args.include, { rules: { where: { merchant_id: SHOP } } });
  // Two covering approved versions fail closed with a non-retryable 500.
  await assert.rejects(
    read(['*'], ['STANDARD'], 2),
    (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 500 && !e.retryable
  );
  // Without an applied version the A1 card result is shown, never authoritative, with the reason.
  const card = feeViewWith(inputs(), { status: 'UNCOVERED' });
  assert.deepEqual(
    [
      card.status,
      card.authoritative,
      card.expected_total,
      card.rate_card?.id,
      card.rate_version_status,
      card.rate_version,
    ],
    ['CALCULATED', false, 9000, VERSION, 'UNCOVERED', null]
  );
  assert.equal(feeViewWith(inputs(), { status: 'APPLIED', version: GOLD_1 }).authoritative, true);
});
