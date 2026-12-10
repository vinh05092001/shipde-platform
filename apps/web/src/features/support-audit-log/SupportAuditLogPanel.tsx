'use client';

import React, { useEffect, useEffectEvent, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, History, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { AuditEmpty } from '@/features/audit-log/AuditFeedback';
import {
  AuditFilterControls,
  type AuditFilterField,
} from '@/features/audit-log/AuditFilterControls';
import { auditActionLabel, auditEntityLabels } from '@/features/audit-log/labels';
import { AuditTable } from '@/features/audit-log/AuditRow';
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

function LockedNotice({ lock }: { lock: LockState }) {
  const isConsent = lock.kind === 'consent_required';
  return (
    <div
      role="alert"
      data-testid={isConsent ? 'support-audit-consent-required' : 'support-audit-forbidden'}
    >
      <EmptyState
        icon={Lock}
        title={
          isConsent
            ? 'Cửa hàng chưa cấp quyền truy cập hỗ trợ còn hiệu lực'
            : 'Tài khoản không có quyền vận hành nền tảng'
        }
        description={
          isConsent
            ? 'Liên hệ chủ cửa hàng để có chấp thuận hỗ trợ còn hiệu lực.'
            : 'Nhật ký hỗ trợ chỉ dành cho quản trị viên nền tảng.'
        }
        action={
          <Link href="/admin/jobs" className="btn-secondary">
            Về quản trị hệ thống
          </Link>
        }
      >
        <CorrelationId disclosure value={lock.correlationId} />
      </EmptyState>
    </div>
  );
}

// Validated bounds are in Vietnam time, with an explicit +07:00 offset.
function formatFilterTime(value: string | null) {
  if (!value) return null;
  const [year, month, day] = value.slice(0, 10).split('-');
  return `${day}/${month}/${year} ${value.slice(11, 19)}`;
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
  const invalidateReadSession = useEffectEvent(onSessionInvalid);

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);

    // A served GET is audited. Let a discarded mount clean up before dispatching it.
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const res = await fetchSupportAuditLogs(
          token,
          merchantId,
          filters,
          null,
          controller.signal
        );
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        if (res.kind === 'unauthorized') {
          invalidateReadSession(session, res.correlationId);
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
          return;
        }
        setView({ status: 'unavailable', correlationId: res.correlationId });
      } catch {
        if (!controller.signal.aborted && isCurrentSession(session)) {
          setView({ status: 'unavailable', correlationId: null });
        }
      }
    });

    return () => controller.abort();
  }, [token, merchantId, filters, loadKey, restartedFlag]);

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
      <div role="alert" data-testid="support-audit-invalid-shop">
        <EmptyState
          variant="plain"
          icon={AlertTriangle}
          title="Đường dẫn cửa hàng không hợp lệ"
          description="Chọn lại cửa hàng trong danh sách để mở nhật ký hỗ trợ."
          action={
            <Link href="/admin/shops" className="btn-secondary">
              Chọn cửa hàng
            </Link>
          }
        />
      </div>
    );
  } else if (view.status === 'invalid_filter') {
    body = (
      <div role="alert" data-testid="support-audit-invalid-filter">
        <EmptyState
          variant="plain"
          icon={AlertTriangle}
          title="Bộ lọc không được chấp nhận"
          description="Kiểm tra lại mã đã nhập và khoảng thời gian cần tra cứu."
          action={
            <button type="button" className="btn-secondary" onClick={handleClear}>
              Xóa lọc
            </button>
          }
        >
          <CorrelationId disclosure value={view.correlationId} />
        </EmptyState>
      </div>
    );
  } else if (view.status === 'unavailable') {
    body = (
      <div role="alert" data-testid="support-audit-error">
        <EmptyState
          variant="plain"
          icon={AlertTriangle}
          title="Không tải được nhật ký hỗ trợ"
          description="Dữ liệu cửa hàng vẫn nguyên vẹn, bạn có thể thử tải lại nhật ký."
          action={
            <button type="button" className="btn-secondary" onClick={handleRefresh}>
              Thử lại
            </button>
          }
        >
          <CorrelationId disclosure value={view.correlationId} />
        </EmptyState>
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
    body = (
      <AuditEmpty
        prefix="support-audit"
        filtered={filtered}
        clear={handleClear}
        refresh={handleRefresh}
      />
    );
  } else {
    body = (
      <>
        <AuditTable items={view.items} prefix="support-audit" />
        {view.moreError && (
          <div role="alert" data-testid="support-audit-more-error" className="space-y-1 text-sm">
            <p>{view.moreError}</p>
            <CorrelationId disclosure value={view.moreCorrelationId} />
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
        <CorrelationId disclosure value={view.correlationId} />
      </>
    );
  }

  const filterField = (
    key: SupportAuditFilterField,
    label: string,
    applied?: string | null
  ): AuditFilterField => ({
    key,
    label,
    applied,
    value: draft[key],
    invalid: invalidFields.includes(key),
    onChange: (value) => setDraft((prev) => ({ ...prev, [key]: value })),
  });
  return (
    <div className="space-y-4">
      <SectionCard
        testId="support-audit-governance-notice"
        icon={ShieldCheck}
        title="Quyền truy cập hỗ trợ"
      >
        <p className="text-sm">
          Mỗi lần tải một trang nhật ký đều được ghi lại theo chấp thuận của cửa hàng. Các trường
          nhạy cảm được ẩn.
        </p>
        <p className="mt-1 text-xs text-(--text-secondary)">
          Sự kiện đọc nhật ký hỗ trợ{' '}
          <code className="font-mono break-all">support_access.audit_log_read</code>
        </p>
      </SectionCard>
      <SectionCard
        title="Sự kiện cửa hàng"
        description="Mới nhất trước · Giờ Việt Nam"
        actions={
          <button
            type="button"
            className="btn-secondary"
            data-testid="support-audit-refresh"
            disabled={busy}
            onClick={handleRefresh}
          >
            <RefreshCw aria-hidden="true" size={16} />
            Tải lại
          </button>
        }
      >
        <div className="space-y-4">
          <AuditFilterControls
            prefix="support-audit"
            label="Lọc nhật ký hỗ trợ"
            pending={busy}
            onSubmit={handleSubmit}
            onClear={handleClear}
            error={
              invalidFields.length
                ? rangeInverted
                  ? 'Mốc kết thúc phải sau mốc bắt đầu.'
                  : 'Kiểm tra lại mã đối tượng, mã hành động và thời gian đã chọn.'
                : undefined
            }
            fields={[
              filterField(
                'entity_type',
                'Loại đối tượng',
                auditEntityLabels.get(filters.entityType ?? '') ?? filters.entityType
              ),
              filterField(
                'action',
                'Hành động',
                auditActionLabel(filters.action ?? '') ?? filters.action
              ),
              filterField('from', 'Từ thời điểm', formatFilterTime(filters.from)),
              filterField('to', 'Đến trước thời điểm', formatFilterTime(filters.to)),
            ]}
          />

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
        </div>
      </SectionCard>
    </div>
  );
}

export function SupportAuditLogPanel({ merchantId }: { merchantId: string }) {
  return (
    <SessionScreen
      headerIcon={History}
      discloseReference
      title="Nhật ký kiểm toán hỗ trợ theo cửa hàng"
      intro="Tra cứu thay đổi của cửa hàng trong thời hạn được cấp quyền hỗ trợ."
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
