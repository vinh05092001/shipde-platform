import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { missingStatementHistory, reevaluateMissingStatement } from './missing-statement-history';
import { readMissingPage } from './missing-statement-list.repository';
import { readSweepCandidates } from './missing-statement-sweep';
import { predictMilestones, type SettlementTerms } from './settlement-milestones';

const TERMS: SettlementTerms = Object.freeze({
  policy_version_id: randomUUID(),
  eligibility_days_after_delivery: 2,
  batch_weekdays: Object.freeze([2, 5]),
  batch_cutoff_time: '17:00',
  transfer_lag_business_days: 3,
  holidays: Object.freeze([]),
});
const DELIVERED = new Date('2026-12-01T10:00:00+07:00');
const prediction = predictMilestones(DELIVERED, TERMS);
assert.ok(prediction.ok);
const M = prediction.milestones;
const at = (iso: string, deltaMs = 0) => new Date(Date.parse(iso) + deltaMs);

const shops: string[] = [];
let db: PrismaClient;

before(() => {
  // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !parsed ||
    !/^postgres(ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Inject DATABASE_URL for a dedicated PostgreSQL test database.');
  db = new PrismaClient({ datasources: { db: { url } } });
});
after(async () => {
  try {
    // Cascades to orders, shipments and this run's history rows only.
    if (db && shops.length) await db.merchant.deleteMany({ where: { id: { in: shops } } });
  } finally {
    await db?.$disconnect();
  }
});

/** A fresh shop with one delivered shipment; every key is unique to this run. */
async function shipment(deliveredAt: Date | null = DELIVERED) {
  const merchant = randomUUID();
  shops.push(merchant);
  await db.merchant.create({ data: { id: merchant, code: merchant, name: 'MIS-02 history' } });
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'unused',
    },
  });
  const code = `MIS02-${randomUUID()}`;
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: code,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Test',
      recipient_address: 'Test',
      created_at: new Date(),
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code: code.toUpperCase(),
      current_status: 'DELIVERED',
      delivered_at: deliveredAt,
    },
  });
  return { merchant, id: row.id, accountId: account.id };
}

const request = (s: { merchant: string; id: string }, now: Date, patch = {}) => ({
  merchant_id: s.merchant,
  shipment_id: s.id,
  now,
  terms: TERMS,
  has_statement_line: false,
  valid_exclusion: false,
  ...patch,
});

test('AC-MIS-02-20 only a canonical exit appends once, and a new delivery reopens history', async () => {
  const tracked = await shipment();
  const otherShop = await shipment();
  const untracked = await shipment();
  const event = (
    shipmentId: string,
    normalizedStatus: 'DELIVERED' | 'RETURNED',
    occurredAt: Date
  ) => ({
    shipment_id: shipmentId,
    normalized_status: normalizedStatus,
    raw_status: normalizedStatus,
    occurred_at: occurredAt,
    source: 'POLLING',
  });
  await reevaluateMissingStatement(db, request(tracked, at(M.a)));
  await reevaluateMissingStatement(db, request(otherShop, at(M.a)));
  const readCurrent = () =>
    readMissingPage(db, {
      merchantId: tracked.merchant,
      accountIds: [tracked.accountId],
      scope: { tenantWide: true, branches: null, warehouses: null },
      page: 1,
      pageSize: 25,
    });
  assert.deepEqual(
    (await readCurrent()).map((item) => item.id),
    [tracked.id]
  );
  await db.shipmentEvent.create({ data: event(tracked.id, 'DELIVERED', DELIVERED) });
  await db.shipmentEvent.create({
    data: event(tracked.id, 'RETURNED', at(DELIVERED.toISOString(), -1)),
  });
  assert.equal((await missingStatementHistory(db, tracked.merchant, tracked.id)).length, 1);

  const exit = event(tracked.id, 'RETURNED', at(DELIVERED.toISOString(), 1000));
  await db.shipmentEvent.createMany({
    data: [exit, exit, event(untracked.id, 'RETURNED', exit.occurred_at)],
    skipDuplicates: true,
  });
  const history = await missingStatementHistory(db, tracked.merchant, tracked.id);
  assert.deepEqual(
    history.map((entry) => entry.outcome),
    ['ELIGIBLE_WAITING_BATCH', 'SHIPMENT_NOT_DELIVERED']
  );
  assert.deepEqual(history[1].causes, ['DATA']);
  assert.equal(history[1].reason_code, null);
  assert.equal(history[1].milestone_a, null);
  assert.deepEqual(await readCurrent(), []);
  assert.deepEqual(await readSweepCandidates(db, null, { merchant_id: tracked.merchant }), []);
  const now = new Date(Date.parse(history[1].evaluated_at) + 1);
  assert.equal((await reevaluateMissingStatement(db, request(tracked, now))).status, 'UNCHANGED');
  assert.equal((await missingStatementHistory(db, untracked.merchant, untracked.id)).length, 0);
  assert.equal((await missingStatementHistory(db, otherShop.merchant, otherShop.id)).length, 1);

  await db.shipmentEvent.create({
    data: event(tracked.id, 'DELIVERED', at(DELIVERED.toISOString(), 2000)),
  });
  const returned = await reevaluateMissingStatement(db, request(tracked, now));
  assert.equal(returned.status, 'APPENDED');
  assert.ok(returned.status === 'APPENDED' && returned.latest);
  assert.deepEqual(returned.latest.causes, ['DATA']);
  assert.deepEqual(
    (await readCurrent()).map((item) => item.id),
    [tracked.id]
  );
});

