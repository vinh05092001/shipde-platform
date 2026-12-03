import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import {
  buildSupportBundle,
  CREATE,
  created,
  DESCRIPTION,
  failure,
  OTHER,
  reply,
  SERVER_TEXT,
  stubSupportPage,
  SUBJECT,
  TICKET,
  ticket,
  type Handler,
  type SupportHarness,
} from './support-request-fixtures';

// FEAT-SUP-01 Slice B1. Stubbed transport only: these tests prove how SCR-SUP-02/03 use the A1
// create and detail contracts. Tenant scope, RBAC and replay are covered by the API Supertests.
let script: string;
test.beforeAll(async () => {
  script = await buildSupportBundle();
});

let h: SupportHarness;
test.beforeEach(async ({ page }) => {
  h = await stubSupportPage(page, script);
});

test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const allow = (...statuses: number[]) => h.allowed.push(...statuses);
const hold = () => {
  let release!: (respond: Handler) => void;
  const answer = new Promise<Handler>((done) => (release = done));
  h.create = async (route) => (await answer)(route);
  return (respond: Handler) => release(respond);
};
const openNew = async (page: Page) => {
  await page.evaluate(() => (window as unknown as { renderNew: () => void }).renderNew());
  await expect(page.getByRole('heading', { name: 'Gửi yêu cầu hỗ trợ' })).toBeVisible();
};
const shellNav = (page: Page) => page.getByRole('navigation', { name: 'Điều hướng chính' });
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
  expect(h.sent).toHaveLength(0);
  const release = hold();
  await fillAndSubmit(page);
  await expect(page.getByTestId('support-submit')).toHaveText('Đang gửi yêu cầu…');
  await expect(page.getByLabel('Tiêu đề *')).toHaveAttribute('readonly', '');
  await page.getByLabel('Tiêu đề *').press('Enter');
  await page.getByTestId('support-submit').click({ force: true });
  expect(h.sent).toHaveLength(1);
  expect(h.sent[0].key).toMatch(/^[0-9a-f]{32}$/);
  // FEAT-COM-08 D8: the create also names the form's draft, which the API discards with it.
  const { draft_version, draft_writer, draft_create_id, ...text } = h.sent[0].body as Record<
    string,
    unknown
  >;
  expect(text).toEqual({ subject: SUBJECT, description: DESCRIPTION });
  expect(draft_writer).toMatch(/^[0-9a-f-]{36}$/);
  // D8 round 9: the create's own id, which the tombstone it writes names.
  expect(draft_create_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(draft_create_id).not.toBe(draft_writer);
  expect(draft_version === null || Number.isSafeInteger(draft_version)).toBe(true);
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
  expect(h.reads).toEqual([TICKET]);
  expect(h.sent).toHaveLength(1);
});

test('a lost or malformed answer locks the text and retries the same command', async ({ page }) => {
  allow(503);
  const answers: Handler[] = [
    (route) => route.abort('connectionreset'),
    (route) => reply(route, 503, '<html>', { 'x-correlation-id': 'corr-hdr-503' }),
    (route) => reply(route, 201, { data: { id: 'SUP-1' } }),
    (route) => reply(route, 200, { data: { id: TICKET } }),
    (route) => created(route),
  ];
  h.create = (route) => answers.shift()!(route);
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
  expect(h.sent).toHaveLength(5);
  expect(new Set(h.sent.map((entry) => entry.key)).size).toBe(1);
  expect(
    h.sent.every((entry) => JSON.stringify(entry.body) === JSON.stringify(h.sent[0].body))
  ).toBe(true);
});

