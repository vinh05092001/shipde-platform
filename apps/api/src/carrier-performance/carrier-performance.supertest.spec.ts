import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, Prisma, RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { CarrierPerformanceResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const DAY = 24 * 3600 * 1000;
const OLD = new Date(Date.now() - 40 * DAY);
/** The Vietnam calendar date of OLD (UTC+7). */
const OLD_DATE = new Date(OLD.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let accountant: string;
let otherOwner: string;

async function session(
  merchant: string | null,
  role: RoleEnum,
  warehouse_scopes: string[] = ['*']
) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Performance fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
    },
  });
  return issueSession(user.id, merchant, role);
}

async function issueSession(userId: string, merchant: string | null, role: RoleEnum) {
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: userId, sid, mid: merchant ?? undefined, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      user_id: userId,
      merchant_id: merchant,
      ...(merchant === null && role === 'PLATFORM_ADMIN'
        ? { auth_assurance: 'MFA', mfa_verified_at: new Date() }
        : {}),
      device_id: 'entitlement-fixture',
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      expires_at: new Date(Date.now() + 3600000),
    },
  });
  return { token, sid, userId };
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

type Shape = {
  carrier?: CarrierCodeEnum;
  status: ShipmentStatusEnum;
  wh: string | null;
  quoted?: bigint;
  charged?: bigint;
  at?: Date;
  exception?: boolean;
};

async function shipment(merchant: string, s: Shape) {
  const carrier_code = s.carrier ?? 'GHN';
  // carrier_accounts is unique on (merchant_id, label): every fixture account gets its own label.
  const label = `perf-${randomUUID()}`;
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code, label, encrypted_credentials: 'x' },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `PERF-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: s.at ?? new Date(),
    },
  });
  const tracking_code = `PERF${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code,
      carrier_account_id: account.id,
      tracking_code,
      warehouse_id: s.wh,
      current_status: s.status,
      quoted_fee: s.quoted ?? 0n,
      charged_fee: s.charged ?? null,
      created_at: s.at ?? new Date(),
    },
  });
  if (s.exception)
    await db.exceptionCase.create({
      data: {
        merchant_id: merchant,
        shipment_id: row.id,
        tracking_code,
        exception_type: 'DELIVERY_FAIL',
        deadline_at: new Date(Date.now() + DAY),
      },
    });
}

