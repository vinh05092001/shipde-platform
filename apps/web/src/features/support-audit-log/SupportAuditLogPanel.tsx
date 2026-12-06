'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Filter, Lock, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { AuditChanges, hasChanges } from '@/features/audit-log/AuditChanges';
import { formatOccurredAt } from '@/features/branch-activity/format';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  type AuditEntry,
  EMPTY_SUPPORT_AUDIT_FILTERS,
  fetchSupportAuditLogs,
  mergeAuditItems,
  type SupportAuditDraft,
  type SupportAuditFilterField,
  type SupportAuditFilters,
  validateSupportAuditFilters,
} from './support-audit-log-api';

const BUTTON = 'inline-flex h-10 items-center gap-2 rounded-md px-4';
const COLUMNS = ['Thời gian', 'Hành động', 'Loại đối tượng', 'Mã đối tượng', 'Người thực hiện'];

type LockState = {
  kind: 'consent_required' | 'forbidden';
  correlationId: string | null;
};

type ViewState =
  | { status: 'loading' }
  | { status: 'invalid_shop' }
  | { status: 'invalid_filter'; correlationId: string | null }
  | { status: 'unavailable'; correlationId: string | null }
  | {
      status: 'ready';
      items: AuditEntry[];
      nextCursor: string | null;
      correlationId: string;
      restarted: boolean;
      loadingMore: boolean;
      moreError: string | null;
      moreCorrelationId: string | null;
    };

function showTime(iso: string): string {
  try {
    return formatOccurredAt(iso);
  } catch {
    return iso;
  }
}

const Missing = ({ children }: { children: React.ReactNode }) => (
  <span className="italic text-(--text-muted)">{children}</span>
);

