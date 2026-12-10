import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  BASE,
  ORIGIN,
  SECRET,
  VERSION_ID,
  allow,
  failure,
  mount,
  problems,
  rateVersion,
  registerRateVersionHarness,
} from './rate-versions-harness';

// FEAT-RATE-05 Slice B1: the simulator tab over GET /rates/versions/{id}/simulation, stubbed.
registerRateVersionHarness('simulator');

const version = rateVersion({ status: 'APPROVED' });
const gx03Input = {
  zone: 'INTRA_PROVINCE',
  actual_weight_g: 3200,
  dimensions_cm: { length: 10, width: 10, height: 10 },
};
const gx03 = {
  rate_version: version,
  input: gx03Input,
  calculation: {
    outcome: 'CALCULATED',
    incomplete_reason: null,
    volumetric_g: 200,
    chargeable_g: 3200,
    rounded_g: 3500,
    bracket: { up_to_g: 2000, fee_vnd: 22000 },
    extra_steps: { step_g: 500, fee_vnd: 2500, count: 3 },
    fee_vnd: 29500,
    pre_tax_vnd: 29500,
    vat_vnd: 2360,
    total_vnd: 31860,
  },
};
const gx04 = {
  rate_version: version,
  input: { zone: 'INTER_REGION', actual_weight_g: 1400, dimensions_cm: null },
  calculation: {
    ...gx03.calculation,
    outcome: 'DATA_INCOMPLETE',
    incomplete_reason: 'ABOVE_LAST_BRACKET',
    volumetric_g: null,
    chargeable_g: 1400,
    rounded_g: 1500,
    bracket: { up_to_g: 1000, fee_vnd: 35000 },
    extra_steps: null,
    fee_vnd: null,
    pre_tax_vnd: null,
    vat_vnd: null,
    total_vnd: null,
  },
};
const ok = (data: unknown) => ({ json: { data, meta: { correlation_id: 'corr-sim' } } });

