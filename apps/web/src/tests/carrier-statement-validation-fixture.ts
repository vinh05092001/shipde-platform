// FEAT-IMP-02 Slice B1: A1 validation reports for the web tests (D15, D16).
export const IMPORT = '22222222-2222-4222-8222-222222222222';
export const ACCOUNT = '11111111-1111-4111-8111-111111111111';

type Json = Record<string, unknown>;

/** A BLOCKED report: one line error, one batch mismatch, two warning groups. */
export function blockedReport(over: Json = {}): Json {
  return {
    import_id: IMPORT,
    carrier_account_id: ACCOUNT,
    revision: 2,
    status: 'BLOCKED',
    promotable: false,
    blocking_reasons: ['LINE_ERRORS', 'BATCH_MISMATCH'],
    lines: {
      declared: 9,
      stored: 9,
      valid: 2,
      warning: 6,
      error: 1,
      blank_rows_skipped: 1,
      accounted: true,
    },
    batches: { total: 2, matched: 1, mismatch: 1, unverifiable: 0 },
    blocking: { line_count: 1, issue_count: 1 },
    non_blocking: { line_count: 7, issue_count: 8 },
    issues: [
      {
        severity: 'BLOCKING',
        field: 'cod_vnd',
        code: 'INVALID_AMOUNT',
        issue_count: 1,
        line_count: 1,
        first_rows: [4],
      },
      {
        severity: 'WARNING',
        field: 'charged_weight_g',
        code: 'DATA_INCOMPLETE',
        issue_count: 7,
        line_count: 7,
        first_rows: [2, 3, 4, 6, 7],
      },
      {
        severity: 'WARNING',
        field: 'waybill',
        code: 'DUPLICATE_WAYBILL',
        issue_count: 1,
        line_count: 1,
        first_rows: [9],
      },
    ],
    ...over,
  };
}

/** A STAGED, promotable report with only warnings. */
export function stagedReport(over: Json = {}): Json {
  return blockedReport({
    status: 'STAGED',
    promotable: true,
    blocking_reasons: [],
    lines: {
      declared: 3,
      stored: 3,
      valid: 2,
      warning: 1,
      error: 0,
      blank_rows_skipped: 1,
      accounted: true,
    },
    batches: { total: 1, matched: 1, mismatch: 0, unverifiable: 0 },
    blocking: { line_count: 0, issue_count: 0 },
    non_blocking: { line_count: 1, issue_count: 1 },
    issues: [
      {
        severity: 'WARNING',
        field: 'charged_weight_g',
        code: 'DATA_INCOMPLETE',
        issue_count: 1,
        line_count: 1,
        first_rows: [3],
      },
    ],
    ...over,
  });
}

export const ok = (data: Json, correlation = 'corr-200') => ({
  data,
  meta: { correlation_id: correlation },
});

/** FEAT-IMP-02 Slice B2: on-contract A2 issue-line page fixtures (no values echoed). */
export function blockedIssuesPage1(over: Json = {}): Json {
  return {
    import_id: IMPORT,
    items: [
      {
        row_number: 2,
        status: 'WARNING',
        issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
      },
      {
        row_number: 4,
        status: 'ERROR',
        issues: [
          { field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
          { field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' },
        ],
      },
    ],
    next_cursor: 'cur_page_2_row_4',
    ...over,
  };
}

export function blockedIssuesPage2(over: Json = {}): Json {
  return {
    import_id: IMPORT,
    items: [
      {
        row_number: 9,
        status: 'WARNING',
        issues: [{ field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' }],
      },
    ],
    next_cursor: null,
    ...over,
  };
}

export function stagedIssuesPage(over: Json = {}): Json {
  return {
    import_id: IMPORT,
    items: [
      {
        row_number: 3,
        status: 'WARNING',
        issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
      },
    ],
    next_cursor: null,
    ...over,
  };
}

export function emptyIssuesPage(over: Json = {}): Json {
  return {
    import_id: IMPORT,
    items: [],
    next_cursor: null,
    ...over,
  };
}
