import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  authorizeSePay,
  extractCode,
  paymentCode,
  periodAfterPayment,
  priceTotal,
  subscriptionStatus,
  transferDecision,
} from './renewal-rules';

import { SepayService } from './sepay.service';
import { renewalQr } from './renewal-qr';
import { RenewalMaintenance } from './renewal-maintenance';
import type { PrismaService } from '../prisma/prisma.service';

async function deliver(body: Record<string, unknown>, tx: Record<string, unknown>) {
  const db = { $transaction: (run: (client: typeof tx) => Promise<void>) => run(tx) };
  const keys = ['BILLING_BANK_BIN', 'BILLING_BANK_ACCOUNT_NO', 'BILLING_BANK_ACCOUNT_NAME'];
  const old = keys.map((k) => process.env[k]);
  try {
    Object.assign(process.env, {
      BILLING_BANK_BIN: '000000',
      BILLING_BANK_ACCOUNT_NO: '00000001',
      BILLING_BANK_ACCOUNT_NAME: 'Fixture',
    });
    await new SepayService(db as unknown as PrismaService).receive({
      accountNumber: '00000001',
      id: 1,
      transferAmount: 100,
      ...body,
    });
  } finally {
    keys.forEach((k, i) => {
      if (old[i] === undefined) delete process.env[k];
      else process.env[k] = old[i];
    });
  }
}

test('a duplicate receipt short-circuits before looking up a shop or extending a plan', async () => {
  // Any further lookup would hit a missing fake delegate and reject.
  await deliver(
    { transferType: 'in', content: 'SDABCDEFGH' },
    { billingBankTransaction: { createMany: async () => ({ count: 0 }) } }
  );
});

test('an unknown code is stored unmatched and an outgoing transfer is ignored', async () => {
  const stored: unknown[] = [];
  const lookups: unknown[] = [];
  const tx = {
    billingBankTransaction: {
      createMany: async (args: { data: unknown }) => {
        stored.push(args.data);
        return { count: 1 };
      },
    },
    paymentIntent: {
      findUnique: async (args: unknown) => {
        lookups.push(args);
        return null;
      },
    },
  };
  await deliver({ transferType: 'in', content: 'Thanh toan SDZZZZZZZZ' }, tx);
  assert.equal(stored.length, 1);
  assert.equal((stored[0] as { code: string }).code, 'SDZZZZZZZZ');
  assert.equal(lookups.length, 1);
  await deliver({ transferType: 'out', content: 'SDZZZZZZZZ' }, tx);
  assert.equal(stored.length, 1);
});

test('expiry sweep moves ACTIVE to GRACE at period end and to EXPIRED after the grace days', async () => {
  const calls: { where: Record<string, unknown>; data: unknown }[] = [];
  const updateMany = async (args: { where: Record<string, unknown>; data: unknown }) => {
    calls.push(args);
    return { count: 0 };
  };
  const db = { shopSubscription: { updateMany }, paymentIntent: { updateMany } };
  const now = new Date('2026-12-31T17:00:00Z');
  const cutoff = new Date('2026-12-24T17:00:00Z');
  const old = process.env.BILLING_GRACE_DAYS;
  delete process.env.BILLING_GRACE_DAYS;
  try {
    await new RenewalMaintenance(db as unknown as PrismaService).sweep(now);
  } finally {
    if (old !== undefined) process.env.BILLING_GRACE_DAYS = old;
  }
  assert.deepEqual(calls[0], {
    where: { status: 'ACTIVE', period_end: { lte: now, gt: cutoff } },
    data: { status: 'GRACE' },
  });
  assert.deepEqual(calls[1], {
    where: { status: { in: ['ACTIVE', 'GRACE'] }, period_end: { lte: cutoff } },
    data: { status: 'EXPIRED' },
  });
  assert.deepEqual(calls[2]?.data, { status: 'EXPIRED' });
  assert.equal(calls.length, 3);
});

test('QR image retrieval uses fake HTTP and refuses non-PNG responses', async () => {
  const get = async () =>
    new Response(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), {
      headers: { 'content-type': 'image/png' },
    });
  assert.match(await renewalQr('https://example.invalid/qr', get), /^data:image\/png;base64,/);
  await assert.rejects(
    renewalQr('https://example.invalid/qr', async () => new Response('unavailable'))
  );
});

describe('prepaid renewal', () => {
  test('40-bit base32 code survives bank memo normalization', () => {
    const code = paymentCode();
    assert.match(code, /^SD[A-Z2-7]{8}$/);
    assert.equal(extractCode(null, 'FT: ' + code.toLowerCase()), code);
    assert.equal(extractCode(code, ''), code);
    assert.equal(extractCode(null, code + 'X'), null);
    assert.equal(extractCode(null, code + ' SDABCDEFGH'), null);
    assert.equal(extractCode(null, 'unrelated'), null);
  });
  test('requires a configured, exact Apikey credential', () => {
    const key = paymentCode();
    assert.doesNotThrow(() => authorizeSePay('Apikey ' + key, key));
    for (const header of [undefined, 'Bearer ' + key, 'Apikey ', 'Apikey ' + key + 'x'])
      assert.throws(() => authorizeSePay(header, key));
    assert.throws(() => authorizeSePay('Apikey ', ''));
  });
  test('exact inbound only, under and over require review', () => {
    assert.equal(transferDecision('in', 99, 100), 'MISMATCH');
    assert.equal(transferDecision('in', 101, 100), 'MISMATCH');
    assert.equal(transferDecision('in', 100, 100), 'PAID');
    assert.equal(transferDecision('out', 100, 100), 'IGNORE');
    assert.equal(transferDecision('in', 100, null), 'UNMATCHED');
  });
  test('calendar months clamp locally and preserve remaining paid time', () => {
    const now = new Date('2024-01-01T00:00:00Z');
    const end = new Date('2024-01-30T19:45:00Z');
    assert.equal(
      periodAfterPayment(now, end, 1).period_end.toISOString(),
      '2024-02-28T19:45:00.000Z'
    );
    assert.deepEqual(periodAfterPayment(end, now, 12).period_start, end);
    assert.equal(
      periodAfterPayment(end, null, 12).period_end.toISOString(),
      '2025-01-30T19:45:00.000Z'
    );
  });
  test('inclusive expiry boundaries and integer VAT rounding', () => {
    const end = new Date('2026-12-09T17:00:00Z');
    assert.equal(subscriptionStatus(end, new Date(+end - 1), 7), 'ACTIVE');
    assert.equal(subscriptionStatus(end, end, 7), 'GRACE');
    assert.equal(subscriptionStatus(end, new Date(+end + 7 * 86400000), 7), 'EXPIRED');
    assert.equal(priceTotal(106, 'VAT8'), 114);
    assert.equal(priceTotal(106, 'VAT10'), 117);
    assert.equal(priceTotal(106, 'KCT'), 106);
  });
});
