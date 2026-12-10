'use client';

import { Lock } from 'lucide-react';
import Link from 'next/link';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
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
      <main className="console-page space-y-4 md:px-6!" data-testid="state-forbidden">
        <PageHeader
          title="Tổng quan nền tảng"
          icon={Lock}
          description="Khu vực dành cho quản trị viên nền tảng."
        />
        <EmptyState
          kind="forbidden"
          title="Truy cập bị từ chối (403)"
          description="Đăng nhập bằng tài khoản quản trị nền tảng để mở khu vực quản trị."
          action={
            <Link
              href="/"
              className="btn-primary inline-flex focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Đăng nhập ngay
            </Link>
          }
        />
      </main>
    );
  }
  return <Overview key={token} token={token} />;
}
