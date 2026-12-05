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

  await t.test(
    'AC-CAR-03-04 a delegated manager changes only scoped accounts until revoked',
    async () => {
      const warehouse = await db.warehouse.create({
        data: {
          merchant_id: shop,
          code: 'WH-A2',
          name: 'Carrier fixture',
          contact_name: 'Test',
          contact_phone: '0',
          address_line: 'Test',
          district: 'Test',
          city: 'Test',
          address_json: {},
        },
      });
      const fixture = (warehouse_id: string | null) =>
        db.carrierAccount.create({
          data: {
            merchant_id: shop,
            warehouse_id,
            carrier_code: 'GHN',
            label: randomUUID(),
            encrypted_credentials: randomUUID(),
            permission_profile: 'OBSERVE',
            environment: 'sandbox',
            tier: 'L0_OBSERVE',
            status: 'TESTING',
          },
        });
      const scoped = await fixture(warehouse.id);
      const outside = await fixture(null);
      const role = await db.role.create({
        data: {
          merchant_id: shop,
          name: randomUUID(),
          permissions: {
            create: { permission: { connect: { code: 'iam:grant_action_permission' } } },
          },
        },
      });
      const manager = await session(shop, 'OPS_CSKH', true, role.id);
      await db.user.update({
        where: { id: manager.id },
        data: { warehouse_scopes: [warehouse.id], carrier_account_scopes: [scoped.id] },
      });
      const changed = (id: string) =>
        db.auditLog.count({
          where: { merchant_id: shop, entity_id: id, action: 'carrier.permission_profile.changed' },
        });

      const ok = await put(scoped.id, manager.token, 'ACTION').expect(200);
      assert.deepEqual(ok.body.data, { id: scoped.id, permission_profile: 'ACTION' });
      const audit = await db.auditLog.findFirstOrThrow({
        where: {
          merchant_id: shop,
          entity_id: scoped.id,
          action: 'carrier.permission_profile.changed',
        },
      });
      assert.equal(audit.user_id, manager.id);

      const hidden = await put(outside.id, manager.token, 'ACTION').expect(404);
      const missing = await put(randomUUID(), manager.token, 'ACTION').expect(404);
      assert.equal(hidden.body.error.code, missing.body.error.code);
      assert.equal(hidden.body.error.message, missing.body.error.message);
      assert.equal(await changed(outside.id), 0);

      // Narrowed scope: the next request no longer reaches the account.
      await db.user.update({ where: { id: manager.id }, data: { carrier_account_scopes: [] } });
      const empty = await put(scoped.id, manager.token, 'OBSERVE').expect(403);
      assert.equal(empty.body.error.code, 'FORBIDDEN');

      // Revoked grant: restore scope, then remove the permission from the delegated role.
      await db.user.update({
        where: { id: manager.id },
        data: { carrier_account_scopes: [scoped.id] },
      });
      await db.rolePermission.deleteMany({ where: { role_id: role.id } });
      const revoked = await put(scoped.id, manager.token, 'OBSERVE').expect(403);
      assert.equal(revoked.body.error.code, 'FORBIDDEN');

      for (const row of [scoped, outside]) {
        const stored = await db.carrierAccount.findFirstOrThrow({
          where: { id: row.id, merchant_id: shop },
        });
        assert.equal(stored.permission_profile, row.id === scoped.id ? 'ACTION' : 'OBSERVE');
      }
      assert.equal(await changed(scoped.id), 1);
    }
  );
});
