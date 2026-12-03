import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CarrierStatementImportLine } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import {
  decodeCursor,
  encodeCursor,
  importListQuery,
  importReadQuery,
  lineListQuery,
  splitQuery,
} from './statement-read-query';
import { lineView, vnd } from './statement-read-views';
import { carriesBody, rewriteStatementReadPath } from './statement-reads-guard';

const ACCOUNT = '0b6d7c1e-8f4a-4c2b-9a1d-3e5f6a7b8c9d';
const SHOP = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const IMPORT = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';

/** Runs `fn` and returns the canonical error parts it threw. */
function rejected(fn: () => unknown) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException, 'a canonical error');
    const e = err as CanonicalApiException;
    return { status: e.getStatus(), code: e.code, retryable: e.retryable, fields: e.fields ?? [] };
  }
  assert.fail('expected a canonical error');
}
const field = (fn: () => unknown) => {
  const { status, fields } = rejected(fn);
  assert.equal(status, 400);
  return `${fields[0].field}:${fields[0].code}`;
};

test('AC-IMP-04-10 the hand-split query rejects unknown, repeated and undecodable keys', () => {
  const url = '/api/v1/carrier-statements/imports';
  assert.deepEqual(
    [...splitQuery(`${url}?a=x+y%2Bz&&b`, ['a', 'b'])],
    [
      ['a', 'x y+z'],
      ['b', ''],
    ]
  );
  // The unknown key is client text: reported without its name.
  assert.equal(
    field(() => splitQuery(`${url}?merchant_id=x`, ['a'])),
    'query:UNKNOWN_PARAMETER'
  );
  assert.equal(
    field(() => splitQuery(`${url}?a[]=1`, ['a'])),
    'query:UNKNOWN_PARAMETER'
  );
  // A repeat hidden behind more than 1000 empty or filler segments is still seen.
  const pad = '&'.repeat(1100);
  assert.equal(
    field(() => splitQuery(`${url}?a=1${pad}a=2`, ['a'])),
    'a:DUPLICATE_PARAMETER'
  );
  assert.equal(
    field(() => splitQuery(`${url}?a=%FF`, ['a'])),
    'query:INVALID_ENCODING'
  );
  assert.equal(
    field(() => importReadQuery(`${url}/${IMPORT}?x=1`)),
    'query:UNKNOWN_PARAMETER'
  );
  importReadQuery(`${url}/${IMPORT}?`);
});

test('AC-IMP-04-10 list parameters: account required, limit 1..100, closed filter values', () => {
  const base = '/api/v1/carrier-statements/imports';
  assert.equal(
    field(() => importListQuery(base)),
    'carrier_account_id:REQUIRED'
  );
  assert.equal(
    field(() => importListQuery(`${base}?carrier_account_id=nope`)),
    'carrier_account_id:INVALID_FORMAT'
  );
  for (const limit of ['0', '101', '01', '1.5', '-1', ''])
    assert.equal(
      field(() => importListQuery(`${base}?carrier_account_id=${ACCOUNT}&limit=${limit}`)),
      'limit:OUT_OF_RANGE'
    );
  assert.deepEqual(importListQuery(`${base}?carrier_account_id=${ACCOUNT.toUpperCase()}`), {
    accountId: ACCOUNT,
    limit: 50,
    cursor: null,
  });
  const lines = `${base}/${IMPORT}/lines`;
  assert.equal(
    field(() => lineListQuery(`${lines}?status=valid`)),
    'status:INVALID_FORMAT'
  );
  assert.equal(
    field(() => lineListQuery(`${lines}?batch_ref=`)),
    'batch_ref:INVALID_FORMAT'
  );
  assert.equal(
    field(() => lineListQuery(`${lines}?issue_code=x'`)),
    'issue_code:INVALID_FORMAT'
  );
  assert.equal(
    field(() => lineListQuery(`${lines}?cursor=a.b`)),
    'cursor:INVALID_CURSOR'
  );
  assert.deepEqual(
    lineListQuery(`${lines}?status=ERROR&batch_ref=B-1%2F2&issue_code=INVALID_AMOUNT&limit=100`),
    { status: 'ERROR', batchRef: 'B-1/2', issueCode: 'INVALID_AMOUNT', limit: 100, cursor: null }
  );
});

test('AC-IMP-04-10 the cursor is strict and bound to its listing', () => {
  const binding = ['lines', SHOP, IMPORT, 'ERROR', null, null];
  const cursor = encodeCursor(binding, 40);
  assert.equal(decodeCursor(cursor, binding), 40);
  assert.equal(decodeCursor(null, binding), null);
  const bad = (c: string, b = binding) => field(() => decodeCursor(c, b));
  // Another filter, import or shop cannot be continued with this cursor.
  assert.equal(
    bad(cursor, ['lines', SHOP, IMPORT, 'WARNING', null, null]),
    'cursor:INVALID_CURSOR'
  );
  assert.equal(
    bad(cursor, ['lines', ACCOUNT, IMPORT, 'ERROR', null, null]),
    'cursor:INVALID_CURSOR'
  );
  const forged = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  for (const last of [0, 1.5, '40', 2 ** 31, -1, null])
    assert.equal(bad(forged([...binding, last])), 'cursor:INVALID_CURSOR', String(last));
  assert.equal(bad(forged([...binding, 40, 41])), 'cursor:INVALID_CURSOR');
  assert.equal(bad(`${cursor}A`), 'cursor:INVALID_CURSOR', 'non-canonical base64url');
  assert.equal(bad(Buffer.from('not json').toString('base64url')), 'cursor:INVALID_CURSOR');
});

