import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  CHECKSUM,
  LIST,
  ORIGIN,
  SECRET,
  allow,
  failure,
  list,
  record,
  registerRawImportsHarness,
  serve,
} from './raw-imports-harness';

// FEAT-IMP-01 Slice B2 (D23 to D25): the per-row download over GET /raw-imports/{id}/content.
registerRawImportsHarness();

const CSV = Buffer.from('ma_van_don,cod\nGHN000001,250000\n');
const held = record(7, {
  file_name: 'bang-ke-thang-11.csv',
  size_bytes: CSV.length,
  sha256: createHash('sha256').update(CSV).digest('hex'),
});
const CONTENT = `${LIST}/${held.id}/content`;

/** Serves the list with `rows` and answers each content read with the next of `replies`. */
async function serveContent(
  page: Page,
  rows: unknown[],
  replies: ((route: Route) => unknown)[]
): Promise<string[]> {
  const auth: string[] = [];
  await serve(page, () => list(rows));
  // Registered after the harness routes, so it wins for the content read the click starts.
  await page.route(`${ORIGIN}${CONTENT}`, async (route) => {
    auth.push(route.request().headers().authorization);
    const reply = replies.shift();
    if (reply) await route.fulfill((await reply(route)) as Parameters<Route['fulfill']>[0]);
  });
  return auth;
}

const bytes = () => ({ status: 200, contentType: 'text/csv', body: CSV });

test('AC-IMP-01-22: download a listed statement, checked against its SHA-256', async ({ page }) => {
  let release = () => {};
  const held200 = new Promise<void>((resolve) => {
    release = resolve;
  });
  const auth = await serveContent(
    page,
    [held],
    [
      async () => {
        await held200;
        return bytes();
      },
    ]
  );
  const button = page.getByRole('button', { name: 'Tải xuống bang-ke-thang-11.csv' });
  const saved = page.waitForEvent('download');
  await button.click();
  await expect(page.getByTestId('download-running')).toContainText('bang-ke-thang-11.csv');
  await expect(button).toBeDisabled();
  release();
  const download = await saved;
  expect(download.suggestedFilename()).toBe('bang-ke-thang-11.csv');
  expect((await readFile(await download.path())).equals(CSV)).toBe(true);
  const notice = page.getByTestId('download-saved');
  await expect(notice).toContainText('khớp bản đã lưu');
  await expect(notice).toContainText(held.sha256);
  await expect(button).toBeEnabled();
  expect(auth).toEqual(['Bearer session-token']);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-IMP-01-23: bytes that do not match the record are not saved', async ({ page }) => {
  let downloads = 0;
  page.on('download', () => {
    downloads += 1;
  });
  await serveContent(page, [{ ...held, sha256: CHECKSUM }], [bytes]);
  await page.getByRole('button', { name: 'Tải xuống bang-ke-thang-11.csv' }).click();
  const failed = page.getByTestId('download-failed');
  await expect(failed).toContainText('không khớp dung lượng hoặc mã SHA-256');
  await expect(failed).toContainText('Mã tra cứu');
  await expect(page.getByRole('button', { name: 'Thử tải xuống lại' })).toHaveCount(0);
  expect(downloads).toBe(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-IMP-01-24: storage failure retries the same file; an integrity failure offers no retry', async ({
  page,
}) => {
  allow(page, 503, 500, 404);
  const auth = await serveContent(
    page,
    [held],
    [() => failure(503, 'STORAGE_UNAVAILABLE'), () => failure(500, 'RAW_IMPORT_INTEGRITY_FAILED')]
  );
  await page.getByRole('button', { name: 'Tải xuống bang-ke-thang-11.csv' }).click();
  const failed = page.getByTestId('download-failed');
  await expect(failed).toContainText('Chưa lưu gì xuống máy; hãy thử lại');
  await expect(failed).toContainText('corr-503');
  await expect(failed).not.toContainText(SECRET);
  await page.getByRole('button', { name: 'Thử tải xuống lại' }).click();
  await expect(failed).toContainText('không còn khớp mã SHA-256');
  await expect(failed).toContainText('corr-500');
  await expect(failed).not.toContainText(SECRET);
  await expect(page.getByRole('button', { name: 'Thử tải xuống lại' })).toHaveCount(0);
  expect(auth).toHaveLength(2);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-IMP-01-24: a 404 names the missing file; a 403 locks the whole screen', async ({
  page,
}) => {
  allow(page, 404, 403);
  await serveContent(
    page,
    [held],
    [() => failure(404, 'RAW_IMPORT_NOT_FOUND'), () => failure(403, 'FORBIDDEN')]
  );
  const button = page.getByRole('button', { name: 'Tải xuống bang-ke-thang-11.csv' });
  await button.click();
  await expect(page.getByTestId('download-failed')).toContainText('Không tìm thấy tệp này');
  await expect(page.getByTestId('download-failed')).toContainText('corr-404');
  await button.click();
  await expect(page.getByTestId('state-forbidden')).toContainText('chưa được cấp quyền');
  await expect(page.getByTestId('state-forbidden')).toContainText('corr-403');
  await expect(page.getByTestId('raw-import-table')).toHaveCount(0);
});
