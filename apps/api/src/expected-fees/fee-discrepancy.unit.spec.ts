import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import type { TierRow } from './expected-fee-calc';
import { registerExpectedFeeBodyGuard } from './expected-fee-body-guard';
import { ExpectedFeeController } from './expected-fee.controller';
import { ExpectedFeeService } from './expected-fee.service';
import type { FeeInputs } from './expected-fee-view';
import { feeDiscrepancyReport, MAX_LINES, type StatementFeeLine } from './fee-discrepancy-rules';
import { FeeDiscrepancyService } from './fee-discrepancy.service';
import { type VatTerms, vatRuleOf } from './fee-vat-rule';

const SHOP = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const USER = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const SHIPMENT = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
const WH_A = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
const ACCOUNT = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
const CARD = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
const IMPORT = '2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a';
const NOW = new Date('2026-12-03T10:00:00Z');
const PERMS = ['reconciliation:run_review_audit', 'reconciliation:view_contract_rates'];
/** No approved rate version covers the shipment (A2 D8). */
const NO_VAT = vatRuleOf([]);

const tier = (from: number, to: number, base: bigint): TierRow => ({
  weight_from_g: from,
  weight_to_g: to,
  base_fee: base,
  step_fee: 0n,
  step_weight_g: 0,
});
const inputs: FeeInputs = {
  shipment: {
    id: SHIPMENT,
    carrier_code: 'GHN',
    tracking_code: 'GHN123',
    charged_weight_g: null,
    declared_weight_g: 1200,
    dimensions: null,
  },
  cards: [
    {
      id: CARD,
      version: 1,
      effective_from: new Date('2026-01-01T00:00:00Z'),
      effective_to: null,
      volumetric_divisor: 5000,
    },
  ],
  route: 'INTER_PROVINCE',
  tiers: [tier(0, 1000, 20_000n), tier(1000, 3000, 30_000n)],
};

const line = (over: Partial<StatementFeeLine> = {}): StatementFeeLine => ({
  import_id: IMPORT,
  row_number: 2,
  batch_ref: 'B1',
  reported_on: new Date('2026-12-01T00:00:00Z'),
  charged_weight_g: null,
  fee_base_vnd: 30_000n,
  fee_surcharge_vnd: 0n,
  fee_cod_vnd: 5_000n,
  fee_insurance_vnd: 0n,
  fee_return_vnd: 0n,
  fee_vat_vnd: 2_800n,
  import: { revision: 1 },
  ...over,
});
const outcome = (r: ReturnType<typeof feeDiscrepancyReport>, i: number, c: string) =>
  r.lines[i].components.find((x) => x.component === c);

test('AC-AUD-03-01 every component is compared on its own; offsetting errors never cancel', () => {
  const r = feeDiscrepancyReport(
    inputs,
    'DELIVERED',
    [
      line(),
      // The carrier charged 900 g: the 1 kg tier applies, so 30,000 freight is 10,000 over.
      line({ row_number: 3, charged_weight_g: 900, fee_return_vnd: 12_000n }),
      line({ row_number: 4, fee_base_vnd: 25_000n }),
    ],
    NO_VAT
  );
  assert.equal(r.authoritative, false);
  assert.deepEqual(outcome(r, 0, 'FREIGHT'), {
    component: 'FREIGHT',
    charged_vnd: 30_000,
    expected_vnd: 30_000,
    difference_vnd: 0,
    outcome: 'MATCHED',
    reason: null,
  });
  assert.equal(r.lines[1].expected_fee.weight_basis, 'CARRIER_CHARGED');
  assert.equal(outcome(r, 1, 'FREIGHT')?.difference_vnd, 10_000);
  // A delivered parcel owes no return fee.
  assert.equal(outcome(r, 1, 'RETURN')?.outcome, 'OVERCHARGED');
  assert.equal(outcome(r, 1, 'RETURN')?.expected_vnd, 0);
  assert.equal(outcome(r, 2, 'FREIGHT')?.difference_vnd, -5_000);
  assert.equal(outcome(r, 2, 'FREIGHT')?.outcome, 'UNDERCHARGED');
  for (const c of ['SURCHARGE', 'COD_FEE', 'INSURANCE'])
    assert.deepEqual(
      [outcome(r, 0, c)?.outcome, outcome(r, 0, c)?.reason],
      ['UNVERIFIABLE', 'NO_RULE']
    );
  // A2 D10: without an approved version VAT names that reason, not NO_RULE.
  assert.deepEqual(
    [outcome(r, 0, 'VAT')?.outcome, outcome(r, 0, 'VAT')?.reason],
    ['UNVERIFIABLE', 'NO_APPROVED_RATE']
  );
  assert.equal(r.suspected_overcharge_vnd, 22_000);
  assert.equal(r.suspected_undercharge_vnd, 5_000);
  assert.deepEqual(r.counts, { MATCHED: 3, OVERCHARGED: 2, UNDERCHARGED: 1, UNVERIFIABLE: 12 });
  assert.equal(r.lines[0].reported_on, '2026-12-01');
});

