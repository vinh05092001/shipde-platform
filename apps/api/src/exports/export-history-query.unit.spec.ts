import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeHistoryCursor, parseExportHistoryQuery as parse } from './export-history.query';

const SHOP = '0b9a4c1e-1111-4a4a-8a8a-000000000001';
const OTHER = '0b9a4c1e-1111-4a4a-8a8a-000000000002';
const ID = '0b9a4c1e-2222-4a4a-8a8a-000000000001';
const TIME = '2026-12-04T08:00:01.123456Z';

function rejects(raw: Record<string, unknown>, status: number, code: string, field?: string) {
  assert.throws(
    () => parse(raw, SHOP),
    (err: any) => {
      assert.equal(err.getStatus(), status);
      assert.equal(err.code, code);
      if (field)
        assert.ok(
          err.fields?.some((f: { field: string }) => f.field === field),
          field
        );
      return true;
    },
    JSON.stringify(raw)
  );
}

test('AC-COM-05-19 accepts the documented query and defaults the page size', () => {
  assert.deepEqual(parse({}, SHOP), { resource: null, status: null, limit: 25, cursor: null });
  assert.deepEqual(parse(undefined, SHOP).limit, 25);
  const cursor = encodeHistoryCursor(SHOP, { resource: 'users', status: 'failed' }, TIME, ID);
  assert.deepEqual(parse({ resource: 'users', status: 'failed', limit: '100', cursor }, SHOP), {
    resource: 'users',
    status: 'failed',
    limit: 100,
    cursor: { time: TIME, id: ID },
  });
});

test('AC-COM-05-10 AC-COM-05-11 AC-COM-05-19 rejects unknown, repeated and out-of-range parameters', () => {
  rejects({ merchant_id: OTHER }, 400, 'VALIDATION_ERROR', 'merchant_id');
  rejects({ status: ['completed', 'failed'] }, 400, 'VALIDATION_ERROR', 'status');
  rejects({ status: 'done' }, 400, 'VALIDATION_ERROR', 'status');
  for (const limit of ['0', '101', '-1', '1.5', '01', 'abc', ''])
    rejects({ limit }, 400, 'VALIDATION_ERROR', 'limit');
  for (const resource of ['audit_logs', 'ledgers', 'constructor'])
    rejects({ resource }, 400, 'UNSUPPORTED_RESOURCE');
});

test('AC-COM-05-19 a cursor only continues the same merchant and filters', () => {
  const plain = encodeHistoryCursor(SHOP, { resource: null, status: null }, TIME, ID);
  assert.ok(parse({ cursor: plain }, SHOP).cursor);
  const foreign = encodeHistoryCursor(OTHER, { resource: null, status: null }, TIME, ID);
  const tampered = [
    foreign,
    encodeHistoryCursor(SHOP, { resource: null, status: null }, '2026-12-04T08:00:01.123Z', ID),
    encodeHistoryCursor(SHOP, { resource: null, status: null }, TIME, ID.toUpperCase()),
    encodeHistoryCursor(SHOP, { resource: null, status: null }, TIME, "x' OR 1=1"),
    plain + '=',
    'not-json',
    '',
  ];
  for (const cursor of tampered) rejects({ cursor }, 400, 'VALIDATION_ERROR', 'cursor');
  // A cursor from an unfiltered listing cannot continue a filtered one.
  rejects({ cursor: plain, status: 'failed' }, 400, 'VALIDATION_ERROR', 'cursor');
  rejects({ cursor: plain, resource: 'users' }, 400, 'VALIDATION_ERROR', 'cursor');
});
