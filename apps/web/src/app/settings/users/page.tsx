'use client';

import React from 'react';
import { UserManagementTab, UserManagementTabProps } from '@/components/UserManagementTab';
import { UserExportLauncher } from '@/features/exports';

/** Navigation lives in the settings sub-menu; the FEAT-COM-05 B2a export sits in the header row. */
export default function UsersSettingsPage(props?: UserManagementTabProps) {
  return (
    <UserManagementTab
      {...props}
      headerActions={props?.initialForbidden ? undefined : <UserExportLauncher />}
    />
  );
}
