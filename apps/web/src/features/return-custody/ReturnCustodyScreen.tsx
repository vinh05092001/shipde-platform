'use client';

import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ReturnCustodyPanel } from './ReturnCustodyPanel';

export function ReturnCustodyScreen({ returnId }: { returnId: string }) {
  return (
    <SessionScreen
      title="Chuỗi lưu giữ hàng hoàn"
      intro="Theo dõi người đang giữ kiện hoàn, lịch sử bàn giao và dấu vết truy cập được niêm phong bất biến."
      headerIcon={ShieldCheck}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <ReturnCustodyPanel
          key={`${token}:${returnId}`}
          returnId={returnId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
