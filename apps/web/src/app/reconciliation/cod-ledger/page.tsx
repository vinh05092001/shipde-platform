'use client';

import React from 'react';
import { CodLedgerList } from '@/features/cod-ledger/CodLedgerList';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';

export default function CodLedgerPage() {
  return (
    <SessionScreen
      title="Sổ COD theo vận đơn"
      intro="COD dự kiến của từng vận đơn đã giao so với số hãng báo trên bảng kê đã khớp chính xác. Khớp báo cáo hãng chưa có nghĩa là tiền đã về ngân hàng."
    >
      {(token, onSessionInvalid) => (
        <CodLedgerList key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
