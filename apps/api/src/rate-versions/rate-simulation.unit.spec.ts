import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { calculateRate, divide, type RateTerms } from './rate-calculation';
import { rateSimulationInput } from './rate-simulation-input';
import { rewriteRateVersionPath } from './rate-version-body-parser';

/** GOLD-1 from FEAT-RATE-02: the rule set the golden examples GX-01..GX-08 are computed on. */
const GOLD_1: RateTerms = {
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
};

const example = (query: string) =>
  rateSimulationInput(`/api/v1/rates/versions/x/simulation?${query}`);
const run = (query: string, terms: RateTerms = GOLD_1) => calculateRate(terms, example(query));

test('AC-RATE-05-01: the golden examples GX-01..GX-06 reproduce exactly on GOLD-1', () => {
  const cases: [string, string, Record<string, unknown>][] = [
    [
      'GX-01',
      'zone=INTRA_PROVINCE&actual_weight_g=300&length_cm=10&width_cm=10&height_cm=10',
      {
        volumetric_g: 200,
        chargeable_g: 300,
        rounded_g: 500,
        fee_vnd: 15000,
        vat_vnd: 1200,
        total_vnd: 16200,
      },
    ],
    [
      'GX-02',
      'zone=INTRA_PROVINCE&actual_weight_g=900&length_cm=30&width_cm=20&height_cm=10',
      {
        volumetric_g: 1200,
        chargeable_g: 1200,
        rounded_g: 1500,
        fee_vnd: 22000,
        vat_vnd: 1760,
        total_vnd: 23760,
      },
    ],
    [
      'GX-03',
      'zone=INTRA_PROVINCE&actual_weight_g=3200&length_cm=10&width_cm=10&height_cm=10',
      { rounded_g: 3500, fee_vnd: 29500, vat_vnd: 2360, total_vnd: 31860 },
    ],
    [
      'GX-05',
      'zone=INTRA_PROVINCE&actual_weight_g=500',
      { rounded_g: 500, fee_vnd: 15000, vat_vnd: 1200 },
    ],
    ['GX-06', 'zone=INTRA_PROVINCE&actual_weight_g=0', { rounded_g: 500, fee_vnd: 15000 }],
  ];
  for (const [id, query, expected] of cases) {
    const result = run(query);
    assert.equal(result.outcome, 'CALCULATED', id);
    for (const [key, value] of Object.entries(expected))
      assert.equal(result[key as keyof typeof result], value, `${id} ${key}`);
  }
  const gx03 = run('zone=INTRA_PROVINCE&actual_weight_g=3200');
  assert.deepEqual(gx03.bracket, { up_to_g: 2000, fee_vnd: 22000 });
  assert.deepEqual(gx03.extra_steps, { step_g: 500, fee_vnd: 2500, count: 3 });
  assert.equal(gx03.volumetric_g, null);
  assert.equal(gx03.pre_tax_vnd, 29500);
});

test('AC-RATE-05-02: GX-04 and an unpriced zone are data-incomplete with no amount', () => {
  const gx04 = run('zone=INTER_REGION&actual_weight_g=1400');
  assert.equal(gx04.outcome, 'DATA_INCOMPLETE');
  assert.equal(gx04.incomplete_reason, 'ABOVE_LAST_BRACKET');
  assert.equal(gx04.rounded_g, 1500);
  assert.deepEqual(gx04.bracket, { up_to_g: 1000, fee_vnd: 35000 });
  assert.equal(gx04.fee_vnd, null);
  assert.equal(gx04.total_vnd, null);
  const special = run('zone=SPECIAL&actual_weight_g=100');
  assert.equal(special.incomplete_reason, 'ZONE_NOT_PRICED');
  assert.equal(special.bracket, null);
  assert.equal(special.vat_vnd, null);
});

