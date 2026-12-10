import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExceptionWorkboxResponse } from '@shipde/contracts';
import type request from 'supertest';
import {
  accountant,
  cases,
  db,
  denied,
  HOUR,
  otherOwner,
  owner,
  scoped,
  session,
  shop,
  useWorkboxSuite,
  workboxGet as list,
} from './exceptions.supertest-support';

useWorkboxSuite();

const ids = (res: request.Response) =>
  (res.body as ExceptionWorkboxResponse).data.map((item) => item.id);

test('AC-EXC-02-01 the owner gets open cases by deadline, then COD, with due state', async () => {
  const res = await list(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as ExceptionWorkboxResponse;
  // soonHighCod was created first, so its deadline is the earlier of the two.
  assert.deepEqual(ids(res), [
    cases.overdue,
    cases.unplaced,
    cases.soonHighCod,
    cases.soonLowCod,
    cases.later,
  ]);
  const [first] = body.data;
  assert.equal(first.due_state, 'OVERDUE');
  assert.equal(first.cod_amount, 100000);
  assert.equal(first.carrier_code, 'GHN');
  assert.equal(first.status, 'OPEN');
  assert.equal(body.data[2].due_state, 'DUE_SOON');
  assert.equal(body.data[4].due_state, 'ON_TRACK');
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual([body.meta.page, body.meta.page_size], [1, 50]);
});

test('AC-EXC-02-01 equal deadlines put the higher COD first', async () => {
  const deadline = new Date(Date.now() + 30 * HOUR);
  await db.exceptionCase.updateMany({
    where: { merchant_id: shop, id: { in: [cases.soonHighCod, cases.soonLowCod] } },
    data: { deadline_at: deadline },
  });
  const res = await list(owner, '?type=DELIVERY_FAIL');
  assert.equal(res.status, 200);
  assert.deepEqual(ids(res), [cases.overdue, cases.unplaced, cases.soonHighCod, cases.later]);
  const both = await list(owner);
  const order = ids(both);
  assert.ok(order.indexOf(cases.soonHighCod) < order.indexOf(cases.soonLowCod));
});

test('AC-EXC-02-02 a warehouse-scoped user sees only cases of granted warehouses', async () => {
  const res = await list(scoped);
  assert.equal(res.status, 200);
  // Stored by row id or by the granted row's code; the other warehouse and the unplaced case stay hidden.
  const visible = ids(res);
  assert.deepEqual(
    [...visible].sort(),
    [cases.overdue, cases.soonHighCod, cases.soonLowCod].sort()
  );
});

test('AC-EXC-02-03 another shop sees only its own cases', async () => {
  const res = await list(otherOwner);
  assert.equal(res.status, 200);
  assert.deepEqual(ids(res), [cases.foreign]);
  const mine = await list(owner, '?page_size=200');
  assert.ok(!ids(mine).includes(cases.foreign));
});

test('AC-EXC-02-04 filters and paging', async () => {
  const type = await list(owner, '?type=PICKUP_DELAY');
  assert.deepEqual(ids(type), [cases.soonLowCod]);
  const closed = await list(owner, '?status=RESCUED');
  assert.deepEqual(ids(closed), [cases.rescued]);
  const all = ids(await list(owner));
  const page2 = await list(owner, '?page=2&page_size=2');
  assert.deepEqual(ids(page2), all.slice(2, 4));
  const bad = await list(owner, '?page_size=500');
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.equal(bad.body.error.fields[0].field, 'page_size');
});

test('AC-EXC-02-05 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await list(null), 401, 'UNAUTHENTICATED');
  denied(await list(accountant), 403, 'FORBIDDEN');
  const withBody = await list(owner).set('Content-Type', 'application/json').send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await list(ended.token);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
