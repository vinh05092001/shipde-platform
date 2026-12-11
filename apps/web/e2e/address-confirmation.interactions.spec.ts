import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { AddressNormalizeResult } from '@shipde/contracts';

// FEAT-ADR-01 Slice B (AC-ADR-01-12): the real AddressNormalizeField bundle against stubbed
// preview responses. Fails on page errors, console errors, foreign or failed requests and any
// HTTP error the test did not declare.
const ORIGIN = 'http://address.test';
const PREVIEW = '/api/v1/addresses/normalize/preview';
const HCM = { code: '79', name: 'Thành phố Hồ Chí Minh' };
const Q1 = { code: '760', name: 'Quận 1' };
const BEN_NGHE = { province: HCM, district: Q1, ward: { code: '26734', name: 'Phường Bến Nghé' } };
const BEN_THANH = { ...BEN_NGHE, ward: { code: '26740', name: 'Phường Bến Thành' } };
const ok = (status: AddressNormalizeResult['status'], candidates: (typeof BEN_NGHE)[]) => ({
  json: {
    data: {
      status,
      requires_confirmation: status === 'AMBIGUOUS',
      unmatched_level: status === 'NOT_FOUND' ? 'DISTRICT' : null,
      candidates,
      reference_version: 'A1-SEED-1',
    },
    meta: { correlation_id: 'corr-ok' },
  },
});
const failure = (status: number, extra: object = {}) => ({
  status,
  json: {
    error: { code: 'X', message: 'backend diagnostic Bến Nghé', ...extra },
    meta: { correlation_id: `corr-${status}` },
  },
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { AddressNormalizeField } from './src/features/addresses';
        const root = createRoot(document.getElementById('root'));
        window.renderPickers = (count) => root.render(count > 1 ? <form>
          <AddressNormalizeField legend="Địa chỉ người nhận" />
          <AddressNormalizeField legend="Địa chỉ kho" />
        </form> : <AddressNormalizeField idPrefix="recipient" legend="Địa chỉ người nhận"
            onResolutionChange={(r) => { window.resolution = r; }} />);
        window.renderPickers(1);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

const problems = new WeakMap<Page, { list: string[]; allowed: number[]; bodies: unknown[] }>();
let replies: Parameters<Route['fulfill']>[0][];

test.beforeEach(async ({ page }) => {
  const state = { list: [] as string[], allowed: [] as number[], bodies: [] as unknown[] };
  problems.set(page, state);
  replies = [];
  page.on('pageerror', (error) => state.list.push(`pageerror: ${error.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      state.list.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) state.list.push(`foreign: ${r.url()}`);
  });
  page.on('requestfailed', (r) => state.list.push(`failed: ${r.url()}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && !state.allowed.includes(r.status()))
      state.list.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
  );
  await page.route(`${ORIGIN}${PREVIEW}`, (route) => {
    state.bodies.push(route.request().postDataJSON());
    return route.fulfill(replies.shift() ?? ok('MATCHED', [BEN_NGHE]));
  });
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
  await expect(page.getByLabel('Tỉnh/Thành phố *')).toBeVisible();
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)?.list).toEqual([]);
});

const field = (page: Page, name: 'Tỉnh/Thành phố *' | 'Quận/Huyện' | 'Phường/Xã') =>
  page.getByLabel(name, { exact: name.endsWith('*') });
const resolution = (page: Page) =>
  page.evaluate(() => (window as { resolution?: unknown } & Window).resolution);
const checkButton = (page: Page) => page.getByRole('button', { name: 'Kiểm tra địa chỉ' });

test('abbreviated address matches once and is confirmed without a choice', async ({ page }) => {
  await field(page, 'Tỉnh/Thành phố *').fill('Tp HCM');
  await field(page, 'Phường/Xã').fill('P. Bến Nghé');
  await checkButton(page).click();
  const confirmed = page.getByTestId('recipient-confirmed');
  await expect(confirmed.getByText('Phường Bến Nghé, Quận 1', { exact: false })).toBeVisible();
  const technical = confirmed.getByText('79 / 760 / 26734 · A1-SEED-1');
  await expect(technical).toBeHidden();
  await confirmed.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(technical).toBeVisible();
  await expect(page.getByRole('button', { name: 'Chọn lại' })).toHaveCount(0);
  expect(problems.get(page)?.bodies).toEqual([{ province: 'Tp HCM', ward: 'P. Bến Nghé' }]);
  expect(await resolution(page)).toMatchObject({
    status: 'CONFIRMED',
    reference_version: 'A1-SEED-1',
  });
});

