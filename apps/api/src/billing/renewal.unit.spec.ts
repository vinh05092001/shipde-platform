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
  settlementGraceMinutes,
  subscriptionStatus,
  transferDecision,
} from './renewal-rules';

import { SepayService } from './sepay.service';
import { renewalQr } from './renewal-qr';
import { RenewalMaintenance } from './renewal-maintenance';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { intentView, RenewalService } from './renewal.service';
import type { PaymentIntent } from '@prisma/client';
import type { BillingActor } from './billing.service';

async function deliver(
  body: Record<string, unknown>,
  tx: Record<string, unknown>,
  env: Record<string, string | undefined> = {
    BILLING_BANK_BIN: '000000',
    BILLING_BANK_ACCOUNT_NO: '00000001',
    BILLING_BANK_ACCOUNT_NAME: 'Fixture',
  }
) {
  const db = { $transaction: (run: (client: typeof tx) => Promise<void>) => run(tx) };
  const keys = ['BILLING_BANK_BIN', 'BILLING_BANK_ACCOUNT_NO', 'BILLING_BANK_ACCOUNT_NAME'];
  const old = keys.map((k) => process.env[k]);
  try {
    for (const k of keys) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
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
function settlement(
  intent: { status: string; expires_at: Date },
  otherPaid: { id: string; paid_at: Date } | null = null,
  otherOpen: { id: string }[] = []
) {
  const closedOthers: { where: Record<string, unknown>; data: Record<string, unknown> }[] = [];
  const renewals: unknown[] = [];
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
      findFirst: async () => otherPaid,
      findMany: async () => otherOpen,
      updateMany: async (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        closedOthers.push(args);
        return { count: otherOpen.length };
      },
      findFirstOrThrow: async () => ({
        id: 'intent',
        merchant_id: 'shop',
        amount_vnd: 100,
        created_at: new Date(+intent.expires_at - 30 * 60000),
        ...intent,
        price: { plan_id: 'basic', term_months: 1 },
      }),
      update: record('intent'),
    },
    auditLog: { create: record('audit') },
    shopSubscription: {
      findUnique: async () => null,
      upsert: async (args: unknown) => {
        renewals.push(args);
        return {};
      },
    },
  };
  const statuses = () => writes.filter((w) => w.model === 'intent').map((w) => w.data.status);
  return { tx, stored, statuses, writes, renewals, closedOthers };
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

  test('D16: an exact receipt while renewal is closed is linked and held for review, not settled', async () => {
    const old = process.env.BILLING_RENEWAL_ENABLED;
    process.env.BILLING_RENEWAL_ENABLED = 'false';
    try {
      const run = settlement({ status: 'PENDING', expires_at: new Date(Date.now() + 60000) });
      await deliver({ transferType: 'in', content: 'SDABCDEFGH' }, run.tx);
      assert.equal(run.stored.length, 1);
      // The intent stops showing bank details, so reopening renewal never asks for this money again.
      assert.deepEqual(run.statuses(), ['REVIEW']);
      assert.equal(run.renewals.length, 0);
      const receipt = run.writes.find((w) => w.model === 'receipt');
      assert.deepEqual(receipt?.data, { intent_id: 'intent', settled: false });
      const audit = run.writes.find((w) => w.model === 'audit');
      assert.equal((audit?.data.new_value as { reason?: string }).reason, 'RENEWAL_CLOSED');
      assert.equal(run.closedOthers.length, 0);
    } finally {
      if (old === undefined) delete process.env.BILLING_RENEWAL_ENABLED;
      else process.env.BILLING_RENEWAL_ENABLED = old;
    }
  });
});

