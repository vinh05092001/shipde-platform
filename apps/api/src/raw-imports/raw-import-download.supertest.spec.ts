import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import request from 'supertest';
import {
  app,
  csv,
  db,
  get,
  session,
  shop,
  other,
  storage,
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

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const audits = (action: string, id: string) =>
  db.auditLog.count({ where: { merchant_id: shop, action, entity_id: id } });

async function stored(bytes: Buffer, fileName = 'sao kê 0912345678.csv') {
  const res = await upload(accountant.token, bytes, { file_name: fileName }).expect(201);
  return res.body.data.raw_import as { id: string; sha256: string; file_name: string };
}

test('AC-IMP-01-09 downloads the exact bytes with checksum headers, no ETag, and one audit row', async () => {
  const bytes = csv('d9');
  const item = await stored(bytes);
  const res = await get(`/${item.id}/content`, accountant.token).expect(200);
  assert.deepEqual(Buffer.from(res.text), bytes);
  assert.equal(res.headers['content-type'], 'text/csv');
  assert.equal(res.headers['content-length'], String(bytes.length));
  assert.equal(res.headers['x-raw-import-sha256'], sha(bytes));
  assert.equal(
    res.headers['repr-digest'],
    `sha-256=:${createHash('sha256').update(bytes).digest('base64')}:`
  );
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers.etag, undefined);
  assert.match(
    res.headers['content-disposition'],
    /^attachment; filename="sao ke 0912345678\.csv"/
  );
  assert.match(res.headers['content-disposition'], /filename\*=UTF-8''sao%20k%C3%AA%20/);
  assert.equal(await audits('RAW_IMPORT_DOWNLOADED', item.id), 1);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, action: 'RAW_IMPORT_DOWNLOADED', entity_id: item.id },
  });
  assert.equal(audit.user_id, accountant.id);
  assert.doesNotMatch(JSON.stringify(audit), /0912345678/);
});

test('AC-IMP-01-10 a tampered stored object is refused with 500 and audited, never sent', async () => {
  const bytes = csv('d10');
  const item = await stored(bytes, 'tamper.csv');
  const row = await db.rawSourceFile.findFirstOrThrow({
    where: { id: item.id, merchant_id: shop },
  });
  const key = row.storage_path.replace(/^s3:\/\/[^/]+\//, '');
  const forged = Buffer.from(bytes.toString().replace('150000', '950000'));
  await storage.putObject(key, forged, 'text/csv');
  const res = await get(`/${item.id}/content`, accountant.token).expect(500);
  assert.equal(res.body.error.code, 'RAW_IMPORT_INTEGRITY_FAILED');
  assert.equal(res.body.error.retryable, false);
  assert.ok(res.body.meta.correlation_id);
  assert.ok(!res.text.includes('950000'));
  assert.equal(await audits('RAW_IMPORT_DOWNLOADED', item.id), 0);
  const failure = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, action: 'RAW_IMPORT_INTEGRITY_FAILED', entity_id: item.id },
  });
  const value = failure.new_value as Record<string, unknown>;
  assert.equal(value.reason, 'CHECKSUM_MISMATCH');
  assert.equal(value.expected_sha256, sha(bytes));
  assert.equal(value.observed_sha256, sha(forged));
});

test('AC-IMP-01-11 another tenant, malformed and undecodable ids get the same canonical 404', async () => {
  const item = await stored(csv('d11'), 'foreign.csv');
  for (const path of [`/${item.id}/content`, `/${randomUUID()}/content`, '/nope/content']) {
    const res = await get(path, foreign.token).expect(404);
    assert.equal(res.body.error.code, 'RAW_IMPORT_NOT_FOUND');
    assert.ok(res.body.meta.correlation_id);
  }
  const bad = await get('/%FF/content', accountant.token).expect(404);
  assert.equal(bad.body.error.code, 'RAW_IMPORT_NOT_FOUND');
  assert.equal(await audits('RAW_IMPORT_DOWNLOADED', item.id), 0);
});

test('AC-IMP-01-12 no session gets 401, a role without the permission 403, before the id', async () => {
  const item = await stored(csv('d12'), 'denied.csv');
  const anon = await get(`/${item.id}/content`, null).expect(401);
  assert.ok(anon.body.meta.correlation_id);
  for (const path of [`/${item.id}/content`, '/%FF/content']) {
    const res = await get(path, warehouse.token).expect(403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
    assert.ok(res.body.meta.correlation_id);
  }
  // A body on the read is drained unread: the canonical outcome, not a parser error page.
  const withBody = await request(app.getHttpServer())
    .get(`/api/v1/raw-imports/${item.id}/content`)
    .set('Authorization', `Bearer ${accountant.token}`)
    .set('Content-Type', 'application/json')
    .send('{"broken":');
  assert.equal(withBody.status, 200);
  assert.equal(await audits('RAW_IMPORT_DOWNLOADED', item.id), 1);
});
