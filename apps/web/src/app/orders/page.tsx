'use client';

import { useContext } from 'react';
import { ShellGrantsKnown, ShellTargets } from '@/components/shell/AppShell';
import { SectionIndexPage } from '@/components/shell/SectionIndexPage';
import { SourceOrderList } from '@/features/orders/source-order';

/**
 * SCR-ORD-01 `/orders`: the real source-order list for readers with `order:view`. Anyone else
 * keeps the section index, which opens the order screen they are granted or explains the gap.
 */
export default function Page() {
  const grantsKnown = useContext(ShellGrantsKnown);
  const canList = useContext(ShellTargets).some((target) => target.id === 'shipments');
  if (grantsKnown && canList)
    return (
      <main className="console-page">
        <SourceOrderList />
      </main>
    );
  return <SectionIndexPage section="orders" />;
}
