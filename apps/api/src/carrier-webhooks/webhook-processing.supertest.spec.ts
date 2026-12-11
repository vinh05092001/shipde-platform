import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import request from 'supertest';

const injectedUrl = process.env.DATABASE_URL?.trim();
test('signed and native GHN callbacks share the polling ledger, survive competing claims and expire only the bytes', async (t) => {
  const url =
    injectedUrl ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(
    url && URL.canParse(url) && /^postgres(?:ql)?:$/.test(new URL(url).protocol),
    '[FAIL_CLOSED] Inject DATABASE_URL for a test database'
  );
  const { PrismaService } = await import('../prisma/prisma.service');
  const { CarrierVault } = await import('../carrier-accounts/carrier-vault');
  const { RateLimitService } = await import('../auth/rate-limit.service');
  const { CarrierWebhooksController } = await import('./carrier-webhooks.controller');
  const { CarrierWebhooksService } = await import('./carrier-webhooks.service');
  const { CarrierWebhookProcessor } = await import('./webhook-processor');
  const { ghnCallbackCredential } = await import('./ghn-webhook-auth');
  const { ViettelStatus } = await import('../viettel-post/viettel-status');
  const { registerWebhookBodyReader } = await import('./webhook-body-reader');
  const { sign, EVENT_ID_HEADER, TIMESTAMP_HEADER, SIGNATURE_HEADER } = await import(
    './webhook-signature'
  );
  const { poller } = await import('../tracking-poll/tracking-poll.support.spec');
  const db = new PrismaService({ datasourceUrl: url });
  const vault = new CarrierVault(randomBytes(32));
  const module = await Test.createTestingModule({
    controllers: [CarrierWebhooksController],
    providers: [
      CarrierWebhooksService,
      { provide: PrismaService, useValue: db },
      { provide: CarrierVault, useValue: vault },
      { provide: RateLimitService, useValue: new RateLimitService() },
      // The controller also serves Viettel Post; this GHN suite runs without its receiver.
      { provide: ViettelStatus, useValue: null },
    ],
  }).compile();
  const app = module.createNestApplication();
  registerWebhookBodyReader(app);
  await app.init();
  const shop = randomUUID();
  const foreign = randomUUID();
  const unknownStatus = 'unknown-' + randomUUID();
  t.after(async () => {
    try {
      await db.merchant.deleteMany({ where: { id: { in: [shop, foreign] } } });
      await db.trackingUnmappedStatus.deleteMany({
        where: { carrier_code: 'GHN', raw_status: unknownStatus },
      });
    } finally {
      await app.close();
    }
  });
  await db.merchant.createMany({
    data: [shop, foreign].map((id) => ({ id, code: id, name: 'Fixture' })),
  });
  const account = async (merchant_id: string) =>
    db.carrierAccount.create({
      data: {
        merchant_id,
        status: 'ACTIVE',
        carrier_code: 'GHN',
        label: randomUUID(),
        encrypted_credentials: '-',
        external_account_ref: merchant_id === shop ? '1042' : '2042',
      },
    });
  const own = await account(shop);
  const other = await account(foreign);
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      order_code: randomUUID(),
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const shipment = await db.shipment.create({
    data: {
      merchant_id: shop,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: own.id,
      tracking_code: randomUUID().toUpperCase(),
      current_status: 'PICKING',
    },
  });
  const when = new Date(Date.now() - 60000);
  const send = (status: string, id = randomUUID(), acct = own.id, at = when) => {
    const body = JSON.stringify({
      OrderCode: shipment.tracking_code,
      Status: status,
      Time: at.toISOString(),
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    return request(app.getHttpServer())
      .post('/api/v1/carrier-webhooks/' + acct)
      .set('Content-Type', 'application/json')
      .set(EVENT_ID_HEADER, id)
      .set(TIMESTAMP_HEADER, timestamp)
      .set(
        SIGNATURE_HEADER,
        'v1=' + sign(vault.webhookSecret(acct), timestamp, id, Buffer.from(body))
      )
      .send(body);
  };
  const nativeHeader = (acct: string, version = 1) =>
    `Bearer v${version}.${ghnCallbackCredential(vault.webhookSecret(acct, version)).toString('hex')}`;
  const nativeBody = {
    ShopID: 1042,
    OrderCode: shipment.tracking_code,
    Type: 'switch_status',
    Status: 'delivered',
    Time: new Date(when.getTime() + 1000).toISOString(),
  };
  const native = (acct: string, authorization: string | null, body = nativeBody) => {
    const req = request(app.getHttpServer())
      .post('/api/v1/carrier-webhooks/ghn/' + acct)
      .set('Content-Type', 'application/json');
    if (authorization) req.set('Authorization', authorization);
    return req.send(body);
  };
  const worker = new CarrierWebhookProcessor(db, { CARRIER_WEBHOOK_RETENTION_DAYS: 2 });
  const replica = new CarrierWebhookProcessor(db, { CARRIER_WEBHOOK_RETENTION_DAYS: 2 });
  const row = (id: string) => db.carrierWebhookEvent.findUniqueOrThrow({ where: { id } });
  const current = () => db.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
  const events = () =>
    db.shipmentEvent.findMany({
      where: { shipment_id: shipment.id },
      orderBy: { occurred_at: 'asc' },
    });

  // The real poller writes the first occurrence using a deterministic carrier source.
  const polling = poller(
    {
      carriers: ['GHN'],
      track: async () => ({
        kind: 'EVENTS',
        events: [{ raw_status: 'transporting', occurred_at: when }],
      }),
    },
    db
  ).poller;
  assert.equal((await polling.run({ merchantId: shop })).stored, 1);
  assert.equal((await current()).current_status, 'PICKING');
  const key = randomUUID();
  const accepted = await send('transporting', key).expect(202);
  const id: string = accepted.body.data.event_id;
  const unknown = (await send(unknownStatus).expect(202)).body.data.event_id;
  await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM carrier_webhook_events WHERE id = ${id}::uuid FOR UPDATE`;
      await worker.run();
      assert.equal((await row(id)).attempts, 0);
      assert.equal((await row(unknown)).last_error, 'RAW_STATUS_NOT_MAPPED');
    },
    { timeout: 30000 }
  );
  await Promise.all([worker.run(), replica.run()]);
  assert.equal((await row(id)).attempts, 1);
  assert.equal((await row(id)).status, 'PROCESSED');
  assert.equal((await current()).current_status, 'IN_TRANSIT');
  assert.deepEqual(
    (await events()).map((e) => [e.source, e.normalized_status]),
    [['POLLING', 'IN_TRANSIT']]
  );

  const staleAt = new Date(when.getTime() - 500);
  const staleFailure = (await send('delivery_fail', randomUUID(), own.id, staleAt).expect(202)).body
    .data.event_id;
  await worker.run();
  assert.equal((await row(staleFailure)).status, 'PROCESSED');
  assert.equal(await db.exceptionCase.count({ where: { shipment_id: shipment.id } }), 0);

  const failedAt = new Date(when.getTime() + 500);
  const failure = (await send('delivery_fail', randomUUID(), own.id, failedAt).expect(202)).body
    .data.event_id;
  await send('delivery_fail', randomUUID(), own.id, failedAt).expect(202);
  await Promise.all([worker.run(), replica.run()]);
  assert.equal((await row(failure)).status, 'PROCESSED');
  assert.equal((await current()).current_status, 'IN_TRANSIT'); // The booking projection is coarse.
  const cases = await db.exceptionCase.findMany({ where: { shipment_id: shipment.id } });
  assert.equal(cases.length, 1);
  assert.equal(cases[0].exception_type, 'DELIVERY_FAIL');
  assert.equal(cases[0].merchant_id, shop);
  assert.equal(cases[0].status, 'OPEN');
  assert.equal(cases[0].carrier_raw_reason, 'delivery_fail');
  assert.deepEqual(cases[0].deadline_at, new Date(failedAt.getTime() + 12 * 3600000));
  assert.equal(
    await db.auditLog.count({
      where: { merchant_id: shop, entity_id: cases[0].id, action: 'EXCEPTION_CASE_OPENED' },
    }),
    1
  );
  assert.equal(
    (await events()).filter(
      (e) => e.raw_status === 'delivery_fail' && e.occurred_at.getTime() === failedAt.getTime()
    ).length,
    1
  );

  const delivered = new Date(when.getTime() + 1000);
  await request(app.getHttpServer())
    .post('/api/v1/carrier-webhooks/' + own.id)
    .set('Authorization', nativeHeader(own.id))
    .send(nativeBody)
    .expect(401);
  await native(own.id, null).expect(401);
  await native(other.id, nativeHeader(own.id)).expect(401);
  await native(own.id, nativeHeader(own.id), { ...nativeBody, ShopID: 2042 }).expect(401);
  await native(own.id, nativeHeader(own.id), { ...nativeBody, Type: 'cod' }).expect(400);
  await native(own.id, nativeHeader(own.id, 2)).expect(401);
  await native(own.id, 'Bearer v1.' + vault.webhookSecret(own.id).toString('hex')).expect(401);
  assert.equal(
    await db.carrierWebhookEvent.count({
      where: { signed_at: null, merchant_id: { in: [shop, foreign] } },
    }),
    0
  );
  const nativeId = (await native(own.id, nativeHeader(own.id)).expect(202)).body.data.event_id;
  const saved = await row(nativeId);
  assert.equal(saved.signed_at, null);
  assert.equal(saved.sender_signature, null);
  assert.equal(saved.timestamp_text, null);
  assert.ok(saved.raw_body);
  assert.ok(!Buffer.from(saved.raw_body).includes(nativeHeader(own.id)));
  const nativeReplay = await native(own.id, nativeHeader(own.id)).expect(200);
  assert.equal(nativeReplay.body.data.event_id, nativeId);
  await native(own.id, nativeHeader(own.id), { ...nativeBody, Status: 'returned' }).expect(409);
  await db.carrierAccount.update({
    where: { id: own.id },
    data: {
      webhook_secret_version: 2,
      webhook_secret_previous_version: 1,
      webhook_secret_previous_expires_at: new Date(Date.now() + 60_000),
    },
  });
  await native(own.id, nativeHeader(own.id, 1)).expect(200);
  await native(own.id, nativeHeader(own.id, 2)).expect(200);
  await db.carrierAccount.update({
    where: { id: own.id },
    data: { webhook_secret_previous_expires_at: new Date(Date.now() - 60_000) },
  });
  await native(own.id, nativeHeader(own.id, 1)).expect(401);
  // Leave the signed fixture on its initial version for the rest of this test.
  await db.carrierAccount.update({
    where: { id: own.id },
    data: {
      webhook_secret_version: 1,
      webhook_secret_previous_version: null,
      webhook_secret_previous_expires_at: null,
    },
  });
  // The separately signed path still accepts its own credentials; projection dedupes the scan.
  await send('delivered', randomUUID(), own.id, delivered).expect(202);
  await Promise.all([worker.run(), replica.run()]);
  await send('picked', randomUUID(), own.id, new Date(when.getTime() - 1000)).expect(202);
  const otherId = (await send('returned', randomUUID(), other.id).expect(202)).body.data.event_id;
  await worker.run();
  const latest = await current();
  assert.equal(latest.current_status, 'DELIVERED');
  assert.deepEqual(latest.delivered_at, delivered);
  assert.equal(latest.version, shipment.version + 2);
  assert.deepEqual(
    (await events()).map((e) => [e.source, e.raw_status]),
    [
      ['WEBHOOK', 'picked'],
      ['WEBHOOK', 'delivery_fail'],
      ['POLLING', 'transporting'],
      ['WEBHOOK', 'delivery_fail'],
      ['WEBHOOK', 'delivered'],
    ]
  );
  const retry = await row(otherId);
  assert.equal(retry.last_error, 'SHIPMENT_NOT_FOUND');
  assert.equal(retry.status, 'FAILED');
  assert.ok(retry.next_attempt_at > new Date());
  assert.equal(retry.processed_at, null);
  await db.carrierWebhookEvent.update({
    where: { id: otherId },
    data: { attempts: 7, next_attempt_at: new Date(0) },
  });
  await worker.run();
  assert.equal((await row(otherId)).status, 'DEAD_LETTER');
  assert.equal((await row(otherId)).attempts, 8);

  // Fail the projection after createMany succeeds. The event must roll back with it.
  const returnedId = (
    await send('returned', randomUUID(), own.id, new Date(when.getTime() + 2000)).expect(202)
  ).body.data.event_id;
  await db.shipment.update({ where: { id: shipment.id }, data: { version: 2147483647 } });
  await worker.run();
  const rolledBack = await row(returnedId);
  assert.equal(rolledBack.last_error, 'PROCESSING_ERROR');
  assert.equal(rolledBack.status, 'FAILED');
  assert.equal((await events()).length, 5);
  assert.equal((await current()).current_status, 'DELIVERED');
  await db.shipment.update({ where: { id: shipment.id }, data: { version: latest.version } });
  await db.carrierWebhookEvent.update({
    where: { id: returnedId },
    data: { next_attempt_at: new Date(0) },
  });
  await worker.run();
  assert.equal((await row(returnedId)).status, 'PROCESSED');
  assert.equal((await row(returnedId)).attempts, 2);
  assert.equal((await events()).length, 6);
  assert.equal((await current()).current_status, 'RETURNED');

  await db.carrierWebhookEvent.update({
    where: { id },
    data: { processed_at: new Date(Date.now() - 3 * 86400000) },
  });
  await worker.run();
  assert.equal((await row(id)).raw_body, null);
  assert.ok((await row(unknown)).raw_body);
  const replay = await send('transporting', key).expect(200);
  assert.equal(replay.body.data.event_id, id);
  await send('returned', key).expect(409);
  assert.equal((await row(id)).attempts, 1);
});
