import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { ExceptionWorkItem } from '@shipde/contracts';
import {
  accountant,
  cases,
  db,
  denied,
  otherOwner,
  owner,
  scoped,
  session,
  shop,
  useWorkboxSuite,
  workboxGet,
} from './exceptions.supertest-support';

useWorkboxSuite();
const detail = (token: string | null, id: string) => workboxGet(token, `/${id}`);

test('a scoped reader gets the list row and its assignment version by ID', async () => {
  for (const [id, query] of [
    [cases.soonLowCod, ''],
    [cases.rescued, '?status=RESCUED'],
  ]) {
    const list = await workboxGet(scoped, query).expect(200);
    const expected = list.body.data.find((row: ExceptionWorkItem) => row.id === id);
    assert.ok(expected);
    const res = await detail(scoped, id).expect(200);
    assert.deepEqual(res.body.data, expected);
    assert.equal(res.body.meta.version, list.body.meta.case_versions[id]);
    assert.ok(Number.isFinite(Date.parse(res.body.meta.evaluated_at)));
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
  }
});

test('foreign, out-of-scope and missing cases have the same 404 error', async () => {
  const missing = await detail(owner, randomUUID());
  denied(missing, 404, 'RESOURCE_NOT_FOUND');
  for (const [token, id] of [
    [otherOwner, cases.overdue],
    [scoped, cases.later],
    [scoped, cases.unplaced],
  ]) {
    const res = await detail(token, id);
    denied(res, 404, 'RESOURCE_NOT_FOUND');
    assert.deepEqual(res.body.error, missing.body.error);
  }
});

test('the detail read enforces session and permission before validating the ID', async () => {
  denied(await detail(null, cases.overdue), 401, 'UNAUTHENTICATED');
  denied(await detail(accountant, cases.overdue), 403, 'FORBIDDEN');
  denied(await detail(accountant, 'invalid-id'), 403, 'FORBIDDEN');
  denied(await detail(owner, 'invalid-id'), 400, 'VALIDATION_ERROR');
  denied(await detail(accountant, '%FF'), 403, 'FORBIDDEN');
  denied(await detail(owner, '%FF'), 400, 'VALIDATION_ERROR');
  const body = await detail(owner, cases.overdue).type('json').send('{"x":');
  denied(body, 400, 'VALIDATION_ERROR');
});

test('a granted warehouse does not expose a case in an ungranted branch', async () => {
  const id = cases.overdue;
  await db.exceptionCase.update({ where: { id, merchant_id: shop }, data: { branch_id: 'north' } });
  const reader = await session(shop, 'WAREHOUSE', ['*'], []);
  denied(await detail(reader.token, id), 404, 'RESOURCE_NOT_FOUND');
  await detail(scoped, id).expect(200);
});
