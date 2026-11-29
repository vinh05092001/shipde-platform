import assert from 'node:assert/strict';
import test from 'node:test';
import { newFindings, scanStyleMoney, styleDebt } from './style-money-guard.mjs';

const screen = 'apps/web/src/carrier.tsx';
const scan = (classes, file = screen) =>
  scanStyleMoney(file, `const card = <div className="${classes}" />;`);

test('finds literal Tailwind escapes and hex without mistaking variants or CSS tokens for debt', () => {
  assert.deepEqual(
    scan('hover:w-[23px] data-[state=open]:p-4 bg-[#AbC] text-[var(--shipde-text)]').map(
      ({ kind, value }) => [kind, value]
    ),
    [
      ['arbitrary-utility', 'w-[23px]'],
      ['arbitrary-utility', 'bg-[#AbC]'],
      ['hardcoded-color', 'bg-[#AbC]'],
    ]
  );
});

test('an existing Tailwind escape cannot offset a different one or move to another file', () => {
  const baseline = styleDebt(scan('w-[23px]'));
  assert.deepEqual(newFindings(scan('w-[23px]'), baseline), []);
  assert.equal(newFindings(scan('w-[24px]'), baseline).length, 1);
  assert.equal(newFindings(scan('w-[23px] w-[23px]'), baseline).length, 1);
  assert.equal(newFindings(scan('w-[23px]', 'apps/web/src/other.tsx'), baseline).length, 1);
});

test('flags explicit fractional VND writes and keeps integer and unrelated calculations valid', () => {
  const findings = scanStyleMoney(
    'apps/api/src/payments.ts',
    `
    const feeVnd = 1.25;
    const amount_vnd = Number.parseFloat(raw);
    bill.totalVnd = gross / count;
    const allowedVnd = Math.round(gross / count);
    const whole_vnd = 1e3;
    const ratio = 0.25;
    const amountVndLabel = "fee";
    const vndMetadata = 0.5;
  `
  );
  assert.deepEqual(
    findings.map(({ value }) => value),
    ['feeVnd', 'amount_vnd', 'totalVnd']
  );
  assert.equal(newFindings(findings, styleDebt(findings)).length, 3);
});