describe('D11 only an exact string "in" direction can settle a receipt', () => {
  test('array, object, wrong-case, numeric or missing directions are refused before storage', async () => {
    const malformed: unknown[] = [
      ['in'],
      ['out'],
      { toString: () => 'in' },
      'IN',
      ' in',
      1,
      null,
      undefined,
    ];
    for (const transferType of malformed) {
      const run = settlement({ status: 'PENDING', expires_at: new Date(Date.now() + 60000) });
      const body: Record<string, unknown> = { content: 'SDABCDEFGH' };
      if (transferType !== undefined) body.transferType = transferType;
      await assert.rejects(deliver(body, run.tx), { status: 400 }, String(transferType));
      assert.equal(run.stored.length, 0, String(transferType));
      assert.deepEqual(run.statuses(), [], String(transferType));
    }
    const outgoing = settlement({ status: 'PENDING', expires_at: new Date(Date.now() + 60000) });
    await deliver({ transferType: 'out', content: 'SDABCDEFGH' }, outgoing.tx);
    assert.equal(outgoing.stored.length, 0);
    assert.deepEqual(outgoing.statuses(), []);
  });
});

const bankEnv = {
  BILLING_BANK_BIN: '000000',
  BILLING_BANK_ACCOUNT_NO: '00000001',
  BILLING_BANK_ACCOUNT_NAME: 'Fixture',
};
async function withEnv<T>(env: Record<string, string | undefined>, run: () => T | Promise<T>) {
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await run();
  } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
const intentRow = (status: string, expires_at: Date) =>
  ({
    id: 'a0000000-0000-4000-8000-000000000001',
    merchant_id: 'shop',
    price_id: 'basic-1',
    amount_vnd: 100,
    payment_code: 'SDABCDEFGH',
    status,
    created_at: new Date(+expires_at - 30 * 60000),
    expires_at,
    paid_at: null,
    period_start: null,
    period_end: null,
  }) as PaymentIntent;

describe('D12 closed renewal never returns payment instructions', () => {
  test('the intent read and its QR answer RENEWAL_NOT_ACTIVE while closed', async () => {
    await withEnv({ BILLING_RENEWAL_ENABLED: 'false', ...bankEnv }, async () => {
      const db = {
        $transaction: async () => assert.fail('a closed renewal must not read an intent'),
      };
      const service = new RenewalService(db as unknown as PrismaService, {} as RbacService);
      const actor = { userId: 'u', merchantId: 'm' } as BillingActor;
      await assert.rejects(
        async () => service.intent(actor, 'a0000000-0000-4000-8000-000000000001'),
        (err: { code?: string; getStatus?: () => number }) =>
          err.code === 'RENEWAL_NOT_ACTIVE' && err.getStatus?.() === 409
      );
    });
  });

  test('the overview drops the pending intent while closed', async () => {
    const row = intentRow('PENDING', new Date(Date.now() + 10 * 60000));
    const overview = (enabled: string) =>
      withEnv({ BILLING_RENEWAL_ENABLED: enabled, ...bankEnv }, () => {
        const tx = {
          deviceSession: {
            findFirst: async () => ({
              id: 's',
              status: 'ACTIVE',
              expires_at: new Date(Date.now() + 3600000),
              last_active_at: new Date(),
            }),
          },
          user: {
            findFirst: async () => ({ role: 'OWNER', custom_role_id: null }),
            findUnique: async () => ({ status: 'active', merchant_id: 'm' }),
          },
          shopSubscription: { findUnique: async () => null },
          paymentIntent: { findMany: async () => [], findFirst: async () => row },
        };
        const db = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) };
        const rbac = { getActorPermissions: async () => [] };
        return new RenewalService(
          db as unknown as PrismaService,
          rbac as unknown as RbacService
        ).subscription({ userId: 'u', merchantId: 'm', sessionId: 's' } as BillingActor);
      });
    assert.equal((await overview('true')).pending?.status, 'PENDING');
    assert.ok((await overview('true')).pending?.bank);
    assert.equal((await overview('false')).pending, null);
  });
});

