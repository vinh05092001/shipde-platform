// FEAT-USR-01: canonical /settings/users staff membership list and invitation entry
// production-route accessibility (WCAG 2.1 A/AA), responsive 1440x900 & 390x844
// screenshot/no-overflow evidence, search, empty state, valid invitation entry,
// and non-authorized state with narrowly scoped synthetic authenticated fixtures.
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo, test } from '@playwright/test';
import { warehouse } from './warehouse-list-fixtures';

const WCAG_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'mobile-390x844', width: 390, height: 844 },
] as const;

const OWNER_ID = '00000000-0000-4000-8000-000000000001';
const STAFF_ID = '00000000-0000-4000-8000-000000000002';
const WAREHOUSE_ID = '00000000-0000-4000-8000-000000000003';

const SYNTHETIC_USERS = [
  {
    id: OWNER_ID,
    full_name: 'Chủ shop mẫu',
    email: 'owner@example.test',
    phone: '0900000001',
    role: 'OWNER',
    custom_role_id: null,
    custom_role: null,
    status: 'ACTIVE',
    store_scopes: ['*'],
    warehouse_scopes: ['*'],
    carrier_account_scopes: [],
    created_at: '2026-12-01T08:00:00.000Z',
    last_active_at: null,
  },
  {
    id: STAFF_ID,
    full_name: 'Trần Thị Hoa',
    email: 'hoa.cskh@example.test',
    phone: '0900000002',
    role: 'OPS_CSKH',
    custom_role_id: null,
    custom_role: null,
    status: 'ACTIVE',
    store_scopes: ['store-01'],
    warehouse_scopes: ['wh-north'],
    carrier_account_scopes: [],
    created_at: '2026-12-02T08:00:00.000Z',
    last_active_at: null,
  },
];

interface SyntheticSession {
  id: string;
  full_name: string;
  role: 'OWNER' | 'WAREHOUSE';
  permissions: Array<{ code: string }>;
  store_scopes: string[];
  warehouse_scopes: string[];
}

function buildSyntheticToken(): string {
  const payload = Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64');
  return `e30.${payload}.fixture`;
}

async function seedSession(page: Page, origin: string, session: SyntheticSession, token: string) {
  await page.addInitScript(
    ({ targetOrigin, actor, authToken }) => {
      if (location.origin !== targetOrigin) return;
      localStorage.setItem('shipde_token', authToken);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({
          id: actor.id,
          full_name: actor.full_name,
          role: actor.role,
          store_scopes: actor.store_scopes,
          warehouse_scopes: actor.warehouse_scopes,
        })
      );
      localStorage.setItem(
        'shipde_merchant',
        JSON.stringify({ id: 'fixture-merchant-01', name: 'Cửa hàng mẫu' })
      );
    },
    { targetOrigin: origin, actor: session, authToken: token }
  );
}

async function captureEvidence(page: Page, testInfo: TestInfo, label: string) {
  const results = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .withTags(WCAG_AA_TAGS)
    .analyze();
  await testInfo.attach(`axe-${label}`, {
    body: JSON.stringify(
      { violations: results.violations, incomplete: results.incomplete },
      null,
      2
    ),
    contentType: 'application/json',
  });
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s) — ${v.help}`
  );
  expect(summary, `${label} WCAG 2.1 A/AA violations:\n${summary.join('\n')}`).toEqual([]);

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow, `${label} must not overflow horizontally`).toBeLessThanOrEqual(0);

  const screenshotPath = testInfo.outputPath(`${label}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: true });
  await testInfo.attach(label, { path: screenshotPath, contentType: 'image/png' });
}

test.use({ serviceWorkers: 'block' });

