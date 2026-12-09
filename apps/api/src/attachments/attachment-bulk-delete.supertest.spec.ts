import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import request from 'supertest';
import { AttachmentRetention } from './attachment-retention';
import { narrowOwner } from '../../test-support/scoped-owner';
import { withUpload } from './upload.supertest-support';

const bulk = (server: Parameters<typeof request>[0], token: string) =>
  request(server)
    .post('/api/v1/attachments/bulk-delete')
    .set('Authorization', 'Bearer ' + token);

test('AC-20: a confirmed batch reports each scoped deletion and failure in input order', async () => {
  await withUpload(process.env.DATABASE_URL, async (f) => {
    const outside = (await f.upload().expect(201)).body.data;
    const valid = (await f.upload().expect(201)).body.data;
    const missing = randomUUID();
    const outsideWhere = { id: outside.id, merchant_id: f.merchant };
    await f.db.attachment.update({ where: outsideWhere, data: { warehouse_id: randomUUID() } });
    // The system Owner is shop-wide; a full-permission custom role holds it to stored scopes.
    await narrowOwner(f.db, f.merchant, f.user);
    await f.db.user.update({
      where: { id: f.user, merchant_id: f.merchant },
      data: { warehouse_scopes: [valid.warehouse_id] },
    });

    const ids = [outside.id, 'invalid-id', valid.id, missing];
    const reply = await bulk(f.server, f.token).send({ confirm: true, ids }).expect(200);
    assert.deepEqual(reply.body.data, {
      succeeded_ids: [valid.id],
      failed_ids: [outside.id, 'invalid-id', missing],
      results: [
        { id: outside.id, status: 'FAILED', error_code: 'SCOPE_FORBIDDEN', retryable: false },
        { id: 'invalid-id', status: 'FAILED', error_code: 'VALIDATION_ERROR', retryable: false },
        { id: valid.id, status: 'DELETED' },
        { id: missing, status: 'FAILED', error_code: 'ATTACHMENT_NOT_FOUND', retryable: false },
      ],
    });
    assert.equal(
      (await f.db.attachment.findFirstOrThrow({ where: outsideWhere })).status,
      'ACTIVE'
    );
    assert.equal((await f.storage.headObject(outside.storage_key)).exists, true);
    assert.equal((await f.storage.headObject(valid.storage_key)).exists, false);
    assert.equal(
      await f.db.auditLog.count({
        where: {
          merchant_id: f.merchant,
          user_id: f.user,
          entity_id: valid.id,
          action: 'ATTACHMENT_DELETED',
        },
      }),
      1
    );
  });
});

test('AC-21: malformed or unconfirmed batches mutate nothing', async () => {
  await withUpload(process.env.DATABASE_URL, async (f) => {
    const row = (await f.upload().expect(201)).body.data;
    const ids = [row.id];
    for (const body of [{ ids }, { ids, confirm: 'true' }, { ids, confirm: false }]) {
      const reply = await bulk(f.server, f.token).send(body).expect(400);
      assert.equal(reply.body.error.code, 'CONFIRMATION_REQUIRED');
    }
    for (const invalidIds of [
      [],
      [row.id, row.id.toUpperCase()],
      Array.from({ length: 101 }, () => randomUUID()),
    ]) {
      const reply = await bulk(f.server, f.token)
        .send({ ids: invalidIds, confirm: true })
        .expect(400);
      assert.equal(reply.body.error.code, 'VALIDATION_ERROR');
    }
    const duplicate = await bulk(f.server, f.token)
      .type('application/json')
      .send(`{"ids":["${row.id}"],"confirm":false,"confirm":true}`)
      .expect(400);
    assert.equal(duplicate.body.error.code, 'VALIDATION_ERROR');
    const where = { id: row.id, merchant_id: f.merchant };
    assert.equal((await f.db.attachment.findFirstOrThrow({ where })).status, 'ACTIVE');
    assert.equal((await f.storage.headObject(row.storage_key)).exists, true);
    assert.equal(
      await f.db.auditLog.count({
        where: {
          merchant_id: f.merchant,
          entity_id: row.id,
          action: 'ATTACHMENT_DELETE_CONFIRMED',
        },
      }),
      0
    );
  });
});

