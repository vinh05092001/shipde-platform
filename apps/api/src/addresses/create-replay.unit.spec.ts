import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { OrdersCreateService } from '../orders/orders.create.service';
import type { OrdersReadService } from '../orders/orders.read.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { AddressReferenceStore } from './reference-store';

/**
 * FEAT-ADR-01 A2 review round 7 (D15.6): two identical creates share one Idempotency-Key. Both
 * first lookups miss; A commits with the V1 choice; V2 is activated (it waited for A's share lock);
 * only then does B take its snapshot. B's order already exists, so B gets the replay, never the
 * REFERENCE_CHANGED (or any other) refusal its own checks would give.
 */

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const VERSIONS = {
  'ver-1': { id: 'ver-1', label: 'v2.1.0+111111111111' },
  'ver-2': { id: 'ver-2', label: 'v2.2.0+222222222222' },
};
type VersionId = keyof typeof VERSIONS;
const units = (ward: string) => [
  {
    code: '79',
    level: 'PROVINCE',
    unit_type: 'Thành phố',
    name: 'Hồ Chí Minh',
    parent_code: null,
    aliases: ['hcm'],
  },
  {
    code: ward,
    level: 'WARD',
    unit_type: 'Phường',
    name: 'Bến Nghé',
    parent_code: '79',
    aliases: [],
  },
];
const UNITS: Record<VersionId, ReturnType<typeof units>> = {
  'ver-1': units('26740'),
  'ver-2': units('26750'),
};
const owner = { userId: 'u1', merchantId: 'm1', sessionId: 's1', role: 'OWNER' } as ActorContext;
const rbac = {
  lockAndAuthorizeActor: async () => ({
    actorSnapshot: owner,
    permSet: new Set(['order:view_create']),
  }),
} as unknown as RbacService;

type Order = { id: string; create_idempotency_key: string; create_request_hash: string };

/**
 * Committed state shared by both requests. Each transaction reads the snapshot taken when it
 * starts; `afterFirstMiss` runs once, right after a root-client key lookup that found nothing.
 */
function database() {
  const state = {
    active: 'ver-1' as VersionId,
    warehouseActive: true,
    orders: [] as Order[],
    /** Holds that abort with 40001; the last one runs `onLastAbort` first. */
    aborts: 0,
    onLastAbort: () => {},
  };
  const log: string[] = [];
  let afterFirstMiss: (() => Promise<void>) | null = null;
  const find = (orders: Order[], where: { create_idempotency_key: string }) =>
    orders.find((o) => o.create_idempotency_key === where.create_idempotency_key) ?? null;
  const db = {
    extended: {
      order: {
        findFirst: async ({ where }: { where: { create_idempotency_key: string } }) => {
          const found = find(state.orders, where);
          log.push(`root:lookup:${found ? 'hit' : 'miss'}`);
          const hook = afterFirstMiss;
          if (!found && hook) {
            afterFirstMiss = null;
            await hook();
          }
          return found;
        },
      },
      $transaction: async (run: (tx: unknown) => unknown) => {
        const snap = { ...state, orders: [...state.orders] };
        const pending: Order[] = [];
        const tx = {
          order: {
            findFirst: async ({ where }: { where: { create_idempotency_key: string } }) => {
              const found = find(snap.orders, where);
              log.push(`tx:lookup:${found ? 'hit' : 'miss'}`);
              return found;
            },
            create: async ({ data }: { data: Order }) => {
              if (find(state.orders, data)) throw new Error('unexpected duplicate in this fake');
              pending.push({ ...data, id: `o${state.orders.length + 1}` });
              return { id: pending[0]?.id };
            },
          },
          addressReferenceVersion: { findFirst: async () => ({ id: snap.active }) },
          addressReferenceUnit: {
            findMany: async ({ where }: { where: { version_id: VersionId } }) =>
              UNITS[where.version_id],
          },
          $queryRaw: async (_sql: TemplateStringsArray, id: VersionId) => {
            if (state.aborts > 0) {
              if (--state.aborts === 0) state.onLastAbort();
              throw Object.assign(new Error('could not serialize access'), { code: '40001' });
            }
            return [{ ...VERSIONS[id], status: 'ACTIVE' }];
          },
          $executeRaw: async () => 0,
          warehouse: {
            findFirst: async () => (snap.warehouseActive ? { id: W1 } : null),
            findMany: async () => [],
          },
          branch: { findFirst: async () => null, findMany: async () => [] },
          user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [] }) },
          auditLog: { create: async () => ({}) },
        };
        const result = await run(tx);
        state.orders.push(...pending);
        log.push(`commit:${pending.length}`);
        return result;
      },
    },
  } as unknown as PrismaService;
  const reads = {
    detail: async (_actor: unknown, id: string) => ({ data: { id } }),
  } as unknown as OrdersReadService;
  const service = () => new OrdersCreateService(db, rbac, reads, new AddressReferenceStore(db));
  return { state, log, service, setHook: (hook: () => Promise<void>) => (afterFirstMiss = hook) };
}

const body = (note: string | null = null) => ({
  source_order_code: 'MAN-0001',
  warehouse_id: W1,
  recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
  address: {
    line1: '12 Lê Lợi',
    province: 'HCM',
    district: 'Quận 1',
    ward: 'Bến Nghé',
    canonical: {
      reference_version: VERSIONS['ver-1'].label,
      province_code: '79',
      district_code: null,
      ward_code: '26740',
    },
  },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [{ weight_gram: 500, declared_value_vnd: 1 }],
  expected_cod_vnd: 0,
  fee_payer: 'SHOP',
  prohibited_goods_acknowledged: true,
  note,
});
const KEY = 'key-0000000000000007';

