import assert from 'node:assert/strict';
import { test } from 'node:test';
import { narrowOwner } from '../../test-support/scoped-owner';
import { withUpload, checksum } from './upload.supertest-support';

test('AC-COM-06-01/02 uploads private PNG return evidence and verifies the supplied checksum', async () => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ upload, storage, db, merchant, returnId }) => {
      const send = () =>
        upload({ checksum_sha256: checksum }, undefined, 'return-upload-key').expect(201);
      const [response, replay] = await Promise.all([send(), send()]);
      assert.equal(response.body.success, true);
      const row = response.body.data;
      assert.ok(row.id);
      assert.equal(row.status, 'ACTIVE');
      assert.equal(row.file_name, 'return.png');
      assert.equal(row.checksum_sha256, checksum);
      assert.equal(row.entity_id, returnId);
      assert.equal(row.merchant_id, merchant);
      assert.equal(row.metadata.scan_status, 'HEURISTIC_PASSED');
      assert.equal(row.metadata.scan_clearance, false);
      assert.equal((await storage.headObject(row.storage_key)).exists, true);
      assert.deepEqual(replay.body.data, row);
      assert.equal(
        (await upload({ file_name: 'different.png' }, undefined, 'return-upload-key').expect(409))
          .body.error.code,
        'IDEMPOTENCY_CONFLICT'
      );
      const where = { merchant_id: merchant };
      assert.equal(await db.attachment.count({ where }), 1);
      assert.equal(await db.attachmentOrphanCleanup.count({ where }), 1);
      const audits = await db.auditLog.findMany({
        where: { ...where, action: 'ATTACHMENT_UPLOADED' },
      });
      assert.equal(audits.length, 1);
      assert.equal(audits[0].entity_id, row.id);
      assert.ok(!JSON.stringify(audits).includes(row.file_name));
    }
  );
});
test('AC-COM-06-25 isolates the return and enforces current actor scope before storage', async () => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ upload, db, merchant, user, secondToken }) => {
      assert.equal((await upload({}, secondToken).expect(400)).body.error.code, 'VALIDATION_ERROR');
      // The system Owner is shop-wide; a custom role holds the fixture Owner to stored scopes.
      await narrowOwner(db, merchant, user);
      await db.user.update({
        where: { id: user, merchant_id: merchant },
        data: { warehouse_scopes: [] },
      });
      assert.equal((await upload().expect(403)).body.error.code, 'SCOPE_FORBIDDEN');
      assert.equal(await db.attachmentOrphanCleanup.count({ where: { merchant_id: merchant } }), 0);
    }
  );
});
