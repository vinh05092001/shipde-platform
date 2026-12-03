import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import type { ReferenceSet } from './reference-store';
import type { ReferenceUnit } from './reference-units';

/**
 * FEAT-ADR-01 Slice A2 over HTTP + PostgreSQL. The reference store is replaced by two fixed
 * two-tier versions, so the spec never activates a version in the shared reference tables (D11.12).
 */
const unit = (code: string, level: ReferenceUnit['level'], type: string, name: string) =>
  ({
    code,
    level,
    type,
    name,
    parent: level === 'PROVINCE' ? null : '79',
    aliases: [],
  }) as ReferenceUnit;
const HCM = unit('79', 'PROVINCE', 'Thành phố', 'Hồ Chí Minh');
const V1: ReferenceSet = {
  version: `spec-v1+${randomUUID().slice(0, 8)}`,
  units: [
    HCM,
    unit('26740', 'WARD', 'Phường', 'Bến Nghé'),
    unit('27001', 'WARD', 'Phường', 'An Khánh'),
    unit('27002', 'WARD', 'Xã', 'An Khánh'),
  ],
};
const V2: ReferenceSet = {
  version: `spec-v2+${randomUUID().slice(0, 8)}`,
  units: [HCM, unit('26999', 'WARD', 'Phường', 'Bến Nghé')],
};

