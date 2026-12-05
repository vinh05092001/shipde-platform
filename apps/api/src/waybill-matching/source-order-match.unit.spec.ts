import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import {
  decideSourceOrderMatch,
  normalizeSourceOrderId,
  withSecondary,
} from './source-order-match';
import { matchQuery } from './waybill-match';
import { CANDIDATE_LIMIT, WaybillMatchService } from './waybill-match.service';

const SHOP = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const USER = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const ACCOUNT = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
const WH_A = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
const WH_B = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';

const row = (id: string, order_code: string, warehouse_id: string | null = WH_A) => ({
  id,
  order_id: USER,
  order_code,
  carrier_code: 'GHN',
  tracking_code: `GHN-${id}`,
  current_status: 'DELIVERED',
  branch_id: null,
  warehouse_id,
});
type Row = ReturnType<typeof row>;

test('AC-MAT-02-04 a source order id is trimmed, keeps its case and is 1-128 code points', () => {
  assert.equal(normalizeSourceOrderId('  dh-001/a \t'), 'dh-001/a');
  assert.equal(normalizeSourceOrderId('Đơn 12'), 'Đơn 12');
  assert.equal(normalizeSourceOrderId('😀'.repeat(128)), '😀'.repeat(128));
  for (const bad of [
    '',
    '   ',
    'a'.repeat(129),
    '😀'.repeat(129),
    'DH\u00001',
    'DH\u007f',
    '\ud800X',
  ])
    assert.equal(normalizeSourceOrderId(bad), null, JSON.stringify(bad));
  for (const bad of [7, null, ['DH-1'], { a: 1 }]) assert.equal(normalizeSourceOrderId(bad), null);
});

test('AC-MAT-02-04 the query takes at most one source order id and echoes no value', () => {
  const base = { carrier_account_id: ACCOUNT, waybill: 'GHN1' };
  assert.equal(matchQuery({ ...base, source_order_id: ' DH-1 ' }).sourceOrderId, 'DH-1');
  assert.equal(matchQuery(base).sourceOrderId, null);
  for (const source_order_id of [['DH-1', 'DH-2'], '', '  ', 'x'.repeat(129), '0901234567\u0007']) {
    try {
      matchQuery({ ...base, source_order_id });
      assert.fail('expected a 400');
    } catch (err) {
      assert.ok(err instanceof CanonicalApiException);
      assert.deepEqual(
        (err.fields ?? []).map((f) => `${f.field}:${f.code}`),
        ['source_order_id:INVALID_FORMAT']
      );
      assert.doesNotMatch(JSON.stringify(err.getResponse()), /0901234567|DH-/);
    }
  }
});

test('AC-MAT-02-01/02 one exact order code matches; none or several leave the line unmatched', () => {
  const one = decideSourceOrderMatch('DH-1', [row('a', 'DH-1')], false);
  assert.deepEqual(
    { ...one, shipment: one.shipment?.id },
    { rule: 'SECONDARY_EXACT', status: 'MATCHED', reason: null, shipment: 'a' }
  );
  const none = {
    rule: 'SECONDARY_EXACT',
    status: 'NO_MATCH',
    reason: 'NO_CANDIDATE',
    shipment: null,
  };
  assert.deepEqual(decideSourceOrderMatch('DH-1', [], false), none);
  // Exact means exact: another case or padding is not the same order code.
  assert.deepEqual(
    decideSourceOrderMatch('DH-1', [row('a', 'dh-1'), row('b', ' DH-1')], false),
    none
  );
  const ambiguous = { ...none, status: 'AMBIGUOUS', reason: 'AMBIGUOUS_CANDIDATES' };
  assert.deepEqual(
    decideSourceOrderMatch('DH-1', [row('a', 'DH-1'), row('b', 'DH-1')], false),
    ambiguous
  );
  assert.deepEqual(decideSourceOrderMatch('DH-1', [row('a', 'DH-1')], true), ambiguous);
});

