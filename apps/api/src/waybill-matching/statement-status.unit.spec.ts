import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { encodeCursor } from '../carrier-statements/statement-read-query';
import { queueBinding } from '../manual-matching/manual-queue-query';
import { answerQueueBody, queueRoute } from '../manual-matching/manual-queue-guard';
import type { PrismaService } from '../prisma/prisma.service';
import {
  decideStatementWaybill,
  matchedShipments,
  statusBinding,
  statusItem,
  statusQuery,
  type StatusGroupRow,
} from './statement-status';
import { StatementStatusController } from './statement-status.controller';
import { StatementStatusService, blockedGroups, stagedGroups } from './statement-status.service';

const SHOP = '11111111-2222-4333-8444-000000000001';
const USER = '11111111-2222-4333-8444-000000000002';
const IMPORT = '11111111-2222-4333-8444-000000000003';
const ACCOUNT = '11111111-2222-4333-8444-000000000004';
const SHIP_IN = '11111111-2222-4333-8444-000000000005';
const SHIP_OUT = '11111111-2222-4333-8444-000000000006';
const URL = `/api/v1/carrier-statements/imports/${IMPORT}/waybill-processing-statuses`;
const PERM = 'reconciliation:run_review_audit';
const actor = { merchantId: SHOP, userId: USER, sessionId: 'sess', role: 'ACCOUNTANT' };

const group = (n: number, extra: Partial<StatusGroupRow> = {}): StatusGroupRow => ({
  waybill: `WB${n}`,
  first_row: n,
  line_count: 1,
  ambiguous_lines: 0,
  shipment_count: 0,
  shipment_id: null,
  ...extra,
});

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as {
      error: { code: string; fields?: { field: string; code: string }[] };
    };
    return [
      err.getStatus(),
      body.error.code,
      ...(body.error.fields ?? []).map((f) => `${f.field}:${f.code}`),
    ];
  }
  return null;
};

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (err: CanonicalApiException) => [
      err.getStatus(),
      (err.getResponse() as { error: { code: string } }).error.code,
    ]
  );

type Stub = {
  perms?: string[];
  status?: string;
  found?: boolean;
  matched?: boolean;
  rows?: StatusGroupRow[];
  shipments?: Array<{ id: string; branch_id: string | null; warehouse_id: string | null }>;
};

/** A stand-in transaction: the actor re-read, the user, the import, the snapshot check and page. */
function service(stub: Stub) {
  const queries: string[] = [];
  const later = new Date(Date.now() + 86_400_000);
  const tx = {
    deviceSession: {
      findFirst: async () => ({ status: 'ACTIVE', expires_at: later, last_active_at: new Date() }),
    },
    user: {
      findFirst: async () => ({
        status: 'ACTIVE',
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: [],
        warehouse_scopes: ['W1'],
        carrier_account_scopes: ['*'],
      }),
    },
    role: {
      findFirst: async () => ({
        permissions: (stub.perms ?? [PERM]).map((c) => ({ permission: { code: c } })),
      }),
    },
    carrierStatementImport: {
      findFirst: async () =>
        stub.found === false
          ? null
          : { id: IMPORT, status: stub.status ?? 'STAGED', carrier_account_id: ACCOUNT },
    },
    waybillMatchResult: {
      findFirst: async () => (stub.matched === false ? null : { id: 'r1' }),
    },
    $queryRaw: async (sql: Prisma.Sql) => {
      queries.push(sql.sql + JSON.stringify(sql.values));
      return stub.rows ?? [];
    },
    shipment: { findMany: async () => stub.shipments ?? [] },
    warehouse: { findMany: async () => [{ id: 'w1-id', code: 'W1' }] },
    branch: { findMany: async () => [] },
  };
  const db = { $transaction: async (run: (t: unknown) => unknown) => run(tx) };
  return { svc: new StatementStatusService(db as unknown as PrismaService), queries };
}

