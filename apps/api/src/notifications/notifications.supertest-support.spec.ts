import 'reflect-metadata';
import { describeDatabaseTarget, createApiTestModule } from '../../test-support/test-module';
import { createHash, randomUUID } from 'node:crypto';
import { TestingModule } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { APP_CONFIG } from '../config.token';
import { VERIFICATION_ADAPTER } from '../auth/auth.tokens';
import { AppConfig } from '@shipde/config';
import { MockVerificationDeliveryAdapter } from '@shipde/testkit';
import {
  NotificationSeverityEnum,
  NotificationStatusEnum,
  RoleEnum,
  SessionStatusEnum,
} from '@prisma/client';
import { signAccessToken, resolveAccessTokenSecret } from '../auth/token.util';

/**
 * Shared setup for the FEAT-COM-09 API DB suites; this file has no tests. Each test gets its own app,
 * two merchants, users, sessions and notices. Run one file at a time (--test-concurrency=1).
 */

async function bootTestApp() {
  const rawDbUrl = process.env.DATABASE_URL?.trim();
  if (!rawDbUrl) {
    throw new Error(
      '[FAIL_CLOSED] DATABASE_URL must be explicitly injected for FEAT-COM-09 live DB supertest (no .env or shipde_dev fallback).'
    );
  }
  const databaseUrl = rawDbUrl.replace(/^["']|["']$/g, '');
  process.env.DATABASE_URL = databaseUrl;

  const testConfig: AppConfig = {
    NODE_ENV: 'test',
    PORT: 3097,
    WORKER_HEALTH_PORT: 3096,
    DATABASE_URL: databaseUrl,
    REDIS_HOST: process.env.REDIS_HOST || 'localhost',
    REDIS_PORT: Number(process.env.REDIS_PORT || 6379),
    S3_ENDPOINT: process.env.S3_ENDPOINT || 'http://localhost:9000',
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY: 'minioadmin',
    S3_SECRET_KEY: 'minioadmin',
    S3_BUCKET: 'test-bucket',
    S3_FORCE_PATH_STYLE: true,
    CARRIER_MODE: 'disabled',
    LOG_LEVEL: 'info',
    TRUST_PROXY_HOPS: 1,
    AUTH_TOKEN_TTL_SECONDS: 43200,
    AUTH_LOGIN_OTP_ENABLED: false,
    PASSWORD_RESET_TTL_SECONDS: 3600,
    FRONTEND_URL: 'http://localhost:3000',
    AUDIT_IDENTIFIER_HMAC_KEY: ['test', 'key', '32', 'chars', 'long', 'for', 'hmac'].join('-'),
    MAX_IMPORT_FILE_SIZE_BYTES: 10 * 1024 * 1024,
    ALLOWED_IMPORT_MIME_TYPES: ['text/csv', 'text/plain'],
    MALWARE_SCANNER_ENABLED: false,
    MAX_ATTACHMENT_SIZE_BYTES: 10 * 1024 * 1024,
    ATTACHMENT_DEFAULT_RETENTION_DAYS: 90,
    BULK_ACTION_MAX_ITEMS: 100,
  };

  const mockDeliveryAdapter = new MockVerificationDeliveryAdapter();
  const moduleFixture: TestingModule = await createApiTestModule({
    imports: [AppModule],
  })
    .overrideProvider(APP_CONFIG)
    .useValue(testConfig)
    .overrideProvider(VERIFICATION_ADAPTER)
    .useValue(mockDeliveryAdapter)
    .compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  app.set('trust proxy', 1);
  await app.init();

  const prisma = app.get(PrismaService);
  const dbStatus = await prisma.checkReadiness();
  if (dbStatus !== 'up') {
    await app.close();
    throw new Error(
      `[FAIL_CLOSED] PostgreSQL database is not reachable at ${describeDatabaseTarget(databaseUrl)}.`
    );
  }

  return { app, prisma };
}

async function seedFixture(
  { app, prisma }: Awaited<ReturnType<typeof bootTestApp>>,
  createdMerchants: string[],
  createdUserIds: string[]
) {
  const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 1000)}`;

  const makeToken = async (userId: string, merchantId: string | null, role: RoleEnum) => {
    const secret = resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET);
    const { token } = signAccessToken(
      {
        sub: userId,
        sid: randomUUID(),
        mid: merchantId || undefined,
        role,
        st: 'ACTIVE',
      },
      secret,
      43200
    );
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await prisma.deviceSession.create({
      data: {
        user_id: userId,
        merchant_id: merchantId,
        session_token_hash: tokenHash,
        device_id: `com09_client_${randomUUID().slice(0, 8)}`,
        device_model: 'Supertest',
        user_agent: 'FEAT-COM-09 Slice A Harness',
        status: SessionStatusEnum.ACTIVE,
        expires_at: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      },
    });
    return { token, tokenHash };
  };
  const m1 = await prisma.merchant.create({
    data: { name: `Com09 M1 ${suffix}`, code: `C09M1${suffix}`, status: 'ACTIVE' },
  });
  createdMerchants.push(m1.id);

  const m2 = await prisma.merchant.create({
    data: { name: `Com09 M2 ${suffix}`, code: `C09M2${suffix}`, status: 'ACTIVE' },
  });
  createdMerchants.push(m2.id);

  const owner1 = await prisma.user.create({
    data: {
      merchant_id: m1.id,
      email: `owner1.${suffix}@shipde.vn`,
      full_name: 'Owner One',
      password_hash: 'hashedpassword',
      role: RoleEnum.OWNER,
      status: 'active',
      email_verified_at: new Date(),
    },
  });
  const ops1 = await prisma.user.create({
    data: {
      merchant_id: m1.id,
      email: `ops1.${suffix}@shipde.vn`,
      full_name: 'Ops One',
      password_hash: 'hashedpassword',
      role: RoleEnum.OPS_CSKH,
      status: 'active',
      email_verified_at: new Date(),
    },
  });
  const owner2 = await prisma.user.create({
    data: {
      merchant_id: m2.id,
      email: `owner2.${suffix}@shipde.vn`,
      full_name: 'Owner Two',
      password_hash: 'hashedpassword',
      role: RoleEnum.OWNER,
      status: 'active',
      email_verified_at: new Date(),
    },
  });
  const platformAdmin = await prisma.user.create({
    data: {
      merchant_id: null,
      email: `padmin.${suffix}@shipde.vn`,
      full_name: 'Platform Admin',
      password_hash: 'hashedpassword',
      role: RoleEnum.PLATFORM_ADMIN,
      status: 'active',
      email_verified_at: new Date(),
    },
  });
  createdUserIds.push(platformAdmin.id);

  const { token: owner1Token } = await makeToken(owner1.id, m1.id, RoleEnum.OWNER);
  const { token: ops1Token, tokenHash: ops1Hash } = await makeToken(
    ops1.id,
    m1.id,
    RoleEnum.OPS_CSKH
  );
  const { token: owner2Token } = await makeToken(owner2.id, m2.id, RoleEnum.OWNER);
  const { token: padminToken } = await makeToken(platformAdmin.id, null, RoleEnum.PLATFORM_ADMIN);
  // Seed notifications for owner1 (critical + medium) and owner2 (other tenant)
  const retention = new Date(Date.now() + 90 * 86400 * 1000);
  const nCritical = await prisma.notification.create({
    data: {
      merchant_id: m1.id,
      recipient_user_id: owner1.id,
      event_type: 'EVT-COM-09-05',
      severity: NotificationSeverityEnum.CRITICAL,
      severity_rank: 3,
      title: 'Unknown create outcome',
      body: 'Reconcile shipment before retry',
      source_type: 'shipment',
      source_id: 'shp-1',
      group_key: 'shp-1:att-1',
      link_path: '/shipments/shp-1',
      status: NotificationStatusEnum.ACTIVE,
      retention_until: retention,
    },
  });
  const nMedium = await prisma.notification.create({
    data: {
      merchant_id: m1.id,
      recipient_user_id: owner1.id,
      event_type: 'EVT-COM-09-03',
      severity: NotificationSeverityEnum.MEDIUM,
      severity_rank: 1,
      title: 'All carriers unavailable',
      body: 'Order has no serviceable carrier',
      source_type: 'order',
      source_id: 'ord-1',
      group_key: 'ord-1:1',
      link_path: '/orders/ord-1',
      status: NotificationStatusEnum.ACTIVE,
      retention_until: retention,
    },
  });
  const nOtherTenant = await prisma.notification.create({
    data: {
      merchant_id: m2.id,
      recipient_user_id: owner2.id,
      event_type: 'EVT-COM-09-01',
      severity: NotificationSeverityEnum.HIGH,
      severity_rank: 2,
      title: 'Other tenant notice',
      body: 'Tenant 2 only',
      source_type: 'invitation',
      source_id: 'inv-other',
      group_key: 'u2:invite_sent:inv-other',
      link_path: '/settings/notifications',
      status: NotificationStatusEnum.ACTIVE,
      retention_until: retention,
    },
  });

  return {
    app,
    prisma,
    suffix,
    makeToken,
    m1,
    owner1,
    ops1,
    owner1Token,
    ops1Token,
    ops1Hash,
    owner2Token,
    padminToken,
    nCritical,
    nMedium,
    nOtherTenant,
  };
}

export type ApiFixture = Awaited<ReturnType<typeof seedFixture>>;

export async function withApiFixture(run: (fx: ApiFixture) => Promise<void>): Promise<void> {
  const booted = await bootTestApp();
  const { app, prisma } = booted;
  const createdMerchants: string[] = [];
  const createdUserIds: string[] = [];
  try {
    await run(await seedFixture(booted, createdMerchants, createdUserIds));
  } finally {
    for (const mid of createdMerchants) {
      await prisma.outboxEvent
        .deleteMany({ where: { payload: { path: ['merchant_id'], equals: mid } } })
        .catch(() => {});
      await prisma.merchant.delete({ where: { id: mid } }).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await prisma.user.delete({ where: { id: uid } }).catch(() => {});
    }
    await app.close();
  }
}
