import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const CID = '33333333-3333-4333-8333-333333333333';
const SHA = 'a'.repeat(64);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { BankStatementsPanel } from './src/features/bank-statements/BankStatementsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/bank-statements');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(BankStatementsPanel)
      )
    )
  );
};`;

registerLedgerHarness(APP);

let styles: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  styles = (await postcss([tailwind({ base: process.cwd() })]).process(source, { from })).css;
});

test.beforeEach(async ({ page }) => {
  await page.addStyleTag({ content: styles });
});

const IMPORT_SUMMARY = {
  id: IMPORT_ID,
  revision: 1,
  status: 'STAGED',
  file_name: 'vcb-2026-12.csv',
  file_size_bytes: 256,
  file_sha256: SHA,
  mapping_version: 1,
  normalization_version: 1,
  line_count: 2,
  error_line_count: 0,
  warning_line_count: 1,
  duplicate_line_count: 1,
  candidate_line_count: 1,
  created_by: USER_ID,
  created_at: '2026-12-06T01:00:00.000Z',
};

const IMPORT_DETAIL = {
  ...IMPORT_SUMMARY,
  issues: [
    {
      row_number: 2,
      field: 'transaction_id',
      code: 'DUPLICATE_TRANSACTION',
      severity: 'WARNING',
    },
  ],
  issues_truncated: false,
};

const LINES_ALL = [
  {
    row_number: 1,
    status: 'VALID',
    transaction_id: 'FT20261206001',
    posted_at: '2026-12-06T02:00:00.000Z',
    amount_vnd: 1500000,
    direction: 'CREDIT',
    transfer_reference: 'GHN-BATCH-01',
    counterparty_name_masked: 'G*** H*** N***',
    is_duplicate: false,
    raw_sha256: SHA,
    canonical_sha256: SHA,
    raw_payload: { transaction_id: 'FT20261206001' },
    issues: [],
  },
  {
    row_number: 2,
    status: 'WARNING',
    transaction_id: 'FT20261206001',
    posted_at: '2026-12-06T02:00:00.000Z',
    amount_vnd: 1500000,
    direction: 'CREDIT',
    transfer_reference: 'GHN-BATCH-01',
    counterparty_name_masked: 'G*** H*** N***',
    is_duplicate: true,
    raw_sha256: SHA,
    canonical_sha256: SHA,
    raw_payload: { transaction_id: 'FT20261206001' },
    issues: [
      {
        field: 'transaction_id',
        code: 'DUPLICATE_TRANSACTION',
        severity: 'WARNING',
      },
    ],
  },
];

const API_MATCH = /\/api\/v1\/bank-statements\/imports/;

const SECOND = {
  ...IMPORT_SUMMARY,
  id: '44444444-4444-4444-8444-444444444444',
  revision: 2,
  file_name: 'fixture-b.csv',
};

function deferred() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

function reply(data: unknown, status = 200) {
  return { status, json: { data, meta: { correlation_id: CID } } };
}

async function servePair(page: Page, override: (path: string, method: string) => unknown) {
  return serve(
    page,
    async (url, route) => {
      const path = url.pathname.split('/bank-statements/imports')[1];
      const method = route.request().method();
      const custom = await override(path, method);
      if (custom) return custom;
      if (method === 'GET') {
        if (path === '') return reply({ items: [IMPORT_SUMMARY, SECOND], next_cursor: null });
        for (const summary of [IMPORT_SUMMARY, SECOND]) {
          if (path === `/${summary.id}`) return reply({ ...IMPORT_DETAIL, ...summary });
          if (path === `/${summary.id}/lines`) {
            return reply({ import_id: summary.id, items: LINES_ALL, next_cursor: null });
          }
        }
      }
      throw new Error(`Unexpected fixture request ${method} ${path}`);
    },
    { match: API_MATCH }
  );
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`promotes only the selected import across loading and retry at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const detail = deferred();
    const save = deferred();
    const posts: string[] = [];
    allow(page, 409);
    await servePair(page, async (path, method) => {
      if (method === 'GET' && path === `/${SECOND.id}`) await detail.wait;
      if (method === 'POST' && path.endsWith('/promotion')) {
        posts.push(path);
        if (posts.length === 1) return failure(409, 'CONFLICT');
        await save.wait;
        return reply({
          import_id: SECOND.id,
          revision: 2,
          raw_source_file_id: null,
          transaction_count: 1,
          credit_transaction_count: 1,
          debit_transaction_count: 0,
          duplicate_line_count: 1,
          promoted_by: USER_ID,
          promoted_at: SECOND.created_at,
        });
      }
    });
    const open = page.getByRole('button', { name: 'Xem chi tiết' });
    const promote = page.getByRole('button', { name: 'Chốt sang giao dịch ngân hàng' });
    await open.first().press('Enter');
    await expect(promote).toBeEnabled();
    await open.last().press('Enter');
    await expect(page.getByText('Đang tải chi tiết bản nhập...')).toBeVisible();
    // On the broken panel this sends A's POST while B's detail is still held.
    if ((await promote.isVisible()) && (await promote.isEnabled())) {
      await Promise.all([page.waitForResponse(/\/promotion$/), promote.press('Enter')]);
    }
    expect(posts).toEqual([]);
    await expect(promote).toBeHidden();
    await expect(open.last()).toHaveAttribute('aria-current', 'true');
    detail.release();
    await expect(page.getByRole('heading', { name: /Chi tiết phiên bản #2/ })).toBeVisible();
    for (const name of ['Lịch sử nhập sao kê ngân hàng', 'Các dòng sao kê ngân hàng']) {
      const region = page.getByRole('region', { name, exact: true });
      const row = region.locator('tbody tr').first();
      await expect(row).toBeVisible();
      const cells = await row
        .locator('td')
        .evaluateAll((items) => items.map((cell) => cell.getBoundingClientRect().top));
      if (viewport.width === 390) expect(cells[1]).toBeGreaterThan(cells[0]);
      else expect(cells[1]).toBe(cells[0]);
    }
    await page.keyboard.press('Tab');
    await expect(promote).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Xung đột đồng thời');
    await expect(promote).toBeEnabled();
    await page.getByRole('alert').scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width
    );
    await page.screenshot({ path: testInfo.outputPath(`bank-retry-${viewport.width}.png`) });
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(axe.violations).toEqual([]);
    await promote.press('Enter');
    await expect(page.getByRole('button', { name: 'Đang chốt giao dịch...' })).toBeDisabled();
    expect(posts).toEqual([`/${SECOND.id}/promotion`, `/${SECOND.id}/promotion`]);
    await open.first().press('Enter');
    await expect(page.getByRole('heading', { name: /Chi tiết phiên bản #1/ })).toBeVisible();
    await expect(promote).toBeDisabled();
    const finished = page.waitForResponse(/\/promotion$/);
    save.release();
    await (await finished).finished();
    await expect(promote).toBeEnabled();
    await expect(page.getByText(/Phiên bản #2 đã được chốt trước đó/)).toBeHidden();
    await expect(page.getByRole('alert')).toBeHidden();
  });
}

test('drops superseded detail errors and line pages after switching imports', async ({ page }) => {
  const lines = deferred();
  const detail = deferred();
  let firstVisit = true;
  allow(page, 404);
  await servePair(page, async (path) => {
    if (path === `/${IMPORT_ID}/lines`) {
      await lines.wait;
      return reply({ import_id: IMPORT_ID, items: [], next_cursor: 'obsolete' });
    }
    if (path === `/${IMPORT_ID}`) {
      if (!firstVisit) {
        await detail.wait;
        return failure(404, 'RESOURCE_NOT_FOUND');
      }
      firstVisit = false;
    }
  });
  const open = page.getByRole('button', { name: 'Xem chi tiết' });
  await Promise.all([page.waitForRequest(/\/lines\?/), open.first().click()]);
  await Promise.all([
    page.waitForRequest((r) => r.url().endsWith(IMPORT_ID)),
    open.first().click(),
  ]);
  await open.last().click();
  const heading = page.getByRole('heading', { name: /Chi tiết phiên bản #2/ });
  const rows = page.getByRole('region', { name: 'Các dòng sao kê ngân hàng' });
  await expect(heading).toBeVisible();
  await expect(rows).toBeVisible();
  const lateLines = page.waitForResponse((r) => r.url().includes(`${IMPORT_ID}/lines`));
  const lateDetail = page.waitForResponse((r) => r.url().endsWith(IMPORT_ID));
  lines.release();
  detail.release();
  await Promise.all([lateLines, lateDetail].map(async (response) => (await response).finished()));
  // Allow the fetch continuations and React's render to finish before asserting absence.
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  );
  await expect(heading).toBeVisible();
  await expect(rows).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tải thêm dòng' })).toBeHidden();
  await expect(page.getByRole('alert')).toBeHidden();
});

test('uploads, inspects masked lines with filters, promotes body-free, and passes axe', async ({
  page,
}) => {
  let uploaded = false;
  let promoteBodySawContent = false;
  const csv = [
    'transaction_id,posted_at,amount_vnd,direction,transfer_reference',
    ...LINES_ALL.map((line) =>
      [
        line.transaction_id,
        line.posted_at,
        line.amount_vnd,
        line.direction,
        line.transfer_reference,
      ].join(',')
    ),
  ].join('\n');

  await serve(
    page,
    (url, route) => {
      const req = route.request();
      const method = req.method();
      if (url.pathname.endsWith('/bank-statements/imports') && method === 'GET') {
        return {
          status: 200,
          json: {
            data: { items: uploaded ? [IMPORT_SUMMARY] : [], next_cursor: null },
            meta: { correlation_id: CID },
          },
        };
      }
      if (url.pathname.endsWith('/bank-statements/imports') && method === 'POST') {
        expect(req.postDataJSON()).toEqual({
          file_name: IMPORT_SUMMARY.file_name,
          content_base64: Buffer.from(csv, 'utf8').toString('base64'),
        });
        uploaded = true;
        return {
          status: 201,
          json: { data: IMPORT_DETAIL, meta: { correlation_id: CID } },
        };
      }
      if (url.pathname.endsWith(`/bank-statements/imports/${IMPORT_ID}`) && method === 'GET') {
        return {
          status: 200,
          json: { data: IMPORT_DETAIL, meta: { correlation_id: CID } },
        };
      }
      if (
        url.pathname.endsWith(`/bank-statements/imports/${IMPORT_ID}/lines`) &&
        method === 'GET'
      ) {
        const statusParam = url.searchParams.get('status');
        const filtered = statusParam
          ? LINES_ALL.filter((l) => l.status === statusParam)
          : LINES_ALL;
        return {
          status: 200,
          json: {
            data: { import_id: IMPORT_ID, items: filtered, next_cursor: null },
            meta: { correlation_id: CID },
          },
        };
      }
      if (
        url.pathname.endsWith(`/bank-statements/imports/${IMPORT_ID}/promotion`) &&
        method === 'POST'
      ) {
        if (req.postData() || req.headers()['content-type']) {
          promoteBodySawContent = true;
        }
        return {
          status: 201,
          json: {
            data: {
              import_id: IMPORT_ID,
              revision: 1,
              raw_source_file_id: null,
              transaction_count: 1,
              credit_transaction_count: 1,
              debit_transaction_count: 0,
              duplicate_line_count: 1,
              promoted_by: USER_ID,
              promoted_at: '2026-12-06T02:10:00.000Z',
            },
            meta: { correlation_id: CID },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('Chưa có bản nhập sao kê ngân hàng nào.')).toBeVisible();

  await expect(page.getByText('Chưa chọn tệp')).toBeVisible();
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Chọn tệp CSV từ máy' }).press('Enter');
  await (await choosing).setFiles({
    name: IMPORT_SUMMARY.file_name,
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await expect(page.getByText(IMPORT_SUMMARY.file_name, { exact: true })).toBeVisible();
  await expect(page.getByLabel('Tên tệp CSV')).toHaveValue(IMPORT_SUMMARY.file_name);
  await expect(page.getByLabel('Nội dung CSV')).toHaveValue(csv);
  await page.getByRole('button', { name: 'Nạp sao kê ngân hàng' }).click();
  await expect(page.getByText(/Đã kiểm tra phiên bản #1/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Đã kiểm tra' })).toBeVisible();
  await expect(page.getByText('Dòng 2 · Mã giao dịch · Giao dịch trùng (Cảnh báo)')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Lịch sử nhập sao kê ngân hàng' })).toHaveAttribute(
    'tabindex',
    '0'
  );
  await expect(page.getByRole('region', { name: 'Các dòng sao kê ngân hàng' })).toHaveAttribute(
    'tabindex',
    '0'
  );
  await expect(page.getByRole('cell', { name: 'G*** H*** N***' }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: /1\.500\.000\s*[₫đ]/ }).first()).toBeVisible();

  await page.getByRole('radio', { name: 'Cảnh báo 1' }).check();
  const filterRequest = page.waitForRequest((req) => {
    const query = new URL(req.url()).searchParams;
    return query.get('status') === 'WARNING' && query.get('issue_code') === 'DUPLICATE_TRANSACTION';
  });
  await page.getByLabel('Loại vấn đề').selectOption({ label: 'Giao dịch trùng' });
  await filterRequest;
  await expect(page.getByRole('list', { name: 'Bộ lọc đang áp dụng' })).toContainText(
    'Giao dịch trùng'
  );
  await expect(page.getByRole('cell', { name: 'Mã giao dịch: Giao dịch trùng' })).toBeVisible();
  const directionRequest = page.waitForRequest((req) => {
    const query = new URL(req.url()).searchParams;
    return (
      query.get('direction') === 'CREDIT' &&
      query.get('status') === 'WARNING' &&
      query.get('issue_code') === 'DUPLICATE_TRANSACTION'
    );
  });
  await page.getByLabel('Chiều giao dịch', { exact: true }).selectOption({ label: 'Tiền vào' });
  await directionRequest;
  await page.getByRole('button', { name: 'Bỏ lọc Chiều giao dịch: Tiền vào' }).click();
  await expect(page.getByLabel('Chiều giao dịch', { exact: true })).toHaveValue('');

  await page.getByRole('button', { name: 'Chốt sang giao dịch ngân hàng' }).click();
  await expect(page.getByText(/Đã chốt phiên bản #1 thành 1 giao dịch ngân hàng/)).toBeVisible();
  expect(promoteBodySawContent).toBe(false);
  const rawCodes =
    /\b(STAGED|BLOCKED|CREDIT|DEBIT|VALID|WARNING|ERROR|transaction_id|DUPLICATE_TRANSACTION)\b/;
  for (const name of [/Lịch sử phiên bản sao kê/, /Chi tiết phiên bản #1/]) {
    await expect(page.getByRole('region', { name })).not.toContainText(rawCodes);
  }

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
});

test('load more keeps the applied line filters instead of unsubmitted draft form edits', async ({
  page,
}) => {
  const lineQueries: Array<{
    status: string | null;
    direction: string | null;
    issue_code: string | null;
    cursor: string | null;
  }> = [];

  allow(page);
  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      if (url.pathname.endsWith('/bank-statements/imports') && method === 'GET') {
        return {
          status: 200,
          json: {
            data: { items: [IMPORT_SUMMARY], next_cursor: null },
            meta: { correlation_id: CID },
          },
        };
      }
      if (url.pathname.endsWith(`/bank-statements/imports/${IMPORT_ID}`) && method === 'GET') {
        return {
          status: 200,
          json: { data: IMPORT_DETAIL, meta: { correlation_id: CID } },
        };
      }
      if (
        url.pathname.endsWith(`/bank-statements/imports/${IMPORT_ID}/lines`) &&
        method === 'GET'
      ) {
        const status = url.searchParams.get('status');
        const direction = url.searchParams.get('direction');
        const issueCode = url.searchParams.get('issue_code');
        const cursor = url.searchParams.get('cursor');
        lineQueries.push({ status, direction, issue_code: issueCode, cursor });

        if (cursor === 'cursor-valid-page-2') {
          if (status !== 'VALID' || direction !== null || issueCode !== null) {
            return failure(400, 'INVALID_CURSOR');
          }
          return {
            status: 200,
            json: {
              data: {
                import_id: IMPORT_ID,
                items: [
                  {
                    ...LINES_ALL[0],
                    row_number: 3,
                    transaction_id: 'FT20261206003',
                    transfer_reference: 'GHN-BATCH-03',
                  },
                ],
                next_cursor: null,
              },
              meta: { correlation_id: CID },
            },
          };
        }

        const isFilteredValid = status === 'VALID' && direction === null && issueCode === null;
        return {
          status: 200,
          json: {
            data: {
              import_id: IMPORT_ID,
              items: isFilteredValid ? [LINES_ALL[0]] : LINES_ALL,
              next_cursor: isFilteredValid ? 'cursor-valid-page-2' : null,
            },
            meta: { correlation_id: CID },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await page.getByRole('button', { name: 'Xem chi tiết' }).click();
  await expect(page.getByRole('cell', { name: 'FT20261206001' }).first()).toBeVisible();

  await page.getByRole('radio', { name: 'Hợp lệ 1' }).check();
  await expect(page.getByRole('button', { name: 'Tải thêm dòng' })).toBeVisible();

  await page.getByLabel('Loại vấn đề').selectOption({ label: 'Vấn đề khác' });
  await page.getByLabel('Mã vấn đề khác').fill('NEW_ISSUE');
  await page.getByRole('button', { name: 'Tải thêm dòng' }).click();

  await expect(page.getByRole('cell', { name: 'FT20261206003' })).toBeVisible();
  const pagedRequest = lineQueries.find((q) => q.cursor === 'cursor-valid-page-2');
  expect(pagedRequest).toEqual({
    status: 'VALID',
    direction: null,
    issue_code: null,
    cursor: 'cursor-valid-page-2',
  });
  await page.getByLabel('Mã vấn đề khác').press('Enter');
  await expect
    .poll(() => lineQueries.at(-1))
    .toEqual({
      status: 'VALID',
      direction: null,
      issue_code: 'NEW_ISSUE',
      cursor: null,
    });
  await page.getByRole('button', { name: 'Xóa lọc' }).click();
  await expect
    .poll(() => lineQueries.at(-1))
    .toEqual({
      status: null,
      direction: null,
      issue_code: null,
      cursor: null,
    });
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(
    page.getByText('Tài khoản chưa được cấp quyền nhập hoặc chốt sao kê ngân hàng.')
  ).toBeVisible();
  await expect(page.getByText(/reconciliation:import_settlement_bank/)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(page.getByText('corr-403')).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật').click();
  await expect(page.getByText('corr-403')).toBeVisible();
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('retries the history read and accepts a dropped CSV without submitting it', async ({
  page,
}) => {
  allow(page, 500);
  let reads = 0;
  let writes = 0;
  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'POST') writes++;
      if (++reads === 1) return failure(500, 'INTERNAL_ERROR');
      return reply({
        items: [IMPORT_SUMMARY, { ...SECOND, status: 'BLOCKED' }],
        next_cursor: null,
      });
    },
    { match: API_MATCH }
  );
  await expect(page.getByRole('alert')).toContainText('Không thể tải danh sách sao kê');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await page.getByRole('radio', { name: 'Bị chặn 1' }).check();
  await expect(page.getByRole('cell', { name: SECOND.file_name })).toBeVisible();
  await expect(page.getByRole('cell', { name: IMPORT_SUMMARY.file_name })).toHaveCount(0);
  await page.getByRole('button', { name: 'Xóa lọc' }).click();
  await expect(page.getByRole('cell', { name: IMPORT_SUMMARY.file_name })).toBeVisible();

  const csv = 'transaction_id,posted_at,amount_vnd,direction\r\n';
  const dataTransfer = await page.evaluateHandle((content) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], 'sao-ke.csv', { type: 'text/csv' }));
    return transfer;
  }, csv);
  await page
    .getByText('Kéo tệp sao kê CSV vào đây hoặc chọn tệp từ máy.')
    .dispatchEvent('drop', { dataTransfer });
  await expect(page.getByLabel('Tên tệp CSV')).toHaveValue('sao-ke.csv');
  await expect(page.getByLabel('Nội dung CSV')).toHaveValue(csv.trimEnd() + '\n');
  expect(writes).toBe(0);
});

test('rejected upload marks and focuses the invalid field without posting', async ({ page }) => {
  let posts = 0;
  await serve(
    page,
    (url, route) => {
      if (route.request().method() === 'POST') posts += 1;
      return {
        status: 200,
        json: { data: { items: [], next_cursor: null }, meta: { correlation_id: CID } },
      };
    },
    { match: API_MATCH }
  );

  const fileName = page.getByLabel('Tên tệp CSV');
  const content = page.getByLabel(/Nội dung CSV/);
  const submit = page.getByRole('button', { name: 'Nạp sao kê ngân hàng' });

  await expect(fileName).toHaveValue('');
  await expect(content).toHaveValue('');
  await submit.click();
  await expect(page.locator('#bank-upload-error')).toHaveText(
    'Tên tệp sao kê phải có đuôi .csv và dài tối thiểu 5 ký tự.'
  );
  await expect(fileName).toHaveAttribute('aria-invalid', 'true');
  await expect(fileName).toHaveAttribute('aria-describedby', 'bank-upload-error');
  await expect(fileName).toBeFocused();

  await fileName.fill('vcb-2026-12.csv');
  await expect(fileName).not.toHaveAttribute('aria-invalid', 'true');
  await submit.click();
  await expect(page.getByRole('alert')).toHaveText('Nội dung CSV sao kê không được để trống.');
  await expect(content).toHaveAttribute('aria-invalid', 'true');
  await expect(content).toBeFocused();
  expect(posts).toBe(0);
});
