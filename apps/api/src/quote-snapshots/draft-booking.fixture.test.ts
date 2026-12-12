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
    events: [] as string[],
    lookup: 'NOT_FOUND' as 'FOUND' | 'UNKNOWN' | 'NOT_FOUND',
    loseReply: false,
    expireDuringAvailability: 0,
    now: Date.now(),
  };
  const client = new GhnClient(
    GHN_STAGING,
    async () => ({ token: randomUUID(), shopId: '12' }),
    async (url, init) => {
      if (url.includes('/detail-by-client-code?')) {
        calls.events.push('lookup');
        const reference = new URL(url).searchParams.get('client_order_code');
        assert.equal(reference, calls.creates.at(-1)?.client_order_code);
        if (calls.lookup === 'UNKNOWN') return new Response(null, { status: 503 });
        if (calls.lookup === 'FOUND')
          return Response.json({
            code: 200,
            data: {
              client_order_code: reference,
              order_code: 'QTE03BOOKED',
            },
          });
        return Response.json({ code: 400, code_message: 'ORDER_NOT_FOUND' }, { status: 400 });
      }
      if (url.includes('/shop/all')) {
        calls.events.push('shop');
        return Response.json({ code: 200, data: { shops: [{ _id: '12', district_id: 10 }] } });
      }
      if (url.endsWith('/fee'))
        return Response.json({ code: 200, data: { service_fee: 27000, total: 27000 } });
      if (url.endsWith('/leadtime'))
        return new Response('{ "code":200, "data": { "leadtime":1893456000 } }');
      const body = JSON.parse(String(init.body));
      if (url.endsWith('/available-services')) {
        calls.events.push('services');
        calls.services.push(body);
        calls.now = calls.expireDuringAvailability || Date.now();
        return Response.json({ code: 200, data: [{ service_id: 23, service_type_id: 2 }] });
      }
      assert.ok(url.endsWith('/shipping-order/create'));
      calls.events.push('create');
      calls.creates.push(body);
      return calls.loseReply
        ? new Response(null, { status: 503 })
        : Response.json({ code: 200, data: { order_code: 'QTE03BOOKED' } });
    },
    undefined,
    () => calls.now
  );
  return { calls, client, gateway: new GhnCreateGateway(client) };
}

async function pickupRelease(
  db: PrismaService,
  releases: string[],
  districtless: boolean,
  active = false
) {
  const release = randomUUID();
  releases.push(release);
  await db.addressReferenceVersion.create({
    data: {
      id: release,
      label: release,
      status: active ? 'ACTIVE' : 'INACTIVE',
      activated_at: active ? new Date() : null,
      imported_by: 'fixture',
      source: 'fixture',
      dataset_version: 'fixture',
      sha256: createHash('sha256').update(release).digest('hex'),
      province_count: 1,
      district_count: Number(!districtless),
      ward_count: 1,
      units: {
        create: [
          { level: 'PROVINCE', code: '79', unit_type: 'Tỉnh', name: 'Fixture', aliases: [] },
          ...(districtless
            ? []
            : [
                {
                  level: 'DISTRICT' as const,
                  code: '760',
                  parent_code: '79',
                  unit_type: 'Huyện',
                  name: 'Fixture',
                  aliases: [],
                },
              ]),
          {
            level: 'WARD',
            code: '26734',
            parent_code: districtless ? '79' : '760',
            unit_type: 'Xã',
            name: active ? 'Renamed' : 'Fixture',
            aliases: [],
          },
        ],
      },
    },
  });
  return release;
}

type Scenario =
  | 'first'
  | 'reclaim'
  | 'found'
  | 'unknown'
  | 'within-window'
  | 'expired'
  | 'districtless';

async function prepareDraft(
  app: INestApplication,
  db: PrismaService,
  s: { id: string; order: string; account: string; owner: string },
  releases: string[],
  districtless = false
) {
  const where = { merchant_id: s.id };
  const release = await pickupRelease(db, releases, districtless);
  if (districtless) await pickupRelease(db, releases, true, true);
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
      district_code: districtless ? null : '760',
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
  return { where, warehouse, post, draft };
}

