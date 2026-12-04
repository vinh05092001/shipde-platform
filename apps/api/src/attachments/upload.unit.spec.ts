import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { body, png, checksum, fixture, UPLOAD_CORRELATION } from './upload.unit-support';

test('AC-COM-06-01 stores return PNG bytes, metadata and an upload audit', async () => {
  const f = fixture();
  const result = await f.upload();
  assert.ok(result.id);
  assert.equal(result.file_name, body.file_name);
  assert.equal(result.status, 'ACTIVE');
  assert.equal(result.checksum_sha256, checksum);
  assert.equal(result.entity_type, 'RETURN');
  assert.equal(result.entity_id, body.entity_id);
  assert.deepEqual(f.objects.get(result.storage_key), png);
  assert.deepEqual(f.counts(), [1, 1, 1, 1]);
  assert.equal(f.audits[0].action, 'ATTACHMENT_UPLOADED');
  assert.equal(f.audits[0].entity_id, result.id);
  assert.equal(f.audits[0].reason, `correlation_id:${UPLOAD_CORRELATION}`);
});
test('AC-COM-06-02 accepts a matching client checksum', async () => {
  const f = fixture();
  assert.equal((await f.upload({ ...body, checksum_sha256: checksum })).checksum_sha256, checksum);
  assert.deepEqual(f.counts(), [1, 1, 1, 1]);
});
test('AC-COM-06-03 rejects a mismatched checksum before writing', async () => {
  const f = fixture();
  await assert.rejects(
    f.upload({ ...body, checksum_sha256: '0'.repeat(64) }),
    (e) =>
      e instanceof CanonicalApiException && e.getStatus() === 400 && e.code === 'CHECKSUM_MISMATCH'
  );
  assert.deepEqual(f.counts(), [0, 0, 0, 0]);
});
test('AC-COM-06-24 storage failure returns 503 and leaves a recoverable intent', async () => {
  const f = fixture();
  f.storage.putObject = async () => {
    throw Error('storage timeout');
  };
  await assert.rejects(
    f.upload(),
    (e) =>
      e instanceof CanonicalApiException &&
      e.getStatus() === 503 &&
      e.code === 'STORAGE_UNAVAILABLE'
  );
  assert.deepEqual(f.counts(), [1, 0, 0, 0]);
  assert.equal(f.intents[0].status, 'ORPHANED');
});
test('AC-COM-06-24 an ambiguous commit reply keeps the committed object', async () => {
  const f = fixture();
  const commit = f.prisma.$transaction;
  f.prisma.$transaction = async (fn: any) => {
    await commit(fn);
    throw Error('commit reply lost');
  };
  await assert.rejects(
    f.upload(),
    (e) => e instanceof CanonicalApiException && e.getStatus() === 500 && e.code === 'UPLOAD_FAILED'
  );
  assert.deepEqual(f.counts(), [1, 1, 1, 1]);
  assert.equal(f.intents[0].status, 'DONE');
});
test('AC-COM-06-25 resolves a tenant warehouse code without a UUID predicate', async () => {
  const f = fixture();
  assert.equal((await f.upload({ ...body, warehouse_id: 'WH-HN' })).warehouse_id, 'warehouse');
});
test('AC-COM-06-01 writes only Attachment columns: the matched return ID never reaches Prisma', async () => {
  const f = fixture();
  const result = await f.upload();
  assert.deepEqual(f.counts(), [1, 1, 1, 1]);
  assert.deepEqual(
    Object.keys(f.createData[0]).sort(),
    [
      'checksum_sha256',
      'entity_id',
      'entity_type',
      'expires_at',
      'file_name',
      'file_size',
      'id',
      'merchant_id',
      'metadata',
      'mime_type',
      'retention_days',
      'status',
      'storage_bucket',
      'storage_key',
      'uploaded_by',
      'warehouse_id',
      'branch_id',
    ].sort()
  );
  assert.equal(f.createData[0].warehouse_id, 'warehouse');
  assert.equal(f.createData[0].branch_id, 'branch');
  assert.equal(result.entity_id, body.entity_id);
});
