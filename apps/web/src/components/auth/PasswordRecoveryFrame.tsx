'use client';

import type { ReactNode } from 'react';
import { KeyRound } from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { SectionCard } from '@/components/ui/SectionCard';

export function PasswordRecoveryFrame({
  title,
  children,
  footer,
}: {
  title: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh flex-col justify-center bg-(--bg-app) px-4 py-8 sm:px-6">
      <div className="mx-auto grid w-full max-w-md gap-4">
        <p className="text-sm font-semibold text-(--text-secondary)">Ship Dễ</p>
        <PageHeader title={title} icon={KeyRound} />
        <SectionCard ariaLabel={title}>{children}</SectionCard>
        <div className="flex flex-wrap items-center justify-center gap-x-4 text-sm text-(--text-secondary)">
          {footer}
        </div>
      </div>
    </main>
  );
}
