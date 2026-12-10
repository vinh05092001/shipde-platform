import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RbacService } from '../rbac/rbac.service';
import { DashboardService } from './dashboard.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const OTHER = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const HOUR = 3600 * 1000;
// 2026-12-03 08:00 in Ho Chi Minh City; today began at 2026-12-02T17:00Z.
const NOW = new Date('2026-12-03T01:00:00Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
const TODAY = at(-0.5);
const YESTERDAY = at(-15);
const ALL = ['order:view', 'shipment:track_exceptions', 'shipment:receive_return'];

type Row = Record<string, unknown>;

/** A small evaluator for the Prisma where operators these reads use; anything else fails loudly. */
function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Row[]).every((w) => matches(row, w));
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (key === 'NOT') return !matches(row, cond as Row);
    return field(row[key], cond);
  });
}

function field(value: unknown, cond: unknown): boolean {
  if (cond === null || typeof cond !== 'object') return value === cond;
  const c = cond as Row;
  if ('is' in c) return value != null && matches(value as Row, c.is as Row);
  if (value !== null && typeof value === 'object' && !(value instanceof Date))
    return matches(value as Row, c);
  const n = (v: unknown) => (v instanceof Date ? v.getTime() : Number(v));
  return Object.entries(c).every(([op, arg]) => {
    if (op === 'in') return (arg as unknown[]).includes(value);
    if (op === 'notIn') return !(arg as unknown[]).includes(value);
    if (op === 'not') return arg === null ? value !== null : value !== arg;
    if (value == null) return false;
    if (op === 'gt') return n(value) > n(arg);
    if (op === 'gte') return n(value) >= n(arg);
    if (op === 'lte') return n(value) <= n(arg);
    throw new Error(`unsupported operator ${op}`);
  });
}

const ship = (id: string, merchant_id: string, warehouse_id: string | null, status: string) => ({
  id,
  merchant_id,
  warehouse_id,
  branch_id: null,
  current_status: status,
  return_record: null as Row | null,
});
const SHIPMENTS = [
  ship('s1', SHOP, WH_A, 'RETURNING'),
  ship('s2', SHOP, 'HN-01', 'RETURNED'), // WH_A by its code
  ship('s3', SHOP, WH_A, 'RETURNED'),
  ship('s4', SHOP, WH_B, 'RETURNING'),
  ship('s5', SHOP, null, 'RETURNING'),
  ship('s6', SHOP, WH_A, 'IN_TRANSIT'),
  ship('s7', SHOP, WH_B, 'RETURNED'),
  ship('s8', OTHER, WH_A, 'RETURNING'),
];
const byId = (id: string) => SHIPMENTS.find((s) => s.id === id)!;
const RECORDS = [
  { merchant_id: SHOP, received_at: null, shipment: byId('s2') },
  { merchant_id: SHOP, received_at: TODAY, shipment: byId('s3') },
  { merchant_id: SHOP, received_at: YESTERDAY, shipment: byId('s6') },
  { merchant_id: SHOP, received_at: TODAY, shipment: byId('s7') },
  { merchant_id: OTHER, received_at: TODAY, shipment: byId('s8') },
];
for (const r of RECORDS) r.shipment.return_record = r;

const kase = (
  merchant_id: string,
  warehouse_id: string | null,
  status: string,
  deadline: number,
  created_at: Date,
  shipmentShop = merchant_id
) => ({
  merchant_id,
  warehouse_id,
  branch_id: null,
  status,
  deadline_at: at(deadline),
  created_at,
  shipment: { merchant_id: shipmentShop },
});
const CASES = [
  kase(SHOP, WH_A, 'OPEN', -1, TODAY), // overdue
  kase(SHOP, 'HN-01', 'ASSIGNED', 2, at(-72)), // due soon
  kase(SHOP, WH_A, 'CONTACTING', 4, YESTERDAY), // due soon, at the 4-hour boundary
  kase(SHOP, WH_A, 'WAITING_CUSTOMER', 5, TODAY), // on track
  kase(SHOP, WH_A, 'RESCUED', -5, TODAY), // closed: opened today only
  kase(SHOP, WH_B, 'OPEN', 0, TODAY), // overdue at the clock itself
  kase(SHOP, null, 'OPEN', 24, at(-48)), // no origin: tenant-wide only
  kase(SHOP, WH_A, 'OPEN', -1, TODAY, OTHER), // joined shipment of another shop: never
  kase(OTHER, WH_A, 'OPEN', -1, TODAY),
];

