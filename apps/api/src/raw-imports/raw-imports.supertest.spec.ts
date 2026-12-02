import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { before, test } from 'node:test';
import { Prisma } from '@prisma/client';
import {
  PURGE,
  csv,
  db,
  get,
  maxBytes,
  other,
  session,
  shop,
  storage,
  upload,
  useRawImportsSuite,
} from './raw-imports.supertest-support';

useRawImportsSuite();

let accountant: Awaited<ReturnType<typeof session>>;
let owner: Awaited<ReturnType<typeof session>>;
let foreign: Awaited<ReturnType<typeof session>>;
before(async () => {
  accountant = await session('ACCOUNTANT');
  owner = await session('OWNER');
  foreign = await session('OWNER', other);
});

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const rows = () => db.rawSourceFile.count({ where: { merchant_id: shop } });
const audits = () =>
  db.auditLog.count({ where: { merchant_id: shop, action: 'RAW_IMPORT_UPLOADED' } });

test('AC-IMP-01-01 stores the exact bytes immutably with checksum, safe name and masked audit', async () => {
  const bytes = csv('a1');
  const res = await upload(accountant.token, bytes, {
    file_name: 'C:\\fakepath\\sao ke 0912345678.csv',
  }).expect(201);
  const item = res.body.data.raw_import;
  assert.equal(res.body.data.duplicate, false);
  assert.equal(item.sha256, sha(bytes));
  assert.equal(item.size_bytes, bytes.length);
  assert.equal(item.file_name, 'sao ke 0912345678.csv');
  assert.equal(item.content_type, 'text/csv');
  assert.equal(item.source_type, 'CARRIER_STATEMENT');
  assert.equal(item.uploaded_by_user_id, accountant.id);
  assert.ok(!Number.isNaN(Date.parse(item.created_at)));
  assert.equal(item.storage_path, undefined);
  const row = await db.rawSourceFile.findFirstOrThrow({
    where: { id: item.id, merchant_id: shop },
  });
  assert.ok(row.storage_path.endsWith(`/raw-imports/${shop}/CARRIER_STATEMENT/${sha(bytes)}.csv`));
  assert.deepEqual(await storage.getObject(row.storage_path), bytes);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_id: item.id },
  });
  assert.equal(audit.action, 'RAW_IMPORT_UPLOADED');
  assert.equal((audit.new_value as Record<string, unknown>).file_name, 'sao ke ****.csv');
  assert.doesNotMatch(JSON.stringify(audit), /0912345678/);
});

test('AC-IMP-01-02 a repeat upload returns the held record; another type is a new record', async () => {
  const bytes = csv('a2');
  const first = await upload(accountant.token, bytes, { file_name: 'first.csv' }).expect(201);
  const [count, audited] = [await rows(), await audits()];
  const again = await upload(owner.token, bytes, { file_name: 'renamed.csv' }).expect(200);
  assert.equal(again.body.data.duplicate, true);
  assert.equal(again.body.data.raw_import.id, first.body.data.raw_import.id);
  assert.equal(again.body.data.raw_import.file_name, 'first.csv');
  assert.equal(again.body.data.raw_import.uploaded_by_user_id, accountant.id);
  assert.equal(await rows(), count);
  assert.equal(await audits(), audited);
  const bank = await upload(owner.token, bytes, { source_type: 'BANK_STATEMENT' }).expect(201);
  assert.notEqual(bank.body.data.raw_import.id, first.body.data.raw_import.id);
  assert.equal(bank.body.data.raw_import.source_type, 'BANK_STATEMENT');
});

test('AC-IMP-01-03 lists and reads own records only; another tenant gets 404 and an empty list', async () => {
  const older = (await upload(owner.token, csv('a3-old')).expect(201)).body.data.raw_import;
  const newer = (await upload(owner.token, csv('a3-new')).expect(201)).body.data.raw_import;
  const page = await get('?limit=1', owner.token).expect(200);
  assert.equal(page.body.data.items.length, 1);
  assert.equal(page.body.data.items[0].id, newer.id);
  assert.equal(page.body.data.has_more, true);
  const next = await get('?limit=1&offset=1', owner.token).expect(200);
  assert.equal(next.body.data.items[0].id, older.id);
  const filtered = await get('?source_type=BANK_STATEMENT', owner.token).expect(200);
  assert.ok(filtered.body.data.items.every((i: any) => i.source_type === 'BANK_STATEMENT'));
  const detail = await get(`/${older.id}`, owner.token).expect(200);
  assert.deepEqual(detail.body.data.raw_import, older);
  const probe = await get(`/${older.id}`, foreign.token).expect(404);
  assert.equal(probe.body.error.code, 'RAW_IMPORT_NOT_FOUND');
  assert.ok(probe.body.meta.correlation_id);
  assert.deepEqual((await get('', foreign.token).expect(200)).body.data.items, []);
  assert.equal(
    (await get('/not-a-uuid', owner.token).expect(404)).body.error.code,
    'RAW_IMPORT_NOT_FOUND'
  );
  const bad = await get('?limit=500', owner.token).expect(400);
  assert.equal(bad.body.error.code, 'VALIDATION_ERROR');
});

