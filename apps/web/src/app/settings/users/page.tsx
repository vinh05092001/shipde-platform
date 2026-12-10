'use client';

import { PermissionGate } from '@/components/shell/PermissionGate';
import React from 'react';
import { UserManagementTab, UserManagementTabProps } from '@/components/UserManagementTab';
import { UserExportLauncher } from '@/features/exports';

/** The FEAT-COM-05 user export sits beside the staff management actions. */
export default function UsersSettingsPage(props?: UserManagementTabProps) {
  return (
    <PermissionGate title="Nhân viên & tài khoản">
      <div className="console-page px-4! md:px-6!">
        <UserManagementTab
          {...props}
          headerActions={props?.initialForbidden ? undefined : <UserExportLauncher />}
        />
      </div>
    </PermissionGate>
  );
}
