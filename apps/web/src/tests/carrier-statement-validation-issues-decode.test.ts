import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeValidationIssues,
  EMPTY_ISSUE_FILTER,
  type ValidationIssueFilter,
} from '@/features/carrier-statements/validation-issues-decode';
import {
  blockedIssuesPage1,
  blockedIssuesPage2,
  emptyIssuesPage,
  IMPORT,
  ok,
} from './carrier-statement-validation-fixture';

// FEAT-IMP-02 Slice B2 (AC-IMP-02-14, D19): strict closed decoding & coherence of A2 issue-line pages.
const expectDefault = (
  over: Partial<{
    importId: string;
    filter: ValidationIssueFilter;
    limit: number;
    afterRow: number;
  }> = {}
) => ({
  importId: IMPORT,
  filter: EMPTY_ISSUE_FILTER,
  limit: 20,
  ...over,
});

test('AC-IMP-02-14: on-contract issue-line pages decode for the requested import and cursor position', () => {
  const page1 = decodeValidationIssues(ok(blockedIssuesPage1()), expectDefault());
  assert.ok(page1);
  assert.equal(page1.items.length, 2);
  assert.equal(page1.next_cursor, 'cur_page_2_row_4');

  const page2 = decodeValidationIssues(ok(blockedIssuesPage2()), expectDefault({ afterRow: 4 }));
  assert.ok(page2);
  assert.equal(page2.items[0].row_number, 9);
  assert.equal(page2.next_cursor, null);

  const empty = decodeValidationIssues(ok(emptyIssuesPage()), expectDefault());
  assert.ok(empty);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.next_cursor, null);

  // Filtered page: an ERROR line carrying both blocking + warning returns only the matching WARNING issue.
  const filteredErrorLine = ok({
    import_id: IMPORT,
    items: [
      {
        row_number: 4,
        status: 'ERROR',
        issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
      },
    ],
    next_cursor: null,
  });
  const decodedFiltered = decodeValidationIssues(
    filteredErrorLine,
    expectDefault({
      filter: { severity: 'WARNING', field: 'charged_weight_g', code: 'DATA_INCOMPLETE' },
    })
  );
  assert.ok(decodedFiltered);
  assert.equal(decodedFiltered.items[0].status, 'ERROR');
});

test('AC-IMP-02-14: mismatched import, leaked shipment/payer fields, and off-contract shapes are refused', () => {
  assert.equal(
    decodeValidationIssues(
      ok(blockedIssuesPage1()),
      expectDefault({ importId: '33333333-3333-4333-8333-333333333333' })
    ),
    null
  );
  assert.equal(decodeValidationIssues(blockedIssuesPage1(), expectDefault()), null);
  assert.equal(
    decodeValidationIssues({ ...ok(blockedIssuesPage1()), extra: 1 }, expectDefault()),
    null
  );
  assert.equal(
    decodeValidationIssues({ data: blockedIssuesPage1(), meta: null }, expectDefault()),
    null
  );

  const badPages: Record<string, unknown>[] = [
    { extra: true },
    { import_id: 'not-a-uuid' },
    { next_cursor: 'bad cursor with space' },
    { next_cursor: '' },
    { items: [], next_cursor: 'cur_should_be_null' },
    { items: 'not-an-array' },
    // Extra shipment/payer/value keys must never pass the closed decoder.
    {
      items: [
        {
          row_number: 2,
          status: 'WARNING',
          waybill: 'WB-LEAK-001',
          issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
        },
      ],
    },
    {
      items: [
        {
          row_number: 2,
          status: 'WARNING',
          issues: [
            {
              field: 'charged_weight_g',
              code: 'DATA_INCOMPLETE',
              severity: 'WARNING',
              payer_name: 'Nguyen Van A',
            },
          ],
        },
      ],
    },
    {
      items: [
        {
          row_number: 2,
          status: 'VALID',
          issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
        },
      ],
    },
    {
      items: [{ row_number: 2, status: 'WARNING', issues: [] }],
    },
    {
      items: [
        {
          row_number: 0,
          status: 'WARNING',
          issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
        },
      ],
    },
    {
      items: [
        {
          row_number: 2 ** 31,
          status: 'WARNING',
          issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
        },
      ],
    },
  ];

  for (const over of badPages) {
    assert.equal(
      decodeValidationIssues(ok(blockedIssuesPage1(over)), expectDefault()),
      null,
      JSON.stringify(over)
    );
  }
});

test('AC-IMP-02-14: incoherent row order, invalid pairs, duplicate issues, status conflicts, and filter mismatches are refused', () => {
  // Items exceeding requested limit
  assert.equal(decodeValidationIssues(ok(blockedIssuesPage1()), expectDefault({ limit: 1 })), null);

  // Page 2 row_number not strictly greater than previous page's last row_number
  assert.equal(
    decodeValidationIssues(ok(blockedIssuesPage2()), expectDefault({ afterRow: 9 })),
    null
  );

  const incoherent: Record<string, unknown>[] = [
    // Out-of-order rows within page
    {
      items: [
        {
          row_number: 5,
          status: 'WARNING',
          issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
        },
        {
          row_number: 5,
          status: 'WARNING',
          issues: [{ field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' }],
        },
      ],
    },
    // Invalid (code, field) pair: DATA_INCOMPLETE only exists on charged_weight_g
    {
      items: [
        {
          row_number: 2,
          status: 'WARNING',
          issues: [{ field: 'waybill', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
        },
      ],
    },
    // Wrong severity for code: INVALID_AMOUNT is always BLOCKING
    {
      items: [
        {
          row_number: 2,
          status: 'WARNING',
          issues: [{ field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'WARNING' }],
        },
      ],
    },
    // Duplicate (field, code) on one line
    {
      items: [
        {
          row_number: 2,
          status: 'WARNING',
          issues: [
            { field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' },
            { field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' },
          ],
        },
      ],
    },
    // WARNING line carrying a BLOCKING issue
    {
      items: [
        {
          row_number: 2,
          status: 'WARNING',
          issues: [{ field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' }],
        },
      ],
    },
    // Unfiltered ERROR line carrying no BLOCKING issue
    {
      items: [
        {
          row_number: 2,
          status: 'ERROR',
          issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
        },
      ],
    },
  ];

  for (const over of incoherent) {
    assert.equal(
      decodeValidationIssues(ok(blockedIssuesPage1(over)), expectDefault()),
      null,
      JSON.stringify(over)
    );
  }

  // Returned issue violates active filter
  assert.equal(
    decodeValidationIssues(
      ok(blockedIssuesPage1()),
      expectDefault({ filter: { severity: 'BLOCKING', field: null, code: null } })
    ),
    null
  );
});
