import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

const route = '/api/v1/rate-contract-documents';
const tenants: string[] = [];
const objects = new Map<string, Buffer>();
const storage = {
  fail: false,
  async putObject(key: string, body: Buffer) {
    if (storage.fail) throw new Error('s3 down');
    objects.set(key, body);
    return `s3://test/${key}`;
  },
  async deleteObject(key: string) {
    objects.delete(key);
  },
  async checkReadiness() {
    return 'up' as const;
  },
  async onModuleDestroy() {},
};
let app: INestApplication;
let db: PrismaService;
const originalUrl = process.env.DATABASE_URL;

before(async () => {
  const ci = process.env.CI === 'true' || process.env.CI === '1';
  const fallback = ci
    ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
    : '';
  const url = process.env.DATABASE_URL?.trim().replace(/^["']|["']$/g, '') || fallback;
  if (!url) throw new Error('[FAIL_CLOSED] DATABASE_URL must be injected for rate contract tests.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { StorageService } = await import('../storage/storage.service.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(StorageService)
    .useValue(storage)
    .compile();
  app = module.createNestApplication();
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
});
after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  }
});

async function login(merchant_id: string, role: RoleEnum = 'OWNER', accounts: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Rate test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: accounts,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant_id, role, st: 'ACTIVE' },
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
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}
async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Rate test', code: id } });
  const account = async () =>
    (
      await db.carrierAccount.create({
        data: {
          merchant_id: id,
          carrier_code: 'GHN',
          label: randomUUID(),
          encrypted_credentials: 'x',
        },
      })
    ).id;
  return { id, owner: await login(id), a1: await account(), a2: await account() };
}
const pdf = (marker: string = randomUUID()) => Buffer.from(`%PDF-1.7\n% ${marker}\n%%EOF\n`);
function body(carrier_account_id: string, over: Record<string, unknown> = {}) {
  return {
    carrier_account_id,
    title: 'Hợp đồng GHN 2027',
    version: 'v' + randomUUID().slice(0, 8),
    effective_from: '2027-01-01',
    effective_to: '2027-12-31',
    file_name: 'ghn-2027.pdf',
    content_base64: pdf().toString('base64'),
    ...over,
  };
}
function post(token: string | null, payload: unknown, key: string | null = randomUUID()) {
  const r = request(app.getHttpServer()).post(route);
  if (token) r.set('Authorization', 'Bearer ' + token);
  if (key) r.set('Idempotency-Key', key);
  return r.send(payload as object);
}
function get(token: string | null, path = '') {
  const r = request(app.getHttpServer()).get(route + path);
  return token ? r.set('Authorization', 'Bearer ' + token) : r;
}
function canonical(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
}

test('AC-RATE-01-01 owner registers a private PDF as DRAFT, audited, readable by id and list', async () => {
  const s = await shop();
  const res = await post(s.owner, body(s.a1, { version: '2027-01' }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const doc = res.body.data;
  assert.equal(doc.status, 'DRAFT');
  assert.equal(doc.version, '2027-01');
  assert.equal(doc.effective_to, '2027-12-31');
  assert.equal(doc.file.mime_type, 'application/pdf');
  assert.equal(JSON.stringify(res.body).includes('merchants/'), false, 'storage key leaked');
  const row = await db.rateContractDocument.findFirstOrThrow({ where: { id: doc.id } });
  assert.ok(row.storage_key.startsWith(`merchants/${s.id}/rate-contracts/${doc.id}/`));
  assert.ok(objects.has(row.storage_key));
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: s.id, entity_id: doc.id },
  });
  assert.equal(audit.action, 'RATE_CONTRACT_DOCUMENT_REGISTERED');
  assert.equal(audit.reason, `correlation_id:${res.body.meta.correlation_id}`);
  const one = await get(s.owner, '/' + doc.id).set('If-None-Match', '*');
  confidential(one);
  assert.deepEqual(one.body.data, doc);
  const list = await get(s.owner, '?carrier_account_id=' + s.a1).set('If-None-Match', '*');
  confidential(list);
  assert.deepEqual(
    list.body.data.map((d: { id: string }) => d.id),
    [doc.id]
  );
});

function confidential(res: request.Response) {
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
}

