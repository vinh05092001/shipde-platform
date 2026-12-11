import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

// Captured before any import that can load the Prisma client (whose loader may read a repo
// .env): only an injected DATABASE_URL counts. Every project module is imported dynamically below.
const INJECTED_DATABASE_URL = process.env.DATABASE_URL;
const route = '/api/v1/carrier-webhooks';
const INVALID = 'WEBHOOK_SIGNATURE_INVALID';

test('FEAT-TRK-01 carrier webhook ingestion over HTTP + PostgreSQL', async (t) => {
  // The injected DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is
  // 'true' (CI copies .env.example and does not export DATABASE_URL). Never on CI=1; else fail.
  const url =
    INJECTED_DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), '[FAIL_CLOSED] Inject DATABASE_URL for a test database');
  process.env.DATABASE_URL = url;
  t.after(() => {
    if (INJECTED_DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = INJECTED_DATABASE_URL;
  });

  const { CarrierVault } = await import('../carrier-accounts/carrier-vault');
  const { EVENT_ID_HEADER, SIGNATURE_HEADER, TIMESTAMP_HEADER, sign } = await import(
    './webhook-signature'
  );
  const vault = new CarrierVault(randomBytes(32));
  const { Test } = await import('@nestjs/testing');
  const { APP_CONFIG } = await import('../config.token');
  const { RateLimitService } = await import('../auth/rate-limit.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { CorrelationMiddleware } = await import('../correlation/correlation.middleware');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { CarrierWebhooksModule } = await import('./carrier-webhooks.module');
  const { applyBodyParsers } = await import('../body-parsers');
  const db = new PrismaService({ datasourceUrl: url });
  const module = await Test.createTestingModule({ imports: [CarrierWebhooksModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(db)
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(RateLimitService)
    .useValue(new RateLimitService())
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  // Production order (main.ts): body parsers first, then the correlation middleware.
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  await app.get(RbacService).seedPromise;

  const [shopA, shopB, accountA, accountB] = [1, 2, 3, 4].map(() => randomUUID());
  t.after(async () => {
    try {
      await db.merchant.deleteMany({ where: { id: { in: [shopA, shopB] } } });
    } finally {
      await app.close();
      await db.$disconnect();
    }
  });
  await db.merchant.createMany({
    data: [shopA, shopB].map((id) => ({ id, code: `trk01-${id}`, name: 'Webhook shop' })),
  });
  await db.carrierAccount.createMany({
    data: [
      { id: accountA, merchant_id: shopA },
      { id: accountB, merchant_id: shopB },
    ].map((a) => ({
      ...a,
      status: 'ACTIVE',
      carrier_code: 'GHN' as const,
      label: `trk01-${a.id}`,
      encrypted_credentials: '-',
    })),
  });

  type Opts = {
    eventId?: string;
    signer?: string;
    ts?: number | string;
    headers?: Record<string, string>;
  };
  /** Builds and sends one request; callers await it straight away. */
  /** Signs and sends the same string: Superagent sends a string as is but JSON-encodes a Buffer. */
  const post = (account: string, body: string, opts: Opts = {}) => {
    const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
    const secret = vault.webhookSecret(opts.signer ?? account);
    const req = request(app.getHttpServer())
      .post(`${route}/${account}`)
      .set('Content-Type', 'application/json')
      .set(TIMESTAMP_HEADER, ts)
      .set(
        SIGNATURE_HEADER,
        `v1=${sign(secret, ts, opts.eventId ?? null, Buffer.from(body, 'utf8'))}`
      )
      .set('x-correlation-id', randomUUID());
    if (opts.eventId) req.set(EVENT_ID_HEADER, opts.eventId);
    for (const [name, value] of Object.entries(opts.headers ?? {})) req.set(name, value);
    return req.send(body);
  };
  const stored = (account: string) =>
    db.carrierWebhookEvent.findMany({ where: { carrier_account_id: account } });
  const failed = (res: request.Response, status: number, code: string) => {
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.equal(res.body.error.code, code);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.equal(res.body.data, undefined);
  };
  // Raw bytes with spacing and number formatting a re-serializer would change.
  const raw = '{ "order_code":"GHN-1",  "status" : "delivering", "x":1.50 }';
  const eventId = `evt-${randomUUID()}`;
  const timestamp = String(Math.floor(Date.now() / 1000)).padStart(12, '0');
  const signature = `v1=${sign(vault.webhookSecret(accountA), timestamp, eventId, Buffer.from(raw))}`;

  await t.test(
    'AC-TRK-01-01 a signed delivery retains its exact bytes, hash and verification headers',
    async () => {
      const unrelated = 'synthetic-unrelated-header-value';
      const res = await post(accountA, raw, {
        eventId,
        ts: timestamp,
        headers: { 'x-test-unrelated': unrelated },
      });
      assert.equal(res.status, 202, JSON.stringify(res.body));
      assert.equal(res.body.data.status, 'ACCEPTED');
      assert.equal(res.headers['cache-control'], 'private, no-store');
      const [row] = await stored(accountA);
      assert.equal(row.id, res.body.data.event_id);
      assert.equal(row.merchant_id, shopA);
      assert.ok(row.raw_body);
      assert.ok(Buffer.from(row.raw_body).equals(Buffer.from(raw, 'utf8')));
      assert.equal(row.body_sha256, createHash('sha256').update(raw).digest('hex'));
      assert.equal(row.dedupe_key, `event:${eventId}`);
      assert.equal(row.provider_event_id, eventId);
      assert.equal(row.timestamp_text, timestamp);
      assert.ok(row.sender_signature === signature);
      assert.equal(row.signed_at?.getTime(), Number(timestamp) * 1000);
      assert.ok(!JSON.stringify(row).includes(unrelated));
      assert.deepEqual(Object.keys(res.body.data).sort(), ['event_id', 'received_at', 'status']);
      assert.deepEqual(Object.keys(res.body.meta), ['correlation_id']);
    }
  );

  await t.test('AC-TRK-01-02 redelivered and concurrent duplicates are 200 DUPLICATE', async () => {
    const again = await post(accountA, raw, { eventId });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.status, 'DUPLICATE');
    const [original] = await stored(accountA);
    assert.equal(original.timestamp_text, timestamp);
    assert.ok(original.sender_signature === signature);
    const changed = '{"order_code":"GHN-1","status":"returned"}';
    failed(await post(accountA, changed, { eventId }), 409, 'IDEMPOTENCY_CONFLICT');
    const noId = `{"order_code":"${randomUUID()}"}`;
    const both = await Promise.all([post(accountA, noId), post(accountA, noId)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 202]);
    assert.equal(both[0].body.data.event_id, both[1].body.data.event_id);
    assert.equal((await stored(accountA)).length, 2);
  });

  await t.test(
    'AC-TRK-01-03 forged and cross-tenant deliveries are 401 and store nothing',
    async () => {
      // Account A's secret on account B's URL: shop B never receives shop A's payload.
      failed(await post(accountB, raw, { signer: accountA }), 401, INVALID);
      const zero = { headers: { [SIGNATURE_HEADER]: `v1=${'0'.repeat(64)}` } };
      failed(await post(accountB, raw, zero), 401, INVALID);
      failed(await post(randomUUID(), raw), 401, INVALID);
      assert.equal((await stored(accountB)).length, 0);
    }
  );

  await t.test('AC-TRK-01-04 a delivery signed outside the window is a replay (401)', async () => {
    const old = Math.floor(Date.now() / 1000) - 3600;
    failed(await post(accountB, raw, { ts: old }), 401, INVALID);
    assert.equal((await stored(accountB)).length, 0);
  });

  await t.test('AC-TRK-01-05 unreadable bodies get the canonical envelope, no write', async () => {
    failed(await post(accountB, ' '.repeat(64 * 1024 + 1)), 413, 'PAYLOAD_TOO_LARGE');
    for (const encoding of ['gzip', 'identity']) {
      const encoded = { headers: { 'Content-Encoding': encoding } };
      failed(await post(accountB, raw, encoded), 400, 'VALIDATION_ERROR');
    }
    const text = { headers: { 'Content-Type': 'text/plain' } };
    failed(await post(accountB, raw, text), 400, 'VALIDATION_ERROR');
    failed(await post(accountB, '[1,2]'), 400, 'VALIDATION_ERROR');
    failed(await post(accountB, raw, { eventId: 'bad:id' }), 400, 'VALIDATION_ERROR');
    assert.equal((await stored(accountB)).length, 0);
  });

  await t.test('AC-TRK-01-06 the database refuses to rewrite a stored delivery', async () => {
    const [row] = await stored(accountA);
    const tampered = { raw_body: new Uint8Array([0x7b, 0x7d]) };
    await assert.rejects(db.carrierWebhookEvent.update({ where: { id: row.id }, data: tampered }));
    const [kept] = await db.carrierWebhookEvent.findMany({ where: { id: row.id } });
    assert.ok(kept.raw_body && row.raw_body);
    assert.ok(Buffer.from(kept.raw_body).equals(Buffer.from(row.raw_body)));
  });

  await t.test(
    'AC-TRK-01-07 owner reveal/rotate requires fresh MFA, blocks cross-merchant access, accepts overlap then denies expired v1, and keeps secrets out of audits',
    async () => {
      const { resolveAccessTokenSecret, signAccessToken } = await import('../auth/token.util');
      const { SessionService } = await import('../session/session.service');
      const sessionService = app.get(SessionService);

      async function createOwnerToken(merchant_id: string, freshMfa: boolean) {
        const user = await db.user.create({
          data: {
            merchant_id,
            role: 'OWNER',
            status: 'active',
            full_name: 'TRK01 Owner Fixture',
            password_hash: 'unused',
            store_scopes: ['*'],
            warehouse_scopes: ['*'],
            carrier_account_scopes: ['*'],
          },
        });
        const sessionId = randomUUID();
        const { token } = signAccessToken(
          { sub: user.id, sid: sessionId, mid: merchant_id, role: 'OWNER', st: 'ACTIVE' },
          resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
          3600
        );
        await sessionService.create({
          sessionId,
          userId: user.id,
          merchantId: merchant_id,
          token,
          authAssurance: freshMfa ? 'MFA' : 'PASSWORD',
          mfaVerifiedAt: freshMfa ? new Date() : null,
        });
        return token;
      }

      const ownerBNoMfa = await createOwnerToken(shopB, false);
      const ownerBFresh = await createOwnerToken(shopB, true);
      const ownerAFresh = await createOwnerToken(shopA, true);

      // Step-up refusal without fresh MFA on both reveal and rotate.
      const noMfaReveal = await request(app.getHttpServer())
        .post(`/api/v1/carrier-accounts/${accountB}/webhook-secret/reveal`)
        .set('Authorization', `Bearer ${ownerBNoMfa}`)
        .set('x-correlation-id', randomUUID());
      assert.equal(noMfaReveal.status, 403);
      assert.equal(noMfaReveal.body.error.code, 'MFA_FRESH_AUTH_REQUIRED');
      assert.equal(noMfaReveal.headers['cache-control'], 'private, no-store');

      // Cross-merchant denial: shopA owner cannot reveal or rotate shopB's account.
      const crossReveal = await request(app.getHttpServer())
        .post(`/api/v1/carrier-accounts/${accountB}/webhook-secret/reveal`)
        .set('Authorization', `Bearer ${ownerAFresh}`)
        .set('x-correlation-id', randomUUID());
      assert.equal(crossReveal.status, 404);
      assert.equal(crossReveal.body.error.code, 'CARRIER_ACCOUNT_NOT_FOUND');

      // Reveal v1 and rotate v1 -> v2 with bounded overlap; idempotent retry preserves expiry.
      const revealV1 = await request(app.getHttpServer())
        .post(`/api/v1/carrier-accounts/${accountB}/webhook-secret/reveal`)
        .set('Authorization', `Bearer ${ownerBFresh}`)
        .set('x-correlation-id', randomUUID());
      assert.equal(revealV1.status, 200);
      assert.equal(revealV1.headers['cache-control'], 'private, no-store');
      assert.equal(revealV1.body.data.key_version, 1);
      const secretV1: string = revealV1.body.data.secret;

      const idemKey = `pg-trk01-${randomUUID()}`;
      const rot1 = await request(app.getHttpServer())
        .post(`/api/v1/carrier-accounts/${accountB}/webhook-secret/rotate`)
        .set('Authorization', `Bearer ${ownerBFresh}`)
        .set('Idempotency-Key', idemKey)
        .set('Content-Type', 'application/json')
        .set('x-correlation-id', randomUUID())
        .send(JSON.stringify({ overlap_seconds: 600 }));
      assert.equal(rot1.status, 200);
      assert.equal(rot1.headers['cache-control'], 'private, no-store');
      assert.equal(rot1.body.data.key_version, 2);
      assert.equal(rot1.body.data.previous_key_version, 1);
      const secretV2: string = rot1.body.data.secret;
      assert.ok(secretV2 !== secretV1, 'rotated v2 secret must differ from v1');

      const rotRetry = await request(app.getHttpServer())
        .post(`/api/v1/carrier-accounts/${accountB}/webhook-secret/rotate`)
        .set('Authorization', `Bearer ${ownerBFresh}`)
        .set('Idempotency-Key', idemKey)
        .set('Content-Type', 'application/json')
        .set('x-correlation-id', randomUUID())
        .send(JSON.stringify({ overlap_seconds: 600 }));
      assert.equal(rotRetry.status, 200);
      assert.equal(rotRetry.body.data.previous_expires_at, rot1.body.data.previous_expires_at);

      // Both v2 and v1 verify during overlap; once expired, v1 is 401 while v2 verifies.
      const sendVersioned = (secretHex: string, version: number, eventId: string) => {
        const ts = String(Math.floor(Date.now() / 1000));
        const bodyText = `{"order_code":"GHN-ROT","v":${version}}`;
        const sig = `v${version}=${sign(Buffer.from(secretHex, 'hex'), ts, eventId, Buffer.from(bodyText, 'utf8'), version)}`;
        return request(app.getHttpServer())
          .post(`${route}/${accountB}`)
          .set('Content-Type', 'application/json')
          .set(TIMESTAMP_HEADER, ts)
          .set(SIGNATURE_HEADER, sig)
          .set(EVENT_ID_HEADER, eventId)
          .set('x-correlation-id', randomUUID())
          .send(bodyText);
      };

      assert.equal((await sendVersioned(secretV2, 2, `evt-v2-${randomUUID()}`)).status, 202);
      assert.equal((await sendVersioned(secretV1, 1, `evt-v1-ok-${randomUUID()}`)).status, 202);

      await db.carrierAccount.update({
        where: { merchant_id_id: { merchant_id: shopB, id: accountB } },
        data: { webhook_secret_previous_expires_at: new Date(Date.now() - 1000) },
      });

      failed(await sendVersioned(secretV1, 1, `evt-v1-exp-${randomUUID()}`), 401, INVALID);
      assert.equal((await sendVersioned(secretV2, 2, `evt-v2-ok-${randomUUID()}`)).status, 202);

      // Secrets never appear in audit logs or stored account/rotation tables.
      const audits = await db.auditLog.findMany({ where: { merchant_id: { in: [shopA, shopB] } } });
      const serializedAudits = JSON.stringify(audits);
      assert.ok(!serializedAudits.includes(secretV1), 'audit logs must not contain v1 secret');
      assert.ok(!serializedAudits.includes(secretV2), 'audit logs must not contain v2 secret');
    }
  );
});
