import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthController } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { generateTotpCode } from '../auth/totp.util';
import { hashPassword } from '../auth/password.util';
import { RateLimitService } from '../auth/rate-limit.service';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { SessionService } from '../session/session.service';

let app: INestApplication;
let db: PrismaService;

before(async () => {
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url) throw new Error('Disposable PostgreSQL DATABASE_URL required');
  process.env.DATABASE_URL = url;
  const fixture = await Test.createTestingModule({
    controllers: [AuthController],
    providers: [
      AuthService,
      PrismaService,
      SessionService,
      RateLimitService,
      { provide: APP_CONFIG, useValue: { AUTH_LOGIN_OTP_ENABLED: true } },
    ],
  }).compile();
  app = fixture.createNestApplication();
  await app.init();
  db = app.get(PrismaService);
});

after(async () => {
  await app?.close();
});

for (const method of ['password', 'otp'] as const) {
  test(`AC-ADM-05-09 ${method} login waits for a concurrent closure before issuing a session`, async () => {
    const shopId = randomUUID();
    const identifier = `staff-${shopId}@shipde.test`;
    const password = randomUUID();
    await db.merchant.create({ data: { id: shopId, name: 'Race fixture', code: shopId } });
    try {
      const user = await db.user.create({
        data: {
          merchant_id: shopId,
          full_name: 'Staff',
          email: identifier,
          password_hash: await hashPassword(password),
          role: 'OPS_CSKH',
          status: 'active',
          email_verified_at: new Date(),
        },
      });
      const otp = String(randomInt(100000, 1000000));
      if (method === 'otp')
        await db.verificationToken.create({
          data: {
            user_id: user.id,
            channel: 'email',
            identifier,
            purpose: 'LOGIN',
            token: randomUUID(),
            otp: createHash('sha256').update(otp).digest('hex'),
            expires_at: new Date(Date.now() + 60000),
          },
        });
      const login =
        method === 'otp'
          ? request(app.getHttpServer()).post('/auth/login/otp/verify').send({ identifier, otp })
          : request(app.getHttpServer()).post('/auth/login').send({ identifier, password });
      const { response, waited } = await db.$transaction(
        async (tx) => {
          // Same exclusive shop lock as a lifecycle PUT. The initial login read still sees ACTIVE.
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${shopId}::uuid FOR UPDATE`;
          await tx.merchant.update({
            where: { id: shopId },
            data: { status: 'closed', lifecycle_state: 'CLOSED', lifecycle_version: 1 },
          });
          let finished = false;
          const response = login.then((res) => {
            finished = true;
            return res;
          });
          for (let i = 0; i < 200 && !finished; i++) {
            const [row] = await tx.$queryRaw<{ waiting: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted
              AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`;
            if (row.waiting) return { response, waited: true };
            await delay(20);
          }
          return { response, waited: false };
        },
        { timeout: 15000 }
      );
      const result = await response;
      assert.equal(result.status, 403);
      assert.equal(result.body.error.code, 'SHOP_CLOSED');
      assert.ok(waited, 'login overlapped the exclusive merchant lock');
      assert.equal(
        await db.deviceSession.count({ where: { user_id: user.id, merchant_id: shopId } }),
        0
      );
    } finally {
      await db.deviceSession.deleteMany({ where: { merchant_id: shopId } });
      await db.auditLog.deleteMany({ where: { merchant_id: shopId } });
      await db.user.deleteMany({ where: { merchant_id: shopId } });
      await db.merchant.delete({ where: { id: shopId } });
    }
  });
}

