import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FeeInputs } from './expected-fee-view';
import { feeDiscrepancyReport, type StatementFeeLine } from './fee-discrepancy-rules';
import { expectedVat, type VatTerms, vatRuleOf } from './fee-vat-rule';

const inputs: FeeInputs = {
  shipment: {
    id: '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c',
    carrier_code: 'GHN',
    tracking_code: 'GHN123',
    charged_weight_g: null,
    declared_weight_g: 1200,
    dimensions: null,
  },
  cards: [
    {
      id: '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f',
      version: 1,
      effective_from: new Date('2026-01-01T00:00:00Z'),
      effective_to: null,
      volumetric_divisor: 5000,
    },
  ],
  route: 'INTER_PROVINCE',
  tiers: [
    { weight_from_g: 0, weight_to_g: 3000, base_fee: 30_000n, step_fee: 0n, step_weight_g: 0 },
  ],
};

/** 30,000 freight + 5,000 COD fee: 35,000 charged before VAT. */
const line = (over: Partial<StatementFeeLine> = {}): StatementFeeLine => ({
  import_id: '2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a',
  row_number: 2,
  batch_ref: null,
  reported_on: null,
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
const terms = (over: Partial<VatTerms> = {}): VatTerms => ({
  vat_rate_bps: 800,
  prices_include_vat: false,
  vat_rounding: 'HALF_UP',
  ...over,
});
const vatOf = (r: ReturnType<typeof feeDiscrepancyReport>, i: number) =>
  r.lines[i].components.find((c) => c.component === 'VAT');

test('AC-AUD-03-06 VAT is checked against the approved terms on the line its own charges', () => {
  const rule = vatRuleOf([terms()]);
  assert.deepEqual(rule, {
    status: 'APPLIED',
    vat_rate_bps: 800,
    prices_include_vat: false,
    vat_rounding: 'HALF_UP',
  });
  const r = feeDiscrepancyReport(
    inputs,
    'DELIVERED',
    [
      line(),
      line({ row_number: 3, fee_vat_vnd: 3_000n }),
      line({ row_number: 4, fee_vat_vnd: 2_500n }),
    ],
    rule
  );
  assert.equal(r.authoritative, false);
  assert.deepEqual(r.vat_rule, rule);
  assert.deepEqual(vatOf(r, 0), {
    component: 'VAT',
    charged_vnd: 2_800,
    expected_vnd: 2_800,
    difference_vnd: 0,
    outcome: 'MATCHED',
    reason: null,
  });
  assert.deepEqual([vatOf(r, 1)?.outcome, vatOf(r, 1)?.difference_vnd], ['OVERCHARGED', 200]);
  assert.deepEqual([vatOf(r, 2)?.outcome, vatOf(r, 2)?.difference_vnd], ['UNDERCHARGED', -300]);
  // Over and under stay separate totals; freight matched, so only VAT moves them.
  assert.equal(r.suspected_overcharge_vnd, 200);
  assert.equal(r.suspected_undercharge_vnd, 300);
});

test('AC-AUD-03-06 VAT follows the version: exclusive or inclusive prices, each rounding mode', () => {
  const exp = (t: Partial<VatTerms>, base: bigint) =>
    expectedVat(vatRuleOf([terms(t)]), [base, 0n, 0n, 0n, 0n]);
  // Exclusive 10 %: 1,234.5 and 1,234.1.
  assert.equal(exp({ vat_rate_bps: 1000 }, 12_345n), 1_235n);
  assert.equal(exp({ vat_rate_bps: 1000, vat_rounding: 'DOWN' }, 12_345n), 1_234n);
  assert.equal(exp({ vat_rate_bps: 1000, vat_rounding: 'UP' }, 12_341n), 1_235n);
  assert.equal(exp({ vat_rate_bps: 1000, vat_rounding: 'HALF_UP' }, 12_341n), 1_234n);
  // Inclusive 10 %: 11,000 holds 1,000; 12,345 holds 12,345 - 11,222.73 (pre-tax rounded).
  assert.equal(exp({ vat_rate_bps: 1000, prices_include_vat: true }, 11_000n), 1_000n);
  assert.equal(exp({ vat_rate_bps: 1000, prices_include_vat: true }, 12_345n), 1_122n);
  const down = { vat_rate_bps: 1000, prices_include_vat: true, vat_rounding: 'DOWN' };
  assert.equal(exp(down, 12_345n), 1_123n);
  // Zero rate: no VAT is due.
  assert.equal(exp({ vat_rate_bps: 0 }, 12_345n), 0n);
  // Every non-VAT column is in the base, the COD fee included.
  assert.equal(expectedVat(vatRuleOf([terms()]), [1_000n, 2_000n, 3_000n, 4_000n, 5_000n]), 1_200n);
});

test('AC-AUD-03-07 no or disagreeing approved versions and an unknown base leave VAT unverifiable', () => {
  assert.deepEqual(vatRuleOf([]), {
    status: 'NO_APPROVED_RATE',
    vat_rate_bps: null,
    prices_include_vat: null,
    vat_rounding: null,
  });
  const ambiguous = vatRuleOf([terms(), terms({ vat_rate_bps: 1000 })]);
  assert.deepEqual(ambiguous, {
    status: 'RATE_VERSION_AMBIGUOUS',
    vat_rate_bps: null,
    prices_include_vat: null,
    vat_rounding: null,
  });
  const r = feeDiscrepancyReport(inputs, 'DELIVERED', [line()], ambiguous);
  assert.deepEqual(
    [vatOf(r, 0)?.outcome, vatOf(r, 0)?.reason],
    ['UNVERIFIABLE', 'RATE_VERSION_AMBIGUOUS']
  );
  assert.equal(vatOf(r, 0)?.expected_vnd, null);
  const rule = vatRuleOf([terms()]);
  const gap = feeDiscrepancyReport(
    inputs,
    'DELIVERED',
    [
      line({ fee_insurance_vnd: null, fee_base_vnd: 31_000n }),
      line({ row_number: 3, fee_vat_vnd: null }),
    ],
    rule
  );
  // BR-AUD-02: the missing insurance charge affects VAT only; freight is still compared.
  assert.deepEqual(
    [vatOf(gap, 0)?.outcome, vatOf(gap, 0)?.reason],
    ['UNVERIFIABLE', 'VAT_BASE_INCOMPLETE']
  );
  const freight = gap.lines[0].components.find((c) => c.component === 'FREIGHT');
  assert.deepEqual([freight?.outcome, freight?.difference_vnd], ['OVERCHARGED', 1_000]);
  // A VAT column the carrier left empty stays NOT_REPORTED.
  assert.deepEqual(
    [vatOf(gap, 1)?.outcome, vatOf(gap, 1)?.reason],
    ['UNVERIFIABLE', 'NOT_REPORTED']
  );
});
