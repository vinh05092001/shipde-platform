import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import request from 'supertest';

const scanRoute = '/api/v1/returns/scans';
const route = (receipt: string) => `${scanRoute}/${receipt}/condition`;
const SITE = { contact_name: 'F', contact_phone: 'x', address_line: 'F', district: 'F', city: 'F' };

/** Fails closed: only a PostgreSQL URL naming a host and a database is used. */
function databaseUrl(): string {
  // The isolated gate injects DATABASE_URL. GitHub Actions copies .env.example without exporting it,
  // and that database belongs to the runner, so only there the .env.example URL is used.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  assert.ok(
    parsed &&
      /^postgres(?:ql)?:$/.test(parsed.protocol) &&
      parsed.hostname &&
      parsed.pathname.length > 1,
    'Inject DATABASE_URL for a dedicated PostgreSQL test database'
  );
  return url as string;
}

test('FEAT-RET-03 return condition checklist over HTTP + PostgreSQL', async (t) => {
  const url = databaseUrl();
  // Config validation and PrismaService read the environment, so bind it before importing the app.
  const inherited = { url: process.env.DATABASE_URL, key: process.env.AUTH_TOKEN_SECRET };
  const signingKey = randomUUID();
  process.env.DATABASE_URL = url;
  process.env.AUTH_TOKEN_SECRET = signingKey;
  const restore = (name: string, value?: string) =>
    value === undefined ? delete process.env[name] : (process.env[name] = value);
  t.after(() => [
    restore('DATABASE_URL', inherited.url),
    restore('AUTH_TOKEN_SECRET', inherited.key),
  ]);

  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { signAccessToken } = await import('../auth/token.util');
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { ReturnScansModule } = await import('./return-scans.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [ReturnScansModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  await app.get(RbacService).seedPromise;

  // Every fixture belongs to a shop this run created; cleanup touches only those shops.
  const merchants: string[] = [];
  t.after(async () => {
    try {
      const merchant_id = { in: merchants };
      await db.returnRecord.deleteMany({ where: { merchant_id } });
      await db.shipment.deleteMany({ where: { merchant_id } });
      await db.carrierAccount.deleteMany({ where: { merchant_id } });
      await db.order.deleteMany({ where: { merchant_id } });
      await db.deviceSession.deleteMany({ where: { merchant_id } });
      await db.user.deleteMany({ where: { merchant_id } });
      await db.warehouse.deleteMany({ where: { merchant_id } });
      await db.merchant.deleteMany({ where: { id: merchant_id } });
    } finally {
      await app.close();
    }
  });

  async function warehouse(merchant_id: string) {
    const row = await db.warehouse.create({
      data: {
        ...{ merchant_id, name: 'Kho thử', code: randomUUID(), address_json: {} },
        ...SITE,
      },
    });
    return row.id;
  }

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'Return test', code: merchantId } });
    merchants.push(merchantId);
    const data = { merchant_id: merchantId, carrier_code: 'GHN' as const, label: 'ret03' };
    const account = await db.carrierAccount.create({
      data: { ...data, encrypted_credentials: 'x' },
    });
    const [w1, w2] = [await warehouse(merchantId), await warehouse(merchantId)];
    return { merchantId, account: account.id, w1, w2 };
  }

  type Shop = Awaited<ReturnType<typeof shop>>;

  /** A shipment of the shop with a per-run unique upper-case waybill. */
  async function parcel(s: Shop, warehouse_id: string, current_status: ShipmentStatusEnum) {
    const order = await db.order.create({
      data: {
        merchant_id: s.merchantId,
        warehouse_id,
        order_code: `RET03-${randomUUID()}`,
        ...{ recipient_name: 'Fixture', recipient_phone: '0900000000', created_at: new Date() },
        ...{ recipient_province: 'Fixture', recipient_address: 'Fixture' },
        // The order shipped as one parcel holding 1 + 2 units, so 3 are expected back.
        items: {
          create: [
            { line_no: 1, name: 'Áo', quantity: 1 },
            { line_no: 2, name: 'Quần', quantity: 2 },
          ],
        },
      },
    });
    const tracking_code = `R3${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
    const row = await db.shipment.create({
      data: {
        merchant_id: s.merchantId,
        ...{ order_id: order.id, order_code: order.order_code, carrier_code: 'GHN' },
        ...{ carrier_account_id: s.account, tracking_code, warehouse_id, current_status },
      },
    });
    return { id: row.id, waybill: tracking_code };
  }

  async function member(
    merchantId: string,
    role: RoleEnum = 'OWNER',
    warehouse_scopes: string[] = []
  ) {
    const [userId, sessionId] = [randomUUID(), randomUUID()];
    await db.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        ...{ role, status: 'active', full_name: 'Test user', password_hash: randomUUID() },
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
      sessionId,
      scan: (waybill: string) =>
        request(app.getHttpServer())
          .post(scanRoute)
          .set('Authorization', auth)
          .set('Idempotency-Key', `scan-${randomUUID()}`)
          .type('application/json')
          .send({ waybill }),
      // A string body is sent as raw JSON text, so malformed and duplicate-key bodies reach the reader.
      check: (receipt: string, body: object | string, key?: string) => {
        const req = request(app.getHttpServer())
          .post(route(receipt))
          .set('Authorization', auth)
          .type('application/json');
        return (key ? req.set('Idempotency-Key', key) : req).send(body);
      },
    };
  }

  const key = () => `ret03-${randomUUID()}`;
  const ANSWERS = { package: 'INTACT', seal: 'INTACT', item: 'MATCHES', damage: 'NONE' };
  const CLEAN = { ...ANSWERS, received_quantity: 3 };
  const A = await shop();
  const B = await shop();
  const ownerA = await member(A.merchantId);
  const ownerB = await member(B.merchantId);
  const checks = (return_record_id: string) =>
    db.returnConditionCheck.count({ where: { return_record_id } });
  /** A returning parcel of shop A, scanned by its owner: the receipt id. */
  const receipt = async (warehouse_id = A.w1) => {
    const p = await parcel(A, warehouse_id, 'RETURNING');
    return (await ownerA.scan(p.waybill).expect(201)).body.data.id as string;
  };

  await t.test('AC-RET-03-01: a checklist is recorded against a scanned receipt', async () => {
    const r = await receipt();
    const res = await ownerA.check(r, CLEAN, key()).expect(201);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.deepEqual(res.body.data, {
      ...res.body.data,
      receipt_id: r,
      quantity: { received: 3, expected: 3, result: 'MATCH' },
      outcome: 'OK',
      issues: [],
      checked_by: ownerA.userId,
    });
    const row = await db.returnConditionCheck.findUniqueOrThrow({ where: { return_record_id: r } });
    assert.equal(row.checked_at.toISOString(), res.body.data.checked_at);
    const audit = await db.auditLog.findFirst({
      where: { merchant_id: A.merchantId, entity_id: row.id, action: 'RETURN_CONDITION_RECORD' },
    });
    assert.deepEqual(Object.keys(audit?.new_value as object).sort(), [
      'correlation_id',
      'outcome',
      'return_record_id',
    ]);
  });

  await t.test('AC-RET-03-02: a receipt gets exactly one checklist', async () => {
    const r = await receipt();
    const k = key();
    const first = await ownerA.check(r, CLEAN, k).expect(201);
    // The offline queue resends after a lost response: the same checklist comes back.
    assert.deepEqual((await ownerA.check(r, CLEAN, k).expect(201)).body.data, first.body.data);
    const again = await ownerA.check(r, CLEAN, key()).expect(409);
    assert.equal(again.body.error.code, 'CONDITION_ALREADY_RECORDED');
    assert.equal(again.body.error.check_id, first.body.data.id);
    const reused = await ownerA.check(r, { ...CLEAN, damage: 'MAJOR' }, k).expect(409);
    assert.equal(reused.body.error.code, 'IDEMPOTENCY_CONFLICT');
    // Two devices race on one receipt: one checklist, the other is refused.
    const race = await receipt();
    const send = () => ownerA.check(race, CLEAN, key());
    const statuses = (await Promise.all([send(), send()])).map((res) => res.status).sort();
    assert.deepEqual(statuses, [201, 409]);
    assert.deepEqual([await checks(race), await checks(r)], [1, 1]);
  });

  const refused = (res: request.Response, status: number, code: string) => {
    assert.deepEqual([res.status, res.body.error.code], [status, code]);
    assert.ok(res.body.meta.correlation_id);
  };

  await t.test('AC-RET-03-03: only the owning shop, in scope, checks a receipt', async () => {
    const r = await receipt(A.w2);
    const scoped = await member(A.merchantId, 'WAREHOUSE', [A.w1]);
    // Cross-tenant, ungranted warehouse, unknown and undecodable ids: one canonical 404.
    refused(await ownerB.check(r, CLEAN, key()), 404, 'RESOURCE_NOT_FOUND');
    refused(await scoped.check(r, CLEAN, key()), 404, 'RESOURCE_NOT_FOUND');
    refused(await ownerA.check(randomUUID(), CLEAN, key()), 404, 'RESOURCE_NOT_FOUND');
    refused(await ownerA.check('%FF', CLEAN, key()), 404, 'RESOURCE_NOT_FOUND');
    assert.equal(await checks(r), 0);
    await scoped.check(await receipt(A.w1), CLEAN, key()).expect(201);
  });

  await t.test('AC-RET-03-04: malformed requests get the canonical 400/413', async () => {
    const r = await receipt();
    const text = (q: string) =>
      JSON.stringify(CLEAN).replace('"received_quantity":3', `"received_quantity":${q}`);
    for (const body of [text('3.0'), text('3e0'), { ...CLEAN, item: 'EMPTY' }])
      refused(await ownerA.check(r, body, key()), 400, 'VALIDATION_ERROR');
    const fraction = await ownerA.check(r, text('3.0'), key());
    assert.deepEqual(
      fraction.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
      [['received_quantity', 'NOT_INTEGER']]
    );
    refused(await ownerA.check(r, CLEAN), 400, 'VALIDATION_ERROR');
    const big = { ...CLEAN, pad: 'x'.repeat(5000) };
    refused(await ownerA.check(r, big, key()), 413, 'PAYLOAD_TOO_LARGE');
    assert.equal(await checks(r), 0);
    await ownerA.check(r, text('3'), key()).expect(201);
  });

  await t.test('AC-RET-03-05: no session, permission or live session is refused', async () => {
    const r = await receipt();
    const none = await request(app.getHttpServer()).post(route(r)).send(CLEAN).expect(401);
    assert.ok(none.body.meta.correlation_id);
    // D2/D5: a fraction is raised after the guards, so no session is still 401.
    const text = JSON.stringify(CLEAN).replace('"received_quantity":3', '"received_quantity":3.0');
    await request(app.getHttpServer())
      .post(route(r))
      .type('application/json')
      .send(text)
      .expect(401);
    const finance = await member(A.merchantId, 'ACCOUNTANT');
    const denied = await finance.check(r, { not: 'validated' }, 'short').expect(403);
    assert.equal(denied.body.error.code, 'FORBIDDEN');
    const revoked = await member(A.merchantId);
    await db.deviceSession.update({
      where: { id: revoked.sessionId },
      data: { status: 'REVOKED' },
    });
    const gone = await revoked.check(r, CLEAN, key()).expect(401);
    assert.equal(gone.body.error.next_action, 'LOGIN');
    assert.equal(await checks(r), 0);
  });
});
