import { expect, test, type Page, type Response } from '@playwright/test';
import {
  API,
  createUser,
  prisma,
  signIn,
  startListStack,
  stopStack,
  unexpectedRequests,
} from './live-stack';
import { seedList, type ListKey } from './list-fixtures';

test.beforeAll(startListStack);
test.afterAll(stopStack);
test.afterEach(() => expect(unexpectedRequests).toHaveLength(0));

const lists = {
  users: { pager: 'users', row: 'user-row-', unit: 'nhân sự', loading: 'users-loading-skeleton' },
  branches: {
    pager: 'branch',
    row: 'branch-item-',
    unit: 'chi nhánh',
    loading: 'branch-loading-state',
  },
  warehouses: {
    pager: 'warehouse',
    row: 'warehouse-card-',
    unit: 'kho',
    loading: 'warehouse-loading-state',
  },
} as const;

type Query = {
  page: number;
  limit: number;
  status?: string;
  role?: string;
  search?: string;
  sort?: string;
};
type SeedRow = { id: string; name: string };
const listResponse = (key: ListKey) => (response: Response) =>
  response.request().method() === 'GET' && response.url().split('?')[0] === `${API}/api/v1/${key}`;

/** Compare the network and rendered page independently to the authorized fixture rows. */
async function checkPage(
  page: Page,
  key: ListKey,
  query: Query,
  ordered: SeedRow[],
  action: () => Promise<unknown>
) {
  const [answer] = await Promise.all([page.waitForResponse(listResponse(key)), action()]);
  expect(answer.status()).toBe(200);
  const params = [...new URL(answer.url()).searchParams].sort();
  expect(params).toEqual(
    Object.entries(query)
      .map(([k, v]) => [k, String(v)])
      .sort()
  );
  const body = await answer.json();
  expect(body.meta).toMatchObject({ page: query.page, limit: query.limit, total: ordered.length });
  const rows = key === 'branches' ? body.data.branches : body.data;
  const expected = ordered.slice((query.page - 1) * query.limit, query.page * query.limit);
  expect(rows.map((row: SeedRow) => row.id)).toEqual(expected.map((row) => row.id));
  const ui = lists[key];
  const pages = Math.max(1, Math.ceil(ordered.length / query.limit));
  await expect(page.getByTestId(`${ui.pager}-page-status`)).toHaveText(
    `Trang ${query.page}/${pages} · ${ordered.length} ${ui.unit}`
  );
  const rendered = page.locator(`[data-testid^="${ui.row}"]`);
  await expect(rendered).toHaveCount(expected.length);
  if (expected.length) await expect(rendered).toContainText(expected.map((row) => row.name));
  expect(
    await rendered.evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')))
  ).toEqual(expected.map((row) => ui.row + row.id));
}