// AC-ADM-05-04: a CLOSED shop refuses a non-owner before any MFA step, so no MFA challenge,
// MFA setup token or pending factor is created. The owner keeps the normal MFA path.
async function closedShopUser(
  role: 'OPS_CSKH' | 'OWNER',
  options: { enrollmentFlag?: boolean; shopRequiresMfa?: boolean; activeFactor?: boolean }
) {
  const shopId = randomUUID();
  const identifier = `closed-${shopId}@shipde.test`;
  const password = randomUUID();
  await db.merchant.create({
    data: {
      id: shopId,
      name: 'Closed fixture',
      code: shopId,
      require_mfa_all_staff: options.shopRequiresMfa === true,
    },
  });
  const user = await db.user.create({
    data: {
      merchant_id: shopId,
      full_name: role,
      email: identifier,
      password_hash: await hashPassword(password),
      role,
      status: 'active',
      email_verified_at: new Date(),
      mfa_enrollment_required_at: options.enrollmentFlag ? new Date() : null,
    },
  });
  if (options.activeFactor)
    await db.mfaFactor.create({
      data: {
        user_id: user.id,
        merchant_id: shopId,
        status: 'ACTIVE',
        secret_ciphertext: 'fixture-not-decrypted',
        activated_at: new Date(Date.now() - 60000),
        created_at: new Date(Date.now() - 60000),
      },
    });
  const close = () =>
    db.merchant.update({
      where: { id: shopId },
      data: { status: 'closed', lifecycle_state: 'CLOSED', lifecycle_version: 1 },
    });
  const cleanup = async () => {
    await db.mfaChallenge.deleteMany({ where: { merchant_id: shopId } });
    await db.mfaFactor.deleteMany({ where: { merchant_id: shopId } });
    await db.deviceSession.deleteMany({ where: { merchant_id: shopId } });
    await db.auditLog.deleteMany({ where: { merchant_id: shopId } });
    await db.user.deleteMany({ where: { merchant_id: shopId } });
    await db.merchant.delete({ where: { id: shopId } });
  };
  const login = () =>
    request(app.getHttpServer()).post('/auth/login').send({ identifier, password });
  return { shopId, user, password, close, cleanup, login };
}

function assertShopClosedWithoutMfaToken(res: request.Response) {
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'SHOP_CLOSED');
  const body = JSON.stringify(res.body);
  for (const leaked of ['setup_token', 'access_token', 'challenge_id'])
    assert.ok(!body.includes(leaked), `closed-shop refusal must not carry ${leaked}`);
}

for (const flag of ['enrollmentFlag', 'shopRequiresMfa'] as const) {
  test(`AC-ADM-05-04 closed shop refuses a non-owner (${flag}) before an MFA setup token`, async () => {
    const f = await closedShopUser('OPS_CSKH', { [flag]: true });
    try {
      await f.close();
      assertShopClosedWithoutMfaToken(await f.login());
      assert.equal(await db.mfaFactor.count({ where: { merchant_id: f.shopId } }), 0);
      assert.equal(await db.deviceSession.count({ where: { merchant_id: f.shopId } }), 0);
    } finally {
      await f.cleanup();
    }
  });
}

test('AC-ADM-05-04 closed shop refuses a non-owner with an active factor before an MFA challenge', async () => {
  const f = await closedShopUser('OPS_CSKH', { activeFactor: true });
  try {
    await f.close();
    assertShopClosedWithoutMfaToken(await f.login());
    assert.equal(await db.mfaChallenge.count({ where: { merchant_id: f.shopId } }), 0);
    assert.equal(await db.deviceSession.count({ where: { merchant_id: f.shopId } }), 0);
  } finally {
    await f.cleanup();
  }
});

test('AC-ADM-05-04 a challenge issued before closure cannot be verified by a non-owner', async () => {
  const f = await closedShopUser('OPS_CSKH', { activeFactor: true });
  const limiter = app.get(RateLimitService);
  const { reserveMfaIpAttempt, reserveMfaUserAttempt } = limiter;
  try {
    const first = await f.login();
    assert.equal(first.status, 200);
    assert.equal(first.body.data.status, 'MFA_REQUIRED');
    await f.close();
    // This module has no Redis, where MFA limits fail closed; admit the attempt so the lifecycle
    // rule is what answers.
    const reservation = { key: 'fixture', member: 'fixture', timestamp: Date.now() };
    limiter.reserveMfaIpAttempt = async () => ({
      allowed: true,
      reservation: { ...reservation, backend: 'memory' },
    });
    limiter.reserveMfaUserAttempt = async () => ({
      allowed: true,
      reservation: { ...reservation, backend: 'memory' },
    });
    const res = await request(app.getHttpServer())
      .post('/auth/mfa/challenge/verify')
      .send({ challenge_id: first.body.data.challenge_id, code: '000000' });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'SHOP_CLOSED');
    assert.equal(await db.deviceSession.count({ where: { merchant_id: f.shopId } }), 0);
  } finally {
    limiter.reserveMfaIpAttempt = reserveMfaIpAttempt;
    limiter.reserveMfaUserAttempt = reserveMfaUserAttempt;
    await f.cleanup();
  }
});

