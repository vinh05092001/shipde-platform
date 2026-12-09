import 'reflect-metadata';
import { createApiTestModule } from '../../test-support/test-module';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { APP_CONFIG } from '../config.token';
import { VERIFICATION_ADAPTER } from '../auth/auth.tokens';
import { AppConfig } from '@shipde/config';
import { MockVerificationDeliveryAdapter } from '@shipde/testkit';
import { RoleEnum, SessionStatusEnum } from '@prisma/client';
import { signAccessToken, resolveAccessTokenSecret } from '../auth/token.util';
import { generateTotpCode } from '../auth/totp.util';
import { RbacService } from '../rbac/rbac.service';

/**
 * FEAT-COM-09 Slice A — HTTP leg of the combined D5 recovery acceptance path.
 *
 * Not a standalone suite: runHttpLeg() in the apps/worker integration tests runs this script with the
 * delivery it seeded, then feeds the outbox row this real HTTP request committed through the real
 * dispatcher, BullMQ/Redis and NotificationsWorker. It boots the real AppModule in-process, signs an
 * OWNER session for the seeded merchant, sends RELEASE_FOR_RETRY, replays the same idempotency key, and
 * prints one JSON line prefixed with RELEASE_E2E_RESULT. Input: env RELEASE_E2E_INPUT (JSON).
 *
 * With `inviteEmail` instead of a delivery, it drives the four live D1 paths over HTTP: send an invitation,
 * accept it, reset the owner's password and turn on the owner's MFA. The worker suite then processes the
 * outbox rows which those requests committed (TEST-COM-09-01).
 */
interface ReleaseInput {
  merchantId: string;
  ownerUserId: string;
  deliveryId: string;
  expectedAttempt: number;
  expectedSubmissionId: string;
  idempotencyKey: string;
  inviteEmail?: string;
}

