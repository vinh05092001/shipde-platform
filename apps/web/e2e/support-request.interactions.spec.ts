import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  buildSupportBundle,
  CREATE,
  created,
  DESCRIPTION,
  failure,
  ORIGIN,
  OTHER,
  reply,
  SERVER_TEXT,
  SUBJECT,
  TICKET,
  ticket,
} from './support-request-fixtures';

// FEAT-SUP-01 Slice B1. Stubbed transport only: these tests prove how SCR-SUP-02/03 use the A1
// create and detail contracts. Tenant scope, RBAC and replay are covered by the API Supertests.
let script: string;
test.beforeAll(async () => {
  script = await buildSupportBundle();
});

type Sent = { key: string; body: unknown };
type Handler = (route: Route) => Promise<void>;
const problems = new WeakMap<Page, string[]>();
const allowed = new WeakMap<Page, number[]>();
let createHandler: Handler;
let detailHandler: Handler;
let sent: Sent[];
let reads: string[];

test.beforeEach(async ({ page }) => {
  const seen: string[] = [];
  problems.set(page, seen);
  allowed.set(page, []);
  sent = [];
  reads = [];
  createHandler = (route) => created(route);
  detailHandler = (route) => reply(route, 200, ticket());
  page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      seen.push(`console.error: ${message.text()}`);
    }
  });
  page.on('request', (request) => {
    if (new URL(request.url()).origin !== ORIGIN) seen.push(`unexpected: ${request.url()}`);
  });
  page.on('response', (response) => {
    const status = response.status();
    if (status >= 400 && !allowed.get(page)!.includes(status)) {
      seen.push(`HTTP ${status}: ${new URL(response.url()).pathname}`);
    }
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === CREATE && request.method() === 'POST') {
      sent.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      return createHandler(route);
    }
    if (path.startsWith(`${CREATE}/`) && request.method() === 'GET') {
      reads.push(path.slice(CREATE.length + 1));
      return detailHandler(route);
    }
    seen.push(`no fixture: ${request.method()} ${path}`);
    return reply(route, 404, failure('NONE'));
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.x`);
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u', role: 'OWNER', full_name: 'A' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm', name: 'Shop mẫu' }));
  });
  await page.addScriptTag({ content: script });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const allow = (page: Page, ...statuses: number[]) => allowed.get(page)!.push(...statuses);
const hold = () => {
  let release!: (respond: Handler) => void;
  const answer = new Promise<Handler>((done) => (release = done));
  createHandler = async (route) => (await answer)(route);
  return (respond: Handler) => release(respond);
};
const openNew = async (page: Page) => {
  await page.evaluate(() => (window as unknown as { renderNew: () => void }).renderNew());
  await expect(page.getByRole('heading', { name: 'Gửi yêu cầu hỗ trợ' })).toBeVisible();
};
async function fillAndSubmit(page: Page) {
  await page.getByLabel('Tiêu đề *').fill(`  ${SUBJECT}  `);
  await page.getByLabel('Mô tả *').fill(DESCRIPTION);
  await page.getByTestId('support-submit').click();
}

test('creates once, ignores Enter while pending and opens the ticket from the API', async ({
  page,
}) => {
  await openNew(page);
  expect((await new AxeBuilder({ page }).include('form').analyze()).violations).toEqual([]);
  await page.getByTestId('support-submit').click();
  await expect(page.getByTestId('support-validation-summary')).toContainText('Có 2 trường');
  await expect(page.getByLabel('Tiêu đề *')).toBeFocused();
  await page.getByLabel('Tiêu đề *').fill('Lỗi');
  await page.getByLabel('Mô tả *').fill(DESCRIPTION);
  await page.getByTestId('support-submit').click();
  await expect(page.getByText('Tiêu đề phải từ 5 đến 200 ký tự.').first()).toBeVisible();
  await expect(page.getByTestId('support-validation-summary')).toContainText('Có 1 trường');
  expect(sent).toHaveLength(0);
  const release = hold();
  await fillAndSubmit(page);
  await expect(page.getByTestId('support-submit')).toHaveText('Đang gửi yêu cầu…');
  await expect(page.getByLabel('Tiêu đề *')).toHaveAttribute('readonly', '');
  await page.getByLabel('Tiêu đề *').press('Enter');
  await page.getByTestId('support-submit').click({ force: true });
  expect(sent).toHaveLength(1);
  expect(sent[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(sent[0].body).toEqual({ subject: SUBJECT, description: DESCRIPTION });
  await expect(page.getByTestId('support-created')).toHaveCount(0);
  release((route) => created(route));
  await expect(page.getByTestId('support-created')).toContainText('corr-created');
  const detail = page.getByTestId('support-detail');
  await expect(detail.getByRole('heading', { name: SUBJECT })).toBeFocused();
  await expect(detail).toContainText('Mới tiếp nhận');
  await expect(detail).toContainText(TICKET);
  await expect(detail).toContainText(DESCRIPTION);
  await expect(detail).toContainText('Không gắn với đơn hay chứng từ');
  await expect(detail).toContainText('02/12/2026');
  await expect(detail).toContainText('10:04');
  expect(new URL(page.url()).pathname).toBe(`/support/${TICKET}`);
  expect(reads).toEqual([TICKET]);
  expect(sent).toHaveLength(1);
});

test('a lost or malformed answer locks the text and retries the same command', async ({ page }) => {
  allow(page, 503);
  const answers: Handler[] = [
    (route) => route.abort('connectionreset'),
    (route) => reply(route, 503, '<html>', { 'x-correlation-id': 'corr-hdr-503' }),
    (route) => reply(route, 201, { data: { id: 'SUP-1' } }),
    (route) => reply(route, 200, { data: { id: TICKET } }),
    (route) => created(route),
  ];
  createHandler = (route) => answers.shift()!(route);
  await openNew(page);
  await fillAndSubmit(page);
  const problem = page.getByTestId('support-create-unavailable');
  await expect(problem).toContainText(/Mã tra cứu: web-[0-9a-f]{32}/);
  await expect(page.getByLabel('Mô tả *')).toHaveAttribute('readonly', '');
  await expect(page.getByLabel('Mô tả *')).toHaveValue(DESCRIPTION);
  await expect(page.getByTestId('support-submit')).toBeDisabled();
  for (const lookup of ['corr-hdr-503', /web-[0-9a-f]{32}/, /web-[0-9a-f]{32}/]) {
    await page.getByRole('button', { name: 'Thử lại' }).click();
    await expect(problem).toContainText(lookup);
  }
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-created')).toBeVisible();
  expect(sent).toHaveLength(5);
  expect(new Set(sent.map((entry) => entry.key)).size).toBe(1);
  expect(sent.every((entry) => JSON.stringify(entry.body) === JSON.stringify(sent[0].body))).toBe(
    true
  );
});

test('400 and 409 settle with a new key each time; a 403 then locks the form', async ({ page }) => {
  allow(page, 400, 403, 409);
  const cases: [number, string, string][] = [
    [400, 'VALIDATION_ERROR', 'support-create-rejected'],
    [409, 'IDEMPOTENCY_CONFLICT', 'support-create-conflict'],
  ];
  await openNew(page);
  await page.getByLabel('Tiêu đề *').fill(SUBJECT);
  await page.getByLabel('Mô tả *').fill(DESCRIPTION);
  for (const [status, code, testId] of cases) {
    createHandler = (route) => reply(route, status, failure(code));
    await page.getByTestId('support-submit').click();
    await expect(page.getByTestId(testId)).toContainText(`corr-${code}`);
    await expect(page.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
    await expect(page.getByLabel('Tiêu đề *')).not.toHaveAttribute('readonly', '');
  }
  createHandler = (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await page.getByLabel('Tiêu đề *').press('Enter');
  const denied = page.getByTestId('support-create-forbidden');
  await expect(denied).toContainText('support:request_create');
  await expect(denied).toContainText('corr-FORBIDDEN_PERMISSION_REQUIRED');
  await expect(page.getByTestId('support-submit')).toBeDisabled();
  await expect(page.getByLabel('Tiêu đề *')).toHaveValue(SUBJECT);
  await page.getByLabel('Tiêu đề *').press('Enter');
  expect(sent).toHaveLength(3);
  expect(new Set(sent.map((entry) => entry.key)).size).toBe(3);
});

test('a 401 signs the user out and keeps the text on a locked form', async ({ page }) => {
  allow(page, 401);
  createHandler = (route) => reply(route, 401, '');
  await openNew(page);
  await fillAndSubmit(page);
  await expect(page.getByTestId('support-signed-out')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Đăng nhập' })).toHaveAttribute('href', '/');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.getByLabel('Mô tả *')).toHaveValue(DESCRIPTION);
  await expect(page.getByTestId('support-submit')).toBeDisabled();
});

test('ending the session aborts the pending create and drops its late answer', async ({ page }) => {
  const release = hold();
  await openNew(page);
  await fillAndSubmit(page);
  await expect(page.getByTestId('support-submit')).toHaveText('Đang gửi yêu cầu…');
  const aborted = page.waitForEvent('requestfailed', (r) => r.url().endsWith(CREATE));
  await page.evaluate(() => (window as unknown as { endSession: () => void }).endSession());
  await aborted;
  release((route) => created(route).catch(() => undefined));
  await expect(page.getByTestId('support-signed-out')).toBeVisible();
  await expect(page.getByTestId('support-created')).toHaveCount(0);
  expect(reads).toEqual([]);
});

test('the ticket page shows missing, forbidden, wrong and recovered reads', async ({ page }) => {
  allow(page, 403, 404, 503);
  const render = (id: string) =>
    page.evaluate((value) => {
      (window as unknown as { renderDetail: (id: string) => void }).renderDetail(value);
    }, id);
  detailHandler = (route) => reply(route, 404, failure('RESOURCE_NOT_FOUND'));
  await render('not-a-ticket');
  await expect(page.getByTestId('support-read-not_found')).toContainText('không tồn tại');
  await render(OTHER);
  await expect(page.getByTestId('support-read-not_found')).toContainText('corr-RESOURCE');
  await expect(page.getByRole('link', { name: 'Tạo yêu cầu hỗ trợ mới' })).toHaveAttribute(
    'href',
    '/support/new'
  );
  detailHandler = (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await render(TICKET);
  await expect(page.getByTestId('support-read-forbidden')).toContainText('không có quyền');
  const answers: Handler[] = [
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    (route) => reply(route, 200, ticket({ id: OTHER })),
    (route) => reply(route, 200, ticket({ status: 'RESOLVED' })),
  ];
  detailHandler = (route) => answers.shift()!(route);
  await render(`${TICKET}`.toUpperCase());
  await expect(page.getByTestId('support-read-unavailable')).toContainText('corr-SERVICE');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-read-unavailable')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-detail')).toContainText('Đã giải quyết');
  expect((await new AxeBuilder({ page }).include('article').analyze()).violations).toEqual([]);
  expect(reads).toHaveLength(6);
});