test('AC-MAT-04-06 a STAGED statement gives one status per waybill in first-row order', async () => {
  assert.equal(
    decideStatementWaybill('STAGED', { ambiguous_lines: 0, shipment_count: 1 }),
    'MATCHED'
  );
  assert.equal(
    decideStatementWaybill('STAGED', { ambiguous_lines: 0, shipment_count: 0 }),
    'CARRIER_ONLY'
  );
  assert.equal(
    decideStatementWaybill('STAGED', { ambiguous_lines: 1, shipment_count: 0 }),
    'AMBIGUOUS'
  );
  // The query derives each line's shipment from the stored result (either rule) or an active link.
  const sql = stagedGroups(SHOP, IMPORT, 0, 50).sql;
  assert.match(sql, /FROM waybill_match_results r/);
  assert.match(
    sql,
    /COALESCE\(m\.shipment_id,\s+CASE WHEN r\.status = 'MATCHED' THEN r\.shipment_id END\)/
  );
  assert.match(sql, /m\.id IS NULL AND r\.status = 'AMBIGUOUS'/);
  assert.match(sql, /m\.status = 'LINKED'/);
  assert.match(sql, /GROUP BY r\.waybill/);
  assert.match(sql, /ORDER BY first_row/);
  const rows = [
    group(1, { shipment_count: 1, shipment_id: SHIP_IN }),
    group(2, { shipment_count: 1, shipment_id: SHIP_IN, line_count: 2 }),
    group(3),
    group(4, { ambiguous_lines: 1 }),
  ];
  const { svc } = service({
    rows,
    shipments: [{ id: SHIP_IN, branch_id: null, warehouse_id: 'W1' }],
  });
  const page = await svc.list(actor, IMPORT, URL);
  assert.deepEqual(
    page.items.map((i) => [i.normalized_waybill, i.status, i.line_count, i.first_row_number]),
    [
      ['WB1', 'MATCHED', 1, 1],
      ['WB2', 'MATCHED', 2, 2],
      ['WB3', 'CARRIER_ONLY', 1, 3],
      ['WB4', 'AMBIGUOUS', 1, 4],
    ]
  );
  assert.deepEqual(page.items[0].matched_shipment, { id: SHIP_IN, in_scope: true });
  assert.equal(page.items[2].matched_shipment, null);
  assert.ok(!page.items.some((i) => (i.status as string) === 'SOURCE_ONLY'));
  assert.deepEqual(
    [page.import_id, page.carrier_account_id, page.import_status, page.normalization_version],
    [IMPORT, ACCOUNT, 'STAGED', 1]
  );
});

test('AC-MAT-04-07 links resolve lines, two shipments stay AMBIGUOUS, BLOCKED is DATA_INCOMPLETE', async () => {
  // A NO_MATCH or AMBIGUOUS line with an active link counts that link's shipment (no unresolved line).
  assert.equal(
    decideStatementWaybill('STAGED', { ambiguous_lines: 0, shipment_count: 1 }),
    'MATCHED'
  );
  // Two lines of one waybill naming different shipments: never pick one.
  assert.equal(
    decideStatementWaybill('STAGED', { ambiguous_lines: 0, shipment_count: 2 }),
    'AMBIGUOUS'
  );
  // A linked line next to a still-ambiguous line of the same waybill stays AMBIGUOUS.
  assert.equal(
    decideStatementWaybill('STAGED', { ambiguous_lines: 1, shipment_count: 1 }),
    'AMBIGUOUS'
  );
  const two = statusItem(
    'STAGED',
    group(1, { shipment_count: 2, shipment_id: SHIP_IN }),
    new Set([SHIP_IN])
  );
  assert.equal(two.matched_shipment, null);
  assert.deepEqual(
    matchedShipments('STAGED', [group(1, { shipment_count: 2, shipment_id: SHIP_IN })]),
    []
  );
  assert.equal(
    decideStatementWaybill('BLOCKED', { ambiguous_lines: 0, shipment_count: 0 }),
    'DATA_INCOMPLETE'
  );
  const { svc, queries } = service({
    status: 'BLOCKED',
    matched: false,
    rows: [group(2), group(7)],
  });
  const page = await svc.list(actor, IMPORT, URL);
  assert.equal(page.import_status, 'BLOCKED');
  assert.deepEqual(
    page.items.map((i) => i.status),
    ['DATA_INCOMPLETE', 'DATA_INCOMPLETE']
  );
  assert.match(queries[0], /l\.waybill IS NOT NULL/);
  assert.doesNotMatch(queries[0], /waybill_match_results/);
  assert.equal(blockedGroups(SHOP, IMPORT, 0, 50).values.length, 4);
});

