'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ExpectedReturnsPanel } from '@/features/expected-returns/ExpectedReturnsPanel';

export default function ExpectedReturnsPage() {
  return (
    <SessionScreen
      title="Hàng hoàn chờ nhập kho"
      intro="Danh sách các vận đơn đang chuyển hoàn hoặc hãng đã báo hoàn nhưng kho chưa xác nhận nhận hàng."
    >
      {(token, onSessionInvalid) => (
        <ExpectedReturnsPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