test('AC-IMP-04-10 round 3: a cursor whose key JSON.parse would round, or any other spelling, is 400', () => {
  const binding = ['lines', SHOP, IMPORT, null, null, null];
  const text = Buffer.from(encodeCursor(binding, 1), 'base64url').toString('utf8');
  assert.ok(text.endsWith(',1]'));
  const spelled = (t: string) => Buffer.from(t).toString('base64url');
  // Codex round 3 repro: the last key rounds to 1 and used to continue after row 1.
  const fractional = spelled(text.replace(/,1\]$/, ',1.00000000000000001]'));
  assert.equal(
    field(() => decodeCursor(fractional, binding)),
    'cursor:INVALID_CURSOR'
  );
  const respelled = [
    text.replace(/,1\]$/, ',1.0]'),
    text.replace(/,1\]$/, ',1e0]'),
    text.replace(/,1\]$/, ', 1]'),
    text.replace('"lines"', '"\\u006cines"'),
    ` ${text}`,
  ];
  for (const t of respelled)
    assert.equal(
      field(() => decodeCursor(spelled(t), binding)),
      'cursor:INVALID_CURSOR',
      t
    );
  assert.equal(decodeCursor(spelled(text), binding), 1, 'the canonical text still continues');
});

const line = (over: Partial<CarrierStatementImportLine> = {}): CarrierStatementImportLine => ({
  id: IMPORT,
  import_id: IMPORT,
  merchant_id: SHOP,
  row_number: 3,
  status: 'ERROR',
  raw_payload: { waybill: 'GH1', cod_vnd: '1.5' },
  raw_sha256: 'a'.repeat(64),
  waybill: 'GH1',
  source_order_id: null,
  batch_ref: 'B1',
  reported_on: new Date('2026-11-30T00:00:00.000Z'),
  cod_vnd: null,
  fee_base_vnd: 9_999_999_999n,
  fee_surcharge_vnd: 0n,
  fee_cod_vnd: 0n,
  fee_insurance_vnd: 0n,
  fee_return_vnd: 0n,
  fee_vat_vnd: 1n,
  fee_total_vnd: 10_000_000_000n,
  charged_weight_g: null,
  issues: [{ field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' }],
  ...over,
});

test('AC-IMP-04-09 a stored line is shown with integer VND, raw cells, raw hash and issues', () => {
  const view = lineView(line());
  assert.equal(view.fee_base_vnd, 9_999_999_999);
  assert.equal(view.fee_total_vnd, 10_000_000_000);
  assert.equal(view.cod_vnd, null);
  assert.equal(view.reported_on, '2026-11-30');
  assert.deepEqual(view.raw_payload, { waybill: 'GH1', cod_vnd: '1.5' });
  assert.deepEqual(view.issues, [
    { field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
  ]);
  assert.equal('merchant_id' in view || 'import_id' in view || 'id' in view, false);
  assert.deepEqual(lineView(line({ status: 'VALID', issues: null })).issues, []);
});

test('AC-IMP-04-12 stored values outside the A1 invariants fail closed with a non-retryable 500', () => {
  assert.equal(vnd(BigInt(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
  const broken = [
    () => vnd(BigInt(Number.MAX_SAFE_INTEGER) + 1n),
    () => vnd(-1n),
    () => lineView(line({ status: 'STAGED' })),
    () => lineView(line({ issues: { code: 'X' } })),
    () => lineView(line({ issues: [{ field: 'a', code: 'X', severity: 'INFO' }] })),
    () => lineView(line({ issues: [{ field: 1, code: 'X', severity: 'WARNING' }] })),
    () => lineView(line({ raw_payload: { cod_vnd: 15 } })),
    () => lineView(line({ raw_payload: ['GH1'] })),
  ];
  for (const fn of broken) {
    const e = rejected(fn);
    assert.deepEqual([e.status, e.code, e.retryable], [500, 'INTERNAL_ERROR', false]);
  }
});

test('AC-IMP-04-10 the read guard rewrites an undecodable id and treats only real bodies as bodies', () => {
  const base = '/api/v1/carrier-statements/imports';
  assert.equal(rewriteStatementReadPath(`${base}/%FF`), `${base}/invalid`);
  assert.equal(rewriteStatementReadPath(`${base}/%FF/lines?x=%FF`), `${base}/invalid/lines?x=%FF`);
  assert.equal(rewriteStatementReadPath(`${base}/${IMPORT}`), `${base}/${IMPORT}`);
  // Sub-routes with their own guards are left alone.
  assert.equal(rewriteStatementReadPath(`${base}/%FF/validation`), `${base}/%FF/validation`);
  assert.equal(carriesBody({ 'content-length': '00' }), false);
  assert.equal(carriesBody({}), false);
  assert.equal(carriesBody({ 'content-length': '2' }), true);
  assert.equal(carriesBody({ 'transfer-encoding': 'chunked' }), true);
});
