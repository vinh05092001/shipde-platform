import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import type { PrismaService } from '../prisma/prisma.service';
import { createOrderInput } from './order-input';
import type { OrderScopes } from './order-scope';
import { phoneVariants, similarOrderExists } from './order-similar';
import { OrdersValidateService } from './orders.validate.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';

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

function rejected(body: unknown): string[] {
  try {
    createOrderInput(body);
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.getStatus(), 400);
    assert.equal(error.code, 'VALIDATION_ERROR');
    return (error.fields ?? []).map((f) => `${f.field}:${f.code}`).sort();
  }
  return assert.fail('expected VALIDATION_ERROR');
}

type Candidate = { branch_id: string | null; warehouse_id: string | null };
const scoped = (ids: string[]): OrderScopes => ({
  tenantWide: false,
  branches: { all: true, ids: [] },
  warehouses: { all: false, ids },
});

/** A reader over one shop: warehouses W1 and W2 exist; `found` are the orders the query returns. */
function reader(found: Candidate[]) {
  const queries: unknown[] = [];
  const tx = {
    order: {
      findMany: async (args: unknown) => {
        queries.push(args);
        return found;
      },
      findFirst: async () => null,
    },
    warehouse: {
      findFirst: async ({ where }: { where: { id: string } }) => ({ id: where.id }),
      findMany: async ({ where }: { where: { OR: { id?: { in: string[] } }[] } }) =>
        [W1, W2]
          .filter((id) => where.OR.some((c) => c.id?.in.includes(id)))
          .map((id) => ({ id, code: id })),
    },
    branch: { findFirst: async () => null, findMany: async () => [] },
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [] }) },
  };
  return { tx, queries };
}

describe('FEAT-SRC-03 A2 create acknowledgement and similar orders', () => {
  it('AC-SRC-03-07: create refuses a body without the JSON value true, with every other error', () => {
    for (const ack of [undefined, false, 'true', 1]) {
      assert.deepEqual(rejected({ ...valid(), prohibited_goods_acknowledged: ack }), [
        'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
      ]);
    }
    const { prohibited_goods_acknowledged: _ack, ...without } = valid();
    assert.deepEqual(rejected({ ...without, expected_cod_vnd: 1.5 }), [
      'expected_cod_vnd:INVALID',
      'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
    ]);
    const parsed = createOrderInput(valid());
    assert.equal(parsed.recipient.phone, '0901234567');
    assert.equal(Object.hasOwn(parsed, 'prohibited_goods_acknowledged'), false);
  });

  it('AC-SRC-03-08: same phone (either prefix) and COD in 24 hours matches only in scope', async () => {
    assert.deepEqual(phoneVariants('0901234567'), ['0901234567', '+84901234567']);
    assert.deepEqual(phoneVariants('+84901234567'), ['+84901234567', '0901234567']);
    const now = Date.parse('2026-12-03T10:00:00Z');
    const match = { phone: '0901234567', cod_vnd: 300000 };
    const inScope = reader([{ branch_id: null, warehouse_id: W1 }]);
    assert.equal(
      await similarOrderExists(inScope.tx as never, 'm1', match, scoped([W1]), now),
      true
    );
    const [query] = inScope.queries as { where: Record<string, unknown> }[];
    assert.deepEqual(query.where, {
      merchant_id: 'm1',
      created_at: { gte: new Date('2026-12-02T10:00:00Z') },
      cod_amount: 300000n,
      recipient_phone: { in: ['0901234567', '+84901234567'] },
    });
    const outside = reader([{ branch_id: null, warehouse_id: W2 }]);
    assert.equal(
      await similarOrderExists(outside.tx as never, 'm1', match, scoped([W1]), now),
      false
    );
    const originless = reader([{ branch_id: null, warehouse_id: null }]);
    assert.equal(
      await similarOrderExists(originless.tx as never, 'm1', match, scoped([W1]), now),
      false
    );
  });

  it('AC-SRC-03-08: validate warns POSSIBLE_DUPLICATE only for a caller who may read orders', async () => {
    const run = async (perms: string[]) => {
      const { tx } = reader([{ branch_id: null, warehouse_id: W1 }]);
      const db = {
        extended: { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) },
      } as unknown as PrismaService;
      const owner = { userId: 'u1', merchantId: 'm1', sessionId: 's1', role: 'OWNER' };
      const rbac = {
        lockAndAuthorizeActor: async () => ({ actorSnapshot: owner, permSet: new Set(perms) }),
      } as unknown as RbacService;
      const result = await new OrdersValidateService(db, rbac).validate(
        owner as ActorContext,
        valid(),
        'c1'
      );
      return result.data;
    };
    const reader_ = await run(['order:view_create', 'order:view']);
    assert.equal(reader_.valid, true);
    assert.deepEqual(reader_.warnings, [
      {
        field: 'recipient.phone',
        code: 'POSSIBLE_DUPLICATE',
        message: 'Có đơn cùng số điện thoại người nhận và tiền COD trong 24 giờ qua',
      },
    ]);
    assert.deepEqual((await run(['order:view_create'])).warnings, []);
  });
});
