import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { billableCandidates, billingSummary } from './billable-plan';
import { registerBillingRequestGuard } from './billing-request-guard';
import { BILLING_PERMISSION, BillingService, type BillingActor } from './billing.service';
import { usageQuery } from './usage-ledger';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const ACCOUNT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const OTHER_ACCOUNT = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const STATEMENT = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const REVISION = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const CORRELATION = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const WH = '2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a';

type Row = { id: string; line_number: number; matched_shipment_id: string | null; match: string };
type Event = {
  merchant_id: string;
  carrier_account_id: string;
  waybill: string;
  shipment_id: string;
  statement_id: string;
  statement_row_id: string;
  recorded_at: Date;
};

const shipments = [
  { id: 's1', tracking_code: 'W1', merchant_id: SHOP, carrier_account_id: ACCOUNT },
  { id: 's2', tracking_code: 'W2', merchant_id: SHOP, carrier_account_id: ACCOUNT },
  { id: 's3', tracking_code: 'W3', merchant_id: SHOP, carrier_account_id: OTHER_ACCOUNT },
];
const statementRows: Record<string, Row[]> = {
  // W1 has two fee lines; the lower line number is the evidence.
  [STATEMENT]: [
    { id: 'r2', line_number: 2, matched_shipment_id: 's1', match: 'MATCHED_EXACT' },
    { id: 'r1', line_number: 1, matched_shipment_id: 's1', match: 'MATCHED_EXACT' },
    { id: 'r3', line_number: 3, matched_shipment_id: 's2', match: 'MATCHED_EXACT' },
    { id: 'r4', line_number: 4, matched_shipment_id: 's2', match: 'MATCHED_FUZZY' },
    { id: 'r5', line_number: 5, matched_shipment_id: null, match: 'UNMATCHED' },
    { id: 'r6', line_number: 6, matched_shipment_id: 's3', match: 'MATCHED_EXACT' },
    { id: 'r7', line_number: 7, matched_shipment_id: 'foreign', match: 'MATCHED_EXACT' },
  ],
  [REVISION]: [{ id: 'v1', line_number: 1, matched_shipment_id: 's1', match: 'MATCHED_EXACT' }],
};

function fixture(opts: {
  status?: string;
  role?: string;
  perms?: string[];
  scopes?: string[];
  transactionAt?: Date;
  statementLock?: () => Promise<Date>;
}) {
  const events: Event[] = [];
  const audits: unknown[] = [];
  const statement = (id: string) => ({
    id,
    status: opts.status ?? 'RECONCILED',
    carrier_account_id: ACCOUNT,
    branch_id: null,
    warehouse_id: WH,
  });
  let clock = opts.transactionAt ?? new Date('2026-12-01T00:00:00Z');
  const tx = {
    $queryRaw: async (parts: TemplateStringsArray) => {
      const sql = parts.join('');
      if (/FOR UPDATE/i.test(sql)) {
        if (opts.statementLock) clock = await opts.statementLock();
        return [];
      }
      if (/clock_timestamp\(\)/i.test(sql)) return [{ recorded_at: clock }];
      if (/current_timestamp|now\(\)/i.test(sql))
        return [{ recorded_at: opts.transactionAt ?? clock }];
      return [];
    },
    deviceSession: { findFirst: async () => ({ id: 'session' }) },
    carrierStatement: {
      findFirst: async ({ where }: any) =>
        where.merchant_id === SHOP && statementRows[where.id] ? statement(where.id) : null,
    },
    user: {
      findFirst: async () => ({ store_scopes: ['*'], warehouse_scopes: opts.scopes ?? ['*'] }),
    },
    warehouse: { findMany: async () => [{ id: WH, code: 'WH-A' }] },
    branch: { findMany: async () => [] },
    statementRow: {
      findMany: async ({ where }: any) => {
        assert.deepEqual(where.statement, { merchant_id: SHOP });
        return statementRows[where.statement_id].filter(
          (r) => r.match === where.match_status && r.matched_shipment_id !== null
        );
      },
      count: async ({ where }: any) => {
        assert.deepEqual(where.statement, { merchant_id: SHOP });
        return statementRows[where.statement_id].length;
      },
    },
    shipment: {
      findMany: async ({ where }: any) =>
        shipments.filter(
          (s) =>
            where.id.in.includes(s.id) &&
            s.merchant_id === where.merchant_id &&
            s.carrier_account_id === where.carrier_account_id
        ),
    },
    billableEvent: {
      createMany: async ({ data, skipDuplicates }: any) => {
        assert.equal(skipDuplicates, true);
        let count = 0;
        for (const e of data) {
          const key = (x: Event) => `${x.merchant_id}|${x.carrier_account_id}|${x.waybill}`;
          if (events.some((x) => key(x) === key(e))) continue;
          events.push(e);
          count += 1;
        }
        return { count };
      },
      findMany: async ({ where }: any) =>
        events.filter(
          (e) =>
            e.merchant_id === where.merchant_id &&
            e.carrier_account_id === where.carrier_account_id &&
            where.waybill.in.includes(e.waybill)
        ),
    },
    auditLog: { create: async (row: unknown) => audits.push(row) },
  };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: BillingActor) => ({
      actorSnapshot: { ...actor, role: opts.role ?? 'OWNER' },
      permSet: new Set(opts.perms ?? [BILLING_PERMISSION]),
    }),
  };
  const db = { $transaction: (run: (t: unknown) => unknown) => run(tx) };
  const service = new BillingService(db as never, rbac as never);
  const actor: BillingActor = { userId: USER, merchantId: SHOP, sessionId: 'session' } as never;
  return { service, actor, events, audits };
}

