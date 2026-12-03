import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { CarrierAccountsModule } from './carrier-accounts.module';
import { CarrierAccountsService } from './carrier-accounts.service';
import { CarrierVault } from './carrier-vault';
import { CAN_SERVICE_TEST, VerificationQueue } from './verification-queue';
import { ConnectQueueConsumer } from './connect-consumer';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';

const actor = { userId: randomUUID(), merchantId: randomUUID(), sessionId: randomUUID() };
const grants = ['*'];
const owner = {
  role: 'OWNER',
  custom_role_id: null,
  store_scopes: grants,
  warehouse_scopes: grants,
  carrier_account_scopes: grants,
};

/** Reads succeed only through the transaction client; the root client refuses them. */
function harness(
  vault: CarrierVault,
  canService: (env: string) => boolean,
  lockAndAuthorizeActor = async () => ({ permSet: new Set(['iam:connect_observe_token']) })
) {
  const calls: string[] = [];
  const refuse = () => Promise.reject(new Error('read outside the transaction'));
  const tx = {
    $queryRaw: async () => [],
    user: { findFirst: async () => (calls.push('grants'), owner) },
    carrierAccount: { findMany: async () => (calls.push('rows'), []) },
    carrierTestRequest: { findUnique: async () => null },
  };
  const db = {
    user: { findFirst: refuse },
    carrierAccount: { findMany: refuse },
    auditLog: { create: refuse },
    $transaction: async (
      fn: (client: typeof tx) => unknown,
      opts?: { isolationLevel?: string }
    ) => {
      calls.push(`tx:${opts?.isolationLevel}`);
      return fn(tx);
    },
  };
  const permissions = new Set(['iam:connect_observe_token']);
  const rbac = {
    getActorPermissions: async (_actor: unknown, client?: unknown) => {
      calls.push(client === tx ? 'permissions' : 'permissions outside the transaction');
      return [...permissions];
    },
    lockAndAuthorizeActor,
  };
  const service = new CarrierAccountsService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService,
    vault,
    new VerificationQueue(canService)
  );
  return { service, calls };
}

function rejectsWith(status: number, code: string) {
  return (err: unknown) =>
    err instanceof CanonicalApiException && err.getStatus() === status && err.code === code;
}

test('AC-CAR-02-02 list reads permissions, grants and rows on one RepeatableRead snapshot', async () => {
  const { service, calls } = harness(new CarrierVault(), () => true);
  assert.deepEqual(await service.list(actor, { page: 1, page_size: 50 }), []);
  assert.deepEqual(calls, ['tx:RepeatableRead', 'permissions', 'grants', 'rows']);
});

test('AC-CAR-02-05 default providers without a vault key answer CARRIER_VERIFICATION_UNAVAILABLE', async () => {
  const providers = Reflect.getMetadata('providers', CarrierAccountsModule) as Array<{
    provide?: unknown;
    useFactory?: (...deps: never[]) => unknown;
  }>;
  const saved = process.env.CARRIER_VAULT_KEY;
  delete process.env.CARRIER_VAULT_KEY;
  try {
    const vault = providers.find((p) => p.provide === CarrierVault)!.useFactory!() as CarrierVault;
    // FEAT-CAR-04 A2: a configured probe alone does not open connect; the vault key is needed too.
    const probe = { canProbe: () => true, probe: () => Promise.reject(new Error('no network')) };
    const consumer = new ConnectQueueConsumer(
      {} as PrismaService,
      vault,
      probe,
      {} as CapabilityRegistry
    );
    const factory = providers.find((p) => p.provide === CAN_SERVICE_TEST)!.useFactory!;
    const canService = (factory as (c: ConnectQueueConsumer) => (env: string) => boolean)(consumer);
    const { service } = harness(vault, canService);
    const body = {
      carrier_code: 'GHN',
      alias: 'Kho chính',
      permission_profile: 'OBSERVE',
      environment: 'sandbox',
      scope: { shop_id: actor.merchantId, warehouse_id: null },
      external_account_ref: '12345',
      credential: { token: 'synthetic-token-value' },
    };
    const connect = service.connect(actor, body, randomUUID(), randomUUID());
    await assert.rejects(connect, rejectsWith(503, 'CARRIER_VERIFICATION_UNAVAILABLE'));
  } finally {
    if (saved !== undefined) process.env.CARRIER_VAULT_KEY = saved;
  }
});

test('AC-CAR-02-07 (D11) an older client without the new fields gets 400 listing all of them', async () => {
  const { service } = harness(new CarrierVault(), () => true);
  const old = {
    carrier_code: 'GHN',
    alias: 'Kho chính',
    permission_profile: 'OBSERVE',
    credential: { token: 'synthetic-token-value' },
  };
  await assert.rejects(service.connect(actor, old, undefined, randomUUID()), (err) => {
    assert.ok(rejectsWith(400, 'VALIDATION_ERROR')(err));
    const fields = (err as CanonicalApiException).fields?.map((f) => f.field);
    assert.deepEqual(fields, ['Idempotency-Key', 'environment', 'scope', 'external_account_ref']);
    return true;
  });
});

test('AC-RBAC-01-F1-04 a failed authorization read is not reported as an unknown outcome', async () => {
  const { service } = harness(
    new CarrierVault(),
    () => true,
    async () => {
      throw new TypeError('unexpected row shape');
    }
  );
  const body = {
    carrier_code: 'GHN',
    alias: 'Kho chính',
    permission_profile: 'OBSERVE',
    environment: 'sandbox',
    scope: { shop_id: actor.merchantId, warehouse_id: null },
    external_account_ref: '12345',
    credential: { token: 'synthetic-token-value' },
  };
  await assert.rejects(service.connect(actor, body, randomUUID(), randomUUID()), (err) => {
    assert.ok(rejectsWith(500, 'INTERNAL_ERROR')(err));
    const e = err as CanonicalApiException;
    assert.equal(e.retryable, false);
    assert.equal(e.next_action, undefined);
    assert.ok(!e.message.includes('Idempotency-Key'));
    return true;
  });
});
