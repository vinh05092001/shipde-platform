import assert from 'node:assert/strict';
import { test } from 'node:test';
import { feeExchange, feeRefusalMessage } from './ghtk-fee-evidence';

// Review 13afda4: a plus in a credential may be literal while another plus encodes a space.
const credential = 'alpha+bravo delta';
const echoes = [
  'alpha%2Bbravo+delta',
  'alpha%252Bbravo%2Bdelta',
  'alpha+bravo%20delta',
  'alpha%2Bbravo%20delta',
  'alpha%252Bbravo%2520delta',
  'alpha+bravo+delta',
  'alpha%2Bbravo%2Bdelta',
  'alpha\\u002bbravo+delta',
  'alpha bravo delta',
];

test('fee evidence that echoes a mixed plus/space credential is discarded', () => {
  for (const echo of echoes) {
    const body = JSON.stringify({ success: true, message: `token ${echo}` });
    assert.equal(
      feeExchange('weight=500', body, JSON.parse(body), Date.now(), [credential]),
      undefined,
      echo
    );
  }
});

test('refusal messages that echo a mixed plus/space credential fall back to generic text', () => {
  for (const echo of echoes) {
    assert.equal(feeRefusalMessage(`Token ${echo} không hợp lệ`, [credential]), undefined, echo);
  }
  assert.equal(feeRefusalMessage('Địa chỉ không hỗ trợ', [credential]), 'Địa chỉ không hỗ trợ');
});
