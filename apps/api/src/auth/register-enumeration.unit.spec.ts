import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { AppConfig } from '@shipde/config';
import type { VerificationMessage } from '@shipde/contracts';
import type { PrismaService } from '../prisma/prisma.service';
import { AuthService } from './auth.service';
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

function service(existing: Existing[]) {
  const sent: Omit<VerificationMessage, 'sentAt'>[] = [];
  const created: string[] = [];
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
    user: { findMany: async () => existing },
    verificationToken: { create: async () => ({}) },
    auditLog: { create: async () => ({}) },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaService;
  const adapter = {
    sendVerification: async (message: Omit<VerificationMessage, 'sentAt'>) => {
      sent.push(message);
      return { success: true, messageId: 'fixture' };
    },
  };
  const auth = new AuthService(prisma, new RateLimitService(), adapter, {
    FRONTEND_URL: 'https://console.example.test',
  } as AppConfig);
  return { auth, sent, created };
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
