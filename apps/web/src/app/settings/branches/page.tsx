'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import React, { useCallback, useState } from 'react';
import { BranchManagementView } from '@/components/BranchManagementView';
import { BranchListPanel } from '@/features/branch-list/BranchListPanel';
import { requireBranchWrite } from '@/features/branch-list/branch-mutation-error';
import { BranchActivityPanel } from '@/features/branch-activity/BranchActivityPanel';
import { useStoredSessionToken } from '@/features/branch-activity/useBranchActivity';
import { useAuth } from '@/context/AuthContext';
import type { Branch, CreateBranchInput, UpdateBranchInput } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export interface BranchesSettingsPageProps {
  initialBranches?: Branch[] | null;
  initialLoading?: boolean;
  initialCanEdit?: boolean;
  initialError?: string | null;
  initialScopedStores?: string[] | null;
}

export default function BranchesSettingsPage({
  initialBranches = null,
  initialLoading,
  initialCanEdit,
  initialError = null,
  initialScopedStores = null,
}: BranchesSettingsPageProps) {
  const { user, logout } = useAuth();
  const token = typeof window !== 'undefined' ? localStorage.getItem('shipde_session_ref') : null;
  const storedToken = useStoredSessionToken();
  // Each open and each successful list refresh (every mutation ends with one) reads history again.
  const [listRevision, setListRevision] = useState(0);
  const onListLoaded = useCallback(() => setListRevision((value) => value + 1), []);
  const [activity, setActivity] = useState<{ branch: Branch; seq: number; revision: number }>();
  const activityBranch = activity?.branch;
  const openActivity = (branch: Branch) =>
    setActivity((prev) => ({ branch, seq: (prev?.seq ?? 0) + 1, revision: listRevision }));

  const closeActivity = () => {
    const id = activityBranch?.id;
    setActivity(undefined);
    // Return keyboard focus to the control that opened the history.
    if (id) {
      requestAnimationFrame(() =>
        (
          document.querySelector<HTMLElement>(`[data-testid="location-actions-${id}"]`) ??
          document.querySelector<HTMLElement>(`[data-testid="view-activity-button-${id}"]`)
        )?.focus()
      );
    }
  };

  // Edit rights are server-authoritative: the branches list endpoint returns
  // `can_edit`, derived from the actor's `iam:shop_config` permission. We never
  // infer capability from hardcoded role names, and we fail closed (false) until
  // the server resolves the actor's permissions.
  const derivedScopedStores =
    initialScopedStores !== null ? initialScopedStores : user?.store_scopes || null;

  // Create Branch Handler
  const handleCreate = async (input: CreateBranchInput) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/branches`, {
      method: 'POST',
      headers,
      body: JSON.stringify(input),
    });

    await requireBranchWrite(res, 'Không thể tạo mới chi nhánh');
  };

  // Update Branch Handler
  const handleUpdate = async (id: string, input: UpdateBranchInput) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/branches/${id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(input),
    });

    await requireBranchWrite(res, 'Không thể cập nhật chi nhánh');
  };

  // Activate Branch Handler
  const handleActivate = async (id: string) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/branches/${id}/activate`, {
      method: 'POST',
      headers,
    });

    if (!res.ok) {
      throw new Error('Không thể kích hoạt chi nhánh');
    }
  };

  // Deactivate Branch Handler
  const handleDeactivate = async (id: string) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/branches/${id}/deactivate`, {
      method: 'POST',
      headers,
    });

    if (!res.ok) {
      throw new Error('Không thể tạm ngưng chi nhánh');
    }
  };

  return (
    <main className="console-page space-y-4 md:p-6!">
      {/* Fixture props render a fixed list; otherwise the server pages it (FEAT-COM-02 B3). */}
      {initialBranches || initialError || initialLoading ? (
        <BranchManagementView
          branches={initialBranches ?? []}
          loading={!initialBranches && Boolean(initialLoading)}
          canEdit={initialCanEdit ?? false}
          scopedStores={derivedScopedStores}
          error={initialError}
          onViewActivity={openActivity}
        />
      ) : (
        <BranchListPanel
          scopedStores={derivedScopedStores}
          mutations={{
            onCreate: handleCreate,
            onUpdate: handleUpdate,
            onActivate: handleActivate,
            onDeactivate: handleDeactivate,
          }}
          onViewActivity={openActivity}
          onListLoaded={onListLoaded}
        />
      )}

      {activity && (
        <BranchActivityPanel
          key={`${storedToken ?? ''}:${activity.branch.id}:${activity.seq}:${listRevision}`}
          token={storedToken}
          branch={activity.branch}
          autoFocus={activity.revision === listRevision}
          onClose={closeActivity}
          onSignIn={logout}
        />
      )}
    </main>
  );
}
