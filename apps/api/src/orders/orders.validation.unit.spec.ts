import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { SEED_REFERENCE, type AddressReferenceStore } from '../addresses/reference-store';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import type { PrismaService } from '../prisma/prisma.service';
import { localChecks, validationResult } from './order-validation';
import { OrdersValidateService } from './orders.validate.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const PHONE = '0901234567';

const valid = () => ({
  source_order_code: 'MAN-0001',
  warehouse_id: W1,
  recipient: { name: 'Nguyễn Văn A', phone: PHONE },
  address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward: 'Bến Nghé' },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [{ weight_gram: 500, length_cm: 10, width_cm: 20, height_cm: 5, declared_value_vnd: 1 }],
  expected_cod_vnd: 300000,
  fee_payer: 'RECIPIENT',
  prohibited_goods_acknowledged: true,
});

const codes = (list: { field: string; code: string }[]) => list.map((i) => `${i.field}:${i.code}`);

/** A transaction stub over one shop: an active warehouse W1 and the order codes already taken. */
function service(taken: string[], perms = ['order:view_create']) {
  const reads: string[] = [];
  const tx = {
    warehouse: {
      findFirst: async ({ where }: { where: { id: string } }) => {
        reads.push('warehouse');
        return where.id === W1 ? { id: W1 } : null;
      },
      findMany: async () => [],
    },
    branch: { findFirst: async () => null, findMany: async () => [] },
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [] }) },
    // FEAT-ADR-01 A2: the address check holds the active reference version first.
    $queryRaw: async () => [],
    order: {
      findFirst: async ({ where }: { where: { order_code: string } }) => {
        reads.push('order');
        return taken.includes(where.order_code) ? { id: 'o1' } : null;
      },
    },
  };
  const db = {
    extended: { $transaction: async (run: (t: typeof tx) => unknown) => run(tx) },
  } as unknown as PrismaService;
  const owner = { userId: 'u1', merchantId: 'm1', sessionId: 's1', role: 'OWNER' } as ActorContext;
  const rbac = {
    lockAndAuthorizeActor: async () => ({ actorSnapshot: owner, permSet: new Set(perms) }),
  } as unknown as RbacService;
  // FEAT-ADR-01 A2: the address check runs against the A1 seed here.
  const reference = { held: async () => SEED_REFERENCE } as unknown as AddressReferenceStore;
  return { svc: new OrdersValidateService(db, rbac, reference), owner, reads };
}

describe('FEAT-SRC-03 order validation', () => {
  it('AC-SRC-03-01: missing and invalid values block, by field name only', () => {
    const { recipient, ...rest } = valid();
    const body = { ...rest, recipient: { name: recipient.name }, expected_cod_vnd: 1.5 };
    const { blocking, valid: ok } = validationResult(localChecks(body).blocking, []);
    assert.equal(ok, false);
    assert.deepEqual(codes(blocking), ['expected_cod_vnd:INVALID', 'recipient.phone:REQUIRED']);
    const empty = validationResult(localChecks({}).blocking, []);
    assert.ok(codes(empty.blocking).includes('warehouse_id:REQUIRED'));
    assert.ok(
      codes(empty.blocking).includes('prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED')
    );
    // A wrong value is reported, never repeated back.
    const wrong = localChecks({ ...valid(), recipient: { name: 'A', phone: 'x9-secret' } });
    assert.equal(JSON.stringify(validationResult(wrong.blocking, [])).includes('secret'), false);
  });

  it('AC-SRC-03-02: only the JSON value true acknowledges prohibited goods', () => {
    for (const ack of [undefined, false, 'true', 1]) {
      const body = { ...valid(), prohibited_goods_acknowledged: ack };
      assert.deepEqual(codes(localChecks(body).blocking), [
        'prohibited_goods_acknowledged:PROHIBITED_GOODS_ACK_REQUIRED',
      ]);
    }
    const ok = localChecks(valid());
    assert.deepEqual([ok.blocking, ok.warnings], [[], []]);
  });

  it('AC-SRC-03-04: missing dimensions warn without blocking; output is deterministic', () => {
    const body = { ...valid(), parcels: [{ weight_gram: 500, declared_value_vnd: 1 }] };
    const first = localChecks(body);
    const result = validationResult(first.blocking, first.warnings);
    assert.equal(result.valid, true);
    assert.deepEqual(codes(result.warnings), ['parcels[0]:DIMENSIONS_MISSING']);
    const a = validationResult([...first.blocking, ...localChecks({}).blocking], []);
    const b = validationResult([...localChecks({}).blocking].reverse(), []);
    assert.deepEqual(a, b);
  });

  it('AC-SRC-03-03: a taken order code blocks; the lookup needs a writable origin', async () => {
    const { svc, owner, reads } = service(['MAN-0001']);
    const dup = await svc.validate(owner, valid(), 'c1');
    assert.deepEqual(codes(dup.data.blocking), ['source_order_code:DUPLICATE_ORDER_CODE']);
    assert.deepEqual(dup.meta, { correlation_id: 'c1' });
    const fresh = await svc.validate(owner, { ...valid(), source_order_code: 'MAN-0002' }, 'c2');
    assert.equal(fresh.data.valid, true);
    reads.length = 0;
    const other = { ...valid(), warehouse_id: '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60' };
    const missing = await svc.validate(owner, other, 'c3');
    assert.deepEqual(codes(missing.data.blocking), ['warehouse_id:NOT_FOUND']);
    assert.deepEqual(reads, ['warehouse']);
  });

  it('AC-SRC-03-05: without order:view_create the validation is refused', async () => {
    const { svc, owner } = service([], ['order:view']);
    await assert.rejects(
      svc.validate(owner, valid(), 'c1'),
      (error) => error instanceof CanonicalApiException && error.getStatus() === 403
    );
  });
});
