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
