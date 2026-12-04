import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { SEED_REFERENCE, type AddressReferenceStore } from '../addresses/reference-store';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import type { PrismaService } from '../prisma/prisma.service';
import { createOrderInput } from './order-input';
import type { OrderScopes } from './order-scope';
import { phoneVariants, similarOrderExists } from './order-similar';
import { OrdersCreateService } from './orders.create.service';
import type { OrdersReadService } from './orders.read.service';
import { OrdersValidateService } from './orders.validate.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const VIEW = ['order:view_create', 'order:view'];

const valid = () => ({
  source_order_code: 'MAN-0001',
  warehouse_id: W1,
  recipient: { name: 'Nguyễn Văn A', phone: '0901 234 567' },
  address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward: 'Bến Nghé' },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [{ weight_gram: 500, length_cm: 10, width_cm: 20, height_cm: 5, declared_value_vnd: 1 }],
  expected_cod_vnd: 300000,
  fee_payer: 'RECIPIENT',
  prohibited_goods_acknowledged: true,
});

const fieldCodes = (error: unknown) => {
  assert.ok(error instanceof CanonicalApiException);
  assert.equal(error.getStatus(), 400);
  assert.equal(error.code, 'VALIDATION_ERROR');
  return (error.fields ?? []).map((f) => `${f.field}:${f.code}`).sort();
};

type Candidate = { branch_id: string | null; warehouse_id: string | null };
type Where = Record<string, unknown> & { id?: { in: string[] }; OR?: { id?: { in: string[] } }[] };
const scoped = (ids: string[]): OrderScopes => ({
  tenantWide: false,
  branches: { all: true, ids: [] },
  warehouses: { all: false, ids },
});

/** A reader over one shop: active warehouses W1 and W2; `found` are the orders a query returns. */
function reader(found: Candidate[]) {
  const queries: { where: Record<string, unknown>; take?: number; distinct?: string[] }[] = [];
  const rows = (where: Where) =>
    [W1, W2]
      .filter((id) => where.id?.in.includes(id) || where.OR?.some((c) => c.id?.in.includes(id)))
      .map((id) => ({ id, code: `code-${id.slice(0, 4)}` }));
  const tx = {
    order: {
      findMany: async (args: (typeof queries)[number]) => {
        queries.push(args);
        return found;
      },
      // The order-code lookup never matches; the tenant-wide similar lookup sees `found`.
      findFirst: async ({ where }: { where: Where }) =>
        where.order_code === undefined && found.length ? { id: 'o1' } : null,
    },
    warehouse: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        [W1, W2].includes(where.id) ? { id: where.id } : null,
      findMany: async ({ where }: { where: Where }) => rows(where),
    },
    branch: { findFirst: async () => null, findMany: async () => [] },
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [W1] }) },
  };
  return { tx, queries };
}

function services(found: Candidate[], perms: string[], role = 'OWNER') {
  const { tx } = reader(found);
  const db = {
    extended: {
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
      order: { findFirst: async () => null },
    },
  } as unknown as PrismaService;
  // FEAT-ADR-01 A2: the address check holds the active reference version.
  const reference = { held: async () => SEED_REFERENCE } as unknown as AddressReferenceStore;
  const actor = { userId: 'u1', merchantId: 'm1', sessionId: 's1', role } as ActorContext;
  const rbac = {
    lockAndAuthorizeActor: async () => ({ actorSnapshot: actor, permSet: new Set(perms) }),
  } as unknown as RbacService;
  return {
    actor,
    validate: new OrdersValidateService(db, rbac, reference),
    create: new OrdersCreateService(db, rbac, {} as OrdersReadService, reference),
  };
}

