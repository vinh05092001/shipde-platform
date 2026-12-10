'use client';

import { Truck } from 'lucide-react';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ExceptionActionGate } from '@/features/exceptions/ExceptionActionGate';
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
      headerIcon={Truck}
      discloseReference
      title="Yêu cầu giao lại đơn ngoại lệ"
      intro="Gửi lệnh giao lại có xác nhận hoặc hoàn tất quy trình kiểm tra thủ công cho ca giao thất bại."
    >
      {(token, onSessionInvalid) => (
        <ExceptionActionGate
          key={`${token}:${caseId}`}
          caseId={caseId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        >
          {(version) => (
            <ExceptionRedeliveryPanel
              caseId={caseId}
              initialVersion={version ?? initialVersion}
              token={token}
              onSessionInvalid={onSessionInvalid}
            />
          )}
        </ExceptionActionGate>
      )}
    </SessionScreen>
  );
}