test('AC-RATE-01-02 same key replays once; changed body conflicts; duplicate version conflicts', async () => {
  const s = await shop();
  const key = randomUUID();
  const payload = body(s.a1);
  const first = await post(s.owner, payload, key);
  assert.equal(first.status, 201);
  const again = await post(s.owner, payload, key);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.data, first.body.data);
  canonical(await post(s.owner, { ...payload, title: 'Khác' }, key), 409, 'IDEMPOTENCY_CONFLICT');
  const dup = body(s.a1, { version: payload.version });
  canonical(await post(s.owner, dup), 409, 'CONTRACT_VERSION_EXISTS');
  assert.equal(await db.rateContractDocument.count({ where: { merchant_id: s.id } }), 1);
});

test('AC-RATE-01-03 invalid input is rejected with field names only and stores nothing', async () => {
  const s = await shop();
  const before = objects.size;
  const cases: Array<[Record<string, unknown>, string]> = [
    [body(s.a1, { content_base64: Buffer.from('MZ not a pdf').toString('base64') }), randomUUID()],
    [body(s.a1, { content_base64: pdf('/JavaScript (x)').toString('base64') }), randomUUID()],
    [body(s.a1, { effective_to: '2026-12-31' }), randomUUID()],
    [body(s.a1, { effective_from: '2027-02-30' }), randomUUID()],
    [body(s.a1, { storage_key: 'merchants/other/x.pdf' }), randomUUID()],
    [body(s.a1), 'short'],
  ];
  for (const [payload, key] of cases) {
    const res = await post(s.owner, payload, key);
    canonical(res, 400, 'VALIDATION_ERROR');
    assert.ok(res.body.error.fields.length > 0);
  }
  canonical(await post(s.owner, body(s.a1), null), 400, 'VALIDATION_ERROR');
  assert.equal(objects.size, before);
  assert.equal(await db.rateContractDocument.count({ where: { merchant_id: s.id } }), 0);
});

test('AC-RATE-01-04 session and permission guards deny with canonical envelopes', async () => {
  const s = await shop();
  const created = await post(s.owner, body(s.a1));
  const denied = await get(null);
  canonical(denied, 401, 'UNAUTHENTICATED');
  confidential(denied);
  canonical(await post(null, body(s.a1)), 401, 'UNAUTHENTICATED');
  const warehouse = await login(s.id, 'WAREHOUSE');
  canonical(await get(warehouse), 403, 'FORBIDDEN');
  canonical(await get(warehouse, '/' + created.body.data.id), 403, 'FORBIDDEN');
  canonical(await post(warehouse, body(s.a1)), 403, 'FORBIDDEN');
  const accountant = await login(s.id, 'ACCOUNTANT');
  assert.equal((await get(accountant, '/' + created.body.data.id)).status, 200);
  canonical(await post(accountant, body(s.a1)), 403, 'FORBIDDEN');
});

test('AC-RATE-01-05 another tenant and out-of-scope readers cannot see or use documents', async () => {
  const a = await shop();
  const b = await shop();
  const inA1 = (await post(a.owner, body(a.a1))).body.data.id;
  const inA2 = (await post(a.owner, body(a.a2))).body.data.id;
  canonical(await get(b.owner, '/' + inA1), 404, 'RATE_CONTRACT_DOCUMENT_NOT_FOUND');
  assert.deepEqual((await get(b.owner)).body.data, []);
  canonical(await post(b.owner, body(a.a1)), 404, 'CARRIER_ACCOUNT_NOT_FOUND');
  const scoped = await login(a.id, 'ACCOUNTANT', [a.a1]);
  const seen = (await get(scoped)).body.data.map((d: { id: string }) => d.id);
  assert.deepEqual(seen, [inA1]);
  canonical(await get(scoped, '/' + inA2), 404, 'RATE_CONTRACT_DOCUMENT_NOT_FOUND');
  const none = await login(a.id, 'ACCOUNTANT', []);
  assert.deepEqual((await get(none)).body.data, []);
  assert.equal(await db.rateContractDocument.count({ where: { merchant_id: b.id } }), 0);
});

test('AC-RATE-01-06 storage failure returns retryable 503 and leaves no document', async () => {
  const s = await shop();
  storage.fail = true;
  try {
    const res = await post(s.owner, body(s.a1));
    canonical(res, 503, 'STORAGE_UNAVAILABLE');
    assert.equal(res.body.error.retryable, true);
  } finally {
    storage.fail = false;
  }
  assert.equal(await db.rateContractDocument.count({ where: { merchant_id: s.id } }), 0);
  const ledger = await db.attachmentOrphanCleanup.findFirstOrThrow({
    where: { merchant_id: s.id, reason: 'RATE_CONTRACT_UPLOAD' },
  });
  assert.notEqual(ledger.status, 'PENDING');
});
