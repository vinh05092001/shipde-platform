import type { INestApplication } from '@nestjs/common';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import type { CarrierCreateRequest } from '../shipment-create/carrier-create-gateway';

export async function assertDraftBooking(
  app: INestApplication,
  db: PrismaService,
  s: { id: string; order: string; account: string; owner: string },
  bookings: CarrierCreateRequest[]
) {
  const where = { merchant_id: s.id };
  const warehouse = await db.warehouse.create({
    data: {
      ...where,
      name: 'Fixture',
      code: randomUUID(),
      contact_name: 'Fixture',
      contact_phone: 'synthetic',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
      address_reference: 'fixture',
      province_code: '79',
      district_code: '760',
      ward_code: '26734',
    },
  });
  await db.order.updateMany({
    where: { ...where, id: s.order },
    data: {
      warehouse_id: warehouse.id,
      recipient_address_reference: 'fixture',
      recipient_province_code: '01',
      recipient_district_code: '001',
      recipient_ward_code: '00001',
      declared_weight_g: 500,
      fee_payer: 'RECIPIENT',
    },
  });
  await db.carrierAccount.updateMany({
    where: { ...where, id: s.account },
    data: { permission_profile: 'ACTION' },
  });
  const post = (path: string, body: object, key = randomUUID()) =>
    request(app.getHttpServer())
      .post('/api/v1/' + path)
      .set('Authorization', 'Bearer ' + s.owner)
      .set('Idempotency-Key', key)
      .send(body);
  const draft = (await post('shipment-drafts', { source_order_id: s.order }).expect(201)).body.data;
  const fields = {
    draft_id: draft.id,
    version: draft.version,
    carrier_account_id: s.account,
    service_code: 'GHN_23',
    total_fee_vnd: 70400,
  };
  await post('orders/' + s.order + '/quote-snapshots', { ...fields, total_payable_vnd: 1 }).expect(
    400
  );
  const selectionPath = 'orders/' + s.order + '/quote-snapshots';
  const changed = await post(selectionPath, { ...fields, total_fee_vnd: 70399 }).expect(409);
  assert.equal(changed.body.error.code, 'QUOTE_CHANGED');
  assert.equal(await db.quoteSnapshot.count({ where }), 0);
  const earlier = (await post(selectionPath, fields).expect(201)).body.data;
  const snapshot = (await post(selectionPath, fields).expect(201)).body.data;
  assert.notEqual(earlier.id, snapshot.id);
  const evidence = await db.quoteSnapshot.findFirstOrThrow({
    where: { ...where, id: snapshot.id },
  });
  assert.equal(snapshot.leadtime_received_at, evidence.leadtime_received_at?.toISOString());
  assert.equal(
    (evidence.leadtime_evidence as { response: { body: string } }).response.body,
    '{ "data": { "leadtime":1893456000 } }'
  );
  const booking = {
    version: draft.version,
    carrier_account_id: s.account,
    quote_snapshot_id: snapshot.id,
  };
  const create = 'shipment-drafts/' + draft.id + '/create';
  await post(create, { ...booking, quote_snapshot_id: randomUUID() }).expect(409);
  await db.warehouse.updateMany({
    where: { ...where, id: warehouse.id },
    data: { ward_code: '26735' },
  });
  await post(create, booking).expect(409);
  await db.warehouse.updateMany({
    where: { ...where, id: warehouse.id },
    data: { ward_code: '26734' },
  });
  const key = randomUUID();
  const result = await post(create, booking, key).expect(200);
  assert.equal(result.body.data.status, 'CREATED');
  await post(create, booking, key).expect(200);
  await post(create, { ...booking, quote_snapshot_id: earlier.id }, key).expect(409);
  assert.deepEqual(
    bookings.map((r) => [r.carrier_account_id, r.service_code]),
    [[s.account, 'GHN_23']]
  );
  assert.equal(
    (await db.shipmentCreateCommand.findFirstOrThrow({ where: { ...where, draft_id: draft.id } }))
      .quote_snapshot_id,
    snapshot.id
  );
}
