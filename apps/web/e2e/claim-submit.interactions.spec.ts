import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Locator, type Page, type Route } from '@playwright/test';

// FEAT-CLM-03 Slice B: the real claim case screen, AuthProvider and fetch decoding run in
// Chromium; only HTTP answers are stubbed through page.route (no app server or database).
const ORIGIN = 'http://claim-case.test';
const CLAIM = '11111111-1111-4111-8111-111111111111';
const SUBMIT = `${ORIGIN}/api/v1/claims/${CLAIM}/submit`;
const SECRET = 'internal detail: relation claim_submissions on db-host-7';
const TITLE = 'Xác nhận gửi khiếu nại';

test('claim file deletion is confirmed and uses only the current claim endpoint', async ({
  page,
}) => {
  const path = `${ORIGIN}/api/v1/claims/${CLAIM}/attachments`;
  const id = 'bfe6a86c-ce0f-4d93-bd15-d891e6c7b689';
  let deletes = 0;
  let listReads = 0;
  const item = {
    id,
    merchant_id: 'm1',
    file_name: 'anh-kien-hang.png',
    file_size: 68,
    mime_type: 'image/png',
    checksum_sha256: 'a'.repeat(64),
    storage_key: 'fixture-storage',
    entity_type: 'CLAIM',
    entity_id: CLAIM,
    branch_id: null,
    warehouse_id: null,
    uploaded_by: 'u1',
    status: 'ACTIVE',
    retention_days: null,
    expires_at: null,
    metadata: { scan_status: 'PENDING' },
    created_at: '2026-12-04T03:15:00.000Z',
    updated_at: '2026-12-04T03:15:00.000Z',
  };
  await page.route(`${path}?page=1&page_size=10`, (route) => {
    listReads += 1;
    const data = deletes < 2 ? [item] : [];
    return route.fulfill({
      json: {
        success: true,
        data,
        meta: { correlation_id: 'fixture-list', total: data.length, page: 1, page_size: 10 },
      },
    });
  });
  await page.route(`${path}/${id}`, (route) => {
    expect(route.request().method()).toBe('DELETE');
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    expect(route.request().postDataJSON()).toEqual({ confirm: true });
    deletes += 1;
    return route.fulfill({
      json: {
        success: true,
        data: { id: deletes === 1 ? CLAIM : id, status: 'DELETED' },
        meta: { correlation_id: 'fixture-delete' },
      },
    });
  });
  await mount(page, []);
  const section = page.getByRole('region', { name: 'Tệp đính kèm khiếu nại' });
  const trigger = section.getByRole('button', { name: 'Xóa tệp anh-kien-hang.png' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Xác nhận xóa 1 tệp bằng chứng' });
  await expect(dialog).toContainText('Xóa 1 tệp đính kèm khiếu nại');
  await expect(dialog).toContainText(item.file_name);
  await dialog.getByRole('button', { name: 'Hủy', exact: true }).click();
  await expect(trigger).toBeFocused();
  expect(deletes).toBe(0);
  await trigger.click();
  await dialog.getByTestId('evidence-delete-confirm').click();
  await expect(section.getByRole('alert')).toContainText('Chưa xác nhận được kết quả xóa');
  await expect(trigger).toBeVisible();
  expect(listReads).toBe(2);
  expect(deletes).toBe(1);
  await trigger.click();
  await dialog.getByTestId('evidence-delete-confirm').click();
  await expect(
    section.getByRole('status').filter({ hasText: 'Đã xóa tệp đính kèm' })
  ).toBeVisible();
  await expect(section.getByText('Chưa có tệp đính kèm.')).toBeVisible();
  expect(listReads).toBe(3);
  expect(deletes).toBe(2);
});

test('claim upload retries the frozen request and refreshes the claim files', async ({ page }) => {
  const path = `${ORIGIN}/api/v1/claims/${CLAIM}/attachments`;
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA8YAAAAASUVORK5CYII=',
    'base64'
  );
  const file = {
    id: 'bfe6a86c-ce0f-4d93-bd15-d891e6c7b689',
    merchant_id: 'm1',
    file_name: 'anh-kien-hang.png',
    file_size: bytes.length,
    mime_type: 'image/png',
    checksum_sha256: createHash('sha256').update(bytes).digest('hex'),
    storage_key: 'private-fixture-should-not-be-visible',
    entity_type: 'CLAIM',
    entity_id: CLAIM,
    branch_id: null,
    warehouse_id: null,
    uploaded_by: 'u1',
    status: 'ACTIVE',
    retention_days: null,
    expires_at: null,
    metadata: { scan_status: 'CLEAN' },
    created_at: '2026-12-04T03:15:00.000Z',
    updated_at: '2026-12-04T03:15:00.000Z',
  };
  let listReads = 0;
  const posts: { body: string | null; key: string | undefined }[] = [];
  await page.route(`${path}?page=1&page_size=10`, (route) => {
    listReads += 1;
    const data = posts.length ? [file] : [];
    return route.fulfill({
      json: {
        success: true,
        data,
        meta: { correlation_id: 'fixture-list', total: data.length, page: 1, page_size: 10 },
      },
    });
  });
  await page.route(`${ORIGIN}/api/v1/attachments/upload`, (route) => {
    const req = route.request();
    expect(req.headers().authorization).toBe('Bearer session-token');
    expect(req.postDataJSON()).toMatchObject({
      entity_type: 'CLAIM',
      entity_id: CLAIM,
      content_base64: bytes.toString('base64'),
    });
    posts.push({ body: req.postData(), key: req.headers()['idempotency-key'] });
    if (posts.length === 1) return route.fulfill(failure(503, 'SERVICE_UNAVAILABLE'));
    return route.fulfill({
      status: 201,
      json: { success: true, data: file, meta: { correlation_id: 'claim-uploaded' } },
    });
  });
  await mount(page, []);
  const section = page.getByRole('region', { name: 'Tệp đính kèm khiếu nại' });
  const input = section.getByLabel('Ảnh đính kèm (PNG, JPEG, WebP)');
  await input.setInputFiles({ name: file.file_name, mimeType: file.mime_type, buffer: bytes });
  await section.getByRole('button', { name: 'Tải ảnh lên' }).click();
  await expect(section.getByRole('alert')).toContainText('Chưa rõ ảnh đã được lưu');
  await expect(input).toBeDisabled();
  await section.getByRole('button', { name: 'Gửi lại đúng ảnh này' }).click();
  await expect(section.getByRole('status')).toContainText('Đã lưu ảnh');
  await expect(section.getByRole('button', { name: `Tải tệp ${file.file_name}` })).toBeVisible();
  expect(posts).toHaveLength(2);
  expect(posts[0].key).toBeTruthy();
  expect(posts[1]).toEqual(posts[0]);
  expect(listReads).toBe(2);
});

test('claim file pagination retries the requested page with focus inside the section', async ({
  page,
}) => {
  const path = `${ORIGIN}/api/v1/claims/${CLAIM}/attachments`;
  const responses: number[] = [];
  let nextAttempts = 0;
  await page.route(`${path}?*`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const number = Number(params.get('page'));
    expect(params.get('page_size')).toBe('10');
    responses.push(number);
    if (number === 2 && ++nextAttempts === 1) return route.fulfill(failure(503, 'UNAVAILABLE'));
    return route.fulfill({
      json: {
        success: true,
        data: [],
        meta: { correlation_id: 'fixture-paging', total: 11, page: number, page_size: 10 },
      },
    });
  });
  await mount(page, []);
  const section = page.getByRole('region', { name: 'Tệp đính kèm khiếu nại' });
  const next = section.getByRole('button', { name: 'Trang sau' });
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(section.getByRole('heading')).toBeFocused();
  await expect(section.getByRole('alert')).toContainText('corr-UNAVAILABLE');
  await section.getByRole('button', { name: 'Thử tải lại danh sách tệp' }).click();
  await expect(section.getByText('Trang 2')).toBeVisible();
  await expect(next).toBeDisabled();
  await section.getByRole('button', { name: 'Trang trước' }).click();
  await expect(section.getByText('Trang 1')).toBeVisible();
  expect(responses).toEqual([1, 2, 2, 1]);
});

