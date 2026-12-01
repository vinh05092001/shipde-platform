import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, User } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

async function bootTestApp() {
  // Locally the URL must be injected, so a run never falls back to the shared development
  // database. CI provides its own throwaway PostgreSQL on 5433, as the other API suites use.
  const ciDatabaseUrl =
    process.env.CI === 'true' || process.env.CI === '1'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const databaseUrl =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() || ciDatabaseUrl;
  if (!databaseUrl) {
    throw new Error('[FAIL_CLOSED] DATABASE_URL must be explicitly injected for bulk Supertests.');
  }
  process.env.DATABASE_URL = databaseUrl;

  // Check the injected URL before importing the app or its Prisma client.
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  try {
    app.set('trust proxy', 1);
    await app.init();
    const prisma = app.get(PrismaService);
    for (let attempt = 1; attempt <= 10; attempt++) {
      if ((await prisma.checkReadiness()) === 'up') {
        await app.get(RbacService).ensurePlatformSeed();
        return { app, prisma };
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    }
    throw new Error('PostgreSQL is required for the bulk HTTP integration suite.');
  } catch (err) {
    await app.close();
    throw err;
  }
}

async function removeTenants(prisma: PrismaService, tenantIds: string[]) {
  const where = { merchant_id: { in: tenantIds } };
  await prisma.bulkActionBatch.deleteMany({ where });
  await prisma.auditLog.deleteMany({ where });
  await prisma.deviceSession.deleteMany({ where });
  await prisma.user.deleteMany({ where });
  await prisma.role.deleteMany({ where });
  const merchants = { id: { in: tenantIds } };
  await prisma.merchant.deleteMany({ where: merchants });
  assert.equal(await prisma.merchant.count({ where: merchants }), 0);
  assert.equal(await prisma.user.count({ where }), 0);
}

export async function startBulkSuite() {
  const { app, prisma } = await bootTestApp();
  const merchantId = randomUUID();
  const otherMerchantId = randomUUID();
  const tenantIds = [merchantId, otherMerchantId];

  async function close() {
    try {
      await removeTenants(prisma, tenantIds);
    } finally {
      await app.close();
    }
  }

  function createUser({
    tenant = merchantId,
    role = 'OPS_CSKH',
    status = 'active',
    phone,
    store_scopes = ['*'],
    warehouse_scopes = ['*'],
  }: {
    tenant?: string;
    role?: RoleEnum;
    status?: 'active' | 'suspended';
    phone?: string;
    store_scopes?: string[];
    warehouse_scopes?: string[];
  } = {}) {
    return prisma.user.create({
      data: {
        merchant_id: tenant,
        role,
        status,
        phone,
        store_scopes,
        warehouse_scopes,
        email: `bulk-${randomUUID()}@example.invalid`,
        full_name: 'Bulk test user',
        password_hash: 'hashed',
      },
    });
  }

  async function createSession(user: User) {
    const id = randomUUID();
    const { token } = signAccessToken(
      { sub: user.id, sid: id, mid: user.merchant_id, role: user.role, st: 'ACTIVE' },
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
      3600
    );
    await prisma.deviceSession.create({
      data: {
        id,
        user_id: user.id,
        merchant_id: user.merchant_id,
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        device_id: `bulk-${id}`,
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
      },
    });
    return token;
  }

  function post(token?: string) {
    const req = request(app.getHttpServer()).post('/api/v1/bulk-actions');
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  try {
    await prisma.merchant.createMany({
      data: tenantIds.map((id) => ({ id, name: 'Bulk test shop', code: `BULK_${id}` })),
    });
    const owner = await createUser({ role: 'OWNER' });
    const ownerToken = await createSession(owner);
    return {
      merchantId,
      otherMerchantId,
      prisma,
      owner,
      ownerToken,
      createUser,
      createSession,
      post,
      close,
      server: app.getHttpServer(),
    };
  } catch (err) {
    await close();
    throw err;
  }
}

export type BulkSuite = Awaited<ReturnType<typeof startBulkSuite>>;
