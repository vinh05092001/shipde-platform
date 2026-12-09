import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import request from 'supertest';
import { narrowOwner } from '../../test-support/scoped-owner';
import { withUpload, checksum } from './upload.supertest-support';
import { jpeg, webp } from './format.unit-support';
import { receiptPdf } from './pdf-content.fixture';

type Server = Parameters<typeof request>[0];
const get = (server: Server, path: string, token: string) =>
  request(server)
    .get('/api/v1/attachments' + path)
    .set('Authorization', 'Bearer ' + token);
const binary = (res: request.Response, done: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => done(null, Buffer.concat(chunks)));
};

test('AC-COM-06-44 refuses an incomplete PDF before reservation and downloads passive return PDF bytes exactly', async () => {
  const bytes = receiptPdf('\r\n', true);
  const digest = createHash('sha256').update(bytes).digest('hex');
  await withUpload(
    process.env.DATABASE_URL,
    async ({ db, merchant, upload, server, token, secondToken }) => {
      const body = { file_name: 'return.pdf', mime_type: ' Application/PDF ' };
      const send = (content: Buffer, checksum?: string) =>
        upload(
          {
            ...body,
            content_base64: content.toString('base64'),
            ...(checksum && { checksum_sha256: checksum }),
          },
          undefined,
          'return-pdf-upload-key'
        );

      const failed = await send(bytes.subarray(0, -30)).expect(400);
      assert.equal(failed.body.error.code, 'INVALID_FILE_TYPE');
      assert.equal(failed.body.error.fields[0].code, 'PDF_UNINSPECTABLE');
      const where = { merchant_id: merchant };
      assert.equal(await db.attachment.count({ where }), 0);
      assert.equal(await db.attachmentOrphanCleanup.count({ where }), 0);

      const result = (await send(bytes, digest).expect(201)).body.data;
      assert.equal(result.mime_type, 'application/pdf');
      assert.equal(result.checksum_sha256, digest);
      assert.deepEqual((await send(bytes, digest).expect(201)).body.data, result);
      const path = `/${result.id}/download`;
      await get(server, path, secondToken).expect(404);
      const file = await get(server, path, token).buffer(true).parse(binary).expect(200);
      assert.equal(file.headers['content-type'], 'application/pdf');
      assert.match(file.headers['content-disposition'], /^attachment;/);
      assert.equal(file.headers['x-content-type-options'], 'nosniff');
      assert.equal(file.headers['x-checksum-sha256'], digest);
      assert.deepEqual(file.body, bytes);
    },
    bytes.length
  );
});

test('AC-COM-06-07/08/09/10/13/22 lists, reads and downloads return evidence in scope', async () => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ upload, server, token, db, merchant, user, returnId }) => {
      const row = (await upload().expect(201)).body.data;
      await db.attachment.create({
        data: {
          merchant_id: merchant,
          file_name: 'other.png',
          file_size: BigInt(1),
          mime_type: 'image/png',
          checksum_sha256: checksum,
          storage_key: 'unused',
          storage_bucket: 'unused',
          entity_type: 'RETURN',
          entity_id: returnId,
          warehouse_id: randomUUID(),
          uploaded_by: user,
        },
      });
      const list = (query: string) => get(server, '?entity_type=RETURN&' + query, token);
      const all = (await list(`entity_id=${returnId}&page=1&page_size=10`).expect(200)).body;
      assert.equal(all.meta.total, 2);
      assert.equal(all.data.length, 2);
      assert.ok(all.meta.correlation_id);
      const setScopes = (warehouse_scopes: string[], store_scopes = ['*']) =>
        db.user.update({
          where: { id: user, merchant_id: merchant },
          data: { warehouse_scopes, store_scopes },
        });
      // The system Owner is shop-wide; a full-permission custom role holds it to stored scopes.
      await narrowOwner(db, merchant, user);
      await setScopes([row.warehouse_id]);
      const scoped = (await list('page_size=10').expect(200)).body;
      assert.deepEqual(
        scoped.data.map((item: { id: string }) => item.id),
        [row.id]
      );
      const meta = (await get(server, '/' + row.id, token).expect(200)).body.data;
      assert.deepEqual(meta, row);
      assert.ok(!('storage_bucket' in meta));
      const file = await get(server, `/${row.id}/download`, token)
        .buffer(true)
        .parse(binary)
        .expect(200);
      assert.equal(file.headers['content-type'], 'image/png');
      assert.equal(
        file.headers['content-disposition'],
        `attachment; filename="return.png"; filename*=UTF-8''return.png`
      );
      assert.equal(file.headers['x-content-type-options'], 'nosniff');
      assert.equal(createHash('sha256').update(file.body).digest('hex'), checksum);
      const audits = await db.auditLog.findMany({
        where: { merchant_id: merchant, action: 'ATTACHMENT_ACCESSED' },
      });
      assert.equal(audits.length, 1);
      assert.equal(audits[0].entity_id, row.id);
      assert.equal(audits[0].user_id, user);
      assert.equal(audits[0].reason, 'correlation_id:' + file.headers['x-correlation-id']);
      assert.match(audits[0].ip_address ?? '', /^[0-9a-f]{16}$/);
      await setScopes([], []);
      assert.deepEqual((await list('').expect(200)).body.data, []);
    }
  );
});

