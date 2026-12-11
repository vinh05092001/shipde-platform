import { expect, test } from '@playwright/test';
import {
  blockedReport,
  IMPORT,
  ok,
  stagedIssuesPage,
  stagedReport,
} from '../src/tests/carrier-statement-validation-fixture';
import { contractErrors } from './openapi-response';
import {
  ORIGIN,
  VALIDATION_OPERATION,
  IMPORT_2,
  SERVER_TEXT,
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

test('AC-IMP-02-10/11: failed-load retry disables while in flight and recovers across 503, network drop, header-only 502, incoherent 200 and mismatched import_id', async ({
  page,
}) => {
  h.allowedStatuses.push(503, 502);
  h.allowedFailures.push('net::ERR_CONNECTION_RESET');

  let releaseRecovery!: () => void;
  const recoveryGate = new Promise<void>((done) => {
    releaseRecovery = done;
  });
  const recovered = validationOk(stagedReport(), 'corr-recovered');

  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [
    errorReply(503, 'SERVICE_UNAVAILABLE', 'corr-val-503'),
    'drop',
    {
      status: 502,
      body: `<html>${SERVER_TEXT}</html>`,
      contentType: 'text/html',
      headers: { 'x-correlation-id': 'hdr-val-502' },
      offContract: true,
    },
    {
      status: 200,
      json: ok(blockedReport({ promotable: true }), 'corr-incoherent'),
      offContract: true,
    },
    validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-wrong-id'),
    async (route) => {
      await recoveryGate;
      expect(contractErrors(VALIDATION_OPERATION, recovered.status, recovered.json)).toEqual([]);
      await route.fulfill({
        status: recovered.status,
        contentType: 'application/json',
        body: JSON.stringify(recovered.json),
      });
    },
  ];
  h.issuePages = [issuesOk(stagedIssuesPage(), 'corr-issues-recovered')];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  const unknown = panel.getByTestId('validation-unknown');
  const reload = panel.getByRole('button', { name: 'Tải lại' });

  // 1. 503 -> reloadable unknown with body correlation id, no server text.
  await expect(unknown).toContainText('Chưa tải được kết quả kiểm tra');
  await expect(unknown).toContainText('Không có gì thay đổi.');
  await expect(unknown).toContainText('Mã tra cứu: corr-val-503');
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);
  await expect(reload).toBeEnabled();

  // 2. Network drop -> unknown with client-generated UUID lookup code.
  await reload.click();
  await expect.poll(() => h.seenValidations.length).toBe(2);
  await expect(unknown).not.toContainText('corr-val-503');
  await expect(unknown.locator('code')).toHaveText(/^[0-9a-f-]{36}$/);

  // 3. Non-JSON 502 -> header correlation id fallback, HTML server text never shown.
  await reload.click();
  await expect(unknown).toContainText('Mã tra cứu: hdr-val-502');
  expect(h.seenValidations).toHaveLength(3);

  // 4. Incoherent 200 (BLOCKED claiming promotable: true) -> refused as unknown, never partial.
  await reload.click();
  await expect(unknown).toContainText('Mã tra cứu: corr-incoherent');
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);
  expect(h.seenValidations).toHaveLength(4);

  // 5. Mismatched import_id -> refused as unknown.
  await reload.click();
  await expect(unknown).toContainText('Mã tra cứu: corr-wrong-id');
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);
  expect(h.seenValidations).toHaveLength(5);

  // 6. Reload disables the button while in flight and recovers to the valid report.
  await reload.click();
  const loadingBtn = panel.getByRole('button', { name: 'Đang tải…' });
  await expect(loadingBtn).toBeDisabled();
  await expect.poll(() => h.seenValidations.length).toBe(6);
  await loadingBtn.click({ force: true });
  expect(h.seenValidations).toHaveLength(6);

  releaseRecovery();
  await expect(panel.getByTestId('validation-loaded')).toBeVisible();
  await expect(panel.getByTestId('validation-headline-warn')).toBeVisible();
  await expect(unknown).toHaveCount(0);
  await expect(reload).toBeEnabled();
});

