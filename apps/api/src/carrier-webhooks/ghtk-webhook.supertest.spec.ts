import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';

const injectedUrl = process.env.DATABASE_URL?.trim();

test('native GHTK HTTP callback preserves form/JSON, scopes auth, and projects one scan per event', async (t) => {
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
  const { ViettelStatus } = await import('../viettel-post/viettel-status');
  const { CarrierWebhooksController } = await import('./carrier-webhooks.controller');
  const { CarrierWebhooksService } = await import('./carrier-webhooks.service');
  const { CarrierWebhookProcessor } = await import('./webhook-processor');
  const { registerWebhookBodyReader } = await import('./webhook-body-reader');
  const { ghtkCallbackCredential } = await import('./ghtk-webhook-auth');

  const db = new PrismaService({ datasourceUrl: url });
  const vault = new CarrierVault(randomBytes(32));
  const module = await Test.createTestingModule({
    controllers: [CarrierWebhooksController],
    providers: [
      CarrierWebhooksService,
      { provide: PrismaService, useValue: db },
      { provide: CarrierVault, useValue: vault },
      { provide: RateLimitService, useValue: new RateLimitService() },
      { provide: ViettelStatus, useValue: null },
    ],
  }).compile();
  const app = module.createNestApplication();
  registerWebhookBodyReader(app);
  const downstream: string[] = [];
  app.use((req: Request, _res: Response, next: NextFunction) => {
    downstream.push(req.url, req.originalUrl);
    next();
  });
  await app.init();

  const shop = randomUUID();
  t.after(async () => {
    try {
      await db.merchant.deleteMany({ where: { id: shop } });
    } finally {
      await app.close();
      await db.$disconnect();
    }
  });
  await db.merchant.create({ data: { id: shop, code: shop, name: 'GHTK fixture' } });
  const account = (carrier_code: 'GHTK' | 'GHN') =>
    db.carrierAccount.create({
      data: {
        merchant_id: shop,
        status: 'ACTIVE',
        carrier_code,
        label: randomUUID(),
        encrypted_credentials: '-',
      },
    });
  const ghtk = await account('GHTK');
  const otherGhtk = await account('GHTK');
  const ghn = await account('GHN');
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
      carrier_code: 'GHTK',
      carrier_account_id: ghtk.id,
      tracking_code: 'S1.A1.' + randomUUID().toUpperCase(),
      current_status: 'PICKING',
    },
  });
  const pickedAt = new Date(Date.now() - 60_000);
  const deliveryAt = new Date(pickedAt.getTime() + 1_000);
  const form = new URLSearchParams({
    label_id: shipment.tracking_code,
    partner_id: 'SHOP-FIXTURE',
    status_id: '3',
    action_time: new Date(pickedAt.getTime() + 7 * 3_600_000).toISOString().slice(0, -1) + '+07:00',
    reason: 'Đã lấy hàng',
  })
    .toString()
    .replace('%2B07%3A00', '+07:00');
  const json = JSON.stringify({
    label_id: shipment.tracking_code,
    status_id: 5,
    action_time: deliveryAt.toISOString(),
  });
  const credential = (id: string, version = 1) =>
    'v' + version + '.' + ghtkCallbackCredential(vault.webhookSecret(id, version)).toString('hex');
  const prefix = '/api/v1/carrier-webhooks';
  const formMime = 'application/x-www-form-urlencoded; charset=utf-8';
  const post = (id: string, query: string, raw = form, mime = formMime) =>
    request(app.getHttpServer())
      .post(prefix + '/ghtk/' + id + query)
      .set('Content-Type', mime)
      .send(raw);
  const key = credential(ghtk.id);
  const route = '?hash=' + key;
  const badKey = 'v1.' + '0'.repeat(64);

  for (const [id, query] of [
    [ghtk.id, ''],
    [ghtk.id, '?hash=' + badKey],
    [ghtk.id, '?hash=v1.' + vault.webhookSecret(ghtk.id).toString('hex')],
    [ghtk.id, route + '&hash=' + key],
    [otherGhtk.id, route],
    [ghn.id, '?hash=' + credential(ghn.id)],
  ]) {
    const res = await post(id, query).expect(401);
    assert.equal(res.body.error.code, 'WEBHOOK_SIGNATURE_INVALID');
    assert.equal(JSON.stringify(res.body).includes(query.slice(6) || key), false);
  }
  assert.equal(await db.carrierWebhookEvent.count({ where: { merchant_id: shop } }), 0);
  await post(ghtk.id, route, form + '&status_id=9').expect(400);
  await post(ghtk.id, route, form + '&reason_code=%FF').expect(400);
  await post(ghtk.id, route, form + '&hash=' + key).expect(400);
  await post(ghtk.id, route, form + '&reason_code=' + key).expect(400);
  await post(ghtk.id, route, form, 'application/x-www-form-urlencoded; charset=iso-8859-1').expect(
    400
  );
  await post(ghtk.id, route).set('Content-Encoding', 'identity').expect(400);
  await post(ghtk.id, route, form + '&x=' + 'a'.repeat(64 * 1024)).expect(413);
  await request(app.getHttpServer())
    .post(prefix + '/' + ghtk.id)
    .set('Content-Type', formMime)
    .send(form)
    .expect(400);
  await request(app.getHttpServer())
    .post(prefix + '/ghn/' + ghn.id)
    .set('Content-Type', formMime)
    .send(form)
    .expect(400);
  await request(app.getHttpServer())
    .post(prefix + '/viettel-post/' + ghtk.id)
    .set('Content-Type', formMime)
    .send(form)
    .expect(400);

  const accepted = (await post(ghtk.id, route).expect(200)).body.data;
  assert.equal(accepted.status, 'ACCEPTED');
  const duplicate = (await post(ghtk.id, route).expect(200)).body.data;
  assert.equal(duplicate.status, 'DUPLICATE');
  assert.equal(duplicate.event_id, accepted.event_id);
  await post(ghtk.id, route, form.replace('+l', '%20l')).expect(409);

  // The old credential can deliver only during the existing version overlap.
  await db.carrierAccount.update({
    where: { id: ghtk.id },
    data: {
      webhook_secret_version: 2,
      webhook_secret_previous_version: 1,
      webhook_secret_previous_expires_at: new Date(Date.now() + 120_000),
    },
  });
  await post(ghtk.id, route).expect(200);
  await db.carrierAccount.update({
    where: { id: ghtk.id },
    data: { webhook_secret_previous_expires_at: new Date(Date.now() - 120_000) },
  });
  await post(ghtk.id, route).expect(401);
  const delivered = (
    await post(ghtk.id, '?hash=' + credential(ghtk.id, 2), json, 'application/json').expect(200)
  ).body.data;
  assert.equal(delivered.status, 'ACCEPTED');
  assert.ok(downstream.every((url) => !url.includes('?') && !url.includes(key)));

  const read = (id: string) => db.carrierWebhookEvent.findUniqueOrThrow({ where: { id } });
  for (const [id, raw] of [
    [accepted.event_id, form],
    [delivered.event_id, json],
  ]) {
    const row = await read(id);
    assert.equal(Buffer.from(row.raw_body!).toString('utf8'), raw);
    assert.equal(row.merchant_id, shop);
    assert.match(row.provider_event_id ?? '', /^ghtk-[a-f0-9]{64}$/);
    assert.equal(row.signed_at, null);
    assert.equal(row.timestamp_text, null);
    assert.equal(row.sender_signature, null);
  }
  await new CarrierWebhookProcessor(db, { CARRIER_WEBHOOK_RETENTION_DAYS: 2 }).run();
  assert.equal((await read(accepted.event_id)).status, 'PROCESSED');
  assert.equal((await read(delivered.event_id)).status, 'PROCESSED');
  const updated = await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
  assert.equal(updated.current_status, 'DELIVERED');
  assert.deepEqual(updated.delivered_at, deliveryAt);
  assert.equal(
    await db.shipmentEvent.count({ where: { shipment_id: shipment.id, source: 'WEBHOOK' } }),
    2
  );
});
