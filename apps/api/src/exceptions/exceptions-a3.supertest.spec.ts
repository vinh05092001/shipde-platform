import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import type { ExceptionSummaryResponse, ExceptionWorkboxResponse } from '@shipde/contracts';
import type request from 'supertest';
import {
  accountant,
  cases,
  db,
  denied,
  exceptionCase,
  otherOwner,
  owner,
  scoped,
  shop,
  useWorkboxSuite,
  workboxGet as get,
} from './exceptions.supertest-support';

// FEAT-EXC-02 Slice A3 (D20-D22) over HTTP + PostgreSQL: tab groups, waybill search and the
// summary in the list's tenant, permission and warehouse scope.
useWorkboxSuite();

before(async () => {
  const granted = await db.warehouse.findFirstOrThrow({
    where: { merchant_id: shop, code: { startsWith: 'WH-A-' } },
  });
  const hidden = await db.warehouse.findFirstOrThrow({
    where: { merchant_id: shop, code: { startsWith: 'WH-B-' } },
  });
  await exceptionCase(shop, 'waiting', granted.id, 10, 20000, 'DELIVERY_FAIL', 'WAITING_REATTEMPT');
  await exceptionCase(shop, 'returning', hidden.id, 30, 70000, 'DELIVERY_FAIL', 'RETURNING');
  await exceptionCase(shop, 'returned', granted.id, -1, 30000, 'DELIVERY_FAIL', 'RETURNED');
});

const ids = (res: request.Response) =>
  (res.body as ExceptionWorkboxResponse).data.map((item) => item.id);
const summary = (res: request.Response) => (res.body as ExceptionSummaryResponse).data;
const codeOf = async (key: string) =>
  (await db.exceptionCase.findUniqueOrThrow({ where: { id: cases[key] } })).tracking_code;

test('AC-EXC-02-17 status_group lists exactly the tab states', async () => {
  const returns = await get(owner, '?status_group=RETURNS');
  assert.equal(returns.status, 200);
  assert.deepEqual(ids(returns), [cases.returned, cases.returning]);
  assert.deepEqual(ids(await get(owner, '?status_group=WAITING_REATTEMPT')), [cases.waiting]);
  assert.deepEqual(ids(await get(owner, '?status_group=RESCUED')), [cases.rescued]);
  assert.deepEqual(ids(await get(owner, '?status_group=NEEDS_ACTION')), ids(await get(owner)));
  const all = ids(await get(owner, '?status_group=ALL'));
  assert.equal(all.length, 9);
  assert.ok(!all.includes(cases.foreign));
  // The warehouse-scoped user never gets the hidden or unplaced case, whatever the tab.
  const mine = ids(await get(scoped, '?status_group=ALL'));
  assert.deepEqual(
    [...mine].sort(),
    [
      cases.overdue,
      cases.soonHighCod,
      cases.soonLowCod,
      cases.rescued,
      cases.waiting,
      cases.returned,
    ].sort()
  );
  const both = await get(owner, '?status=OPEN&status_group=ALL');
  denied(both, 400, 'VALIDATION_ERROR');
  assert.equal(both.body.error.fields[0].field, 'status_group');
});

test('AC-EXC-02-16 q finds a case by part of its waybill, literally and in scope only', async () => {
  const code = await codeOf('soonHighCod');
  const part = ` ${code.slice(3, 9).toLowerCase()} ${code.slice(9, 15).toLowerCase()} `;
  const hit = await get(owner, `?q=${encodeURIComponent(part)}`);
  assert.equal(hit.status, 200);
  assert.deepEqual(ids(hit), [cases.soonHighCod]);
  const counted = await get(owner, `/summary?q=${encodeURIComponent(part)}`);
  assert.equal(summary(counted).status_groups.ALL, 1);
  // Another shop's waybill never matches, and the hidden warehouse stays hidden for the scoped user.
  const foreign = await codeOf('foreign');
  assert.deepEqual(ids(await get(owner, `?q=${foreign}&status_group=ALL`)), []);
  assert.deepEqual(ids(await get(otherOwner, `?q=${foreign}`)), [cases.foreign]);
  assert.deepEqual(ids(await get(scoped, `?q=${await codeOf('returning')}&status_group=ALL`)), []);
  for (const bad of ['%25%25%25', 'EXC_', 'ab']) {
    const res = await get(owner, `?q=${bad}`);
    denied(res, 400, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields[0].field, 'q');
    assert.doesNotMatch(JSON.stringify(res.body), /%%%|EXC_/);
  }
});

