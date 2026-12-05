import assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { withUpload } from '../attachments/upload.supertest-support';

// CI copies .env.example and does not export DATABASE_URL; its PostgreSQL is the runner's own.
const databaseUrl =
  process.env.DATABASE_URL?.trim() ||
  (process.env.GITHUB_ACTIONS === 'true'
    ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
    : undefined);

test('AC-RET-06-18/19 finds a return by its waybill over HTTP and PostgreSQL', async () => {
  await withUpload(databaseUrl, async ({ db, merchant, returnId, server, token, secondToken }) => {
    // Shipments store the waybill upper-case (the fixture uses the merchant UUID).
    const waybill = `RET-${merchant}`.toUpperCase();
    const record = await db.returnRecord.findFirstOrThrow({ where: { id: returnId } });
    await db.shipment.update({
      where: { id: record.shipment_id },
      data: { tracking_code: waybill },
    });
    const receivedAt = new Date('2026-12-04T03:00:00.000Z');
    await db.returnRecord.update({ where: { id: returnId }, data: { received_at: receivedAt } });
    const lookup = (query: string, bearer: string | null = token) => {
      const req = request(server).get(`/api/v1/returns/issue-lookup${query}`);
      if (bearer) req.set('Authorization', `Bearer ${bearer}`);
      return req;
    };
    const audits = () => db.auditLog.count({ where: { merchant_id: merchant } });
    const before = await audits();

    const found = await lookup(`?waybill=${encodeURIComponent(waybill.toLowerCase())}`).expect(200);
    assert.equal(found.headers['cache-control'], 'private, no-store');
    assert.equal(found.body.meta.correlation_id, found.headers['x-correlation-id']);
    assert.deepEqual(found.body.data, {
      return_id: returnId,
      waybill,
      received_at: receivedAt.toISOString(),
    });

    for (const query of ['', '?waybill=a&waybill=b', `?waybill=${waybill}&page=1`]) {
      const res = await lookup(query).expect(400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    }
    for (const [query, bearer] of [
      ['?waybill=UNKNOWN-0001', token],
      [`?waybill=${waybill}`, secondToken],
    ] as const)
      assert.equal((await lookup(query, bearer).expect(404)).body.error.code, 'RETURN_NOT_FOUND');
    await lookup(`?waybill=${waybill}`, null).expect(401);
    assert.equal(await audits(), before);
  });
});