const read = (token: string | null, query = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/reports/carrier-performance${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const carriers = async (token: string, query = '') => {
  const res = await read(token, query);
  assert.equal(res.status, 200, res.text);
  return (res.body as CarrierPerformanceResponse).data;
};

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
    previousUrl?.trim() ||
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
    throw new Error('[FAIL_CLOSED] Carrier performance Supertests require a PostgreSQL URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Performance shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE holds shipment:track_exceptions; this user is granted the first warehouse only.
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  // ACCOUNTANT does not hold shipment:track_exceptions.
  accountant = (await session(shop, 'ACCOUNTANT')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await shipment(shop, { status: 'DELIVERED', wh: granted, quoted: 32000n, charged: 30000n });
  await shipment(shop, {
    status: 'DELIVERED',
    wh: grantedCode,
    quoted: 20000n,
    charged: 20000n,
    exception: true,
  });
  await shipment(shop, { status: 'RETURNED', wh: granted, quoted: 25000n });
  await shipment(shop, { status: 'DRAFT', wh: granted, quoted: 99000n });
  await shipment(shop, { status: 'DELIVERED', wh: granted, charged: 40000n, at: OLD });
  await shipment(shop, { carrier: 'GHTK', status: 'CANCELLED', wh: hidden, quoted: 10000n });
  await shipment(other, { status: 'DELIVERED', wh: null, charged: 77000n });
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

test('AC-DASH-02-01 the owner compares carriers by outcome, exceptions, returns and cost', async () => {
  const res = await read(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as CarrierPerformanceResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.ok(Date.parse(body.meta.evaluated_at) > 0);
  assert.equal(body.data.scope, 'SHOP');
  assert.equal(body.data.time_zone, 'Asia/Ho_Chi_Minh');
  const [ghn, ghtk] = body.data.carriers;
  assert.deepEqual(
    body.data.carriers.map((c) => c.carrier_code),
    ['GHN', 'GHTK']
  );
  // The draft and the 40-day-old shipment are outside the default 30-day window.
  assert.equal(ghn.shipments, 3);
  assert.deepEqual(ghn.outcomes, {
    in_progress: 0,
    delivered: 2,
    returned: 1,
    cancelled: 0,
    lost_or_damaged: 0,
  });
  assert.equal(ghn.delivery_success_bps, 6667);
  assert.equal(ghn.return_bps, 3333);
  assert.equal(ghn.with_exception, 1);
  assert.equal(ghn.exception_bps, 3333);
  assert.deepEqual(ghn.cost, {
    charged_shipments: 2,
    charged_fee_total: 50000,
    average_charged_fee: 25000,
    quoted_fee_of_charged: 52000,
    fee_variance_total: -2000,
  });
  assert.equal(ghtk.outcomes.cancelled, 1);
  assert.equal(ghtk.delivery_success_bps, null);
});

test('AC-DASH-02-02 an explicit window counts only its Vietnam days; bad windows are 400', async () => {
  const old = await carriers(owner, `?from=${OLD_DATE}&to=${OLD_DATE}`);
  assert.equal(old.from, OLD_DATE);
  assert.equal(old.carriers.length, 1);
  assert.equal(old.carriers[0].shipments, 1);
  assert.equal(old.carriers[0].cost.charged_fee_total, 40000);
  // A default window near the 1970-01-01 floor is clamped and replays as 200.
  assert.equal((await carriers(owner, '?to=1970-01-10')).from, '1970-01-01');
  const early = await carriers(owner, '?from=1970-01-01&to=1970-01-10');
  assert.equal(early.from, '1970-01-01');
  assert.equal(early.to, '1970-01-10');
  assert.equal(early.carriers.length, 0);
  // Year 0000 parses as a calendar date but is outside the range PostgreSQL is given: 400, not 500.
  const zero = await read(owner, '?from=0000-02-29&to=0000-02-29');
  denied(zero, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    zero.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
    [
      ['from', 'OUT_OF_RANGE'],
      ['to', 'OUT_OF_RANGE'],
    ]
  );
  assert.doesNotMatch(zero.text, /0000-02-29/);
  denied(await read(owner, '?to=0100-01-01'), 400, 'VALIDATION_ERROR');
  const bad = await read(owner, '?from=2026-02-30');
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.equal(bad.body.error.fields[0].code, 'INVALID_DATE');
  assert.doesNotMatch(bad.text, /2026-02-30/);
  denied(await read(owner, '?from=2026-11-01&from=2026-11-02'), 400, 'VALIDATION_ERROR');
  denied(await read(owner, '?shop=x'), 400, 'VALIDATION_ERROR');
});

test('AC-DASH-02-03 grants and tenant: each caller counts only shipments it may read', async () => {
  const mine = await carriers(scoped);
  assert.equal(mine.scope, 'GRANTED');
  assert.deepEqual(
    mine.carriers.map((c) => [c.carrier_code, c.shipments]),
    [['GHN', 3]]
  );
  const theirs = await carriers(otherOwner);
  assert.deepEqual(
    theirs.carriers.map((c) => [c.carrier_code, c.shipments, c.cost.charged_fee_total]),
    [['GHN', 1, 77000]]
  );
  const ours = await carriers(owner);
  assert.ok(ours.carriers.every((c) => c.cost.charged_fee_total !== 77000));
});

test('AC-DASH-02-05 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await read(null), 401, 'UNAUTHENTICATED');
  denied(await read(accountant), 403, 'FORBIDDEN');
  // Permission comes before parameters: a refused caller never learns which input was wrong.
  denied(await read(accountant, '?from=bad'), 403, 'FORBIDDEN');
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

test('AC1–AC5 scoped report availability, live operator, version races and private history', async () => {
  const admin = await session(null, 'PLATFORM_ADMIN');
  const url = (id = shop) => `/api/v1/admin/shops/${id}/entitlements/carrier-performance`;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const get = (token: string, id = shop) =>
    request(app.getHttpServer()).get(url(id)).set(auth(token));
  const put = (token: string, enabled: boolean, expected_version: number, id = shop) =>
    request(app.getHttpServer())
      .put(url(id))
      .set(auth(token))
      .set('x-correlation-id', randomUUID())
      .send({ enabled, expected_version, reason: 'PLATFORM_REVIEW' });
  const logQuery = { action: 'shop.entitlement_changed', entity_id: shop };
  try {
    const before = await carriers(scoped);
    const unaffected = await carriers(otherOwner);
    for (const id of [shop, other]) {
      const res = await get(admin.token, id);
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.body.data, {
        merchant_id: id,
        shop_name: 'Performance shop',
        capability_id: 'CARRIER_PERFORMANCE_READ',
        enabled: true,
        source: 'default',
        version: 0,
      });
    }
    const bound = await session(shop, 'PLATFORM_ADMIN');
    const custom = await session(shop, 'OPS_CSKH');
    const permissions = await db.permission.findMany({ select: { id: true } });
    const role = await db.role.create({
      data: {
        merchant_id: shop,
        name: 'All tenant permissions',
        permissions: { create: permissions.map((p) => ({ permission_id: p.id })) },
      },
    });
    await db.user.update({ where: { id: custom.userId }, data: { custom_role_id: role.id } });
    await db.supportAccessGrant.create({
      data: {
        merchant_id: shop,
        purpose: 'SUPPORT_REQUEST',
        granted_by: custom.userId,
        granted_at: new Date(),
        expires_at: new Date(Date.now() + 3600000),
      },
    });
    for (const token of [owner, accountant, otherOwner, custom.token, bound.token]) {
      for (const id of [shop, randomUUID()]) {
        assert.equal((await get(token, id)).status, 403);
        assert.equal((await put(token, false, 0, id)).status, 403);
      }
    }
    assert.equal((await get(admin.token, randomUUID())).status, 404);
    assert.equal((await read(admin.token)).status, 403);
    const race = await Promise.all([put(admin.token, false, 0), put(admin.token, false, 0)]);
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
    denied(await read(scoped, '?from=bad'), 403, 'FORBIDDEN');
    denied(await read(owner).set('x-merchant-id', other), 403, 'FORBIDDEN');
    assert.deepEqual(await carriers(otherOwner), unaffected);
    assert.equal(
      (await request(app.getHttpServer()).get('/api/v1/exceptions').set(auth(owner))).status,
      200
    );
    const profile = await request(app.getHttpServer())
      .patch('/api/v1/shops/profile')
      .set(auth(owner))
      .send({ entitlements: { CARRIER_PERFORMANCE_READ: true } });
    assert.ok([200, 400].includes(profile.status));
    denied(await read(owner), 403, 'FORBIDDEN');
    assert.equal((await put(admin.token, true, 0)).status, 409);
    const roleEdit = await request(app.getHttpServer())
      .patch('/api/v1/roles/' + role.id)
      .set(auth(owner))
      .send({
        name: 'Updated fixture role',
        entitlements: { CARRIER_PERFORMANCE_READ: true },
      });
    assert.ok([200, 400].includes(roleEdit.status));
    const after = await get(admin.token);
    assert.equal(after.body.data.enabled, false);
    assert.equal((await put(admin.token, false, after.body.data.version)).status, 200);
    const [restore, staleRevoke] = await Promise.all([
      put(admin.token, true, 1),
      put(admin.token, false, 0),
    ]);
    assert.equal(restore.status, 200);
    assert.equal(staleRevoke.status, 409);
    assert.deepEqual(await carriers(scoped), before);
    denied(await read(accountant), 403, 'FORBIDDEN');
    const logs = await db.auditLog.findMany({ where: logQuery, orderBy: { created_at: 'asc' } });
    assert.equal(logs.length, 2);
    for (const [i, log] of logs.entries()) {
      assert.equal(log.merchant_id, null);
      assert.equal(log.user_id, admin.userId);
      assert.equal(log.actor, admin.userId);
      assert.equal(log.reason, 'PLATFORM_REVIEW');
      assert.deepEqual(log.old_value, {
        capability_id: 'CARRIER_PERFORMANCE_READ',
        enabled: i === 0,
        source: i === 0 ? 'default' : 'explicit',
        version: i,
      });
      assert.deepEqual(log.new_value, {
        capability_id: 'CARRIER_PERFORMANCE_READ',
        enabled: i === 1,
        source: 'explicit',
        version: i + 1,
        correlation_id: (log.new_value as { correlation_id: string }).correlation_id,
      });
      assert.match((log.new_value as { correlation_id: string }).correlation_id, /^[a-f\d-]{36}$/);
    }
    await assert.rejects(
      db.auditLog.update({ where: { id: logs[0].id }, data: { reason: 'different' } })
    );
    await assert.rejects(db.auditLog.delete({ where: { id: logs[0].id } }));
    // A duplicate audit UUID causes a real insert failure inside the production transaction.
    let attempted = false;
    const failingDb = {
      $transaction: (run: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        db.$transaction((tx) =>
          run(
            new Proxy(tx, {
              get(target, key) {
                if (key !== 'auditLog') return Reflect.get(target, key);
                return {
                  create: ({ data }: { data: Prisma.AuditLogUncheckedCreateInput }) => {
                    attempted = true;
                    return tx.auditLog.create({ data: { ...data, id: logs[0].id } });
                  },
                };
              },
            })
          )
        ),
    };
    const { ShopEntitlementsService } = await import('../auth/shop-entitlements.service.js');
    await assert.rejects(
      new ShopEntitlementsService(failingDb as unknown as PrismaService).execute(
        shop,
        {
          sessionId: admin.sid,
          userId: admin.userId,
          sessionTokenHash: createHash('sha256').update(admin.token).digest('hex'),
        },
        randomUUID(),
        { raw: { enabled: false, expected_version: 2, reason: 'SHOP_REQUEST' } }
      )
    );
    assert.equal(attempted, true);
    assert.equal((await get(admin.token)).body.data.version, 2);
    assert.equal(await db.auditLog.count({ where: logQuery }), 2);
    const history = await request(app.getHttpServer()).get('/api/v1/audit-logs').set(auth(owner));
    assert.equal(history.status, 200);
    for (const log of logs) assert.ok(!history.text.includes(log.id));
    await db.deviceSession.update({ where: { id: admin.sid }, data: { is_revoked: true } });
    assert.equal((await get(admin.token)).status, 401);
    assert.equal((await put(admin.token, false, 2)).status, 401);
  } finally {
    await db.user.delete({ where: { id: admin.userId } });
  }
});

test('AC1 registration and admin provisioning inherit access at version zero', async () => {
  const admin = await session(null, 'PLATFORM_ADMIN');
  const ids: string[] = [];
  try {
    for (const path of ['/admin/shops', '/auth/register']) {
      const signup = path === '/auth/register';
      const email = `${randomUUID()}@example.invalid`;
      const create = await request(app.getHttpServer())
        .post(path)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({
          merchant_name: 'Entitlement fixture',
          full_name: 'Fixture owner',
          email,
          password: randomUUID(),
          ...(signup && { terms_accepted: true, terms_version: '2026.1' }),
        });
      assert.equal(create.status, 201, create.body?.error?.code);
      const d = create.body.data;
      // FEAT-AUTH-01: the generic sign-up answer no longer returns ids, so read them from the database.
      const signedUp = signup
        ? await db.user.findFirstOrThrow({
            where: { email },
            select: { id: true, merchant_id: true },
          })
        : null;
      const id = signedUp ? (signedUp.merchant_id as string) : d.merchant.id;
      ids.push(id);
      const state = await request(app.getHttpServer())
        .get(`/api/v1/admin/shops/${id}/entitlements/carrier-performance`)
        .set('Authorization', `Bearer ${admin.token}`);
      assert.deepEqual(
        [state.status, state.body.data?.source, state.body.data?.version, state.body.data?.enabled],
        [200, 'default', 0, true]
      );
      const ownerSession = await issueSession(signedUp ? signedUp.id : d.user.id, id, 'OWNER');
      const res = await read(ownerSession.token);
      if (signup) {
        assert.ok([401, 403].includes(res.status));
        assert.equal(res.body.data, undefined);
      } else {
        assert.equal(res.status, 200);
        assert.deepEqual(res.body.data.carriers, []);
      }
    }
  } finally {
    await db.merchant.deleteMany({ where: { id: { in: ids } } });
    await db.user.delete({ where: { id: admin.userId } });
  }
});
