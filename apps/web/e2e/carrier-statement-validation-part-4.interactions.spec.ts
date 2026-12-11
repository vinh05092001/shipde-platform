import { expect, test, type Page } from '@playwright/test';
import {
  blockedIssuesPage1,
  blockedIssuesPage2,
  blockedReport,
  IMPORT,
  ok,
  stagedReport,
} from '../src/tests/carrier-statement-validation-fixture';
import {
  ORIGIN,
  IMPORT_2,
  TOKEN,
  uploadReply,
  validationOk,
  issuesOk,
  errorReply,
} from './carrier-statement-validation-fixtures';
import {
  openPage,
  validationRegion,
  submitStatement,
  h,
  registerStatementHarness,
} from './carrier-statement-validation-harness';

registerStatementHarness();

test('AC-IMP-02-15 (Slice B2): handles 503 retry, off-contract 200 refusal, 400 stale cursor restart, and 403/404 locks while preserving B1 report', async ({
  page,
}) => {
  h.allowedStatuses.push(503, 400, 403, 404);

  h.uploads = [
    uploadReply(201, 'BLOCKED', { id: IMPORT, file_name: 'bang-ke-err.csv' }),
    uploadReply(201, 'STAGED', { id: IMPORT_2, revision: 3, file_name: 'bang-ke-404.csv' }),
  ];
  h.validations = [
    validationOk(blockedReport(), 'corr-val-kept'),
    validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-val-kept-2'),
  ];
  h.issuePages = [
    errorReply(503, 'SERVICE_UNAVAILABLE', 'corr-iss-503'),
    {
      status: 200,
      json: ok(
        blockedIssuesPage1({
          items: [
            {
              row_number: 2,
              status: 'WARNING',
              waybill: 'WB-LEAK',
              issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
            },
          ],
        }),
        'corr-iss-leaked'
      ),
      offContract: true,
    },
    issuesOk(blockedIssuesPage1(), 'corr-iss-p1-ok'),
    errorReply(400, 'VALIDATION_ERROR', 'corr-iss-cursor', {
      fields: [{ field: 'cursor', code: 'INVALID_CURSOR' }],
    }),
    issuesOk(blockedIssuesPage1(), 'corr-iss-restarted'),
    errorReply(403, 'FORBIDDEN', 'corr-iss-403'),
    errorReply(404, 'RESOURCE_NOT_FOUND', 'corr-iss-404'),
  ];

  await openPage(page, h);
  await submitStatement(page, 'bang-ke-err.csv');

  const panel = validationRegion(page);
  const section = panel.getByTestId('validation-issues-section');

  // B1 report remains visible and intact while B2 handles 503.
  await expect(panel.getByTestId('validation-headline-risk')).toBeVisible();
  const unknown = section.getByTestId('validation-issues-unknown');
  await expect(unknown).toContainText('Chưa tải được danh sách dòng có vấn đề');
  await expect(unknown).toContainText('Mã tra cứu: corr-iss-503');

  // Retry hits off-contract 200 with leaked waybill -> refused as unknown, never renders leaked value.
  await section.getByTestId('validation-issues-retry').click();
  await expect(unknown).toContainText('Mã tra cứu: corr-iss-leaked');
  await expect(section.getByText('WB-LEAK')).toHaveCount(0);

  // Retry recovers Page 1.
  await section.getByTestId('validation-issues-retry').click();
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();

  // Next page gets 400 cursor:INVALID_CURSOR -> stale-cursor notice + restart from Page 1.
  await section.getByTestId('validation-issues-next').click();
  const stale = section.getByTestId('validation-issues-stale-cursor');
  await expect(stale).toContainText('Con trỏ trang không còn khớp bộ lọc hoặc dữ liệu hiện tại');
  await expect(stale).toContainText('Mã tra cứu: corr-iss-cursor');
  await section.getByTestId('validation-issues-restart').click();
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 1 · Còn trang sau');

  // Filter change hits 403 -> locks issue-lines section & disables filters while B1 report stays visible.
  await section.getByTestId('validation-issues-filter-severity').selectOption('BLOCKING');
  const forbidden = section.getByTestId('validation-issues-forbidden');
  await expect(forbidden).toContainText(
    'Liên hệ chủ cửa hàng để được cấp quyền nhập bảng kê hãng.'
  );
  await expect(forbidden).toContainText('Mã tra cứu: corr-iss-403');
  await expect(section.getByTestId('validation-issues-retry')).toHaveCount(0);
  await expect(section.getByTestId('validation-issues-filter-severity')).toBeDisabled();
  await expect(panel.getByTestId('validation-headline-risk')).toBeVisible();

  // Second upload hits 404 on /validation/issues -> locks section without retry, preserves B1 STAGED report.
  await submitStatement(page, 'bang-ke-404.csv', 'waybill,batch_ref\nWB004,B01\n');
  await expect(panel.getByTestId('validation-headline-warn')).toBeVisible();
  const notFound = section.getByTestId('validation-issues-not-found');
  await expect(notFound).toContainText('Không tìm thấy bảng kê để đọc dòng vấn đề (404)');
  await expect(notFound).toContainText('Mã tra cứu: corr-iss-404');
  await expect(section.getByTestId('validation-issues-retry')).toHaveCount(0);
});