test('AC-MIS-02-20 recorded status is authoritative without tracking events', async () => {
  const tracked = await shipment();
  await reevaluateMissingStatement(db, request(tracked, at(M.a)));
  await db.shipment.update({ where: { id: tracked.id }, data: { current_status: 'RETURNED' } });
  const history = await missingStatementHistory(db, tracked.merchant, tracked.id);
  assert.equal(history.length, 2);
  assert.equal(history[1].outcome, 'SHIPMENT_NOT_DELIVERED');
});

test('AC-MIS-02-05 time, data and policy changes append to a history whose earlier rows never change', async () => {
  const s = await shipment(null);
  const run = (now: Date, patch = {}) => reevaluateMissingStatement(db, request(s, now, patch));
  assert.equal((await run(at(M.a))).status, 'APPENDED'); // no delivery time yet
  await db.shipment.update({ where: { id: s.id }, data: { delivered_at: DELIVERED } });
  assert.equal((await run(at(M.a))).status, 'APPENDED'); // DATA, read from the shipment
  assert.equal((await run(at(M.a, 1))).status, 'UNCHANGED');
  assert.equal((await run(at(M.c))).status, 'APPENDED'); // TIME
  assert.equal((await run(at(M.b))).status, 'STALE');
  const slower = { ...TERMS, policy_version_id: randomUUID(), transfer_lag_business_days: 10 };
  assert.equal((await run(at(M.c), { terms: slower })).status, 'APPENDED'); // POLICY
  const stored = await db.missingStatementEvaluation.findMany({
    where: { shipment_id: s.id },
    orderBy: { sequence: 'asc' },
  });

  const history = await missingStatementHistory(db, s.merchant, s.id);
  assert.deepEqual(
    history.map((e) => [e.sequence, e.outcome, e.reason_code, e.causes.join('+')]),
    [
      [1, 'DATA_INCOMPLETE', 'NO_DELIVERY_TIME', 'INITIAL'],
      [2, 'ELIGIBLE_WAITING_BATCH', null, 'DATA'],
      [3, 'OVERDUE_MISSING_COD_SUSPECTED', null, 'TIME'],
      [4, 'BATCH_CLOSED_WAITING_TRANSFER', null, 'POLICY'],
    ]
  );
  assert.deepEqual(
    [
      history[2].milestone_a,
      history[2].milestone_b,
      history[2].milestone_c,
      history[2].policy_version_id,
    ],
    [M.a, M.b, M.c, TERMS.policy_version_id]
  );
  await assert.rejects(
    db.$executeRaw`UPDATE "missing_statement_evaluations" SET "outcome" = 'NOT_ELIGIBLE' WHERE "shipment_id" = ${s.id}::uuid`,
    /append-only/
  );
  await assert.rejects(
    db.missingStatementEvaluation.create({
      data: {
        merchant_id: s.merchant,
        shipment_id: s.id,
        sequence: 5,
        evaluated_at: new Date(),
        outcome: 'MAYBE_LATE',
        has_statement_line: false,
        valid_exclusion: false,
        causes: ['TIME'],
      },
    })
  );
  const unchanged = await db.missingStatementEvaluation.findMany({
    where: { shipment_id: s.id },
    orderBy: { sequence: 'asc' },
  });
  assert.deepEqual(unchanged, stored);
});

test('AC-MIS-02-06 tenant isolation and concurrent evaluations of one waybill', async () => {
  const mine = await shipment();
  const theirs = await shipment();
  const crossed = { merchant: theirs.merchant, id: mine.id };
  assert.deepEqual(await reevaluateMissingStatement(db, request(crossed, at(M.c))), {
    status: 'NOT_FOUND',
  });
  assert.deepEqual(await missingStatementHistory(db, theirs.merchant, mine.id), []);
  assert.equal(await db.missingStatementEvaluation.count({ where: { shipment_id: mine.id } }), 0);
  await assert.rejects(
    db.missingStatementEvaluation.create({
      data: {
        merchant_id: theirs.merchant,
        shipment_id: mine.id,
        sequence: 1,
        evaluated_at: new Date(),
        outcome: 'NOT_ELIGIBLE',
        milestone_a: new Date(),
        milestone_b: new Date(),
        milestone_c: new Date(),
        has_statement_line: false,
        valid_exclusion: false,
        causes: ['INITIAL'],
      },
    })
  ); // composite foreign key: a row cannot point at another shop's shipment
  await assert.rejects(
    reevaluateMissingStatement(db, request({ ...mine, id: 'x' }, at(M.c))),
    TypeError
  );

  const results = await Promise.all(
    Array.from({ length: 4 }, () => reevaluateMissingStatement(db, request(mine, at(M.c))))
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [
    'APPENDED',
    'UNCHANGED',
    'UNCHANGED',
    'UNCHANGED',
  ]);
  const history = await missingStatementHistory(db, mine.merchant, mine.id);
  assert.deepEqual(
    history.map((e) => [e.sequence, e.outcome]),
    [[1, 'OVERDUE_MISSING_COD_SUSPECTED']]
  );
});