test('400 and 409 settle with a new key each time; a 403 then locks the form', async ({ page }) => {
  allow(400, 403, 409);
  const cases: [number, string, string][] = [
    [400, 'VALIDATION_ERROR', 'support-create-rejected'],
    [409, 'IDEMPOTENCY_CONFLICT', 'support-create-conflict'],
  ];
  await openNew(page);
  await page.getByLabel('Tiêu đề *').fill(SUBJECT);
  await page.getByLabel('Mô tả *').fill(DESCRIPTION);
  for (const [status, code, testId] of cases) {
    h.create = (route) => reply(route, status, failure(code));
    await page.getByTestId('support-submit').click();
    await expect(page.getByTestId(testId)).toContainText(`corr-${code}`);
    await expect(page.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
    await expect(page.getByLabel('Tiêu đề *')).not.toHaveAttribute('readonly', '');
  }
  h.create = (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await page.getByLabel('Tiêu đề *').press('Enter');
  const denied = page.getByTestId('support-create-forbidden');
  await expect(denied).toContainText('support:request_create');
  await expect(denied).toContainText('corr-FORBIDDEN_PERMISSION_REQUIRED');
  await expect(page.getByTestId('support-submit')).toBeDisabled();
  await expect(page.getByLabel('Tiêu đề *')).toHaveValue(SUBJECT);
  await page.getByLabel('Tiêu đề *').press('Enter');
  expect(h.sent).toHaveLength(3);
  expect(new Set(h.sent.map((entry) => entry.key)).size).toBe(3);
});

test('a 401 signs the user out and keeps the text on a locked form', async ({ page }) => {
  allow(401);
  h.create = (route) => reply(route, 401, '');
  await openNew(page);
  await expect(shellNav(page)).toBeVisible();
  await fillAndSubmit(page);
  await expect(page.getByTestId('support-signed-out')).toBeVisible();
  // The shell drops its chrome on sign-out, which remounts the page; the text must survive that.
  await expect(shellNav(page)).toHaveCount(0);
  await expect(page.getByLabel('Tiêu đề *')).toHaveValue(`  ${SUBJECT}  `);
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
  await expect(page.getByLabel('Mô tả *')).toHaveValue(DESCRIPTION);
  await expect(page.getByLabel('Mô tả *')).toHaveAttribute('readonly', '');
  expect(h.reads).toEqual([]);
});

test('leaving the page forgets the typed text once its draft is saved', async ({ page }) => {
  await openNew(page);
  await page.getByLabel('Tiêu đề *').fill(SUBJECT);
  await page.evaluate(() =>
    (window as unknown as { renderDetail: (id: string) => void }).renderDetail('x')
  );
  await expect(page.getByLabel('Tiêu đề *')).toHaveCount(0);
  // FEAT-COM-08 D9: leaving flushes the text; it is forgotten after the save's 200, never before.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { draftText: () => string }).draftText()))
    .toBe('');
  await openNew(page);
  await expect(page.getByLabel('Tiêu đề *')).toHaveValue('');
});

test('a 404 is no answer: the same command stays locked and retries with its key', async ({
  page,
}) => {
  allow(404, 503);
  const answers: Handler[] = [
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    (route) => reply(route, 404, failure('ROUTE_NOT_FOUND')),
    (route) => reply(route, 404, failure('ROUTE_NOT_FOUND')),
    (route) => created(route),
  ];
  h.create = (route) => answers.shift()!(route);
  await openNew(page);
  await fillAndSubmit(page);
  for (const lookup of ['corr-SERVICE_UNAVAILABLE', 'corr-ROUTE_NOT_FOUND']) {
    await expect(page.getByTestId('support-create-unavailable')).toContainText(lookup);
    await expect(page.getByLabel('Tiêu đề *')).toHaveAttribute('readonly', '');
    await expect(page.getByTestId('support-submit')).toBeDisabled();
    await page.getByRole('button', { name: 'Thử lại' }).click();
  }
  await expect(page.getByTestId('support-create-unavailable')).toContainText('ROUTE_NOT_FOUND');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-created')).toBeVisible();
  expect(h.sent).toHaveLength(4);
  expect(new Set(h.sent.map((entry) => entry.key)).size).toBe(1);
});

test('a 403 after an uncertain send locks and still says it may be recorded', async ({ page }) => {
  allow(403, 503);
  const answers: Handler[] = [
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED')),
  ];
  h.create = (route) => answers.shift()!(route);
  await openNew(page);
  await fillAndSubmit(page);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-create-forbidden')).toContainText(
    'support:request_create'
  );
  await expect(page.getByTestId('support-create-uncertain')).toContainText(
    'có thể đã được ghi nhận'
  );
  await expect(page.getByTestId('support-submit')).toBeDisabled();
  await expect(page.getByLabel('Mô tả *')).toHaveValue(DESCRIPTION);
  expect(h.sent).toHaveLength(2);
});

test('the ticket page shows missing, forbidden, wrong and recovered reads', async ({ page }) => {
  allow(403, 404, 503);
  const render = (id: string) =>
    page.evaluate((value) => {
      (window as unknown as { renderDetail: (id: string) => void }).renderDetail(value);
    }, id);
  h.detail = (route) => reply(route, 404, failure('RESOURCE_NOT_FOUND'));
  await render('not-a-ticket');
  await expect(page.getByTestId('support-read-not_found')).toContainText('không tồn tại');
  await render(OTHER);
  await expect(page.getByTestId('support-read-not_found')).toContainText('corr-RESOURCE');
  await expect(page.getByRole('link', { name: 'Tạo yêu cầu hỗ trợ mới' })).toHaveAttribute(
    'href',
    '/support/new'
  );
  h.detail = (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await render(TICKET);
  await expect(page.getByTestId('support-read-forbidden')).toContainText('không có quyền');
  const answers: Handler[] = [
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    (route) => reply(route, 200, ticket({ id: OTHER })),
    (route) => reply(route, 200, ticket({ status: 'RESOLVED' })),
  ];
  h.detail = (route) => answers.shift()!(route);
  await render(`${TICKET}`.toUpperCase());
  await expect(page.getByTestId('support-read-unavailable')).toContainText('corr-SERVICE');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-read-unavailable')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-detail')).toContainText('Đã giải quyết');
  expect((await new AxeBuilder({ page }).include('article').analyze()).violations).toEqual([]);
  expect(h.reads).toHaveLength(6);
});
