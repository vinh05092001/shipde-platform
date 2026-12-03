import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { ledgerQuery } from './cod-ledger-input';
import { ledgerEntry, ledgerState, vnd, type StatementCod } from './cod-ledger-view';
import { CodLedgerFilter } from './cod-ledger.filter';
import { shipmentScope } from './cod-scope';

const shipment = {
  id: 's-1',
  tracking_code: 'GHN123',
  order_code: 'ORD-1',
  carrier_code: 'GHN',
  cod_amount: 250_000n,
  delivered_at: new Date('2026-12-01T03:00:00Z'),
};
const row = (statement_id: string, cod_vnd: bigint, shipment_id = 's-1'): StatementCod => ({
  shipment_id,
  statement_id,
  cod_vnd,
});

test('AC-COD-01-01 the ledger state compares exact integer VND per statement', () => {
  assert.equal(ledgerState(250_000n, []), 'AWAITING_CARRIER_REPORT');
  assert.equal(ledgerState(250_000n, [row('st-1', 250_000n)]), 'MATCHED');
  assert.equal(ledgerState(250_000n, [row('st-1', 200_000n), row('st-1', 50_000n)]), 'MATCHED');
  assert.equal(ledgerState(250_000n, [row('st-1', 249_999n)]), 'SHORT');
  assert.equal(ledgerState(250_000n, [row('st-1', 250_001n)]), 'OVER');
  // Two statements that each report the full amount must not sum into a silent OVER or MATCHED.
  assert.equal(
    ledgerState(250_000n, [row('st-1', 125_000n), row('st-2', 125_000n)]),
    'MULTIPLE_STATEMENTS'
  );
});

test('AC-COD-01-01 a ledger line carries amounts, difference and only its own reports', () => {
  const reports = [row('st-1', 240_000n), row('st-9', 999n, 's-other')];
  assert.deepEqual(ledgerEntry(shipment, reports), {
    shipment_id: 's-1',
    tracking_code: 'GHN123',
    order_code: 'ORD-1',
    carrier_code: 'GHN',
    delivered_at: '2026-12-01T03:00:00.000Z',
    expected_cod_vnd: 250_000,
    carrier_reported_cod_vnd: 240_000,
    difference_vnd: -10_000,
    statement_count: 1,
    statement_reports: [{ statement_id: 'st-1', carrier_reported_cod_vnd: 240_000 }],
    state: 'SHORT',
  });
  const waiting = ledgerEntry({ ...shipment, delivered_at: null }, []);
  assert.equal(waiting.carrier_reported_cod_vnd, null);
  assert.equal(waiting.difference_vnd, null);
  assert.equal(waiting.delivered_at, null);
  assert.equal(waiting.statement_count, 0);
  assert.deepEqual(waiting.statement_reports, []);
  // An amount that cannot be shown exactly fails instead of being rounded.
  assert.throws(() => vnd(2n ** 60n), RangeError);
});

test('AC-COD-01-01 D5 amounts from distinct statements stay separate, never summed', () => {
  // A duplicate statement repeating the full amount is not an overage of 100,000.
  const dup = ledgerEntry({ ...shipment, cod_amount: 100_000n }, [
    row('st-2', 100_000n),
    row('st-1', 60_000n),
    row('st-1', 40_000n),
  ]);
  assert.equal(dup.state, 'MULTIPLE_STATEMENTS');
  assert.equal(dup.statement_count, 2);
  assert.equal(dup.carrier_reported_cod_vnd, null);
  assert.equal(dup.difference_vnd, null);
  assert.deepEqual(dup.statement_reports, [
    { statement_id: 'st-1', carrier_reported_cod_vnd: 100_000 },
    { statement_id: 'st-2', carrier_reported_cod_vnd: 100_000 },
  ]);
});

function rejectsField(query: Record<string, unknown>, field: string) {
  assert.throws(
    () => ledgerQuery(query),
    (err: unknown) => {
      assert.ok(err instanceof CanonicalApiException);
      const body = err.getResponse() as { error: { code: string; fields: { field: string }[] } };
      assert.equal(body.error.code, 'VALIDATION_ERROR');
      assert.equal(body.error.fields[0].field, field);
      assert.doesNotMatch(JSON.stringify(body), /0901234567/);
      return true;
    }
  );
}

test('AC-COD-01-04 the query has a closed key set and bounded paging', () => {
  assert.deepEqual(ledgerQuery({}), { carrier_code: undefined, page: 1, page_size: 50 });
  assert.deepEqual(ledgerQuery({ carrier_code: 'JT', page: '3', page_size: '200' }), {
    carrier_code: 'JT',
    page: 3,
    page_size: 200,
  });
  // Documented CarrierCode aliases normalize at this boundary (case-sensitive).
  assert.equal(ledgerQuery({ carrier_code: 'VTP' }).carrier_code, 'VIETTEL_POST');
  assert.equal(ledgerQuery({ carrier_code: 'JT_EXPRESS' }).carrier_code, 'JT');
  rejectsField({ carrier_code: 'vtp' }, 'carrier_code');
  rejectsField({ carrier_code: 'constructor' }, 'carrier_code');
  rejectsField({ carrier_code: '__proto__' }, 'carrier_code');
  rejectsField({ merchant_id: '0901234567' }, 'query');
  rejectsField({ '': 'x' }, 'query');
  rejectsField({ carrier_code: '0901234567' }, 'carrier_code');
  rejectsField({ carrier_code: ['GHN', 'JT'] }, 'carrier_code');
  rejectsField({ page: '0' }, 'page');
  rejectsField({ page: '100001' }, 'page');
  rejectsField({ page: ['1', '2'] }, 'page');
  rejectsField({ page_size: '201' }, 'page_size');
});