test('AC-COM-06-11/12/14/23 denies other tenants, other warehouses and malformed ids', async () => {
  await withUpload(
    process.env.DATABASE_URL,
    async ({ upload, server, token, secondToken, db, merchant, user }) => {
      const row = (await upload().expect(201)).body.data;
      for (const path of ['', '/' + row.id, '/' + row.id + '/download'])
        await request(server)
          .get('/api/v1/attachments' + path)
          .expect(401);
      for (const path of [`/${row.id}`, `/${row.id}/download`])
        assert.equal(
          (await get(server, path, secondToken).expect(404)).body.error.code,
          'ATTACHMENT_NOT_FOUND'
        );
      assert.equal((await get(server, '', secondToken).expect(200)).body.meta.total, 0);
      for (const path of ['/not-a-uuid', '/not-a-uuid/download', '?page_size=0']) {
        const res = await get(server, path, token).expect(400);
        assert.equal(res.body.error.code, 'VALIDATION_ERROR');
        assert.ok(res.body.meta.correlation_id);
      }
      await narrowOwner(db, merchant, user);
      await db.user.update({
        where: { id: user, merchant_id: merchant },
        data: { warehouse_scopes: [randomUUID()] },
      });
      for (const path of [`/${row.id}`, `/${row.id}/download`])
        assert.equal(
          (await get(server, path, token).expect(403)).body.error.code,
          'SCOPE_FORBIDDEN'
        );
      const where = { merchant_id: merchant, action: 'ATTACHMENT_ACCESSED' };
      assert.equal(await db.auditLog.count({ where }), 0);
    }
  );
});

test('AC-COM-06-13 downloads the JPEG and WebP formats accepted by return uploads', async () => {
  await withUpload(process.env.DATABASE_URL, async ({ upload, server, token, db, merchant }) => {
    for (const [mime, name, bytes] of [
      ['image/jpeg', 'return.jpg', jpeg],
      ['image/webp', 'return.webp', webp()],
    ] as const) {
      const { body } = await upload({
        file_name: name,
        mime_type: mime,
        content_base64: bytes.toString('base64'),
      }).expect(201);
      const file = await get(server, '/' + body.data.id + '/download', token)
        .buffer(true)
        .parse(binary)
        .expect(200);
      assert.equal(file.headers['content-type'], mime);
      assert.deepEqual(file.body, bytes);
      assert.equal(
        await db.auditLog.count({
          where: { merchant_id: merchant, entity_id: body.data.id, action: 'ATTACHMENT_ACCESSED' },
        }),
        1
      );
    }
  });
});

test('AC-COM-06-24 a storage read failure returns 503 without bytes or an access audit', async (t) => {
  await withUpload(process.env.DATABASE_URL, async ({ upload, server, token, storage, db }) => {
    const row = (await upload().expect(201)).body.data;
    t.mock.method(storage, 'readPrivateObject', async () => {
      throw Error('fixture read failure');
    });
    const res = await get(server, `/${row.id}/download`, token).expect(503);
    assert.equal(res.body.error.code, 'STORAGE_UNAVAILABLE');
    assert.ok(!res.text.includes('fixture read failure'));
    const where = { merchant_id: row.merchant_id, action: 'ATTACHMENT_ACCESSED' };
    assert.equal(await db.auditLog.count({ where }), 0);
  });
});
