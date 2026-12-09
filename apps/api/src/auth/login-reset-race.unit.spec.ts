import assert from 'node:assert/strict';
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

function service(lockedRow: { password_hash: string; status: string } | undefined) {
  const outside: string[] = [];
  const inside: string[] = [];
  const locks: string[] = [];
  const user = {
    id: '11111111-1111-4111-8111-111111111111',
    merchant_id: '22222222-2222-4222-8222-222222222222',
    full_name: 'Fixture',
    email: 'race@example.test',
    phone: null,
    role: 'OPS_CSKH',
    status: 'active',
    password_hash: oldHash,
    email_verified_at: new Date(),
    phone_verified_at: null,
    created_at: new Date(),
    merchant: { id: 'm', name: 'Shop', code: 'S', status: 'active', created_at: new Date() },
  };
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      locks.push(strings.join('?'));
      return lockedRow ? [lockedRow] : [];
    },
    deviceSession: {
      create: async ({ data }: { data: { id: string } }) => {
        inside.push('session');
        return { id: data.id };
      },
    },
    auditLog: { create: async () => ({}) },
  };
  const prisma = {
    user: { findFirst: async () => user },
    mfaFactor: { findFirst: async () => null },
    deviceSession: {
      create: async () => {
        outside.push('session');
        return { id: 'outside' };
      },
    },
    auditLog: { create: async () => ({}) },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaService;
  const auth = new AuthService(prisma, new RateLimitService(), undefined, {
    AUTH_TOKEN_TTL_SECONDS: 600,
  } as AppConfig);
  const login = () =>
    auth.login({ identifier: user.email, password: 'OldPassword123!' }, '192.0.2.7', 'corr');
  return { login, outside, inside, locks };
}

it('locks the user row and creates the session in the same transaction', async () => {
  const s = service({ password_hash: oldHash, status: 'active' });
  const reply = await s.login();
  assert.equal(reply.data.status, 'AUTHENTICATED');
  assert.deepEqual(s.inside, ['session']);
  assert.deepEqual(s.outside, []);
  assert.match(s.locks[0], /FROM users[\s\S]*FOR UPDATE/);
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
