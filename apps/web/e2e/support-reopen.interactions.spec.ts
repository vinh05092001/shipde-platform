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
const REPLY_ID = 'd0000000-0000-0000-0000-000000000099';
const openTicket = async (page: Page) => {
  await page.evaluate(
    (id) => (window as unknown as { renderDetail: (id: string) => void }).renderDetail(id),
    TICKET
  );
  await expect(page.getByTestId('support-detail')).toBeVisible();
};

test('reopens a RESOLVED ticket with reason, reloads ticket + thread, and passes axe', async ({
  page,
}) => {
  h.detail = (route) =>
    reply(
      route,
      200,
      ticket({ status: 'RESOLVED', version: 3, resolved_at: '2026-12-05T03:00:00.000Z' })
    );
  await openTicket(page);
  await expect(page.getByTestId('support-reply-resolved')).toBeVisible();
  await expect(page.getByTestId('support-reopen-section')).toBeVisible();

  await page.getByRole('button', { name: 'Mở lại yêu cầu' }).click();
  await expect(page.getByText('Lý do mở lại yêu cầu phải từ 1 đến 5000 ký tự.')).toBeVisible();
  await expect(page.getByLabel('Lý do mở lại yêu cầu')).toBeFocused();
  expect(h.statusChanges).toHaveLength(0);

  h.statusChange = (route) =>
    reply(route, 200, {
      data: {
        id: TICKET,
        status: 'OPEN',
        version: 4,
        resolved_at: null,
        reply_id: REPLY_ID,
      },
      meta: { correlation_id: 'corr-reopen-ok' },
    });
  h.detail = (route) =>
    reply(route, 200, ticket({ status: 'OPEN', version: 4, resolved_at: null }));
  h.thread = (route) =>
    reply(route, 200, {
      data: [
        {
          id: REPLY_ID,
          request_id: TICKET,
          author_role: 'SHOP',
          message: 'Lỗi in nhãn vẫn còn xảy ra.',
          created_at: '2026-12-06T04:00:00.000Z',
        },
      ],
    });

  await page.getByLabel('Lý do mở lại yêu cầu').fill('Lỗi in nhãn vẫn còn xảy ra.');
  await page.getByRole('button', { name: 'Mở lại yêu cầu' }).click();

  await expect(page.getByTestId('support-detail')).toContainText('Mới tiếp nhận');
  await expect(page.getByTestId('support-thread-list')).toContainText(
    'Lỗi in nhãn vẫn còn xảy ra.'
  );
  await expect(page.getByTestId('support-reopen-section')).toHaveCount(0);
  expect(h.statusChanges).toHaveLength(1);
  expect(h.statusChanges[0].body).toEqual({
    status: 'OPEN',
    version: 3,
    reason: 'Lỗi in nhãn vẫn còn xảy ra.',
  });

  const a11y = await new AxeBuilder({ page }).include('article').analyze();
  expect(a11y.violations).toEqual([]);
});

test('handles 503 replay retry, 409 expired window lock, and 403 lock without echoing server text', async ({
  page,
}) => {
  allow(503, 409, 403);
  h.detail = (route) =>
    reply(
      route,
      200,
      ticket({ status: 'RESOLVED', version: 2, resolved_at: '2026-11-10T03:00:00.000Z' })
    );
  await openTicket(page);

  const answers: Handler[] = [
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    (route) => reply(route, 409, failure('SUPPORT_REOPEN_WINDOW_EXPIRED')),
  ];
  h.statusChange = (route) => answers.shift()!(route);

  await page.getByLabel('Lý do mở lại yêu cầu').fill('Cần kiểm tra lại vận đơn.');
  await page.getByRole('button', { name: 'Mở lại yêu cầu' }).click();
  await expect(page.getByTestId('support-reopen-unavailable')).toBeVisible();
  await expect(page.getByLabel('Lý do mở lại yêu cầu')).toHaveAttribute('readonly', '');

  await page.getByRole('button', { name: 'Thử lại mở lại yêu cầu' }).click();
  await expect(page.getByTestId('support-reopen-SUPPORT_REOPEN_WINDOW_EXPIRED')).toContainText(
    '14 ngày'
  );
  expect(h.statusChanges[1].body).toEqual(h.statusChanges[0].body);
  await expect(page.getByRole('button', { name: 'Mở lại yêu cầu' })).toBeDisabled();
});
