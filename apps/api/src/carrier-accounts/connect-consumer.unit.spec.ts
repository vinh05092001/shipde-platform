import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { PrismaService } from '../prisma/prisma.service';
import { CarrierAccountsModule } from './carrier-accounts.module';
import type { CarrierProbe, ProbeInput, ProbeOutcome } from './carrier-probe';
import { CarrierVault } from './carrier-vault';
import { MAX_ATTEMPTS, type ClaimedConnect } from './connect-claim';
import { CONSUMER_ACTOR, ConnectQueueConsumer } from './connect-consumer';
import { CAN_SERVICE_TEST } from './verification-queue';

const merchant_id = randomUUID();
const account_id = randomUUID();
const version_id = randomUUID();
const vault = new CarrierVault(randomBytes(32));
const secret = 'ghn-' + 'k'.repeat(40);
const ciphertext = vault.seal({ merchant_id, account_id, version_id }, secret);

type Write = [string, unknown];

/** Root reads serve the account and version; writes happen only through the transaction. */
function harness(
  opts: {
    held?: boolean;
    outcome?: ProbeOutcome;
    canProbe?: boolean;
    /** Ciphertext this instance reads; a foreign key's seal cannot be opened here. */
    sealed?: string;
    /** The account's current credential version at record time. */
    current?: string;
  } = {}
) {
  const writes: Write[] = [];
  const probes: ProbeInput[] = [];
  const claims: string[] = [];
  const probe: CarrierProbe = {
    canProbe: (env) => (opts.canProbe ?? true) && env === 'sandbox',
    probe: async (input) => {
      probes.push(input);
      return opts.outcome ?? { kind: 'AUTHENTICATED', shops: ['12345'] };
    },
  };
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) =>
      strings.join('?').includes('FROM carrier_test_requests') && opts.held === false ? [] : [1],
    carrierAccount: {
      updateMany: async (args: unknown) => (writes.push(['transition', args]), { count: 1 }),
      findFirst: async () => ({
        status: 'ACTIVE',
        environment: 'sandbox',
        encrypted_credentials: opts.current ?? version_id,
      }),
    },
    carrierTestRequest: { update: async (args: unknown) => (writes.push(['request', args]), {}) },
    auditLog: { create: async (args: unknown) => (writes.push(['audit', args]), {}) },
  };
  const db = {
    $queryRaw: async (strings: TemplateStringsArray) => (claims.push(strings.join('?')), []),
    carrierAccount: { findFirst: async () => ({ external_account_ref: '12345' }) },
    carrierCredentialVersion: {
      findFirst: async () => ({ id: version_id, ciphertext: opts.sealed ?? ciphertext }),
    },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  };
  const registry = { record: async (e: unknown) => (writes.push(['evidence', e]), 'STORED') };
  const consumer = new ConnectQueueConsumer(
    db as unknown as PrismaService,
    vault,
    probe,
    registry as unknown as CapabilityRegistry
  );
  return { consumer, writes, probes, claims };
}

const claim = (attempts = 1): ClaimedConnect => ({
  id: randomUUID(),
  merchant_id,
  account_id,
  version: 1,
  attempts,
  carrier_code: 'GHN',
  environment: 'sandbox',
});
const kinds = (writes: Write[]) => writes.map(([kind]) => kind);

test('AC-CAR-04-08 connect opens only where the consumer has the vault key and a probe endpoint', () => {
  const providers = Reflect.getMetadata('providers', CarrierAccountsModule) as Array<{
    provide?: unknown;
    useFactory?: (consumer: ConnectQueueConsumer) => (carrier: string, env: string) => boolean;
  }>;
  const factory = providers.find((p) => p.provide === CAN_SERVICE_TEST)!.useFactory!;
  const { consumer } = harness();
  const keyless = new ConnectQueueConsumer(
    {} as PrismaService,
    new CarrierVault(),
    { canProbe: () => true, probe: async () => ({ kind: 'UNAVAILABLE' }) },
    {} as CapabilityRegistry
  );
  assert.equal(factory(consumer)('GHN', 'sandbox'), true);
  assert.equal(factory(consumer)('GHN', 'production'), false);
  assert.equal(factory(keyless)('GHN', 'sandbox'), false);
  // Only GHN connects are claimed, so no other carrier opens connect yet (CAR-02 D14).
  assert.equal(factory(consumer)('GHTK', 'sandbox'), false);
});

