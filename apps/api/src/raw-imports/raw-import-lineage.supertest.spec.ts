import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import {
  app,
  csv,
  db,
  get,
  other,
  PURGE,
  session,
  shop,
  upload,
  useRawImportsSuite,
} from './raw-imports.supertest-support';

let accountant: Awaited<ReturnType<typeof session>>;
let warehouse: Awaited<ReturnType<typeof session>>;
let foreign: Awaited<ReturnType<typeof session>>;
useRawImportsSuite(async () => {
  accountant = await session('ACCOUNTANT');
  warehouse = await session('WAREHOUSE');
  foreign = await session('OWNER', other);
});

async function stored(token = accountant.token, source_type = 'CARRIER_STATEMENT') {
  const res = await upload(token, csv('a3'), { source_type }).expect(201);
  return res.body.data.raw_import.id as string;
}

function supersede(
  id: string,
  body: unknown,
  token: string | null = accountant.token,
  type = 'application/json'
) {
  const req = request(app.getHttpServer())
    .post(`/api/v1/raw-imports/${id}/supersede`)
    .set('x-correlation-id', randomUUID())
    .set('Content-Type', type);
  const authed = token === null ? req : req.set('Authorization', `Bearer ${token}`);
  return authed.send(typeof body === 'string' ? body : JSON.stringify(body));
}

const audits = (id: string) =>
  db.auditLog.count({
    where: { merchant_id: shop, action: 'RAW_IMPORT_SUPERSEDED', entity_id: id },
  });

test('AC-IMP-01-13 a chain of corrected files gets revisions 2 and 3 with one audit row per link', async () => {
  const [a, b, c] = [await stored(), await stored(), await stored()];
  const before = await db.rawSourceFile.findMany({
    where: { id: { in: [a, b, c] } },
    orderBy: { id: 'asc' },
  });
  const first = await supersede(a, { replacement_raw_import_id: b }).expect(201);
  assert.deepEqual([first.body.data.revision, first.body.data.replayed], [2, false]);
  const second = await supersede(b, { replacement_raw_import_id: c }).expect(201);
  assert.equal(second.body.data.revision, 3);
  assert.equal(second.body.data.lineage.lineage_id, a);
  assert.equal(second.body.data.lineage.current_raw_import_id, c);
  assert.match(second.body.meta.correlation_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual([await audits(a), await audits(b)], [1, 1]);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { action: 'RAW_IMPORT_SUPERSEDED', entity_id: a },
  });
  assert.doesNotMatch(JSON.stringify(audit.new_value), /statement\.csv/);
  const after = await db.rawSourceFile.findMany({
    where: { id: { in: [a, b, c] } },
    orderBy: { id: 'asc' },
  });
  assert.deepEqual(after, before);
});

test('AC-IMP-01-14 replay and every refusal write nothing', async () => {
  const [a, b, c, d] = [await stored(), await stored(), await stored(), await stored()];
  const bank = await stored(accountant.token, 'BANK_STATEMENT');
  await supersede(a, { replacement_raw_import_id: b }).expect(201);
  const replay = await supersede(a, { replacement_raw_import_id: b }).expect(200);
  assert.equal(replay.body.data.replayed, true);
  const cases: [string, string, number, string][] = [
    [a, c, 409, 'RAW_IMPORT_ALREADY_SUPERSEDED'],
    [d, b, 409, 'RAW_IMPORT_ALREADY_IN_LINEAGE'],
    [b, a, 409, 'RAW_IMPORT_ALREADY_IN_LINEAGE'],
    [c, bank, 409, 'RAW_IMPORT_SOURCE_TYPE_MISMATCH'],
  ];
  for (const [id, replacement, status, code] of cases) {
    const res = await supersede(id, { replacement_raw_import_id: replacement }).expect(status);
    assert.equal(res.body.error.code, code);
  }
  const self = await supersede(c, { replacement_raw_import_id: c }).expect(400);
  assert.equal(self.body.error.fields[0].code, 'SAME_FILE');
  assert.equal(
    await db.rawSourceFileRevision.count({
      where: { raw_source_file_id: { in: [a, c, d, bank] } },
    }),
    0
  );
  assert.equal(await audits(a), 1);
});

