import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CredentialExpiryMaintenance } from './credential-expiry-maintenance';

test('carrier credential lifecycle', async (t) => {
  const previous = process.env.DATABASE_URL;
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    previous
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url || !URL.canParse(url))
    throw new Error('[FAIL_CLOSED] Carrier credential Supertests require a valid DATABASE_URL.');
  process.env.DATABASE_URL = url;
  t.after(() => {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  });
  const vault = new CarrierVault(randomBytes(32));
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { SessionService } = await import('../session/session.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CarrierVault)
    .useValue(vault)
    // The AC-06 subtest drives the sweep itself; the background timer must not race it.
    .overrideProvider(CredentialExpiryMaintenance)
    .useValue({})
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  const logs: unknown[][] = [];
  const capture = (...args: unknown[]) => void logs.push(args);
  app.useLogger({ log: capture, error: capture, warn: capture, debug: capture, verbose: capture });
  // The services log structured lines on console (production disables the Nest logger).
  const { error: consoleError, warn: consoleWarn } = console;
  console.error = capture;
  console.warn = capture;
  t.after(() => Object.assign(console, { error: consoleError, warn: consoleWarn }));
  // The production parser order: the credential reader runs before the global JSON parser.
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  const db = app.get(PrismaService);
  const shop = randomUUID();
  const foreign = randomUUID();
  t.after(async () => {
    try {
      await db.merchant.deleteMany({ where: { id: { in: [shop, foreign] } } });
    } finally {
      await app.close();
    }
  });
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, foreign].map((id) => ({ id, code: id, name: 'Credential fixture' })),
  });
  async function session(merchant_id: string, role: RoleEnum, fresh = true, custom?: string) {
    const { id } = await db.user.create({
      data: {
        merchant_id,
        role,
        custom_role_id: custom,
        status: 'active',
        full_name: 'Credential fixture',
        password_hash: 'unused',
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: ['*'],
      },
    });
    const sid = randomUUID();
    const { token } = signAccessToken(
      { sub: id, sid, mid: merchant_id, role, st: 'ACTIVE' },
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
      3600
    );
    await app.get(SessionService).create({
      sessionId: sid,
      userId: id,
      merchantId: merchant_id,
      token,
      authAssurance: fresh ? 'MFA' : 'PASSWORD',
      mfaVerifiedAt: fresh ? new Date() : null,
    });
    return { id, token };
  }
  const original = `v1-${randomUUID()}`;
  async function account(merchant_id = shop, status = 'ACTIVE') {
    const id = randomUUID();
    const version_id = randomUUID();
    await db.carrierAccount.create({
      data: {
        id,
        merchant_id,
        carrier_code: 'GHN',
        label: randomUUID(),
        encrypted_credentials: version_id,
        environment: 'sandbox',
        permission_profile: 'OBSERVE',
        tier: 'L0_OBSERVE',
        status,
      },
    });
    const address = { merchant_id, account_id: id, version_id };
    await db.carrierCredentialVersion.create({
      data: {
        id: version_id,
        merchant_id,
        account_id: id,
        version: 1,
        ciphertext: vault.seal(address, original),
      },
    });
    return id;
  }
  const owner = await session(shop, 'OWNER');
  const base = '/api/v1/carrier-accounts';
  function call(
    op: 'rotate' | 'revoke',
    id: string,
    token: string | null,
    opts: { key?: string; secret?: string; correlation?: string; expires_at?: string } = {}
  ) {
    const req = request(app.getHttpServer())
      .post(`${base}/${id}/credential/${op}`)
      .set('x-correlation-id', opts.correlation ?? randomUUID());
    if (token) req.set('Authorization', `Bearer ${token}`);
    if (op === 'revoke') return req.send();
    return req.set('Idempotency-Key', opts.key ?? `rotate-${randomUUID()}`).send({
      credential: { token: opts.secret ?? `v2-${randomUUID()}` },
      expires_at: opts.expires_at,
    });
  }
  const versions = (account_id: string) =>
    db.carrierCredentialVersion.findMany({
      where: { merchant_id: shop, account_id },
      orderBy: { version: 'asc' },
    });
  const audits = (entity_id: string, action: string) =>
    db.auditLog.findMany({ where: { merchant_id: shop, entity_id, action } });

  await t.test('AC-CAR-02-03 list exposes only the scoped current credential expiry', async () => {
    const id = await account();
    const foreignOwner = await session(foreign, 'OWNER');
    const date = new Date(Date.now() + 86_400_000).toISOString();
    const secret = `v2-${randomUUID()}`;
    const list = (token: string) =>
      request(app.getHttpServer()).get(base).set('Authorization', `Bearer ${token}`).expect(200);
    const expiry = async (expected: string | null) => {
      const response = await list(owner.token);
      assert.equal(response.headers['cache-control'], 'private, no-store');
      const row = response.body.data.find((item: { id: string }) => item.id === id);
      assert.deepEqual(row?.credential_expires_at, expected);
      assert.doesNotMatch(response.text, /ciphertext|encrypted_credentials/);
      assert.ok(!response.text.includes(secret));
    };
    await expiry(null);
    await call('rotate', id, owner.token, { secret, expires_at: date }).expect(200);
    await expiry(date);
    assert.ok(!(await list(foreignOwner.token)).text.includes(id));
    await call('rotate', id, owner.token).expect(200);
    await expiry(null);
    await call('rotate', id, owner.token, { expires_at: date }).expect(200);
    await call('revoke', id, owner.token).expect(200);
    await expiry(null);
  });

  await t.test('AC-CAR-05-01 rotation stores a new version once and replays by key', async () => {
    const id = await account();
    const secret = `v2-${randomUUID()}`;
    const key = `rotate-${randomUUID()}`;
    const correlation = randomUUID();
    const res = await call('rotate', id, owner.token, { key, secret, correlation }).expect(200);
    assert.deepEqual(res.body, {
      data: { id, status: 'TESTING', credential_version: 2 },
      meta: { correlation_id: correlation },
    });
    const [v1, v2] = await versions(id);
    assert.deepEqual([v1.status, v1.ciphertext, v1.retired_at !== null], ['SUPERSEDED', '', true]);
    assert.equal(v2.status, 'CURRENT');
    assert.equal(
      vault.open({ merchant_id: shop, account_id: id, version_id: v2.id }, v2.ciphertext),
      secret
    );
    const stored = await db.carrierAccount.findFirstOrThrow({ where: { id, merchant_id: shop } });
    assert.deepEqual([stored.status, stored.encrypted_credentials], ['TESTING', v2.id]);
    const [audit] = await audits(id, 'carrier.credential.rotated');
    assert.equal(audit.reason, `correlation_id:${correlation}`);
    assert.deepEqual(audit.old_value, { status: 'ACTIVE', version: 1 });
    const replay = await call('rotate', id, owner.token, { key, secret, correlation }).expect(200);
    assert.deepEqual(replay.body, res.body);
    const changed = await call('rotate', id, owner.token, { key }).expect(409);
    assert.equal(changed.body.error.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal((await versions(id)).length, 2);
    assert.equal((await audits(id, 'carrier.credential.rotated')).length, 1);
  });

  await t.test('AC-CAR-05-02 revocation erases every version and is terminal', async () => {
    const id = await account();
    await call('rotate', id, owner.token).expect(200);
    const first = await call('revoke', id, owner.token).expect(200);
    assert.deepEqual(first.body.data, { id, status: 'REVOKED', credential_version: null });
    for (const v of await versions(id)) assert.deepEqual([v.status, v.ciphertext], ['REVOKED', '']);
    const retired = await db.carrierAccount.findFirstOrThrow({ where: { id, merchant_id: shop } });
    assert.deepEqual([retired.status, retired.encrypted_credentials], ['REVOKED', '']);
    const again = await call('revoke', id, owner.token).expect(200);
    assert.deepEqual(again.body.data, first.body.data);
    assert.equal((await audits(id, 'carrier.credential.revoked')).length, 1);
    const rotate = await call('rotate', id, owner.token).expect(409);
    assert.equal(rotate.body.error.code, 'CARRIER_ACCOUNT_STATE_CONFLICT');
    assert.equal((await versions(id)).length, 2);
  });

  await t.test('AC-CAR-05-03 rejects other tenants, missing rows and weak authority', async () => {
    const id = await account();
    const legacy = await db.carrierAccount.create({
      data: {
        merchant_id: shop,
        carrier_code: 'GHN',
        label: randomUUID(),
        encrypted_credentials: '{}',
      },
    });
    const intruder = await session(foreign, 'OWNER');
    const delegated = await db.role.create({
      data: {
        merchant_id: shop,
        name: randomUUID(),
        permissions: { create: { permission: { connect: { code: 'iam:connect_observe_token' } } } },
      },
    });
    const correlation = randomUUID();
    for (const op of ['rotate', 'revoke'] as const) {
      const missing = await call(op, randomUUID(), owner.token, { correlation }).expect(404);
      const probe = await call(op, id, intruder.token, { correlation }).expect(404);
      const old = await call(op, legacy.id, owner.token, { correlation }).expect(404);
      assert.deepEqual(probe.body, missing.body);
      assert.deepEqual(old.body, missing.body);
      assert.equal(missing.body.meta.correlation_id, correlation);
      for (const [token, status, code] of [
        [null, 401, 'UNAUTHENTICATED'],
        [(await session(shop, 'OPS_CSKH')).token, 403, 'FORBIDDEN'],
        [(await session(shop, 'OPS_CSKH', true, delegated.id)).token, 403, 'FORBIDDEN'],
        [(await session(shop, 'OWNER', false)).token, 403, 'MFA_FRESH_AUTH_REQUIRED'],
      ] as const) {
        const denied = await call(op, id, token, { correlation }).expect(status);
        assert.equal(denied.body.error.code, code);
        assert.equal(denied.body.meta.correlation_id, correlation);
      }
    }
    const denial = await db.auditLog.findMany({
      where: { merchant_id: foreign, action: 'carrier.credential.denied' },
    });
    assert.equal(denial.length, 2);
    assert.ok(!JSON.stringify(denial).includes(id));
    const [v1] = await versions(id);
    assert.deepEqual([v1.status, (await versions(id)).length], ['CURRENT', 1]);
    const stored = await db.carrierAccount.findFirstOrThrow({ where: { id, merchant_id: shop } });
    assert.equal(stored.status, 'ACTIVE');
  });

  await t.test('AC-CAR-05-04 no secret reaches responses, audit or logs', async () => {
    const id = await account();
    const secret = `marker-${randomUUID()}`;
    const bodies = [
      await call('rotate', id, owner.token, { secret }).expect(200),
      await request(app.getHttpServer())
        .post(`${base}/${id}/credential/rotate`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('Idempotency-Key', `rotate-${randomUUID()}`)
        .send({ credential: { token: secret, extra: secret } })
        .expect(400),
    ].map((res) => JSON.stringify(res.body));
    // Malformed JSON is rejected by the credential reader in the canonical envelope.
    const correlation = randomUUID();
    const malformed = await request(app.getHttpServer())
      .post(`${base}/${id}/credential/rotate`)
      .set('Authorization', `Bearer ${owner.token}`)
      .set('Idempotency-Key', `rotate-${randomUUID()}`)
      .set('x-correlation-id', correlation)
      .set('Content-Type', 'application/json')
      .send(`{"credential":{"token":"${secret}"`)
      .expect(400);
    assert.equal(malformed.body.error.code, 'VALIDATION_ERROR');
    assert.deepEqual(malformed.body.error.fields, [{ field: 'body', code: 'INVALID_JSON' }]);
    assert.equal(malformed.body.meta.correlation_id, correlation);
    bodies.push(JSON.stringify(malformed.body));
    const rows = await db.auditLog.findMany({ where: { merchant_id: shop } });
    const sinks = [...bodies, JSON.stringify(rows), JSON.stringify(logs)];
    for (const sink of sinks) {
      assert.ok(!sink.includes(secret));
      assert.ok(!sink.includes(original));
    }
  });

  await t.test(
    'AC-CAR-05-06 declared expiry expires once and resolves after a tested rotation',
    async () => {
      const { sweepCredentialExpiry } = await import('./credential-expiry.js');
      const prefix = `com09:outbox:${shop}:EVT-COM-09-02:`;
      t.after(() =>
        db.outboxEvent.deleteMany({ where: { idempotency_key: { startsWith: prefix } } })
      );
      const id = await account();
      const rotate = (expires_at: string) =>
        request(app.getHttpServer())
          .post(`${base}/${id}/credential/rotate`)
          .set('Authorization', `Bearer ${owner.token}`)
          .set('Idempotency-Key', `rotate-${randomUUID()}`)
          .send({ credential: { token: `v-${randomUUID()}` }, expires_at });
      const past = new Date(Date.now() - 60000);
      assert.equal(
        (await rotate(past.toISOString()).expect(400)).body.error.fields[0].field,
        'expires_at'
      );
      const ahead = new Date(Date.now() + 3600000).toISOString();
      await rotate(ahead).expect(200);
      // CAR-04 success (TESTING -> ACTIVE while the tested version is current), then time passes.
      const passTest = () =>
        db.$executeRaw`UPDATE carrier_accounts SET status = 'ACTIVE' WHERE merchant_id = ${shop}::uuid AND id = ${id}::uuid AND status = 'TESTING'`;
      await passTest();
      await db.carrierCredentialVersion.updateMany({
        where: { merchant_id: shop, account_id: id, status: 'CURRENT' },
        data: { expires_at: past },
      });
      const sweep = () => sweepCredentialExpiry(db, { merchants: [shop] });
      assert.equal((await sweep()).expired, 1);
      assert.equal((await sweep()).expired, 0);
      const state = () => db.carrierAccount.findFirstOrThrow({ where: { id, merchant_id: shop } });
      assert.equal((await state()).status, 'EXPIRED');
      const rows = () =>
        db.outboxEvent.findMany({
          where: { idempotency_key: { startsWith: prefix } },
          orderBy: { created_at: 'asc' },
        });
      const [opening] = await rows();
      const incident = (opening.payload as { payload: { incident_id: string } }).payload
        .incident_id;
      assert.ok(opening.idempotency_key !== null);
      assert.ok(opening.idempotency_key.endsWith(`:notify:${id}:expiring:${incident}`));
      assert.equal((await audits(id, 'carrier.credential.expired')).length, 1);
      // EXPIRED and never rotated: the open incident cannot resolve yet, so it is no candidate.
      const { candidates } = await import('./credential-expiry.js');
      const { Prisma } = await import('@prisma/client');
      const only = Prisma.sql`AND a.merchant_id = ${shop}::uuid AND a.id = ${id}::uuid`;
      assert.deepEqual(await db.$queryRaw(candidates(only, 10)), []);
      // The worker published the opening; rotation alone does not resolve, the passed test does.
      await db.outboxEvent.update({ where: { id: opening.id }, data: { status: 'PUBLISHED' } });
      await rotate(ahead).expect(200);
      assert.equal((await sweep()).resolved, 0);
      await passTest();
      assert.deepEqual(await sweep(), { expired: 0, resolved: 1, failed: 0 });
      const resolution = (await rows())[1];
      assert.ok(resolution.idempotency_key !== null);
      assert.ok(
        resolution.idempotency_key.includes(`:resolve:${id}:expiring:${incident}:${incident}`)
      );
      // A later expiry of the new version opens a new incident.
      await db.carrierCredentialVersion.updateMany({
        where: { merchant_id: shop, account_id: id, status: 'CURRENT' },
        data: { expires_at: past },
      });
      assert.equal((await sweep()).expired, 1);
      const next = (await rows())[2].payload as { payload: { incident_id: string } };
      assert.notEqual(next.payload.incident_id, incident);
    }
  );
});