test('claim files list and download only scoped, cleared attachments', async ({ page }) => {
  const path = `${ORIGIN}/api/v1/claims/${CLAIM}/attachments`;
  const id = 'bfe6a86c-ce0f-4d93-bd15-d891e6c7b689';
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA8YAAAAASUVORK5CYII=',
    'base64'
  );
  const checksum = createHash('sha256').update(bytes).digest('hex');
  const item = {
    id,
    merchant_id: 'm1',
    file_name: 'anh-kien-hang.png',
    file_size: bytes.length,
    mime_type: 'image/png',
    checksum_sha256: checksum,
    storage_key: 'private-fixture-should-not-be-visible',
    entity_type: 'CLAIM',
    entity_id: CLAIM,
    branch_id: null,
    warehouse_id: null,
    uploaded_by: 'u1',
    status: 'ACTIVE',
    retention_days: null,
    expires_at: null,
    metadata: { scan_status: 'CLEAN' },
    created_at: '2026-12-04T03:15:00.000Z',
    updated_at: '2026-12-04T03:15:00.000Z',
  };
  let listReads = 0;
  await page.route(`${path}?page=1&page_size=10`, (route) => {
    listReads += 1;
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    return route.fulfill({
      json: {
        success: true,
        data: [
          item,
          {
            ...item,
            id: 'ef472f3c-4deb-43b6-8cf4-4522e9d4fd24',
            file_name: 'dang-kiem-tra.png',
            metadata: { scan_status: 'PENDING' },
          },
        ],
        meta: { correlation_id: 'fixture-list', total: 2, page: 1, page_size: 10 },
      },
    });
  });
  await page.route(`${path}/${id}/download`, (route) => {
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    return route.fulfill({
      contentType: 'image/png',
      headers: { 'content-disposition': 'attachment; filename="anh-kien-hang.png"' },
      body: bytes,
    });
  });
  await mount(page, []);
  const section = page.getByRole('region', { name: 'Tệp đính kèm khiếu nại' });
  await expect(section.getByText('anh-kien-hang.png', { exact: true })).toBeVisible();
  await expect(section.getByText('Chưa được phép tải')).toBeVisible();
  await expect(section.getByText(item.storage_key)).toHaveCount(0);
  const download = section.getByRole('button', { name: 'Tải tệp anh-kien-hang.png' });
  await download.focus();
  const saved = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  expect((await saved).suggestedFilename()).toBe(item.file_name);
  expect(listReads).toBe(1);
  await page.evaluate(() => {
    localStorage.removeItem('shipde_token');
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'shipde_token',
        oldValue: 'session-token',
        newValue: null,
      })
    );
  });
  await expect(section.getByText('Phiên làm việc đã thay đổi.')).toBeVisible();
  await expect(section.getByText(item.file_name)).toHaveCount(0);
});