function AuditRow({ item }: { item: AuditEntry }) {
  const changes = hasChanges(item);
  return (
    <>
      <tr
        data-testid={`support-audit-row-${item.id}`}
        className="border-t border-(--border-subtle)"
      >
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

function LockedNotice({ lock }: { lock: LockState }) {
  const isConsent = lock.kind === 'consent_required';
  return (
    <section
      role="alert"
      data-testid={isConsent ? 'support-audit-consent-required' : 'support-audit-forbidden'}
      className="modern-card space-y-2 p-5"
    >
      <h2 className="flex items-center gap-2 font-semibold">
        <Lock aria-hidden="true" className="h-4 w-4 text-(--status-warn-text)" />
        {isConsent
          ? 'Cửa hàng chưa cấp quyền truy cập hỗ trợ còn hiệu lực'
          : 'Tài khoản không có quyền vận hành nền tảng'}
      </h2>
      <p className="text-sm text-(--text-secondary)">
        {isConsent
          ? 'Cửa hàng này chưa bật quyền truy cập hỗ trợ, quyền đã hết hạn/đã thu hồi hoặc mã cửa hàng không hợp lệ. Nhật ký chỉ mở khi có chấp thuận hỗ trợ đang hiệu lực (FEAT-SEC-02).'
          : 'Màn hình này chỉ dành cho quản trị viên nền tảng (PLATFORM_ADMIN) không gắn với cửa hàng.'}
      </p>
      <CorrelationId value={lock.correlationId} />
      <Link href="/admin/jobs" className={`btn-secondary ${BUTTON}`}>
        Về quản trị hệ thống
      </Link>
    </section>
  );
}

interface InnerProps {
  token: string;
  merchantId: string;
  onSessionInvalid: SessionInvalid;
}

function SupportAuditLogContent({ token, merchantId, onSessionInvalid }: InnerProps) {
  const [filters, setFilters] = useState<SupportAuditFilters>(EMPTY_SUPPORT_AUDIT_FILTERS);
  const [draft, setDraft] = useState<SupportAuditDraft>({
    entity_type: '',
    action: '',
    from: '',
    to: '',
  });
  const [invalidFields, setInvalidFields] = useState<SupportAuditFilterField[]>([]);
  const [rangeInverted, setRangeInverted] = useState(false);
  const [loadKey, setLoadKey] = useState(0);
  const [restartedFlag, setRestartedFlag] = useState(false);
  const [lock, setLock] = useState<LockState | null>(null);
  const [view, setView] = useState<ViewState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);

    fetchSupportAuditLogs(token, merchantId, filters, null, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'consent_required' || res.kind === 'forbidden') {
          setLock({ kind: res.kind, correlationId: res.correlationId });
          return;
        }
        setLock(null);
        if (res.kind === 'invalid_shop') {
          setView({ status: 'invalid_shop' });
          return;
        }
        if (res.kind === 'invalid_filter') {
          setView({ status: 'invalid_filter', correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'ok') {
          setView({
            status: 'ready',
            items: res.page.items,
            nextCursor: res.page.nextCursor,
            correlationId: res.page.correlationId,
            restarted: restartedFlag,
            loadingMore: false,
            moreError: null,
            moreCorrelationId: null,
          });
          setRestartedFlag(false);
          return;
        }
        setView({ status: 'unavailable', correlationId: res.correlationId });
      })
      .catch(() => {
        if (!controller.signal.aborted && isCurrentSession(session)) {
          setView({ status: 'unavailable', correlationId: null });
        }
      });

    return () => controller.abort();
  }, [token, merchantId, filters, loadKey, onSessionInvalid, restartedFlag]);

  const busy = view.status === 'loading' || (view.status === 'ready' && view.loadingMore);
  const filtered =
    filters.entityType !== null ||
    filters.action !== null ||
    filters.from !== null ||
    filters.to !== null;

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const check = validateSupportAuditFilters(draft);
    if (!check.ok) {
      setInvalidFields(check.invalidFields);
      setRangeInverted(check.rangeInverted);
      return;
    }
    setInvalidFields([]);
    setRangeInverted(false);
    setRestartedFlag(false);
    setLock(null);
    setView({ status: 'loading' });
    setFilters(check.filters);
    setLoadKey((k) => k + 1);
  };

  const handleClear = () => {
    if (busy) return;
    setDraft({ entity_type: '', action: '', from: '', to: '' });
    setInvalidFields([]);
    setRangeInverted(false);
    setRestartedFlag(false);
    setLock(null);
    setView({ status: 'loading' });
    setFilters(EMPTY_SUPPORT_AUDIT_FILTERS);
    setLoadKey((k) => k + 1);
  };

  const handleRefresh = () => {
    if (busy) return;
    setRestartedFlag(false);
    setLock(null);
    setView({ status: 'loading' });
    setLoadKey((k) => k + 1);
  };

  const handleLoadMore = () => {
    if (view.status !== 'ready' || !view.nextCursor || view.loadingMore) return;
    const cursor = view.nextCursor;
    const session = beginLedgerSession(token);
    setView((prev) =>
      prev.status === 'ready'
        ? { ...prev, loadingMore: true, moreError: null, moreCorrelationId: null }
        : prev
    );

    fetchSupportAuditLogs(token, merchantId, filters, cursor)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'consent_required' || res.kind === 'forbidden') {
          setLock({ kind: res.kind, correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'invalid_page') {
          setRestartedFlag(true);
          setView({ status: 'loading' });
          setLoadKey((k) => k + 1);
          return;
        }
        if (res.kind === 'ok') {
          setView((prev) => {
            if (prev.status !== 'ready') return prev;
            return {
              ...prev,
              items: mergeAuditItems(prev.items, res.page.items),
              nextCursor: res.page.nextCursor,
              correlationId: res.page.correlationId,
              loadingMore: false,
              moreError: null,
              moreCorrelationId: null,
            };
          });
          return;
        }
        setView((prev) =>
          prev.status === 'ready'
            ? {
                ...prev,
                loadingMore: false,
                moreError: 'Không tải thêm được sự kiện. Các sự kiện đã hiển thị vẫn giữ nguyên.',
                moreCorrelationId: res.correlationId,
              }
            : prev
        );
      })
      .catch(() => {
        setView((prev) =>
          prev.status === 'ready'
            ? {
                ...prev,
                loadingMore: false,
                moreError: 'Không tải thêm được sự kiện. Các sự kiện đã hiển thị vẫn giữ nguyên.',
                moreCorrelationId: null,
              }
            : prev
        );
      });
  };

  if (lock) return <LockedNotice lock={lock} />;

  let body: React.ReactNode;
  if (view.status === 'invalid_shop') {
    body = (
      <div role="alert" data-testid="support-audit-invalid-shop" className="space-y-1 text-sm">
        <p className="font-semibold">Mã cửa hàng không đúng định dạng UUID</p>
        <p className="text-(--text-secondary)">
          Kiểm tra lại đường dẫn cửa hàng trước khi tra cứu nhật ký hỗ trợ.
        </p>
      </div>
    );
  } else if (view.status === 'invalid_filter') {
    body = (
      <div role="alert" data-testid="support-audit-invalid-filter" className="space-y-1 text-sm">
        <p className="font-semibold">Bộ lọc không được máy chủ chấp nhận</p>
        <p className="text-(--text-secondary)">
          Kiểm tra lại loại đối tượng, hành động hoặc mốc thời gian RFC 3339 rồi thử lại.
        </p>
        <CorrelationId value={view.correlationId} />
      </div>
    );
  } else if (view.status === 'unavailable') {
    body = (
      <div role="alert" data-testid="support-audit-error" className="space-y-2">
        <p className="flex items-center gap-2 font-semibold">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 text-(--status-risk-text)" />
          Không tải được nhật ký hỗ trợ của cửa hàng
        </p>
        <p className="text-sm text-(--text-secondary)">
          Máy chủ chưa trả lời hợp lệ. Chưa có thay đổi nào đối với dữ liệu cửa hàng.
        </p>
        <CorrelationId value={view.correlationId} />
        <button type="button" className={`btn-secondary ${BUTTON}`} onClick={handleRefresh}>
          Thử lại
        </button>
      </div>
    );
  } else if (view.status === 'loading') {
    body = (
      <div role="status" data-testid="support-audit-loading" className="space-y-2">
        <span className="sr-only">Đang tải nhật ký kiểm toán hỗ trợ…</span>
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
      <div data-testid="support-audit-filtered-empty" className="space-y-1 text-sm">
        <p className="font-medium">Không có sự kiện nào khớp bộ lọc.</p>
        <p className="text-(--text-secondary)">
          Bộ lọc so khớp chính xác tên đã ghi và khoảng thời gian [từ, đến).
        </p>
      </div>
    ) : (
      <p data-testid="support-audit-empty" className="text-sm text-(--text-secondary)">
        Cửa hàng chưa có sự kiện kiểm toán nào được ghi nhận.
      </p>
    );
  } else {
    body = (
      <>
        <div className="overflow-x-auto">
          <table data-testid="support-audit-table" className="w-full text-left text-sm">
            <caption className="sr-only">
              Nhật ký kiểm toán của cửa hàng dưới quyền hỗ trợ, mới nhất trước
            </caption>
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
                <AuditRow key={item.id} item={item} />
              ))}
            </tbody>
          </table>
        </div>
        {view.moreError && (
          <div role="alert" data-testid="support-audit-more-error" className="space-y-1 text-sm">
            <p>{view.moreError}</p>
            <CorrelationId value={view.moreCorrelationId} />
          </div>
        )}
        {view.nextCursor && (
          <button
            type="button"
            data-testid="support-audit-load-more"
            className={`btn-secondary ${BUTTON}`}
            disabled={view.loadingMore}
            onClick={handleLoadMore}
          >
            {view.loadingMore ? 'Đang tải…' : view.moreError ? 'Thử tải thêm lại' : 'Tải thêm'}
          </button>
        )}
        <p data-testid="support-audit-count" className="text-xs text-(--text-secondary)">
          Đang hiển thị {view.items.length} sự kiện{view.nextCursor ? ', còn sự kiện cũ hơn' : ''}.
        </p>
        <CorrelationId value={view.correlationId} />
      </>
    );
  }

  return (
    <div className="space-y-4">
      <section
        data-testid="support-audit-governance-notice"
        aria-label="Thông báo kiểm soát truy cập hỗ trợ"
        className="modern-card flex items-start gap-3 p-4 text-sm"
      >
        <ShieldCheck
          aria-hidden="true"
          className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
        />
        <div className="space-y-1">
          <p className="font-semibold">
            Đọc nhật ký trong phạm vi chấp thuận hỗ trợ của cửa hàng{' '}
            <span className="font-mono text-xs">{merchantId}</span>
          </p>
          <p className="text-(--text-secondary)">
            Mỗi trang dữ liệu được trả về đều tự động ghi nhận sự kiện{' '}
            <code className="font-mono text-xs">support_access.audit_log_read</code> vào nhật ký
            riêng của cửa hàng kèm mã chấp thuận (FEAT-SEC-02). Các trường nhạy cảm vẫn được che
            theo quy tắc ẩn dữ liệu.
          </p>
        </div>
      </section>

      <section aria-label="Nhật ký kiểm toán hỗ trợ" className="modern-card space-y-4 p-5">
        <form onSubmit={handleSubmit} aria-label="Lọc nhật ký hỗ trợ" className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-1">
              <label htmlFor="support-audit-entity-type" className="block text-xs font-medium">
                Loại đối tượng
              </label>
              <input
                id="support-audit-entity-type"
                name="entity_type"
                type="text"
                value={draft.entity_type}
                onChange={(e) => setDraft((prev) => ({ ...prev, entity_type: e.target.value }))}
                placeholder="Branch hoặc auth/login"
                aria-invalid={invalidFields.includes('entity_type')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="support-audit-action" className="block text-xs font-medium">
                Hành động
              </label>
              <input
                id="support-audit-action"
                name="action"
                type="text"
                value={draft.action}
                onChange={(e) => setDraft((prev) => ({ ...prev, action: e.target.value }))}
                placeholder="BRANCH_DEACTIVATED"
                aria-invalid={invalidFields.includes('action')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="support-audit-from" className="block text-xs font-medium">
                Từ thời điểm (RFC 3339)
              </label>
              <input
                id="support-audit-from"
                name="from"
                type="text"
                value={draft.from}
                onChange={(e) => setDraft((prev) => ({ ...prev, from: e.target.value }))}
                placeholder="2026-12-01T00:00:00Z"
                aria-invalid={invalidFields.includes('from')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="support-audit-to" className="block text-xs font-medium">
                Đến trước thời điểm (RFC 3339)
              </label>
              <input
                id="support-audit-to"
                name="to"
                type="text"
                value={draft.to}
                onChange={(e) => setDraft((prev) => ({ ...prev, to: e.target.value }))}
                placeholder="2026-12-06T23:59:59Z"
                aria-invalid={invalidFields.includes('to')}
                className="w-full rounded-md border border-(--border-subtle) bg-(--bg-surface) px-3 py-2 text-sm"
              />
            </div>
          </div>

          {invalidFields.length > 0 && (
            <p
              role="alert"
              data-testid="support-audit-validation-error"
              className="text-sm text-(--status-risk-text)"
            >
              {rangeInverted
                ? 'Mốc "Đến trước thời điểm" phải lớn hơn mốc "Từ thời điểm".'
                : 'Một số giá trị bộ lọc không đúng định dạng (tên đối tượng, hành động hoặc thời gian RFC 3339).'}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                data-testid="support-audit-apply"
                className={`btn-primary ${BUTTON}`}
                disabled={busy}
              >
                <Filter aria-hidden="true" className="h-4 w-4" />
                Lọc
              </button>
              <button
                type="button"
                data-testid="support-audit-clear"
                className={`btn-secondary ${BUTTON}`}
                disabled={
                  busy ||
                  (!filtered && !draft.entity_type && !draft.action && !draft.from && !draft.to)
                }
                onClick={handleClear}
              >
                <X aria-hidden="true" className="h-4 w-4" />
                Xóa bộ lọc
              </button>
            </div>
            <button
              type="button"
              data-testid="support-audit-refresh"
              className={`btn-secondary ${BUTTON}`}
              disabled={busy}
              onClick={handleRefresh}
            >
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              Tải lại
            </button>
          </div>
        </form>

        {view.status === 'ready' && view.restarted && (
          <p
            role="status"
            data-testid="support-audit-restarted"
            className="text-sm text-(--status-warn-text)"
          >
            Vị trí tải thêm không còn hợp lệ, nhật ký đã được tải lại từ sự kiện mới nhất.
          </p>
        )}

        {body}
      </section>
    </div>
  );
}

export function SupportAuditLogPanel({ merchantId }: { merchantId: string }) {
  return (
    <SessionScreen
      title="Nhật ký kiểm toán hỗ trợ theo cửa hàng"
      intro="Vận hành viên nền tảng xem nhật ký chỉ đọc trong phạm vi chấp thuận hỗ trợ còn hiệu lực của cửa hàng."
    >
      {(token, onSessionInvalid) => (
        <SupportAuditLogContent
          key={`${token}:${merchantId}`}
          token={token}
          merchantId={merchantId}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
