import type { INestApplication } from '@nestjs/common';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { GHN_STAGING } from '@shipde/config';
import { GhnClient } from '../ghn/ghn-client';
import { GhnCreateGateway } from '../ghn/ghn-gateways';
import { RECONCILE_WINDOW_MS } from '../shipment-create/shipment-create-policy';
import type { PrismaService } from '../prisma/prisma.service';

export function bookingCarrier() {
  const calls = {
    creates: [] as Record<string, unknown>[],
    services: [] as Record<string, unknown>[],
    lookups: 0,
    loseReply: false,
    expireDuringAvailability: 0,
  };
  let now = Date.now();
  const client = new GhnClient(
    GHN_STAGING,
    async () => ({ token: randomUUID(), shopId: '12' }),
    async (url, init) => {
      if (url.includes('/detail-by-client-code?')) {
        calls.lookups++;
        return Response.json({ code: 400, code_message: 'ORDER_NOT_FOUND' }, { status: 400 });
      }
      if (url.includes('/shop/all'))
        return Response.json({ code: 200, data: { shops: [{ _id: '12', district_id: 10 }] } });
      const body = JSON.parse(String(init.body));
      if (url.endsWith('/available-services')) {
        calls.services.push(body);
        now = calls.expireDuringAvailability || Date.now();
        return Response.json({ code: 200, data: [{ service_id: 23, service_type_id: 2 }] });
      }
      assert.ok(url.endsWith('/shipping-order/create'));
      calls.creates.push(body);
      return calls.loseReply
        ? new Response(null, { status: 503 })
        : Response.json({ code: 200, data: { order_code: 'QTE03BOOKED' } });
    },
    undefined,
    () => now
  );
  return { calls, gateway: new GhnCreateGateway(client) };
}

export async function assertDraftBooking(
  app: INestApplication,
  db: PrismaService,
  s: { id: string; order: string; account: string; owner: string },
  calls: ReturnType<typeof bookingCarrier>['calls'],
  reclaim: boolean
) {
  const where = { merchant_id: s.id };
  const release = randomUUID();
  await db.addressReferenceVersion.create({
    data: {
      id: release,
      label: release,
      status: 'INACTIVE',
      imported_by: 'fixture',
      source: 'fixture',
      dataset_version: 'fixture',
      sha256: createHash('sha256').update(release).digest('hex'),
      province_count: 1,
      district_count: 1,
      ward_count: 1,
      units: {
        create: [
          { level: 'PROVINCE', code: '79', unit_type: 'Tỉnh', name: 'Fixture', aliases: [] },
          {
            level: 'DISTRICT',
            code: '760',
            parent_code: '79',
            unit_type: 'Huyện',
            name: 'Fixture',
            aliases: [],
          },
          {
            level: 'WARD',
            code: '26734',
            parent_code: '760',
            unit_type: 'Xã',
            name: 'Fixture',
            aliases: [],
          },
        ],
      },
    },
  });
  const warehouse = await db.warehouse.create({
    data: {
      ...where,
      name: 'Fixture',
      code: randomUUID(),
      contact_name: 'Fixture',
      contact_phone: 'synthetic',
      address_line: 'Fixture',
      ward: 'Fixture ward',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
      address_reference: release,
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
  };
  await post('orders/' + s.order + '/quote-snapshots', { ...fields, total_payable_vnd: 1 }).expect(
    400
  );
  const selectionPath = 'orders/' + s.order + '/quote-snapshots';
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
  const createsBefore = calls.creates.length;
  if (reclaim) {
    calls.loseReply = true;
    const first = await post(create, booking, key).expect(200);
    assert.equal(first.body.data.status, 'CREATE_OUTCOME_UNKNOWN');
    await db.shipmentCreateCommand.updateMany({
      where: { ...where, draft_id: draft.id },
      data: { claimed_at: new Date(Date.now() - RECONCILE_WINDOW_MS - 1) },
    });
    calls.loseReply = false;
  }
  calls.expireDuringAvailability = evidence.expires_at.getTime();
  const servicesBefore = calls.services.length;
  const result = await post(create, booking, key).expect(200);
  assert.equal(result.body.data.status, 'CREATE_FAILED');
  assert.equal(result.body.data.failure_code, 'QUOTE_EXPIRED');
  assert.equal(result.body.data.next_action, 'CREATE_NEW_DRAFT');
  assert.equal(result.body.data.attempt, reclaim ? 2 : 1);
  assert.equal(calls.services.length, servicesBefore + 1);
  assert.equal(calls.creates.length, createsBefore + Number(reclaim));
  await post(create, booking, key).expect(200);
  await post(create, { ...booking, quote_snapshot_id: earlier.id }, key).expect(409);
  const failed = await db.shipmentCreateCommand.findFirstOrThrow({
    where: { ...where, draft_id: draft.id },
  });
  assert.equal(failed.quote_snapshot_id, snapshot.id);
  assert.equal(failed.failure_code, 'QUOTE_EXPIRED');
  assert.equal(failed.manual_reconciliation, false);
  calls.expireDuringAvailability = 0;
  const fresh = (await post('shipment-drafts', { source_order_id: s.order }).expect(201)).body.data;
  const confirmed = (
    await post(selectionPath, { ...fields, draft_id: fresh.id, version: fresh.version }).expect(201)
  ).body.data;
  const freshBooking = { ...booking, version: fresh.version, quote_snapshot_id: confirmed.id };
  const path = 'shipment-drafts/' + fresh.id + '/create';
  const freshKey = randomUUID();
  const booked = await post(path, freshBooking, freshKey).expect(200);
  assert.equal(booked.body.data.status, 'CREATED');
  await post(path, freshBooking, freshKey).expect(200);
  assert.equal(calls.creates.length, createsBefore + Number(reclaim) + 1);
  assert.equal(calls.services.at(-1)?.from_district, 1442);
  const sent = calls.creates.at(-1)!;
  assert.equal(sent.service_id, 23);
  assert.equal(sent.from_district_id, 1442);
  assert.equal(sent.from_ward_code, '007');
  assert.equal(sent.from_address, warehouse.address_line);
  assert.equal(sent.from_ward_name, 'Xã Fixture');
  assert.equal(sent.from_district_name, 'Huyện Fixture');
  await db.addressReferenceVersion.delete({ where: { id: release } });
}
