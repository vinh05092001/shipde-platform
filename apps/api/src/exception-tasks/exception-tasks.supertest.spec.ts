import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ExceptionCaseStatusEnum, RoleEnum } from '@prisma/client';
import request from 'supertest';

const route = '/api/v1/exceptions';
const cmd = (assignee_user_id: string, version = 1) => ({ assignee_user_id, version });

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

test('FEAT-EXC-03 exception assignment over HTTP + PostgreSQL', async (t) => {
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
  const { ExceptionTasksModule } = await import('./exception-tasks.module');
  const { ExceptionsModule } = await import('../exceptions/exceptions.module');
  const { applyBodyParsers } = await import('../body-parsers');

  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({
    imports: [ExceptionTasksModule, ExceptionsModule],
  })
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

  async function shop() {
    const merchantId = randomUUID();
    await db.merchant.create({ data: { id: merchantId, name: 'EXC-03 test', code: merchantId } });
    merchants.push(merchantId);
    const account = await db.carrierAccount.create({
      data: {
        merchant_id: merchantId,
        carrier_code: 'GHN',
        label: `exc03-${randomUUID()}`,
        encrypted_credentials: 'x',
      },
    });
    return {
      merchantId,
      account: account.id,
      w1: await warehouse(merchantId),
      w2: await warehouse(merchantId),
    };
  }

  type Shop = Awaited<ReturnType<typeof shop>>;
  async function exceptionCase(
    s: Shop,
    warehouse_id: string | null,
    status: ExceptionCaseStatusEnum = 'OPEN'
  ) {
    const order = await db.order.create({
      data: {
        merchant_id: s.merchantId,
        order_code: `EXC03-${randomUUID()}`,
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
        carrier_account_id: s.account,
        tracking_code: `EXC${randomUUID().replaceAll('-', '').toUpperCase()}`,
        warehouse_id,
        current_status: 'OUT_FOR_DELIVERY',
      },
    });
    const row = await db.exceptionCase.create({
      data: {
        merchant_id: s.merchantId,
        shipment_id: shipment.id,
        tracking_code: shipment.tracking_code,
        warehouse_id,
        exception_type: 'DELIVERY_FAIL',
        status,
        deadline_at: new Date(Date.now() + 3_600_000),
      },
    });
    return row.id;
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
      sessionId,
      workbox: () => request(app.getHttpServer()).get(route).set('Authorization', auth),
      // A string body is sent as raw JSON text, so malformed bodies reach the reader.
      assign: (id: string, body: object | string) =>
        request(app.getHttpServer())
          .post(`${route}/${id}/assignment`)
          .set('Authorization', auth)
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

  await t.test('D3: the scoped workbox supplies the seen version for reassignment', async () => {
    const id = await exceptionCase(A, A.w1);
    await exceptionCase(A, A.w2);
    await exceptionCase(B, B.w1);
    await ownerA.assign(id, cmd(ownerA.userId)).expect(200);

    const listed = await agentA.workbox().expect(200);
    assert.deepEqual(
      listed.body.data.map((row: { id: string }) => row.id),
      [id]
    );
    assert.equal(listed.body.data[0].assigned_to, ownerA.userId);
    assert.equal(Object.hasOwn(listed.body.data[0], 'version'), false);
    assert.deepEqual(listed.body.meta.case_versions, { [id]: 2 });
    const seen = listed.body.meta.case_versions[id];
    await agentA.assign(id, cmd(agentA.userId, seen)).expect(200);
    const stale = await ownerA.assign(id, cmd(ownerA.userId, seen)).expect(409);
    assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
    const refreshed = await agentA.workbox().expect(200);
    assert.equal(refreshed.body.data[0].assigned_to, agentA.userId);
    assert.deepEqual(refreshed.body.meta.case_versions, { [id]: 3 });
  });

  await t.test('AC-EXC-03-01: the owner assigns an open case to a scoped agent', async () => {
    const id = await exceptionCase(A, A.w1);
    const res = await ownerA.assign(id, cmd(agentA.userId)).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.deepEqual(
      { ...res.body.data, updated_at: undefined },
      { id, status: 'ASSIGNED', assigned_to: agentA.userId, version: 2, updated_at: undefined }
    );
    assert.equal(typeof res.body.meta.correlation_id, 'string');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { merchant_id: A.merchantId, entity_id: id, action: 'EXCEPTION_CASE_ASSIGN' },
    });
    const expected = { status: 'ASSIGNED', assigned_to: agentA.userId, version: 2 };
    assert.deepEqual(audit.new_value, expected);
  });

  await t.test('AC-EXC-03-02: an agent acknowledges; a retry is unchanged', async () => {
    const id = await exceptionCase(A, A.w1);
    const body = cmd(agentA.userId);
    await agentA.assign(id, body).expect(200);
    const again = await agentA.assign(id, body).expect(200);
    assert.equal(again.body.data.version, 2);
    const audits = await db.auditLog.count({
      where: { merchant_id: A.merchantId, entity_id: id },
    });
    assert.equal(audits, 1);
  });

  await t.test('AC-EXC-03-03: stale version, finished case and ineligible assignee', async () => {
    const id = await exceptionCase(A, A.w2);
    await ownerA.assign(id, cmd(ownerA.userId)).expect(200);
    const stale = await ownerA.assign(id, cmd(agentA.userId)).expect(409);
    assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
    assert.equal(stale.body.error.current_version, 2);
    // The agent is granted W1 only; the accountant lacks the exception permission.
    for (const assignee of [agentA.userId, accountantA.userId, ownerB.userId]) {
      const res = await ownerA.assign(id, cmd(assignee, 2)).expect(400);
      assert.equal(res.body.error.fields[0].code, 'ASSIGNEE_NOT_ELIGIBLE');
    }
    const closed = await exceptionCase(A, A.w1, 'RESCUED');
    const res = await ownerA.assign(closed, cmd(agentA.userId)).expect(409);
    assert.equal(res.body.error.code, 'CASE_CLOSED');
  });

  await t.test('AC-EXC-03-04: other shop, unreadable case and malformed ids are 404', async () => {
    const id = await exceptionCase(A, A.w1);
    const body = cmd(ownerB.userId);
    assert.equal((await ownerB.assign(id, body).expect(404)).body.error.code, 'RESOURCE_NOT_FOUND');
    const w2 = await exceptionCase(A, A.w2);
    await agentA.assign(w2, cmd(agentA.userId)).expect(404);
    const unplaced = await exceptionCase(A, null);
    await agentA.assign(unplaced, cmd(agentA.userId)).expect(404);
    await ownerA.assign('%FF', body).expect(404);
    await ownerA.assign('not-a-uuid', body).expect(404);
    const row = await db.exceptionCase.findUniqueOrThrow({ where: { id } });
    assert.equal(row.version, 1);
    assert.equal(row.assigned_to, null);
  });

  await t.test('AC-EXC-03-05: auth, permission and body failures', async () => {
    const id = await exceptionCase(A, A.w1);
    const anon = await request(app.getHttpServer())
      .post(`${route}/${id}/assignment`)
      .send(cmd(ownerA.userId))
      .expect(401);
    assert.equal(typeof anon.body.meta.correlation_id, 'string');
    await accountantA.assign(id, cmd(ownerA.userId)).expect(403);
    for (const [text, code] of [
      ['{"version":1,"version":1,"assignee_user_id":"x"}', 'DUPLICATE_KEY'],
      [`{"assignee_user_id":"${ownerA.userId}","version":1.0}`, 'NOT_INTEGER'],
      ['{"version":', 'INVALID_JSON'],
    ]) {
      const res = await ownerA.assign(id, text).expect(400);
      assert.equal(res.body.error.fields[0].code, code);
    }
    const unknown = await ownerA
      .assign(id, { assignee_user_id: '0912345678', version: 1, merchant_id: B.merchantId })
      .expect(400);
    assert.equal(JSON.stringify(unknown.body).includes('0912345678'), false);
    await ownerA.assign(id, `{"note":"${'x'.repeat(5000)}"}`).expect(413);
    const revoke = { where: { id: ownerA.sessionId }, data: { status: 'REVOKED' as const } };
    await db.deviceSession.update(revoke);
    await ownerA.assign(id, cmd(ownerA.userId)).expect(401);
  });
});
