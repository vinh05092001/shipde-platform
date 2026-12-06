'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAuth } from '@/context/AuthContext';
import { ShieldAlert, ArrowRight, Store } from 'lucide-react';

export default function AdminPage() {
  const router = useRouter();
  const { user, isAuthenticated } = useAuth();

  const isPlatformAdmin = Boolean(user && (user.role as string) === 'PLATFORM_ADMIN');

  useEffect(() => {
    if (isAuthenticated && user && isPlatformAdmin) {
      router.replace('/admin/shops');
    }
  }, [isAuthenticated, user, isPlatformAdmin, router]);

  // Denied visitors see the recovery action when the shared shell renders this route.
  if (!isAuthenticated || !user || !isPlatformAdmin) {
    return (
      <main className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div
          data-testid="state-forbidden"
          className="max-w-md w-full bg-white rounded-xl shadow-lg border border-red-200 p-8 text-center"
        >
          <div className="w-16 h-16 bg-red-100 text-red-600 rounded-full flex items-center justify-center mx-auto mb-4">
            <ShieldAlert aria-hidden="true" className="w-8 h-8" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 mb-2">Truy cập bị từ chối (403)</h1>
          <p className="text-slate-600 text-sm mb-6 leading-relaxed">
            Đăng nhập bằng tài khoản quản trị nền tảng để mở khu vực quản trị.
          </p>
          <Link
            href="/"
            className="btn-primary inline-flex items-center justify-center gap-2 w-full py-2.5 px-4 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
          >
            Đăng nhập ngay
            <ArrowRight aria-hidden="true" className="w-4 h-4" />
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="text-center">
        <div
          aria-hidden="true"
          className="w-12 h-12 bg-indigo-100 text-indigo-600 rounded-xl flex items-center justify-center mx-auto mb-3 motion-safe:animate-spin"
        >
          <Store className="w-6 h-6" />
        </div>
        <p role="status" className="text-sm font-medium text-slate-600">
          Đang chuyển hướng tới Quản lý Cửa hàng...
        </p>
      </div>
    </main>
  );
}
