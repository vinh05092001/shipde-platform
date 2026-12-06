import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { withUpload } from './upload.supertest-support';

test('AC-COM-06-46 makes quarantined return evidence visible but unavailable for download', async () => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ db, upload, storage, merchant, user, server, token, secondToken }) => {
      const row = (await upload().expect(201)).body.data;
      const path = '/api/v1/attachments/' + row.id;
      const quarantine = (body: Record<string, unknown>, bearer = token) =>
        request(server)
          .post(path + '/quarantine')
          .set('Authorization', 'Bearer ' + bearer)
          .send(body);

      await quarantine({ confirm: false }).expect(400);
      await quarantine({ confirm: true, extra: true }).expect(400);
      await quarantine({ confirm: true }, secondToken).expect(404);
      const response = await quarantine({ confirm: true }).expect(200);
      assert.equal(response.body.data.id, row.id);
      assert.equal(response.body.data.metadata.scan_status, 'QUARANTINED');
      await quarantine({ confirm: true }).expect(200);
      assert.equal((await storage.headObject(row.storage_key)).exists, true);
      const access = (suffix = '') =>
        request(server)
          .get(path + suffix)
          .set('Authorization', 'Bearer ' + token);
      assert.equal((await access().expect(200)).body.data.metadata.scan_status, 'QUARANTINED');
      assert.equal(
        (await access('/download').expect(409)).body.error.code,
        'ATTACHMENT_NOT_CLEARED'
      );
      const actor = { id: user, merchant_id: merchant };
      const role = await db.role.create({
        data: { merchant_id: merchant, name: 'No evidence permissions' },
      });
      await db.user.update({ where: actor, data: { custom_role_id: role.id } });
      try {
        const denied = await quarantine({ confirm: true }).expect(403);
        assert.equal(denied.body.error.code, 'FORBIDDEN');
        const downloadDenied = await access('/download').expect(403);
        assert.equal(downloadDenied.body.error.code, 'FORBIDDEN');
      } finally {
        await db.user.update({ where: actor, data: { custom_role_id: null } });
      }
      const where = { merchant_id: merchant, entity_id: row.id };
      assert.equal(
        await db.auditLog.count({ where: { ...where, action: 'ATTACHMENT_ACCESSED' } }),
        0
      );
      const audits = await db.auditLog.findMany({
        where: { ...where, action: 'ATTACHMENT_QUARANTINED' },
      });
      assert.equal(audits.length, 1);
      assert.equal(JSON.stringify(audits).includes(row.file_name), false);
      await request(server)
        .delete(path)
        .set('Authorization', 'Bearer ' + token)
        .send({ confirm: true })
        .expect(200);
      assert.equal((await storage.headObject(row.storage_key)).exists, false);
    }
  );
});

test('AC-COM-06-46 blocks a download paused in storage when quarantine commits first', async () => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ db, upload, storage, merchant, server, token }) => {
      const row = (await upload().expect(201)).body.data;
      const path = '/api/v1/attachments/' + row.id;
      const http = request(server);
      const originalRead = storage.readPrivateObject.bind(storage);
      let markEntered!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => {
        markEntered = resolve;
      });
      const resume = new Promise<void>((resolve) => {
        release = resolve;
      });
      storage.readPrivateObject = async (...args) => {
        markEntered();
        await resume;
        return originalRead(...args);
      };
      const download = http
        .get(path + '/download')
        .set('Authorization', 'Bearer ' + token)
        .then((response) => response);
      try {
        await Promise.race([
          entered,
          download.then(() => {
            throw Error('Download ended before the storage check.');
          }),
        ]);
        await http
          .post(path + '/quarantine')
          .set('Authorization', 'Bearer ' + token)
          .send({ confirm: true })
          .expect(200);
      } finally {
        release();
        await download;
      }
      const response = await download;
      assert.equal(response.status, 409);
      assert.equal(response.body.error.code, 'ATTACHMENT_NOT_CLEARED');
      assert.equal(
        await db.auditLog.count({
          where: { merchant_id: merchant, entity_id: row.id, action: 'ATTACHMENT_ACCESSED' },
        }),
        0
      );
    }
  );
});
