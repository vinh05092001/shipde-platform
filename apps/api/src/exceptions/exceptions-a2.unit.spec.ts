import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import {
  attemptsWhere,
  FAILED_ATTEMPT_STATUS,
  failedAttemptCounts,
  shipmentsWithAttempts,
} from './exceptions-attempts';
import { filterWhere } from './exceptions-filters';
import { workboxQuery } from './exceptions-input';
import { dueState, grantedRefs } from './exceptions-scope';

const WH = 'aaaaaaaa-1111-4111-8111-11111111111b';
const SHADOW = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-12-04T10:00:00.000Z');
const HOUR = 3600 * 1000;

function fieldOf(query: Record<string, unknown>) {
  try {
    workboxQuery(query);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER|987654/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

test('AC-EXC-02-09 A2 filters parse strictly and only when sent', () => {
  assert.deepEqual(Object.keys(workboxQuery({})), ['page', 'page_size', 'type', 'status']);
  const q = workboxQuery({
    carrier_code: 'GHTK',
    warehouse_id: WH,
    assigned_to: USER.toUpperCase(),
    due_state: 'DUE_SOON',
    min_age_hours: '0',
    max_age_hours: '87600',
    cod_min: '0',
    cod_max: String(Number.MAX_SAFE_INTEGER),
    min_attempts: '1',
    max_attempts: '1000',
  });
  assert.equal(q.carrier_code, 'GHTK');
  assert.equal(q.warehouse_id, WH);
  assert.equal(q.assigned_to, USER);
  assert.equal(q.cod_max, Number.MAX_SAFE_INTEGER);
  assert.equal(workboxQuery({ assigned_to: 'UNASSIGNED' }).assigned_to, 'UNASSIGNED');
  assert.equal(fieldOf({ carrier_code: 'SECRET-MARKER' }), 'carrier_code');
  assert.equal(fieldOf({ carrier_code: ['GHN', 'GHTK'] }), 'carrier_code');
  assert.equal(fieldOf({ warehouse_id: 'WH-SECRET-MARKER' }), 'warehouse_id');
  assert.equal(fieldOf({ warehouse_id: WH.toUpperCase() }), 'warehouse_id');
  assert.equal(fieldOf({ assigned_to: 'unassigned' }), 'assigned_to');
  assert.equal(fieldOf({ due_state: 'LATE' }), 'due_state');
  assert.equal(fieldOf({ min_age_hours: '87601' }), 'min_age_hours');
  assert.equal(fieldOf({ cod_min: '-1' }), 'cod_min');
  assert.equal(fieldOf({ cod_max: '9007199254740992' }), 'cod_max');
  assert.equal(fieldOf({ min_attempts: '01' }), 'min_attempts');
  assert.equal(fieldOf({ max_attempts: '1001' }), 'max_attempts');
  assert.equal(fieldOf({ cod_min: '987654', cod_max: '1' }), 'cod_max');
  assert.equal(fieldOf({ min_age_hours: '5', max_age_hours: '4' }), 'max_age_hours');
  assert.equal(fieldOf({ min_attempts: '3', max_attempts: '2' }), 'max_attempts');
  assert.equal(fieldOf({ min_attempts: '2', max_attempts: '2' }), undefined);
});

test('AC-EXC-02-09 filters become narrowing conditions at the snapshot clock', () => {
  assert.deepEqual(filterWhere({}, NOW, null), []);
  const where = filterWhere(
    {
      carrier_code: 'JT',
      assigned_to: 'UNASSIGNED',
      min_age_hours: 2,
      max_age_hours: 24,
      cod_min: 100,
      cod_max: 500,
    },
    NOW,
    [WH, 'WH-A']
  );
  assert.deepEqual(where, [
    { shipment: { carrier_code: 'JT' } },
    { warehouse_id: { in: [WH, 'WH-A'] } },
    { assigned_to: null },
    { created_at: { lte: new Date(NOW.getTime() - 2 * HOUR) } },
    { created_at: { gte: new Date(NOW.getTime() - 24 * HOUR) } },
    { shipment: { cod_amount: { gte: 100n } } },
    { shipment: { cod_amount: { lte: 500n } } },
  ]);
  assert.deepEqual(filterWhere({ assigned_to: USER }, NOW, null), [{ assigned_to: USER }]);
});

test('AC-EXC-02-09 the due-state filter selects exactly the rows dueState labels', () => {
  const inRange = (cond: Prisma.DateTimeFilter, d: Date) =>
    (cond.gt === undefined || d > (cond.gt as Date)) &&
    (cond.lte === undefined || d <= (cond.lte as Date));
  const offsets = [-HOUR, -1, 0, 1, 4 * HOUR - 1, 4 * HOUR, 4 * HOUR + 1, 48 * HOUR];
  for (const state of ['OVERDUE', 'DUE_SOON', 'ON_TRACK'] as const) {
    const [cond] = filterWhere({ due_state: state }, NOW, null);
    for (const off of offsets) {
      const deadline = new Date(NOW.getTime() + off);
      const selected = inRange(cond.deadline_at as Prisma.DateTimeFilter, deadline);
      assert.equal(selected, dueState(deadline, NOW) === state, `${state} at ${off}`);
    }
  }
});

test('AC-EXC-02-09 the warehouse filter matches the row id and its unshadowed code only', async () => {
  const rows = [
    { id: WH, code: 'WH-A' },
    { id: SHADOW, code: 'WH-B' },
    { id: '44444444-4444-4444-8444-444444444444', code: SHADOW },
  ];
  const findMany = async ({ where }: { where: { id: { in: string[] } } }) =>
    rows.filter((row) => where.id.in.includes(row.id));
  const db = { warehouse: { findMany }, branch: { findMany } } as never;
  assert.deepEqual(await grantedRefs(db, 'warehouse', 'm', { all: false, ids: [WH] }), [
    WH,
    'WH-A',
  ]);
  // The third row's code is another row's id, so filtering by the third row never matches it.
  const third = await grantedRefs(db, 'warehouse', 'm', {
    all: false,
    ids: ['44444444-4444-4444-8444-444444444444'],
  });
  assert.deepEqual(third, ['44444444-4444-4444-8444-444444444444']);
});

test('AC-EXC-02-10 the attempt range filters by failed-attempt count before paging', async () => {
  const asked: number[] = [];
  const atLeast = async (n: number) => {
    asked.push(n);
    return [`s${n}`];
  };
  assert.deepEqual(await attemptsWhere(undefined, undefined, atLeast), []);
  assert.deepEqual(await attemptsWhere(0, undefined, atLeast), []);
  assert.deepEqual(asked, []);
  assert.deepEqual(await attemptsWhere(2, 3, atLeast), [
    { shipment_id: { in: ['s2'] } },
    { shipment_id: { notIn: ['s4'] } },
  ]);
  assert.deepEqual(await attemptsWhere(undefined, 0, atLeast), [
    { shipment_id: { notIn: ['s1'] } },
  ]);
  assert.deepEqual(asked, [2, 4, 1]);
});

test('AC-EXC-02-10 failed attempts come from the mapping version in force at each event', async () => {
  const seen: Prisma.Sql[] = [];
  const db = {
    $queryRaw: async (sql: Prisma.Sql) => {
      seen.push(sql);
      return [{ shipment_id: 's1', failed: 2 }];
    },
  } as never;
  assert.equal((await failedAttemptCounts(db, 'm', [])).size, 0);
  assert.equal(seen.length, 0);
  const counts = await failedAttemptCounts(db, 'm', ['s1', 's2']);
  assert.deepEqual([...counts], [['s1', 2]]);
  const text = seen[0].text.replace(/\s+/g, ' ');
  // Latest start at or before the event, exact raw key, same carrier, this shop only.
  assert.match(text, /v\.carrier_code = s\.carrier_code AND v\.effective_from <= e\.occurred_at/);
  assert.match(text, /ORDER BY v\.effective_from DESC LIMIT 1/);
  assert.match(text, /m\.raw_status = e\.raw_status/);
  assert.match(text, /s\.merchant_id = \$1::uuid/);
  assert.deepEqual(seen[0].values, ['m', FAILED_ATTEMPT_STATUS, ['s1', 's2']]);
  await shipmentsWithAttempts(db, 'm', 3);
  const having = seen[1].text.replace(/\s+/g, ' ');
  assert.match(
    having,
    /c\.merchant_id = \$3::uuid\) GROUP BY e\.shipment_id HAVING count\(\*\) >= \$4/
  );
  assert.deepEqual(seen[1].values, ['m', FAILED_ATTEMPT_STATUS, 'm', 3]);
});
