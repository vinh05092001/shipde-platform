'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Lock, RefreshCw } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { AuditChanges, hasChanges } from './AuditChanges';
import { AuditFilterForm } from './AuditFilterForm';
import type { AuditEntry, AuditFilters, AuditLogError } from './api';
import { useAuditLog } from './useAuditLog';
import { formatOccurredAt } from '@/features/branch-activity/format';

const BUTTON = 'inline-flex h-10 items-center gap-2 rounded-md px-4';
const NO_FILTERS: AuditFilters = { entityType: null, action: null };
const COLUMNS = ['Thời gian', 'Hành động', 'Loại đối tượng', 'Mã đối tượng', 'Người thực hiện'];

const Missing = ({ children }: { children: React.ReactNode }) => (
  <span className="italic text-(--text-muted)">{children}</span>
);

/** Never throws while rendering; the decoder already refuses a time the formatter cannot show. */
function showTime(iso: string): string {
  try {
    return formatOccurredAt(iso);
  } catch {
    return iso;
  }
}

function Row({ item }: { item: AuditEntry }) {
  const changes = hasChanges(item);
  return (
    <>
      <tr data-testid={`audit-row-${item.id}`} className="border-t border-(--border-subtle)">
        <td className="whitespace-nowrap px-3 py-2 tabular-nums">
          <time dateTime={item.occurred_at}>{showTime(item.occurred_at)}</time>
        </td>
        <td className="px-3 py-2 font-mono text-xs break-all">{item.action}</td>
        <td className="px-3 py-2 font-mono text-xs break-all">{item.entity_type}</td>
        <td className="px-3 py-2 font-mono text-xs break-all">
          {item.entity_id ?? <Missing>Không hiển thị (mã không chuẩn)</Missing>}
        </td>
        <td className="px-3 py-2 font-mono text-xs break-all">
          {item.actor_user_id ?? <Missing>Hệ thống hoặc không xác định</Missing>}
        </td>
      </tr>
      {changes && (
        <tr>
          <td colSpan={COLUMNS.length} className="px-3 pb-2">
            <AuditChanges item={item} />
          </td>
        </tr>
      )}
    </>
  );
}

function Locked({ error, onSignIn }: { error: AuditLogError; onSignIn: () => void }) {
  const session = error.kind === 'session';
  return (
    <section role="alert" data-testid={`audit-${error.kind}`} className="modern-card space-y-2 p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Lock aria-hidden="true" className="h-4 w-4 text-(--status-warn-text)" />
        {session
          ? 'Phiên đăng nhập không còn hiệu lực'
          : 'Bạn không có quyền xem nhật ký kiểm toán'}
      </h2>
      <p className="text-sm text-(--text-secondary)">
        {session
          ? 'Nhật ký đã được ẩn. Hãy đăng nhập lại để xem tiếp.'
          : 'Cần quyền xem nhật ký (audit:view) trên toàn bộ cửa hàng. Nhật ký đã được ẩn; liên hệ chủ shop nếu bạn cần quyền này.'}
      </p>
      <CorrelationId value={error.correlationId} />
      {session ? (
        <Link href="/" className={`btn-primary ${BUTTON}`} onClick={onSignIn}>
          Đăng nhập lại
        </Link>
      ) : (
        <Link href="/" className={`btn-secondary ${BUTTON}`}>
          Về bàn điều khiển
        </Link>
      )}
    </section>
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
  const [filters, setFilters] = useState<AuditFilters>(NO_FILTERS);
  const { view, lock, loading, refresh, loadMore } = useAuditLog(token, filters);
  if (lock) return <Locked error={lock} onSignIn={onSignIn} />;
  const filtered = filters.entityType !== null || filters.action !== null;

  let body: React.ReactNode;
  if (view.error?.kind === 'invalid_filter') {
    body = (
      <div role="alert" data-testid="audit-invalid-filter" className="space-y-1 text-sm">
        <p className="font-semibold">Bộ lọc không được chấp nhận</p>
        <p className="text-(--text-secondary)">Sửa giá trị lọc rồi lọc lại, hoặc xóa bộ lọc.</p>
        <CorrelationId value={view.error.correlationId} />
      </div>
    );
  } else if (view.error) {
    body = (
      <div role="alert" data-testid="audit-error" className="space-y-2">
        <p className="flex items-center gap-2 font-semibold">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 text-(--status-risk-text)" />
          Không tải được nhật ký kiểm toán
        </p>
        <p className="text-sm text-(--text-secondary)">
          Máy chủ chưa trả lời được. Nhật ký chỉ đọc nên không có dữ liệu nào bị thay đổi.
        </p>
        <CorrelationId value={view.error.correlationId} />
        <button type="button" className={`btn-secondary ${BUTTON}`} onClick={refresh}>
          Thử lại
        </button>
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
    body = filtered ? (
      <div data-testid="audit-filtered-empty" className="space-y-2 text-sm">
        <p>Không có sự kiện nào khớp bộ lọc.</p>
        <p className="text-(--text-secondary)">
          Bộ lọc so khớp chính xác tên đã ghi. Kiểm tra lại chữ hoa, chữ thường hoặc xóa bộ lọc.
        </p>
      </div>
    ) : (
      <p data-testid="audit-empty" className="text-sm text-(--text-secondary)">
        Cửa hàng chưa có sự kiện nào được ghi nhận. Các thao tác như tạo, sửa hoặc tạm ngưng chi
        nhánh sẽ xuất hiện tại đây.
      </p>
    );
  } else {
    body = (
      <>
        <div className="overflow-x-auto">
          <table data-testid="audit-table" className="w-full text-left text-sm">
            <caption className="sr-only">Sự kiện của cửa hàng, mới nhất trước</caption>
            <thead className="text-xs text-(--text-secondary)">
              <tr>
                {COLUMNS.map((column) => (
                  <th key={column} scope="col" className="px-3 py-2 font-medium">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.items.map((item) => (
                <Row key={item.id} item={item} />
              ))}
            </tbody>
          </table>
        </div>
        {view.moreError && (
          <p role="alert" data-testid="audit-more-error" className="text-sm">
            Không tải thêm được sự kiện. Các sự kiện đã hiển thị vẫn giữ nguyên.
          </p>
        )}
        {view.moreError && <CorrelationId value={view.moreError.correlationId} />}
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
        <CorrelationId value={view.correlationId} />
      </>
    );
  }

  return (
    <section aria-label="Nhật ký kiểm toán" className="modern-card space-y-4 p-5">
      <AuditFilterForm
        applied={filters}
        pending={loading || view.loadingMore}
        onApply={setFilters}
      />
      <div className="flex items-center justify-between gap-3">
        {view.restarted && view.items ? (
          <p role="status" className="text-sm text-(--status-warn-text)">
            Vị trí tải thêm không còn hợp lệ, nhật ký đã được tải lại từ sự kiện mới nhất.
          </p>
        ) : (
          <span />
        )}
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
      </div>
      {body}
    </section>
  );
}
