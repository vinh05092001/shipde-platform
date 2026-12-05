import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeValidation } from '@/features/carrier-statements/validation-decode';
import { blockedReport, IMPORT, ok, stagedReport } from './carrier-statement-validation-fixture';

// FEAT-IMP-02 Slice B1 (D15): only a closed, coherent A1 report of the requested import is shown.
const group = (blockedReport().issues as Record<string, unknown>[])[0];
const lines = blockedReport().lines as Record<string, unknown>;

test('AC-IMP-02-10: contract reports decode, for the requested import only', () => {
  assert.ok(decodeValidation(ok(blockedReport()), IMPORT));
  assert.ok(decodeValidation(ok(stagedReport()), IMPORT));
  assert.equal(decodeValidation(ok(blockedReport()), '33333333-3333-4333-8333-333333333333'), null);
  assert.equal(decodeValidation(blockedReport(), IMPORT), null);
  assert.equal(decodeValidation({ ...ok(blockedReport()), extra: 1 }, IMPORT), null);
  assert.equal(decodeValidation({ data: blockedReport(), meta: null }, IMPORT), null);
});

test('AC-IMP-02-10: every off-contract shape is refused', () => {
  const withGroup = (over: Record<string, unknown>) => ({
    issues: [{ ...group, ...over }, ...(blockedReport().issues as unknown[]).slice(1)],
  });
  const bad: Record<string, unknown>[] = [
    { extra: 1 },
    { carrier_account_id: 'acct' },
    { revision: 0 },
    { status: 'PROMOTED' },
    { promotable: 'no' },
    { blocking_reasons: ['LINE_ERRORS', 'BATCH_MISMATCH', 'OTHER'] },
    { lines: { ...lines, note: 'x' } },
    { lines: { ...lines, declared: 0 } },
    { lines: { ...lines, stored: -1 } },
    { lines: { ...lines, valid: 2 ** 53 } },
    { lines: { ...lines, accounted: 1 } },
    { batches: { total: 2, matched: 1, mismatch: 1 } },
    { blocking: { line_count: 1, issue_count: 1.5 } },
    { issues: null },
    withGroup({ severity: 'INFO' }),
    withGroup({ field: 'Cod Vnd' }),
    withGroup({ code: 'invalid' }),
    withGroup({ value: '1,5' }),
    withGroup({ first_rows: [] }),
    withGroup({ first_rows: [0] }),
    withGroup({ line_count: 0 }),
  ];
  for (const over of bad)
    assert.equal(decodeValidation(ok(blockedReport(over)), IMPORT), null, JSON.stringify(over));
  const warn = (blockedReport().issues as Record<string, unknown>[])[1];
  for (const rows of [
    [2, 3, 4, 6],
    [2, 3, 4, 6, 7, 8],
    [3, 2, 4, 6, 7],
    [2, 2, 4, 6, 7],
  ]) {
    const issues = [
      group,
      { ...warn, first_rows: rows },
      ...(blockedReport().issues as unknown[]).slice(2),
    ];
    assert.equal(decodeValidation(ok(blockedReport({ issues })), IMPORT), null, String(rows));
  }
});

test('AC-IMP-02-10: an incoherent report is refused, never shown in part', () => {
  const [b, w1, w2] = blockedReport().issues as Record<string, unknown>[];
  const incoherent: Record<string, unknown>[] = [
    { promotable: true },
    { status: 'STAGED' },
    { blocking_reasons: ['BATCH_MISMATCH', 'LINE_ERRORS'] },
    { blocking_reasons: ['LINE_ERRORS', 'LINE_ERRORS', 'BATCH_MISMATCH'] },
    { blocking_reasons: ['LINE_ERRORS'] },
    { lines: { ...lines, accounted: false } },
    { lines: { ...lines, valid: 3 } },
    { batches: { total: 3, matched: 1, mismatch: 1, unverifiable: 0 } },
    { issues: [w1, b, w2] },
    { blocking: { line_count: 1, issue_count: 2 } },
    { non_blocking: { line_count: 7, issue_count: 7 } },
    { non_blocking: { line_count: 6, issue_count: 8 } },
    { issues: [{ ...b, issue_count: 0 }, w1, w2] },
  ];
  for (const over of incoherent)
    assert.equal(decodeValidation(ok(blockedReport(over)), IMPORT), null, JSON.stringify(over));
  // Unaccounted lines: LINES_UNACCOUNTED exactly when accounted is false, never promotable.
  const lost = stagedReport({
    promotable: false,
    blocking_reasons: ['LINES_UNACCOUNTED'],
    lines: { ...(stagedReport().lines as object), declared: 4, accounted: false },
  });
  assert.ok(decodeValidation(ok(lost), IMPORT));
  // A BLOCKED import with no reason, or a STAGED one with an error line while every line is there.
  assert.equal(
    decodeValidation(ok(stagedReport({ status: 'BLOCKED', promotable: false })), IMPORT),
    null
  );
  const stagedError = stagedReport({
    promotable: false,
    blocking_reasons: ['LINE_ERRORS'],
    lines: { ...(stagedReport().lines as object), valid: 1, error: 1 },
  });
  assert.equal(decodeValidation(ok(stagedError), IMPORT), null);
  assert.equal(decodeValidation(ok({ ...lost, promotable: true }), IMPORT), null);
});
