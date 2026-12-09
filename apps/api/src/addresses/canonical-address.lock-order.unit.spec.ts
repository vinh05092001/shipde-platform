import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { OnboardingService } from '../onboarding/onboarding.service';
import { OrdersCreateService } from '../orders/orders.create.service';
import type { OrdersReadService } from '../orders/orders.read.service';
import { OrdersValidateService } from '../orders/orders.validate.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { WarehousesService } from '../warehouses/warehouses.service';
import { AddressReferenceStore } from './reference-store';

/**
 * FEAT-ADR-01 A2 review round 3 (D12.2): every write that stores canonical codes holds and reads
 * the active reference version on its own transaction AFTER all its other locks. A version
 * activated while the write waited must give REFERENCE_CHANGED, never store the old codes.
 */

const M = '0b6f6a3e-5d1c-4f43-9a52-7c1e2d3f4a01';
const W = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const V1 = { id: 'ver-1', label: 'v2.1.0+aaaaaaaaaaaa' };
const V2 = { id: 'ver-2', label: 'v2.2.0+bbbbbbbbbbbb' };
const UNITS = [
  { code: '79', level: 'PROVINCE', unit_type: 'Thành phố', name: 'Hồ Chí Minh', aliases: ['hcm'] },
  { code: '26740', level: 'WARD', unit_type: 'Phường', name: 'Bến Nghé', parent_code: '79' },
].map((unit) => ({ parent_code: null, aliases: [], ...unit }));
const V1_CHOICE = {
  reference_version: V1.label,
  province_code: '79',
  district_code: null,
  ward_code: '26740',
};
const owner = { userId: 'u1', merchantId: M, sessionId: 's1', role: 'OWNER' } as ActorContext;

type Log = string[];

/**
 * A database whose transaction client and root client log every query. `activateOn` names the
 * lock during whose wait another transaction activates V2 (the round 3 repro), and `serializeOnce`
 * makes the first reference hold fail as REPEATABLE READ does after such an activation.
 */
function database(activateOn?: string, serializeOnce = false) {
  const log: Log = [];
  let active = V1;
  let failHold = serializeOnce;
  const reference = (who: string) => ({
    addressReferenceVersion: {
      findFirst: async () => {
        log.push(`${who}:reference-read`);
        return active;
      },
    },
    addressReferenceUnit: { findMany: async () => UNITS },
  });
  const lock = (name: string) => {
    log.push(`tx:${name}`);
    if (name === activateOn) active = V2;
  };
  const created: Record<string, unknown>[] = [];
  const pickup = { city: 'HCM', district: 'Quận 1', ward: 'Bến Nghé' };
  const write =
    (row: object) =>
    async ({ data }: { data: Record<string, unknown> }) => {
      log.push('tx:write');
      created.push(data);
      return { ...row, ...data };
    };
  const tx = {
    ...reference('tx'),
    $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      const text = sql.join('?');
      if (text.includes('pg_advisory_xact_lock')) lock('merchant-lock');
      else if (text.includes('onboarding_states')) lock('onboarding-lock');
      else if (text.includes('FROM warehouses') && text.includes('FOR UPDATE')) {
        lock('row-lock');
        return [pickup];
      } else if (text.includes('address_reference_versions') && text.includes('FOR SHARE')) {
        log.push('tx:reference-hold');
        if (failHold) {
          failHold = false;
          active = V2;
          throw Object.assign(new Error('could not serialize access due to concurrent update'), {
            code: '40001',
          });
        }
        const held = [V1, V2].find((version) => version.id === values[0]); // by id (D15.3)
        return held ? [{ ...held, status: held === active ? 'ACTIVE' : 'INACTIVE' }] : [];
      } else log.push('tx:other-query');
      return [];
    },
    $executeRaw: async () => 0, // the hold's savepoint (D15.3 round 5)
    shopLimit: {
      findUnique: async ({ where }: { where: { merchant_id: string } }) => {
        assert.deepEqual(where, { merchant_id: M });
        return null; // The fixture's shop has no configured warehouse limit.
      },
    },
    warehouse: {
      count: async () => 1,
      findUnique: async () => null,
      findFirst: async () => ({ id: W }),
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
      create: write({ id: W }),
      update: write({ id: W, merchant_id: M, ...pickup }),
    },
    branch: { findFirst: async () => null, findMany: async () => [] },
    user: { findFirst: async () => ({ role: 'OWNER', warehouse_scopes: ['*'], store_scopes: [] }) },
    order: {
      findFirst: async () => null,
      create: write({ id: 'o1' }),
    },
    auditLog: { create: async () => ({}) },
  };
  const prisma = {
    ...reference('root'),
    user: tx.user,
    warehouse: {
      findUnique: async () => null,
      findFirst: async () => ({ id: W, merchant_id: M, code: 'WH-1', ...pickup }),
    },
    $transaction: async (run: (t: typeof tx) => unknown) => run(tx),
    extended: {
      order: { findFirst: async () => null },
      $transaction: async (run: (t: typeof tx) => unknown) => run(tx),
    },
  } as unknown as PrismaService;
  const rbac = {
    lockAndAuthorizeActor: async () => {
      lock('actor-lock');
      return { actorSnapshot: owner, permSet: new Set(['order:view_create']) };
    },
  } as unknown as RbacService;
  return { log, tx, prisma, rbac, created, store: new AddressReferenceStore(prisma) };
}

const warehouseDto = (canonical_address: unknown) =>
  ({
    name: 'Kho A',
    code: 'WH-A',
    contact_name: 'Kho',
    contact_phone: '0901234567',
    address_line: '1 Lê Lợi',
    city: 'HCM',
    district: 'Quận 1',
    ward: 'Bến Nghé',
    canonical_address,
  }) as never;

