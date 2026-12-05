import { createHash } from 'node:crypto';
import { test, expect, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  ATTACHMENT_ID,
  JPEG,
  JPEG_SHA,
  PNG,
  SHA,
  UPLOAD,
  allow,
  created,
  failure,
  fill,
  hold,
  installHarness,
  makeWebp,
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
  await expect(page.getByText('Chọn một ảnh PNG, JPEG hoặc WebP.')).toBeVisible();
  await fill(page, 'GHN123456', 'hop-rach.jpg');
  await submit(page);
  await expect(page.getByText(/Chỉ nhận ảnh PNG, JPEG hoặc WebP/)).toBeVisible();
  await fill(page, 'GHN123456', 'gia.png', Buffer.from('<html>not a png</html>'));
  await submit(page);
  await expect(page.getByText(/Chỉ nhận ảnh PNG, JPEG hoặc WebP/)).toBeVisible();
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
    [400, failure('INVALID_FILE_TYPE'), /không chấp nhận tệp này là ảnh PNG, JPEG hoặc WebP/],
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

test('AC-COM-06-29 accepts JPEG and WebP, rejects mismatched extensions before API, and holds response MIME mismatch as uncertain', async ({
  page,
}) => {
  await expect(page.getByTestId('evidence-panel')).toBeVisible();
  await expect(page.getByTestId('evidence-file')).toHaveAttribute(
    'accept',
    'image/png,.png,image/jpeg,.jpg,.jpeg,image/webp,.webp'
  );
  await expect(page.getByTestId('evidence-panel')).toContainText('PNG, JPEG hoặc WebP');

  const validWebp = makeWebp('VP8X');
  const validWebpSha = createHash('sha256').update(validWebp).digest('hex');
  const trailingWebp = Buffer.concat([validWebp, Buffer.from([0])]);

  const badFiles: Array<[string, Buffer, string]> = [
    ['sai-duoi.jpg', PNG, 'image/jpeg'],
    ['sai-duoi.png', JPEG, 'image/png'],
    ['sai-duoi.webp', JPEG, 'image/webp'],
    ['du-byte.webp', trailingWebp, 'image/webp'],
    ['sai-chunk.webp', makeWebp('VP9 '), 'image/webp'],
    ['bien-ban.pdf', JPEG, 'application/pdf'],
  ];
  for (const [name, bytes, mime] of badFiles) {
    await fill(page, 'GHN123456', name, bytes, mime);
    await submit(page);
    await expect(page.getByText(/Chỉ nhận ảnh PNG, JPEG hoặc WebP/)).toBeVisible();
  }
  expect(stub.sent).toHaveLength(0);

  const answers: ((route: Route) => Promise<void>)[] = [
    (route) =>
      reply(
        route,
        201,
        created({
          file_name: 'HOP-RACH.JPG',
          file_size: JPEG.length,
          mime_type: 'image/png',
          checksum_sha256: JPEG_SHA,
        })
      ),
    (route) =>
      reply(
        route,
        201,
        created({
          file_name: 'HOP-RACH.JPG',
          file_size: JPEG.length,
          mime_type: 'image/jpeg',
          checksum_sha256: JPEG_SHA,
        })
      ),
    (route) =>
      reply(
        route,
        201,
        created({
          file_name: 'hop-rach.WebP',
          file_size: validWebp.length,
          mime_type: 'image/webp',
          checksum_sha256: validWebpSha,
        })
      ),
  ];
  stub.upload = (route) => answers.shift()!(route);

  await fill(page, '  GHN123456  ', 'HOP-RACH.JPG', JPEG, '');
  await submit(page);
  await expect(page.getByTestId('evidence-uncertain')).toBeVisible();
  await expect(page.getByTestId('evidence-uncertain')).toContainText('corr-ok-1');
  await expect(page.getByTestId('evidence-done')).toHaveCount(0);
  await expect(page.getByTestId('evidence-ref')).toBeDisabled();
  await expect(page.getByTestId('evidence-frozen-file')).toContainText('HOP-RACH.JPG');

  await page.getByRole('button', { name: 'Gửi lại đúng ảnh này' }).click();
  const done = page.getByTestId('evidence-done');
  await expect(done).toContainText('HOP-RACH.JPG');
  await expect(done).toContainText(`${JPEG.length} byte`);
  await expect(done).toContainText(JPEG_SHA);
  await expect(done).toContainText(ATTACHMENT_ID);
  expect(stub.sent).toHaveLength(2);
  expect(stub.sent[0].key).toBe(stub.sent[1].key);
  expect(stub.sent[0].body).toEqual(stub.sent[1].body);
  expect(stub.sent[0].body).toEqual({
    file_name: 'HOP-RACH.JPG',
    mime_type: 'image/jpeg',
    content_base64: JPEG.toString('base64'),
    checksum_sha256: JPEG_SHA,
    entity_type: 'RETURN',
    entity_id: 'GHN123456',
  });

  await done.getByRole('button', { name: 'Đã hiểu' }).click();
  await fill(page, 'GHN123456', 'hop-rach.WebP', validWebp, '');
  await submit(page);
  await expect(done).toContainText('hop-rach.WebP');
  await expect(done).toContainText(`${validWebp.length} byte`);
  await expect(done).toContainText(validWebpSha);
  expect(stub.sent).toHaveLength(3);
  expect(stub.sent[2].key).not.toBe(stub.sent[0].key);
  expect(stub.sent[2].body).toEqual({
    file_name: 'hop-rach.WebP',
    mime_type: 'image/webp',
    content_base64: validWebp.toString('base64'),
    checksum_sha256: validWebpSha,
    entity_type: 'RETURN',
    entity_id: 'GHN123456',
  });

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileAxe = await new AxeBuilder({ page })
    .include('[data-testid="evidence-panel"]')
    .analyze();
  expect(mobileAxe.violations).toEqual([]);
});
