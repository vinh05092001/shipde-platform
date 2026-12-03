import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { components } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { parseIngestBatch } from '../orders/ingest-input';
import { OrdersCreateService } from '../orders/orders.create.service';
import type { OrdersReadService } from '../orders/orders.read.service';
import { OrdersValidateService } from '../orders/orders.validate.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { WarehousesService } from '../warehouses/warehouses.service';
import { AddressReferenceStore } from './reference-store';

/** FEAT-ADR-01 A2 review round 1: concurrency, connection use and the OMS contract. */

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const VERSION = { id: 'ver-1', label: 'v2.1.0+aaaaaaaaaaaa' };
const row = (
  code: string,
  level: string,
  unit_type: string,
  name: string,
  parent: string | null
) => ({
  code,
  level,
  unit_type,
  name,
  parent_code: parent,
  aliases: level === 'PROVINCE' ? ['hcm'] : [],
});
/** Two-tier release: "An Khánh" is both a ward and a commune, "Bến Nghé" is one ward. */
const UNITS = [
  row('79', 'PROVINCE', 'Thành phố', 'Hồ Chí Minh', null),
  row('26740', 'WARD', 'Phường', 'Bến Nghé', '79'),
  row('27001', 'WARD', 'Phường', 'An Khánh', '79'),
  row('27002', 'WARD', 'Xã', 'An Khánh', '79'),
];
const choice = (ward_code: string) => ({
  reference_version: VERSION.label,
  province_code: '79',
  district_code: null,
  ward_code,
});
const owner = { userId: 'u1', merchantId: 'm1', sessionId: 's1', role: 'OWNER' } as ActorContext;
const rbac = {
  lockAndAuthorizeActor: async () => ({
    actorSnapshot: owner,
    permSet: new Set(['order:view_create']),
  }),
} as unknown as RbacService;

/**
 * A pool with one connection: while an interactive transaction is open, any query on the root
 * client would wait for the connection the transaction holds, so the stub fails it at once.
 */
function onePool() {
  let open = false;
  const reference = (root: boolean) => {
    const guard = <T>(value: T) => {
      if (root && open) throw new Error('root client queried while a transaction holds the pool');
      return value;
    };
    return {
      addressReferenceVersion: { findFirst: async () => guard(VERSION) },
      addressReferenceUnit: { findMany: async () => guard(UNITS) },
    };
  };
  const created: Record<string, unknown>[] = [];
  const tx = {
    ...reference(false),
    // The reference hold (D15.3) locks VERSION by id; no other raw query returns rows here.
    $queryRaw: async (sql: TemplateStringsArray) =>
      sql.join('?').includes('address_reference_versions')
        ? [{ ...VERSION, status: 'ACTIVE' }]
        : [],
    $executeRaw: async () => 0, // the hold's savepoint
    warehouse: { findFirst: async () => ({ id: W1 }), findMany: async () => [] },
    branch: { findFirst: async () => null, findMany: async () => [] },
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [] }) },
    order: {
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: 'o1' };
      },
    },
    auditLog: { create: async () => ({}) },
  };
  const db = {
    ...reference(true),
    extended: {
      order: { findFirst: async () => null },
      $transaction: async (run: (t: typeof tx) => unknown) => {
        open = true;
        try {
          return await run(tx);
        } finally {
          open = false;
        }
      },
    },
  } as unknown as PrismaService;
  return { db, store: new AddressReferenceStore(db), created };
}

const order = (ward: string, canonical?: unknown) => ({
  source_order_code: 'MAN-0001',
  warehouse_id: W1,
  recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
  address: {
    line1: '12 Lê Lợi',
    province: 'HCM',
    district: 'Quận 1',
    ward,
    ...(canonical === undefined ? {} : { canonical }),
  },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [{ weight_gram: 500, declared_value_vnd: 1 }],
  expected_cod_vnd: 0,
  fee_payer: 'SHOP',
  prohibited_goods_acknowledged: true,
});

/** The create (and OMS) body: the order fields without the validation acknowledgement. */
function oms(canonical: unknown) {
  const { prohibited_goods_acknowledged: _ack, ...fields } = order('Bến Nghé', canonical);
  return fields;
}

