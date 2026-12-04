import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';

type Issue = { field: string; code: string; message: string };
const codes = (list: Issue[]) => list.map((i) => `${i.field}:${i.code}`);

test('FEAT-SRC-01 A3 order edit with a version check over HTTP', async (t) => {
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
    await db.merchant.create({ data: { id: merchantId, name: 'Edit', code: merchantId } });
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
      read: (id: string) =>
        request(app.getHttpServer()).get(`/api/v1/orders/${id}`).set('Authorization', auth),
      edit: (id: string, body: object) =>
        request(app.getHttpServer())
          .patch(`/api/v1/orders/${id}`)
          .set('Authorization', auth)
          .send(body),
    };
  }

  const body = (warehouse_id: string) => ({
    source_order_code: `MAN-${randomUUID().slice(0, 8)}`,
    warehouse_id,
    recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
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
    'AC-SRC-01-09: a stale edit is 409 and the current one saves with a masked audit',
    async () => {
      const { merchantId, warehouseId } = await shop();
      const owner = await member(merchantId);
      const original = body(warehouseId);
      const created = await owner.create(original).expect(201);
      const id: string = created.body.data.id;
      assert.equal(created.body.data.version, 1);

      const changed = {
        ...original,
        recipient: { name: 'Trần Thị B', phone: '0912345678' },
        items: [{ name: 'Quần jean', quantity: 1 }],
        expected_cod_vnd: 250000,
      };
      const saved = await owner.edit(id, { ...changed, version: 1 }).expect(200);
      assert.equal(saved.body.data.version, 2);
      assert.equal(saved.body.data.recipient.name, 'Trần Thị B');
      assert.equal(saved.body.data.expected_cod_vnd, 250000);
      assert.deepEqual(
        saved.body.data.items.map((i: { name: string }) => i.name),
        ['Quần jean']
      );
      assert.equal((await owner.read(id).expect(200)).body.data.version, 2);

      // The same edit again started from version 1: another save came first, nothing changes.
      const stale = await owner
        .edit(id, { ...changed, expected_cod_vnd: 1000, version: 1 })
        .expect(409);
      assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
      assert.equal(stale.body.error.current_version, 2);
      assert.ok(stale.body.meta.correlation_id);
      assert.equal(stale.headers['cache-control'], 'private, no-store');
      const row = await db.order.findFirstOrThrow({ where: { id, merchant_id: merchantId } });
      assert.equal(row.version, 2);
      assert.equal(row.cod_amount, 250000n);
      assert.equal(row.updated_by, owner.userId);
      assert.equal(
        await db.orderItem.count({ where: { order_id: id, merchant_id: merchantId } }),
        1
      );

      const audits = await db.auditLog.findMany({
        where: { merchant_id: merchantId, action: 'ORDER_UPDATE', entity_id: id },
      });
      assert.equal(audits.length, 1);
      const before = audits[0]?.old_value as Record<string, unknown>;
      const after = audits[0]?.new_value as Record<string, unknown>;
      assert.equal(before.expected_cod_vnd, 500000);
      assert.equal(after.expected_cod_vnd, 250000);
      assert.equal(after.version, 2);
      assert.deepEqual(after.changed, [
        'recipient.name',
        'recipient.phone',
        'items',
        'expected_cod_vnd',
      ]);
      const text = JSON.stringify(audits[0]);
      for (const secret of ['0901234567', '0912345678', 'Nguyễn', 'Trần', 'Lê Lợi'])
        assert.ok(!text.includes(secret), `audit leaks ${secret}`);
    }
  );

  await t.test('AC-SRC-01-09: another shop, a missing version and an ingested order', async () => {
    const a = await shop();
    const b = await shop();
    const ownerA = await member(a.merchantId);
    const ownerB = await member(b.merchantId);
    const created = await ownerA.create(body(a.warehouseId)).expect(201);
    const id: string = created.body.data.id;

    const foreign = await ownerB.edit(id, { ...body(b.warehouseId), version: 1 }).expect(404);
    assert.equal(foreign.body.error.code, 'RESOURCE_NOT_FOUND');
    assert.equal(
      await db.auditLog.count({
        where: { merchant_id: b.merchantId, action: 'ORDER_EDIT_DENIED', entity_id: id },
      }),
      1
    );
    const unversioned = await ownerA.edit(id, body(a.warehouseId)).expect(400);
    assert.deepEqual(
      unversioned.body.error.fields.map((f: { field: string }) => f.field),
      ['version']
    );
    await db.order.update({ where: { id }, data: { source_type: 'pos' } });
    const ingested = await ownerA.edit(id, { ...body(a.warehouseId), version: 1 }).expect(409);
    assert.equal(ingested.body.error.code, 'ORDER_NOT_EDITABLE');
    const row = await db.order.findFirstOrThrow({ where: { id } });
    assert.equal(row.version, 1);
  });
});