describe('D13 a settlement grace window follows the transfer deadline', () => {
  test('defaults to 30 minutes, is configurable and rejects invalid values', () => {
    assert.equal(settlementGraceMinutes({}), 30);
    assert.equal(settlementGraceMinutes({ BILLING_SETTLEMENT_GRACE_MINUTES: '45' }), 45);
    assert.equal(settlementGraceMinutes({ BILLING_SETTLEMENT_GRACE_MINUTES: '0' }), 0);
    for (const bad of ['', '-1', '1.5', 'abc', '100000'])
      assert.throws(
        () => settlementGraceMinutes({ BILLING_SETTLEMENT_GRACE_MINUTES: bad }),
        /Invalid/,
        bad
      );
  });

  test('inside the window an elapsed intent reads CHECKING without bank details', async () => {
    await withEnv({ ...bankEnv, BILLING_SETTLEMENT_GRACE_MINUTES: undefined }, () => {
      const now = new Date('2026-12-09T10:00:00Z');
      const at = (minutes: number) => new Date(+now + minutes * 60000);
      const open = intentView(intentRow('PENDING', at(5)), now);
      assert.equal(open.status, 'PENDING');
      assert.ok(open.bank);
      for (const status of ['PENDING', 'EXPIRED']) {
        const checking = intentView(intentRow(status, at(-10)), now);
        assert.equal(checking.status, 'CHECKING', status);
        assert.equal(checking.bank, null);
        assert.equal(intentView(intentRow(status, at(0)), now).status, 'CHECKING', status);
        assert.equal(intentView(intentRow(status, at(-30)), now).status, 'EXPIRED', status);
        assert.equal(intentView(intentRow(status, at(-31)), now).bank, null);
      }
      assert.equal(intentView(intentRow('PAID', at(-10)), now).status, 'PAID');
      assert.equal(intentView(intentRow('MISMATCH', at(-10)), now).status, 'MISMATCH');
    });
  });

  test('a new request is refused while an earlier one is open or being checked', async () => {
    const attempt = (earlier: PaymentIntent | null) =>
      withEnv({ BILLING_RENEWAL_ENABLED: 'true', ...bankEnv }, () => {
        const created: unknown[] = [];
        const tx = {
          $queryRaw: async () => [],
          deviceSession: { findFirst: async () => ({ id: 's' }) },
          user: { findFirst: async () => ({ role: 'OWNER', custom_role_id: null }) },
          planPrice: {
            findFirst: async () => ({ id: 'basic-1', net_vnd: 100, vat_treatment: 'KCT' }),
          },
          paymentIntent: {
            findFirst: async () => earlier,
            createManyAndReturn: async (args: { data: Record<string, unknown> }) => {
              created.push(args.data);
              return [{ ...intentRow('PENDING', new Date(Date.now() + 30 * 60000)), ...args.data }];
            },
          },
        };
        const db = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) };
        const rbac = { lockAndAuthorizeActor: async () => ({ permSet: new Set() }) };
        const service = new RenewalService(
          db as unknown as PrismaService,
          rbac as unknown as RbacService
        );
        return service
          .create({ userId: 'u', merchantId: 'm', sessionId: 's' } as BillingActor, {
            price_id: 'basic-1',
          })
          .then((view) => ({ view, created }));
      });
    const inProgress = (err: { code?: string; getStatus?: () => number }) =>
      err.code === 'PAYMENT_IN_PROGRESS' && err.getStatus?.() === 409;
    // An open intent for another price, or an elapsed one still inside the window, blocks a new one.
    const other = { ...intentRow('PENDING', new Date(Date.now() + 60000)), price_id: 'pro-1' };
    await assert.rejects(attempt(other), inProgress);
    await assert.rejects(attempt(intentRow('EXPIRED', new Date(Date.now() - 60000))), inProgress);
    await assert.rejects(attempt(intentRow('PENDING', new Date(Date.now() - 60000))), inProgress);
    // The same open price is reused, and with no blocking intent a new one is created.
    const same = intentRow('PENDING', new Date(Date.now() + 60000));
    const reused = await attempt(same);
    assert.equal(reused.view.id, same.id);
    assert.equal(reused.created.length, 0);
    const fresh = await attempt(null);
    assert.equal(fresh.created.length, 1);
    assert.equal(fresh.view.status, 'PENDING');
  });

  test('a receipt for an older intent after another intent was paid goes to review', async () => {
    const run = settlement(
      { status: 'EXPIRED', expires_at: new Date(Date.now() - 60 * 60000) },
      { id: 'newer', paid_at: new Date() }
    );
    await deliver(
      {
        transferType: 'in',
        content: 'SDABCDEFGH',
        transactionDate: vnText(new Date(Date.now() - 61 * 60000)),
      },
      run.tx
    );
    // D17: an exact payment held for review reads REVIEW, not as a wrong amount (MISMATCH).
    assert.deepEqual(run.statuses(), ['REVIEW']);
    assert.equal(run.renewals.length, 0);
    const receipt = run.writes.find((w) => w.model === 'receipt');
    assert.equal(receipt?.data.settled, false);
    const audit = run.writes.find((w) => w.model === 'audit');
    assert.equal(audit?.data.action, 'PAYMENT_MISMATCH');
    assert.equal((audit?.data.new_value as { reason?: string }).reason, 'ANOTHER_INTENT_PAID');
  });
});

