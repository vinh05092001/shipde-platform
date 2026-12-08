import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { AppConfig } from '@shipde/config';
import type { VerificationMessage } from '@shipde/contracts';
import type { PrismaService } from '../prisma/prisma.service';
import { AuthService, CanonicalApiException } from './auth.service';
import { RateLimitService } from './rate-limit.service';

// Leak-scrape P1-2: registration must not reveal whether an email or phone already has an account.

type Existing = {
  id: string;
  merchant_id: string;
  email: string | null;
  phone: string | null;
  status: string;
  email_verified_at: Date | null;
  phone_verified_at: Date | null;
};

function service(existing: Existing[], failDelivery = false) {
  const sent: Omit<VerificationMessage, 'sentAt'>[] = [];
  const created: string[] = [];
  const lookups: number[] = [];
  const tx = {
    merchant: { create: async () => ({ id: 'new-merchant' }) },
    user: {
      create: async ({ data }: { data: { email: string | null; phone: string | null } }) => {
        created.push(data.email ?? data.phone ?? '');
        return {
          id: 'new-user',
          merchant_id: 'new-merchant',
          email: data.email,
          phone: data.phone,
        };
      },
    },
  };
  const prisma = {
    user: {
      findMany: async () => {
        lookups.push(1);
        return existing;
      },
    },
    verificationToken: { create: async () => ({}) },
    auditLog: { create: async () => ({}) },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaService;
  const adapter = {
    sendVerification: async (message: Omit<VerificationMessage, 'sentAt'>) => {
      sent.push(message);
      if (failDelivery) throw new Error('provider down');
      return { success: true, messageId: 'fixture' };
    },
  };
  const auth = new AuthService(prisma, new RateLimitService(), adapter, {
    FRONTEND_URL: 'https://console.example.test',
  } as AppConfig);
  return { auth, sent, created, lookups };
}

const body = (email: string) => ({
  merchant_name: 'Fixture Shop',
  full_name: 'Fixture Owner',
  email,
  password: 'SecurePassword123!',
  terms_accepted: true,
  terms_version: '2026.1',
});

const owner = (email: string, status: string, verified: boolean): Existing => ({
  id: 'owner-1',
  merchant_id: 'merchant-1',
  email,
  phone: '0912345678',
  status,
  email_verified_at: verified ? new Date() : null,
  phone_verified_at: null,
});

it('answers an existing verified account exactly like a new registration', async () => {
  const fresh = service([]);
  const newReply = await fresh.auth.register(body('new@example.test'), '192.0.2.1', 'c-1');
  assert.deepEqual(fresh.created, ['new@example.test']);

  const taken = service([owner('taken@example.test', 'active', true)]);
  const takenReply = await taken.auth.register(body('taken@example.test'), '192.0.2.1', 'c-1');

  assert.deepEqual(Object.keys(takenReply.data).sort(), Object.keys(newReply.data).sort());
  assert.equal(takenReply.data.message, newReply.data.message);
  assert.equal(takenReply.data.status, 'PENDING_VERIFICATION');
  assert.equal(takenReply.data.email, 'taken@example.test');
  assert.equal('user_id' in takenReply.data, false);
  assert.equal('merchant_id' in takenReply.data, false);
  assert.deepEqual(taken.created, [], 'no second account is created');
});

it('tells the existing owner out of band, without a token, on the matching contact only', async () => {
  const taken = service([owner('taken@example.test', 'active', true)]);
  await taken.auth.register(body('taken@example.test'), '192.0.2.1', 'c-1');
  assert.deepEqual(taken.sent, [
    {
      channel: 'email',
      recipient: 'taken@example.test',
      purpose: 'account_exists',
      link: 'https://console.example.test/forgot-password',
    },
  ]);
});

it('answers a pending account retry with the same body and no other contact', async () => {
  const fresh = service([]);
  const newReply = await fresh.auth.register(body('new@example.test'), '192.0.2.1', 'c-1');
  const pending = service([owner('pending@example.test', 'pending_verification', false)]);
  const reply = await pending.auth.register(body('pending@example.test'), '192.0.2.1', 'c-1');
  assert.deepEqual(reply.data, { ...newReply.data, email: 'pending@example.test' });
  assert.equal(JSON.stringify(reply).includes('0912345678'), false, 'owner phone is not echoed');
});

// Security review P1-b bypass: an attacker-owned email plus a target phone must not reveal, through
// the attacker's own inbox, whether the phone is taken. One identifier per registration closes it:
// every mixed submission gets the same 400 before any lookup or delivery.
const mixed = () => ({ ...body('attacker@example.test'), phone: '0912345678' });

for (const [name, existing] of [
  ['new phone', []],
  ['active owner of the phone', [{ ...owner('victim@example.test', 'active', true) }]],
  [
    'pending owner of the phone',
    [{ ...owner('victim@example.test', 'pending_verification', false) }],
  ],
] as const) {
  it(`answers email + phone the same way for a ${name}`, async () => {
    const s = service([...existing]);
    await assert.rejects(s.auth.register(mixed(), '192.0.2.1', 'c-1'), (e: unknown) => {
      assert.ok(e instanceof CanonicalApiException);
      assert.equal(e.getStatus(), 400);
      assert.deepEqual((e.getResponse() as { error: { fields: unknown } }).error.fields, [
        {
          field: 'phone',
          code: 'ONE_IDENTIFIER_ONLY',
          message: 'Chỉ nhập email hoặc số điện thoại, không nhập cả hai',
        },
      ]);
      return true;
    });
    assert.deepEqual(s.sent, [], 'nothing reaches either channel');
    assert.deepEqual(s.lookups, [], 'rejected before any account lookup');
    assert.deepEqual(s.created, [], 'no account or shop is created');
  });
}

it('a provider error on the account_exists notice does not change the reply', async () => {
  const fresh = service([]);
  const newReply = await fresh.auth.register(body('new@example.test'), '192.0.2.1', 'c-1');
  const taken = service([owner('taken@example.test', 'active', true)], true);
  const reply = await taken.auth.register(body('taken@example.test'), '192.0.2.1', 'c-1');
  assert.deepEqual(reply.data, { ...newReply.data, email: 'taken@example.test' });
  assert.equal(taken.sent.length, 1);
});

it('a provider error on a new registration does not change the reply either', async () => {
  const failing = service([], true);
  const reply = await failing.auth.register(body('new2@example.test'), '192.0.2.1', 'c-1');
  assert.equal(reply.data.status, 'PENDING_VERIFICATION');
});