async function rejects(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

test('AC-BIL-01-01 one event per waybill from the first exact line; other rows are not billable', async () => {
  const { service, actor, events, audits } = fixture({});
  const result = await service.record(actor, STATEMENT.toUpperCase(), CORRELATION);
  assert.deepEqual(result, {
    statement_id: STATEMENT,
    billed_waybills: 2,
    already_billed_waybills: 0,
    not_billable_rows: 4,
    recorded: 2,
  });
  assert.deepEqual(
    events.map((e) => [e.waybill, e.shipment_id, e.statement_row_id, e.carrier_account_id]),
    [
      ['W1', 's1', 'r1', ACCOUNT],
      ['W2', 's2', 'r3', ACCOUNT],
    ]
  );
  assert.ok(events.every((e) => e.merchant_id === SHOP && e.statement_id === STATEMENT));
  assert.equal(audits.length, 1);
  const audit = audits[0] as { data: { action: string; new_value: unknown } };
  assert.equal(audit.data.action, 'BILLABLE_EVENTS_RECORDED');
  assert.deepEqual(audit.data.new_value, {
    recorded: 2,
    billed_waybills: 2,
    correlation_id: CORRELATION,
  });
});

test('a statement lock held across local midnight books the post-lock month and price', async () => {
  const before = new Date('2026-11-30T16:59:59.000Z');
  const after = new Date('2026-11-30T17:00:01.000Z');
  let entered!: () => void;
  let release!: (when: Date) => void;
  const atLock = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<Date>((resolve) => {
    release = resolve;
  });
  const { service, actor, events } = fixture({
    transactionAt: before,
    statementLock: async () => {
      entered();
      return held;
    },
  });
  const recording = service.record(actor, STATEMENT, CORRELATION);
  await Promise.race([atLock, recording]);
  assert.equal(events.length, 0);
  release(after);
  assert.equal((await recording).recorded, 2);
  assert.deepEqual(
    events.map((event) => event.recorded_at),
    [after, after]
  );

  const november = usageQuery({ period: '2026-11' });
  const december = usageQuery({ period: '2026-12' });
  assert.ok(before >= november.from && before < november.to);
  assert.equal(november.to.getTime(), december.from.getTime());
  for (const event of events) {
    assert.ok(event.recorded_at >= december.from && event.recorded_at < december.to);
  }
});

test('AC-BIL-01-02 repeating the command records nothing and returns the same state', async () => {
  const { service, actor, events, audits } = fixture({});
  const first = await service.record(actor, STATEMENT, 'phone-0912345678');
  const again = await service.record(actor, STATEMENT, CORRELATION);
  assert.deepEqual(again, { ...first, recorded: 0 });
  assert.equal(events.length, 2);
  assert.equal(audits.length, 1, 'no audit row when nothing was recorded');
  // A non-UUID client correlation id never reaches the audit row.
  assert.doesNotMatch(JSON.stringify(audits), /0912345678/);
});

test('AC-BIL-01-03 a revised statement never bills a waybill again', async () => {
  const { service, actor, events } = fixture({});
  await service.record(actor, STATEMENT, CORRELATION);
  const revised = await service.record(actor, REVISION, CORRELATION);
  assert.deepEqual(revised, {
    statement_id: REVISION,
    billed_waybills: 0,
    already_billed_waybills: 1,
    not_billable_rows: 0,
    recorded: 0,
  });
  assert.equal(events.filter((e) => e.waybill === 'W1').length, 1);
});

test('AC-BIL-01-04 an open (DRAFT) statement is refused with 409 and bills nothing', async () => {
  const { service, actor, events } = fixture({ status: 'DRAFT' });
  await rejects(service.record(actor, STATEMENT, CORRELATION), 409, 'CONFLICT');
  assert.equal(events.length, 0);
});

test('AC-BIL-01-05 permission, platform role, scope and unknown ids', async () => {
  const noPerm = fixture({ role: 'WAREHOUSE', perms: ['order:view'] });
  await rejects(noPerm.service.record(noPerm.actor, STATEMENT, CORRELATION), 403, 'FORBIDDEN');
  const admin = fixture({ role: 'PLATFORM_ADMIN' });
  await rejects(admin.service.record(admin.actor, STATEMENT, CORRELATION), 403, 'FORBIDDEN');
  const outside = fixture({ role: 'ACCOUNTANT', scopes: [] });
  await rejects(
    outside.service.record(outside.actor, STATEMENT, CORRELATION),
    404,
    'RESOURCE_NOT_FOUND'
  );
  assert.equal(outside.events.length, 0);
  const granted = fixture({ role: 'ACCOUNTANT', scopes: ['WH-A'] });
  assert.equal((await granted.service.record(granted.actor, STATEMENT, CORRELATION)).recorded, 2);
  const owner = fixture({});
  for (const id of ['invalid', SHOP])
    await rejects(owner.service.record(owner.actor, id, CORRELATION), 404, 'RESOURCE_NOT_FOUND');
});

test('AC-BIL-01-05 pure plan: a shipment off the account or shop is never a candidate', () => {
  const rows = [
    { id: 'b', line_number: 1, matched_shipment_id: 'x' },
    { id: 'a', line_number: 1, matched_shipment_id: 'x' },
    { id: 'c', line_number: 2, matched_shipment_id: 'gone' },
  ];
  const plan = billableCandidates(rows, [{ id: 'x', tracking_code: 'WX' }]);
  assert.deepEqual(plan, {
    candidates: [{ waybill: 'WX', shipment_id: 'x', statement_row_id: 'a' }],
    billableRows: 2,
  });
  const summary = billingSummary('st', plan.candidates, new Map([['WX', 'other']]), 3, 2, 0);
  assert.equal(summary.already_billed_waybills, 1);
  assert.equal(summary.not_billable_rows, 1);
});

type Mw = (req: any, res: any, next: () => void) => void;

function guard(): Mw {
  let mw: Mw | undefined;
  registerBillingRequestGuard({ use: (fn: Mw) => (mw = fn) });
  return mw as Mw;
}

test('AC-BIL-01-06 an undecodable id is rewritten; a body is refused unread with 400', () => {
  const run = (url: string, headers: Record<string, string> = {}) => {
    const req = { method: 'POST', url, headers, resume: () => undefined };
    const res = {
      status: 0,
      body: '',
      writeHead: (s: number) => (res.status = s),
      end: (b: string) => (res.body = b),
    };
    let passed = false;
    guard()(req, res, () => (passed = true));
    return { url: req.url, passed, res };
  };
  const base = '/api/v1/billing/carrier-statements';
  assert.equal(run(`${base}/%FF/billable-events`).url, `${base}/invalid/billable-events`);
  assert.equal(
    run(`http://h/API/V1/Billing/Carrier-Statements/ab%ZZ/Billable-Events/?x=1`).url,
    'http://h/API/V1/Billing/Carrier-Statements/invalid/Billable-Events/?x=1'
  );
  assert.equal(
    run(`${base}/${STATEMENT}/billable-events`).url,
    `${base}/${STATEMENT}/billable-events`
  );
  for (const length of ['0', '00'])
    assert.equal(run(`${base}/x/billable-events`, { 'content-length': length }).passed, true);
  const bodies: Record<string, string>[] = [
    { 'content-length': '2' },
    { 'transfer-encoding': 'chunked' },
  ];
  for (const headers of bodies) {
    const out = run(`${base}/%FF/billable-events`, headers);
    assert.equal(out.passed, false);
    assert.equal(out.res.status, 400);
    assert.equal(JSON.parse(out.res.body).error.fields[0].code, 'NOT_ALLOWED');
    assert.doesNotMatch(out.res.body, /%FF/);
  }
  // Other routes are untouched, bodies included.
  const other = run('/api/v1/orders/%FF', { 'content-length': '2' });
  assert.equal(other.passed, true);
  assert.equal(other.url, '/api/v1/orders/%FF');
});
