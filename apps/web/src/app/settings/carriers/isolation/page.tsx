'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { CarrierIsolationPanel } from '@/features/carrier-isolation/CarrierIsolationPanel';

export default function CarrierIsolationPage() {
  return (
    <SessionScreen
      title="Cô lập lỗi tài khoản hãng"
      intro="Theo dõi trạng thái ngắt mạch và giới hạn kết nối theo từng tài khoản hãng và nghiệp vụ."
    >
      {(token, onSessionInvalid) => (
        <CarrierIsolationPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
