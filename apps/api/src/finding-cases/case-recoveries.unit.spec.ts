import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { BankAllocationsService } from '../bank-allocations/bank-allocations.service';
import { type EvidenceLine, recoveryInput } from './case-recoveries';
import { CaseRecoveriesService } from './case-recoveries.service';
import { FindingCasesService } from './finding-cases.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const FINDING = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const SHIPMENT = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const LINE_1 = '11111111-1111-4111-8111-111111111111';
const LINE_2 = '22222222-2222-4222-8222-222222222222';
const ALL = [
  'reconciliation:run_review_audit',
  'claim:verify_submit',
  'reconciliation:allocate_bank_receipt',
];
const DAY = 24 * 3600 * 1000;

type Recovery = { id: string; bank_line_id: string; amount_vnd: bigint; received_at: Date };
type Options = {
  status?: string | null;
  accepted?: bigint | null;
  wh?: string;
  permissions?: string[];
  line?: Partial<EvidenceLine> | null;
  allocated?: bigint;
  otherCases?: bigint;
  recoveries?: Recovery[];
};

/** One shop: an ACCOUNTANT granted WH_A only, one finding at `wh` with its case, one bank line. */
function fixture(o: Options = {}) {
  const audits: Array<Record<string, unknown>> = [];
  const sql: string[] = [];
  const scopeReads: string[] = [];
  const isolationLevels: string[] = [];
  const recoveries: Recovery[] = [...(o.recoveries ?? [])];
  const kase = {
    id: 'case-1',
    discrepancy_id: FINDING,
    status: o.status === undefined ? 'ACCEPTED_UNPAID' : o.status,
    suspected_vnd: 125000n,
    verified_vnd: 120000n,
    accepted_vnd: o.accepted === undefined ? 100000n : o.accepted,
    received_vnd: recoveries.length ? recoveries.reduce((t, r) => t + r.amount_vnd, 0n) : null,
    opened_by: USER,
    opened_at: new Date(0),
  };
  const finding = {
    id: FINDING,
    type: 'D1_WEIGHT',
    status: 'OPEN',
    tracking_code: 'GHN123',
    shipment_id: SHIPMENT,
    amount: 125000n,
    branch_id: null,
    warehouse_id: o.wh ?? WH_A,
  };
  const user = {
    role: 'ACCOUNTANT',
    custom_role_id: null,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({
    where,
  }: {
    where: { OR: Array<Record<string, { in: string[] }>> };
  }) => {
    scopeReads.push('resolve');
    return rows.filter((r) =>
      where.OR.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code))
    );
  };
  const line: EvidenceLine = {
    amount_vnd: 80000n,
    posted_at: new Date('2026-12-01T03:00:00Z'),
    direction: 'CREDIT',
    status: 'VALID',
    is_duplicate: false,
    import_status: 'STAGED',
    ...o.line,
  };
  const sum = (where: { bank_line_id?: string; case_id?: string }) => {
    const own = recoveries
      .filter((r) => (where.bank_line_id ? r.bank_line_id === where.bank_line_id : true))
      .reduce((t, r) => t + r.amount_vnd, 0n);
    return { _sum: { amount_vnd: own + (where.bank_line_id ? (o.otherCases ?? 0n) : 0n) } };
  };
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        is_revoked: false,
        revoked_at: null,
        expires_at: new Date(Date.now() + DAY),
        last_active_at: new Date(),
      }),
    },
    user: { findFirst: async () => user },
    warehouse: { findMany },
    branch: { findMany },
    discrepancy: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        where.id === FINDING && where.merchant_id === SHOP ? finding : null,
    },
    findingCase: {
      findFirst: async () => (kase.status === null ? null : { ...kase }),
      update: async ({ data }: { data: { status: string; received_vnd: bigint } }) => {
        Object.assign(kase, data);
        return { ...kase };
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      if (text.includes('pg_advisory_xact_lock')) {
        assert.deepEqual(values, [`warehouse-default:${SHOP}`]);
        scopeReads.push('warehouse-lock');
        return [];
      }
      sql.push(text.includes('bank_statement_import_lines') ? 'line-lock' : 'case-lock');
      if (text.includes('bank_statement_import_lines')) return o.line === null ? [] : [line];
      return [{ id: kase.id }];
    },
    bankAllocation: { aggregate: async () => ({ _sum: { amount_vnd: o.allocated ?? 0n } }) },
    findingCaseRecovery: {
      findFirst: async ({ where }: { where: { bank_line_id: string } }) =>
        recoveries.find((r) => r.bank_line_id === where.bank_line_id) ?? null,
      aggregate: async ({ where }: { where: { bank_line_id?: string; case_id?: string } }) =>
        sum(where),
      create: async ({ data }: { data: Recovery }) => {
        const row = { ...data, id: `rec-${recoveries.length + 1}` };
        recoveries.push(row);
        return { id: row.id };
      },
      findMany: async (query: {
        where: { case_id: string; merchant_id: string };
        orderBy: object[];
        take: number;
        cursor?: { id: string };
        skip?: number;
      }) => {
        assert.deepEqual(query.where, { case_id: kase.id, merchant_id: SHOP });
        assert.deepEqual(query.orderBy, [
          { received_at: 'asc' },
          { recorded_at: 'asc' },
          { id: 'asc' },
        ]);
        assert.ok(Number.isInteger(query.take) && query.take > 0);
        // All fixture rows have the same recorded_at.
        const rows = [...recoveries].sort(
          (a, b) => a.received_at.getTime() - b.received_at.getTime() || a.id.localeCompare(b.id)
        );
        const start =
          (query.cursor ? rows.findIndex((r) => r.id === query.cursor?.id) : 0) + (query.skip ?? 0);
        return rows
          .slice(start, start + query.take)
          .map((r) => ({ ...r, recorded_by: USER, recorded_at: new Date(0) }));
      },
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => audits.push(data) },
  };
  const db = {
    extended: {
      $transaction: async (run: (t: unknown) => unknown, options: { isolationLevel: string }) => {
        isolationLevels.push(options.isolationLevel);
        return run(tx);
      },
    },
  };
  const rbac = {
    lockAndAuthorizeActor: async () => {
      scopeReads.push('actor-lock');
    },
    getActorPermissions: async () => o.permissions ?? ALL,
  };
  const cases = new FindingCasesService(db as never, rbac as never);
  const service = new CaseRecoveriesService(db as never, rbac as never, cases);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  return { service, actor, audits, sql, scopeReads, isolationLevels, recoveries, kase };
}

