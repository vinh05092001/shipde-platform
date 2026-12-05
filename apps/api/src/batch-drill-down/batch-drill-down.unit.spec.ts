import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { toWaybill } from '../settlement-batches/batch-waybills';
import type { PeriodActor } from '../settlement-periods/settlement-periods.service';
import type { LineRecord, PromotionRecord } from './batch-drill-down-view';
import { BatchDrillDownController } from './batch-drill-down.controller';
import { BatchDrillDownService } from './batch-drill-down.service';

const PERIOD = '11111111-1111-4111-8111-111111111111';
const BATCH = '22222222-2222-4222-8222-222222222222';
const LINE = '33333333-3333-4333-8333-333333333333';
const ACCOUNT = '44444444-4444-4444-8444-444444444444';
const OTHER = '55555555-5555-4555-8555-555555555555';
const IMPORT = '66666666-6666-4666-8666-666666666666';
const RAW_FILE = '77777777-7777-4777-8777-777777777777';
const actor = { userId: 'u-1', merchantId: 'm-1', sessionId: 's-1' } as PeriodActor;

const stored: LineRecord = {
  id: LINE,
  row_number: 7,
  waybill: 'GHN7',
  cod_vnd: 1_000_000n,
  fee_total_vnd: 1_200_000n,
  import_line: {
    id: '88888888-8888-4888-8888-888888888888',
    row_number: 7,
    status: 'VALID',
    raw_sha256: 'a'.repeat(64),
    waybill: 'GHN7',
    source_order_id: 'SO-7',
    batch_ref: 'GHN-B1',
    reported_on: new Date('2026-11-05T00:00:00Z'),
    fee_base_vnd: 1_000_000n,
    fee_surcharge_vnd: null,
    fee_cod_vnd: 50_000n,
    fee_insurance_vnd: 0n,
    fee_return_vnd: 0n,
    fee_vat_vnd: 150_000n,
    fee_total_vnd: 1_200_000n,
    import: {
      id: IMPORT,
      revision: 2,
      status: 'PROMOTED',
      file_sha256: 'b'.repeat(64),
      mapping_version: 3,
      normalization_version: 1,
      created_at: new Date('2026-11-06T01:02:03Z'),
    },
  },
};
const PROMOTION: PromotionRecord = {
  promoted_at: new Date('2026-11-06T02:00:00Z'),
  raw_source_file_id: RAW_FILE,
};

interface Options {
  scopes?: string[];
  warehouses?: string[];
  permissions?: string[];
  promotion?: PromotionRecord | null;
  /** The batch the stored line really belongs to. */
  lineBatch?: string;
}

/** One period of ACCOUNT holding BATCH holding LINE, behind the service's Prisma calls. */
function harness(o: Options = {}) {
  const reads: string[] = [];
  const selects: unknown[] = [];
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
        last_active_at: new Date(),
      }),
    },
    user: {
      findUnique: async () => ({ status: 'active', merchant_id: actor.merchantId }),
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: ['*'],
        carrier_account_scopes: o.scopes ?? ['*'],
        warehouse_scopes: o.warehouses ?? ['*'],
      }),
    },
    auditPeriod: {
      findFirst: async ({ where }: any) => {
        reads.push('period');
        const scope = where.carrier_account?.is;
        assert.ok(scope, 'the period read must carry the grant filter');
        const ids: string[] | undefined = scope.id?.in;
        const inScope = (!ids || ids.includes(ACCOUNT)) && !scope.warehouse && !scope.warehouse_id;
        return where.id === PERIOD && where.merchant_id === actor.merchantId && inScope
          ? { id: PERIOD }
          : null;
      },
    },
    settlementBatch: {
      findFirst: async ({ where }: any) => {
        reads.push('batch');
        return where.id === BATCH && where.period_id === PERIOD && where.merchant_id === 'm-1'
          ? { id: BATCH }
          : null;
      },
    },
    settlementLine: {
      findFirst: async ({ where, select }: any) => {
        reads.push('line');
        selects.push(select);
        // A missing batch or shop filter would find the line anyway, as a real database would.
        const shop = where.merchant_id === undefined || where.merchant_id === actor.merchantId;
        const batch = where.settlement_batch_id ?? o.lineBatch ?? BATCH;
        return shop && batch === (o.lineBatch ?? BATCH) && where.id === LINE ? stored : null;
      },
    },
    carrierStatementPromotion: {
      findFirst: async ({ where }: any) => {
        reads.push('promotion');
        assert.deepEqual(where, { import_id: IMPORT, merchant_id: actor.merchantId });
        return o.promotion === undefined ? PROMOTION : o.promotion;
      },
    },
  };
  const db = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    getActorPermissions: async () => o.permissions ?? ['reconciliation:run_review_audit'],
  };
  return { service: new BatchDrillDownService(db as never, rbac as never), reads, selects };
}

async function outcome(run: () => Promise<unknown>) {
  try {
    await run();
    return 'ok';
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return `${err.getStatus()} ${err.code}`;
  }
}

