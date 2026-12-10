import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  CHECKSUM,
  SECRET,
  allow,
  failure,
  list,
  problems,
  record,
  registerRawImportsHarness,
  serve,
} from './raw-imports-harness';

registerRawImportsHarness();

const CSV = Buffer.from('ma_van_don,cod\nGHN000001,250000\n');

test('AC-IMP-01-18/20: upload a statement, then the same bytes again, and see the list reload', async ({
  page,
}) => {
  let uploads = 0;
  let lists = 0;
  const seen = await serve(page, (url, route) => {
    if (route.request().method() === 'POST') {
      uploads += 1;
      const held = record(7, { file_name: 'bang-ke-thang-11.csv', size_bytes: CSV.length });
      return {
        status: uploads === 1 ? 201 : 200,
        json: { data: { raw_import: held, duplicate: uploads > 1 }, meta: { correlation_id: 'u' } },
      };
    }
    lists += 1;
    if (url.searchParams.get('offset') === '25') return list([record(30)]);
    return lists === 1 ? list([]) : list([record(7, { file_name: 'bang-ke-thang-11.csv' })], true);
  });
  await expect(page.getByTestId('state-empty')).toContainText('Chưa có tệp gốc nào');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel('Tệp (.csv hoặc .xlsx)').setInputFiles({
    name: 'bang-ke-thang-11.csv',
    mimeType: 'text/csv',
    buffer: CSV,
  });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.getByTestId('upload-stored')).toContainText('Đã lưu bang-ke-thang-11.csv');
  await expect(page.getByTestId('upload-stored')).toContainText(CHECKSUM);
  const post = seen.find((s) => s.method === 'POST')!;
  expect(post.type).toBe('application/octet-stream');
  expect(post.body?.equals(CSV)).toBe(true);
  expect(post.url.searchParams.get('source_type')).toBe('CARRIER_STATEMENT');
  expect(post.url.searchParams.get('file_name')).toBe('bang-ke-thang-11.csv');
  const row = page.getByTestId(`raw-import-${record(7).id}`);
  await expect(row).toContainText('bang-ke-thang-11.csv');
  await expect(row).toContainText('Bảng kê hãng vận chuyển');
  await expect(row).toContainText(CHECKSUM);
  await expect(row).not.toContainText(record(7).id);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(row).toBeVisible();
  await expect(row.getByRole('button', { name: 'Tải xuống bang-ke-thang-11.csv' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(page.getByTestId('upload-duplicate')).toContainText('đã được lưu trước đó');

  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByTestId(`raw-import-${record(30).id}`)).toBeVisible();
  expect(seen.at(-1)!.url.searchParams.get('offset')).toBe('25');

  await page.getByLabel('Lọc theo loại nguồn').selectOption('BANK_STATEMENT');
  await expect(page.getByTestId(`raw-import-${record(7).id}`)).toBeVisible();
  expect(seen.at(-1)!.url.searchParams.get('source_type')).toBe('BANK_STATEMENT');
  expect(seen.at(-1)!.url.searchParams.get('offset')).toBe('0');
});

test('AC-IMP-01-18: the source filter is kept in the URL and restored by Back and Forward', async ({
  page,
}) => {
  const seen = await serve(page, (url) =>
    list([
      url.searchParams.get('source_type') === 'BANK_STATEMENT'
        ? record(9, { source_type: 'BANK_STATEMENT' })
        : record(7),
    ])
  );
  const filter = page.getByLabel('Lọc theo loại nguồn');
  await expect(page.getByTestId(`raw-import-${record(7).id}`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xóa bộ lọc' })).toHaveCount(0);
  await filter.selectOption('BANK_STATEMENT');
  await expect(
    page.getByTestId(`raw-import-${record(9, { source_type: 'BANK_STATEMENT' }).id}`)
  ).toBeVisible();
  await expect(page).toHaveURL(/\/reconciliation\/data-sources\?source_type=BANK_STATEMENT$/);
  await page.goBack();
  await expect(page.getByTestId(`raw-import-${record(7).id}`)).toBeVisible();
  await expect(filter).toHaveValue('');
  await page.goForward();
  await expect(
    page.getByTestId(`raw-import-${record(9, { source_type: 'BANK_STATEMENT' }).id}`)
  ).toBeVisible();
  await expect(filter).toHaveValue('BANK_STATEMENT');
  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await expect(page.getByTestId(`raw-import-${record(7).id}`)).toBeVisible();
  await expect(page).toHaveURL(/\/reconciliation\/data-sources$/);
  expect(seen.map((s) => s.url.searchParams.get('source_type'))).toEqual([
    null,
    'BANK_STATEMENT',
    null,
    'BANK_STATEMENT',
    null,
  ]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-IMP-01-18: a filtered URL opens filtered, ignoring unknown values and keeping other parameters', async ({
  page,
}) => {
  const seen = await serve(
    page,
    () => list([record(9, { source_type: 'BANK_STATEMENT' })]),
    '/reconciliation/data-sources?merchant_id=other-shop&source_type=BANK_STATEMENT'
  );
  await expect(
    page.getByTestId(`raw-import-${record(9, { source_type: 'BANK_STATEMENT' }).id}`)
  ).toBeVisible();
  await expect(page.getByLabel('Lọc theo loại nguồn')).toHaveValue('BANK_STATEMENT');
  expect(seen.map((s) => s.url.searchParams.get('source_type'))).toEqual(['BANK_STATEMENT']);
  await page.getByLabel('Lọc theo loại nguồn').selectOption('');
  await expect(page).toHaveURL(/\/reconciliation\/data-sources\?merchant_id=other-shop$/);
});

test('AC-IMP-01-18: an unknown source in the URL opens the whole list', async ({ page }) => {
  const seen = await serve(
    page,
    () => list([record(7)]),
    '/reconciliation/data-sources?source_type=EMAIL'
  );
  await expect(page.getByTestId(`raw-import-${record(7).id}`)).toBeVisible();
  await expect(page.getByLabel('Lọc theo loại nguồn')).toHaveValue('');
  expect(seen[0].url.searchParams.has('source_type')).toBe(false);
});

test('AC-IMP-01-18: a filter answered only after a retry is still written to the URL', async ({
  page,
}) => {
  allow(page, 503);
  let bank = 0;
  await serve(page, (url) => {
    if (url.searchParams.get('source_type') !== 'BANK_STATEMENT') return list([record(7)]);
    bank += 1;
    return bank === 1
      ? failure(503, 'SERVICE_UNAVAILABLE')
      : list([record(9, { source_type: 'BANK_STATEMENT' })]);
  });
  await expect(page.getByTestId(`raw-import-${record(7).id}`)).toBeVisible();
  await page.getByLabel('Lọc theo loại nguồn').selectOption('BANK_STATEMENT');
  await page.getByRole('button', { name: /Thử lại/ }).click();
  await expect(
    page.getByTestId(`raw-import-${record(9, { source_type: 'BANK_STATEMENT' }).id}`)
  ).toBeVisible();
  await expect(page).toHaveURL(/\?source_type=BANK_STATEMENT$/);
});

test('AC-IMP-01-19: refusals show fixed text, storage failure retries the same file', async ({
  page,
}) => {
  allow(page, 400, 503);
  const replies = [
    failure(400, 'INVALID_FILE_TYPE', [{ field: 'file_name', code: 'INVALID_FILE_TYPE' }]),
    failure(503, 'STORAGE_UNAVAILABLE'),
    { status: 201, json: { data: { raw_import: record(8), duplicate: false }, meta: {} } },
  ];
  const seen = await serve(page, (_url, route) =>
    route.request().method() === 'POST' ? replies.shift() : list([])
  );
  await page.getByLabel('Tệp (.csv hoặc .xlsx)').setInputFiles({
    name: 'sao-ke.csv',
    mimeType: 'text/csv',
    buffer: CSV,
  });
  await page.getByRole('button', { name: 'Tải lên' }).click();
  const failed = page.getByTestId('upload-failed');
  await expect(failed).toContainText('Chỉ nhận tệp .csv hoặc .xlsx');
  await expect(failed.getByText('corr-400', { exact: true })).toBeHidden();
  const reference1 = failed.locator('details');
  if ((await reference1.getAttribute('open')) === null) {
    await reference1.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  }
  await expect(failed.getByText('corr-400', { exact: true })).toBeVisible();
  await expect(failed).not.toContainText(SECRET);

  await page.getByRole('button', { name: 'Tải lên' }).click();
  await expect(failed).toContainText('Chưa có gì được lưu');
  const reference2 = failed.locator('details');
  if ((await reference2.getAttribute('open')) === null) {
    await reference2.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  }
  await expect(failed.getByText('corr-503', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại với cùng tệp' }).click();
  // The 201 lacks meta.correlation_id: off-contract, so no success is claimed.
  await expect(failed).toContainText('Tệp có thể đã được lưu');
  const posts = seen.filter((s) => s.method === 'POST');
  expect(posts).toHaveLength(3);
  expect(posts[2].body?.equals(posts[1].body!)).toBe(true);
});

test('AC-IMP-01-21: a 403 replaces the whole screen with the forbidden state', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'));
  await expect(page.getByTestId('state-forbidden')).toContainText('chưa được cấp quyền');
  await expect(
    page.getByTestId('state-forbidden').getByText('corr-403', { exact: true })
  ).toBeHidden();
  const reference3 = page.getByTestId('state-forbidden').locator('details');
  if ((await reference3.getAttribute('open')) === null) {
    await reference3.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  }
  await expect(
    page.getByTestId('state-forbidden').getByText('corr-403', { exact: true })
  ).toBeVisible();
  await expect(page.getByTestId('state-forbidden')).not.toContainText(SECRET);
  await expect(page.getByLabel('Tệp (.csv hoặc .xlsx)')).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-IMP-01-21: a 401 signs out and keeps its lookup code after the remount', async ({
  page,
}) => {
  allow(page, 401);
  // Signing out aborts the shell's own navigation reads.
  problems.get(page)!.aborts = true;
  await serve(page, () => failure(401, 'SESSION_INVALID'));
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toContainText('Bạn cần đăng nhập lại');
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeHidden();
  const reference4 = signedOut.locator('details');
  if ((await reference4.getAttribute('open')) === null) {
    await reference4.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  }
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('AC-IMP-01-21: a stale tab is not signed out and offers a reload', async ({ page }) => {
  allow(page, 401);
  await serve(page, async () => {
    // Another tab signed in meanwhile: the stored session is no longer this tab's token.
    await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));
    return failure(401, 'SESSION_INVALID');
  });
  await expect(page.getByTestId('state-stale-session')).toContainText('Tải lại trang');
  await expect(
    page.getByTestId('state-stale-session').getByText('corr-401', { exact: true })
  ).toBeHidden();
  const reference5 = page.getByTestId('state-stale-session').locator('details');
  if ((await reference5.getAttribute('open')) === null) {
    await reference5.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  }
  await expect(
    page.getByTestId('state-stale-session').getByText('corr-401', { exact: true })
  ).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-token');
});
