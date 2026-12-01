import { expect, test, type Page } from '@playwright/test';
import {
  API,
  WEB,
  createUser,
  deliver,
  prisma,
  restartBackend,
  signIn,
  startStack,
  stopStack,
  unexpectedRequests,
} from './live-stack';

test.beforeAll(startStack);
test.afterAll(stopStack);
test.afterEach(() => {
  // A browser request to any other origin would mean the web build calls another API
  expect(unexpectedRequests).toEqual([]);
});

const channels = (notice: { deliveries: { channel: string }[] }) =>
  notice.deliveries.map((delivery) => delivery.channel).sort();

const openCenter = (page: Page) => page.goto('/settings/notifications');
const row = (page: Page, id: string) => page.locator(`[data-notice-id="${id}"]`);

/** Reads the API from the page itself, so the browser applies CORS. */
const browserRead = (page: Page, path: string, token?: string) =>
  page.evaluate(
    async ([url, bearer]) => {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (bearer) headers.Authorization = `Bearer ${bearer}`;
        const response = await fetch(url, { headers });
        return {
          status: response.status,
          correlationId: !!response.headers.get('x-correlation-id'),
        };
      } catch {
        return 'blocked';
      }
    },
    [`${API}/api/v1${path}`, token ?? '']
  );

test('CORS: only the web origin can read API answers, including errors', async ({ page }) => {
  const token = await signIn(page, await createUser('WAREHOUSE'));
  await page.goto('/settings/notifications');
  const readable = (status: number) => ({ status, correlationId: true });
  const missing = '/notifications/00000000-0000-4000-8000-000000000000/no-such-route';
  expect(await browserRead(page, '/notifications', token)).toEqual(readable(200));
  expect(await browserRead(page, '/notifications')).toEqual(readable(401));
  expect(await browserRead(page, '/carrier-catalog/carriers', token)).toEqual(readable(403));
  expect(await browserRead(page, missing, token)).toEqual(readable(404));

  // The same web server, but another origin
  await page.goto(`${WEB.replace('localhost', '127.0.0.1')}/settings/notifications`);
  expect(await browserRead(page, '/notifications', token)).toBe('blocked');
  expect(await browserRead(page, '/notifications')).toBe('blocked');
});

test('AC-COM-09-03 (channel part): turning email off survives a restart and changes delivery', async ({
  page,
}) => {
  const owner = await createUser('OWNER');
  expect(channels(await deliver(owner, 'EVT-COM-09-02'))).toEqual(['EMAIL', 'IN_APP']);

  // Stored values that the profile has no control for. Saving must leave them as they are.
  await prisma.user.update({
    where: { id: owner.id },
    data: {
      notification_preferences: {
        channels: { email: true, in_app: true, push: true },
        digest_window_minutes: 30,
        subscriptions: {},
      },
    },
  });
  await signIn(page, owner);
  await page.goto('/settings/profile');
  const email = page.getByLabel('Email tóm tắt');
  await expect(email).toBeChecked();
  await email.uncheck();
  const saved = page.waitForResponse(
    (response) => response.request().method() === 'PATCH' && response.url().startsWith(API)
  );
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(email).not.toBeChecked();
  const { notification_preferences: saved_prefs } = await prisma.user.findUniqueOrThrow({
    where: { id: owner.id },
  });
  expect(saved_prefs).toMatchObject({
    channels: { email: false, in_app: true, push: true },
    digest_window_minutes: 30,
  });

  const { before, after } = await restartBackend();
  expect(after[0]).not.toBe(before[0]);
  expect(after[1]).not.toBe(before[1]);
  await page.reload();
  await expect(email).not.toBeChecked();

  const inAppOnly = await deliver(owner, 'EVT-COM-09-02');
  expect(channels(inAppOnly)).toEqual(['IN_APP']);
  // A protected event still creates an email delivery
  expect(channels(await deliver(owner, 'EVT-COM-09-01'))).toEqual(['EMAIL', 'IN_APP']);
  await openCenter(page);
  await expect(row(page, inAppOnly.id)).toBeVisible();
});

