'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { CarrierSwitchPanel } from './CarrierSwitchPanel';

export function ShipmentCarrierSwitchScreen({ shipmentId }: { shipmentId: string }) {
  return (
    <SessionScreen
      title="Đổi hãng vận chuyển"
      intro="Kiểm tra điều kiện bàn giao và danh sách tài khoản hãng có thể chuyển đổi cho vận đơn."
    >
      {(token, onSessionInvalid) => (
        <CarrierSwitchPanel
          key={`${token}:${shipmentId}`}
          shipmentId={shipmentId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
