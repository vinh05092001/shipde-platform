import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import request from 'supertest';
import { withUpload } from '../attachments/upload.supertest-support';

// CI copies .env.example and does not export DATABASE_URL; its PostgreSQL is the runner's own.
const databaseUrl =
  process.env.DATABASE_URL?.trim() ||
  (process.env.GITHUB_ACTIONS === 'true'
    ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
    : undefined);

const FIELDS = [
  'discrepancy_id',
  'evidence_attachment_ids',
  'id',
  'issue_type',
  'opened_at',
  'opened_by',
  'return_id',
  'waybill',
];

test('AC-RET-06-01/04/05 opens one case and discrepancy over HTTP and PostgreSQL', async () => {
  await withUpload(databaseUrl, async ({ db, merchant, user, returnId, server, token, upload }) => {
    const open = (issue_type: string) =>
      request(server)
        .post(`/api/v1/returns/${returnId}/issue-cases`)
        .set('Authorization', `Bearer ${token}`)
        .send({ issue_type });
    const evidence = (await upload().expect(201)).body.data.id as string;
    assert.equal((await open('DAMAGED').expect(409)).body.error.code, 'RETURN_NOT_RECEIVED');
    await db.returnRecord.update({ where: { id: returnId }, data: { received_at: new Date() } });
    const res = await open('DAMAGED').expect(201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    const data = res.body.data;
    assert.deepEqual(Object.keys(data).sort(), FIELDS);
    const record = await db.returnRecord.findUniqueOrThrow({ where: { id: returnId } });
    assert.equal(data.waybill, record.tracking_code);
    assert.equal(data.opened_by, user);
    assert.deepEqual(data.evidence_attachment_ids, [evidence]);
    const discrepancy = await db.discrepancy.findFirstOrThrow({
      where: { id: data.discrepancy_id, merchant_id: merchant },
    });
    assert.equal(discrepancy.type, 'R1_RETURN_GOODS');
    assert.equal(discrepancy.amount, 0n);
    assert.equal(discrepancy.shipment_id, record.shipment_id);
    assert.deepEqual(discrepancy.evidence_files, [evidence]);
    assert.deepEqual((await open('DAMAGED').expect(200)).body.data, data);
    assert.equal(await db.returnIssueCase.count({ where: { merchant_id: merchant } }), 1);
    assert.equal(await db.discrepancy.count({ where: { merchant_id: merchant } }), 1);
    const audits = await db.auditLog.count({
      where: { merchant_id: merchant, action: 'RETURN_ISSUE_OPENED', entity_id: returnId },
    });
    assert.equal(audits, 1);
    await assert.rejects(
      db.$executeRaw`UPDATE return_issue_cases SET waybill = 'changed' WHERE id = ${data.id}::uuid`
    );
  });
});

test('AC-RET-06-03 another shop, an unknown return and no session open nothing', async () => {
  await withUpload(databaseUrl, async ({ db, merchant, returnId, server, secondToken }) => {
    await db.returnRecord.update({ where: { id: returnId }, data: { received_at: new Date() } });
    const post = (id: string, token?: string) => {
      const req = request(server).post(`/api/v1/returns/${id}/issue-cases`);
      if (token) req.set('Authorization', `Bearer ${token}`);
      return req.send({ issue_type: 'MISSING_ITEM' });
    };
    const foreign = await post(returnId, secondToken).expect(404);
    assert.equal(foreign.body.error.code, 'RETURN_NOT_FOUND');
    assert.equal(
      (await post(randomUUID(), secondToken).expect(404)).body.error.code,
      'RETURN_NOT_FOUND'
    );
    await post(returnId).expect(401);
    assert.equal(await db.returnIssueCase.count({ where: { return_record_id: returnId } }), 0);
    assert.equal(await db.discrepancy.count({ where: { merchant_id: merchant } }), 0);
  });
});
