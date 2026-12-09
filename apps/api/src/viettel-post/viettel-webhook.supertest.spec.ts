import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import request from 'supertest';

const injectedUrl = process.env.DATABASE_URL?.trim();

/**
 * Review 1276 #7: the Viettel Post receiver authenticates the route's own account. Through the
 * route-scoped raw-body reader and the real controller, account A's token on account B's route is
 * refused and B receives no writes, while A's token on A's route is stored for A only.
 */
test('a Viettel Post callback signed for one shop cannot write to another shop over HTTP', async (t) => {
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
  const { CapabilityRegistry } = await import('../carrier-capabilities/capability-registry');
  const { RateLimitService } = await import('../auth/rate-limit.service');
  const { CarrierWebhooksController } = await import(
    '../carrier-webhooks/carrier-webhooks.controller'
  );
  const { CarrierWebhooksService } = await import('../carrier-webhooks/carrier-webhooks.service');
  const { registerWebhookBodyReader } = await import('../carrier-webhooks/webhook-body-reader');
  const { ViettelStatus } = await import('./viettel-status');
  const db = new PrismaService({ datasourceUrl: url });
  const vault = new CarrierVault(randomBytes(32));
  const registry = new CapabilityRegistry(db);
  const module = await Test.createTestingModule({
    controllers: [CarrierWebhooksController],
    providers: [
      { provide: CarrierWebhooksService, useValue: {} },
      { provide: RateLimitService, useValue: new RateLimitService() },
      { provide: ViettelStatus, useValue: new ViettelStatus(db, vault, registry, 'sandbox') },
    ],
  }).compile();
  const app = module.createNestApplication();
  registerWebhookBodyReader(app);
  await app.init();
  const shopA = randomUUID();
  const shopB = randomUUID();
  t.after(async () => {
    try {
      await db.merchant.deleteMany({ where: { id: { in: [shopA, shopB] } } });
    } finally {
      await app.close();
      await db.$disconnect();
    }
  });
  await db.merchant.createMany({
    data: [shopA, shopB].map((id) => ({ id, code: id, name: 'Fixture' })),
  });
  const observedAt = new Date();
  const account = async (merchant_id: string) => {
    const created = await db.carrierAccount.create({
      data: {
        merchant_id,
        status: 'ACTIVE',
        carrier_code: 'VIETTEL_POST',
        environment: 'sandbox',
        permission_profile: 'OBSERVE',
        external_account_ref: '21',
        label: randomUUID(),
        encrypted_credentials: '-',
      },
    });
    await registry.record({
      merchant_id,
      account_id: created.id,
      environment: 'sandbox',
      capability: 'STATUS_WEBHOOK',
      support: 'SUPPORTED',
      evidence_level: 'VERIFIED_PARTNER',
      source: 'PARTNER_CONFIRMATION',
      observed_at: observedAt,
    });
    return created;
  };
  const a = await account(shopA);
  const b = await account(shopB);
  const tokenOf = (id: string) => vault.webhookSecret(id, 1).toString('hex');
  const scan = (token: string) =>
    JSON.stringify({
      TOKEN: token,
      DATA: {
        ORDER_NUMBER: 900000001,
        ORDER_STATUS: 200,
        ORDER_STATUSDATE: '09/12/2026 08:30:00',
      },
    });
  const post = (route: string, token: string) =>
    request(app.getHttpServer())
      .post(`/api/v1/carrier-webhooks/viettel-post/${route}?key_version=1`)
      .set('Content-Type', 'application/json')
      .send(scan(token));
  const rowsOf = (merchant_id: string) =>
    db.viettelPostStatusEvent.count({ where: { merchant_id } });

  const forged = await post(b.id, tokenOf(a.id));
  assert.equal(forged.status, 401);
  assert.equal(forged.body.error?.code, 'WEBHOOK_SIGNATURE_INVALID');
  assert.equal(await rowsOf(shopB), 0);
  assert.equal(await rowsOf(shopA), 0);

  const own = await post(a.id, tokenOf(a.id));
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.data, { status: 'ACCEPTED' });
  assert.equal(await rowsOf(shopA), 1);
  assert.equal(await rowsOf(shopB), 0);
  assert.equal(await db.viettelPostStatusEvent.count({ where: { carrier_account_id: b.id } }), 0);
});