test('effective rows own the KPI even when the superseded lines fill the history page', () => {
  const history = Array.from({ length: MAX_LINES }, (_, i) =>
    line({ row_number: i + 2, fee_base_vnd: 40_000n })
  );
  const current = line({ import: { revision: 2 }, fee_base_vnd: 35_000n });
  const report = feeDiscrepancyReport(inputs, 'DELIVERED', [...history, current], NO_VAT, [
    current,
  ]);
  assert.equal(report.lines.length, MAX_LINES);
  assert.equal(report.lines_truncated, true);
  assert.ok(report.lines.every((row) => row.import_revision === 1));
  assert.equal(outcome(report, 0, 'FREIGHT')?.difference_vnd, 10_000);
  assert.equal(report.suspected_overcharge_vnd, 5_000);
  assert.equal(report.suspected_undercharge_vnd, 0);
  assert.equal(report.counts.OVERCHARGED, 1);
});

test('AC-AUD-03-02 a missing expectation or charge is UNVERIFIABLE, never compared', () => {
  const r = feeDiscrepancyReport(
    { ...inputs, cards: [] },
    'RETURNED',
    [line({ fee_vat_vnd: null })],
    NO_VAT
  );
  assert.deepEqual(r.lines[0].expected_fee, {
    status: 'NO_RATE',
    reasons: ['NO_RATE_CARD'],
    weight_basis: 'SHOP_DECLARED',
    chargeable_g: 1200,
  });
  assert.equal(outcome(r, 0, 'FREIGHT')?.reason, 'EXPECTED_FEE_UNAVAILABLE');
  assert.equal(outcome(r, 0, 'RETURN')?.reason, 'NO_RULE');
  assert.deepEqual(outcome(r, 0, 'VAT'), {
    component: 'VAT',
    charged_vnd: null,
    expected_vnd: null,
    difference_vnd: null,
    outcome: 'UNVERIFIABLE',
    reason: 'NOT_REPORTED',
  });
  assert.equal(r.suspected_overcharge_vnd, 0);
  const many = Array.from({ length: MAX_LINES + 1 }, (_, i) => line({ row_number: i + 2 }));
  const cut = feeDiscrepancyReport(inputs, 'DELIVERED', many, NO_VAT);
  assert.equal(cut.lines.length, MAX_LINES);
  assert.equal(cut.lines_truncated, true);
  // Money outside the safe range fails closed (non-retryable 500), never rounded.
  assert.throws(
    () =>
      feeDiscrepancyReport(
        inputs,
        'DELIVERED',
        [line({ fee_base_vnd: BigInt(Number.MAX_SAFE_INTEGER) + 1n })],
        NO_VAT
      ),
    (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 500 && !e.retryable
  );
});

/** An ACCOUNTANT granted WH_A and the given carrier accounts; the shipment is stored at WH_A. */
function fixture(accountScopes: string[], permissions = PERMS, vatGroups: VatTerms[] = []) {
  const audits: Array<{ data: { action: string; new_value: unknown } }> = [];
  const lineQueries: unknown[] = [];
  const vatQueries: unknown[] = [];
  const user = {
    role: 'ACCOUNTANT',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
    carrier_account_scopes: accountScopes,
  };
  const userLookup = async ({ where }: { where: { merchant_id?: string } }) =>
    where.merchant_id === SHOP ? user : null;
  const wh = { id: WH_A, code: 'HN-01', city: 'Hà Nội' };
  type AccountWhere = { AND: [{ id: string }, { id?: { in: string[] } }] };
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findUnique: userLookup, findFirst: userLookup },
    warehouse: { findMany: async () => [wh], findFirst: async () => wh },
    branch: { findMany: async () => [] },
    shipment: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        where.id === SHIPMENT
          ? {
              ...inputs.shipment,
              order_id: USER,
              carrier_account_id: ACCOUNT,
              current_status: 'DELIVERED',
              branch_id: null,
              warehouse_id: WH_A,
              created_at: NOW,
            }
          : null,
    },
    order: { findFirst: async () => ({ recipient_province: 'Đà Nẵng' }) },
    rateCard: { findMany: async () => inputs.cards },
    rateTier: { findMany: async () => inputs.tiers },
    carrierAccount: {
      findFirst: async ({ where }: { where: AccountWhere }) =>
        !where.AND[1].id || where.AND[1].id.in.includes(where.AND[0].id) ? { id: ACCOUNT } : null,
    },
    carrierStatementImportLine: {
      findMany: async (args: unknown) => (lineQueries.push(args), [line()]),
    },
    rateContractVersion: {
      groupBy: async (args: unknown) => (vatQueries.push(args), vatGroups),
    },
    $queryRaw: async (parts: TemplateStringsArray) => {
      if (!parts.join('').includes('FROM carrier_statement_import_lines')) return [{ now: NOW }];
      const {
        import: { revision },
        ...effective
      } = line();
      return [{ ...effective, revision }];
    },
  };
  const db = {
    extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) },
    auditLog: { create: async (args: never) => void audits.push(args) },
  };
  const rbac = { getActorPermissions: async () => permissions };
  const service = new FeeDiscrepancyService(new ExpectedFeeService(db as never, rbac as never));
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  return { service, actor, audits, lineQueries, vatQueries };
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

