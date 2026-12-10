'use client';

import {
  Activity,
  ArrowRight,
  CircleCheck,
  CirclePlus,
  Clock,
  Inbox,
  ListChecks,
  Play,
  TriangleAlert,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  POLL_OUTCOME_KEYS,
  type PollOutcomeKey,
  reconcileShopTracking,
  type TrackingReconciliationResult,
  validateMerchantIdInput,
} from './tracking-reconciliation-api';

type RunState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'ready'; data: TrackingReconciliationResult; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not_found'; correlationId: string | null }
  | { kind: 'unavailable'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

const OUTCOMES: Record<PollOutcomeKey, { label: string; tone: StatusTone }> = {
  SUCCEEDED: { label: 'Thành công', tone: 'ok' },
  FINAL: { label: 'Đã đạt trạng thái cuối', tone: 'ok' },
  SKIPPED: { label: 'Bỏ qua', tone: 'neutral' },
  NOT_FOUND: { label: 'Không thấy vận đơn', tone: 'warn' },
  REJECTED: { label: 'Từ chối xác thực', tone: 'risk' },
  RATE_LIMITED: { label: 'Giới hạn tần suất', tone: 'warn' },
  UNAVAILABLE: { label: 'Hãng gián đoạn', tone: 'risk' },
  INVALID_RESPONSE: { label: 'Phản hồi sai chuẩn', tone: 'risk' },
  TIMEOUT: { label: 'Quá thời gian chờ', tone: 'warn' },
  DEFERRED: { label: 'Hoãn kiểm tra', tone: 'info' },
};

const NAV_LINKS = [
  { href: '/admin/tracking-status-mappings', label: 'Hàng đợi trạng thái chưa ánh xạ' },
  { href: '/admin/jobs', label: 'Tác vụ nền tảng' },
  { href: '/admin/shops', label: 'Danh sách cửa hàng' },
];

function RelatedLinks({ centered = false }: { centered?: boolean }) {
  return (
    <nav
      aria-label="Công cụ quản trị liên quan"
      className={`flex flex-wrap gap-x-4 gap-y-2 text-sm${centered ? ' justify-center' : ''}`}
    >
      {NAV_LINKS.map(({ href, label }) => (
        <Link
          key={href}
          href={href}
          className="inline-flex max-w-full items-center gap-1.5 font-medium text-(--primary) underline-offset-2 hover:underline"
        >
          {label}
          <ArrowRight aria-hidden="true" size={14} className="shrink-0" />
        </Link>
      ))}
    </nav>
  );
}

function ReconciliationResults({
  data,
  correlationId,
}: {
  data: TrackingReconciliationResult;
  correlationId: string | null;
}) {
  const outcomes = POLL_OUTCOME_KEYS.filter((key) => (data.outcomes[key] ?? 0) > 0);
  const metrics = [
    { label: 'Kéo đến hạn', value: data.expedited, tone: 'brand', icon: Clock },
    { label: 'Khởi tạo mới', value: data.seeded, tone: 'info', icon: CirclePlus },
    { label: 'Đã nhận xử lý', value: data.claimed, tone: 'info', icon: Inbox },
    { label: 'Mốc quét đã lưu', value: data.stored, tone: 'ok', icon: CircleCheck },
    { label: 'Chưa ánh xạ', value: data.unmapped, tone: 'warn', icon: ListChecks },
    { label: 'Mất quyền xử lý', value: data.lost, tone: 'risk', icon: TriangleAlert },
  ] as const;

  return (
    <section aria-labelledby="trk02-result-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="trk02-result-heading" className="console-card-title">
          Kết quả lượt chạy đối soát
        </h2>
        <span role="status" className="text-meta text-(--text-secondary)">
          Mã lượt chạy: <span className="font-mono">…{data.run_id.slice(-8)}</span>
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {metrics.map(({ label, value, tone, icon }) => (
          <StatCard
            key={label}
            label={label}
            value={value}
            valueText={String(value)}
            tone={value === 0 ? 'neutral' : tone}
            icon={icon}
          />
        ))}
      </div>
      <SectionCard title="Kết quả kiểm tra vận trình" headingLevel={3}>
        {outcomes.length > 0 ? (
          <table
            aria-label="Kết quả kiểm tra vận trình"
            role="table"
            className="block w-full table-fixed text-sm md:table"
          >
            <thead role="rowgroup" className="sr-only md:not-sr-only md:table-header-group">
              <tr role="row" className="border-b border-(--border-card) text-(--text-secondary)">
                <th role="columnheader" scope="col" className="py-2 text-left">
                  Trạng thái
                </th>
                <th role="columnheader" scope="col" className="py-2 text-right">
                  Số vận đơn
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="grid gap-2 md:table-row-group">
              {outcomes.map((key) => {
                const { label, tone } = OUTCOMES[key];
                return (
                  <tr
                    key={key}
                    role="row"
                    className="grid min-w-0 gap-2 rounded-lg border border-(--border-card) bg-(--bg-subtle) p-3 md:table-row md:border-0 md:border-b md:bg-transparent md:p-0"
                  >
                    <td role="cell" className="min-w-0 md:py-2 md:pr-3">
                      <StatusBadge tone={tone} status={key} label={label} title={label} />
                    </td>
                    <td
                      role="cell"
                      className="flex justify-between gap-2 text-right font-semibold tabular-nums md:table-cell md:py-2"
                    >
                      <span
                        aria-hidden="true"
                        className="font-normal text-(--text-secondary) md:hidden"
                      >
                        Số vận đơn
                      </span>
                      {data.outcomes[key]}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <EmptyState
            kind="all-clear"
            variant="plain"
            title="Không có vận đơn nào được kiểm tra trong lượt chạy này."
          />
        )}
        {correlationId && (
          <div className="mt-3">
            <CorrelationId value={correlationId} disclosure />
          </div>
        )}
      </SectionCard>
    </section>
  );
}

function TrackingReconciliationWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [merchantId, setMerchantId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [state, setState] = useState<RunState>({ kind: 'idle' });

  async function executeReconciliation() {
    const trimmed = merchantId.trim();
    const err = validateMerchantIdInput(trimmed);
    if (err) {
      setFormError(err);
      requestAnimationFrame(() => document.getElementById('trk02-merchant-id')?.focus());
      return;
    }
    setFormError(null);
    const session = beginLedgerSession(token);
    setState({ kind: 'running' });
    const res = await reconcileShopTracking(token, trimmed);
    if (!isCurrentSession(session)) return;
    if (!res.ok) {
      if (res.kind === 'unauthorized') {
        onSessionInvalid(session, res.correlationId);
        return;
      }
      if (res.kind === 'forbidden') {
        setState({ kind: 'forbidden', correlationId: res.correlationId });
        return;
      }
      if (res.kind === 'not_found') {
        setState({ kind: 'not_found', correlationId: res.correlationId });
        return;
      }
      if (res.kind === 'unavailable') {
        setState({ kind: 'unavailable', correlationId: res.correlationId });
        return;
      }
      setState({
        kind: 'error',
        message:
          res.kind === 'network'
            ? 'Không thể kết nối máy chủ để chạy đối soát vận trình cho cửa hàng.'
            : 'Máy chủ tạm thời không thể chạy lệnh đối soát vận trình.',
        correlationId: res.correlationId,
      });
      return;
    }
    setState({ kind: 'ready', data: res.data, correlationId: res.correlationId });
  }

  if (state.kind === 'forbidden') {
    return (
      <SectionCard>
        <div role="alert" data-testid="state-forbidden">
          <EmptyState
            kind="forbidden"
            variant="plain"
            title="Bạn không có quyền chạy đối soát vận trình"
            description="Chỉ quản trị viên nền tảng mới có thể chạy đối soát thủ công cho cửa hàng."
            action={<RelatedLinks centered />}
          />
          <CorrelationId value={state.correlationId} disclosure />
        </div>
      </SectionCard>
    );
  }

  const problem =
    state.kind === 'not_found'
      ? {
          title: 'Không tìm thấy cửa hàng',
          description: 'Kiểm tra lại mã cửa hàng đã nhập.',
          correlationId: state.correlationId,
        }
      : state.kind === 'unavailable'
        ? {
            title: 'Chưa thể kiểm tra vận trình từ hãng',
            description: 'Nguồn dữ liệu của hãng chưa được cấu hình. Không ghi nhận nhật ký chạy.',
            correlationId: state.correlationId,
          }
        : state.kind === 'error'
          ? {
              title: 'Không thể chạy đối soát vận trình',
              description: state.message,
              correlationId: state.correlationId,
            }
          : null;

  return (
    <div className="space-y-6">
      <SectionCard title="Chạy đối soát cho một cửa hàng" icon={Play}>
        <div className="space-y-4">
          <p className="text-sm text-(--text-secondary)">
            Đưa các vận đơn đang chờ đến hạn ngay và kiểm tra bổ sung tối đa 50 vận đơn. Hệ thống
            vẫn giữ khoảng chờ giữa các lần thử và tự tạm ngừng khi hãng liên tục gặp lỗi.
          </p>
          <RelatedLinks />
          <FilterBar
            label="Chạy đối soát cho một cửa hàng"
            idPrefix="trk02"
            fields={[]}
            onChange={() => {}}
            onClear={() => {}}
            showClear={false}
            onSubmit={() => void executeReconciliation()}
          >
            <div className="filter-bar-field basis-full sm:basis-auto">
              <label htmlFor="trk02-merchant-id">Mã cửa hàng</label>
              <input
                id="trk02-merchant-id"
                type="text"
                value={merchantId}
                onChange={(e) => {
                  setMerchantId(e.target.value);
                  setFormError(null);
                }}
                placeholder="Dán mã cửa hàng"
                aria-invalid={formError ? true : undefined}
                aria-describedby={formError ? 'trk02-merchant-id-error' : undefined}
                className="modern-input h-10 w-full rounded-md px-3 font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={state.kind === 'running'}
              className="btn-primary w-full sm:w-auto"
            >
              <Play aria-hidden="true" size={16} />
              {state.kind === 'running' ? 'Đang chạy đối soát…' : 'Chạy đối soát vận trình'}
            </button>
          </FilterBar>
          {formError && (
            <p
              id="trk02-merchant-id-error"
              role="alert"
              className="text-sm font-medium text-(--status-risk-text)"
            >
              {formError}
            </p>
          )}
        </div>
      </SectionCard>

      {problem && (
        <SectionCard>
          <EmptyState
            kind="error"
            variant="plain"
            testId={state.kind === 'error' ? 'state-error' : undefined}
            title={problem.title}
            description={problem.description}
            action={
              state.kind === 'error' ? (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void executeReconciliation()}
                >
                  Thử lại
                </button>
              ) : undefined
            }
          />
          <CorrelationId value={problem.correlationId} disclosure />
        </SectionCard>
      )}

      {state.kind === 'ready' && (
        <ReconciliationResults data={state.data} correlationId={state.correlationId} />
      )}
    </div>
  );
}

export function TrackingReconciliationPanel() {
  return (
    <SessionScreen
      title="Đối soát vận trình"
      headerIcon={Activity}
      discloseReference
      intro="Kiểm tra bổ sung vận trình của một cửa hàng khi hãng gửi thông báo chậm hoặc thiếu mốc quét."
    >
      {(token, onSessionInvalid) => (
        <TrackingReconciliationWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
