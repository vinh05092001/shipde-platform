import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { MatchStatus } from './waybill-match';
import { registerWaybillMatchBodyGuard } from './waybill-match-body-guard';
import { decideProcessingStatus } from './waybill-status';
import { WaybillStatusService } from './waybill-status.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const ACCOUNT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';

const row = (id: string, tracking_code: string, warehouse_id = WH_A) => ({
  id,
  order_id: USER,
  order_code: `ORD-${id}`,
  carrier_code: 'GHN',
  tracking_code,
  current_status: 'DELIVERED',
  branch_id: null,
  warehouse_id,
});

test('AC-MAT-04-01 each waybill gets exactly one of the five statuses', () => {
  const cases: [MatchStatus, number, number, string | null][] = [
    ['MATCHED', 1, 0, 'MATCHED'],
    ['MATCHED', 0, 0, 'SOURCE_ONLY'],
    ['NO_MATCH', 2, 0, 'CARRIER_ONLY'],
    ['AMBIGUOUS', 0, 0, 'AMBIGUOUS'],
    ['NO_MATCH', 0, 1, 'DATA_INCOMPLETE'],
    ['MATCHED', 0, 3, 'DATA_INCOMPLETE'],
    ['NO_MATCH', 0, 0, null],
  ];
  for (const [match, staged, blocked, expected] of cases)
    assert.equal(
      decideProcessingStatus(match, { staged, blocked }),
      expected,
      `${match}/${staged}/${blocked}`
    );
});

test('AC-MAT-04-02 ambiguity wins over any carrier line; a staged line wins over blocked ones', () => {
  assert.equal(decideProcessingStatus('AMBIGUOUS', { staged: 1, blocked: 1 }), 'AMBIGUOUS');
  assert.equal(decideProcessingStatus('MATCHED', { staged: 1, blocked: 2 }), 'MATCHED');
  assert.equal(decideProcessingStatus('NO_MATCH', { staged: 1, blocked: 2 }), 'CARRIER_ONLY');
});

function fixture(candidates: ReturnType<typeof row>[], evidence = { staged: 0, blocked: 0 }) {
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
      return queries.length === 1 ? candidates : [evidence];
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = { getActorPermissions: async () => ['reconciliation:run_review_audit'] };
  const service = new WaybillStatusService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' } as never;
  return { service, actor, queries };
}

async function status(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus();
  }
  return 200;
}

const query = { carrierAccountId: ACCOUNT, waybill: 'GHN1' };

test('AC-MAT-04-03 statement lines are counted for the session shop and the one account only', async () => {
  const f = fixture([row('a', 'GHN1')], { staged: 2, blocked: 1 });
  const result = await f.service.status(f.actor, query);
  assert.equal(result.status, 'MATCHED');
  assert.equal(result.match_status, 'MATCHED');
  assert.equal(result.shipment?.id, 'a');
  assert.deepEqual(result.statement_lines, { staged: 2, blocked: 1 });
  assert.equal(f.queries.length, 2);
  const evidence = f.queries[1];
  assert.match(evidence.sql, /i\.id = l\.import_id AND i\.merchant_id = l\.merchant_id/);
  assert.match(
    evidence.sql,
    /l\.merchant_id = \?::uuid\s+AND i\.merchant_id = \?::uuid\s+AND i\.carrier_account_id = \?::uuid\s+AND l\.waybill = \?/
  );
  assert.deepEqual(evidence.values, [SHOP, SHOP, ACCOUNT, 'GHN1']);
});

test('AC-MAT-04-04 a waybill no side knows, or a match outside the scope, is a 404', async () => {
  const unknown = fixture([]);
  assert.equal(await status(unknown.service.status(unknown.actor, query)), 404);
  const hidden = fixture([row('a', 'GHN1', WH_B)], { staged: 1, blocked: 0 });
  assert.equal(await status(hidden.service.status(hidden.actor, query)), 404);
  // Carrier-only names no shipment, so it is answered whatever the scope.
  const carrier = fixture([], { staged: 1, blocked: 0 });
  const result = await carrier.service.status(carrier.actor, query);
  assert.equal(result.status, 'CARRIER_ONLY');
  assert.equal(result.shipment, null);
});

test('AC-MAT-04-05 a body on the status read is refused like on the match read', () => {
  const passes = (headers: Record<string, string>, url: string) => {
    let passed = false;
    const app = {
      use: (fn: (req: unknown, res: unknown, next: () => void) => void) =>
        fn(
          { method: 'GET', url, headers, resume: () => undefined },
          { writeHead: () => undefined, end: () => undefined },
          () => (passed = true)
        ),
    };
    registerWaybillMatchBodyGuard(app);
    return passed;
  };
  assert.equal(passes({ 'content-length': '5' }, '/api/v1/waybill-processing-statuses?x'), false);
  assert.equal(passes({ 'content-length': '5' }, '/API/V1/Waybill-Processing-Statuses/'), false);
  assert.equal(passes({}, '/api/v1/waybill-processing-statuses'), true);
  assert.equal(passes({ 'content-length': '5' }, '/api/v1/waybill-processing-statuses/x'), true);
});