test('AC-AUD-03-03 statement lines are pinned to the shop, the account and STAGED imports', async () => {
  const f = fixture([ACCOUNT]);
  const { view, evaluated_at } = await f.service.read(f.actor, SHIPMENT);
  assert.equal(evaluated_at, NOW.toISOString());
  assert.equal(view.shipment_status, 'DELIVERED');
  assert.equal(view.lines.length, 1);
  const { where, take } = f.lineQueries[0] as { where: Record<string, unknown>; take: number };
  assert.deepEqual(where, {
    merchant_id: SHOP,
    waybill: 'GHN123',
    status: { not: 'ERROR' },
    import: { merchant_id: SHOP, carrier_account_id: ACCOUNT, status: 'STAGED' },
  });
  assert.equal(take, MAX_LINES + 1);
});

test('AC-AUD-03-04 an account outside the grants is the audited 404; a missing permission 403', async () => {
  const f = fixture([]);
  assert.equal(await status(f.service.read(f.actor, SHIPMENT)), 404);
  assert.equal(f.lineQueries.length, 0);
  assert.equal(f.vatQueries.length, 0);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].data.action, 'FEE_DISCREPANCY_READ_DENIED');
  assert.deepEqual(f.audits[0].data.new_value, { correlation_id: null });
  // Codex R1 P1: even a well-formed client X-Correlation-ID UUID, taken by the controller from the
  // request, never reaches this route's denial audit (AC-AUD-03-04: no client correlation value).
  const uuid = fixture([]);
  const client = '123e4567-e89b-12d3-a456-426614174000';
  const controller = new ExpectedFeeController({} as never, uuid.service);
  const req = { actorContext: uuid.actor, merchantId: SHOP, correlationId: client };
  assert.equal(
    await status(controller.readDiscrepancies(req as never, {} as never, SHIPMENT)),
    404
  );
  assert.equal(uuid.audits.length, 1);
  assert.deepEqual(uuid.audits[0].data.new_value, { correlation_id: null });
  assert.ok(!JSON.stringify(uuid.audits[0]).includes(client));
  const unknown = fixture([ACCOUNT]);
  assert.equal(await status(unknown.service.read(unknown.actor, WH_A)), 404);
  const noRates = fixture([ACCOUNT], [PERMS[0]]);
  assert.equal(await status(noRates.service.read(noRates.actor, SHIPMENT)), 403);
  assert.equal(noRates.audits.length, 0);
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

