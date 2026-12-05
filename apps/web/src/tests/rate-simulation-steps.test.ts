import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RateSimulation } from '@/features/rate-simulation/simulation-api';
import { INCOMPLETE_TEXT, stepRows, vatTerms } from '@/features/rate-simulation/simulation-steps';
import { stored } from './rate-versions-fixture';
import { gx03, gx04 } from './rate-simulation-fixture';

// FEAT-RATE-05 Slice B1 (D16): every calculation step in order; no amount without a price.
const rows = (simulation: unknown) =>
  Object.fromEntries(stepRows(simulation as RateSimulation).map((r) => [r.key, r.value]));

test('AC-RATE-05-13: GX-03 shows each step down to the total', () => {
  const steps = stepRows(gx03 as RateSimulation);
  assert.deepEqual(
    steps.map((r) => r.key),
    [
      'actual',
      'volumetric',
      'chargeable',
      'rounded',
      'bracket',
      'extra',
      'fee',
      'pre_tax',
      'vat',
      'total',
    ]
  );
  const v = rows(gx03);
  assert.equal(v.actual, '3.200 g');
  assert.match(v.volumetric, /^200 g \(dài × rộng × cao × 1\.000 \/ 5\.000\)$/);
  assert.equal(v.rounded, '3.500 g (bước 500 g)');
  assert.equal(v.bracket, 'Đến 2.000 g: 22.000 đ');
  assert.equal(v.extra, '3 × 500 g, mỗi bước 2.500 đ');
  assert.equal(v.fee, '29.500 đ');
  assert.equal(v.vat, '2.360 đ');
  assert.equal(v.total, '31.860 đ');
  assert.equal(
    steps.find((r) => r.key === 'vat')?.label,
    'VAT (8% cộng thêm vào giá, làm tròn nửa lên)'
  );
});

test('AC-RATE-05-13: GX-04 shows the weights and the reason, and no amount', () => {
  const v = rows(gx04);
  assert.deepEqual(Object.keys(v), [
    'actual',
    'volumetric',
    'chargeable',
    'rounded',
    'bracket',
    'extra',
  ]);
  assert.equal(v.volumetric, 'Không tính: chưa nhập kích thước.');
  assert.equal(v.extra, 'Không có.');
  assert.match(INCOMPLETE_TEXT.ABOVE_LAST_BRACKET, /vượt khung giá cuối/);
  const noDivisor = { ...gx04, rate_version: { ...stored, volumetric_divisor: null } };
  assert.equal(rows(noDivisor).volumetric, 'Không tính: phiên bản không có hệ số quy đổi.');
});

test('AC-RATE-05-13: VAT terms read the version used', () => {
  const included = { ...stored, prices_include_vat: true, vat_rate_bps: 825, vat_rounding: 'DOWN' };
  assert.equal(vatTerms(included as never), '8,25% đã gồm trong giá, làm tròn xuống');
});
