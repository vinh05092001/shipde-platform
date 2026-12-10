import { test, expect, type Page } from '@playwright/test';
import { ORIGIN, failure, id, pageFor, reply, type Query } from './warehouse-list-fixtures';
import { warehouseListHarness } from './warehouse-list-harness';

// FEAT-COM-02 B1 recovery paths: answers that break the contract or contradict their own total,
// a page emptied elsewhere, a 403 racing a newer request, an expired session, a refresh that
// fails after a committed write, the API page cap, and the default preselect on create.
const h = warehouseListHarness();
const { open, status, allow } = h;

/**
 * Takes over list GETs in the page so a test decides when each status line and body arrive,
 * including an answer that lands after its request was superseded (headers racing the abort).
 */
const gateFetch = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const pending: ((r: Response) => void)[] = [];
    const bodies: ReadableStreamDefaultController<Uint8Array>[] = [];
    const real = window.fetch.bind(window);
    w.__pending = pending;
    w.__bodies = bodies;
    w.__heldText = [];
    window.fetch = (input, init) =>
      String(input).includes('/api/v1/warehouses?')
        ? new Promise<Response>((resolve) => pending.push(resolve))
        : real(input, init);
  });
const answer = (page: Page, index: number, statusCode: number, body: unknown, holdBody = false) =>
  page.evaluate(
    ({ index, statusCode, body, holdBody }) => {
      const w = window as unknown as Record<string, unknown>;
      const text = new TextEncoder().encode(JSON.stringify(body));
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (holdBody) {
            (w.__bodies as unknown[]).push(controller);
            return;
          }
          controller.enqueue(text);
          controller.close();
        },
      });
      (w.__heldText as Uint8Array[]).push(text);
      const headers = { 'content-type': 'application/json' };
      (w.__pending as ((r: Response) => void)[])[index](
        new Response(stream, { status: statusCode, headers })
      );
    },
    { index, statusCode, body, holdBody }
  );
const releaseBody = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const controller = (w.__bodies as ReadableStreamDefaultController<Uint8Array>[]).shift()!;
    controller.enqueue((w.__heldText as Uint8Array[]).at(-1)!);
    controller.close();
  });
const pendingCount = (page: Page) =>
  page.evaluate(() => ((window as unknown as Record<string, unknown[]>).__pending ?? []).length);

test('a row with an off-contract field is an error with retry, never a crash', async ({ page }) => {
  const answers = [
    (q: Query) => {
      const body = pageFor(q, 45);
      body.data[1] = { ...body.data[1], name: {} };
      return body;
    },
    (q: Query) => {
      const body = pageFor(q, 45);
      body.data[0] = { ...body.data[0], id: 'not-a-uuid' };
      return body;
    },
    (q: Query) => ({ ...pageFor(q, 45), success: false }),
    (q: Query) => {
      const body = pageFor(q, 45);
      return { ...body, meta: { ...body.meta, correlation_id: '' } };
    },
    (q: Query) => pageFor(q, 45),
  ];
  h.listHandler = (route, q) => reply(route, 200, answers.shift()!(q));
  await open(page);
  const error = page.getByTestId('warehouse-list-error');
  await expect(error).toContainText('Không tải được danh sách kho hàng');
  await expect(error).toContainText('corr-1');
  await page.getByTestId('warehouse-list-retry').click();
  for (const asked of [2, 3, 4]) {
    await expect.poll(() => h.lists.length).toBe(asked);
    await expect(error).toContainText('Không tải được danh sách kho hàng');
    await page.getByTestId('warehouse-list-retry').click();
  }
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
});

test('a row count that contradicts the total is an error, asked once', async ({ page }) => {
  await open(page);
  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  // total 21 at limit 20 puts one row on page 2, yet page 2 answers with none.
  h.listHandler = (route, q) => reply(route, 200, { ...pageFor(q, 21), data: [] });
  await page.getByTestId('refresh-warehouses-button').click();
  const error = page.getByTestId('warehouse-list-error');
  await expect(error).toContainText('Không tải được danh sách kho hàng');
  await page.waitForTimeout(300);
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '2']);

  // total 20 puts nothing on page 2, yet one row arrives: never "Trang 2/1".
  h.listHandler = (route, q) =>
    reply(route, 200, { ...pageFor(q, 20), data: [pageFor(q, 21).data[0]] });
  await page.getByTestId('warehouse-list-retry').click();
  await expect.poll(() => h.lists.length).toBe(4);
  await expect(error).toContainText('Không tải được danh sách kho hàng');
  await expect(page.getByText('Trang 2/1')).toHaveCount(0);
});

