import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import { MockVerificationDeliveryAdapter } from '@shipde/testkit';
import request from 'supertest';
import { describeDatabaseTarget, createApiTestModule } from '../../test-support/test-module';
import { AppModule } from '../app.module';
import { VERIFICATION_ADAPTER } from '../auth/auth.tokens';
import { hashPassword } from '../auth/password.util';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';

/** FEAT-ADM-07: platform admin security operations on a shop, against PostgreSQL. */
let app: NestExpressApplication;
let db: PrismaService;
const otpDelivery = new MockVerificationDeliveryAdapter();
const shopIds: string[] = [];
const PASSWORD = 'TestPassword123!';
const suffix = randomUUID().slice(0, 8);
const base = (id: string) => `/api/v1/admin/shops/${id}`;

async function user(role: RoleEnum, merchant_id: string | null, email?: string) {
  const verified = new Date('2026-09-01T00:00:00Z');
  const { id } = await db.user.create({
    data: {
      merchant_id,
      role,
      email: email ?? null,
      status: 'active',
      full_name: 'Security Fixture',
      password_hash: email ? await hashPassword(PASSWORD) : 'unused',
      email_verified_at: verified,
      terms_accepted_at: verified,
      terms_version: '2026.1',
    },
  });
  return id;
}

/** A live session for the user; `mfa` marks it as having passed MFA just now. */
async function session(userId: string, role: RoleEnum, merchant_id: string | null, mfa = false) {
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: userId, sid, ...(merchant_id && { mid: merchant_id }), role, st: 'active' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      user_id: userId,
      merchant_id,
      device_id: sid,
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + 3600000),
      ...(mfa && { auth_assurance: 'MFA', mfa_verified_at: new Date() }),
    },
  });
  return { token, sid };
}

async function shop(name: string) {
  const id = randomUUID();
  await db.merchant.create({ data: { id, code: `sec-${id}`, name } });
  shopIds.push(id);
  return id;
}

before(async () => {
  process.env.DATABASE_URL ||=
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : '';
  assert.ok(process.env.DATABASE_URL, 'Supply a test database');
  // SessionService pseudonymizes the operator IP in its revocation audit rows.
  process.env.AUDIT_IDENTIFIER_HMAC_KEY ||= 'test-key-32-chars';
  const config = {
    NODE_ENV: 'test',
    PORT: 3095,
    WORKER_HEALTH_PORT: 3094,
    DATABASE_URL: process.env.DATABASE_URL,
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
    AUTH_TOKEN_TTL_SECONDS: 43200,
    AUTH_LOGIN_OTP_ENABLED: true,
    PASSWORD_RESET_TTL_SECONDS: 3600,
    FRONTEND_URL: 'http://localhost:3000',
    AUDIT_IDENTIFIER_HMAC_KEY: 'test-key-32-chars',
    TRUST_PROXY_HOPS: 1,
  } as AppConfig;
  const fixture = await createApiTestModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(VERIFICATION_ADAPTER)
    .useValue(otpDelivery)
    .compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  app.set('trust proxy', 1);
  await app.init();
  db = app.get(PrismaService);
  assert.equal(
    await db.checkReadiness(),
    'up',
    `Database must be reachable at ${describeDatabaseTarget(process.env.DATABASE_URL)}`
  );
});

after(async () => {
  try {
    // Audit rows of shop.security.* are immutable and carry no merchant_id, so they stay.
    if (db) await db.merchant.deleteMany({ where: { id: { in: shopIds } } });
  } finally {
    await app?.close();
  }
});

let ip = 10;
const login = (email: string) =>
  request(app.getHttpServer())
    .post('/auth/login')
    .set('x-forwarded-for', `203.0.113.${ip++}`)
    .send({ identifier: email, password: PASSWORD });

// The setup token from MFA_ENROLLMENT_REQUIRED reaches /auth/mfa/status (FEAT-ADM-07 follow-up).
const mfaRequired = async (setupToken: string) =>
  (
    await request(app.getHttpServer())
      .get('/auth/mfa/status')
      .set('Authorization', `Bearer ${setupToken}`)
      .expect(200)
  ).body.data.required as boolean;

