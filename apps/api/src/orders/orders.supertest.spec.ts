import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { APP_CONFIG } from '../config.token';
import { signAccessToken } from '../auth/token.util';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { OrdersModule } from './orders.module';

describe('FEAT-SRC-01 manual source orders', () => {
  let db: PrismaService;
  let app: INestApplication;
  const merchants: string[] = [];
  const route = '/api/v1/orders';
  const signingKey = randomUUID();

  before(async () => {
    // The isolated gate injects a throwaway database. No fallback, so a misconfigured run never
    // writes fixtures into a shared development database.
    const url = process.env.DATABASE_URL?.trim();
    assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
    process.env.AUTH_TOKEN_SECRET = signingKey;
    db = new PrismaService({ datasourceUrl: url });
    const module = await Test.createTestingModule({ imports: [OrdersModule] })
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
        await db.order.deleteMany({ where: { merchant_id } });
        await db.warehouse.deleteMany({ where: { merchant_id } });
        await db.user.deleteMany({ where: { merchant_id } });
        await db.role.deleteMany({ where: { merchant_id } });
        await db.merchant.deleteMany({ where: { id: merchant_id } });
      }
    } finally {
      await app?.close();
    }
  });

  async function warehouse(merchant_id: string) {
    const code = randomUUID();
    const row = await db.warehouse.create({
      data: {
        merchant_id,
        name: 'Kho thử',
        code,
        contact_name: 'Fixture',
        contact_phone: 'synthetic',
        address_line: 'Fixture',
        district: 'Fixture',
        city: 'Fixture',
        address_json: {},
      },
    });
    return row.id;
  }

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Order test', code: merchantId } });
    merchants.push(merchantId);
    return { merchantId, warehouseId: await warehouse(merchantId) };
  }

  async function member(
    merchantId: string,
    role: RoleEnum = 'OWNER',
    warehouse_scopes: string[] = []
  ) {
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role,
        status: 'active',
        full_name: 'Test user',
        password_hash: randomUUID(),
        warehouse_scopes,
      },
    });
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: merchantId, role, st: 'ACTIVE' },
      signingKey,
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
    const auth = `Bearer ${token}`;
    return {
      userId,
      get: (id: string) =>
        request(app.getHttpServer()).get(`${route}/${id}`).set('Authorization', auth),
      post: (body: object, key?: string) => {
        const req = request(app.getHttpServer()).post(route).set('Authorization', auth);
        return (key ? req.set('Idempotency-Key', key) : req).send(body);
      },
    };
  }

  const order = (warehouse_id: string, code = `MAN-${randomUUID().slice(0, 8)}`) => ({
    source_order_code: code,
    warehouse_id,
    recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
    address: {
      line1: ' 12 Lê Lợi ',
      province: 'Hồ Chí Minh',
      district: 'Quận 1',
      ward: 'Bến Nghé',
    },
    items: [
      { name: 'Áo thun', sku: 'AT-01', quantity: 2 },
      { name: 'Quần jean', quantity: 1 },
    ],
    parcels: [
      { weight_gram: 800, length_cm: 30, width_cm: 20, height_cm: 10, declared_value_vnd: 450000 },
    ],
    expected_cod_vnd: 500000,
    fee_payer: 'RECIPIENT',
    note: 'Gọi trước khi giao',
    // FEAT-SRC-03 A2: create requires the prohibited-goods acknowledgement.
    prohibited_goods_acknowledged: true,
  });

  it('AC-SRC-01-01: a created manual order reads back with items and integer VND', async () => {
    const { merchantId, warehouseId } = await shop();
    const owner = await member(merchantId);
    const created = await owner.post(order(warehouseId, 'MAN-0001'), randomUUID()).expect(201);
    const { data } = created.body;
    assert.ok(created.body.meta.correlation_id);
    assert.deepEqual(
      [data.source_system, data.source_order_code, data.expected_cod_vnd, data.fee_payer],
      ['MANUAL', 'MAN-0001', 500000, 'RECIPIENT']
    );
    assert.deepEqual(data.parcels[0], {
      sequence_no: 1,
      weight_gram: 800,
      length_cm: 30,
      width_cm: 20,
      height_cm: 10,
      declared_value_vnd: 450000,
    });
    assert.deepEqual(
      data.items.map((i: { line_no: number; sku: string | null }) => [i.line_no, i.sku]),
      [
        [1, 'AT-01'],
        [2, null],
      ]
    );
    assert.equal(data.address.line1, ' 12 Lê Lợi ');
    assert.equal(data.created_by, owner.userId);
    const read = await owner.get(data.id).expect(200);
    assert.deepEqual(read.body.data, data);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { merchant_id: merchantId, entity_id: data.id, action: 'ORDER_CREATE' },
    });
    const trail = JSON.stringify(audit);
    assert.equal(trail.includes('0901234567') || trail.includes('Lê Lợi'), false);
    // AC-SRC-01-03 over HTTP: an invalid body lists its fields and stores nothing.
    const bad = await owner
      .post({ ...order(warehouseId), expected_cod_vnd: -1 }, randomUUID())
      .expect(400);
    assert.equal(bad.body.error.fields[0].field, 'expected_cod_vnd');
    assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 1);
  });

  it('AC-SRC-01-02: one Idempotency-Key creates one order; a changed body conflicts', async () => {
    const { merchantId, warehouseId } = await shop();
    const owner = await member(merchantId);
    const body = order(warehouseId);
    const key = randomUUID();
    const [first, retry] = await Promise.all([owner.post(body, key), owner.post(body, key)]);
    assert.deepEqual([first.status, retry.status], [201, 201]);
    assert.deepEqual(retry.body.data, first.body.data);
    const changed = await owner.post({ ...body, expected_cod_vnd: 1 }, key).expect(409);
    assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
    assert.ok(changed.body.meta.correlation_id);
    const missing = await owner.post(order(warehouseId)).expect(400);
    assert.equal(missing.body.error.fields[0].field, 'Idempotency-Key');
    assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 1);
  });

  it('AC-SRC-01-04: another shop can neither read the order nor use its warehouse', async () => {
    const mine = await shop();
    const other = await shop();
    const owner = await member(mine.merchantId);
    const stranger = await member(other.merchantId);
    const { body } = await owner.post(order(mine.warehouseId), randomUUID()).expect(201);
    const denied = await stranger.get(body.data.id).expect(404);
    assert.equal(denied.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.ok(denied.body.meta.correlation_id);
    const probe = await db.auditLog.count({
      where: {
        merchant_id: other.merchantId,
        action: 'ORDER_READ_DENIED',
        entity_id: body.data.id,
      },
    });
    assert.equal(probe, 1);
    const foreign = await stranger.post(order(mine.warehouseId), randomUUID()).expect(400);
    assert.equal(foreign.body.error.fields[0].field, 'warehouse_id');
    assert.equal(await db.order.count({ where: { merchant_id: other.merchantId } }), 0);
  });

  it('AC-SRC-01-05: session, permission and warehouse scope gate every route', async () => {
    const { merchantId, warehouseId } = await shop();
    const otherWarehouse = await warehouse(merchantId);
    const owner = await member(merchantId);
    const { body } = await owner.post(order(otherWarehouse), randomUUID()).expect(201);
    await request(app.getHttpServer()).get(`${route}/${body.data.id}`).expect(401);
    // FEAT-WH-01: a grant may name the warehouse by code.
    const { code } = await db.warehouse.findFirstOrThrow({ where: { id: warehouseId } });
    const scoped = await member(merchantId, 'WAREHOUSE', [code]);
    const outside = await scoped.post(order(otherWarehouse), randomUUID()).expect(403);
    assert.equal(outside.body.error.code, 'SCOPE_FORBIDDEN');
    await scoped.get(body.data.id).expect(404);
    const inside = await scoped.post(order(warehouseId), randomUUID()).expect(201);
    assert.equal(inside.body.data.pii_masked, true);
    await scoped.get(inside.body.data.id).expect(200);
    // Finance roles are view-only: they read in-scope orders but cannot create one.
    const accountant = await member(merchantId, 'ACCOUNTANT', [warehouseId]);
    await accountant.get(inside.body.data.id).expect(200);
    await accountant.post(order(warehouseId), randomUUID()).expect(403);
    // A finance user holds a shop custom role (as FEAT-ORG-01 provisions it) carrying order:view only.
    const view = await db.permission.findUniqueOrThrow({ where: { code: 'order:view' } });
    const financeRole = await db.role.create({
      data: {
        merchant_id: merchantId,
        name: 'Finance',
        name_lower: 'finance',
        permissions: { create: [{ permission_id: view.id }] },
      },
    });
    const finance = await member(merchantId, 'ACCOUNTANT', [warehouseId]);
    await db.user.update({
      where: { id: finance.userId },
      data: { custom_role_id: financeRole.id },
    });
    await finance.get(inside.body.data.id).expect(200);
    await finance.post(order(warehouseId), randomUUID()).expect(403);
    const emptyRole = await db.role.create({
      data: { merchant_id: merchantId, name: 'No orders', name_lower: 'no orders' },
    });
    const noAccess = await member(merchantId);
    await db.user.update({
      where: { id: noAccess.userId },
      data: { custom_role_id: emptyRole.id },
    });
    const forbidden = await noAccess.get(body.data.id).expect(403);
    assert.ok(forbidden.body.meta.correlation_id);
    assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 2);
  });

  it('AC-SRC-01-07: a taken order code is refused under a new key', async () => {
    const { merchantId, warehouseId } = await shop();
    const owner = await member(merchantId);
    await owner.post(order(warehouseId, 'MAN-DUP'), randomUUID()).expect(201);
    const dup = await owner.post(order(warehouseId, 'MAN-DUP'), randomUUID()).expect(409);
    assert.equal(dup.body.error.code, 'DUPLICATE_ORDER_CODE');
    assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 1);
  });
});
