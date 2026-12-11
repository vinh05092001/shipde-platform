import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, test } from 'node:test';
import request from 'supertest';
import {
  app,
  cases,
  db,
  denied,
  otherOwner,
  owner,
  scoped,
  shop,
  useWorkboxSuite,
} from '../exceptions/exceptions.supertest-support';

useWorkboxSuite();
let damaged: string, lost: string, ordinary: string, foreign: string;
const amount = 20000;
const key = () => randomUUID();
const submit = (token: string | null, idempotencyKey: string, body: object | string) => {
  const req = request(app.getHttpServer())
    .post('/api/v1/claims')
    .type('application/json')
    .set('Idempotency-Key', idempotencyKey)
    .set('x-correlation-id', randomUUID());
  return (token ? req.set('Authorization', 'Bearer ' + token) : req).send(body);
};
const intake = (shipment_id: string, claim_type = 'DAMAGED') => ({
  shipment_id,
  claim_type,
  requested_amount_vnd: amount,
});
before(async () => {
  const id = async (name: string) =>
    (
      await db.exceptionCase.findUniqueOrThrow({
        where: { id: cases[name] },
        select: { shipment_id: true },
      })
    ).shipment_id;
  [damaged, lost, ordinary, foreign] = await Promise.all(
    ['soonLowCod', 'soonHighCod', 'overdue', 'foreign'].map(id)
  );
  const ship = await db.shipment.findUniqueOrThrow({ where: { id: damaged } });
  await db.order.update({ where: { id: ship.order_id }, data: { item_value: 50000n } });
  await db.shipment.update({ where: { id: damaged }, data: { current_status: 'IN_TRANSIT' } });
  const now = new Date();
  await db.shipmentEvent.create({
    data: {
      shipment_id: damaged,
      source: 'WEBHOOK',
      raw_status: 'fixture-damage',
      normalized_status: 'DAMAGED',
      occurred_at: now,
    },
  });
  await db.shipment.update({ where: { id: lost }, data: { current_status: 'LOST' } });
  await db.shipment.update({ where: { id: ordinary }, data: { current_status: 'DELIVERED' } });
});

test('a webhook-damaged shipment opens one DRAFT, replays, reaches the queue and cannot submit without a deadline', async () => {
  const idem = key();
  const body = { ...intake(damaged), note: 'Ghi chú kiểm thử' };
  denied(
    await submit(owner, key(), { ...body, requested_amount_vnd: 50001 }),
    400,
    'VALIDATION_ERROR'
  );
  const first = await submit(owner, idem, body).expect(201);
  assert.deepEqual(first.body.data, {
    id: first.body.data.id,
    shipment_id: damaged,
    claim_type: 'DAMAGED',
    status: 'DRAFT',
    carrier_code: 'GHN',
    requested_amount_vnd: amount,
    deadline_at: null,
  });
  assert.equal(first.body.meta.replayed, false);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  const id = first.body.data.id as string;
  assert.equal((await db.claim.findUniqueOrThrow({ where: { id } })).intake_note, body.note);
  const again = await submit(owner, idem, body).expect(201);
  assert.equal(again.body.data.id, id);
  assert.equal(again.body.meta.replayed, true);
  denied(await submit(owner, idem, { ...body, note: 'Khác' }), 409, 'IDEMPOTENCY_CONFLICT');
  denied(await submit(owner, key(), body), 409, 'CLAIM_ALREADY_OPEN');
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_id: id, action: 'CLAIM_CREATED' },
  });
  assert.equal(audits.length, 1);
  assert.ok(!JSON.stringify(audits).includes(body.note));
  const queue = await request(app.getHttpServer())
    .get('/api/v1/claims?status=DRAFT')
    .set('Authorization', 'Bearer ' + owner)
    .expect(200);
  assert.ok(
    queue.body.data.items.some(
      (row: { id: string; deadline_at: unknown }) => row.id === id && row.deadline_at === null
    )
  );
  const sent = await request(app.getHttpServer())
    .post(`/api/v1/claims/${id}/submit`)
    .set('Authorization', 'Bearer ' + owner)
    .set('Idempotency-Key', key())
    .set('x-correlation-id', randomUUID())
    .send({ confirm: true });
  denied(sent, 409, 'CLAIM_DEADLINE_NOT_RECORDED');
});

test('guards, shop isolation, strict JSON and a delivery without evidence fail closed', async () => {
  denied(await submit(null, key(), intake(damaged)), 401, 'UNAUTHENTICATED');
  denied(await submit(scoped, key(), intake(damaged)), 403, 'FORBIDDEN');
  denied(await submit(otherOwner, key(), intake(damaged)), 404, 'RESOURCE_NOT_FOUND');
  denied(await submit(owner, key(), intake(foreign)), 404, 'RESOURCE_NOT_FOUND');
  denied(
    await submit(owner, key(), '{"claim_type":"LOST","claim_type":"DAMAGED"}'),
    400,
    'VALIDATION_ERROR'
  );
  denied(await submit(owner, key(), intake(ordinary)), 409, 'CLAIM_SHIPMENT_INELIGIBLE');
  denied(
    await submit(owner, key(), { ...intake(damaged, 'LOST'), requested_amount_vnd: 1.1 }),
    400,
    'VALIDATION_ERROR'
  );
});