describe('D15 one settled payment closes every other open checkout of the shop', () => {
  test("settling an intent supersedes the shop's other open intents in the same transaction", async () => {
    const run = settlement(
      { status: 'EXPIRED', expires_at: new Date(Date.now() - 40 * 60000) },
      null,
      [{ id: 'replacement' }]
    );
    await deliver(
      {
        transferType: 'in',
        content: 'SDABCDEFGH',
        transactionDate: vnText(new Date(Date.now() - 41 * 60000)),
      },
      run.tx
    );
    assert.deepEqual(run.statuses(), ['PAID']);
    assert.equal(run.renewals.length, 1);
    assert.equal(run.closedOthers.length, 1);
    assert.deepEqual(run.closedOthers[0]?.data, { status: 'SUPERSEDED' });
    const where = run.closedOthers[0]?.where as {
      merchant_id: string;
      id: { in: string[] };
      status: { in: string[] };
    };
    assert.equal(where.merchant_id, 'shop');
    assert.deepEqual(where.id, { in: ['replacement'] });
    assert.deepEqual(where.status, { in: ['PENDING', 'EXPIRED'] });
    const renewed = run.writes.find(
      (w) => w.model === 'audit' && w.data.action === 'SUBSCRIPTION_RENEWED'
    );
    assert.deepEqual((renewed?.data.new_value as { superseded?: string[] }).superseded, [
      'replacement',
    ]);
  });

  test('the open-intent lookup excludes the paid intent and covers PENDING and the grace window', async () => {
    const run = settlement({ status: 'PENDING', expires_at: new Date(Date.now() + 60000) });
    const queries: unknown[] = [];
    run.tx.paymentIntent.findMany = async (args?: unknown) => {
      queries.push(args);
      return [];
    };
    await deliver({ transferType: 'in', content: 'SDABCDEFGH' }, run.tx);
    assert.deepEqual(run.statuses(), ['PAID']);
    const where = (queries[0] as { where: Record<string, unknown> }).where;
    assert.equal(where.merchant_id, 'shop');
    assert.deepEqual(where.id, { not: 'intent' });
    const or = where.OR as Record<string, unknown>[];
    assert.deepEqual(or[0], { status: 'PENDING' });
    assert.equal(or[1]?.status, 'EXPIRED');
    assert.equal(run.closedOthers.length, 0, 'nothing to close, nothing written');
  });

  test('a superseded intent returns no bank details and its late exact receipt is held for review', async () => {
    await withEnv(bankEnv, async () => {
      const now = new Date('2026-12-09T10:00:00Z');
      const view = intentView(intentRow('SUPERSEDED', new Date(+now + 10 * 60000)), now);
      assert.equal(view.status, 'SUPERSEDED');
      assert.equal(view.bank, null);
      assert.equal(intentView(intentRow('REVIEW', new Date(+now + 10 * 60000)), now).bank, null);
    });
    const run = settlement(
      { status: 'SUPERSEDED', expires_at: new Date(Date.now() + 10 * 60000) },
      { id: 'original', paid_at: new Date() }
    );
    await deliver({ transferType: 'in', content: 'SDABCDEFGH' }, run.tx);
    assert.deepEqual(run.statuses(), ['REVIEW']);
    assert.equal(run.renewals.length, 0);
    const receipt = run.writes.find((w) => w.model === 'receipt');
    assert.deepEqual(receipt?.data, { intent_id: 'intent', settled: false });
  });
});

