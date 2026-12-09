import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

const LIVE = 'CATALOG-2026-10-31';
const route = '/api/v1/admin/carrier-catalog/revisions';
const run = randomUUID().slice(0, 8);
const pad = (n: number) => String(n).padStart(2, '0');
// A per-run date far after the live revision; collisions across runs are negligible.
const DRAFT = `CATALOG-${2100 + randomInt(7800)}-${pad(1 + randomInt(12))}-${pad(1 + randomInt(28))}`;
const publishYear = 2100 + randomInt(7800);
const [FIRST, NEXT, COMPETING, INCOMPLETE] = [1, 2, 3, 4].map(
  (day) => `CATALOG-${publishYear}-07-0${day}`
);
const publicationRevisions = [FIRST, NEXT, COMPETING];
const testRevisions = [DRAFT, INCOMPLETE, ...publicationRevisions];
const FEE = `ZZA2_${run}`;
const RAW = `zzadm01a2-${run}`;
const previousUrl = process.env.DATABASE_URL;
const tenants: string[] = [];
const users: string[] = [];
let app: NestExpressApplication;
let db: PrismaService;
let liveMappingId = '';
let fixtureCarrierId: string | undefined;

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
    throw new Error('[FAIL_CLOSED] Catalog draft Supertests require a PostgreSQL DATABASE_URL.');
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
  // Live fixtures with per-run keys, so the copy and the edit have known rows to work on.
  await db.feeComponentReference.create({
    data: {
      catalogRevision: LIVE,
      code: FEE,
      name: 'A2 test',
      category: 'OTHER',
      description: 't',
    },
  });
  const mapping = await db.catalogCompatibilityMapping.create({
    data: { catalogRevision: LIVE, domain: 'FEE', rawKey: RAW, disposition: 'UNMAPPED' },
  });
  liveMappingId = mapping.id;
});