test('AC-EXC-02-18 the summary counts tabs, due states, unassigned and open COD', async () => {
  const res = await get(owner, '/summary');
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const body = res.body as ExceptionSummaryResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.ok(!Number.isNaN(Date.parse(body.meta.evaluated_at)));
  assert.deepEqual(body.data, {
    status_groups: { NEEDS_ACTION: 7, WAITING_REATTEMPT: 1, RESCUED: 1, RETURNS: 2, ALL: 9 },
    due_states: { OVERDUE: 1, DUE_SOON: 3, ON_TRACK: 3 },
    unassigned: 7,
    open_cod_total: 1140000,
  });
  const filtered = summary(await get(owner, '/summary?type=PICKUP_DELAY'));
  assert.deepEqual(filtered.status_groups, {
    NEEDS_ACTION: 1,
    WAITING_REATTEMPT: 0,
    RESCUED: 0,
    RETURNS: 0,
    ALL: 1,
  });
  assert.equal(filtered.open_cod_total, 50000);
  const overdue = summary(await get(owner, '/summary?due_state=OVERDUE'));
  assert.deepEqual(overdue.due_states, { OVERDUE: 1, DUE_SOON: 0, ON_TRACK: 0 });
});

test('AC-EXC-02-18 the summary uses the list scope: warehouse grants and the shop', async () => {
  assert.deepEqual(summary(await get(scoped, '/summary')), {
    status_groups: { NEEDS_ACTION: 4, WAITING_REATTEMPT: 1, RESCUED: 1, RETURNS: 1, ALL: 6 },
    due_states: { OVERDUE: 1, DUE_SOON: 2, ON_TRACK: 1 },
    unassigned: 4,
    open_cod_total: 1070000,
  });
  assert.deepEqual(summary(await get(otherOwner, '/summary')), {
    status_groups: { NEEDS_ACTION: 1, WAITING_REATTEMPT: 0, RESCUED: 0, RETURNS: 0, ALL: 1 },
    due_states: { OVERDUE: 1, DUE_SOON: 0, ON_TRACK: 0 },
    unassigned: 1,
    open_cod_total: 999999,
  });
});

test('AC-EXC-02-18 the summary refuses paging, state, a body and callers without access', async () => {
  for (const suffix of ['?page=1', '?status=OPEN', '?status_group=ALL', '?other=1']) {
    const res = await get(owner, `/summary${suffix}`);
    denied(res, 400, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields[0].field, 'query');
  }
  denied(await get(null, '/summary'), 401, 'UNAUTHENTICATED');
  denied(await get(accountant, '/summary'), 403, 'FORBIDDEN');
  const withBody = await get(owner, '/summary').set('Content-Type', 'application/json').send('{}');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
});

test('AC-EXC-02-22 the list names owners from this shop only; the picker lists who may own', async () => {
  const users = await db.user.findMany({
    where: { merchant_id: shop },
    select: { id: true, role: true },
  });
  const idOf = (role: string) => users.find((user) => user.role === role)!.id;
  // A same-shop user who holds the permission but is no longer active (deactivated).
  const gone = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'Đã nghỉ việc',
      password_hash: 'fixture',
      role: 'WAREHOUSE',
      status: 'Deactivated',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
    },
  });
  await db.exceptionCase.update({
    where: { id: cases.soonHighCod },
    data: { assigned_to: gone.id },
  });
  const foreign = await db.user.findFirstOrThrow({
    where: { merchant_id: { not: shop }, role: 'OWNER', full_name: 'Exception workbox fixture' },
    orderBy: { created_at: 'desc' },
  });
  await db.user.update({ where: { id: idOf('WAREHOUSE') }, data: { full_name: '  Lan Kho  ' } });
  await db.exceptionCase.update({
    where: { id: cases.overdue },
    data: { assigned_to: idOf('WAREHOUSE') },
  });
  await db.exceptionCase.update({ where: { id: cases.later }, data: { assigned_to: foreign.id } });
  try {
    const res = await get(owner, '?status_group=ALL');
    assert.equal(res.status, 200);
    // The foreign owner and the deactivated same-shop owner get no name.
    assert.deepEqual(res.body.meta.assignee_names, { [idOf('WAREHOUSE')]: 'Lan Kho' });
    const picker = await get(owner, '/assignees');
    assert.equal(picker.status, 200);
    assert.equal(picker.headers['cache-control'], 'private, no-store');
    const listed = (picker.body.data as { id: string; display_name: string }[]).map((u) => u.id);
    // OWNER and WAREHOUSE hold shipment:track_exceptions; ACCOUNTANT and other shops never appear.
    assert.deepEqual([...listed].sort(), [idOf('OWNER'), idOf('WAREHOUSE')].sort());
    assert.ok(!listed.includes(foreign.id));
    assert.ok(!listed.includes(gone.id));
    assert.deepEqual(Object.keys(picker.body.data[0]).sort(), ['display_name', 'id']);
    const theirs = await get(otherOwner, '/assignees');
    assert.ok(!(theirs.body.data as { id: string }[]).some((u) => listed.includes(u.id)));
    denied(await get(owner, '/assignees?q=abc'), 400, 'VALIDATION_ERROR');
    denied(await get(null, '/assignees'), 401, 'UNAUTHENTICATED');
    denied(await get(accountant, '/assignees'), 403, 'FORBIDDEN');
  } finally {
    await db.exceptionCase.updateMany({
      where: { id: { in: [cases.overdue, cases.later, cases.soonHighCod] } },
      data: { assigned_to: null },
    });
    await db.user.delete({ where: { id: gone.id } });
  }
});
