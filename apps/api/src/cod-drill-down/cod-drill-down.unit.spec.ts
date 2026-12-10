import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { drillRule, sourceRow, type SourceRecord } from './cod-drill-down-view';
import { rewriteDrillDownPath } from './cod-drill-down-path-guard';
import { CodDrillDownController } from './cod-drill-down.controller';
import { CodDrillDownService } from './cod-drill-down.service';

const SHIPMENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const statement = {
  carrier_account_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  period_start: new Date('2026-11-01T00:00:00Z'),
  period_end: new Date('2026-11-30T00:00:00Z'),
  checksum: 'f'.repeat(64),
  status: 'DRAFT',
  created_at: new Date('2026-12-01T02:00:00Z'),
};
const record = (over: Partial<SourceRecord> = {}): SourceRecord => ({
  id: 'r-1',
  statement_id: 'st-1',
  line_number: 7,
  tracking_code: 'GHN123',
  order_code: null,
  fee_type: 'COD',
  cod_collected: 200_000n,
  cod_paid_at: new Date('2026-12-02T00:00:00Z'),
  match_status: 'MATCHED_EXACT',
  statement,
  ...over,
});

test('AC-REP-01-01 a source row carries its file evidence and whether the rule counted it', () => {
  assert.deepEqual(sourceRow(record()), {
    statement_row_id: 'r-1',
    statement_id: 'st-1',
    line_number: 7,
    tracking_code: 'GHN123',
    order_code: null,
    fee_type: 'COD',
    cod_collected_vnd: 200_000,
    cod_paid_at: '2026-12-02',
    match_status: 'MATCHED_EXACT',
    counted: true,
    evidence: {
      carrier_account_id: statement.carrier_account_id,
      period_start: '2026-11-01',
      period_end: '2026-11-30',
      file_sha256: 'f'.repeat(64),
      statement_status: 'DRAFT',
      imported_at: '2026-12-01T02:00:00.000Z',
    },
  });
  const fuzzy = sourceRow(record({ match_status: 'MATCHED_FUZZY', cod_paid_at: null }));
  assert.equal(fuzzy.counted, false);
  assert.equal(fuzzy.cod_paid_at, null);
  // No raw carrier payload leaves the API (D6).
  assert.equal('raw_data' in fuzzy, false);
  // An amount that cannot be shown exactly fails instead of being rounded.
  assert.throws(() => sourceRow(record({ cod_collected: 2n ** 60n })), RangeError);
});

test('AC-REP-01-01 the rule counts exact rows and the rows it left out', () => {
  assert.deepEqual(
    drillRule([
      { match_status: 'MATCHED_EXACT', rows: 2 },
      { match_status: 'MATCHED_FUZZY', rows: 1 },
      { match_status: 'AMBIGUOUS', rows: 3 },
    ]),
    {
      rule_id: 'FEAT-COD-01/D5',
      counted_match_status: 'MATCHED_EXACT',
      counted_row_count: 2,
      excluded_row_count: 4,
    }
  );
  assert.equal(drillRule([]).counted_row_count, 0);
});

test('AC-REP-01-04 an undecodable shipment id becomes the fixed unknown id', () => {
  assert.equal(
    rewriteDrillDownPath('/api/v1/cod-ledger/%FF/drill-down?x=1'),
    '/api/v1/cod-ledger/invalid/drill-down?x=1'
  );
  assert.equal(
    rewriteDrillDownPath('http://h/API/V1/COD-LEDGER/%E0%A4/drill-down/'),
    'http://h/API/V1/COD-LEDGER/invalid/drill-down/'
  );
  const ok = `/api/v1/cod-ledger/${SHIPMENT}/drill-down`;
  assert.equal(rewriteDrillDownPath(ok), ok);
  assert.equal(rewriteDrillDownPath('/api/v1/cod-ledger?page=%FF'), '/api/v1/cod-ledger?page=%FF');
});

type Calls = { shipment: unknown[]; rows: unknown[]; promoted: unknown[][] };