for (const viewport of VIEWPORTS) {
  test(
    `FEAT-USR-01 /settings/users: staff list, search, empty state, invitation entry, ` +
      `and Axe AA evidence (${viewport.name})`,
    async ({ page, baseURL }, testInfo) => {
      const origin = new URL(baseURL!).origin;
      const token = buildSyntheticToken();
      const errors: string[] = [];
      const userQueries: Array<Record<string, string>> = [];
      const invitePosts: Array<{
        body: Record<string, unknown>;
        authHeader: string | undefined;
      }> = [];
      const invitations: Array<Record<string, unknown>> = [];

      const ownerSession: SyntheticSession = {
        id: OWNER_ID,
        full_name: 'Chủ shop mẫu',
        role: 'OWNER',
        permissions: [{ code: 'iam:manage_users' }],
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
      };

      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await seedSession(page, origin, ownerSession, token);

      page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
      });

      await page.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());

        if (request.method() === 'GET' && url.hostname === 'fonts.googleapis.com') {
          return route.fulfill({ contentType: 'text/css', body: '' });
        }

        if (url.pathname.startsWith('/api/v1/')) {
          const corsHeaders = {
            'access-control-allow-origin': origin,
            'access-control-allow-headers': 'authorization, content-type',
            'access-control-allow-methods': 'GET, POST, OPTIONS',
          };
          if (request.method() === 'OPTIONS') {
            return route.fulfill({ status: 204, headers: corsHeaders });
          }

          if (url.pathname === '/api/v1/me' && request.method() === 'GET') {
            return route.fulfill({
              headers: corsHeaders,
              json: {
                data: {
                  id: ownerSession.id,
                  role: ownerSession.role,
                  custom_role_id: null,
                  store_scopes: ownerSession.store_scopes,
                  warehouse_scopes: ownerSession.warehouse_scopes,
                },
              },
            });
          }

          if (url.pathname === '/api/v1/roles' && request.method() === 'GET') {
            return route.fulfill({
              headers: corsHeaders,
              json: {
                data: {
                  roles: [
                    {
                      id: 'role-owner',
                      code: 'OWNER',
                      name: 'Chủ cửa hàng',
                      is_system: true,
                      permissions: ownerSession.permissions,
                    },
                  ],
                },
                meta: { correlation_id: 'corr-roles-owner' },
              },
            });
          }

          if (url.pathname === '/api/v1/users' && request.method() === 'GET') {
            const q = Object.fromEntries(url.searchParams);
            userQueries.push(q);
            const pageNum = Number(q.page || '1');
            const limit = Number(q.limit || '20');
            const term = (q.search || '').trim().toLowerCase();
            const filtered = term
              ? SYNTHETIC_USERS.filter(
                  (u) =>
                    u.full_name.toLowerCase().includes(term) || u.email.toLowerCase().includes(term)
                )
              : SYNTHETIC_USERS;
            return route.fulfill({
              headers: corsHeaders,
              json: {
                data: filtered,
                meta: {
                  page: pageNum,
                  limit,
                  total: filtered.length,
                  total_pages: Math.max(1, Math.ceil(filtered.length / limit)),
                  correlation_id: `corr-users-${userQueries.length}`,
                },
              },
            });
          }

          // The invite dialog (both viewports) and the mobile permission editor load the active
          // branch and warehouse directories.
          if (
            request.method() === 'GET' &&
            (url.pathname === '/api/v1/branches' || url.pathname === '/api/v1/warehouses')
          ) {
            const isBranch = url.pathname === '/api/v1/branches';
            expect(request.headers().authorization).toBe(`Bearer ${token}`);
            expect(Object.fromEntries(url.searchParams)).toEqual({
              page: '1',
              limit: '100',
              status: isBranch ? 'ACTIVE' : 'active',
            });
            return route.fulfill({
              headers: corsHeaders,
              json: {
                success: true,
                data: isBranch ? { branches: [], can_edit: true } : [warehouse(1)],
                meta: {
                  correlation_id: 'corr-staff-scope',
                  page: 1,
                  limit: 100,
                  total: isBranch ? 0 : 1,
                },
              },
            });
          }

          if (url.pathname === '/api/v1/invitations' && request.method() === 'POST') {
            const body = request.postDataJSON() as Record<string, unknown>;
            invitePosts.push({ body, authHeader: request.headers().authorization });
            const created = {
              id: 'inv-fixture-01',
              email: body.email ?? null,
              phone: body.phone ?? null,
              role: body.role ?? 'OPS_CSKH',
              store_scopes: body.store_scopes ?? [],
              warehouse_scopes: body.warehouse_scopes ?? [],
              status: 'PENDING',
              created_at: '2026-12-07T01:00:00.000Z',
              expires_at: '2026-12-14T01:00:00.000Z',
            };
            invitations.unshift(created);
            return route.fulfill({
              status: 201,
              headers: corsHeaders,
              json: { data: created, meta: { correlation_id: 'corr-invite-create' } },
            });
          }

          if (url.pathname === '/api/v1/invitations' && request.method() === 'GET') {
            return route.fulfill({
              headers: corsHeaders,
              json: { data: invitations, meta: { correlation_id: 'corr-invite-list' } },
            });
          }
        }

        if (url.origin === origin && request.method() === 'GET') {
          return route.continue();
        }

        errors.push(`unexpected request: ${request.method()} ${url.href}`);
        return route.abort();
      });

      const response = await page.goto('/settings/users');
      expect(response?.ok(), `GET /settings/users returned ${response?.status()}`).toBeTruthy();

      await expect(page.getByTestId('users-table')).toBeVisible();
      await expect(page.getByTestId(`user-row-${OWNER_ID}`)).toBeVisible();
      const staffRow = page.getByTestId(`user-row-${STAFF_ID}`);
      await expect(staffRow).toBeVisible();
      const identity = staffRow.getByTitle('Trần Thị Hoa · CSKH / Vận hành', { exact: true });
      const contact = staffRow.getByTitle('hoa.cskh@example.test', { exact: true });
      for (const line of [identity, contact]) {
        await expect(line).toBeVisible();
        await expect(line).toHaveCSS('white-space', 'nowrap');
        await expect(line).toHaveCSS('text-overflow', 'ellipsis');
      }
      await expect(page.getByTestId('user-count')).toHaveText('2');

      await captureEvidence(page, testInfo, `users-list-${viewport.name}`);

      if (viewport.width === 390) {
        const staffName = staffRow
          .getByText('Trần Thị Hoa', { exact: true })
          .filter({ visible: true });
        await staffRow.scrollIntoViewIfNeeded();
        // Visibility alone does not catch text covered by the sticky action column.
        await expect
          .poll(() =>
            staffName.evaluate((element) => {
              const { left, right, top, height } = element.getBoundingClientRect();
              return [left + 1, right - 1].every((x) =>
                element.contains(document.elementFromPoint(x, top + height / 2))
              );
            })
          )
          .toBe(true);
        await expect(
          staffRow.getByText('CSKH / Vận hành', { exact: true }).filter({ visible: true })
        ).toBeVisible();
        await staffRow.getByTestId(`row-actions-${STAFF_ID}`).click();
        await staffRow.getByRole('button', { name: 'Phân quyền cho Trần Thị Hoa' }).click();
        await expect(
          page.getByText('Trần Thị Hoa (hoa.cskh@example.test)', { exact: true })
        ).toBeVisible();
        await page.getByRole('button', { name: 'Đóng hộp thoại phân quyền' }).click();
      }

      // Search matching staff member.
      await page.getByTestId('user-search-input').fill('Hoa');
      await page.getByTestId('user-search-submit').click();
      await expect(page.getByTestId('user-count')).toHaveText('1');
      await expect(page.getByTestId(`user-row-${STAFF_ID}`)).toBeVisible();
      await expect(page.getByTestId(`user-row-${OWNER_ID}`)).toHaveCount(0);
      expect(userQueries.at(-1)?.search).toBe('Hoa');

      // Empty search state and filter recovery.
      await page.getByTestId('user-search-input').fill('khong-ton-tai');
      await page.getByTestId('user-search-submit').click();
      await expect(page.getByTestId('users-empty-state')).toBeVisible();
      await expect(page.getByTestId('users-empty-state').getByRole('heading')).toHaveText(
        'Không tìm thấy người dùng phù hợp với bộ lọc hiện tại.'
      );
      await captureEvidence(page, testInfo, `users-empty-search-${viewport.name}`);

      await page.getByTestId('users-clear-filters').click();
      await expect(page.getByTestId('user-count')).toHaveText('2');

      // Valid FEAT-USR-01 invitation entry action.
      await page.getByRole('button', { name: 'Mời nhân viên' }).click();
      await expect(page.getByRole('heading', { name: 'Mời thành viên mới' })).toBeVisible();
      await captureEvidence(page, testInfo, `users-invite-modal-${viewport.name}`);

      await page.locator('#invite-email').fill('moi.nhanvien@example.test');
      // Scopes come from the live lists (no free text); this shop has one warehouse, no branch.
      await page
        .getByTestId('invite-warehouse-scopes')
        .getByRole('checkbox', { name: 'Kho số 1 (WH-1)' })
        .check();
      await page.getByRole('button', { name: 'Gửi lời mời', exact: true }).click();

      await expect(page.getByText('Đã gửi lời mời thành công', { exact: true })).toBeVisible();
      await expect(page.getByText('moi.nhanvien@example.test', { exact: true })).toBeVisible();
      await expect(
        page
          .getByRole('row')
          .filter({ hasText: 'moi.nhanvien@example.test' })
          .getByText('Đang chờ xử lý', { exact: true })
      ).toBeVisible();

      expect(invitePosts).toHaveLength(1);
      expect(invitePosts[0]).toEqual({
        body: {
          email: 'moi.nhanvien@example.test',
          role: 'OPS_CSKH',
          store_scopes: [],
          warehouse_scopes: [warehouse(1).id],
        },
        authHeader: `Bearer ${token}`,
      });

      await captureEvidence(page, testInfo, `users-invite-sent-${viewport.name}`);
      expect(errors).toEqual([]);
    }
  );

  test(
    `FEAT-USR-01 /settings/users: non-authorized actor fails closed with Axe AA evidence ` +
      `(${viewport.name})`,
    async ({ page, baseURL }, testInfo) => {
      const origin = new URL(baseURL!).origin;
      const token = buildSyntheticToken();
      const errors: string[] = [];
      let usersListCalls = 0;

      const warehouseSession: SyntheticSession = {
        id: WAREHOUSE_ID,
        full_name: 'Thủ kho mẫu',
        role: 'WAREHOUSE',
        permissions: [],
        store_scopes: ['store-01'],
        warehouse_scopes: ['wh-north'],
      };

      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await seedSession(page, origin, warehouseSession, token);

      page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
      });

      await page.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());

        if (request.method() === 'GET' && url.hostname === 'fonts.googleapis.com') {
          return route.fulfill({ contentType: 'text/css', body: '' });
        }

        if (url.pathname.startsWith('/api/v1/')) {
          const corsHeaders = {
            'access-control-allow-origin': origin,
            'access-control-allow-headers': 'authorization, content-type',
            'access-control-allow-methods': 'GET, OPTIONS',
          };
          if (request.method() === 'OPTIONS') {
            return route.fulfill({ status: 204, headers: corsHeaders });
          }

          if (url.pathname === '/api/v1/me' && request.method() === 'GET') {
            return route.fulfill({
              headers: corsHeaders,
              json: {
                data: {
                  id: warehouseSession.id,
                  role: warehouseSession.role,
                  custom_role_id: null,
                  store_scopes: warehouseSession.store_scopes,
                  warehouse_scopes: warehouseSession.warehouse_scopes,
                },
              },
            });
          }

          if (url.pathname === '/api/v1/roles' && request.method() === 'GET') {
            return route.fulfill({
              headers: corsHeaders,
              json: {
                data: {
                  roles: [
                    {
                      id: 'role-warehouse',
                      code: 'WAREHOUSE',
                      name: 'Thủ kho',
                      is_system: true,
                      permissions: [],
                    },
                  ],
                },
                meta: { correlation_id: 'corr-roles-warehouse' },
              },
            });
          }

          if (url.pathname === '/api/v1/users') {
            usersListCalls += 1;
            return route.fulfill({
              status: 403,
              headers: corsHeaders,
              json: { error: { code: 'FORBIDDEN', message: 'Forbidden' } },
            });
          }
        }

        if (url.origin === origin && request.method() === 'GET') {
          return route.continue();
        }

        errors.push(`unexpected request: ${request.method()} ${url.href}`);
        return route.abort();
      });

      const response = await page.goto('/settings/users');
      expect(response?.ok(), `GET /settings/users returned ${response?.status()}`).toBeTruthy();

      await expect(page.getByTestId('users-forbidden-callout')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Không có quyền truy cập' })).toBeVisible();
      // The denied page offers no staff-management entry points at all.
      await expect(page.getByRole('button', { name: 'Mời nhân viên' })).toHaveCount(0);
      await expect(page.getByRole('tab', { name: /^Lời mời/ })).toHaveCount(0);
      await expect(page.getByTestId('users-table')).toHaveCount(0);
      expect(usersListCalls).toBe(0);

      await captureEvidence(page, testInfo, `users-forbidden-${viewport.name}`);
      expect(errors).toEqual([]);
    }
  );
}