const submitted = (replayed = false, correlation = 'corr-200') => ({
  status: 200,
  json: {
    data: {
      submission_id: '22222222-2222-4222-8222-222222222222',
      claim_id: CLAIM,
      claim_status: 'SUBMITTED',
      mode: 'CONFIRMED',
      carrier_status: 'MANUAL_REQUIRED',
      submitted_by: '33333333-3333-4333-8333-333333333333',
      submitted_at: '2026-12-04T03:15:00.000Z',
    },
    meta: { correlation_id: correlation, replayed },
  },
});
const failure = (status: number, code: string) => ({
  status,
  json: {
    error: { code, message: SECRET, retryable: status >= 500, next_action: 'LOGIN' },
    meta: { correlation_id: `corr-${code}` },
  },
});

let script: string;
const problems = new WeakMap<Page, string[]>();

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ClaimCaseScreen } from './src/features/claim-submit/ClaimCaseScreen';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountClaim = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><ClaimCaseScreen claimId="${CLAIM}" /></AuthProvider>);`,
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
  script = bundle.outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  const list: string[] = [];
  problems.set(page, list);
  page.on('pageerror', (e) => list.push(`pageerror: ${e.message}`));
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) list.push(`foreign: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Khiếu nại</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kế toán' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
});

type Answer = (route: Route) => unknown;
/** Answers each submit POST in turn; records body and headers of every request. */
async function mount(page: Page, answers: Answer[]) {
  const requests: { body: string | null; key: string | undefined; auth: string | undefined }[] = [];
  await page.route(SUBMIT, async (route) => {
    const request = route.request();
    requests.push({
      body: request.postData(),
      key: request.headers()['idempotency-key'],
      auth: request.headers().authorization,
    });
    const reply = await answers.shift()?.(route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountClaim: () => void }).mountClaim());
  return requests;
}