test('AC-MAT-02-03 the secondary rule runs only after a primary NO_MATCH with a source order id', async () => {
  let calls = 0;
  const secondary = async () => {
    calls += 1;
    return decideSourceOrderMatch('DH-1', [row('b', 'DH-1')], false);
  };
  const matched = await withSecondary(
    { status: 'MATCHED', shipment: row('a', 'X') },
    'DH-1',
    secondary
  );
  assert.deepEqual(
    [matched.rule, matched.reason, matched.shipment?.id],
    ['PRIMARY_EXACT', null, 'a']
  );
  const ambiguous = await withSecondary({ status: 'AMBIGUOUS', shipment: null }, 'DH-1', secondary);
  assert.deepEqual(
    [ambiguous.rule, ambiguous.status, ambiguous.reason, ambiguous.shipment],
    ['PRIMARY_EXACT', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null]
  );
  const keyless = await withSecondary({ status: 'NO_MATCH', shipment: null }, null, secondary);
  assert.deepEqual([keyless.rule, keyless.reason], ['PRIMARY_EXACT', 'NO_SOURCE_ORDER_ID']);
  assert.equal(calls, 0);
  const second = await withSecondary({ status: 'NO_MATCH', shipment: null }, 'DH-1', secondary);
  assert.deepEqual(
    [second.rule, second.status, second.shipment?.id],
    ['SECONDARY_EXACT', 'MATCHED', 'b']
  );
  assert.equal(calls, 1);
});

/** The service against a fake snapshot: the first raw read is the waybill, the second the order. */
function fixture(byWaybill: Row[], byOrder: Row[]) {
  const queries: { sql: string; values: unknown[] }[] = [];
  const user = async () => ({
    role: 'ACCOUNTANT',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
    carrier_account_scopes: ['*'],
  });
  const rows = (where: { OR: { id?: { in: string[] }; code?: { in: string[] } }[] }) =>
    [WH_A, WH_B]
      .map((id) => ({ id, code: id }))
      .filter((r) => where.OR.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code)));
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findFirst: user, findUnique: user },
    warehouse: { findMany: async ({ where }: never) => rows(where) },
    branch: { findMany: async () => [] },
    carrierAccount: { findFirst: async () => ({ id: ACCOUNT }) },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push({ sql: strings.join('?'), values });
      return queries.length === 1 ? byWaybill : byOrder;
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = { getActorPermissions: async () => ['reconciliation:run_review_audit'] };
  const service = new WaybillMatchService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' } as never;
  return { service, actor, queries };
}

const query = { carrierAccountId: ACCOUNT, waybill: 'GHN9', sourceOrderId: 'DH-1' };

test('AC-MAT-02-01 a primary miss reads the same shop and account by exact order code', async () => {
  const f = fixture([], [row('a', 'DH-1')]);
  const result = await f.service.match(f.actor, query);
  assert.deepEqual(
    [result.rule, result.status, result.reason, result.source_order_id, result.shipment?.id],
    ['SECONDARY_EXACT', 'MATCHED', null, 'DH-1', 'a']
  );
  assert.equal(f.queries.length, 2);
  assert.match(
    f.queries[1].sql,
    /merchant_id = \?::uuid\s+AND carrier_account_id = \?::uuid\s+AND order_code = \?\s/
  );
  assert.deepEqual(f.queries[1].values, [SHOP, ACCOUNT, 'DH-1', CANDIDATE_LIMIT + 1]);
});

test('AC-MAT-02-02 several candidates or a capped read name no shipment', async () => {
  const twins = fixture([], [row('a', 'DH-1'), row('b', 'DH-1', WH_B)]);
  const result = await twins.service.match(twins.actor, query);
  assert.deepEqual(
    [result.status, result.reason, result.shipment],
    ['AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null]
  );
  const many = Array.from({ length: CANDIDATE_LIMIT + 1 }, (_, i) =>
    row(`r${i}`, i ? 'x' : 'DH-1')
  );
  assert.equal((await fixture([], many).service.match(twins.actor, query)).status, 'AMBIGUOUS');
  const none = await fixture([], []).service.match(twins.actor, query);
  assert.deepEqual(
    [none.rule, none.status, none.reason],
    ['SECONDARY_EXACT', 'NO_MATCH', 'NO_CANDIDATE']
  );
});

test('AC-MAT-02-03 a primary AMBIGUOUS is never resolved by the order code', async () => {
  const f = fixture(
    [row('a', 'X'), row('b', 'Y')].map((r) => ({ ...r, tracking_code: 'GHN9' })),
    [row('c', 'DH-1')]
  );
  const result = await f.service.match(f.actor, query);
  assert.deepEqual(
    [result.rule, result.status, result.shipment],
    ['PRIMARY_EXACT', 'AMBIGUOUS', null]
  );
  assert.equal(f.queries.length, 1);
});

test('AC-MAT-02-05 a secondary match outside the warehouse scope is the same 404', async () => {
  const f = fixture([], [row('a', 'DH-1', WH_B)]);
  await assert.rejects(f.service.match(f.actor, query), (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 404);
    return true;
  });
});
