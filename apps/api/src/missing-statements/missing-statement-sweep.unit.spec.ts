import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import type { ApprovedPolicyRow } from '../settlement-policies/effective-settlement-policy';
import {
  type SweepCandidate,
  sweepCandidatesSql,
  sweepMissingStatements,
} from './missing-statement-sweep';
import { MissingStatementSweepMaintenance } from './missing-statement-sweep.maintenance';

const SHOP = '11111111-1111-4111-8111-111111111111';
const SHOP2 = '22222222-2222-4222-8222-222222222222';
const ACC = 'a0000000-0000-4000-8000-000000000001';
const NONE = 'a0000000-0000-4000-8000-000000000002';
const TWO = 'a0000000-0000-4000-8000-000000000003';
const ACC2 = 'a0000000-0000-4000-8000-000000000004';
const ship = (n: number) => `50000000-0000-4000-8000-00000000000${n}`;
const DELIVERED = new Date('2026-12-01T03:00:00Z');
const BEFORE_A = new Date('2026-12-01T05:00:00Z');
const AFTER_A = new Date('2026-12-03T05:00:00Z');

function policy(id: string, account: string, merchant = SHOP): ApprovedPolicyRow & { m: string } {
  return {
    m: merchant,
    id,
    carrier_account_id: account,
    version: 1,
    status: 'APPROVED',
    eligibility_days_after_delivery: 1,
    batch_weekdays: [2, 5],
    batch_cutoff_time: '17:00',
    transfer_lag_business_days: 2,
    holidays: [],
    effective_from: new Date('2026-11-01Z'),
    effective_to: null,
  };
}
const POLICIES = [
  policy('p-acc', ACC),
  policy('p-two-a', TWO),
  policy('p-two-b', TWO),
  policy('p-acc2', ACC2, SHOP2),
];

type Cand = SweepCandidate & { failLock?: boolean };
const cand = (n: number, account: string, merchant = SHOP, line = false): Cand => ({
  merchant_id: merchant,
  shipment_id: ship(n),
  carrier_account_id: account,
  delivered_at: DELIVERED,
  has_statement_line: line,
});

/** In-memory shipments, history and policies behind the candidate read and the A1 store. */
function world(candidates: Cand[]) {
  const history = new Map<string, Record<string, any>[]>();
  const policyCalls: { merchant: string; accounts: string[] }[] = [];
  const key = (m: string, s: string) => `${m}/${s}`;
  const latest = (c: Cand) => history.get(key(c.merchant_id, c.shipment_id))?.at(-1);
  const tx = {
    $queryRaw: async (sql: TemplateStringsArray, ...values: unknown[]) => {
      const c = candidates.find((x) => x.shipment_id === values[0] && x.merchant_id === values[1]);
      if (c?.failLock) throw new RangeError('lock failed');
      if (sql[0].includes('missing_statement_is_delivered'))
        return c ? [{ ...c, delivered: true }] : [];
      return c ? [{ delivered_at: c.delivered_at }] : [];
    },
    settlementCutoffMember: { findMany: async () => [] },
    missingStatementEvaluation: {
      findFirst: async ({ where }: any) =>
        history.get(key(where.merchant_id, where.shipment_id))?.at(-1) ?? null,
      create: async ({ data }: any) => {
        const k = key(data.merchant_id, data.shipment_id);
        history.set(k, [...(history.get(k) ?? []), data]);
      },
    },
  };
  const db = {
    // The candidate read: Prisma.Sql with the D10 filter applied in memory.
    $queryRaw: async (sql: { sql: string; values: unknown[] }) => {
      const values = sql.values;
      const limit = values.at(-1) as number;
      const keyed = sql.sql.includes('(s.merchant_id, s.id) >');
      const after = keyed ? key(values.at(-3) as string, values.at(-2) as string) : '';
      return candidates
        .filter(
          (c) => !c.has_statement_line || (latest(c) && latest(c)!.outcome !== 'STATEMENT_RECEIVED')
        )
        .filter((c) => key(c.merchant_id, c.shipment_id) > after)
        .sort((a, b) =>
          key(a.merchant_id, a.shipment_id) < key(b.merchant_id, b.shipment_id) ? -1 : 1
        )
        .slice(0, limit);
    },
    settlementPolicyVersion: {
      findMany: async ({ where }: any) => {
        policyCalls.push({ merchant: where.merchant_id, accounts: where.carrier_account_id.in });
        return POLICIES.filter(
          (p) =>
            p.m === where.merchant_id && where.carrier_account_id.in.includes(p.carrier_account_id)
        );
      },
    },
    $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
  } as unknown as PrismaClient;
  const entries = (c: Cand) =>
    (history.get(key(c.merchant_id, c.shipment_id)) ?? []).map((e) => [
      e.outcome,
      e.reason_code,
      e.policy_version_id,
      e.causes.join('+'),
    ]);
  return { db, entries, policyCalls };
}

