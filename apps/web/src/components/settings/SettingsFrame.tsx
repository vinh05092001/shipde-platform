'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { motion, useReducedMotion } from 'framer-motion';
import { ChevronLeft, ChevronRight, ShieldCheck, Store } from 'lucide-react';
import { ShellTargets } from '@/components/shell/AppShell';
import { personalTargets, type NavTarget } from '@/components/shell/navigation';
import { useAuth } from '@/context/AuthContext';
import { userRoleLabel } from '@/features/user-list/user-list-query';

/** Shell nav groups listed in the settings sub-menu, in display order. */
const SETTINGS_GROUPS = ['Nhân sự & Phân quyền', 'Cấu hình', 'Hỗ trợ'] as const;

interface MenuGroup {
  label: string;
  items: { href: string; label: string; icon: NavTarget['icon'] }[];
}

/** Server-granted targets only (ShellTargets); personal pages are open to every member. */
export function settingsMenu(targets: readonly NavTarget[]): MenuGroup[] {
  const groups: MenuGroup[] = SETTINGS_GROUPS.map((group) => ({
    label: group,
    items: targets.filter((t) => t.group === group && !t.href.includes('?')),
  }));
  groups.push({ label: 'Cá nhân', items: [...personalTargets] });
  return groups.filter((g) => g.items.length > 0);
}

function isCurrent(pathname: string, href: string, allHrefs: string[]): boolean {
  if (pathname === href) return true;
  if (!pathname.startsWith(href + '/')) return false;
  // A deeper menu entry (e.g. /settings/users/check-scope) owns its own path.
  return !allHrefs.some((h) => h !== href && h.startsWith(href + '/') && pathname.startsWith(h));
}

export function SettingsMenu({ groups, pathname }: { groups: MenuGroup[]; pathname: string }) {
  const hrefs = groups.flatMap((g) => g.items.map((i) => i.href));
  return (
    <nav aria-label="Mục cài đặt" className="space-y-5">
      {groups.map((group, groupIndex) => (
        <section key={group.label} aria-labelledby={`settings-group-${groupIndex}`}>
          <h2
            id={`settings-group-${groupIndex}`}
            className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500"
          >
            {group.label}
          </h2>
          <ul className="space-y-0.5">
            {group.items.map((item) => {
              const current = isCurrent(pathname, item.href, hrefs);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={current ? 'page' : undefined}
                    className={`flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-sm transition-colors duration-150 ${
                      current
                        ? 'bg-orange-50 font-semibold text-[#c23807]'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <item.icon size={16} aria-hidden="true" className="shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    <ChevronRight
                      size={14}
                      aria-hidden="true"
                      className="text-slate-400 lg:hidden"
                    />
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </nav>
  );
}

/** Current shop and the signed-in role, shown above every settings screen. */
export function SettingsScope() {
  const { merchant, user } = useAuth();
  if (!user) return <div className="h-7" aria-hidden="true" />;
  return (
    <p
      data-testid="settings-scope"
      className="flex h-7 min-w-0 items-center gap-3 text-xs text-slate-600"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5" title="Cửa hàng">
        <Store size={14} aria-hidden="true" className="shrink-0" />
        <span className="truncate font-semibold text-slate-800">{merchant?.name ?? '—'}</span>
      </span>
      <span className="inline-flex min-w-0 items-center gap-1.5" title="Vai trò">
        <ShieldCheck size={14} aria-hidden="true" className="shrink-0" />
        <span className="truncate">{userRoleLabel(user.role)}</span>
      </span>
    </p>
  );
}

export function SettingsFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  const targets = React.useContext(ShellTargets);
  const groups = settingsMenu(targets);
  const reduce = useReducedMotion();
  const isIndex = pathname === '/settings';

  return (
    <div data-settings-frame className="mx-auto flex max-w-[1600px] gap-6 px-4 py-5 sm:px-6">
      {!isIndex && (
        <aside className="sticky top-4 hidden w-60 shrink-0 self-start lg:block">
          <SettingsMenu groups={groups} pathname={pathname} />
        </aside>
      )}
      <div className="min-w-0 flex-1 space-y-4">
        <div className="flex items-center justify-between gap-3">
          {!isIndex && (
            <Link
              href="/settings"
              className="inline-flex min-h-10 shrink-0 items-center gap-1 whitespace-nowrap text-sm font-medium text-slate-600 lg:hidden"
            >
              <ChevronLeft size={16} aria-hidden="true" />
              Cài đặt
            </Link>
          )}
          <SettingsScope />
        </div>
        <motion.div
          key={pathname}
          // Opacity only: a transform would re-anchor the fixed-position dialogs inside.
          initial={reduce ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
        >
          {children}
        </motion.div>
      </div>
    </div>
  );
}
