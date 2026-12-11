import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Prisma, type RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { applyBodyParsers } from '../body-parsers';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { BillingModule } from './billing.module';
import { RenewalMaintenance } from './renewal-maintenance';
import { SepayService } from './sepay.service';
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
  const graceMinutes = process.env.BILLING_SETTLEMENT_GRACE_MINUTES;
  const previous = Object.fromEntries(Object.keys(settings).map((k) => [k, process.env[k]]));
  Object.assign(process.env, settings);
  const fixture = await Test.createTestingModule({ imports: [BillingModule] }).compile();
  const app = fixture.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 1024 * 1024);
  const db = app.get(PrismaService);
  const shop = randomUUID(),
    other = randomUUID(),
    legacy = randomUUID(),
    graceShop = randomUUID(),
    refundShop = randomUUID(),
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
    // D20: a wrong amount is linked and held for review.
    assert.equal((await get('payment-intents/' + next.id)).body.data.status, 'REVIEW');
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
    // D20: a receipt that already bought a term is refused.
    await match(first + 2).expect(409);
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
    // D20 (review round 3, scenario 1): the first request's grace window ended, so the shop opened
    // a second one. The first request's on-time transfer is notified even later, while renewal is
    // closed. It is linked and held for review, and from then on the open second request shows no
    // bank details or QR and a same-price request is refused, also after reopening.
    const first2 = (await create()).body.data;
    const first2Deadline = await expire(first2.id, 40);
    assert.equal((await get('payment-intents/' + first2.id)).body.data.status, 'EXPIRED');
    assert.equal((await get('subscription')).body.data.pending, null);
    const second = (await create()).body.data;
    assert.notEqual(second.id, first2.id);
    assert.ok(second.bank);
    // One open checkout per shop: the database refuses a second PENDING row for the same shop.
    await assert.rejects(
      db.paymentIntent.create({
        data: {
          merchant_id: shop,
          price_id: plan.id,
          amount_vnd: plan.amount_vnd,
          payment_code: paymentCode(),
          expires_at: new Date(Date.now() + 30 * 60000),
        },
      })
    );
    const paidThrough = (await get('subscription')).body.data.current.paid_through;
    process.env.BILLING_RENEWAL_ENABLED = 'false';
    await receive(
      first + 12,
      first2.payment_code,
      first2.amount_vnd,
      'in',
      vn(new Date(+first2Deadline - 60000))
    );
    process.env.BILLING_RENEWAL_ENABLED = 'true';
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
    assert.equal((review.new_value as { reason?: string }).reason, 'NOT_OPEN');
    const heldOverview = (await get('subscription')).body.data;
    assert.equal(heldOverview.pending.id, first2.id);
    assert.equal(heldOverview.pending.bank, null);
    assert.equal(JSON.stringify(heldOverview).includes(settings.BILLING_BANK_ACCOUNT_NO), false);
    const hidden = (await get('payment-intents/' + second.id).expect(200)).body.data;
    assert.equal(hidden.status, 'PENDING');
    assert.equal(hidden.bank, null);
    await get('payment-intents/' + second.id + '/qr').expect(409);
    for (const price_id of [plan.id, laterPlan.id]) {
      const refused = await http
        .post(root + 'payment-intents')
        .set('Authorization', owner)
        .send({ price_id });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.error.code, 'PAYMENT_IN_PROGRESS');
    }
    // Scenario 5: a linked receipt cannot be moved to another shop's intent.
    const foreignIntent = (
      await http
        .post(root + 'payment-intents')
        .set('Authorization', foreign)
        .send({ price_id: plan.id })
        .expect(201)
    ).body.data;
    await http
      .post('/api/v1/admin/billing/transactions/' + (first + 12) + '/match')
      .set('Authorization', admin)
      .send({ intent_id: foreignIntent.id, reason: 'Wrong shop' })
      .expect(409);
    // The platform resolves the held money on its own intent; the shop is not left in REVIEW.
    await http
      .post('/api/v1/admin/billing/transactions/' + (first + 12) + '/match')
      .set('Authorization', admin)
      .send({ intent_id: first2.id, reason: 'On-time transfer notified late' })
      .expect(200);
    assert.equal((await get('payment-intents/' + first2.id)).body.data.status, 'PAID');
    assert.equal(
      await db.auditLog.count({ where: { merchant_id: shop, action: 'SUBSCRIPTION_RENEWED' } }),
      4
    );
    // D21: granting that term closed the shop's other open checkout (the second request) in the
    // same transaction: no bank details, no QR, nothing pending.
    const closedSecond = (await get('payment-intents/' + second.id).expect(200)).body.data;
    assert.equal(closedSecond.status, 'EXPIRED');
    assert.equal(closedSecond.bank, null);
    await get('payment-intents/' + second.id + '/qr').expect(409);
    const afterGrant = (await get('subscription')).body.data;
    assert.equal(afterGrant.pending, null);
    assert.equal(JSON.stringify(afterGrant).includes(settings.BILLING_BANK_ACCOUNT_NO), false);

    const late = (await create(laterPlan.id)).body.data;
    const lateDeadline = await expire(late.id, 40);
    await receive(
      first + 4,
      late.payment_code,
      late.amount_vnd,
      'in',
      vn(new Date(+lateDeadline + 1000))
    );
    // D20: a late transfer is linked and held for review, never left unlinked.
    assert.equal((await get('payment-intents/' + late.id)).body.data.status, 'REVIEW');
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
    // The late transfer is still held, so it (never a checkout) is what the shop sees.
    assert.equal((await get('subscription')).body.data.pending.id, late.id);
    // D21: the closed second request's own exact transfer is linked and held, never a second term.
    const termsBefore = await db.auditLog.count({
      where: { merchant_id: shop, action: 'SUBSCRIPTION_RENEWED' },
    });
    await receive(first + 17, second.payment_code, second.amount_vnd);
    assert.equal((await get('payment-intents/' + second.id)).body.data.status, 'REVIEW');
    const secondReceipt = await db.billingBankTransaction.findUniqueOrThrow({
      where: { sepay_id: String(first + 17) },
    });
    assert.equal(secondReceipt.intent_id, second.id);
    assert.equal(secondReceipt.settled, false);
    assert.equal(
      await db.auditLog.count({ where: { merchant_id: shop, action: 'SUBSCRIPTION_RENEWED' } }),
      termsBefore
    );

    // D20 (scenario 2): a manual match and a webhook for the same open intent race on the shop
    // lock. Hold the shop row, wait until both requests are blocked on it, then release.
    const exactUnknown = await http
      .post('/api/v1/webhooks/sepay')
      .set('Authorization', 'Apikey ' + settings.SEPAY_WEBHOOK_API_KEY)
      .send({
        id: first + 15,
        accountNumber: settings.BILLING_BANK_ACCOUNT_NO,
        transferType: 'in',
        transferAmount: foreignIntent.amount_vnd,
        content: 'Payment without a code',
      });
    assert.equal(exactUnknown.status, 200);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = () => {};
    let holderPid = -1;
    let row = { page: -1, tuple: -1 };
    const locked = new Promise<void>((resolve) => {
      held = resolve;
    });
    const holder = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${other}::uuid FOR UPDATE`;
        const [me] = await tx.$queryRaw<{ pid: number; page: number; tuple: number }[]>`
          SELECT pg_backend_pid() AS pid, (ctid::text::point)[0]::int AS page,
            (ctid::text::point)[1]::int AS tuple FROM merchants WHERE id = ${other}::uuid`;
        holderPid = me?.pid ?? -1;
        row = { page: me?.page ?? -1, tuple: me?.tuple ?? -1 };
        held();
        await gate;
      },
      { maxWait: 10_000, timeout: 30_000 }
    );
    await locked;
    const manualRace = http
      .post('/api/v1/admin/billing/transactions/' + (first + 15) + '/match')
      .set('Authorization', admin)
      .send({ intent_id: foreignIntent.id, reason: 'Race' })
      .then((r) => r.status);
    const webhookRace = receive(
      first + 16,
      foreignIntent.payment_code,
      foreignIntent.amount_vnd
    ).then(() => 200);
    let waiting = 0;
    for (let i = 0; i < 200 && waiting < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      // Both billing requests wait on the fixture shop's merchant row: each holds or waits for the
      // tuple lock on that row, and is blocked by the holder directly (the first waiter) or by the
      // first waiter, which the holder blocks (the second).
      const [count] = await db.$queryRaw<{ n: number }[]>`
        WITH w AS (
          SELECT DISTINCT l.pid FROM pg_locks l
          WHERE l.locktype = 'tuple' AND l.relation = 'merchants'::regclass
            AND l.page = ${row.page} AND l.tuple = ${row.tuple} AND l.pid <> ${holderPid}
        )
        SELECT count(*)::int AS n FROM w
        WHERE ${holderPid} = ANY(pg_blocking_pids(w.pid)) OR EXISTS (
          SELECT 1 FROM w w2
          WHERE w2.pid = ANY(pg_blocking_pids(w.pid)) AND ${holderPid} = ANY(pg_blocking_pids(w2.pid))
        )`;
      waiting = count?.n ?? 0;
    }
    release();
    await holder;
    assert.equal(waiting, 2, "both billing requests waited on the fixture shop's merchant row");
    const [manualStatus] = await Promise.all([manualRace, webhookRace]);
    assert.ok([200, 409].includes(manualStatus));
    assert.equal(
      await db.auditLog.count({ where: { merchant_id: other, action: 'SUBSCRIPTION_RENEWED' } }),
      1
    );
    assert.equal(
      await db.billingBankTransaction.count({
        where: { sepay_id: { in: [first + 15, first + 16].map(String) }, settled: true },
      }),
      1
    );
    assert.equal(
      (await get('payment-intents/' + foreignIntent.id, foreign)).body.data.status,
      'PAID'
    );

    // D22 (finding 1): a stale PENDING checkout the sweep has not reached is closed by a grant.
    // Grace 0; held intent A is matched ten seconds after checkout B expired; grace then widens to
    // 30 minutes and B's on-time receipt arrives. It is held for review: exactly one term.
    await db.merchant.create({ data: { id: graceShop, name: 'Renewal fixture', code: graceShop } });
    const heldA = await db.paymentIntent.create({
      data: {
        merchant_id: graceShop,
        price_id: plan.id,
        amount_vnd: plan.amount_vnd,
        payment_code: paymentCode(),
        status: 'REVIEW',
        expires_at: new Date(Date.now() - 3600000),
      },
    });
    await db.billingBankTransaction.create({
      data: {
        sepay_id: String(first + 20),
        amount_vnd: BigInt(plan.amount_vnd),
        content: 'Payment ' + heldA.payment_code,
        code: heldA.payment_code,
        received_at: new Date(),
        intent_id: heldA.id,
      },
    });
    const bDeadline = new Date(Date.now() - 10000);
    const stale = await db.paymentIntent.create({
      data: {
        merchant_id: graceShop,
        price_id: plan.id,
        amount_vnd: plan.amount_vnd,
        payment_code: paymentCode(),
        expires_at: bDeadline,
      },
    });
    process.env.BILLING_SETTLEMENT_GRACE_MINUTES = '0';
    await http
      .post('/api/v1/admin/billing/transactions/' + (first + 20) + '/match')
      .set('Authorization', admin)
      .send({ intent_id: heldA.id, reason: 'Held payment verified' })
      .expect(200);
    const closedB = await db.paymentIntent.findUniqueOrThrow({ where: { id: stale.id } });
    assert.equal(closedB.status, 'EXPIRED');
    assert.ok(+closedB.expires_at < Date.now() - 10000 * 60000);
    process.env.BILLING_SETTLEMENT_GRACE_MINUTES = '30';
    await receive(
      first + 21,
      stale.payment_code,
      stale.amount_vnd,
      'in',
      vn(new Date(+bDeadline - 10000))
    );
    assert.equal(
      (await db.paymentIntent.findUniqueOrThrow({ where: { id: stale.id } })).status,
      'REVIEW'
    );
    assert.equal(
      (
        await db.billingBankTransaction.findUniqueOrThrow({
          where: { sepay_id: String(first + 21) },
        })
      ).settled,
      false
    );
    assert.equal(
      await db.auditLog.count({
        where: { merchant_id: graceShop, action: 'SUBSCRIPTION_RENEWED' },
      }),
      1
    );
    if (graceMinutes === undefined) delete process.env.BILLING_SETTLEMENT_GRACE_MINUTES;
    else process.env.BILLING_SETTLEMENT_GRACE_MINUTES = graceMinutes;

    // D21/D22: replay the conversion of migration 20261209950000 on legacy rows with tied creation
    // times (two PENDING and one SUPERSEDED), then deliver exact on-time receipts through the
    // webhook service. Everything (DDL, fixtures, receipts, assertions) runs in ONE transaction that
    // always rolls back, so the shared database never keeps the weaker constraints.
    class Rollback extends Error {}
    const migration = readFileSync(
      resolve(
        __dirname,
        '../../../../prisma/migrations/20261209950000_prepaid_renewal_one_open_intent/migration.sql'
      ),
      'utf8'
    );
    await db
      .$transaction(
        async (tx) => {
          await tx.merchant.create({ data: { id: legacy, name: 'Renewal fixture', code: legacy } });
          await tx.$executeRaw`DROP INDEX billing_payment_intents_one_pending_per_shop`;
          await tx.$executeRaw`ALTER TABLE billing_payment_intents DROP CONSTRAINT billing_payment_intents_status_check`;
          await tx.$executeRaw`ALTER TABLE billing_payment_intents ADD CONSTRAINT billing_payment_intents_status_check CHECK (status IN ('PENDING','PAID','EXPIRED','MISMATCH','REVIEW','SUPERSEDED'))`;
          const tiedAt = new Date();
          for (const status of ['PENDING', 'PENDING', 'SUPERSEDED'])
            await tx.paymentIntent.create({
              data: {
                merchant_id: legacy,
                price_id: plan.id,
                amount_vnd: plan.amount_vnd,
                payment_code: paymentCode(),
                status,
                created_at: tiedAt,
                expires_at: new Date(+tiedAt + 20 * 60000),
              },
            });
          for (const statement of migration
            .split('\n')
            .filter((line) => !line.startsWith('--'))
            .join('\n')
            .split(';')
            .map((part) => part.trim())
            .filter(Boolean))
            await tx.$executeRaw(Prisma.raw(statement));
          const converted = await tx.paymentIntent.findMany({
            where: { merchant_id: legacy, status: 'EXPIRED' },
          });
          assert.equal(converted.length, 2);
          assert.equal(
            await tx.paymentIntent.count({ where: { merchant_id: legacy, status: 'PENDING' } }),
            1
          );
          // The webhook service, bound to this transaction.
          const bound = new Proxy(tx, {
            get: (target, key) =>
              key === '$transaction'
                ? (run: (client: typeof tx) => unknown) => run(target)
                : Reflect.get(target, key),
          });
          const sepay = new SepayService(bound as unknown as PrismaService);
          for (const [n, row] of converted.entries())
            await sepay.receive({
              id: first + 18 + n,
              accountNumber: settings.BILLING_BANK_ACCOUNT_NO,
              transferType: 'in',
              transferAmount: row.amount_vnd,
              content: 'Payment ' + row.payment_code,
              transactionDate: vn(new Date(Date.now() - 60000)),
            });
          assert.equal(
            await tx.paymentIntent.count({ where: { merchant_id: legacy, status: 'REVIEW' } }),
            2
          );
          assert.equal(
            await tx.billingBankTransaction.count({
              where: { sepay_id: { in: [first + 18, first + 19].map(String) }, settled: true },
            }),
            0
          );
          assert.equal(
            await tx.auditLog.count({
              where: { merchant_id: legacy, action: 'SUBSCRIPTION_RENEWED' },
            }),
            0
          );
          throw new Rollback();
        },
        { maxWait: 10_000, timeout: 30_000 }
      )
      .catch((err: unknown) => {
        if (!(err instanceof Rollback)) throw err;
      });
    // After the rollback the migrated index and status check are in place, unchanged.
    const [index] = await db.$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'billing_payment_intents_one_pending_per_shop'`;
    assert.match(
      index?.indexdef ?? '',
      /CREATE UNIQUE INDEX .* \(merchant_id\) WHERE \(status = 'PENDING'::text\)/
    );
    const [check] = await db.$queryRaw<{ def: string }[]>`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname = 'billing_payment_intents_status_check'`;
    assert.match(check?.def ?? '', /'REVIEW'/);
    assert.doesNotMatch(check?.def ?? '', /SUPERSEDED/);
    assert.equal(await db.merchant.count({ where: { id: legacy } }), 0);

    // Wrong amounts stay held until *both* linked receipts have an evidenced refund.
    await db.merchant.create({
      data: { id: refundShop, name: 'Refund fixture', code: refundShop },
    });
    const refundOwner = await session(refundShop, 'OWNER');
    const refundCheckout = () =>
      http
        .post(root + 'payment-intents')
        .set('Authorization', refundOwner)
        .send({ price_id: plan.id });
    const heldIntent = (await refundCheckout().expect(201)).body.data;
    const [receiptA, receiptB, receiptLate] = [22, 23, 24].map((n) => first + n);
    await receive(receiptA, heldIntent.payment_code, heldIntent.amount_vnd - 1);
    await receive(receiptB, heldIntent.payment_code, heldIntent.amount_vnd + 1);
    await refundCheckout().expect(409);
    const command = { evidence_reference: 'BANK-REFUND-A', reason: 'Hoàn khoản nhận sai số tiền' };
    const refund = (id: number, body: object = command, auth = admin) =>
      http
        .post('/api/v1/admin/billing/transactions/' + id + '/refund-outside-system')
        .set('Authorization', auth)
        .send(body);
    await refund(receiptA, command, refundOwner).expect(403);
    await refund(first).expect(409); // settled receipt, on the unrelated PAID intent
    await refund(receiptA, { ...command, evidence_reference: '  ' }).expect(400);
    await refund(receiptA, { ...command, reason: '' }).expect(400);
    const adminUser = users[2]!;
    const adminSession = await db.deviceSession.findFirstOrThrow({ where: { user_id: adminUser } });
    await db.deviceSession.update({
      where: { id: adminSession.id },
      data: { mfa_verified_at: new Date(Date.now() - 31 * 60_000) },
    });
    assert.equal((await refund(receiptA).expect(403)).body.error.code, 'MFA_FRESH_AUTH_REQUIRED');
    await db.deviceSession.update({
      where: { id: adminSession.id },
      data: { mfa_verified_at: new Date() },
    });
    await Promise.all([
      refund(receiptA).expect(200),
      refund(receiptA, { ...command, evidence_reference: ' BANK-REFUND-A ' }).expect(200),
    ]);
    await refund(receiptA, { ...command, reason: 'Một lý do khác' }).expect(409);
    await refundCheckout().expect(409);
    const pendingAfterFirst = (await http.get(queue).set('Authorization', admin).expect(200)).body
      .data;
    assert.equal(
      pendingAfterFirst.find((r: { sepay_id: string }) => r.sepay_id === String(receiptB))
        ?.refund_eligible,
      true
    );
    assert.ok(
      !pendingAfterFirst.some((r: { sepay_id: string }) => r.sepay_id === String(receiptA))
    );

    await refund(receiptB, { ...command, evidence_reference: 'BANK-REFUND-B' }).expect(200);
    const closed = (await get('payment-intents/' + heldIntent.id, refundOwner).expect(200)).body
      .data;
    assert.equal(closed.status, 'EXPIRED'); // stable wire status, with additive resolution bit
    assert.equal(closed.refunded, true);
    assert.equal(closed.expires_at, heldIntent.expires_at);
    assert.equal(closed.bank, null);
    assert.equal((await get('subscription', refundOwner).expect(200)).body.data.pending, null);
    await get('payment-intents/' + heldIntent.id + '/qr', refundOwner).expect(409);
    const replacement = (await refundCheckout().expect(201)).body.data;
    assert.notEqual(replacement.id, heldIntent.id);

    const original = await db.billingBankTransaction.findUniqueOrThrow({
      where: { sepay_id: String(receiptA) },
    });
    assert.equal(original.intent_id, heldIntent.id);
    assert.equal(original.amount_vnd, BigInt(heldIntent.amount_vnd - 1));
    assert.equal(original.content, 'Payment ' + heldIntent.payment_code);
    assert.equal(original.refund_evidence_reference, command.evidence_reference);
    assert.equal(original.refund_reason, command.reason);
    assert.ok(original.refunded_at);
    assert.equal(original.settled, false);
    await http
      .post('/api/v1/admin/billing/transactions/' + receiptA + '/match')
      .set('Authorization', admin)
      .send({ intent_id: heldIntent.id, reason: 'Retry' })
      .expect(409);
    const audited = await db.auditLog.findMany({
      where: { merchant_id: refundShop, action: 'PAYMENT_REFUNDED_OUTSIDE_SYSTEM' },
    });
    assert.equal(audited.length, 2);
    const auditA = audited.find(
      (r) => (r.new_value as { sepay_id?: string })?.sepay_id === String(receiptA)
    )!;
    assert.equal(auditA.user_id, adminUser);
    assert.equal(auditA.entity_id, heldIntent.id);
    assert.equal(auditA.reason, command.reason);
    assert.equal(
      (auditA.new_value as { evidence_reference?: string }).evidence_reference,
      command.evidence_reference
    );

    await receive(receiptA, heldIntent.payment_code, heldIntent.amount_vnd - 1);
    assert.equal(
      (await get('payment-intents/' + heldIntent.id, refundOwner)).body.data.refunded,
      true
    );
    await receive(receiptLate, heldIntent.payment_code, heldIntent.amount_vnd);
    assert.equal(
      (await get('payment-intents/' + heldIntent.id, refundOwner)).body.data.status,
      'REVIEW'
    );
    assert.equal(
      (await get('payment-intents/' + replacement.id, refundOwner)).body.data.bank,
      null
    );
    await refundCheckout().expect(409);
    assert.equal(await db.shopSubscription.count({ where: { merchant_id: refundShop } }), 0);
    assert.equal(
      await db.auditLog.count({
        where: { merchant_id: refundShop, action: 'SUBSCRIPTION_RENEWED' },
      }),
      0
    );
    // Finance may record an extra receipt on an already-paid intent even while renewal is closed.
    const paidTerm = await db.shopSubscription.findUniqueOrThrow({ where: { merchant_id: shop } });
    process.env.BILLING_RENEWAL_ENABLED = 'false';
    await refund(first + 1, { ...command, evidence_reference: 'BANK-REFUND-EXTRA' }).expect(200);
    assert.deepEqual(
      await db.shopSubscription.findUniqueOrThrow({ where: { merchant_id: shop } }),
      paidTerm
    );
    assert.equal(
      (await db.paymentIntent.findUniqueOrThrow({ where: { id: next.id } })).status,
      'PAID'
    );
    assert.equal((await refundCheckout().expect(409)).body.error.code, 'RENEWAL_NOT_ACTIVE');
  } finally {
    await db.billingBankTransaction.deleteMany({
      where: {
        sepay_id: {
          in: [
            0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23,
            24,
          ].map((n) => String(first + n)),
        },
      },
    });
    await db.paymentIntent.deleteMany({
      where: { merchant_id: { in: [shop, other, legacy, graceShop, refundShop] } },
    });
    await db.shopSubscription.deleteMany({
      where: { merchant_id: { in: [shop, other, legacy, graceShop, refundShop] } },
    });
    await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.merchant.deleteMany({
      where: { id: { in: [shop, other, legacy, graceShop, refundShop] } },
    });
    await app.close();
    for (const [k, v] of Object.entries({
      ...previous,
      BILLING_RENEWAL_ENABLED: renewalFlag,
      BILLING_SETTLEMENT_GRACE_MINUTES: graceMinutes,
    })) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
