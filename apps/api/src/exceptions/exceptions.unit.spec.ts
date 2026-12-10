import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import type { OrderScopes } from '../orders/order-scope';
import { hasBody } from './exceptions-body-guard';
import { workboxQuery } from './exceptions-input';
import {
  caseScopeWhere,
  CodAmountRangeError,
  codVnd,
  dueState,
  grantedRefs,
} from './exceptions-scope';
import { ExceptionsErrorFilter, workboxFailure } from './exceptions.filter';
import { ExceptionsService, TRACK_PERMISSION } from './exceptions.service';

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

test('single read serializes the working case with the snapshot clock and failed attempts', async () => {
  const now = new Date('2026-12-10T00:00:00Z');
  const tx = {
    deviceSession: { findFirst: () => ({ id: G2 }) },
    user: {
      findUnique: () => ({ merchant_id: G1, role: 'OWNER', status: 'active' }),
      findFirst: () => ({ store_scopes: [], warehouse_scopes: [] }),
    },
    $queryRaw: (query: unknown) =>
      Array.isArray(query) ? [{ now }] : [{ shipment_id: OTHER, failed: 3 }],
    exceptionCase: {
      findFirst: () => ({
        id: G2,
        shipment_id: OTHER,
        tracking_code: 'EXC-01',
        exception_type: 'DELIVERY_FAIL',
        status: 'OPEN',
        assigned_to: null,
        warehouse_id: null,
        branch_id: null,
        version: 7,
        priority_score: 0,
        created_at: now,
        deadline_at: now,
        shipment: { carrier_code: 'GHN', current_status: 'OUT_FOR_DELIVERY', cod_amount: 123000n },
      }),
    },
  };
  const db = { extended: { $transaction: (read: (client: typeof tx) => unknown) => read(tx) } };
  const service = new ExceptionsService(
    db as never,
    { getActorPermissions: () => [TRACK_PERMISSION] } as never
  );
  const actor = { merchantId: G1, userId: OTHER, sessionId: G2, role: 'OWNER' } as const;
  const result = await service.get(actor, G2, OTHER);
  assert.equal(result.item.id, G2);
  assert.equal(result.item.cod_amount, 123000);
  assert.equal(result.item.failed_attempts, 3);
  assert.equal(result.item.due_state, 'OVERDUE');
  assert.equal(result.version, 7);
  assert.equal(result.evaluated_at, now.toISOString());
});

type Row = { id: string; code: string };
/** A shop's warehouse/branch rows; findMany honours `id: { in }` like the database. */
function rowsDb(rows: Row[]) {
  const findMany = async ({ where }: { where: { id: { in: string[] } } }) =>
    rows.filter((row) => where.id.in.includes(row.id));
  return { warehouse: { findMany }, branch: { findMany } } as never;
}

