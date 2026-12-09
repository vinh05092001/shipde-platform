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

test('P1-3 SOURCE_ORDER files need order:view + pii:unmask to read and order:view_create to store', async () => {
  const owner = await session('OWNER');
  // A FINANCE user holds a shop custom role (as FEAT-ORG-01 provisions it): the import permission
  // and order:view, but no pii:unmask (rbac.constants FINANCE template).
  const finance = await session('ACCOUNTANT');
  const codes = ['reconciliation:import_settlement_bank', 'order:view'];
  const perms = await db.permission.findMany({ where: { code: { in: codes } } });
  assert.equal(perms.length, codes.length);
  const financeRole = await db.role.create({
    data: {
      merchant_id: shop,
      name: 'Finance P1-3',
      name_lower: 'finance p1-3',
      permissions: { create: perms.map((p) => ({ permission_id: p.id })) },
    },
  });
  await db.user.update({ where: { id: finance.id }, data: { custom_role_id: financeRole.id } });
  const [a, b] = [
    await stored(owner.token, 'SOURCE_ORDER'),
    await stored(owner.token, 'SOURCE_ORDER'),
  ];
  const carrierFile = await stored(finance.token);

  // ACCOUNTANT holds the import permission but not order:view_create.
  const refused = await upload(accountant.token, csv('p13'), { source_type: 'SOURCE_ORDER' });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error.code, 'FORBIDDEN');
  assert.equal(
    (await supersede(a, { replacement_raw_import_id: b }).expect(403)).body.error.code,
    'FORBIDDEN'
  );

  // FINANCE: import permission + order:view, no pii:unmask -> order files do not exist.
  const listed = (await get('?limit=100', finance.token).expect(200)).body.data.items;
  assert.ok(listed.some((i: any) => i.id === carrierFile));
  assert.ok(listed.every((i: any) => i.source_type !== 'SOURCE_ORDER'));
  const filtered = await get('?source_type=SOURCE_ORDER', finance.token).expect(200);
  assert.deepEqual(filtered.body.data, { items: [], has_more: false });
  for (const path of [`/${a}`, `/${a}/lineage`, `/${a}/content`]) {
    const res = await get(path, finance.token).expect(404);
    assert.equal(res.body.error.code, 'RAW_IMPORT_NOT_FOUND', path);
  }
  const hidden = await supersede(a, { replacement_raw_import_id: b }, finance.token).expect(404);
  assert.equal(hidden.body.error.code, 'RAW_IMPORT_NOT_FOUND');
  assert.equal(await audits(a), 0);
  const downloads = await db.auditLog.count({
    where: { merchant_id: shop, action: 'RAW_IMPORT_DOWNLOADED', entity_id: a },
  });
  assert.equal(downloads, 0);

  // ACCOUNTANT (order:view + pii:unmask) reads them; OWNER may supersede.
  assert.ok(
    (await get('?source_type=SOURCE_ORDER', accountant.token).expect(200)).body.data.items.some(
      (i: any) => i.id === a
    )
  );
  await get(`/${a}/content`, accountant.token).expect(200);
  await supersede(a, { replacement_raw_import_id: b }, owner.token).expect(201);
});
