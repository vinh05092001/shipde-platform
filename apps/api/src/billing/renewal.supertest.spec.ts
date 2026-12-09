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
import { periodAfterPayment } from './renewal-rules';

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
    const receive = (id: number, code: string, amount: number, direction = 'in') =>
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
        })
        .expect(200, { success: true });
    await http.post('/api/v1/webhooks/sepay').send({}).expect(401);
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
  } finally {
    await db.billingBankTransaction.deleteMany({
      where: { sepay_id: { in: [first, first + 1, first + 2].map(String) } },
    });
    await db.paymentIntent.deleteMany({ where: { merchant_id: shop } });
    await db.shopSubscription.deleteMany({ where: { merchant_id: shop } });
    await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
    await db.user.deleteMany({ where: { id: { in: users } } });
    await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    await app.close();
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
