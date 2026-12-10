'use client';

import Link from 'next/link';
import React, { useContext } from 'react';
import type { LucideIcon } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyState } from '@/components/ui/EmptyState';
import { landingPathForRole } from '@/components/auth/landing';
import { ForbiddenPanel } from '@/components/notifications/StatePanels';
import { useOptionalAuth } from '@/context/AuthContext';
import {
  ShellConfirmedRole,
  ShellGrantsKnown,
  ShellPermissions,
  ShellRefreshGrants,
  ShellTargets,
} from './AppShell';

export const PLATFORM_ADMIN_NOT_APPLICABLE = 'Không áp dụng cho quản trị nền tảng';
export const GRANTS_PENDING = 'Đang kiểm tra quyền…';

/** Prefer this session's /me role once the shell has loaded it. */
export function useIsPlatformAdmin() {
  const cachedRole = useOptionalAuth()?.user?.role;
  const confirmedRole = useContext(ShellConfirmedRole);
  return (confirmedRole ?? String(cachedRole)) === 'PLATFORM_ADMIN';
}

/**
 * Event audit 08/12 (P2): a shop screen opened by a role the API will refuse renders a clear
 * state instead of mounting the screen, so no request is sent only to come back 403.
 * - Platform Admin has no shop: shop-only screens say they do not apply and link to /admin.
 * - `permission`: a shop role without any of the accepted grants gets the forbidden state. Outside the shell
 *   (`ShellPermissions` is null) the screen renders and the API decides.
 * - While the shell could not load /me or /roles (`ShellGrantsKnown` is false) its `[]` is a
 *   placeholder, not a denial: the gate shows a neutral pending state, mounts nothing and sends
 *   nothing until the shell's own retry succeeds.
 * - The forbidden state offers "Kiểm tra lại quyền": it reloads the shell's grants in place, so a
 *   permission granted mid-session opens the screen without a page reload.
 */
export function PermissionGate({
  title,
  headerIcon,
  description,
  permission,
  message,
  children,
}: {
  title: string;
  headerIcon?: LucideIcon;
  description?: string;
  permission?: string | readonly string[];
  message?: string;
  children: React.ReactNode;
}) {
  const platformAdmin = useIsPlatformAdmin();
  const permissions = useContext(ShellPermissions);
  const grantsKnown = useContext(ShellGrantsKnown);
  const refreshGrants = useContext(ShellRefreshGrants);
  const home = useContext(ShellTargets)[0]?.href ?? '/dashboard';
  const required = typeof permission === 'string' ? [permission] : permission;
  const pending = !platformAdmin && !!permission && permissions !== null && !grantsKnown;
  const missing =
    required &&
    permissions !== null &&
    grantsKnown &&
    !required.some((code) => permissions.includes(code));
  const allowed = !platformAdmin && !pending && !missing;
  if (allowed && !headerIcon) return <>{children}</>;
  return (
    <main
      className={
        headerIcon
          ? 'console-page console-stack px-4 sm:px-6'
          : 'mx-auto max-w-3xl space-y-4 px-4 py-8 sm:px-6'
      }
    >
      {headerIcon ? (
        <PageHeader icon={headerIcon} title={title} description={description} />
      ) : (
        <h1 className="text-2xl font-bold">{title}</h1>
      )}
      {allowed ? (
        children
      ) : platformAdmin ? (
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
      ) : pending ? (
        <section
          role="status"
          data-testid="state-grants-pending"
          className="modern-card p-6 text-center text-muted-foreground"
        >
          <p>{GRANTS_PENDING}</p>
        </section>
      ) : headerIcon ? (
        <EmptyState
          kind="forbidden"
          testId="state-forbidden"
          description={message}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Link href={home} className="btn-secondary">
                Về trang đầu
              </Link>
              {refreshGrants && (
                <button type="button" className="btn-secondary" onClick={refreshGrants}>
                  Kiểm tra lại quyền
                </button>
              )}
            </div>
          }
        />
      ) : (
        <ForbiddenPanel
          message={message ?? 'Tài khoản chưa được cấp quyền dùng màn hình này.'}
          links={[{ href: home, label: 'Về trang đầu' }]}
          onRetry={refreshGrants}
        />
      )}
    </main>
  );
}