test('AC-MAT-04-08 not matched yet, unknown import, no permission and bad query refusals', async () => {
  assert.deepEqual(await failure(service({ matched: false }).svc.list(actor, IMPORT, URL)), [
    409,
    'WAYBILL_MATCH_NOT_RUN',
  ]);
  assert.deepEqual(await failure(service({ found: false }).svc.list(actor, IMPORT, URL)), [
    404,
    'RESOURCE_NOT_FOUND',
  ]);
  const denied = service({ perms: ['reconciliation:import_settlement_bank'] });
  assert.deepEqual(await failure(denied.svc.list(actor, IMPORT, `${URL}?limit=0`)), [
    403,
    'FORBIDDEN',
  ]);
  assert.equal(denied.queries.length, 0);
  assert.deepEqual(
    code(() => statusQuery(`${URL}?limit=101`)),
    [400, 'VALIDATION_ERROR', 'limit:OUT_OF_RANGE']
  );
  assert.deepEqual(
    code(() => statusQuery(`${URL}?state=OPEN`)),
    [400, 'VALIDATION_ERROR', 'query:UNKNOWN_PARAMETER']
  );
  assert.deepEqual(
    code(() => statusQuery(`${URL}?limit=1&limit=2`)),
    [400, 'VALIDATION_ERROR', 'limit:DUPLICATE_PARAMETER']
  );
  // A manual queue cursor of the same import is not a cursor of this listing.
  const foreign = encodeCursor(queueBinding(SHOP, IMPORT, 'OPEN'), 1);
  assert.deepEqual(await failure(service({}).svc.list(actor, IMPORT, `${URL}?cursor=${foreign}`)), [
    400,
    'VALIDATION_ERROR',
  ]);
});

test('AC-MAT-04-08 the queue guard covers the route; a body is refused after 401/403', async () => {
  assert.equal(queueRoute(`${URL}?limit=1`), `${URL}?limit=1`);
  assert.equal(
    queueRoute('/api/v1/carrier-statements/imports/%FF/waybill-processing-statuses'),
    '/api/v1/carrier-statements/imports/invalid/waybill-processing-statuses'
  );
  let called = 0;
  const controller = new StatementStatusController({
    list: async () => {
      called += 1;
      return {};
    },
  } as unknown as StatementStatusService);
  const written: { status?: number; body?: string } = {};
  const res = {
    writeHead: (status: number) => {
      written.status = status;
    },
    end: (body: string) => {
      written.body = body;
    },
  };
  // No shop session: 403 before the body is looked at.
  await assert.rejects(controller.list({ headers: {} } as never, IMPORT, res as never), (err) => {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus() === 403;
  });
  // A body the guard drained: the 400 is answered by the controller, the service is never called.
  const { registerManualQueueGuard } = await import('../manual-matching/manual-queue-guard');
  let middleware: ((req: unknown, res: unknown, next: () => void) => void) | undefined;
  registerManualQueueGuard({ use: (fn: typeof middleware) => (middleware = fn) });
  const req = {
    method: 'GET',
    url: URL,
    originalUrl: URL,
    headers: { 'content-length': '2' } as Record<string, string>,
    resume: () => undefined,
    actorContext: { merchantId: SHOP, userId: USER },
  };
  middleware?.(req, {}, () => undefined);
  assert.equal(req.headers['content-length'], undefined);
  await controller.list(req as never, IMPORT, res as never);
  assert.equal(written.status, 400);
  assert.match(written.body ?? '', /"field":"body","code":"NOT_ALLOWED"/);
  assert.match(written.body ?? '', /trạng thái xử lý vận đơn/);
  assert.equal(called, 0);
  assert.equal(answerQueueBody({ headers: {} }, res as never), false);
});

