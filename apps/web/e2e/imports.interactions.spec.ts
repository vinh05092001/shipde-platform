import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { ImportRow, ImportSummary } from '@shipde/contracts';

// FEAT-COM-04 Slice B1 (AC-COM-04-10a..10e): real esbuild-bundled ImportsScreen against stubbed
// /api/v1/imports* responses. Fails on page errors, console errors, foreign/failed requests, and
// undeclared HTTP 4xx/5xx errors.
const ORIGIN = 'http://imports.test';
const API_PREFIX = `${ORIGIN}/api/v1/imports`;
const FULL_HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';
const SECRET_RAW_PHONE = '0909888777';
const SECRET_RAW_ADDRESS = '123 Duong Bi Mat Quan 1';

function makeSummary(overrides: Partial<ImportSummary> = {}): ImportSummary {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    merchant_id: '22222222-2222-4222-8222-222222222222',
    template_type: 'branches',
    file_name: 'chi-nhanh-thang-12.csv',
    file_size: 2048,
    file_hash: FULL_HASH,
    mime_type: 'text/csv',
    status: 'STAGED',
    revision: 2,
    total_rows: 10,
    valid_rows: 9,
    error_rows: 0,
    warning_rows: 1,
    created_at: '2026-12-02T09:30:00.000Z',
    updated_at: '2026-12-02T09:31:00.000Z',
    ...overrides,
  };
}

function makeRow(overrides: Partial<ImportRow> = {}): ImportRow {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    import_id: '11111111-1111-4111-8111-111111111111',
    row_number: 1,
    raw_data: { contact_phone: SECRET_RAW_PHONE, address_line: SECRET_RAW_ADDRESS },
    normalized_data: { contact_phone: SECRET_RAW_PHONE, address_line: SECRET_RAW_ADDRESS },
    status: 'ERROR',
    scope_identifier: 'BR-HN-01',
    issues: [
      {
        field: 'branch_code',
        code: 'INVALID_BRANCH_CODE',
        severity: 'BLOCKING',
        message: 'Mã chi nhánh không đúng định dạng cho phép',
      },
    ],
    created_at: '2026-12-02T09:31:00.000Z',
    ...overrides,
  };
}

const errorEnvelope = (
  status: number,
  code: string,
  correlationId: string,
  extra: Record<string, unknown> = {}
) => ({
  status,
  json: {
    error: {
      code,
      message: 'BACKEND_DIAGNOSTIC_SECRET_TEXT',
      ...extra,
    },
    meta: { correlation_id: correlationId },
  },
});

const listEnvelope = (
  items: ImportSummary[],
  total = items.length,
  correlationId = 'corr-list'
) => ({
  status: 200,
  json: {
    success: true,
    data: items,
    meta: { correlation_id: correlationId, total },
  },
});

const detailEnvelope = (
  imp: ImportSummary,
  revisions: ImportSummary[] = [imp],
  status = 200,
  correlationId = 'corr-detail'
) => ({
  status,
  json: {
    success: true,
    data: {
      import: imp,
      mapping: [],
      preview_rows: [],
      revisions,
    },
    meta: { correlation_id: correlationId },
  },
});

const rowsEnvelope = (
  rows: ImportRow[],
  total = rows.length,
  page = 1,
  limit = 50,
  correlationId = 'corr-rows'
) => ({
  status: 200,
  json: {
    success: true,
    data: rows,
    meta: { correlation_id: correlationId, total, page, limit },
  },
});

let bundleScript: string;
let tokenCss: string;

test.beforeAll(async () => {
  const globalsRaw = readFileSync(resolve('src/app/globals.css'), 'utf8');
  tokenCss = globalsRaw.replace(/@import[^;]+;/g, '');
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ImportsScreen } from './src/features/imports';
        const root = createRoot(document.getElementById('root'));
        root.render(<ImportsScreen />);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    tsconfig: resolve('tsconfig.json'),
  });
  bundleScript = bundle.outputFiles[0].text;
});

interface PageTracker {
  problems: string[];
  allowedStatuses: number[];
}

const trackers = new WeakMap<Page, PageTracker>();