describe('D16 money received while renewal is closed is never solicited again', () => {
  const owner = {
    deviceSession: {
      findFirst: async () => ({
        id: 's',
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3600000),
        last_active_at: new Date(),
      }),
    },
    user: {
      findFirst: async () => ({ role: 'OWNER', custom_role_id: null }),
      findUnique: async () => ({ status: 'active', merchant_id: 'm' }),
    },
  };
  const held = intentRow('REVIEW', new Date(Date.now() - 60 * 60000));
  const lookup = async (args: { where: { status: unknown } }) =>
    args.where.status === 'REVIEW' ? held : null;

  test('after reopening, the overview shows the held payment without bank details', async () => {
    const tx = {
      ...owner,
      shopSubscription: { findUnique: async () => null },
      paymentIntent: { findMany: async () => [], findFirst: lookup },
    };
    const db = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) };
    const rbac = { getActorPermissions: async () => [] };
    const overview = await withEnv({ BILLING_RENEWAL_ENABLED: 'true', ...bankEnv }, () =>
      new RenewalService(
        db as unknown as PrismaService,
        rbac as unknown as RbacService
      ).subscription({ userId: 'u', merchantId: 'm', sessionId: 's' } as BillingActor)
    );
    assert.equal(overview.pending?.status, 'REVIEW');
    assert.equal(overview.pending?.bank, null);
  });

  test('a new request is refused while a held payment awaits review', async () => {
    const created: unknown[] = [];
    const tx = {
      ...owner,
      $queryRaw: async () => [],
      planPrice: {
        findFirst: async () => ({ id: 'basic-1', net_vnd: 100, vat_treatment: 'KCT' }),
      },
      paymentIntent: {
        findMany: async () => [],
        findFirst: lookup,
        createManyAndReturn: async (args: unknown) => {
          created.push(args);
          return [];
        },
      },
    };
    const db = { $transaction: (run: (client: typeof tx) => unknown) => run(tx) };
    const rbac = { lockAndAuthorizeActor: async () => ({ permSet: new Set() }) };
    await withEnv({ BILLING_RENEWAL_ENABLED: 'true', ...bankEnv }, () =>
      assert.rejects(
        new RenewalService(db as unknown as PrismaService, rbac as unknown as RbacService).create(
          { userId: 'u', merchantId: 'm', sessionId: 's' } as BillingActor,
          { price_id: 'basic-1' }
        ),
        (err: { code?: string }) => err.code === 'PAYMENT_IN_PROGRESS'
      )
    );
    assert.equal(created.length, 0);
  });

  test('receipt intake needs only the receiving account, not the QR display settings', async () => {
    const stored: unknown[] = [];
    const tx = {
      billingBankTransaction: {
        createMany: async (args: { data: unknown }) => {
          stored.push(args.data);
          return { count: 1 };
        },
      },
      paymentIntent: { findUnique: async () => null },
    };
    await deliver({ transferType: 'in', content: 'SDZZZZZZZZ' }, tx, {
      BILLING_BANK_ACCOUNT_NO: '00000001',
      BILLING_BANK_BIN: undefined,
      BILLING_BANK_ACCOUNT_NAME: undefined,
    });
    assert.equal(stored.length, 1);
    // Another account's receipt is still ignored.
    await deliver({ transferType: 'in', content: 'SDZZZZZZZZ', accountNumber: '9' }, tx, {
      BILLING_BANK_ACCOUNT_NO: '00000001',
    });
    assert.equal(stored.length, 1);
  });
});
