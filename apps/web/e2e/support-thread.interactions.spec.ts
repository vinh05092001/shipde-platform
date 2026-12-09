import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import {
  buildSupportBundle,
  failure,
  type Handler,
  reply,
  SERVER_TEXT,
  type SupportHarness,
  stubSupportPage,
  TICKET,
  ticket,
} from './support-request-fixtures';

// FEAT-SUP-01 Slice B2. Stubbed transport only: these tests prove how SCR-SUP-01 and the SCR-SUP-03
// thread use the A1 list and A2 reply contracts. Tenant scope, RBAC and replay are API Supertests.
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
const row = (n: number, over: Record<string, unknown> = {}) => ({
  ...ticket({ id: `c0000000-0000-0000-0000-${String(n).padStart(12, '0')}`, ...over }).data,
  subject: `Yêu cầu số ${n}`,
});
const shopReply = (message: string) => ({
  id: 'd0000000-0000-0000-0000-000000000001',
  request_id: TICKET,
  author_role: 'SHOP',
  message,
  created_at: '2026-12-02T05:00:00.000Z',
});
const openList = (page: Page, search = '') =>
  page.evaluate(
    (query) => (window as unknown as { renderList: (q: string) => void }).renderList(query),
    search
  );
const openTicket = async (page: Page) => {
  await page.evaluate(
    (id) => (window as unknown as { renderDetail: (id: string) => void }).renderDetail(id),
    TICKET
  );
  await expect(page.getByTestId('support-detail')).toBeVisible();
};

test('the list shows empty, rows, filters and pages', async ({ page }) => {
  await openList(page);
  await expect(page.getByTestId('support-list-empty')).toContainText('Chưa có yêu cầu hỗ trợ nào');
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="support-list-page"]').analyze())
      .violations
  ).toEqual([]);
  h.list = (route) => reply(route, 200, { data: Array.from({ length: 21 }, (_, i) => row(i)) });
  await page.getByLabel('Trạng thái').selectOption('WAITING_FOR_SHOP');
  await expect(page.getByTestId('support-list').getByRole('listitem')).toHaveCount(20);
  await expect(page.getByRole('link', { name: 'Yêu cầu số 0' })).toHaveAttribute(
    'href',
    `/support/c0000000-0000-0000-0000-000000000000`
  );
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByRole('button', { name: 'Trang trước' })).toBeEnabled();
  const last = h.lists.at(-1)!;
  expect([last.get('status'), last.get('offset'), last.get('limit')]).toEqual([
    'WAITING_FOR_SHOP',
    '20',
    '21',
  ]);
  await page.getByLabel('Gắn với').selectOption('ORDER');
  await expect.poll(() => h.lists.at(-1)?.get('offset')).toBe('0');
});

