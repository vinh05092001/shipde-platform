import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  blockedIssuesPage1,
  blockedIssuesPage2,
  blockedReport,
  emptyIssuesPage,
  IMPORT,
  stagedIssuesPage,
  stagedReport,
} from '../src/tests/carrier-statement-validation-fixture';
import {
  ORIGIN,
  IMPORT_2,
  TOKEN,
  uploadReply,
  validationOk,
  issuesOk,
} from './carrier-statement-validation-fixtures';
import {
  openPage,
  validationRegion,
  submitStatement,
  h,
  registerStatementHarness,
} from './carrier-statement-validation-harness';

registerStatementHarness();

test('AC-IMP-02-13/16 (Slice B2): pages issue lines forward/back, filters by severity/field/code and B1 group shortcut, resets page on filter change, and keeps shipment/payer data out of URLs', async ({
  page,
}) => {
  const blockingOnly = {
    import_id: IMPORT,
    items: [
      {
        row_number: 4,
        status: 'ERROR',
        issues: [{ field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' }],
      },
    ],
    next_cursor: null,
  };
  const waybillWarning = {
    import_id: IMPORT,
    items: [
      {
        row_number: 9,
        status: 'WARNING',
        issues: [{ field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' }],
      },
    ],
    next_cursor: null,
  };

  h.uploads = [uploadReply(201, 'BLOCKED')];
  h.validations = [validationOk(blockedReport(), 'corr-val-b2')];
  h.issuePages = [
    issuesOk(blockedIssuesPage1(), 'corr-iss-p1'),
    issuesOk(blockedIssuesPage2(), 'corr-iss-p2'),
    issuesOk(blockedIssuesPage1(), 'corr-iss-p1-back'),
    issuesOk(blockedIssuesPage2(), 'corr-iss-p2-again'),
    issuesOk(blockingOnly, 'corr-iss-blocking'),
    issuesOk(emptyIssuesPage(), 'corr-iss-empty'),
    issuesOk(blockedIssuesPage1(), 'corr-iss-cleared'),
    issuesOk(waybillWarning, 'corr-iss-group'),
  ];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  const section = panel.getByTestId('validation-issues-section');
  const codeFilter = section.getByTestId('validation-issues-filter-code');
  await expect(codeFilter.locator('option[value="DATA_INCOMPLETE"]')).toHaveText(
    'Thiếu dữ liệu (chỉ cảnh báo)'
  );
  await expect(codeFilter.locator('option[value="BATCH_TOTAL_INCONSISTENT"]')).toHaveText(
    'Tổng lô khác dòng đầu của lô'
  );
  await expect(section.getByTestId('validation-issues-table')).not.toContainText(
    /DATA_INCOMPLETE|INVALID_AMOUNT|cod_vnd/
  );
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(2);
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 1 · Còn trang sau');
  await expect(section.getByTestId('validation-issues-prev')).toBeDisabled();
  await expect(section.getByTestId('validation-issues-next')).toBeEnabled();
  await expect(section.getByTestId('validation-issues-summary')).toContainText(
    'Trang 1 · 2 dòng (dòng 2–4; 1 dòng lỗi chặn, 1 dòng cảnh báo)'
  );

  // Page 1 -> Page 2 sends opaque cursor; Page 2 -> Page 1 drops cursor.
  await section.getByTestId('validation-issues-next').click();
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 2 · Trang cuối');
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText('9');
  await expect(section.getByTestId('validation-issue-line').first()).toContainText(
    'Vận đơn lặp trong lô (chỉ cảnh báo)'
  );
  await expect(section.getByTestId('validation-issues-next')).toBeDisabled();
  await expect(section.getByTestId('validation-issues-prev')).toBeEnabled();
  expect(h.seenIssuePages[1].params).toEqual({ limit: '20', cursor: 'cur_page_2_row_4' });

  await section.getByTestId('validation-issues-prev').click();
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 1 · Còn trang sau');
  expect(h.seenIssuePages[2].params).toEqual({ limit: '20' });

  // Advance to Page 2, then change severity filter -> MUST reset to Page 1 and omit cursor!
  await section.getByTestId('validation-issues-next').click();
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 2 · Trang cuối');

  await section.getByTestId('validation-issues-filter-severity').selectOption('BLOCKING');
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 1 · Trang cuối');
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText(
    'Tiền thu hộ (COD)'
  );
  expect(h.seenIssuePages[4].params).toEqual({ severity: 'BLOCKING', limit: '20' });

  // Combine with incompatible field -> empty filtered state with clear-filter CTA.
  await section.getByTestId('validation-issues-filter-field').selectOption('waybill');
  await expect(section.getByTestId('validation-issues-empty')).toBeVisible();
  await expect(section.getByTestId('validation-issues-active-filters')).toContainText(
    'Mức độ: Chặn · Cột: Mã vận đơn'
  );
  expect(h.seenIssuePages[5].params).toEqual({
    severity: 'BLOCKING',
    field: 'waybill',
    limit: '20',
  });

  // Clear filters resets to unfiltered Page 1.
  await section.getByTestId('validation-issues-clear').click();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(2);
  expect(h.seenIssuePages[6].params).toEqual({ limit: '20' });

  // Clicking B1 group row shortcut filters all 3 params and resets to Page 1.
  await panel.getByTestId('validation-inspect-waybill-DUPLICATE_WAYBILL').click();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issues-filter-severity')).toHaveValue('WARNING');
  await expect(section.getByTestId('validation-issues-filter-field')).toHaveValue('waybill');
  await expect(section.getByTestId('validation-issues-filter-code')).toHaveValue(
    'DUPLICATE_WAYBILL'
  );
  expect(h.seenIssuePages[7].params).toEqual({
    severity: 'WARNING',
    field: 'waybill',
    code: 'DUPLICATE_WAYBILL',
    limit: '20',
  });

  // Browser URL stays clean and no request ever carries shipment/waybill/payer data.
  expect(page.url()).toBe(`${ORIGIN}/reconciliation/carrier-statements`);
  for (const seen of h.seenIssuePages) {
    expect(seen.auth).toBe(`Bearer ${TOKEN}`);
    expect(seen.postData).toBeNull();
    expect(seen.search).not.toMatch(/WB001|payer|shipment/i);
  }

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('AC-IMP-02-14/16 (Slice B2): cancels stale in-flight issue reads on filter change and import switch so older responses never overwrite newer generation', async ({
  page,
}) => {
  h.allowedFailures.push('net::ERR_ABORTED');

  let releaseSlowFilter!: () => void;
  const slowFilterGate = new Promise<void>((done) => {
    releaseSlowFilter = done;
  });
  let releaseOldImportIssues!: () => void;
  const oldImportGate = new Promise<void>((done) => {
    releaseOldImportIssues = done;
  });

  const warningSlow = issuesOk(
    {
      import_id: IMPORT,
      items: [
        {
          row_number: 9,
          status: 'WARNING',
          issues: [{ field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' }],
        },
      ],
      next_cursor: null,
    },
    'corr-slow-stale'
  );
  const blockingFast = issuesOk(
    {
      import_id: IMPORT,
      items: [
        {
          row_number: 4,
          status: 'ERROR',
          issues: [{ field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' }],
        },
      ],
      next_cursor: null,
    },
    'corr-fast-fresh'
  );
  const import2Issues = issuesOk(stagedIssuesPage({ import_id: IMPORT_2 }), 'corr-import-2-issues');

  h.uploads = [
    uploadReply(201, 'BLOCKED', { id: IMPORT, file_name: 'bang-ke-1.csv' }),
    uploadReply(201, 'STAGED', { id: IMPORT_2, revision: 3, file_name: 'bang-ke-2.csv' }),
  ];
  h.validations = [
    validationOk(blockedReport(), 'corr-val-1'),
    validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-val-2'),
  ];
  h.issuePages = [
    issuesOk(blockedIssuesPage1(), 'corr-init'),
    async (route) => {
      await slowFilterGate;
      await route.fulfill({
        status: warningSlow.status,
        contentType: 'application/json',
        body: JSON.stringify(warningSlow.json),
      });
    },
    blockingFast,
    async (route) => {
      await oldImportGate;
      await route.fulfill({
        status: blockingFast.status,
        contentType: 'application/json',
        body: JSON.stringify(blockingFast.json),
      });
    },
    import2Issues,
  ];

  await openPage(page, h);
  await submitStatement(page, 'bang-ke-1.csv');

  const panel = validationRegion(page);
  const section = panel.getByTestId('validation-issues-section');
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();

  // Trigger slow filter WARNING, then switch immediately to BLOCKING while WARNING is in flight.
  await section.getByTestId('validation-issues-filter-severity').selectOption('WARNING');
  await expect(section.getByTestId('validation-issues-loading')).toBeVisible();
  await expect.poll(() => h.seenIssuePages.length).toBe(2);

  await section.getByTestId('validation-issues-filter-severity').selectOption('BLOCKING');
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText(
    'Tiền thu hộ (COD)'
  );

  // Releasing the stale WARNING response afterwards must never overwrite the fresh BLOCKING page.
  releaseSlowFilter();
  await page.waitForTimeout(100);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText(
    'Tiền thu hộ (COD)'
  );
  await expect(section.getByTestId('validation-issue-line').first()).not.toContainText(
    'Vận đơn lặp trong lô (chỉ cảnh báo)'
  );

  // Trigger another slow read on IMPORT, then upload IMPORT_2 before it finishes.
  await section.getByTestId('validation-issues-filter-code').selectOption('INVALID_AMOUNT');
  await expect.poll(() => h.seenIssuePages.length).toBe(4);

  await submitStatement(page, 'bang-ke-2.csv', 'waybill,batch_ref\nWB002,B01\n');
  await expect(panel.getByTestId('validation-headline-warn')).toBeVisible();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText(
    'Khối lượng tính cước'
  );

  releaseOldImportIssues();
  await page.waitForTimeout(100);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText(
    'Khối lượng tính cước'
  );
  expect(h.seenIssuePages.at(-1)?.importId).toBe(IMPORT_2);
});