async function failure(run: Promise<unknown> | (() => unknown)): Promise<Record<string, unknown>> {
  try {
    await (typeof run === 'function' ? run() : run);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as { error: Record<string, unknown> };
    return { status: err.getStatus(), ...body.error };
  }
  return assert.fail('expected a refusal');
}

const pay = (bank_line_id: string, amount: bigint) => ({ bank_line_id, amount_vnd: amount });

test('AC-CAS-03-13 installments move the case by their total and set received_vnd', async () => {
  const f = fixture();
  const first = await f.service.record(f.actor, FINDING, pay(LINE_1, 60000n));
  assert.equal(first.created, true);
  assert.equal(first.view.case.status, 'PARTIALLY_RECOVERED');
  assert.equal(first.view.case.received_vnd, 60000);
  assert.equal(first.view.recoveries[0].received_at, '2026-12-01T03:00:00.000Z');
  const second = await f.service.record(f.actor, FINDING, pay(LINE_2, 40000n));
  assert.equal(second.view.case.status, 'RECOVERED_FULL');
  assert.equal(second.view.case.received_vnd, 100000);
  assert.equal(second.view.recoveries.length, 2);
  assert.equal(f.audits.length, 2);
  assert.equal(f.audits[1].action, 'finding_case.recovery_recorded');
  assert.deepEqual(f.audits[1].new_value, {
    finding_id: FINDING,
    status: 'RECOVERED_FULL',
    received_vnd: 100000,
    recovery_id: 'rec-2',
    bank_line_id: LINE_2,
    amount_vnd: 40000,
  });
  // D19: the bank line is locked before the case, both before any total is read.
  assert.deepEqual(f.sql, ['line-lock', 'case-lock', 'line-lock', 'case-lock']);
});

test('AC-CAS-03-14 a replay writes nothing; the same line with another amount is 409', async () => {
  const earlier = {
    id: 'rec-1',
    bank_line_id: LINE_1,
    amount_vnd: 60000n,
    received_at: new Date(0),
  };
  const f = fixture({ status: 'PARTIALLY_RECOVERED', recoveries: [earlier] });
  const again = await f.service.record(f.actor, FINDING, pay(LINE_1, 60000n));
  assert.equal(again.created, false);
  assert.equal(again.view.recoveries.length, 1);
  const other = await failure(f.service.record(f.actor, FINDING, pay(LINE_1, 50000n)));
  assert.deepEqual([other.status, other.code], [409, 'RECOVERY_EXISTS']);
  assert.equal(f.audits.length, 0);
  assert.equal(f.recoveries.length, 1);
});

