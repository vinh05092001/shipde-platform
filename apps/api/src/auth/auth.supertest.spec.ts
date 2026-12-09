import 'reflect-metadata';
import {
  describeDatabaseTarget,
  createApiTestModule,
  isLocalTestDb,
  skipLocalDbTest,
} from '../../test-support/test-module';
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../app.module';
import { PrismaService } from '../prisma/prisma.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { RateLimitService } from './rate-limit.service';
import { VERIFICATION_ADAPTER } from './auth.tokens';
import { APP_CONFIG } from '../config.token';
import { AppConfig } from '@shipde/config';
import { MockVerificationDeliveryAdapter } from '@shipde/testkit';
import { verifyPassword, hashPassword } from './password.util';
import { seedDatabase } from '../../../../infra/docker/seed';

async function runAuthSupertestSuite() {
  console.log('================================================================');
  console.log('SHIP DE - AUTH & REGISTRATION SUPERTEST SUITE (FEAT-AUTH-01)');
  console.log('================================================================');

  const envPaths = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(__dirname, '../../../../.env'),
  ];
  for (const envPath of envPaths) {
    if (isLocalTestDb()) break;
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
          const [key, ...rest] = trimmed.split('=');
          const cleanKey = key.trim();
          let val = rest.join('=').trim();
          if (
            (val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))
          ) {
            val = val.slice(1, -1);
          }
          if (!process.env[cleanKey]) {
            process.env[cleanKey] = val;
          }
        }
      }
      break;
    }
  }

  let databaseUrl =
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public';
  if (
    (databaseUrl.startsWith('"') && databaseUrl.endsWith('"')) ||
    (databaseUrl.startsWith("'") && databaseUrl.endsWith("'"))
  ) {
    databaseUrl = databaseUrl.slice(1, -1);
  }
  process.env.DATABASE_URL = databaseUrl;

  const testConfig: AppConfig = {
    NODE_ENV: 'test',
    PORT: 3099,
    WORKER_HEALTH_PORT: 3098,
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
    AUDIT_IDENTIFIER_HMAC_KEY: 'test-key-32-chars',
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
  // Take the limiter the auth routes actually use (AuthController's AuthService), so a module that
  // provides its own RateLimitService can never make these resets miss.
  const authService = (app.get(AuthController) as unknown as { authService: AuthService })
    .authService;
  const rateLimitService = (authService as unknown as { rateLimitService: RateLimitService })
    .rateLimitService;

  const dbStatus =
    process.env.TEST_FORCE_READINESS === 'down' ? 'down' : await prisma.checkReadiness();
  if (dbStatus !== 'up') {
    if (process.env.CI || isLocalTestDb()) {
      throw new Error(
        `Database must be reachable in CI environment or TEST_DB=local at ${describeDatabaseTarget(databaseUrl)}`
      );
    }
    console.warn(
      "⚠️ PostgreSQL is not reachable. Skipping live Auth Supertest tests (run 'bun run infra:up' to enable)."
    );
    await app.close();
    console.log('🎉 Auth Supertest suite skipped offline safely!');
    return;
  }

  // Ensure deterministic test fixtures (owner@shipde.vn, pending@shipde.vn, expired/consumed tokens) are seeded
  await seedDatabase(prisma);

  const testSuffix = Date.now().toString().slice(-6);

  try {
    // -------------------------------------------------------------------------
    // AC-AUTH-02-01: Valid registration with email only, terms accepted
    // -------------------------------------------------------------------------
    console.log('[TEST 1 / AC-AUTH-02-01] Valid registration with email only');
    mockDeliveryAdapter.clear();
    const email1 = `test.owner.${testSuffix}@shipde.vn`;
    const res1 = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-real-ip', '198.51.100.1')
      .send({
        merchant_name: `Shop Email ${testSuffix}`,
        full_name: 'Nguyễn Văn Email',
        email: email1,
        password: 'SecurePassword123!',
        terms_accepted: true,
        terms_version: '2026.1',
      })
      .expect(201);

    assert.strictEqual(res1.body.data.status, 'PENDING_VERIFICATION');
    assert.strictEqual(res1.body.data.email, email1);
    // P1-2: no account ids in the body, so it cannot differ from an existing-account reply.
    assert.strictEqual('user_id' in res1.body.data, false);
    assert.strictEqual('merchant_id' in res1.body.data, false);
    const user1 = await prisma.user.findFirst({ where: { email: email1 } });
    const merchant1 = user1?.merchant_id as string;
    assert.ok(merchant1, 'pending owner and shop must be created');
    assert.ok(res1.body.meta.correlation_id, 'correlation_id must be returned');

    // Verify token issued via mock delivery adapter
    const sent1 = mockDeliveryAdapter.findMessagesByRecipient(email1);
    assert.strictEqual(sent1.length, 1, 'Verification email must be dispatched');
    assert.ok(sent1[0].token, 'Token must be present in dispatched email');
    console.log('  PASS: AC-AUTH-02-01 Email registration created pending user and issued token');

    // -------------------------------------------------------------------------
    // AC-AUTH-02-02: Valid registration with phone only, terms accepted
    // -------------------------------------------------------------------------
    console.log('[TEST 2 / AC-AUTH-02-02] Valid registration with phone only');
    mockDeliveryAdapter.clear();
    const phone2 = `09876${testSuffix.slice(-5)}`;
    const res2 = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-real-ip', '198.51.100.2')
      .send({
        merchant_name: `Shop Phone ${testSuffix}`,
        full_name: 'Trần Thị Phone',
        phone: phone2,
        password: 'SecurePassword123!',
        terms_accepted: true,
        terms_version: '2026.1',
      })
      .expect(201);

    assert.strictEqual(res2.body.data.status, 'PENDING_VERIFICATION');
    assert.strictEqual(res2.body.data.phone, phone2);
    assert.ok(await prisma.user.findFirst({ where: { phone: phone2 } }));

    const sent2 = mockDeliveryAdapter.findMessagesByRecipient(phone2);
    assert.strictEqual(sent2.length, 1, 'Verification SMS must be dispatched');
    assert.ok(sent2[0].otp, 'OTP code must be present in SMS dispatch');
    console.log('  PASS: AC-AUTH-02-02 Phone registration created pending user and issued OTP');

    // -------------------------------------------------------------------------
    // AC-AUTH-02-03: Missing required field (e.g. password) -> 400 VALIDATION_ERROR
    // -------------------------------------------------------------------------
    console.log('[TEST 3 / AC-AUTH-02-03] Missing password returns 400 VALIDATION_ERROR');
    const res3 = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-real-ip', '198.51.100.3')
      .send({
        merchant_name: 'Shop No Password',
        full_name: 'User No Password',
        email: `nopass.${testSuffix}@shipde.vn`,
        terms_accepted: true,
        terms_version: '2026.1',
      })
      .expect(400);

    assert.strictEqual(res3.body.error.code, 'VALIDATION_ERROR');
    assert.ok(res3.body.error.fields.some((f: any) => f.field === 'password'));
    console.log('  PASS: AC-AUTH-02-03 Rejected missing password with canonical error');

    // -------------------------------------------------------------------------
    // AC-AUTH-02-04: Terms not accepted -> 400 VALIDATION_ERROR
    // -------------------------------------------------------------------------
    console.log('[TEST 4 / AC-AUTH-02-04] Terms not accepted returns 400 VALIDATION_ERROR');
    const res4 = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-real-ip', '198.51.100.4')
      .send({
        merchant_name: 'Shop No Terms',
        full_name: 'User No Terms',
        email: `noterms.${testSuffix}@shipde.vn`,
        password: 'ValidPassword123!',
        terms_accepted: false,
        terms_version: '2026.1',
      })
      .expect(400);

    assert.strictEqual(res4.body.error.code, 'VALIDATION_ERROR');
    assert.ok(res4.body.error.fields.some((f: any) => f.field === 'terms_accepted'));
    console.log('  PASS: AC-AUTH-02-04 Rejected unaccepted terms');

    // -------------------------------------------------------------------------
    // AC-AUTH-02-05: Duplicate already-verified email -> same 201 as a new registration
    // -------------------------------------------------------------------------
    console.log('[TEST 5 / AC-AUTH-02-05] Duplicate verified email: generic reply, owner notified');
    const activeEmail5 = `active5.${testSuffix}@shipde.vn`;
    await prisma.user.create({
      data: {
        email: activeEmail5,
        password_hash: await hashPassword('SecurePassword123!'),
        status: 'active',
        email_verified_at: new Date(),
        full_name: 'Verified User 5',
        role: 'OWNER',
        merchant_id: merchant1,
      },
    });

    mockDeliveryAdapter.clear();
    const usersBefore5 = await prisma.user.count();
    const res5 = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-real-ip', '198.51.100.5')
      .send({
        merchant_name: 'Duplicate Shop',
        full_name: 'Duplicate Owner',
        email: activeEmail5,
        password: 'SecurePassword123!',
        terms_accepted: true,
        terms_version: '2026.1',
      })
      .expect(201);

    // Leak-scrape P1-2: same body as a new registration; the real owner gets a notice instead.
    assert.deepStrictEqual(res5.body.data, { ...res1.body.data, email: activeEmail5 });
    assert.strictEqual(await prisma.user.count(), usersBefore5, 'no new rows');
    const notice5 = mockDeliveryAdapter.findMessagesByRecipient(activeEmail5);
    assert.strictEqual(notice5.length, 1);
    assert.strictEqual(notice5[0].purpose, 'account_exists');
    assert.strictEqual(notice5[0].token, undefined);
    console.log(
      '  PASS: AC-AUTH-02-05 Duplicate active email answered generically, owner notified'
    );

    // -------------------------------------------------------------------------
    // AC-AUTH-02-06: Duplicate unverified email (retry) -> Re-issue verification token
    // -------------------------------------------------------------------------
    console.log(
      '[TEST 6 / AC-AUTH-02-06] Duplicate unverified email re-issues token without duplicate user'
    );
    mockDeliveryAdapter.clear();
    const usersCountBefore = await prisma.user.count();

    const res6 = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-real-ip', '198.51.100.6')
      .send({
        merchant_name: `Shop Email Retry ${testSuffix}`,
        full_name: 'Nguyễn Văn Email Retry',
        email: email1, // Same email as Test 1, still pending
        password: 'SecurePassword123!',
        terms_accepted: true,
        terms_version: '2026.1',
      })
      .expect(201);

    assert.strictEqual(res6.body.data.status, 'PENDING_VERIFICATION');
    assert.strictEqual(res6.body.data.email, email1);

    const usersCountAfter = await prisma.user.count();
    assert.strictEqual(
      usersCountAfter,
      usersCountBefore,
      'No duplicate user row should be created'
    );

    const sent6 = mockDeliveryAdapter.findMessagesByRecipient(email1);
    assert.strictEqual(sent6.length, 1, 'New verification token re-issued and dispatched');
    console.log(
      '  PASS: AC-AUTH-02-06 Re-issued token to existing pending user without duplicating rows'
    );

    // -------------------------------------------------------------------------
    // AC-AUTH-02-07: Verify with valid, unexpired token -> Transitions to ACTIVE
    // -------------------------------------------------------------------------
    console.log('[TEST 7 / AC-AUTH-02-07] Verify with valid token transitions to ACTIVE');
    const validToken = sent6[0].token!;
    const originalConsoleLog7 = console.log;
    let verifyLogOutput = '';
    console.log = (...args: any[]) => {
      verifyLogOutput += JSON.stringify(args);
      originalConsoleLog7(...args);
    };

    try {
      const res7 = await request(app.getHttpServer())
        .post('/auth/verify-email')
        .send({ token: validToken })
        .expect(200);

      assert.strictEqual(res7.body.data.status, 'ACTIVE');
      assert.strictEqual(res7.body.data.verified, true);
      assert.strictEqual(res7.body.data.channel, 'email');

      // Check DB state
      const verifiedUser = await prisma.user.findUnique({
        where: { id: res7.body.data.user_id },
      });
      assert.strictEqual(verifiedUser?.status, 'active');
      assert.ok(verifiedUser?.email_verified_at, 'email_verified_at must be populated');

      assert.ok(!verifyLogOutput.includes(email1), 'Verify logs must not contain raw email');
    } finally {
      console.log = originalConsoleLog7;
    }
    console.log(
      '  PASS: AC-AUTH-02-07 Valid token transitioned user to active status and protected PII'
    );

    // -------------------------------------------------------------------------
    // AC-AUTH-02-08: Verify with expired token -> 410 TOKEN_EXPIRED
    // -------------------------------------------------------------------------
    console.log('[TEST 8 / AC-AUTH-02-08] Verify with expired token returns 410 TOKEN_EXPIRED');
    const pendingEmail8 = `pending8.${testSuffix}@shipde.vn`;
    const user8 = await prisma.user.create({
      data: {
        email: pendingEmail8,
        password_hash: await hashPassword('SecurePassword123!'),
        status: 'pending_verification',
        full_name: 'Pending User 8',
        role: 'OWNER',
        merchant_id: merchant1,
      },
    });
    const expiredToken8 = `expired-token-${testSuffix}`;
    await prisma.verificationToken.create({
      data: {
        token: expiredToken8,
        user_id: user8.id,
        channel: 'email',
        identifier: pendingEmail8,
        expires_at: new Date(Date.now() - 10000),
      },
    });

    const res8 = await request(app.getHttpServer())
      .post('/auth/verify-email')
      .send({ token: expiredToken8 })
      .expect(410);

    assert.strictEqual(res8.body.error.code, 'TOKEN_EXPIRED');
    assert.strictEqual(res8.body.error.retryable, false);
    console.log('  PASS: AC-AUTH-02-08 Expired token explicitly rejected with 410 TOKEN_EXPIRED');

    // -------------------------------------------------------------------------
    // AC-AUTH-02-09: Verify with already-consumed token (replay) -> 410 TOKEN_ALREADY_CONSUMED
    // -------------------------------------------------------------------------
    console.log(
      '[TEST 9 / AC-AUTH-02-09] Replay consumed token returns 410 TOKEN_ALREADY_CONSUMED'
    );
    const pendingEmail9 = `pending9.${testSuffix}@shipde.vn`;
    const user9 = await prisma.user.create({
      data: {
        email: pendingEmail9,
        password_hash: await hashPassword('SecurePassword123!'),
        status: 'active',
        full_name: 'Pending User 9',
        role: 'OWNER',
        merchant_id: merchant1,
      },
    });
    const consumedToken9 = `consumed-token-${testSuffix}`;
    await prisma.verificationToken.create({
      data: {
        token: consumedToken9,
        user_id: user9.id,
        channel: 'email',
        identifier: pendingEmail9,
        expires_at: new Date(Date.now() + 3600000),
        consumed_at: new Date(),
      },
    });

    const res9 = await request(app.getHttpServer())
      .post('/auth/verify-email')
      .send({ token: consumedToken9 })
      .expect(410);

    assert.strictEqual(res9.body.error.code, 'TOKEN_ALREADY_CONSUMED');
    console.log('  PASS: AC-AUTH-02-09 Replayed token rejected with 410 TOKEN_ALREADY_CONSUMED');

    // -------------------------------------------------------------------------
    // AC-AUTH-02-10: Registration rate limit exceeded (same IP / identifier)
    // -------------------------------------------------------------------------
    console.log(
      '[TEST 10 / AC-AUTH-02-10] Registration rate limit enforcement (5 attempts/hour/IP)'
    );
    const spammerIp = '203.0.113.99';
    await rateLimitService.clear();

    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .post('/auth/register')
        .set('x-real-ip', spammerIp)
        .send({
          merchant_name: `Spam Shop ${i}`,
          full_name: 'Spammer Bot',
          email: `bot${i}.${testSuffix}@spam.test`,
          password: 'Password123!',
          terms_accepted: true,
          terms_version: '2026.1',
        })
        .expect(201);
    }

    // 6th attempt from same IP must return 429 RATE_LIMITED
    const res10 = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-real-ip', spammerIp)
      .send({
        merchant_name: 'Blocked Shop',
        full_name: 'Blocked Bot',
        email: `blocked.${testSuffix}@spam.test`,
        password: 'Password123!',
        terms_accepted: true,
        terms_version: '2026.1',
      })
      .expect(429);

    assert.strictEqual(res10.body.error.code, 'RATE_LIMITED');
    assert.strictEqual(res10.body.error.retryable, true);
    console.log(
      '  PASS: AC-AUTH-02-10 Enforced 429 RATE_LIMITED after 5 registration attempts per IP'
    );

    // -------------------------------------------------------------------------
    // TEST 10.1: IP Spoofing Prevention (TRUST_PROXY_HOPS=0)
    // -------------------------------------------------------------------------
    console.log('[TEST 10.1] IP spoofing via X-Forwarded-For is ignored when TRUST_PROXY_HOPS=0');
    // Disable proxy trust
    app.set('trust proxy', 0);
    await rateLimitService.clear();

    for (let i = 0; i < 5; i++) {
      await request(app.getHttpServer())
        .post('/auth/register')
        .set('x-forwarded-for', `203.0.113.${100 + i}`) // Different fake IP each time
        .send({
          merchant_name: `Spoof Shop ${i}`,
          full_name: 'Spoof Bot',
          email: `spoof${i}.${testSuffix}@spam.test`,
          password: 'Password123!',
          terms_accepted: true,
          terms_version: '2026.1',
        })
        .expect(201);
    }

    // 6th attempt must fail with 429 because the REAL IP (localhost) is the same
    const res10_1 = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-forwarded-for', '203.0.113.200')
      .send({
        merchant_name: 'Spoof Blocked Shop',
        full_name: 'Spoof Blocked Bot',
        email: `spoofblocked.${testSuffix}@spam.test`,
        password: 'Password123!',
        terms_accepted: true,
        terms_version: '2026.1',
      })
      .expect(429);

    assert.strictEqual(res10_1.body.error.code, 'RATE_LIMITED');
    console.log('  PASS: Spoofed X-Forwarded-For ignored, limit enforced on real IP');

    // Restore proxy trust for subsequent tests
    app.set('trust proxy', 1);

    // -------------------------------------------------------------------------
    // AC-AUTH-02-11: Resend-verification rate limit exceeded
    // -------------------------------------------------------------------------
    console.log('[TEST 11 / AC-AUTH-02-11] Resend-verification rate limit (60s cooldown)');
    await rateLimitService.clear();
    const pendingEmail11 = `pending11.${testSuffix}@shipde.vn`;
    await prisma.user.create({
      data: {
        email: pendingEmail11,
        password_hash: await hashPassword('SecurePassword123!'),
        status: 'pending_verification',
        full_name: 'Pending User 11',
        role: 'OWNER',
        merchant_id: merchant1,
      },
    });

    // 1st resend succeeds
    const res11_1 = await request(app.getHttpServer())
      .post('/auth/verify/resend')
      .send({ identifier: pendingEmail11, channel: 'email' })
      .expect(200);

    assert.strictEqual(res11_1.body.data.status, 'SENT');
    assert.strictEqual(res11_1.body.data.cooldown_seconds, 60);

    // 2nd resend within cooldown returns 429 RATE_LIMITED
    const res11_2 = await request(app.getHttpServer())
      .post('/auth/verify/resend')
      .send({ identifier: pendingEmail11, channel: 'email' })
      .expect(429);

    assert.strictEqual(res11_2.body.error.code, 'RATE_LIMITED');
    assert.strictEqual(res11_2.body.error.retryable, true);
    console.log('  PASS: AC-AUTH-02-11 Resend cooldown enforced 429 RATE_LIMITED independently');

    // -------------------------------------------------------------------------
    // AC-AUTH-02-12: Concurrent duplicate submissions, same unverified identifier
    // -------------------------------------------------------------------------
    if (!skipLocalDbTest('AC-AUTH-02-12 concurrent registration')) {
      console.log('[TEST 12 / AC-AUTH-02-12] Concurrent duplicate submissions safety');
      const concurrentEmail = `concurrent.${testSuffix}@shipde.vn`;
      const submitPayload = {
        merchant_name: `Concurrent Shop ${testSuffix}`,
        full_name: 'Concurrent User',
        email: concurrentEmail,
        password: 'SecurePassword123!',
        terms_accepted: true,
        terms_version: '2026.1',
      };

      const [cRes1, cRes2] = await Promise.all([
        request(app.getHttpServer())
          .post('/auth/register')
          .set('x-real-ip', '198.51.100.50')
          .send(submitPayload),
        request(app.getHttpServer())
          .post('/auth/register')
          .set('x-real-ip', '198.51.100.51')
          .send(submitPayload),
      ]);

      // Both should respond 201 (one created, other treated as retry/re-issue)
      assert.strictEqual(cRes1.status, 201);
      assert.strictEqual(cRes2.status, 201);

      // Exactly ONE user record exists for this email
      const concurrentUsers = await prisma.user.findMany({
        where: { email: concurrentEmail },
      });
      assert.strictEqual(concurrentUsers.length, 1, 'Exactly one user record must persist');
      console.log(
        '  PASS: AC-AUTH-02-12 Handled concurrent registration safely without duplicate records'
      );
    }

    // -------------------------------------------------------------------------
    // AC-AUTH-02-13: Password hashing verification
    // -------------------------------------------------------------------------
    console.log('[TEST 13 / AC-AUTH-02-13] Memory-hard password hashing (scrypt)');
    const rawPassword = 'SuperSecretPlaintextPassword!99';
    const hash = await hashPassword(rawPassword);
    assert.ok(hash.startsWith('scrypt$16384$8$1$'), 'Hash must use scrypt OWASP parameters');
    assert.notStrictEqual(hash, rawPassword, 'Plaintext must not be stored');

    const isValid = await verifyPassword(rawPassword, hash);
    assert.strictEqual(isValid, true, 'Valid password must verify');
    const isInvalid = await verifyPassword('WrongPassword', hash);
    assert.strictEqual(isInvalid, false, 'Wrong password must fail');
    console.log('  PASS: AC-AUTH-02-13 Verified memory-hard password hashing and validation');

    // -------------------------------------------------------------------------
    // Phone OTP Verification Flow
    // -------------------------------------------------------------------------
    console.log('[TEST 14] Phone OTP verification flow');
    const phoneOtp = sent2[0].otp!;
    const res14 = await request(app.getHttpServer())
      .post('/auth/verify-phone')
      .send({ phone: phone2, otp: phoneOtp })
      .expect(200);

    assert.strictEqual(res14.body.data.status, 'ACTIVE');
    assert.strictEqual(res14.body.data.channel, 'phone');
    assert.strictEqual(res14.body.data.verified, true);
    console.log('  PASS: Phone OTP verified user to ACTIVE');

    // -------------------------------------------------------------------------
    // [TEST 15] Phone OTP Negative Paths (BR-AUTH-06)
    // -------------------------------------------------------------------------
    console.log('[TEST 15 / BR-AUTH-06] Phone OTP negative paths (wrong, expired, consumed)');

    // 15a. Wrong OTP -> 400 INVALID_OTP
    const res15a = await request(app.getHttpServer())
      .post('/auth/verify-phone')
      .send({ phone: '0909999001', otp: '000000' })
      .expect(400);
    assert.strictEqual(res15a.body.error.code, 'INVALID_OTP');
    console.log('  PASS: Wrong OTP rejected with 400 INVALID_OTP');

    // 15b. Expired OTP -> 410 OTP_EXPIRED
    const res15b = await request(app.getHttpServer())
      .post('/auth/verify-phone')
      .send({ phone: '0909999002', otp: '123456' })
      .expect(410);
    assert.strictEqual(res15b.body.error.code, 'OTP_EXPIRED');
    console.log('  PASS: Expired OTP rejected with 410 OTP_EXPIRED');

    // 15c. Consumed OTP -> 410 OTP_ALREADY_CONSUMED
    const res15c = await request(app.getHttpServer())
      .post('/auth/verify-phone')
      .send({ phone: '0909999003', otp: '123456' })
      .expect(410);
    assert.strictEqual(res15c.body.error.code, 'OTP_ALREADY_CONSUMED');
    console.log('  PASS: Consumed OTP rejected with 410 OTP_ALREADY_CONSUMED');

    // -------------------------------------------------------------------------
    // [TEST 16] Duplicate Verified Phone Response (BR-AUTH-03)
    // -------------------------------------------------------------------------
    console.log(
      '[TEST 16 / BR-AUTH-03] Duplicate verified phone answered generically (no enumeration)'
    );
    const res16 = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-real-ip', '198.51.100.16')
      .send({
        merchant_name: `Duplicate Phone Shop ${testSuffix}`,
        full_name: 'Trần Văn Duplicate Phone',
        phone: phone2, // Already active from TEST 14
        password: 'SecurePassword123!',
        terms_accepted: true,
        terms_version: '2026.1',
      })
      .expect(201);

    assert.deepStrictEqual(res16.body.data, res2.body.data);
    assert.strictEqual(JSON.stringify(res16.body).includes('DUPLICATE'), false);
    console.log('  PASS: Duplicate verified phone answered generically');

    const mixedEmail = `mixed.${testSuffix}@shipde.vn`;
    const mixedPhone = `09776${testSuffix.slice(-5)}`;
    const mixedPayload = {
      merchant_name: `Both Contact Shop ${testSuffix}`,
      full_name: 'Both Contact Owner',
      email: mixedEmail,
      phone: mixedPhone,
      password: 'SecurePassword123!',
      terms_accepted: true,
      terms_version: '2026.1',
    };
    const freshBoth = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-forwarded-for', '198.51.100.60')
      .send(mixedPayload)
      .expect(201);
    const freshUser = await prisma.user.findUniqueOrThrow({ where: { email: mixedEmail } });
    assert.strictEqual(freshUser.phone, mixedPhone);

    const mixedCollision = `mixed-collision.${testSuffix}@shipde.vn`;
    const beforeMixed = await Promise.all([
      prisma.merchant.count(),
      prisma.user.count(),
      prisma.verificationToken.count(),
    ]);
    const existingBoth = await request(app.getHttpServer())
      .post('/auth/register')
      .set('x-forwarded-for', '198.51.100.61')
      .send({ ...mixedPayload, email: mixedCollision, phone: phone2 })
      .expect(201);
    assert.deepStrictEqual(existingBoth.body.data, {
      ...freshBoth.body.data,
      email: mixedCollision,
      phone: phone2,
    });
    assert.deepStrictEqual(
      await Promise.all([
        prisma.merchant.count(),
        prisma.user.count(),
        prisma.verificationToken.count(),
      ]),
      beforeMixed
    );

    // -------------------------------------------------------------------------
    // [TEST 17] Resend Anti-Enumeration & Channel Mismatch (BR-AUTH-08)
    // -------------------------------------------------------------------------
    console.log('[TEST 17 / BR-AUTH-08] Resend anti-enumeration and channel mismatch');

    // 17a. Non-existent identifier returns generic 200 SENT to prevent enumeration
    const res17a = await request(app.getHttpServer())
      .post('/auth/verify/resend')
      .send({ identifier: `nonexistent.${testSuffix}@shipde.vn`, channel: 'email' })
      .expect(200);
    assert.strictEqual(res17a.body.data.status, 'SENT');
    console.log('  PASS: Non-existent identifier returned generic SENT (anti-enumeration)');

    // 17b. Channel mismatch returns 400 CHANNEL_MISMATCH
    const res17b = await request(app.getHttpServer())
      .post('/auth/verify/resend')
      .send({ identifier: '0909999001', channel: 'email' })
      .expect(400);
    assert.strictEqual(res17b.body.error.code, 'CHANNEL_MISMATCH');
    console.log('  PASS: Channel mismatch rejected with 400 CHANNEL_MISMATCH');

    // -------------------------------------------------------------------------
    // [TEST 18] OTP Brute-Force Lockout (BR-AUTH-06)
    // -------------------------------------------------------------------------
    console.log('[TEST 18 / BR-AUTH-06] OTP brute-force lockout after 5 failed attempts');
    await rateLimitService.clear();
    for (let attempt = 1; attempt <= 4; attempt++) {
      const res = await request(app.getHttpServer())
        .post('/auth/verify-phone')
        .send({ phone: '0909999001', otp: `99999${attempt}` })
        .expect(400);
      assert.strictEqual(res.body.error.code, 'INVALID_OTP');
    }
    // 5th wrong attempt triggers OTP_MAX_ATTEMPTS_EXCEEDED
    const res18 = await request(app.getHttpServer())
      .post('/auth/verify-phone')
      .send({ phone: '0909999001', otp: '999995' })
      .expect(429);
    assert.strictEqual(res18.body.error.code, 'OTP_MAX_ATTEMPTS_EXCEEDED');
    console.log('  PASS: OTP brute-force locked out with 429 OTP_MAX_ATTEMPTS_EXCEEDED');

    // -------------------------------------------------------------------------
    // [TEST 19] Forgot Password Anti-Enumeration & Rate Limiting (FEAT-AUTH-04)
    // -------------------------------------------------------------------------
    console.log('[TEST 19 / FEAT-AUTH-04] Forgot password anti-enumeration and rate limiting');

    // 19a. Non-existent email returns generic 200 SENT (anti-enumeration)
    const nonExistentEmail = `nonexistent.${testSuffix}@shipde.vn`;
    const originalConsoleLog = console.log;
    let auditLogMessage19a = '';
    console.log = (...args: any[]) => {
      const msg = typeof args[0] === 'string' ? args[0] : JSON.stringify(args);
      if (msg.includes('AUTH_FORGOT_PASSWORD_NO_USER')) {
        auditLogMessage19a += JSON.stringify(args);
      }
      originalConsoleLog(...args);
    };

    try {
      const res19a = await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .set('x-real-ip', '203.0.113.10')
        .send({ identifier: nonExistentEmail })
        .expect(200);

      assert.strictEqual(res19a.body.data.status, 'SENT');
      assert.strictEqual(res19a.body.data.channel, 'email');
      assert.ok(
        auditLogMessage19a.includes('AUTH_FORGOT_PASSWORD_NO_USER'),
        'Must log AUTH_FORGOT_PASSWORD_NO_USER'
      );
      assert.ok(
        !auditLogMessage19a.includes(nonExistentEmail),
        'Audit log console args must not contain raw email'
      );
    } finally {
      console.log = originalConsoleLog;
    }
    console.log('  PASS: Non-existent email returned generic SENT and protected PII in audit logs');

    // 19b. Non-existent phone returns generic 200 SENT (anti-enumeration)
    const nonExistentPhone = '0909999999';
    let auditLogMessage19b = '';
    console.log = (...args: any[]) => {
      const msg = typeof args[0] === 'string' ? args[0] : JSON.stringify(args);
      if (msg.includes('AUTH_FORGOT_PASSWORD_NO_USER')) {
        auditLogMessage19b += JSON.stringify(args);
      }
      originalConsoleLog(...args);
    };

    try {
      const res19b = await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .set('x-real-ip', '203.0.113.11')
        .send({ identifier: nonExistentPhone })
        .expect(200);

      assert.strictEqual(res19b.body.data.status, 'SENT');
      assert.strictEqual(res19b.body.data.channel, 'phone');
      assert.ok(
        auditLogMessage19b.includes('AUTH_FORGOT_PASSWORD_NO_USER'),
        'Must log AUTH_FORGOT_PASSWORD_NO_USER'
      );
      assert.ok(
        !auditLogMessage19b.includes(nonExistentPhone),
        'Audit log console args must not contain raw phone'
      );
    } finally {
      console.log = originalConsoleLog;
    }
    console.log('  PASS: Non-existent phone returned generic SENT and protected PII in audit logs');

    // 19c. Unverified contact returns generic 200 SENT (anti-enumeration)
    const unverifiedEmail = `unverified.${testSuffix}@shipde.vn`;
    await prisma.user.create({
      data: {
        email: unverifiedEmail,
        phone: `+84988${testSuffix.toString().slice(-5).padStart(5, '0')}`,
        phone_verified_at: new Date(),
        password_hash: await hashPassword('SecurePassword123!'),
        status: 'active',
        full_name: 'Unverified User 19c',
        role: 'OWNER',
        merchant_id: merchant1,
      },
    });
    let auditLogMessage19c = '';
    console.log = (...args: any[]) => {
      const msg = typeof args[0] === 'string' ? args[0] : JSON.stringify(args);
      if (msg.includes('AUTH_FORGOT_PASSWORD_UNVERIFIED')) {
        auditLogMessage19c += JSON.stringify(args);
      }
      originalConsoleLog(...args);
    };

    try {
      const res19c = await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .set('x-real-ip', '203.0.113.12')
        .send({ identifier: unverifiedEmail })
        .expect(200);
      assert.strictEqual(res19c.body.data.status, 'SENT');

      const unverifiedUser = await prisma.user.findUnique({ where: { email: unverifiedEmail } });
      assert.ok(unverifiedUser, 'Unverified user must exist');

      const auditLogs19c = await prisma.auditLog.findMany({
        where: { user_id: unverifiedUser.id, action: 'AUTH_FORGOT_PASSWORD_UNVERIFIED' },
        orderBy: { created_at: 'desc' },
        take: 1,
      });
      assert.strictEqual(auditLogs19c.length, 1, 'Audit log must be created');

      const fullAuditRow = JSON.stringify(auditLogs19c[0]);
      assert.ok(
        !fullAuditRow.includes(unverifiedEmail),
        'Audit log row must not contain raw email'
      );
      assert.ok(
        !auditLogMessage19c.includes(unverifiedEmail),
        'Console args must not contain raw email'
      );
    } finally {
      console.log = originalConsoleLog;
    }
    console.log(
      '  PASS: Unverified user returned generic SENT (anti-enumeration) and protected PII in audit logs'
    );

    // 19c2. Suspended user returns generic 200 SENT (anti-enumeration)
    const userToSuspend = await prisma.user.findFirst({ where: { email: email1 } });
    await prisma.user.update({
      where: { id: userToSuspend!.id },
      data: { status: 'suspended' },
    });
    const res19c2 = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .set('x-real-ip', '203.0.113.12')
      .send({ identifier: email1 })
      .expect(200);
    assert.strictEqual(res19c2.body.data.status, 'SENT');
    // Restore
    await prisma.user.update({
      where: { id: userToSuspend!.id },
      data: { status: 'active' },
    });
    console.log('  PASS: Suspended user returned generic SENT (anti-enumeration)');

    // 19d. Valid user gets token sent and stored in mock adapter
    await rateLimitService.clear();
    const res19d = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .set('x-real-ip', '203.0.113.13')
      .send({ identifier: email1 })
      .expect(200);
    assert.strictEqual(res19d.body.data.status, 'SENT');
    assert.strictEqual(res19d.body.data.channel, 'email');
    const lastMsg19d = mockDeliveryAdapter.getLastMessage();
    assert.ok(lastMsg19d, 'Expected token delivery message');
    assert.strictEqual(lastMsg19d.recipient, email1);
    assert.ok(lastMsg19d.link, 'Expected reset link in delivery message');
    const resetToken19d = new URL(lastMsg19d.link!).searchParams.get('token')!;
    console.log('  PASS: Valid user received reset token via delivery adapter');

    // 19d2. Valid phone user gets token sent
    await rateLimitService.clear();
    const res19d2 = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .set('x-real-ip', '203.0.113.13')
      .send({ identifier: phone2 })
      .expect(200);
    assert.strictEqual(res19d2.body.data.channel, 'phone');
    const lastMsg19d2 = mockDeliveryAdapter.getLastMessage();
    assert.strictEqual(lastMsg19d2!.recipient, phone2);
    console.log('  PASS: Valid phone user received reset token via delivery adapter (AC-04)');

    // 19e. IP rate limit: 5 requests/hour per IP
    await rateLimitService.clear();
    for (let i = 1; i <= 5; i++) {
      await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .set('x-real-ip', '198.51.100.50')
        .send({ identifier: `rateip${i}.${testSuffix}@shipde.vn` })
        .expect(200);
    }
    const res19e = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .set('x-real-ip', '198.51.100.50')
      .send({ identifier: `rateip6.${testSuffix}@shipde.vn` })
      .expect(429);
    assert.strictEqual(res19e.body.error.code, 'RATE_LIMITED');
    assert.ok(res19e.headers['retry-after'], 'Expected Retry-After header');
    console.log('  PASS: IP rate limit enforced at 5 requests/hour (429 RATE_LIMITED)');

    // 19f. Identifier rate limit: 3 requests/hour per identifier
    await rateLimitService.clear();
    const testId19f = `rateid.${testSuffix}@shipde.vn`;
    for (let i = 1; i <= 3; i++) {
      await request(app.getHttpServer())
        .post('/auth/forgot-password')
        .set('x-real-ip', `198.51.100.${50 + i}`)
        .send({ identifier: testId19f })
        .expect(200);
    }
    const res19f = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .set('x-real-ip', '198.51.100.55')
      .send({ identifier: testId19f })
      .expect(429);
    assert.strictEqual(res19f.body.error.code, 'RATE_LIMITED');
    assert.ok(res19f.headers['retry-after'], 'Expected Retry-After header');
    console.log('  PASS: Identifier rate limit enforced at 3 requests/hour (429 RATE_LIMITED)');

    // 19g. Invalid email format returns 400 VALIDATION_ERROR
    const res19g = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ identifier: 'invalid-email' })
      .expect(400);
    assert.strictEqual(res19g.body.error.code, 'VALIDATION_ERROR');
    assert.strictEqual(res19g.body.error.fields[0].field, 'identifier');
    console.log('  PASS: Invalid email format rejected with 400 VALIDATION_ERROR');

    // 19h. Invalid phone format returns 400 VALIDATION_ERROR
    const res19h = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ identifier: '12345' })
      .expect(400);
    assert.strictEqual(res19h.body.error.code, 'VALIDATION_ERROR');
    assert.strictEqual(res19h.body.error.fields[0].field, 'identifier');
    console.log('  PASS: Invalid phone format rejected with 400 VALIDATION_ERROR');

    // 19i. Empty identifier returns 400 VALIDATION_ERROR
    const res19i = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .send({ identifier: '' })
      .expect(400);
    assert.strictEqual(res19i.body.error.code, 'VALIDATION_ERROR');
    assert.strictEqual(res19i.body.error.fields[0].field, 'identifier');
    console.log('  PASS: Empty identifier rejected with 400 VALIDATION_ERROR');

    // -------------------------------------------------------------------------
    // [TEST 20] Verify Reset Token (FEAT-AUTH-04)
    // -------------------------------------------------------------------------
    console.log('[TEST 20 / FEAT-AUTH-04] Verify reset token');

    // 20a. Valid token returns identifier and channel
    const res20a = await request(app.getHttpServer())
      .post('/auth/verify-reset-token')
      .send({ token: resetToken19d })
      .expect(200);
    assert.strictEqual(res20a.body.data.valid, true);
    assert.strictEqual(res20a.body.data.identifier, email1);
    assert.strictEqual(res20a.body.data.channel, 'email');
    console.log('  PASS: Valid token returns identifier and channel');

    // 20b. Invalid token returns 400 INVALID_TOKEN
    const res20b = await request(app.getHttpServer())
      .post('/auth/verify-reset-token')
      .send({ token: 'invalid-token-123' })
      .expect(400);
    assert.strictEqual(res20b.body.error.code, 'INVALID_TOKEN');
    console.log('  PASS: Invalid token rejected with 400 INVALID_TOKEN');

    // 20c. Missing token returns 400 VALIDATION_ERROR
    const res20c = await request(app.getHttpServer())
      .post('/auth/verify-reset-token')
      .send({})
      .expect(400);
    assert.strictEqual(res20c.body.error.code, 'VALIDATION_ERROR');
    assert.strictEqual(res20c.body.error.fields[0].field, 'token');
    console.log('  PASS: Missing token rejected with 400 VALIDATION_ERROR');

    // -------------------------------------------------------------------------
    // [TEST 21] Reset Password (FEAT-AUTH-04)
    // -------------------------------------------------------------------------
    console.log('[TEST 21 / FEAT-AUTH-04] Reset password');

    // 21a. Valid token + strong matching password → 200, token consumed, sessions revoked
    let resetLogOutput = '';
    console.log = (...args: any[]) => {
      resetLogOutput += JSON.stringify(args);
      originalConsoleLog(...args);
    };

    try {
      const res21a = await request(app.getHttpServer())
        .post('/auth/reset-password')
        .set('x-real-ip', '203.0.113.13')
        .send({
          token: resetToken19d,
          password: 'NewPassword123!',
          password_confirm: 'NewPassword123!',
        })
        .expect(200);
      assert.strictEqual(
        res21a.body.data.message,
        'Mật khẩu đã được đặt lại thành công. Tất cả phiên đăng nhập khác đã bị thu hồi.'
      );
      assert.ok(!resetLogOutput.includes(email1), 'Reset logs must not contain raw email');
    } finally {
      console.log = originalConsoleLog;
    }
    console.log('  PASS: Valid reset succeeded, token consumed, sessions revoked, PII protected');

    // 21b. Reuse consumed token → 400 TOKEN_ALREADY_USED
    const res21b = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .set('x-real-ip', '203.0.113.13')
      .send({
        token: resetToken19d,
        password: 'AnotherPass123!',
        password_confirm: 'AnotherPass123!',
      })
      .expect(400);
    assert.strictEqual(res21b.body.error.code, 'TOKEN_ALREADY_USED');
    console.log('  PASS: Consumed token rejected with 400 TOKEN_ALREADY_USED');

    // 21c. Invalid token + valid password → 400 INVALID_TOKEN
    const res21c = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .set('x-real-ip', '203.0.113.13')
      .send({
        token: 'invalid-token-xyz',
        password: 'ValidPass123!',
        password_confirm: 'ValidPass123!',
      })
      .expect(400);
    assert.strictEqual(res21c.body.error.code, 'INVALID_TOKEN');
    console.log('  PASS: Invalid token rejected with 400 INVALID_TOKEN');

    // 21d. Fresh token + weak password → 400 VALIDATION_ERROR with WEAK_PASSWORD
    await rateLimitService.clear();
    const res21dFP = await request(app.getHttpServer())
      .post('/auth/forgot-password')
      .set('x-real-ip', '203.0.113.13')
      .send({ identifier: email1 })
      .expect(200);
    const lastMsg21d = mockDeliveryAdapter.getLastMessage();
    const resetToken21d = new URL(lastMsg21d!.link!).searchParams.get('token')!;
    const res21d = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .set('x-real-ip', '203.0.113.13')
      .send({ token: resetToken21d, password: 'weakpass', password_confirm: 'weakpass' })
      .expect(400);
    assert.strictEqual(res21d.body.error.code, 'VALIDATION_ERROR');
    const weakField = res21d.body.error.fields?.find((f: any) => f.code === 'WEAK_PASSWORD');
    assert.ok(weakField, 'Expected WEAK_PASSWORD field error');
    console.log('  PASS: Weak password rejected with 400 VALIDATION_ERROR WEAK_PASSWORD');

    // 21e. Fresh token + password mismatch → 400 VALIDATION_ERROR with MISMATCH
    const res21e = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .set('x-real-ip', '203.0.113.13')
      .send({
        token: resetToken21d,
        password: 'ValidPass123!',
        password_confirm: 'DifferentPass123!',
      })
      .expect(400);
    assert.strictEqual(res21e.body.error.code, 'VALIDATION_ERROR');
    const mismatchField = res21e.body.error.fields?.find((f: any) => f.code === 'MISMATCH');
    assert.ok(mismatchField, 'Expected MISMATCH field error');
    console.log('  PASS: Password mismatch rejected with 400 VALIDATION_ERROR MISMATCH');

    // 21h. Expired token (AC-07)
    await rateLimitService.clear();
    await request(app.getHttpServer()).post('/auth/forgot-password').send({ identifier: email1 });
    const expiredMsg = mockDeliveryAdapter.getLastMessage();
    assert.ok(expiredMsg);
    const expiredToken = new URL(expiredMsg.link!).searchParams.get('token')!;

    const dbToken = await prisma.passwordResetToken.findFirst({
      where: { identifier: email1, consumed_at: null },
      orderBy: { created_at: 'desc' },
    });
    if (dbToken) {
      await prisma.passwordResetToken.update({
        where: { id: dbToken.id },
        data: { expires_at: new Date(Date.now() - 3600000) },
      });
    }

    const res21h = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .set('x-real-ip', '203.0.113.13')
      .send({
        token: expiredToken,
        password: 'AnotherPass123!',
        password_confirm: 'AnotherPass123!',
      })
      .expect(400);
    assert.strictEqual(res21h.body.error.code, 'TOKEN_EXPIRED');
    console.log('  PASS: Expired token rejected with 400 TOKEN_EXPIRED');

    if (!skipLocalDbTest('password reset atomic single use')) {
      // 21i. Atomic single-use test (concurrent requests)
      await rateLimitService.clear();
      await request(app.getHttpServer()).post('/auth/forgot-password').send({ identifier: email1 });
      const raceMsg = mockDeliveryAdapter.getLastMessage();
      assert.ok(raceMsg);
      const raceToken = new URL(raceMsg.link!).searchParams.get('token')!;

      const [resRace1, resRace2] = await Promise.all([
        request(app.getHttpServer())
          .post('/auth/reset-password')
          .set('x-real-ip', '203.0.113.14')
          .send({
            token: raceToken,
            password: 'RacePassword123!',
            password_confirm: 'RacePassword123!',
          }),
        request(app.getHttpServer())
          .post('/auth/reset-password')
          .set('x-real-ip', '203.0.113.15')
          .send({
            token: raceToken,
            password: 'RacePassword456!',
            password_confirm: 'RacePassword456!',
          }),
      ]);

      const statuses = [resRace1.status, resRace2.status].sort();
      assert.deepStrictEqual(statuses, [200, 400]); // one succeeds, one fails
      const failedRes = resRace1.status === 400 ? resRace1 : resRace2;
      assert.strictEqual(failedRes.body.error.code, 'TOKEN_ALREADY_USED');

      const userRace = await prisma.user.findFirst({ where: { email: email1 } });
      const pw1Match = await verifyPassword('RacePassword123!', userRace!.password_hash);
      const pw2Match = await verifyPassword('RacePassword456!', userRace!.password_hash);
      assert.ok(pw1Match || pw2Match, 'Password should have changed to one of the race passwords');
      assert.ok(!(pw1Match && pw2Match), 'Password cannot be both');
      console.log('  PASS: Concurrent resets atomically handled (exactly one succeeds)');
    }

    // 21j. Suspended account during reset returns 403 FORBIDDEN
    await rateLimitService.clear();
    await request(app.getHttpServer()).post('/auth/forgot-password').send({ identifier: email1 });
    const suspMsg = mockDeliveryAdapter.getLastMessage();
    const suspToken = new URL(suspMsg!.link!).searchParams.get('token')!;

    // Suspend the account
    const userForSuspension = await prisma.user.findFirst({ where: { email: email1 } });
    await prisma.user.update({
      where: { id: userForSuspension!.id },
      data: { status: 'suspended' },
    });

    const resVerifySusp = await request(app.getHttpServer())
      .post('/auth/verify-reset-token')
      .send({ token: suspToken })
      .expect(403);
    assert.strictEqual(resVerifySusp.body.error.code, 'FORBIDDEN');

    const res21j = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .set('x-real-ip', '203.0.113.16')
      .send({
        token: suspToken,
        password: 'NewPassword123!',
        password_confirm: 'NewPassword123!',
      })
      .expect(403);
    assert.strictEqual(res21j.body.error.code, 'FORBIDDEN');
    console.log('  PASS: Verify and reset for suspended account rejected with 403 FORBIDDEN');

    // Restore the account
    await prisma.user.update({
      where: { id: userForSuspension!.id },
      data: { status: 'active' },
    });

    // 21k. Verify session revocation and audit logging
    await rateLimitService.clear();
    await request(app.getHttpServer()).post('/auth/forgot-password').send({ identifier: email1 });
    const revokeMsg = mockDeliveryAdapter.getLastMessage();
    const revokeToken = new URL(revokeMsg!.link!).searchParams.get('token')!;

    await prisma.deviceSession.create({
      data: {
        user_id: userForSuspension!.id,
        merchant_id: userForSuspension!.merchant_id,
        session_token_hash: 'dummy-hash-' + testSuffix,
        expires_at: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
        device_id: 'web-session-test',
        last_active_at: new Date(),
        is_revoked: false,
      },
    });

    const sessionsBefore = await prisma.deviceSession.findMany({
      where: { user_id: userForSuspension!.id, is_revoked: false },
    });
    assert.ok(sessionsBefore.length > 0, 'Should have active sessions before reset');

    const res21k = await request(app.getHttpServer())
      .post('/auth/reset-password')
      .set('x-real-ip', '203.0.113.17')
      .send({
        token: revokeToken,
        password: 'RevokePassword123!',
        password_confirm: 'RevokePassword123!',
      })
      .expect(200);

    const sessionsAfter = await prisma.deviceSession.findMany({
      where: { user_id: userForSuspension!.id },
    });
    assert.ok(
      sessionsAfter.length > 0 && sessionsAfter.every((s) => s.is_revoked),
      'All sessions should be revoked after reset'
    );

    const auditLogs = await prisma.auditLog.findMany({
      where: { user_id: userForSuspension!.id, action: 'AUTH_PASSWORD_RESET_SESSIONS_REVOKED' },
    });
    assert.ok(auditLogs.length > 0, 'Audit log for password reset must be persisted');
    console.log('  PASS: Sessions revoked and audit logs verified in database');
  } finally {
    await app.close();
  }
}

runAuthSupertestSuite()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Auth Supertest Suite Failed:', err);
    process.exit(1);
  });