test('AC-ADM-05-04 a setup token issued before closure cannot start MFA enrollment', async () => {
  const f = await closedShopUser('OPS_CSKH', { enrollmentFlag: true });
  try {
    const first = await f.login();
    assert.equal(first.status, 403);
    assert.equal(first.body.error.code, 'MFA_ENROLLMENT_REQUIRED');
    await f.close();
    await assert.rejects(
      app
        .get(AuthService)
        .startMfaSetup(f.user.id, f.shopId, { password: f.password }, '192.0.2.10', randomUUID()),
      (error: { code?: string; getStatus?: () => number }) =>
        error.code === 'SHOP_CLOSED' && error.getStatus?.() === 403
    );
    assert.equal(await db.mfaFactor.count({ where: { merchant_id: f.shopId } }), 0);
  } finally {
    await f.cleanup();
  }
});

test('AC-ADM-05-04 the owner of a closed shop keeps the MFA sign-in path', async () => {
  const enrolling = await closedShopUser('OWNER', {});
  try {
    await enrolling.close();
    const res = await enrolling.login();
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'MFA_ENROLLMENT_REQUIRED');
    assert.ok(
      JSON.stringify(res.body).includes('setup_token'),
      'owner still gets an MFA setup token'
    );
  } finally {
    await enrolling.cleanup();
  }
  const enrolled = await closedShopUser('OWNER', { activeFactor: true });
  try {
    await enrolled.close();
    const res = await enrolled.login();
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'MFA_REQUIRED');
    assert.equal(await db.mfaChallenge.count({ where: { merchant_id: enrolled.shopId } }), 1);
  } finally {
    await enrolled.cleanup();
  }
});

test('AC-ADM-05-04 setup start uses the role read under the user lock (owner demoted, shop closed)', async () => {
  const f = await closedShopUser('OWNER', {});
  const auth = app.get(AuthService);
  try {
    // The setup reads the user (still OWNER) before its transaction, then waits on the shop lock
    // while the demotion and the closure commit.
    const { outcome, waited } = await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${f.shopId}::uuid FOR UPDATE`;
        let finished = false;
        const outcome = auth
          .startMfaSetup(f.user.id, f.shopId, { password: f.password }, '192.0.2.11', randomUUID())
          .then(
            (value) => ({ value, error: undefined }),
            (error: { code?: string; getStatus?: () => number }) => ({ value: undefined, error })
          )
          .finally(() => {
            finished = true;
          });
        let waited = false;
        for (let i = 0; i < 400 && !finished && !waited; i++) {
          const [row] = await tx.$queryRaw<{ waiting: boolean }[]>`
            SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted
              AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS waiting`;
          waited = row.waiting;
          if (!waited) await delay(20);
        }
        await tx.user.update({ where: { id: f.user.id }, data: { role: 'OPS_CSKH' } });
        await tx.merchant.update({
          where: { id: f.shopId },
          data: { status: 'closed', lifecycle_state: 'CLOSED', lifecycle_version: 1 },
        });
        return { outcome, waited };
      },
      { timeout: 20000 }
    );
    const result = await outcome;
    assert.ok(waited, 'setup overlapped the exclusive merchant lock');
    assert.equal(result.error?.code, 'SHOP_CLOSED');
    assert.equal(result.error?.getStatus?.(), 403);
    assert.equal(await db.mfaFactor.count({ where: { merchant_id: f.shopId } }), 0);
  } finally {
    await f.cleanup();
  }
});

for (const change of ['kept', 'demoted'] as const) {
  test(`AC-ADM-05-04 a pending factor cannot be verified after closure (${change} non-owner)`, async () => {
    const f = await closedShopUser(change === 'kept' ? 'OPS_CSKH' : 'OWNER', {});
    const auth = app.get(AuthService);
    try {
      const started = await auth.startMfaSetup(
        f.user.id,
        f.shopId,
        { password: f.password },
        '192.0.2.12',
        randomUUID()
      );
      if (change === 'demoted')
        await db.user.update({ where: { id: f.user.id }, data: { role: 'OPS_CSKH' } });
      await f.close();
      await assert.rejects(
        auth.verifyMfaSetup(
          f.user.id,
          f.shopId,
          { code: generateTotpCode(started.data.secret_key) },
          '192.0.2.12',
          randomUUID()
        ),
        (error: { code?: string; getStatus?: () => number }) =>
          error.code === 'SHOP_CLOSED' && error.getStatus?.() === 403
      );
      const factors = await db.mfaFactor.findMany({ where: { merchant_id: f.shopId } });
      assert.deepEqual(
        factors.map((factor) => factor.status),
        ['PENDING']
      );
      assert.equal(await db.deviceSession.count({ where: { merchant_id: f.shopId } }), 0);
    } finally {
      await f.cleanup();
    }
  });
}
