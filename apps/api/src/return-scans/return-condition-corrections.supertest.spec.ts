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

test('FEAT-RET-03 A2 read and correct a return condition checklist over HTTP + PostgreSQL', async (t) => {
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
        order_code: `RET03A2-${randomUUID()}`,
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
      read: (receipt: string) =>
        request(app.getHttpServer()).get(route(receipt)).set('Authorization', auth),
      correct: (receipt: string, body: object | string, key?: string) => {
        const req = request(app.getHttpServer())
          .post(`${route(receipt)}/corrections`)
          .set('Authorization', auth)
          .type('application/json');
        return (key ? req.set('Idempotency-Key', key) : req).send(body);
      },
    };
  }

  const key = () => `ret03-${randomUUID()}`;
  const ANSWERS = { package: 'INTACT', seal: 'INTACT', item: 'MATCHES', damage: 'NONE' };
  const CLEAN = { ...ANSWERS, received_quantity: 3 };
  const SHORT = { ...ANSWERS, received_quantity: 2 };
  const FIX = { ...CLEAN, reason: 'MISCOUNTED', revision: 1 };
  const A = await shop();
  const B = await shop();
  const ownerA = await member(A.merchantId);
  const ownerB = await member(B.merchantId);
  const corrections = (return_record_id: string) =>
    db.returnConditionCorrection.count({ where: { check: { return_record_id } } });
  /** A returning parcel of shop A, scanned by its owner: the receipt id. */
  const receipt = async (warehouse_id = A.w1) => {
    const p = await parcel(A, warehouse_id, 'RETURNING');
    return (await ownerA.scan(p.waybill).expect(201)).body.data.id as string;
  };
  /** A receipt whose checklist the warehouse operator recorded short (2 of 3): ISSUE. */
  const operator = await member(A.merchantId, 'WAREHOUSE', [A.w1]);
  const checked = async () => {
    const r = await receipt();
    await operator.check(r, SHORT, key()).expect(201);
    return r;
  };
  const refused = (res: request.Response, status: number, code: string) => {
    assert.deepEqual([res.status, res.body.error.code], [status, code]);
    assert.ok(res.body.meta.correlation_id);
  };

  await t.test(
    'AC-RET-03-06: a checked receipt is read; other ids are canonical refusals',
    async () => {
      const r = await checked();
      const res = await ownerA.read(r.toUpperCase()).expect(200);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      assert.equal(res.headers.etag, undefined);
      assert.deepEqual(
        [res.body.data.revision, res.body.data.corrected_by, res.body.data.corrections],
        [1, null, []]
      );
      assert.equal(res.body.data.checklist.outcome, 'ISSUE');
      refused(await ownerA.read(await receipt()), 404, 'CONDITION_NOT_RECORDED');
      refused(await ownerB.read(r), 404, 'RESOURCE_NOT_FOUND');
      refused(await ownerA.read(randomUUID()), 404, 'RESOURCE_NOT_FOUND');
      refused(await ownerA.read('%FF'), 404, 'RESOURCE_NOT_FOUND');
      refused(await (await member(A.merchantId, 'ACCOUNTANT')).read(r), 403, 'FORBIDDEN');
      await request(app.getHttpServer()).get(route(r)).expect(401);
    }
  );

  await t.test(
    'AC-RET-03-07: a second user corrects the count with history and audit',
    async () => {
      const r = await checked();
      const res = await ownerA.correct(r, FIX, key()).expect(200);
      assert.equal(res.headers['cache-control'], 'private, no-store');
      const { checklist, revision, corrected_by, corrections: history } = res.body.data;
      assert.deepEqual([checklist.outcome, checklist.checked_by], ['OK', operator.userId]);
      assert.deepEqual([revision, corrected_by, history.length], [2, ownerA.userId, 1]);
      assert.deepEqual(history[0].previous, { ...SHORT, outcome: 'ISSUE' });
      assert.deepEqual((await ownerA.read(r).expect(200)).body.data, res.body.data);
      const audit = await db.auditLog.findFirst({
        where: {
          merchant_id: A.merchantId,
          entity_id: checklist.id,
          action: 'RETURN_CONDITION_CORRECT',
        },
      });
      assert.deepEqual(Object.keys(audit?.new_value as object).sort(), [
        'correlation_id',
        'outcome',
        'reason',
        'return_record_id',
        'revision',
      ]);
    }
  );

  await t.test(
    'AC-RET-03-08: the last writer, stale revision, no change and scope are refused',
    async () => {
      const r = await checked();
      refused(await operator.correct(r, FIX, key()), 403, 'SECOND_PERSON_REQUIRED');
      const stale = await ownerA.correct(r, { ...FIX, revision: 2 }, key());
      refused(stale, 409, 'CONDITION_REVISION_STALE');
      assert.ok(stale.body.error.check_id);
      refused(await ownerA.correct(r, { ...FIX, ...SHORT }, key()), 400, 'VALIDATION_ERROR');
      refused(await ownerB.correct(r, FIX, key()), 404, 'RESOURCE_NOT_FOUND');
      refused(await ownerA.correct(await receipt(), FIX, key()), 404, 'CONDITION_NOT_RECORDED');
      assert.equal(await corrections(r), 0);
      // Two second users race on revision 1: one correction, the other is stale.
      const send = () => ownerA.correct(r, FIX, key());
      const statuses = (await Promise.all([send(), send()])).map((res) => res.status).sort();
      assert.deepEqual(statuses, [200, 409]);
      assert.equal(await corrections(r), 1);
    }
  );

  await t.test('AC-RET-03-09: replay, key reuse and malformed corrections', async () => {
    const r = await checked();
    const k = key();
    const first = await ownerA.correct(r, FIX, k).expect(200);
    assert.deepEqual((await ownerA.correct(r, FIX, k).expect(200)).body.data, first.body.data);
    refused(await ownerA.correct(r, { ...FIX, reason: 'MISREAD' }, k), 409, 'IDEMPOTENCY_CONFLICT');
    assert.equal(await corrections(r), 1);
    const fraction = await operator.correct(
      r,
      JSON.stringify({ ...FIX, revision: 2 }).replace('"revision":2', '"revision":2.0'),
      key()
    );
    refused(fraction, 400, 'VALIDATION_ERROR');
    assert.deepEqual(fraction.body.error.fields, [
      { field: 'revision', code: 'NOT_INTEGER', message: fraction.body.error.fields[0].message },
    ]);
    refused(await operator.correct(r, { ...FIX, reason: 'typo' }, key()), 400, 'VALIDATION_ERROR');
    refused(await operator.correct(r, { ...FIX, revision: 2 }), 400, 'VALIDATION_ERROR');
    refused(await operator.correct('%FF', FIX, key()), 404, 'RESOURCE_NOT_FOUND');
    await request(app.getHttpServer())
      .post(`${route(r)}/corrections`)
      .send(FIX)
      .expect(401);
    assert.equal(await corrections(r), 1);
  });
});
