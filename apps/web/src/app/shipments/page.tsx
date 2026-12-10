'use client';

import { useContext } from 'react';
import { ShellGrantsKnown, ShellTargets } from '@/components/shell/AppShell';
import { SectionIndexPage } from '@/components/shell/SectionIndexPage';
import { ShipmentListPage } from '@/features/shipment-list';

/**
 * FEAT-SHP-08 Slice B `/shipments`: the real shipment list for readers with
 * `shipment:track_exceptions`. Anyone else keeps the shipment section index (FEAT-COM-01), which
 * opens label printing when granted or explains the gap.
 */
export default function Page() {
  const grantsKnown = useContext(ShellGrantsKnown);
  const canList = useContext(ShellTargets).some((target) => target.id === 'shipment-list');
  if (grantsKnown && canList) return <ShipmentListPage />;
  return <SectionIndexPage section="shipments" />;
}
