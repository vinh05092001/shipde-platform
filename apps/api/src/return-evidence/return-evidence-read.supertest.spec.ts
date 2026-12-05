import assert from 'node:assert/strict';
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
const media = { file_name: 'damage-secret.png', mime_type: 'image/png', content_base64: png };

test('AC-RET-04-09 lists captured evidence over HTTP and PostgreSQL with one access audit row', async () => {
  await withUpload(databaseUrl, async ({ db, merchant, returnId, server, token, secondToken }) => {
    const path = `/api/v1/returns/${returnId}/direct-evidence`;
    const captured = await request(server)
      .post(path)
      .set('Authorization', `Bearer ${token}`)
      .send({ ...media, checksum_sha256: checksum })
      .expect(201);
    const res = await request(server).get(path).set('Authorization', `Bearer ${token}`).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.deepEqual(res.body.data, [captured.body.data]);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.ok(!JSON.stringify(res.body).includes('damage-secret'));
    const audits = await db.auditLog.findMany({
      where: { merchant_id: merchant, action: 'RETURN_EVIDENCE_VIEWED', entity_id: returnId },
    });
    assert.equal(audits.length, 1);
    assert.deepEqual((audits[0].new_value as { evidence_ids: string[] }).evidence_ids, [
      captured.body.data.id,
    ]);
    const foreign = await request(server)
      .get(path)
      .set('Authorization', `Bearer ${secondToken}`)
      .expect(404);
    assert.equal(foreign.body.error.code, 'RETURN_NOT_FOUND');
    await request(server).get(path).expect(401);
    assert.equal(
      await db.auditLog.count({ where: { action: 'RETURN_EVIDENCE_VIEWED', entity_id: returnId } }),
      1
    );
  });
});