async function expectTechnicalReference(panel: Locator, code: string | RegExp) {
  const reference = panel.getByText(code, { exact: true });
  const details = panel.getByText('Chi tiết kỹ thuật', { exact: true });
  await expect(reference).toHaveCount(1);
  await expect(reference).toBeHidden();
  await details.click();
  await expect(reference).toBeVisible();
  await details.click();
  await expect(reference).toBeHidden();
}

async function confirm(page: Page) {
  await page.getByRole('button', { name: 'Gửi khiếu nại', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: TITLE });
  await dialog.getByLabel(/Tôi đã kiểm tra bằng chứng/).check();
  await dialog.getByRole('button', { name: 'Xác nhận gửi', exact: true }).click();
  return dialog;
}

test('AC-CLM-03-08: cancel sends nothing; confirm needs the attestation, then one exact POST', async ({
  page,
}) => {
  const requests = await mount(page, [() => submitted()]);
  await expect(
    page.getByText(/Khi xác nhận, Ship Dễ ghi nhận khiếu nại là đã gửi đúng một lần/)
  ).toBeVisible();
  await page.getByRole('button', { name: 'Gửi khiếu nại', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: TITLE });
  await expectTechnicalReference(dialog, CLAIM);
  await expect(dialog).toContainText('Ship Dễ không gửi gì cho hãng vận chuyển');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await dialog.getByRole('button', { name: 'Huỷ' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Gửi khiếu nại', exact: true }).click();
  await dialog.getByRole('button', { name: 'Xác nhận gửi', exact: true }).click({ force: true });
  await expect(dialog.getByRole('alert')).toContainText('Hãy xác nhận');
  expect(requests).toHaveLength(0);
  await dialog.getByLabel(/Tôi đã kiểm tra bằng chứng/).check();
  await dialog.getByRole('button', { name: 'Xác nhận gửi', exact: true }).click();
  await expect(page.getByTestId('claim-submit-submitted')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].body).toBe('{"confirm":true}');
  expect(requests[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(requests[0].auth).toBe('Bearer session-token');
});

test('AC-CLM-03-09: pending shows a busy confirm and a second press sends nothing', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const requests = await mount(page, [async () => (await held, submitted())]);
  const dialog = await confirm(page);
  const busy = dialog.getByRole('button', { name: 'Đang gửi…' });
  await expect(busy).toHaveAttribute('aria-disabled', 'true');
  await busy.click({ force: true });
  await busy.press('Enter');
  release();
  await expect(page.getByTestId('claim-submit-submitted')).toBeVisible();
  expect(requests).toHaveLength(1);
});

test('390px: a single page title and a collapsed claim reference in confirmation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests = await mount(page, []);
  await expect(page.getByRole('heading', { level: 1, name: 'Khiếu nại' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
  await expect(page.getByText(CLAIM, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Gửi khiếu nại', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: TITLE });
  await expectTechnicalReference(dialog, CLAIM);
  await expect(dialog.getByRole('button', { name: 'Xác nhận gửi', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true'
  );
  await dialog.getByRole('button', { name: 'Huỷ' }).click();
  await expect(dialog).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('AC-CLM-03-10: submitted for manual filing with Vietnam time; a replay says so', async ({
  page,
}) => {
  await mount(page, [() => submitted(true, 'corr-replay')]);
  await confirm(page);
  const done = page.getByTestId('claim-submit-submitted');
  await expect(done).toHaveAttribute('role', 'status');
  await expect(done).toContainText('10:15 04/12/2026');
  await expect(done).toContainText(
    'Ship Dễ chưa gửi gì cho hãng vận chuyển. Hãy nộp khiếu nại này cho hãng theo cách thủ công.'
  );
  await expect(done).toContainText('lần gửi trước');
  await expect(done.getByText('Đã ghi nhận khiếu nại là đã gửi', { exact: true })).toHaveAttribute(
    'data-tone',
    'ok'
  );
  await expectTechnicalReference(done, 'corr-replay');
  await expect(page.getByRole('button', { name: 'Gửi khiếu nại', exact: true })).toHaveCount(0);
});

for (const [code, testId, text] of [
  ['CLAIM_ALREADY_SUBMITTED', 'claim-submit-already', 'đã được gửi'],
  ['INVALID_STATE_TRANSITION', 'claim-submit-already', 'đã được gửi'],
  [
    'CLAIM_DEADLINE_PASSED',
    'claim-submit-expired',
    'Hạn khiếu nại với hãng đã qua nên Ship Dễ không ghi nhận lần gửi này.',
  ],
  ['CLAIM_INCOMPLETE', 'claim-submit-incomplete', 'số tiền'],
] as const) {
  test(`AC-CLM-03-11/12: 409 ${code} settles with no action`, async ({ page }) => {
    await mount(page, [() => failure(409, code)]);
    await confirm(page);
    const alert = page.getByTestId(testId);
    await expect(alert).toContainText(text);
    await expectTechnicalReference(alert, `corr-${code}`);
    await expect(page.getByText(SECRET)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Gửi khiếu nại|Thử lại/ })).toHaveCount(0);
  });
}

for (const [status, testId, title] of [
  [403, 'claim-submit-forbidden', 'Bạn không có quyền gửi khiếu nại này'],
  [404, 'claim-submit-not-found', 'Không tìm thấy khiếu nại'],
] as const) {
  test(`AC-CLM-03-13: ${status} locks the section with its lookup code`, async ({ page }) => {
    await mount(page, [() => failure(status, `E${status}`)]);
    await confirm(page);
    const outcome = page.getByTestId(testId);
    await expect(outcome.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expectTechnicalReference(outcome, `corr-E${status}`);
    await expect(page.getByRole('button', { name: /Gửi khiếu nại|Thử lại/ })).toHaveCount(0);
  });
}

test('AC-CLM-03-14: a 401 signs out and shows sign-in with its lookup code', async ({ page }) => {
  await mount(page, [() => failure(401, 'SESSION_INVALID')]);
  await confirm(page);
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toContainText('Bạn cần đăng nhập lại');
  await expectTechnicalReference(signedOut, 'corr-SESSION_INVALID');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('AC-CLM-03-14: an answer for a session another tab replaced never signs out', async ({
  page,
}) => {
  await mount(page, [
    async () => {
      await page.evaluate(() => localStorage.setItem('shipde_token', 'other-token'));
      return failure(401, 'SESSION_INVALID');
    },
  ]);
  await confirm(page);
  await expect(page.getByTestId('claim-submit-replaced')).toContainText('Tải lại trang');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('other-token');
});

test('AC-CLM-03-15: 503, then a network error, then retry with the same key settles', async ({
  page,
}) => {
  const requests = await mount(page, [
    () => failure(503, 'SERVICE_UNAVAILABLE'),
    (route) => route.abort('failed'),
    () => submitted(true, 'corr-retry'),
  ]);
  await confirm(page);
  const unknown = page.getByTestId('claim-submit-unknown');
  await expect(unknown).toContainText('Chưa rõ kết quả');
  await expectTechnicalReference(unknown, 'corr-SERVICE_UNAVAILABLE');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expectTechnicalReference(unknown, /^[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expectTechnicalReference(page.getByTestId('claim-submit-submitted'), 'corr-retry');
  expect(requests).toHaveLength(3);
  expect(new Set(requests.map((r) => r.key)).size).toBe(1);
  expect(requests.every((r) => r.body === '{"confirm":true}')).toBe(true);
});