async function mountScreen(page: Page, token = 'test-token') {
  await page.goto(`${ORIGIN}/`);
  await page.evaluate((t) => {
    localStorage.setItem('shipde_token', t);
    const origRevoke = URL.revokeObjectURL.bind(URL);
    (window as unknown as { __revokedUrls: string[] }).__revokedUrls = [];
    URL.revokeObjectURL = (url: string) => {
      (window as unknown as { __revokedUrls: string[] }).__revokedUrls.push(url);
      origRevoke(url);
    };
  }, token);
  await page.addScriptTag({ content: bundleScript });
}

test.beforeEach(async ({ page }) => {
  const tracker: PageTracker = { problems: [], allowedStatuses: [] };
  trackers.set(page, tracker);

  page.on('pageerror', (err) => tracker.problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
      tracker.problems.push(`console: ${msg.text()}`);
    }
  });
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith('blob:') && new URL(url).origin !== ORIGIN) {
      tracker.problems.push(`foreign: ${url}`);
    }
  });
  page.on('requestfailed', (req) => tracker.problems.push(`failed: ${req.url()}`));
  page.on('response', (res) => {
    if (res.status() >= 400 && !tracker.allowedStatuses.includes(res.status())) {
      tracker.problems.push(`HTTP ${res.status()}: ${res.url()}`);
    }
  });

  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>SCR-IMPORT-01</title><style>${tokenCss}</style></head><body><main id="root"></main></body></html>`,
    })
  );
});

test.afterEach(async ({ page }) => {
  expect(trackers.get(page)?.problems).toEqual([]);
});

test('AC-COM-04-10a: list with paging, empty state, 503 recovery, 403 forbidden, and 401 session expired', async ({
  page,
}) => {
  const offsets: string[] = [];
  const authHeaders: Array<string | undefined> = [];
  const page1Items = [
    makeSummary({
      id: '11111111-1111-4111-8111-111111111101',
      file_name: 'chi-nhanh-moi-nhat.csv',
      revision: 3,
      status: 'BLOCKED',
      total_rows: 12,
      valid_rows: 10,
      error_rows: 2,
      warning_rows: 0,
    }),
    makeSummary({
      id: '11111111-1111-4111-8111-111111111102',
      file_name: 'chi-nhanh-truoc.csv',
      revision: 2,
      status: 'STAGED',
      total_rows: 5,
      valid_rows: 5,
      error_rows: 0,
      warning_rows: 0,
    }),
  ];
  const page2Items = [
    makeSummary({
      id: '11111111-1111-4111-8111-111111111103',
      file_name: 'chi-nhanh-trang-2.csv',
      revision: 1,
      status: 'PROMOTED',
      total_rows: 8,
      valid_rows: 8,
      error_rows: 0,
      warning_rows: 0,
    }),
  ];

  await page.route(`${API_PREFIX}?*`, (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get('template_type')).toBe('branches');
    expect(url.searchParams.get('limit')).toBe('20');
    const offset = url.searchParams.get('offset') ?? '0';
    offsets.push(offset);
    authHeaders.push(route.request().headers()['authorization']);
    return route.fulfill(
      offset === '20' ? listEnvelope(page2Items, 25) : listEnvelope(page1Items, 25)
    );
  });

  await mountScreen(page);
  await expect(page.getByText('chi-nhanh-moi-nhat.csv')).toBeVisible();
  await expect(page.getByText('Bị chặn do lỗi')).toBeVisible();
  await expect(page.getByText('Sẵn sàng áp dụng')).toBeVisible();
  expect(authHeaders[0]).toBe('Bearer test-token');

  expect((await new AxeBuilder({ page }).include('#root').analyze()).violations).toEqual([]);

  await page.getByTestId('imports-list-next').click();
  await expect(page.getByText('chi-nhanh-trang-2.csv')).toBeVisible();
  await expect(page.getByText('Đã áp dụng')).toBeVisible();
  await page.getByTestId('imports-list-prev').click();
  await expect(page.getByText('chi-nhanh-moi-nhat.csv')).toBeVisible();
  expect(offsets).toEqual(['0', '20', '0']);

  // Empty state
  await page.unroute(`${API_PREFIX}?*`);
  await page.route(`${API_PREFIX}?*`, (route) => route.fulfill(listEnvelope([], 0)));
  await mountScreen(page);
  await expect(page.getByTestId('imports-list-empty')).toBeVisible();
  await expect(page.getByTestId('imports-list-empty')).toContainText('Tải tệp mẫu');

  // 503 error + retry recovery
  trackers.get(page)!.allowedStatuses.push(503, 403, 401);
  let listAttempts = 0;
  await page.unroute(`${API_PREFIX}?*`);
  await page.route(`${API_PREFIX}?*`, (route) => {
    listAttempts += 1;
    if (listAttempts === 1) {
      return route.fulfill(errorEnvelope(503, 'SERVICE_UNAVAILABLE', 'corr-list-503'));
    }
    return route.fulfill(listEnvelope(page1Items, 2));
  });
  await mountScreen(page);
  const errBox = page.getByTestId('imports-list-error');
  await expect(errBox).toBeVisible();
  await expect(errBox).toContainText('corr-list-503');
  await expect(errBox).toContainText('Không có dữ liệu nào bị thay đổi');
  await expect(errBox).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await errBox.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('chi-nhanh-moi-nhat.csv')).toBeVisible();

  // 403 forbidden dedicated state
  await page.unroute(`${API_PREFIX}?*`);
  await page.route(`${API_PREFIX}?*`, (route) =>
    route.fulfill(errorEnvelope(403, 'FORBIDDEN', 'corr-list-403'))
  );
  await mountScreen(page);
  const forbidden = page.getByTestId('imports-forbidden');
  await expect(forbidden).toBeVisible();
  await expect(forbidden).toContainText('iam:shop_config');
  await expect(forbidden).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await expect(forbidden.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await expect(page.getByTestId('upload-submit-button')).toBeDisabled();
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
  expect((await new AxeBuilder({ page }).include('#root').analyze()).violations).toEqual([]);

  // 401 session expired guidance with login link
  await page.unroute(`${API_PREFIX}?*`);
  await page.route(`${API_PREFIX}?*`, (route) =>
    route.fulfill(errorEnvelope(401, 'SESSION_EXPIRED', 'corr-list-401'))
  );
  await mountScreen(page);
  const unauth = page.getByTestId('imports-unauthorized');
  await expect(unauth).toBeVisible();
  await expect(unauth.getByRole('link', { name: /Đăng nhập lại/i })).toHaveAttribute(
    'href',
    '/login'
  );
  await expect(unauth).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
});

test('AC-COM-04-10b: authenticated template download succeeds and failure shows correlation id without success text', async ({
  page,
}) => {
  trackers.get(page)!.allowedStatuses.push(500);
  await page.route(`${API_PREFIX}?*`, (route) => route.fulfill(listEnvelope([], 0)));
  let templateCalls = 0;
  let capturedAuth: string | undefined;
  await page.route(`${API_PREFIX}/templates/branches?format=csv`, (route) => {
    templateCalls += 1;
    capturedAuth = route.request().headers()['authorization'];
    if (templateCalls === 1) {
      return route.fulfill({
        status: 200,
        contentType: 'text/csv; charset=utf-8',
        body: 'branch_code,branch_name\nBR-01,Chi nhanh 1\n',
      });
    }
    return route.fulfill(errorEnvelope(500, 'TEMPLATE_ERROR', 'corr-tpl-500'));
  });

  await mountScreen(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-template-button').click(),
  ]);
  expect(download.suggestedFilename()).toBe('branches-template.csv');
  expect(capturedAuth).toBe('Bearer test-token');
  await expect(page.getByTestId('template-download-status')).toContainText('branches-template.csv');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __revokedUrls: string[] }).__revokedUrls.length)
    )
    .toBeGreaterThan(0);

  // Failure path: must show correlation id and never show success message
  await page.getByTestId('download-template-button').click();
  await expect(page.getByTestId('template-download-error')).toContainText('corr-tpl-500');
  await expect(page.getByTestId('template-download-error')).not.toContainText(
    'BACKEND_DIAGNOSTIC_SECRET_TEXT'
  );
  await expect(page.getByTestId('template-download-status')).toHaveCount(0);
});

test('AC-COM-04-10c: upload 202, 200 duplicate, 400, 409, 503 retry with identical Idempotency-Key, pending lock, and late 403', async ({
  page,
}) => {
  trackers.get(page)!.allowedStatuses.push(400, 409, 503, 403);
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

test('AC-COM-04-10d: VALIDATING detail manually refreshes to BLOCKED, STAGED revision has plain note and no promote button', async ({
  page,
}) => {
  const impValidating = makeSummary({
    id: '11111111-1111-4111-8111-111111111301',
    file_name: 'chi-nhanh-rev2.csv',
    status: 'VALIDATING',
    revision: 2,
    total_rows: 0,
    valid_rows: 0,
    error_rows: 0,
    warning_rows: 0,
  });
  const impBlocked = makeSummary({
    ...impValidating,
    status: 'BLOCKED',
    total_rows: 15,
    valid_rows: 12,
    error_rows: 2,
    warning_rows: 1,
  });
  const impStaged = makeSummary({
    id: '11111111-1111-4111-8111-111111111300',
    file_name: 'chi-nhanh-rev1.csv',
    status: 'STAGED',
    revision: 1,
    total_rows: 10,
    valid_rows: 10,
    error_rows: 0,
    warning_rows: 0,
  });

  let detailCalls = 0;
  await page.route(`${API_PREFIX}?*`, (route) =>
    route.fulfill(listEnvelope([impValidating, impStaged], 2))
  );
  await page.route(`${API_PREFIX}/${impValidating.id}`, (route) => {
    detailCalls += 1;
    const current = detailCalls === 1 ? impValidating : impBlocked;
    return route.fulfill(detailEnvelope(current, [current, impStaged]));
  });
  await page.route(`${API_PREFIX}/${impStaged.id}`, (route) =>
    route.fulfill(detailEnvelope(impStaged, [impBlocked, impStaged]))
  );
  await page.route(`${API_PREFIX}/*/rows?*`, (route) => route.fulfill(rowsEnvelope([], 0, 1, 50)));

  await mountScreen(page);
  await page.getByTestId(`open-import-${impValidating.id}`).click();
  const detail = page.getByTestId('import-detail-panel');
  await expect(detail).toContainText('Đang kiểm tra');
  await expect(detail.getByTestId('import-file-hash')).toHaveAttribute(
    'aria-label',
    expect.stringContaining(FULL_HASH)
  );
  await expect(detail.getByTestId('import-file-hash')).toContainText('a1b2c3d4…9abcdef0');
  await expect(detail.getByRole('button', { name: /promote|áp dụng/i })).toHaveCount(0);

  // No automatic background polling
  await page.waitForTimeout(250);
  expect(detailCalls).toBe(1);

  // Manual refresh updates VALIDATING -> BLOCKED
  await detail.getByTestId('refresh-import-button').click();
  await expect(detail).toContainText('Bị chặn do lỗi');
  await expect(detail.getByTestId('import-blocked-notice')).toBeVisible();
  await expect(detail.getByTestId('count-total-rows')).toHaveText('15');
  await expect(detail.getByTestId('count-error-rows')).toHaveText('2');
  await expect(detail.getByRole('button', { name: /promote|áp dụng/i })).toHaveCount(0);

  // Switch to STAGED revision from revisions list
  await detail.getByTestId(`open-revision-${impStaged.id}`).click();
  await expect(detail).toContainText('Sẵn sàng áp dụng');
  await expect(detail.getByTestId('promotion-deferred-note')).toBeVisible();
  await expect(detail.getByRole('button', { name: /promote|áp dụng/i })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include('#root').analyze()).violations).toEqual([]);
});

test('AC-COM-04-10e: row results filter, paging, stale response dropped, and raw/normalized data never rendered', async ({
  page,
}) => {
  const impBlocked = makeSummary({
    id: '11111111-1111-4111-8111-111111111401',
    file_name: 'chi-nhanh-co-loi.csv',
    status: 'BLOCKED',
    revision: 5,
    total_rows: 60,
    valid_rows: 50,
    error_rows: 8,
    warning_rows: 2,
  });
  const errorRowPage1 = makeRow({
    id: '33333333-3333-4333-8333-333333333401',
    import_id: impBlocked.id,
    row_number: 2,
    status: 'ERROR',
    scope_identifier: 'BR-ERR-01',
    issues: [
      {
        field: 'branch_code',
        code: 'DUPLICATE_BRANCH_CODE',
        severity: 'BLOCKING',
        message: 'Mã chi nhánh bị trùng trong tệp',
      },
    ],
  });
  const errorRowPage2 = makeRow({
    id: '33333333-3333-4333-8333-333333333402',
    import_id: impBlocked.id,
    row_number: 51,
    status: 'ERROR',
    scope_identifier: 'BR-ERR-51',
    issues: [
      {
        field: 'city',
        code: 'REQUIRED',
        severity: 'BLOCKING',
        message: 'Thiếu tỉnh/thành phố',
      },
    ],
  });
  const warningRow = makeRow({
    id: '33333333-3333-4333-8333-333333333403',
    import_id: impBlocked.id,
    row_number: 7,
    status: 'WARNING',
    scope_identifier: 'BR-WARN-07',
    issues: [
      {
        field: 'contact_email',
        code: 'OPTIONAL_MISSING',
        severity: 'WARNING',
        message: 'Thiếu email liên hệ không bắt buộc',
      },
    ],
  });
  const validRow = makeRow({
    id: '33333333-3333-4333-8333-333333333404',
    import_id: impBlocked.id,
    row_number: 1,
    status: 'VALID',
    scope_identifier: 'BR-OK-01',
    issues: [],
  });

  let releaseSlowError: (() => void) | null = null;
  let errorFilterCalls = 0;

  await page.route(`${API_PREFIX}?*`, (route) => route.fulfill(listEnvelope([impBlocked], 1)));
  await page.route(`${API_PREFIX}/${impBlocked.id}`, (route) =>
    route.fulfill(detailEnvelope(impBlocked, [impBlocked]))
  );
  await page.route(`${API_PREFIX}/${impBlocked.id}/rows?*`, async (route) => {
    const url = new URL(route.request().url());
    const status = url.searchParams.get('status') ?? '';
    const pageNum = Number(url.searchParams.get('page') ?? '1');
    if (status === 'ERROR') {
      errorFilterCalls += 1;
      if (errorFilterCalls === 1) {
        await new Promise<void>((done) => {
          releaseSlowError = done;
        });
        return route.fulfill(rowsEnvelope([errorRowPage1], 60, 1, 50));
      }
      return route.fulfill(
        pageNum === 2
          ? rowsEnvelope([errorRowPage2], 60, 2, 50)
          : rowsEnvelope([errorRowPage1], 60, 1, 50)
      );
    }
    if (status === 'WARNING') {
      return route.fulfill(rowsEnvelope([warningRow], 1, 1, 50));
    }
    if (status === 'VALID') {
      return route.fulfill(rowsEnvelope([validRow], 1, 1, 50));
    }
    return route.fulfill(rowsEnvelope([validRow, errorRowPage1, warningRow], 3, 1, 50));
  });

  await mountScreen(page);
  await page.getByTestId(`open-import-${impBlocked.id}`).click();
  const rowsTable = page.getByTestId('import-rows-table');
  await expect(rowsTable).toContainText('BR-ERR-01');
  await expect(rowsTable).toContainText('DUPLICATE_BRANCH_CODE');
  await expect(rowsTable).toContainText('branch_code');
  await expect(rowsTable).toContainText('Chặn áp dụng');
  await expect(rowsTable).toContainText('Mã chi nhánh bị trùng trong tệp');

  // Raw / normalized data PII must never appear anywhere in DOM
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toContain(SECRET_RAW_PHONE);
  expect(bodyText).not.toContain(SECRET_RAW_ADDRESS);

  // Stale response test: click ERROR (held slow), immediately click WARNING (fast), then release slow ERROR
  await page.getByRole('tab', { name: 'Lỗi' }).click();
  await page.getByRole('tab', { name: 'Cảnh báo' }).click();
  await expect(rowsTable).toContainText('BR-WARN-07');
  await expect(rowsTable).not.toContainText('BR-ERR-01');
  releaseSlowError!();
  await page.waitForTimeout(120);
  await expect(rowsTable).toContainText('BR-WARN-07');
  await expect(rowsTable).not.toContainText('BR-ERR-01');

  // Filter by ERROR and page 1 -> 2 -> 1
  await page.getByRole('tab', { name: 'Lỗi' }).click();
  await expect(rowsTable).toContainText('BR-ERR-01');
  await page.getByTestId('import-rows-next').click();
  await expect(rowsTable).toContainText('BR-ERR-51');
  await expect(rowsTable).toContainText('Thiếu tỉnh/thành phố');
  await page.getByTestId('import-rows-prev').click();
  await expect(rowsTable).toContainText('BR-ERR-01');

  // Filter by VALID and All
  await page.getByRole('tab', { name: 'Hợp lệ' }).click();
  await expect(rowsTable).toContainText('BR-OK-01');
  await page.getByRole('tab', { name: 'Tất cả' }).click();
  await expect(rowsTable).toContainText('BR-WARN-07');
});