test('AC-MAT-04-09 a matched shipment outside the read scope hides its id; pages bind the shop', async () => {
  const visible = new Set([SHIP_IN]);
  const hidden = statusItem(
    'STAGED',
    group(1, { shipment_count: 1, shipment_id: SHIP_OUT }),
    visible
  );
  assert.equal(hidden.status, 'MATCHED');
  assert.deepEqual(hidden.matched_shipment, { id: null, in_scope: false });
  assert.ok(!JSON.stringify(hidden).includes(SHIP_OUT));
  const rows = [
    group(2, { shipment_count: 1, shipment_id: SHIP_IN }),
    group(5, { shipment_count: 1, shipment_id: SHIP_OUT }),
    group(9),
  ];
  const shipments = [
    { id: SHIP_IN, branch_id: null, warehouse_id: 'W1' },
    { id: SHIP_OUT, branch_id: null, warehouse_id: 'W2' },
  ];
  const first = service({ rows, shipments });
  const page = await first.svc.list(actor, IMPORT, `${URL}?limit=2`);
  assert.deepEqual(
    page.items.map((i) => i.matched_shipment),
    [
      { id: SHIP_IN, in_scope: true },
      { id: null, in_scope: false },
    ]
  );
  assert.equal(page.next_cursor, encodeCursor(statusBinding(SHOP, IMPORT), 5));
  // The page query binds the import and the shop on the results, then the cursor and limit + 1.
  assert.ok(first.queries[0].endsWith(JSON.stringify([IMPORT, SHOP, 0, 3])));
  assert.match(first.queries[0], /m\.merchant_id = l\.merchant_id/);
  assert.match(first.queries[0], /l\.merchant_id = r\.merchant_id/);
  const second = service({ rows: rows.slice(2), shipments });
  const next = await second.svc.list(actor, IMPORT, `${URL}?limit=2&cursor=${page.next_cursor}`);
  assert.deepEqual(
    next.items.map((i) => [i.normalized_waybill, i.status]),
    [['WB9', 'CARRIER_ONLY']]
  );
  assert.equal(next.next_cursor, null);
  assert.ok(second.queries[0].endsWith(JSON.stringify([IMPORT, SHOP, 5, 3])));
  assert.deepEqual(statusBinding(SHOP.toUpperCase(), IMPORT), [
    'waybill-processing-statuses',
    SHOP,
    IMPORT,
  ]);
});

test('AC-MAT-04-14 a statement status filters groups before paging and binds its cursor', async () => {
  assert.deepEqual(statusQuery(`${URL}?status=MATCHED`), {
    limit: 50,
    cursor: null,
    status: 'MATCHED',
  });
  assert.deepEqual(
    code(() => statusQuery(`${URL}?status=SOURCE_ONLY`)),
    [400, 'VALIDATION_ERROR', 'status:INVALID_FORMAT']
  );
  const sameImport = encodeCursor(statusBinding(SHOP, IMPORT), 1);
  assert.deepEqual(
    await failure(
      service({}).svc.list(actor, IMPORT, `${URL}?status=MATCHED&cursor=${sameImport}`)
    ),
    [400, 'VALIDATION_ERROR']
  );

  const filtered = service({
    rows: [group(2, { shipment_count: 1, shipment_id: SHIP_IN }), group(5)],
  });
  const page = await filtered.svc.list(actor, IMPORT, `${URL}?status=MATCHED&limit=1`);
  assert.equal(page.items[0].status, 'MATCHED');
  assert.equal(page.next_cursor, encodeCursor(statusBinding(SHOP, IMPORT, 'MATCHED'), 2));
  assert.match(filtered.queries[0], /HAVING[\s\S]+CASE[\s\S]+LIMIT/);
  assert.match(filtered.queries[0], /"MATCHED"/);

  const blocked = service({ status: 'BLOCKED', rows: [group(1)] });
  const empty = await blocked.svc.list(actor, IMPORT, `${URL}?status=MATCHED`);
  assert.equal(empty.import_status, 'BLOCKED');
  assert.deepEqual(empty.items, []);
  assert.equal(empty.next_cursor, null);
});
