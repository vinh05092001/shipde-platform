import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import request from 'supertest';
import { checksum, withUpload } from '../attachments/upload.supertest-support';

// CI copies .env.example and does not export DATABASE_URL; its PostgreSQL is the runner's own.
const databaseUrl =
  process.env.DATABASE_URL?.trim() ||
  (process.env.GITHUB_ACTIONS === 'true'
    ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
    : undefined);

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jExsAAAAASUVORK5CYII=';
const media = { file_name: 'damage.png', mime_type: 'image/png', content_base64: png };
const FIELDS = [
  'actor_user_id',
  'attachment_id',
  'checksum_sha256',
  'file_size',
  'id',
  'mime_type',
  'return_id',
  'server_captured_at',
  'waybill',
];

test('AC-RET-04-01/05 captures direct evidence over HTTP and PostgreSQL; rows are append-only', async () => {
  await withUpload(
    databaseUrl,
    async ({ db, storage, merchant, user, returnId, server, token }) => {
      const capture = (key: string) =>
        request(server)
          .post(`/api/v1/returns/${returnId}/direct-evidence`)
          .set('Authorization', `Bearer ${token}`)
          .set('Idempotency-Key', key)
          .send({ ...media, checksum_sha256: checksum });
      const before = Date.now();
      const res = await capture('ret04-key').expect(201);
      assert.equal(res.body.success, true);
      assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
      const data = res.body.data;
      assert.deepEqual(Object.keys(data).sort(), FIELDS);
      const record = await db.returnRecord.findUniqueOrThrow({ where: { id: returnId } });
      assert.equal(data.waybill, record.tracking_code);
      assert.equal(data.actor_user_id, user);
      assert.equal(data.checksum_sha256, checksum);
      assert.ok(Date.parse(data.server_captured_at) >= before - 5000);
      const attachment = await db.attachment.findFirstOrThrow({
        where: { id: data.attachment_id, merchant_id: merchant },
      });
      assert.equal(attachment.entity_id, returnId);
      assert.equal((await storage.headObject(attachment.storage_key)).exists, true);
      assert.deepEqual((await capture('ret04-key').expect(201)).body.data, data);
      assert.equal(await db.returnDirectEvidence.count({ where: { merchant_id: merchant } }), 1);
      const audits = await db.auditLog.count({
        where: { merchant_id: merchant, action: 'RETURN_EVIDENCE_CAPTURED', entity_id: returnId },
      });
      assert.equal(audits, 1);
      await assert.rejects(
        db.$executeRaw`UPDATE return_direct_evidence SET waybill = 'changed' WHERE id = ${data.id}::uuid`
      );
      // D5: evidence goes only with its merchant or return; its attachment cannot be deleted alone.
      await assert.rejects(db.attachment.delete({ where: { id: data.attachment_id } }));
      assert.equal(await db.returnDirectEvidence.count({ where: { id: data.id } }), 1);
    }
  );
});

test('AC-RET-04-03 another shop, an unknown return and no session store nothing', async () => {
  await withUpload(databaseUrl, async ({ db, merchant, returnId, server, secondToken }) => {
    const post = (id: string, token?: string) => {
      const req = request(server).post(`/api/v1/returns/${id}/direct-evidence`);
      if (token) req.set('Authorization', `Bearer ${token}`);
      return req.send(media);
    };
    const foreign = await post(returnId, secondToken).expect(404);
    assert.equal(foreign.body.error.code, 'RETURN_NOT_FOUND');
    assert.equal(
      (await post(randomUUID(), secondToken).expect(404)).body.error.code,
      'RETURN_NOT_FOUND'
    );
    await post(returnId).expect(401);
    assert.equal(await db.returnDirectEvidence.count({ where: { return_record_id: returnId } }), 0);
    assert.equal(await db.attachment.count({ where: { merchant_id: merchant } }), 0);
  });
});
