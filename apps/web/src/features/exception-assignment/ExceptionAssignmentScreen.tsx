'use client';

import { NotFoundPanel } from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ExceptionAssignmentPanel } from './ExceptionAssignmentPanel';

const NOT_FOUND = (
  <NotFoundPanel
    message="Mã hồ sơ sự cố không hợp lệ hoặc không tồn tại."
    back={{ href: '/exceptions', label: 'Về hộp công việc ngoại lệ' }}
  />
);

export function ExceptionAssignmentScreen({ caseId }: { caseId: string }) {
  return (
    <SessionScreen
      title="Phân công xử lý sự cố giao hàng"
      intro="Bàn giao hoặc nhận trách nhiệm xử lý hồ sơ sự cố theo phạm vi kho/chi nhánh với kiểm soát phiên bản chống ghi đè."
    >
      {(token, onSessionInvalid) =>
        // No case read API yet: only a malformed id is known to be missing before the form.
        !isUuid(caseId) ? (
          NOT_FOUND
        ) : (
          <ExceptionAssignmentPanel
            caseId={caseId}
            token={token}
            onSessionInvalid={onSessionInvalid}
          />
        )
      }
    </SessionScreen>
  );
}
