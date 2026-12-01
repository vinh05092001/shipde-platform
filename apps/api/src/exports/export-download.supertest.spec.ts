import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { exportHttpFixture } from './export-http.support';

test('AC-COM-05-01 POST returns 201 with a persisted completed users CSV job', async (t) => {
  const { tenant, prisma } = await exportHttpFixture(t);
  const owner = await tenant();
  const {
    body: { data },
  } = await owner.create().expect(201);
  assert.equal(data.resource, 'users');
  assert.equal(data.format, 'csv');
  assert.equal(data.status, 'completed');
  assert.ok(data.checksum_sha256);
  assert.equal(data.total_rows, 1);
  assert.equal(data.metadata.total_rows, 1);
  const saved = await prisma.exportJob.findFirstOrThrow({
    where: { id: data.id, merchant_id: owner.merchantId },
  });
  assert.deepEqual(data.row_results, saved.row_results);
  assert.equal((await owner.get(data.id).expect(200)).body.data.id, data.id);
});
test('AC-COM-05-08 download headers describe the actual attachment', async (t) => {
  const owner = await (await exportHttpFixture(t)).tenant();
  const {
    body: { data },
  } = await owner.create().expect(201);
  const res = await owner.get(data.id + '/download').expect(200);
  assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
  assert.equal(res.headers['content-disposition'], 'attachment; filename="' + data.file_name + '"');
  assert.equal(
    res.headers['x-export-checksum'],
    createHash('sha256').update(res.text).digest('hex')
  );
  assert.equal(Number(res.headers['content-length']), Buffer.byteLength(res.text));
});
test('AC-COM-05-09 both nonterminal states reject download', async (t) => {
  const { tenant, prisma } = await exportHttpFixture(t);
  const owner = await tenant();
  for (const status of ['pending', 'processing']) {
    const job = await prisma.exportJob.create({
      data: {
        merchant_id: owner.merchantId,
        user_id: owner.userId,
        resource: 'users',
        format: 'csv',
        status,
        filters: { __unmasked_pii: false },
      },
    });
    const res = await owner.get(job.id + '/download').expect(409);
    assert.equal(res.body.error.code, 'EXPORT_NOT_READY');
    assert.match(res.body.error.message, /thử lại/);
  }
});
