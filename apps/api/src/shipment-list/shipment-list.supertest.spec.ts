import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { ShipmentListResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const tag = shop.slice(0, 8).toUpperCase();
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let accountant: string;
let otherOwner: string;
let whA: string;
let whB: string;
let whOther: string;
/** Shop shipments by key, in the order the owner must see them (newest first). */
const ids: Record<string, string> = {};
let foreignId: string;

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Shipment list fixture',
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
  return token;
}

async function warehouse(merchant: string, code: string) {
  const row = await db.warehouse.create({
    data: {
      merchant_id: merchant,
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
  return row.id;
}

const accounts: Record<string, string> = {};
async function shipment(
  merchant: string,
  key: string,
  opts: {
    warehouse_id: string | null;
    created_at: Date;
    status?: ShipmentStatusEnum;
    carrier?: CarrierCodeEnum;
  }
) {
  const carrier = opts.carrier ?? 'GHN';
  accounts[merchant + carrier] ??= (
    await db.carrierAccount.create({
      data: {
        merchant_id: merchant,
        carrier_code: carrier,
        label: key,
        encrypted_credentials: 'x',
      },
    })
  ).id;
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `ORD-${key}-${tag}`,
      recipient_name: 'Trần Thị Bình',
      recipient_phone: '0912345678',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: opts.created_at,
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: carrier,
      carrier_account_id: accounts[merchant + carrier],
      tracking_code: `${carrier}${tag}${key.toUpperCase()}`,
      warehouse_id: opts.warehouse_id,
      current_status: opts.status ?? 'PICKING',
      cod_amount: 150000n,
      created_at: opts.created_at,
    },
  });
  return row.id;
}

const list = (token: string | null, query = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/shipments${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

async function page(token: string, query = '') {
  const res = await list(token, query);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as ShipmentListResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  return body;
}

const keys = (body: ShipmentListResponse) =>
  body.data.items.map((item) => Object.keys(ids).find((k) => ids[k] === item.id) ?? item.id);

async function walk(token: string, query: string, limit: number) {
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 20; i++) {
    const body = await page(token, `?limit=${limit}${query}${cursor ? `&cursor=${cursor}` : ''}`);
    assert.ok(body.data.items.length <= limit);
    seen.push(...keys(body));
    cursor = body.data.next_cursor;
    if (!cursor) return seen;
  }
  assert.fail('paging did not end');
}

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status, res.text);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  // CI copies .env.example and does not export DATABASE_URL; that database is the runner's own.
  const url =
    previousUrl?.trim() ||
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
    throw new Error('[FAIL_CLOSED] Shipment list Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Shipment list shop' })),
  });
  whA = await warehouse(shop, `WH-SLA-${tag}`);
  whB = await warehouse(shop, `WH-SLB-${tag}`);
  whOther = await warehouse(other, `WH-SLO-${tag}`);
  owner = await session(shop, 'OWNER');
  scoped = await session(shop, 'WAREHOUSE', [whA]);
  accountant = await session(shop, 'ACCOUNTANT');
  otherOwner = await session(other, 'OWNER');
  const at = (day: number, hour: number) => new Date(Date.UTC(2026, 10, day, hour));
  // Created oldest first; `tie1` and `tie2` share one instant, so `id` decides their order.
  const tie = at(20, 5);
  const t1 = await shipment(shop, 'tie1', { warehouse_id: whA, created_at: tie });
  const t2 = await shipment(shop, 'tie2', { warehouse_id: whA, created_at: tie });
  const [hi, lo] = t1 > t2 ? ['tie1', 'tie2'] : ['tie2', 'tie1'];
  const rows: [string, Parameters<typeof shipment>[2]][] = [
    ['old', { warehouse_id: whA, created_at: at(1, 3), status: 'DELIVERED' }],
    ['hidden', { warehouse_id: whB, created_at: at(10, 3) }],
    ['bycode', { warehouse_id: `WH-SLA-${tag}`, created_at: at(21, 3), carrier: 'GHTK' }],
    ['unassigned', { warehouse_id: null, created_at: at(22, 3) }],
    ['newest', { warehouse_id: whA, created_at: at(25, 3), status: 'IN_TRANSIT', carrier: 'JT' }],
  ];
  ids.old = await shipment(shop, 'old', rows[0][1]);
  ids.hidden = await shipment(shop, 'hidden', rows[1][1]);
  ids[hi] = hi === 'tie1' ? t1 : t2;
  ids[lo] = lo === 'tie1' ? t1 : t2;
  ids.bycode = await shipment(shop, 'bycode', rows[2][1]);
  ids.unassigned = await shipment(shop, 'unassigned', rows[3][1]);
  ids.newest = await shipment(shop, 'newest', rows[4][1]);
  foreignId = await shipment(other, 'foreign', { warehouse_id: whOther, created_at: at(26, 3) });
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

function newestFirst() {
  const [hi, lo] = ids.tie1 > ids.tie2 ? ['tie1', 'tie2'] : ['tie2', 'tie1'];
  return ['newest', 'unassigned', 'bycode', hi, lo, 'hidden', 'old'];
}

