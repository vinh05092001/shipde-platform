import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Prisma, RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../../auth/token.util';
import type { PrismaService } from '../../prisma/prisma.service';

export const shop = randomUUID();
export const other = randomUUID();
export const platformEvent = randomUUID();
export let app: NestExpressApplication;
export let db: PrismaService;
export let owner: Awaited<ReturnType<typeof session>>;

export async function session(role: RoleEnum, scopes: string[] = ['*'], permissions?: string[]) {
  const customRole =
    permissions &&
    (await db.role.create({
      data: {
        merchant_id: shop,
        name: randomUUID(),
        permissions: { create: permissions.map((code) => ({ permission: { connect: { code } } })) },
      },
    }));
  const user = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'Activity fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: scopes,
      custom_role_id: customRole?.id,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: shop, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: shop, token });
  return { token, id: user.id };
}

/** Registers the suite's before/after hooks in the calling spec file. */
export function useActivitySuite() {
  before(async () => {
    const ciDatabaseUrl =
      process.env.CI === 'true' || process.env.CI === '1'
        ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
        : undefined;
    const url =
      process.env.DATABASE_URL?.trim()
        .replace(/^["']|["']$/g, '')
        .trim() || ciDatabaseUrl;
    if (!url)
      throw new Error('[FAIL_CLOSED] Activity Supertests require an injected DATABASE_URL.');
    process.env.DATABASE_URL = url;
    const { AppModule } = await import('../../app.module.js');
    const { PrismaService } = await import('../../prisma/prisma.service.js');
    const { RbacService } = await import('../../rbac/rbac.service.js');
    const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = fixture.createNestApplication<NestExpressApplication>();
    await app.init();
    db = app.get(PrismaService);
    await app.get(RbacService).ensurePlatformSeed();
    await db.merchant.createMany({
      data: [shop, other].map((id) => ({ id, code: id, name: 'Activity shop' })),
    });
    await db.branch.create({
      data: { merchant_id: shop, code: 'DEFAULT', name: 'Default branch', is_default: true },
    });
    owner = await session('OWNER');
  });

  after(async () => {
    try {
      if (db) {
        await db.auditLog.deleteMany({ where: { id: platformEvent, merchant_id: null } });
        await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
      }
    } finally {
      await app?.close();
    }
  });
}

export function branch(merchant_id = shop) {
  return db.branch.create({ data: { merchant_id, code: randomUUID(), name: 'Activity branch' } });
}

export function branchEvents(entity_id: string) {
  return { entity_type: 'branch', merchant_id: shop, entity_id };
}

export function event(
  entity_id: string,
  overrides: Partial<Prisma.AuditLogUncheckedCreateInput> = {}
) {
  return db.auditLog.create({
    data: {
      ...branchEvents(entity_id),
      action: 'BRANCH_UPDATED',
      reason: 'correlation_id:activity-shared',
      ...overrides,
    },
  });
}

export function get(
  id: string,
  token: string | null = owner.token,
  correlation = randomUUID() as string
) {
  const req = request(app.getHttpServer())
    .get(`/api/v1/branches/${id}/activity`)
    .set('x-correlation-id', correlation);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
}

export function denied(body: Record<string, unknown> & { error: { code: string } }, code: string) {
  assert.equal(body.error.code, code);
  assert.equal(body.data, undefined);
  assert.doesNotMatch(JSON.stringify(body), /"items"|"next_cursor"/);
}
