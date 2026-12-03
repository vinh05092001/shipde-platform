import { expect, test } from '@playwright/test';
import {
  allowStatuses,
  choose,
  detailEnvelope,
  errorEnvelope,
  makeSummary,
  mountScreen,
  registerImportsHarness,
  stubUpload,
  type Reply,
} from './imports-support';

registerImportsHarness();

const created = makeSummary({
  id: '11111111-1111-4111-8111-111111111202',
  file_name: 'branches-new.csv',
  status: 'UPLOADED',
  revision: 4,
  total_rows: 0,
  valid_rows: 0,
  error_rows: 0,
  warning_rows: 0,
});
const blocked = makeSummary({
  file_name: 'branches-dup.csv',
  status: 'BLOCKED',
  total_rows: 4,
  valid_rows: 1,
  error_rows: 3,
  warning_rows: 0,
});

test('AC-COM-04-10c: 202 and 200 show the validation summary; pending blocks resubmit', async ({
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
  const submit = page.getByTestId('upload-submit-button');
  await expect(submit).toBeDisabled();

  await choose(page, 'branches-new.csv');
  await submit.click();
  await expect(submit).toBeDisabled();
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
  await page.keyboard.press('Enter');
  await submit.click({ force: true });
  expect(uploads).toHaveLength(1);
  expect(uploads[0].key).toMatch(/^[0-9a-f-]{36}$/);
  expect(uploads[0].body).toMatchObject({
    template_type: 'branches',
    file_name: 'branches-new.csv',
    mime_type: 'text/csv',
  });
  release();
  const result = page.getByTestId('import-result');
  await expect(result).toContainText('branches-new.csv');
  await expect(page.getByTestId('import-result-status')).toHaveText('Đã tải lên');
  await expect(page.getByTestId('upload-status')).toHaveText('Đã tiếp nhận tệp CSV chi nhánh.');
  await expect(page.getByTestId('upload-selected')).toHaveCount(0);
  await expect(submit).toBeDisabled();

  reply.current = (route) => route.fulfill(detailEnvelope(blocked, [blocked], 200));
  await choose(page, 'branches-dup.csv');
  await submit.click();
  await expect(page.getByTestId('upload-status')).toContainText('đã được tải lên trước đó');
  await expect(page.getByTestId('import-result-status')).toHaveText('Bị chặn do lỗi');
  await expect(result).toContainText('Có 3 dòng lỗi chặn áp dụng');
  await expect(result.getByRole('button')).toHaveCount(0);
  expect(uploads[1].key).not.toBe(uploads[0].key);
});

test('AC-COM-04-10c: only 400/409 settle; other failures retry with the same key and body', async ({
  page,
}) => {
  allowStatuses(page, 400, 404, 409, 503);
  const reply: { current: Reply } = {
    current: (route) =>
      route.fulfill(
        errorEnvelope(400, 'INVALID_FILE_TYPE', 'corr-up-400', {
          fields: [{ field: 'file_name', code: 'INVALID_FILE_TYPE', message: 'echoed-bad-name' }],
        })
      ),
  };
  const uploads = await stubUpload(page, reply);
  await mountScreen(page);
  const submit = page.getByTestId('upload-submit-button');
  const error = page.getByTestId('upload-error');
  const retry = error.getByRole('button', { name: 'Thử lại' });

  await choose(page, 'branches-400.csv');
  await submit.click();
  await expect(error).toContainText('.csv');
  await expect(error).toContainText('corr-up-400');
  await expect(error).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await expect(error).not.toContainText('echoed-bad-name');
  await expect(retry).toHaveCount(0);
  await expect(submit).toBeDisabled();

  reply.current = (route) => route.fulfill(errorEnvelope(409, 'IDEMPOTENCY_CONFLICT', 'corr-409'));
  await choose(page, 'branches-409.csv');
  await submit.click();
  await expect(error).toContainText('xung đột');
  await expect(retry).toHaveCount(0);
  await expect(submit).toBeDisabled();

  const failures: Reply[] = [
    (route) => route.fulfill(errorEnvelope(503, 'MALWARE_SCANNER_UNAVAILABLE', 'corr-503')),
    (route) => route.fulfill(errorEnvelope(404, 'NOT_FOUND', 'corr-404')),
    (route) => route.fulfill({ status: 202, json: { success: true, data: {}, meta: {} } }),
    (route) => {
      const offDate = makeSummary({ ...created, created_at: 'yesterday' });
      return route.fulfill(detailEnvelope(offDate, [offDate], 202));
    },
    (route) => {
      const { json } = detailEnvelope(created, [created], 202);
      return route.fulfill({ status: 202, json: { ...json, meta: {} } });
    },
    (route) => route.fulfill(detailEnvelope(created, [created], 202)),
  ];
  reply.current = (route) => failures.shift()!(route);
  await choose(page, 'branches-retry.csv');
  const first = uploads.length;
  await submit.click();
  await expect(error).toContainText('mã độc');
  await expect(error).toContainText('corr-503');
  await retry.click();
  await expect(error).toContainText('corr-404');
  await retry.click();
  await expect.poll(() => uploads.length).toBe(first + 3);
  await expect(retry).toBeVisible();
  await expect(error).not.toContainText('corr-404');
  // Off-contract 202s (created_at not a date-time, meta without correlation_id) keep the command.
  for (const expected of [first + 4, first + 5]) {
    await retry.click();
    await expect.poll(() => uploads.length).toBe(expected);
    await expect(retry).toBeVisible();
    await expect(page.getByTestId('import-result')).toHaveCount(0);
  }
  await retry.click();
  await expect(page.getByTestId('import-result')).toContainText('branches-new.csv');
  expect(uploads).toHaveLength(first + 6);
  for (const upload of uploads.slice(first + 1)) {
    expect(upload.key).toBe(uploads[first].key);
    expect(upload.body).toEqual(uploads[first].body);
  }
});
