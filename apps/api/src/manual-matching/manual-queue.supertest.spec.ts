import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ManualMatchQueueResponse } from '@shipde/contracts';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { ManualMatchFixture, resolveDatabaseUrl } from './manual-match-fixture.test';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let warehouseRole: string;
let otherOwner: string;
let staged: string;
let blocked: string;
let farImport: string;
let shipIn: string;
let shipOut: string;
let lines: Record<string, string>;

const queue = (token: string | null, importId: string, query = '', body?: string) => {
  let req = request(app.getHttpServer()).get(
    `/api/v1/carrier-statements/imports/${importId}/match-queue${query}`
  );
  if (token !== null) req = req.set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.set('Content-Type', 'application/json').send(body);
};
const rows = (res: request.Response) =>
  (res.body as ManualMatchQueueResponse).data.items.map((i) => i.row_number);

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  process.env.DATABASE_URL = resolveDatabaseUrl(previousUrl);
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Manual match queue shop' })),
  });
  const fx = new ManualMatchFixture(app, db, shop);
  lines = fx.lines;
  const w1 = await fx.warehouse('W1');
  const w2 = await fx.warehouse('W2');
  const account = await fx.account(w1);
  const farAccount = await fx.account(w2);
  owner = (await fx.session(shop, 'OWNER')).token;
  scoped = (await fx.session(shop, 'ACCOUNTANT', [w1])).token;
  warehouseRole = (await fx.session(shop, 'WAREHOUSE')).token;
  otherOwner = (await fx.session(other, 'OWNER')).token;
  shipIn = await fx.shipment(account, w1);
  shipOut = await fx.shipment(account, w2);
  // Rows 1..7: NO_MATCH, MATCHED, AMBIGUOUS, WARNING without a result, ERROR, two linked lines.
  staged = await fx.statementImport(account, 'STAGED', [
    'noMatch',
    'auto',
    'ambiguous',
    'warning',
    'error',
    'linkedIn',
    'linkedOut',
  ]);
  blocked = await fx.statementImport(account, 'BLOCKED', ['x', 'y']);
  farImport = await fx.statementImport(farAccount, 'STAGED', ['far']);
  await db.carrierStatementImportLine.update({
    where: { id: lines.warning },
    data: {
      status: 'WARNING',
      issues: [{ field: 'weight', code: 'NO_WEIGHT', severity: 'WARNING' }],
    },
  });
  await db.carrierStatementImportLine.update({
    where: { id: lines.error },
    data: {
      status: 'ERROR',
      issues: [{ field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'ERROR' }],
    },
  });
  const result = (
    row_number: number,
    status: string,
    reason: string | null,
    shipment_id: string | null
  ) =>
    db.waybillMatchResult.create({
      data: {
        merchant_id: shop,
        import_id: staged,
        row_number,
        waybill: `WB-${row_number}`,
        normalization_version: 1,
        rule: 'PRIMARY_EXACT',
        status,
        reason,
        shipment_id,
        created_by: randomUUID(),
      },
    });
  await result(1, 'NO_MATCH', 'NO_CANDIDATE', null);
  await result(2, 'MATCHED', null, shipIn);
  await result(3, 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null);
  for (const [key, shipment] of [
    ['linkedIn', shipIn],
    ['linkedOut', shipOut],
  ]) {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/carrier-statement-lines/${lines[key]}/matches`)
      .set('Authorization', `Bearer ${owner}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ shipment_id: shipment, reason: 'Mã vận đơn gõ sai' }));
    assert.equal(res.status, 201);
  }
});

after(async () => {
  try {
    // A link keeps its shipment (ON DELETE NO ACTION), so links go before the shops' cascade.
    if (db)
      await db.carrierStatementLineMatch.deleteMany({
        where: { merchant_id: { in: [shop, other] } },
      });
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-MAT-03-07 OPEN lists unmatched, unlinked VALID/WARNING lines; LINKED the links', async () => {
  const open = await queue(scoped, staged);
  assert.equal(open.status, 200);
  assert.equal(open.headers['cache-control'], 'private, no-store');
  assert.equal(open.headers.etag, undefined);
  const page = (open.body as ManualMatchQueueResponse).data;
  assert.deepEqual([page.import_id, page.state, page.next_cursor], [staged, 'OPEN', null]);
  assert.deepEqual(rows(open), [1, 3, 4]);
  assert.deepEqual(
    page.items.map((i) => [i.status, i.auto_match, i.active_match]),
    [
      ['VALID', { status: 'NO_MATCH', reason: 'NO_CANDIDATE' }, null],
      ['VALID', { status: 'AMBIGUOUS', reason: 'AMBIGUOUS_CANDIDATES' }, null],
      ['WARNING', null, null],
    ]
  );
  assert.equal(page.items[0].line_id, lines.noMatch);
  assert.equal(page.items[0].reported_on, '2026-11-30');
  const linked = await queue(owner, staged, '?state=LINKED');
  assert.deepEqual(rows(linked), [6, 7]);
  const [first] = (linked.body as ManualMatchQueueResponse).data.items;
  assert.equal(first.active_match?.shipment_id, shipIn);
  assert.equal(first.active_match?.link_reason, 'Mã vận đơn gõ sai');
});

test('AC-MAT-03-07 the cursor walks every OPEN page once', async () => {
  const seen: number[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `?limit=1${cursor ? `&cursor=${cursor}` : ''}`;
    const res = await queue(scoped, staged, query);
    assert.equal(res.status, 200);
    seen.push(...rows(res));
    cursor = (res.body as ManualMatchQueueResponse).data.next_cursor;
  } while (cursor);
  assert.deepEqual(seen, [1, 3, 4]);
});

test('AC-MAT-03-08 bad queries, a body, a blocked import and unknown imports', async () => {
  denied(await queue(scoped, staged, '?state=ALL'), 400, 'VALIDATION_ERROR');
  denied(await queue(scoped, staged, '?limit=1&limit=2'), 400, 'VALIDATION_ERROR');
  denied(await queue(scoped, staged, `?merchant_id=${other}`), 400, 'VALIDATION_ERROR');
  const linked = await queue(scoped, staged, '?state=LINKED&limit=1');
  const cursor = (linked.body as ManualMatchQueueResponse).data.next_cursor;
  denied(await queue(scoped, staged, `?state=OPEN&cursor=${cursor}`), 400, 'VALIDATION_ERROR');
  denied(await queue(scoped, staged, '', '{}'), 400, 'VALIDATION_ERROR');
  denied(await queue(scoped, blocked), 409, 'IMPORT_NOT_STAGED');
  denied(await queue(scoped, farImport), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await queue(owner, farImport)).status, 200);
  denied(await queue(otherOwner, staged), 404, 'RESOURCE_NOT_FOUND');
  denied(await queue(scoped, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await queue(scoped, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
});

test('AC-MAT-03-09 401 and 403 come first; an out-of-scope linked shipment is not named', async () => {
  denied(await queue(null, staged), 401, 'UNAUTHENTICATED');
  denied(await queue(warehouseRole, 'not-a-uuid', '?state=bad', '{'), 403, 'FORBIDDEN');
  const res = await queue(scoped, staged, '?state=LINKED');
  assert.deepEqual(
    (res.body as ManualMatchQueueResponse).data.items.map((i) => [
      i.active_match?.shipment_id,
      i.active_match?.shipment_in_scope,
    ]),
    [
      [shipIn, true],
      [null, false],
    ]
  );
  assert.ok(!res.text.includes(shipOut));
});
