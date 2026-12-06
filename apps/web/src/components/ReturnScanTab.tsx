'use client';

import React from 'react';
import Link from 'next/link';
import { ShellTargets } from './shell/AppShell';
import { ReturnEvidencePanel } from '@/features/return-evidence/ReturnEvidencePanel';
import { ReturnEvidenceListPanel } from '@/features/return-evidence/ReturnEvidenceListPanel';
import { ReturnIssuePanel } from '@/features/return-issues/ReturnIssuePanel';

export function ReturnScanTab() {
  const canReceive = React.useContext(ShellTargets).some((target) => target.id === 'returns');
  const heading = React.useRef<HTMLHeadingElement>(null);
  React.useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-bold">
          Quản lý nhập hoàn
        </h1>
        {canReceive && (
          <Link href="/returns/scan" className="btn-primary inline-flex">
            Mở bàn quét nhập hàng hoàn
          </Link>
        )}
      </div>
      <ReturnEvidencePanel />
      <ReturnEvidenceListPanel />
      <ReturnIssuePanel />
    </div>
  );
}
