import { test, expect } from '@playwright/test';
import { ORIGIN, SCREEN, auditHarness, event, id, list } from './audit-log-fixtures';

// FEAT-ADM-03 Slice B (SCR-AUDIT-01): the applied filters live in the page address, so reload,
// Back and Forward reopen the same filtered list. Stubbed transport only.
const h = auditHarness();
const entity = (page: import('@playwright/test').Page) => page.getByLabel('Loại đối tượng');
const action = (page: import('@playwright/test').Page) => page.getByLabel('Hành động');

test.beforeEach(async ({ page }) => {
  // A reload of a filtered address serves the same empty shell as the bare screen.
  await page.route(new RegExp(`^${ORIGIN}${SCREEN}\\?`), (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
  );
  h.handler = (route) => route.fulfill(list([event(1)], null));
});

test('applied filters survive reload, Back and Forward and keep unrelated parameters', async ({
  page,
}) => {
  await page.evaluate(() => history.replaceState(null, '', '/admin/audit?tab=log'));
  await h.open(page);
  await expect(page.getByTestId(`audit-row-${id(1)}`)).toBeVisible();

  await entity(page).fill('Branch');
  await page.getByTestId('audit-filter-apply').click();
  await expect(page).toHaveURL(`${ORIGIN}${SCREEN}?tab=log&entity_type=Branch`);
  await action(page).fill('BRANCH_DEACTIVATED');
  await action(page).press('Enter');
  await expect(page).toHaveURL(
    `${ORIGIN}${SCREEN}?tab=log&entity_type=Branch&action=BRANCH_DEACTIVATED`
  );

  await page.goBack();
  await expect(page).toHaveURL(`${ORIGIN}${SCREEN}?tab=log&entity_type=Branch`);
  await expect(entity(page)).toHaveValue('Branch');
  await expect(action(page)).toHaveValue('');
  await page.goForward();
  await expect(action(page)).toHaveValue('BRANCH_DEACTIVATED');
  await expect.poll(() => h.queries.length).toBe(5);

  await page.reload();
  await h.open(page);
  await expect(entity(page)).toHaveValue('Branch');
  await expect(action(page)).toHaveValue('BRANCH_DEACTIVATED');
  await expect(page.getByTestId('audit-filter-clear')).toBeEnabled();
  await expect.poll(() => h.queries.length).toBe(6);

  await page.getByTestId('audit-filter-clear').click();
  await expect(page).toHaveURL(`${ORIGIN}${SCREEN}?tab=log`);
  await expect(entity(page)).toHaveValue('');
  await expect.poll(() => h.queries.length).toBe(7);
  expect(h.queries).toEqual([
    { limit: '25' },
    { limit: '25', entity_type: 'Branch' },
    { limit: '25', entity_type: 'Branch', action: 'BRANCH_DEACTIVATED' },
    { limit: '25', entity_type: 'Branch' },
    { limit: '25', entity_type: 'Branch', action: 'BRANCH_DEACTIVATED' },
    { limit: '25', entity_type: 'Branch', action: 'BRANCH_DEACTIVATED' },
    { limit: '25' },
  ]);
});

test('a malformed filter in the address is ignored and the valid one applies', async ({ page }) => {
  await page.evaluate(() =>
    history.replaceState(null, '', '/admin/audit?entity_type=auth%2F%2Flogin&action=auth.login')
  );
  await h.open(page);
  await expect(page.getByTestId(`audit-row-${id(1)}`)).toBeVisible();
  await expect(entity(page)).toHaveValue('');
  await expect(action(page)).toHaveValue('auth.login');
  expect(h.queries).toEqual([{ limit: '25', action: 'auth.login' }]);
});
