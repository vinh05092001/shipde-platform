import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierStatementLineMatchResponse } from '@shipde/contracts';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { ManualMatchFixture, resolveDatabaseUrl } from './manual-match-fixture.test';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const SECRET = 'Gọi 0901234567 xác nhận';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let warehouseRole: string;
let otherOwner: string;
let account: string;
let otherAccount: string;
let inScope: string;
let outOfScope: string;
let wrongAccount: string;
let fx: ManualMatchFixture;
let lines: Record<string, string>;

const link = (token: string | null, lineId: string, payload: unknown) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/carrier-statement-lines/${lineId}/matches`)
    .set('Content-Type', 'application/json');
  const auth = token === null ? req : req.set('Authorization', `Bearer ${token}`);
  return auth.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
};
const unlink = (token: string, matchId: string, payload: unknown) =>
  request(app.getHttpServer())
    .post(`/api/v1/carrier-statement-line-matches/${matchId}/unlink`)
    .set('Content-Type', 'application/json')
    .set('Authorization', `Bearer ${token}`)
    .send(JSON.stringify(payload));
const matchRows = (lineId: string) =>
  db.carrierStatementLineMatch.findMany({ where: { merchant_id: shop, line_id: lineId } });
const audits = (entity_id: string) =>
  db.auditLog.findMany({ where: { merchant_id: shop, entity_id }, orderBy: { created_at: 'asc' } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.ok(!JSON.stringify(res.body).includes('0901234567'), 'submitted values are not echoed');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Manual match shop' })),
  });
  fx = new ManualMatchFixture(app, db, shop);
  lines = fx.lines;
  const w1 = await fx.warehouse('W1');
  const w2 = await fx.warehouse('W2');
  account = await fx.account(w1);
  otherAccount = await fx.account(w1);
  owner = (await fx.session(shop, 'OWNER')).token;
  scoped = (await fx.session(shop, 'ACCOUNTANT', [w1])).token;
  warehouseRole = (await fx.session(shop, 'WAREHOUSE')).token;
  otherOwner = (await fx.session(other, 'OWNER')).token;
  inScope = await fx.shipment(account, w1);
  outOfScope = await fx.shipment(account, w2);
  wrongAccount = await fx.shipment(otherAccount, w1);
  await fx.statementImport(account, 'STAGED', ['a', 'b', 'c', 'race', 'missingHistory']);
  await fx.statementImport(account, 'BLOCKED', ['blockedError', 'blockedValid']);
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

test('AC-MIS-02-22 committed link and unlink update only the affected waybill history', async () => {
  const warehouse = await fx.warehouse('W-HISTORY');
  const tracked = await fx.shipment(account, warehouse);
  const unrelated = await fx.shipment(account, warehouse);
  const { reevaluateMissingStatement } = await import(
    '../missing-statements/missing-statement-history'
  );
  await reevaluateMissingStatement(db, {
    merchant_id: shop,
    shipment_id: tracked,
    now: new Date(Date.now() - 60_000),
    terms: null,
    has_statement_line: false,
    valid_exclusion: false,
  });
  const outcomes = async (shipment_id: string) =>
    (
      await db.missingStatementEvaluation.findMany({
        where: { merchant_id: shop, shipment_id },
        orderBy: { sequence: 'asc' },
        select: { outcome: true },
      })
    ).map(({ outcome }) => outcome);

  const linked = await link(owner, lines.missingHistory, {
    shipment_id: tracked,
    reason: 'Đúng vận đơn',
  });
  assert.equal(linked.status, 201);
  assert.deepEqual(await outcomes(tracked), ['DATA_INCOMPLETE', 'STATEMENT_RECEIVED']);
  assert.deepEqual(await outcomes(unrelated), []);

  assert.equal(
    (await link(owner, lines.missingHistory, { shipment_id: tracked, reason: 'Gửi lại' })).status,
    200
  );
  assert.deepEqual(await outcomes(tracked), ['DATA_INCOMPLETE', 'STATEMENT_RECEIVED']);

  const matchId = linked.body.data.id as string;
  const unlinked = await unlink(owner, matchId, { reason: 'Sửa liên kết' });
  assert.equal(unlinked.status, 200);
  assert.deepEqual(await outcomes(tracked), [
    'DATA_INCOMPLETE',
    'STATEMENT_RECEIVED',
    'DATA_INCOMPLETE',
  ]);
  assert.deepEqual(await outcomes(unrelated), []);

  assert.equal((await unlink(owner, matchId, { reason: 'Gửi lại' })).status, 200);
  assert.deepEqual(await outcomes(tracked), [
    'DATA_INCOMPLETE',
    'STATEMENT_RECEIVED',
    'DATA_INCOMPLETE',
  ]);
});

test('AC-MAT-03-01 a scoped accountant links a line with a reason; the audit row holds ids only', async () => {
  const correlation = randomUUID();
  const res = await link(scoped, lines.a, { shipment_id: inScope, reason: ` ${SECRET} ` }).set(
    'x-correlation-id',
    correlation
  );
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data, meta } = res.body as CarrierStatementLineMatchResponse;
  assert.equal(meta.correlation_id, correlation);
  assert.equal(data.line_id, lines.a);
  assert.equal(data.shipment_id, inScope);
  assert.equal(data.carrier_account_id, account);
  assert.equal(data.status, 'LINKED');
  assert.equal(data.link_reason, SECRET);
  assert.equal(data.unlinked_at, null);
  const [audit] = await audits(data.id);
  assert.equal(audit.action, 'carrier_statement_line_match.linked');
  assert.equal(audit.reason, `correlation_id:${correlation}`);
  assert.deepEqual(audit.new_value, {
    status: 'LINKED',
    line_id: lines.a,
    import_id: data.import_id,
    carrier_account_id: account,
    shipment_id: inScope,
  });
  assert.ok(!JSON.stringify(audit).includes('0901234567'), 'no reason text in the audit row');
  const replay = await link(scoped, lines.a, { shipment_id: inScope, reason: 'retry again' });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.data.id, data.id);
  assert.equal(replay.body.data.link_reason, SECRET);
  assert.equal((await matchRows(lines.a)).length, 1);
  assert.equal((await audits(data.id)).length, 1);
});

test('AC-MAT-03-02 another shipment needs an unlink first; unlink keeps who, when and why', async () => {
  const first = await link(owner, lines.b, { shipment_id: inScope, reason: 'Sai mã vận đơn' });
  assert.equal(first.status, 201);
  const id = first.body.data.id as string;
  denied(
    await link(owner, lines.b, { shipment_id: outOfScope, reason: 'Khác' }),
    409,
    'LINE_ALREADY_LINKED'
  );
  const res = await unlink(owner, id, { reason: 'Khớp nhầm' });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'UNLINKED');
  assert.equal(res.body.data.unlink_reason, 'Khớp nhầm');
  assert.equal(typeof res.body.data.unlinked_at, 'string');
  assert.ok(Date.parse(res.body.data.unlinked_at) >= Date.parse(res.body.data.linked_at));
  const again = await unlink(owner, id, { reason: 'Lần hai' });
  assert.equal(again.status, 200);
  assert.equal(again.body.data.unlink_reason, 'Khớp nhầm', 'replay returns the stored unlink');
  const relinked = await link(owner, lines.b, { shipment_id: outOfScope, reason: 'Đúng vận đơn' });
  assert.equal(relinked.status, 201);
  const rows = await matchRows(lines.b);
  assert.deepEqual(rows.map((r) => r.status).sort(), ['LINKED', 'UNLINKED']);
  const trail = await audits(id);
  assert.deepEqual(
    trail.map((a) => a.action),
    ['carrier_statement_line_match.linked', 'carrier_statement_line_match.unlinked']
  );
  assert.deepEqual(trail[1].old_value, { status: 'LINKED' });
});

test('AC-MAT-03-03 blocked lines, other accounts and malformed requests are refused', async () => {
  for (const key of ['blockedError', 'blockedValid']) {
    denied(
      await link(owner, lines[key], { shipment_id: inScope, reason: 'Thử' }),
      409,
      'LINE_NOT_MATCHABLE'
    );
  }
  const wrong = await link(owner, lines.c, { shipment_id: wrongAccount, reason: SECRET });
  denied(wrong, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    wrong.body.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
    [['shipment_id', 'NOT_FOUND']]
  );
  const missing = await link(owner, lines.c, { shipment_id: randomUUID(), reason: SECRET });
  assert.deepEqual(missing.body.error, wrong.body.error, 'missing and other-account look alike');
  denied(await link(owner, lines.c, { shipment_id: inScope }), 400, 'VALIDATION_ERROR');
  denied(await link(owner, lines.c, `{"reason":"${SECRET}",`), 400, 'VALIDATION_ERROR');
  const dup = `{"shipment_id":"${inScope}","reason":"abc","reason":"${SECRET}"}`;
  denied(await link(owner, lines.c, dup), 400, 'VALIDATION_ERROR');
  denied(
    await link(owner, lines.c, { shipment_id: inScope, reason: 'x'.repeat(20_000) }),
    413,
    'PAYLOAD_TOO_LARGE'
  );
  denied(
    await link(owner, '%FF', { shipment_id: inScope, reason: 'abc' }),
    404,
    'RESOURCE_NOT_FOUND'
  );
  denied(await unlink(owner, 'not-a-uuid', { reason: 'abc' }), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await matchRows(lines.c)).length, 0);
});

test('AC-MAT-03-04 scope and tenant: out-of-scope shipments and foreign lines look missing', async () => {
  const res = await link(scoped, lines.c, { shipment_id: outOfScope, reason: 'Ngoài kho' });
  denied(res, 400, 'VALIDATION_ERROR');
  assert.equal(res.body.error.fields[0].code, 'NOT_FOUND');
  const foreign = await link(otherOwner, lines.c, {
    shipment_id: inScope,
    reason: 'Cửa hàng khác',
  });
  denied(foreign, 404, 'RESOURCE_NOT_FOUND');
  const unknown = await link(otherOwner, randomUUID(), { shipment_id: inScope, reason: 'abc' });
  assert.deepEqual(foreign.body.error, unknown.body.error);
  const [active] = (await matchRows(lines.a)).filter((r) => r.status === 'LINKED');
  denied(await unlink(otherOwner, active.id, { reason: 'abc' }), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await matchRows(lines.c)).length, 0);
  assert.equal(await db.auditLog.count({ where: { merchant_id: other } }), 0);
});

test('AC-MAT-03-05 no session, no permission and an ended session are refused first', async () => {
  denied(
    await link(null, lines.c, { shipment_id: inScope, reason: 'abc' }),
    401,
    'UNAUTHENTICATED'
  );
  denied(await link(warehouseRole, 'invalid', { bad: SECRET }), 403, 'FORBIDDEN');
  // D2/D8: a malformed, duplicate-key or oversized body never answers before 401/403.
  for (const body of ['{', `{"reason":"a","reason":"${SECRET}"}`, `"${'x'.repeat(20_000)}"`]) {
    denied(await link(null, lines.c, body), 401, 'UNAUTHENTICATED');
    denied(await link(warehouseRole, 'invalid', body), 403, 'FORBIDDEN');
    denied(await link(warehouseRole, lines.c, body), 403, 'FORBIDDEN');
  }
  const ended = await fx.session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await link(ended.token, lines.c, { shipment_id: inScope, reason: 'abc' });
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
  assert.equal((await matchRows(lines.c)).length, 0);
});

test('AC-MAT-03-06 concurrent links of one line leave exactly one active link', async () => {
  const [x, y] = await Promise.all([
    link(owner, lines.race, { shipment_id: inScope, reason: 'Người thứ nhất' }),
    link(owner, lines.race, { shipment_id: outOfScope, reason: 'Người thứ hai' }),
  ]);
  const statuses = [x.status, y.status].sort();
  assert.deepEqual(statuses, [201, 409]);
  const loser = x.status === 409 ? x : y;
  assert.ok(['LINE_ALREADY_LINKED', 'CONFLICT'].includes(loser.body.error.code));
  const rows = await matchRows(lines.race);
  assert.equal(rows.filter((r) => r.status === 'LINKED').length, 1);
});