/** B's first lookup misses; A then creates and commits, and `between` changes shop state. */
async function interleave(
  bBody: unknown,
  between: (state: { active: VersionId; warehouseActive: boolean }) => void
) {
  const fake = database();
  let first: unknown;
  fake.setHook(async () => {
    first = await fake.service().create(owner, body(), KEY, 'cA');
    between(fake.state);
  });
  const second = fake.service().create(owner, bBody, KEY, 'cB');
  return { fake, second, first: () => first };
}

test('D15.6: same key, same body, V2 activated after A commits: B replays A, no REFERENCE_CHANGED', async () => {
  const { fake, second, first } = await interleave(body(), (s) => {
    s.active = 'ver-2';
  });
  assert.deepEqual(await second, { data: { id: 'o1' } });
  assert.deepEqual(first(), { data: { id: 'o1' } });
  assert.equal(fake.state.orders.length, 1);
  assert.deepEqual(fake.log, [
    'root:lookup:miss', // B
    'root:lookup:miss', // A
    'tx:lookup:miss', // A
    'commit:1', // A
    'tx:lookup:hit', // B, in its own snapshot, before any check
    'commit:0',
  ]);
});

test('D15.6: same key, other body: the key conflict, not the reference refusal', async () => {
  const { second } = await interleave(body('khác'), (s) => {
    s.active = 'ver-2';
  });
  await assert.rejects(second, (error: unknown) => {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.getStatus(), 409);
    const res = error.getResponse() as { error: { code: string } };
    assert.equal(res.error.code, 'IDEMPOTENCY_CONFLICT');
    return true;
  });
});

test('D15.6: same key, warehouse stopped after A commits: B still replays A', async () => {
  const { fake, second } = await interleave(body(), (s) => {
    s.warehouseActive = false;
  });
  assert.deepEqual(await second, { data: { id: 'o1' } });
  assert.equal(fake.state.orders.length, 1);
});

test('D15.6: without a same-key order the refusal still answers', async () => {
  const fake = database();
  fake.state.active = 'ver-2';
  await assert.rejects(fake.service().create(owner, body(), KEY, 'c1'), (error: unknown) => {
    assert.ok(error instanceof CanonicalApiException);
    const res = error.getResponse() as { error: { fields: { code: string }[] } };
    assert.equal(res.error.fields[0]?.code, 'REFERENCE_CHANGED');
    return true;
  });
  assert.equal(fake.state.orders.length, 0);
});

test('D15.6: a same-key order committed after the last snapshot still beats the retryable 503', async () => {
  const fake = database();
  const { create_request_hash } = await (async () => {
    // A's committed row, taken from a real create on a separate fake with the same key and body.
    const twin = database();
    await twin.service().create(owner, body(), KEY, 'cA');
    return twin.state.orders[0] as Order;
  })();
  fake.state.aborts = 3; // every snapshot attempt of B aborts on the reference hold
  fake.state.onLastAbort = () => {
    fake.state.orders.push({ id: 'o9', create_idempotency_key: KEY, create_request_hash });
  };
  assert.deepEqual(await fake.service().create(owner, body(), KEY, 'cB'), { data: { id: 'o9' } });
  assert.deepEqual(
    fake.log.filter((l) => l.startsWith('root')),
    ['root:lookup:miss', 'root:lookup:hit']
  );
});

test('round 8: a failing follow-up key lookup keeps the retryable 503, never a 500', async () => {
  const fake = database();
  fake.state.aborts = 3; // every snapshot attempt aborts, so the create refuses with the 503
  let calls = 0;
  const service = fake.service() as unknown as {
    db: { extended: { order: { findFirst: unknown } } };
  };
  const lookup = service.db.extended.order.findFirst as (args: unknown) => Promise<unknown>;
  service.db.extended.order.findFirst = async (args: unknown) => {
    calls += 1;
    if (calls > 1) throw Object.assign(new Error("Can't reach database server"), { code: 'P1001' });
    return lookup(args);
  };
  await assert.rejects(
    (service as unknown as OrdersCreateService).create(owner, body(), KEY, 'cB'),
    (error: unknown) => {
      assert.ok(error instanceof CanonicalApiException);
      assert.equal(error.getStatus(), 503);
      return true;
    }
  );
  assert.equal(calls, 2);
});

test('round 9: a different-body order found by the follow-up lookup still answers 409, not the refusal', async () => {
  const fake = database();
  fake.state.active = 'ver-2'; // B's own choice is refused (REFERENCE_CHANGED)
  let calls = 0;
  const service = fake.service() as unknown as {
    db: { extended: { order: { findFirst: (args: unknown) => Promise<unknown> } } };
  };
  const lookup = service.db.extended.order.findFirst;
  service.db.extended.order.findFirst = async (args: unknown) => {
    calls += 1;
    if (calls > 1) return { id: 'o7', create_request_hash: 'another-body' };
    return lookup(args);
  };
  await assert.rejects(
    (service as unknown as OrdersCreateService).create(owner, body(), KEY, 'cB'),
    (error: unknown) => {
      assert.ok(error instanceof CanonicalApiException);
      assert.equal(error.getStatus(), 409);
      const res = error.getResponse() as { error: { code: string } };
      assert.equal(res.error.code, 'IDEMPOTENCY_CONFLICT');
      return true;
    }
  );
});
