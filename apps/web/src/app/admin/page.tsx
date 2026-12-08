'use client';

import Link from 'next/link';
import { useAuth } from '@/context/AuthContext';
import { useStoredToken } from '@/features/admin-jobs/useOutboxEvents';
import { Overview } from '@/features/admin-overview/Overview';

export default function AdminPage() {
  const { user, token, merchant, isHydrating, isAuthenticated } = useAuth();
  const stored = useStoredToken();
  if (isHydrating) return <p role="status">Đang tải tổng quan…</p>;
  if (
    !isAuthenticated ||
    !token ||
    stored !== token ||
    String(user?.role) !== 'PLATFORM_ADMIN' ||
    merchant?.id
  ) {
    return (
      <main className="mx-auto max-w-md space-y-4 px-4 py-12" data-testid="state-forbidden">
        <h1 className="text-xl font-bold">Truy cập bị từ chối (403)</h1>
        <p>Đăng nhập bằng tài khoản quản trị nền tảng để mở khu vực quản trị.</p>
        <Link
          href="/"
          className="btn-primary inline-flex focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Đăng nhập ngay
        </Link>
      </main>
    );
  }
  return <Overview key={token} token={token} />;
}
