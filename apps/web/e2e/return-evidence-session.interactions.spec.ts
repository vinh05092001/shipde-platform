import { test, expect, type Route } from '@playwright/test';
import {
  UPLOAD,
  allow,
  created,
  failure,
  fill,
  grant,
  hold,
  installHarness,
  remount,
  reply,
  showPanel,
  signInAgain,
  stub,
  submit,
} from './return-evidence-fixtures';

// FEAT-COM-06 B1 (session, 403 lock and access). Stubbed transport only; see return-evidence-fixtures.ts.
installHarness();

test('a 403 locks uploads for the session, survives a remount and keeps an unanswered send', async ({
  page,
}) => {
  allow(page, `403 ${UPLOAD}`);
  const answers: ((route: Route) => Promise<void>)[] = [
    (route) => route.abort('connectionreset'),
    (route) => reply(route, 403, 'not json', { 'x-correlation-id': 'corr-late-403' }),
  ];
  stub.upload = (route) => answers.shift()!(route);
  await fill(page);
  await submit(page);
  await expect(page.getByTestId('evidence-uncertain')).toBeVisible();
  await page.getByRole('button', { name: 'Gửi lại đúng ảnh này' }).click();
  await expect(page.getByTestId('evidence-error')).toContainText('(403)');
  await expect(page.getByTestId('evidence-error')).toContainText('corr-late-403');
  await expect(page.getByTestId('evidence-uncertain')).toBeVisible();
  await expect(page.getByTestId('evidence-submit')).toBeDisabled();
  await remount(page);
  await expect(page.getByTestId('evidence-submit')).toBeDisabled();
  await expect(page.getByTestId('evidence-error')).toContainText('corr-late-403');
  expect(stub.sent).toHaveLength(2);
});

test('a 401 signs out, and the unanswered upload is resent with its key after signing in', async ({
  page,
}) => {
  allow(page, `401 ${UPLOAD}`);
  const answers: ((route: Route) => Promise<void>)[] = [
    (route) => route.abort('connectionreset'),
    (route) => reply(route, 401, ''),
    (route) => reply(route, 201, created()),
  ];
  stub.upload = (route) => answers.shift()!(route);
  await fill(page);
  await submit(page);
  await page.getByRole('button', { name: 'Gửi lại đúng ảnh này' }).click();
  // Signed out, the panel leaves the screen to the console's sign-in view.
  await expect(page.getByTestId('evidence-panel')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await signInAgain(page);
  await expect(page.getByTestId('evidence-uncertain')).toBeVisible();
  await expect(page.getByTestId('evidence-ref')).toHaveValue('GHN123456');
  await page.getByRole('button', { name: 'Gửi lại đúng ảnh này' }).click();
  await expect(page.getByTestId('evidence-done')).toBeVisible();
  expect(stub.sent).toHaveLength(3);
  expect(new Set(stub.sent.map((entry) => entry.key)).size).toBe(1);
});

test('ending the session mid-upload drops the late answer and keeps the upload uncertain', async ({
  page,
}) => {
  const release = hold();
  await fill(page);
  await submit(page);
  await expect.poll(() => stub.sent.length).toBe(1);
  const aborted = page.waitForEvent('requestfailed', (r) => r.url().endsWith(UPLOAD));
  await page.evaluate(() => (window as unknown as { endSession: () => void }).endSession());
  await aborted;
  await expect(page.getByTestId('evidence-panel')).toHaveCount(0);
  release((route) => reply(route, 201, created()).catch(() => undefined));
  await signInAgain(page);
  await expect(page.getByTestId('evidence-uncertain')).toBeVisible();
  await expect(page.getByTestId('evidence-done')).toHaveCount(0);
});

test('signing out after leaving the returns view aborts the upload and keeps it uncertain', async ({
  page,
}) => {
  const release = hold();
  await fill(page);
  await submit(page);
  await expect.poll(() => stub.sent.length).toBe(1);
  // The operator leaves the returns view: the panel unmounts while the session is still valid.
  await showPanel(page, false);
  const aborted = page.waitForEvent('requestfailed', (r) => r.url().endsWith(UPLOAD));
  await page.evaluate(() => (window as unknown as { endSession: () => void }).endSession());
  await aborted;
  await signInAgain(page, 'next');
  // The answer the server never got to deliver cannot sign out the next session.
  release((route) => reply(route, 401, '').catch(() => undefined));
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toMatch(/\.next$/);
  await showPanel(page, true);
  await expect(page.getByTestId('evidence-uncertain')).toBeVisible();
  await expect(page.getByTestId('evidence-error')).toHaveCount(0);
  expect(stub.sent).toHaveLength(1);
});

test('without the capability the form is replaced by a forbidden state; access errors retry', async ({
  page,
}) => {
  allow(page, '503 /api/v1/me');
  await expect(page.getByTestId('evidence-panel')).toBeVisible();
  stub.access = grant(['order:view']);
  await remount(page);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByTestId('evidence-panel')).toHaveCount(0);
  stub.access = (route, path) =>
    path === '/api/v1/me'
      ? reply(route, 503, failure('SERVICE_UNAVAILABLE'))
      : grant([])(route, path);
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByTestId('state-error')).toBeVisible();
  stub.access = grant(['iam:shop_config']);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('evidence-panel')).toBeVisible();
  expect(stub.accessCalls).toBe(8);
  expect(stub.sent).toHaveLength(0);
});
