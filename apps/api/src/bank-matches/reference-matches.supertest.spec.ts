import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type {
  BankReferenceMatchListResponse,
  BankReferenceUnlinkResponse,
} from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

/** FEAT-BNK-01 A2 over HTTP and PostgreSQL: list links, unlink, and the run respecting it. */

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let scopedOut: string;
let otherOwner: string;
let account: string;

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const run = randomUUID().slice(0, 8).toUpperCase();
const REF = `BAT-${run}-U`;
const CARRIER_HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
const BANK_HEADER = 'transaction_id,posted_at,amount_vnd,direction,transfer_reference';
const NOTE = `Nhầm bảng kê ${run}`;

async function session(merchant: string, role: RoleEnum, accountScopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Bank unlink fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: accountScopes,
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

const post = (path: string, token: string, payload?: object | string) => {
  const req = request(app.getHttpServer())
    .post(path)
    .set('Authorization', `Bearer ${token}`)
    .set('x-correlation-id', randomUUID());
  if (payload === undefined) return req;
  return req
    .set('Content-Type', 'application/json')
    .send(typeof payload === 'string' ? payload : JSON.stringify(payload));
};
const list = (token: string, query: string) =>
  request(app.getHttpServer())
    .get(`/api/v1/bank-reference-matches?${query}`)
    .set('Authorization', `Bearer ${token}`);
const unlink = (token: string, id: string, payload: object | string) =>
  post(`/api/v1/bank-reference-matches/${id}/unlink`, token, payload);

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
}

let bankImport: string;
let linkId: string;

before(async () => {
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !parsed.protocol.startsWith('postgres') || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] Bank unlink Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(StorageService)
    .useValue(storage)
    .compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024, 64 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Bank unlink shop' })),
  });
  account = (
    await db.carrierAccount.create({
      data: {
        merchant_id: shop,
        carrier_code: 'GHN',
        label: `U-${run}`,
        encrypted_credentials: 'fixture',
        environment: 'sandbox',
      },
    })
  ).id;
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
  scopedOut = await session(shop, 'ACCOUNTANT', [randomUUID()]);
  otherOwner = await session(other, 'OWNER');
  const carrier = await post('/api/v1/carrier-statements/imports', owner, {
    carrier_account_id: account,
    file_name: 'carrier.csv',
    content: [
      CARRIER_HEADER,
      `GHU1,,${REF},2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,28600`,
    ].join('\r\n'),
  });
  assert.equal(carrier.status, 201);
  const lines = [1, 2].map((n) => `FT${run}U${n},2026-12-01T09:00:00+07:00,121400,CREDIT,${REF}`);
  const bank = await post('/api/v1/bank-statements/imports', owner, {
    file_name: 'bank.csv',
    content_base64: Buffer.from([BANK_HEADER, ...lines].join('\r\n'), 'utf8').toString('base64'),
  });
  assert.equal(bank.status, 201);
  bankImport = bank.body.data.id;
  const matched = await post(`/api/v1/bank-statements/imports/${bankImport}/exact-matches`, owner);
  assert.equal(matched.status, 200);
  assert.equal(matched.body.data.matched_count, 2);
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

test('AC-BNK-01-07/08 links by import and by batch, inside the scope; foreign is 404', async () => {
  const byImport = await list(owner, `import_id=${bankImport}`);
  assert.equal(byImport.status, 200);
  assert.equal(byImport.headers['cache-control'], 'private, no-store');
  const { data } = byImport.body as BankReferenceMatchListResponse;
  assert.deepEqual(
    data.items.map((i) => [i.row_number, i.transaction_id, i.batch_ref]),
    [
      [1, `FT${run}U1`, REF],
      [2, `FT${run}U2`, REF],
    ]
  );
  assert.equal(data.has_more, false);
  linkId = data.items[0].id;
  const byBatch = await list(owner, `carrier_account_id=${account}&batch_ref=${REF}`);
  assert.equal(byBatch.status, 200);
  assert.equal(byBatch.body.data.items.length, 2);
  // Outside the account scope: no item by import, the identical 404 by batch.
  assert.deepEqual((await list(scopedOut, `import_id=${bankImport}`)).body.data.items, []);
  denied(
    await list(scopedOut, `carrier_account_id=${account}&batch_ref=${REF}`),
    404,
    'RESOURCE_NOT_FOUND'
  );
  denied(await list(otherOwner, `import_id=${bankImport}`), 404, 'RESOURCE_NOT_FOUND');
  denied(await list(owner, `import_id=${bankImport}&batch_ref=${REF}`), 400, 'VALIDATION_ERROR');
});

test('AC-BNK-01-09/10/11 a Finance approver unlinks once; the run never relinks it', async () => {
  const body = { reason_code: 'WRONG_BATCH', note: NOTE };
  denied(await unlink(accountant, linkId, body), 403, 'FORBIDDEN');
  denied(await unlink(otherOwner, linkId, body), 404, 'RESOURCE_NOT_FOUND');
  denied(await unlink(owner, '%FF', body), 404, 'RESOURCE_NOT_FOUND');
  denied(await unlink(owner, linkId, '{not json'), 400, 'VALIDATION_ERROR');
  denied(await unlink(owner, linkId, { reason_code: 'NOPE', note: ' ' }), 400, 'VALIDATION_ERROR');

  const res = await unlink(owner, linkId, body);
  assert.equal(res.status, 200);
  const { data } = res.body as BankReferenceUnlinkResponse;
  assert.equal(data.match_id, linkId);
  assert.equal(data.reason_code, 'WRONG_BATCH');
  assert.equal(await db.bankReferenceMatch.count({ where: { id: linkId } }), 0);
  assert.equal(await db.bankReferenceUnlink.count({ where: { match_id: linkId } }), 1);
  const replay = await unlink(owner, linkId, body);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.data.unlinked_at, data.unlinked_at);
  denied(await unlink(owner, linkId, { ...body, reason_code: 'OTHER' }), 409, 'MATCH_UNLINKED');
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'bank_reference_match.unlinked' },
  });
  assert.equal(audits.length, 1);
  for (const secret of [NOTE, REF, `FT${run}U1`]) {
    assert.ok(!JSON.stringify(audits).includes(secret), `audit must not carry ${secret}`);
  }

  const again = await post(`/api/v1/bank-statements/imports/${bankImport}/exact-matches`, owner);
  assert.equal(again.status, 200);
  assert.equal(again.body.data.unlinked_count, 1);
  assert.equal(again.body.data.already_matched_count, 1);
  assert.equal(again.body.data.matched_count, 0);
  assert.equal(
    await db.bankReferenceMatch.count({
      where: { merchant_id: shop, transaction_id: `FT${run}U1` },
    }),
    0
  );
});
