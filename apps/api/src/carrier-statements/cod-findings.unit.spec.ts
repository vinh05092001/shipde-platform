import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import { registerCodCheckGuard } from './cod-check-guard';
import { resultItem, type StoredFinding } from './cod-check-rules';
import { codFindingsBinding, codFindingsQuery } from './cod-findings-query';
import { CodFindingsService } from './cod-findings.service';
import { encodeCursor } from './statement-read-query';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const IMPORT = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const SHIP = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;
const URL = `/api/v1/carrier-statements/imports/${IMPORT}/cod-findings`;
const PERM = 'reconciliation:run_review_audit';
const actor = { merchantId: SHOP, userId: USER, sessionId: 'sess', role: 'ACCOUNTANT' as any };
const at = new Date('2026-12-03T09:00:00.000Z');

const stored = (n: number, outcome: string, extra: Partial<StoredFinding> = {}): StoredFinding => ({
  row_number: n,
  waybill: `GH${n}`,
  shipment_id: SHIP(n),
  shipment_status: 'DELIVERED',
  outcome,
  carrier_cod_vnd: 100n,
  expected_cod_vnd: 100n,
  difference_vnd: 0n,
  suspected_amount_vnd: 0n,
  created_by: USER,
  created_at: at,
  ...extra,
});
const short = (n: number) =>
  stored(n, 'COD_SHORT', { carrier_cod_vnd: 70n, difference_vnd: -30n, suspected_amount_vnd: 30n });
const none = (n: number) =>
  stored(n, 'NO_SHIPMENT', {
    shipment_id: null,
    shipment_status: null,
    expected_cod_vnd: null,
    difference_vnd: null,
  });
const unverifiable = (n: number) =>
  stored(n, 'UNVERIFIABLE', {
    shipment_status: 'IN_TRANSIT',
    expected_cod_vnd: null,
    difference_vnd: null,
  });
/** Impossible under the CHECK: a COD_OVER row whose difference does not hold. */
const broken = (n: number) =>
  stored(n, 'COD_OVER', { carrier_cod_vnd: 150n, difference_vnd: 10n, suspected_amount_vnd: 10n });

type Stub = {
  perms?: string[];
  status?: string;
  found?: boolean;
  rows?: StoredFinding[];
  warehouses?: string[];
  shipments?: { id: string; branch_id: null; warehouse_id: string }[];
};

function service(stub: Stub) {
  const calls = { findMany: [] as any[], writes: 0 };
  const rows = stub.rows ?? [];
  // By default every stored shipment still exists in WH-A.
  const defaultShipments = rows.flatMap((r) =>
    r.shipment_id ? [{ id: r.shipment_id, branch_id: null, warehouse_id: 'WH-A' }] : []
  );
  const later = new Date(Date.now() + 3_600_000);
  const write = async () => {
    calls.writes += 1;
  };
  const tx = {
    deviceSession: {
      findFirst: async () => ({ status: 'ACTIVE', expires_at: later, last_active_at: new Date() }),
    },
    user: {
      findFirst: async () => ({
        status: 'ACTIVE',
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: ['*'],
        warehouse_scopes: stub.warehouses ?? ['*'],
        carrier_account_scopes: ['*'],
      }),
    },
    role: {
      findFirst: async () => ({
        permissions: (stub.perms ?? [PERM]).map((c) => ({ permission: { code: c } })),
      }),
    },
    carrierStatementImport: {
      findFirst: async (q: any) =>
        stub.found === false || q.where.id !== IMPORT || q.where.merchant_id !== SHOP
          ? null
          : { id: IMPORT, carrier_account_id: ACCOUNT, status: stub.status ?? 'STAGED' },
    },
    codFinding: {
      findFirst: async () => (rows.length ? { id: 'x' } : null),
      findMany: async (q: any) => {
        calls.findMany.push(q);
        if (q.distinct) return rows.filter((r) => r.shipment_id).map((r) => r);
        const after = q.where.row_number?.gt ?? 0;
        return rows
          .filter(
            (r) => r.row_number > after && (!q.where.outcome || r.outcome === q.where.outcome)
          )
          .slice(0, q.take);
      },
      createMany: write,
      create: write,
      update: write,
    },
    shipment: {
      findMany: async (q: any) =>
        (stub.shipments ?? defaultShipments).filter((s) => q.where.id.in.includes(s.id)),
    },
    warehouse: {
      findMany: async (q: any) =>
        ['WH-A', 'WH-B']
          .filter((c) => q.where.OR.some((o: any) => o.code?.in.includes(c)))
          .map((code) => ({ id: `id-${code}`, code })),
    },
    branch: { findMany: async () => [] },
    auditLog: { create: write },
  };
  const db = { $transaction: async (run: (t: unknown) => unknown) => run(tx) };
  return { svc: new CodFindingsService(db as unknown as PrismaService), calls };
}

