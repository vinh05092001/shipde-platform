import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ExceptionCaseStatusEnum, ExceptionTypeEnum, RoleEnum } from '@prisma/client';
import type { ExceptionOutcomesResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { MAX_GROUPS } from './exception-outcomes.service';

const shop = randomUUID();
const other = randomUUID();
/** A shop whose exception cases all sit outside one reader's grant (round 3 finding 1). */
const crowded = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HOUR = 3600 * 1000;
const PATH = '/api/v1/reports/exception-outcomes';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let accountant: string;
let finance: string;
let otherOwner: string;

async function session(
  merchant: string,
  role: RoleEnum,
  warehouse_scopes: string[] = ['*'],
  custom_role_id: string | null = null
) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      custom_role_id,
      full_name: 'Outcome fixture',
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

async function warehouse(merchant: string, code: string) {
  const f = 'Fixture';
  const data = { merchant_id: merchant, code, name: code, contact_name: f, contact_phone: '0' };
  const address = { address_line: f, district: f, city: f, address_json: {} };
  return (await db.warehouse.create({ data: { ...data, ...address } })).id;
}

/** One shipment and one exception case created `ageH` hours ago that reached its status 1h later. */
async function exceptionCase(
  merchant: string,
  ref: string | null,
  type: ExceptionTypeEnum,
  status: ExceptionCaseStatusEnum,
  ageH: number,
  outcomeH = 1
) {
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: `f-${randomUUID()}`,
      encrypted_credentials: 'x',
    },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `EXC-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const tracking_code = `EXC${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const shipment = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code,
      warehouse_id: ref,
      current_status: 'IN_TRANSIT',
    },
  });
  const created_at = new Date(Date.now() - ageH * HOUR);
  await db.exceptionCase.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      tracking_code,
      warehouse_id: ref,
      exception_type: type,
      status,
      deadline_at: new Date(Date.now() + HOUR),
      created_at,
      updated_at: new Date(created_at.getTime() + outcomeH * HOUR),
    },
  });
}

