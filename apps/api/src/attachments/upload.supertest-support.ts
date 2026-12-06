import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../storage/storage.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { AppConfig } from '@shipde/config';
import { applyBodyParsers } from '../body-parsers';
import { enableWebCors } from '../cors';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jExsAAAAASUVORK5CYII=',
  'base64'
);
export const checksum = createHash('sha256').update(png).digest('hex');
interface Fixture {
  db: PrismaService;
  storage: StorageService;
  merchant: string;
  user: string;
  token: string;
  returnId: string;
  upload: (changes?: Record<string, unknown>, token?: string, key?: string) => request.Test;
  server: Parameters<typeof request>[0];
  origin: string;
  secondToken: string;
}

async function session(db: PrismaService, merchant_id: string) {
  const user = await db.user.create({
    data: {
      merchant_id,
      full_name: 'Test owner',
      password_hash: 'unused',
      role: 'OWNER',
      status: 'active',
      warehouse_scopes: ['*'],
      store_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, mid: merchant_id, sid, role: 'OWNER', st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      user_id: user.id,
      merchant_id,
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      device_id: sid,
      expires_at: new Date(Date.now() + 3600000),
    },
  });
  return { user: user.id, token };
}

export async function withUpload(
  databaseUrl: string | undefined,
  run: (fixture: Fixture) => Promise<void>,
  maxAttachmentBytes = png.length
) {
  // Locally the URL must be injected, so a run never falls back to the shared development
  // database. CI provides its own throwaway PostgreSQL on 5433, as the other API suites use.
  databaseUrl =
    databaseUrl?.trim() ||
    (process.env.CI === 'true' || process.env.CI === '1'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!databaseUrl) throw Error('Inject DATABASE_URL for the attachment integration database.');
  // Config validation and PrismaService read the URL from the environment, so bind it there
  // before anything is imported or constructed, and restore the caller's value whatever happens.
  const inheritedUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  try {
    await runFixture(databaseUrl, run, maxAttachmentBytes);
  } finally {
    if (inheritedUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = inheritedUrl;
  }
}

async function runFixture(
  databaseUrl: string,
  run: (fixture: Fixture) => Promise<void>,
  maxAttachmentBytes: number
) {
  // Load the application and Prisma only after verifying the runner supplied the URL.
  const { AppModule } = await import('../app.module');
  const { AttachmentsModule } = await import('./attachments.module');
  const { PrismaService } = await import('../prisma/prisma.service');
  const { PrismaModule } = await import('../prisma/prisma.module');
  const { StorageService } = await import('../storage/storage.service');
  const { RbacService } = await import('../rbac/rbac.service');
  const { APP_CONFIG } = await import('../config.token');
  const { validateConfig } = await import('@shipde/config');
  const defaults = validateConfig();
  const config: AppConfig = {
    ...defaults,
    DATABASE_URL: databaseUrl,
    MAX_ATTACHMENT_SIZE_BYTES: maxAttachmentBytes,
  };
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>();
  // Same order as main.ts: CORS first, then the production body parsers at the default size, so a real photo
  // reaches the size check and a parser rejection still carries the CORS headers.
  enableWebCors(app, defaults.FRONTEND_URL);
  applyBodyParsers(app, defaults.MAX_ATTACHMENT_SIZE_BYTES);
  // One shared PrismaService lives in PrismaModule; feature modules import it.
  const db = app.select(PrismaModule).get(PrismaService, { strict: true });
  const storage = app.select(AttachmentsModule).get(StorageService, { strict: true });
  const merchant = randomUUID(),
    other = randomUUID();
  const tenants = { merchant_id: { in: [merchant, other] } };
  try {
    await app.init();
    await app.get(RbacService).ensurePlatformSeed();
    await db.merchant.createMany({
      data: [merchant, other].map((id) => ({ id, code: id, name: 'Return upload fixture' })),
    });
    const owner = await session(db, merchant);
    const outsider = await session(db, other);
    const account = await db.carrierAccount.create({
      data: {
        merchant_id: merchant,
        carrier_code: 'GHN',
        label: 'fixture',
        encrypted_credentials: 'unused',
      },
    });
    const order = await db.order.create({
      data: {
        merchant_id: merchant,
        order_code: merchant,
        recipient_name: 'Fixture',
        recipient_phone: '0000000000',
        recipient_province: 'Test',
        recipient_address: 'Test',
        created_at: new Date(),
      },
    });
    const warehouse = randomUUID(),
      branch = randomUUID();
    const shipment = await db.shipment.create({
      data: {
        merchant_id: merchant,
        order_id: order.id,
        order_code: order.order_code,
        carrier_code: 'GHN',
        carrier_account_id: account.id,
        tracking_code: merchant,
        branch_id: branch,
        warehouse_id: warehouse,
      },
    });
    const record = await db.returnRecord.create({
      data: {
        merchant_id: merchant,
        shipment_id: shipment.id,
        tracking_code: merchant,
        return_warehouse_id: warehouse,
      },
    });
    const upload = (changes = {}, token = owner.token, key?: string) => {
      const post = request(app.getHttpServer())
        .post('/api/v1/attachments/upload')
        .set('Authorization', 'Bearer ' + token);
      if (key) post.set('Idempotency-Key', key);
      return post.send({
        file_name: 'return.png',
        mime_type: 'image/png',
        entity_type: 'RETURN',
        entity_id: record.id,
        content_base64: png.toString('base64'),
        ...changes,
      });
    };
    await run({
      db,
      storage,
      merchant,
      user: owner.user,
      token: owner.token,
      returnId: record.id,
      upload,
      server: app.getHttpServer(),
      origin: new URL(defaults.FRONTEND_URL).origin,
      secondToken: outsider.token,
    });
  } finally {
    try {
      const intents = await db.attachmentOrphanCleanup.findMany({
        where: tenants,
        select: { merchant_id: true, storage_key: true },
      });
      for (const intent of intents) {
        assert.ok(
          intent.storage_key.startsWith('merchants/' + intent.merchant_id + '/attachments/')
        );
        await storage.deleteObject(intent.storage_key);
        assert.equal((await storage.headObject(intent.storage_key)).exists, false);
      }
    } finally {
      try {
        await db.merchant.deleteMany({ where: { id: tenants.merchant_id } });
        assert.equal(await db.attachment.count({ where: tenants }), 0);
        assert.equal(await db.attachmentOrphanCleanup.count({ where: tenants }), 0);
        assert.equal(await db.auditLog.count({ where: tenants }), 0);
      } finally {
        await app.close();
      }
    }
  }
}