/** Routes the simulation GET and records each request's search string. */
async function serveSimulation(page: Page, answer: (call: number, route: Route) => unknown) {
  const searches: string[] = [];
  await page.route(new RegExp(`${BASE}/${VERSION_ID}/simulation\\?`), async (route) => {
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    searches.push(new URL(route.request().url()).search);
    const reply = await answer(searches.length, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  return searches;
}

async function fill(page: Page, form: Record<string, string>) {
  for (const [label, value] of Object.entries(form))
    if (label === 'Vùng giá') await page.getByLabel(label).selectOption(value);
    else await page.getByLabel(label).fill(value);
  await page.getByRole('button', { name: 'Tính thử' }).click();
}

const GX03_FORM = {
  'Mã phiên bản biểu giá': VERSION_ID,
  'Vùng giá': 'INTRA_PROVINCE',
  'Cân nặng thực tế (g)': '3200',
  'Dài (cm)': '10',
  'Rộng (cm)': '10',
  'Cao (cm)': '10',
};

test('AC-RATE-05-12/13: an invalid form sends nothing; GX-03 shows every step and its link', async ({
  page,
}) => {
  const searches = await serveSimulation(page, () => ok(gx03));
  await mount(page, () => null);
  await expect(page.getByTestId('state-not-run')).toBeVisible();
  await fill(page, { ...GX03_FORM, 'Cân nặng thực tế (g)': '3e2' });
  await expect(page.getByRole('alert')).toContainText('Cân nặng thực tế');
  await expect(page.getByLabel('Cân nặng thực tế (g)')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Cân nặng thực tế (g)')).toBeFocused();
  await fill(page, { 'Cân nặng thực tế (g)': '3200', 'Rộng (cm)': '' });
  await expect(page.getByRole('alert')).toContainText('cả ba cạnh');
  expect(searches).toEqual([]);
  await fill(page, { 'Rộng (cm)': '10' });
  const result = page.getByTestId('simulation-result');
  await expect(result.getByRole('heading', { name: `Phiên bản ${version.version}` })).toBeVisible();
  await expect(result).toContainText('Giao tiêu chuẩn GHN');
  await expect(result).not.toContainText('GHN_STANDARD');
  await expect(result).not.toContainText(version.carrier_account_id);
  await expect(result.getByText('corr-sim', { exact: true })).toBeHidden();
  await result.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(result).toContainText('corr-sim');
  await expect(page.getByTestId('step-rounded')).toContainText('3.500 g');
  await expect(page.getByTestId('step-extra')).toContainText('3 × 500 g');
  await expect(page.getByTestId('step-total')).toContainText('31.860 đ');
  expect(searches).toEqual([
    '?zone=INTRA_PROVINCE&actual_weight_g=3200&length_cm=10&width_cm=10&height_cm=10',
  ]);
  const link = new URL(page.url()).searchParams;
  expect(link.get('id')).toBe(VERSION_ID);
  expect(link.get('actual_weight_g')).toBe('3200');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-RATE-05-12/13: a link runs its example on open; GX-04 shows the reason and no amount', async ({
  page,
}) => {
  await page.goto(`${ORIGIN}/?id=${VERSION_ID}&zone=INTER_REGION&actual_weight_g=1400`);
  const searches = await serveSimulation(page, () => ok(gx04));
  await mount(page, () => null);
  await expect(page.getByTestId('simulation-incomplete')).toContainText('vượt khung giá cuối');
  await expect(page.getByTestId('step-total')).toHaveCount(0);
  await expect(page.getByTestId('simulation-result')).not.toContainText('Tổng cộng');
  expect(searches).toEqual(['?zone=INTER_REGION&actual_weight_g=1400']);
});

test('AC-RATE-05-14: 400, 404, 403 and 5xx have their own state and no server text', async ({
  page,
}) => {
  allow(page, 400, 404, 403, 503);
  const searches = await serveSimulation(page, (call) => {
    if (call === 1) return failure(400, 'VALIDATION_ERROR');
    if (call === 2) return failure(404, 'NOT_FOUND');
    if (call === 3) return failure(503, 'SERVICE_UNAVAILABLE');
    if (call === 4) return ok(gx03);
    return failure(403, 'FORBIDDEN');
  });
  await mount(page, () => null);
  await fill(page, GX03_FORM);
  const validation = page.getByTestId('state-validation');
  await expect(validation).toBeVisible();
  await expect(validation.getByText('corr-400', { exact: true })).toBeHidden();
  await validation.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(validation).toContainText('corr-400');
  await page.getByRole('button', { name: 'Tính thử' }).click();
  const missing = page.getByTestId('state-missing');
  await expect(missing).toBeVisible();
  await expect(missing.getByText('corr-404', { exact: true })).toBeHidden();
  await missing.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(missing).toContainText('corr-404');
  await page.getByRole('button', { name: 'Tính thử' }).click();
  const unavailable = page.getByTestId('state-error');
  await expect(unavailable).toBeVisible();
  await expect(unavailable.getByText('corr-503', { exact: true })).toBeHidden();
  await unavailable.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(unavailable).toContainText('corr-503');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('step-total')).toContainText('31.860 đ');
  await page.getByRole('button', { name: 'Tính thử' }).click();
  await expect(page.getByText('chưa được cấp quyền')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);
  expect(searches).toHaveLength(5);
});

test('AC-RATE-05-14: a second run drops the first answer; a 401 signs out', async ({ page }) => {
  problems.get(page)!.aborts = true;
  allow(page, 401);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await serveSimulation(page, async (call) => {
    if (call === 1) {
      await held;
      return ok(gx03);
    }
    if (call === 2) return ok(gx04);
    return failure(401, 'UNAUTHENTICATED');
  });
  await mount(page, () => null);
  await fill(page, GX03_FORM);
  await expect(page.getByText('Đang tính ví dụ')).toBeAttached();
  await fill(page, {
    'Vùng giá': 'INTER_REGION',
    'Cân nặng thực tế (g)': '1400',
    'Dài (cm)': '',
    'Rộng (cm)': '',
    'Cao (cm)': '',
  });
  await expect(page.getByTestId('simulation-incomplete')).toBeVisible();
  release();
  await expect(page.getByTestId('step-total')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tính thử' }).click();
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toBeVisible();
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(signedOut).toContainText('corr-401');
});