test('AC-IMP-02-15/16 (Slice B2): replaced session cancels in-flight reads on storage event, sends nothing on filter/page change, and 401 clears stored auth on sign-in click', async ({
  page,
}) => {
  h.allowedStatuses.push(401);
  h.allowedFailures.push('net::ERR_ABORTED');

  let releaseInFlight!: () => void;
  const inFlightGate = new Promise<void>((done) => {
    releaseInFlight = done;
  });

  h.uploads = [
    uploadReply(201, 'BLOCKED', { id: IMPORT, file_name: 'bang-ke-s1.csv' }),
    uploadReply(201, 'STAGED', { id: IMPORT_2, revision: 3, file_name: 'bang-ke-s2.csv' }),
  ];
  h.validations = [
    validationOk(blockedReport(), 'corr-val-s1'),
    validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-val-s2'),
  ];
  h.issuePages = [
    issuesOk(blockedIssuesPage1(), 'corr-iss-s1'),
    async (route) => {
      await inFlightGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(ok(blockedIssuesPage2(), 'corr-iss-stale-tab')),
      });
    },
    errorReply(401, 'SESSION_INVALID', 'corr-iss-401', { next_action: 'LOGIN' }),
  ];

  await openPage(page, h);
  await submitStatement(page, 'bang-ke-s1.csv');

  const panel = validationRegion(page);
  const section = panel.getByTestId('validation-issues-section');
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();
  expect(h.seenIssuePages).toHaveLength(1);

  // Start Page 2 read, then simulate another tab switching session via StorageEvent.
  await section.getByTestId('validation-issues-next').click();
  await expect.poll(() => h.seenIssuePages.length).toBe(2);
  await page.evaluate((oldTok) => {
    localStorage.setItem('shipde_token', 'newer-tab-token');
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'shipde_token',
        oldValue: oldTok,
        newValue: 'newer-tab-token',
      })
    );
  }, TOKEN);

  // In-flight read is cancelled immediately and stale rows are replaced by the reload notice.
  await expect(section.getByTestId('validation-issues-replaced')).toContainText('Tải lại trang');
  await expect(section.getByTestId('validation-issues-table')).toHaveCount(0);
  releaseInFlight();
  await page.waitForTimeout(80);
  await expect(section.getByTestId('validation-issues-table')).toHaveCount(0);
  expect(h.seenIssuePages).toHaveLength(2);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');

  // Restore original token to exercise 401 SESSION_INVALID on issue lines.
  await page.evaluate((tok) => localStorage.setItem('shipde_token', tok), TOKEN);
  await submitStatement(page, 'bang-ke-s2.csv', 'waybill,batch_ref\nWB005,B01\n');
  const expired = section.getByTestId('validation-issues-session');
  await expect(expired).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(expired).toContainText('Mã tra cứu: corr-iss-401');
  const signIn = expired.getByRole('link', { name: 'Đăng nhập lại' });
  await signIn.click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  const stored = await page.evaluate(() =>
    ['shipde_token', 'shipde_user', 'shipde_merchant'].map((k) => localStorage.getItem(k))
  );
  expect(stored).toEqual([null, null, null]);
});
