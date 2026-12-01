import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  NotificationChannelEnum,
  Prisma,
  NotificationDeliveryStateEnum,
  NotificationStatusEnum,
  RoleEnum,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationProcessor } from './notification.processor';
import { OutboxDispatcher } from '../dispatcher/outbox.dispatcher';
import { NotificationJobData, NotificationsWorker } from './notifications.worker';
import {
  NOTIFICATION_EVENT,
  NOTIFICATION_MATRIX_RULES,
  NOTIFICATION_QUEUE_NAME,
  NotificationEventType,
  buildDeliveryRetryOutboxKey,
  buildNotificationOutboxKey,
  buildProviderSubmissionId,
  evaluateRecipientSchedule,
} from '@shipde/contracts';
import { OutboxStatusEnum } from '@prisma/client';
import { Queue } from 'bullmq';
import { AppConfig, resolveNotificationDeliveryConfig } from '@shipde/config';
import {
  ControlledNotificationEmailTransport,
  buildFixtureNotificationEnvelope,
} from '@shipde/testkit';

/**
 * FEAT-COM-09 Slice A — Worker Processor Live DB Integration Suite
 * Covers TEST-COM-09-01 (14 events fixture-labelled), 02 (D3 channel-off override & SKIPPED_NO_VERIFIED_EMAIL),
 * 04 (dedupe/replay/recurring incident_id), 05 (input/import revisions), 08 (two warehouses + custom role),
 * 10 (NOT_CONFIGURED, TIMEOUT->UNKNOWN no auto-retry, FAILED->DEAD_LETTER + audit),
 * 11 (fake clock digest/resolution), 16 (tenant-scoped retention purge preserving AuditLog).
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
function runHttpLeg(input: Record<string, unknown>) {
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

test('FEAT-COM-09 Slice A Worker Integration: D3/D4/D5/D6 processor, email state machine, real BullMQ/Redis dispatch, resolution, and retention', async () => {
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
  const createdMerchants: string[] = [];
  let createdPermissionId: string | null = null;

  try {
    const m1 = await prisma.merchant.create({
      data: { name: `WorkerM1 ${suffix}`, code: `WM1${suffix}`, status: 'ACTIVE' },
    });
    const m2 = await prisma.merchant.create({
      data: { name: `WorkerM2 ${suffix}`, code: `WM2${suffix}`, status: 'ACTIVE' },
    });
    createdMerchants.push(m1.id, m2.id);

    const whA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const whB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const br1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const ca1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

    // Owner with both channels=false (legacy row) AND unverified email -> D3 must still deliver in-app + SKIPPED_NO_VERIFIED_EMAIL
    const ownerLegacy = await prisma.user.create({
      data: {
        merchant_id: m1.id,
        email: `legacy.${suffix}@shipde.vn`,
        email_verified_at: null,
        full_name: 'Legacy Owner',
        password_hash: 'hash',
        role: RoleEnum.OWNER,
        status: 'active',
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: ['*'],
        notification_preferences: {
          channels: { in_app: false, email: false, push: false },
          subscriptions: {
            security_alerts: true,
            create_unknown: true,
            claim_deadline_warning: true,
          },
        },
      },
    });

    // Two WAREHOUSE users with different warehouse_scopes (TEST-COM-09-08)
    const whUserA = await prisma.user.create({
      data: {
        merchant_id: m1.id,
        email: `wha.${suffix}@shipde.vn`,
        email_verified_at: new Date(),
        full_name: 'Warehouse A',
        password_hash: 'hash',
        role: RoleEnum.WAREHOUSE,
        status: 'active',
        warehouse_scopes: [whA],
      },
    });
    const whUserB = await prisma.user.create({
      data: {
        merchant_id: m1.id,
        email: `whb.${suffix}@shipde.vn`,
        email_verified_at: new Date(),
        full_name: 'Warehouse B',
        password_hash: 'hash',
        role: RoleEnum.WAREHOUSE,
        status: 'active',
        warehouse_scopes: [whB],
      },
    });

    // Two custom roles in warehouse A's scope: only one holds the EVT-COM-09-06 capability (TEST-COM-09-08).
    // The base role is ACCOUNTANT, which EVT-COM-09-06 never addresses, so only the capability can match.
    let pickupManage = await prisma.permission.findUnique({ where: { code: 'pickup.manage' } });
    if (!pickupManage) {
      pickupManage = await prisma.permission.create({
        data: { code: 'pickup.manage', name: 'Pickup manage', category: 'pickup' },
      });
      createdPermissionId = pickupManage.id;
    }
    const makeCustomRoleUser = async (name: string, permissionIds: string[]) => {
      const role = await prisma.role.create({
        data: {
          merchant_id: m1.id,
          name,
          name_lower: name.toLowerCase(),
          permissions: { create: permissionIds.map((permission_id) => ({ permission_id })) },
        },
      });
      return prisma.user.create({
        data: {
          merchant_id: m1.id,
          email: `${name.toLowerCase().replace(/ /g, '-')}.${suffix}@example.invalid`,
          full_name: name,
          password_hash: 'hash',
          role: RoleEnum.ACCOUNTANT,
          custom_role_id: role.id,
          status: 'active',
          warehouse_scopes: [whA],
        },
      });
    };
    const customWithCapability = await makeCustomRoleUser('Pickup custom', [pickupManage.id]);
    const customWithoutCapability = await makeCustomRoleUser('Plain custom', []);

    // Verified owner in m2 for email transport tests (NOT_CONFIGURED / UNKNOWN / DEAD_LETTER)
    const ownerM2 = await prisma.user.create({
      data: {
        merchant_id: m2.id,
        email: `ownerm2.${suffix}@shipde.vn`,
        email_verified_at: new Date(),
        full_name: 'Owner M2',
        password_hash: 'hash',
        role: RoleEnum.OWNER,
        status: 'active',
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: ['*'],
      },
    });

    // 1. TEST-COM-09-02: Protected EVT-COM-09-05 overrides channels.in_app=false & records SKIPPED_NO_VERIFIED_EMAIL
    const envCreateUnknown = buildFixtureNotificationEnvelope('EVT-COM-09-05', {
      merchantId: m1.id,
      sourceId: 'shp-u1',
      branchId: br1,
      warehouseId: whA,
    });
    const res1 = await processor.processEnvelope(envCreateUnknown, 'corr-w1');
    assert.equal(res1.status, 'PROCESSED');
    const nLegacy = await prisma.notification.findFirst({
      where: { merchant_id: m1.id, recipient_user_id: ownerLegacy.id, event_type: 'EVT-COM-09-05' },
      include: { deliveries: true },
    });
    assert.ok(nLegacy, 'Protected event must deliver in-app even when channels.in_app=false');
    const emailDel = nLegacy.deliveries.find((d) => d.channel === NotificationChannelEnum.EMAIL);
    assert.equal(emailDel?.state, NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL);

    // 2. TEST-COM-09-08: Warehouse A gets EVT-COM-09-06 for whA, Warehouse B gets 0
    const envPickup = buildFixtureNotificationEnvelope('EVT-COM-09-06', {
      merchantId: m1.id,
      sourceId: 'shp-p1',
      warehouseId: whA,
    });
    await processor.processEnvelope(envPickup, 'corr-w2');
    for (const [user, expected] of [
      [customWithCapability, 1],
      [customWithoutCapability, 0],
    ] as const) {
      assert.equal(
        await prisma.notification.count({
          where: { merchant_id: m1.id, recipient_user_id: user.id, event_type: 'EVT-COM-09-06' },
        }),
        expected,
        `${user.full_name} must have ${expected} pickup notices`
      );
    }
    const countA = await prisma.notification.count({
      where: { merchant_id: m1.id, recipient_user_id: whUserA.id, event_type: 'EVT-COM-09-06' },
    });
    const countB = await prisma.notification.count({
      where: { merchant_id: m1.id, recipient_user_id: whUserB.id, event_type: 'EVT-COM-09-06' },
    });
    assert.equal(countA, 1);
    assert.equal(countB, 0);

    // 3. TEST-COM-09-10: TIMEOUT_UNKNOWN stays UNKNOWN with 1 call (NEVER auto-retried)
    controlledTransport.mode = 'TIMEOUT_UNKNOWN';
    controlledTransport.calls.length = 0;
    const envUnknownEmail = buildFixtureNotificationEnvelope('EVT-COM-09-02', {
      merchantId: m2.id,
      sourceId: ca1,
      carrierAccountId: ca1,
      incidentId: 'inc-timeout-1',
    });
    await processor.processEnvelope(envUnknownEmail, 'corr-w3');
    assert.equal(controlledTransport.calls.length, 1, 'UNKNOWN must NEVER auto-retry');
    const unknownRow = await prisma.notificationChannelDelivery.findFirst({
      where: {
        channel: NotificationChannelEnum.EMAIL,
        notification: {
          merchant_id: m2.id,
          recipient_user_id: ownerM2.id,
          event_type: 'EVT-COM-09-02',
        },
      },
    });
    assert.equal(unknownRow?.state, NotificationDeliveryStateEnum.UNKNOWN);
    assert.ok(unknownRow?.provider_submission_id?.startsWith('com09-email:'));

    // Replaying same event while UNKNOWN must NOT send a second email
    await processor.processEnvelope(envUnknownEmail, 'corr-w3-replay');
    assert.equal(controlledTransport.calls.length, 1);

    // 4. TEST-COM-09-10: FAILED retries up to maxAttempts (2) then escalates to DEAD_LETTER + AuditLog
    controlledTransport.mode = 'FAILED';
    controlledTransport.calls.length = 0;
    const envFailEmail = buildFixtureNotificationEnvelope('EVT-COM-09-02', {
      merchantId: m2.id,
      sourceId: ca1,
      carrierAccountId: ca1,
      incidentId: 'inc-fail-2', // distinct incident_id -> new notice (TEST-COM-09-04)
    });
    const failStartedAt = Date.now();
    await processor.processEnvelope(envFailEmail, 'corr-w4');
    assert.equal(controlledTransport.calls.length, 1, 'The retry must not run before its backoff');
    const failedRow = await prisma.notificationChannelDelivery.findFirstOrThrow({
      where: {
        channel: NotificationChannelEnum.EMAIL,
        state: NotificationDeliveryStateEnum.FAILED,
        notification: { merchant_id: m2.id },
      },
    });
    const autoRetryKey = buildDeliveryRetryOutboxKey({
      merchantId: m2.id,
      deliveryId: failedRow.id,
      attempt: 2,
      automatic: true,
    });
    const autoRetry = () =>
      prisma.outboxEvent.findUniqueOrThrow({ where: { idempotency_key: autoRetryKey } });
    const scheduled = await autoRetry();
    assert.ok(
      scheduled.scheduled_at.getTime() >= failStartedAt + 90_000,
      'The stored retry must wait the configured backoff'
    );
    const retryJobs: NotificationJobData[] = [];
    const retryDispatcher = new OutboxDispatcher(config, prisma);
    (retryDispatcher as any).notificationQueue = {
      add: async (_name: string, data: NotificationJobData) => {
        if (data.outboxId === scheduled.id) retryJobs.push(data);
      },
      getJobState: async () => 'unknown',
    };
    // Not due yet: a replayed event, the dispatcher and a recovery pass 60 seconds ahead all leave it alone.
    await processor.processEnvelope(envFailEmail, 'corr-w4-replay');
    await retryDispatcher.dispatchPendingNotifications(10);
    await retryDispatcher.recoverStaleNotificationProcessing(-60_000);
    assert.equal(controlledTransport.calls.length, 1);
    assert.equal(retryJobs.length, 0);
    assert.deepEqual(await autoRetry(), scheduled, 'Waiting must not use up outbox attempts');
    // Due: one attempt, even when the job is delivered twice. It is the last one allowed.
    await prisma.outboxEvent.update({
      where: { id: scheduled.id },
      data: { scheduled_at: new Date(Date.now() - 1000) },
    });
    await retryDispatcher.dispatchPendingNotifications(10);
    assert.equal(retryJobs.length, 1);
    // Both deliveries of the job read the FAILED row before either can claim it.
    let readers = 0;
    let releaseReaders = () => {};
    const bothRead = new Promise<void>((resolve) => (releaseReaders = resolve));
    const barrierPrisma = prisma.$extends({
      query: {
        notificationChannelDelivery: {
          findFirst: async ({ args, query }) => {
            const row = await query(args);
            readers += 1;
            if (readers === 2) releaseReaders();
            // Bounded, so a missing second reader fails the assertion below instead of hanging.
            await Promise.race([bothRead, new Promise((r) => setTimeout(r, 10_000).unref())]);
            return row;
          },
        },
      },
    }) as unknown as PrismaService;
    const retryWorker = new NotificationsWorker(
      config,
      prisma,
      new NotificationProcessor(barrierPrisma, config, controlledTransport)
    );
    await Promise.all([retryWorker.handleJob(retryJobs[0]), retryWorker.handleJob(retryJobs[0])]);
    assert.equal(readers, 2);
    assert.deepEqual(
      controlledTransport.calls.map((call) => call.submissionId),
      [1, 2].map((attempt) => buildProviderSubmissionId(failedRow.notification_id, attempt))
    );
    assert.equal((await autoRetry()).status, OutboxStatusEnum.PUBLISHED);
    await prisma.outboxEvent.delete({ where: { id: scheduled.id } });
    const dlRow = await prisma.notificationChannelDelivery.findFirst({
      where: {
        channel: NotificationChannelEnum.EMAIL,
        state: NotificationDeliveryStateEnum.DEAD_LETTER,
        notification: { merchant_id: m2.id },
      },
    });
    assert.ok(dlRow, 'Exhausted FAILED email must escalate to DEAD_LETTER');
    const dlAudit = await prisma.auditLog.findFirst({
      where: { merchant_id: m2.id, action: 'NOTIFICATION_EMAIL_DEAD_LETTERED' },
    });
    assert.ok(dlAudit, 'DEAD_LETTER escalation must record immutable AuditLog');

    // 4b. TEST-COM-09-10: recovery never takes attempts from a queued or running job, only from a lost one
    const livePrefix = `com09-live-${suffix}`;
    const liveQueue = new Queue(NOTIFICATION_QUEUE_NAME, {
      prefix: livePrefix,
      connection: redisCfg,
    });
    const sends: string[] = [];
    let sendStarted = () => {};
    let releaseSend = () => {};
    const started = new Promise<void>((resolve) => (sendStarted = resolve));
    const released = new Promise<void>((resolve) => (releaseSend = resolve));
    const liveWorker = new NotificationsWorker(
      config,
      prisma,
      new NotificationProcessor(prisma, config, {
        send: async ({ submissionId }) => {
          sends.push(submissionId);
          sendStarted();
          await released;
          return { outcome: 'SENT', providerMessageId: `msg-${submissionId}` };
        },
      })
    );
    const liveEnvelope = buildFixtureNotificationEnvelope('EVT-COM-09-02', {
      merchantId: m2.id,
      sourceId: ca1,
      carrierAccountId: ca1,
      incidentId: 'inc-live-1',
    });
    const [liveRow, lostRow] = await Promise.all(
      ['live', 'lost'].map((name) =>
        prisma.outboxEvent.create({
          data: {
            event_type: NOTIFICATION_EVENT,
            payload: liveEnvelope as object,
            correlation_id: `corr-${name}-${suffix}`,
            idempotency_key: `com09-${name}-${suffix}`,
            // The lost row was claimed, but its job never reached Redis.
            status: name === 'lost' ? OutboxStatusEnum.PROCESSING : OutboxStatusEnum.PENDING,
          },
        })
      )
    );
    const liveDispatcher = new OutboxDispatcher(config, prisma);
    (liveDispatcher as any).notificationQueue = liveQueue;
    const readRow = (id: string) => prisma.outboxEvent.findUniqueOrThrow({ where: { id } });
    const recoverAfterTwoMinutes = async (id: string) => {
      await prisma.outboxEvent.update({
        where: { id },
        data: { scheduled_at: new Date(Date.now() - 120_000) },
      });
      await liveDispatcher.recoverStaleNotificationProcessing();
      const row = await readRow(id);
      return [row.status, row.attempts];
    };
    try {
      await liveDispatcher.dispatchPendingNotifications(50);
      const untouched = [OutboxStatusEnum.PROCESSING, 0];
      assert.deepEqual(await recoverAfterTwoMinutes(liveRow.id), untouched, 'queued job');
      await liveWorker.onModuleInit({ prefix: livePrefix });
      await Promise.race([started, new Promise((r) => setTimeout(r, 10_000).unref())]);
      assert.equal(sends.length, 1, 'The first send must be running');
      assert.deepEqual(await recoverAfterTwoMinutes(liveRow.id), untouched, 'running job');
      assert.deepEqual(await recoverAfterTwoMinutes(lostRow.id), [OutboxStatusEnum.PENDING, 1]);
      releaseSend();
      const liveDeadline = Date.now() + 10_000;
      while (
        (await readRow(liveRow.id)).status !== OutboxStatusEnum.PUBLISHED &&
        Date.now() < liveDeadline
      ) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const published = await readRow(liveRow.id);
      assert.deepEqual([published.status, published.attempts], [OutboxStatusEnum.PUBLISHED, 0]);
      assert.equal(new Set(sends).size, sends.length, 'No submission may be sent twice');
    } finally {
      releaseSend();
      await liveWorker.onModuleDestroy().catch(() => {});
      await liveQueue.obliterate({ force: true }).catch(() => {});
      await liveQueue.close().catch(() => {});
      await prisma.outboxEvent.deleteMany({ where: { id: { in: [liveRow.id, lostRow.id] } } });
    }

    // 4c. TEST-COM-09-10: a late result never changes, or is audited as changing, a recovered row
    const failOnce = async (incidentId: string) => {
      controlledTransport.mode = 'FAILED';
      await processor.processEnvelope(
        // A protected event, so its dispatch outcomes are audited too
        buildFixtureNotificationEnvelope('EVT-COM-09-05', {
          merchantId: m2.id,
          sourceId: incidentId,
        }),
        `corr-${incidentId}`
      );
      const row = await prisma.notificationChannelDelivery.findFirstOrThrow({
        where: {
          channel: NotificationChannelEnum.EMAIL,
          state: NotificationDeliveryStateEnum.FAILED,
          notification: { merchant_id: m2.id },
        },
        orderBy: { created_at: 'desc' },
      });
      const retry = await prisma.outboxEvent.findUniqueOrThrow({
        where: {
          idempotency_key: buildDeliveryRetryOutboxKey({
            merchantId: m2.id,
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
        where: { merchant_id: m2.id, entity_id: notificationId },
        orderBy: { created_at: 'asc' },
      });
    for (const [label, operatorReleased] of [
      ['recovered', false],
      ['released', true],
    ] as const) {
      const { row, retry } = await failOnce(`inc-late-${label}`);
      const auditsBefore = (await auditsFor(row.notification_id)).length;
      let stateDuringSend: NotificationDeliveryStateEnum | null = null;
      const lateProcessor = new NotificationProcessor(prisma, config, {
        send: async ({ submissionId }) => {
          // While the provider is still working, recovery gives up on this attempt.
          await prisma.notificationChannelDelivery.update({
            where: { id: row.id },
            data: { updated_at: new Date(Date.now() - 120_000) },
          });
          await processor.recoverStaleInFlightDeliveries();
          stateDuringSend = (await readDelivery(row.id)).state;
          if (operatorReleased) {
            await prisma.notificationChannelDelivery.update({
              where: { id: row.id },
              data: {
                state: NotificationDeliveryStateEnum.PENDING,
                attempts: 3,
                provider_submission_id: buildProviderSubmissionId(row.notification_id, 3),
              },
            });
          }
          return { outcome: 'SENT', providerMessageId: `late-${submissionId}` };
        },
      });
      await lateProcessor.processEnvelope(retry.payload, `corr-late-${label}`);
      assert.equal(stateDuringSend, NotificationDeliveryStateEnum.UNKNOWN);
      const after = await readDelivery(row.id);
      const attempt = operatorReleased ? 3 : 2;
      assert.deepEqual(
        [after.state, after.attempts, after.provider_submission_id, after.provider_message_id],
        [
          operatorReleased
            ? NotificationDeliveryStateEnum.PENDING
            : NotificationDeliveryStateEnum.UNKNOWN,
          attempt,
          buildProviderSubmissionId(row.notification_id, attempt),
          null,
        ]
      );
      const lateAudits = (await auditsFor(row.notification_id)).slice(auditsBefore);
      assert.deepEqual(
        lateAudits.map((audit) => audit.action),
        ['NOTIFICATION_EMAIL_LATE_RESULT_NOT_SAVED']
      );
      const lateValue = lateAudits[0].new_value as Record<string, unknown>;
      assert.equal(lateValue.committed, false);
      assert.equal(
        lateValue.provider_submission_id,
        buildProviderSubmissionId(row.notification_id, 2)
      );
      await prisma.outboxEvent.delete({ where: { id: retry.id } });
    }

    // 4d. TEST-COM-09-10: an unsent retry that can no longer run becomes a recoverable DEAD_LETTER row
    const exhaustRetry = async (id: string) => {
      await prisma.outboxEvent.update({
        where: { id },
        data: {
          status: OutboxStatusEnum.PROCESSING,
          attempts: 2,
          scheduled_at: new Date(Date.now() - 120_000),
        },
      });
      const lostJobDispatcher = new OutboxDispatcher(config, prisma);
      (lostJobDispatcher as any).notificationQueue = { getJobState: async () => 'unknown' };
      await lostJobDispatcher.recoverStaleNotificationProcessing();
      assert.equal((await readRow(id)).status, OutboxStatusEnum.FAILED);
    };
    const lost = await failOnce('inc-lost-retry');
    controlledTransport.calls.length = 0;
    await exhaustRetry(lost.retry.id);
    const deadLettered = await readDelivery(lost.row.id);
    assert.deepEqual(
      [deadLettered.state, deadLettered.attempts, deadLettered.provider_submission_id],
      [NotificationDeliveryStateEnum.DEAD_LETTER, 1, lost.row.provider_submission_id]
    );
    assert.equal(deadLettered.last_error_code, 'RETRY_JOB_EXHAUSTED');
    assert.equal(
      (await auditsFor(lost.row.notification_id)).filter(
        (audit) => audit.action === 'NOTIFICATION_EMAIL_DEAD_LETTERED'
      ).length,
      1
    );
    // The real API lists it, and the release commits its own live retry row.
    const lostRelease = runHttpLeg({
      merchantId: m2.id,
      ownerUserId: ownerM2.id,
      deliveryId: lost.row.id,
      expectedAttempt: 1,
      expectedSubmissionId: lost.row.provider_submission_id,
      idempotencyKey: `idem-lost-${suffix}`,
    });
    assert.equal(lostRelease.listedState, 'DEAD_LETTER');
    assert.equal(lostRelease.releaseStatus, 200, JSON.stringify(lostRelease.release));
    const operatorRetry = await prisma.outboxEvent.findUniqueOrThrow({
      where: {
        idempotency_key: buildDeliveryRetryOutboxKey({
          merchantId: m2.id,
          deliveryId: lost.row.id,
          attempt: 2,
        }),
      },
    });
    assert.equal(operatorRetry.status, OutboxStatusEnum.PENDING);
    // The old automatic event can neither send nor dead-letter the row the operator released.
    await processor.processEnvelope(lost.retry.payload, 'corr-stale-auto');
    await exhaustRetry(lost.retry.id);
    assert.equal((await readDelivery(lost.row.id)).state, NotificationDeliveryStateEnum.PENDING);
    assert.equal(controlledTransport.calls.length, 0);
    // A released row whose own retry job is lost stays recoverable too.
    await exhaustRetry(operatorRetry.id);
    const releasedLost = await readDelivery(lost.row.id);
    assert.deepEqual(
      [releasedLost.state, releasedLost.attempts],
      [NotificationDeliveryStateEnum.DEAD_LETTER, 2]
    );
    await prisma.outboxEvent.deleteMany({
      where: { id: { in: [lost.retry.id, operatorRetry.id] } },
    });

    // The cap is checked again when the retry runs: a lowered cap stops it before any send.
    const capped = await failOnce('inc-lower-cap');
    controlledTransport.calls.length = 0;
    await new NotificationProcessor(
      prisma,
      { ...config, NOTIFICATION_EMAIL_MAX_ATTEMPTS: 1 },
      controlledTransport
    ).processEnvelope(capped.retry.payload, 'corr-lower-cap');
    const cappedRow = await readDelivery(capped.row.id);
    assert.equal(controlledTransport.calls.length, 0);
    assert.deepEqual(
      [cappedRow.state, cappedRow.attempts, cappedRow.provider_submission_id],
      [NotificationDeliveryStateEnum.DEAD_LETTER, 1, capped.row.provider_submission_id]
    );
    await prisma.outboxEvent.delete({ where: { id: capped.retry.id } });

    // 4e. TEST-COM-09-10: an unconfirmed enqueue is ambiguous, so only a job proven missing costs an attempt
    const makeLastGeneration = async (id: string) =>
      prisma.outboxEvent.update({
        where: { id },
        data: {
          status: OutboxStatusEnum.PENDING,
          attempts: 2,
          scheduled_at: new Date(Date.now() - 1000),
        },
      });
    const ackPrefix = `com09-ack-${suffix}`;
    const ackQueue = new Queue(NOTIFICATION_QUEUE_NAME, {
      prefix: ackPrefix,
      connection: redisCfg,
    });
    const lostAck = await failOnce('inc-lost-ack');
    let ackSendStarted = () => {};
    let releaseAckSend = () => {};
    const ackStarted = new Promise<void>((resolve) => (ackSendStarted = resolve));
    const ackReleased = new Promise<void>((resolve) => (releaseAckSend = resolve));
    const ackWorker = new NotificationsWorker(
      config,
      prisma,
      new NotificationProcessor(prisma, config, {
        send: async ({ submissionId }) => {
          ackSendStarted();
          await ackReleased;
          return { outcome: 'SENT', providerMessageId: `msg-${submissionId}` };
        },
      })
    );
    const ackDispatcher = new OutboxDispatcher(config, prisma);
    (ackDispatcher as any).notificationQueue = {
      add: async (...args: Parameters<typeof ackQueue.add>) => {
        await ackQueue.add(...args);
        throw new Error('acknowledgment lost');
      },
      getJobState: (id: string) => ackQueue.getJobState(id),
    };
    const ackRow = async () => {
      const row = await readRow(lostAck.retry.id);
      return [row.status, row.attempts];
    };
    const recoverAckRow = async () => {
      await prisma.outboxEvent.update({
        where: { id: lostAck.retry.id },
        data: { scheduled_at: new Date(Date.now() - 120_000) },
      });
      await ackDispatcher.recoverStaleNotificationProcessing();
      return ackRow();
    };
    try {
      const kept = [OutboxStatusEnum.PROCESSING, 2];
      await makeLastGeneration(lostAck.retry.id);
      await ackDispatcher.dispatchPendingNotifications(50);
      assert.deepEqual(await ackRow(), kept, 'enqueued without acknowledgment');
      assert.deepEqual(await recoverAckRow(), kept, 'waiting without acknowledgment');
      await ackWorker.onModuleInit({ prefix: ackPrefix });
      await Promise.race([ackStarted, new Promise((r) => setTimeout(r, 10_000).unref())]);
      assert.equal(
        (await readDelivery(lostAck.row.id)).state,
        NotificationDeliveryStateEnum.IN_FLIGHT
      );
      assert.deepEqual(await recoverAckRow(), kept, 'sending without acknowledgment');
      releaseAckSend();
      const ackDeadline = Date.now() + 10_000;
      while ((await ackRow())[0] !== OutboxStatusEnum.PUBLISHED && Date.now() < ackDeadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.deepEqual(await ackRow(), [OutboxStatusEnum.PUBLISHED, 2]);
      assert.equal((await readDelivery(lostAck.row.id)).state, NotificationDeliveryStateEnum.SENT);
      assert.ok(
        (await auditsFor(lostAck.row.notification_id)).every(
          (audit) => audit.action !== 'NOTIFICATION_EMAIL_DEAD_LETTERED'
        )
      );
    } finally {
      releaseAckSend();
      await ackWorker.onModuleDestroy().catch(() => {});
      await ackQueue.obliterate({ force: true }).catch(() => {});
      await ackQueue.close().catch(() => {});
      await prisma.outboxEvent.deleteMany({ where: { id: lostAck.retry.id } });
    }

    // The job never reached Redis. A failed lookup proves nothing; a missing job costs the attempt.
    const neverAdded = await failOnce('inc-never-added');
    await makeLastGeneration(neverAdded.retry.id);
    let lookup = async (): Promise<string> => {
      throw new Error('Redis is unavailable');
    };
    let inFlightRecoveries = 0;
    const offlineDispatcher = new OutboxDispatcher(config, prisma, {
      recoverStaleInFlightDeliveries: async () => {
        inFlightRecoveries += 1;
        return { recoveredCount: 0 };
      },
    } as unknown as NotificationProcessor);
    (offlineDispatcher as any).notificationQueue = {
      add: async () => {
        throw new Error('Redis is unavailable');
      },
      getJobState: () => lookup(),
    };
    await offlineDispatcher.dispatchPendingNotifications(50);
    await prisma.outboxEvent.update({
      where: { id: neverAdded.retry.id },
      data: { scheduled_at: new Date(Date.now() - 120_000) },
    });
    await offlineDispatcher.recoverStaleNotificationProcessing();
    await new OutboxDispatcher(config, prisma).recoverStaleNotificationProcessing(); // no queue yet
    const afterFailedLookup = await readRow(neverAdded.retry.id);
    assert.deepEqual(
      [afterFailedLookup.status, afterFailedLookup.attempts, inFlightRecoveries],
      [OutboxStatusEnum.PROCESSING, 2, 1]
    );
    lookup = async () => 'unknown';
    await offlineDispatcher.recoverStaleNotificationProcessing();
    assert.equal((await readRow(neverAdded.retry.id)).status, OutboxStatusEnum.FAILED);
    assert.equal(
      (await readDelivery(neverAdded.row.id)).state,
      NotificationDeliveryStateEnum.DEAD_LETTER
    );
    await prisma.outboxEvent.delete({ where: { id: neverAdded.retry.id } });

    // A dispatcher holding an old selection must not claim a row that was since rescheduled.
    for (const changed of [
      { attempts: 0, scheduled_at: new Date(Date.now() + 3_600_000) },
      { attempts: 1, scheduled_at: new Date(Date.now() - 1000) },
    ]) {
      const staleRow = await prisma.outboxEvent.create({
        data: {
          event_type: NOTIFICATION_EVENT,
          payload: liveEnvelope as object,
          correlation_id: `corr-stale-selection-${suffix}`,
          scheduled_at: new Date(Date.now() - 60_000),
        },
      });
      const staleSelectionPrisma = prisma.$extends({
        query: {
          outboxEvent: {
            findMany: async ({ args, query }) => {
              const rows = await query(args);
              await prisma.outboxEvent.update({ where: { id: staleRow.id }, data: changed });
              return rows;
            },
          },
        },
      }) as unknown as PrismaService;
      const enqueued: string[] = [];
      const staleDispatcher = new OutboxDispatcher(config, staleSelectionPrisma);
      (staleDispatcher as any).notificationQueue = {
        add: async (_name: string, data: NotificationJobData) => enqueued.push(data.outboxId),
      };
      await staleDispatcher.dispatchPendingNotifications(50);
      const unclaimed = await readRow(staleRow.id);
      await prisma.outboxEvent.delete({ where: { id: staleRow.id } });
      assert.ok(!enqueued.includes(staleRow.id), 'An old selection must not be enqueued');
      assert.deepEqual(
        [unclaimed.status, unclaimed.attempts, unclaimed.scheduled_at],
        [OutboxStatusEnum.PENDING, changed.attempts, changed.scheduled_at]
      );
    }

    // 5. TEST-COM-09-11: Resolution envelope marks matching active notice RESOLVED idempotently
    const resolveRes = await processor.processEnvelope(
      {
        schema_version: 1,
        event: 'EVT-COM-09-02',
        occurred_at: new Date().toISOString(),
        merchant_id: m2.id,
        is_resolution: true,
        target_group_key: `${ca1}:expiring:inc-fail-2`,
        resolution_id: 'res-inc-fail-2',
        source: {
          type: 'carrier_account',
          id: ca1,
          branch_id: null,
          warehouse_id: null,
          carrier_account_id: ca1,
        },
        payload: {},
      },
      'corr-w5'
    );
    assert.equal(resolveRes.status, 'RESOLVED');
    assert.equal(resolveRes.resolvedCount, 1);
    const resolvedNotice = await prisma.notification.findFirst({
      where: { merchant_id: m2.id, group_key: `${ca1}:expiring:inc-fail-2` },
    });
    assert.equal(resolvedNotice?.status, NotificationStatusEnum.RESOLVED);

    // 6. TEST-COM-09-16: Tenant-scoped retention purge deletes m1 expired rows without touching m2 or AuditLog
    const futureClock = new Date(Date.now() + 60 * 86400 * 1000);
    await prisma.notification.updateMany({
      where: { merchant_id: m1.id },
      data: { status: NotificationStatusEnum.RESOLVED, resolved_at: new Date() },
    });
    const m1Before = await prisma.notification.count({ where: { merchant_id: m1.id } });
    const auditFailure = prisma.$extends({
      query: {
        auditLog: {
          create: async () => {
            throw new Error('Simulated audit write failure');
          },
        },
      },
    });
    await assert.rejects(
      new NotificationProcessor(
        auditFailure as unknown as PrismaService,
        config,
        controlledTransport
      ).purgeExpiredForTenant(m1.id, futureClock, 'corr-w6-audit-failure'),
      /Simulated audit write failure/
    );
    assert.equal(
      await prisma.notification.count({ where: { merchant_id: m1.id } }),
      m1Before,
      'A purge whose audit write fails must not delete anything'
    );
    const purgeRes = await processor.purgeExpiredForTenant(m1.id, futureClock, 'corr-w6');
    assert.ok(purgeRes.deletedCount >= 1);
    const m2Remaining = await prisma.notification.count({ where: { merchant_id: m2.id } });
    assert.ok(m2Remaining >= 1, 'Purging m1 must not touch m2 notifications');
    const m1AuditCount = await prisma.auditLog.count({ where: { merchant_id: m1.id } });
    assert.ok(m1AuditCount >= 1, 'Retention purge must preserve immutable AuditLog');
    assert.equal(
      await prisma.auditLog.count({
        where: { merchant_id: m1.id, action: 'NOTIFICATION_RETENTION_PURGED' },
      }),
      1,
      'Only the committed purge is audited'
    );

    // 6b. TEST-COM-09-16: the approved rule for each event category, on a fixed clock
    const m3 = await prisma.merchant.create({
      data: { name: `WorkerM3 ${suffix}`, code: `WM3${suffix}`, status: 'ACTIVE' },
    });
    createdMerchants.push(m3.id);
    for (const role of [
      RoleEnum.OWNER,
      RoleEnum.OPS_CSKH,
      RoleEnum.WAREHOUSE,
      RoleEnum.ACCOUNTANT,
    ]) {
      // No verified email, so every email ends SKIPPED_NO_VERIFIED_EMAIL and holds nothing back.
      await prisma.user.create({
        data: {
          merchant_id: m3.id,
          email: `ret.${role.toLowerCase()}.${suffix}@shipde.vn`,
          full_name: `Retention ${role}`,
          password_hash: 'hash',
          role,
          status: 'active',
          store_scopes: ['*'],
          warehouse_scopes: ['*'],
          carrier_account_scopes: ['*'],
        },
      });
    }
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const expiresAt = new Date(createdAt.getTime() + 30 * 86_400_000);
    const purgeM3 = async (asOf = expiresAt) =>
      (await processor.purgeExpiredForTenant(m3.id, asOf, 'corr-w6b')).deletedCount;
    const storeM3 = async (
      event: NotificationEventType,
      sourceId: string,
      change: Record<string, unknown> = {}
    ) => {
      const envelope = buildFixtureNotificationEnvelope(event, { merchantId: m3.id, sourceId });
      Object.assign(envelope.payload, change);
      const result = await processor.processEnvelope(envelope, 'corr-w6b', createdAt, sourceId);
      assert.equal(result.status, 'PROCESSED', `${event}: ${result.error}`);
    };
    for (const event of Object.keys(NOTIFICATION_MATRIX_RULES) as NotificationEventType[]) {
      await storeM3(event, `ret-${event}`);
    }
    await storeM3('EVT-COM-09-08', 'ret-overdue', { condition: 'overdue', overdue_tier: 1 });
    const keptM3 = async () =>
      (
        await prisma.notification.findMany({
          where: { merchant_id: m3.id },
          distinct: ['source_id'],
          orderBy: { source_id: 'asc' },
        })
      ).map((row) => row.source_id);
    assert.equal((await keptM3()).length, 15, 'Every event must have stored a notice');
    // A neighbouring tenant's deletable row, and one written without the new column's value.
    const [template] = await prisma.notification.findMany({
      where: { merchant_id: m3.id, event_type: 'EVT-COM-09-03' },
      take: 1,
    });
    const { id: _templateId, ...templateData } = template;
    const neighbour = await prisma.notification.create({
      data: { ...templateData, merchant_id: m2.id, recipient_user_id: ownerM2.id },
    });
    const { retain_until_resolved: _omitted, ...withoutRule } = templateData;
    await prisma.notification.create({
      data: { ...withoutRule, source_id: 'ret-no-rule', group_key: 'ret-no-rule' },
    });

    assert.equal(await purgeM3(new Date(expiresAt.getTime() - 1)), 0, 'Nothing has expired yet');
    assert.ok((await purgeM3()) > 0);
    assert.deepEqual(
      await keptM3(),
      [
        ...['02', '04', '05', '06', '07', '12', '14'].map((n) => `ret-EVT-COM-09-${n}`),
        'ret-no-rule',
        'ret-overdue',
      ].sort()
    );
    const unresolved = await prisma.notification.findMany({
      where: { merchant_id: m3.id, source_id: { not: 'ret-no-rule' } },
      distinct: ['event_type', 'group_key'],
    });
    for (const row of unresolved) {
      await processor.processEnvelope(
        {
          ...buildFixtureNotificationEnvelope(row.event_type as NotificationEventType, {
            merchantId: m3.id,
            sourceId: row.source_id,
          }),
          is_resolution: true,
          target_group_key: row.group_key,
          resolution_id: `res-${row.id}`,
          payload: {},
        },
        'corr-w6b-resolve'
      );
    }
    assert.ok((await purgeM3()) > 0);
    assert.deepEqual(await keptM3(), ['ret-no-rule'], 'Expired and resolved notices are deleted');
    await prisma.notification.deleteMany({ where: { merchant_id: m3.id } });

    // An email that still needs work keeps its notice, whatever the category.
    for (const [state, kept] of [
      [NotificationDeliveryStateEnum.PENDING, true],
      [NotificationDeliveryStateEnum.IN_FLIGHT, true],
      [NotificationDeliveryStateEnum.FAILED, true],
      [NotificationDeliveryStateEnum.UNKNOWN, true],
      [NotificationDeliveryStateEnum.DEAD_LETTER, true],
      [NotificationDeliveryStateEnum.SENT, false],
      [NotificationDeliveryStateEnum.NOT_CONFIGURED, false],
      [NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL, false],
    ] as const) {
      const held = await prisma.notification.create({ data: templateData });
      await prisma.notificationChannelDelivery.create({
        data: {
          notification_id: held.id,
          channel: NotificationChannelEnum.EMAIL,
          state,
          correlation_id: 'corr-w6b-email',
        },
      });
      assert.equal(await purgeM3(), kept ? 0 : 1, `Email in ${state}`);
      await prisma.notification.deleteMany({ where: { id: held.id } });
    }

    // An email row being added while the purge runs must keep its notice too.
    const raced = await prisma.notification.create({ data: templateData });
    let purgeDuringInsert: Promise<number> = Promise.resolve(-1);
    await prisma.$transaction(async (tx) => {
      await tx.notificationChannelDelivery.create({
        data: {
          notification_id: raced.id,
          channel: NotificationChannelEnum.EMAIL,
          state: NotificationDeliveryStateEnum.PENDING,
          correlation_id: 'corr-w6b-race',
        },
      });
      purgeDuringInsert = purgeM3();
      await new Promise((r) => setTimeout(r, 1000));
    });
    assert.equal(await purgeDuringInsert, 0, 'The purge must see the email that was being added');
    assert.equal(await prisma.notification.count({ where: { id: raced.id } }), 1);
    assert.equal(await prisma.notification.count({ where: { id: neighbour.id } }), 1);

    // So must a notice committed after the purge took its locks, with its email still uncommitted.
    let late = raced;
    let lateEmail: Promise<unknown> = Promise.resolve();
    const purgePausedAfterLock = new NotificationProcessor(
      {
        $transaction: (run: (tx: unknown) => Promise<unknown>) =>
          prisma.$transaction((tx) =>
            run(
              new Proxy(tx, {
                get: (target, key) =>
                  key !== 'notification'
                    ? Reflect.get(target, key)
                    : {
                        deleteMany: async (args: Prisma.NotificationDeleteManyArgs) => {
                          late = await prisma.notification.create({
                            data: { ...templateData, source_id: 'ret-late', group_key: 'ret-late' },
                          });
                          await new Promise<void>((emailAdded) => {
                            lateEmail = prisma.$transaction(async (emailTx) => {
                              await emailTx.notificationChannelDelivery.create({
                                data: {
                                  notification_id: late.id,
                                  channel: NotificationChannelEnum.EMAIL,
                                  state: NotificationDeliveryStateEnum.PENDING,
                                  correlation_id: 'corr-w6b-late',
                                },
                              });
                              emailAdded();
                              await new Promise((r) => setTimeout(r, 1000));
                            });
                          });
                          return target.notification.deleteMany(args);
                        },
                      },
              })
            )
          ),
      } as any,
      config
    );
    // One deletable notice that the purge does lock, so the delete has something to remove.
    const locked = await prisma.notification.create({
      data: { ...templateData, source_id: 'ret-locked', group_key: 'ret-locked' },
    });
    const pausedPurge = await purgePausedAfterLock.purgeExpiredForTenant(
      m3.id,
      expiresAt,
      'corr-w6b-late'
    );
    await lateEmail;
    assert.equal(await prisma.notification.count({ where: { id: late.id } }), 1, 'Late notice');
    assert.equal(pausedPurge.deletedCount, 1, 'Only the locked notice may be deleted');
    assert.equal(await prisma.notification.count({ where: { id: locked.id } }), 0);
    assert.equal(await purgeM3(), 0, 'A later purge sees the committed email');
    await prisma.notification.deleteMany({
      where: { id: { in: [raced.id, neighbour.id, late.id] } },
    });

    // 7. Real BullMQ Queue -> Redis -> NotificationsWorker end-to-end dispatch + replay idempotency
    const liveOutboxKey = buildNotificationOutboxKey({
      merchantId: m2.id,
      eventType: 'EVT-COM-09-01',
      sourceFingerprint: `${ownerM2.id}:invite_sent:inv-disp-${suffix}`,
    });
    assert.ok(liveOutboxKey.includes(':'), 'DB outbox key preserves canonical colon format');
    const outboxRow = await prisma.outboxEvent.create({
      data: {
        event_type: NOTIFICATION_EVENT,
        payload: buildFixtureNotificationEnvelope('EVT-COM-09-01', {
          merchantId: m2.id,
          sourceId: `inv-disp-${suffix}`,
          affectedUserId: ownerM2.id,
        }) as any,
        correlation_id: 'corr-disp-live',
        idempotency_key: liveOutboxKey,
        status: OutboxStatusEnum.PENDING,
        scheduled_at: new Date(Date.now() - 60_000),
      },
    });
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

      // Dispatch through REAL BullMQ Queue -> Redis (proves colon-free jobId accepted by BullMQ 5)
      const dispRes = await dispatcher.dispatchPendingNotifications(10);
      assert.ok(
        dispRes.dispatched >= 1,
        `Expected real BullMQ dispatch >= 1, got ${JSON.stringify(dispRes)}`
      );

      // Bounded wait for real NotificationsWorker to consume from Redis & mark PUBLISHED
      const deadline = Date.now() + 10000;
      let publishedRow = await prisma.outboxEvent.findUnique({ where: { id: outboxRow.id } });
      while (publishedRow?.status !== OutboxStatusEnum.PUBLISHED && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
        publishedRow = await prisma.outboxEvent.findUnique({ where: { id: outboxRow.id } });
      }
      assert.equal(
        publishedRow?.status,
        OutboxStatusEnum.PUBLISHED,
        `Expected real Redis/BullMQ worker to mark outbox PUBLISHED, got ${publishedRow?.status}`
      );

      // Replay / stale generation must produce zero side effects -> still exactly 1 notification row
      await worker.handleJob({
        outboxId: outboxRow.id,
        attempt: 0,
        correlationId: 'corr-disp-live-replay',
        eventType: NOTIFICATION_EVENT,
        payload: outboxRow.payload as Record<string, unknown>,
        idempotencyKey: liveOutboxKey,
      });
      const liveNoticeCount = await prisma.notification.count({
        where: {
          merchant_id: m2.id,
          recipient_user_id: ownerM2.id,
          event_type: 'EVT-COM-09-01',
          source_id: `inv-disp-${suffix}`,
        },
      });
      assert.equal(
        liveNoticeCount,
        1,
        'Expected exactly one notification row after real dispatch + replay'
      );

      // Stale generation (attempt=0 while DB row is PROCESSING at attempt=1) must not publish or create notice
      const staleOutboxRow = await prisma.outboxEvent.create({
        data: {
          event_type: NOTIFICATION_EVENT,
          payload: buildFixtureNotificationEnvelope('EVT-COM-09-01', {
            merchantId: m2.id,
            sourceId: `inv-stale-${suffix}`,
            affectedUserId: ownerM2.id,
          }) as any,
          correlation_id: 'corr-stale-gen',
          idempotency_key: buildNotificationOutboxKey({
            merchantId: m2.id,
            eventType: 'EVT-COM-09-01',
            sourceFingerprint: `${ownerM2.id}:invite_sent:inv-stale-${suffix}`,
          }),
          status: OutboxStatusEnum.PROCESSING,
          attempts: 1,
        },
      });
      try {
        await worker.handleJob({
          outboxId: staleOutboxRow.id,
          attempt: 0,
          correlationId: 'corr-stale-gen',
          eventType: NOTIFICATION_EVENT,
          payload: staleOutboxRow.payload as Record<string, unknown>,
        });
        const stillProcessing = await prisma.outboxEvent.findUnique({
          where: { id: staleOutboxRow.id },
        });
        assert.equal(stillProcessing?.status, OutboxStatusEnum.PROCESSING);
        const staleNoticeCount = await prisma.notification.count({
          where: { merchant_id: m2.id, source_id: `inv-stale-${suffix}` },
        });
        assert.equal(staleNoticeCount, 0, 'Stale generation job must produce zero side effects');
      } finally {
        await prisma.outboxEvent.delete({ where: { id: staleOutboxRow.id } }).catch(() => {});
      }

      // 8. P1 #1 combined path: real HTTP RELEASE_FOR_RETRY AT configured cap (UNKNOWN attempts=2 ->
      //    reserved attempt=3) -> the outbox row that request committed -> real dispatcher -> BullMQ/Redis
      //    -> NotificationsWorker -> EXACTLY 1 fixture-transport call with the reserved submissionId.
      //    Replays (HTTP same idempotency key, worker same outbox job, processor same envelope) = 0 extra calls.
      //    Transport evidence is fixture-only (ControlledNotificationEmailTransport), not the production adapter.
      controlledTransport.mode = 'SENT';
      controlledTransport.calls.length = 0;
      const atCapAttempt = 2; // equals emailMaxAttempts (2)
      const reservedAttempt = atCapAttempt + 1;
      const atCapSubId = buildProviderSubmissionId(dlRow.notification_id, atCapAttempt);
      const reservedSubId = buildProviderSubmissionId(dlRow.notification_id, reservedAttempt);
      await prisma.notificationChannelDelivery.update({
        where: { id: dlRow.id },
        data: {
          state: NotificationDeliveryStateEnum.UNKNOWN,
          attempts: atCapAttempt,
          provider_submission_id: atCapSubId,
          provider_message_id: null,
        },
      });
      const httpResult = runHttpLeg({
        merchantId: m2.id,
        ownerUserId: ownerM2.id,
        deliveryId: dlRow.id,
        expectedAttempt: atCapAttempt,
        expectedSubmissionId: atCapSubId,
        idempotencyKey: `idem-e2e-release-${suffix}`,
      });
      assert.equal(httpResult.releaseStatus, 200, JSON.stringify(httpResult.release));
      assert.equal(httpResult.release.state, 'PENDING');
      assert.equal(httpResult.release.attempts, reservedAttempt);
      assert.equal(httpResult.release.provider_submission_id, reservedSubId);
      assert.equal(httpResult.replayStatus, 200, 'HTTP replay of the same idempotency key');
      assert.equal(httpResult.replay.attempts, reservedAttempt, 'HTTP replay must not re-reserve');
      // The exact row the HTTP request committed (no manual insert)
      const retryOutboxRow = await prisma.outboxEvent.findUnique({
        where: {
          idempotency_key: buildDeliveryRetryOutboxKey({
            merchantId: m2.id,
            deliveryId: dlRow.id,
            attempt: reservedAttempt,
          }),
        },
      });
      assert.ok(
        retryOutboxRow,
        'RELEASE_FOR_RETRY must have committed its DELIVERY_RETRY outbox row'
      );
      assert.equal(retryOutboxRow.status, OutboxStatusEnum.PENDING);
      assert.equal((retryOutboxRow.payload as any).provider_submission_id, reservedSubId);
      assert.equal(
        await prisma.outboxEvent.count({
          where: {
            idempotency_key: { contains: `delivery-retry` },
            payload: { path: ['delivery_id'], equals: dlRow.id },
          },
        }),
        1,
        'HTTP replay must not commit a second retry outbox row'
      );
      try {
        // The HTTP row keeps its persisted DB-default scheduled_at; poll the real dispatcher (bounded)
        // instead of a single immediate call, so host/DB clock skew cannot make the first pass miss it.
        const dispatchDeadline = Date.now() + 10000;
        let retryDispatched = 0;
        while (retryDispatched < 1 && Date.now() < dispatchDeadline) {
          retryDispatched += (await dispatcher.dispatchPendingNotifications(10)).dispatched;
          if (retryDispatched < 1) await new Promise((r) => setTimeout(r, 200));
        }
        assert.ok(
          retryDispatched >= 1,
          'Real dispatcher must pick up the HTTP-committed retry row'
        );
        const retryDeadline = Date.now() + 10000;
        let retryDone = await prisma.outboxEvent.findUnique({ where: { id: retryOutboxRow.id } });
        while (retryDone?.status !== OutboxStatusEnum.PUBLISHED && Date.now() < retryDeadline) {
          await new Promise((r) => setTimeout(r, 100));
          retryDone = await prisma.outboxEvent.findUnique({ where: { id: retryOutboxRow.id } });
        }
        assert.equal(retryDone?.status, OutboxStatusEnum.PUBLISHED);
        assert.equal(
          controlledTransport.calls.length,
          1,
          'RELEASE_FOR_RETRY at cap must execute exactly 1 provider call'
        );
        assert.equal(controlledTransport.calls[0].submissionId, reservedSubId);
        const sentAfterRetry = await prisma.notificationChannelDelivery.findUnique({
          where: { id: dlRow.id },
        });
        assert.equal(sentAfterRetry?.state, NotificationDeliveryStateEnum.SENT);

        // Replay the same committed outbox job through the real worker entry point -> 0 extra calls
        await worker.handleJob({
          outboxId: retryOutboxRow.id,
          attempt: retryDone?.attempts ?? 1,
          correlationId: 'corr-retry-job-replay',
          eventType: NOTIFICATION_EVENT,
          payload: retryOutboxRow.payload as Record<string, unknown>,
          idempotencyKey: retryOutboxRow.idempotency_key,
        });
        assert.equal(controlledTransport.calls.length, 1, 'Worker job replay must not resend');
        // Replay the same envelope directly in the processor -> 0 extra calls
        await processor.processEnvelope(retryOutboxRow.payload, 'corr-retry-replay');
        assert.equal(controlledTransport.calls.length, 1);
        const stillPublished = await prisma.outboxEvent.findUnique({
          where: { id: retryOutboxRow.id },
        });
        assert.equal(stillPublished?.status, OutboxStatusEnum.PUBLISHED);
      } finally {
        await prisma.outboxEvent.delete({ where: { id: retryOutboxRow.id } }).catch(() => {});
      }

      // 8b. TEST-COM-09-01: the four live D1 paths over real HTTP -> the outbox rows they committed
      //     -> real dispatcher -> BullMQ/Redis -> NotificationsWorker -> stored notices.
      //     The email transport is a fixture. Events 02-14 stay fixture evidence.
      const m4 = await prisma.merchant.create({
        data: { name: `WorkerM4 ${suffix}`, code: `WM4${suffix}`, status: 'ACTIVE' },
      });
      createdMerchants.push(m4.id);
      const ownerM4 = await prisma.user.create({
        data: {
          merchant_id: m4.id,
          email: `ownerm4.${suffix}@example.invalid`,
          email_verified_at: new Date(),
          full_name: 'Owner M4',
          password_hash: 'hash',
          role: RoleEnum.OWNER,
          status: 'active',
        },
      });
      const live = runHttpLeg({
        merchantId: m4.id,
        ownerUserId: ownerM4.id,
        inviteEmail: `live-invite.${suffix}@example.invalid`,
      });
      assert.deepEqual(live.statuses, [201, 200, 200, 200], JSON.stringify(live));
      const liveOutboxRows = () =>
        prisma.outboxEvent.findMany({
          where: {
            event_type: NOTIFICATION_EVENT,
            payload: { path: ['merchant_id'], equals: m4.id },
          },
        });
      try {
        let liveRows = await liveOutboxRows();
        assert.equal(liveRows.length, 4, 'Each path must commit exactly one outbox row');
        const liveDeadline = Date.now() + 15000;
        while (
          liveRows.some((row) => row.status !== OutboxStatusEnum.PUBLISHED) &&
          Date.now() < liveDeadline
        ) {
          await dispatcher.dispatchPendingNotifications(10);
          await new Promise((r) => setTimeout(r, 200));
          liveRows = await liveOutboxRows();
        }
        assert.deepEqual(
          liveRows.map((row) => [row.status, row.last_error]),
          Array(4).fill([OutboxStatusEnum.PUBLISHED, null])
        );
        const liveNotices = await prisma.notification.findMany({
          where: { merchant_id: m4.id },
          include: { deliveries: true },
        });
        // D4: the affected user and every OWNER.
        assert.deepEqual(
          liveNotices.map((n) => `${n.group_key.split(':')[1]} -> ${n.recipient_user_id}`).sort(),
          [
            `invite_accepted -> ${live.invitedUserId}`,
            `invite_accepted -> ${ownerM4.id}`,
            `invite_sent -> ${ownerM4.id}`,
            `mfa_changed -> ${ownerM4.id}`,
            `password_reset -> ${ownerM4.id}`,
          ].sort()
        );
        for (const notice of liveNotices) {
          assert.equal(notice.event_type, 'EVT-COM-09-01');
          assert.equal(notice.severity, 'HIGH');
          assert.deepEqual(notice.deliveries.map((d) => d.channel).sort(), [
            NotificationChannelEnum.EMAIL,
            NotificationChannelEnum.IN_APP,
          ]);
        }
      } finally {
        await prisma.outboxEvent
          .deleteMany({ where: { payload: { path: ['merchant_id'], equals: m4.id } } })
          .catch(() => {});
      }

      // 9. P1 #2: Transport throw transitions IN_FLIGHT -> UNKNOWN + stranded IN_FLIGHT crash recovery -> UNKNOWN (no re-send)
      const throwingTransport = {
        send: async () => {
          throw new Error('Simulated socket hangup after SMTP DATA');
        },
      };
      const crashProcessor = new NotificationProcessor(prisma, config, throwingTransport);
      const envThrow = buildFixtureNotificationEnvelope('EVT-COM-09-02', {
        merchantId: m2.id,
        sourceId: ca1,
        carrierAccountId: ca1,
        incidentId: 'inc-throw-3',
      });
      await crashProcessor.processEnvelope(envThrow, 'corr-throw');
      const thrownDel = await prisma.notificationChannelDelivery.findFirst({
        where: {
          channel: NotificationChannelEnum.EMAIL,
          notification: { merchant_id: m2.id, group_key: `${ca1}:expiring:inc-throw-3` },
        },
      });
      assert.equal(thrownDel?.state, NotificationDeliveryStateEnum.UNKNOWN);
      assert.equal(thrownDel?.last_error_code, 'TRANSPORT_EXCEPTION_UNKNOWN');

      // Simulate worker crash leaving row stranded in IN_FLIGHT -> recoverStaleInFlightDeliveries moves to UNKNOWN
      await prisma.notificationChannelDelivery.update({
        where: { id: thrownDel!.id },
        data: {
          state: NotificationDeliveryStateEnum.IN_FLIGHT,
          updated_at: new Date(Date.now() - 120_000),
        },
      });
      const recRes = await processor.recoverStaleInFlightDeliveries(60_000, new Date());
      assert.ok(recRes.recoveredCount >= 1);
      const recoveredDel = await prisma.notificationChannelDelivery.findUnique({
        where: { id: thrownDel!.id },
      });
      assert.equal(recoveredDel?.state, NotificationDeliveryStateEnum.UNKNOWN);
      assert.equal(recoveredDel?.last_error_code, 'WORKER_CRASH_AMBIGUOUS');

      // 10. P1 #4: Durable digest replay deduplication (same outboxId = no double-count; distinct outboxId = increment)
      const envDigest1 = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
        merchantId: m2.id,
        digestWindow: '2026-11-28',
        queueRevision: 1,
      });
      // Add an ACCOUNTANT in m2 to receive EVT-COM-09-10
      const acctM2 = await prisma.user.create({
        data: {
          merchant_id: m2.id,
          email: `acctm2.${suffix}@shipde.vn`,
          email_verified_at: new Date(),
          full_name: 'Accountant M2',
          password_hash: 'hash',
          role: RoleEnum.ACCOUNTANT,
          status: 'active',
          carrier_account_scopes: ['*'],
        },
      });
      await processor.processEnvelope(envDigest1, 'corr-d1', new Date(), 'outbox-digest-1');
      // Replay exact same outboxId -> digest_count MUST stay 1
      await processor.processEnvelope(envDigest1, 'corr-d1-replay', new Date(), 'outbox-digest-1');
      const dAfterReplay = await prisma.notification.findFirst({
        where: { merchant_id: m2.id, recipient_user_id: acctM2.id, event_type: 'EVT-COM-09-10' },
      });
      assert.equal(
        dAfterReplay?.digest_count,
        1,
        'Replaying same outboxId must not increment digest_count'
      );
      // Distinct event in same digest window -> digest_count increments to 2
      const envDigest2 = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
        merchantId: m2.id,
        digestWindow: '2026-11-28',
        queueRevision: 2,
      });
      await processor.processEnvelope(envDigest2, 'corr-d2', new Date(), 'outbox-digest-2');
      const dAfterSecond = await prisma.notification.findFirst({
        where: { merchant_id: m2.id, recipient_user_id: acctM2.id, event_type: 'EVT-COM-09-10' },
      });
      assert.equal(
        dAfterSecond?.digest_count,
        2,
        'Distinct event in same digest window must increment digest_count'
      );

      // Concurrent first contributions into a NEW digest group: two distinct outbox events race to
      // create the group row; exactly one row must exist and both contributions must count.
      const digestGroupRow = (window: string) =>
        prisma.notification.findMany({
          where: {
            merchant_id: m2.id,
            recipient_user_id: acctM2.id,
            event_type: 'EVT-COM-09-10',
            group_key: { endsWith: `:${window}` },
          },
        });
      const envRaceA = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
        merchantId: m2.id,
        digestWindow: '2026-11-29',
        queueRevision: 3,
      });
      const envRaceB = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
        merchantId: m2.id,
        digestWindow: '2026-11-29',
        queueRevision: 4,
      });
      await Promise.all([
        processor.processEnvelope(envRaceA, 'corr-race-a', new Date(), `outbox-race-a-${suffix}`),
        processor.processEnvelope(envRaceB, 'corr-race-b', new Date(), `outbox-race-b-${suffix}`),
      ]);
      const raceRows = await digestGroupRow('2026-11-29');
      assert.equal(raceRows.length, 1, 'Concurrent first contributions must share one group row');
      assert.equal(
        raceRows[0].digest_count,
        2,
        'Two distinct concurrent first contributions must both count'
      );

      // Same outbox event delivered twice concurrently into a NEW group: counted exactly once.
      const envSame = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
        merchantId: m2.id,
        digestWindow: '2026-11-30',
        queueRevision: 5,
      });
      await Promise.all([
        processor.processEnvelope(envSame, 'corr-same-1', new Date(), `outbox-same-${suffix}`),
        processor.processEnvelope(envSame, 'corr-same-2', new Date(), `outbox-same-${suffix}`),
      ]);
      const sameRows = await digestGroupRow('2026-11-30');
      assert.equal(sameRows.length, 1, 'Concurrent replay must not create a second group row');
      assert.equal(
        sameRows[0].digest_count,
        1,
        'Concurrent replay of one outbox event counts once'
      );

      // TEST-COM-09-11: a fake clock drives the governed schedule, as the future D1 producers will.
      // Fixture producer evidence only: nothing in this feature emits these events live.
      const scheduleAt = (timezone: string, now: string, eventAgeHours?: number) =>
        evaluateRecipientSchedule({
          ...resolveNotificationDeliveryConfig(config),
          timezone,
          now: new Date(now),
          eventAgeHours,
        });
      // Digest hour 8 in the recipient's timezone (UTC+7 here): 00:59Z is 07:59 local, 01:00Z is 08:00.
      let clockRevision = 10;
      for (const day of ['2026-12-10', '2026-12-11']) {
        assert.equal(scheduleAt(acctM2.timezone, `${day}T00:59:00Z`).digestDue, false);
        const due = scheduleAt(acctM2.timezone, `${day}T01:00:00Z`);
        assert.deepEqual([due.digestDue, due.localDate], [true, day]);
        clockRevision += 1;
        const envelope = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
          merchantId: m2.id,
          digestWindow: due.localDate,
          queueRevision: clockRevision,
        });
        const outboxId = `outbox-clock-${due.localDate}-${suffix}`;
        await processor.processEnvelope(envelope, 'corr-clock', new Date(), outboxId);
        await processor.processEnvelope(envelope, 'corr-clock-replay', new Date(), outboxId);
      }
      for (const day of ['2026-12-10', '2026-12-11']) {
        assert.deepEqual(
          (await digestGroupRow(day)).map((row) => row.digest_count),
          [1],
          `${day} must have its own digest notice, counted once`
        );
      }

      // Escalation tiers 4/12/24 hours: each boundary adds one notice, a replay adds none.
      const overdueShipment = `shp-tier-${suffix}`;
      const tierRows = () =>
        prisma.notification.findMany({
          where: {
            merchant_id: m1.id,
            recipient_user_id: whUserA.id,
            event_type: 'EVT-COM-09-06',
            source_id: overdueShipment,
          },
          orderBy: { group_key: 'asc' },
        });
      for (const [age, tier] of [
        [3.99, null],
        [4, 1],
        [11.99, 1],
        [12, 2],
      ] as const) {
        const due = scheduleAt(whUserA.timezone, '2026-12-10T01:00:00Z', age);
        assert.equal(due.escalationTier, tier, `${age} hours`);
        if (due.escalationTier === null) continue;
        const envelope = buildFixtureNotificationEnvelope('EVT-COM-09-06', {
          merchantId: m1.id,
          sourceId: overdueShipment,
          warehouseId: whA,
        });
        (envelope.payload as any).overdue_tier = due.escalationTier;
        await processor.processEnvelope(envelope, `corr-tier-${age}`);
      }
      assert.deepEqual(
        (await tierRows()).map((row) => row.group_key),
        [`${overdueShipment}:1`, `${overdueShipment}:2`]
      );
      // Reading resolves nothing; a resolution closes only the tier it targets.
      await prisma.notification.updateMany({
        where: { merchant_id: m1.id, source_id: overdueShipment },
        data: { read_at: new Date() },
      });
      await processor.processEnvelope(
        {
          ...buildFixtureNotificationEnvelope('EVT-COM-09-06', {
            merchantId: m1.id,
            sourceId: overdueShipment,
            warehouseId: whA,
          }),
          is_resolution: true,
          target_group_key: `${overdueShipment}:1`,
          resolution_id: `res-${overdueShipment}`,
          payload: {},
        },
        'corr-tier-resolve'
      );
      assert.deepEqual(
        (await tierRows()).map((row) => row.status),
        [NotificationStatusEnum.RESOLVED, NotificationStatusEnum.ACTIVE]
      );

      // Cross-midnight replay for EVT-COM-09-08 with digest_window: null must stay 1 row & digest_count=1.
      // Recipient timezone is the schema default Asia/Ho_Chi_Minh (UTC+7): 16:55Z/17:05Z are 23:55/00:05 local.
      const envReturnNull = buildFixtureNotificationEnvelope('EVT-COM-09-08', {
        merchantId: m1.id,
        sourceId: `ret-null-${suffix}`,
        warehouseId: whA,
      });
      (envReturnNull.payload as any).digest_window = null;
      await processor.processEnvelope(
        envReturnNull,
        'corr-ret-1',
        new Date('2026-11-28T16:55:00Z'),
        'outbox-ret-null-1'
      );
      await processor.processEnvelope(
        envReturnNull,
        'corr-ret-2',
        new Date('2026-11-28T17:05:00Z'),
        'outbox-ret-null-1'
      );
      const retNullRows = await prisma.notification.findMany({
        where: {
          merchant_id: m1.id,
          recipient_user_id: whUserA.id,
          event_type: 'EVT-COM-09-08',
          source_id: `ret-null-${suffix}`,
        },
      });
      assert.equal(
        retNullRows.length,
        1,
        'Cross-midnight replay with null digest_window must not duplicate'
      );
      assert.equal(retNullRows[0].digest_count, 1);
    } finally {
      await worker.onModuleDestroy().catch(() => {});
      await realQueue.obliterate({ force: true }).catch(() => {});
      await realQueue.close().catch(() => {});
      await prisma.outboxEvent.delete({ where: { id: outboxRow.id } }).catch(() => {});
    }
  } finally {
    for (const mid of createdMerchants) {
      await prisma.merchant.delete({ where: { id: mid } }).catch(() => {});
    }
    if (createdPermissionId) {
      await prisma.permission.delete({ where: { id: createdPermissionId } }).catch(() => {});
    }
    await prisma.$disconnect();
  }
});
