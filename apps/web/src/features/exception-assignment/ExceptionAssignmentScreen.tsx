'use client';

import { ArrowLeft, RefreshCw, UserCheck } from 'lucide-react';
import Link from 'next/link';
import { EmptyState } from '@/components/ui/EmptyState';
import { SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { ExceptionActionGate } from '@/features/exceptions/ExceptionActionGate';
import { ExceptionAssignmentPanel } from './ExceptionAssignmentPanel';

export function ExceptionAssignmentScreen({ caseId }: { caseId: string }) {
  return (
    <SessionScreen
      title="Phân công xử lý sự cố giao hàng"
      intro="Phân công hoặc bàn giao hồ sơ sự cố cho nhân sự trong phạm vi phụ trách."
      headerIcon={UserCheck}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <ExceptionActionGate
          key={`${token}:${caseId}`}
          caseId={caseId}
          token={token}
          onSessionInvalid={onSessionInvalid}
          renderFailure={({ kind, correlationId }, retry) => {
            const action =
              kind === 'error' ? (
                <button type="button" className="btn-secondary" onClick={retry}>
                  <RefreshCw aria-hidden="true" size={16} /> Thử lại
                </button>
              ) : (
                <Link href="/exceptions" className="btn-secondary">
                  <ArrowLeft aria-hidden="true" size={16} /> Về hộp công việc ngoại lệ
                </Link>
              );
            const details = correlationId ? (
              <>
                Mã tra cứu: <code className="break-all">{correlationId}</code>
              </>
            ) : undefined;
            const forbidden = kind === 'forbidden';
            const missing = kind === 'missing';
            return (
              <div role={kind === 'error' ? undefined : 'alert'}>
                <EmptyState
                  testId={
                    missing
                      ? 'state-record-not-found'
                      : forbidden
                        ? 'state-forbidden'
                        : 'state-error'
                  }
                  kind={missing ? 'filtered' : forbidden ? 'forbidden' : 'error'}
                  title={
                    missing
                      ? 'Không tìm thấy hồ sơ'
                      : forbidden
                        ? 'Bạn không có quyền xem hồ sơ'
                        : 'Chưa tải được hồ sơ sự cố giao hàng'
                  }
                  description={
                    missing
                      ? 'Hồ sơ sự cố không tồn tại hoặc không còn trong danh sách.'
                      : forbidden
                        ? 'Bạn chưa được cấp quyền xem hồ sơ sự cố giao hàng.'
                        : 'Dữ liệu chưa thay đổi. Hãy thử tải lại hồ sơ.'
                  }
                  action={action}
                  details={details}
                />
              </div>
            );
          }}
        >
          {(version) => (
            <ExceptionAssignmentPanel
              caseId={caseId}
              token={token}
              onSessionInvalid={onSessionInvalid}
              initialVersion={version}
            />
          )}
        </ExceptionActionGate>
      )}
    </SessionScreen>
  );
}