test('ambiguous address requires an explicit, changeable choice', async ({ page }) => {
  replies.push(ok('AMBIGUOUS', [BEN_NGHE, BEN_THANH]));
  await field(page, 'Tỉnh/Thành phố *').fill('HCM');
  await field(page, 'Phường/Xã').fill('Bến');
  await field(page, 'Phường/Xã').press('Enter');
  const list = page.getByTestId('recipient-candidates');
  await expect(list.getByRole('radio')).toHaveCount(2);
  await expect(page.getByRole('group', { name: /Chọn đúng địa chỉ người nhận\./ })).toBeVisible();
  await expect(list.getByRole('radio', { checked: true })).toHaveCount(0);
  expect(await resolution(page)).toEqual({ status: 'NEEDS_CHOICE', candidate_count: 2 });
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="recipient-normalize"]').analyze())
      .violations
  ).toEqual([]);
  await list.getByRole('button', { name: 'Xác nhận địa chỉ' }).click();
  await expect(list.getByRole('alert')).toContainText('Chọn một địa chỉ');
  await list.getByLabel(/Phường Bến Thành/).check();
  await expect(list.getByRole('alert')).toHaveCount(0);
  await list.getByRole('button', { name: 'Xác nhận địa chỉ' }).click();
  await expect(page.getByTestId('recipient-confirmed')).toContainText('Phường Bến Thành');
  expect(await resolution(page)).toMatchObject({ status: 'CONFIRMED', candidate: BEN_THANH });
  await page.getByRole('button', { name: 'Chọn lại' }).click();
  await expect(list.getByRole('radio', { checked: true })).toHaveCount(0);
  expect(await resolution(page)).toMatchObject({ status: 'NEEDS_CHOICE' });
  await list.getByLabel(/Phường Bến Nghé/).check();
  await list.getByRole('button', { name: 'Xác nhận địa chỉ' }).click();
  expect(await resolution(page)).toMatchObject({ status: 'CONFIRMED', candidate: BEN_NGHE });
});

test('a miss names and focuses the unmatched level, editing keeps the other text', async ({
  page,
}) => {
  replies.push(ok('NOT_FOUND', []));
  await field(page, 'Tỉnh/Thành phố *').fill('Hà Nội');
  await field(page, 'Quận/Huyện').fill('Quận 1');
  await checkButton(page).click();
  await expect(page.getByRole('alert')).toContainText('Không tìm thấy quận/huyện');
  await expect(page.getByRole('alert')).toContainText('Kiểm tra lại chính tả quận/huyện');
  await expect(page.getByRole('alert')).not.toContainText('để trống');
  await expect(field(page, 'Quận/Huyện')).toHaveAccessibleDescription(/Không tìm thấy/);
  await expect(field(page, 'Quận/Huyện')).toBeFocused();
  await expect(field(page, 'Quận/Huyện')).toHaveAttribute('aria-invalid', 'true');
  expect(await resolution(page)).toEqual({ status: 'NOT_FOUND', unmatched_level: 'DISTRICT' });
  await field(page, 'Quận/Huyện').fill('Hoàn Kiếm');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(field(page, 'Tỉnh/Thành phố *')).toHaveValue('Hà Nội');
  expect(await resolution(page)).toEqual({ status: 'UNCHECKED' });
  // Matched only down to the district: confirmed, but never shown as a full address.
  const hoanKiem = { province: HCM, district: { code: '1', name: 'Quận Hoàn Kiếm' }, ward: null };
  replies.push(ok('MATCHED', [hoanKiem as unknown as typeof BEN_NGHE]));
  await checkButton(page).click();
  await expect(page.getByTestId('recipient-confirmed')).toContainText('chưa có phường/xã');
  expect(await resolution(page)).toMatchObject({ status: 'CONFIRMED', candidate: hoanKiem });
});

test('client validation blocks the request and focuses the field', async ({ page }) => {
  await checkButton(page).click();
  await expect(field(page, 'Tỉnh/Thành phố *')).toBeFocused();
  await expect(field(page, 'Tỉnh/Thành phố *')).toHaveAccessibleDescription(/Nhập tỉnh/);
  await field(page, 'Tỉnh/Thành phố *').fill('HCM');
  await field(page, 'Phường/Xã').fill('x'.repeat(129));
  await checkButton(page).click();
  await expect(field(page, 'Phường/Xã')).toHaveAttribute('aria-invalid', 'true');
  expect(problems.get(page)?.bodies).toEqual([]);
  // Limits apply to what is sent: blank optional text is omitted, other text is trimmed.
  await field(page, 'Phường/Xã').fill(' '.repeat(129));
  await field(page, 'Quận/Huyện').fill(` Q1${' '.repeat(128)}`);
  await checkButton(page).click();
  await expect(page.getByTestId('recipient-confirmed')).toBeVisible();
  expect(problems.get(page)?.bodies).toEqual([{ province: 'HCM', district: 'Q1' }]);
});

