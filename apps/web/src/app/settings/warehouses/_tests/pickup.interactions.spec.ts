import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { buildPageScript, pageFor, warehouse } from '../../../../../e2e/warehouse-list-fixtures';

const production = process.env.WAREHOUSE_PRODUCTION_PROOF === '1';
const screen = '/settings/warehouses';
const list = '/api/v1/warehouses';
const preview = '/api/v1/addresses/normalize/preview';
const business = {
  ...warehouse(1),
  name: 'Kho văn phòng phẩm An Bình',
  code: 'VPP-AB',
  contact_name: 'Tổ giao nhận',
  address_line: 'Lô 12, đường Nội Khu',
  district: 'Quận 1',
  ward: 'An Bình',
  city: 'Hồ Chí Minh',
};
const candidate = {
  province: { code: '79', name: business.city },
  district: { code: '760', name: business.district },
  ward: { code: '00001', name: 'Phường An Bình' },
};
const alternate = { ...candidate, ward: { code: '00002', name: 'Xã An Bình' } };
const choice = {
  reference_version: 'business-v1',
  province_code: '79',
  district_code: '760',
  ward_code: '00002',
};
let script: string;
test.beforeAll(async () => {
  if (!production) script = await buildPageScript();
});

async function open(page: Page, baseURL: string, storedChoice?: typeof choice) {
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const checks: unknown[] = [];
  const errors: string[] = [];
  const user = {
    id: 'dispatch',
    role: 'OWNER',
    full_name: 'Tổ giao nhận',
    permissions: ['iam:shop_config', 'order:view_create'],
  };
  await page.addInitScript((user) => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', 'e30.' + btoa(JSON.stringify({ exp })) + '.x');
    localStorage.setItem('shipde_user', JSON.stringify(user));
    localStorage.setItem(
      'shipde_merchant',
      JSON.stringify({ id: 'stationery', name: 'Văn phòng phẩm An Bình' })
    );
  }, user);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.route('**/*', async (route) => {
    const req = route.request();
    const { origin, pathname } = new URL(req.url());
    const method = req.method();
    if (origin === baseURL && method === 'GET') {
      if (!production && pathname === screen) {
        return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' });
      }
      if (
        production &&
        (pathname === screen ||
          pathname.startsWith('/_next/') ||
          pathname === '/favicon.ico' ||
          req.headers().rsc === '1')
      )
        return route.continue();
    }
    if (origin === 'https://fonts.googleapis.com' && pathname === '/css2' && method === 'GET') {
      return route.fulfill({ contentType: 'text/css', body: '' });
    }
    if (origin === baseURL && method === 'GET' && pathname === '/api/v1/me') {
      return route.fulfill({ json: { data: user } });
    }
    if (origin === baseURL && method === 'GET' && pathname === '/api/v1/roles') {
      return route.fulfill({
        json: {
          data: {
            roles: [
              {
                code: 'OWNER',
                is_system: true,
                permissions: user.permissions.map((code) => ({ code })),
              },
            ],
          },
        },
      });
    }
    if (origin === baseURL && method === 'GET' && pathname === list) {
      const result = pageFor({ page: '1', limit: '20' }, 1);
      return route.fulfill({
        json: { ...result, data: [{ ...business, canonical_address: storedChoice }] },
      });
    }
    if (origin === baseURL && method === 'POST' && pathname === preview) {
      checks.push(req.postDataJSON());
      return route.fulfill({
        json: {
          data: {
            status: 'AMBIGUOUS',
            requires_confirmation: true,
            reference_version: choice.reference_version,
            candidates: [candidate, alternate],
            unmatched_level: null,
          },
        },
      });
    }
    if (
      origin === baseURL &&
      ((method === 'PATCH' && pathname === list + '/' + business.id) ||
        (method === 'POST' && pathname === list))
    ) {
      writes.push({ method, path: pathname, body: req.postDataJSON() });
      return route.fulfill({
        status: method === 'POST' ? 201 : 200,
        json: { data: { ...business, ...req.postDataJSON() } },
      });
    }
    errors.push(method + ' ' + pathname);
    return route.abort();
  });
  await page.goto(baseURL + screen);
  if (!production) await page.addScriptTag({ content: script });
  return { writes, checks, errors };
}

