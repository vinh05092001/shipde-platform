import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import request from 'supertest';
import { carrier, createHarness, route } from './shipment-create-fixture.test';

type Row = { index: number; outcome: string; command: any; error: any };

test('FEAT-SHP-03 A2 bulk create job over HTTP + PostgreSQL', async (t) => {
  const { db, app, key, shop, member, freshDraft, A, ownerA, ghn } = await createHarness(t);
  const { ShipmentBulkCreateJobService } = await import('./shipment-bulk-create-job.service');
  const idle = () => app.get(ShipmentBulkCreateJobService).idle();
  const commands = (draft_id: string) => db.shipmentCreateCommand.count({ where: { draft_id } });

  await t.test(
    'AC-SHP-03-05: 202 with the job; progress and the stored report stay readable',
    async () => {
      const [ok, stale] = [await freshDraft(), await freshDraft()];
      await ownerA.edit(stale, { version: 1, cod_vnd: 1000 }).expect(200);
      carrier.creates.push({ kind: 'SUCCEEDED', waybill_code: 'GHNJOB001' });
      const calls = carrier.calls.create;
      const body = {
        rows: [
          { draft_id: ok, version: 1, carrier_account_id: ghn },
          { draft_id: stale, version: 1, carrier_account_id: ghn },
        ],
      };
      const k = key();
      const started = await ownerA.bulkJob(body, k).expect(202);
      assert.equal(started.headers['cache-control'], 'private, no-store');
      assert.equal(started.body.data.progress.total, 2);
      await idle();
      const res = await ownerA.job(started.body.data.job_id).expect(200);
      const rows = res.body.data.rows as Row[];
      assert.deepEqual(
        rows.map((r) => [r.index, r.outcome, r.command?.status ?? r.error.code]),
        [
          [0, 'COMMAND', 'CREATED'],
          [1, 'REJECTED', 'VERSION_CONFLICT'],
        ]
      );
      assert.deepEqual(
        [res.body.data.status, res.body.data.next_action, res.body.data.progress.processed],
        ['COMPLETED', null, 2]
      );
      assert.equal(carrier.calls.create, calls + 1);
      assert.deepEqual(await Promise.all([ok, stale].map(commands)), [1, 0]);
      const again = await ownerA.bulkJob(body, k).expect(202);
      assert.equal(again.body.data.job_id, started.body.data.job_id);
      await idle();
      assert.equal(carrier.calls.create, calls + 1);
      const other = await member(A.merchantId);
      await other.job(started.body.data.job_id).expect(404);
      const B = await shop();
      await (await member(B.merchantId)).job(started.body.data.job_id).expect(404);
    }
  );

  await t.test(
    'AC-SHP-03-07: a stalled job resumes once on repeat; the key with other rows conflicts',
    async () => {
      const draft = await freshDraft();
      const body = { rows: [{ draft_id: draft, version: 1, carrier_account_id: ghn }] };
      const k = key();
      carrier.creates.push({ kind: 'OUTCOME_UNKNOWN' });
      const started = await ownerA.bulkJob(body, k).expect(202);
      await idle();
      const id = started.body.data.job_id as string;
      // Simulate a runner that stopped before it answered the row.
      await db.shipmentBulkCreateJobRow.deleteMany({ where: { job_id: id } });
      await db.shipmentBulkCreateJob.update({
        where: { id },
        data: { status: 'RUNNING', completed_at: null, heartbeat_at: new Date(0) },
      });
      assert.equal((await ownerA.job(id).expect(200)).body.data.status, 'STALLED');
      const creates = carrier.calls.create;
      carrier.lookups.push({ kind: 'NOT_FOUND' });
      await ownerA.bulkJob(body, k).expect(202);
      await idle();
      const done = (await ownerA.job(id).expect(200)).body.data;
      assert.equal(done.rows[0].command.status, 'CREATE_OUTCOME_UNKNOWN');
      assert.equal(carrier.calls.create, creates);
      assert.equal(await commands(draft), 1);
      const other = await freshDraft();
      const changed = await ownerA
        .bulkJob({ rows: [{ draft_id: other, version: 1, carrier_account_id: ghn }] }, k)
        .expect(409);
      assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
      assert.equal(await commands(other), 0);
    }
  );

  await t.test(
    'AC-SHP-03-05: no session is 401; a role without the permission is 403',
    async () => {
      const draft = await freshDraft();
      const body = { rows: [{ draft_id: draft, version: 1, carrier_account_id: ghn }] };
      await request(app.getHttpServer()).post(`${route}/bulk-create-jobs`).send(body).expect(401);
      await (await member(A.merchantId, 'WAREHOUSE', ['*'])).bulkJob(body, key()).expect(403);
      assert.equal(await commands(draft), 0);
    }
  );
});
