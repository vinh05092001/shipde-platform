import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Prisma, type RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { APP_CONFIG } from '../config.token';
import { applyBodyParsers } from '../body-parsers';

export const shop = randomUUID();
export const other = randomUUID();
export const PURGE = `SELECT set_config('shipde.raw_import_purge', 'on', true)`;
export let app: NestExpressApplication;
export let db: PrismaService;
export let storage: StorageService;
export let maxBytes: number;

export async function session(role: RoleEnum, merchant = shop) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Raw import fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: merchant, token });
  return { token, id: user.id };
}

/** Removes the suite's rows through the approved purge flag, then their objects and tenants. */
async function cleanup() {
  const where = { merchant_id: { in: [shop, other] } };
  const files = await db.rawSourceFile.findMany({ where, select: { storage_path: true } });
  await db.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.raw(PURGE));
    // A3 links reference the files (D14), so they go first.
    await tx.rawSourceFileRevision.deleteMany({ where });
    await tx.rawSourceFile.deleteMany({ where });
  });
  for (const { storage_path } of files) await storage.discardObject(storage_path);
  await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
}

/**
 * Registers the suite's before/after hooks in the calling spec file. Node 24 starts file-level
 * `before` hooks concurrently, so per-spec fixtures run inside this one hook via `ready`.
 */
export function useRawImportsSuite(ready: () => Promise<void> = async () => {}) {
  const original = process.env.DATABASE_URL;
  before(async () => {
    const ciDatabaseUrl =
      process.env.GITHUB_ACTIONS === 'true'
        ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
        : undefined;
    const url =
      process.env.DATABASE_URL?.trim()
        .replace(/^["']|["']$/g, '')
        .trim() || ciDatabaseUrl;
    if (!url)
      throw new Error('[FAIL_CLOSED] Raw import Supertests require an injected DATABASE_URL.');
    process.env.DATABASE_URL = url;
    const { AppModule } = await import('../app.module.js');
    const { PrismaService } = await import('../prisma/prisma.service.js');
    const { RbacService } = await import('../rbac/rbac.service.js');
    const { RawImportsModule } = await import('./raw-imports.module.js');
    const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = fixture.createNestApplication<NestExpressApplication>();
    const config = app.get(APP_CONFIG);
    maxBytes = config.MAX_IMPORT_FILE_SIZE_BYTES;
    applyBodyParsers(app, config.MAX_ATTACHMENT_SIZE_BYTES, maxBytes);
    await app.init();
    db = app.get(PrismaService);
    // The instance RawImportsService injects, not the first StorageService in the app (AC-07).
    storage = app.select(RawImportsModule).get(StorageService, { strict: true });
    await app.get(RbacService).ensurePlatformSeed();
    await db.merchant.createMany({
      data: [shop, other].map((id) => ({ id, code: id, name: 'Raw import shop' })),
    });
    await ready();
  });

  after(async () => {
    try {
      if (db) await cleanup();
    } finally {
      await app?.close();
      if (original === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = original;
    }
  });
}

export function upload(
  token: string | null,
  body: Buffer,
  query: { source_type?: string; file_name?: string } = {},
  type = 'application/octet-stream',
  correlation = randomUUID() as string
) {
  const params = new URLSearchParams({
    source_type: 'CARRIER_STATEMENT',
    file_name: 'statement.csv',
    ...query,
  });
  const req = request(app.getHttpServer())
    .post(`/api/v1/raw-imports?${params}`)
    .set('x-correlation-id', correlation)
    .set('Content-Type', type);
  return (token === null ? req : req.set('Authorization', `Bearer ${token}`)).send(body);
}

export function get(path: string, token: string | null, correlation = randomUUID() as string) {
  const req = request(app.getHttpServer())
    .get(`/api/v1/raw-imports${path}`)
    .set('x-correlation-id', correlation);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
}

export function csv(label: string) {
  return Buffer.from(`waybill,cod_vnd\n${label}-${randomUUID()},150000\n`);
}
