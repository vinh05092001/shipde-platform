import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, it } from 'node:test';
import type { AppConfig } from '@shipde/config';
import type { PrismaService } from '../prisma/prisma.service';
import { AuthService, CanonicalApiException } from './auth.service';
import { hashPassword } from './password.util';
import { RateLimitService } from './rate-limit.service';

// Prior P1 #17: a login that verified the old password must not leave a session alive if a
// password reset committed before the session is created.

let oldHash: string;
before(async () => {
  oldHash = await hashPassword('OldPassword123!');
});

function service(
  lockedRow: { password_hash: string; status: string } | undefined,
  enrolled = false,
  platformAdmin = false
) {
  const outside: string[] = [];
  const inside: string[] = [];
  const transactions: string[][] = [];
  const locks: string[] = [];
  const user = {
    id: '11111111-1111-4111-8111-111111111111',
    merchant_id: platformAdmin ? null : '22222222-2222-4222-8222-222222222222',
    full_name: 'Fixture',
    email: 'race@example.test',
    phone: null,
    role: platformAdmin ? 'PLATFORM_ADMIN' : 'OPS_CSKH',
    status: 'active',
    password_hash: oldHash,
    email_verified_at: new Date(),
    phone_verified_at: null,
    created_at: new Date(),
    merchant: platformAdmin
      ? null
      : { id: 'm', name: 'Shop', code: 'S', status: 'active', created_at: new Date() },
  };
  const factor = enrolled ? { id: 'fixture-factor' } : null;
  type Challenge = {
    challenge_hash: string;
    purpose: string;
    user_id: string;
    merchant_id: string | null;
    consumed_at: Date | null;
    invalidated_at: Date | null;
  };
  const challenges: Challenge[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      locks.push(sql);
      // The shop lifecycle lock reads only the merchant; the MFA policy lock joins the user.
      if (sql.includes('FROM merchants') && !sql.includes('FROM users')) return [user.merchant];
      return lockedRow ? [lockedRow] : [];
    },
    user: {
      findFirst: async ({
        where,
      }: {
        where: { id: string; merchant_id: string | null; password_hash: string };
      }) =>
        where.id === user.id &&
        where.merchant_id === user.merchant_id &&
        where.password_hash === lockedRow?.password_hash
          ? { id: user.id }
          : null,
      update: async ({ data }: { data: { password_hash: string } }) => {
        if (lockedRow) lockedRow.password_hash = data.password_hash;
        inside.push('password');
        return { merchant_id: user.merchant_id };
      },
    },
    passwordResetToken: { updateMany: async () => ({ count: 1 }) },
    mfaFactor: { findFirst: async () => factor },
    mfaChallenge: {
      create: async ({ data }: { data: Omit<Challenge, 'consumed_at' | 'invalidated_at'> }) => {
        challenges.push({ ...data, consumed_at: null, invalidated_at: null });
        inside.push('challenge');
      },
      findUnique: async ({ where }: { where: { challenge_hash: string } }) =>
        challenges.find((row) => row.challenge_hash === where.challenge_hash),
      updateMany: async ({
        where,
        data,
      }: {
        where: Partial<Challenge>;
        data: { invalidated_at: Date };
      }) => {
        const pending = challenges.filter((row) =>
          (Object.keys(where) as (keyof Challenge)[]).every((key) => row[key] === where[key])
        );
        for (const row of pending) Object.assign(row, data);
        inside.push('invalidate');
        return { count: pending.length };
      },
    },
    deviceSession: {
      updateMany: async () => {
        inside.push('revoke');
      },
      create: async ({ data }: { data: { id: string } }) => {
        inside.push('session');
        return { id: data.id };
      },
    },
    auditLog: { create: async () => ({}) },
  };
  const prisma = {
    user: { findFirst: async () => user },
    mfaFactor: { findFirst: async () => factor },
    passwordResetToken: {
      findUnique: async () => ({
        id: 'fixture-reset',
        user,
        user_id: user.id,
        consumed_at: null,
        expires_at: new Date(Date.now() + 60_000),
        channel: 'email',
      }),
    },
    verificationToken: {
      findFirst: async () => ({
        id: 'fixture-otp',
        user,
        otp: createHash('sha256').update('123456').digest('hex'),
        expires_at: new Date(Date.now() + 60_000),
      }),
      update: async () => ({}),
    },
    deviceSession: {
      create: async () => {
        outside.push('session');
        return { id: 'outside' };
      },
    },
    auditLog: { create: async () => ({}) },
    $transaction: async (fn: (t: typeof tx) => unknown) => {
      const start = inside.length;
      const result = await fn(tx);
      transactions.push(inside.slice(start));
      return result;
    },
  } as unknown as PrismaService;
  const limiter = new RateLimitService();
  limiter.reserveMfaIpAttempt = async () => ({
    allowed: true,
    reservation: { key: 'fixture', member: 'fixture', timestamp: Date.now(), backend: 'memory' },
  });
  const auth = new AuthService(prisma, limiter, undefined, {
    AUTH_LOGIN_OTP_ENABLED: true,
    AUTH_TOKEN_TTL_SECONDS: 600,
  } as AppConfig);
  const login = () =>
    auth.login({ identifier: user.email, password: 'OldPassword123!' }, '192.0.2.7', 'corr');
  const reset = () =>
    auth.resetPassword(
      {
        token: 'fixture-reset',
        password: 'NewPassword456!',
        password_confirm: 'NewPassword456!',
      },
      '192.0.2.7',
      'corr'
    );
  const loginOtp = () =>
    auth.verifyLoginOtp({ identifier: user.email, otp: '123456' }, '192.0.2.7', 'corr');
  return { login, loginOtp, reset, auth, challenges, transactions, outside, inside, locks };
}