function fieldOf(query: Record<string, unknown>) {
  try {
    workboxQuery(query);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

test('AC-EXC-02-04 strict workbox query: defaults, bounds, enums and unknown keys by field name', () => {
  assert.deepEqual(workboxQuery({}), {
    page: 1,
    page_size: 50,
    type: undefined,
    status: undefined,
  });
  assert.deepEqual(workboxQuery({ page: '2', page_size: '200', type: 'DELIVERY_FAIL' }), {
    page: 2,
    page_size: 200,
    type: 'DELIVERY_FAIL',
    status: undefined,
  });
  assert.equal(fieldOf({ page_size: '201' }), 'page_size');
  assert.equal(fieldOf({ page: '0' }), 'page');
  assert.equal(fieldOf({ page: '100001' }), 'page');
  assert.equal(fieldOf({ type: 'SECRET-MARKER' }), 'type');
  assert.equal(fieldOf({ status: ['OPEN', 'ASSIGNED'] }), 'status');
  assert.equal(fieldOf({ merchant_id: 'SECRET-MARKER' }), 'query');
});

test('AC-EXC-02-02 granted references follow the id-then-code rule and empty scope denies', async () => {
  const db = rowsDb([
    { id: G1, code: 'HN-01' },
    // A granted row whose code is the id of another, ungranted row: that code names OTHER.
    { id: G2, code: OTHER },
    { id: OTHER, code: 'HCM-09' },
  ]);
  assert.equal(await grantedRefs(db, 'warehouse', 'm', { all: true, ids: [] }), null);
  assert.deepEqual(await grantedRefs(db, 'warehouse', 'm', { all: false, ids: [] }), []);
  const refs = await grantedRefs(db, 'warehouse', 'm', { all: false, ids: [G1, G2] });
  assert.deepEqual([...(refs ?? [])].sort(), [G1, G2, 'HN-01'].sort());
  const both = await grantedRefs(db, 'warehouse', 'm', { all: false, ids: [G2, OTHER] });
  assert.ok(both?.includes(OTHER));
});

test('AC-EXC-02-02 case scope: tenant-wide is unfiltered, otherwise every named dimension counts', async () => {
  const db = rowsDb([{ id: G1, code: 'HN-01' }]);
  const none = { all: false, ids: [] };
  const wide: OrderScopes = { tenantWide: true, branches: none, warehouses: none };
  assert.deepEqual(await caseScopeWhere(db, 'm', wide), {});
  const scoped: OrderScopes = {
    tenantWide: false,
    branches: { all: true, ids: [] },
    warehouses: { all: false, ids: [G1] },
  };
  assert.deepEqual(await caseScopeWhere(db, 'm', scoped), {
    AND: [
      { OR: [{ warehouse_id: { not: null } }, { branch_id: { not: null } }] },
      { OR: [{ warehouse_id: null }, { warehouse_id: { in: [G1, 'HN-01'] } }] },
      {},
    ],
  });
});

test('AC-EXC-02-01 due state at the evaluation clock', () => {
  const now = new Date('2026-12-02T10:00:00Z');
  assert.equal(dueState(new Date('2026-12-02T10:00:00Z'), now), 'OVERDUE');
  assert.equal(dueState(new Date('2026-12-02T14:00:00Z'), now), 'DUE_SOON');
  assert.equal(dueState(new Date('2026-12-02T14:00:01Z'), now), 'ON_TRACK');
});

test('AC-EXC-02-01 a COD that cannot be shown exactly fails closed, not retryable', () => {
  assert.equal(codVnd(0n), 0);
  assert.equal(codVnd(BigInt(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
  // 2^53 + 1 would round to 2^53 (1 VND off); a negative COD breaks the contract's minimum 0.
  assert.throws(() => codVnd(9007199254740993n), CodAmountRangeError);
  assert.throws(() => codVnd(-1n), CodAmountRangeError);
  const original = console.error;
  const logged: string[] = [];
  console.error = (line: string) => logged.push(line);
  try {
    const fault = workboxFailure('c', new CodAmountRangeError('COD amount out of range'));
    assert.equal(fault.getStatus(), 500);
    assert.equal(fault.code, 'INTERNAL_ERROR');
    assert.equal(fault.retryable, false);
    const outage = workboxFailure('c', new Error('connection reset'));
    assert.equal(outage.getStatus(), 503);
    assert.equal(outage.retryable, true);
    assert.equal(logged.length, 2);
    assert.match(logged[0] ?? '', /CodAmountRangeError/);
  } finally {
    console.error = original;
  }
});

test('AC-EXC-02-05 a GET carrying any body is detected before parsing', () => {
  assert.equal(hasBody({}), false);
  assert.equal(hasBody({ 'content-length': '0' }), false);
  assert.equal(hasBody({ 'content-length': '2' }), true);
  assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);
});

function capture() {
  const sent: { status?: number; headers: Record<string, string>; body?: string } = {
    headers: {},
  };
  const res = {
    status(code: number) {
      sent.status = code;
      return res;
    },
    setHeader(name: string, value: string) {
      sent.headers[name.toLowerCase()] = value;
      return res;
    },
    end(body: string) {
      sent.body = body;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-1' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  return { sent, host };
}

test('AC-EXC-02-05 errors keep the canonical envelope and never leak detail', () => {
  const filter = new ExceptionsErrorFilter();
  const original = console.error;
  const logged: string[] = [];
  console.error = (line: string) => void logged.push(line);
  try {
    const crash = capture();
    filter.catch(new Error('SECRET-MARKER driver text'), crash.host);
    assert.equal(crash.sent.status, 500);
    assert.doesNotMatch(crash.sent.body ?? '', /SECRET-MARKER/);
    assert.equal(JSON.parse(crash.sent.body ?? '{}').meta.correlation_id, 'corr-1');
    assert.equal(crash.sent.headers['cache-control'], 'private, no-store');
    assert.equal(logged.length, 1);
    assert.doesNotMatch(logged[0], /SECRET-MARKER|corr-1/);

    const expired = capture();
    filter.catch(new CanonicalApiException(401, 'SESSION_INVALID', 'Hết phiên'), expired.host);
    assert.equal(expired.sent.status, 401);
    assert.equal(JSON.parse(expired.sent.body ?? '{}').error.next_action, 'LOGIN');
  } finally {
    console.error = original;
  }
});
