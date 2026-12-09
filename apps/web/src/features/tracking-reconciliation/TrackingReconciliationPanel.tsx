'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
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

const OUTCOME_LABELS: Record<PollOutcomeKey, string> = {
  SUCCEEDED: 'Thành công (SUCCEEDED)',
  FINAL: 'Đã đạt trạng thái cuối (FINAL)',
  SKIPPED: 'Bỏ qua (SKIPPED)',
  NOT_FOUND: 'Không thấy vận đơn (NOT_FOUND)',
  REJECTED: 'Từ chối xác thực (REJECTED)',
  RATE_LIMITED: 'Giới hạn tần suất (RATE_LIMITED)',
  UNAVAILABLE: 'Hãng gián đoạn (UNAVAILABLE)',
  INVALID_RESPONSE: 'Phản hồi sai chuẩn (INVALID_RESPONSE)',
  TIMEOUT: 'Quá thời gian chờ (TIMEOUT)',
  DEFERRED: 'Hoãn kiểm tra (DEFERRED)',
};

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

  const navLinks = [
    { href: '/admin/tracking-status-mappings', label: 'Hàng đợi trạng thái chưa ánh xạ' },
    { href: '/admin/jobs', label: 'Tác vụ nền tảng' },
    { href: '/admin/shops', label: 'Danh sách cửa hàng' },
  ];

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
            : 'Máy chủ tạm thời không thể chạy lệnh đối soát vận trình (503).',
        correlationId: res.correlationId,
      });
      return;
    }
    setState({ kind: 'ready', data: res.data, correlationId: res.correlationId });
  }

  if (state.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Lệnh đối soát vận trình thủ công theo cửa hàng chỉ dành cho quản trị viên nền tảng (PLATFORM_ADMIN)."
        correlationId={state.correlationId}
        links={navLinks}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Kéo các vận đơn đang chờ đến hạn ngay lập tức và chạy một lượt poll bổ sung tối đa 50 vận
          đơn cho một cửa hàng khi webhook chậm hoặc gián đoạn. Vẫn giữ nguyên cơ chế backoff &amp;
          circuit breaker theo từng tài khoản hãng (D14–D17).
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="font-medium text-blue-700 underline-offset-2 hover:underline"
            >
              {link.label}
            </Link>
          ))}
        </div>
      </div>

      {/* Trigger form */}
      <section
        aria-labelledby="trk02-form-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="trk02-form-heading" className="text-base font-semibold text-slate-900">
          Chạy đối soát poll vận trình cho một cửa hàng
        </h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeReconciliation();
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <div className="min-w-72 flex-1">
            <label htmlFor="trk02-merchant-id" className="block text-xs font-medium text-slate-700">
              Mã cửa hàng (merchant_id UUID)
            </label>
            <input
              id="trk02-merchant-id"
              type="text"
              value={merchantId}
              onChange={(e) => {
                setMerchantId(e.target.value);
                setFormError(null);
              }}
              placeholder="xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx"
              aria-invalid={formError ? true : undefined}
              aria-describedby={formError ? 'trk02-merchant-id-error' : undefined}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={state.kind === 'running'}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {state.kind === 'running' ? 'Đang chạy đối soát poll...' : 'Chạy đối soát vận trình'}
          </button>
        </form>

        {formError ? (
          <p
            id="trk02-merchant-id-error"
            role="alert"
            className="text-sm font-medium text-rose-700"
          >
            {formError}
          </p>
        ) : null}
      </section>

      {state.kind === 'not_found' ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950 space-y-2"
        >
          <p className="font-semibold">
            Không tìm thấy cửa hàng theo mã UUID đã nhập (SHOP_NOT_FOUND).
          </p>
          {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
        </div>
      ) : null}

      {state.kind === 'unavailable' ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950 space-y-2"
        >
          <p className="font-semibold">
            Môi trường hiện chưa kích hoạt nguồn poll vận trình hãng (TRACKING_POLL_UNAVAILABLE —
            chưa cấu hình khóa vault/URL hãng). Không ghi nhận nhật ký chạy.
          </p>
          {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
        </div>
      ) : null}

      {state.kind === 'error' ? (
        <ErrorPanel
          title="Không thể chạy đối soát vận trình"
          error={{ message: state.message, correlationId: state.correlationId }}
          onRetry={() => void executeReconciliation()}
        />
      ) : null}

      {state.kind === 'ready' ? (
        <section
          aria-labelledby="trk02-result-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="trk02-result-heading" className="text-base font-semibold text-slate-900">
              Kết quả lượt chạy đối soát
            </h2>
            <span role="status" className="font-mono text-xs text-slate-600">
              run_id: {state.data.run_id}
            </span>
          </div>

          <dl className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 text-sm">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">Kéo đến hạn</dt>
              <dd className="mt-1 font-semibold text-slate-900">{state.data.expedited}</dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">Khởi tạo mới</dt>
              <dd className="mt-1 font-semibold text-slate-900">{state.data.seeded}</dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">Đã nhận xử lý</dt>
              <dd className="mt-1 font-semibold text-slate-900">{state.data.claimed}</dd>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <dt className="text-xs text-emerald-900">Mốc quét đã lưu</dt>
              <dd className="mt-1 font-semibold text-emerald-950">{state.data.stored}</dd>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
              <dt className="text-xs text-amber-900">Chưa ánh xạ</dt>
              <dd className="mt-1 font-semibold text-amber-950">{state.data.unmapped}</dd>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <dt className="text-xs text-slate-500">Mất lease</dt>
              <dd className="mt-1 font-semibold text-slate-900">{state.data.lost}</dd>
            </div>
          </dl>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Kết quả poll</th>
                  <th className="py-2">Số vận đơn</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {POLL_OUTCOME_KEYS.filter((key) => (state.data.outcomes[key] ?? 0) > 0).length ===
                0 ? (
                  <tr>
                    <td colSpan={2} className="py-2.5 text-xs text-slate-600">
                      Không có vận đơn nào được poll trong lượt chạy này.
                    </td>
                  </tr>
                ) : (
                  POLL_OUTCOME_KEYS.filter((key) => (state.data.outcomes[key] ?? 0) > 0).map(
                    (key) => (
                      <tr key={key}>
                        <td className="py-2 pr-3 text-xs font-medium text-slate-800">
                          {OUTCOME_LABELS[key]}
                        </td>
                        <td className="py-2 font-mono text-xs font-semibold text-slate-900">
                          {state.data.outcomes[key]}
                        </td>
                      </tr>
                    )
                  )
                )}
              </tbody>
            </table>
          </div>

          {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
        </section>
      ) : null}
    </div>
  );
}

export function TrackingReconciliationPanel() {
  return (
    <SessionScreen
      title="Đối soát poll vận trình thủ công theo cửa hàng"
      intro="Chạy lượt poll bổ sung (tối đa 50 vận đơn/lượt) cho một cửa hàng khi thiếu webhook hoặc cần backfill lịch sử quét hãng vận chuyển."
    >
      {(token, onSessionInvalid) => (
        <TrackingReconciliationWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
