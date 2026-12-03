import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { ReturnCustodyHandoverResponse, ReturnCustodyResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let returnId: string;
let foreignReturn: string;
type Login = { token: string; id: string };
const who: Record<string, Login> = {};

async function login(merchant: string, role: RoleEnum, warehouse_scopes: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Return custody fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: merchant, token });
  return { token, id: user.id };
}

async function returnRecord(merchant: string, warehouse_id: string | null) {
  const code = `RET05-${randomUUID()}`;
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: code, encrypted_credentials: 'x' },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: code,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Test',
      recipient_address: 'Test',
      created_at: new Date(),
    },
  });
  const shipment = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code: code,
      current_status: 'RETURNING',
      warehouse_id,
    },
  });
  const row = await db.returnRecord.create({
    data: { merchant_id: merchant, shipment_id: shipment.id, tracking_code: code },
  });
  return row.id;
}

const read = (login: Login | null, id = returnId, query = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/returns/${id}/custody${query}`)
    .set('x-correlation-id', randomUUID());
  return login ? req.set('Authorization', `Bearer ${login.token}`) : req;
};
const handover = (login: Login, to: string, key: string, id = returnId) =>
  request(app.getHttpServer())
    .post(`/api/v1/returns/${id}/custody/handovers`)
    .set('Authorization', `Bearer ${login.token}`)
    .set('Idempotency-Key', key)
    .send({ to_user_id: to });
const rows = (id = returnId) =>
  db.returnCustodyEvent.findMany({ where: { return_record_id: id }, orderBy: { seq: 'asc' } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Return custody Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Return custody shop' })),
  });
  const wh = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: `WH-${randomUUID()}`,
      name: 'Kho hoàn',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  returnId = await returnRecord(shop, wh.code);
  foreignReturn = await returnRecord(other, null);
  who.w1 = await login(shop, 'WAREHOUSE', [wh.id]);
  who.w2 = await login(shop, 'WAREHOUSE', [wh.code]);
  who.unscoped = await login(shop, 'WAREHOUSE', []);
  who.accountant = await login(shop, 'ACCOUNTANT', [wh.id]);
  who.otherOwner = await login(other, 'OWNER');
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-RET-05-01 reading the custody records and shows the reader', async () => {
  const res = await read(who.accountant);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data } = res.body as ReturnCustodyResponse;
  assert.equal(data.return_id, returnId);
  assert.equal(data.page_chain_intact, true);
  assert.equal(data.events[0].event_type, 'ACCESS');
  assert.equal(data.events[0].actor_user_id, who.accountant.id);
  assert.equal((await rows()).length, data.events.length);
});

test('AC-RET-05-02/03 a handover is recorded once per Idempotency-Key', async () => {
  const key = `ret05-${randomUUID()}`;
  const first = await handover(who.w1, who.w2.id, key);
  assert.equal(first.status, 201);
  const event = (first.body as ReturnCustodyHandoverResponse).data;
  assert.equal(event.event_type, 'HANDOVER');
  assert.equal(event.to_user_id, who.w2.id);
  const replay = await handover(who.w1, who.w2.id, key);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.meta.replayed, true);
  assert.deepEqual(replay.body.data, event);
  denied(await handover(who.w1, who.w1.id, key), 409, 'IDEMPOTENCY_CONFLICT');
  denied(await handover(who.w1, who.unscoped.id, `${key}-b`), 400, 'VALIDATION_ERROR');
  const res = await read(who.w2);
  assert.equal(res.body.data.current_holder_user_id, who.w2.id);
  assert.equal(res.body.data.page_chain_intact, true);
  const stored = await rows();
  assert.equal(stored.filter((r) => r.event_type === 'HANDOVER').length, 1);
  assert.deepEqual(
    stored.map((r) => r.seq),
    stored.map((_, i) => i + 1)
  );
});

test('AC-RET-05-05 another shop, an unscoped reader and a reader without the grant are refused', async () => {
  const before = (await rows()).length;
  denied(await read(who.otherOwner), 404, 'RESOURCE_NOT_FOUND');
  denied(
    await handover(who.otherOwner, who.w1.id, `ret05-${randomUUID()}`),
    404,
    'RESOURCE_NOT_FOUND'
  );
  denied(await read(who.w1, foreignReturn), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(who.unscoped), 404, 'RESOURCE_NOT_FOUND');
  denied(await handover(who.accountant, who.w1.id, `ret05-${randomUUID()}`), 403, 'FORBIDDEN');
  const anonymous = await read(null);
  assert.equal(anonymous.status, 401);
  assert.equal(typeof anonymous.body.meta.correlation_id, 'string');
  assert.equal((await rows()).length, before);
  assert.equal((await rows(foreignReturn)).length, 0);
});

test('AC-RET-05-09 malformed ids and bodies get the canonical envelope', async () => {
  denied(await read(who.w1, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(who.w1, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  const withBody = await read(who.w1).set('Content-Type', 'application/json').send('{}');
  denied(withBody, 400, 'VALIDATION_ERROR');
  const broken = await request(app.getHttpServer())
    .post(`/api/v1/returns/${returnId}/custody/handovers`)
    .set('Authorization', `Bearer ${who.w1.token}`)
    .set('Idempotency-Key', `ret05-${randomUUID()}`)
    .set('Content-Type', 'application/json')
    .send('{"to_user_id":');
  denied(broken, 400, 'VALIDATION_ERROR');
  // AC-RET-05-04: the permission decides before the body is judged.
  const forbidden = await request(app.getHttpServer())
    .post(`/api/v1/returns/${returnId}/custody/handovers`)
    .set('Authorization', `Bearer ${who.accountant.token}`)
    .set('Idempotency-Key', `ret05-${randomUUID()}`)
    .set('Content-Type', 'application/json')
    .send('{"to_user_id":');
  denied(forbidden, 403, 'FORBIDDEN');
  denied(await read(who.w1, returnId, '?page_size=0'), 400, 'VALIDATION_ERROR');
});

test('AC-RET-05-08 stored custody events cannot be rewritten', async () => {
  const [first] = await rows();
  await assert.rejects(
    db.returnCustodyEvent.update({ where: { id: first.id }, data: { actor_user_id: randomUUID() } })
  );
});

test('AC-RET-05-05 an event cannot pair one shop with a return of another shop', async () => {
  // This shop's first event (seq 1) moved onto the other shop's return: only the composite key fails.
  const { id: _id, ...event } = (await rows())[0];
  assert.equal(event.seq, 1);
  await assert.rejects(
    db.returnCustodyEvent.create({ data: { ...event, return_record_id: foreignReturn } }),
    (e: unknown) => (e as { code?: string }).code === 'P2003'
  );
  assert.equal((await rows(foreignReturn)).length, 0);
});

test('AC-RET-05-01 D11 pages under as_of_seq stay fixed while reads append', async () => {
  const first = await read(who.accountant, returnId, '?page_size=1');
  assert.equal(first.status, 200);
  const anchor = first.body.meta.as_of_seq;
  assert.equal(first.body.data.events[0].seq, anchor);
  const second = await read(who.accountant, returnId, `?page=2&page_size=1&as_of_seq=${anchor}`);
  assert.equal(second.status, 200);
  assert.equal(second.body.meta.as_of_seq, anchor);
  assert.equal(second.body.data.events[0].seq, anchor - 1);
  assert.equal(second.body.data.page_chain_intact, true);
});
