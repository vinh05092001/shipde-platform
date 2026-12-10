'use client';

import { sessionFetch as fetch } from '@/lib/session-transport';
import { PermissionGate } from '@/components/shell/PermissionGate';
import React, { useState, useEffect, useCallback } from 'react';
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
  const token = typeof window !== 'undefined' ? localStorage.getItem('shipde_session_ref') : null;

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
  const [forbidden, setForbidden] = useState(false);
  const [editDenied, setEditDenied] = useState(false);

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
          setError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
          return;
        }
        throw new Error();
      }

      const json = await res.json();
      if (json.success && json.data) {
        setProfile(json.data);
      }
    } catch {
      setError('Hãy kiểm tra kết nối rồi tải lại hồ sơ.');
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
      if (res.status === 403) setEditDenied(true);
      throw new Error('Không thể lưu hồ sơ shop');
    }

    const json = await res.json();
    if (!json.success || !json.data) throw new Error('Không thể lưu hồ sơ shop');
    setProfile(json.data);
  };

  return (
    <div className="console-page min-w-0 space-y-4 md:px-6!">
      <ShopProfileForm
        initialProfile={profile}
        initialLoading={loading}
        forbidden={forbidden}
        initialCanEdit={derivedCanEdit && !editDenied}
        initialError={error}
        onSave={handleSave}
        onRefresh={fetchProfile}
      />
    </div>
  );
}