test('AC-AUD-03-05 the fee-discrepancy GET rewrites an undecodable id and refuses a body', () => {
  const chain: unknown[][] = [];
  const app = {
    set: () => undefined,
    use: (...args: unknown[]) => void chain.push(args),
    useBodyParser: () => undefined,
  };
  applyBodyParsers(app as never, 1024);
  const req = { method: 'GET', url: '/api/v1/shipments/%FF/fee-discrepancies', headers: {} };
  (chain[0][0] as Middleware)(req, {}, () => undefined);
  assert.equal(req.url, '/api/v1/shipments/invalid/fee-discrepancies');
  const run = (headers: Record<string, string>) => {
    let code = 0;
    let passed = false;
    registerExpectedFeeBodyGuard({
      use: (fn: Middleware) =>
        fn(
          {
            method: 'GET',
            url: `/api/v1/shipments/${SHIPMENT}/fee-discrepancies/`,
            headers,
            resume: () => undefined,
          },
          { writeHead: (s: number) => void (code = s), end: () => undefined },
          () => (passed = true)
        ),
    });
    return passed ? 0 : code;
  };
  assert.equal(run({}), 0);
  assert.equal(run({ 'content-length': '2' }), 400);
});

test('AC-AUD-03-08 VAT terms come from the approved versions covering the account and date', async () => {
  const terms = { vat_rate_bps: 800, prices_include_vat: false, vat_rounding: 'HALF_UP' };
  const f = fixture([ACCOUNT], PERMS, [terms]);
  const { view } = await f.service.read(f.actor, SHIPMENT);
  assert.deepEqual(view.vat_rule, { status: 'APPLIED', ...terms });
  // The fixture line charges 35,000 before VAT: 8 % is 2,800, exactly what it charged.
  assert.equal(view.lines[0].components.find((c) => c.component === 'VAT')?.outcome, 'MATCHED');
  const on = new Date('2026-12-03T00:00:00.000Z');
  assert.deepEqual(f.vatQueries, [
    {
      by: ['vat_rate_bps', 'prices_include_vat', 'vat_rounding'],
      where: {
        merchant_id: SHOP,
        carrier_account_id: ACCOUNT,
        status: 'APPROVED',
        effective_from: { lte: on },
        OR: [{ effective_to: null }, { effective_to: { gte: on } }],
      },
      orderBy: [{ vat_rate_bps: 'asc' }, { prices_include_vat: 'asc' }, { vat_rounding: 'asc' }],
      take: 2,
    },
  ]);
  const two = fixture([ACCOUNT], PERMS, [terms, { ...terms, vat_rate_bps: 1000 }]);
  assert.equal(
    (await two.service.read(two.actor, SHIPMENT)).view.vat_rule.status,
    'RATE_VERSION_AMBIGUOUS'
  );
});
