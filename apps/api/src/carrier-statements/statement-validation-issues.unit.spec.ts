import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { decodeCursor } from './statement-read-query';
import {
  containment,
  type IssueFilter,
  type IssueLineRow,
  issueBinding,
  issueLine,
  issueListQuery,
  issuePage,
} from './statement-validation-issues';

const SHOP = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const IMPORT = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';
const OTHER = '3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b';
const NONE: IssueFilter = { severity: null, field: null, code: null };
const URL = '/api/v1/carrier-statements/imports/x/validation/issues';

const issue = (field: string, code: string, severity = 'BLOCKING') => ({ field, code, severity });
const row = (n: number, status: string, issues: unknown): IssueLineRow => ({
  row_number: n,
  status,
  issues: issues === null ? null : JSON.stringify(issues),
});

/** A BLOCKED file: two error lines, one warning line (the writer's own shapes). */
const ROWS = [
  row(2, 'ERROR', [
    issue('waybill', 'REQUIRED'),
    issue('charged_weight_g', 'DATA_INCOMPLETE', 'WARNING'),
  ]),
  row(4, 'WARNING', [issue('waybill', 'DUPLICATE_WAYBILL', 'WARNING')]),
  row(5, 'ERROR', [issue('row_structure', 'EXTRA_COLUMNS'), issue('cod_vnd', 'INVALID_AMOUNT')]),
];

function rejected(fn: () => unknown) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException, 'a canonical error');
    return { status: err.getStatus(), code: err.code, fields: err.fields ?? [] };
  }
  return assert.fail('expected a canonical error');
}

test('AC-IMP-02-06 every issue line in row order, only matching issues, no stored values', () => {
  const all = issuePage(ROWS, NONE, 50, issueBinding(SHOP, IMPORT, NONE));
  assert.deepEqual(
    all.items.map((i) => [i.row_number, i.status, i.issues.length]),
    [
      [2, 'ERROR', 2],
      [4, 'WARNING', 1],
      [5, 'ERROR', 2],
    ]
  );
  assert.equal(all.next_cursor, null, 'no further line read: last page');
  for (const item of all.items)
    assert.deepEqual(Object.keys(item).sort(), ['issues', 'row_number', 'status']);

  const warnings: IssueFilter = { severity: 'WARNING', field: null, code: null };
  const page = issuePage(ROWS.slice(0, 2), warnings, 50, issueBinding(SHOP, IMPORT, warnings));
  assert.deepEqual(page.items, [
    {
      row_number: 2,
      status: 'ERROR',
      issues: [issue('charged_weight_g', 'DATA_INCOMPLETE', 'WARNING')],
    },
    {
      row_number: 4,
      status: 'WARNING',
      issues: [issue('waybill', 'DUPLICATE_WAYBILL', 'WARNING')],
    },
  ]);
  assert.deepEqual(issuePage([], warnings, 50, []).items, [], 'nothing matches: an empty page');
});

test('AC-IMP-02-06 the cursor continues after the last line shown and is bound to the listing', () => {
  const binding = issueBinding(SHOP, IMPORT, NONE);
  const first = issuePage(ROWS, NONE, 2, binding);
  assert.deepEqual(
    first.items.map((i) => i.row_number),
    [2, 4]
  );
  assert.ok(first.next_cursor);
  assert.equal(decodeCursor(first.next_cursor, binding), 4, 'the next page starts after row 4');
  const second = issuePage(ROWS.slice(2), NONE, 2, binding);
  assert.equal(second.next_cursor, null);
  // Another import, shop or filter set does not continue this listing.
  const code: IssueFilter = { severity: null, field: null, code: 'REQUIRED' };
  for (const other of [
    issueBinding(SHOP, OTHER, NONE),
    issueBinding(OTHER, IMPORT, NONE),
    issueBinding(SHOP, IMPORT, code),
  ]) {
    const e = rejected(() => decodeCursor(first.next_cursor, other));
    assert.deepEqual([e.status, e.fields[0]?.code], [400, 'INVALID_CURSOR']);
  }
});

test('AC-IMP-02-06 the containment pattern carries exactly the given filters', () => {
  assert.equal(containment(NONE), '[]');
  assert.deepEqual(
    JSON.parse(containment({ severity: 'BLOCKING', field: 'waybill', code: 'REQUIRED' })),
    [{ severity: 'BLOCKING', field: 'waybill', code: 'REQUIRED' }]
  );
  assert.deepEqual(
    JSON.parse(containment({ severity: null, field: null, code: 'INVALID_AMOUNT' })),
    [{ code: 'INVALID_AMOUNT' }]
  );
});