test('a page emptied to a zero total moves to page 1', async ({ page }) => {
  await open(page);
  await page.getByTestId('warehouse-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 kho');
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 0));
  await page.getByTestId('refresh-warehouses-button').click();
  await expect(status(page)).toHaveText('Trang 1/1 · 0 kho');
  await expect(page.getByTestId('warehouse-page-prev')).toBeDisabled();
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '2', '1']);
});

test('a 403 answering a superseded request does not lock the newer list', async ({ page }) => {
  await gateFetch(page);
  await open(page);
  await expect.poll(() => pendingCount(page)).toBe(1);
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('inactive');
  await expect.poll(() => pendingCount(page)).toBe(2);
  // The first request's status line lands only after the filter change superseded it.
  await answer(page, 0, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'));
  await answer(page, 1, 200, pageFor({ page: '1', limit: '20' }, 2, 'inactive'));
  await expect(status(page)).toHaveText('Trang 1/1 · 2 kho');
  await expect(page.getByTestId('warehouse-list-forbidden')).toHaveCount(0);
});

test('a 403 to the current request locks on its status line, before the body', async ({ page }) => {
  await gateFetch(page);
  await open(page);
  await expect.poll(() => pendingCount(page)).toBe(1);
  await answer(page, 0, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'), true);
  const forbidden = page.getByTestId('warehouse-list-forbidden');
  await expect(forbidden).toContainText('Bạn không có quyền xem danh sách kho hàng');
  await releaseBody(page);
  await expect(forbidden.locator('details span')).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật').click();
  await expect(forbidden.locator('details span')).toBeVisible();
  await expect(forbidden).toContainText('corr-FORBIDDEN_PERMISSION_REQUIRED');
  expect(await pendingCount(page)).toBe(1);
});

test('401 signs out and opens the login entry', async ({ page }) => {
  allow(page, 401);
  h.listHandler = (route) => reply(route, 401, '');
  await open(page);
  await expect(page.getByTestId('warehouse-list-error')).toContainText(
    'Phiên đăng nhập đã hết hạn'
  );
  await page.getByTestId('warehouse-list-sign-in').click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  expect(h.lists).toHaveLength(1);
});

test('a failed refresh after a committed write keeps the success and retries the refresh', async ({
  page,
}) => {
  allow(page, 503);
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  h.listHandler = (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE'));
  await page.getByTestId(`location-actions-${id(2)}`).click();
  await page.getByTestId(`set-default-warehouse-button-${id(2)}`).click();
  const error = page.getByTestId('warehouse-list-error');
  await expect(page.getByTestId('warehouse-list-saved')).toHaveText(
    'Thay đổi kho hàng đã được lưu.'
  );
  await expect(error).not.toContainText('không bị thay đổi');
  await expect(error.locator('details span')).toBeHidden();
  await error.getByText('Chi tiết kỹ thuật').click();
  await expect(error.locator('details span')).toBeVisible();
  await expect(error).toContainText('corr-SERVICE_UNAVAILABLE');
  await page.getByTestId('warehouse-list-retry').click();
  await expect.poll(() => h.lists.length).toBe(3);
  await expect(page.getByTestId('warehouse-list-saved')).toBeVisible();

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 45));
  await expect(page.getByTestId('warehouse-list-retry')).toHaveText('Tải lại danh sách');
  await page.getByTestId('warehouse-list-retry').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  expect(h.writes.map((w) => w.split(' ')[0])).toEqual(['POST']);
});

test('the pager never offers a page above the API maximum of 10000', async ({ page }) => {
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 250_000));
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/10000 · 250000 kho');
  await expect(page.getByTestId('warehouse-page-cap')).toContainText('10000 trang đầu');
});

test('creating from an empty filtered list does not preselect the default', async ({ page }) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 kho');
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 0));
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('inactive');
  await expect(status(page)).toHaveText('Trang 1/1 · 0 kho');
  await page.getByTestId('create-warehouse-button').click();
  await expect(page.getByTestId('checkbox-warehouse-default')).not.toBeChecked();
  await page.getByTestId('cancel-warehouse-button').click();

  // Only an unfiltered empty answer means the shop has no warehouse yet.
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('');
  await expect(status(page)).toHaveText('Trang 1/1 · 0 kho');
  await page.getByTestId('create-warehouse-button').click();
  await expect(page.getByTestId('checkbox-warehouse-default')).toBeChecked();
});
