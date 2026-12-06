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

test('403 command denial clears loaded FAILED queue and controls, blocks late 200 list, and recovers on recheck', async ({
  page,
}) => {
  allow(page, 403);
  const ev1 = event(1, { version: 7, attempts: 3, event_type: 'queue.smoke' });
  const ev2 = event(2, { version: 4, attempts: 3, event_type: 'notification.email' });

  let holdNextList = false;
  let releaseLateList: () => void = () => {};
  let lateListReached: () => void = () => {};
  const lateListStarted = new Promise<void>((done) => (lateListReached = done));
  const lateListHeld = new Promise<void>((done) => (releaseLateList = done));

  let releaseCmd: () => void = () => {};
  let cmdReached: () => void = () => {};
  const cmdStarted = new Promise<void>((done) => (cmdReached = done));
  const cmdHeld = new Promise<void>((done) => (releaseCmd = done));
  let cmdAttempt = 0;

  await page.route(`${ORIGIN}${LIST}/**`, async (route) => {
    cmdAttempt += 1;
    if (cmdAttempt === 1) {
      cmdReached();
      await cmdHeld;
      await route.fulfill({
        status: 403,
        headers: { 'x-correlation-id': 'corr-cmd-requeue-403' },
        json: {
          error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
          meta: { correlation_id: 'corr-cmd-requeue-403' },
        },
      });
      return;
    }
    await route.fulfill({
      status: 403,
      headers: { 'x-correlation-id': 'corr-cmd-discard-403' },
      json: {
        error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-cmd-discard-403' },
      },
    });
  });

  const seenLists = await serve(page, async () => {
    if (holdNextList) {
      holdNextList = false;
      lateListReached();
      await lateListHeld;
      return list([ev1, ev2], counts(2, 1, 0), 'FAILED');
    }
    return list([ev1, ev2], counts(2, 1, 0), 'FAILED');
  });

  await expect(page.getByTestId(`outbox-row-${ev1.id}`)).toBeVisible();
  await expect(page.getByTestId(`outbox-requeue-${ev1.id}`)).toBeVisible();
  await expect(page.getByTestId(`outbox-discard-${ev2.id}`)).toBeVisible();
  await expect(page.getByTestId('count-FAILED')).toHaveText('2');

  // Trigger requeue command (held) AND start a concurrent list reload (held) to prove late 200 is dropped.
  await page.getByTestId(`outbox-requeue-${ev1.id}`).click();
  await cmdStarted;
  holdNextList = true;
  await page.getByRole('button', { name: 'Tải lại' }).click();
  await lateListStarted;

  // Command 403 arrives first: must synchronously lock, clear queue/counts/row controls, and show ForbiddenPanel.
  releaseCmd();
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toBeVisible();
  await expect(forbidden).toContainText('Chỉ quản trị viên Ship Dễ');
  await expect(forbidden).toContainText('corr-cmd-requeue-403');
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);
  await expect(page.getByTestId('count-FAILED')).toHaveCount(0);
  await expect(page.getByTestId('count-PENDING')).toHaveCount(0);
  await expect(page.getByTestId('count-PROCESSING')).toHaveCount(0);
  await expect(page.getByTestId(`outbox-requeue-${ev1.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`outbox-discard-${ev2.id}`)).toHaveCount(0);
  await expect(page.getByTestId('outbox-command-error-forbidden')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SECRET);

  // Late 200 list response arrives after the 403 denial: lock/epoch must drop it so no row or control reappears.
  releaseLateList();
  await page.waitForTimeout(250);
  await expect(forbidden).toBeVisible();
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);
  await expect(page.getByTestId('count-FAILED')).toHaveCount(0);
  await expect(page.getByTestId(`outbox-requeue-${ev1.id}`)).toHaveCount(0);

  // Explicit recheck starts a fresh epoch and restores the queue once access returns.
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByTestId(`outbox-row-${ev1.id}`)).toBeVisible();
  await expect(page.getByTestId('count-FAILED')).toHaveText('2');
  expect(seenLists).toHaveLength(3);

  // Discard 403 must also lock and clear the loaded queue and confirmation controls.
  await page.getByTestId(`outbox-discard-${ev2.id}`).click();
  await page.getByTestId(`outbox-discard-confirm-${ev2.id}`).click();
  await expect(forbidden).toBeVisible();
  await expect(forbidden).toContainText('corr-cmd-discard-403');
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);
  await expect(page.getByTestId(`outbox-discard-confirm-${ev2.id}`)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SECRET);

  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByTestId(`outbox-row-${ev2.id}`)).toBeVisible();
  expect(seenLists).toHaveLength(4);
});

test('late 200 command reply after a list 403 denial is dropped and leaves no stale banner after recheck', async ({
  page,
}) => {
  allow(page, 403);
  const ev1 = event(1, { version: 7, attempts: 3, event_type: 'queue.smoke' });

  let releaseCmd: () => void = () => {};
  let cmdReached: () => void = () => {};
  const cmdStarted = new Promise<void>((done) => (cmdReached = done));
  const cmdHeld = new Promise<void>((done) => (releaseCmd = done));

  await page.route(`${ORIGIN}${LIST}/**`, async (route) => {
    cmdReached();
    await cmdHeld;
    await route.fulfill({
      status: 200,
      headers: { 'x-correlation-id': 'corr-late-cmd-ok' },
      json: {
        data: {
          id: ev1.id,
          status: 'PENDING',
          attempts: 0,
          version: 8,
          scheduled_at: '2026-12-06T08:05:00.000Z',
        },
        meta: { correlation_id: 'corr-late-cmd-ok' },
      },
    });
  });

  let denyList = false;
  const seenLists = await serve(page, () =>
    denyList ? failure(403, 'FORBIDDEN') : list([ev1], counts(1, 0, 0), 'FAILED')
  );

  await expect(page.getByTestId(`outbox-row-${ev1.id}`)).toBeVisible();
  await page.getByTestId(`outbox-requeue-${ev1.id}`).click();
  await cmdStarted;

  denyList = true;
  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect(page.getByTestId('state-forbidden')).toContainText('corr-403');
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);

  // Release stale 200 command reply: must not unlock, reload, or record a stale success banner.
  releaseCmd();
  await page.waitForTimeout(250);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);
  expect(seenLists).toHaveLength(2);

  denyList = false;
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByTestId(`outbox-row-${ev1.id}`)).toBeVisible();
  await expect(page.getByTestId('outbox-command-ok-requeue')).toHaveCount(0);
  expect(seenLists).toHaveLength(3);
});

test('scoped 401 on command signs out the asking session but never clears a newer session', async ({
  page,
}) => {
  allow(page, 401);
  const ev1 = event(1, { version: 7, attempts: 3, event_type: 'queue.smoke' });

  await page.route(`${ORIGIN}${LIST}/**`, async (route) => {
    expect(route.request().headers().authorization).toBe('Bearer operator-token');
    await route.fulfill(failure(401, 'SESSION_INVALID'));
  });

  await serve(page, () => list([ev1], counts(1, 0, 0), 'FAILED'));
  await expect(page.getByTestId(`outbox-row-${ev1.id}`)).toBeVisible();

  await page.getByTestId(`outbox-requeue-${ev1.id}`).click();
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);
  await expect(page.getByTestId(`outbox-requeue-${ev1.id}`)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SECRET);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('401 on command for a superseded session clears stale queue without clearing a newer login (B3)', async ({
  page,
}) => {
  allow(page, 401);
  const ev1 = event(1, { version: 7, attempts: 3, event_type: 'queue.smoke' });

  let releaseCmd: () => void = () => {};
  let cmdReached: () => void = () => {};
  const cmdStarted = new Promise<void>((done) => (cmdReached = done));
  const cmdHeld = new Promise<void>((done) => (releaseCmd = done));

  await page.route(`${ORIGIN}${LIST}/**`, async (route) => {
    expect(route.request().headers().authorization).toBe('Bearer operator-token');
    cmdReached();
    await cmdHeld;
    await route.fulfill(failure(401, 'SESSION_INVALID'));
  });

  await serve(page, () => list([ev1], counts(1, 0, 0), 'FAILED'));
  await expect(page.getByTestId(`outbox-row-${ev1.id}`)).toBeVisible();

  await page.getByTestId(`outbox-requeue-${ev1.id}`).click();
  await cmdStarted;

  // Another tab replaces the session token before the older command 401 returns.
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));
  releaseCmd();
  await page.waitForTimeout(250);

  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-token');
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);
  await expect(page.getByTestId(`outbox-requeue-${ev1.id}`)).toHaveCount(0);
});
