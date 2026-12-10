'use client';

import React from 'react';
import { ChartNoAxesCombined } from 'lucide-react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ExceptionOutcomesPanel } from '@/features/exception-outcomes/ExceptionOutcomesPanel';

export default function ExceptionOutcomesPage() {
  return (
    <SessionScreen
      title="Báo cáo xử lý đơn giao lỗi"
      headerIcon={ChartNoAxesCombined}
      discloseReference
      intro="Theo dõi tỷ lệ cứu đơn thành công, số đơn hoàn đã ngăn chặn và thời gian xử lý trung bình trong phạm vi của bạn."
    >
      {(token, onSessionInvalid) => (
        <ExceptionOutcomesPanel key={token} token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
