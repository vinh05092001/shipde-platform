import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

type Issue = { field: string; code: string; message: string };
const codes = (list: Issue[]) => list.map((i) => `${i.field}:${i.code}`);

test('FEAT-SRC-03 order validation over HTTP', async (t) => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), '[FAIL_CLOSED] Inject DATABASE_URL for a test database');
  const inherited = { url: process.env.DATABASE_URL, key: process.env.AUTH_TOKEN_SECRET };
  const signingKey = randomUUID();
  process.env.DATABASE_URL = url;
  process.env.AUTH_TOKEN_SECRET = signingKey;
  t.after(() => {
    for (const [name, value] of [
      ['DATABASE_URL', inherited.url],
      ['AUTH_TOKEN_SECRET', inherited.key],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { OrdersModule } = await import('./orders.module');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [OrdersModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  const app = module.createNestApplication();
  await app.init();
  await app.get(RbacService).seedPromise;
  const merchants: string[] = [];
  const route = '/api/v1/orders/validate';
  t.after(async () => {
    try {
      if (merchants.length) {
        const merchant_id = { in: merchants };
        await db.order.deleteMany({ where: { merchant_id } });
        await db.warehouse.deleteMany({ where: { merchant_id } });
        await db.deviceSession.deleteMany({ where: { merchant_id } });
        await db.user.deleteMany({ where: { merchant_id } });
        await db.merchant.deleteMany({ where: { id: merchant_id } });
      }
    } finally {
      await app.close();
    }
  });

  async function warehouse(merchant_id: string) {
    const row = await db.warehouse.create({
      data: {
        merchant_id,
        name: 'Kho thử',
        code: randomUUID(),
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
    await db.merchant.create({ data: { id: merchantId, name: 'Validate', code: merchantId } });
    merchants.push(merchantId);
    return { merchantId, warehouseId: await warehouse(merchantId) };
  }

  async function member(merchantId: string, role: RoleEnum = 'OWNER', scopes: string[] = []) {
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
        warehouse_scopes: scopes,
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
    // Built only when awaited, one request at a time.
    return (body: object) =>
      request(app.getHttpServer()).post(route).set('Authorization', auth).send(body);
  }

  /** An existing order of the shop, written directly: validation never depends on create. */
  async function existing(merchant_id: string, warehouse_id: string, order_code: string) {
    await db.order.create({
      data: {
        merchant_id,
        warehouse_id,
        order_code,
        source_type: 'manual',
        created_at: new Date(),
        recipient_name: 'Fixture',
        recipient_phone: '0900000000',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
      },
    });
  }

  const body = (warehouse_id: string, source_order_code: string) => ({
    source_order_code,
    warehouse_id,
    recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
    address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward: 'Bến Nghé' },
    items: [{ name: 'Áo thun', quantity: 2 }],
    parcels: [{ weight_gram: 800, declared_value_vnd: 450000 }],
    expected_cod_vnd: 500000,
    fee_payer: 'RECIPIENT',
    prohibited_goods_acknowledged: true,
  });

  await t.test('AC-SRC-03-01..04: blocking issues, warnings and no write', async () => {
    const { merchantId, warehouseId } = await shop();
    const owner = await member(merchantId);
    const taken = `MAN-${randomUUID().slice(0, 8)}`;
    await existing(merchantId, warehouseId, taken);

    const ok = await owner(body(warehouseId, `MAN-${randomUUID().slice(0, 8)}`)).expect(200);
    assert.ok(ok.body.meta.correlation_id);
    assert.equal(ok.body.data.valid, true);
    assert.deepEqual(codes(ok.body.data.warnings), ['parcels[0]:DIMENSIONS_MISSING']);

    const bad = await owner({
      ...body(warehouseId, taken),
      recipient: { name: 'A', phone: 'secret-x' },
      prohibited_goods_acknowledged: 'true',
    }).expect(200);
    assert.equal(bad.body.data.valid, false);
    assert.deepEqual(codes(bad.body.data.blocking), [
      'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
      'recipient.phone:INVALID',
      'source_order_code:DUPLICATE_ORDER_CODE',
    ]);
    assert.equal(JSON.stringify(bad.body).includes('secret-x'), false);
    assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 1);
    const audits = await db.auditLog.count({ where: { merchant_id: merchantId } });
    assert.equal(audits, 0);
  });

  await t.test('AC-SRC-03-06: another shop sees neither the warehouse nor the code', async () => {
    const mine = await shop();
    const other = await shop();
    const code = `MAN-${randomUUID().slice(0, 8)}`;
    await existing(mine.merchantId, mine.warehouseId, code);
    const stranger = await member(other.merchantId);
    const foreign = await stranger(body(mine.warehouseId, code)).expect(200);
    assert.deepEqual(codes(foreign.body.data.blocking), ['warehouse_id:NOT_FOUND']);
    const own = await stranger(body(other.warehouseId, code)).expect(200);
    assert.equal(own.body.data.valid, true);
  });

  await t.test('AC-SRC-03-05: session, permission and write scope gate the route', async () => {
    const { merchantId, warehouseId } = await shop();
    const otherWarehouse = await warehouse(merchantId);
    const code = `MAN-${randomUUID().slice(0, 8)}`;
    await request(app.getHttpServer()).post(route).send(body(warehouseId, code)).expect(401);
    const accountant = await member(merchantId, 'ACCOUNTANT', [warehouseId]);
    const denied = await accountant(body(warehouseId, code)).expect(403);
    assert.ok(denied.body.meta.correlation_id);
    const scoped = await member(merchantId, 'WAREHOUSE', [warehouseId]);
    const outside = await scoped(body(otherWarehouse, code)).expect(403);
    assert.equal(outside.body.error.code, 'SCOPE_FORBIDDEN');
    await scoped(body(warehouseId, code)).expect(200);
    const malformed = await request(app.getHttpServer())
      .post(route)
      .set('Authorization', 'Bearer x')
      .set('Content-Type', 'application/json')
      .send('{"source_order_code":');
    assert.equal(malformed.status, 400);
    assert.ok(malformed.body.meta.correlation_id);
  });
});
