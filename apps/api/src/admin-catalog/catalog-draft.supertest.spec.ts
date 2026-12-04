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
const FEE = `ZZA2_${run}`;
const RAW = `zzadm01a2-${run}`;
const previousUrl = process.env.DATABASE_URL;
const tenants: string[] = [];
const users: string[] = [];
let app: NestExpressApplication;
let db: PrismaService;
let liveMappingId = '';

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
      const draft = { catalogRevision: DRAFT };
      await db.catalogCompatibilityMapping.deleteMany({ where: draft });
      await db.canonicalStatusReference.deleteMany({ where: draft });
      await db.feeComponentReference.deleteMany({ where: draft });
      await db.carrier.deleteMany({ where: draft }); // services cascade
      await db.carrierCatalogDraft.deleteMany({ where: draft });
      await db.catalogCompatibilityMapping.deleteMany({ where: { id: liveMappingId } });
      await db.feeComponentReference.deleteMany({ where: { catalogRevision: LIVE, code: FEE } });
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
