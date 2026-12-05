import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { StorageService } from '../storage/storage.service';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { APP_CONFIG } from '../config.token';
import { registerImportUploadParser } from './import-body-parser';

export const BRANCH_HEADER =
  'code,name,status,is_default,contact_name,contact_phone,address_line,ward,district,city';

async function bootTestApp() {
  // Locally the URL must be injected, so a run never falls back to the shared development
  // database. CI provides its own throwaway PostgreSQL on 5433, as the other API suites use.
  const databaseUrl =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.CI === 'true' || process.env.CI === '1'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!databaseUrl) {
    throw new Error(
      '[FAIL_CLOSED] DATABASE_URL must be explicitly injected for import Supertests.'
    );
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
    registerImportUploadParser(app, app.get(APP_CONFIG));
    await app.init();
    const prisma = app.get(PrismaService);
    for (let attempt = 1; attempt <= 10; attempt++) {
      if ((await prisma.checkReadiness()) === 'up') {
        await app.get(RbacService).ensurePlatformSeed();
        return { app, prisma, rbac: app.get(RbacService) };
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    }
    throw new Error('PostgreSQL is required for the imports HTTP integration suite.');
  } catch (err) {
    await app.close();
    throw err;
  }
}

async function removeTenant(
  prisma: PrismaService,
  merchantId: string,
  storage: Pick<StorageService, 'discardObject'>
) {
  const where = { merchant_id: merchantId };
  const imports = await prisma.import.findMany({ where, select: { storage_path: true } });
  for (const { storage_path } of imports) {
    if (!(await storage.discardObject(storage_path)))
      throw new Error('Import test object cleanup failed');
  }
  await prisma.import.deleteMany({ where });
  await prisma.branch.deleteMany({ where });
  await prisma.warehouse.deleteMany({ where });
  await prisma.auditLog.deleteMany({ where });
  await prisma.deviceSession.deleteMany({ where });
  await prisma.user.deleteMany({ where });
  await prisma.merchant.deleteMany({ where: { id: merchantId } });
}

export async function startImportsSuite() {
  const { app, prisma, rbac } = await bootTestApp();
  const merchantId = randomUUID();
  const otherTenant = randomUUID();
  const suffix = merchantId.slice(0, 8);

  async function close() {
    try {
      for (const tenant of [merchantId, otherTenant])
        await removeTenant(prisma, tenant, app.get(StorageService));
    } finally {
      await app.close();
    }
  }

  async function login(tenant: string, role: 'OWNER' | 'OPS_CSKH') {
    const user = await prisma.user.create({
      data: {
        merchant_id: tenant,
        role,
        status: 'active',
        store_scopes: ['*'],
        warehouse_scopes: [],
        email: `imports-${randomUUID()}@example.invalid`,
        full_name: 'Import test user',
        password_hash: 'hashed',
      },
    });
    const sid = randomUUID();
    const { token } = signAccessToken(
      { sub: user.id, sid, mid: tenant, role, st: 'ACTIVE' },
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
      3600
    );
    await prisma.deviceSession.create({
      data: {
        id: sid,
        user_id: user.id,
        merchant_id: tenant,
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        device_id: `imports-${sid}`,
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
      },
    });
    return { token, userId: user.id };
  }

  const http = () => request(app.getHttpServer());

  function upload(
    token: string,
    lines: string[],
    opts: { key?: string; correlationId?: string } = {}
  ) {
    const req = http().post('/api/v1/imports/upload').set('Authorization', `Bearer ${token}`);
    if (opts.key) req.set('Idempotency-Key', opts.key);
    if (opts.correlationId) req.set('X-Correlation-Id', opts.correlationId);
    return req.send({
      template_type: 'branches',
      file_name: 'branches.csv',
      content: [BRANCH_HEADER, ...lines].join('\n'),
    });
  }

  // Polls the import until background validation reaches a terminal state.
  async function settled(id: string, token: string) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const res = await http().get(`/api/v1/imports/${id}`).set('Authorization', `Bearer ${token}`);
      if (['STAGED', 'BLOCKED', 'FAILED'].includes(res.body?.data?.import?.status)) {
        return res.body.data.import;
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw new Error(`Import ${id} did not finish validation`);
  }

  try {
    for (const tenant of [merchantId, otherTenant]) {
      await prisma.merchant.create({
        data: { id: tenant, name: 'Imports test shop', code: `IMP_${tenant}` },
      });
    }
    const owner = await login(merchantId, 'OWNER');
    const staff = await login(merchantId, 'OPS_CSKH');
    const foreignOwner = await login(otherTenant, 'OWNER');
    return {
      merchantId,
      suffix,
      prisma,
      rbac,
      owner,
      staff,
      foreignOwner,
      http,
      upload,
      settled,
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}

export type ImportsSuite = Awaited<ReturnType<typeof startImportsSuite>>;