const failure = async (p: Promise<unknown>) =>
  p.then(
    () => null,
    (err: CanonicalApiException) => {
      const body = err.getResponse() as { error: { code: string; fields?: any[] } };
      const fields = (body.error.fields ?? []).map((f) => `${f.field}:${f.code}`);
      return [err.getStatus(), body.error.code, ...fields];
    }
  );

test('AC-AUD-02-06 items carry amounts only on a consistent compared outcome', () => {
  assert.deepEqual(resultItem(short(2)), {
    row_number: 2,
    waybill: 'GH2',
    shipment_id: SHIP(2),
    shipment_status: 'DELIVERED',
    outcome: 'COD_SHORT',
    carrier_cod_vnd: 70,
    expected_cod_vnd: 100,
    difference_vnd: -30,
    suspected_amount_vnd: 30,
  });
  const missing = resultItem(none(3));
  assert.deepEqual(
    [missing.outcome, missing.shipment_id, missing.expected_cod_vnd, missing.suspected_amount_vnd],
    ['NO_SHIPMENT', null, null, null]
  );
  assert.equal(resultItem(unverifiable(4)).difference_vnd, null);
  const bad = resultItem(broken(5));
  assert.deepEqual(
    [bad.outcome, bad.expected_cod_vnd, bad.difference_vnd, bad.suspected_amount_vnd],
    ['UNVERIFIABLE', null, null, null],
    'a broken compared row fails closed'
  );
  assert.throws(
    () => resultItem(stored(6, 'WHATEVER')),
    (e: CanonicalApiException) => {
      return e.getStatus() === 500;
    }
  );
});

test('AC-AUD-02-06 lists every outcome in row order and pages with a bound cursor', async () => {
  const rows = [stored(1, 'MATCHED'), short(2), none(3), unverifiable(4)];
  const all = await service({ rows }).svc.list(actor, IMPORT, URL);
  assert.deepEqual(
    all.items.map((i) => [i.row_number, i.outcome]),
    [
      [1, 'MATCHED'],
      [2, 'COD_SHORT'],
      [3, 'NO_SHIPMENT'],
      [4, 'UNVERIFIABLE'],
    ]
  );
  assert.deepEqual([all.import_id, all.carrier_account_id, all.outcome], [IMPORT, ACCOUNT, null]);
  assert.equal(all.next_cursor, null);

  const seen: number[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 5; i++) {
    const tail: string = cursor ? `&cursor=${cursor}` : '';
    const page = await service({ rows }).svc.list(actor, IMPORT, `${URL}?limit=1${tail}`);
    seen.push(...page.items.map((x) => x.row_number));
    cursor = page.next_cursor;
    if (cursor === null) break;
    assert.equal(cursor, encodeCursor(codFindingsBinding(SHOP, IMPORT, null), seen.at(-1)!));
  }
  assert.deepEqual(seen, [1, 2, 3, 4], 'the cursor walks every row once and ends with null');
});

test('AC-AUD-02-06 a filter lists only its outcome; a broken row is never under a COD filter', async () => {
  const rows = [stored(1, 'MATCHED'), short(2), broken(3), short(4)];
  const { svc, calls } = service({ rows });
  const page = await svc.list(actor, IMPORT, `${URL}?outcome=COD_SHORT`);
  assert.deepEqual(
    page.items.map((i) => [i.row_number, i.outcome]),
    [
      [2, 'COD_SHORT'],
      [4, 'COD_SHORT'],
    ]
  );
  assert.equal(page.outcome, 'COD_SHORT');
  const query = calls.findMany.at(-1);
  assert.deepEqual(query.where, { import_id: IMPORT, merchant_id: SHOP, outcome: 'COD_SHORT' });
  assert.deepEqual([query.take, query.orderBy], [51, { row_number: 'asc' }]);
  const over = await service({ rows }).svc.list(actor, IMPORT, `${URL}?outcome=COD_OVER`);
  assert.deepEqual(over.items, [], 'the broken COD_OVER row is not listed as COD_OVER');
  const unfiltered = await service({ rows }).svc.list(actor, IMPORT, URL);
  assert.equal(unfiltered.items[2].outcome, 'UNVERIFIABLE');
});

