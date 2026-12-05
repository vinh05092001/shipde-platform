import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { encodeCursor } from '../carrier-statements/statement-read-query';
import type { PrismaService } from '../prisma/prisma.service';
import { answerLinesBody, registerStatementMatchGuard } from './statement-match-guard';
import {
  lineItem,
  linesBinding,
  linesImportId,
  linesQuery,
  pageShipments,
  type StoredLine,
} from './statement-match-lines';
import { StatementMatchLinesService } from './statement-match-lines.service';

const SHOP = '11111111-2222-4333-8444-000000000001';
const USER = '11111111-2222-4333-8444-000000000002';
const IMPORT = '11111111-2222-4333-8444-000000000003';
const ACCOUNT = '11111111-2222-4333-8444-000000000004';
const SHIP_IN = '11111111-2222-4333-8444-000000000005';
const SHIP_OUT = '11111111-2222-4333-8444-000000000006';
const URL = `/api/v1/carrier-statements/imports/${IMPORT}/waybill-matches`;
const PERM = 'reconciliation:run_review_audit';
const actor = { merchantId: SHOP, userId: USER, sessionId: 'sess', role: 'ACCOUNTANT' };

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

const matched = (n: number, shipment: string): StoredLine => ({
  row_number: n,
  waybill: `GHN${n}`,
  rule: 'PRIMARY_EXACT',
  status: 'MATCHED',
  reason: null,
  shipment_id: shipment,
});
const missed = (n: number): StoredLine => ({
  row_number: n,
  waybill: `GHN${n}`,
  rule: 'SECONDARY_EXACT',
  status: 'NO_MATCH',
  reason: 'NO_SOURCE_ORDER_ID',
  shipment_id: null,
});

type Stub = {
  perms: string[];
  status?: string;
  found?: boolean;
  rows?: StoredLine[];
  shipments?: Array<{ id: string; branch_id: string | null; warehouse_id: string | null }>;
};

/** A stand-in transaction: the actor re-read, the user, the import, the page and the scope reads. */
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
        permissions: stub.perms.map((c) => ({ permission: { code: c } })),
      }),
    },
    carrierStatementImport: {
      findFirst: async () =>
        stub.found === false
          ? null
          : { id: IMPORT, status: stub.status ?? 'STAGED', carrier_account_id: ACCOUNT },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push(strings.join('?') + JSON.stringify(values));
      return stub.rows ?? [];
    },
    shipment: { findMany: async () => stub.shipments ?? [] },
    warehouse: { findMany: async () => [{ id: 'w1-id', code: 'W1' }] },
    branch: { findMany: async () => [] },
  };
  const db = { $transaction: async (run: (t: unknown) => unknown) => run(tx) };
  return { svc: new StatementMatchLinesService(db as unknown as PrismaService), queries };
}

test('AC-MAT-01-16 pages by row number with a cursor bound to the shop and the import', async () => {
  const rows = [matched(2, SHIP_IN), missed(5)];
  const first = service({
    perms: [PERM],
    rows,
    shipments: [{ id: SHIP_IN, branch_id: null, warehouse_id: 'W1' }],
  });
  const page = await first.svc.list(actor, IMPORT, `${URL}?limit=1`);
  assert.deepEqual(page.items, [
    {
      row_number: 2,
      waybill: 'GHN2',
      rule: 'PRIMARY_EXACT',
      status: 'MATCHED',
      reason: null,
      shipment_id: SHIP_IN,
      shipment_in_scope: true,
    },
  ]);
  assert.deepEqual([page.import_id, page.carrier_account_id], [IMPORT, ACCOUNT]);
  assert.equal(page.next_cursor, encodeCursor(linesBinding(SHOP, IMPORT), 2));
  // The read binds the import, the shop, the row after the cursor and limit + 1; it never writes.
  assert.match(first.queries[0], /FROM waybill_match_results/);
  assert.ok(first.queries[0].endsWith(JSON.stringify([IMPORT, SHOP, 0, 2])));
  const second = service({ perms: [PERM], rows: rows.slice(1) });
  const next = await second.svc.list(actor, IMPORT, `${URL}?limit=1&cursor=${page.next_cursor}`);
  assert.deepEqual(
    next.items.map((i) => [i.row_number, i.rule, i.status, i.reason, i.shipment_id]),
    [[5, 'SECONDARY_EXACT', 'NO_MATCH', 'NO_SOURCE_ORDER_ID', null]]
  );
  assert.equal(next.next_cursor, null);
  assert.ok(second.queries[0].endsWith(JSON.stringify([IMPORT, SHOP, 2, 2])));
  // An import not matched yet is an empty page.
  const empty = await service({ perms: [PERM] }).svc.list(actor, IMPORT, URL);
  assert.deepEqual([empty.items, empty.next_cursor], [[], null]);
});