test('AC-IMP-02-07 the query takes the three filters, limit and cursor, each once, in their sets', () => {
  assert.deepEqual(
    issueListQuery(`${URL}?severity=BLOCKING&field=cod_vnd&code=INVALID_AMOUNT&limit=10`),
    {
      severity: 'BLOCKING',
      field: 'cod_vnd',
      code: 'INVALID_AMOUNT',
      limit: 10,
      cursor: null,
    }
  );
  assert.equal(issueListQuery(URL).limit, 50);
  const cases: Array<[string, string, string]> = [
    ['severity=ERROR', 'severity', 'INVALID_FORMAT'],
    ['field=raw_payload', 'field', 'INVALID_FORMAT'],
    ['code=required', 'code', 'INVALID_FORMAT'],
    ['code=toString', 'code', 'INVALID_FORMAT'],
    ['status=ERROR', 'query', 'UNKNOWN_PARAMETER'],
    ['code=REQUIRED&code=REQUIRED', 'code', 'DUPLICATE_PARAMETER'],
    ['limit=0', 'limit', 'OUT_OF_RANGE'],
    ['limit=101', 'limit', 'OUT_OF_RANGE'],
    ['cursor=%%', 'query', 'INVALID_ENCODING'],
    ['cursor=a.b', 'cursor', 'INVALID_CURSOR'],
  ];
  for (const [q, field, code] of cases) {
    const e = rejected(() => issueListQuery(`${URL}?${q}`));
    assert.deepEqual(
      [e.status, e.code, e.fields[0]?.field, e.fields[0]?.code],
      [400, 'VALIDATION_ERROR', field, code],
      q
    );
  }
});

test('AC-IMP-02-08 a line whose stored issues are not what the writer stores fails closed', () => {
  const broken: Array<[string, IssueLineRow]> = [
    [
      'issues not an array',
      row(3, 'ERROR', { field: 'waybill', code: 'REQUIRED', severity: 'BLOCKING' }),
    ],
    ['issues []', row(3, 'WARNING', [])],
    ['SQL NULL on an ERROR line', row(3, 'ERROR', null)],
    ['JSONB null', { row_number: 3, status: 'ERROR', issues: 'null' }],
    ['extra key', row(3, 'ERROR', [{ ...issue('waybill', 'REQUIRED'), value: 'GH1' }])],
    ['unknown code', row(3, 'ERROR', [issue('waybill', 'BOGUS')])],
    [
      'code on a field the writer never pairs',
      row(3, 'ERROR', [issue('row_structure', 'REQUIRED')]),
    ],
    ['code with the other severity', row(3, 'WARNING', [issue('waybill', 'REQUIRED', 'WARNING')])],
    [
      'repeated issue',
      row(3, 'ERROR', [issue('waybill', 'REQUIRED'), issue('waybill', 'REQUIRED')]),
    ],
    [
      'ERROR without a blocking issue',
      row(3, 'ERROR', [issue('waybill', 'DUPLICATE_WAYBILL', 'WARNING')]),
    ],
    ['WARNING with a blocking issue', row(3, 'WARNING', [issue('waybill', 'REQUIRED')])],
    ['unknown status', row(3, 'BOGUS', [issue('waybill', 'REQUIRED')])],
    ['VALID line selected', row(3, 'VALID', null)],
    ['row 0', row(0, 'ERROR', [issue('waybill', 'REQUIRED')])],
    ['row above INT4', row(2 ** 31, 'ERROR', [issue('waybill', 'REQUIRED')])],
    ['row as text', { ...row(3, 'ERROR', [issue('waybill', 'REQUIRED')]), row_number: '3' }],
    [
      'a number not a plain literal',
      {
        row_number: 3,
        status: 'ERROR',
        issues: '[{"field":"waybill","code":"REQUIRED","severity":"BLOCKING","x":1.0}]',
      },
    ],
  ];
  for (const [name, r] of broken) {
    const e = rejected(() => issueLine(r, NONE));
    assert.deepEqual([e.status, e.code], [500, 'INTERNAL_ERROR'], name);
  }
  // A selected line holding no issue of the filter means the SQL and the data disagree: 500.
  const code: IssueFilter = { severity: null, field: null, code: 'INVALID_DATE' };
  assert.equal(rejected(() => issueLine(ROWS[0], code)).status, 500);
  // The whole page fails, never a partial one; rows out of order fail too.
  assert.equal(rejected(() => issuePage([ROWS[0], broken[0][1]], NONE, 50, [])).status, 500);
  assert.equal(rejected(() => issuePage([ROWS[1], ROWS[0]], NONE, 50, [])).status, 500);
});

test('AC-IMP-02-08 every (field, code) pair the writer emits reads (no false 500)', () => {
  const pairs: Array<[string, string, string]> = [
    ['waybill', 'REQUIRED', 'BLOCKING'],
    ['batch_total_fee_vnd', 'REQUIRED', 'BLOCKING'],
    ['source_order_id', 'INVALID_FORMAT', 'BLOCKING'],
    ['reported_on', 'INVALID_DATE', 'BLOCKING'],
    ['fee_vat_vnd', 'INVALID_AMOUNT', 'BLOCKING'],
    ['charged_weight_g', 'INVALID_WEIGHT', 'BLOCKING'],
    ['row_structure', 'EXTRA_COLUMNS', 'BLOCKING'],
    ['batch_total_cod_vnd', 'BATCH_TOTAL_INCONSISTENT', 'BLOCKING'],
  ];
  for (const [field, code, severity] of pairs) {
    const line = issueLine(row(7, 'ERROR', [issue(field, code, severity)]), NONE);
    assert.deepEqual(line.issues, [issue(field, code, severity)], `${field} ${code}`);
  }
  const warning = issueLine(
    row(2 ** 31 - 1, 'WARNING', [issue('charged_weight_g', 'DATA_INCOMPLETE', 'WARNING')]),
    NONE
  );
  assert.equal(warning.row_number, 2 ** 31 - 1);
});