async function confirmSecond(page: Page) {
  await page.getByRole('button', { name: 'Kiểm tra địa chỉ' }).click();
  await page.getByRole('radio', { name: /Xã An Bình/ }).check();
  await page.getByRole('button', { name: 'Xác nhận địa chỉ' }).click();
  const confirmed = page.getByTestId('warehouse-pickup-confirmed');
  await expect(confirmed.getByText('Xã An Bình', { exact: false })).toBeVisible();
  await expect(confirmed.getByText('Chi tiết kỹ thuật', { exact: true })).toBeVisible();
  await expect(confirmed.getByText(choice.reference_version, { exact: false })).toBeHidden();
}

async function capture(page: Page, info: TestInfo) {
  const confirmed = page.getByTestId('warehouse-pickup-confirmed');
  await confirmed.scrollIntoViewIfNeeded();
  await expect(confirmed).toBeInViewport();
  for (const surface of [
    page.locator('html'),
    page.getByRole('dialog'),
    page.locator('form').filter({ has: confirmed }),
  ]) {
    expect(await surface.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  const name = 'confirmed-pickup-' + page.viewportSize()!.width + '.png';
  const path = info.outputPath(name);
  await page.screenshot({ path });
  await info.attach(name, { path, contentType: 'image/png' });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test('create with a confirmed pickup at ' + viewport.width, async ({ page, baseURL }, info) => {
    await page.setViewportSize(viewport);
    const { writes, checks, errors } = await open(page, baseURL!);
    await page.getByTestId('create-warehouse-button').click();
    for (const [field, value] of Object.entries({
      name: business.name,
      code: 'VPP-02',
      'contact-name': business.contact_name,
      'contact-phone': business.contact_phone,
      'address-line': business.address_line,
    })) {
      await page.getByTestId('input-warehouse-' + field).fill(value);
    }
    await page.getByLabel(/Tỉnh\/Thành phố/).fill(business.city);
    await page.getByLabel(/Quận\/Huyện/).fill(business.district);
    await page.getByLabel(/Phường\/Xã/).fill(business.ward);
    await page.getByRole('button', { name: 'Kiểm tra địa chỉ' }).click();
    await expect(page.getByRole('radio')).toHaveCount(2);
    await page.getByTestId('submit-warehouse-button').click();
    await expect(
      page.getByText('Kho chưa được lưu. Chọn đúng địa chỉ lấy hàng rồi xác nhận.')
    ).toBeVisible();
    expect(writes).toEqual([]);
    await page.getByRole('radio', { name: /Xã An Bình/ }).check();
    await page.getByRole('button', { name: 'Xác nhận địa chỉ' }).click();
    if (production) await capture(page, info);
    await page.getByTestId('tab-return').click();
    await expect(page.getByTestId('warehouse-pickup-normalize')).toBeHidden();
    await page.getByTestId('submit-warehouse-button').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(checks).toEqual([
      { province: business.city, district: business.district, ward: business.ward },
    ]);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      method: 'POST',
      path: list,
      body: {
        city: business.city,
        district: business.district,
        ward: business.ward,
        canonical_address: choice,
      },
    });
    expect(errors).toEqual([]);
  });
}