after(async () => {
  try {
    if (db) {
      const live = await db.carrierCatalogLive.findUnique({ where: { id: 1 } });
      if (live && testRevisions.includes(live.catalogRevision)) {
        await db.carrierCatalogLive.update({ where: { id: 1 }, data: { catalogRevision: LIVE } });
      }
      for (const catalogRevision of [...testRevisions].sort().reverse()) {
        await db.carrierCatalogPublication.deleteMany({ where: { catalogRevision } });
      }
      const draft = { catalogRevision: { in: testRevisions } };
      await db.catalogCompatibilityMapping.deleteMany({ where: draft });
      await db.canonicalStatusReference.deleteMany({ where: draft });
      await db.feeComponentReference.deleteMany({ where: draft });
      await db.carrier.deleteMany({ where: draft }); // services cascade
      await db.carrierCatalogDraft.deleteMany({ where: draft });
      await db.catalogCompatibilityMapping.deleteMany({ where: { id: liveMappingId } });
      await db.feeComponentReference.deleteMany({ where: { catalogRevision: LIVE, code: FEE } });
      await db.carrierService.deleteMany({ where: { catalogRevision: LIVE, code: FEE } });
      await db.canonicalStatusReference.deleteMany({ where: { catalogRevision: LIVE, code: FEE } });
      if (fixtureCarrierId) await db.carrier.delete({ where: { id: fixtureCarrierId } });
      await db.carrierAccount.deleteMany({ where: { merchant_id: { in: tenants } } });
      await db.auditLog.deleteMany({ where: { user_id: { in: users } } });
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

async function login(role: RoleEnum = 'PLATFORM_ADMIN', merchant = false) {
  let merchant_id: string | null = null;
  if (merchant) {
    merchant_id = randomUUID();
    tenants.push(merchant_id);
    await db.merchant.create({ data: { id: merchant_id, name: 'Draft test', code: merchant_id } });
  }
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Draft test',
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
      last_active_at: new Date(),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return { token, userId: user.id };
}

function create(token: string, body: string) {
  return request(app.getHttpServer())
    .post(route)
    .set('Authorization', 'Bearer ' + token)
    .set('Content-Type', 'application/json')
    .send(body);
}

function edit(token: string, revision: string, id: string, body: unknown) {
  return request(app.getHttpServer())
    .patch(`${route}/${revision}/mappings/${id}`)
    .set('Authorization', 'Bearer ' + token)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify(body));
}

test('AC-ADM-01-07 operator drafts a revision from the live one and edits a draft row only', async () => {
  const owner = await login('OWNER', true);
  const denied = await create(owner.token, JSON.stringify({ catalog_revision: DRAFT }));
  assert.equal(denied.status, 403);
  assert.equal(await db.carrierCatalogDraft.count({ where: { catalogRevision: DRAFT } }), 0);

  const admin = await login();
  const correlation = randomUUID();
  const created = await create(admin.token, JSON.stringify({ catalog_revision: DRAFT })).set(
    'x-correlation-id',
    correlation
  );
  assert.equal(created.status, 201);
  assert.equal(created.headers['cache-control'], 'private, no-store');
  assert.equal(created.body.data.catalog_revision, DRAFT);
  assert.equal(created.body.data.source_revision, LIVE);
  assert.equal(created.body.data.status, 'DRAFT');
  const live = { catalogRevision: LIVE };
  assert.equal(
    created.body.data.counts.mappings,
    await db.catalogCompatibilityMapping.count({ where: { catalogRevision: DRAFT } })
  );
  assert.ok(created.body.data.counts.mappings >= 1);
  assert.ok(created.body.data.counts.fee_components >= 1);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { action: 'PLATFORM_CARRIER_CATALOG_DRAFT_CREATED', entity_id: DRAFT },
  });
  assert.equal(audit.merchant_id, null);
  assert.equal(audit.user_id, admin.userId);
  assert.equal(audit.reason, `correlation_id:${correlation}`);

  const again = await create(admin.token, JSON.stringify({ catalog_revision: DRAFT }));
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'CATALOG_REVISION_EXISTS');

  const copy = await db.catalogCompatibilityMapping.findFirstOrThrow({
    where: { catalogRevision: DRAFT, domain: 'FEE', rawKey: RAW },
  });
  const unknown = await edit(admin.token, DRAFT, copy.id, {
    disposition: 'MAPPED',
    canonical_code: 'ZZ_NOT_A_FEE',
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error.fields[0].code, 'UNKNOWN_CODE');
  const bad = await edit(admin.token, DRAFT, copy.id, { raw_key: 'x' });
  assert.equal(bad.status, 400);
  assert.deepEqual(
    bad.body.error.fields.map((f: { field: string }) => f.field),
    ['body']
  );

  const edited = await edit(admin.token, DRAFT, copy.id, {
    disposition: 'MAPPED',
    canonical_code: FEE,
  });
  assert.equal(edited.status, 200);
  assert.deepEqual(edited.body.data, {
    catalog_revision: DRAFT,
    kind: 'mappings',
    id: copy.id,
    values: { disposition: 'MAPPED', canonical_code: FEE },
  });
  const liveRow = await db.catalogCompatibilityMapping.findUniqueOrThrow({
    where: { id: liveMappingId },
  });
  assert.equal(liveRow.disposition, 'UNMAPPED');
  assert.equal(liveRow.canonicalCode, null);
  const rowAudit = await db.auditLog.findFirstOrThrow({
    where: { action: 'PLATFORM_CARRIER_CATALOG_ROW_UPDATED', entity_id: copy.id },
  });
  assert.equal(rowAudit.merchant_id, null);
  assert.equal(rowAudit.entity_type, 'CatalogCompatibilityMapping');
  assert.deepEqual(rowAudit.old_value, {
    catalog_revision: DRAFT,
    disposition: 'UNMAPPED',
    canonical_code: null,
  });
  assert.deepEqual(rowAudit.new_value, {
    catalog_revision: DRAFT,
    disposition: 'MAPPED',
    canonical_code: FEE,
  });

  const liveEdit = await edit(admin.token, LIVE, liveMappingId, {
    disposition: 'MAPPED',
    canonical_code: FEE,
  });
  assert.equal(liveEdit.status, 409);
  assert.equal(liveEdit.body.error.code, 'CATALOG_REVISION_NOT_EDITABLE');
  assert.equal(
    (await db.catalogCompatibilityMapping.findUniqueOrThrow({ where: { id: liveMappingId } }))
      .disposition,
    'UNMAPPED'
  );
  assert.ok((await db.feeComponentReference.count({ where: { ...live, code: FEE } })) === 1);

  const missing = await edit(admin.token, DRAFT, randomUUID(), {
    disposition: 'UNMAPPED',
    canonical_code: null,
  });
  assert.equal(missing.status, 404);
});

function publish(token: string, revision: string, body = '{}') {
  return request(app.getHttpServer())
    .post(`${route}/${revision}/publish`)
    .set('Authorization', 'Bearer ' + token)
    .set('Content-Type', 'application/json')
    .send(body);
}

test('AC-ADM-01-08 publish authorizes before inspecting the target or body', async () => {
  const owner = await login('OWNER', true);
  const response = await publish(owner.token, '%FF', '{');
  assert.equal(response.status, 403);
  assert.equal(response.body.error.code, 'FORBIDDEN');
  const admin = await login();
  await publish('', DRAFT).expect(401);
  await publish(admin.token, '%FF').expect(404);
  await publish(admin.token, LIVE).expect(404);
  for (const body of ['{', 'null', '[]', '{"merchant_id":"ignored"}', '']) {
    const bad = await publish(admin.token, DRAFT, body).expect(400);
    assert.deepEqual(
      bad.body.error.fields.map((f: { field: string }) => f.field),
      ['body']
    );
  }
  await publish(admin.token, DRAFT, ' '.repeat(4097)).expect(413);
  const revoked = await login();
  await db.deviceSession.updateMany({
    where: { user_id: revoked.userId },
    data: { is_revoked: true },
  });
  const expired = await publish(revoked.token, DRAFT).expect(401);
  assert.equal(expired.body.error.next_action, 'LOGIN');
  await db.user.update({ where: { id: admin.userId }, data: { status: 'suspended' } });
  await publish(admin.token, DRAFT).expect(403);
});

test('AC-ADM-01-08 a partial draft cannot become live', async () => {
  const admin = await login();
  await create(admin.token, JSON.stringify({ catalog_revision: INCOMPLETE })).expect(201);
  await db.feeComponentReference.deleteMany({ where: { catalogRevision: INCOMPLETE, code: FEE } });
  const response = await publish(admin.token, INCOMPLETE);
  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, 'CATALOG_DRAFT_INCOMPLETE');
  assert.equal(
    (await db.carrierCatalogLive.findUniqueOrThrow({ where: { id: 1 } })).catalogRevision,
    LIVE
  );
  assert.equal(
    await db.carrierCatalogPublication.count({ where: { catalogRevision: INCOMPLETE } }),
    0
  );
  assert.equal(
    await db.auditLog.count({
      where: { action: 'PLATFORM_CARRIER_CATALOG_UPDATED', entity_id: INCOMPLETE },
    }),
    0
  );
});

