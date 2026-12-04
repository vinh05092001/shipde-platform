import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { agingTier, daysSince, isAcceptedUnpaid } from './claim-tracking-aging';

const NOW = new Date('2026-12-04T08:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

describe('FEAT-CLM-04 A2 aging rules', () => {
  it('AC-CLM-04-09 whole elapsed days, null for a missing time, never negative', () => {
    assert.equal(daysSince(hoursAgo(47.9), NOW), 1);
    assert.equal(daysSince(hoursAgo(48), NOW), 2);
    assert.equal(daysSince(hoursAgo(0.5), NOW), 0);
    assert.equal(daysSince(null, NOW), null);
    assert.equal(daysSince(hoursAgo(-30), NOW), 0);
  });

  it('AC-CLM-04-10 accepted-but-unpaid needs ACCEPTED and less received than accepted', () => {
    const accepted = { status: 'ACCEPTED', accepted_amount: 300_000n, recovered_amount: 0n };
    assert.equal(isAcceptedUnpaid(accepted), true);
    assert.equal(isAcceptedUnpaid({ ...accepted, recovered_amount: 299_999n }), true);
    assert.equal(isAcceptedUnpaid({ ...accepted, recovered_amount: 300_000n }), false);
    assert.equal(isAcceptedUnpaid({ ...accepted, status: 'REJECTED', accepted_amount: 0n }), false);
    assert.equal(isAcceptedUnpaid({ ...accepted, status: 'SUBMITTED' }), false);
  });

  it('AC-CLM-04-10 the aging tier follows the governed escalation hours', () => {
    const hours = [4, 12, 24];
    assert.equal(agingTier(hoursAgo(3.9), NOW, hours), null);
    assert.equal(agingTier(hoursAgo(4), NOW, hours), 1);
    assert.equal(agingTier(hoursAgo(13), NOW, hours), 2);
    assert.equal(agingTier(hoursAgo(500), NOW, hours), 3);
    assert.equal(agingTier(hoursAgo(13), NOW, [24, 2]), 1, 'configured order does not matter');
    assert.equal(agingTier(hoursAgo(-1), NOW, hours), null, 'a future time is not aged');
  });
});
