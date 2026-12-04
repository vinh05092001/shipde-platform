import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { inScopeSnapshot } from '../orders/order-scope';
import { OrdersValidateService } from '../orders/orders.validate.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { warehouseCodesOnCreate } from '../warehouses/warehouse-canonical';
import { activeReference, referenceUnavailable } from './canonical-address';
import { ACTIVATION_ATTEMPTS, activateReferenceVersion } from './reference-import';
import {
  SEED_REFERENCE,
  type AddressReferenceStore,
  type ReferenceHolder,
  type ReferenceWriter,
} from './reference-store';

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

/**
 * Round 6 (D12.8): order create and validate rethrow a reference-read abort so inScopeSnapshot
 * retries; once its attempts are used up the answer is the retryable 503, never a raw 500.
 */
function validateService(held: ReferenceHolder['held']) {
  let runs = 0;
  const tx = {
    warehouse: { findFirst: async () => ({ id: W1 }), findMany: async () => [] },
    branch: { findFirst: async () => null, findMany: async () => [] },
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [] }) },
    order: { findFirst: async () => null },
  };
  const db = {
    extended: {
      $transaction: async (run: (t: typeof tx) => unknown) => {
        runs++;
        return run(tx);
      },
    },
  } as unknown as PrismaService;
  const owner = { userId: 'u1', merchantId: 'm1', sessionId: 's1', role: 'OWNER' } as ActorContext;
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: owner,
      permSet: new Set(['order:view_create']),
    }),
  } as unknown as RbacService;
  const reference = { held } as unknown as AddressReferenceStore;
  return { svc: new OrdersValidateService(db, rbac, reference), owner, runs: () => runs };
}

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const order = {
  source_order_code: 'MAN-0001',
  warehouse_id: W1,
  recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
  address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward: 'Bến Nghé' },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [{ weight_gram: 500, length_cm: 10, width_cm: 20, height_cm: 5, declared_value_vnd: 1 }],
  expected_cod_vnd: 300000,
  fee_payer: 'RECIPIENT',
  prohibited_goods_acknowledged: true,
};

/** Runs `error` through the /orders filter and returns the status and `error` body sent. */
function filtered(error: unknown) {
  const sent: { status?: number; body?: { error: { code: string; retryable: boolean } } } = {};
  const res = {
    setHeader: () => res,
    status: (status: number) => {
      sent.status = status;
      return res;
    },
    end: (body: string) => {
      sent.body = JSON.parse(body);
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId: 'c1' }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  const log = console.error;
  console.error = () => {};
  try {
    new OrderErrorFilter().catch(error, host);
  } finally {
    console.error = log;
  }
  return {
    status: sent.status,
    code: sent.body?.error.code,
    retryable: sent.body?.error.retryable,
  };
}

test('D12.8: three reference-read 40001 aborts on order validate end as the retryable 503', async () => {
  const { svc, owner, runs } = validateService(failing(serialization).held);
  const raised = await svc.validate(owner, order, 'c1').then(
    () => assert.fail('validate resolved'),
    (error: unknown) => error
  );
  assert.equal(runs(), 3);
  assert.ok(isRetryable503(raised));
  assert.deepEqual(filtered(raised), { status: 503, code: 'SERVICE_UNAVAILABLE', retryable: true });
});

test('D12.8: a reference abort that clears on retry still validates on a fresh snapshot', async () => {
  let calls = 0;
  const { svc, owner, runs } = validateService(async () => {
    if (++calls < 3) throw serialization();
    return SEED_REFERENCE;
  });
  const result = await svc.validate(owner, order, 'c1');
  assert.equal(runs(), 3);
  assert.equal(result.data.valid, true);
});

test('inScopeSnapshot: other errors map as before; callers without the mapping keep the raw error', async () => {
  const db = (error: () => Error) => {
    let runs = 0;
    const prisma = {
      extended: {
        $transaction: async () => {
          runs++;
          throw error();
        },
      },
    } as unknown as PrismaService;
    return { prisma, runs: () => runs };
  };
  const other = db(() => new Error('connection refused'));
  const raised = await inScopeSnapshot(other.prisma, async () => 0, referenceUnavailable).catch(
    (error: unknown) => error
  );
  assert.equal(other.runs(), 1);
  assert.match(String(raised), /connection refused/);
  assert.deepEqual(filtered(raised), { status: 500, code: 'INTERNAL_ERROR', retryable: true });
  const plain = db(serialization);
  await assert.rejects(
    inScopeSnapshot(plain.prisma, async () => 0),
    /could not serialize/
  );
  assert.equal(plain.runs(), 3);
});