test('AC-18/20/21/22/25: enforces auth, live RBAC, parent scope, tenant isolation, entity type, audit hygiene and body bounds', async () => {
  await withUpload(process.env.DATABASE_URL, async (f) => {
    const parentReturn = await f.db.returnRecord.findFirstOrThrow({
      where: { id: f.returnId, merchant_id: f.merchant },
      select: { tracking_code: true, return_warehouse_id: true, shipment_id: true },
    });
    const valid = (await f.upload({ entity_id: parentReturn.tracking_code }).expect(201)).body.data;
    const claimRow = (await f.upload().expect(201)).body.data;
    await f.db.attachment.update({
      where: { id: claimRow.id, merchant_id: f.merchant },
      data: { entity_type: 'CLAIM' },
    });

    // Unauthenticated request is rejected before body reading.
    await request(f.server)
      .post('/api/v1/attachments/bulk-delete')
      .send({ confirm: true, ids: [valid.id] })
      .expect(401);

    // Role without return-evidence permission is rejected with 403 FORBIDDEN.
    const role = await f.db.role.create({
      data: { merchant_id: f.merchant, name: 'No bulk evidence permissions' },
    });
    await f.db.user.update({
      where: { id: f.user, merchant_id: f.merchant },
      data: { custom_role_id: role.id },
    });
    assert.equal(
      (
        await bulk(f.server, f.token)
          .send({ confirm: true, ids: [valid.id] })
          .expect(403)
      ).body.error.code,
      'FORBIDDEN'
    );
    await f.db.user.update({
      where: { id: f.user, merchant_id: f.merchant },
      data: { custom_role_id: null },
    });

    // Request-level body limits, extra fields, non-string IDs and malformed/duplicate JSON keys.
    for (const raw of ['{', `{"ids":["${valid.id}"],"ids":["${randomUUID()}"],"confirm":true}`]) {
      const badJson = await bulk(f.server, f.token).type('application/json').send(raw).expect(400);
      assert.equal(badJson.body.error.code, 'VALIDATION_ERROR');
      assert.ok(badJson.body.meta.correlation_id);
    }
    for (const body of [
      { confirm: true, ids: [valid.id], merchant_id: f.merchant },
      { confirm: true, ids: [123] },
    ]) {
      assert.equal(
        (await bulk(f.server, f.token).send(body).expect(400)).body.error.code,
        'VALIDATION_ERROR'
      );
    }
    const tooLarge = await bulk(f.server, f.token)
      .send({ confirm: true, ids: ['a'.repeat(17 * 1024)] })
      .expect(413);
    assert.equal(tooLarge.body.error.code, 'PAYLOAD_TOO_LARGE');
    assert.ok(tooLarge.body.meta.correlation_id);

    // Cross-tenant attempt gets per-item ATTACHMENT_NOT_FOUND and leaves owner's row/object intact.
    const crossTenant = await bulk(f.server, f.secondToken)
      .send({ confirm: true, ids: [valid.id] })
      .expect(200);
    assert.deepEqual(crossTenant.body.data, {
      succeeded_ids: [],
      failed_ids: [valid.id],
      results: [
        { id: valid.id, status: 'FAILED', error_code: 'ATTACHMENT_NOT_FOUND', retryable: false },
      ],
    });
    assert.equal(
      (await f.db.attachment.findFirstOrThrow({ where: { id: valid.id, merchant_id: f.merchant } }))
        .status,
      'ACTIVE'
    );
    assert.equal((await f.storage.headObject(valid.storage_key)).exists, true);

    // Parent return moving out of actor scope fails closed with SCOPE_FORBIDDEN.
    await narrowOwner(f.db, f.merchant, f.user);
    await f.db.user.update({
      where: { id: f.user, merchant_id: f.merchant },
      data: { warehouse_scopes: [valid.warehouse_id] },
    });
    await f.db.returnRecord.update({
      where: { id: f.returnId, merchant_id: f.merchant },
      data: { return_warehouse_id: randomUUID() },
    });
    const parentOut = await bulk(f.server, f.token)
      .send({ confirm: true, ids: [valid.id] })
      .expect(200);
    assert.deepEqual(parentOut.body.data, {
      succeeded_ids: [],
      failed_ids: [valid.id],
      results: [
        { id: valid.id, status: 'FAILED', error_code: 'SCOPE_FORBIDDEN', retryable: false },
      ],
    });
    await f.db.returnRecord.update({
      where: { id: f.returnId, merchant_id: f.merchant },
      data: { return_warehouse_id: parentReturn.return_warehouse_id },
    });

    // Confirmed batch with padded UUID, non-RETURN row, and valid return evidence.
    const padded = ` ${valid.id}`;
    const correlation = randomUUID();
    const reply = await bulk(f.server, f.token)
      .set('x-correlation-id', correlation)
      .send({ confirm: true, ids: [padded, claimRow.id, valid.id] })
      .expect(200);
    assert.equal(reply.headers['cache-control'], 'private, no-store');
    assert.deepEqual(reply.body, {
      success: true,
      data: {
        succeeded_ids: [valid.id],
        failed_ids: [padded, claimRow.id],
        results: [
          { id: padded, status: 'FAILED', error_code: 'VALIDATION_ERROR', retryable: false },
          {
            id: claimRow.id,
            status: 'FAILED',
            error_code: 'ATTACHMENT_NOT_FOUND',
            retryable: false,
          },
          { id: valid.id, status: 'DELETED' },
        ],
      },
      meta: { correlation_id: correlation },
    });
    assert.equal(
      (
        await f.db.attachment.findFirstOrThrow({
          where: { id: claimRow.id, merchant_id: f.merchant },
        })
      ).status,
      'ACTIVE'
    );
    assert.equal((await f.storage.headObject(claimRow.storage_key)).exists, true);
    const events = await f.db.auditLog.findMany({
      where: { merchant_id: f.merchant, entity_id: valid.id, action: 'ATTACHMENT_DELETED' },
    });
    assert.equal(events.length, 1);
    assert.equal(events[0].user_id, f.user);
    assert.equal(events[0].actor, f.user);
    assert.equal(events[0].reason, 'correlation_id:' + correlation);
    assert.match(events[0].ip_address ?? '', /^[0-9a-f]{16}$/);
    assert.doesNotMatch(JSON.stringify(events), /return\.png|merchants\//);
  });
});

test('AC-22/24: failures at storage and after storage remain recoverable under single-item lease without aborting valid items', async () => {
  await withUpload(process.env.DATABASE_URL, async (f) => {
    const storageFail = (await f.upload().expect(201)).body.data;
    const postStorageFail = (await f.upload().expect(201)).body.data;
    const valid = (await f.upload().expect(201)).body.data;
    const correlation = randomUUID();

    const originalDelete = f.storage.deleteObject;
    const originalTx = f.db.$transaction;
    const originalError = console.error;
    let storageFailCalls = 0;
    let failNextSettle = false;
    const logged: string[] = [];

    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    };
    f.storage.deleteObject = async function (key) {
      if (key === storageFail.storage_key) {
        storageFailCalls++;
        throw Error('fixture-s3-secret-bucket-leak');
      }
      await originalDelete.call(this, key);
      if (key === postStorageFail.storage_key) {
        failNextSettle = true;
      }
    };
    f.db.$transaction = function (
      this: typeof f.db,
      ...args: Parameters<typeof f.db.$transaction>
    ) {
      if (failNextSettle) {
        failNextSettle = false;
        return Promise.reject(new Error('fixture-db-secret-credential-leak'));
      }
      return originalTx.apply(this, args);
    } as typeof f.db.$transaction;

    try {
      const reply = await bulk(f.server, f.token)
        .set('x-correlation-id', correlation)
        .send({ confirm: true, ids: [storageFail.id, postStorageFail.id, valid.id] })
        .expect(200);
      assert.deepEqual(reply.body, {
        success: true,
        data: {
          succeeded_ids: [valid.id],
          failed_ids: [storageFail.id, postStorageFail.id],
          results: [
            {
              id: storageFail.id,
              status: 'FAILED',
              error_code: 'STORAGE_UNAVAILABLE',
              retryable: true,
            },
            {
              id: postStorageFail.id,
              status: 'FAILED',
              error_code: 'INTERNAL_ERROR',
              retryable: true,
            },
            { id: valid.id, status: 'DELETED' },
          ],
        },
        meta: { correlation_id: correlation },
      });
      assert.ok(!reply.text.includes('fixture-s3-secret-bucket-leak'));
      assert.ok(!reply.text.includes('fixture-db-secret-credential-leak'));
      assert.ok(!reply.text.includes(storageFail.storage_key));
      assert.ok(!reply.text.includes(postStorageFail.storage_key));

      // Retrying both while leased returns ATTACHMENT_DELETE_PENDING without touching storage.
      const retry = await bulk(f.server, f.token)
        .send({ confirm: true, ids: [storageFail.id, postStorageFail.id] })
        .expect(200);
      assert.deepEqual(retry.body.data, {
        succeeded_ids: [],
        failed_ids: [storageFail.id, postStorageFail.id],
        results: [
          {
            id: storageFail.id,
            status: 'FAILED',
            error_code: 'ATTACHMENT_DELETE_PENDING',
            retryable: true,
          },
          {
            id: postStorageFail.id,
            status: 'FAILED',
            error_code: 'ATTACHMENT_DELETE_PENDING',
            retryable: true,
          },
        ],
      });
      assert.equal(storageFailCalls, 1);
    } finally {
      f.storage.deleteObject = originalDelete;
      f.db.$transaction = originalTx;
      console.error = originalError;
    }

    assert.equal(logged.length, 1);
    assert.ok(!logged[0].includes('fixture-db-secret-credential-leak'));
    assert.ok(!logged[0].includes(postStorageFail.id));
    assert.ok(!logged[0].includes(postStorageFail.storage_key));

    // Valid item finished; both failed items stay fenced as PURGING until lease expiry.
    assert.equal((await f.storage.headObject(valid.storage_key)).exists, false);
    assert.equal((await f.storage.headObject(storageFail.storage_key)).exists, true);
    assert.equal((await f.storage.headObject(postStorageFail.storage_key)).exists, false);
    for (const id of [storageFail.id, postStorageFail.id]) {
      const row = await f.db.attachment.findFirstOrThrow({
        where: { id, merchant_id: f.merchant },
      });
      assert.equal(row.status, 'PURGING');
      assert.equal(row.deleted_at, null);
      assert.equal(
        await f.db.auditLog.count({
          where: { merchant_id: f.merchant, entity_id: id, action: 'ATTACHMENT_DELETED' },
        }),
        0
      );
    }

    // Retention does not reclaim before lease expiry, then recovers both with original actor/correlation.
    const job = new AttachmentRetention(f.db, f.storage);
    assert.deepEqual((await job.run({ merchantId: f.merchant })).results, []);
    await f.db.$executeRaw`
      UPDATE attachments SET updated_at = updated_at - INTERVAL '31 minutes'
      WHERE merchant_id = ${f.merchant}::uuid AND id IN (${storageFail.id}::uuid, ${postStorageFail.id}::uuid)
    `;
    const recovered = await job.run({ merchantId: f.merchant });
    assert.deepEqual(
      new Set(recovered.succeeded_ids),
      new Set([storageFail.id, postStorageFail.id])
    );
    assert.equal((await f.storage.headObject(storageFail.storage_key)).exists, false);
    for (const id of [storageFail.id, postStorageFail.id]) {
      const row = await f.db.attachment.findFirstOrThrow({
        where: { id, merchant_id: f.merchant },
      });
      assert.equal(row.status, 'DELETED');
      assert.ok(row.deleted_at);
      const events = await f.db.auditLog.findMany({
        where: { merchant_id: f.merchant, entity_id: id, action: 'ATTACHMENT_DELETED' },
      });
      assert.equal(events.length, 1);
      assert.equal(events[0].actor, f.user);
      assert.equal(events[0].reason, 'correlation_id:' + correlation);
      assert.match(events[0].ip_address ?? '', /^[0-9a-f]{16}$/);
    }
  });
});