const orderBody = (canonical: unknown) => ({
  source_order_code: 'MAN-0001',
  warehouse_id: W,
  recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
  address: {
    line1: '12 Lê Lợi',
    province: 'HCM',
    district: 'Quận 1',
    ward: 'Bến Nghé',
    canonical,
  },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [{ weight_gram: 500, declared_value_vnd: 1 }],
  expected_cod_vnd: 0,
  fee_payer: 'SHOP',
  prohibited_goods_acknowledged: true,
});
const reads = { detail: async () => ({ data: { id: 'o1' } }) } as unknown as OrdersReadService;

/** The active id is read, then that row held, on the transaction, after `locks`, before any write. */
function assertOrder(log: Log, locks: string[], write = true) {
  assert.deepEqual(
    log.filter((entry) => entry !== 'tx:other-query'),
    [...locks.map((n) => `tx:${n}`), 'tx:reference-read', 'tx:reference-hold'].concat(
      write ? ['tx:write'] : []
    )
  );
}

function referenceChanged(field: string) {
  return (error: unknown) => {
    assert.ok(error instanceof CanonicalApiException);
    const body = error.getResponse() as { error: { fields: { field: string; code: string }[] } };
    assert.deepEqual(
      body.error.fields.map((f) => `${f.field}:${f.code}`),
      [`${field}:REFERENCE_CHANGED`]
    );
    return true;
  };
}

const createV1 = (db: ReturnType<typeof database>) =>
  new WarehousesService(db.prisma, db.store).createWarehouse(
    warehouseDto(V1_CHOICE),
    M,
    owner,
    'c1',
    '::1'
  );
const patchV1 = (db: ReturnType<typeof database>) =>
  new WarehousesService(db.prisma, db.store).updateWarehouse(
    W,
    { canonical_address: V1_CHOICE } as never,
    M,
    owner,
    'c2',
    '::1'
  );
const WAREHOUSE_CHANGED = referenceChanged('canonical_address.reference_version');

test('round 3 repro: V2 activated while a warehouse create waits for the merchant lock', async () => {
  const raced = database('merchant-lock');
  await assert.rejects(createV1(raced), WAREHOUSE_CHANGED);
  assert.equal(raced.created.length, 0);

  const db = database();
  await createV1(db);
  assertOrder(db.log, ['merchant-lock']);
  assert.equal(db.created[0]?.ward_code, '26740');
});

test('warehouse PATCH: merchant lock, row lock, then reference; a wait-time activation refuses', async () => {
  const db = database();
  await patchV1(db);
  assertOrder(db.log, ['merchant-lock', 'row-lock']);

  const raced = database('row-lock');
  await assert.rejects(patchV1(raced), WAREHOUSE_CHANGED);
  assert.equal(raced.created.length, 0);
});

test('onboarding warehouse create on the onboarding tx: merchant lock, then reference', async () => {
  const db = database('merchant-lock');
  const onboarding = new OnboardingService(db.prisma) as unknown as {
    warehouseService(tx: unknown): WarehousesService;
  };
  const warehouses = onboarding.warehouseService(db.tx);
  await assert.rejects(
    warehouses.createWarehouse(warehouseDto(V1_CHOICE), M, owner, 'c5', '::1'),
    WAREHOUSE_CHANGED
  );
  assert.deepEqual(db.log, ['tx:merchant-lock', 'tx:reference-read', 'tx:reference-hold']);
});

test('order create: actor lock, then reference on tx; a wait-time activation refuses', async () => {
  const db = database();
  await new OrdersCreateService(db.prisma, db.rbac, reads, db.store).create(
    owner,
    orderBody(V1_CHOICE),
    'key-0000000000000001',
    'c6'
  );
  assertOrder(db.log, ['actor-lock']);
  assert.equal(db.created[0]?.recipient_ward_code, '26740');

  const raced = database('actor-lock');
  await assert.rejects(
    new OrdersCreateService(raced.prisma, raced.rbac, reads, raced.store).create(
      owner,
      orderBody(V1_CHOICE),
      'key-0000000000000002',
      'c7'
    ),
    referenceChanged('address.canonical.reference_version')
  );
  assert.equal(raced.created.length, 0);
});

test('order create: a serialization failure on the hold retries on a fresh snapshot', async () => {
  const db = database(undefined, true);
  await assert.rejects(
    new OrdersCreateService(db.prisma, db.rbac, reads, db.store).create(
      owner,
      orderBody(V1_CHOICE),
      'key-0000000000000003',
      'c8'
    ),
    referenceChanged('address.canonical.reference_version')
  );
  assert.deepEqual(
    db.log.filter((entry) => entry !== 'tx:other-query'),
    [
      'tx:actor-lock',
      'tx:reference-read',
      'tx:reference-hold',
      'tx:actor-lock',
      'tx:reference-read',
      'tx:reference-hold',
    ]
  );
  assert.equal(db.created.length, 0);
});

test('order validate reports after the actor lock, reading the reference on tx', async () => {
  const db = database('actor-lock');
  const result = await new OrdersValidateService(db.prisma, db.rbac, db.store).validate(
    owner,
    orderBody(V1_CHOICE),
    'c9'
  );
  assertOrder(db.log, ['actor-lock'], false);
  assert.deepEqual(
    result.data.blocking.map((i) => `${i.field}:${i.code}`),
    ['address.canonical.reference_version:REFERENCE_CHANGED']
  );
});
