import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  NotificationChannelEnum,
  NotificationDeliveryStateEnum,
  Prisma,
  RoleEnum,
} from '@prisma/client';
import { Queue } from 'bullmq';
import { AppConfig } from '@shipde/config';
import { NOTIFICATION_QUEUE_NAME, buildDeliveryRetryOutboxKey } from '@shipde/contracts';
import {
  ControlledNotificationEmailTransport,
  buildFixtureNotificationEnvelope,
} from '@shipde/testkit';
import { OutboxDispatcher } from '../dispatcher/outbox.dispatcher';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationProcessor } from './notification.processor';
import { NotificationsWorker } from './notifications.worker';

/**
 * Shared setup for the FEAT-COM-09 worker DB suites; this file has no tests. Each test gets its own
 * merchants, users, transport and queue prefix. The dispatcher and recovery scan the whole outbox
 * and delivery tables, so the suites must run one file at a time (--test-concurrency=1).
 */
function requireTestDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL?.trim();
  if (!raw) {
    throw new Error(
      '[FAIL_CLOSED] DATABASE_URL must be explicitly injected for FEAT-COM-09 worker integration test (no .env or shipde_dev fallback).'
    );
  }
  return raw.replace(/^["']|["']$/g, '');
}

function requireTestRedisConfig(): { host: string; port: number; password?: string } {
  const host = process.env.REDIS_HOST?.trim();
  const portRaw = process.env.REDIS_PORT?.trim();
  if (!host || !portRaw || !/^\d+$/.test(portRaw)) {
    throw new Error(
      '[FAIL_CLOSED] REDIS_HOST and numeric REDIS_PORT must be explicitly injected for FEAT-COM-09 worker integration test (no 6379 fallback).'
    );
  }
  return {
    host,
    port: Number(portRaw),
    password: process.env.REDIS_PASSWORD || undefined,
  };
}

/** Runs the real API in a child process (notifications.release-e2e.spec.ts) and returns its result. */
export function runHttpLeg(input: Record<string, unknown>) {
  const repoRoot = path.resolve(process.cwd(), '..', '..');
  const httpLeg = spawnSync(
    'pnpm',
    [
      '--dir',
      path.join(repoRoot, 'apps', 'api'),
      'exec',
      'tsx',
      '--tsconfig',
      'tsconfig.json',
      'src/notifications/notifications.release-e2e.spec.ts',
    ],
    {
      encoding: 'utf8',
      shell: process.platform === 'win32',
      env: { ...process.env, RELEASE_E2E_INPUT: JSON.stringify(input) },
      timeout: 120_000,
    }
  );
  // The helper prints before closing the app: only a clean exit makes the printed result trustworthy.
  assert.equal(httpLeg.error, undefined, `HTTP leg failed to spawn: ${httpLeg.error?.message}`);
  assert.equal(
    httpLeg.status,
    0,
    `HTTP leg exited ${httpLeg.status} (signal ${httpLeg.signal}): ${(httpLeg.stderr || '').slice(-400)}`
  );
  const resultLine = (httpLeg.stdout || '')
    .split(/\r?\n/)
    .find((l) => l.startsWith('RELEASE_E2E_RESULT '));
  assert.ok(
    resultLine,
    `HTTP leg produced no result (exit ${httpLeg.status}): ${(httpLeg.stderr || '').slice(-400)}`
  );
  return JSON.parse(resultLine.slice('RELEASE_E2E_RESULT '.length));
}

async function openFixture() {
  process.env.DATABASE_URL = requireTestDatabaseUrl();
  const redisCfg = requireTestRedisConfig();
  const prisma = new PrismaService();
  await prisma.$connect();

  const suffix = `${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 1000)}`;
  const config: AppConfig = {
    NODE_ENV: 'test',
    PORT: 3098,
    WORKER_HEALTH_PORT: 3099,
    DATABASE_URL: process.env.DATABASE_URL,
    REDIS_HOST: redisCfg.host,
    REDIS_PORT: redisCfg.port,
    REDIS_PASSWORD: redisCfg.password,
    S3_ENDPOINT: 'http://localhost:9000',
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY: 'minioadmin',
    S3_SECRET_KEY: 'minioadmin',
    S3_BUCKET: 'test-bucket',
    S3_FORCE_PATH_STYLE: true,
    CARRIER_MODE: 'disabled',
    LOG_LEVEL: 'info',
    TRUST_PROXY_HOPS: 0,
    AUTH_TOKEN_TTL_SECONDS: 43200,
    AUTH_LOGIN_OTP_ENABLED: false,
    PASSWORD_RESET_TTL_SECONDS: 3600,
    FRONTEND_URL: 'http://localhost:3000',
    AUDIT_IDENTIFIER_HMAC_KEY: 'test-key-32-chars-long-for-worker-hmac',
    NOTIFICATION_EMAIL_PROVIDER_MODE: 'unconfigured',
    NOTIFICATION_EMAIL_LOOKUP_SUPPORTED: false,
    NOTIFICATION_EMAIL_MAX_ATTEMPTS: 2,
    NOTIFICATION_EMAIL_BACKOFF_MS: [90_000],
    NOTIFICATION_RETENTION_DAYS: 30,
  };

  const controlledTransport = new ControlledNotificationEmailTransport();
  const processor = new NotificationProcessor(prisma, config, controlledTransport);

  const merchantIds: string[] = [];
  const cleanups: Array<() => Promise<unknown>> = [];
  const createMerchant = async (label: string) => {
    const merchant = await prisma.merchant.create({
      data: { name: `Worker${label} ${suffix}`, code: `W${label}${suffix}`, status: 'ACTIVE' },
    });
    merchantIds.push(merchant.id);
    return merchant;
  };
  const createUser = (
    merchantId: string,
    label: string,
    data: Partial<Prisma.UserUncheckedCreateInput> & { role: RoleEnum }
  ) =>
    prisma.user.create({
      data: {
        merchant_id: merchantId,
        email: `${label}.${suffix}@example.invalid`,
        email_verified_at: new Date(),
        full_name: label,
        password_hash: 'hash',
        status: 'active',
        ...data,
      },
    });
  /** A verified OWNER with access to every scope. */
  const createOwner = async (merchantId: string) => {
    return prisma.user.create({
      data: {
        merchant_id: merchantId,
        email: `owner.${merchantId}@example.invalid`,
        email_verified_at: new Date(),
        full_name: 'Owner',
        password_hash: 'hash',
        role: RoleEnum.OWNER,
        status: 'active',
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: ['*'],
      },
    });
  };
  const close = async () => {
    for (const id of merchantIds) {
      await prisma.outboxEvent
        .deleteMany({ where: { payload: { path: ['merchant_id'], equals: id } } })
        .catch(() => {});
      await prisma.merchant.delete({ where: { id } }).catch(() => {});
    }
    for (const cleanup of cleanups) await cleanup().catch(() => {});
    await prisma.$disconnect();
  };
  return {
    prisma,
    config,
    redisCfg,
    suffix,
    controlledTransport,
    processor,
    createMerchant,
    createUser,
    createOwner,
    /** Runs after the merchants are deleted, for rows that their rows point to. */
    afterMerchants: (cleanup: () => Promise<unknown>) => cleanups.push(cleanup),
    close,
  };
}

export type WorkerFixture = Awaited<ReturnType<typeof openFixture>>;

export async function withWorkerFixture(run: (fx: WorkerFixture) => Promise<void>): Promise<void> {
  const fx = await openFixture();
  try {
    await run(fx);
  } finally {
    await fx.close();
  }
}

/** Runs the real dispatcher and worker on a private queue, and always closes them. */
export async function withPipeline(
  { prisma, config, suffix, processor }: WorkerFixture,
  run: (pipeline: { dispatcher: OutboxDispatcher; worker: NotificationsWorker }) => Promise<void>
): Promise<void> {
  const testQueuePrefix = `com09-test-${suffix}`;
  const realQueue = new Queue(NOTIFICATION_QUEUE_NAME, {
    prefix: testQueuePrefix,
    connection: {
      host: config.REDIS_HOST,
      port: config.REDIS_PORT,
      password: config.REDIS_PASSWORD,
    },
  });
  const dispatcher = new OutboxDispatcher(config, prisma);
  const worker = new NotificationsWorker(config, prisma, processor);
  try {
    (dispatcher as any).notificationQueue = realQueue;
    await worker.onModuleInit({ prefix: testQueuePrefix });
    await run({ dispatcher, worker });
  } finally {
    await worker.onModuleDestroy().catch(() => {});
    await realQueue.obliterate({ force: true }).catch(() => {});
    await realQueue.close().catch(() => {});
  }
}

/** Email helpers for one merchant, which must have exactly one OWNER. */
export function emailHelpers(
  { prisma, processor, controlledTransport }: WorkerFixture,
  merchantId: string
) {
  const readRow = (id: string) => prisma.outboxEvent.findUniqueOrThrow({ where: { id } });
  const failOnce = async (incidentId: string) => {
    controlledTransport.mode = 'FAILED';
    await processor.processEnvelope(
      // A protected event, so its dispatch outcomes are audited too
      buildFixtureNotificationEnvelope('EVT-COM-09-05', {
        merchantId,
        sourceId: incidentId,
      }),
      `corr-${incidentId}`
    );
    const row = await prisma.notificationChannelDelivery.findFirstOrThrow({
      where: {
        channel: NotificationChannelEnum.EMAIL,
        state: NotificationDeliveryStateEnum.FAILED,
        notification: { merchant_id: merchantId },
      },
      orderBy: { created_at: 'desc' },
    });
    const retry = await prisma.outboxEvent.findUniqueOrThrow({
      where: {
        idempotency_key: buildDeliveryRetryOutboxKey({
          merchantId,
          deliveryId: row.id,
          attempt: 2,
          automatic: true,
        }),
      },
    });
    return { row, retry };
  };
  const readDelivery = (id: string) =>
    prisma.notificationChannelDelivery.findUniqueOrThrow({ where: { id } });
  const auditsFor = (notificationId: string) =>
    prisma.auditLog.findMany({
      where: { merchant_id: merchantId, entity_id: notificationId },
      orderBy: { created_at: 'asc' },
    });

  return { readRow, failOnce, readDelivery, auditsFor };
}

/** An ACCOUNTANT who receives the EVT-COM-09-10 digest, and a reader for one window's rows. */
export async function createDigestRecipient({ prisma }: WorkerFixture, merchantId: string) {
  const acctM2 = await prisma.user.create({
    data: {
      merchant_id: merchantId,
      email: `acct.${merchantId}@example.invalid`,
      email_verified_at: new Date(),
      full_name: 'Accountant M2',
      password_hash: 'hash',
      role: RoleEnum.ACCOUNTANT,
      status: 'active',
      carrier_account_scopes: ['*'],
    },
  });
  const digestGroupRow = (window: string) =>
    prisma.notification.findMany({
      where: {
        merchant_id: merchantId,
        recipient_user_id: acctM2.id,
        event_type: 'EVT-COM-09-10',
        group_key: { endsWith: `:${window}` },
      },
    });

  return { acctM2, digestGroupRow };
}