test('BR-COM06-10: mid-batch live RBAC revocation fails remaining items without losing earlier outcome', async () => {
  await withUpload(process.env.DATABASE_URL, async (f) => {
    const first = (await f.upload().expect(201)).body.data;
    const second = (await f.upload().expect(201)).body.data;
    const revokedRole = await f.db.role.create({
      data: { merchant_id: f.merchant, name: 'Revoked mid-batch' },
    });

    const originalDelete = f.storage.deleteObject;
    f.storage.deleteObject = async function (key) {
      await originalDelete.call(this, key);
      if (key === first.storage_key) {
        await f.db.user.update({
          where: { id: f.user, merchant_id: f.merchant },
          data: { custom_role_id: revokedRole.id },
        });
      }
    };
    try {
      const reply = await bulk(f.server, f.token)
        .send({ confirm: true, ids: [first.id, second.id] })
        .expect(200);
      assert.deepEqual(reply.body.data, {
        succeeded_ids: [first.id],
        failed_ids: [second.id],
        results: [
          { id: first.id, status: 'DELETED' },
          { id: second.id, status: 'FAILED', error_code: 'FORBIDDEN', retryable: false },
        ],
      });
    } finally {
      f.storage.deleteObject = originalDelete;
    }

    assert.equal(
      (await f.db.attachment.findFirstOrThrow({ where: { id: first.id, merchant_id: f.merchant } }))
        .status,
      'DELETED'
    );
    assert.equal(
      (
        await f.db.attachment.findFirstOrThrow({
          where: { id: second.id, merchant_id: f.merchant },
        })
      ).status,
      'ACTIVE'
    );
    assert.equal((await f.storage.headObject(second.storage_key)).exists, true);
  });
});
