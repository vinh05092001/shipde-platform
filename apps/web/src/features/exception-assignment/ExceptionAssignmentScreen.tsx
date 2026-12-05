'use client';

import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ExceptionAssignmentPanel } from './ExceptionAssignmentPanel';

export function ExceptionAssignmentScreen({ caseId }: { caseId: string }) {
  return (
    <SessionScreen
      title="Phân công xử lý sự cố giao hàng"
      intro="Bàn giao hoặc nhận trách nhiệm xử lý hồ sơ sự cố theo phạm vi kho/chi nhánh với kiểm soát phiên bản chống ghi đè."
    >
      {(token, onSessionInvalid) => (
        <ExceptionAssignmentPanel
          caseId={caseId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