test('AC-CAS-03-15 every refused installment is a 409 or 404 and writes nothing', async () => {
  const cases: Array<[Options, bigint, number, string]> = [
    [{ status: 'SUBMITTED' }, 1000n, 409, 'CASE_NOT_RECOVERABLE'],
    [{ status: 'RECOVERED_FULL' }, 1000n, 409, 'CASE_NOT_RECOVERABLE'],
    [{ accepted: null }, 1000n, 409, 'ACCEPTED_AMOUNT_MISSING'],
    [{ accepted: 0n }, 1000n, 409, 'ACCEPTED_AMOUNT_MISSING'],
    [{ line: { direction: 'DEBIT' } }, 1000n, 409, 'LINE_NOT_ELIGIBLE'],
    [{ line: { is_duplicate: true } }, 1000n, 409, 'LINE_NOT_ELIGIBLE'],
    [{ line: { import_status: 'BLOCKED' } }, 1000n, 409, 'LINE_NOT_ELIGIBLE'],
    [{ line: { posted_at: null } }, 1000n, 409, 'LINE_NOT_ELIGIBLE'],
    [{ line: null }, 1000n, 404, 'RESOURCE_NOT_FOUND'],
    [{ allocated: 50000n }, 40000n, 409, 'LINE_AMOUNT_EXCEEDED'],
    [{ otherCases: 70000n }, 20000n, 409, 'LINE_AMOUNT_EXCEEDED'],
    [{ line: { amount_vnd: 200000n } }, 100001n, 409, 'RECOVERY_EXCEEDS_ACCEPTED'],
  ];
  for (const [options, amount, status, code] of cases) {
    const f = fixture(options);
    const err = await failure(f.service.record(f.actor, FINDING, pay(LINE_1, amount)));
    assert.deepEqual([err.status, err.code], [status, code], code);
    assert.equal(f.recoveries.length, 0);
    assert.equal(f.audits.length, 0);
  }
  // The line budget allows exactly what remains: 80000 - 50000 allocated.
  const edge = fixture({ allocated: 50000n });
  const ok = await edge.service.record(edge.actor, FINDING, pay(LINE_1, 30000n));
  assert.equal(ok.view.case.status, 'PARTIALLY_RECOVERED');
});

test('AC-CAS-03-16 permission, scope and unopened cases are refused before any money lock', async () => {
  const noAllocate = fixture({ permissions: ALL.slice(0, 2) });
  const a = await failure(noAllocate.service.record(noAllocate.actor, FINDING, pay(LINE_1, 1n)));
  assert.deepEqual([a.status, a.code], [403, 'FORBIDDEN']);
  const outside = fixture({ wh: WH_B });
  const b = await failure(outside.service.record(outside.actor, FINDING, pay(LINE_1, 1n)));
  assert.deepEqual([b.status, b.code], [404, 'RESOURCE_NOT_FOUND']);
  const unopened = fixture({ status: null });
  const c = await failure(unopened.service.record(unopened.actor, FINDING, pay(LINE_1, 1n)));
  assert.deepEqual([c.status, c.code], [404, 'CASE_NOT_OPENED']);
  for (const f of [noAllocate, outside, unopened]) {
    assert.equal(f.sql.length, 0);
    assert.equal(f.audits.length, 0);
  }
});

test('AC-CAS-03-16 a scoped write resolves both warehouse references under the metadata writer lock', async () => {
  const f = fixture({ wh: 'HCM-01' });
  const err = await failure(f.service.record(f.actor, FINDING, pay(LINE_1, 1n)));
  assert.deepEqual([err.status, err.code], [404, 'RESOURCE_NOT_FOUND']);
  assert.deepEqual(f.scopeReads, ['actor-lock', 'warehouse-lock', 'resolve', 'resolve']);
  assert.equal(f.audits.length, 0);
  assert.equal(f.recoveries.length, 0);
});

test('AC-CAS-03-17 the body is exactly a bank line id and a positive whole amount', () => {
  assert.deepEqual(recoveryInput({ bank_line_id: LINE_1.toUpperCase(), amount_vnd: 5 }), {
    bank_line_id: LINE_1,
    amount_vnd: 5n,
  });
  const fieldsOf = (body: unknown) => {
    try {
      recoveryInput(body);
    } catch (err) {
      const res = (err as CanonicalApiException).getResponse() as {
        error: { code: string; fields: Array<{ field: string; code: string }> };
      };
      assert.equal(res.error.code, 'VALIDATION_ERROR');
      assert.ok(!JSON.stringify(res).includes('secret'));
      return res.error.fields.map((f) => `${f.field}:${f.code}`);
    }
    return assert.fail('expected 400');
  };
  assert.deepEqual(fieldsOf([]), ['body:REQUIRED']);
  assert.deepEqual(fieldsOf({}), ['bank_line_id:REQUIRED', 'amount_vnd:REQUIRED']);
  assert.deepEqual(fieldsOf({ bank_line_id: 'secret', amount_vnd: 0, secret: 1 }), [
    'body:UNKNOWN_FIELD',
    'bank_line_id:INVALID_FORMAT',
    'amount_vnd:INVALID_AMOUNT',
  ]);
  for (const amount_vnd of [-1, 1.5, Number.NaN, '5', 2 ** 53])
    assert.deepEqual(fieldsOf({ bank_line_id: LINE_1, amount_vnd }), ['amount_vnd:INVALID_AMOUNT']);
});

