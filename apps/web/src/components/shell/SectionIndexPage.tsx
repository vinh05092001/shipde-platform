'use client';

import { useContext, useEffect } from 'react';
import { ArrowRight, Landmark, LoaderCircle, LogIn } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { ShellTargets } from './AppShell';
import { sectionDestination, type SectionIndex } from './navigation';

export function SectionIndexPage({
  section,
  presentation,
}: {
  section: SectionIndex;
  presentation?: 'reconciliation';
}) {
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

  const opening = isHydrating || Boolean(token && href);
  if (presentation === 'reconciliation') {
    return <ReconciliationIndexState opening={opening} signedIn={Boolean(token)} />;
  }

  if (opening)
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

function ReconciliationIndexState({ opening, signedIn }: { opening: boolean; signedIn: boolean }) {
  return (
    <main className="console-page console-stack bg-(--bg-app) md:px-6!">
      <PageHeader title="Đối soát" icon={Landmark} />
      <SectionCard ariaLabel="Truy cập mục đối soát">
        {opening ? (
          <div
            role="status"
            aria-label="Đang mở mục"
            className="flex min-h-24 items-center justify-center gap-2 text-sm text-(--text-secondary)"
          >
            <LoaderCircle size={18} className="animate-spin text-(--primary)" aria-hidden="true" />
            <span>Đang mở mục đối soát…</span>
          </div>
        ) : (
          <EmptyState
            variant="plain"
            kind={signedIn ? 'forbidden' : 'first-use'}
            icon={signedIn ? undefined : LogIn}
            title={signedIn ? 'Thiếu quyền' : 'Hãy đăng nhập'}
            description={
              signedIn
                ? 'Liên hệ chủ cửa hàng để được cấp quyền đối soát.'
                : 'Đăng nhập để mở các mục đối soát được cấp quyền.'
            }
            action={
              <Link href="/" className={signedIn ? 'btn-secondary' : 'btn-primary'}>
                {signedIn ? 'Mở tổng quan' : 'Đăng nhập'}
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            }
          />
        )}
      </SectionCard>
    </main>
  );
}
