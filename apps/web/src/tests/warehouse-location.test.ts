import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { coordinatePair, parsePastedCoordinates } from '@/features/warehouses/location';

test('accepts a pasted map coordinate pair with optional spaces and checks Vietnam bounds', () => {
  assert.deepEqual(parsePastedCoordinates(' 10.97, 106.49 '), {
    latitude: '10.97',
    longitude: '106.49',
  });
  assert.ok(parsePastedCoordinates('8,118'));
  for (const input of [
    '106.49, 10.97',
    '10.97',
    '10,97,106,49',
    ', ',
    'NaN, 106.5',
    'https://www.google.com/maps?q=10.97,106.49',
    '7.99,106.5',
    '10.97,118.01',
  ]) {
    assert.equal(parsePastedCoordinates(input), null);
  }
  assert.deepEqual(coordinatePair({ latitude: '', longitude: '' }), {
    latitude: null,
    longitude: null,
  });
  assert.equal(coordinatePair({ latitude: '10.97', longitude: '' }), null);
});
