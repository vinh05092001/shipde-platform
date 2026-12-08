import assert from 'node:assert/strict';
import { test } from 'node:test';
import { usageQuery } from '../billing/usage-ledger';
import { usagePreview } from './preview';

const q = usageQuery({ period: '2026-12' });
const observed = new Date('2026-12-15T00:00:00Z');
const row = (kind: string, lines: bigint, priced: bigint, amount: bigint) => ({
  kind,
  lines,
  priced,
  amount,
});

test('AC2 Vietnam month and AC4 bounded counts, component sums and signed totals', () => {
  assert.equal(q.from.toISOString(), '2026-11-30T17:00:00.000Z');
  assert.equal(q.to.toISOString(), '2026-12-31T17:00:00.000Z');
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  for (const rows of [
    [row('CHARGE', limit + 1n, 0n, 0n)],
    [row('CHARGE', 1n, 1n, limit + 1n)],
    [row('CHARGE', 1n, 1n, limit), row('REINSTATEMENT', 1n, 1n, 1n)],
  ]) {
    assert.throws(() => usagePreview(q, observed, rows));
  }
  const d = usagePreview(q, observed, [row('CHARGE', 3n, 2n, 0n)]);
  assert.deepEqual(
    [
      d.coverage,
      d.priced_lines,
      d.unpriced_lines,
      d.net_usage_vnd,
      d.gross_charge_vnd,
      d.waiver_vnd,
    ],
    ['PARTIAL', 2, 1, null, null, 0]
  );
});
