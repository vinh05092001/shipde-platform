'use client';

import React from 'react';
import Link from 'next/link';
import { AlertTriangle, Lock, RefreshCw } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { AuditEmpty } from './AuditFeedback';
import { AuditTable } from './AuditRow';
import { AuditFilterForm } from './AuditFilterForm';
import type { AuditLogError } from './api';
import { useAuditLog } from './useAuditLog';

const BUTTON = 'inline-flex h-10 items-center gap-2 rounded-md px-4';

function Locked({ error, onSignIn }: { error: AuditLogError; onSignIn: () => void }) {
  const session = error.kind === 'session';
  return (
    <div role="alert" data-testid={`audit-${error.kind}`}>
      <EmptyState
        icon={Lock}
        title={
          session
            ? 'Phiên đăng nhập không còn hiệu lực'
            : 'Bạn không có quyền xem nhật ký kiểm toán'
        }
        description={
          session
            ? 'Đăng nhập lại để tiếp tục xem nhật ký cửa hàng.'
            : 'Liên hệ chủ cửa hàng để được cấp quyền xem nhật ký trên toàn bộ cửa hàng.'
        }
        action={
          session ? (
            <Link href="/" className={`btn-primary ${BUTTON}`} onClick={onSignIn}>
              Đăng nhập lại
            </Link>
          ) : (
            <Link href="/" className={`btn-secondary ${BUTTON}`}>
              Về bàn điều khiển
            </Link>
          )
        }
      >
        <CorrelationId disclosure value={error.correlationId} />
      </EmptyState>
    </div>
  );
}

export interface AuditLogScreenProps {
  /** The stored session token; mount with `key` = token so another session starts empty. */
  token: string;
  /** Ends this session (only if it is still the stored one) before the login entry opens. */
  onSignIn: () => void;
}

/** SCR-AUDIT-01: the shop's audit log, newest first, with exact filters and keyset paging. */
export function AuditLogScreen({ token, onSignIn }: AuditLogScreenProps) {
  const { view, filters, lock, loading, apply, refresh, loadMore } = useAuditLog(token);
  if (lock) return <Locked error={lock} onSignIn={onSignIn} />;
  const filtered = filters.entityType !== null || filters.action !== null;

  let body: React.ReactNode;
  if (view.error?.kind === 'invalid_filter') {
    body = (
      <div role="alert" data-testid="audit-invalid-filter">
        <EmptyState
          variant="plain"
          icon={AlertTriangle}
          title="Bộ lọc không được chấp nhận"
          description="Kiểm tra mã đã nhập hoặc xóa lọc để xem lại nhật ký."
          action={
            <button
              type="button"
              className="btn-secondary"
              onClick={() => apply({ entityType: null, action: null })}
            >
              Xóa lọc
            </button>
          }
        >
          <CorrelationId disclosure value={view.error.correlationId} />
        </EmptyState>
      </div>
    );
  } else if (view.error) {
    body = (
      <div role="alert" data-testid="audit-error">
        <EmptyState
          variant="plain"
          icon={AlertTriangle}
          title="Không tải được nhật ký kiểm toán"
          description="Dữ liệu cửa hàng vẫn nguyên vẹn, bạn có thể thử tải lại nhật ký."
          action={
            <button type="button" className="btn-secondary" onClick={refresh}>
              Thử lại
            </button>
          }
        >
          <CorrelationId disclosure value={view.error.correlationId} />
        </EmptyState>
      </div>
    );
  } else if (!view.items) {
    body = (
      <div role="status" data-testid="audit-loading" className="space-y-2">
        <span className="sr-only">Đang tải nhật ký kiểm toán…</span>
        {[0, 1, 2, 3].map((row) => (
          <div
            key={row}
            aria-hidden="true"
            className="h-9 animate-pulse rounded bg-(--bg-subtle)"
          />
        ))}
      </div>
    );
  } else if (view.items.length === 0) {
    body = (
      <AuditEmpty
        prefix="audit"
        filtered={filtered}
        clear={() => apply({ entityType: null, action: null })}
        refresh={refresh}
      />
    );
  } else {
    body = (
      <>
        <AuditTable items={view.items} prefix="audit" />
        {view.moreError && (
          <p role="alert" data-testid="audit-more-error" className="text-sm">
            Không tải thêm được sự kiện. Các sự kiện đã hiển thị vẫn giữ nguyên.
          </p>
        )}
        {view.moreError && <CorrelationId disclosure value={view.moreError.correlationId} />}
        {view.nextCursor && (
          <button
            type="button"
            data-testid="audit-load-more"
            className={`btn-secondary ${BUTTON}`}
            disabled={view.loadingMore}
            onClick={loadMore}
          >
            {view.loadingMore ? 'Đang tải…' : view.moreError ? 'Thử tải thêm lại' : 'Tải thêm'}
          </button>
        )}
        <p data-testid="audit-count" className="text-xs text-(--text-secondary)">
          Đang hiển thị {view.items.length} sự kiện{view.nextCursor ? ', còn sự kiện cũ hơn' : ''}.
        </p>
        <CorrelationId disclosure value={view.correlationId} />
      </>
    );
  }

  return (
    <SectionCard
      title="Sự kiện cửa hàng"
      description="Mới nhất trước · Giờ Việt Nam"
      actions={
        <button
          type="button"
          data-testid="audit-refresh"
          className={`btn-secondary ${BUTTON}`}
          disabled={loading || view.loadingMore}
          onClick={refresh}
        >
          <RefreshCw aria-hidden="true" className="h-4 w-4" />
          Tải lại
        </button>
      }
    >
      <div className="space-y-4">
        <AuditFilterForm
          key={JSON.stringify([filters.entityType, filters.action])}
          applied={filters}
          pending={loading || view.loadingMore}
          onApply={apply}
        />
        {view.restarted && view.items && (
          <p role="status" className="text-sm text-(--status-warn-text)">
            Vị trí tải thêm không còn hợp lệ, nhật ký đã được tải lại từ sự kiện mới nhất.
          </p>
        )}
        {body}
      </div>
    </SectionCard>
  );
}
