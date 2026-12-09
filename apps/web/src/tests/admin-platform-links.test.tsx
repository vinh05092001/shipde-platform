import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// QA 09/12 (P2): a platform admin is not offered shop-owner screens that answer 403.
let role = 'PLATFORM_ADMIN';
const logout = () => {};
const auth = () => ({ user: { role }, token: null, isHydrating: false, logout });
// Bun's module mock; the specifier is computed so the web tsconfig needs no Bun type package.
const bunTest = 'bun:test';
const { mock } = (await import(bunTest)) as {
  mock: { module: (specifier: string, factory: () => Record<string, unknown>) => void };
};
mock.module('@/context/AuthContext', () => ({ useAuth: auth, useOptionalAuth: auth }));

const { default: AdminJobsPage } = await import('../app/admin/jobs/page');
const { default: AuditLogPage } = await import('../app/admin/audit/page');

describe('platform admin links (QA 09/12)', () => {
  it('hides the owner-only notification recovery link from a platform admin', () => {
    role = 'PLATFORM_ADMIN';
    assert.ok(
      !renderToStaticMarkup(<AdminJobsPage />).includes('/admin/jobs/notification-deliveries')
    );
    role = 'OWNER';
    assert.ok(
      renderToStaticMarkup(<AdminJobsPage />).includes('/admin/jobs/notification-deliveries')
    );
  });

  it('tells a platform admin where shop audit logs live instead of the shop-owner refusal', () => {
    role = 'PLATFORM_ADMIN';
    const html = renderToStaticMarkup(<AuditLogPage />);
    assert.ok(html.includes('data-testid="audit-platform-admin"'));
    assert.ok(html.includes('href="/admin/shops"'));
    assert.ok(!html.includes('liên hệ chủ shop'));
    role = 'ACCOUNTANT';
    assert.ok(!renderToStaticMarkup(<AuditLogPage />).includes('audit-platform-admin'));
  });
});