test('D12.6/D12.8: create and validate read the reference on their own transaction', async () => {
  const pool = onePool();
  const reads = { detail: async () => ({ data: { id: 'o1' } }) } as unknown as OrdersReadService;
  const create = new OrdersCreateService(pool.db, rbac, reads, pool.store);
  await create.create(owner, oms(undefined), 'key-0000000000000001', 'c1');
  assert.equal(pool.created[0]?.recipient_ward_code, '26740');
  assert.equal(pool.created[0]?.recipient_address_reference, VERSION.label);

  const validate = new OrdersValidateService(pool.db, rbac, pool.store);
  const ambiguous = await validate.validate(owner, order('An Khánh'), 'c2');
  assert.deepEqual(
    ambiguous.data.blocking.map((i) => `${i.field}:${i.code}`),
    ['address.canonical:CONFIRMATION_REQUIRED']
  );
});

/** A warehouse read as "An Khánh" while a concurrent PATCH has since committed "Bến Nghé". */
function racedWarehouse() {
  const base = { id: W1, merchant_id: 'm1', code: 'WH-1', city: 'HCM', district: 'Quận 1' };
  const stale = { ...base, ward: 'An Khánh', address_reference: null, province_code: null };
  const current = { ...base, ward: 'Bến Nghé' };
  const updates: Record<string, unknown>[] = [];
  const tx = {
    addressReferenceVersion: { findFirst: async () => VERSION },
    addressReferenceUnit: { findMany: async () => UNITS },
    $queryRaw: async (sql: TemplateStringsArray) =>
      sql.join('?').includes('address_reference_versions')
        ? [{ ...VERSION, status: 'ACTIVE' }]
        : [{ city: current.city, district: current.district, ward: current.ward }],
    $executeRaw: async () => 0,
    warehouse: {
      update: async ({ data }: { data: Record<string, unknown> }) => {
        updates.push(data);
        return { ...current, ...data };
      },
      updateMany: async () => ({ count: 0 }),
    },
    auditLog: { create: async () => ({}) },
  };
  const prisma = {
    addressReferenceVersion: tx.addressReferenceVersion,
    addressReferenceUnit: tx.addressReferenceUnit,
    user: { findFirst: async () => ({ role: 'OWNER', warehouse_scopes: ['*'] }) },
    warehouse: { findFirst: async () => stale },
    $transaction: async (run: (t: typeof tx) => unknown) => run(tx),
  } as unknown as PrismaService;
  return { service: new WarehousesService(prisma), updates };
}

test('D12.2/D12.7: a warehouse choice is checked against the text under the row lock', async () => {
  const { service, updates } = racedWarehouse();
  const patch = (dto: object) =>
    service.updateWarehouse(W1, dto as never, 'm1', owner, 'c3', '127.0.0.1');
  // Confirming "An Khánh" while the row now says "Bến Nghé" must never store An Khánh's codes.
  await assert.rejects(patch({ canonical_address: choice('27002') }), (error: unknown) => {
    assert.ok(error instanceof CanonicalApiException);
    const body = error.getResponse() as { error: { fields: { field: string; code: string }[] } };
    assert.deepEqual(
      body.error.fields.map((f) => `${f.field}:${f.code}`),
      ['canonical_address:NOT_A_CANDIDATE']
    );
    return true;
  });
  assert.equal(updates.length, 0);
  // Another field saved without a choice: the locked text, not the stale read, decides the codes.
  await patch({ district: 'Quận 1 ' });
  assert.equal(updates[0]?.ward_code, undefined);
  await patch({ city: 'Hồ Chí Minh' });
  assert.equal(updates[1]?.ward_code, '26740');
});

test('D12.5: an OMS row carrying address.canonical is refused, even as null', () => {
  const rows = (canonical: unknown) =>
    parseIngestBatch({
      source_system: 'PANCAKE',
      orders: [{ external_order_id: 'P-1', order: oms(canonical) }],
    }).rows.map((r) =>
      'error' in r && r.error ? r.error.fields.map((f) => `${f.field}:${f.code}`) : []
    );
  const refused = ['orders[0].order.address.canonical:UNKNOWN_FIELD'];
  assert.deepEqual(rows(null), [refused]);
  assert.deepEqual(rows(choice('26740')), [refused]);
  assert.deepEqual(rows(undefined), [[]]);
  // The contract agrees: the row's order type has no canonical key.
  type RowAddress = components['schemas']['OrderIngestionRowInput']['order']['address'];
  const closed: 'canonical' extends keyof RowAddress ? false : true = true;
  assert.equal(closed, true);
});