test('AC-ADM-01-08 complete drafts publish atomically, switch tenant reads and replay safely', async () => {
  const admin = await login();
  const otherAdmin = await login();
  const owner = await login('OWNER', true);
  const otherOwner = await login('OWNER', true);
  const sourceCarrier = await db.carrier.findUnique({
    where: { catalogRevision_code: { catalogRevision: LIVE, code: 'GHN' } },
  });
  const carrier =
    sourceCarrier ??
    (await db.carrier.create({
      data: {
        catalogRevision: LIVE,
        code: 'GHN',
        name: 'A3 baseline',
        evidenceLevel: 'VERIFIED_OFFICIAL',
      },
    }));
  if (!sourceCarrier) fixtureCarrierId = carrier.id;
  await db.canonicalStatusReference.create({
    data: {
      catalogRevision: LIVE,
      code: FEE,
      category: 'OPERATIONAL',
      label: 'A3 baseline',
      description: 'Fixture',
      stageOrder: 99,
    },
  });
  await db.carrierService.create({
    data: {
      carrierId: carrier.id,
      catalogRevision: LIVE,
      carrierCode: 'GHN',
      code: FEE,
      name: 'A3 baseline service',
      serviceType: 'STANDARD',
      evidenceLevel: 'VERIFIED_OFFICIAL',
      description: 'Fixture',
      sourceRevision: LIVE,
    },
  });
  await db.carrierAccount.create({
    data: {
      merchant_id: tenants.at(-2)!,
      carrier_code: 'GHN',
      label: 'A3 fixture',
      encrypted_credentials: 'vault:fixture',
      status: 'TESTING',
      environment: 'sandbox',
      permission_profile: 'OBSERVE',
    },
  });
  const catalog = (token: string, path: string) =>
    request(app.getHttpServer())
      .get(`/api/v1/carrier-catalog/${path}`)
      .set('Authorization', `Bearer ${token}`);
  const serviceability = () =>
    request(app.getHttpServer())
      .post('/api/v1/shipping-options/serviceability')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        origin: { province_code: '79', district_code: '760', ward_code: '26740' },
        destination: { province_code: '01', district_code: '001', ward_code: '00004' },
        parcel: { weight_g: 800 },
        cod_amount_vnd: 0,
        goods_categories: ['GENERAL'],
      });
  const baseline = await serviceability().expect(200);
  assert.equal(baseline.body.data.catalog_revision, LIVE);
  assert.ok(
    baseline.body.data.options.some((o: { service_code: string }) => o.service_code === FEE)
  );

  await create(admin.token, JSON.stringify({ catalog_revision: FIRST })).expect(201);
  const mapping = await db.catalogCompatibilityMapping.findFirstOrThrow({
    where: { catalogRevision: FIRST, rawKey: RAW },
  });
  await edit(admin.token, FIRST, mapping.id, { disposition: 'MAPPED', canonical_code: FEE }).expect(
    200
  );
  const service = await db.carrierService.findFirstOrThrow({
    where: { catalogRevision: FIRST, code: FEE },
  });
  const patchService = (body: { is_active: boolean } | { name: string }) =>
    request(app.getHttpServer())
      .patch(`${route}/${FIRST}/services/${service.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send(body);
  await patchService({ is_active: false }).expect(200);

  const baselineMapping = await catalog(
    owner.token,
    `compatibility?domain=FEE&raw_key=${RAW}`
  ).expect(200);
  assert.equal(baselineMapping.body.catalog_revision, LIVE);
  assert.equal(baselineMapping.body.data[0].disposition, 'UNMAPPED');

  const correlation = randomUUID();
  const [first, replay, racingEdit] = await Promise.all([
    publish(admin.token, FIRST).set('x-correlation-id', correlation),
    publish(otherAdmin.token, FIRST).set('x-correlation-id', correlation),
    patchService({ name: 'A3 racing edit' }),
  ]);
  const published = { catalog_revision: FIRST, previous_live_revision: LIVE, status: 'PUBLISHED' };
  for (const response of [first, replay]) {
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { data: published, meta: { correlation_id: correlation } });
    assert.equal(response.headers['cache-control'], 'private, no-store');
    assert.equal(response.headers.etag, undefined);
  }
  assert.ok([200, 409].includes(racingEdit.status));
  if (racingEdit.status === 409)
    assert.equal(racingEdit.body.error.code, 'CATALOG_REVISION_NOT_EDITABLE');
  const audits = await db.auditLog.findMany({
    where: { action: 'PLATFORM_CARRIER_CATALOG_UPDATED', entity_id: FIRST },
  });
  assert.equal(audits.length, 1);
  const [audit] = audits;
  assert.equal(audit.merchant_id, null);
  assert.ok([admin.userId, otherAdmin.userId].includes(audit.actor!));
  assert.equal(audit.user_id, audit.actor);
  assert.equal(audit.entity_type, 'CarrierCatalogRevision');
  assert.equal(audit.reason, `correlation_id:${correlation}`);
  assert.deepEqual(audit.old_value, { catalog_revision: LIVE });
  assert.deepEqual(audit.new_value, published);
  await patchService({ is_active: true }).expect(409);
  assert.equal(
    (await db.catalogCompatibilityMapping.findUniqueOrThrow({ where: { id: liveMappingId } }))
      .disposition,
    'UNMAPPED'
  );

  for (const path of [
    'carriers',
    'carriers/GHN',
    'statuses',
    'fee-components',
    `compatibility?domain=FEE&raw_key=${RAW}`,
  ]) {
    const response = await catalog(otherOwner.token, path).expect(200);
    assert.equal(response.body.catalog_revision, FIRST, path);
    const rows = Array.isArray(response.body.data) ? response.body.data : [response.body.data];
    assert.ok(rows.length > 0);
    assert.ok(rows.every((row: { catalog_revision: string }) => row.catalog_revision === FIRST));
    if (path === 'carriers/GHN') {
      const publishedService = response.body.data.services.find(
        (s: { code: string }) => s.code === FEE
      );
      assert.equal(publishedService.is_active, false);
      assert.equal(
        publishedService.name,
        racingEdit.status === 200 ? 'A3 racing edit' : 'A3 baseline service'
      );
    }
    if (path.startsWith('compatibility')) assert.equal(rows[0].canonical_code, FEE);
  }
  const switched = await serviceability().expect(200);
  assert.equal(switched.body.data.catalog_revision, FIRST);
  assert.ok(
    switched.body.data.options.every((o: { service_code: string }) => o.service_code !== FEE)
  );
  const summary = await request(app.getHttpServer())
    .get(route)
    .set('Authorization', `Bearer ${admin.token}`)
    .expect(200);
  assert.equal(summary.body.meta.live_revision, FIRST);
  assert.deepEqual(
    summary.body.data
      .filter((r: { live: boolean }) => r.live)
      .map((r: { catalog_revision: string }) => r.catalog_revision),
    [FIRST]
  );

  for (const revision of [NEXT, COMPETING]) {
    const created = await create(
      admin.token,
      JSON.stringify({ catalog_revision: revision })
    ).expect(201);
    assert.equal(created.body.data.source_revision, FIRST);
  }
  const results = await Promise.all([
    publish(admin.token, NEXT),
    publish(otherAdmin.token, COMPETING),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(results.find((r) => r.status === 409)?.body.error.code, 'CATALOG_DRAFT_STALE');
  const winner = results.find((r) => r.status === 200)?.body.data.catalog_revision;
  assert.equal(
    (await db.carrierCatalogPublication.findUniqueOrThrow({ where: { catalogRevision: winner } }))
      .previousLiveRevision,
    FIRST
  );
  const historicalReplay = await publish(otherAdmin.token, FIRST).expect(200);
  assert.deepEqual(historicalReplay.body.data, published);
  assert.equal((await catalog(owner.token, 'carriers').expect(200)).body.catalog_revision, winner);
  assert.equal(
    await db.auditLog.count({
      where: {
        action: 'PLATFORM_CARRIER_CATALOG_UPDATED',
        entity_id: { in: publicationRevisions },
      },
    }),
    2
  );
});
