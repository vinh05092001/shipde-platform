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
  'discrepancy',
  'evidence',
  'id',
  'issue_type',
  'opened_at',
  'opened_by',
  'return_id',
  'waybill',
];
const EVIDENCE_FIELDS = [
  'checksum_sha256',
  'file_size',
  'id',
  'mime_type',
  'status',
  'uploaded_at',
];

test('AC-RET-06-09/10/11 lists and shows a return issue case over HTTP and PostgreSQL', async () => {
  await withUpload(
    databaseUrl,
    async ({ db, merchant, returnId, server, token, secondToken, upload }) => {
      const evidence = (await upload().expect(201)).body.data.id as string;
      await db.returnRecord.update({ where: { id: returnId }, data: { received_at: new Date() } });
      const open = (issue_type: string) =>
        request(server)
          .post(`/api/v1/returns/${returnId}/issue-cases`)
          .set('Authorization', `Bearer ${token}`)
          .send({ issue_type })
          .expect(201);
      const damaged = (await open('DAMAGED')).body.data;
      const missing = (await open('MISSING_ITEM')).body.data;
      const get = (path: string, bearer: string | null = token) => {
        const req = request(server).get(`/api/v1/returns/${path}`);
        if (bearer) req.set('Authorization', `Bearer ${bearer}`);
        return req;
      };
      const audits = () => db.auditLog.count({ where: { merchant_id: merchant } });
      const before = await audits();

      const list = await get(`${returnId}/issue-cases`).expect(200);
      assert.equal(list.headers['cache-control'], 'private, no-store');
      assert.equal(list.body.meta.correlation_id, list.headers['x-correlation-id']);
      assert.deepEqual(
        list.body.data.map((c: { id: string }) => c.id),
        [damaged.id, missing.id]
      );
      const first = list.body.data[0];
      assert.deepEqual(Object.keys(first).sort(), FIELDS);
      assert.equal(first.discrepancy.id, damaged.discrepancy_id);
      assert.equal(first.discrepancy.type, 'R1_RETURN_GOODS');
      assert.equal(first.discrepancy.status, 'OPEN');
      assert.equal(first.discrepancy.amount, 0);
      assert.deepEqual(
        first.evidence.map((e: { id: string }) => e.id),
        [evidence]
      );
      assert.deepEqual(Object.keys(first.evidence[0]).sort(), EVIDENCE_FIELDS);

      const shown = await get(`${returnId}/issue-cases/${missing.id}`).expect(200);
      assert.deepEqual(shown.body.data, list.body.data[1]);
      // The fixture app skips applyBodyParsers, so an undecodable id (%FF) never reaches the
      // route reader here; its rewrite to the canonical 404 is covered by AC-RET-06-13.
      for (const id of ['invalid', randomUUID()])
        assert.equal(
          (await get(`${returnId}/issue-cases/${id}`).expect(404)).body.error.code,
          'ISSUE_CASE_NOT_FOUND'
        );
      for (const path of [
        `${returnId}/issue-cases`,
        `${randomUUID()}/issue-cases`,
        'invalid/issue-cases',
      ])
        assert.equal(
          (await get(path, secondToken).expect(404)).body.error.code,
          'RETURN_NOT_FOUND'
        );
      await get(`${returnId}/issue-cases`, null).expect(401);
      assert.equal(await audits(), before);
      assert.equal(await db.returnIssueCase.count({ where: { merchant_id: merchant } }), 2);
    }
  );
});