it('locks the user row and creates the session in the same transaction', async () => {
  const s = service({ password_hash: oldHash, status: 'active' });
  const reply = await s.login();
  assert.equal(reply.data.status, 'AUTHENTICATED');
  assert.deepEqual(s.inside, ['session']);
  assert.deepEqual(s.outside, []);
  assert.match(s.locks[0], /FROM merchants[\s\S]*FOR SHARE/);
  assert.doesNotMatch(s.locks[0], /FROM users/);
  assert.match(s.locks[1], /FROM merchants[\s\S]*FOR SHARE[\s\S]*FROM users[\s\S]*FOR UPDATE/);
});

it('refuses when the password changed after it was verified', async () => {
  const s = service({ password_hash: await hashPassword('NewPassword456!'), status: 'active' });
  await assert.rejects(
    s.login(),
    (e) =>
      e instanceof CanonicalApiException &&
      e.getStatus() === 401 &&
      e.code === 'INVALID_CREDENTIALS'
  );
  assert.deepEqual(s.inside, []);
  assert.deepEqual(s.outside, []);
});

it('refuses when the account was suspended in between', async () => {
  const s = service({ password_hash: oldHash, status: 'suspended' });
  await assert.rejects(
    s.login(),
    (e) => e instanceof CanonicalApiException && e.getStatus() === 401
  );
  assert.deepEqual(s.inside, []);
});

it('rejects stale password authentication before issuing an enrolled user a challenge', async () => {
  const s = service(
    { password_hash: await hashPassword('NewPassword456!'), status: 'active' },
    true
  );
  await assert.rejects(
    s.login(),
    (error) =>
      error instanceof CanonicalApiException &&
      error.getStatus() === 401 &&
      error.code === 'INVALID_CREDENTIALS'
  );
  assert.deepEqual(s.inside, []);
  assert.equal(s.challenges.length, 0);
  // The hash is rechecked under the shop -> user locks before any challenge is issued.
  assert.match(s.locks[0], /FROM merchants[\s\S]*FOR SHARE/);
  assert.match(s.locks[1], /FROM merchants[\s\S]*FOR SHARE[\s\S]*FROM users[\s\S]*FOR UPDATE/);
});

it('a password reset invalidates the pending challenge in the password and session transaction', async () => {
  const s = service({ password_hash: oldHash, status: 'active' }, true);
  const reply = await s.login();
  assert.ok(reply.data.status === 'MFA_REQUIRED');
  const id = reply.data.challenge_id;
  const [passwordChallenge] = s.challenges;
  assert.equal(passwordChallenge.challenge_hash, createHash('sha256').update(id).digest('hex'));
  const unrelated = { ...passwordChallenge, user_id: 'another-user' };
  s.challenges.push(unrelated);
  const otp = await s.loginOtp();
  assert.ok(otp.data.status === 'MFA_REQUIRED');
  const otpHash = createHash('sha256').update(otp.data.challenge_id).digest('hex');
  const otpChallenge = s.challenges.find((row) => row.challenge_hash === otpHash);
  assert.ok(otpChallenge);
  await s.reset();
  assert.ok(passwordChallenge.invalidated_at instanceof Date);
  assert.equal(unrelated.invalidated_at, null);
  assert.equal(otpChallenge.invalidated_at, null);
  assert.deepEqual(s.transactions[2].sort(), ['invalidate', 'password', 'revoke']);
  await assert.rejects(
    s.auth.verifyMfaChallenge({ challenge_id: id, code: '000000' }, '192.0.2.7', 'corr'),
    (error) => error instanceof CanonicalApiException && error.code === 'MFA_CHALLENGE_EXPIRED'
  );
  assert.ok(!s.inside.includes('session'));
  assert.deepEqual(s.outside, []);
});

it('a password reset invalidates a shopless admin challenge under the same user lock', async () => {
  const s = service({ password_hash: oldHash, status: 'active' }, true, true);
  const reply = await s.login();
  assert.ok(reply.data.status === 'MFA_REQUIRED');
  const [passwordChallenge] = s.challenges;
  assert.equal(passwordChallenge.merchant_id, null);

  await s.reset();

  assert.ok(passwordChallenge.invalidated_at instanceof Date);
  assert.deepEqual(s.transactions[1].sort(), ['invalidate', 'password', 'revoke']);
});
