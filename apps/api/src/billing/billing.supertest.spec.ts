import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { MatchingStatusEnum, RoleEnum } from '@prisma/client';
import type { BillableEventsRecordResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let warehouseUser: string;
let otherOwner: string;
let account: string;
const shipments: Record<string, string> = {};
const statements: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Billing fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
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
  return { token, sid };
}

async function carrierAccount(merchant: string, label: string) {
  const row = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label, encrypted_credentials: 'x' },
  });
  return row.id;
}

async function shipment(merchant: string, key: string, accountId: string) {
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: accountId,
      tracking_code: `BIL${randomUUID().replaceAll('-', '').toUpperCase()}`,
      current_status: 'DELIVERED',
    },
  });
  shipments[key] = row.id;
}

type Line = [string | null, MatchingStatusEnum];

async function statement(
  merchant: string,
  key: string,
  status: string,
  lines: Line[],
  accountId = account
) {
  const row = await db.carrierStatement.create({
    data: {
      merchant_id: merchant,
      carrier_account_id: accountId,
      period_start: new Date('2026-11-01'),
      period_end: new Date('2026-11-30'),
      checksum: randomUUID().replaceAll('-', ''),
      file_storage_key: `fixture/${key}`,
      status,
    },
  });
  await db.statementRow.createMany({
    data: lines.map(([shipmentKey, match_status], i) => ({
      statement_id: row.id,
      line_number: i + 1,
      tracking_code: `LINE-${i + 1}`,
      fee_type: i % 2 ? 'COD_FEE' : 'FREIGHT',
      raw_data: {},
      match_status,
      matched_shipment_id: shipmentKey ? shipments[shipmentKey] : null,
    })),
  });
  statements[key] = row.id;
}

const record = (token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/billing/carrier-statements/${id}/billable-events`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const data = (res: request.Response) => (res.body as BillableEventsRecordResponse).data;

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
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
    !url ||
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Billing Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped readers run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Billing shop' })),
  });
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE does not hold reconciliation:run_review_audit.
  warehouseUser = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  account = await carrierAccount(shop, 'billing-main');
  const offAccount = await carrierAccount(shop, 'billing-off');
  await shipment(shop, 'one', account);
  await shipment(shop, 'two', account);
  await shipment(shop, 'fuzzy', account);
  await shipment(shop, 'off', offAccount);
  const foreignAccount = await carrierAccount(other, 'billing-foreign');
  await shipment(other, 'foreign', foreignAccount);
  await statement(shop, 'audited', 'RECONCILED', [
    ['one', 'MATCHED_EXACT'],
    ['one', 'MATCHED_EXACT'],
    ['two', 'MATCHED_EXACT'],
    ['fuzzy', 'MATCHED_FUZZY'],
    [null, 'UNMATCHED'],
    ['off', 'MATCHED_EXACT'],
    ['foreign', 'MATCHED_EXACT'],
  ]);
  await statement(shop, 'revision', 'CLOSED', [['one', 'MATCHED_EXACT']]);
  await statement(shop, 'open', 'DRAFT', [['fuzzy', 'MATCHED_EXACT']]);
  // The other shop's statement is on the account its waybill ships with, so it bills there.
  await statement(
    other,
    'foreignStatement',
    'RECONCILED',
    [['foreign', 'MATCHED_EXACT']],
    foreignAccount
  );
});

after(async () => {
  try {
    if (db) {
      // Billable events first: their account key is NO ACTION by design.
      await db.billableEvent.deleteMany({ where: { merchant_id: { in: [shop, other] } } });
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-BIL-01-01 the owner bills each exactly matched waybill once', async () => {
  const res = await record(owner, statements.audited);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual(data(res), {
    statement_id: statements.audited,
    billed_waybills: 2,
    already_billed_waybills: 0,
    not_billable_rows: 4,
    recorded: 2,
  });
  const events = await db.billableEvent.findMany({
    where: { merchant_id: shop },
    orderBy: { waybill: 'asc' },
  });
  assert.deepEqual(events.map((e) => e.shipment_id).sort(), [shipments.one, shipments.two].sort());
  assert.ok(events.every((e) => e.carrier_account_id === account));
  assert.ok(events.every((e) => e.statement_id === statements.audited));
  const audits = await db.auditLog.count({
    where: { merchant_id: shop, action: 'BILLABLE_EVENTS_RECORDED' },
  });
  assert.equal(audits, 1);
});

test('AC-BIL-01-02 and -03 a repeat or a revised statement never bills again', async () => {
  const again = await record(owner, statements.audited);
  assert.equal(again.status, 200);
  assert.equal(data(again).recorded, 0);
  assert.equal(data(again).billed_waybills, 2);
  const revised = await record(owner, statements.revision);
  assert.equal(revised.status, 200);
  assert.deepEqual(data(revised), {
    statement_id: statements.revision,
    billed_waybills: 0,
    already_billed_waybills: 1,
    not_billable_rows: 0,
    recorded: 0,
  });
  assert.equal(await db.billableEvent.count({ where: { merchant_id: shop } }), 2);
});

test('AC-BIL-01-04 an open statement is refused with 409', async () => {
  denied(await record(owner, statements.open), 409, 'CONFLICT');
  const fuzzy = await db.billableEvent.count({ where: { shipment_id: shipments.fuzzy } });
  assert.equal(fuzzy, 0);
});

test('AC-BIL-01-05 tenant: foreign, unknown and malformed ids are the same 404', async () => {
  denied(await record(otherOwner, statements.audited), 404, 'RESOURCE_NOT_FOUND');
  denied(await record(owner, statements.foreignStatement), 404, 'RESOURCE_NOT_FOUND');
  denied(await record(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  const malformed = await record(owner, '%FF');
  denied(malformed, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(malformed.text, /%FF|\\xff/i);
  // The other shop bills its own statement; this shop's ledger is unchanged.
  assert.equal(data(await record(otherOwner, statements.foreignStatement)).recorded, 1);
  assert.equal(await db.billableEvent.count({ where: { merchant_id: shop } }), 2);
});

test('AC-BIL-01-06 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await record(null, statements.audited), 401, 'UNAUTHENTICATED');
  denied(await record(null, '%FF'), 401, 'UNAUTHENTICATED');
  denied(await record(warehouseUser, statements.audited), 403, 'FORBIDDEN');
  const withBody = await record(owner, statements.audited)
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await record(ended.token, statements.audited);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