describe('FEAT-MIS-02 A2 scheduled re-evaluation sweep', () => {
  it('AC-MIS-02-07 records the version in force, none or two, once, then a TIME change', async () => {
    const [a, none, two] = [cand(1, ACC), cand(2, NONE), cand(3, TWO)];
    const other = cand(4, ACC2, SHOP2);
    const w = world([a, none, two, other]);
    const first = await sweepMissingStatements(w.db, { now: BEFORE_A });
    assert.deepEqual([first.appended, first.unchanged, first.failed], [4, 0, 0]);
    assert.deepEqual(w.entries(a), [['NOT_ELIGIBLE', null, 'p-acc', 'INITIAL']]);
    assert.deepEqual(w.entries(none), [
      ['DATA_INCOMPLETE', 'NO_SETTLEMENT_POLICY', null, 'INITIAL'],
    ]);
    assert.deepEqual(w.entries(two), [
      ['DATA_INCOMPLETE', 'INVALID_SETTLEMENT_POLICY', null, 'INITIAL'],
    ]);
    assert.deepEqual(w.entries(other), [['NOT_ELIGIBLE', null, 'p-acc2', 'INITIAL']]);
    // Policies are read per shop, for that shop's accounts only.
    assert.deepEqual(w.policyCalls, [
      { merchant: SHOP, accounts: [ACC, NONE, TWO] },
      { merchant: SHOP2, accounts: [ACC2] },
    ]);

    const repeat = await sweepMissingStatements(w.db, { now: BEFORE_A });
    assert.deepEqual([repeat.appended, repeat.unchanged], [0, 4]);
    const later = await sweepMissingStatements(w.db, { now: AFTER_A });
    assert.deepEqual([later.appended, later.unchanged], [2, 2]);
    assert.deepEqual(w.entries(a)[1], ['ELIGIBLE_WAITING_BATCH', null, 'p-acc', 'TIME']);
  });

  it('AC-MIS-02-08 a tracked waybill whose line arrives gets STATEMENT_RECEIVED once', async () => {
    const tracked = cand(1, ACC);
    const neverTracked = cand(2, ACC, SHOP, true);
    const w = world([tracked, neverTracked]);
    await sweepMissingStatements(w.db, { now: BEFORE_A });
    Object.assign(tracked, { has_statement_line: true });
    const arrived = await sweepMissingStatements(w.db, { now: AFTER_A });
    assert.equal(arrived.appended, 1);
    assert.deepEqual(w.entries(tracked)[1], ['STATEMENT_RECEIVED', null, 'p-acc', 'DATA']);
    const after = await sweepMissingStatements(w.db, { now: AFTER_A });
    assert.deepEqual([after.appended, after.unchanged], [0, 0], 'no longer a candidate');
    assert.deepEqual(w.entries(neverTracked), []);
  });

  it('AC-MIS-02-08 candidate SQL: DELIVERED, both line tables, latest entry, keyset and scope bound', () => {
    const sql = sweepCandidatesSql(
      { merchant_id: SHOP, shipment_id: ship(1) },
      { merchant_id: SHOP, carrier_account_id: ACC },
      50
    );
    for (const part of [
      'missing_statement_is_delivered(s.id, s.current_status)',
      "r.status = 'MATCHED'",
      "l.status = 'LINKED'",
      'ORDER BY e.sequence DESC LIMIT 1',
      "c.last_outcome <> 'STATEMENT_RECEIVED'",
      "c.last_outcome <> 'SHIPMENT_NOT_DELIVERED'",
      '(s.merchant_id, s.id) >',
      'ORDER BY c.merchant_key, c.shipment_key',
    ])
      assert.ok(sql.sql.includes(part), part);
    assert.deepEqual(sql.values, [SHOP, ACC, SHOP, ship(1), 50]);
    assert.deepEqual(sweepCandidatesSql(null, null, 1).values, [1]);
    assert.throws(() => sweepCandidatesSql(null, { merchant_id: "x' OR 1=1" }, 1), TypeError);
    assert.throws(() => sweepCandidatesSql(null, null, 201), TypeError);
    assert.throws(() => sweepCandidatesSql(null, null, 0), TypeError);
  });

  it('AC-MIS-02-09 the keyset bound and order are native uuid columns the index can serve', () => {
    const sql = sweepCandidatesSql({ merchant_id: SHOP, shipment_id: ship(1) }, null, 200).sql;
    // Same uuid columns on both sides, in (merchant_id, id) order: no text cast in the bound or order.
    assert.match(sql, /\(s\.merchant_id, s\.id\) > \(\S+::uuid, \S+::uuid\)/);
    assert.ok(sql.includes('s.merchant_id AS merchant_key, s.id AS shipment_key'));
    assert.match(sql, /ORDER BY c\.merchant_key, c\.shipment_key\s+LIMIT/);
    assert.ok(!/ORDER BY c\.merchant_id|ORDER BY c\.shipment_id/.test(sql), 'no text order');
    // The text ids the caller reads back are what the next batch binds.
    assert.ok(sql.includes('s.merchant_id::text AS merchant_id, s.id::text AS shipment_id'));
  });

  it('AC-MIS-02-09 a pass carries the cursor between ticks and wraps after a short batch', async () => {
    const reads: unknown[][] = [];
    let served = 0;
    let rowsLeft = 11 * 200;
    const id = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const db = {
      settlementOpeningCarry: { findMany: async () => [] },
      $queryRaw: async (sql: { values: unknown[] }) => {
        reads.push(sql.values);
        const size = Math.min(200, rowsLeft);
        rowsLeft -= size;
        return Array.from({ length: size }, () => cand(0, ACC)).map((c) => ({
          ...c,
          shipment_id: id((served += 1)),
        }));
      },
      settlementPolicyVersion: {
        findMany: async () => {
          throw new RangeError('policies unavailable');
        },
      },
    } as unknown as ConstructorParameters<typeof MissingStatementSweepMaintenance>[0];
    const m = new MissingStatementSweepMaintenance(db);
    const original = console.error;
    console.error = () => {};
    try {
      await m.tick(BEFORE_A);
      assert.equal(reads.length, 10, 'ten full batches per pass');
      assert.deepEqual(reads[0], [200], 'the first batch has no bound');
      assert.deepEqual(reads[1], [SHOP, id(200), 200]);
      assert.deepEqual(m.cursor, { merchant_id: SHOP, shipment_id: id(2000) });
      await m.tick(BEFORE_A);
      assert.deepEqual(reads[10], [SHOP, id(2000), 200], 'the next pass resumes at the cursor');
      assert.equal(reads.length, 12, 'the short batch ends the pass');
      assert.equal(m.cursor, null, 'and wraps to the first candidate');
    } finally {
      console.error = original;
    }
  });

  it('AC-MIS-02-09 a failing waybill is counted; the cursor moves on a full batch and wraps', async () => {
    const bad = { ...cand(2, ACC), failLock: true };
    const w = world([cand(1, ACC), bad, cand(3, ACC)]);
    const first = await sweepMissingStatements(w.db, { now: BEFORE_A, limit: 2 });
    assert.deepEqual([first.appended, first.failed], [1, 1]);
    assert.deepEqual(first.next, { merchant_id: SHOP, shipment_id: ship(2) });
    const second = await sweepMissingStatements(w.db, {
      now: BEFORE_A,
      limit: 2,
      after: first.next,
    });
    assert.deepEqual([second.appended, second.next], [1, null]);
    await assert.rejects(sweepMissingStatements(w.db, { now: new Date(Number.NaN) }), TypeError);
  });

  it('AC-MIS-02-09 ticks never overlap and a failed pass logs the error class only', async () => {
    let release!: () => void;
    let reads = 0;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const slow = {
      settlementOpeningCarry: { findMany: async () => [] },
      $queryRaw: async () => {
        reads += 1;
        await gate;
        return [];
      },
    } as unknown as ConstructorParameters<typeof MissingStatementSweepMaintenance>[0];
    const m = new MissingStatementSweepMaintenance(slow);
    m.cursor = { merchant_id: SHOP, shipment_id: ship(1) };
    const running = m.tick(BEFORE_A);
    await m.tick(BEFORE_A);
    release();
    await running;
    assert.equal(reads, 1, 'the second tick did nothing');
    assert.equal(m.cursor, null, 'a short batch wraps the cursor');

    const logs: string[] = [];
    const original = console.error;
    console.error = (line: string) => logs.push(line);
    try {
      const broken = {
        settlementOpeningCarry: { findMany: async () => [] },
        $queryRaw: async () => {
          throw new RangeError('secret-argument');
        },
      } as unknown as ConstructorParameters<typeof MissingStatementSweepMaintenance>[0];
      await new MissingStatementSweepMaintenance(broken).tick(BEFORE_A);
    } finally {
      console.error = original;
    }
    assert.equal(logs.length, 1);
    assert.ok(logs[0].includes('RangeError'));
    assert.ok(!logs[0].includes('secret-argument'));
  });
});