test('AC-CAS-03-19 the list returns the case and its installments', async () => {
  const earlier = {
    id: 'rec-1',
    bank_line_id: LINE_1,
    amount_vnd: 60000n,
    received_at: new Date(0),
  };
  const f = fixture({ status: 'PARTIALLY_RECOVERED', recoveries: [earlier] });
  const view = await f.service.list(f.actor, FINDING);
  assert.equal(view.case.received_vnd, 60000);
  assert.deepEqual(view.recoveries, [
    {
      id: 'rec-1',
      bank_line_id: LINE_1,
      amount_vnd: 60000,
      received_at: new Date(0).toISOString(),
      recorded_by: USER,
      recorded_at: new Date(0).toISOString(),
    },
  ]);
  const outside = fixture({ wh: WH_B });
  const err = await failure(outside.service.list(outside.actor, FINDING));
  assert.deepEqual([err.status, err.code], [404, 'RESOURCE_NOT_FOUND']);
});

test('AC-CAS-03-13/14/19 POST, GET and replay reconcile every installment across a page boundary', async () => {
  const seed = Array.from({ length: 500 }, (_, i) => ({
    id: `seed-${String(i).padStart(3, '0')}`,
    bank_line_id: `line-${i}`,
    amount_vnd: 1n,
    received_at: new Date('2026-12-02'),
  }));
  const f = fixture({
    status: 'PARTIALLY_RECOVERED',
    accepted: 502n,
    recoveries: [...seed].reverse(),
  });
  const payment = pay(LINE_1, 2n);
  const post = await f.service.record(f.actor, FINDING, payment);
  const get = await f.service.list(f.actor, FINDING);
  const replay = await f.service.record(f.actor, FINDING, payment);
  assert.equal(post.created, true);
  assert.equal(replay.created, false);
  assert.deepEqual(f.isolationLevels, ['ReadCommitted', 'RepeatableRead', 'ReadCommitted']);
  assert.deepEqual(f.sql, ['line-lock', 'case-lock', 'line-lock', 'case-lock']);
  assert.equal(f.audits.length, 1);
  for (const view of [post.view, get, replay.view]) {
    assert.equal(view.recoveries.length, 501);
    assert.deepEqual(
      view.recoveries.map((r) => r.bank_line_id),
      [LINE_1, ...seed.map((r) => r.bank_line_id)]
    );
    assert.equal(view.case.status, 'RECOVERED_FULL');
    assert.equal(view.case.received_vnd, 502);
    assert.equal(
      view.recoveries.reduce((sum, r) => sum + r.amount_vnd, 0),
      view.case.received_vnd
    );
  }
  assert.deepEqual(post.view, get);
  assert.deepEqual(replay.view, get);
});

test('AC-CAS-03-15 a FEAT-BNK-03 allocation counts case installments in its line total', async () => {
  const seen: Array<{ text: string; values: unknown[] }> = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      seen.push({ text: strings.join('?'), values });
      return [{ line: 70000n, batch: 0n }];
    },
  };
  const service = new BankAllocationsService({} as never, {} as never);
  const input = { bank_line_id: LINE_1, carrier_account_id: WH_A, batch_ref: 'B1', amount_vnd: 1 };
  const internals = service as unknown as {
    totals: (...args: unknown[]) => Promise<{ line_allocated_vnd: number }>;
  };
  const totals = await internals.totals(tx, SHOP, input, 80000n, 100000n);
  assert.equal(totals.line_allocated_vnd, 70000);
  // One statement, read after the line lock, sums both the allocations and the installments.
  assert.match(
    seen[0].text,
    /FROM finding_case_recoveries r\s+WHERE r\.merchant_id = \?::uuid AND r\.bank_line_id = \?::uuid/
  );
  assert.ok(seen[0].values.includes(LINE_1) && seen[0].values.includes(SHOP));
});