test('AC-RATE-05-03: GX-07 and GX-08 VAT rounding and the VAT-included basis', () => {
  const fee15569: RateTerms = {
    ...GOLD_1,
    zones: [
      { zone: 'INTRA_PROVINCE', brackets: [{ up_to_g: 500, fee_vnd: 15569 }], extra_step: null },
    ],
  };
  const vat = (mode: RateTerms['vat_rounding']) =>
    run('zone=INTRA_PROVINCE&actual_weight_g=100', { ...fee15569, vat_rounding: mode }).vat_vnd;
  assert.deepEqual([vat('HALF_UP'), vat('UP'), vat('DOWN')], [1246, 1246, 1245]);
  const included: RateTerms = {
    ...GOLD_1,
    prices_include_vat: true,
    zones: [
      { zone: 'INTRA_PROVINCE', brackets: [{ up_to_g: 500, fee_vnd: 16200 }], extra_step: null },
    ],
  };
  const gx08 = run('zone=INTRA_PROVINCE&actual_weight_g=100', included);
  assert.deepEqual(
    [gx08.fee_vnd, gx08.pre_tax_vnd, gx08.vat_vnd, gx08.total_vnd],
    [16200, 15000, 1200, 16200]
  );
  // Exact halves: HALF_UP rounds away from zero, DOWN truncates, UP ceils.
  assert.deepEqual(
    [divide(5n, 2n, 'HALF_UP'), divide(5n, 2n, 'DOWN'), divide(4n, 2n, 'UP'), divide(5n, 2n, 'UP')],
    [3n, 2n, 2n, 3n]
  );
});

test('AC-RATE-05-04: no divisor prices actual weight; an unrepresentable total fails closed', () => {
  const noDivisor = run(
    'zone=INTRA_PROVINCE&actual_weight_g=300&length_cm=100&width_cm=100&height_cm=100',
    { ...GOLD_1, volumetric_divisor: null }
  );
  assert.equal(noDivisor.volumetric_g, null);
  assert.equal(noDivisor.fee_vnd, 15000);
  const huge: RateTerms = {
    ...GOLD_1,
    volumetric_divisor: 1000,
    weight_rounding_step_g: 1,
    zones: [
      {
        zone: 'INTRA_PROVINCE',
        brackets: [{ up_to_g: 1, fee_vnd: 0 }],
        extra_step: { step_g: 1, fee_vnd: 1_000_000_000 },
      },
    ],
  };
  // A 10 m cube at divisor 1000 weighs 10^9 g: 10^9 steps of 10^9 VND exceed 2^53.
  const big = run(
    'zone=INTRA_PROVINCE&actual_weight_g=0&length_cm=1000&width_cm=1000&height_cm=1000',
    huge
  );
  assert.equal(big.outcome, 'DATA_INCOMPLETE');
  assert.equal(big.incomplete_reason, 'AMOUNT_OUT_OF_RANGE');
  assert.equal(big.total_vnd, null);
  assert.equal(big.volumetric_g, 1_000_000_000);
  assert.equal(big.extra_steps?.count, 999_999_999);
});

