import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { encodeCursor } from '../carrier-statements/statement-read-query';
import type { PrismaService } from '../prisma/prisma.service';
import { queueBinding, queueImportId, queueQuery } from './manual-queue-query';
import { linkedShipments, queueItem, type QueueRow } from './manual-queue-view';
import { ManualQueueService, statePredicate } from './manual-queue.service';

const SHOP = '11111111-2222-4333-8444-000000000001';
const USER = '11111111-2222-4333-8444-000000000002';
const IMPORT = '11111111-2222-4333-8444-000000000003';
const ACCOUNT = '11111111-2222-4333-8444-000000000004';
const SHIP_IN = '11111111-2222-4333-8444-000000000005';
const SHIP_OUT = '11111111-2222-4333-8444-000000000006';
const URL = `/api/v1/carrier-statements/imports/${IMPORT}/match-queue`;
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

const row = (n: number, extra: Partial<QueueRow> = {}): QueueRow => ({
  line_id: `11111111-2222-4333-8444-${String(100 + n).padStart(12, '0')}`,
  row_number: n,
  status: 'VALID',
  waybill: `WB${n}`,
  source_order_id: null,
  batch_ref: null,
  reported_on: '2026-12-01',
  auto_status: null,
  auto_reason: null,
  match_id: null,
  shipment_id: null,
  link_reason: null,
  linked_by: null,
  linked_at: null,
  ...extra,
});

const linked = (n: number, shipment: string) =>
  row(n, {
    match_id: `11111111-2222-4333-8444-${String(900 + n).padStart(12, '0')}`,
    shipment_id: shipment,
    link_reason: 'Mã vận đơn gõ sai',
    linked_by: USER,
    linked_at: new Date('2026-12-02T03:04:05.000Z'),
  });

test('AC-MAT-03-07 OPEN excludes automatic MATCHED and linked lines; LINKED keeps every link', () => {
  const open = statePredicate('OPEN');
  assert.match(open.sql, /m\.id IS NULL/);
  assert.match(open.sql, /r\.status IS NULL OR r\.status <> 'MATCHED'/);
  const link = statePredicate('LINKED');
  assert.equal(link.sql, 'm.id IS NOT NULL');
  assert.deepEqual(queueQuery(URL), { state: 'OPEN', limit: 50, cursor: null });
  assert.deepEqual(queueQuery(`${URL}?state=LINKED&limit=1`), {
    state: 'LINKED',
    limit: 1,
    cursor: null,
  });
});

test('AC-MAT-03-08 query, path id and cursor refusals name the field only', () => {
  assert.deepEqual(
    code(() => queueQuery(`${URL}?state=ALL`)),
    [400, 'VALIDATION_ERROR', 'state:INVALID_FORMAT']
  );
  assert.deepEqual(
    code(() => queueQuery(`${URL}?state=OPEN&state=LINKED`)),
    [400, 'VALIDATION_ERROR', 'state:DUPLICATE_PARAMETER']
  );
  assert.deepEqual(
    code(() => queueQuery(`${URL}?merchant_id=${SHOP}`)),
    [400, 'VALIDATION_ERROR', 'query:UNKNOWN_PARAMETER']
  );
  assert.deepEqual(
    code(() => queueQuery(`${URL}?limit=101`)),
    [400, 'VALIDATION_ERROR', 'limit:OUT_OF_RANGE']
  );
  assert.deepEqual(
    code(() => queueImportId('not-a-uuid')),
    [404, 'RESOURCE_NOT_FOUND']
  );
  assert.equal(queueImportId(IMPORT.toUpperCase()), IMPORT);
  assert.deepEqual(queueBinding(SHOP.toUpperCase(), IMPORT, 'OPEN'), [
    'match-queue',
    SHOP,
    IMPORT,
    'OPEN',
  ]);
});

test('AC-MAT-03-09 a link to a shipment outside the read scope hides its id', () => {
  const visible = new Set([SHIP_IN]);
  const shown = queueItem(linked(1, SHIP_IN), visible);
  assert.deepEqual(shown.active_match, {
    id: '11111111-2222-4333-8444-000000000901',
    shipment_id: SHIP_IN,
    shipment_in_scope: true,
    link_reason: 'Mã vận đơn gõ sai',
    linked_by: USER,
    linked_at: '2026-12-02T03:04:05.000Z',
  });
  const hidden = queueItem(linked(2, SHIP_OUT), visible);
  assert.equal(hidden.active_match?.shipment_id, null);
  assert.equal(hidden.active_match?.shipment_in_scope, false);
  assert.ok(!JSON.stringify(hidden).includes(SHIP_OUT));
  const open = queueItem(
    row(3, { auto_status: 'AMBIGUOUS', auto_reason: 'AMBIGUOUS_CANDIDATES' }),
    visible
  );
  assert.deepEqual(open.auto_match, { status: 'AMBIGUOUS', reason: 'AMBIGUOUS_CANDIDATES' });
  assert.equal(open.active_match, null);
  assert.equal(queueItem(row(4), visible).auto_match, null);
  assert.deepEqual(linkedShipments([linked(1, SHIP_IN), linked(2, SHIP_IN), row(3)]), [SHIP_IN]);
});