test('AC-AUD-02-07 query, cursor, state and id refusals', async () => {
  const bad = (q: string) => failure(service({ rows: [short(1)] }).svc.list(actor, IMPORT, q));
  assert.deepEqual(await bad(`${URL}?outcome=SHORT`), [
    400,
    'VALIDATION_ERROR',
    'outcome:INVALID_FORMAT',
  ]);
  assert.deepEqual(await bad(`${URL}?outcome=MATCHED&outcome=MATCHED`), [
    400,
    'VALIDATION_ERROR',
    'outcome:DUPLICATE_PARAMETER',
  ]);
  assert.deepEqual(await bad(`${URL}?state=OPEN`), [
    400,
    'VALIDATION_ERROR',
    'query:UNKNOWN_PARAMETER',
  ]);
  assert.deepEqual(await bad(`${URL}?limit=101`), [400, 'VALIDATION_ERROR', 'limit:OUT_OF_RANGE']);
  const other = encodeCursor(codFindingsBinding(SHOP, IMPORT, 'COD_OVER'), 1);
  assert.deepEqual(await bad(`${URL}?outcome=COD_SHORT&cursor=${other}`), [
    400,
    'VALIDATION_ERROR',
    'cursor:INVALID_CURSOR',
  ]);
  assert.deepEqual(codFindingsQuery(URL), { outcome: null, limit: 50, cursor: null });
  assert.deepEqual(await failure(service({ status: 'BLOCKED' }).svc.list(actor, IMPORT, URL)), [
    409,
    'IMPORT_NOT_STAGED',
  ]);
  assert.deepEqual(await failure(service({ rows: [] }).svc.list(actor, IMPORT, URL)), [
    409,
    'COD_CHECK_NOT_RUN',
  ]);
  for (const id of ['invalid', SHIP(9)]) {
    assert.deepEqual(await failure(service({ rows: [short(1)] }).svc.list(actor, id, URL)), [
      404,
      'RESOURCE_NOT_FOUND',
    ]);
  }
  const foreign = { ...actor, merchantId: SHIP(8) };
  assert.deepEqual(await failure(service({ rows: [short(1)] }).svc.list(foreign, IMPORT, URL)), [
    404,
    'RESOURCE_NOT_FOUND',
  ]);
});

test('AC-AUD-02-07 the route guard refuses a GET or HEAD body and rewrites %FF', () => {
  let mw: (req: any, res: any, next: () => void) => void = () => {};
  registerCodCheckGuard({ use: (fn: typeof mw) => (mw = fn) });
  const call = (method: string, headers: Record<string, string>, url = URL) => {
    const out = { status: 0, body: '', next: false, url: '' };
    const req = { method, url, headers, resume() {} };
    const res = { writeHead: (s: number) => (out.status = s), end: (b: string) => (out.body = b) };
    mw(req, res, () => (out.next = true));
    out.url = req.url;
    return out;
  };
  for (const method of ['GET', 'HEAD']) {
    const refused = call(method, { 'content-length': '2' });
    assert.equal(refused.status, 400, method);
    assert.equal(JSON.parse(refused.body).error.fields[0].code, 'NOT_ALLOWED');
    assert.equal(call(method, { 'transfer-encoding': 'chunked' }).status, 400, method);
    assert.equal(call(method, {}).next, true, method);
  }
  assert.equal(call('PUT', { 'content-length': '2' }).next, true, 'other methods are untouched');
  const odd = call('GET', {}, '/api/v1/carrier-statements/imports/%FF/cod-findings?limit=1');
  assert.equal(odd.url, '/api/v1/carrier-statements/imports/invalid/cod-findings?limit=1');
});

test('AC-AUD-02-08 a stored shipment outside the order scope refuses every page', async () => {
  const rows = [short(1), short(2)];
  const shipments = [
    { id: SHIP(1), branch_id: null, warehouse_id: 'WH-A' },
    { id: SHIP(2), branch_id: null, warehouse_id: 'WH-B' },
  ];
  // Row 2 (WH-B) is on the second page; the first page is still refused.
  const denied = service({ rows, shipments, warehouses: ['WH-A'] });
  assert.deepEqual(await failure(denied.svc.list(actor, IMPORT, `${URL}?limit=1`)), [
    403,
    'FORBIDDEN',
  ]);
  assert.equal(denied.calls.writes, 0, 'nothing is written');
  // A shipment deleted since the check: only a tenant-wide reader may still list it.
  const gone = service({ rows, shipments: [shipments[0]], warehouses: ['WH-A', 'WH-B'] });
  assert.deepEqual(await failure(gone.svc.list(actor, IMPORT, URL)), [403, 'FORBIDDEN']);
  const allowed = service({ rows, shipments, warehouses: ['WH-A', 'WH-B'] });
  assert.equal((await allowed.svc.list(actor, IMPORT, URL)).items.length, 2);
  assert.equal(allowed.calls.writes, 0);
});

test('AC-AUD-02-08 a role without the permission is 403 before the query is read', async () => {
  const { svc, calls } = service({ perms: ['reconciliation:import_settlement_bank'] });
  assert.deepEqual(await failure(svc.list(actor, IMPORT, `${URL}?outcome=bad`)), [
    403,
    'FORBIDDEN',
  ]);
  assert.equal(calls.findMany.length, 0);
});
