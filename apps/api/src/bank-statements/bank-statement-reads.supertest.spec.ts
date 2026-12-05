import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type {
  BankStatementImportListResponse,
  BankStatementImportResponse,
  BankStatementLineListResponse,
} from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const PATH = '/api/v1/bank-statements/imports';
let app: NestExpressApplication;
let db: PrismaService;
let accountant: string;
let warehouse: string;
let otherOwner: string;
let blockedId: string;

/** Private storage stand-in, as in the A1 suite (D11). */
const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const run = randomUUID().slice(0, 8).toUpperCase();
const HEADER =
  'transaction_id,posted_at,amount_vnd,direction,transfer_reference,counterparty_name,description';
const C1 = `FT${run}1,2026-11-30T09:15:00+07:00,1500000,CREDIT,GHN-BATCH-7,NGUYEN VAN AN,COD 0901234567`;
const D1 = `FT${run}2,2026-11-30T10:00:00Z,250000,DEBIT,,TRAN THI BINH,Tien hang`;
const E1 = `FT${run}3,2026-11-30T11:00:00Z,1.5,CREDIT,,LE VAN C,`;
const file = (...lines: string[]) => `${[HEADER, ...lines].join('\r\n')}\r\n`;

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Bank read fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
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

const upload = (token: string, content: string) =>
  request(app.getHttpServer())
    .post(PATH)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(
      JSON.stringify({
        file_name: 'statement.csv',
        content_base64: Buffer.from(content, 'utf8').toString('base64'),
      })
    );
const get = (token: string | null, path: string) => {
  const req = request(app.getHttpServer()).get(path);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

before(async () => {
  // As the A1 suite: DATABASE_URL, the CI runner's database only on GITHUB_ACTIONS, else fail.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !parsed.protocol.startsWith('postgres') || parsed.pathname.length < 2) {
    throw new Error(
      '[FAIL_CLOSED] Bank statement read Supertests require a PostgreSQL DATABASE_URL.'
    );
  }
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
  applyBodyParsers(app, 5 * 1024 * 1024, 8 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Bank read shop' })),
  });
  accountant = await session(shop, 'ACCOUNTANT');
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  assert.equal((await upload(accountant, file(C1, D1))).status, 201);
  assert.equal((await upload(accountant, file(C1))).status, 201);
  const blocked = await upload(accountant, file(C1, D1, E1, D1.replace('DEBIT', 'debit')));
  assert.equal(blocked.status, 201);
  blockedId = blocked.body.data.id;
  assert.equal((await upload(otherOwner, file(C1))).status, 201);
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

test('AC-IMP-05-07 the shop lists its imports newest first, two pages, no storage path', async () => {
  const first = await get(accountant, `${PATH}?limit=2`);
  assert.equal(first.status, 200);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.equal(first.headers.etag, undefined);
  const page = first.body as BankStatementImportListResponse;
  assert.deepEqual(
    page.data.items.map((i) => i.revision),
    [3, 2]
  );
  assert.ok(!JSON.stringify(page).includes('s3://'));
  const second = await get(accountant, `${PATH}?limit=2&cursor=${page.data.next_cursor}`);
  assert.deepEqual(
    (second.body as BankStatementImportListResponse).data.items.map((i) => i.revision),
    [1]
  );
  assert.equal(second.body.data.next_cursor, null);
});

test('AC-IMP-05-08 one import as uploaded; another shop and an unknown id are the same 404', async () => {
  const res = await get(accountant, `${PATH}/${blockedId}`);
  assert.equal(res.status, 200);
  const { data } = res.body as BankStatementImportResponse;
  assert.equal(data.status, 'BLOCKED');
  assert.deepEqual(
    data.issues.map((i) => `${i.row_number}:${i.code}`),
    [
      '1:DUPLICATE_TRANSACTION',
      '2:DUPLICATE_TRANSACTION',
      '3:INVALID_AMOUNT',
      '4:DUPLICATE_TRANSACTION',
    ]
  );
  for (const [token, id] of [
    [otherOwner, blockedId],
    [accountant, randomUUID()],
    [accountant, 'not-a-uuid'],
    [accountant, '%FF'],
  ] as const) {
    const miss = await get(token, `${PATH}/${id}`);
    assert.equal(`${miss.status}:${miss.body.error.code}`, '404:RESOURCE_NOT_FOUND', id);
  }
});

test('AC-IMP-05-09 lines filtered and paged with masked fields only', async () => {
  const res = await get(accountant, `${PATH}/${blockedId}/lines?direction=CREDIT`);
  assert.equal(res.status, 200);
  const { data } = res.body as BankStatementLineListResponse;
  assert.deepEqual(
    data.items.map((l) => l.row_number),
    [1, 3]
  );
  assert.equal(data.items[0].counterparty_name_masked, 'N*** V*** A***');
  assert.equal(data.items[0].amount_vnd, 1500000);
  const text = JSON.stringify((await get(accountant, `${PATH}/${blockedId}/lines`)).body);
  for (const secret of ['NGUYEN VAN AN', 'TRAN THI BINH', '0901234567', 'Tien hang']) {
    assert.ok(!text.includes(secret), secret);
  }
  const errors = await get(accountant, `${PATH}/${blockedId}/lines?issue_code=INVALID_AMOUNT`);
  assert.deepEqual(
    errors.body.data.items.map((l: { row_number: number }) => l.row_number),
    [3]
  );
  const paged = await get(accountant, `${PATH}/${blockedId}/lines?limit=3`);
  const rest = await get(
    accountant,
    `${PATH}/${blockedId}/lines?limit=3&cursor=${paged.body.data.next_cursor}`
  );
  assert.deepEqual(
    rest.body.data.items.map((l: { row_number: number }) => l.row_number),
    [4]
  );
});

test('AC-IMP-05-10 a bad query is 400 naming the parameter', async () => {
  for (const [q, field] of [
    ['merchant_id=x', 'query'],
    ['status=ERROR&status=VALID', 'status'],
    ['limit=101', 'limit'],
    ['direction=credit', 'direction'],
    ['cursor=abc', 'cursor'],
  ]) {
    const res = await get(accountant, `${PATH}/${blockedId}/lines?${q}`);
    assert.equal(res.status, 400, q);
    assert.equal(res.body.error.fields[0].field, field, q);
  }
});

test('AC-IMP-05-11 no session 401, no grant 403, a GET with a body 400 before the guards read it', async () => {
  assert.equal((await get(null, PATH)).status, 401);
  assert.equal((await get(warehouse, `${PATH}/${blockedId}/lines`)).status, 403);
  const withBody = await request(app.getHttpServer())
    .get(PATH)
    .set('Authorization', `Bearer ${accountant}`)
    .set('Content-Type', 'application/json')
    .send('{"a":1}');
  assert.equal(withBody.status, 400);
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
});