function fixture(opts: { role?: string; permissions?: string[] } = {}) {
  const reads: Record<string, Row[]> = { exceptionCase: [], shipment: [], returnRecord: [] };
  const counter = (name: string, rows: Row[]) => ({
    count: async ({ where }: { where: Row }) => {
      reads[name].push(where);
      return rows.filter((row) => matches(row, where)).length;
    },
  });
  const userRow = {
    role: opts.role ?? 'WAREHOUSE',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const places = [
    { id: WH_A, code: 'HN-01', merchant_id: SHOP },
    { id: WH_B, code: 'HCM-01', merchant_id: SHOP },
  ];
  const findMany = async ({ where }: { where: Row }) => places.filter((p) => matches(p, where));
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findFirst: async () => userRow, findUnique: async () => userRow },
    role: {
      findFirst: async () => ({
        permissions: (opts.permissions ?? ALL).map((code) => ({ permission: { code } })),
      }),
    },
    warehouse: { findMany },
    branch: { findMany },
    order: { count: async () => 0, groupBy: async () => [] },
    exceptionCase: counter('exceptionCase', CASES),
    shipment: counter('shipment', SHIPMENTS),
    returnRecord: counter('returnRecord', RECORDS),
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const service = new DashboardService(db as never, new RbacService(db as never));
  const actor = { userId: USER, merchantId: SHOP, role: userRow.role, sessionId: 's1' };
  return { read: () => service.read(actor), reads };
}

function assertShopPinned(reads: Record<string, Row[]>) {
  for (const where of reads.exceptionCase)
    assert.deepEqual((where.AND as Row[])[0], {
      merchant_id: SHOP,
      shipment: { merchant_id: SHOP },
    });
  for (const where of reads.shipment)
    assert.deepEqual((where.AND as Row[])[0], { merchant_id: SHOP });
  for (const where of reads.returnRecord) {
    assert.equal(where.merchant_id, SHOP);
    assert.deepEqual(((where.shipment as Row).AND as Row[])[0], { merchant_id: SHOP });
  }
}

test('AC-DASH-01-04 the Owner sees every open, overdue and due-soon case and every return', async () => {
  const f = fixture({ role: 'OWNER' });
  const { view } = await f.read();
  assert.equal(view.scope, 'SHOP');
  assert.deepEqual(view.exceptions, { open: 6, overdue: 2, due_soon: 2, opened_today: 4 });
  assert.deepEqual(view.returns, { expected: 4, received_today: 2 });
  assertShopPinned(f.reads);
});

test('AC-DASH-01-05 a warehouse grant counts only cases and returns the scope rule lets it see', async () => {
  const f = fixture();
  const { view } = await f.read();
  // WH_A by id and by its code HN-01; WH_B, no origin and the other shop are never counted.
  assert.equal(view.scope, 'GRANTED');
  assert.deepEqual(view.exceptions, { open: 4, overdue: 1, due_soon: 2, opened_today: 3 });
  assert.deepEqual(view.returns, { expected: 2, received_today: 1 });
  assertShopPinned(f.reads);
});

test('AC-DASH-01-06 without shipment:receive_return the returns section is null and unread', async () => {
  const f = fixture({ permissions: ['order:view', 'shipment:track_exceptions'] });
  const { view } = await f.read();
  assert.deepEqual(view.orders, {
    created_today: 0,
    created_last_7_days: 0,
    created_by_day: [0, 0, 0, 0, 0, 0, 0],
  });
  assert.deepEqual(view.exceptions, { open: 4, overdue: 1, due_soon: 2, opened_today: 3 });
  assert.equal(view.returns, null);
  assert.equal(f.reads.shipment.length + f.reads.returnRecord.length, 0);
});

test('AC-DASH-01-06 with order:view alone both sections are null and neither table is read', async () => {
  const f = fixture({ permissions: ['order:view'] });
  const { view } = await f.read();
  assert.equal(view.exceptions, null);
  assert.equal(view.returns, null);
  const n = f.reads.exceptionCase.length + f.reads.shipment.length + f.reads.returnRecord.length;
  assert.equal(n, 0);
});
