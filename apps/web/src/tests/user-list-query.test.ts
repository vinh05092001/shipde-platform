import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_QUERY,
  EDIT_ROLE_OPTIONS,
  MAX_PAGE,
  MAX_SEARCH_LENGTH,
  ROLE_FILTER_OPTIONS,
  STATUS_FILTER_OPTIONS,
  isSearchTooLong,
  pageCount,
  readUserPage,
  searchCodePoints,
  userListPath,
  userRoleLabel,
  type UserListQuery,
} from '@/features/user-list/user-list-query';

const UID = (n: number) => `11111111-aaaa-4bbb-8ccc-${String(n).padStart(12, '0')}`;

const row = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: UID(n),
  full_name: `Nhân viên ${n}`,
  email: `u${n}@example.test`,
  phone: null,
  role: 'OPS_CSKH',
  custom_role_id: null,
  custom_role: null,
  status: 'ACTIVE',
  store_scopes: ['store-1'],
  warehouse_scopes: [],
  carrier_account_scopes: [],
  created_at: '2026-12-01T08:00:00.000Z',
  last_active_at: null,
  ...overrides,
});

const validBody = (sent: UserListQuery, total: number, rows: unknown[]) => ({
  data: rows,
  meta: {
    page: sent.page,
    limit: sent.limit,
    total,
    total_pages: Math.max(1, Math.ceil(total / sent.limit)),
    correlation_id: 'corr-unit-1',
  },
});

test('userListPath always sends explicit page and limit and supported query params only', () => {
  assert.equal(userListPath(DEFAULT_QUERY), '/api/v1/users?page=1&limit=20');
  assert.equal(
    userListPath({
      page: 3,
      limit: 50,
      sort: '-full_name',
      role: 'OPS_CSKH',
      status: 'PENDING_VERIFICATION',
      search: '  Nguyễn Hoa  ',
    }),
    '/api/v1/users?page=3&limit=50&sort=-full_name&role=OPS_CSKH&status=PENDING_VERIFICATION&search=Nguy%E1%BB%85n+Hoa'
  );
  // Blank or over-limit search is never sent on the wire.
  assert.equal(userListPath({ ...DEFAULT_QUERY, search: '   ' }), '/api/v1/users?page=1&limit=20');
  assert.equal(
    userListPath({ ...DEFAULT_QUERY, search: 'a'.repeat(MAX_SEARCH_LENGTH + 1) }),
    '/api/v1/users?page=1&limit=20'
  );
});

test('role options reconcile legacy STORE_MANAGER with canonical API roles and labels', () => {
  assert.deepEqual(
    ROLE_FILTER_OPTIONS.map((o) => o.value),
    ['ALL', 'OWNER', 'OPS_CSKH', 'ACCOUNTANT', 'WAREHOUSE']
  );
  assert.deepEqual(
    EDIT_ROLE_OPTIONS.map((o) => o.value),
    ['OWNER', 'OPS_CSKH', 'ACCOUNTANT', 'WAREHOUSE']
  );
  assert.deepEqual(
    STATUS_FILTER_OPTIONS.map((o) => o.value),
    ['ALL', 'ACTIVE', 'SUSPENDED', 'DISABLED', 'PENDING_VERIFICATION', 'INVITED']
  );
  assert.equal(userRoleLabel('OWNER'), 'Chủ Shop (Owner)');
  assert.equal(userRoleLabel('OPS_CSKH'), 'CSKH / Vận hành');
  assert.equal(userRoleLabel('OPS_CSKH', 'Quản lý kho miền Nam'), 'Quản lý kho miền Nam');
  assert.equal(userRoleLabel('ACCOUNTANT'), 'Kế toán');
  assert.equal(userRoleLabel('WAREHOUSE'), 'Thủ kho');
});

test('search length counts Unicode code points after trimming', () => {
  const padded100 = `  ${'😀'.repeat(100)}  `;
  assert.equal(searchCodePoints(padded100), 100);
  assert.equal(isSearchTooLong(padded100), false);
  assert.equal(isSearchTooLong('😀'.repeat(101)), true);
});

test('readUserPage accepts on-contract pages and rejects off-contract or contradictory responses', () => {
  const sent: UserListQuery = { ...DEFAULT_QUERY, page: 2, limit: 2 };
  const ok = readUserPage(validBody(sent, 3, [row(3, { status: 'suspended' })]), sent);
  assert.ok(ok);
  assert.equal(ok.total, 3);
  assert.equal(ok.totalPages, 2);
  assert.equal(ok.rows.length, 1);
  assert.equal(ok.rows[0].status, 'SUSPENDED');

  // Empty page past the end is valid so the hook can clamp to the last page.
  const pastEnd = readUserPage(validBody({ ...DEFAULT_QUERY, page: 3, limit: 20 }, 40, []), {
    ...DEFAULT_QUERY,
    page: 3,
    limit: 20,
  });
  assert.ok(pastEnd);
  assert.equal(pastEnd.rows.length, 0);

  // Off-contract rejections:
  assert.equal(readUserPage(null, sent), null);
  assert.equal(
    readUserPage(
      {
        data: [row(3)],
        meta: { page: 1, limit: 2, total: 3, total_pages: 2, correlation_id: 'c' },
      },
      sent
    ),
    null
  );
  assert.equal(
    readUserPage(
      {
        data: [row(3)],
        meta: { page: 2, limit: 2, total: 3, total_pages: 9, correlation_id: 'c' },
      },
      sent
    ),
    null
  );
  assert.equal(
    readUserPage(
      { data: [row(3)], meta: { page: 2, limit: 2, total: 3, total_pages: 2, correlation_id: '' } },
      sent
    ),
    null
  );
  // Contradicts offset: total 3 at limit 2 puts 1 row on page 2, not 0 or 2.
  assert.equal(readUserPage(validBody(sent, 3, []), sent), null);
  assert.equal(readUserPage(validBody(sent, 3, [row(3), row(4)]), sent), null);
  // Off-contract row fields:
  assert.equal(readUserPage(validBody(sent, 3, [row(3, { id: 'not-a-uuid' })]), sent), null);
  assert.equal(readUserPage(validBody(sent, 3, [row(3, { status: 'DELETED' })]), sent), null);
  assert.equal(
    readUserPage(validBody(sent, 3, [row(3, { created_at: '2026-02-30T00:00:00Z' })]), sent),
    null
  );
  assert.equal(readUserPage(validBody(sent, 3, [row(3, { store_scopes: 'bad' })]), sent), null);
});

test('pageCount clamps at API MAX_PAGE and floors at 1', () => {
  assert.equal(pageCount(0, 20), 1);
  assert.equal(pageCount(45, 20), 3);
  assert.equal(pageCount(250_000, 20), MAX_PAGE);
});
