import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

type Issue = { field: string; code: string; message: string };
const codes = (list: Issue[]) => list.map((i) => `${i.field}:${i.code}`);

test('FEAT-SRC-03 A2 create acknowledgement and similar orders over HTTP', async (t) => {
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
    await db.merchant.create({ data: { id: merchantId, name: 'Ack', code: merchantId } });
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
    return {
      userId,
      create: (body: object, key: string = randomUUID()) =>
        request(app.getHttpServer())
          .post('/api/v1/orders')
          .set('Authorization', auth)
          .set('Idempotency-Key', key)
          .send(body),
      validate: (body: object) =>
        request(app.getHttpServer())
          .post('/api/v1/orders/validate')
          .set('Authorization', auth)
          .send(body),
    };
  }

  /** A recent order of the shop with the given recipient phone, COD and warehouse, written directly. */
  async function existing(merchant_id: string, warehouse_id: string, phone: string, cod: number) {
    await db.order.create({
      data: {
        merchant_id,
        warehouse_id,
        order_code: `OLD-${randomUUID().slice(0, 8)}`,
        source_type: 'manual',
        created_at: new Date(),
        cod_amount: BigInt(cod),
        recipient_name: 'Fixture',
        recipient_phone: phone,
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
      },
    });
  }

  const body = (warehouse_id: string, phone = '0901234567') => ({
    source_order_code: `MAN-${randomUUID().slice(0, 8)}`,
    warehouse_id,
    recipient: { name: 'Nguyễn Văn A', phone },
    address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward: 'Bến Nghé' },
    items: [{ name: 'Áo thun', quantity: 2 }],
    parcels: [
      { weight_gram: 800, length_cm: 30, width_cm: 20, height_cm: 10, declared_value_vnd: 1 },
    ],
    expected_cod_vnd: 500000,
    fee_payer: 'RECIPIENT',
    prohibited_goods_acknowledged: true,
  });

  await t.test(
    'AC-SRC-03-07: create needs the acknowledgement and stores who gave it',
    async () => {
      const { merchantId, warehouseId } = await shop();
      const owner = await member(merchantId);
      const { prohibited_goods_acknowledged: _ack, ...without } = body(warehouseId);
      const refused = await owner.create(without).expect(400);
      assert.equal(refused.body.error.code, 'VALIDATION_ERROR');
      assert.deepEqual(codes(refused.body.error.fields), [
        'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
      ]);
      assert.ok(refused.body.meta.correlation_id);
      // Reported together with the origin's own errors, as validate reports them.
      const nowhere = await owner.create({ ...without, warehouse_id: randomUUID() }).expect(400);
      // Create does not order its field errors (D7 sorts validate's issues only); compare as a set.
      assert.deepEqual([...codes(nowhere.body.error.fields)].sort(), [
        'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
        'warehouse_id:NOT_FOUND',
      ]);
      assert.equal(await db.order.count({ where: { merchant_id: merchantId } }), 0);

      const before = Date.now();
      const created = await owner.create(body(warehouseId)).expect(201);
      const row = await db.order.findFirstOrThrow({
        where: { id: created.body.data.id, merchant_id: merchantId },
      });
      assert.equal(row.prohibited_goods_ack_by, owner.userId);
      assert.ok(
        row.prohibited_goods_ack_at && row.prohibited_goods_ack_at.getTime() >= before - 1000
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { merchant_id: merchantId, entity_id: row.id, action: 'ORDER_CREATE' },
      });
      const trail = JSON.stringify(audit);
      assert.equal(audit.user_id, owner.userId);
      assert.ok(trail.includes('"prohibited_goods_acknowledged":true'));
      assert.ok(trail.includes(row.prohibited_goods_ack_at.toISOString()));
      assert.equal(trail.includes('0901234567') || trail.includes('Lê Lợi'), false);
      // Review mq4: replaying the same key and order without the acknowledgement is still refused.
      const key = randomUUID();
      const order = body(warehouseId);
      await owner.create(order, key).expect(201);
      const { prohibited_goods_acknowledged: _gone, ...unacknowledged } = order;
      const replay = await owner.create(unacknowledged, key).expect(400);
      assert.deepEqual(codes(replay.body.error.fields), [
        'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
      ]);
    }
  );

  await t.test(
    'AC-SRC-03-08: a similar in-scope order warns; out-of-scope ones never match',
    async () => {
      const { merchantId, warehouseId } = await shop();
      const otherWarehouse = await warehouse(merchantId);
      const phone = `09${String(Date.now()).slice(-8)}`;
      const owner = await member(merchantId);
      const fresh = await owner.validate(body(warehouseId, phone)).expect(200);
      assert.deepEqual(codes(fresh.body.data.warnings), []);

      // Stored with the other prefix: the same recipient still matches.
      await existing(merchantId, otherWarehouse, `+84${phone.slice(1)}`, 500000);
      const similar = await owner.validate(body(warehouseId, phone)).expect(200);
      assert.equal(similar.body.data.valid, true);
      assert.deepEqual(codes(similar.body.data.warnings), ['recipient.phone:POSSIBLE_DUPLICATE']);
      assert.equal(JSON.stringify(similar.body).includes(phone.slice(1)), false);

      // An Ops user scoped to W1 never learns of the order in the other warehouse.
      const scoped = await member(merchantId, 'OPS_CSKH', [warehouseId]);
      const blind = await scoped.validate(body(warehouseId, phone)).expect(200);
      assert.deepEqual(codes(blind.body.data.warnings), []);
      // Many newer out-of-scope matches never hide the caller's own in-scope one.
      await existing(merchantId, warehouseId, phone, 500000);
      for (let i = 0; i < 51; i++) await existing(merchantId, otherWarehouse, phone, 500000);
      const own = await scoped.validate(body(warehouseId, phone)).expect(200);
      assert.deepEqual(codes(own.body.data.warnings), ['recipient.phone:POSSIBLE_DUPLICATE']);
      // A warehouse user sees phones masked, so the warning never confirms one (no pii:unmask).
      const masked = await member(merchantId, 'WAREHOUSE', [warehouseId]);
      const quiet = await masked.validate(body(warehouseId, phone)).expect(200);
      assert.deepEqual(codes(quiet.body.data.warnings), []);

      // Another COD, or another shop with the same phone and COD, is not similar.
      const otherCod = await owner.validate({ ...body(warehouseId, phone), expected_cod_vnd: 1 });
      assert.deepEqual(codes(otherCod.body.data.warnings), []);
      const stranger = await shop();
      const outsider = await member(stranger.merchantId);
      const foreign = await outsider.validate(body(stranger.warehouseId, phone)).expect(200);
      assert.deepEqual(codes(foreign.body.data.warnings), []);
    }
  );
});