function service(opts: { role?: string; perms?: string[]; shipment?: object | null }) {
  const calls: Calls = { shipment: [], rows: [], promoted: [] };
  const future = new Date(Date.now() + 3_600_000);
  const tx = {
    deviceSession: {
      findFirst: async () => ({ status: 'ACTIVE', expires_at: future, last_active_at: new Date() }),
    },
    user: {
      findUnique: async () => ({
        status: 'active',
        merchant_id: 'm',
        role: opts.role ?? 'OWNER',
        custom_role_id: null,
      }),
      findFirst: async () => ({ store_scopes: ['*'], warehouse_scopes: ['*'] }),
    },
    shipment: {
      findFirst: async (args: unknown) => {
        calls.shipment.push(args);
        return opts.shipment === undefined
          ? {
              id: SHIPMENT,
              tracking_code: 'GHN123',
              order_code: 'ORD-1',
              carrier_code: 'GHN',
              cod_amount: 250_000n,
              delivered_at: null,
            }
          : opts.shipment;
      },
    },
    $queryRaw: async (_strings: TemplateStringsArray, source: Prisma.Sql) => {
      calls.promoted.push(source.values);
      return []; // No promoted report; exercise the legacy exact/fuzzy evidence path.
    },
    statementRow: {
      groupBy: async (args: { by: string[] }) =>
        args.by[0] === 'statement_id'
          ? [{ statement_id: 'st-1', _sum: { cod_collected: 200_000n } }]
          : [
              { match_status: 'MATCHED_EXACT', _count: { _all: 1 } },
              { match_status: 'MATCHED_FUZZY', _count: { _all: 1 } },
            ],
      findMany: async (args: unknown) => {
        calls.rows.push(args);
        return [record(), record({ id: 'r-2', line_number: 8, match_status: 'MATCHED_FUZZY' })];
      },
    },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    getActorPermissions: async () => opts.perms ?? ['reconciliation:run_review_audit'],
  };
  const svc = new CodDrillDownService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { svc, calls };
}

const actor = { userId: 'u', merchantId: 'm', sessionId: 's', role: 'OWNER' } as ActorContext;

async function rejects(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (e: unknown) => {
    assert.ok(e instanceof CanonicalApiException);
    assert.equal(e.getStatus(), status);
    assert.equal((e.getResponse() as { error: { code: string } }).error.code, code);
    return true;
  });
}

test('AC-REP-01-01 the drill-down summary is the ledger line of the counted rows', async () => {
  const { svc, calls } = service({});
  const out = await svc.drill(actor, SHIPMENT.toUpperCase());
  assert.equal(out.summary.state, 'SHORT');
  assert.equal(out.summary.carrier_reported_cod_vnd, 200_000);
  assert.equal(out.summary.difference_vnd, -50_000);
  assert.deepEqual(
    out.source_rows.map((r) => [r.line_number, r.counted]),
    [
      [7, true],
      [8, false],
    ]
  );
  assert.equal(out.rule.excluded_row_count, 1);
  assert.equal(out.source_rows_truncated, false);
  assert.deepEqual(calls.promoted, [['m', [SHIPMENT]]]);
  // Tenant and ledger filters on the shipment; statement rows only from this shop's statements.
  assert.deepEqual((calls.shipment[0] as { where: { AND: unknown[] } }).where.AND[0], {
    id: SHIPMENT,
    merchant_id: 'm',
    current_status: 'DELIVERED',
    cod_amount: { gt: 0n },
  });
  assert.deepEqual((calls.rows[0] as { where: unknown }).where, {
    matched_shipment_id: SHIPMENT,
    statement: { merchant_id: 'm' },
  });
});

test('AC-REP-01-03 authorization comes before the id; unknown and malformed ids are 404', async () => {
  const denied = service({ perms: [] });
  await rejects(denied.svc.drill(actor, '%bad'), 403, 'FORBIDDEN');
  assert.equal(denied.calls.shipment.length, 0);
  const malformed = service({});
  await rejects(malformed.svc.drill(actor, 'invalid'), 404, 'NOT_FOUND');
  assert.equal(malformed.calls.shipment.length, 0);
  await rejects(service({ shipment: null }).svc.drill(actor, SHIPMENT), 404, 'NOT_FOUND');
  await rejects(service({ role: 'PLATFORM_ADMIN' }).svc.drill(actor, SHIPMENT), 403, 'FORBIDDEN');
});

test('AC-REP-01-05 a query parameter is 400 even past the parser key limit', async () => {
  let drilled = 0;
  const drill = { drill: async () => (drilled++, {}) } as unknown as CodDrillDownService;
  const ctl = new CodDrillDownController(drill);
  const res = { status: () => res, setHeader: () => res, end: () => res } as never;
  const call = (query: string, parsed: Record<string, unknown> = {}) =>
    ctl.get(
      { actorContext: actor, originalUrl: `/api/v1/cod-ledger/${SHIPMENT}/drill-down${query}` },
      res,
      SHIPMENT,
      parsed
    );
  // node:querystring keeps only the first 1000 `&` pieces, so Express parses this to {}.
  await rejects(call(`?${'&'.repeat(1000)}merchant_id=m2`), 400, 'VALIDATION_ERROR');
  await rejects(call('?x'), 400, 'VALIDATION_ERROR');
  await rejects(call('', { x: '1' }), 400, 'VALIDATION_ERROR');
  assert.equal(drilled, 0);
  // An empty query sends no parameter.
  for (const q of ['', '?', '?&&', '?#x=1']) await call(q);
  assert.equal(drilled, 4);
});