describe('FEAT-ADR-01 A2 confirmed canonical address on save', () => {
  let db: PrismaService;
  let app: INestApplication;
  let active = V1;
  const merchants: string[] = [];
  const signingKey = randomUUID();

  before(async () => {
    // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
    const ciUrl =
      process.env.GITHUB_ACTIONS === 'true'
        ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
        : undefined;
    const url = process.env.DATABASE_URL?.trim() || ciUrl;
    const parsed = url && URL.canParse(url) ? new URL(url) : null;
    if (
      !parsed ||
      !/^postgres(ql)?:$/.test(parsed.protocol) ||
      !parsed.hostname ||
      parsed.pathname.length < 2
    )
      throw new Error(
        '[FAIL_CLOSED] Inject a PostgreSQL DATABASE_URL with host and database name.'
      );
    process.env.DATABASE_URL = url;
    process.env.AUTH_TOKEN_SECRET = signingKey;
    const { APP_CONFIG } = await import('../config.token.js');
    const { PrismaService } = await import('../prisma/prisma.service.js');
    const { RbacService } = await import('../rbac/rbac.service.js');
    const { OrdersModule } = await import('../orders/orders.module.js');
    const { WarehousesModule } = await import('../warehouses/warehouses.module.js');
    const { AddressReferenceStore } = await import('./reference-store.js');
    db = new PrismaService({ datasourceUrl: url });
    const module = await Test.createTestingModule({ imports: [OrdersModule, WarehousesModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({})
      .overrideProvider(PrismaService)
      .useValue(db)
      .overrideProvider(AddressReferenceStore)
      .useValue({ active: async () => active, held: async () => active })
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
        await db.auditLog.deleteMany({ where: { merchant_id } });
        await db.warehouse.deleteMany({ where: { merchant_id } });
        await db.deviceSession.deleteMany({ where: { merchant_id } });
        await db.user.deleteMany({ where: { merchant_id } });
        await db.merchant.deleteMany({ where: { id: merchant_id } });
      }
    } finally {
      await app?.close();
    }
  });

  async function owner() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'ADR A2', code: merchantId } });
    merchants.push(merchantId);
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        role: 'OWNER',
        status: 'active',
        full_name: 'Test owner',
        password_hash: randomUUID(),
        warehouse_scopes: ['*'],
      },
    });
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: merchantId, role: 'OWNER', st: 'ACTIVE' },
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
    const http = () => request(app.getHttpServer());
    return {
      merchantId,
      get: (path: string) => http().get(path).set('Authorization', auth),
      post: (path: string, body: object) =>
        http()
          .post(path)
          .set('Authorization', auth)
          .set('Idempotency-Key', randomUUID())
          .send(body),
      patch: (path: string, body: object) =>
        http().patch(path).set('Authorization', auth).send(body),
    };
  }

  const choice = (ward_code: string, reference_version = V1.version) => ({
    reference_version,
    province_code: '79',
    district_code: null,
    ward_code,
  });
  const pickup = (ward: string) => ({ city: 'TP Hồ Chí Minh', district: 'Quận 1', ward });
  const warehouseBody = (ward: string) => ({
    name: 'Kho ADR',
    code: `ADR-${randomUUID().slice(0, 8)}`.toUpperCase(),
    contact_name: 'Kho',
    contact_phone: '0901234567',
    address_line: '1 Lê Lợi',
    ...pickup(ward),
  });
  const orderBody = (warehouse_id: string, ward: string, canonical?: object) => ({
    source_order_code: `ADR-${randomUUID().slice(0, 8)}`,
    warehouse_id,
    recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
    address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward, canonical },
    items: [{ name: 'Áo thun', quantity: 1 }],
    parcels: [{ weight_gram: 500, declared_value_vnd: 100000 }],
    expected_cod_vnd: 0,
    fee_payer: 'SHOP',
  });
  const fields = (res: request.Response) =>
    (res.body.error.fields as { field: string; code: string }[]).map((f) => `${f.field}:${f.code}`);

  it('AC-ADR-01-09/10: warehouses refuse an unconfirmed ambiguous pickup and keep confirmed codes', async () => {
    active = V1;
    const shop = await owner();
    const refused = await shop.post('/api/v1/warehouses', warehouseBody('An Khánh')).expect(400);
    assert.deepEqual(fields(refused), ['canonical_address:CONFIRMATION_REQUIRED']);
    assert.ok(refused.body.meta.correlation_id);
    assert.equal(await db.warehouse.count({ where: { merchant_id: shop.merchantId } }), 0);

    const created = await shop
      .post('/api/v1/warehouses', {
        ...warehouseBody('An Khánh'),
        canonical_address: choice('27002'),
      })
      .expect(201);
    assert.deepEqual(created.body.data.canonical_address, choice('27002'));
    const id = created.body.data.id as string;

    // Another version becomes active: the stored codes and the typed text stay as confirmed.
    active = V2;
    const renamed = await shop.patch(`/api/v1/warehouses/${id}`, {
      name: 'Kho ADR 2',
      ...pickup('An Khánh'),
    });
    assert.equal(renamed.status, 200);
    assert.deepEqual(renamed.body.data.canonical_address, choice('27002'));
    assert.equal(renamed.body.data.ward, 'An Khánh');
    const stale = await shop.patch(`/api/v1/warehouses/${id}`, {
      canonical_address: choice('27002'),
    });
    assert.equal(stale.status, 400);
    assert.deepEqual(fields(stale), ['canonical_address.reference_version:REFERENCE_CHANGED']);
    // New text is matched against the active version and replaces every column.
    const moved = await shop.patch(`/api/v1/warehouses/${id}`, { ward: 'Bến Nghé' }).expect(200);
    assert.deepEqual(moved.body.data.canonical_address, choice('26999', V2.version));

    // Cross-tenant: another shop can neither read nor re-confirm this warehouse.
    const other = await owner();
    await other.get(`/api/v1/warehouses/${id}`).expect(404);
    await other
      .patch(`/api/v1/warehouses/${id}`, { canonical_address: choice('26999', V2.version) })
      .expect(404);
    const row = await db.warehouse.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([row.address_reference, row.ward_code], [V2.version, '26999']);
  });

  it('AC-ADR-01-09/10: orders refuse an unconfirmed ambiguous recipient and keep confirmed codes', async () => {
    active = V1;
    const shop = await owner();
    const wh = await shop.post('/api/v1/warehouses', warehouseBody('Bến Nghé')).expect(201);
    const warehouseId = wh.body.data.id as string;

    const refused = await shop
      .post('/api/v1/orders', orderBody(warehouseId, 'An Khánh'))
      .expect(400);
    assert.deepEqual(fields(refused), ['address.canonical:CONFIRMATION_REQUIRED']);
    const wrong = await shop.post(
      '/api/v1/orders',
      orderBody(warehouseId, 'An Khánh', choice('26740'))
    );
    assert.equal(wrong.status, 400);
    assert.deepEqual(fields(wrong), ['address.canonical:NOT_A_CANDIDATE']);
    const check = await shop
      .post('/api/v1/orders/validate', {
        ...orderBody(warehouseId, 'An Khánh'),
        prohibited_goods_acknowledged: true,
      })
      .expect(200);
    assert.deepEqual(
      check.body.data.blocking.map((i: { field: string; code: string }) => `${i.field}:${i.code}`),
      ['address.canonical:CONFIRMATION_REQUIRED']
    );
    assert.equal(await db.order.count({ where: { merchant_id: shop.merchantId } }), 0);

    const chosen = await shop
      .post('/api/v1/orders', orderBody(warehouseId, 'An Khánh', choice('27001')))
      .expect(201);
    assert.deepEqual(chosen.body.data.address.canonical, choice('27001'));
    const matched = await shop
      .post('/api/v1/orders', orderBody(warehouseId, 'Bến Nghé'))
      .expect(201);
    assert.deepEqual(matched.body.data.address.canonical, choice('26740'));

    active = V2;
    const read = await shop.get(`/api/v1/orders/${matched.body.data.id}`).expect(200);
    assert.deepEqual(read.body.data.address.canonical, choice('26740'));
    assert.equal(read.body.data.address.ward, 'Bến Nghé');
    const stale = await shop.post(
      '/api/v1/orders',
      orderBody(warehouseId, 'Bến Nghé', choice('26740'))
    );
    assert.equal(stale.status, 400);
    assert.deepEqual(fields(stale), ['address.canonical.reference_version:REFERENCE_CHANGED']);

    const other = await owner();
    await other.get(`/api/v1/orders/${matched.body.data.id}`).expect(404);
  });

  it('review round 2: PATCH is_default and POST /default race without a deadlock', async () => {
    active = V1;
    const shop = await owner();
    const ids: string[] = [];
    for (const _ of [0, 1]) {
      const wh = await shop.post('/api/v1/warehouses', warehouseBody('Bến Nghé')).expect(201);
      ids.push(wh.body.data.id as string);
    }
    for (const round of [0, 1, 2, 3, 4, 5]) {
      const id = ids[round % 2];
      const both = await Promise.all([
        shop.patch(`/api/v1/warehouses/${id}`, { is_default: true }),
        shop.post(`/api/v1/warehouses/${id}/default`, {}),
      ]);
      assert.deepEqual(
        both.map((r) => r.status),
        [200, 200]
      );
      const where = { merchant_id: shop.merchantId, is_default: true };
      assert.deepEqual(await db.warehouse.findMany({ where, select: { id: true } }), [{ id }]);
    }
  });
});