export async function assertDraftBooking(
  app: INestApplication,
  db: PrismaService,
  s: { id: string; order: string; account: string; owner: string },
  calls: ReturnType<typeof bookingCarrier>['calls'],
  releases: string[],
  scenario: Scenario
) {
  const districtless = scenario === 'districtless';
  const reclaim = scenario !== 'first' && !districtless;
  const { where, warehouse, post, draft } = await prepareDraft(app, db, s, releases, districtless);
  const fields = {
    draft_id: draft.id,
    version: draft.version,
    carrier_account_id: s.account,
    service_code: 'GHN_23',
    total_fee_vnd: 27000,
  };
  await post('orders/' + s.order + '/quote-snapshots', { ...fields, total_payable_vnd: 1 }).expect(
    400
  );
  const selectionPath = 'orders/' + s.order + '/quote-snapshots';
  const changed = await post(selectionPath, { ...fields, total_fee_vnd: 26999 }).expect(409);
  assert.equal(changed.body.error.code, 'QUOTE_CHANGED');
  assert.equal(changed.body.error.quote.total_fee_vnd, fields.total_fee_vnd);
  assert.equal(await db.quoteSnapshot.count({ where }), 0);
  const earlier = (await post(selectionPath, fields).expect(201)).body.data;
  const snapshot = (await post(selectionPath, fields).expect(201)).body.data;
  assert.notEqual(earlier.id, snapshot.id);
  const evidence = await db.quoteSnapshot.findFirstOrThrow({
    where: { ...where, id: snapshot.id },
  });
  assert.equal(snapshot.leadtime_received_at, evidence.leadtime_received_at?.toISOString());
  const booking = {
    version: draft.version,
    carrier_account_id: s.account,
    quote_snapshot_id: snapshot.id,
  };
  const create = 'shipment-drafts/' + draft.id + '/create';
  if (districtless) {
    const fee = JSON.parse(evidence.request_body);
    assert.equal(fee.from_address_v2, 'Fixture, Xã Renamed, Fixture');
    assert.equal(fee.from_ward_id_v2, 42);
    assert.deepEqual(evidence.pickup_address, {
      from_address: 'Fixture',
      from_ward_name: 'Xã Renamed',
      from_province_name: 'Fixture',
    });
    const booked = await post(create, booking).expect(200);
    assert.equal(booked.body.data.status, 'CREATED');
    for (const sent of [calls.services.at(-1), calls.creates.at(-1)]) {
      assert.equal(sent?.from_ward_id_v2, fee.from_ward_id_v2);
      assert.equal(sent?.from_address_v2, fee.from_address_v2);
    }
    assert.equal(calls.creates.at(-1)?.from_ward_name, 'Xã Renamed');
    return;
  }
  assert.equal(
    (evidence.leadtime_evidence as { response: { body: string } }).response.body,
    '{ "code":200, "data": { "leadtime":1893456000 } }'
  );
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
    if (scenario !== 'within-window')
      await db.shipmentCreateCommand.updateMany({
        where: { ...where, draft_id: draft.id },
        data: { claimed_at: new Date(Date.now() - RECONCILE_WINDOW_MS - 1) },
      });
    calls.loseReply = false;
  }
  const expiresAt = evidence.expires_at.getTime();
  const expiresInFlight = scenario === 'first' || scenario === 'reclaim';
  if (expiresInFlight) calls.expireDuringAvailability = expiresAt;
  else calls.now = expiresAt;
  if (scenario === 'found') calls.lookup = 'FOUND';
  if (scenario === 'unknown') calls.lookup = 'UNKNOWN';
  const eventsBefore = calls.events.length;
  const servicesBefore = calls.services.length;
  const result = await post(create, booking, key).expect(200);
  assert.deepEqual(calls.events.slice(eventsBefore), [
    ...(reclaim ? ['lookup'] : []),
    ...(expiresInFlight ? ['shop', 'services'] : []),
  ]);
  calls.lookup = 'NOT_FOUND';
  calls.now = Date.now();
  if (scenario === 'found' || scenario === 'unknown' || scenario === 'within-window') {
    const found = scenario === 'found';
    assert.equal(result.body.data.status, found ? 'CREATED' : 'CREATE_OUTCOME_UNKNOWN');
    assert.equal(result.body.data.waybill_code, found ? 'QTE03BOOKED' : null);
    assert.equal(result.body.data.attempt, 1);
    assert.equal(calls.creates.length, createsBefore + 1);
    await post('shipment-drafts', { source_order_id: s.order }).expect(409);
    return;
  }
  assert.equal(result.body.data.status, 'CREATE_FAILED');
  assert.equal(result.body.data.failure_code, 'QUOTE_EXPIRED');
  assert.equal(result.body.data.next_action, 'CREATE_NEW_DRAFT');
  assert.equal(result.body.data.attempt, reclaim ? 2 : 1);
  assert.equal(calls.services.length, servicesBefore + Number(expiresInFlight));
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
}

export async function assertGhtkDraftBooking(
  app: INestApplication,
  db: PrismaService,
  s: { id: string; order: string; account: string; owner: string },
  releases: string[],
  service_code: string,
  total_fee_vnd: number
) {
  await db.orderItem.create({
    data: { merchant_id: s.id, order_id: s.order, line_no: 1, name: 'Fixture', quantity: 1 },
  });
  await db.carrierCapabilityEvidence.create({
    data: {
      id: randomUUID(),
      merchant_id: s.id,
      account_id: s.account,
      environment: 'sandbox',
      capability: 'CREATE',
      support: 'SUPPORTED',
      evidence_level: 'VERIFIED_OFFICIAL',
      source: 'CARRIER_CALL',
      observed_at: new Date(),
    },
  });
  const { where, post, draft } = await prepareDraft(app, db, s, releases);
  const fields = { version: draft.version, carrier_account_id: s.account };
  const snapshot = (
    await post('orders/' + s.order + '/quote-snapshots', {
      ...fields,
      draft_id: draft.id,
      service_code,
      total_fee_vnd,
    }).expect(201)
  ).body.data;
  const evidence = await db.quoteSnapshot.findFirstOrThrow({
    where: { ...where, id: snapshot.id },
  });
  const booked = await post('shipment-drafts/' + draft.id + '/create', {
    ...fields,
    quote_snapshot_id: snapshot.id,
  }).expect(200);
  assert.equal(booked.body.data.status, 'CREATED');
  return evidence.response_body;
}
