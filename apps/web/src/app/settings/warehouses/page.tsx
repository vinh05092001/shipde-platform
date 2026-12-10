'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import React, { useState } from 'react';
import { WarehouseExportDialog } from '@/features/exports/WarehouseExportDialog';
import { WarehouseManagementView } from '@/components/WarehouseManagementView';
import { warehouseSaveError } from './pickup-error';
import { WarehouseListPanel } from '@/features/warehouse-list/WarehouseListPanel';
import { useAuth } from '@/context/AuthContext';
import {
  WarehouseExportTrigger,
  useShopConfigPermission,
} from '@/features/exports/WarehouseExportLauncher';
import type { Warehouse, CreateWarehouseInput, UpdateWarehouseInput } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export interface WarehousesSettingsPageProps {
  initialWarehouses?: Warehouse[] | null;
  initialLoading?: boolean;
  initialCanEdit?: boolean;
  initialError?: string | null;
  initialScopedWarehouses?: string[] | null;
}

export default function WarehousesSettingsPage({
  initialWarehouses = null,
  initialLoading = false,
  initialCanEdit,
  initialError = null,
  initialScopedWarehouses = null,
}: WarehousesSettingsPageProps) {
  const { user } = useAuth();
  const [exportToken, setExportToken] = useState<string | null>(null);
  const canBulkEdit = useShopConfigPermission();
  const token = typeof window !== 'undefined' ? localStorage.getItem('shipde_session_ref') : null;

  // Mutation access strictly requires the iam:shop_config permission, never defaults to true
  const derivedCanEdit =
    initialCanEdit !== undefined
      ? initialCanEdit
      : canBulkEdit ||
        Boolean(
          user &&
            Array.isArray((user as any).permissions) &&
            (user as any).permissions.includes('iam:shop_config')
        );

  const derivedScopedWarehouses =
    initialScopedWarehouses !== null ? initialScopedWarehouses : user?.warehouse_scopes || null;

  // Create Warehouse Handler
  const handleCreate = async (input: CreateWarehouseInput) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/warehouses`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    });

    if (!res.ok) {
      throw await warehouseSaveError(res, 'Không thể tạo mới kho hàng');
    }
  };

  // Update Warehouse Handler
  const handleUpdate = async (id: string, input: UpdateWarehouseInput) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/warehouses/${id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(input),
    });

    if (!res.ok) {
      throw await warehouseSaveError(res, 'Không thể cập nhật kho hàng');
    }
  };

  // Set Default Warehouse Handler
  const handleSetDefault = async (id: string) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/warehouses/${id}/default`, {
      method: 'POST',
      headers,
    });

    if (!res.ok) {
      throw new Error('Không thể đặt kho mặc định');
    }
  };

  // Deactivate Warehouse Handler
  const handleDeactivate = async (id: string) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/warehouses/${id}`, {
      method: 'DELETE',
      headers,
    });

    if (!res.ok) {
      throw new Error('Không thể tạm ngưng kho hàng');
    }
  };

  // Activate Warehouse Handler
  const handleActivate = async (id: string) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/warehouses/${id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ status: 'active' }),
    });

    if (!res.ok) {
      throw new Error('Không thể kích hoạt lại kho hàng');
    }
  };

  const exportAction = canBulkEdit && (
    <WarehouseExportTrigger onOpen={() => setExportToken(token)} />
  );
  return (
    <main className="console-page space-y-4 md:p-6!">
      {/* Fixture props render a fixed list; otherwise the server pages it (FEAT-COM-02 B1). */}
      {initialWarehouses || initialError || initialLoading ? (
        <WarehouseManagementView
          headerExtra={exportAction}
          warehouses={initialWarehouses ?? []}
          loading={!initialWarehouses && initialLoading}
          canEdit={derivedCanEdit}
          scopedWarehouses={derivedScopedWarehouses}
          error={initialError}
        />
      ) : (
        <WarehouseListPanel
          headerExtra={exportAction}
          canBulkEdit={canBulkEdit}
          canEdit={derivedCanEdit}
          scopedWarehouses={derivedScopedWarehouses}
          mutations={{
            onCreate: handleCreate,
            onUpdate: handleUpdate,
            onSetDefault: handleSetDefault,
            onActivate: handleActivate,
            onDeactivate: handleDeactivate,
          }}
        />
      )}
      {canBulkEdit && token && exportToken === token && (
        <WarehouseExportDialog onClose={() => setExportToken(null)} />
      )}
    </main>
  );
}