const loginOtp = async (identifier: string, status: number) => {
  const server = app.getHttpServer();
  await request(server)
    .post('/auth/login/otp/request')
    .set('x-forwarded-for', `203.0.113.${ip++}`)
    .send({ identifier })
    .expect(200);
  const otp = otpDelivery.findMessagesByRecipient(identifier).at(-1)?.otp;
  assert.ok(otp);
  return request(server)
    .post('/auth/login/otp/verify')
    .set('x-forwarded-for', `203.0.113.${ip++}`)
    .send({ identifier, otp })
    .expect(status);
};

test('security operations: access, versioning, audit and login enforcement', async () => {
  const server = app.getHttpServer();
  const shopId = await shop('Security Shop');
  const otherShop = await shop('Other Shop');
  const ownerEmail = `sec-owner-${suffix}@shipde.test`;
  const staffEmail = `sec-staff-${suffix}@shipde.test`;
  const controlEmail = `sec-control-${suffix}@shipde.test`;
  const ownerId = await user('OWNER', shopId, ownerEmail);
  const staffId = await user('OPS_CSKH', shopId, staffEmail);
  const controlId = await user('OPS_CSKH', otherShop, controlEmail);

  const adminId = await user('PLATFORM_ADMIN', null);
  const admin = (await session(adminId, 'PLATFORM_ADMIN', null, true)).token;
  const adminNoMfa = (await session(adminId, 'PLATFORM_ADMIN', null)).token;
  const scopedAdmin = (
    await session(await user('PLATFORM_ADMIN', otherShop), 'PLATFORM_ADMIN', otherShop, true)
  ).token;
  const ownerToken = (await session(ownerId, 'OWNER', shopId, true)).token;

  const get = (token: string, id: string = shopId) =>
    request(server)
      .get(`${base(id)}/security`)
      .set('Authorization', `Bearer ${token}`);
  const put = (token: string, body: unknown, id: string = shopId) =>
    request(server)
      .put(`${base(id)}/security`)
      .set('Authorization', `Bearer ${token}`)
      .send(body as object);
  const revoke = (body: unknown, id: string = shopId) =>
    request(server)
      .post(`${base(id)}/sessions/revoke`)
      .set('Authorization', `Bearer ${admin}`)
      .send(body as object);
  const reset = (userId: string, body: unknown, token = admin) =>
    request(server)
      .post(`${base(shopId)}/users/${userId}/mfa-reset`)
      .set('Authorization', `Bearer ${token}`)
      .send(body as object);

  // AC1: only an active, shopless PLATFORM_ADMIN whose session passed MFA.
  await request(server)
    .get(`${base(shopId)}/security`)
    .expect(401);
  await get(ownerToken).expect(403);
  await get(scopedAdmin).expect(403);
  const noMfa = await get(adminNoMfa).expect(403);
  // The service answers MFA_FRESH_AUTH_REQUIRED; once #1415 lands the guard refuses first with MFA_REQUIRED.
  assert.ok(['MFA_FRESH_AUTH_REQUIRED', 'MFA_REQUIRED'].includes(noMfa.body.error.code));
  await reset(ownerId, { expected_version: 0, reason: 'SHOP_REQUEST' }, adminNoMfa).expect(403);
  await get(admin, randomUUID()).expect(404);
  await get(admin, 'not-a-uuid').expect(404);

  // An owner session past its inactivity limit (but before absolute expiry) is not counted.
  const idle = await session(ownerId, 'OWNER', shopId);
  await db.deviceSession.update({
    where: { id: idle.sid },
    data: { last_active_at: new Date(Date.now() - 31 * 24 * 3600000) },
  });
  const initial = (await get(admin).expect(200)).body.data;
  const listedOwner = initial.users.find((u: { user_id: string }) => u.user_id === ownerId);
  assert.equal(listedOwner.active_sessions, 1, 'only the owner session inside both cutoffs');
  assert.equal(initial.require_mfa_all_staff, false);
  assert.equal(initial.version, 0);
  assert.deepEqual(
    initial.users.map((u: { user_id: string }) => u.user_id).sort(),
    [ownerId, staffId].sort()
  );
  assert.ok(!JSON.stringify(initial).includes(ownerEmail), 'contacts are not listed');

  // Control: without the flag a staff user without MFA gets a session.
  assert.equal((await login(staffEmail).expect(200)).body.data.status, 'AUTHENTICATED');

  // AC2: validation names the field; the version guards against stale decisions.
  for (const bad of [
    { require_mfa_all_staff: true, expected_version: 0 },
    { require_mfa_all_staff: true, expected_version: 0, reason: 'BECAUSE' },
    { require_mfa_all_staff: 'yes', expected_version: 0, reason: 'SHOP_REQUEST' },
    { require_mfa_all_staff: true, expected_version: -1, reason: 'SHOP_REQUEST' },
    { require_mfa_all_staff: true, expected_version: 0, reason: 'SHOP_REQUEST', extra: 1 },
    {
      require_mfa_all_staff: true,
      expected_version: 0,
      reason: 'SHOP_REQUEST',
      note: 'x'.repeat(501),
    },
    // ASCII control characters, leading or trailing ones included, are refused, not trimmed.
    ...['Ticket\n42', '\tTicket 42', 'Ticket 42\u007f'].map((note) => ({
      require_mfa_all_staff: true,
      expected_version: 0,
      reason: 'SHOP_REQUEST',
      note,
    })),
  ]) {
    const res = await put(admin, bad).expect(400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  }
  const stale = await put(admin, {
    require_mfa_all_staff: true,
    expected_version: 5,
    reason: 'SHOP_REQUEST',
  }).expect(409);
  assert.equal(stale.body.error.code, 'VERSION_CONFLICT');

  // AC3: require MFA for all staff; audit in the same transaction and immutable.
  const on = (
    await put(admin, {
      require_mfa_all_staff: true,
      expected_version: 0,
      reason: 'SECURITY_INCIDENT',
      note: '  Ticket 42  ',
    }).expect(200)
  ).body.data;
  assert.equal(on.require_mfa_all_staff, true);
  assert.equal(on.version, 1);
  const settingsAudit = await db.auditLog.findFirstOrThrow({
    where: { action: 'shop.security.settings_changed', entity_id: shopId },
  });
  assert.equal(settingsAudit.user_id, adminId);
  assert.equal(settingsAudit.reason, 'SECURITY_INCIDENT');
  assert.equal((settingsAudit.new_value as { note: string }).note, 'Ticket 42');
  await assert.rejects(
    db.auditLog.update({ where: { id: settingsAudit.id }, data: { reason: 'edited' } })
  );
  await assert.rejects(db.auditLog.delete({ where: { id: settingsAudit.id } }));

  const forced = await login(staffEmail).expect(403);
  assert.equal(forced.body.error.code, 'MFA_ENROLLMENT_REQUIRED');
  assert.ok(forced.body.error.setup_token, 'the existing MFA setup flow gets its token');
  assert.equal(await mfaRequired(forced.body.error.setup_token), true, 'status follows the shop');
  // The flag of one shop does not reach another.
  assert.equal((await login(controlEmail).expect(200)).body.data.status, 'AUTHENTICATED');
  const forcedOtp = await loginOtp(staffEmail, 403);
  assert.equal(forcedOtp.body.error.code, 'MFA_ENROLLMENT_REQUIRED');
  assert.ok(forcedOtp.body.error.setup_token);
  assert.equal((await loginOtp(controlEmail, 200)).body.data.status, 'AUTHENTICATED');

  // AC4: force sign-out of one user, then of the whole shop.
  const ownerSession = await session(ownerId, 'OWNER', shopId);
  const staffSession = await session(staffId, 'OPS_CSKH', shopId);
  const controlSession = await session(controlId, 'OPS_CSKH', otherShop);
  const isActive = async (sid: string) =>
    (await db.deviceSession.findUniqueOrThrow({ where: { id: sid } })).status === 'ACTIVE';
  await revoke({ expected_version: 1, reason: 'SHOP_REQUEST', user_id: controlId }).expect(404);
  await revoke({ expected_version: 0, reason: 'SHOP_REQUEST', user_id: staffId }).expect(409);
  const one = (
    await revoke({ expected_version: 1, reason: 'SHOP_REQUEST', user_id: staffId }).expect(200)
  ).body.data;
  assert.ok(one.outcome.revoked_sessions_count >= 1);
  assert.equal(one.version, 2);
  assert.equal(await isActive(staffSession.sid), false);
  assert.equal(await isActive(ownerSession.sid), true);
  const all = (await revoke({ expected_version: 2, reason: 'SECURITY_INCIDENT' }).expect(200)).body
    .data;
  assert.ok(all.outcome.revoked_sessions_count >= 1);
  assert.equal(await isActive(ownerSession.sid), false);
  assert.equal(await isActive(controlSession.sid), true, 'another shop keeps its sessions');
  await get(ownerToken).expect(401);
  assert.equal(
    await db.auditLog.count({
      where: { action: 'shop.security.sessions_revoked', entity_id: shopId },
    }),
    2
  );

  // AC5: owner MFA reset clears factors, signs the owner out and forces enrollment.
  await db.merchant.update({ where: { id: shopId }, data: { require_mfa_all_staff: false } });
  const factor = await db.mfaFactor.create({
    data: { user_id: ownerId, merchant_id: shopId, status: 'ACTIVE', secret_ciphertext: 'v1:t' },
  });
  const resetSession = await session(ownerId, 'OWNER', shopId);
  await reset(ownerId, { expected_version: 3 }).expect(400);
  await reset(controlId, { expected_version: 3, reason: 'ACCOUNT_RECOVERY' }).expect(404);
  const done = (
    await reset(ownerId, { expected_version: 3, reason: 'ACCOUNT_RECOVERY' }).expect(200)
  ).body.data;
  assert.equal(done.outcome.factors_reset_count, 1);
  assert.ok(done.outcome.revoked_sessions_count >= 1);
  assert.equal(done.version, 4);
  assert.equal(
    (await db.mfaFactor.findUniqueOrThrow({ where: { id: factor.id } })).status,
    'RESET'
  );
  assert.equal(await isActive(resetSession.sid), false);
  const owner = done.users.find((u: { user_id: string }) => u.user_id === ownerId);
  assert.equal(owner.mfa_enrollment_required, true);
  assert.equal(owner.mfa_active, false);
  const mfaAudit = await db.auditLog.findFirstOrThrow({
    where: { action: 'shop.security.mfa_reset', entity_id: shopId },
  });
  assert.equal((mfaAudit.new_value as { target_user_id: string }).target_user_id, ownerId);

  // A reset staff user must enroll even when the shop flag is off.
  await reset(staffId, { expected_version: 4, reason: 'ACCOUNT_RECOVERY' }).expect(200);
  const resetLogin = (await login(staffEmail).expect(403)).body.error;
  assert.equal(resetLogin.code, 'MFA_ENROLLMENT_REQUIRED');
  assert.equal(await mfaRequired(resetLogin.setup_token), true, 'status follows the reset');
});

for (const operation of ['sessions_revoked', 'mfa_reset'] as const) {
  test(`${operation} keeps the full 500-character note in the platform audit only`, async () => {
    const shopId = await shop('Security Note Shop');
    const operatorId = await user('PLATFORM_ADMIN', null);
    const operator = await session(operatorId, 'PLATFORM_ADMIN', null, true);
    const targetId = await user('OWNER', shopId);
    const target = await session(targetId, 'OWNER', shopId);
    const resetMfa = operation === 'mfa_reset';
    const path = resetMfa ? `users/${targetId}/mfa-reset` : 'sessions/revoke';
    const reason = 'SECURITY_INCIDENT';
    const note = 'a'.repeat(500);

    const response = await request(app.getHttpServer())
      .post(`${base(shopId)}/${path}`)
      .set('Authorization', `Bearer ${operator.token}`)
      .send({ expected_version: 0, reason, note, ...(!resetMfa && { user_id: targetId }) })
      .expect(200);
    assert.equal(response.body.data.outcome.revoked_sessions_count, 1);
    assert.ok(!response.text.includes(note));

    const revoked = await db.deviceSession.findUniqueOrThrow({ where: { id: target.sid } });
    const expectedReason = `${resetMfa ? 'Platform MFA reset' : 'Platform force sign-out'}: ${reason}`;
    assert.equal(revoked.status, 'REVOKED');
    assert.equal(revoked.revoke_reason, expectedReason);
    const tenantAudit = await db.auditLog.findFirstOrThrow({
      where: { merchant_id: shopId, action: 'SESSIONS_REVOKED_ALL', entity_id: targetId },
    });
    assert.deepEqual(tenantAudit.new_value, { revoked_count: 1, reason: expectedReason });
    const platformAudit = await db.auditLog.findFirstOrThrow({
      where: { merchant_id: null, action: `shop.security.${operation}`, entity_id: shopId },
    });
    assert.equal((platformAudit.new_value as { note?: string }).note, note);
  });
}
