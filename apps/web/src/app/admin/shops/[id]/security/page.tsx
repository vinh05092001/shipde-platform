'use client';

import { use } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';
import { ShopSecurityPanel } from '@/features/shop-security/ShopSecurityPanel';

/** FEAT-ADM-07: platform admin security operations on one shop. */
export default function ShopSecurityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { token, user, isHydrating, logout } = useAuth();
  const current = useStoredToken();
  if (isHydrating) return <main aria-busy="true" className="min-h-48" />;
  if (!token || current !== token || String(user?.role) !== 'PLATFORM_ADMIN')
    return (
      <main role="alert" className="p-6">
        Không có quyền thao tác bảo mật.
      </main>
    );
  // A new session or shop remounts the panel, so no earlier answer can leak into it.
  return <ShopSecurityPanel key={token + id} id={id} token={token} logout={logout} />;
}
