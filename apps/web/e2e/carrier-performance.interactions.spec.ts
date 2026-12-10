import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  buildBundle,
  GHN_ROW,
  GHTK_ROW,
  openPage,
  reportFailure,
  reportOk,
  SERVER_TEXT,
  TOKEN,
  UNSETTLED_VP_ROW,
  type Harness,
} from './carrier-performance-harness';

// FEAT-DASH-02 Slice B (AC-DASH-02-06…10, D10–D15). Stubbed browser interactions over the real
// CarrierPerformancePage + AuthProvider with OpenAPI response schema validation and axe-core checks.
let script: string;
test.beforeAll(async () => {
  script = await buildBundle();
});

let h: Harness;
test.beforeEach(() => {
  h = { answers: [], requests: [], problems: [] };
});
test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

test('AC-DASH-02-06: default load renders carrier comparison table, null rates as —, VND variance, scope and zero axe violations', async ({
  page,
}) => {
  h.answers = [
    reportOk([GHN_ROW, GHTK_ROW, UNSETTLED_VP_ROW], {
      from: '2026-11-06',
      to: '2026-12-05',
      scope: 'GRANTED',
      cid: 'corr-default-1',
    }),
  ];
  await openPage(page, script, h);

  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();
  await expect(page.getByTestId('carrier-row-GHTK')).toBeVisible();
  await expect(page.getByTestId('carrier-row-VIETTEL_POST')).toBeVisible();
  expect(h.requests).toEqual([{ from: null, to: null }]);

  await expect(page.getByTestId('carrier-performance-window')).toContainText(
    '06/11/2026 – 05/12/2026'
  );
  await expect(page.getByTestId('carrier-performance-scope')).toContainText(
    'Kho & chi nhánh được cấp quyền'
  );
  await expect(page.getByTestId('carrier-performance-from')).toHaveValue('2026-11-06');
  await expect(page.getByTestId('carrier-performance-to')).toHaveValue('2026-12-05');

  // Integer VND and variance semantics
  await expect(page.getByTestId('carrier-row-GHN')).toContainText('620.000 ₫');
  await expect(page.getByTestId('carrier-row-GHN')).toContainText('600.000 ₫');
  await expect(page.getByTestId('carrier-variance-GHN')).toContainText('+20.000 ₫');
  await expect(page.getByTestId('carrier-variance-GHN')).toContainText('Cao hơn báo giá');
  await expect(page.getByTestId('carrier-variance-GHTK')).toContainText('-20.000 ₫');
  await expect(page.getByTestId('carrier-variance-GHTK')).toContainText('Thấp hơn báo giá');

  // Unsettled carrier never displays 0% for delivery/return
  await expect(page.getByTestId('carrier-success-rate-VIETTEL_POST')).toContainText('—');
  await expect(page.getByTestId('carrier-success-rate-VIETTEL_POST')).not.toContainText('0,00%');
  await expect(page.getByTestId('carrier-return-rate-VIETTEL_POST')).toContainText('—');
   await expect(page.getByRole('group').filter({ hasText: 'Số hãng trong kỳ' })).toContainText('3');

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('AC-DASH-02-07: custom date window, client validation, server 400 validation and default reset', async ({
  page,
}) => {
  h.answers = [
    reportOk([GHN_ROW], { from: '2026-11-06', to: '2026-12-05', cid: 'corr-init' }),
    reportOk([GHTK_ROW], { from: '2026-11-01', to: '2026-11-15', cid: 'corr-custom' }),
    reportFailure(400, 'VALIDATION_ERROR', {
      fields: [{ field: 'from', code: 'IN_FUTURE', message: SERVER_TEXT }],
    }),
    reportOk([GHN_ROW], { from: '2026-11-06', to: '2026-12-05', cid: 'corr-reset' }),
  ];
  await openPage(page, script, h);
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();

  // Client validation blocks reversed dates without issuing a request
  await page.getByTestId('carrier-performance-from').fill('2026-11-20');
  await page.getByTestId('carrier-performance-to').fill('2026-11-10');
  await page.getByTestId('carrier-performance-apply').click();
  await expect(page.getByTestId('carrier-performance-validation')).toContainText(
    'Ngày bắt đầu không được sau ngày kết thúc'
  );
  expect(h.requests).toHaveLength(1);

  // Valid explicit window fetches and updates table
  await page.getByTestId('carrier-performance-from').fill('2026-11-01');
  await page.getByTestId('carrier-performance-to').fill('2026-11-15');
  await page.getByTestId('carrier-performance-apply').click();
  await expect(page.getByTestId('carrier-row-GHTK')).toBeVisible();
  await expect(page.getByTestId('carrier-row-GHN')).toHaveCount(0);
  expect(h.requests[1]).toEqual({ from: '2026-11-01', to: '2026-11-15' });

  // Server 400 VALIDATION_ERROR maps field code to fixed Vietnamese without exposing SERVER_TEXT
  await page.getByTestId('carrier-performance-from').fill('2026-12-20');
  await page.getByTestId('carrier-performance-to').fill('2026-12-25');
  await page.getByTestId('carrier-performance-apply').click();
  const serverErr = page.getByTestId('carrier-performance-error-validation');
  await expect(serverErr).toContainText('Ngày bắt đầu không được lớn hơn ngày hôm nay');
  await expect(serverErr).toContainText('corr-400');

  // Reset to default 30 days sends no from/to and syncs returned window
  await page.getByTestId('carrier-performance-default').click();
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();
  expect(h.requests[3]).toEqual({ from: null, to: null });
});

test('AC-DASH-02-08: stale-window banner on edit, slow older response ignored, mismatched window rejected', async ({
  page,
}) => {
  let releaseSlow!: () => void;
  const slowGate = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  const slowAnswer = reportOk([GHN_ROW], { from: '2026-10-01', to: '2026-10-15', cid: 'corr-old' });
  const fastAnswer = reportOk([GHTK_ROW], {
    from: '2026-11-01',
    to: '2026-11-15',
    cid: 'corr-new',
  });
  const mismatchedEcho = reportOk([GHN_ROW], {
    from: '2026-09-01',
    to: '2026-09-15',
    cid: 'corr-wrong-window',
  });

  h.answers = [
    reportOk([GHN_ROW], { from: '2026-11-06', to: '2026-12-05', cid: 'corr-init' }),
    async (route) => {
      await slowGate;
      await route.fulfill({
        status: slowAnswer.status,
        contentType: 'application/json',
        body: JSON.stringify(slowAnswer.json),
      });
    },
    fastAnswer,
    mismatchedEcho,
  ];
  await openPage(page, script, h);
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();

  // Editing input before apply shows stale-window banner naming the currently shown period
  await page.getByTestId('carrier-performance-from').fill('2026-10-01');
  await page.getByTestId('carrier-performance-to').fill('2026-10-15');
  await expect(page.getByTestId('carrier-performance-stale-window')).toContainText(
    '06/11/2026 – 05/12/2026'
  );

  // Submit slow Window 1, then immediately supersede with fast Window 2
  await page.getByTestId('carrier-performance-apply').click();
  await expect.poll(() => h.requests.length).toBe(2);

  await page.getByTestId('carrier-performance-from').fill('2026-11-01');
  await page.getByTestId('carrier-performance-to').fill('2026-11-15');
  await page.getByTestId('carrier-performance-apply').click();
  await expect(page.getByTestId('carrier-row-GHTK')).toBeVisible();
  await expect(page.getByTestId('carrier-performance-window')).toContainText(
    '01/11/2026 – 15/11/2026'
  );

  // Release the older slow response; Window 2 must stay intact
  releaseSlow();
  await expect(page.getByTestId('carrier-row-GHTK')).toBeVisible();
  await expect(page.getByTestId('carrier-row-GHN')).toHaveCount(0);

  // Mismatched window echo from server fails closed as unavailable
  await page.getByTestId('carrier-performance-from').fill('2026-10-01');
  await page.getByTestId('carrier-performance-to').fill('2026-10-31');
  await page.getByTestId('carrier-performance-apply').click();
  await expect(page.getByTestId('carrier-performance-error-unavailable')).toContainText(
    'corr-wrong-window'
  );
});

test('AC-DASH-02-09: empty state, 503 busy, network drop and off-contract body recover on retry', async ({
  page,
}) => {
  h.answers = [
    reportOk([], { from: '2026-11-06', to: '2026-12-05', cid: 'corr-empty' }),
    reportFailure(503, 'SERVICE_UNAVAILABLE'),
    'drop',
    {
      status: 200,
      json: { data: { broken: true }, meta: { correlation_id: 'corr-bad' } },
      offContract: true,
    },
    reportOk([GHN_ROW], { from: '2026-11-06', to: '2026-12-05', cid: 'corr-recovered' }),
  ];
  await openPage(page, script, h);
  await expect(page.getByTestId('carrier-performance-empty')).toBeVisible();

  // Reload triggers 503 busy
  await page.getByTestId('carrier-performance-reload').click();
  const busy = page.getByTestId('carrier-performance-error-busy');
  await expect(busy).toContainText('corr-503');

  // Retry hits network drop -> unavailable
  await busy.getByRole('button', { name: 'Thử lại' }).click();
  const unavailable = page.getByTestId('carrier-performance-error-unavailable');
  await expect(unavailable).toBeVisible();

  // Retry hits off-contract 200 -> unavailable with corr-bad
  await unavailable.getByRole('button', { name: 'Thử lại' }).click();
  await expect(unavailable).toContainText('corr-bad');

  // Retry succeeds and renders data
  await unavailable.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();
});

test('AC-DASH-02-10: signed-out visit sends nothing; 403 is dedicated forbidden; 401 signs out stored session only', async ({
  page,
}) => {
  await openPage(page, script, h, { signedIn: false });
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(h.requests).toEqual([]);
});

test('AC-DASH-02-10: 403 renders dedicated ForbiddenPanel with correlation_id', async ({
  page,
}) => {
  h.answers = [reportFailure(403, 'FORBIDDEN')];
  await openPage(page, script, h);
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toBeVisible();
  await expect(forbidden).toContainText('corr-403');
   await expect(forbidden.getByText('corr-403', { exact: true })).toBeHidden();
   await forbidden.getByText('Chi tiết kỹ thuật', { exact: true }).click();
   await expect(forbidden.getByText('corr-403', { exact: true })).toBeVisible();
   await expect(forbidden.getByText('shipment:track_exceptions', { exact: true })).toBeVisible();
  await expect(page.getByTestId('carrier-performance-table')).toHaveCount(0);
});

test('AC-DASH-02-10: 401 for the stored session signs out and clears shipde_token', async ({
  page,
}) => {
  h.answers = [reportFailure(401, 'SESSION_INVALID', { next_action: 'LOGIN' })];
  await openPage(page, script, h);
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('AC-DASH-02-10: 401 after another tab replaced shipde_token keeps the newer sign-in', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const expired = reportFailure(401, 'SESSION_INVALID', { next_action: 'LOGIN' });
  h.answers = [
    async (route) => {
      await held;
      await route.fulfill({
        status: expired.status,
        contentType: 'application/json',
        body: JSON.stringify(expired.json),
      });
    },
  ];
  await openPage(page, script, h);
  await expect.poll(() => h.requests.length).toBe(1);
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-tab-token'));
  release();
  await expect(page.getByTestId('carrier-performance-error-expired')).toContainText(
    'Tải lại trang'
  );
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');
  expect(TOKEN).not.toBe('newer-tab-token');
});

test('AC-DASH-02-07: accepted date window survives reload, Back and Forward through the URL', async ({
  page,
}) => {
  h.answers = [
    reportOk([GHN_ROW], { from: '2026-11-06', to: '2026-12-05', cid: 'corr-init' }),
    reportOk([GHTK_ROW], { from: '2026-11-01', to: '2026-11-15', cid: 'corr-custom' }),
    reportOk([GHN_ROW], { from: '2026-11-06', to: '2026-12-05', cid: 'corr-back' }),
    reportOk([GHTK_ROW], { from: '2026-11-01', to: '2026-11-15', cid: 'corr-forward' }),
    reportOk([GHN_ROW], { from: '2026-11-06', to: '2026-12-05', cid: 'corr-clear' }),
  ];
  await openPage(page, script, h, { search: '?tab=x' });
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();
  await expect(page.getByTestId('carrier-performance-clear')).toHaveCount(0);

  await page.getByTestId('carrier-performance-from').fill('2026-11-01');
  await page.getByTestId('carrier-performance-to').fill('2026-11-15');
  await page.getByTestId('carrier-performance-apply').click();
  await expect(page.getByTestId('carrier-row-GHTK')).toBeVisible();
  await expect(page).toHaveURL(/\/reports\?tab=x&from=2026-11-01&to=2026-11-15$/);

  await page.goBack();
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();
  await expect(page.getByTestId('carrier-performance-from')).toHaveValue('2026-11-06');
  await expect(page).toHaveURL(/\/reports\?tab=x$/);

  await page.goForward();
  await expect(page.getByTestId('carrier-row-GHTK')).toBeVisible();
  await expect(page.getByTestId('carrier-performance-from')).toHaveValue('2026-11-01');
  await expect(page.getByTestId('carrier-performance-to')).toHaveValue('2026-11-15');

  await page.getByTestId('carrier-performance-clear').click();
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();
  await expect(page).toHaveURL(/\/reports\?tab=x$/);
  await expect(page.getByTestId('carrier-performance-clear')).toHaveCount(0);
  expect(h.requests).toEqual([
    { from: null, to: null },
    { from: '2026-11-01', to: '2026-11-15' },
    { from: null, to: null },
    { from: '2026-11-01', to: '2026-11-15' },
    { from: null, to: null },
  ]);
});

test('AC-DASH-02-07: opening a filtered URL sends that window once', async ({ page }) => {
  h.answers = [reportOk([GHTK_ROW], { from: '2026-11-01', to: '2026-11-15', cid: 'corr-url' })];
  await openPage(page, script, h, { search: '?from=2026-11-01&to=2026-11-15' });
  await expect(page.getByTestId('carrier-row-GHTK')).toBeVisible();
  await expect(page.getByTestId('carrier-performance-from')).toHaveValue('2026-11-01');
  await expect(page.getByTestId('carrier-performance-to')).toHaveValue('2026-11-15');
  await expect(page.getByTestId('carrier-performance-clear')).toBeVisible();
  expect(h.requests).toEqual([{ from: '2026-11-01', to: '2026-11-15' }]);
});

test('AC-DASH-02-07: an impossible date in the URL loads the default window', async ({ page }) => {
  h.answers = [reportOk([GHN_ROW], { from: '2026-11-06', to: '2026-12-05', cid: 'corr-bad' })];
  await openPage(page, script, h, { search: '?from=2026-02-30&to=2026-11-15' });
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();
  await expect(page.getByTestId('carrier-performance-from')).toHaveValue('2026-11-06');
  expect(h.requests).toEqual([{ from: null, to: null }]);
});

test('AC-DASH-02-07: a date window accepted after retry is restored on reload', async ({
  page,
}) => {
  h.answers = [
    reportOk([GHN_ROW], { from: '2026-11-01', to: '2026-11-10', cid: 'corr-before' }),
    reportFailure(503, 'SERVICE_UNAVAILABLE'),
    reportOk([GHTK_ROW], { from: '2026-11-11', to: '2026-11-20', cid: 'corr-after-retry' }),
  ];
  await openPage(page, script, h, { search: '?tab=x&from=2026-11-01&to=2026-11-10' });
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();

  await page.getByTestId('carrier-performance-from').fill('2026-11-11');
  await page.getByTestId('carrier-performance-to').fill('2026-11-20');
  await page.getByTestId('carrier-performance-apply').click();
  const busy = page.getByTestId('carrier-performance-error-busy');
  await expect(busy).toBeVisible();
  await expect(page).toHaveURL(/\/reports\?tab=x&from=2026-11-01&to=2026-11-10$/);

  await busy.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('carrier-row-GHTK')).toBeVisible();
  await expect(page).toHaveURL(/\/reports\?tab=x&from=2026-11-11&to=2026-11-20$/);

  await page.reload();
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId('carrier-row-GHTK')).toBeVisible();
  await expect(page.getByTestId('carrier-performance-from')).toHaveValue('2026-11-11');
  await expect(page.getByTestId('carrier-performance-to')).toHaveValue('2026-11-20');
  expect(h.requests).toEqual([
    { from: '2026-11-01', to: '2026-11-10' },
    { from: '2026-11-11', to: '2026-11-20' },
    { from: '2026-11-11', to: '2026-11-20' },
    { from: '2026-11-11', to: '2026-11-20' },
  ]);
});

test('a refresh after shop revocation clears the visible carrier figures', async ({ page }) => {
  h.answers = [reportOk([GHN_ROW]), reportFailure(403, 'FORBIDDEN')];
  await openPage(page, script, h);
  await expect(page.getByTestId('carrier-row-GHN')).toBeVisible();
  await page.getByTestId('carrier-performance-reload').click();
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByTestId('carrier-row-GHN')).toHaveCount(0);
});
