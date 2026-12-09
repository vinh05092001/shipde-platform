import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { it } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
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

function service(
  existing: Existing[],
  outcome: 'accepted' | 'refused' | 'exception' = 'accepted',
  waitForProvider?: () => Promise<void>
) {
  const sent: Omit<VerificationMessage, 'sentAt'>[] = [];
  const created: Array<{ email: string | null; phone: string | null }> = [];
  const tokens: Array<{ user_id: string; identifier: string }> = [];
  const deliveryAudits: Array<{ channel: string; purpose: string; delivered: boolean }> = [];
  const tx = {
    merchant: { create: async () => ({ id: 'new-merchant' }) },
    user: {
      create: async ({ data }: { data: { email: string | null; phone: string | null } }) => {
        created.push(data);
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
      findMany: async () => existing,
    },
    verificationToken: {
      create: async ({ data }: { data: { user_id: string; identifier: string } }) => {
        tokens.push({ user_id: data.user_id, identifier: data.identifier });
      },
    },
    auditLog: {
      create: async ({
        data,
      }: {
        data: { action: string; new_value: (typeof deliveryAudits)[number] };
      }) => {
        if (data.action === 'AUTH_REGISTER_DELIVERY') deliveryAudits.push(data.new_value);
      },
    },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaService;
  const adapter = {
    sendVerification: async (message: Omit<VerificationMessage, 'sentAt'>) => {
      sent.push(message);
      await waitForProvider?.();
      if (outcome === 'exception') throw new Error('provider down');
      return {
        success: outcome === 'accepted',
        messageId: outcome === 'accepted' ? 'fixture' : '',
      };
    },
  };
  const auth = new AuthService(prisma, new RateLimitService(), adapter, {
    FRONTEND_URL: 'https://console.example.test',
  } as AppConfig);
  return { auth, sent, created, tokens, deliveryAudits };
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
  assert.equal(fresh.created[0]?.email, 'new@example.test');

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
  await nextTurn();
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
  assert.deepEqual(pending.tokens, [{ user_id: 'owner-1', identifier: 'pending@example.test' }]);
});

it('returns the same reply for the same two contacts across registration states', async () => {
  const email = 'shop@example.test';
  const phone = '0912345678';
  const submission = { ...body(email), phone };
  const register = (fixture: ReturnType<typeof service>) =>
    fixture.auth.register(submission, '192.0.2.1', 'c-1');

  const fresh = service([]);
  const expected = await register(fresh);
  assert.equal(expected.data.status, 'PENDING_VERIFICATION');
  assert.equal(fresh.created.length, 1);
  assert.equal(fresh.created[0]?.email, email);
  assert.equal(fresh.created[0]?.phone, phone);
  assert.deepEqual(fresh.tokens, [
    { user_id: 'new-user', identifier: email },
    { user_id: 'new-user', identifier: phone },
  ]);

  const pending = service([owner(email, 'pending_verification', false)]);
  assert.deepEqual(await register(pending), expected);
  assert.deepEqual(pending.created, []);
  assert.deepEqual(pending.tokens, [
    { user_id: 'owner-1', identifier: email },
    { user_id: 'owner-1', identifier: phone },
  ]);

  const existing = service([
    owner('other@example.test', 'active', true),
    { ...owner(email, 'pending_verification', false), id: 'owner-2', phone: '0987654321' },
  ]);
  assert.deepEqual(await register(existing), expected);
  await nextTurn();
  assert.deepEqual(existing.created, []);
  assert.deepEqual(existing.tokens, [], 'mixed accounts must not receive verification records');
  assert.deepEqual(
    existing.sent.map(({ recipient, purpose }) => ({ recipient, purpose })),
    [{ recipient: phone, purpose: 'account_exists' }]
  );

  const pendingOther = service([owner('other@example.test', 'pending_verification', false)]);
  assert.deepEqual(await register(pendingOther), expected);
  assert.deepEqual(pendingOther.created, []);
  assert.deepEqual(pendingOther.tokens, []);
  assert.deepEqual(pendingOther.sent, []);
});

it('does not change the reply for an unavailable phone on a disabled account', async () => {
  const email = undefined;
  const phone = '0912345678';
  const submission = { ...body('unused@example.test'), email, phone };
  const fresh = service([]);
  const expected = await fresh.auth.register(submission, '192.0.2.1', 'c-1');
  const existing = service([owner('other@example.test', 'disabled', false)]);
  assert.deepEqual(await existing.auth.register(submission, '192.0.2.1', 'c-1'), expected);
  await nextTurn();
  assert.deepEqual(existing.created, []);
  assert.deepEqual(existing.tokens, []);
  assert.deepEqual(
    existing.sent.map(({ recipient }) => recipient),
    [phone]
  );
});

it('a provider error on the account_exists notice does not change the reply', async () => {
  const fresh = service([]);
  const newReply = await fresh.auth.register(body('new@example.test'), '192.0.2.1', 'c-1');
  const taken = service([owner('taken@example.test', 'active', true)], 'exception');
  const reply = await taken.auth.register(body('taken@example.test'), '192.0.2.1', 'c-1');
  await nextTurn();
  assert.deepEqual(reply.data, { ...newReply.data, email: 'taken@example.test' });
  assert.equal(taken.sent.length, 1);
});

it('a provider error on a new registration does not change the reply either', async () => {
  const failing = service([], 'exception');
  const reply = await failing.auth.register(body('new2@example.test'), '192.0.2.1', 'c-1');
  assert.equal(reply.data.status, 'PENDING_VERIFICATION');
});

for (const state of ['new', 'pending_verification', 'active'] as const) {
  it(`returns the phone registration reply before ${state} account delivery`, async () => {
    const provider = new EventEmitter();
    const started = once(provider, 'start');
    const release = once(provider, 'finish');
    const phone = '0912345678';
    const existing =
      state === 'new' ? [] : [owner('owner@example.test', state, state === 'active')];
    const outcome = state === 'new' ? 'accepted' : state === 'active' ? 'exception' : 'refused';
    const fixture = service(existing, outcome, async () => {
      provider.emit('start');
      await release;
    });
    const request = fixture.auth.register(
      { ...body(''), email: undefined, phone },
      '192.0.2.1',
      'c'
    );
    const first = await Promise.race([request.then(() => 'reply'), started.then(() => 'provider')]);
    await started;
    provider.emit('finish');
    assert.equal(first, 'reply');
    await nextTurn();
    assert.equal(fixture.sent.length, 1);
    assert.equal(fixture.sent[0].recipient, phone);
    assert.deepEqual(fixture.deliveryAudits, [
      {
        channel: 'phone',
        purpose: state === 'active' ? 'account_exists' : 'account_verification',
        delivered: outcome === 'accepted',
      },
    ]);
  });
}
