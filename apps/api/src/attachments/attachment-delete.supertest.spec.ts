import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { test } from 'node:test';
import request from 'supertest';
import { AttachmentRetention } from './attachment-retention';
import { narrowOwner } from '../../test-support/scoped-owner';
import { withUpload } from './upload.supertest-support';

const remove = (server: Parameters<typeof request>[0], id: string, token: string) =>
  request(server)
    .delete('/api/v1/attachments/' + id)
    .set('Authorization', 'Bearer ' + token);

test('AC-15…18: only a confirmed, authorized return attachment can be deleted', async () => {
  await withUpload(process.env.DATABASE_URL, async (f) => {
    const parentReturn = await f.db.returnRecord.findFirstOrThrow({
      where: { id: f.returnId, merchant_id: f.merchant },
      select: { tracking_code: true },
    });
    const row = (await f.upload({ entity_id: parentReturn.tracking_code }).expect(201)).body.data;
    const where = { id: row.id, merchant_id: f.merchant };
    const audit = { merchant_id: f.merchant, entity_id: row.id, action: 'ATTACHMENT_DELETED' };
    const del = (token = f.token) => remove(f.server, row.id, token);
    const confirmed = { confirm: true };
    await request(f.server)
      .delete('/api/v1/attachments/' + row.id)
      .send(confirmed)
      .expect(401);
    for (const raw of ['{"confirm":false,"confirm":true}', '{']) {
      const invalid = await del().type('application/json').send(raw).expect(400);
      assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');
    }
    for (const body of [undefined, {}, { confirm: false }, { confirm: 'true' }]) {
      const reply = await del().send(body).expect(400);
      assert.equal(reply.body.error.code, 'CONFIRMATION_REQUIRED');
    }
    assert.equal(
      (await del(f.secondToken).send(confirmed).expect(404)).body.error.code,
      'ATTACHMENT_NOT_FOUND'
    );
    for (const id of ['invalid', '%FF']) {
      const badId = await remove(f.server, id, f.token).send(confirmed).expect(400);
      assert.equal(badId.body.error.code, 'VALIDATION_ERROR');
      assert.ok(badId.body.meta.correlation_id);
    }
    for (const bad of [
      { entity_type: 'CLAIM' },
      { entity_id: randomUUID() },
      { storage_key: 'other/object' },
      { storage_bucket: 'other-bucket' },
    ]) {
      await f.db.attachment.update({ where, data: bad });
      assert.equal(
        (await del().send(confirmed).expect(404)).body.error.code,
        'ATTACHMENT_NOT_FOUND'
      );
      await f.db.attachment.update({
        where,
        data: {
          entity_type: 'RETURN',
          entity_id: row.entity_id,
          storage_key: row.storage_key,
          storage_bucket: new URL(f.storage.objectPath(row.storage_key)).hostname,
        },
      });
    }
    const user = { id: f.user, merchant_id: f.merchant };
    const role = await f.db.role.create({
      data: { merchant_id: f.merchant, name: 'No evidence permissions' },
    });
    await f.db.user.update({ where: user, data: { custom_role_id: role.id } });
    assert.equal((await del().send(confirmed).expect(403)).body.error.code, 'FORBIDDEN');
    // The system Owner is shop-wide; a full-permission custom role holds it to stored scopes.
    await narrowOwner(f.db, f.merchant, f.user);
    await f.db.user.update({ where: user, data: { warehouse_scopes: [randomUUID()] } });
    assert.equal((await del().send(confirmed).expect(403)).body.error.code, 'SCOPE_FORBIDDEN');
    await f.db.user.update({ where: user, data: { warehouse_scopes: [row.warehouse_id] } });
    const parent = { id: f.returnId, merchant_id: f.merchant };
    await f.db.returnRecord.update({ where: parent, data: { return_warehouse_id: randomUUID() } });
    assert.equal((await del().send(confirmed).expect(403)).body.error.code, 'SCOPE_FORBIDDEN');
    await f.db.returnRecord.update({
      where: parent,
      data: { return_warehouse_id: row.warehouse_id },
    });
    assert.equal((await f.db.attachment.findFirstOrThrow({ where })).status, 'ACTIVE');
    assert.equal((await f.storage.headObject(row.storage_key)).exists, true);
    assert.equal(await f.db.auditLog.count({ where: audit }), 0);

    const correlation = randomUUID();
    const success = await del().set('x-correlation-id', correlation).send(confirmed).expect(200);
    assert.deepEqual(success.body, {
      success: true,
      data: { id: row.id, status: 'DELETED' },
      meta: { correlation_id: correlation },
    });
    await del().send(confirmed).expect(404);
    const deleted = await f.db.attachment.findFirstOrThrow({ where });
    assert.equal(deleted.status, 'DELETED');
    assert.ok(deleted.deleted_at);
    assert.equal((await f.storage.headObject(row.storage_key)).exists, false);
    const events = await f.db.auditLog.findMany({ where: audit });
    assert.equal(events.length, 1);
    assert.equal(events[0].user_id, f.user);
    assert.equal(events[0].actor, f.user);
    assert.equal(events[0].reason, 'correlation_id:' + correlation);
    assert.match(events[0].ip_address ?? '', /^[0-9a-f]{16}$/);
    assert.doesNotMatch(JSON.stringify(events), /return\.png|merchants\//);
  });
});

test('AC-22/24: a failed delete stays fenced until recovery and keeps its confirming actor', async () => {
  await withUpload(process.env.DATABASE_URL, async (f) => {
    const row = (await f.upload().expect(201)).body.data;
    const where = { merchant_id: f.merchant, id: row.id };
    const audit = { merchant_id: f.merchant, entity_id: row.id, action: 'ATTACHMENT_DELETED' };
    const correlation = randomUUID();
    const del = () =>
      remove(f.server, row.id, f.token)
        .set('x-correlation-id', correlation)
        .send({ confirm: true });
    const original = f.storage.deleteObject;
    let storageCalls = 0;
    f.storage.deleteObject = async () => {
      storageCalls++;
      throw Error('fixture storage failure');
    };
    try {
      const failure = await del().expect(503);
      assert.equal(failure.body.error.code, 'STORAGE_UNAVAILABLE');
      assert.equal(failure.body.error.retryable, true);
      assert.ok(!failure.text.includes('fixture storage failure'));
      assert.equal((await del().expect(409)).body.error.code, 'ATTACHMENT_DELETE_PENDING');
      assert.equal(storageCalls, 1);
    } finally {
      f.storage.deleteObject = original;
    }
    const pending = await f.db.attachment.findFirstOrThrow({ where });
    assert.equal(pending.status, 'PURGING');
    assert.equal(pending.deleted_at, null);
    assert.equal(await f.db.auditLog.count({ where: audit }), 0);
    const job = new AttachmentRetention(f.db, f.storage);
    assert.deepEqual((await job.run({ merchantId: f.merchant })).results, []);
    await f.db
      .$executeRaw`UPDATE attachments SET updated_at = updated_at - INTERVAL '31 minutes' WHERE merchant_id = ${f.merchant}::uuid AND id = ${row.id}::uuid`;
    assert.deepEqual((await job.run({ merchantId: f.merchant })).succeeded_ids, [row.id]);
    assert.equal((await f.storage.headObject(row.storage_key)).exists, false);
    const [event] = await f.db.auditLog.findMany({ where: audit });
    assert.equal(event.actor, f.user);
    assert.equal(event.reason, 'correlation_id:' + correlation);
    assert.match(event.ip_address ?? '', /^[0-9a-f]{16}$/);
    await del().expect(404);
    assert.equal(await f.db.auditLog.count({ where: audit }), 1);
  });
});

test('concurrent requests and retention cannot settle the same claim twice', async () => {
  await withUpload(process.env.DATABASE_URL, async (f) => {
    const row = (await f.upload().expect(201)).body.data;
    await f.db.attachment.update({
      where: { id: row.id, merchant_id: f.merchant },
      data: { expires_at: new Date(0) },
    });
    const del = () => remove(f.server, row.id, f.token).send({ confirm: true });
    const job = new AttachmentRetention(f.db, f.storage);
    const signals = new EventEmitter();
    const entered = once(signals, 'entered');
    const release = once(signals, 'release');
    const original = f.storage.deleteObject;
    let calls = 0;
    f.storage.deleteObject = async function (key) {
      calls++;
      signals.emit('entered');
      await release;
      await original.call(this, key);
    };
    const first = del().then((res) => res);
    try {
      await Promise.race([
        entered,
        first.then(() => {
          throw Error('request ended before storage');
        }),
      ]);
      await del().expect(409);
      assert.equal(calls, 1);
      assert.deepEqual((await job.run({ merchantId: f.merchant })).results, []);
      // A slow original caller returns after the lease expired and another worker settled.
      await f.db
        .$executeRaw`UPDATE attachments SET updated_at = updated_at - INTERVAL '31 minutes' WHERE merchant_id = ${f.merchant}::uuid AND id = ${row.id}::uuid`;
      assert.deepEqual((await job.run({ merchantId: f.merchant })).succeeded_ids, [row.id]);
    } finally {
      signals.emit('release');
      f.storage.deleteObject = original;
    }
    assert.equal((await first).status, 409);
    const where = { merchant_id: f.merchant, entity_id: row.id, action: 'ATTACHMENT_DELETED' };
    assert.equal(await f.db.auditLog.count({ where }), 1);
    await del().expect(404);
  });
});
