import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { resolveBillingRenewalEnabled, validateConfig } from '@shipde/config';
import {
  assertRenewalOpen,
  authorizeSePay,
  bankTransactionTime,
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
import type { RbacService } from '../rbac/rbac.service';
import { RenewalService } from './renewal.service';
import type { BillingActor } from './billing.service';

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
  await assert.rejects(deliver({ transferType: ['out'], content: '' }, tx), { status: 400 });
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

/** A transaction double for one webhook delivery that matches an intent. */
function settlement(intent: { status: string; expires_at: Date }) {
  const stored: Record<string, unknown>[] = [];
  const writes: { model: string; data: Record<string, unknown> }[] = [];
  const record = (model: string) => async (args: { data: Record<string, unknown> }) => {
    writes.push({ model, data: args.data });
    return args.data;
  };
  const tx = {
    $queryRaw: async () => [],
    billingBankTransaction: {
      createMany: async (args: { data: Record<string, unknown> }) => {
        stored.push(args.data);
        return { count: 1 };
      },
      update: record('receipt'),
    },
    paymentIntent: {
      findUnique: async () => ({ id: 'intent', merchant_id: 'shop' }),
      findFirstOrThrow: async () => ({
        id: 'intent',
        merchant_id: 'shop',
        amount_vnd: 100,
        ...intent,
        price: { plan_id: 'basic', term_months: 1 },
      }),
      update: record('intent'),
    },
    auditLog: { create: record('audit') },
    shopSubscription: { findUnique: async () => null, upsert: async () => ({}) },
  };
  const statuses = () => writes.filter((w) => w.model === 'intent').map((w) => w.data.status);
  return { tx, stored, statuses };
}

/** Vietnam wall-clock text for an instant, as SePay sends it. */
const vnText = (at: Date) =>
  new Date(+at + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ');

describe('D9 bank transaction time decides the deadline', () => {
  test('parses Vietnam local time explicitly as UTC+7 and rejects invalid or future values', () => {
    const now = new Date('2026-12-09T10:00:00Z');
    assert.equal(
      bankTransactionTime('2026-12-09 16:59:59', now)?.toISOString(),
      '2026-12-09T09:59:59.000Z'
    );
    // Up to 10 minutes of clock skew is accepted; more is treated as invalid.
    assert.ok(bankTransactionTime('2026-12-09 17:10:00', now));
    assert.equal(bankTransactionTime('2026-12-09 17:10:01', now), null);
    assert.equal(bankTransactionTime('2027-01-01 00:00:00', now), null);
    for (const bad of [
      undefined,
      null,
      1765274400,
      '',
      '2026-02-30 10:00:00',
      '2026-12-09 24:00:00',
      '2026-12-09T09:00:00Z',
      '09/12/2026 10:00:00',
    ])
      assert.equal(bankTransactionTime(bad, now), null, String(bad));
  });

  test('an on-time transfer whose webhook arrives after the deadline pays the intent', async () => {
    const expires_at = new Date(Date.now() - 5 * 60000);
    for (const status of ['PENDING', 'EXPIRED']) {
      const run = settlement({ status, expires_at });
      await deliver(
        {
          transferType: 'in',
          content: 'SDABCDEFGH',
          transactionDate: vnText(new Date(+expires_at - 60000)),
        },
        run.tx
      );
      assert.equal(run.stored[0]?.transaction_date_fallback, false);
      assert.equal(
        (run.stored[0]?.transaction_date as Date).toISOString(),
        new Date(+expires_at - 60000).toISOString().replace(/\.\d{3}Z$/, '.000Z')
      );
      assert.deepEqual(run.statuses(), ['PAID'], status);
    }
  });

  test('a transfer made after the deadline is not paid, as before', async () => {
    const expires_at = new Date(Date.now() - 5 * 60000);
    const run = settlement({ status: 'PENDING', expires_at });
    await deliver(
      {
        transferType: 'in',
        content: 'SDABCDEFGH',
        transactionDate: vnText(new Date(+expires_at + 1000)),
      },
      run.tx
    );
    assert.deepEqual(run.statuses(), []);
  });

  test('a missing transactionDate falls back to the receive time and records the fallback', async () => {
    const late = settlement({ status: 'PENDING', expires_at: new Date(Date.now() - 1000) });
    await deliver({ transferType: 'in', content: 'SDABCDEFGH' }, late.tx);
    assert.equal(late.stored[0]?.transaction_date, null);
    assert.equal(late.stored[0]?.transaction_date_fallback, true);
    assert.ok(late.stored[0]?.received_at instanceof Date);
    assert.deepEqual(late.statuses(), []);
    const open = settlement({ status: 'PENDING', expires_at: new Date(Date.now() + 60000) });
    await deliver({ transferType: 'in', content: 'SDABCDEFGH' }, open.tx);
    assert.deepEqual(open.statuses(), ['PAID']);
  });

  test('a future transactionDate is rejected and cannot rescue a late payment', async () => {
    const expires_at = new Date(Date.now() - 1000);
    const run = settlement({ status: 'EXPIRED', expires_at });
    await deliver(
      {
        transferType: 'in',
        content: 'SDABCDEFGH',
        transactionDate: vnText(new Date(Date.now() + 3600000)),
      },
      run.tx
    );
    assert.equal(run.stored[0]?.transaction_date, null);
    assert.equal(run.stored[0]?.transaction_date_fallback, true);
    assert.deepEqual(run.statuses(), []);
  });
});

describe('D10 renewal stays closed in production until opened', () => {
  test('defaults off in production, on in development and test, explicit values win', () => {
    assert.equal(resolveBillingRenewalEnabled({ NODE_ENV: 'production' }), false);
    assert.equal(resolveBillingRenewalEnabled({ NODE_ENV: 'test' }), true);
    assert.equal(resolveBillingRenewalEnabled({ NODE_ENV: 'development' }), true);
    assert.equal(resolveBillingRenewalEnabled({}), true);
    assert.equal(
      resolveBillingRenewalEnabled({ NODE_ENV: 'production', BILLING_RENEWAL_ENABLED: 'true' }),
      true
    );
    assert.equal(
      resolveBillingRenewalEnabled({ NODE_ENV: 'test', BILLING_RENEWAL_ENABLED: 'false' }),
      false
    );
    // Fail closed on a value the validator rejects.
    assert.equal(
      resolveBillingRenewalEnabled({ NODE_ENV: 'test', BILLING_RENEWAL_ENABLED: 'yes' }),
      false
    );
    const env = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://localhost:5432/unit',
      S3_ACCESS_KEY: 'unit',
      S3_SECRET_KEY: 'unit',
    };
    assert.equal(validateConfig(env).BILLING_RENEWAL_ENABLED, true);
    assert.throws(
      () => validateConfig({ ...env, BILLING_RENEWAL_ENABLED: '1' }),
      (err: { invalidFields: string[] }) =>
        err.invalidFields.some((f) => f.startsWith('BILLING_RENEWAL_ENABLED'))
    );
  });

  test('plan list and payment intent creation answer RENEWAL_NOT_ACTIVE while closed', async () => {
    const old = process.env.BILLING_RENEWAL_ENABLED;
    process.env.BILLING_RENEWAL_ENABLED = 'false';
    const db = {
      $transaction: async () => assert.fail('a closed renewal must not open a transaction'),
    };
    const service = new RenewalService(db as unknown as PrismaService, {} as RbacService);
    const actor = { userId: 'u', merchantId: 'm' } as BillingActor;
    const closed = (err: { code?: string; getStatus?: () => number }) =>
      err.code === 'RENEWAL_NOT_ACTIVE' && err.getStatus?.() === 409;
    try {
      assert.throws(() => assertRenewalOpen(), closed);
      await assert.rejects(async () => service.plans(actor), closed);
      await assert.rejects(async () => service.create(actor, { price_id: 'basic-1-VAT8' }), closed);
    } finally {
      if (old === undefined) delete process.env.BILLING_RENEWAL_ENABLED;
      else process.env.BILLING_RENEWAL_ENABLED = old;
    }
  });

  test('a receipt that arrives while renewal is closed is stored unmatched', async () => {
    const old = process.env.BILLING_RENEWAL_ENABLED;
    process.env.BILLING_RENEWAL_ENABLED = 'false';
    try {
      const run = settlement({ status: 'PENDING', expires_at: new Date(Date.now() + 60000) });
      await deliver({ transferType: 'in', content: 'SDABCDEFGH' }, run.tx);
      assert.equal(run.stored.length, 1);
      assert.deepEqual(run.statuses(), []);
    } finally {
      if (old === undefined) delete process.env.BILLING_RENEWAL_ENABLED;
      else process.env.BILLING_RENEWAL_ENABLED = old;
    }
  });
});
