import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { MatchStatus } from './waybill-match';
import {
  hasRejectedBody,
  registerWaybillMatchBodyGuard,
  WAYBILL_BODY_REJECTED,
} from './waybill-match-body-guard';
import { WaybillStatusController } from './waybill-status.controller';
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

const query = { carrierAccountId: ACCOUNT, waybill: 'GHN1', sourceOrderId: null };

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

test('AC-MAT-04-05 a body on the status read is marked, not answered, before the guards', () => {
  const run = (headers: Record<string, string>, url: string) => {
    let passed = false;
    let answered = false;
    const req = { method: 'GET', url, headers, resume: () => undefined };
    const app = {
      use: (fn: (req: unknown, res: unknown, next: () => void) => void) =>
        fn(
          req,
          { writeHead: () => (answered = true), end: () => undefined },
          () => (passed = true)
        ),
    };
    registerWaybillMatchBodyGuard(app);
    return { passed, answered, rejected: hasRejectedBody(req), headers };
  };
  for (const url of [
    '/api/v1/waybill-processing-statuses?x',
    '/API/V1/Waybill-Processing-Statuses/',
  ]) {
    const r = run({ 'content-length': '5', 'transfer-encoding': 'chunked' }, url);
    assert.deepEqual([r.passed, r.answered, r.rejected], [true, false, true], url);
    // No later parser sees a body to read, so none can answer 400/413/415 before the guards.
    assert.equal(r.headers['content-length'], undefined);
    assert.equal(r.headers['transfer-encoding'], undefined);
  }
  assert.equal(run({}, '/api/v1/waybill-processing-statuses').rejected, false);
  assert.equal(
    run({ 'content-length': '5' }, '/api/v1/waybill-processing-statuses/x').rejected,
    false
  );
  // The FEAT-MAT-01 match read keeps its own immediate answer.
  const match = run({ 'content-length': '5' }, '/api/v1/waybill-matches');
  assert.deepEqual([match.passed, match.answered, match.rejected], [false, true, false]);
});

test('AC-MAT-04-05 the refused body is raised only after the shop check', async () => {
  let reads = 0;
  const controller = new WaybillStatusController({
    status: async () => {
      reads++;
      return {};
    },
  } as never);
  const res = { status: () => res, setHeader: () => res, end: () => undefined };
  const shop = { merchantId: SHOP, userId: USER };
  const call = (actor: unknown) =>
    controller.status(
      {
        actorContext: actor,
        merchantId: SHOP,
        originalUrl: `/api/v1/waybill-processing-statuses?carrier_account_id=${ACCOUNT}&waybill=GHN1`,
        [WAYBILL_BODY_REJECTED]: true,
      } as never,
      res as never
    );
  assert.equal(await status(call({ merchantId: null, userId: USER })), 403);
  await assert.rejects(call(shop), (e: unknown) => {
    assert.ok(e instanceof CanonicalApiException);
    assert.equal(e.getStatus(), 400);
    assert.equal(e.code, 'VALIDATION_ERROR');
    assert.deepEqual(e.fields, [
      { field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' },
    ]);
    return true;
  });
  assert.equal(reads, 0);
});

test('AC-MAT-04-04 a key past the 1000th pair is refused from the raw query before any read', async () => {
  let reads = 0;
  const controller = new WaybillStatusController({
    status: async () => {
      reads++;
      return {};
    },
  } as never);
  const res = { status: () => res, setHeader: () => res, end: () => undefined };
  const flood = `/api/v1/waybill-processing-statuses?carrier_account_id=${ACCOUNT}&waybill=ABC${'&'.repeat(1000)}unknown=1`;
  await assert.rejects(
    controller.status(
      {
        actorContext: { merchantId: SHOP, userId: USER },
        merchantId: SHOP,
        originalUrl: flood,
        // Express's parser stops at 1000 pairs, so its parsed query never shows the extra key.
        query: { carrier_account_id: ACCOUNT, waybill: 'ABC' },
      } as never,
      res as never
    ),
    (e: unknown) => {
      assert.ok(e instanceof CanonicalApiException);
      assert.equal(e.getStatus(), 400);
      assert.ok(e.fields?.some((f) => `${f.field}:${f.code}` === 'query:UNKNOWN_FIELD'));
      return true;
    }
  );
  assert.equal(reads, 0);
});

test('AC-MAT-04-04 the FEAT-MAT-02 source_order_id is an unknown parameter of the status read', async () => {
  let reads = 0;
  const controller = new WaybillStatusController({
    status: async () => {
      reads++;
      return {};
    },
  } as never);
  const res = { status: () => res, setHeader: () => res, end: () => undefined };
  await assert.rejects(
    controller.status(
      {
        actorContext: { merchantId: SHOP, userId: USER },
        merchantId: SHOP,
        originalUrl: `/api/v1/waybill-processing-statuses?carrier_account_id=${ACCOUNT}&waybill=ABC&source_order_id=ORD-1`,
      } as never,
      res as never
    ),
    (e: unknown) => {
      assert.ok(e instanceof CanonicalApiException);
      assert.equal(e.getStatus(), 400);
      assert.deepEqual(
        e.fields?.map((f) => `${f.field}:${f.code}`),
        ['query:UNKNOWN_FIELD']
      );
      return true;
    }
  );
  assert.equal(reads, 0);
});
