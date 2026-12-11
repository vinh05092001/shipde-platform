import assert from 'node:assert/strict';
import { test } from 'node:test';
import { intakeEligible, intakeHash, intakeInput } from './claim-intake-input';

const id = '0b4d6c3e-6f43-4f3e-9f0a-4f8f3e2a9c11';
const key = 'fixture-key-0001';
const input = { shipment_id: id, claim_type: 'DAMAGED', requested_amount_vnd: 12000 };

test('intake keeps an exact positive VND amount and hashes the normalized command', () => {
  const a = intakeInput({ ...input, shipment_id: id.toUpperCase(), note: '  kiểm tra  ' }, key);
  const b = intakeInput({ ...input, note: 'kiểm tra' }, 'fixture-key-0002');
  assert.equal(a.requested_amount_vnd, 12000);
  assert.equal(intakeHash(a), intakeHash(b));
  assert.notEqual(intakeHash(a), intakeHash(intakeInput({ ...input, note: 'khác' }, key)));
  for (const n of [0, -1, 1.2, '12000', Number.MAX_SAFE_INTEGER + 1, Infinity])
    assert.throws(() => intakeInput({ ...input, requested_amount_vnd: n }, key));
  for (const body of [
    { ...input, claim_type: 'RETURN' },
    { ...input, merchant_id: id },
    { ...input, note: 'a\nb' },
    { ...input, note: 'a'.repeat(501) },
    { ...input, claim_type: 'COD' },
  ])
    assert.throws(() => intakeInput(body, key));
  assert.throws(() => intakeInput(input, '                '));
});

test('eligibility requires category-specific shipment or documented issue evidence', () => {
  assert.equal(intakeEligible('DAMAGED', 'IN_TRANSIT', 'DAMAGED', false, null), true);
  assert.equal(intakeEligible('LOST', 'IN_TRANSIT', 'LOST', false, null), true);
  assert.equal(intakeEligible('DAMAGED', 'DELIVERED', 'DELIVERED', true, null), false);
  assert.equal(intakeEligible('DAMAGED', 'CANCELLED', 'DAMAGED', false, null), false);
  assert.equal(intakeEligible('DAMAGED', 'RETURNED', 'RETURNED', false, 'DAMAGED'), true);
  assert.equal(intakeEligible('LOST', 'RETURNED', 'RETURNED', false, 'MISSING_ITEM'), true);
  assert.equal(intakeEligible('DAMAGED', 'RETURNED', 'RETURNED', false, 'WRONG_ITEM'), false);
  assert.equal(intakeEligible('COD', 'DELIVERED', 'DELIVERED', false, null), false);
  assert.equal(intakeEligible('COD', 'DELIVERED', 'DELIVERED', true, null), true);
  assert.equal(intakeEligible('FEE', 'IN_TRANSIT', 'IN_TRANSIT', true, null), false);
});