test('AC-SHP-08-01 cursor paging walks every shop shipment once, newest first, ties by id', async () => {
  const first = await page(owner);
  assert.equal(first.meta.limit, 20);
  assert.deepEqual(keys(first), newestFirst());
  assert.equal(first.data.next_cursor, null);
  for (const limit of [1, 2, 3]) assert.deepEqual(await walk(owner, '', limit), newestFirst());
  const item = first.data.items[0];
  assert.deepEqual(Object.keys(item).sort(), [
    'carrier_code',
    'cod_amount',
    'created_at',
    'id',
    'order_code',
    'recipient_name',
    'status',
    'tracking_code',
    'warehouse_id',
  ]);
  assert.equal(item.recipient_name, 'Trần Thị Bình');
  assert.equal(item.cod_amount, 150000);
  assert.equal(item.carrier_code, 'JT');
  assert.equal(item.status, 'IN_TRANSIT');
  // A warehouse stored by its code is reported as the warehouse id; none is null.
  assert.equal(first.data.items.find((i) => i.id === ids.bycode)?.warehouse_id, whA);
  assert.equal(first.data.items.find((i) => i.id === ids.unassigned)?.warehouse_id, null);
  assert.doesNotMatch(JSON.stringify(first), /0912345678/);
});

test('AC-SHP-08-01 a row that stops matching between pages never makes the next page skip a row', async () => {
  const one = await page(owner, '?limit=1&status=PICKING');
  assert.deepEqual(keys(one), ['unassigned']);
  await db.shipment.update({
    where: { id: ids.unassigned },
    data: { current_status: 'CANCELLED' },
  });
  try {
    const next = await page(owner, `?limit=1&status=PICKING&cursor=${one.data.next_cursor}`);
    assert.deepEqual(keys(next), ['bycode']);
  } finally {
    await db.shipment.update({
      where: { id: ids.unassigned },
      data: { current_status: 'PICKING' },
    });
  }
});

test('AC-SHP-08-02 status, carrier, created days, warehouse and waybill/order search filter the list', async () => {
  assert.deepEqual(keys(await page(owner, '?status=DELIVERED')), ['old']);
  assert.deepEqual(keys(await page(owner, '?carrier_code=GHTK')), ['bycode']);
  // Vietnam days: 2026-11-21 10:00+07 and 2026-11-20 12:00+07 are inside, the 22nd is not.
  const days = await page(owner, '?created_from=2026-11-20&created_to=2026-11-21');
  assert.deepEqual(keys(days), newestFirst().slice(2, 5));
  assert.deepEqual(keys(await page(owner, `?warehouse_id=${whA}`)), [
    'newest',
    ...newestFirst().slice(2, 5),
    'old',
  ]);
  assert.deepEqual(keys(await page(owner, `?q=${`ghtk ${tag}`.toLowerCase()}`)), ['bycode']);
  assert.deepEqual(keys(await page(owner, `?q=ord-hidden-${tag.toLowerCase()}`)), ['hidden']);
  assert.deepEqual(keys(await page(owner, '?q=no-such-code')), []);
  const filtered = await walk(owner, `&warehouse_id=${whA}&status=PICKING`, 1);
  assert.deepEqual(filtered, newestFirst().slice(2, 5));
});

test('AC-SHP-08-03 another shop sees only its own shipments; cursors and warehouses do not cross', async () => {
  const mine = await page(owner);
  assert.ok(!mine.data.items.some((i) => i.id === foreignId));
  const theirs = await page(otherOwner);
  assert.deepEqual(
    theirs.data.items.map((i) => i.id),
    [foreignId]
  );
  assert.deepEqual(keys(await page(owner, `?warehouse_id=${whOther}`)), []);
  assert.deepEqual(keys(await page(owner, `?q=${tag}FOREIGN`)), []);
  const cursor = (await page(owner, '?limit=1')).data.next_cursor;
  const crossed = await list(otherOwner, `?limit=1&cursor=${cursor}`);
  denied(crossed, 400, 'VALIDATION_ERROR');
  assert.equal(crossed.body.error.fields[0].code, 'INVALID_CURSOR');
});

test('AC-SHP-08-04 a warehouse-scoped user sees only granted warehouses, names masked', async () => {
  const body = await page(scoped);
  assert.deepEqual(keys(body), ['newest', ...newestFirst().slice(2, 5), 'old']);
  assert.ok(body.data.items.every((i) => i.recipient_name === 'T*** T*** B***'));
  assert.deepEqual(keys(await page(scoped, `?warehouse_id=${whB}`)), []);
  assert.deepEqual(keys(await page(scoped, `?q=ord-hidden-${tag.toLowerCase()}`)), []);
  assert.deepEqual(await walk(scoped, '', 2), ['newest', ...newestFirst().slice(2, 5), 'old']);
});

test('AC-SHP-08-05 no session is 401, no permission is 403, bad parameters are 400', async () => {
  denied(await list(null), 401, 'UNAUTHENTICATED');
  denied(await list(accountant), 403, 'FORBIDDEN');
  denied(await list(accountant, '?limit=0'), 403, 'FORBIDDEN');
  const bad = await list(owner, '?limit=101&status=nope&carrier_code=GHN&carrier_code=JT');
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    bad.body.error.fields.map((f: { field: string }) => f.field),
    ['limit', 'status', 'carrier_code']
  );
  denied(await list(owner, '?cursor=bm90LWEtY3Vyc29y'), 400, 'VALIDATION_ERROR');
  const deleted = Buffer.from(
    JSON.stringify([shop, null, null, null, null, null, null, randomUUID()])
  ).toString('base64url');
  denied(await list(owner, `?cursor=${deleted}`), 400, 'VALIDATION_ERROR');
});
