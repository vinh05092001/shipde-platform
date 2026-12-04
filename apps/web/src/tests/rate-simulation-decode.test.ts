import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeSimulationBody, isRateCalculation } from '@/features/rate-simulation/simulation-api';
import { stored } from './rate-versions-fixture';
import { body, gx03, gx03Query, gx04, gx04Query } from './rate-simulation-fixture';

// FEAT-RATE-05 Slice B1 (D15): the answer is decoded strictly against the example that was sent.

test('AC-RATE-05-13: GX-03 and GX-04 decode for the example sent', () => {
  assert.deepEqual(decodeSimulationBody(body(gx03), gx03Query), gx03);
  assert.deepEqual(decodeSimulationBody(body(gx04), gx04Query), gx04);
});

test('AC-RATE-05-13: any other shape is no data, never a partial result', () => {
  const c = gx03.calculation;
  const i = gx04.calculation;
  const calculations: [string, unknown][] = [
    ['extra key', { ...c, currency: 'VND' }],
    ['unknown outcome', { ...c, outcome: 'ESTIMATED' }],
    ['reason on CALCULATED', { ...c, incomplete_reason: 'ZONE_NOT_PRICED' }],
    ['missing amount on CALCULATED', { ...c, vat_vnd: null }],
    ['fractional amount', { ...c, total_vnd: 31860.5 }],
    ['unsafe amount', { ...c, total_vnd: 2 ** 53 }],
    ['negative weight', { ...c, chargeable_g: -1 }],
    ['zero rounded weight', { ...c, rounded_g: 0 }],
    ['open bracket', { ...c, bracket: { up_to_g: 2000, fee_vnd: 22000, zone: 'X' } }],
    ['zero extra count', { ...c, extra_steps: { step_g: 500, fee_vnd: 2500, count: 0 } }],
    ['amount on DATA_INCOMPLETE', { ...i, total_vnd: 0 }],
    ['no reason on DATA_INCOMPLETE', { ...i, incomplete_reason: null }],
    ['unknown reason', { ...i, incomplete_reason: 'NO_RULES' }],
  ];
  for (const [name, calculation] of calculations) {
    assert.equal(isRateCalculation(calculation), false, name);
    assert.equal(decodeSimulationBody(body({ ...gx03, calculation }), gx03Query), null, name);
  }
  const answers: [string, unknown][] = [
    ['extra data key', body({ ...gx03, finding: null })],
    ['another example', body({ ...gx03, input: { ...gx03.input, actual_weight_g: 3300 } })],
    ['box dropped', body({ ...gx03, input: { ...gx03.input, dimensions_cm: null } })],
    [
      'another version',
      body({ ...gx03, rate_version: { ...stored, id: gx03Query.id.replace('1', '2') } }),
    ],
    ['bad version', body({ ...gx03, rate_version: { ...stored, status: 'ACTIVE' } })],
    ['empty correlation', { data: gx03, meta: { correlation_id: '' } }],
    ['no meta', { data: gx03 }],
  ];
  for (const [name, answer] of answers)
    assert.equal(decodeSimulationBody(answer, gx03Query), null, name);
  assert.equal(decodeSimulationBody(body(gx04), gx03Query), null, 'answer for GX-04 to GX-03');
});
