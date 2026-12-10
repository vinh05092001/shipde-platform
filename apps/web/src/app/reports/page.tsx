import { PermissionGate } from '@/components/shell/PermissionGate';
import React from 'react';
import { CarrierPerformancePage } from '@/features/carrier-performance';
import { CapabilityGate } from '@/features/shop-entitlements/capability-off';

/**
 * SCR-REPORT-01 `/reports` (FEAT-DASH-02 Slice B). FEAT-ADM-06 (QA 10/12 N1): when `/me` says the
 * platform switched CARRIER_PERFORMANCE_READ off, the page says so instead of a role refusal.
 */
export default function ReportsPage() {
  return (
    <CapabilityGate capability="CARRIER_PERFORMANCE_READ" title="Báo cáo hiệu suất hãng">
      <PermissionGate title="Báo cáo hiệu suất hãng" permission="shipment:track_exceptions">
        <CarrierPerformancePage />
      </PermissionGate>
    </CapabilityGate>
  );
}