test('AC-IMP-01-04 requires a session and the import permission on every route', async () => {
  const staff = await session('OPS_CSKH');
  const count = await rows();
  const id = randomUUID();
  for (const [token, status] of [
    [null, 401],
    [staff.token, 403],
  ] as const) {
    const correlation = randomUUID();
    for (const send of [
      () => upload(token, csv('a4'), {}, undefined, correlation),
      () => get('', token, correlation),
      () => get(`/${id}`, token, correlation),
    ]) {
      const res = await send().expect(status);
      assert.equal(res.body.meta.correlation_id, correlation);
      assert.equal(res.body.data, undefined);
    }
  }
  assert.equal(await rows(), count);
});

test('AC-IMP-01-05 rejects invalid uploads in the canonical envelope and stores nothing', async () => {
  const count = await rows();
  const cases: [Buffer, Record<string, string>, string, number, string][] = [
    [
      csv('a5'),
      { source_type: 'SOURCE_ORDER' },
      'application/octet-stream',
      400,
      'VALIDATION_ERROR',
    ],
    [csv('a5'), { file_name: '<>?' }, 'application/octet-stream', 400, 'VALIDATION_ERROR'],
    [csv('a5'), { file_name: 'payload.exe' }, 'application/octet-stream', 400, 'INVALID_FILE_TYPE'],
    [csv('a5'), { file_name: 'fake.xlsx' }, 'application/octet-stream', 400, 'INVALID_FILE_TYPE'],
    [Buffer.alloc(0), {}, 'application/octet-stream', 400, 'EMPTY_FILE'],
    [Buffer.from('{"a":1}'), {}, 'application/json', 415, 'UNSUPPORTED_MEDIA_TYPE'],
    [Buffer.alloc(maxBytes + 1, 0x61), {}, 'application/octet-stream', 413, 'FILE_TOO_LARGE'],
  ];
  for (const [body, query, type, status, code] of cases) {
    const correlation = randomUUID();
    const res = await upload(accountant.token, body, query, type, correlation).expect(status);
    assert.equal(res.body.error.code, code, `${JSON.stringify(query)} ${type}`);
    assert.equal(res.body.meta.correlation_id, correlation);
  }
  assert.equal(await rows(), count);
});

test('AC-IMP-01-06 the database rejects content updates and deletes without the purge flag', async () => {
  const id = (await upload(owner.token, csv('a6')).expect(201)).body.data.raw_import.id;
  const before = await db.rawSourceFile.findFirstOrThrow({ where: { id, merchant_id: shop } });
  await assert.rejects(
    db.$executeRaw`UPDATE raw_source_files SET sha256 = repeat('0', 64) WHERE id = ${id}::uuid`,
    /immutable/
  );
  await assert.rejects(
    db.$executeRaw`UPDATE raw_source_files SET file_name = 'x.csv' WHERE id = ${id}::uuid`,
    /immutable/
  );
  await assert.rejects(
    db.rawSourceFile.deleteMany({ where: { id, merchant_id: shop } }),
    /immutable/
  );
  assert.deepEqual(
    await db.rawSourceFile.findFirstOrThrow({ where: { id, merchant_id: shop } }),
    before
  );
  await db.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.raw(PURGE));
    assert.equal(
      (await tx.rawSourceFile.deleteMany({ where: { id, merchant_id: shop } })).count,
      1
    );
  });
  await storage.discardObject(before.storage_path);
});

test('AC-IMP-01-07 a storage failure commits nothing and answers a retryable 503', async (t) => {
  t.mock.method(storage, 'putObject', async () => {
    throw Error('fixture put failure');
  });
  const [count, audited] = [await rows(), await audits()];
  const res = await upload(owner.token, csv('a7')).expect(503);
  assert.equal(res.body.error.code, 'STORAGE_UNAVAILABLE');
  assert.equal(res.body.error.retryable, true);
  assert.ok(res.body.meta.correlation_id);
  assert.ok(!res.text.includes('fixture put failure'));
  assert.equal(await rows(), count);
  assert.equal(await audits(), audited);
});
