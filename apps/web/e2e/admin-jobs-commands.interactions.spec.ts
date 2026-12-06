import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  allow,
  counts,
  event,
  failure,
  LIST,
  list,
  ORIGIN,
  registerJobsHarness,
  SECRET,
  serve,
} from './admin-jobs-harness';

// FEAT-ADM-02 Slice B2: dead-letter requeue & discard commands with optimistic version precondition
// (expected_version), inline discard confirmation, closed 409/404 error states, and axe check.
registerJobsHarness();

test('requeues and discards FAILED dead-letter events with expected_version and passes axe', async ({
  page,
}) => {
  const ev1 = event(1, { version: 7, attempts: 3, event_type: 'queue.smoke' });
  const ev2 = event(2, { version: 4, attempts: 3, event_type: 'notification.email' });
  let phase = 0;
  const commands: Array<{ path: string; body: unknown }> = [];

  await page.route(`${ORIGIN}${LIST}/**`, async (route) => {
    const url = new URL(route.request().url());
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers().authorization).toBe('Bearer operator-token');
    commands.push({ path: url.pathname, body: route.request().postDataJSON() });
    if (url.pathname.endsWith('/requeue')) {
      phase = 1;
      await route.fulfill({
        status: 200,
        headers: { 'x-correlation-id': 'corr-requeue-ok' },
        json: {
          data: {
            id: ev1.id,
            status: 'PENDING',
            attempts: 0,
            version: 8,
            scheduled_at: '2026-12-06T08:05:00.000Z',
          },
          meta: { correlation_id: 'corr-requeue-ok' },
        },
      });
      return;
    }
    if (url.pathname.endsWith('/discard')) {
      phase = 2;
      await route.fulfill({
        status: 200,
        headers: { 'x-correlation-id': 'corr-discard-ok' },
        json: {
          data: {
            id: ev2.id,
            status: 'DISCARDED',
            attempts: 3,
            version: 5,
            scheduled_at: '2026-12-06T08:06:00.000Z',
          },
          meta: { correlation_id: 'corr-discard-ok' },
        },
      });
    }
  });

  await serve(page, () => {
    if (phase === 0) return list([ev1, ev2], counts(2, 0, 0), 'FAILED');
    if (phase === 1) return list([ev2], counts(1, 1, 0), 'FAILED');
    return list([], counts(0, 1, 0), 'FAILED');
  });

  await expect(page.getByTestId(`outbox-row-${ev1.id}`)).toBeVisible();
  await page.getByTestId(`outbox-requeue-${ev1.id}`).click();
  await expect(page.getByTestId('outbox-command-ok-requeue')).toContainText('PENDING');
  await expect(page.getByTestId('outbox-command-ok-requeue')).toContainText('corr-requeue-ok');
  await expect(page.getByTestId('count-FAILED')).toHaveText('1');
  await expect(page.getByTestId('count-PENDING')).toHaveText('1');

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);

  // Discard requires inline confirmation
  await page.getByTestId(`outbox-discard-${ev2.id}`).click();
  await page.getByTestId(`outbox-discard-confirm-${ev2.id}`).click();
  await expect(page.getByTestId('outbox-command-ok-discard')).toContainText('DISCARDED');
  await expect(page.getByTestId('outbox-command-ok-discard')).toContainText('corr-discard-ok');
  await expect(page.getByTestId('state-empty')).toBeVisible();

  expect(commands).toEqual([
    { path: `/api/v1/admin/jobs/outbox-events/${ev1.id}/requeue`, body: { expected_version: 7 } },
    { path: `/api/v1/admin/jobs/outbox-events/${ev2.id}/discard`, body: { expected_version: 4 } },
  ]);
});

test('shows closed 409 OUTBOX_EVENT_NOT_REQUEUEABLE and STALE_OUTBOX_EVENT errors without leaking server text', async ({
  page,
}) => {
  allow(page, 409);
  const ev1 = event(1, { version: 7, event_type: 'notification.email' });
  let attempt = 0;

  await page.route(`${ORIGIN}${LIST}/**`, async (route) => {
    attempt += 1;
    const reply =
      attempt === 1
        ? failure(409, 'OUTBOX_EVENT_NOT_REQUEUEABLE')
        : failure(409, 'STALE_OUTBOX_EVENT');
    await route.fulfill(reply);
  });

  await serve(page, () => list([ev1], counts(1, 0, 0), 'FAILED'));

  await expect(page.getByTestId(`outbox-row-${ev1.id}`)).toBeVisible();
  await page.getByTestId(`outbox-requeue-${ev1.id}`).click();
  await expect(page.getByTestId('outbox-command-error-not_requeueable')).toContainText('corr-409');
  await expect(page.locator('body')).not.toContainText(SECRET);

  await page.getByTestId(`outbox-requeue-${ev1.id}`).click();
  await expect(page.getByTestId('outbox-command-error-stale')).toContainText('corr-409');
  await expect(page.locator('body')).not.toContainText(SECRET);
});
