'use client';

import React from 'react';
import { NotFoundPanel } from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ExceptionRedeliveryPanel } from './ExceptionRedeliveryPanel';

const NOT_FOUND = (
  <NotFoundPanel
    message="Mã hồ sơ sự cố không hợp lệ hoặc không tồn tại."
    back={{ href: '/exceptions', label: 'Về hộp công việc ngoại lệ' }}
  />
);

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
      {(token, onSessionInvalid) =>
        // No case read API yet: only a malformed id is known to be missing before the form.
        !isUuid(caseId) ? (
          NOT_FOUND
        ) : (
          <ExceptionRedeliveryPanel
            key={`${token}:${caseId}`}
            caseId={caseId}
            initialVersion={initialVersion}
            token={token}
            onSessionInvalid={onSessionInvalid}
          />
        )
      }
    </SessionScreen>
  );
}
