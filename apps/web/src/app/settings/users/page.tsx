'use client';

import React from 'react';
import { UserManagementTab, UserManagementTabProps } from '@/components/UserManagementTab';
import { UserExportLauncher } from '@/features/exports';

/** The FEAT-COM-05 user export sits beside the staff management actions. */
export default function UsersSettingsPage(props?: UserManagementTabProps) {
  return (
    <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6">
      <UserManagementTab
        {...props}
        headerActions={props?.initialForbidden ? undefined : <UserExportLauncher />}
      />
    </div>
  );
}
