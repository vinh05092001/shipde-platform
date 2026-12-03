import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { warehouseCodesOnCreate } from '../warehouses/warehouse-canonical';
import { activeReference } from './canonical-address';
import { ACTIVATION_ATTEMPTS, activateReferenceVersion } from './reference-import';
import type { ReferenceHolder, ReferenceWriter } from './reference-store';

/**
 * FEAT-ADR-01 A2 review round 5 (D15.3, D12.8): a deadlock or serialization failure while the
 * reference version is held is the retryable 503 on writes without a snapshot retry, stays raw for
 * the order snapshot retry, and an operator's activation that PostgreSQL aborts is run again.
 */
const deadlock = () =>
  Object.assign(new Error('deadlock detected'), { code: 'P2010', meta: { code: '40P01' } });
const serialization = () =>
  Object.assign(new Error('could not serialize access due to concurrent update'), {
    code: '40001',
  });
const failing = (error: () => Error): ReferenceHolder => ({
  held: async () => {
    throw error();
  },
});
const tx = {} as ReferenceWriter;

function isRetryable503(error: unknown) {
  assert.ok(error instanceof CanonicalApiException, String(error));
  assert.equal(error.getStatus(), 503);
  const body = error.getResponse() as { error: { code: string; retryable: boolean } };
  assert.equal(body.error.code, 'SERVICE_UNAVAILABLE');
  assert.equal(body.error.retryable, true);
  return true;
}

test('D12.8: a deadlock or 40001 on the hold is the retryable 503 without a snapshot retry', async () => {
  for (const error of [deadlock, serialization]) {
    await assert.rejects(activeReference(failing(error), tx), isRetryable503);
  }
});

test('D12.8: the warehouse save path answers a deadlock on the hold with the retryable 503', async () => {
  const dto = { city: 'HCM', district: 'Quận 1', ward: 'Bến Nghé' };
  await assert.rejects(warehouseCodesOnCreate(failing(deadlock), dto, null, tx), isRetryable503);
});

test('order paths keep the raw error so inScopeSnapshot retries on a fresh snapshot', async () => {
  for (const error of [deadlock, serialization]) {
    await assert.rejects(activeReference(failing(error), tx, 'snapshot'), (raised: unknown) => {
      assert.ok(!(raised instanceof CanonicalApiException));
      return true;
    });
  }
});

/** A root client whose activation transaction fails with `errors` before it succeeds. */
function activationDatabase(errors: (() => Error)[]) {
  let runs = 0;
  const statuses = new Map([
    ['ver-1', 'INACTIVE'],
    ['ver-2', 'ACTIVE'],
  ]);
  const client = {
    $executeRaw: async () => 0,
    addressReferenceVersion: {
      findUnique: async () => ({ id: 'ver-1', status: statuses.get('ver-1') }),
      updateMany: async () => ({ count: 1 }),
      update: async () => ({}),
    },
  };
  const prisma = {
    $transaction: async (run: (t: typeof client) => Promise<unknown>) => {
      runs++;
      const next = errors.shift();
      if (next) throw next();
      return run(client);
    },
  } as unknown as PrismaClient;
  return { prisma, runs: () => runs };
}

test('D15.3: an activation aborted as a deadlock runs again and succeeds', async () => {
  const db = activationDatabase([deadlock, serialization]);
  const result = await activateReferenceVersion(db.prisma, 'v1');
  assert.deepEqual(result, { versionId: 'ver-1', changed: true });
  assert.equal(db.runs(), 3);
});

test('D15.3: activation retries are bounded and other errors are not retried', async () => {
  const always = activationDatabase(
    Array.from({ length: ACTIVATION_ATTEMPTS + 1 }, () => deadlock)
  );
  await assert.rejects(activateReferenceVersion(always.prisma, 'v1'), /deadlock detected/);
  assert.equal(always.runs(), ACTIVATION_ATTEMPTS);
  const other = activationDatabase([() => new Error('connection refused')]);
  await assert.rejects(activateReferenceVersion(other.prisma, 'v1'), /connection refused/);
  assert.equal(other.runs(), 1);
});
