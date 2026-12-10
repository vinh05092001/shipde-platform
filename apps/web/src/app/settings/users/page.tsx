'use client';

import React from 'react';
import { UserManagementTab, UserManagementTabProps } from '@/components/UserManagementTab';
import { UserExportLauncher } from '@/features/exports';

/** The FEAT-COM-05 user export sits beside the staff management actions. */
export default function UsersSettingsPage(props?: UserManagementTabProps) {
  return (
    <div className="console-page">
      <UserManagementTab
        {...props}
        headerActions={props?.initialForbidden ? undefined : <UserExportLauncher />}
      />
    </div>
  );
}
