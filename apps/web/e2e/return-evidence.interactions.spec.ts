import { test, expect, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  ATTACHMENT_ID,
  PNG,
  SHA,
  UPLOAD,
  allow,
  created,
  failure,
  fill,
  hold,
  installHarness,
  reply,
  stub,
  submit,
} from './return-evidence-fixtures';

// FEAT-COM-06 B1 (upload and answers). Stubbed transport only; see return-evidence-fixtures.ts.
installHarness();

test('uploads one PNG once with its checksum; Enter and clicks are ignored while pending', async ({
  page,
}) => {
  await expect(page.getByTestId('evidence-panel')).toBeVisible();
  const axe = await new AxeBuilder({ page }).include('[data-testid="evidence-panel"]').analyze();
  expect(axe.violations).toEqual([]);
  await submit(page);
  await expect(page.getByText('Nhập mã vận đơn hoặc mã hồ sơ hàng hoàn.')).toBeVisible();
  await page.getByTestId('evidence-ref').fill('GHN123456');
  await submit(page);
  await expect(page.getByText('Chọn một ảnh PNG.')).toBeVisible();
  await fill(page, 'GHN123456', 'hop-rach.jpg');
  await submit(page);
  await expect(page.getByText(/Chỉ nhận ảnh PNG/)).toBeVisible();
  await fill(page, 'GHN123456', 'gia.png', Buffer.from('<html>not a png</html>'));
  await submit(page);
  await expect(page.getByText(/Chỉ nhận ảnh PNG/)).toBeVisible();
  await fill(page, 'GHN123456', 'rong.png', Buffer.alloc(0));
  await submit(page);
  await expect(page.getByText('Tệp rỗng (0 byte).')).toBeVisible();
  expect(stub.sent).toHaveLength(0);

  await fill(page);
  const release = hold();
  await submit(page);
  await expect(page.getByTestId('evidence-submit')).toHaveText('Đang tải ảnh…');
  await expect(page.getByTestId('evidence-ref')).toBeDisabled();
  await expect.poll(() => stub.sent.length).toBe(1);
  await page.getByTestId('evidence-submit').press('Enter');
  await page.getByTestId('evidence-submit').click({ force: true });
  expect(stub.sent).toHaveLength(1);
  expect(stub.sent[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(stub.sent[0].body).toEqual({
    file_name: 'hop-rach.png',
    mime_type: 'image/png',
    content_base64: PNG.toString('base64'),
    checksum_sha256: SHA,
    entity_type: 'RETURN',
    entity_id: 'GHN123456',
  });
  release((route) => reply(route, 201, created()));
  const done = page.getByTestId('evidence-done');
  await expect(done).toContainText('hop-rach.png');
  await expect(done).toContainText(`${PNG.length} byte`);
  await expect(done).toContainText(SHA);
  await expect(done).toContainText(ATTACHMENT_ID);
  await expect(done).toContainText('corr-ok-1');
  await expect(page.getByTestId('evidence-ref')).toBeEnabled();
  await done.getByRole('button', { name: 'Đã hiểu' }).click();
  await expect(done).toHaveCount(0);
  expect(stub.sent).toHaveLength(1);
});

test('a lost or off-contract answer keeps the frozen upload and resends it unchanged', async ({
  page,
}) => {
  allow(page, `503 ${UPLOAD}`, `500 ${UPLOAD}`);
  const answers: ((route: Route) => Promise<void>)[] = [
    (route) => route.abort('connectionreset'),
    (route) => reply(route, 503, '<html>', { 'x-correlation-id': 'corr-hdr-503' }),
    (route) => reply(route, 503, failure('UPLOAD_PENDING', true)),
    (route) => reply(route, 500, failure('UPLOAD_FAILED', true)),
    (route) => reply(route, 200, created()),
    (route) => reply(route, 201, created({ extra: 1 })),
    (route) => reply(route, 201, created({ entity_id: 'GHN999' })),
    (route) => reply(route, 201, created({ checksum_sha256: 'a'.repeat(64) })),
    (route) => reply(route, 201, created({ file_size: PNG.length + 1 })),
    (route) => reply(route, 201, created({}, { page: 1 })),
    (route) => reply(route, 201, created()),
  ];
  stub.upload = (route) => answers.shift()!(route);
  await fill(page);
  await submit(page);
  const uncertain = page.getByTestId('evidence-uncertain');
  await expect(uncertain).toContainText(/Mã tra cứu: web-[0-9a-f]{32}/);
  await expect(page.getByTestId('evidence-ref')).toBeDisabled();
  await expect(page.getByTestId('evidence-ref')).toHaveValue('GHN123456');
  await expect(page.getByTestId('evidence-frozen-file')).toContainText('hop-rach.png');
  const lookups = ['corr-hdr-503', 'corr-UPLOAD_PENDING', 'corr-UPLOAD_FAILED'];
  for (const lookup of [...lookups, ...Array(6).fill('corr-ok-1')]) {
    await page.getByRole('button', { name: 'Gửi lại đúng ảnh này' }).click();
    await expect(uncertain).toContainText(lookup);
  }
  await page.getByRole('button', { name: 'Gửi lại đúng ảnh này' }).click();
  await expect(page.getByTestId('evidence-done')).toBeVisible();
  expect(stub.sent).toHaveLength(11);
  expect(new Set(stub.sent.map((entry) => entry.key)).size).toBe(1);
  expect(new Set(stub.sent.map((entry) => JSON.stringify(entry.body))).size).toBe(1);
});

test('400, 409 and a failed key settle with nothing stored and the next try gets a new key', async ({
  page,
}) => {
  allow(page, `400 ${UPLOAD}`, `409 ${UPLOAD}`, `503 ${UPLOAD}`);
  const cases: [number, unknown, RegExp][] = [
    [400, failure('INVALID_FILE_TYPE'), /không chấp nhận tệp này là ảnh PNG/],
    [400, failure('CHECKSUM_MISMATCH'), /SHA-256 không khớp/],
    [400, failure('VALIDATION_ERROR'), /mã hồ sơ hàng hoàn không có trong cửa hàng/],
    [400, 'not json', /mã hồ sơ hàng hoàn không có trong cửa hàng/],
    [409, failure('IDEMPOTENCY_CONFLICT'), /409/],
    [503, failure('STORAGE_UNAVAILABLE', false), /Kho lưu trữ không nhận ảnh/],
  ];
  await fill(page);
  for (const [status, body, text] of cases) {
    stub.upload = (route) => reply(route, status, body);
    await submit(page);
    await expect(page.getByTestId('evidence-error')).toContainText(text);
    await expect(page.getByTestId('evidence-ref')).toBeEnabled();
  }
  await expect(page.getByTestId('evidence-error')).toContainText('corr-STORAGE_UNAVAILABLE');
  expect(new Set(stub.sent.map((entry) => entry.key)).size).toBe(cases.length);
});