test('AC-IMP-01-15 tenant, session, permission and body checks come in order and write nothing', async () => {
  const [a, b] = [await stored(), await stored()];
  const theirs = await stored(foreign.token);
  const body = { replacement_raw_import_id: b };
  assert.equal((await supersede(a, body, null).expect(401)).body.error.code, 'UNAUTHENTICATED');
  await supersede(a, '{"broken', warehouse.token).expect(403);
  await supersede(a, { replacement_raw_import_id: theirs }).expect(404);
  await supersede(theirs, body).expect(404);
  await supersede('%FF', body).expect(404);
  const malformed = await supersede(a, '{"broken').expect(400);
  assert.ok(malformed.body.meta.correlation_id);
  await supersede(a, { replacement_raw_import_id: b, note: '0912345678' }).expect(400);
  await supersede(a, { replacement_raw_import_id: 'x'.repeat(2000) }).expect(413);
  await supersede(a, body, accountant.token, 'text/plain').expect(400);
  assert.equal(
    await db.rawSourceFileRevision.count({ where: { supersedes_raw_source_file_id: a } }),
    0
  );
});

test('AC-IMP-01-16 each file reads the same lineage; a lone file is revision 1 and current', async () => {
  const [a, b, lone] = [await stored(), await stored(), await stored()];
  await supersede(a, { replacement_raw_import_id: b }).expect(201);
  const ra = await get(`/${a}/lineage`, accountant.token).expect(200);
  const rb = await get(`/${b}/lineage`, accountant.token).expect(200);
  assert.deepEqual([ra.body.data.revision, ra.body.data.is_current], [1, false]);
  assert.deepEqual([rb.body.data.revision, rb.body.data.is_current], [2, true]);
  assert.deepEqual(ra.body.data.lineage, rb.body.data.lineage);
  const single = await get(`/${lone}/lineage`, accountant.token).expect(200);
  assert.deepEqual([single.body.data.revision, single.body.data.is_current], [1, true]);
  await get(`/${a}/lineage`, foreign.token).expect(404);
  await get(`/${a}/lineage`, warehouse.token).expect(403);
  // A superseded file stays readable evidence.
  await get(`/${a}/content`, accountant.token).expect(200);
});

test('AC-IMP-01-17 links are append-only and cannot join tenants or source types', async () => {
  const [a, b] = [await stored(), await stored()];
  const theirs = await stored(foreign.token);
  const bank = await stored(accountant.token, 'BANK_STATEMENT');
  await supersede(a, { replacement_raw_import_id: b }).expect(201);
  await assert.rejects(
    db.$executeRaw`UPDATE raw_source_file_revisions SET revision = 5 WHERE raw_source_file_id = ${b}::uuid`
  );
  await assert.rejects(
    db.$executeRaw`DELETE FROM raw_source_file_revisions WHERE raw_source_file_id = ${b}::uuid`
  );
  assert.equal(await db.rawSourceFileRevision.count({ where: { raw_source_file_id: b } }), 1);
  for (const replacement of [theirs, bank]) {
    await assert.rejects(
      db.rawSourceFileRevision.create({
        data: {
          merchant_id: shop,
          source_type: 'CARRIER_STATEMENT',
          lineage_id: b,
          raw_source_file_id: replacement,
          supersedes_raw_source_file_id: b,
          revision: 3,
          linked_by_user_id: accountant.id,
        },
      })
    );
  }
  await db.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.raw(PURGE));
    await tx.$executeRaw`DELETE FROM raw_source_file_revisions WHERE raw_source_file_id = ${b}::uuid`;
  });
  assert.equal(await db.rawSourceFileRevision.count({ where: { raw_source_file_id: b } }), 0);
});