describe('FEAT-SRC-03 A2 create acknowledgement and similar orders', () => {
  it('AC-SRC-03-07: only the JSON value true acknowledges; parse errors carry the ack error', () => {
    for (const ack of [undefined, false, 'true', 1]) {
      const parsed = createOrderInput({ ...valid(), prohibited_goods_acknowledged: ack });
      assert.equal(parsed.acknowledged, false);
    }
    const { prohibited_goods_acknowledged: _ack, ...without } = valid();
    assert.throws(
      () => createOrderInput({ ...without, expected_cod_vnd: 1.5 }),
      (error) => {
        assert.deepEqual(fieldCodes(error), [
          'expected_cod_vnd:INVALID',
          'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
        ]);
        return true;
      }
    );
    const { input, acknowledged } = createOrderInput(valid());
    assert.equal(acknowledged, true);
    assert.equal(input.recipient.phone, '0901234567');
    assert.equal(Object.hasOwn(input, 'prohibited_goods_acknowledged'), false);
  });

  it('AC-SRC-03-07: create reports a missing warehouse together with the acknowledgement', async () => {
    const { create, actor } = services([], ['order:view_create']);
    const { prohibited_goods_acknowledged: _ack, ...without } = valid();
    const unknown = { ...without, warehouse_id: '1d8f6e5b-4c3d-4e2f-9a0b-2c3d4e5f6071' };
    const key = 'ack-retry-key-for-test';
    await assert.rejects(create.create(actor, unknown, key, 'c1'), (error) => {
      assert.deepEqual(fieldCodes(error), [
        'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
        'warehouse_id:NOT_FOUND',
      ]);
      return true;
    });
    await assert.rejects(create.create(actor, without, key, 'c2'), (error) => {
      assert.deepEqual(fieldCodes(error), [
        'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
      ]);
      return true;
    });
  });

  it('AC-SRC-03-08: the read scope narrows the query itself, with no row limit', async () => {
    assert.deepEqual(phoneVariants('0901234567'), ['0901234567', '+84901234567']);
    assert.deepEqual(phoneVariants('+84901234567'), ['+84901234567', '0901234567']);
    const now = Date.parse('2026-12-03T10:00:00Z');
    const match = { phone: '0901234567', cod_vnd: 300000 };
    const inScope = reader([{ branch_id: null, warehouse_id: W1 }]);
    assert.equal(
      await similarOrderExists(inScope.tx as never, 'm1', match, scoped([W1]), now),
      true
    );
    const [query] = inScope.queries;
    assert.equal(query.take, undefined);
    assert.deepEqual(query.distinct, ['branch_id', 'warehouse_id']);
    assert.deepEqual(query.where, {
      merchant_id: 'm1',
      created_at: { gte: new Date('2026-12-02T10:00:00Z') },
      cod_amount: 300000n,
      recipient_phone: { in: ['0901234567', '+84901234567'] },
      AND: [
        { OR: [{ warehouse_id: null }, { warehouse_id: { in: [W1, 'code-6f1c'] } }] },
        { OR: [{ branch_id: { not: null } }, { warehouse_id: { not: null } }] },
      ],
    });
    const outside = reader([{ branch_id: null, warehouse_id: W2 }]);
    assert.equal(
      await similarOrderExists(outside.tx as never, 'm1', match, scoped([W1]), now),
      false
    );
    const none = reader([{ branch_id: null, warehouse_id: W1 }]);
    assert.equal(await similarOrderExists(none.tx as never, 'm1', match, scoped([]), now), false);
    assert.deepEqual(none.queries[0].where.AND, [
      { OR: [{ warehouse_id: null }, { warehouse_id: { in: [] } }] },
      { OR: [{ branch_id: { not: null } }, { warehouse_id: { not: null } }] },
    ]);
  });

  it('AC-SRC-03-08: the warning needs order:view and pii:unmask, and a match in scope', async () => {
    const run = async (perms: string[], found: Candidate[], role = 'OWNER') => {
      const { validate, actor } = services(found, perms, role);
      return (await validate.validate(actor, valid(), 'c1')).data;
    };
    const unmasked = await run([...VIEW, 'pii:unmask'], [{ branch_id: null, warehouse_id: W1 }]);
    assert.equal(unmasked.valid, true);
    assert.deepEqual(unmasked.warnings, [
      {
        field: 'recipient.phone',
        code: 'POSSIBLE_DUPLICATE',
        message: 'Có đơn cùng số điện thoại người nhận và tiền COD trong 24 giờ qua',
      },
    ]);
    // A masked reader could otherwise confirm a stored phone number through the warning.
    assert.deepEqual((await run(VIEW, [{ branch_id: null, warehouse_id: W1 }])).warnings, []);
    assert.deepEqual((await run(['order:view_create', 'pii:unmask'], [])).warnings, []);
    // A scoped Ops user (warehouse W1 only) sees a W1 match but never a W2 one.
    const ops = [...VIEW, 'pii:unmask'];
    const w1 = await run(ops, [{ branch_id: null, warehouse_id: W1 }], 'OPS_CSKH');
    assert.equal(w1.warnings.length, 1);
    const w2 = await run(ops, [{ branch_id: null, warehouse_id: W2 }], 'OPS_CSKH');
    assert.deepEqual(w2.warnings, []);
  });
});
