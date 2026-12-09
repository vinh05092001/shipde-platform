import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { PrismaService } from '../prisma/prisma.service';
import type { CarrierProbe, ProbeOutcome } from './carrier-probe';
import { CarrierVault } from './carrier-vault';
import { MAX_ATTEMPTS, type ClaimedConnect } from './connect-claim';
import { ConnectQueueConsumer } from './connect-consumer';

// FEAT-CAR-02 D20: the CAR-04 consumer is CAR-02's durable test consumer; these pin its policy.
const merchant_id = randomUUID();
const account_id = randomUUID();
const version_id = randomUUID();
const keyed = new CarrierVault(randomBytes(32));
const ciphertext = keyed.seal({ merchant_id, account_id, version_id }, 'ghn-' + 'x'.repeat(40));

function consumerWith(opts: { vault?: CarrierVault; outcome?: ProbeOutcome } = {}) {
  const writes: string[] = [];
  const opened: unknown[] = [];
  const vault = opts.vault ?? keyed;
  const spy = Object.create(vault) as CarrierVault;
  spy.open = (address, sealed) => (opened.push(address), vault.open(address, sealed));
  const probe: CarrierProbe = {
    canProbe: (env) => env === 'sandbox',
    probe: async () => opts.outcome ?? { kind: 'AUTHENTICATED', shops: ['12345'] },
  };
  const tx = {
    $queryRaw: async () => [1],
    carrierAccount: {
      updateMany: async () => (writes.push('transition'), { count: 1 }),
      findFirst: async () => ({
        status: 'TESTING',
        environment: 'sandbox',
        encrypted_credentials: version_id,
      }),
    },
    carrierTestRequest: {
      update: async (args: { data: { status?: string } }) => (
        writes.push('request:' + args.data.status), {}
      ),
    },
    auditLog: { create: async () => (writes.push('audit'), {}) },
  };
  const db = {
    $queryRaw: async () => {
      throw new Error('claim attempted');
    },
    carrierAccount: { findFirst: async () => ({ external_account_ref: '12345' }) },
    carrierCredentialVersion: { findFirst: async () => ({ id: version_id, ciphertext }) },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  };
  const registry = { record: async () => 'STORED' };
  const consumer = new ConnectQueueConsumer(
    db as unknown as PrismaService,
    spy,
    probe,
    registry as unknown as CapabilityRegistry
  );
  return { consumer, writes, opened };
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

test('AC-CAR-02-09 the test consumer hands off tenant/account/version once and infers no success', async () => {
  // Disabled service: no vault key means no environment is serviceable and nothing is claimed.
  const closed = consumerWith({ vault: new CarrierVault() });
  assert.equal(closed.consumer.canService('sandbox'), false);
  assert.deepEqual(await closed.consumer.run(), { claimed: 0, recorded: 0, lost: 0, failed: 0 });
  // Only environments with a probe endpoint open connect (D1).
  const open = consumerWith();
  assert.equal(open.consumer.canService('sandbox'), true);
  assert.equal(open.consumer.canService('production'), false);

  // Enabled: the request's own tenant, account and version are opened, and one outcome is recorded.
  assert.equal(await open.consumer.consume(claim(), randomUUID()), true);
  assert.deepEqual(open.opened, [{ merchant_id, account_id, version_id }]);
  assert.deepEqual(open.writes, ['transition', 'request:SUCCEEDED', 'audit']);

  // An unanswered probe records a failure and never moves the account out of TESTING.
  const down = consumerWith({ outcome: { kind: 'UNAVAILABLE' } });
  assert.equal(await down.consumer.consume(claim(), randomUUID()), true);
  assert.deepEqual(down.writes, ['request:FAILED', 'audit']);

  // A request that keeps losing its consumer is closed without a probe or a success.
  const spent = consumerWith();
  assert.equal(await spent.consumer.consume(claim(MAX_ATTEMPTS + 1), randomUUID()), true);
  assert.deepEqual(spent.opened, []);
  assert.deepEqual(spent.writes, ['request:FAILED', 'audit']);
});