test('AC-COM-09-06: two browsers mark one notice read at the same time and agree after reload', async ({
  page,
  browser,
}) => {
  const owner = await createUser('OWNER');
  const target = await deliver(owner, 'EVT-COM-09-02');
  const other = await deliver(owner, 'EVT-COM-09-02');
  const second = await (await browser.newContext()).newPage();
  const pages = [page, second];
  expect(await signIn(page, owner)).not.toBe(await signIn(second, owner));
  for (const client of pages) {
    await openCenter(client);
    await expect(client.getByTestId('unread-count')).toHaveText('2 thông báo chưa đọc');
  }

  // Hold both requests until both browsers have sent one, then let them reach the real API
  let release = () => {};
  const bothSent = new Promise<void>((done) => (release = done));
  let sent = 0;
  for (const client of pages) {
    await client.route(`${API}/api/v1/notifications/${target.id}/**`, async (route) => {
      if (route.request().method() === 'POST') {
        sent += 1;
        if (sent === pages.length) release();
        await bothSent;
      }
      await route.continue();
    });
  }
  const answers = pages.map((client) =>
    client.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().includes(target.id)
    )
  );
  await Promise.all(
    pages.map((client) =>
      row(client, target.id).getByRole('button', { name: 'Đánh dấu đã đọc' }).click()
    )
  );
  for (const answer of answers) expect((await answer).ok()).toBe(true);
  expect(sent).toBe(pages.length);

  for (const client of pages) {
    await client.reload();
    await expect(client.getByTestId('unread-count')).toHaveText('1 thông báo chưa đọc');
    await expect(row(client, target.id)).toContainText('Đã đọc');
    await expect(row(client, other.id)).toContainText('Chưa đọc');
  }
  const stored = await prisma.notification.findUniqueOrThrow({ where: { id: target.id } });
  expect(stored.read_at).not.toBeNull();
  expect(stored.status).toBe('ACTIVE');
  expect(stored.resolved_at).toBeNull();
  await second.context().close();
});

test('AC-COM-09-07: a link to a page that does not exist yet opens the shared 404', async ({
  page,
}) => {
  const owner = await createUser('OWNER');
  const missing = await deliver(owner, 'EVT-COM-09-05');
  await signIn(page, owner);
  await openCenter(page);

  // There is no shipment page yet. A deleted record is not tested here (see the Work Item).
  const link = row(page, missing.id).getByRole('link');
  expect(await link.getAttribute('href')).toBe(`/shipments/${missing.source_id}`);
  await link.click();
  const notFound = page.getByTestId('state-not-found');
  await expect(notFound).toBeVisible();
  await expect(notFound).not.toContainText(missing.source_id);
  await notFound.getByRole('link').click();
  await expect(page).toHaveURL(`${WEB}/settings/notifications`);
  await expect(row(page, missing.id)).toContainText('Chưa đọc');
});

/**
 * The accounts panel on this page calls an API that does not exist yet, so its 403 is not tested
 * here (see the Work Item). The carrier catalog on the same page has a real permission check.
 */
test('AC-COM-09-07: the same link before and after the destination becomes forbidden', async ({
  page,
}) => {
  const ops = await createUser('OPS_CSKH');
  const notice = await deliver(ops, 'EVT-COM-09-04');
  await signIn(page, ops);
  const follow = async () => {
    await openCenter(page);
    await row(page, notice.id).getByRole('link').click();
    await expect(page).toHaveURL(`${WEB}/settings/carriers`);
    await page.getByTestId('tab-catalog').click();
  };

  await follow();
  await expect(page.getByTestId('carrier-catalog-view')).toBeVisible();
  await expect(page.getByTestId('catalog-forbidden-banner')).toHaveCount(0);

  await prisma.user.update({ where: { id: ops.id }, data: { role: 'WAREHOUSE' } });
  await follow();
  const banner = page.getByTestId('catalog-forbidden-banner');
  await expect(banner).toBeVisible();
  await banner.getByRole('link', { name: 'Về trang Thông báo' }).click();
  await expect(page).toHaveURL(`${WEB}/settings/notifications`);
  await expect(row(page, notice.id)).toContainText('Chưa đọc');
});
