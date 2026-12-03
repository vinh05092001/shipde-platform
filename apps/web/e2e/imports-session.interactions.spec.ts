import { expect, test } from '@playwright/test';
import {
  allowStatuses,
  choose,
  detailEnvelope,
  errorEnvelope,
  makeSummary,
  mountScreen,
  ORIGIN,
  registerImportsHarness,
  remountScreen,
  signIn,
  stubUpload,
  type Reply,
} from './imports-support';

registerImportsHarness();

// AC-COM-04-10c: what survives a remount, and what must not survive a change of session.
const created = makeSummary({ file_name: 'branches-remount.csv', status: 'UPLOADED' });

test('AC-COM-04-10c: a frozen command survives a remount and is resent unchanged', async ({
  page,
}) => {
  allowStatuses(page, 503);
  const reply: { current: Reply } = {
    current: (route) => route.fulfill(errorEnvelope(503, 'SERVICE_UNAVAILABLE', 'corr-503')),
  };
  const uploads = await stubUpload(page, reply);
  await mountScreen(page);
  await choose(page, 'branches-remount.csv');
  await page.getByTestId('upload-submit-button').click();
  await expect(page.getByTestId('upload-error')).toContainText('corr-503');

  await remountScreen(page);
  await expect(page.getByTestId('upload-error')).toContainText('corr-503');
  await expect(page.getByTestId('upload-selected')).toContainText('branches-remount.csv');
  reply.current = (route) => route.fulfill(detailEnvelope(created, [created], 202));
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('import-result')).toBeVisible();
  expect(uploads).toHaveLength(2);
  expect(uploads[1]).toEqual(uploads[0]);
});

test('AC-COM-04-10c: a remount while pending stays pending and then shows the summary', async ({
  page,
}) => {
  let release!: () => void;
  const reply: { current: Reply } = {
    current: async (route) => {
      await new Promise<void>((done) => (release = done));
      await route.fulfill(detailEnvelope(created, [created], 202));
    },
  };
  const uploads = await stubUpload(page, reply);
  await mountScreen(page);
  await choose(page, 'branches-remount.csv');
  await page.getByTestId('upload-submit-button').click();
  await expect.poll(() => uploads.length).toBe(1);

  await remountScreen(page);
  const submit = page.getByTestId('upload-submit-button');
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveText('Đang tải lên…');
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
  await submit.click({ force: true });
  release();
  await expect(page.getByTestId('import-result')).toContainText('branches-remount.csv');
  await expect(page.getByTestId('upload-selected')).toHaveCount(0);
  await expect(submit).toBeDisabled();
  expect(uploads).toHaveLength(1);
});

test('AC-COM-04-10c: a retry never sends one merchant’s file under another session', async ({
  page,
}) => {
  allowStatuses(page, 503);
  const reply: { current: Reply } = {
    current: (route) => route.fulfill(errorEnvelope(503, 'SERVICE_UNAVAILABLE', 'corr-503')),
  };
  const uploads = await stubUpload(page, reply);
  await mountScreen(page, 'token-a');
  await choose(page, 'branches-merchant-a.csv');
  await page.getByTestId('upload-submit-button').click();
  await expect(page.getByTestId('upload-error')).toContainText('corr-503');
  expect(uploads[0].auth).toBe('Bearer token-a');

  // A second tab signs in to merchant B; this tab still shows A's retry.
  await signIn(page, 'token-b', 'merchant-b');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('upload-owner-changed')).toBeVisible();
  await expect(page.getByTestId('upload-selected')).toHaveCount(0);
  await expect(page.getByTestId('upload-error')).toHaveCount(0);
  await expect(page.getByTestId('upload-submit-button')).toBeDisabled();
  expect(uploads).toHaveLength(1);
});

test('AC-COM-04-10c: 403 locks on the status line and stays locked after a remount', async ({
  page,
}) => {
  allowStatuses(page, 403);
  const reply: { current: Reply } = {
    current: (route) => route.fulfill({ status: 403, body: '<html>not json</html>' }),
  };
  const uploads = await stubUpload(page, reply);
  await mountScreen(page);
  await choose(page, 'branches-403.csv');
  await page.getByTestId('upload-submit-button').click();
  await expect(page.getByTestId('imports-forbidden')).toContainText('iam:shop_config');
  await expect(page.getByTestId('upload-submit-button')).toBeDisabled();
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
  await expect(page.getByTestId('upload-error')).toHaveCount(0);

  await remountScreen(page);
  await expect(page.getByTestId('imports-forbidden')).toBeVisible();
  await expect(page.getByTestId('upload-submit-button')).toBeDisabled();
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
  expect(uploads).toHaveLength(1);
});

test('AC-COM-04-10c: 401 sign-in link clears the rejected session first', async ({ page }) => {
  allowStatuses(page, 401);
  const reply: { current: Reply } = {
    current: (route) => route.fulfill(errorEnvelope(401, 'UNAUTHENTICATED', 'corr-401')),
  };
  await stubUpload(page, reply);
  await mountScreen(page);
  await choose(page, 'branches-401.csv');
  await page.getByTestId('upload-submit-button').click();
  const notice = page.getByTestId('imports-unauthorized');
  await expect(notice).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(notice).toContainText('corr-401');
  await expect(notice).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await expect(page.getByTestId('upload-submit-button')).toBeDisabled();
  await Promise.all([
    page.waitForEvent('framenavigated'),
    notice.getByRole('link', { name: 'Đăng nhập lại' }).click(),
  ]);
  await page.waitForLoadState();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  const stored = await page.evaluate(() =>
    ['shipde_token', 'shipde_user', 'shipde_merchant'].map((k) => localStorage.getItem(k))
  );
  expect(stored).toEqual([null, null, null]);
});

test('AC-COM-04-10c: a session switch while the file is read discards the bytes', async ({
  page,
}) => {
  const uploads = await stubUpload(page, { current: (route) => route.abort() });
  await mountScreen(page, 'token-a');
  // Hold file.arrayBuffer() open so another tab can sign in to merchant B mid-read.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    const w = window as unknown as { releaseRead?: () => void };
    File.prototype.arrayBuffer = function (this: File) {
      return new Promise<void>((done) => (w.releaseRead = done)).then(() => read.call(this));
    };
  });
  await page.getByLabel('Chọn tệp CSV chi nhánh').setInputFiles({
    name: 'branches-merchant-a.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('branch_code,branch_name\nA1,Chi nhanh\n', 'utf8'),
  });
  await expect(page.getByTestId('upload-submit-button')).toHaveText('Đang đọc tệp…');
  await signIn(page, 'token-b', 'merchant-b');
  await page.evaluate(() => (window as unknown as { releaseRead: () => void }).releaseRead());
  await expect(page.getByTestId('upload-owner-changed')).toBeVisible();
  await expect(page.getByTestId('upload-selected')).toHaveCount(0);
  await expect(page.getByTestId('upload-submit-button')).toBeDisabled();
  expect(uploads).toHaveLength(0);
});