const read = (token: string | null, query = '') => {
  const req = request(app.getHttpServer())
    .get(`${PATH}${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const totals = (res: request.Response) => (res.body as ExceptionOutcomesResponse).data.totals;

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
    throw new Error(
      '[FAIL_CLOSED] Exception outcome Supertests require a PostgreSQL DATABASE_URL.'
    );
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Outcome shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE holds shipment:track_exceptions; this user is granted the first warehouse only.
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  // ACCOUNTANT does not hold shipment:track_exceptions.
  accountant = (await session(shop, 'ACCOUNTANT')).token;
  // A shop Finance role provisioned from the seeded FINANCE template (RBAC matrix: views
  // exceptions); this reader is granted the first warehouse only.
  const template = await db.role.findFirstOrThrow({
    where: { code: 'FINANCE', is_system: true },
    select: { permissions: { select: { permission_id: true } } },
  });
  const name = `finance ${shop.slice(0, 8)}`;
  const permissions = { create: template.permissions };
  const role = { merchant_id: shop, name, name_lower: name, is_system: false, permissions };
  const financeRole = await db.role.create({ data: role });
  finance = (await session(shop, 'ACCOUNTANT', [granted], financeRole.id)).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await exceptionCase(shop, grantedCode, 'DELIVERY_FAIL', 'RESCUED', 3);
  await exceptionCase(shop, granted, 'PICKUP_DELAY', 'RETURNED', 4, 2);
  await exceptionCase(shop, granted, 'STUCK_IN_TRANSIT', 'OPEN', 5);
  await exceptionCase(shop, hidden, 'DELIVERY_FAIL', 'RESCUED', 6);
  await exceptionCase(shop, null, 'DELIVERY_FAIL', 'UNRESOLVED', 7);
  await exceptionCase(shop, grantedCode, 'STATUS_MISMATCH', 'RESCUED', 40 * 24);
  await exceptionCase(other, null, 'DELIVERY_FAIL', 'RESCUED', 2);
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other, crowded] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-EXC-05-01 the owner sees rescue rate, time to outcome and prevented returns', async () => {
  const res = await read(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as ExceptionOutcomesResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual(body.data.totals, {
    cases: 5,
    open: 1,
    rescued: 2,
    returned: 1,
    unresolved: 1,
    resolved: 4,
    rescue_rate_bps: 5000,
    avg_seconds_to_outcome: 4500,
    prevented_returns: 2,
  });
  assert.deepEqual(
    body.data.by_type.map((r) => [r.exception_type, r.cases]),
    [
      ['PICKUP_DELAY', 1],
      ['STUCK_IN_TRANSIT', 1],
      ['DELIVERY_FAIL', 3],
      ['STATUS_MISMATCH', 0],
    ]
  );
});

test('AC-EXC-05-02 the default window is the last 30 days; an explicit window widens it', async () => {
  const body = (await read(owner)).body as ExceptionOutcomesResponse;
  const span = Date.parse(body.data.window.to) - Date.parse(body.data.window.from);
  assert.equal(span, 30 * 24 * HOUR);
  assert.equal(body.data.window.to, body.meta.evaluated_at);
  const from = new Date(Date.now() - 41 * 24 * HOUR).toISOString();
  const wide = await read(owner, `?from=${encodeURIComponent(from)}`);
  assert.equal(wide.status, 200);
  assert.equal(totals(wide).cases, 6);
});

test('AC-EXC-05-03 malformed, unknown, repeated or too long windows are refused', async () => {
  for (const q of [
    '?from=2026-02-30T00:00:00Z',
    '?to=yesterday',
    '?shop=x',
    '?to=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z',
    '?from=2026-01-01T00:00:00Z&to=2026-06-01T00:00:00Z',
    '?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z',
  ])
    denied(await read(owner, q), 400, 'VALIDATION_ERROR');
});

test('AC-EXC-05-04 scope and tenant: grants narrow the counts; other shops never count', async () => {
  assert.deepEqual(totals(await read(scoped)), {
    cases: 3,
    open: 1,
    rescued: 1,
    returned: 1,
    unresolved: 0,
    resolved: 2,
    rescue_rate_bps: 5000,
    avg_seconds_to_outcome: 5400,
    prevented_returns: 1,
  });
  // The Finance template reads with the same scope rule as any scoped reader.
  assert.equal(totals(await read(finance)).cases, 3);
  const foreign = totals(await read(otherOwner));
  assert.equal(foreign.cases, 1);
  assert.equal(foreign.prevented_returns, 1);
});

test('AC-EXC-05-04 cases outside the caller scope never reach the group limit', async () => {
  await db.merchant.create({ data: { id: crowded, code: crowded, name: 'Outcome shop' } });
  const own = await warehouse(crowded, `WH-C-${crowded.slice(0, 8)}`);
  const reader = (await session(crowded, 'WAREHOUSE', [own])).token;
  const shopOwner = (await session(crowded, 'OWNER')).token;
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: crowded,
      carrier_code: 'GHN',
      label: 'crowded',
      encrypted_credentials: 'x',
    },
  });
  const types = ['PICKUP_DELAY', 'STUCK_IN_TRANSIT', 'DELIVERY_FAIL', 'STATUS_MISMATCH'] as const;
  const n = Math.ceil((MAX_GROUPS + 1) / types.length);
  const orders = Array.from({ length: n }, (_, i) => ({
    id: randomUUID(),
    merchant_id: crowded,
    order_code: `CRW-${i}`,
    created_at: new Date(),
    recipient_name: 'Fixture',
    recipient_phone: '0000000000',
    recipient_province: 'Fixture',
    recipient_address: 'Fixture',
  }));
  await db.order.createMany({ data: orders });
  const shipments = orders.map((o, i) => ({
    id: randomUUID(),
    merchant_id: crowded,
    order_id: o.id,
    order_code: o.order_code,
    carrier_code: 'GHN' as const,
    carrier_account_id: account.id,
    tracking_code: `CRW${i}`,
    current_status: 'IN_TRANSIT' as const,
  }));
  await db.shipment.createMany({ data: shipments });
  // More than MAX_GROUPS groups, each at a warehouse reference the reader is not granted.
  await db.exceptionCase.createMany({
    data: shipments.flatMap((s, i) =>
      types.map((exception_type, j) => ({
        merchant_id: crowded,
        shipment_id: s.id,
        tracking_code: s.tracking_code,
        warehouse_id: `HIDDEN-${i}-${j}`,
        exception_type,
        status: 'OPEN' as const,
        deadline_at: new Date(Date.now() + HOUR),
      }))
    ),
  });
  // The reader's own warehouse has no case: hidden groups cannot turn its zero answer into a 400.
  const res = await read(reader);
  assert.equal(res.status, 200);
  assert.equal(totals(res).cases, 0);
  // The limit still holds for a reader who may see every group.
  const broad = await read(shopOwner);
  assert.equal(broad.status, 400);
  assert.equal(broad.body.error.fields[0].code, 'WINDOW_TOO_BROAD');
});

test('AC-EXC-05-05 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await read(null), 401, 'UNAUTHENTICATED');
  // Permission is decided before the query string: a bad parameter still gets 403.
  denied(await read(accountant, '?bogus=1'), 403, 'FORBIDDEN');
  const withBody = await read(owner).set('Content-Type', 'application/json').send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await read(ended.token);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
