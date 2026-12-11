import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CarrierStatementValidation } from '@shipde/contracts';
import { ValidationReport } from '@/features/carrier-statements/ValidationPanel';
import { decodeValidation } from '@/features/carrier-statements/validation-decode';
import { REASON_TEXT } from '@/features/carrier-statements/validation-labels';
import {
  ACCOUNT,
  blockedReport,
  IMPORT,
  ok,
  stagedReport,
} from './carrier-statement-validation-fixture';

// FEAT-IMP-02 Slice B1 (D16): what the panel says for each kind of A1 report.
const render = (
  data: Record<string, unknown>,
  promotionReceipt?: { import_id: string; revision: number }
) => {
  const report = decodeValidation(ok(data), IMPORT) as CarrierStatementValidation;
  assert.ok(report);
  return renderToStaticMarkup(
    <ValidationReport report={report} promotionReceipt={promotionReceipt} />
  );
};
const count = (html: string, testId: string) => html.split(`data-testid="${testId}"`).length - 1;

test('AC-IMP-02-09: a STAGED statement with only warnings is ready, with its warning groups', () => {
  const html = render(stagedReport());
  assert.ok(html.includes('data-testid="validation-headline-warn"'));
  assert.ok(html.includes('Sẵn sàng đưa vào đối soát, có cảnh báo'));
  assert.ok(html.includes('chưa được đưa vào đối soát'));
  assert.equal(count(html, 'validation-reason'), 0);
  assert.equal(count(html, 'validation-unaccounted'), 0);
  assert.ok(html.includes('data-testid="validation-blocking-none"'));
  assert.equal(count(html, 'validation-warning'), 1);
  assert.match(html, /data-testid="validation-blank">1</);
  const clean = render(
    stagedReport({ non_blocking: { line_count: 0, issue_count: 0 }, issues: [] })
  );
  assert.ok(clean.includes('data-testid="validation-headline-ok"'));
  assert.ok(clean.includes('data-testid="validation-warning-none"'));
});

test('AC-IMP-02-09: a BLOCKED statement lists each reason and its groups, blocking first', () => {
  const html = render(blockedReport());
  assert.ok(html.includes('data-testid="validation-headline-risk"'));
  assert.equal(count(html, 'validation-reason'), 2);
  assert.ok(html.includes(REASON_TEXT.LINE_ERRORS) && html.includes(REASON_TEXT.BATCH_MISMATCH));
  assert.ok(html.includes('Vấn đề chặn: 1 vấn đề trên 1 dòng'));
  assert.ok(html.includes('Cảnh báo (không chặn): 8 vấn đề trên 7 dòng'));
  assert.ok(
    html.indexOf('data-testid="validation-blocking"') <
      html.indexOf('data-testid="validation-warning"')
  );
  assert.equal(count(html, 'validation-warning'), 2);
  // Seven lines, five rows shown: the rest is counted, never dropped.
  assert.ok(html.includes('2, 3, 4, 6, 7 và 2 dòng khác'));
  assert.ok(html.includes('Số tiền không phải số nguyên VND hợp lệ'));
  assert.match(html, /data-testid="validation-statuses">2 \/ 6 \/ 1</);
  assert.match(html, /data-testid="validation-batches">1 \/ 1 \/ 0 \(của 2\)</);
});

test('AC-IMP-02-09: unaccounted lines are a separate alert and never ready', () => {
  const html = render(
    stagedReport({
      promotable: false,
      blocking_reasons: ['LINES_UNACCOUNTED'],
      lines: { ...(stagedReport().lines as object), declared: 4, accounted: false },
    })
  );
  assert.ok(html.includes('data-testid="validation-headline-risk"'));
  assert.ok(!html.includes('Sẵn sàng'));
  assert.equal(count(html, 'validation-unaccounted'), 1);
  assert.ok(html.includes('Ghi nhận lúc nhập 4 dòng, hiện lưu 3 dòng'));
  assert.ok(html.includes(REASON_TEXT.LINES_UNACCOUNTED));
});

test('only a receipt for the displayed import and revision changes the promotion copy', () => {
  const receipt = { import_id: IMPORT, revision: 2 };
  const promoted = 'Bảng kê đã được đưa vào đối soát.';
  const pending = 'Bảng kê chưa được đưa vào đối soát.';
  const warning = render(stagedReport(), receipt);
  assert.ok(warning.includes(promoted) && !warning.includes(pending));
  assert.ok(warning.includes('data-testid="validation-headline-warn"'));
  assert.equal(count(warning, 'validation-warning'), 1);
  assert.match(warning, /data-testid="validation-statuses">2 \/ 1 \/ 0</);

  const clean = render(
    stagedReport({ non_blocking: { line_count: 0, issue_count: 0 }, issues: [] }),
    receipt
  );
  assert.ok(clean.includes(promoted) && !clean.includes(pending));
  assert.ok(clean.includes('data-testid="validation-headline-ok"'));

  for (const stale of [
    { ...receipt, revision: 1 },
    { ...receipt, import_id: ACCOUNT },
  ]) {
    const html = render(stagedReport(), stale);
    assert.ok(html.includes(pending) && !html.includes(promoted));
  }
  const blocked = render(blockedReport(), receipt);
  assert.ok(blocked.includes('data-testid="validation-headline-risk"'));
  assert.ok(!blocked.includes(promoted));
});