test('AC-REP-01-06 the line drills down to its rule, staged row and file, without payload', async () => {
  const h = harness();
  const out = await h.service.drill(actor, PERIOD, BATCH, LINE);
  // D11: the summary is exactly the batch list row; a fee above the COD is a negative net.
  assert.deepEqual(out.summary, toWaybill(stored));
  assert.equal(out.summary.net_vnd, -200_000);
  assert.deepEqual(out.rule, {
    rule_id: 'FEAT-BAT-01/D16',
    fee_components: {
      base_vnd: 1_000_000,
      surcharge_vnd: null,
      cod_fee_vnd: 50_000,
      insurance_vnd: 0,
      return_vnd: 0,
      vat_vnd: 150_000,
      total_vnd: 1_200_000,
    },
  });
  assert.deepEqual(out.source_line, {
    import_line_id: stored.import_line.id,
    row_number: 7,
    line_status: 'VALID',
    waybill: 'GHN7',
    source_order_id: 'SO-7',
    batch_ref: 'GHN-B1',
    reported_on: '2026-11-05',
    row_sha256: 'a'.repeat(64),
  });
  assert.deepEqual(out.file, {
    import_id: IMPORT,
    revision: 2,
    import_status: 'PROMOTED',
    file_sha256: 'b'.repeat(64),
    mapping_version: 3,
    normalization_version: 1,
    imported_at: '2026-11-06T01:02:03.000Z',
    promoted_at: '2026-11-06T02:00:00.000Z',
    raw_source_file_id: RAW_FILE,
  });
  // D13: the payload, issues, storage path and file name are never even selected.
  const text = JSON.stringify(h.selects);
  for (const hidden of ['raw_payload', 'issues', 'storage_path', 'file_name'])
    assert.ok(!text.includes(hidden), hidden);
  assert.deepEqual(h.reads, ['period', 'batch', 'line', 'promotion']);
});

test('AC-REP-01-07 out-of-grant, foreign or unchained ids are the same 404, no source read', async () => {
  const cases: [string, Options, string, string, string][] = [
    ['another carrier account', { scopes: [OTHER] }, PERIOD, BATCH, LINE],
    ['a warehouse grant the account is not in', { warehouses: ['WH-1'] }, PERIOD, BATCH, LINE],
    ['unknown or foreign period', {}, OTHER, BATCH, LINE],
    ['batch of another period or shop', {}, PERIOD, OTHER, LINE],
    ['unknown line', {}, PERIOD, BATCH, OTHER],
    ['line of another batch', { lineBatch: OTHER }, PERIOD, BATCH, LINE],
  ];
  for (const [name, o, p, b, l] of cases) {
    const h = harness(o);
    assert.equal(await outcome(() => h.service.drill(actor, p, b, l)), '404 NOT_FOUND', name);
    assert.ok(!h.reads.includes('promotion'), name);
  }
});

test('AC-REP-01-08 no permission is 403 before ids; platform session 403; query 400 unechoed', async () => {
  const h = harness({ permissions: ['shipment:read'] });
  assert.equal(await outcome(() => h.service.drill(actor, OTHER, OTHER, OTHER)), '403 FORBIDDEN');
  assert.deepEqual(h.reads, []);
  const controller = new BatchDrillDownController(harness().service);
  const res = () => {
    const sent: { status?: number; headers: Record<string, string>; body?: string } = {
      headers: {},
    };
    const r = {
      headersSent: false,
      setHeader: (k: string, v: string) => {
        sent.headers[k.toLowerCase()] = v;
      },
      end: (b: string) => {
        sent.body = b;
      },
      set statusCode(s: number) {
        sent.status = s;
      },
    };
    return { r: r as never, sent };
  };
  const call = (req: object, q: object = {}, line = LINE) =>
    outcome(() => controller.get(req as never, res().r, PERIOD, BATCH, line, q));
  const shopReq = (url = '/x') => ({ actorContext: actor, originalUrl: url, correlationId: 'c-1' });
  assert.equal(await call({ actorContext: { userId: 'p-1' } }), '403 FORBIDDEN');
  assert.equal(
    await call(shopReq('/x?merchant_id=m-2'), { merchant_id: 'm-2' }),
    '400 VALIDATION_ERROR'
  );
  // A parameter hidden past the parser's 1000-piece limit parses to {} but is still rejected.
  assert.equal(await call(shopReq(`/x?${'&'.repeat(1000)}a=1`)), '400 VALIDATION_ERROR');
  await assert.rejects(
    controller.get(shopReq('/x?secret=v') as never, res().r, PERIOD, BATCH, LINE, { secret: 'v' }),
    (err: CanonicalApiException) => !JSON.stringify(err.getResponse()).includes('secret')
  );
  // The %FF rewrite turns the segment into `invalid`, the same canonical 404.
  assert.equal(await call(shopReq(), {}, 'invalid'), '404 NOT_FOUND');
  const ok = res();
  await controller.get(shopReq('/x?') as never, ok.r, PERIOD, BATCH, LINE, {});
  assert.equal(ok.sent.status, 200);
  assert.equal(ok.sent.headers['cache-control'], 'private, no-store');
  assert.equal(JSON.parse(ok.sent.body ?? '{}').meta.correlation_id, 'c-1');
});

test('AC-REP-01-09 no promotion record or no held file leaves those fields null only', async () => {
  const none = await harness({ promotion: null }).service.drill(actor, PERIOD, BATCH, LINE);
  assert.deepEqual([none.file.promoted_at, none.file.raw_source_file_id], [null, null]);
  const unheld = await harness({
    promotion: { promoted_at: PROMOTION.promoted_at, raw_source_file_id: null },
  }).service.drill(actor, PERIOD, BATCH, LINE);
  assert.equal(unheld.file.promoted_at, '2026-11-06T02:00:00.000Z');
  assert.equal(unheld.file.raw_source_file_id, null);
  const full = await harness().service.drill(actor, PERIOD, BATCH, LINE);
  assert.deepEqual({ ...none, file: full.file }, full);
});