test('legacy edit and changes after confirmation send only current pickup text', async ({
  page,
  baseURL,
}) => {
  const { writes, checks, errors } = await open(page, baseURL!);
  const edit = page.getByTestId('edit-warehouse-button-' + business.id);
  const submit = page.getByTestId('submit-warehouse-button');
  const ward = page.getByLabel(/Phường\/Xã/);
  for (const change of ['name', 'ward', 'street']) {
    await page.getByTestId('location-actions-' + business.id).click();
    await edit.click();
    await expect(ward).toHaveValue(business.ward);
    if (change === 'name') {
      await page.getByTestId('input-warehouse-name').fill('Kho giấy An Bình');
    } else {
      await confirmSecond(page);
      if (change === 'ward') await ward.fill('An Hòa');
      else await page.getByTestId('input-warehouse-address-line').fill('Lô 15, đường Nội Khu');
      await expect(page.getByTestId('warehouse-pickup-confirmed')).toHaveCount(0);
    }
    await submit.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const last = writes[writes.length - 1];
    expect(last.method).toBe('PATCH');
    expect(last.body).not.toHaveProperty('canonical_address');
    expect(last.body.ward).toBe(change === 'ward' ? 'An Hòa' : business.ward);
  }
  await page.getByTestId('location-actions-' + business.id).click();
  await edit.click();
  await confirmSecond(page);
  await submit.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toHaveLength(4);
  expect(writes[3].body.canonical_address).toEqual(choice);
  expect(checks).toHaveLength(3);
  expect(errors).toEqual([]);
});

test('a two-tier preview keeps the warehouse district text with a null district code', async ({
  page,
  baseURL,
}) => {
  const { writes, errors } = await open(page, baseURL!);
  await page.getByTestId('location-actions-' + business.id).click();
  await page.getByTestId('edit-warehouse-button-' + business.id).click();
  const checks: unknown[] = [];
  await page.route('**' + preview, (route) => {
    const draft = route.request().postDataJSON();
    checks.push(draft);
    const data = draft.district
      ? {
          status: 'NOT_FOUND',
          requires_confirmation: false,
          candidates: [],
          unmatched_level: 'DISTRICT',
        }
      : {
          status: 'MATCHED',
          requires_confirmation: false,
          candidates: [{ ...alternate, district: null }],
          unmatched_level: null,
        };
    return route.fulfill({
      json: { data: { ...data, reference_version: choice.reference_version } },
    });
  });
  const check = page.getByRole('button', { name: 'Kiểm tra địa chỉ' });
  await check.click();
  await page.getByRole('button', { name: 'Đối chiếu theo tỉnh và phường/xã' }).click();
  await check.click();
  await expect(page.getByTestId('warehouse-pickup-confirmed')).toBeVisible();
  await page.getByTestId('submit-warehouse-button').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(checks).toEqual([
    { province: business.city, district: business.district, ward: business.ward },
    { province: business.city, ward: business.ward },
  ]);
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({
    district: business.district,
    canonical_address: { ...choice, district_code: null },
  });
  expect(errors).toEqual([]);
});

test('a delayed match for the previous pickup cannot reach the warehouse write', async ({
  page,
  baseURL,
}) => {
  const { writes, errors } = await open(page, baseURL!, {
    ...choice,
    reference_version: 'previous-release',
  });
  await page.getByTestId('location-actions-' + business.id).click();
  await page.getByTestId('edit-warehouse-button-' + business.id).click();
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**' + preview, async (route) => {
    await waiting;
    await route.fulfill({
      json: {
        data: {
          status: 'MATCHED',
          requires_confirmation: false,
          reference_version: choice.reference_version,
          candidates: [candidate],
          unmatched_level: null,
        },
      },
    });
  });
  const requested = page.waitForRequest((req) => new URL(req.url()).pathname === preview);
  await page.getByRole('button', { name: 'Kiểm tra địa chỉ' }).click();
  await requested;
  await page.getByLabel(/Phường\/Xã/).fill('An Hòa');
  const finished = page.waitForEvent(
    'requestfinished',
    (req) => new URL(req.url()).pathname === preview
  );
  release();
  await finished;
  await page.getByTestId('submit-warehouse-button').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(writes[0].body.ward).toBe('An Hòa');
  expect(writes[0].body).not.toHaveProperty('canonical_address');
  expect(errors).toEqual([]);
});
