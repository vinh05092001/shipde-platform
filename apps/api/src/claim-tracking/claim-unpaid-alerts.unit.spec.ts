import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Prisma } from '@prisma/client';
import { NOTIFICATION_EVENT, validateNotificationEnvelope } from '@shipde/contracts';
import { emitDue, resolveOpen, unpaidEnvelope } from './claim-unpaid-alerts';

const SHOP = '11111111-1111-4111-8111-111111111111';
const CLAIM = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '88888888-8888-4888-8888-888888888888';
const NOW = new Date('2026-12-04T08:00:00.000Z');
const HOURS = [4, 12, 24];
const at = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

function world(claim: Record<string, unknown>) {
  const alerts: { tier: number; resolved: boolean; id: string }[] = [];
  const outbox: Record<string, any>[] = [];
  const locked: unknown[][] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('FOR UPDATE')) {
        locked.push(values);
        return values.includes(CLAIM) && values.includes(SHOP)
          ? [{ carrier_account_id: ACCOUNT, now: NOW, ...claim }]
          : [];
      }
      // INSERT ... ON CONFLICT (claim_id, aging_tier) DO NOTHING RETURNING id
      const tier = values[3] as number;
      if (alerts.some((a) => a.tier === tier)) return [];
      alerts.push({ tier, resolved: false, id: values[0] as string });
      return [{ id: values[0] }];
    },
    $executeRaw: async (_s: TemplateStringsArray, ...values: unknown[]) => {
      const alert = alerts.find((a) => a.id === values[1] && !a.resolved);
      if (!alert) return 0;
      alert.resolved = true;
      return 1;
    },
    outboxEvent: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        assert.ok(!outbox.some((o) => o.idempotency_key === data.idempotency_key), 'unique key');
        outbox.push(data);
      },
    },
  } as unknown as Prisma.TransactionClient;
  return { tx, alerts, outbox, locked };
}

const UNPAID = {
  status: 'ACCEPTED',
  accepted_amount: 500_000n,
  recovered_amount: 0n,
  accepted_at: at(13),
};
const due = { merchant_id: SHOP, claim_id: CLAIM };

describe('FEAT-CLM-04 A2 EVT-COM-09-14 producer', () => {
  it('AC-CLM-04-12 one alert and one valid outbox row per claim and tier, however often', async () => {
    const w = world(UNPAID);
    assert.equal(await emitDue(w.tx, due, HOURS), 1);
    assert.equal(await emitDue(w.tx, due, HOURS), 0);
    assert.deepEqual(
      w.alerts.map((a) => a.tier),
      [2]
    );
    assert.equal(w.outbox.length, 1);
    const row = w.outbox[0];
    assert.equal(row.event_type, NOTIFICATION_EVENT);
    assert.equal(row.idempotency_key, `com09:outbox:${SHOP}:EVT-COM-09-14:notify:${CLAIM}:2`);
    assert.deepEqual(row.payload.payload, {
      claim_id: CLAIM,
      carrier_account_id: ACCOUNT,
      accepted_amount_vnd: 500_000,
      aging_tier: 2,
    });
    assert.equal(validateNotificationEnvelope(row.payload).valid, true);
    assert.ok(
      w.locked.every((v) => v.includes(SHOP)),
      'claim locked inside its own shop'
    );
  });

  it('AC-CLM-04-12 nothing for a claim that is paid, rejected or not yet at a tier', async () => {
    for (const claim of [
      { ...UNPAID, recovered_amount: 500_000n },
      { ...UNPAID, status: 'REJECTED', accepted_amount: 0n },
      { ...UNPAID, status: 'SUBMITTED' },
      { ...UNPAID, accepted_at: at(1) },
      { ...UNPAID, accepted_at: null },
    ]) {
      const w = world(claim);
      assert.equal(await emitDue(w.tx, due, HOURS), 0);
      assert.equal(w.alerts.length + w.outbox.length, 0);
    }
    await assert.rejects(
      emitDue(world({ ...UNPAID, accepted_amount: 2n ** 60n }).tx, due, HOURS),
      RangeError
    );
  });

  it('AC-CLM-04-12 a supplemented claim resolves its open alert once; an unpaid one stays', async () => {
    const w = world({ ...UNPAID, status: 'SUBMITTED' });
    w.alerts.push({ tier: 1, resolved: false, id: 'a1' });
    const open = { id: 'a1', merchant_id: SHOP, claim_id: CLAIM, aging_tier: 1 };
    assert.equal(await resolveOpen(w.tx, open), 1);
    assert.equal(await resolveOpen(w.tx, open), 0);
    assert.equal(w.outbox.length, 1);
    const env = w.outbox[0].payload;
    assert.equal(env.is_resolution, true);
    assert.equal(env.target_group_key, `${CLAIM}:1`);
    assert.equal(validateNotificationEnvelope(env).valid, true);
    assert.equal(
      w.outbox[0].idempotency_key,
      `com09:outbox:${SHOP}:EVT-COM-09-14:resolve:${CLAIM}:1:a1`
    );

    const still = world(UNPAID);
    still.alerts.push({ tier: 1, resolved: false, id: 'a1' });
    assert.equal(await resolveOpen(still.tx, open), 0);
    assert.equal(still.outbox.length + Number(still.alerts[0].resolved), 0);
  });

  it('AC-CLM-04-12 the envelope fingerprint is claim_id:aging_tier', () => {
    const check = validateNotificationEnvelope(
      unpaidEnvelope(SHOP, CLAIM, ACCOUNT, 1, 3, NOW, null)
    );
    assert.equal(check.sourceFingerprint, `${CLAIM}:3`);
  });
});