test('AC-CAR-04-08 a queued connect is probed with its own credential and recorded once', async () => {
  const { consumer, writes, probes } = harness();
  const c = claim();
  assert.equal(await consumer.consume(c, randomUUID()), true);
  assert.deepEqual(probes, [
    { carrierCode: 'GHN', environment: 'sandbox', token: secret, shopId: '12345' },
  ]);
  assert.deepEqual(kinds(writes), ['transition', 'request', 'evidence', 'evidence', 'audit']);
  const [, transition] = writes[0] as [string, { where: object; data: object }];
  assert.deepEqual(transition.where, {
    merchant_id,
    id: account_id,
    status: 'TESTING',
    encrypted_credentials: version_id,
  });
  assert.deepEqual(transition.data, { status: 'ACTIVE' });
  const [, update] = writes[1] as [string, { where: object; data: Record<string, unknown> }];
  assert.deepEqual(update.where, { id: c.id, merchant_id });
  assert.equal(update.data.status, 'SUCCEEDED');
  assert.deepEqual(update.data.capabilities, ['AUTHENTICATE', 'SHOP_ACCESS']);
  assert.equal(update.data.claim_token, null);
  assert.equal(update.data.lease_until, null);
  const [, audit] = writes[4] as [string, { data: Record<string, unknown> }];
  assert.equal(audit.data.actor, CONSUMER_ACTOR);
  assert.equal(audit.data.user_id, null);
  assert.equal(JSON.stringify(writes).includes(secret), false);
});

test('AC-CAR-04-08 a consumer that lost its claim writes nothing', async () => {
  const { consumer, writes } = harness({ held: false });
  assert.equal(await consumer.consume(claim(), randomUUID()), false);
  assert.deepEqual(writes, []);
});

test('AC-CAR-04-08 a request that kept losing its consumer is closed without a probe', async () => {
  const { consumer, writes, probes } = harness();
  assert.equal(await consumer.consume(claim(MAX_ATTEMPTS + 1), randomUUID()), true);
  assert.deepEqual(probes, []);
  assert.deepEqual(kinds(writes), ['request', 'audit']);
  const [, update] = writes[0] as [string, { data: Record<string, unknown> }];
  assert.equal(update.data.status, 'FAILED');
  assert.equal(update.data.error_code, 'CARRIER_UNAVAILABLE');
});

test('AC-CAR-04-08 transient failures keep the account state; rejection invalidates', async () => {
  const transient = harness({ outcome: { kind: 'TIMEOUT' } });
  await transient.consumer.consume(claim(), randomUUID());
  assert.equal(kinds(transient.writes).includes('transition'), false);
  const rejected = harness({ outcome: { kind: 'REJECTED' } });
  await rejected.consumer.consume(claim(), randomUUID());
  const [, transition] = rejected.writes[0] as [string, { data: object }];
  assert.deepEqual(transition.data, { status: 'INVALID' });
});

test('AC-CAR-04-08 without a serviceable environment a run claims nothing', async () => {
  const { consumer, claims } = harness({ canProbe: false });
  assert.deepEqual(await consumer.run(), { claimed: 0, recorded: 0, lost: 0, failed: 0 });
  assert.deepEqual(claims, []);
  await assert.rejects(consumer.run({ merchantId: 'not-a-uuid' }));
});

test('AC-CAR-04-08 a credential this instance cannot open writes no capability evidence (D9.4)', async () => {
  // Another replica's vault key sealed it: the probe never runs, so verified evidence must stand.
  const foreign = new CarrierVault(randomBytes(32)).seal(
    { merchant_id, account_id, version_id },
    secret
  );
  const { consumer, writes, probes } = harness({ sealed: foreign });
  assert.equal(await consumer.consume(claim(), randomUUID()), true);
  assert.deepEqual(probes, []);
  assert.deepEqual(kinds(writes), ['request', 'audit']);
  const [, update] = writes[0] as [string, { data: Record<string, unknown> }];
  assert.equal(update.data.status, 'FAILED');
  assert.equal(update.data.error_code, 'CARRIER_UNAVAILABLE');
});

test('AC-CAR-04-08 a probe of a since-rotated credential records its result but no evidence', async () => {
  const { consumer, writes, probes } = harness({ current: randomUUID() });
  assert.equal(await consumer.consume(claim(), randomUUID()), true);
  assert.equal(probes.length, 1);
  assert.deepEqual(kinds(writes), ['transition', 'request', 'audit']);
});
