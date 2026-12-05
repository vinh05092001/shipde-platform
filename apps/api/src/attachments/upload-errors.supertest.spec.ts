import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { withUpload } from './upload.supertest-support';

test('AC-COM-06-03..06 rejects invalid uploads before reserving storage', async () => {
  await withUpload(process.env.DATABASE_URL, async ({ upload, db, merchant }) => {
    for (const [change, code] of [
      [{ checksum_sha256: '0'.repeat(64) }, 'CHECKSUM_MISMATCH'],
      [{ file_name: 'payload.exe' }, 'INVALID_FILE_TYPE'],
      // Over 100 KB of JSON: the body parser must hand it to the size check (AC-05).
      [{ content_base64: Buffer.alloc(80 * 1024).toString('base64') }, 'FILE_TOO_LARGE'],
      [{ content_base64: '' }, 'EMPTY_FILE'],
      [{ entity_type: 'CLAIM' }, 'VALIDATION_ERROR'],
    ] as const)
      assert.equal((await upload(change).expect(400)).body.error.code, code);
    assert.equal(await db.attachment.count({ where: { merchant_id: merchant } }), 0);
    assert.equal(await db.attachmentOrphanCleanup.count({ where: { merchant_id: merchant } }), 0);
  });
});
test('AC-COM-06-24 reports an ambiguous storage failure without publishing an attachment', async (t) => {
  await withUpload(process.env.DATABASE_URL, async ({ upload, db, merchant, storage }) => {
    t.mock.method(storage, 'putObject', async () => {
      throw Error('fixture put failure');
    });
    const res = await upload().expect(503);
    assert.equal(res.body.error.code, 'STORAGE_UNAVAILABLE');
    assert.ok(!res.text.includes('fixture put failure'));
    assert.equal(await db.attachment.count({ where: { merchant_id: merchant } }), 0);
    assert.equal(
      await db.attachmentOrphanCleanup.count({
        where: { merchant_id: merchant, status: 'ORPHANED' },
      }),
      1
    );
  });
});

test('AC-COM-06-05 a body-parser rejection still carries CORS headers for the web origin', async () => {
  await withUpload(process.env.DATABASE_URL, async ({ server, origin }) => {
    const res = await request(server)
      .post('/api/v1/attachments/upload')
      .set('Origin', origin)
      .set('Content-Type', 'application/json')
      .send('{"truncated":');
    assert.equal(res.status, 400);
    assert.equal(res.headers['access-control-allow-origin'], origin);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  });
});