test('the list filters survive reopening the address and browser Back and Forward', async ({
  page,
}) => {
  await openList(page, '?ref=mail&status=WAITING_FOR_SHOP&context_type=NOPE');
  await expect(page.getByLabel('Trạng thái')).toHaveValue('WAITING_FOR_SHOP');
  await expect(page.getByLabel('Gắn với')).toHaveValue('');
  await expect.poll(() => h.lists.length).toBe(1);
  expect([h.lists[0]!.get('status'), h.lists[0]!.has('context_type')]).toEqual([
    'WAITING_FOR_SHOP',
    false,
  ]);
  await page.getByLabel('Gắn với').selectOption('ORDER');
  await expect(page).toHaveURL(/\?ref=mail&status=WAITING_FOR_SHOP&context_type=ORDER$/);
  await expect.poll(() => h.lists.at(-1)?.get('context_type')).toBe('ORDER');
  await page.goBack();
  await expect(page.getByLabel('Gắn với')).toHaveValue('');
  await expect.poll(() => h.lists.at(-1)?.has('context_type')).toBe(false);
  await page.goForward();
  await expect(page.getByLabel('Gắn với')).toHaveValue('ORDER');
  await expect(page.getByLabel('Trạng thái')).toHaveValue('WAITING_FOR_SHOP');
  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await expect(page).toHaveURL(/\/support\?ref=mail$/);
  await expect(page.getByLabel('Trạng thái')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Xóa bộ lọc' })).toHaveCount(0);
  const last = h.lists.at(-1)!;
  expect([last.has('status'), last.has('context_type'), last.get('offset')]).toEqual([
    false,
    false,
    '0',
  ]);
});

test('the list shows forbidden and fails on a malformed row', async ({ page }) => {
  allow(403);
  h.list = (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await openList(page);
  await expect(page.getByTestId('support-read-forbidden')).toContainText('không có quyền');
  const answers: Handler[] = [
    (route) => reply(route, 200, { data: [row(1), row(2, { status: 'CLOSED' })] }),
    (route) => reply(route, 200, { data: [row(1)] }),
  ];
  h.list = (route) => answers.shift()!(route);
  await page.getByLabel('Trạng thái').selectOption('OPEN');
  await expect(page.getByTestId('support-read-unavailable')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-list').getByRole('listitem')).toHaveCount(1);
});

test('a reply is validated, sent once, and the ticket and thread are read again', async ({
  page,
}) => {
  await openTicket(page);
  await page.getByRole('button', { name: 'Gửi phản hồi' }).click();
  await expect(page.getByText('Phản hồi phải từ 1 đến 5000 ký tự.')).toBeVisible();
  await expect(page.getByLabel('Trả lời')).toBeFocused();
  expect(h.replies).toHaveLength(0);
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  h.post = async (route) => {
    await held;
    await reply(route, 201, { data: shopReply('Đã thử lại') });
  };
  await page.getByLabel('Trả lời').fill('Đã thử lại');
  await page.getByRole('button', { name: 'Gửi phản hồi' }).click();
  await expect(page.getByRole('button', { name: 'Đang gửi phản hồi…' })).toBeDisabled();
  h.thread = (route) => reply(route, 200, { data: [shopReply('Đã thử lại')] });
  h.detail = (route) => reply(route, 200, ticket({ status: 'IN_PROGRESS' }));
  release();
  await expect(page.getByText('Đã gửi phản hồi.')).toBeVisible();
  await expect(page.getByTestId('support-thread-list')).toContainText('Đã thử lại');
  await expect(page.getByTestId('support-detail')).toContainText('Đang xử lý');
  await expect(page.getByLabel('Trả lời')).toHaveValue('');
  expect(h.replies).toHaveLength(1);
  expect(h.replies[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(h.replies[0].body).toEqual({ message: 'Đã thử lại' });
  expect((await new AxeBuilder({ page }).include('article').analyze()).violations).toEqual([]);
});

test('an uncertain reply retries its key; 400 settles with a new key; 403 locks the box', async ({
  page,
}) => {
  allow(400, 403, 503);
  await openTicket(page);
  const answers: Handler[] = [
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    (route) => reply(route, 400, failure('VALIDATION_ERROR')),
    (route) => reply(route, 403, failure('FORBIDDEN_PERMISSION_REQUIRED')),
  ];
  h.post = (route) => answers.shift()!(route);
  await page.getByLabel('Trả lời').fill('Vẫn lỗi');
  await page.getByRole('button', { name: 'Gửi phản hồi' }).click();
  await expect(page.getByTestId('support-reply-unavailable')).toBeVisible();
  await expect(page.getByLabel('Trả lời')).toHaveAttribute('readonly', '');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('support-reply-rejected')).toBeVisible();
  expect(h.replies[1].key).toBe(h.replies[0].key);
  await page.getByRole('button', { name: 'Gửi phản hồi' }).click();
  await expect(page.getByTestId('support-reply-forbidden')).toBeVisible();
  expect(h.replies[2].key).not.toBe(h.replies[0].key);
  await expect(page.getByRole('button', { name: 'Gửi phản hồi' })).toBeDisabled();
});

test('a resolved ticket refuses the reply and the box gives way to the notice', async ({
  page,
}) => {
  allow(409);
  await openTicket(page);
  h.post = (route) => reply(route, 409, failure('SUPPORT_REQUEST_RESOLVED'));
  h.detail = (route) => reply(route, 200, ticket({ status: 'RESOLVED' }));
  await page.getByLabel('Trả lời').fill('Thêm thông tin');
  await page.getByRole('button', { name: 'Gửi phản hồi' }).click();
  await expect(page.getByTestId('support-reply-resolved')).toBeVisible();
  await expect(page.getByTestId('support-detail')).toContainText('Đã giải quyết');
});
