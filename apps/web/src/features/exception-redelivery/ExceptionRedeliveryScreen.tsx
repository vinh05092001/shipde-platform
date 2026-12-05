'use client';

import React from 'react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ExceptionRedeliveryPanel } from './ExceptionRedeliveryPanel';

export function ExceptionRedeliveryScreen({
  caseId,
  initialVersion = 1,
}: {
  caseId: string;
  initialVersion?: number;
}) {
  return (
    <SessionScreen
      title="Yêu cầu giao lại đơn ngoại lệ"
      intro="Gửi lệnh giao lại có xác nhận hoặc hoàn tất quy trình kiểm tra thủ công cho ca giao thất bại."
    >
      {(token, onSessionInvalid) => (
        <ExceptionRedeliveryPanel
          key={`${token}:${caseId}`}
          caseId={caseId}
          initialVersion={initialVersion}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