type Ref = { id?: { in: string[] }; code?: { in: string[] } };

/** A transaction double serving the actor's grants and the shop's warehouse rows. */
function scopeTx(user: { store_scopes: string[]; warehouse_scopes: string[] }) {
  const warehouses = [
    { id: '11111111-1111-4111-8111-111111111111', code: 'WH-A' },
    { id: '22222222-2222-4222-8222-222222222222', code: '33333333-3333-4333-8333-333333333333' },
    { id: '33333333-3333-4333-8333-333333333333', code: 'WH-C' },
  ];
  const hit = (r: { id: string; code: string }, ref: Ref) =>
    !!ref.id?.in.includes(r.id) || !!ref.code?.in.includes(r.code);
  return {
    user: { findFirst: async () => user },
    warehouse: {
      findMany: async ({ where }: { where: Ref & { OR?: Ref[] } }) =>
        warehouses.filter((r) => hit(r, where) || !!where.OR?.some((ref) => hit(r, ref))),
    },
    branch: { findMany: async () => [] },
  } as never;
}

test('AC-COD-01-05 scoped readers get the order read rule as a shipment filter', async () => {
  const actor = { userId: 'u', merchantId: 'm', role: 'ACCOUNTANT', customRoleId: null };
  const owner = { ...actor, role: 'OWNER' };
  assert.deepEqual(
    await shipmentScope(scopeTx({ store_scopes: [], warehouse_scopes: [] }), owner, new Set()),
    {}
  );
  const where = await shipmentScope(
    scopeTx({
      store_scopes: ['*'],
      warehouse_scopes: ['WH-A', '22222222-2222-4222-8222-222222222222'],
    }),
    actor,
    new Set()
  );
  const [present, branch, warehouse] = (where as { AND: unknown[] }).AND as [
    unknown,
    unknown,
    { OR: [unknown, { warehouse_id: { in: string[] } }] },
  ];
  // A shipment with neither dimension is visible only to tenant-wide readers.
  assert.deepEqual(present, { NOT: { branch_id: null, warehouse_id: null } });
  assert.deepEqual(branch, {});
  // Granted rows by id and code; a granted row's UUID-shaped code that is another (ungranted)
  // row's id resolves to that other row, so it is not a granted reference.
  assert.deepEqual(warehouse.OR[1].warehouse_id.in.sort(), [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    'WH-A',
  ]);
  const none = await shipmentScope(
    scopeTx({ store_scopes: [], warehouse_scopes: [] }),
    actor,
    new Set()
  );
  // Empty grants deny: only "dimension absent" remains, and `in: []` matches nothing.
  assert.deepEqual((none as { AND: unknown[] }).AND[2], {
    OR: [{ warehouse_id: null }, { warehouse_id: { in: [] } }],
  });
});

function run(exception: unknown, correlationId = 'corr-unit-1') {
  const sent: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } =
    { headers: {} };
  const res = {
    setHeader(name: string, value: string) {
      sent.headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      sent.status = code;
      return res;
    },
    end(text: string) {
      sent.body = JSON.parse(text);
      return res;
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new CodLedgerFilter().catch(exception, host);
  return sent;
}

test('AC-COD-01-06 errors are canonical, uncached and never carry detail', () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (line: string) => void logged.push(line);
  try {
    const crash = run(new Error('relation "shipments" SECRET-MARKER'), '0901234567');
    assert.equal(crash.status, 500);
    assert.equal((crash.body?.error as { code: string }).code, 'INTERNAL_ERROR');
    assert.deepEqual(crash.body?.meta, { correlation_id: '0901234567' });
    assert.equal(crash.headers['cache-control'], 'private, no-store');
    assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER|shipments|stack/);
    assert.equal(logged.length, 1);
    assert.doesNotMatch(logged[0], /SECRET-MARKER|0901234567/);
    assert.match(logged[0], /withheld:/);

    const session = run(new CanonicalApiException(401, 'SESSION_INVALID', 'x'));
    assert.equal(session.status, 401);
    assert.equal((session.body?.error as { next_action: string }).next_action, 'LOGIN');

    const unavailable = run(new CanonicalApiException(503, 'RBAC_SEED_PENDING', 'x', true));
    assert.equal(unavailable.status, 503);
    assert.equal((unavailable.body?.error as { code: string }).code, 'SERVICE_UNAVAILABLE');

    const forged = new CanonicalApiException(400, 'VALIDATION_ERROR', 'x', false, undefined, [
      { field: 'page', code: 'INVALID_VALUE', message: 'm', value: 'SECRET-MARKER' } as never,
    ]);
    assert.doesNotMatch(JSON.stringify(run(forged).body), /SECRET-MARKER/);
  } finally {
    console.error = original;
  }
});