test('AC-IMP-02-11: 403 forbidden and 404 not-found lock the validation panel without reload and without server text', async ({
  page,
}) => {
  h.allowedStatuses.push(403, 404);
  h.uploads = [
    uploadReply(201, 'STAGED', { id: IMPORT, file_name: 'bang-ke-403.csv' }),
    uploadReply(201, 'STAGED', { id: IMPORT_2, file_name: 'bang-ke-404.csv' }),
  ];
  h.validations = [
    errorReply(403, 'FORBIDDEN', 'corr-val-403'),
    errorReply(404, 'RESOURCE_NOT_FOUND', 'corr-val-404'),
  ];

  await openPage(page, h);
  await submitStatement(page, 'bang-ke-403.csv');

  const panel = validationRegion(page);
  const forbidden = panel.getByTestId('validation-forbidden');
  await expect(forbidden).toContainText('Không có quyền xem kết quả kiểm tra (403)');
  await expect(forbidden).toContainText(
    'Liên hệ chủ cửa hàng để được cấp quyền nhập bảng kê hãng.'
  );
  await expect(forbidden).toContainText('Mã tra cứu: corr-val-403');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);

  await submitStatement(page, 'bang-ke-404.csv', 'waybill,batch_ref\nWB004,B01\n');
  const notFound = panel.getByTestId('validation-not-found');
  await expect(notFound).toContainText('Không tìm thấy bảng kê (404)');
  await expect(notFound).toContainText('thuộc tài khoản hãng ngoài phạm vi của bạn');
  await expect(notFound).toContainText('Mã tra cứu: corr-val-404');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);
  expect(h.seenValidations.map((v) => v.importId)).toEqual([IMPORT, IMPORT_2]);
});

test('AC-IMP-02-11: 401 for the stored session shows the sign-in link and clears stored auth on click', async ({
  page,
}) => {
  h.allowedStatuses.push(401);
  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [errorReply(401, 'SESSION_INVALID', 'corr-val-401', { next_action: 'LOGIN' })];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  const notice = panel.getByTestId('validation-session');
  await expect(notice).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(notice).toContainText('Mã tra cứu: corr-val-401');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);

  const signIn = notice.getByRole('link', { name: 'Đăng nhập lại' });
  await expect(signIn).toHaveAttribute('href', '/');
  await signIn.click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  const stored = await page.evaluate(() =>
    ['shipde_token', 'shipde_user', 'shipde_merchant'].map((k) => localStorage.getItem(k))
  );
  expect(stored).toEqual([null, null, null]);
});

test('AC-IMP-02-11/12: reload after another tab replaced the session sends nothing and keeps the newer sign-in', async ({
  page,
}) => {
  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [validationOk(stagedReport(), 'corr-val-ok')];
  h.issuePages = [issuesOk(stagedIssuesPage(), 'corr-issues-ok')];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  await expect(panel.getByTestId('validation-loaded')).toBeVisible();
  await expect(panel.getByTestId('validation-issues-table')).toBeVisible();
  expect(h.seenValidations).toHaveLength(1);
  expect(h.seenIssuePages).toHaveLength(1);

  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-tab-token'));
  await panel.getByRole('button', { name: 'Tải lại' }).click();

  const replaced = panel.getByTestId('validation-replaced');
  await expect(replaced).toContainText('Phiên đăng nhập đã được thay bằng một lần đăng nhập khác');
  await expect(replaced).toContainText('Tải lại trang');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);
  await expect(panel.getByRole('link', { name: 'Đăng nhập lại' })).toHaveCount(0);
  expect(h.seenValidations).toHaveLength(1);
  expect(h.seenIssuePages).toHaveLength(1);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');
});

test('AC-IMP-02-11: an in-flight 401 after another tab replaced the session shows replaced and keeps the newer sign-in', async ({
  page,
}) => {
  h.allowedStatuses.push(401);
  // A replaced answer is decided at its status line and cancels its body stream.
  h.allowedFailures.push('net::ERR_ABORTED');

  let release401!: () => void;
  const gate = new Promise<void>((done) => {
    release401 = done;
  });
  const expired = errorReply(
    401,
    'SESSION_INVALID',
    'corr-body-401',
    { next_action: 'LOGIN' },
    { 'x-correlation-id': 'hdr-replaced-401' }
  );

  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [
    async (route) => {
      await gate;
      expect(contractErrors(VALIDATION_OPERATION, expired.status, expired.json)).toEqual([]);
      await route.fulfill({
        status: expired.status,
        contentType: 'application/json',
        headers: expired.headers,
        body: JSON.stringify(expired.json),
      });
    },
  ];

  await openPage(page, h);
  await submitStatement(page);
  await expect.poll(() => h.seenValidations.length).toBe(1);

  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-tab-token'));
  release401();

  const panel = validationRegion(page);
  const replaced = panel.getByTestId('validation-replaced');
  await expect(replaced).toContainText('Tải lại trang');
  await expect(replaced).toContainText('hdr-replaced-401');
  await expect(replaced).not.toContainText('corr-body-401');
  await expect(panel.getByTestId('validation-session')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');
});
