import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { applyBodyParsers } from '../body-parsers';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { BillingModule } from './billing.module';
import { RenewalMaintenance } from './renewal-maintenance';
import { paymentCode, periodAfterPayment } from './renewal-rules';

test('shop checkout, concurrent bank delivery, isolation, reconciliation and expiry', async () => {
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url, 'A PostgreSQL test database is required');
  const settings = {
    DATABASE_URL: url,
    S3_ACCESS_KEY: randomUUID(),
    S3_SECRET_KEY: randomUUID(),
    BILLING_BANK_BIN: '000000',
    BILLING_BANK_ACCOUNT_NO: '00000001',
    BILLING_BANK_ACCOUNT_NAME: 'TEST SHOP',
    SEPAY_WEBHOOK_API_KEY: randomUUID(),
    BILLING_GRACE_DAYS: '7',
  };
  const renewalFlag = process.env.BILLING_RENEWAL_ENABLED;
  const previous = Object.fromEntries(Object.keys(settings).map((k) => [k, process.env[k]]));
  Object.assign(process.env, settings);
  const fixture = await Test.createTestingModule({ imports: [BillingModule] }).compile();
  const app = fixture.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 1024 * 1024);
  const db = app.get(PrismaService);
  const shop = randomUUID(),
    other = randomUUID(),
    first = randomInt(1000000000, 2000000000);
  const users: string[] = [];
  const http = request(app.getHttpServer());
  const root = '/api/v1/billing/';
  async function session(mid: string | null, role: RoleEnum) {
    const user = await db.user.create({
      data: {
        merchant_id: mid,
        full_name: 'Renewal fixture',
        role,
        status: 'active',
        password_hash: 'fixture',
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
      },
    });
    users.push(user.id);
    const sid = randomUUID();
    const { token } = signAccessToken(
      { sub: user.id, mid, sid, role, st: 'ACTIVE' },
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
      3600
    );
    await db.deviceSession.create({
      data: {
        id: sid,
        user_id: user.id,
        merchant_id: mid,
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        device_id: 'fixture',
        expires_at: new Date(Date.now() + 3600000),
        last_active_at: new Date(),
        // Platform admin routes require an MFA-assured session; shop sessions stay password-only.
        ...(role === 'PLATFORM_ADMIN'
          ? { auth_assurance: 'MFA', mfa_verified_at: new Date() }
          : {}),
      },
    });
    return 'Bearer ' + token;
  }
  try {
    await app.init();
    await app.get(RbacService).ensurePlatformSeed();
    await db.merchant.createMany({
      data: [shop, other].map((id) => ({ id, name: 'Renewal fixture', code: id })),
    });
    const owner = await session(shop, 'OWNER'),
      foreign = await session(other, 'OWNER'),
      admin = await session(null, 'PLATFORM_ADMIN');
    const get = (path: string, auth = owner) => http.get(root + path).set('Authorization', auth);
    const offers = (await get('plans').expect(200)).body.data;
    const plan = offers[0],
      laterPlan = offers.at(-1);
    const create = (price_id = plan.id) =>
      http
        .post(root + 'payment-intents')
        .set('Authorization', owner)
        .send({ price_id })
        .expect(201);
    const intent = (await create()).body.data;
    assert.equal((await create()).body.data.id, intent.id);
    assert.equal(new URL(intent.bank.qr_url).searchParams.get('addInfo'), intent.payment_code);
    await get('payment-intents/' + intent.id, foreign).expect(404);
    await get('payment-intents/' + intent.id + '/qr', foreign).expect(404);
    assert.equal((await get('subscription', foreign)).body.data.pending, null);
    const receive = (
      id: number,
      code: string,
      amount: number,
      direction = 'in',
      transactionDate?: string
    ) =>
      http
        .post('/api/v1/webhooks/sepay')
        .set('Authorization', 'Apikey ' + settings.SEPAY_WEBHOOK_API_KEY)
        .send({
          id,
          accountNumber: settings.BILLING_BANK_ACCOUNT_NO,
          transferType: direction,
          transferAmount: amount,
          content: 'Payment ' + code,
          code: null,
          ...(transactionDate && { transactionDate }),
        })
        .expect(200, { success: true });
    await http.post('/api/v1/webhooks/sepay').send({}).expect(401);
    // D11: only the exact string 'in' can settle. Anything else stores nothing and pays nothing.
    for (const [n, transferType] of [
      [7, ['in']],
      [8, { value: 'in' }],
      [9, 'IN'],
      [10, null],
    ] as const)
      await http
        .post('/api/v1/webhooks/sepay')
        .set('Authorization', 'Apikey ' + settings.SEPAY_WEBHOOK_API_KEY)
        .send({
          id: first + n,
          accountNumber: settings.BILLING_BANK_ACCOUNT_NO,
          transferType,
          transferAmount: intent.amount_vnd,
          content: 'Payment ' + intent.payment_code,
        })
        .expect(400);
    assert.equal(
      await db.billingBankTransaction.count({
        where: { sepay_id: { in: [7, 8, 9, 10].map((n) => String(first + n)) } },
      }),
      0
    );
    assert.equal((await get('payment-intents/' + intent.id)).body.data.status, 'PENDING');
    // D13: one open request per shop. Another price is refused while this one is open.
    const busy = await http
      .post(root + 'payment-intents')
      .set('Authorization', owner)
      .send({ price_id: laterPlan.id });
    assert.equal(busy.status, 409);
    assert.equal(busy.body.error.code, 'PAYMENT_IN_PROGRESS');
    await receive(first, intent.payment_code, intent.amount_vnd, 'out');
    assert.equal((await get('payment-intents/' + intent.id)).body.data.status, 'PENDING');
    await Promise.all([
      receive(first, intent.payment_code, intent.amount_vnd),
      receive(first, intent.payment_code, intent.amount_vnd),
    ]);
    const subscription = (await get('subscription')).body.data;
    assert.equal(subscription.history.length, 1);
    assert.equal(subscription.current.status, 'ACTIVE');
    assert.equal((await get('payment-intents/' + intent.id)).body.data.status, 'PAID');
    const next = (await create(laterPlan.id)).body.data;
    await receive(first + 1, next.payment_code, next.amount_vnd - 1);
    assert.equal((await get('payment-intents/' + next.id)).body.data.status, 'MISMATCH');
    await receive(first + 2, 'unknown', next.amount_vnd);
    const queue = '/api/v1/admin/billing/unmatched';
    await http.get(queue).set('Authorization', owner).expect(403);
    assert.ok(
      (await http.get(queue).set('Authorization', admin).expect(200)).body.data.some(
        (r: { sepay_id: string }) => r.sepay_id === String(first + 2)
      )
    );
    const match = (id: number, auth = admin) =>
      http
        .post('/api/v1/admin/billing/transactions/' + id + '/match')
        .set('Authorization', auth)
        .send({ intent_id: next.id, reason: 'Verified bank reference' });
    await match(first + 1).expect(409);
    await match(first + 2, owner).expect(403);
    await match(first + 2).expect(200);
    await match(first + 2).expect(200);
    const current = (await get('subscription')).body.data.current;
    assert.equal(current.plan_name, plan.plan_name);
    assert.equal(current.period_start, subscription.current.period_start);
    assert.equal(current.period_end, subscription.current.period_end);
    assert.equal(
      current.paid_through,
      periodAfterPayment(
        new Date(current.period_end),
        null,
        laterPlan.term_months
      ).period_end.toISOString()
    );
    assert.equal(
      await db.auditLog.count({ where: { merchant_id: shop, action: 'PAYMENT_MANUALLY_MATCHED' } }),
      1
    );
    assert.equal(
      await db.auditLog.count({ where: { merchant_id: shop, action: 'SUBSCRIPTION_RENEWED' } }),
      2
    );
    // Move only our fixture behind the clock so a global scheduled sweep observes normal time.
    for (const [age, status] of [
      [1, 'GRACE'],
      [8, 'EXPIRED'],
    ] as const) {
      await db.shopSubscription.update({
        where: { merchant_id: shop },
        data: {
          period_start: new Date(Date.now() - 40 * 86400000),
          period_end: new Date(Date.now() - age * 86400000),
        },
      });
      await app.get(RenewalMaintenance).sweep();
      assert.equal(
        (await db.shopSubscription.findUniqueOrThrow({ where: { merchant_id: shop } })).status,
        status
      );
    }
    assert.equal((await db.merchant.findUniqueOrThrow({ where: { id: shop } })).status, 'active');

    // D9: the bank's transactionDate (Vietnam local time) decides the deadline, not webhook arrival.
    const vn = (at: Date) =>
      new Date(+at + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
    const expire = async (id: string, minutes = 10) => {
      const expires_at = new Date(Date.now() - minutes * 60000);
      await db.paymentIntent.update({ where: { id }, data: { expires_at, status: 'EXPIRED' } });
      return expires_at;
    };
    const onTime = (await create()).body.data;
    const onTimeDeadline = await expire(onTime.id);
    const madeAt = new Date(+onTimeDeadline - 60000);
    // D13: 10 minutes after the deadline the intent is still being checked: no bank details and
    // no new request until the settlement grace window (30 minutes) has passed.
    const checking = (await get('payment-intents/' + onTime.id)).body.data;
    assert.equal(checking.status, 'CHECKING');
    assert.equal(checking.bank, null);
    assert.equal((await get('subscription')).body.data.pending.status, 'CHECKING');
    await get('payment-intents/' + onTime.id + '/qr').expect(409);
    const again = await http
      .post(root + 'payment-intents')
      .set('Authorization', owner)
      .send({ price_id: laterPlan.id });
    assert.equal(again.status, 409);
    assert.equal(again.body.error.code, 'PAYMENT_IN_PROGRESS');
    for (let delivery = 0; delivery < 2; delivery++)
      await receive(first + 3, onTime.payment_code, onTime.amount_vnd, 'in', vn(madeAt));
    assert.equal((await get('payment-intents/' + onTime.id)).body.data.status, 'PAID');
    const onTimeReceipt = await db.billingBankTransaction.findUniqueOrThrow({
      where: { sepay_id: String(first + 3) },
    });
    assert.equal(
      onTimeReceipt.transaction_date?.toISOString(),
      new Date(Math.floor(+madeAt / 1000) * 1000).toISOString()
    );
    assert.equal(onTimeReceipt.transaction_date_fallback, false);
    assert.equal(onTimeReceipt.settled, true);
    assert.equal(
      await db.auditLog.count({ where: { merchant_id: shop, action: 'SUBSCRIPTION_RENEWED' } }),
      3
    );
    // D14: the shop paid a second request after the first one's grace window. The first, on-time
    // transfer is notified even later. It is kept for review instead of buying another term.
    const first2 = (await create()).body.data;
    const first2Deadline = await expire(first2.id, 40);
    assert.equal((await get('payment-intents/' + first2.id)).body.data.status, 'EXPIRED');
    assert.equal((await get('subscription')).body.data.pending, null);
    const second = (await create()).body.data;
    assert.notEqual(second.id, first2.id);
    await receive(first + 11, second.payment_code, second.amount_vnd);
    assert.equal((await get('payment-intents/' + second.id)).body.data.status, 'PAID');
    const paidThrough = (await get('subscription')).body.data.current.paid_through;
    await receive(
      first + 12,
      first2.payment_code,
      first2.amount_vnd,
      'in',
      vn(new Date(+first2Deadline - 60000))
    );
    // D17: an exact payment held for review reads REVIEW, not a wrong amount.
    assert.equal((await get('payment-intents/' + first2.id)).body.data.status, 'REVIEW');
    assert.equal((await get('subscription')).body.data.current.paid_through, paidThrough);
    const doubled = await db.billingBankTransaction.findUniqueOrThrow({
      where: { sepay_id: String(first + 12) },
    });
    assert.equal(doubled.settled, false);
    assert.equal(doubled.intent_id, first2.id);
    const review = await db.auditLog.findFirstOrThrow({
      where: { merchant_id: shop, action: 'PAYMENT_MISMATCH', entity_id: first2.id },
    });
    assert.equal((review.new_value as { reason?: string }).reason, 'ANOTHER_INTENT_PAID');
    assert.equal(
      await db.auditLog.count({ where: { merchant_id: shop, action: 'SUBSCRIPTION_RENEWED' } }),
      4
    );

    // D15: the original request's grace window ended, so the shop opened a replacement. The
    // original's on-time receipt then arrives: it pays, and the replacement is closed in the same
    // transaction (SUPERSEDED) so no screen keeps asking for a second transfer.
    const original = (await create()).body.data;
    const originalDeadline = await expire(original.id, 40);
    const replacement = (await create(laterPlan.id)).body.data;
    assert.notEqual(replacement.id, original.id);
    assert.ok(replacement.bank);
    await receive(
      first + 13,
      original.payment_code,
      original.amount_vnd,
      'in',
      vn(new Date(+originalDeadline - 60000))
    );
    assert.equal((await get('payment-intents/' + original.id)).body.data.status, 'PAID');
    const superseded = await get('payment-intents/' + replacement.id).expect(200);
    assert.equal(superseded.body.data.status, 'SUPERSEDED');
    assert.equal(superseded.body.data.bank, null);
    assert.equal(JSON.stringify(superseded.body).includes(settings.BILLING_BANK_ACCOUNT_NO), false);
    await get('payment-intents/' + replacement.id + '/qr').expect(409);
    const renewedOverview = (await get('subscription')).body.data;
    assert.equal(renewedOverview.pending, null);
    assert.equal(JSON.stringify(renewedOverview).includes(settings.BILLING_BANK_ACCOUNT_NO), false);
    // A transfer for the closed replacement is linked and held for review, never a second term.
    await receive(first + 14, replacement.payment_code, replacement.amount_vnd);
    assert.equal((await get('payment-intents/' + replacement.id)).body.data.status, 'REVIEW');
    assert.equal(
      (await get('subscription')).body.data.current.paid_through,
      renewedOverview.current.paid_through
    );
    const heldReplacement = await db.billingBankTransaction.findUniqueOrThrow({
      where: { sepay_id: String(first + 14) },
    });
    assert.equal(heldReplacement.settled, false);
    assert.equal(heldReplacement.intent_id, replacement.id);

    const late = (await create(laterPlan.id)).body.data;
    const lateDeadline = await expire(late.id, 40);
    await receive(
      first + 4,
      late.payment_code,
      late.amount_vnd,
      'in',
      vn(new Date(+lateDeadline + 1000))
    );
    assert.equal((await get('payment-intents/' + late.id)).body.data.status, 'EXPIRED');
    await receive(first + 5, late.payment_code, late.amount_vnd, 'in', '2026-02-30 10:00:00');
    const fallback = await db.billingBankTransaction.findUniqueOrThrow({
      where: { sepay_id: String(first + 5) },
    });
    assert.equal(fallback.transaction_date, null);
    assert.equal(fallback.transaction_date_fallback, true);
    assert.equal(fallback.settled, false);

    // D10: while closed, shop renewal answers RENEWAL_NOT_ACTIVE and receipts stay unmatched.
    process.env.BILLING_RENEWAL_ENABLED = 'false';
    for (const res of [
      await get('plans'),
      await http
        .post(root + 'payment-intents')
        .set('Authorization', owner)
        .send({ price_id: plan.id }),
    ]) {
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'RENEWAL_NOT_ACTIVE');
    }
    const parked = await db.paymentIntent.create({
      data: {
        merchant_id: shop,
        price_id: plan.id,
        amount_vnd: plan.amount_vnd,
        payment_code: paymentCode(),
        expires_at: new Date(Date.now() + 30 * 60000),
      },
    });
    await receive(first + 6, parked.payment_code, parked.amount_vnd);
    // D16: the receipt is linked to its intent and held for review; nothing is settled.
    assert.equal(
      (await db.paymentIntent.findUniqueOrThrow({ where: { id: parked.id } })).status,
      'REVIEW'
    );
    const parkedReceipt = await db.billingBankTransaction.findUniqueOrThrow({
      where: { sepay_id: String(first + 6) },
    });
    assert.equal(parkedReceipt.intent_id, parked.id);
    assert.equal(parkedReceipt.settled, false);
    // D12: an open checkout gets no payment instructions once renewal is closed.
    for (const path of ['payment-intents/' + parked.id, 'payment-intents/' + parked.id + '/qr']) {
      const res = await get(path);
      assert.equal(res.status, 409);
      assert.equal(res.body.error.code, 'RENEWAL_NOT_ACTIVE');
      assert.equal(JSON.stringify(res.body).includes(settings.BILLING_BANK_ACCOUNT_NO), false);
    }
    assert.equal((await get('subscription')).body.data.pending, null);
    assert.ok(
      (await http.get(queue).set('Authorization', admin).expect(200)).body.data.some(
        (r: { sepay_id: string }) => r.sepay_id === String(first + 6)
      )
    );
    // D16: reopening renewal never asks for the money received while it was closed.
    process.env.BILLING_RENEWAL_ENABLED = 'true';
    const reopened = (await get('subscription')).body.data;
    assert.equal(reopened.pending?.id, parked.id);
    assert.equal(reopened.pending?.status, 'REVIEW');
    assert.equal(reopened.pending?.bank, null);
    assert.equal(JSON.stringify(reopened).includes(settings.BILLING_BANK_ACCOUNT_NO), false);
    const parkedView = (await get('payment-intents/' + parked.id).expect(200)).body.data;
    assert.equal(parkedView.status, 'REVIEW');
    assert.equal(parkedView.bank, null);
    await get('payment-intents/' + parked.id + '/qr').expect(409);
    const blocked = await http
      .post(root + 'payment-intents')
      .set('Authorization', owner)
      .send({ price_id: plan.id });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'PAYMENT_IN_PROGRESS');
    // The webhook retry stays idempotent and changes nothing.
    await receive(first + 6, parked.payment_code, parked.amount_vnd);
    assert.equal((await get('payment-intents/' + parked.id)).body.data.status, 'REVIEW');
    // The platform resolves the held payment through the audited manual match, which renews.
    await http
      .post('/api/v1/admin/billing/transactions/' + (first + 6) + '/match')
      .set('Authorization', admin)
      .send({ intent_id: parked.id, reason: 'Received while renewal was closed' })
      .expect(200);
    assert.equal((await get('payment-intents/' + parked.id)).body.data.status, 'PAID');
    assert.equal((await get('subscription')).body.data.pending, null);
  } finally {
    await db.billingBankTransaction.deleteMany({
      where: {
        sepay_id: {
          in: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((n) => String(first + n)),
        },
      },
    });
    await db.paymentIntent.deleteMany({ where: { merchant_id: shop } });
    await db.shopSubscription.deleteMany({ where: { merchant_id: shop } });
    await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    await app.close();
    for (const [k, v] of Object.entries({ ...previous, BILLING_RENEWAL_ENABLED: renewalFlag })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