async function main(): Promise<void> {
  const input = JSON.parse(process.env.RELEASE_E2E_INPUT || '{}') as ReleaseInput;
  const databaseUrl = (process.env.DATABASE_URL || '').trim().replace(/^["']|["']$/g, '');
  if (!databaseUrl || !(input.deliveryId || input.inviteEmail)) {
    throw new Error('[FAIL_CLOSED] DATABASE_URL and RELEASE_E2E_INPUT are required');
  }
  // The real AppModule connects to Redis (rate limiting): never fall back to a shared dev Redis.
  const redisHost = (process.env.REDIS_HOST || '').trim();
  const redisPort = Number(process.env.REDIS_PORT);
  if (!redisHost || !Number.isInteger(redisPort) || redisPort <= 0) {
    throw new Error('[FAIL_CLOSED] explicit REDIS_HOST and REDIS_PORT are required');
  }
  const testConfig: AppConfig = {
    NODE_ENV: 'test',
    PORT: 3095,
    WORKER_HEALTH_PORT: 3094,
    DATABASE_URL: databaseUrl,
    REDIS_HOST: redisHost,
    REDIS_PORT: redisPort,
    S3_ENDPOINT: process.env.S3_ENDPOINT || 'http://localhost:9000',
    S3_REGION: 'us-east-1',
    S3_ACCESS_KEY: 'minioadmin',
    S3_SECRET_KEY: 'minioadmin',
    S3_BUCKET: 'test-bucket',
    S3_FORCE_PATH_STYLE: true,
    CARRIER_MODE: 'disabled',
    LOG_LEVEL: 'error',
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
  const mailbox = new MockVerificationDeliveryAdapter();
  const moduleFixture = await createApiTestModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(testConfig)
    .overrideProvider(VERIFICATION_ADAPTER)
    .useValue(mailbox)
    .compile();
  const app = moduleFixture.createNestApplication<NestExpressApplication>();
  app.set('trust proxy', 1);
  await app.init();
  const prisma = app.get(PrismaService);
  const sessionHashes: string[] = [];
  const openOwnerSession = async () => {
    const { token } = signAccessToken(
      {
        sub: input.ownerUserId,
        sid: randomUUID(),
        mid: input.merchantId,
        role: RoleEnum.OWNER,
        st: 'ACTIVE',
      },
      resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
      43200
    );
    const sessionHash = createHash('sha256').update(token).digest('hex');
    sessionHashes.push(sessionHash);
    await prisma.deviceSession.create({
      data: {
        user_id: input.ownerUserId,
        merchant_id: input.merchantId,
        session_token_hash: sessionHash,
        device_id: `com09_e2e_${randomUUID().slice(0, 8)}`,
        device_model: 'Supertest',
        user_agent: 'FEAT-COM-09 combined recovery path',
        status: SessionStatusEnum.ACTIVE,
        expires_at: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    return token;
  };
  try {
    const token = await openOwnerSession();
    if (input.inviteEmail) {
      // Invitation authorization depends on the platform seed, which starts in the background.
      const rbac = app.get(RbacService);
      await rbac.seedPromise;
      rbac.assertPlatformSeedReady();

      // The per-IP limits are shared through Redis: do not inherit another run's count.
      const clientIp = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
      const send = (path: string, body: object, bearer?: string) => {
        const req = request(app.getHttpServer()).post(path).set('X-Forwarded-For', clientIp);
        return (bearer ? req.set('Authorization', `Bearer ${bearer}`) : req).send(body);
      };
      const mailedToken = () =>
        // Invitation links carry the token after '#', reset links after '?'.
        /[?#&]token=([^&#]+)/.exec(mailbox.getLastMessage()?.link ?? '')?.[1];
      const invite = await send(
        '/api/v1/invitations',
        {
          email: input.inviteEmail,
          role: RoleEnum.WAREHOUSE,
          store_scopes: [],
          warehouse_scopes: ['*'],
        },
        token
      );
      const password = `Aa1!${randomUUID()}`;
      const accept = await send('/api/v1/invitations/accept', {
        token: mailedToken(),
        full_name: 'Invited Operator',
        password,
        password_confirm: password,
      });
      const owner = await prisma.user.findUniqueOrThrow({ where: { id: input.ownerUserId } });
      await send('/auth/forgot-password', { identifier: owner.email });
      const reset = await send('/auth/reset-password', {
        token: mailedToken(),
        password,
        password_confirm: password,
      });
      // The reset revoked the first session, so MFA setup needs a new one.
      const mfaToken = await openOwnerSession();
      const mfaSetup = await send('/auth/mfa/setup', { password }, mfaToken);
      const mfa = await send(
        '/auth/mfa/setup/verify',
        { code: generateTotpCode(mfaSetup.body?.data?.secret_key ?? '') },
        mfaToken
      );
      process.stdout.write(
        'RELEASE_E2E_RESULT ' +
          JSON.stringify({
            statuses: [invite.status, accept.status, reset.status, mfa.status],
            invitedUserId: accept.body?.data?.user_id,
          }) +
          '\n'
      );
      return;
    }
    const body = {
      expected_attempt: input.expectedAttempt,
      expected_provider_submission_id: input.expectedSubmissionId,
      idempotency_key: input.idempotencyKey,
      resolution: 'RELEASE_FOR_RETRY',
      provider_message_id: null,
    };
    const post = () =>
      request(app.getHttpServer())
        .post(`/api/v1/admin/notification-deliveries/${input.deliveryId}/redeliver`)
        .set('Authorization', `Bearer ${token}`)
        .send(body);
    const list = await request(app.getHttpServer())
      .get('/api/v1/admin/notification-deliveries?limit=100')
      .set('Authorization', `Bearer ${token}`);
    const listed = (list.body?.data?.items ?? []).find(
      (item: { id: string }) => item.id === input.deliveryId
    );
    const release = await post();
    const replay = await post();
    process.stdout.write(
      'RELEASE_E2E_RESULT ' +
        JSON.stringify({
          listedState: listed?.state,
          releaseStatus: release.status,
          release: release.body?.data ?? release.body,
          replayStatus: replay.status,
          replay: replay.body?.data ?? replay.body,
        }) +
        '\n'
    );
  } finally {
    await prisma.deviceSession
      .deleteMany({ where: { session_token_hash: { in: sessionHashes } } })
      .catch(() => {});
    await app.close();
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`RELEASE_E2E_ERROR ${(err as Error)?.message ?? String(err)}\n`);
  process.exit(1);
});
