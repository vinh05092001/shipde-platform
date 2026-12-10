'use client';

import { PermissionGate } from '@/components/shell/PermissionGate';
import React, { useState, useEffect, useCallback } from 'react';
import { ShieldAlert } from 'lucide-react';
import { ShopProfileForm } from '@/components/ShopProfileForm';
import { useAuth } from '@/context/AuthContext';
import type { ShopProfile, UpdateShopProfileInput } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export interface ShopSettingsPageProps {
  initialProfile?: ShopProfile | null;
  initialLoading?: boolean;
  initialCanEdit?: boolean;
  initialError?: string | null;
}

export default function ShopSettingsPage(props: ShopSettingsPageProps) {
  return (
    <PermissionGate title="Hồ sơ shop" permission={['iam:shop_view', 'iam:shop_config']}>
      <ShopSettingsPageContent {...props} />
    </PermissionGate>
  );
}

function ShopSettingsPageContent({
  initialProfile = null,
  initialLoading,
  initialCanEdit,
  initialError = null,
}: ShopSettingsPageProps) {
  const { user } = useAuth();
  const token = typeof window !== 'undefined' ? localStorage.getItem('shipde_token') : null;

  // By default, OWNER and OPS_CSKH can edit, WAREHOUSE/ORDER_OPERATOR cannot
  const derivedCanEdit =
    initialCanEdit !== undefined
      ? initialCanEdit
      : user
        ? user.role === 'OWNER' || user.role === 'OPS_CSKH'
        : true;

  const [profile, setProfile] = useState<ShopProfile | null>(initialProfile);
  const [loading, setLoading] = useState<boolean>(
    initialProfile ? false : (initialLoading ?? true)
  );
  const [error, setError] = useState<string | null>(initialError);
  // 403 is its own state: no empty form, banner stack or retry under it (and no layout shift).
  const [forbidden, setForbidden] = useState(false);

  const fetchProfile = useCallback(async () => {
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const res = await fetch(`${API_BASE}/api/v1/shops/profile`, { headers });
      if (!res.ok) {
        if (res.status === 403) {
          setForbidden(true);
          return;
        }
        if (res.status === 401) {
          throw new Error('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
        }
        const errJson = await res.json().catch(() => null);
        throw new Error(errJson?.error?.message || 'Không thể tải hồ sơ shop');
      }

      const json = await res.json();
      if (json.success && json.data) {
        setProfile(json.data);
      }
    } catch (err: any) {
      setError(err?.message || 'Lỗi khi tải thông tin cửa hàng');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!initialProfile) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- initial shop profile fetch
      void fetchProfile();
    }
  }, [initialProfile, fetchProfile]);

  const handleSave = async (data: UpdateShopProfileInput) => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_BASE}/api/v1/shops/profile`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(data),
    });

    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      throw new Error(errJson?.error?.message || 'Không thể lưu hồ sơ shop');
    }

    const json = await res.json();
    if (json.success && json.data) {
      setProfile(json.data);
    }
  };

  if (forbidden) {
    return (
      <div
        role="status"
        data-testid="shop-profile-forbidden-state"
        className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-700"
      >
        <ShieldAlert className="h-5 w-5 shrink-0 text-amber-600" aria-hidden="true" />
        <h1 className="sr-only">Hồ sơ shop</h1>
        <span>Bạn không có quyền xem hồ sơ shop.</span>
      </div>
    );
  }

  return (
    <div className="max-w-7xl space-y-4">
      <ShopProfileForm
        initialProfile={profile}
        initialLoading={loading}
        initialCanEdit={derivedCanEdit}
        initialError={error}
        onSave={handleSave}
        onRefresh={fetchProfile}
      />
    </div>
  );
}