test('AC-RATE-05-05: the query is closed, decimal-only and never echoes values or key names', () => {
  const rejects = (query: string, field: string, code = 'INVALID_VALUE') => {
    try {
      example(query);
      assert.fail(`accepted ${query}`);
    } catch (err) {
      assert.ok(err instanceof CanonicalApiException, query);
      const body = JSON.stringify(err.getResponse());
      assert.deepEqual(
        (err.getResponse() as { error: { fields: unknown } }).error.fields,
        [{ field, code, message: 'Kiểm tra trường này' }],
        query
      );
      assert.ok(!body.includes('secret_key') && !body.includes('0901234567'), query);
    }
  };
  const base = 'zone=INTRA_PROVINCE&actual_weight_g=300';
  rejects('actual_weight_g=300', 'zone');
  rejects('zone=NOWHERE&actual_weight_g=300', 'zone');
  rejects('zone=INTRA_PROVINCE', 'actual_weight_g');
  for (const bad of [
    '3e2',
    '300.0',
    '+300',
    '0300',
    '-1',
    '',
    ' 300',
    '1000001',
    '0x10',
    '0901234567',
  ])
    rejects(`zone=INTRA_PROVINCE&actual_weight_g=${encodeURIComponent(bad)}`, 'actual_weight_g');
  rejects(`${base}&secret_key=1`, 'query', 'UNKNOWN_FIELD');
  rejects(`${base}&merchant_id=1`, 'query', 'UNKNOWN_FIELD');
  rejects(`${base}&zone=SPECIAL`, 'zone', 'DUPLICATE_KEY');
  rejects(`${base}&length_cm=10&width_cm=10`, 'height_cm', 'DIMENSIONS_INCOMPLETE');
  rejects(`${base}&length_cm=1001&width_cm=10&height_cm=10`, 'length_cm');
  rejects(`${base}&length_cm=0&width_cm=10&height_cm=10`, 'length_cm');
  // A key is the raw text before the first '=': '?zone' and 'zone ' are not 'zone'.
  for (const target of [
    '/api/v1/rates/versions/x/simulation',
    'http://h/api/v1/rates/versions/x/simulation',
  ]) {
    const at = (query: string) => () => rateSimulationInput(`${target}?${query}`);
    for (const query of [
      `?${base}`,
      `%3Fzone=INTRA_PROVINCE&actual_weight_g=300`,
      `zone+=INTRA_PROVINCE&actual_weight_g=300`,
      `${base}&%FF=1`,
    ])
      assert.throws(at(query), (err: unknown) => {
        assert.ok(err instanceof CanonicalApiException, query);
        assert.deepEqual((err.getResponse() as { error: { fields: unknown } }).error.fields, [
          { field: 'query', code: 'UNKNOWN_FIELD', message: 'Kiểm tra trường này' },
        ]);
        return true;
      });
  }
  // Numbers are literal ASCII digits: no percent-encoded digits, no '+' read as a space.
  for (const raw of ['%33%30%30', '300+', '+300', '3%30%30'])
    rejects(`zone=INTRA_PROVINCE&actual_weight_g=${raw}`, 'actual_weight_g');
  rejects(`zone=INTRA%5FPROVINCE%FF&actual_weight_g=300`, 'zone');
  // Percent-encoded key names still decode to their key; '=' inside a value stays in the value.
  assert.equal(example('%7Aone=INTRA_PROVINCE&actual_weight_g=300').zone, 'INTRA_PROVINCE');
  assert.equal(example('zone=INTRA%5FPROVINCE&actual_weight_g=300&').zone, 'INTRA_PROVINCE');
  rejects('zone=INTRA_PROVINCE&actual_weight_g=300=1', 'actual_weight_g');
  assert.deepEqual(example(`${base}&length_cm=10&width_cm=20&height_cm=30#frag`), {
    zone: 'INTRA_PROVINCE',
    actual_weight_g: 300,
    dimensions_cm: { length: 10, width: 20, height: 30 },
  });
  assert.equal(
    rateSimulationInput(`http://h/api/v1/rates/versions/x/simulation?${base}`).actual_weight_g,
    300
  );
});

test('AC-RATE-05-06: an undecodable id on the simulation path becomes the canonical 404 id', () => {
  assert.equal(
    rewriteRateVersionPath('/api/v1/rates/versions/%FF/simulation?zone=SPECIAL'),
    '/api/v1/rates/versions/invalid/simulation?zone=SPECIAL'
  );
  const ok = '/api/v1/rates/versions/6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f/simulation';
  assert.equal(rewriteRateVersionPath(ok), ok);
  assert.equal(
    rewriteRateVersionPath('/api/v1/rates/versions/%FF/other'),
    '/api/v1/rates/versions/%FF/other'
  );
});