test('server field errors, expired session and forbidden keep the text', async ({ page }) => {
  problems.get(page)!.allowed.push(400, 401, 403);
  replies.push(
    failure(400, { fields: [{ field: 'district', code: 'TOO_LONG' }] }),
    failure(401),
    failure(403)
  );
  await field(page, 'Tỉnh/Thành phố *').fill('HCM');
  await field(page, 'Quận/Huyện').fill('Quận 1');
  await checkButton(page).click();
  await expect(field(page, 'Quận/Huyện')).toHaveAccessibleDescription(/Tối đa 128/);
  await checkButton(page).click();
  await expect(page.getByTestId('address-request-error')).toContainText('Đăng nhập lại');
  await checkButton(page).click();
  await expect(page.getByTestId('address-forbidden')).toContainText('order:view_create');
  await expect(page.getByTestId('address-forbidden')).not.toContainText('backend diagnostic');
  await expect(page.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  // Forbidden has no retry (D8.5): checking stays off, also after an edit.
  await expect(checkButton(page)).toBeDisabled();
  await field(page, 'Quận/Huyện').fill('Quận 3');
  await field(page, 'Quận/Huyện').press('Enter');
  await expect(checkButton(page)).toBeDisabled();
  await expect(page.getByTestId('address-forbidden')).toBeVisible();
  await expect(field(page, 'Tỉnh/Thành phố *')).toHaveValue('HCM');
  expect(problems.get(page)?.bodies).toHaveLength(3);
});

test('two pickers in one form keep their own labels and inputs', async ({ page }) => {
  await page.evaluate('window.renderPickers(2)'); // default props: ids still unique
  const recipient = page.getByRole('group', { name: 'Địa chỉ người nhận' });
  const warehouse = page.getByRole('group', { name: 'Địa chỉ kho' });
  for (const [own, other] of [
    [recipient, warehouse],
    [warehouse, recipient],
  ]) {
    for (const name of ['Tỉnh/Thành phố *', 'Quận/Huyện', 'Phường/Xã'] as const) {
      const input = (scope: typeof own) => scope.getByLabel(name, { exact: name.endsWith('*') });
      await own.locator('label', { hasText: name }).click();
      await expect(input(own)).toBeFocused();
      await page.keyboard.type('x');
      await expect(input(own)).toHaveValue('x');
      await expect(input(other)).toHaveValue('');
      await input(own).fill('');
    }
  }
  const ids = await page.locator('input').evaluateAll((all) => all.map((el) => el.id));
  expect(new Set(ids).size).toBe(6);
  replies.push(ok('AMBIGUOUS', [BEN_NGHE, BEN_THANH]));
  await warehouse.getByLabel('Tỉnh/Thành phố *').fill('HCM');
  await warehouse.getByRole('button', { name: 'Kiểm tra địa chỉ' }).click();
  await expect(warehouse.getByRole('group', { name: /Chọn đúng địa chỉ kho\./ })).toBeVisible();
  await expect(page.getByRole('group', { name: /người nhận\./ })).toHaveCount(0);
});

test('outage shows correlation and retry recovers', async ({ page }) => {
  problems.get(page)!.allowed.push(503);
  replies.push(failure(503));
  await field(page, 'Tỉnh/Thành phố *').fill('HCM');
  await checkButton(page).click();
  await expect(page.getByTestId('address-request-error')).toContainText('corr-503');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('recipient-confirmed')).toBeVisible();
  expect(problems.get(page)?.bodies).toHaveLength(2);
});

/** Holds the preview open, presses Enter (ignored while pending), edits, then answers late. */
async function answerLate(page: Page, reply: Parameters<Route['fulfill']>[0]) {
  let release!: () => void;
  const gate = new Promise<void>((done) => (release = done));
  let sent = 0;
  await page.route(`${ORIGIN}${PREVIEW}`, async (route) => {
    sent += 1;
    await gate;
    await route.fulfill(reply);
  });
  await field(page, 'Tỉnh/Thành phố *').fill('HCM');
  await checkButton(page).click();
  await expect(page.getByRole('status')).toContainText('Đang đối chiếu');
  await field(page, 'Tỉnh/Thành phố *').press('Enter');
  await field(page, 'Quận/Huyện').fill('Quận 1');
  const late = page.waitForResponse(`${ORIGIN}${PREVIEW}`);
  release();
  await late;
  return () => sent;
}

test('a late response for edited text is discarded', async ({ page }) => {
  const sent = await answerLate(page, ok('MATCHED', [BEN_NGHE]));
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  await expect(page.getByTestId('recipient-confirmed')).toHaveCount(0);
  expect(await resolution(page)).toEqual({ status: 'UNCHECKED' });
  expect(sent()).toBe(1);
});

test('pending check ignores Enter and a late 403 still locks checking', async ({ page }) => {
  problems.get(page)!.allowed.push(403);
  const sent = await answerLate(page, failure(403));
  await expect(page.getByTestId('address-forbidden')).toContainText('order:view_create');
  await expect(checkButton(page)).toBeDisabled();
  await field(page, 'Quận/Huyện').press('Enter');
  await expect(field(page, 'Quận/Huyện')).toHaveValue('Quận 1');
  expect(sent()).toBe(1);
});