test('an approved policy pins the recorded trigger; concurrent attempts take one open slot', async () => {
  const at = new Date('2026-12-01T10:00:00.000Z');
  await db.shipmentEvent.create({
    data: {
      shipment_id: lost,
      source: 'WEBHOOK',
      raw_status: 'fixture-pickup',
      normalized_status: 'IN_TRANSIT',
      occurred_at: at,
    },
  });
  await db.shipmentEvent.create({
    data: {
      shipment_id: lost,
      source: 'WEBHOOK',
      raw_status: 'fixture-lost',
      normalized_status: 'LOST',
      occurred_at: new Date(at.getTime() + 60_000),
    },
  });
  const policy = await db.claimPolicyVersion.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHN',
      claim_category: 'LOST',
      version: 1,
      status: 'APPROVED',
      trigger_event: 'PICKED_UP',
      deadline_days: 30,
      evidence_requirements: ['DELIVERY_PROOF'],
      source_reference: 'Fixture',
      effective_from: new Date('2020-01-01T00:00:00Z'),
      created_by: randomUUID(),
      submitted_by: randomUUID(),
      submitted_at: at,
      reviewed_by: randomUUID(),
      reviewed_at: at,
    },
  });
  const requests = await Promise.all([
    submit(owner, key(), intake(lost, 'LOST')),
    submit(owner, key(), intake(lost, 'LOST')),
  ]);
  assert.deepEqual(requests.map((res) => res.status).sort(), [201, 409]);
  denied(requests.find((res) => res.status === 409)!, 409, 'CLAIM_ALREADY_OPEN');
  const row = await db.claim.findFirstOrThrow({ where: { merchant_id: shop, shipment_id: lost } });
  assert.equal(row.deadline_policy_version_id, policy.id);
  assert.equal(row.deadline_trigger_event, 'PICKED_UP');
  assert.equal(row.deadline_trigger_at?.toISOString(), at.toISOString());
  assert.ok(row.deadline_at && row.deadline_at > at);
});

test('a delivered financial claim requires a matching in-scope finding', async () => {
  const fee = await db.discrepancy.create({
    data: {
      merchant_id: shop,
      shipment_id: ordinary,
      tracking_code: 'FIXTURE-FEE',
      type: 'D2_FREIGHT',
      amount: 25000n,
    },
  });
  const cod = await db.discrepancy.create({
    data: {
      merchant_id: shop,
      shipment_id: ordinary,
      tracking_code: 'FIXTURE-COD',
      type: 'D5_COD_MISMATCH',
      amount: 25000n,
    },
  });
  denied(await submit(owner, key(), intake(ordinary, 'FEE')), 400, 'VALIDATION_ERROR');
  denied(
    await submit(owner, key(), { ...intake(ordinary, 'FEE'), discrepancy_id: cod.id }),
    409,
    'CLAIM_SHIPMENT_INELIGIBLE'
  );
  denied(
    await submit(owner, key(), { ...intake(lost, 'FEE'), discrepancy_id: fee.id }),
    404,
    'RESOURCE_NOT_FOUND'
  );
  const opened = await submit(owner, key(), {
    ...intake(ordinary, 'FEE'),
    discrepancy_id: fee.id,
  }).expect(201);
  const record = await db.claim.findUniqueOrThrow({ where: { id: opened.body.data.id } });
  assert.equal(record.discrepancy_id, fee.id);
});

test('a returned parcel needs the matching documented received-return issue', async () => {
  const source = await db.exceptionCase.findUniqueOrThrow({ where: { id: cases.rescued } });
  const { shipment_id, tracking_code, warehouse_id } = source;
  await db.shipment.update({ where: { id: shipment_id }, data: { current_status: 'RETURNED' } });
  denied(await submit(owner, key(), intake(shipment_id)), 409, 'CLAIM_SHIPMENT_INELIGIBLE');
  const receipt = await db.returnRecord.create({
    data: {
      merchant_id: shop,
      shipment_id,
      tracking_code,
      return_warehouse_id: warehouse_id,
      received_at: new Date(),
    },
  });
  const issue = await db.discrepancy.create({
    data: { merchant_id: shop, shipment_id, tracking_code, warehouse_id, type: 'R1_RETURN_GOODS' },
  });
  const user = await db.user.findFirstOrThrow({ where: { merchant_id: shop, role: 'OWNER' } });
  const photo = await db.attachment.create({
    data: {
      merchant_id: shop,
      entity_type: 'RETURN',
      entity_id: receipt.id,
      warehouse_id,
      status: 'ACTIVE',
      uploaded_by: user.id,
      file_name: 'fixture-return.png',
      mime_type: 'image/png',
      file_size: 32n,
      checksum_sha256: 'a'.repeat(64),
      storage_key: randomUUID(),
      storage_bucket: 'fixture',
    },
  });
  await db.returnIssueCase.create({
    data: {
      merchant_id: shop,
      return_record_id: receipt.id,
      discrepancy_id: issue.id,
      issue_type: 'DAMAGED',
      waybill: tracking_code,
      opened_by: user.id,
      evidence_attachment_ids: [photo.id],
    },
  });
  denied(await submit(owner, key(), intake(shipment_id, 'LOST')), 409, 'CLAIM_SHIPMENT_INELIGIBLE');
  const opened = await submit(owner, key(), intake(shipment_id)).expect(201);
  const row = await db.claim.findUniqueOrThrow({ where: { id: opened.body.data.id } });
  assert.equal(row.discrepancy_id, issue.id);
});
