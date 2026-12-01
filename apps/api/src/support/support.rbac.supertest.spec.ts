import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { APP_CONFIG } from '../config.token';
import { signAccessToken } from '../auth/token.util';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { SupportModule } from './support.module';

describe('Shop support requests', () => {
  let db: PrismaService;
  let app: INestApplication;
  const merchants: string[] = [];
  const route = '/api/v1/support/requests';
  const testSigningKey = randomUUID();

  before(async () => {
    // CI and the isolated ai:check inject a throwaway database. Never fall back to .env.
    const ciUrl =
      process.env.CI === 'true' || process.env.CI === '1'
        ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
        : undefined;
    const url = process.env.DATABASE_URL?.trim() || ciUrl;
    assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
    // The node:test worker signs and verifies disposable sessions with its own key.
    process.env.AUTH_TOKEN_SECRET = testSigningKey;
    db = new PrismaService({ datasourceUrl: url });
    const module = await Test.createTestingModule({ imports: [SupportModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({})
      .overrideProvider(PrismaService)
      .useValue(db)
      .compile();
    app = module.createNestApplication();
    await app.init();
    await app.get(RbacService).seedPromise;
  });

  after(async () => {
    try {
      if (merchants.length) {
        const merchant_id = { in: merchants };
        await db.supportRequest.deleteMany({ where: { merchant_id } });
        await db.user.deleteMany({ where: { merchant_id } });
        await db.merchant.deleteMany({ where: { id: merchant_id } });
      }
    } finally {
      await app?.close();
    }
  });

  async function owner() {
    const merchantId = randomUUID(),
      userId = randomUUID(),
      sessionId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Support test', code: merchantId } });
    merchants.push(merchantId);
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role: 'OWNER',
        status: 'active',
        full_name: 'Test owner',
        password_hash: randomUUID(),
      },
    });
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: merchantId, role: 'OWNER', st: 'ACTIVE' },
      testSigningKey,
      300
    );
    await db.deviceSession.create({
      data: {
        id: sessionId,
        merchant_id: merchantId,
        user_id: userId,
        device_id: randomUUID(),
        status: 'ACTIVE',
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        expires_at: new Date(Date.now() + 300_000),
      },
    });
    const get = (path: string) =>
      request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);
    const post = (body: object, key: string) =>
      request(app.getHttpServer())
        .post(route)
        .set('Authorization', `Bearer ${token}`)
        .set('Idempotency-Key', key)
        .send(body);
    return { merchantId, userId, sessionId, get, post };
  }

  it('AC-SUP-01: a persisted order ticket is immediately readable by its shop', async () => {
    const shop = await owner();
    const other = await owner();
    const order = await db.order.create({
      data: {
        merchant_id: shop.merchantId,
        order_code: randomUUID(),
        created_at: new Date(),
        recipient_name: 'Fixture',
        recipient_phone: 'synthetic',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
      },
    });
    const body = {
      subject: 'Order question',
      description: 'Please check the order status.',
      context_type: 'ORDER',
      context_id: order.id,
    };
    const key = randomUUID();
    // Concurrent POSTs with one key: both 201 with the same ticket, and only one row persisted.
    const [first, retry] = await Promise.all([shop.post(body, key), shop.post(body, key)]);
    assert.deepEqual([first.status, retry.status], [201, 201]);
    assert.deepEqual(retry.body, first.body);
    // AC-SUP-03: the same key with a changed body is refused.
    const changed = await shop.post({ ...body, subject: 'Another question' }, key).expect(409);
    assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
    assert.ok(changed.body.meta.correlation_id);
    const list = await shop.get(route).expect(200);
    assert.equal(list.body.data.length, 1);
    const id = list.body.data[0].id;
    assert.deepEqual(first.body, { data: { id } });
    const row = await db.supportRequest.findFirstOrThrow({
      where: { id, merchant_id: shop.merchantId },
    });
    assert.deepEqual(
      [row.status, row.version, row.creator_id, row.context_id],
      ['OPEN', 1, shop.userId, order.id]
    );
    const detail = await shop.get(`${route}/${id}`).expect(200);
    assert.equal(detail.body.data.description, body.description);
    await other.get(route).expect(200, { data: [] });
    const denied = await other.get(`${route}/${id}`).expect(404);
    assert.equal(denied.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.ok(denied.body.meta.correlation_id);
    // AC-SUP-02: another shop's order and a malformed body are refused over HTTP with no ticket.
    const foreign = await other.post(body, randomUUID()).expect(400);
    assert.equal(foreign.body.error.code, 'INVALID_CONTEXT_ENTITY');
    await other.post({ subject: 'x' }, randomUUID()).expect(400);
    assert.equal(await db.supportRequest.count({ where: { merchant_id: other.merchantId } }), 0);
  });

  it('AC-SUP-06: reads require an active session and the live support capability', async () => {
    const shop = await owner();
    const emptyRole = await db.role.create({
      data: {
        merchant_id: shop.merchantId,
        name: 'No support access',
        name_lower: 'no support access',
      },
    });
    await request(app.getHttpServer()).get(route).expect(401);
    await shop.get(route).expect(200, { data: [] });
    await db.user.update({ where: { id: shop.userId }, data: { custom_role_id: emptyRole.id } });
    const denied = await shop.get(route).expect(403);
    assert.equal(denied.body.error.code, 'FORBIDDEN_PERMISSION_REQUIRED');
    await db.deviceSession.update({
      where: { id: shop.sessionId },
      data: { is_revoked: true, status: 'REVOKED' },
    });
    await shop.get(route).expect(401);
    assert.equal(await db.supportRequest.count({ where: { merchant_id: shop.merchantId } }), 0);
  });
});
