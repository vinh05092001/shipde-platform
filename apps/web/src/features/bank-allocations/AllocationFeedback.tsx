import Link from 'next/link';
import { AlertTriangle, CircleCheck, Lock } from 'lucide-react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { CapabilityOffPanel } from '@/features/shop-entitlements/capability-off';
import type { ActionFeedback } from './useAllocationActions';
import type { useAllocationQuery } from './useAllocationQuery';

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/settlement-batches', label: 'Về đợt đối soát' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

function technicalDetails(value: string | null) {
  return <CorrelationId disclosure value={value} />;
}

export function AllocationFeedback({ feedback }: { feedback: ActionFeedback }) {
  return (
    <>
      {feedback.kind !== 'none' && (
        <div
          className={`flex items-start gap-2 rounded-lg border px-4 py-3 text-sm ${
            feedback.kind === 'success'
              ? 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
              : 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
          }`}
        >
          {feedback.kind === 'success' ? (
            <CircleCheck size={18} aria-hidden="true" className="shrink-0" />
          ) : (
            <AlertTriangle size={18} aria-hidden="true" className="shrink-0" />
          )}
          <div className="min-w-0 space-y-1">
            <p role={feedback.kind === 'success' ? 'status' : 'alert'} className="break-words">
              {feedback.message}
            </p>
            {technicalDetails(feedback.correlationId)}
          </div>
        </div>
      )}
    </>
  );
}
export function AllocationQueryState({
  listState,
  retry,
}: {
  listState: ReturnType<typeof useAllocationQuery>['state'];
  retry: () => void;
}) {
  const recoveryLinks = FORBIDDEN_LINKS.map((link) => (
    <Link key={link.href} className="btn-secondary" href={link.href}>
      {link.label}
    </Link>
  ));

  return (
    <>
      {listState.kind === 'loading' && (
        <LoadingPanel label="Đang tải các khoản phân bổ và số dư…" />
      )}
      {listState.kind === 'forbidden' && (
        <div role="alert" data-testid="state-forbidden">
          <EmptyState
            icon={Lock}
            title="Bạn chưa có quyền xem phân bổ"
            description="Liên hệ người quản lý cửa hàng để được cấp quyền đối soát."
            action={<div className="flex flex-wrap justify-center gap-2">{recoveryLinks}</div>}
          >
            {technicalDetails(listState.correlationId)}
          </EmptyState>
        </div>
      )}
      {listState.kind === 'capability-off' && (
        <div>
          <CapabilityOffPanel capability={listState.capability} links={FORBIDDEN_LINKS} />
          {technicalDetails(listState.correlationId)}
        </div>
      )}
      {listState.kind === 'error' && (
        <div role="alert" data-testid="state-error">
          <EmptyState
            icon={AlertTriangle}
            title="Chưa tải được các khoản phân bổ"
            description={listState.message}
            action={
              <button type="button" className="btn-secondary" onClick={retry}>
                Thử lại
              </button>
            }
          >
            {technicalDetails(listState.correlationId)}
          </EmptyState>
        </div>
      )}
    </>
  );
}
