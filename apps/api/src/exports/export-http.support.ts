import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import request from 'supertest';
import { signAccessToken } from '../auth/token.util';

// Capture the injected connection before loading Prisma or the application module.
// Locally the URL must be injected, so a run never falls back to the shared development
// database. CI provides its own throwaway PostgreSQL on 5433, as the other API suites use.
const databaseUrl =
  process.env.DATABASE_URL?.trim() ||
  (process.env.CI === 'true' || process.env.CI === '1'
    ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
    : undefined);
export async function exportHttpFixture(t: TestContext) {
  if (!databaseUrl?.trim()) throw new Error('Inject DATABASE_URL for export HTTP tests');
  // AppModule's config validation and every Prisma client read the environment, so bind the
  // chosen URL there before importing or compiling anything, and restore it afterwards.
  const inheritedUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  t.after(() => {
    if (inheritedUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = inheritedUrl;
  });
  const { Test } = await import('@nestjs/testing');
  const { AppModule } = await import('../app.module');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const tokenSecret = randomUUID();
  const previousSecret = process.env.AUTH_TOKEN_SECRET;
  process.env.AUTH_TOKEN_SECRET = tokenSecret;
  t.after(() => {
    if (previousSecret === undefined) delete process.env.AUTH_TOKEN_SECRET;
    else process.env.AUTH_TOKEN_SECRET = previousSecret;
  });
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PrismaService)
    .useFactory({ factory: () => new PrismaService({ datasourceUrl: databaseUrl }) })
    .compile();
  const app = module.createNestApplication();
  const merchants: string[] = [];
  const prisma = app.get(PrismaService);
  t.after(async () => {
    try {
      for (const merchantId of merchants) {
        await prisma.exportJob.deleteMany({ where: { merchant_id: merchantId } });
        await prisma.auditLog.deleteMany({ where: { merchant_id: merchantId } });
        await prisma.deviceSession.deleteMany({ where: { merchant_id: merchantId } });
        await prisma.user.deleteMany({ where: { merchant_id: merchantId } });
        await prisma.merchant.delete({ where: { id: merchantId } });
      }
    } finally {
      await app.close();
    }
  });
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  const server = app.getHttpServer();
  async function tenant(role: 'OWNER' | 'WAREHOUSE' = 'OWNER', warehouseScopes = ['*']) {
    const merchantId = randomUUID(),
      userId = randomUUID(),
      sessionId = randomUUID();
    const email = userId + '@example.test';
    await prisma.merchant.create({
      data: {
        id: merchantId,
        code: 'EXP_' + merchantId.slice(0, 8),
        name: 'Export test',
        status: 'active',
      },
    });
    merchants.push(merchantId);
    await prisma.user.create({
      data: {
        id: userId,
        merchant_id: merchantId,
        email,
        full_name: 'Export Owner',
        password_hash: 'fixture',
        role,
        status: 'active',
        warehouse_scopes: warehouseScopes,
        store_scopes: ['*'],
        carrier_account_scopes: ['*'],
      },
    });
    const { token } = signAccessToken(
      { sub: userId, sid: sessionId, mid: merchantId, role, st: 'active' },
      tokenSecret,
      86400
    );
    await prisma.deviceSession.create({
      data: {
        id: sessionId,
        user_id: userId,
        merchant_id: merchantId,
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        device_id: sessionId,
        status: 'ACTIVE',
        ip_address: '127.0.0.1',
        last_active_at: new Date(),
        expires_at: new Date(Date.now() + 86400000),
      },
    });
    const auth = 'Bearer ' + token;
    return {
      merchantId,
      userId,
      email,
      create: (body: Record<string, unknown> = { resource: 'users', format: 'csv' }) =>
        request(server).post('/api/v1/exports').set('Authorization', auth).send(body),
      get: (path: string) =>
        request(server)
          .get('/api/v1/exports/' + path)
          .set('Authorization', auth),
    };
  }
  return { prisma, tenant };
}
