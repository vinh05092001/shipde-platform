'use client';

import React from 'react';
import Link from 'next/link';
import { PackagePlus } from 'lucide-react';
import { ShellTargets } from '@/components/shell/AppShell';

export const ORDER_INGESTION_HANDOFF_LABEL = 'Mở nhận đơn OMS/POS';

/**
 * Scoped dashboard handoff to the real FEAT-SRC-02 ingestion screen (/orders/ingestions).
 * Visibility follows the server-resolved ShellTargets grant (order:view_create), never client role.
 */
export function OrderIngestionHandoffLink() {
  const target = React.useContext(ShellTargets).find((item) => item.id === 'order-ingestions');
  if (!target) return null;
  return (
    <Link
      href={target.href}
      className="btn-secondary h-9 min-h-0 inline-flex items-center gap-1.5 text-xs shrink-0 py-0 px-3"
      title="Mở màn hình nhận lô đơn từ OMS/POS"
    >
      <PackagePlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{ORDER_INGESTION_HANDOFF_LABEL}</span>
    </Link>
  );
}
