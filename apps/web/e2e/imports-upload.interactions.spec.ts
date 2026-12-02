import { expect, test, type Route } from '@playwright/test';
import {
  API_PREFIX,
  allowStatuses,
  detailEnvelope,
  errorEnvelope,
  listEnvelope,
  makeSummary,
  mountScreen,
  registerImportsHarness,
  rowsEnvelope,
} from './imports-support';

registerImportsHarness();

test('AC-COM-04-10c: upload 202, 200 duplicate, 400, 409, 503 retry with identical Idempotency-Key, pending lock, and late 403', async ({
  page,
}) => {
  allowStatuses(page, 400, 409, 503, 403);
  const impCreated = makeSummary({
    id: '11111111-1111-4111-8111-111111111202',
    file_name: 'branches-new.csv',
    status: 'UPLOADED',
    revision: 4,
    total_rows: 0,
    valid_rows: 0,
    error_rows: 0,
    warning_rows: 0,
  });
  const impExisting = makeSummary({
    id: '11111111-1111-4111-8111-111111111200',
    file_name: 'branches-dup.csv',
    status: 'STAGED',
    revision: 2,
    total_rows: 4,
    valid_rows: 4,
    error_rows: 0,
    warning_rows: 0,
  });

  await page.route(`${API_PREFIX}?*`, (route) => route.fulfill(listEnvelope([impExisting], 1)));
  await page.route(`${API_PREFIX}/*/rows?*`, (route) => route.fulfill(rowsEnvelope([], 0, 1, 50)));

  const uploads: Array<{ key: string | undefined; body: Record<string, unknown> }> = [];
  let releaseGate: (() => void) | null = null;
  let nextReply: (route: Route) => Promise<void> | void = async (route) => {
    await new Promise<void>((done) => {
      releaseGate = done;
    });
    await route.fulfill(detailEnvelope(impCreated, [impCreated], 202));
  };

  await page.route(`${API_PREFIX}/upload`, async (route) => {
    uploads.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postDataJSON() as Record<string, unknown>,
    });
    await nextReply(route);
  });

  await mountScreen(page);
  const fileInput = page.getByLabel('Chọn tệp CSV chi nhánh');
  const submitBtn = page.getByTestId('upload-submit-button');

  // 1) 202 new upload + pending lock (disabled submit, locked file input, Enter ignored)
  await fileInput.setInputFiles({
    name: 'branches-new.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('branch_code,branch_name\nBR-01,Chi nhanh 1\n', 'utf8'),
  });
  await expect(submitBtn).toBeEnabled();
  await submitBtn.click();
  await expect(submitBtn).toBeDisabled();
  await expect(fileInput).toBeDisabled();
  await page.keyboard.press('Enter');
  expect(uploads).toHaveLength(1);
  expect(uploads[0].key).toBeTruthy();
  expect(uploads[0].body).toMatchObject({
    template_type: 'branches',
    file_name: 'branches-new.csv',
    mime_type: 'text/csv',
  });
  expect(typeof uploads[0].body.file_base64).toBe('string');

  releaseGate!();
  await expect(page.getByTestId('import-detail-panel')).toContainText('branches-new.csv');
  await expect(page.getByTestId('import-detail-panel')).toContainText('Đã tải lên');

  // 2) 200 duplicate checksum opens existing import with duplicate message
  nextReply = (route) => route.fulfill(detailEnvelope(impExisting, [impExisting], 200));
  await fileInput.setInputFiles({
    name: 'branches-dup.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('branch_code,branch_name\nBR-02,Chi nhanh 2\n', 'utf8'),
  });
  await submitBtn.click();
  await expect(page.getByTestId('upload-status')).toContainText(
    'File này đã được tải lên trước đó'
  );
  await expect(page.getByTestId('import-detail-panel')).toContainText('branches-dup.csv');

  // 3) 400 shows only safe text, never server message or echoed values
  nextReply = (route) =>
    route.fulfill(
      errorEnvelope(400, 'INVALID_FILE_TYPE', 'corr-up-400', {
        fields: [{ field: 'file_name', code: 'INVALID_FILE_TYPE', message: 'echoed-bad-name' }],
      })
    );
  await fileInput.setInputFiles({
    name: 'branches-400.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('branch_code,branch_name\nBR-03,Chi nhanh 3\n', 'utf8'),
  });
  await submitBtn.click();
  await expect(page.getByTestId('upload-error')).toContainText('corr-up-400');
  await expect(page.getByTestId('upload-error')).not.toContainText(
    'BACKEND_DIAGNOSTIC_SECRET_TEXT'
  );
  await expect(page.getByTestId('upload-error')).not.toContainText('echoed-bad-name');

  // 4) 409 IDEMPOTENCY_CONFLICT
  nextReply = (route) => route.fulfill(errorEnvelope(409, 'IDEMPOTENCY_CONFLICT', 'corr-up-409'));
  await fileInput.setInputFiles({
    name: 'branches-409.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('branch_code,branch_name\nBR-04,Chi nhanh 4\n', 'utf8'),
  });
  await submitBtn.click();
  await expect(page.getByTestId('upload-error')).toContainText('IDEMPOTENCY_CONFLICT');
  await expect(page.getByTestId('upload-error')).toContainText('corr-up-409');
  await expect(
    page.getByTestId('upload-error').getByRole('button', { name: 'Thử lại' })
  ).toHaveCount(0);

  // 5) 503 MALWARE_SCANNER_UNAVAILABLE -> retry resends IDENTICAL Idempotency-Key & body;
  // choosing a different file creates a NEW Idempotency-Key
  let scannerAttempts = 0;
  nextReply = (route) => {
    scannerAttempts += 1;
    if (scannerAttempts === 1) {
      return route.fulfill(errorEnvelope(503, 'MALWARE_SCANNER_UNAVAILABLE', 'corr-up-503'));
    }
    return route.fulfill(detailEnvelope(impCreated, [impCreated], 202));
  };
  await fileInput.setInputFiles({
    name: 'branches-retry.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('branch_code,branch_name\nBR-05,Chi nhanh 5\n', 'utf8'),
  });
  const idxBefore503 = uploads.length;
  await submitBtn.click();
  await expect(page.getByTestId('upload-error')).toContainText('chưa được tiếp nhận');
  await expect(page.getByTestId('upload-error')).toContainText('corr-up-503');
  await page.getByTestId('upload-error').getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('import-detail-panel')).toContainText('branches-new.csv');
  expect(uploads[idxBefore503 + 1].key).toBe(uploads[idxBefore503].key);
  expect(uploads[idxBefore503 + 1].body).toEqual(uploads[idxBefore503].body);

  // Different file generates a new key
  nextReply = (route) => route.fulfill(detailEnvelope(impCreated, [impCreated], 202));
  await fileInput.setInputFiles({
    name: 'branches-different.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('branch_code,branch_name\nBR-06,Chi nhanh 6\n', 'utf8'),
  });
  await submitBtn.click();
  await expect.poll(() => uploads.length).toBe(idxBefore503 + 3);
  expect(uploads[idxBefore503 + 2].key).not.toBe(uploads[idxBefore503].key);

  // 6) Late 403 locks the upload form
  let release403!: () => void;
  nextReply = async (route) => {
    await new Promise<void>((done) => {
      release403 = done;
    });
    await route.fulfill(errorEnvelope(403, 'FORBIDDEN', 'corr-late-403'));
  };
  await fileInput.setInputFiles({
    name: 'branches-403.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('branch_code,branch_name\nBR-07,Chi nhanh 7\n', 'utf8'),
  });
  await submitBtn.click();
  release403();
  await expect(page.getByTestId('imports-forbidden')).toContainText('iam:shop_config');
  await expect(submitBtn).toBeDisabled();
  await expect(fileInput).toBeDisabled();
});
