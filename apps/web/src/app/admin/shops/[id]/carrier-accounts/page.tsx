'use client';

import { use } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';
import { SupportCarrierAccounts } from '@/features/carriers/accounts/SupportCarrierAccounts';

export default function ShopCarrierSupportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { token, user, isHydrating, logout } = useAuth();
  const current = useStoredToken();
  if (isHydrating) return <main aria-busy="true" className="min-h-48" />;
  if (!token || current !== token || String(user?.role) !== 'PLATFORM_ADMIN')
    return <main role="alert">Không có quyền truy cập trang hỗ trợ cửa hàng.</main>;
  return <SupportCarrierAccounts key={token + id} id={id} token={token} logout={logout} />;
}