for (const key of ['users', 'branches', 'warehouses'] as const) {
  test(`AC-COM-02-11 ${key}: 200 scoped rows, server controls and recovery`, async ({ page }) => {
    const { actor, rows } = await seedList(key);
    await signIn(page, actor);
    const ui = lists[key];
    const initial = key === 'users' ? [...rows].reverse() : rows;
    const query: Query = { page: 1, limit: 20 };
    const check = (ordered: SeedRow[], action: () => Promise<unknown>) =>
      checkPage(page, key, query, ordered, action);
    const control = (id: string) => page.getByTestId(id);

    // Hold only the first GET until the loading state renders, then forward it to the API.
    let release!: () => void;
    const waiting = new Promise<void>((done) => {
      release = done;
    });
    await page.route(
      `${API}/api/v1/${key}?**`,
      async (route) => {
        await waiting;
        await route.continue();
      },
      { times: 1 }
    );
    await check(initial, async () => {
      try {
        await page.goto(`/settings/${key}`, { waitUntil: 'domcontentloaded' });
        await expect(control(ui.loading)).toBeVisible();
      } finally {
        release();
      }
    });

    query.limit = 50;
    await check(initial, () =>
      (key === 'users'
        ? control('users-page-size')
        : page.getByLabel('Số dòng mỗi trang', { exact: true })
      ).selectOption('50')
    );
    for (let next = 2; next <= 4; next++) {
      query.page = next;
      await check(initial, () => control(`${ui.pager}-page-next`).click());
    }
    await expect(control(`${ui.pager}-page-next`)).toBeDisabled();
    query.page = 1;

    if (key === 'users') {
      query.role = 'WAREHOUSE';
      const warehouseUsers = rows.filter((_, index) => (index + 1) % 2 === 0).reverse();
      await check(warehouseUsers, () => control('user-role-filter').selectOption('WAREHOUSE'));
    }
    query.status = { users: 'SUSPENDED', branches: 'INACTIVE', warehouses: 'inactive' }[key];
    const filtered = initial.filter((row) => row.inactive);
    await check(filtered, () => {
      return (
        key === 'users'
          ? control('user-status-filter')
          : page.getByRole('combobox', { name: 'Trạng thái', exact: true })
      ).selectOption(query.status!);
    });

    query.sort = key === 'users' ? 'full_name' : '-name';
    const sorted = [...filtered].reverse();
    await check(sorted, () =>
      (key === 'users'
        ? control('users-sort')
        : page.getByLabel('Sắp xếp', { exact: true })
      ).selectOption(query.sort!)
    );
    const refresh = control(key === 'users' ? 'user-refresh-btn' : `refresh-${key}-button`);
    await page.context().setOffline(true);
    try {
      await refresh.click();
      await expect(
        control(key === 'users' ? 'users-error-banner' : `${ui.pager}-list-error`)
      ).toBeVisible();
    } finally {
      await page.context().setOffline(false);
    }
    await check(sorted, () =>
      control(key === 'users' ? 'users-retry-button' : `${ui.pager}-list-retry`).click()
    );

    if (key === 'users') {
      query.limit = 10;
      await check(sorted, () => control('users-page-size').selectOption('10'));
      query.search = '19';
      await control('user-search-input').fill(query.search);
      await check(
        sorted.filter((row) => row.name.includes('19')),
        () => control('user-search-submit').click()
      );
      query.search = 'absent';
      await control('user-search-input').fill(query.search);
      await check([], () => control('user-search-submit').click());
    } else {
      await prisma.user.update({
        where: { id: actor.id },
        data: key === 'branches' ? { store_scopes: [] } : { warehouse_scopes: [] },
      });
      await check([], () => refresh.click());
    }
    await expect(control(`${ui.pager}-empty-state`)).toBeVisible();
  });

  test(`AC-COM-02-11 ${key}: access guard hides rows and totals`, async ({ page }) => {
    const actor = await createUser(key === 'branches' ? 'WAREHOUSE' : 'OPS_CSKH');
    await signIn(page, actor);
    // The warehouse list permits scoped shop members and rechecks that the actor is active.
    if (key === 'warehouses') {
      await prisma.user.update({ where: { id: actor.id }, data: { status: 'suspended' } });
    }
    const [answer] = await Promise.all([
      page.waitForResponse(listResponse(key)),
      page.goto(`/settings/${key}`),
    ]);
    expect(answer.status()).toBe(403);
    const body = await answer.json();
    expect(body.error.code).toBe('FORBIDDEN');
    expect(body.data).toBeUndefined();
    expect(body.meta).not.toHaveProperty('total');
    const ui = lists[key];
    await expect(page.getByTestId(`${ui.pager}-list-forbidden`)).toBeVisible();
    await expect(page.getByTestId(`${ui.pager}-pager`)).toHaveCount(0);
    await expect(page.locator(`[data-testid^="${ui.row}"]`)).toHaveCount(0);

    const anonymous = await page.evaluate(async (url) => {
      const response = await fetch(url, { credentials: 'omit' });
      const body = await response.json();
      return {
        status: response.status,
        code: body.error.code,
        rows: 'data' in body,
        total: 'total' in (body.meta ?? {}),
      };
    }, answer.url());
    expect(anonymous).toEqual({ status: 401, code: 'UNAUTHENTICATED', rows: false, total: false });
  });
}
