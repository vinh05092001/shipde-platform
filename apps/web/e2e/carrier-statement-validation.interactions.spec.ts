import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  ACCOUNT,
  blockedIssuesPage1,
  blockedReport,
  emptyIssuesPage,
  IMPORT,
  ok,
  stagedIssuesPage,
  stagedReport,
} from '../src/tests/carrier-statement-validation-fixture';
import { contractErrors } from './openapi-response';
import {
  VALIDATION_OPERATION,
  IMPORT_2,
  TOKEN,
  uploadReply,
  validationOk,
  issuesOk,
} from './carrier-statement-validation-fixtures';
import {
  openPage,
  uploadRegion,
  validationRegion,
  submitStatement,
  h,
  registerStatementHarness,
} from './carrier-statement-validation-harness';

registerStatementHarness();

test('AC-IMP-02-09/12: BLOCKED upload fetches validation with loading state, renders blocking reasons and blocking-before-warning groups, and a second upload remounts for the new import', async ({
  page,
}) => {
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((done) => {
    releaseFirst = done;
  });
  const firstReport = validationOk(blockedReport(), 'corr-val-blocked');
  const secondReport = validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-val-staged');

  h.uploads = [
    uploadReply(201, 'BLOCKED', { id: IMPORT, file_name: 'bang-ke-blocked.csv' }, 'corr-up-1'),
    uploadReply(
      200,
      'STAGED',
      { id: IMPORT_2, revision: 3, file_name: 'bang-ke-warn.csv' },
      'corr-up-2'
    ),
  ];
  h.validations = [
    async (route) => {
      await firstGate;
      expect(contractErrors(VALIDATION_OPERATION, firstReport.status, firstReport.json)).toEqual(
        []
      );
      await route.fulfill({
        status: firstReport.status,
        contentType: 'application/json',
        body: JSON.stringify(firstReport.json),
      });
    },
    secondReport,
  ];
  h.issuePages = [
    issuesOk(blockedIssuesPage1(), 'corr-issues-blocked'),
    issuesOk(stagedIssuesPage({ import_id: IMPORT_2 }), 'corr-issues-staged'),
  ];

  await openPage(page, h);
  await expect(uploadRegion(page).getByRole('button', { name: 'Tải lên kiểm tra' })).toBeDisabled();
  await expect(validationRegion(page)).toHaveCount(0);
  expect(h.seenUploads).toHaveLength(0);
  expect(h.seenValidations).toHaveLength(0);

  await submitStatement(page, 'bang-ke-blocked.csv');
  await expect(page.getByTestId('statement-result')).toBeVisible();

  // Real GET fires for the uploaded import and shows loading state without a reload button yet.
  const panel = validationRegion(page);
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('status')).toContainText('Đang tải kết quả kiểm tra bảng kê');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);
  await expect.poll(() => h.seenValidations.length).toBe(1);
  expect(h.seenUploads[0]).toEqual({
    auth: `Bearer ${TOKEN}`,
    body: {
      carrier_account_id: ACCOUNT,
      file_name: 'bang-ke-blocked.csv',
      content: 'waybill,batch_ref\nWB001,B01\n',
    },
  });
  expect(h.seenValidations[0]).toEqual({
    importId: IMPORT,
    search: '',
    auth: `Bearer ${TOKEN}`,
    postData: null,
  });

  releaseFirst();
  await expect(panel.getByTestId('validation-loaded')).toBeVisible();

  // Headline and blocking reasons prove the statement cannot go forward.
  const headline = panel.getByTestId('validation-headline-risk');
  await expect(headline).toContainText('Không dùng được: bảng kê bị chặn');
  await expect(headline).toContainText('Không dữ liệu nào trong bảng kê này được dùng.');
  await expect(headline).not.toContainText('Sẵn sàng');
  await expect(panel.getByTestId('validation-reason')).toHaveText([
    'Có dòng lỗi chặn: thiếu hoặc sai giá trị bắt buộc.',
    'Có lô có tổng cộng dòng khác tổng hãng khai.',
  ]);
  await expect(panel.getByTestId('validation-unaccounted')).toHaveCount(0);

  // Line accounting and batch control summary.
  await expect(panel.getByTestId('validation-declared')).toHaveText('9');
  await expect(panel.getByTestId('validation-stored')).toHaveText('9');
  await expect(panel.getByTestId('validation-statuses')).toHaveText('2 / 6 / 1');
  await expect(panel.getByTestId('validation-blank')).toHaveText('1');
  await expect(panel.getByTestId('validation-batches')).toHaveText('1 / 1 / 0 (của 2)');

  // Blocking groups precede non-blocking (warning) groups and count remaining rows beyond 5.
  await expect(panel).toContainText('Vấn đề chặn: 1 vấn đề trên 1 dòng');
  await expect(panel).toContainText('Cảnh báo (không chặn): 8 vấn đề trên 7 dòng');
  const blockingRows = panel.getByTestId('validation-blocking');
  const warningRows = panel.getByTestId('validation-warning');
  await expect(blockingRows).toHaveCount(1);
  await expect(blockingRows.first()).toContainText('Tiền thu hộ (COD)');
  await expect(blockingRows.first()).toContainText('Số tiền không phải số nguyên VND hợp lệ');
  await expect(blockingRows.first()).toContainText('4');
  await expect(warningRows).toHaveCount(2);
  await expect(warningRows.nth(0)).toContainText('Khối lượng tính cước');
  await expect(warningRows.nth(0)).toContainText('Thiếu dữ liệu (chỉ cảnh báo)');
  await expect(warningRows.nth(0)).toContainText('2, 3, 4, 6, 7 và 2 dòng khác');
  await expect(warningRows.nth(1)).toContainText('Mã vận đơn');
  await expect(warningRows.nth(1)).toContainText('Vận đơn lặp trong lô (chỉ cảnh báo)');
  await expect(warningRows.nth(1)).toContainText('9');

  const blockingBeforeWarning = await panel.evaluate((root) => {
    const b = root.querySelector('[data-testid="validation-blocking"]');
    const w = root.querySelector('[data-testid="validation-warning"]');
    return Boolean(b && w && (b.compareDocumentPosition(w) & Node.DOCUMENT_POSITION_FOLLOWING) > 0);
  });
  expect(blockingBeforeWarning).toBe(true);
  await expect(panel.getByRole('button', { name: 'Tải lại' })).toBeEnabled();

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);

  // A second upload (200 stored duplicate) remounts the panel for IMPORT_2 and shows warnings only.
  await submitStatement(page, 'bang-ke-warn.csv', 'waybill,batch_ref\nWB002,B01\n');
  await expect(page.getByTestId('statement-duplicate')).toBeVisible();
  await expect(panel.getByTestId('validation-headline-warn')).toContainText(
    'Sẵn sàng đưa vào đối soát, có cảnh báo'
  );
  await expect(panel.getByTestId('validation-headline-warn')).toContainText(
    'Bảng kê chưa được đưa vào đối soát.'
  );
  await expect(panel.getByTestId('validation-reason')).toHaveCount(0);
  await expect(panel.getByTestId('validation-blocking-none')).toHaveText(
    'Vấn đề chặn: 0 vấn đề trên 0 dòng.'
  );
  await expect(panel.getByTestId('validation-warning')).toHaveCount(1);
  await expect(panel.getByTestId('validation-warning').first()).toContainText(
    'Khối lượng tính cước'
  );
  expect(h.seenValidations).toHaveLength(2);
  expect(h.seenValidations[1].importId).toBe(IMPORT_2);
});

