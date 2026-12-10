import { PermissionGate } from '@/components/shell/PermissionGate';
import React from 'react';
import { RoleDashboardPage } from '@/features/role-dashboard';

/** SCR-DASH-01 `/dashboard` (FEAT-DASH-01 Slice B). */
export default function DashboardPage() {
  return (
    <PermissionGate title="Tổng quan" permission="order:view">
      <RoleDashboardPage />
    </PermissionGate>
  );
}
