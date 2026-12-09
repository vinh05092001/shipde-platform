import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

const route = '/api/v1/admin/carrier-catalog/revisions';
// Per-run revisions; the ZZ prefix sorts them ahead of real revisions in descending order.
const run = randomUUID().slice(0, 8);
const NEWER = `ZZADM01-${run}-B`;
const OLDER = `ZZADM01-${run}-A`;
const previousUrl = process.env.DATABASE_URL;
const tenants: string[] = [];
const users: string[] = [];
let app: NestExpressApplication;
let db: PrismaService;

function databaseUrl(): string {
  // CI copies .env.example without exporting DATABASE_URL; only that runner's own DB is a fallback.
  const url =
    previousUrl?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : '');
  const parsed = URL.canParse(url) ? new URL(url) : null;
  const postgres = parsed?.protocol === 'postgresql:' || parsed?.protocol === 'postgres:';
  if (!parsed || !postgres || !parsed.hostname || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] Admin catalog Supertests require a PostgreSQL DATABASE_URL.');
  return url;
}

before(async () => {
  process.env.DATABASE_URL = databaseUrl();
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped readers run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  const carrier = await db.carrier.create({
    data: { catalogRevision: NEWER, code: 'GHN', name: 'GHN', evidenceLevel: 'VERIFIED_OFFICIAL' },
  });
  await db.carrierService.create({
    data: {
      carrierId: carrier.id,
      catalogRevision: NEWER,
      carrierCode: 'GHN',
      code: 'GHN_STANDARD',
      name: 'Chuẩn',
      serviceType: 'STANDARD',
      description: 'test',
      evidenceLevel: 'VERIFIED_OFFICIAL',
      sourceRevision: 'adm01-test',
    },
  });
  await db.catalogCompatibilityMapping.createMany({
    data: [
      {
        catalogRevision: NEWER,
        domain: 'FEE',
        rawKey: 'COD_FEE',
        canonicalCode: 'COD_FEE',
        disposition: 'MAPPED',
      },
      {
        catalogRevision: NEWER,
        domain: 'FEE',
        rawKey: 'odd',
        canonicalCode: null,
        disposition: 'UNMAPPED',
      },
    ],
  });
  await db.feeComponentReference.create({
    data: {
      catalogRevision: OLDER,
      code: 'VAT',
      name: 'VAT',
      category: 'VAT',
      description: 'test',
    },
  });
});

after(async () => {
  try {
    if (db) {
      const mine = { catalogRevision: { in: [NEWER, OLDER] } };
      await db.catalogCompatibilityMapping.deleteMany({ where: mine });
      await db.feeComponentReference.deleteMany({ where: mine });
      await db.carrier.deleteMany({ where: mine }); // services cascade
      await db.deviceSession.deleteMany({ where: { user_id: { in: users } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.merchant.deleteMany({ where: { id: { in: tenants } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

type Login = { role?: RoleEnum; merchant?: boolean; status?: string; idleDays?: number };
async function login({
  role = 'PLATFORM_ADMIN',
  merchant = false,
  status = 'active',
  idleDays = 0,
}: Login = {}) {
  let merchant_id: string | null = null;
  if (merchant) {
    merchant_id = randomUUID();
    tenants.push(merchant_id);
    await db.merchant.create({
      data: { id: merchant_id, name: 'Catalog test', code: merchant_id },
    });
  }
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status,
      full_name: 'Catalog test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
    },
  });
  users.push(user.id);
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, ...(merchant_id && { mid: merchant_id }), role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      ...(role === 'PLATFORM_ADMIN' && merchant_id === null
        ? { auth_assurance: 'MFA' as const, mfa_verified_at: new Date() }
        : {}),
      expires_at: new Date(Date.now() + 3600000),
      last_active_at: new Date(Date.now() - idleDays * 86400000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}

function list(token: string | null) {
  const req = request(app.getHttpServer()).get(route);
  return token ? req.set('Authorization', 'Bearer ' + token) : req;
}

test('AC-ADM-01-01 operator sees each revision with exact row counts, newest first', async () => {
  const admin = await login();
  const res = await list(admin).set('x-correlation-id', 'adm01-get-' + run);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  assert.equal(res.body.meta.correlation_id, 'adm01-get-' + run);
  assert.equal(res.body.meta.live_revision, 'CATALOG-2026-10-31');
  assert.equal(typeof res.body.meta.truncated, 'boolean');
  const names = res.body.data.map((r: { catalog_revision: string }) => r.catalog_revision);
  assert.ok(names.indexOf(NEWER) >= 0 && names.indexOf(NEWER) < names.indexOf(OLDER));
  const newer = res.body.data.find(
    (r: { catalog_revision: string }) => r.catalog_revision === NEWER
  );
  assert.deepEqual(newer, {
    catalog_revision: NEWER,
    live: false,
    counts: {
      carriers: 1,
      services: 1,
      statuses: 0,
      fee_components: 0,
      mappings: 2,
      unmapped_mappings: 1,
    },
  });
  const older = res.body.data.find(
    (r: { catalog_revision: string }) => r.catalog_revision === OLDER
  );
  assert.equal(older.counts.fee_components, 1);
  assert.equal(older.counts.carriers, 0);
  const live = res.body.data.filter((r: { live: boolean }) => r.live);
  assert.ok(
    live.every((r: { catalog_revision: string }) => r.catalog_revision === 'CATALOG-2026-10-31')
  );
});

test('AC-ADM-01-02 missing and idle sessions get canonical 401s without data', async () => {
  const none = await list(null);
  assert.equal(none.status, 401);
  assert.equal(none.body.error.code, 'UNAUTHENTICATED');
  assert.equal(none.body.error.next_action, undefined);
  const idle = await login({ idleDays: 31 });
  const res = await list(idle);
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.body.data, undefined);
});

test('AC-ADM-01-03 shop owners and suspended operators are forbidden', async () => {
  const owner = await login({ role: 'OWNER', merchant: true });
  const suspended = await login({ status: 'suspended' });
  for (const token of [owner, suspended]) {
    const res = await list(token);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
    assert.equal(res.body.data, undefined);
    assert.ok(!res.text.includes(NEWER));
  }
});

test('AC-ADM-01-06 a malformed JSON body on the GET is ignored', async () => {
  const admin = await login();
  const res = await list(admin).set('Content-Type', 'application/json').send('{"not json');
  assert.equal(res.status, 200);
  assert.ok(res.body.data.some((r: { catalog_revision: string }) => r.catalog_revision === NEWER));
});
