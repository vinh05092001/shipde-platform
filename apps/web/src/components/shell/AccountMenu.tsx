'use client';

import * as React from 'react';
import Link from 'next/link';
import { LogOut, type LucideIcon } from 'lucide-react';

import { Avatar } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export interface AccountMenuProps {
  fullName?: string | null;
  /** Vietnamese role label shown under the name ("Chủ shop", "Quản trị nền tảng"). */
  roleLabel?: string | null;
  targets: { href: string; label: string; icon: LucideIcon }[];
  onLogout: () => void;
  logoutPending?: boolean;
}

/**
 * Account menu on the shadcn DropdownMenu: avatar trigger, name and role, personal links and
 * "Đăng xuất". Radix supplies the menu roles, arrow-key movement, typeahead, Escape and focus
 * return. While sign-out runs the menu stays open and the item reads "Đang đăng xuất".
 *
 * The topbar (AppShell) still renders its <details> menu; swapping this in belongs with the
 * navy-theme topbar change so the app-shell specs move in the same PR.
 */
export function AccountMenu({
  fullName,
  roleLabel,
  targets,
  onLogout,
  logoutPending = false,
}: AccountMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-testid="account-menu-trigger"
        className="shell-icon-button gap-2 rounded-lg px-1.5 outline-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-[state=open]:bg-accent"
      >
        <span className="sr-only">Menu tài khoản</span>
        <Avatar name={fullName} size="md" />
        <span className="hidden max-w-32 truncate lg:inline">{fullName}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" data-testid="account-menu">
        <DropdownMenuLabel className="flex items-center gap-3 py-2">
          <Avatar name={fullName} size="lg" />
          <span className="min-w-0">
            <span className="block truncate">{fullName}</span>
            {roleLabel && (
              <span className="block truncate text-meta font-normal text-muted-foreground">
                {roleLabel}
              </span>
            )}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {targets.map((target) => (
            <DropdownMenuItem key={target.href} asChild>
              <Link href={target.href}>
                <target.icon aria-hidden="true" />
                {target.label}
              </Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={logoutPending}
          onSelect={(event) => {
            // Keep the menu open so the pending state stays visible until sign-out finishes.
            event.preventDefault();
            onLogout();
          }}
        >
          <LogOut aria-hidden="true" />
          {logoutPending ? 'Đang đăng xuất' : 'Đăng xuất'}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