test('AC-IMP-02-09: STAGED clean statement shows ready; reload revealing unaccounted lines raises the no-silent-loss alert and blocks readiness', async ({
  page,
}) => {
  const clean = stagedReport({
    lines: {
      declared: 3,
      stored: 3,
      valid: 3,
      warning: 0,
      error: 0,
      blank_rows_skipped: 0,
      accounted: true,
    },
    non_blocking: { line_count: 0, issue_count: 0 },
    issues: [],
  });
  const unaccounted = stagedReport({
    promotable: false,
    blocking_reasons: ['LINES_UNACCOUNTED'],
    lines: {
      declared: 4,
      stored: 3,
      valid: 2,
      warning: 1,
      error: 0,
      blank_rows_skipped: 1,
      accounted: false,
    },
  });

  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [validationOk(clean, 'corr-clean'), validationOk(unaccounted, 'corr-lost')];
  h.issuePages = [
    issuesOk(emptyIssuesPage(), 'corr-issues-clean'),
    issuesOk(stagedIssuesPage(), 'corr-issues-lost'),
  ];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  await expect(panel.getByTestId('validation-headline-ok')).toContainText(
    'Sẵn sàng đưa vào đối soát'
  );
  await expect(panel.getByTestId('validation-headline-ok')).toContainText(
    'Không có vấn đề chặn và mọi dòng đều có mặt. Bảng kê chưa được đưa vào đối soát.'
  );
  await expect(panel.getByTestId('validation-blocking-none')).toHaveText(
    'Vấn đề chặn: 0 vấn đề trên 0 dòng.'
  );
  await expect(panel.getByTestId('validation-warning-none')).toHaveText(
    'Cảnh báo (không chặn): 0 vấn đề trên 0 dòng.'
  );
  await expect(panel.getByTestId('validation-unaccounted')).toHaveCount(0);

  await panel.getByRole('button', { name: 'Tải lại' }).click();
  await expect.poll(() => h.seenValidations.length).toBe(2);

  await expect(panel.getByTestId('validation-headline-risk')).toContainText(
    'Không dùng được: bảng kê bị chặn'
  );
  await expect(panel.getByTestId('validation-headline-risk')).not.toContainText('Sẵn sàng');
  await expect(panel.getByTestId('validation-reason')).toHaveText([
    'Số dòng đã lưu không khớp số dòng ghi nhận lúc nhập: có dòng bị thiếu, không được dùng bảng kê này.',
  ]);
  await expect(panel.getByTestId('validation-unaccounted')).toHaveText(
    'Ghi nhận lúc nhập 4 dòng, hiện lưu 3 dòng; số dòng hoặc trạng thái không khớp với lúc nhập. Không dùng bảng kê này và báo cho bộ phận hỗ trợ.'
  );
  await expect(panel.getByTestId('validation-declared')).toHaveText('4');
  await expect(panel.getByTestId('validation-stored')).toHaveText('3');
});
