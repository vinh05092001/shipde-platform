'use client';

import React from 'react';
import Link from 'next/link';
import { List, ScanBarcode } from 'lucide-react';
import { CollapseTechnicalReferences } from '@/components/notifications/StatePanels';
import { PermissionGate } from '@/components/shell/PermissionGate';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ReturnScanPanel } from '@/features/return-scans/ReturnScanPanel';

/** POST /api/v1/returns/scans needs shipment:receive_return; other roles get the denied state. */
export default function ReturnScanPage() {
  return (
    <CollapseTechnicalReferences.Provider value>
      <PermissionGate
        title="Quét hàng hoàn"
        permission="shipment:receive_return"
        message="Bạn không có quyền quét nhập hàng hoàn. Liên hệ chủ shop để được cấp quyền."
      >
        <SessionScreen
          title="Quét hàng hoàn"
          headerIcon={ScanBarcode}
          intro="Quét mã vận đơn khi kiện hoàn về kho để ghi nhận giờ nhận."
          secondaryActions={
            <Link href="/returns/expected" className="btn-secondary">
              <List aria-hidden="true" size={16} /> Xem hoàn chờ nhập
            </Link>
          }
        >
          {(token, onSessionInvalid) => (
            <ReturnScanPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
          )}
        </SessionScreen>
      </PermissionGate>
    </CollapseTechnicalReferences.Provider>
  );
}
