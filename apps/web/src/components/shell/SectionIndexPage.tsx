'use client';

import { useContext, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { ShellTargets } from './AppShell';
import { sectionDestination, type SectionIndex } from './navigation';

export function SectionIndexPage({ section }: { section: SectionIndex }) {
  const { token, isHydrating } = useAuth();
  const targets = useContext(ShellTargets);
  const router = useRouter();
  const href = sectionDestination(section, targets);
  useEffect(() => {
    if (!isHydrating && token && href) {
      const destination = new URL(href, window.location.origin);
      for (const [key, value] of new URLSearchParams(window.location.search)) {
        if (key !== 'view' && key !== 'section') destination.searchParams.append(key, value);
      }
      router.replace(destination.pathname + destination.search);
    }
  }, [href, isHydrating, router, token]);

  if (isHydrating || (token && href))
    return (
      <main
        role="status"
        aria-label="Đang mở mục"
        className="m-6 h-28 rounded-lg bg-(--bg-subtle)"
      />
    );
  return (
    <main className="modern-card m-6 space-y-3 p-5">
      <h1 className="text-xl font-semibold">{token ? 'Thiếu quyền' : 'Hãy đăng nhập'}</h1>
      <Link href="/" className="btn-primary">
        {token ? 'Mở tổng quan' : 'Đăng nhập'}
      </Link>
    </main>
  );
}
