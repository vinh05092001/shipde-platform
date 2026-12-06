import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { RATES_TABS } from '../components/rates/RatesTabs';

describe('RatesTabs (SCR-RATE-01 navigation)', () => {
  it('exposes unique keys and hrefs across all 7 built rate & policy tabs', () => {
    const keys = RATES_TABS.map((t) => t.key);
    const hrefs = RATES_TABS.map((t) => t.href);
    assert.equal(RATES_TABS.length, 7);
    assert.equal(new Set(keys).size, keys.length);
    assert.equal(new Set(hrefs).size, hrefs.length);
  });

  it('includes documents, versions, effective rate, simulator, settlement, claims, and effective claims', () => {
    const hrefs = new Set<string>(RATES_TABS.map((t) => t.href));
    for (const expected of [
      '/reconciliation/rates/documents',
      '/reconciliation/rates/versions',
      '/reconciliation/rates/effective',
      '/reconciliation/rates/simulator',
      '/reconciliation/rates/settlement',
      '/reconciliation/rates/claims',
      '/reconciliation/rates/claims/effective',
    ]) {
      assert.ok(hrefs.has(expected), `missing tab href ${expected}`);
    }
  });
});
