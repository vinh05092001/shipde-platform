import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { FindingCasePeriodsResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const OPENED = new Date(Date.now() - 70 * 86_400_000);
const vnMonth = (at: Date) => new Date(at.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 7);
const nextMonth = (p: string) => {
  const [y, m] = p.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};
const ORIGIN = vnMonth(OPENED);
const NEXT = nextMonth(ORIGIN);
const LATER = nextMonth(NEXT);
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let warehouseRole: string;
let otherOwner: string;
const findings: Record<string, string> = {};
const caseIds: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Case period fixture',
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
  return { token, sid };
}

/** A shipment, one D1 finding at warehouse `ref` and, unless `status` is null, its case. */
async function finding(merchant: string, key: string, ref: string | null, status: string | null) {
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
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
  const tracking_code = `CFW${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const shipment = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code,
      warehouse_id: ref,
      current_status: 'DELIVERED',
    },
  });
  const row = await db.discrepancy.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      tracking_code,
      warehouse_id: ref,
      type: 'D1_WEIGHT',
      amount: 125000n,
    },
  });
  findings[key] = row.id;
  if (status === null) return;
  const opened = await db.findingCase.create({
    data: {
      merchant_id: merchant,
      discrepancy_id: row.id,
      status,
      suspected_vnd: 125000n,
      opened_by: randomUUID(),
      opened_at: OPENED,
    },
  });
  caseIds[key] = opened.id;
}

const call = (method: 'get' | 'put', token: string | null, url: string) => {
  const req = request(app.getHttpServer())[method](url).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const base = (id: string) => `/api/v1/findings/${id}/case/periods`;
const carry = (token: string | null, id: string, period = NEXT) =>
  call('put', token, `${base(id)}/${period}`);
const list = (token: string | null, id: string) => call('get', token, base(id));

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

const links = (key: string) =>
  db.findingCasePeriod.findMany({
    where: { merchant_id: shop, case_id: caseIds[key] },
    orderBy: { period: 'asc' },
  });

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
    throw new Error('[FAIL_CLOSED] Case period Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped guards run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Case period shop' })),
  });
  const warehouse = (code: string) =>
    db.warehouse.create({
      data: {
        merchant_id: shop,
        code,
        name: code,
        contact_name: 'Fixture',
        contact_phone: '0',
        address_line: 'Fixture',
        district: 'Fixture',
        city: 'Fixture',
        address_json: {},
      },
    });
  const granted = (await warehouse(`WH-A-${shop.slice(0, 8)}`)).id;
  const hidden = (await warehouse(`WH-B-${shop.slice(0, 8)}`)).id;
  owner = (await session(shop, 'OWNER')).token;
  // ACCOUNTANT holds reconciliation:run_review_audit; this one is granted the first warehouse only.
  scoped = (await session(shop, 'ACCOUNTANT', [granted])).token;
  // WAREHOUSE does not hold reconciliation:run_review_audit.
  warehouseRole = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await finding(shop, 'first', granted, 'SUSPECTED');
  await finding(shop, 'closed', granted, 'CLOSED_UNRECOVERED');
  await finding(shop, 'raced', granted, 'SUBMITTED');
  await finding(shop, 'elsewhere', hidden, 'SUSPECTED');
  await finding(shop, 'unopened', granted, null);
  await finding(other, 'foreign', null, 'SUSPECTED');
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

test('AC-CAS-04-01 carrying a case links the period with an ids-only audit row', async () => {
  const res = await carry(scoped, findings.first);
  assert.deepEqual([res.status, res.headers['cache-control']], [201, 'private, no-store']);
  assert.equal(res.headers.etag, undefined);
  const body = res.body as FindingCasePeriodsResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual([body.data.case_id, body.data.finding_id], [caseIds.first, findings.first]);
  assert.equal(body.data.origin_period, ORIGIN);
  assert.equal(body.data.periods.map((p) => p.period).join(), NEXT);
  assert.equal((await links('first')).length, 1);
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'finding_case.carried_forward', entity_id: caseIds.first },
  });
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0].new_value, { finding_id: findings.first, period: NEXT });
});

test('AC-CAS-04-02 a closed case is carried forward and keeps its status', async () => {
  assert.equal((await carry(owner, findings.closed)).status, 201);
  const row = await db.findingCase.findFirst({ where: { id: caseIds.closed, merchant_id: shop } });
  assert.equal(row?.status, 'CLOSED_UNRECOVERED');
});

test('AC-CAS-04-03 a repeat is 200 and writes nothing; concurrent carries make one link', async () => {
  await carry(owner, findings.first);
  const again = await carry(owner, findings.first);
  assert.equal(again.status, 200);
  assert.equal((await links('first')).length, 1);
  const raced = await Promise.all([carry(owner, findings.raced), carry(scoped, findings.raced)]);
  assert.deepEqual(raced.map((r) => r.status).sort(), [200, 201]);
  assert.equal((await links('raced')).length, 1);
  assert.equal((await carry(owner, findings.raced, LATER)).status, 201);
  const res = await list(scoped, findings.raced);
  assert.deepEqual([res.status, res.headers.etag], [200, undefined]);
  const listed = (res.body as FindingCasePeriodsResponse).data.periods;
  assert.equal(listed.map((p) => p.period).join(), `${NEXT},${LATER}`);
});

test('AC-CAS-04-04 a malformed, earlier or too distant period is 400 with nothing written', async () => {
  const far = nextMonth(nextMonth(vnMonth(new Date())));
  for (const [period, code] of [
    ['2026-13', 'INVALID_FORMAT'],
    ['%FF', 'INVALID_FORMAT'],
    [ORIGIN, 'NOT_AFTER_ORIGIN'],
    [far, 'TOO_FAR_AHEAD'],
  ]) {
    const res = await carry(owner, findings.closed, period);
    denied(res, 400, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields.map((f: { code: string }) => f.code).join(), code);
    assert.doesNotMatch(res.text, /%FF|\\xff/i);
  }
  assert.equal((await links('closed')).length, 1);
});

test('AC-CAS-04-05 scope and tenant: out-of-scope, foreign and unknown ids are the same 404', async () => {
  for (const op of [carry, list]) {
    denied(await op(scoped, findings.elsewhere), 404, 'RESOURCE_NOT_FOUND');
    denied(await op(otherOwner, findings.first), 404, 'RESOURCE_NOT_FOUND');
    denied(await op(owner, findings.foreign), 404, 'RESOURCE_NOT_FOUND');
    denied(await op(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
    const malformed = await op(owner, '%FF');
    denied(malformed, 404, 'RESOURCE_NOT_FOUND');
    assert.doesNotMatch(malformed.text, /%FF|\\xff/i);
    denied(await op(owner, findings.unopened), 404, 'CASE_NOT_OPENED');
  }
  const crossShop = { where: { case_id: caseIds.foreign } };
  assert.equal(await db.findingCasePeriod.count(crossShop), 0, 'no link across shops');
  assert.equal((await carry(otherOwner, findings.foreign)).status, 201);
});

test('AC-CAS-04-06 no session, no permission, a body or a revoked session are refused', async () => {
  for (const op of [carry, list]) {
    denied(await op(null, findings.first), 401, 'UNAUTHENTICATED');
    denied(await op(warehouseRole, findings.first), 403, 'FORBIDDEN');
    const withBody = await op(owner, findings.first).type('json').send('{"x":');
    denied(withBody, 400, 'VALIDATION_ERROR');
    assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  }
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  for (const op of [carry, list]) {
    const res = await op(ended.token, findings.first);
    denied(res, 401, 'SESSION_INVALID');
    assert.equal(res.body.error.next_action, 'LOGIN');
  }
});
