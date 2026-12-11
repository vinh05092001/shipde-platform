import { strict as assert } from 'node:assert';
import { describe, test } from 'node:test';
import { warehousePin, warehousePinView } from './warehouse-location';

describe('warehouse pin', () => {
  const now = new Date('2026-12-11T00:00:00Z');

  test('omission preserves the pin; a null pair clears all metadata', () => {
    assert.deepEqual(warehousePin({}), { errors: [] });
    assert.deepEqual(warehousePin({ latitude: null, longitude: null }).data, {
      latitude: null,
      longitude: null,
      location_source: null,
      location_pinned_at: null,
    });
  });

  test('rejects incomplete, nonnumeric, nonfinite and out-of-range coordinates', () => {
    for (const value of [
      { latitude: 10 },
      { longitude: 106 },
      { latitude: null, longitude: 106 },
      { latitude: '10', longitude: 106 },
      { latitude: 10, longitude: true },
      { latitude: NaN, longitude: 106 },
      { latitude: 10, longitude: Infinity },
      { latitude: 91, longitude: 106 },
      { latitude: 10, longitude: 181 },
    ])
      assert.equal(warehousePin(value).errors.length, 1);
    for (const [latitude, longitude] of [
      [7.9999999, 106],
      [24.0000001, 106],
      [10, 101.9],
      [10, 118.1],
    ]) {
      assert.equal(warehousePin({ latitude, longitude }).errors[0].code, 'OUTSIDE_VIETNAM');
    }
  });

  test('rounds to six decimals and owns source and timestamp', () => {
    const result = warehousePin({ latitude: 10.9701239, longitude: 106.49 }, now);
    assert.deepEqual(result.errors, []);
    assert.ok(result.data);
    assert.equal(result.data.latitude, '10.970124');
    assert.deepEqual(warehousePinView(result.data), {
      latitude: 10.970124,
      longitude: 106.49,
      location_source: 'OWNER_PIN',
      location_pinned_at: now.toISOString(),
    });
    assert.deepEqual(warehousePin({ latitude: 8, longitude: 118 }).errors, []);
  });
});
