import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  comparisonChoice,
  comparisonSearch,
  comparedPrice,
} from '../features/shipment-create/comparison-choice';

test('only complete unambiguous comparison parameters can identify an option', () => {
  const account = 'abcdef01-1111-2222-3333-444444444444';
  const input = {
    carrier_account_id: account.toUpperCase(),
    service_code: 'GHN_23',
    handoff: 'pickup',
  };
  assert.equal(comparisonChoice({}), null);
  assert.equal(comparedPrice(null), null);
  assert.equal(comparedPrice('0'), 0);
  assert.equal(comparedPrice('-1'), null);
  assert.equal(comparedPrice('what'), null);
  const query = '?' + new URLSearchParams(input);
  assert.equal(comparisonSearch(query + '&price=500'), query);
  assert.equal(comparisonSearch(''), '');
  assert.deepEqual(comparisonChoice(input), {
    kind: 'selected',
    account,
    service: 'GHN_23',
    handoff: 'pickup',
  });
  for (const change of [
    { handoff: undefined },
    { service_code: ['GHN_23', 'GHN_22'] },
    { carrier_account_id: 'invalid' },
  ]) {
    assert.deepEqual(comparisonChoice({ ...input, ...change }), { kind: 'invalid' });
  }
});