test('AC-MAT-01-16 a cursor of another import or shop is 400 INVALID_CURSOR', async () => {
  const other = encodeCursor(linesBinding(ACCOUNT, IMPORT), 1);
  assert.deepEqual(
    await failure(service({ perms: [PERM] }).svc.list(actor, IMPORT, `${URL}?cursor=${other}`)),
    [400, 'VALIDATION_ERROR']
  );
  const queue = encodeCursor(['match-queue', SHOP, IMPORT, 'OPEN'], 1);
  assert.deepEqual(
    await failure(service({ perms: [PERM] }).svc.list(actor, IMPORT, `${URL}?cursor=${queue}`)),
    [400, 'VALIDATION_ERROR']
  );
});

test('AC-MAT-01-17 a matched shipment outside the order scope is withheld, not named', async () => {
  const { svc } = service({
    perms: [PERM],
    rows: [matched(1, SHIP_IN), matched(2, SHIP_OUT), missed(3)],
    shipments: [
      { id: SHIP_IN, branch_id: null, warehouse_id: 'W1' },
      { id: SHIP_OUT, branch_id: null, warehouse_id: 'W2' },
    ],
  });
  const page = await svc.list(actor, IMPORT, URL);
  assert.deepEqual(
    page.items.map((i) => [i.status, i.shipment_id, i.shipment_in_scope]),
    [
      ['MATCHED', SHIP_IN, true],
      ['MATCHED', null, false],
      ['NO_MATCH', null, true],
    ]
  );
  assert.ok(!JSON.stringify(page).includes(SHIP_OUT));
  assert.equal(lineItem(matched(4, SHIP_OUT), new Set()).shipment_in_scope, false);
  assert.deepEqual(pageShipments([matched(1, SHIP_IN), matched(2, SHIP_IN), missed(3)]), [SHIP_IN]);
});

test('AC-MAT-01-17 permission first, then the import: 403, 404, 409', async () => {
  const denied = service({ perms: ['reconciliation:import_settlement_bank'] });
  assert.deepEqual(await failure(denied.svc.list(actor, IMPORT, `${URL}?bad=1`)), [
    403,
    'FORBIDDEN',
  ]);
  assert.equal(denied.queries.length, 0);
  assert.deepEqual(
    await failure(service({ perms: [PERM], found: false }).svc.list(actor, IMPORT, URL)),
    [404, 'RESOURCE_NOT_FOUND']
  );
  const blocked = service({ perms: [PERM], status: 'BLOCKED' });
  assert.deepEqual(await failure(blocked.svc.list(actor, IMPORT, URL)), [409, 'IMPORT_NOT_STAGED']);
  assert.equal(blocked.queries.length, 0);
});

test('AC-MAT-01-17 path id and query refusals name the field only', () => {
  assert.deepEqual(
    code(() => linesImportId('not-a-uuid')),
    [404, 'RESOURCE_NOT_FOUND']
  );
  assert.equal(linesImportId(IMPORT.toUpperCase()), IMPORT);
  assert.deepEqual(linesQuery(URL), { limit: 50, cursor: null });
  assert.deepEqual(
    code(() => linesQuery(`${URL}?secret=GHN1`)),
    [400, 'VALIDATION_ERROR', 'query:UNKNOWN_PARAMETER']
  );
  assert.deepEqual(
    code(() => linesQuery(`${URL}?limit=1&limit=2`)),
    [400, 'VALIDATION_ERROR', 'limit:DUPLICATE_PARAMETER']
  );
  assert.deepEqual(
    code(() => linesQuery(`${URL}?limit=101`)),
    [400, 'VALIDATION_ERROR', 'limit:OUT_OF_RANGE']
  );
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

function guard() {
  let mw: Middleware | null = null;
  registerStatementMatchGuard({ use: (fn: Middleware) => (mw = fn) });
  return mw as unknown as Middleware;
}

function request(method: string, headers: Record<string, string>, url = URL) {
  let resumed = false;
  const req = { method, url, headers: { ...headers }, resume: () => (resumed = true) };
  return { req, resumed: () => resumed };
}

function response() {
  const out: { status?: number; body?: string } = {};
  const res = {
    writeHead: (status: number) => (out.status = status),
    end: (body: string) => (out.body = body),
  };
  return { res: res as unknown as ServerResponse, out };
}

test('AC-MAT-01-17 a GET body is drained unread and answered 400 only by the controller', () => {
  const mw = guard();
  const { req, resumed } = request('GET', { 'content-length': '5' });
  let passed = false;
  const early = response();
  mw(req, early.res, () => (passed = true));
  // Passed on to the session and permission guards; nothing answered yet, body headers dropped.
  assert.ok(passed && resumed());
  assert.equal(early.out.status, undefined);
  assert.equal((req.headers as IncomingMessage['headers'])['content-length'], undefined);
  const late = response();
  assert.equal(answerLinesBody(req, late.res), true);
  assert.equal(late.out.status, 400);
  assert.match(late.out.body ?? '', /"field":"body","code":"NOT_ALLOWED"/);
  // A GET without a body is not refused; a POST with a body is still refused at once (A2 D13).
  const plain = request('GET', {});
  mw(plain.req, response().res, () => undefined);
  assert.equal(answerLinesBody(plain.req, response().res), false);
  const post = response();
  let postPassed = false;
  mw(request('POST', { 'content-length': '2' }).req, post.res, () => (postPassed = true));
  assert.equal(postPassed, false);
  assert.equal(post.out.status, 400);
});
