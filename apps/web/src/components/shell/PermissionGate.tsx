'use client';

import Link from 'next/link';
import React, { useContext } from 'react';
import { landingPathForRole } from '@/components/auth/landing';
import { ForbiddenPanel } from '@/components/notifications/StatePanels';
import { useOptionalAuth } from '@/context/AuthContext';
import { ShellPermissions, ShellTargets } from './AppShell';

export const PLATFORM_ADMIN_NOT_APPLICABLE = 'Không áp dụng cho quản trị nền tảng';

/**
 * Event audit 08/12 (P2): a shop screen opened by a role the API will refuse renders a clear
 * state instead of mounting the screen, so no request is sent only to come back 403.
 * - Platform Admin has no shop: shop-only screens say they do not apply and link to /admin.
 * - `permission`: a shop role without it gets the forbidden state. Outside the shell
 *   (`ShellPermissions` is null) the screen renders and the API decides.
 */
export function PermissionGate({
  title,
  permission,
  message,
  children,
}: {
  title: string;
  permission?: string;
  message?: string;
  children: React.ReactNode;
}) {
  const auth = useOptionalAuth();
  const permissions = useContext(ShellPermissions);
  const home = useContext(ShellTargets)[0]?.href ?? '/dashboard';
  const platformAdmin = String(auth?.user?.role ?? '') === 'PLATFORM_ADMIN';
  const missing = !!permission && permissions !== null && !permissions.includes(permission);
  if (!platformAdmin && !missing) return <>{children}</>;
  return (
    <main className="mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-bold">{title}</h1>
      {platformAdmin ? (
        <section
          role="status"
          data-testid="state-not-applicable"
          className="modern-card space-y-3 p-6 text-center"
        >
          <p className="font-semibold">{PLATFORM_ADMIN_NOT_APPLICABLE}</p>
          <Link href={landingPathForRole('PLATFORM_ADMIN')} className="btn-secondary inline-flex">
            Về trang quản trị
          </Link>
        </section>
      ) : (
        <ForbiddenPanel
          message={message ?? 'Tài khoản chưa được cấp quyền dùng màn hình này.'}
          links={[{ href: home, label: 'Về trang đầu' }]}
        />
      )}
    </main>
  );
}
