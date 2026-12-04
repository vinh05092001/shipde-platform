import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ExceptionCaseStatusEnum, RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/exceptions';
const cmd = (version = 1) => ({ version, confirmed: true });

/** Fails closed unless the URL names a PostgreSQL host and database. */
function databaseUrl(): string {
  // The isolated gate injects DATABASE_URL. GitHub Actions copies .env.example without exporting it,
  // and that database belongs to the runner, so only there the .env.example URL is used.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const u = url && URL.canParse(url) ? new URL(url) : null;
  const ok = u && /^postgres(?:ql)?:$/.test(u.protocol) && u.hostname && u.pathname.length > 1;
  assert.ok(ok, 'Inject DATABASE_URL for a dedicated PostgreSQL test database');
  return url as string;
}

test('FEAT-EXC-04 exception redelivery over HTTP + PostgreSQL', async (t) => {
  const url = databaseUrl();
  // Config validation and PrismaService read the environment, so bind it before importing the app.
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
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { RedeliveryModule } = await import('./redelivery.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [RedeliveryModule] })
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

  const merchants: string[] = [];
  t.after(async () => {
    try {
      const merchant_id = { in: merchants };
      await db.exceptionRedeliveryRequest.deleteMany({ where: { merchant_id } });
      await db.exceptionCase.deleteMany({ where: { merchant_id } });
      await db.shipment.deleteMany({ where: { merchant_id } });
      await db.order.deleteMany({ where: { merchant_id } });
      await db.carrierAccount.deleteMany({ where: { merchant_id } });
      await db.deviceSession.deleteMany({ where: { merchant_id } });
      await db.user.deleteMany({ where: { merchant_id } });
      await db.warehouse.deleteMany({ where: { merchant_id } });
      await db.auditLog.deleteMany({ where: { merchant_id } });
      await db.merchant.deleteMany({ where: { id: merchant_id } });
    } finally {
      await app.close();
    }
  });

  const place = { contact_name: 'F', contact_phone: 'synthetic', address_line: 'F', city: 'F' };
  async function warehouse(merchant_id: string) {
    const data = { ...place, merchant_id, name: 'Kho', code: randomUUID(), district: 'F' };
    return (await db.warehouse.create({ data: { ...data, address_json: {} } })).id;
  }

  async function account(merchant_id: string, environment: string) {
    const data = { merchant_id, carrier_code: 'GHN' as const, encrypted_credentials: 'x' };
    return (await db.carrierAccount.create({ data: { ...data, label: randomUUID(), environment } }))
      .id;
  }

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'EXC-04 test', code: merchantId } });
    merchants.push(merchantId);
    return {
      merchantId,
      // GHN redelivery is official documentation: allowed in sandbox, partner proof needed in production.
      sandbox: await account(merchantId, 'sandbox'),
      production: await account(merchantId, 'production'),
      w1: await warehouse(merchantId),
      w2: await warehouse(merchantId),
    };
  }

  type Shop = Awaited<ReturnType<typeof shop>>;
  type CaseOpts = {
    warehouse_id?: string | null;
    status?: ExceptionCaseStatusEnum;
    shipment_status?: ShipmentStatusEnum;
    production?: boolean;
  };
  async function exceptionCase(s: Shop, o: CaseOpts = {}) {
    const warehouse_id = o.warehouse_id === undefined ? s.w1 : o.warehouse_id;
    const order = await db.order.create({
      data: {
        merchant_id: s.merchantId,
        order_code: `EXC04-${randomUUID()}`,
        recipient_name: 'Fixture',
        recipient_phone: '0000000000',
        recipient_province: 'Fixture',
        recipient_address: 'Fixture',
        created_at: new Date(),
      },
    });
    const shipment = await db.shipment.create({
      data: {
        merchant_id: s.merchantId,
        order_id: order.id,
        order_code: order.order_code,
        carrier_code: 'GHN',
        carrier_account_id: o.production ? s.production : s.sandbox,
        tracking_code: `EXC${randomUUID().replaceAll('-', '').toUpperCase()}`,
        warehouse_id,
        current_status: o.shipment_status ?? 'OUT_FOR_DELIVERY',
      },
    });
    const row = await db.exceptionCase.create({
      data: {
        merchant_id: s.merchantId,
        shipment_id: shipment.id,
        tracking_code: shipment.tracking_code,
        warehouse_id,
        exception_type: 'DELIVERY_FAIL',
        status: o.status ?? 'ASSIGNED',
        deadline_at: new Date(Date.now() + 3_600_000),
      },
    });
    return row.id;
  }

  async function member(merchantId: string, role: RoleEnum = 'OWNER', scopes: string[] = []) {
    const [userId, sessionId] = [randomUUID(), randomUUID()];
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
    return {
      userId,
      sessionId,
      // A string body is sent as raw JSON text, so malformed bodies reach the reader.
      redeliver: (id: string, body: object | string, key = `exc04-${randomUUID()}`) =>
        request(app.getHttpServer())
          .post(`${route}/${id}/redelivery`)
          .set('Authorization', auth)
          .set('Idempotency-Key', key)
          .type('application/json')
          .send(body),
    };
  }

  const A = await shop();
  const B = await shop();
  const ownerA = await member(A.merchantId);
  const agentA = await member(A.merchantId, 'OPS_CSKH', [A.w1]);
  const accountantA = await member(A.merchantId, 'ACCOUNTANT');
  const ownerB = await member(B.merchantId);

  await t.test('AC-EXC-04-01: a verified capability records one carrier command', async () => {
    const id = await exceptionCase(A);
    const res = await ownerA.redeliver(id, cmd()).expect(201);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    const { data } = res.body;
    const { path, status, capability_outcome, case_status, case_version } = data;
    assert.deepEqual(
      [data.case_id, path, status, capability_outcome, case_status, case_version],
      [id, 'CARRIER_COMMAND', 'PENDING_DISPATCH', null, 'REATTEMPT_REQUESTED', 2]
    );
    assert.equal(typeof res.body.meta.correlation_id, 'string');
    const kase = await db.exceptionCase.findUniqueOrThrow({ where: { id } });
    assert.deepEqual([kase.status, kase.version], ['REATTEMPT_REQUESTED', 2]);
    const action = 'EXCEPTION_REDELIVERY_REQUEST';
    assert.equal(await db.auditLog.count({ where: { entity_id: data.id, action } }), 1);
  });

  await t.test('AC-EXC-04-02: without verified capability the manual checklist opens', async () => {
    const id = await exceptionCase(A, { production: true });
    const { data } = (await agentA.redeliver(id, cmd()).expect(201)).body;
    assert.deepEqual(
      [data.path, data.status, data.capability_outcome, data.case_status, data.case_version],
      ['MANUAL_CHECKLIST', 'CHECKLIST_OPEN', 'PARTNER_CONFIRMATION_REQUIRED', 'ASSIGNED', 1]
    );
    assert.equal(data.checklist.length, 4);
  });

  await t.test('AC-EXC-04-03: replay, key reuse and a second open request', async () => {
    const id = await exceptionCase(A, { production: true });
    const key = `exc04-${randomUUID()}`;
    const first = await ownerA.redeliver(id, cmd(), key).expect(201);
    const again = await ownerA.redeliver(id, cmd(), key).expect(200);
    assert.equal(again.body.data.id, first.body.data.id);
    assert.equal(again.body.data.replayed, true);
    const reused = await ownerA.redeliver(id, cmd(2), key).expect(409);
    assert.equal(reused.body.error.code, 'IDEMPOTENCY_CONFLICT');
    const open = await ownerA.redeliver(id, cmd()).expect(409);
    assert.equal(open.body.error.code, 'REDELIVERY_ALREADY_OPEN');
    assert.equal(open.body.error.request_id, first.body.data.id);
    assert.equal(await db.exceptionRedeliveryRequest.count({ where: { case_id: id } }), 1);
  });

  await t.test('AC-EXC-04-04: state checks refuse and change nothing', async () => {
    const closed = await exceptionCase(A, { status: 'RESCUED' });
    const delivered = await exceptionCase(A, { shipment_status: 'DELIVERED' });
    const stale = await exceptionCase(A);
    const done = await ownerA.redeliver(closed, cmd()).expect(409);
    assert.equal(done.body.error.code, 'CASE_CLOSED');
    const na = await ownerA.redeliver(delivered, cmd()).expect(409);
    assert.equal(na.body.error.code, 'REDELIVERY_NOT_APPLICABLE');
    const conflict = await ownerA.redeliver(stale, cmd(7)).expect(409);
    assert.deepEqual(
      [conflict.body.error.code, conflict.body.error.current_version],
      ['VERSION_CONFLICT', 1]
    );
    const ids = [closed, delivered, stale];
    assert.equal(await db.exceptionRedeliveryRequest.count({ where: { case_id: { in: ids } } }), 0);
  });

  await t.test('AC-EXC-04-05: tenant, scope, permission, auth and body failures', async () => {
    const id = await exceptionCase(A);
    const foreign = await ownerB.redeliver(id, cmd()).expect(404);
    assert.equal(foreign.body.error.code, 'RESOURCE_NOT_FOUND');
    await agentA.redeliver(await exceptionCase(A, { warehouse_id: A.w2 }), cmd()).expect(404);
    await agentA.redeliver(await exceptionCase(A, { warehouse_id: null }), cmd()).expect(404);
    await ownerA.redeliver('%FF', cmd()).expect(404);
    await ownerA.redeliver('not-a-uuid', cmd()).expect(404);
    await accountantA.redeliver(id, cmd()).expect(403);
    const anon = await request(app.getHttpServer()).post(`${route}/${id}/redelivery`).send(cmd());
    assert.deepEqual([anon.status, typeof anon.body.meta.correlation_id], [401, 'string']);
    const unconfirmed = await ownerA.redeliver(id, { version: 1 }).expect(400);
    assert.equal(unconfirmed.body.error.fields[0].code, 'CONFIRMATION_REQUIRED');
    await ownerA.redeliver(id, cmd(), 'short').expect(400);
    for (const [text, code] of [
      ['{"version":1,"version":1,"confirmed":true}', 'DUPLICATE_KEY'],
      ['{"version":1.0,"confirmed":true}', 'NOT_INTEGER'],
      ['{"version":', 'INVALID_JSON'],
    ]) {
      const res = await ownerA.redeliver(id, text).expect(400);
      assert.equal(res.body.error.fields[0].code, code);
    }
    const unknown = await ownerA.redeliver(id, { ...cmd(), note: '0912345678' }).expect(400);
    assert.equal(JSON.stringify(unknown.body).includes('0912345678'), false);
    await ownerA.redeliver(id, `{"note":"${'x'.repeat(5000)}"}`).expect(413);
    assert.equal((await db.exceptionCase.findUniqueOrThrow({ where: { id } })).version, 1);
    const revoke = { where: { id: ownerA.sessionId }, data: { status: 'REVOKED' as const } };
    await db.deviceSession.update(revoke);
    const revoked = await ownerA.redeliver(id, cmd()).expect(401);
    assert.equal(revoked.body.error.next_action, 'LOGIN');
  });
});
