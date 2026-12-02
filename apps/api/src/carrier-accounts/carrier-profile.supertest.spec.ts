import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

test('carrier account permission profiles', async (t) => {
  const previous = process.env.DATABASE_URL;
  // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
  const actions = process.env.GITHUB_ACTIONS === 'true';
  const url =
    previous
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (actions && 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public');
  if (!url) throw Error('Carrier profile Supertests require an injected DATABASE_URL.');
  process.env.DATABASE_URL = url;
  t.after(() => {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  });
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { SessionService } = await import('../session/session.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = module.createNestApplication<NestExpressApplication>();
  // Production order (main.ts): route-scoped body readers before the global JSON parser.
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
    data: [shop, foreign].map((id) => ({ id, code: id, name: 'Carrier fixture' })),
  });
  async function session(
    merchant_id: string,
    role: RoleEnum,
    fresh = true,
    custom_role_id?: string
  ) {
    const { id } = await db.user.create({
      data: {
        merchant_id,
        role,
        custom_role_id,
        status: 'active',
        full_name: 'Carrier fixture',
        password_hash: 'unused',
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
  const owner = await session(shop, 'OWNER');
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: randomUUID(),
      permission_profile: 'OBSERVE',
      environment: 'sandbox',
      tier: 'L0_OBSERVE',
      status: 'TESTING',
    },
  });
  const base = '/api/v1/carrier-accounts';
  function put(
    id: string,
    token: string | null,
    permission_profile = 'ACTION',
    correlation = randomUUID() as string
  ) {
    const req = request(app.getHttpServer())
      .put(`${base}/${id}/permission-profile`)
      .set('x-correlation-id', correlation);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send({ permission_profile });
  }
  const where = {
    merchant_id: shop,
    entity_id: account.id,
    action: 'carrier.permission_profile.changed',
  };

  await t.test(
    'AC-CAR-03-01 grant, repeat and withdraw persist only real transitions',
    async () => {
      for (const [profile, old, count] of [
        ['ACTION', 'OBSERVE', 1],
        ['ACTION', null, 1],
        ['OBSERVE', 'ACTION', 2],
      ] as const) {
        const correlation = randomUUID();
        const res = await put(account.id, owner.token, profile, correlation).expect(200);
        assert.deepEqual(res.body.data, { id: account.id, permission_profile: profile });
        assert.equal(res.body.meta.correlation_id, correlation);
        const list = await request(app.getHttpServer())
          .get(base)
          .set('Authorization', `Bearer ${owner.token}`)
          .expect(200);
        assert.equal(
          list.body.data.find((r: { id: string }) => r.id === account.id).permission_profile,
          profile
        );
        assert.equal(await db.auditLog.count({ where }), count);
        if (old) {
          const audit = await db.auditLog.findFirstOrThrow({
            where: { ...where, reason: `correlation_id:${correlation}` },
          });
          assert.equal(audit.user_id, owner.id);
          assert.deepEqual(audit.old_value, { permission_profile: old });
          assert.deepEqual(audit.new_value, { permission_profile: profile });
        }
        const stored = await db.carrierAccount.findFirstOrThrow({
          where: { id: account.id, merchant_id: shop },
        });
        assert.deepEqual(stored, { ...account, permission_profile: profile });
      }
    }
  );

  await t.test(
    'AC-CAR-03-02 rejects unauthorized and indistinguishable unavailable targets',
    async () => {
      const priorTransitions = await db.auditLog.count({ where });
      const legacy = await db.carrierAccount.create({
        data: {
          merchant_id: shop,
          carrier_code: 'GHN',
          label: randomUUID(),
          encrypted_credentials: randomUUID(),
        },
      });
      const otherOwner = await session(foreign, 'OWNER');
      const correlation = randomUUID();
      const missing = await put(randomUUID(), owner.token, 'ACTION', correlation).expect(404);
      const probe = await put(account.id, otherOwner.token, 'ACTION', correlation).expect(404);
      const historical = await put(legacy.id, owner.token, 'ACTION', correlation).expect(404);
      assert.deepEqual(probe.body, missing.body);
      assert.deepEqual(historical.body, missing.body);
      assert.equal(missing.body.meta.correlation_id, correlation);
      const denial = await db.auditLog.findFirstOrThrow({
        where: {
          merchant_id: foreign,
          action: 'carrier.permission_profile.denied',
          reason: `correlation_id:${correlation}`,
        },
      });
      assert.equal(denial.user_id, otherOwner.id);
      assert.ok(!JSON.stringify(denial).includes(account.id));
      const delegated = await db.role.create({
        data: {
          merchant_id: shop,
          name: randomUUID(),
          permissions: {
            create: { permission: { connect: { code: 'iam:grant_action_permission' } } },
          },
        },
      });
      const malformed = await request(app.getHttpServer())
        .put(`${base}/${account.id}/permission-profile`)
        .set('Authorization', `Bearer ${owner.token}`)
        .set('x-correlation-id', correlation)
        .set('Content-Type', 'application/json')
        .send('{"permission_profile":')
        .expect(400);
      assert.equal(malformed.body.error.code, 'VALIDATION_ERROR');
      assert.equal(malformed.body.meta.correlation_id, correlation);
      for (const [token, status, code] of [
        [null, 401, 'UNAUTHENTICATED'],
        [(await session(shop, 'OPS_CSKH')).token, 403, 'FORBIDDEN'],
        [(await session(shop, 'OPS_CSKH', true, delegated.id)).token, 403, 'FORBIDDEN'],
        [(await session(shop, 'OWNER', false)).token, 403, 'MFA_FRESH_AUTH_REQUIRED'],
      ] as const) {
        const denied = await put(account.id, token, 'ACTION', correlation).expect(status);
        assert.equal(denied.body.error.code, code);
        assert.equal(denied.body.meta.correlation_id, correlation);
      }
      assert.deepEqual(
        await db.carrierAccount.findFirstOrThrow({ where: { id: account.id, merchant_id: shop } }),
        account
      );
      assert.equal(await db.auditLog.count({ where }), priorTransitions);
    }
  );
});