type Stub = {
  perms: string[];
  role?: string;
  status?: string;
  found?: boolean;
  rows?: QueueRow[];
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
        role: stub.role ?? 'ACCOUNTANT',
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
      // Plain values only: the state predicate is a nested Prisma.Sql fragment.
      const plain = values.filter((v) => typeof v !== 'object');
      queries.push(strings.join('?') + JSON.stringify(plain));
      return stub.rows ?? [];
    },
    shipment: { findMany: async () => stub.shipments ?? [] },
    warehouse: { findMany: async () => [{ id: 'w1-id', code: 'W1' }] },
    branch: { findMany: async () => [] },
  };
  const db = { $transaction: async (run: (t: unknown) => unknown) => run(tx) };
  return { svc: new ManualQueueService(db as unknown as PrismaService), queries };
}

const PERM = 'reconciliation:run_review_audit';
const failure = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (err: CanonicalApiException) => [
      err.getStatus(),
      (err.getResponse() as { error: { code: string } }).error.code,
    ]
  );

test('AC-MAT-03-09 a role without the permission is 403 before the query is read', async () => {
  const { svc, queries } = service({ perms: ['reconciliation:import_settlement_bank'] });
  assert.deepEqual(await failure(svc.list(actor, IMPORT, `${URL}?state=bad`)), [403, 'FORBIDDEN']);
  assert.equal(queries.length, 0);
});

test('AC-MAT-03-08 an unknown or out-of-scope import is 404 and a BLOCKED one 409', async () => {
  assert.deepEqual(
    await failure(service({ perms: [PERM], found: false }).svc.list(actor, IMPORT, URL)),
    [404, 'RESOURCE_NOT_FOUND']
  );
  assert.deepEqual(
    await failure(service({ perms: [PERM], status: 'BLOCKED' }).svc.list(actor, IMPORT, URL)),
    [409, 'IMPORT_NOT_STAGED']
  );
  const cursor = encodeCursor(queueBinding(SHOP, IMPORT, 'LINKED'), 1);
  assert.deepEqual(
    await failure(service({ perms: [PERM] }).svc.list(actor, IMPORT, `${URL}?cursor=${cursor}`)),
    [400, 'VALIDATION_ERROR']
  );
});

test('AC-MAT-03-07 pages by row number with a cursor bound to the import and state', async () => {
  const rows = [
    row(2),
    row(5, { status: 'WARNING', auto_status: 'NO_MATCH', auto_reason: 'NO_CANDIDATE' }),
  ];
  const first = service({ perms: [PERM], rows });
  const page = await first.svc.list(actor, IMPORT, `${URL}?limit=1`);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].row_number, 2);
  assert.equal(page.next_cursor, encodeCursor(queueBinding(SHOP, IMPORT, 'OPEN'), 2));
  assert.deepEqual(
    [page.import_id, page.carrier_account_id, page.state],
    [IMPORT, ACCOUNT, 'OPEN']
  );
  // The query binds the shop, the import, the row after the cursor and limit + 1.
  assert.match(first.queries[0], /l\.status IN \('VALID', 'WARNING'\)/);
  assert.ok(first.queries[0].endsWith(JSON.stringify([IMPORT, SHOP, 0, 2])));
  const second = service({ perms: [PERM], rows: rows.slice(1) });
  const next = await second.svc.list(actor, IMPORT, `${URL}?limit=1&cursor=${page.next_cursor}`);
  assert.deepEqual(
    next.items.map((i) => [i.row_number, i.status, i.auto_match?.status]),
    [[5, 'WARNING', 'NO_MATCH']]
  );
  assert.equal(next.next_cursor, null);
  assert.ok(second.queries[0].endsWith(JSON.stringify([IMPORT, SHOP, 2, 2])));
});

test('AC-MAT-03-09 the LINKED page names only shipments in the reader order scope', async () => {
  const { svc } = service({
    perms: [PERM],
    rows: [linked(1, SHIP_IN), linked(2, SHIP_OUT)],
    shipments: [
      { id: SHIP_IN, branch_id: null, warehouse_id: 'W1' },
      { id: SHIP_OUT, branch_id: null, warehouse_id: 'W2' },
    ],
  });
  const page = await svc.list(actor, IMPORT, `${URL}?state=LINKED`);
  assert.deepEqual(
    page.items.map((i) => [i.active_match?.shipment_id, i.active_match?.shipment_in_scope]),
    [
      [SHIP_IN, true],
      [null, false],
    ]
  );
});
