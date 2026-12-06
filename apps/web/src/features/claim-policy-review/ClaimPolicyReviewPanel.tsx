'use client';

import type { ClaimPolicy } from '@shipde/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/claim-policies/claim-policies-api';
import {
  CARRIER_LABEL,
  CATEGORY_LABEL,
  EVIDENCE_LABEL,
  formatDate,
  formatTimestamp,
  NO_REVIEWER,
  STATUS_BADGE,
  TRIGGER_LABEL,
} from '@/features/claim-policies/labels';
import { type SessionInvalid, SessionScreen } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  approveClaimPolicy,
  ClaimPolicyReviewError,
  fetchClaimPolicyById,
  REJECT_REASON_MAX,
  rejectClaimPolicy,
  submitClaimPolicy,
  validateRejectReason,
} from './claim-policy-review-api';

const FORBIDDEN_LINKS = [
  { href: '/reconciliation/rates/claims', label: 'Về danh sách chính sách khiếu nại' },
  { href: '/dashboard', label: 'Về trang tổng quan' },
];

type LoadState =
  | { kind: 'invalid-id' }
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not-found'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; policy: ClaimPolicy; correlationId: string };

type ActionOutcome =
  | { kind: 'done'; message: string; correlationId: string }
  | { kind: 'error'; code: string; message: string; correlationId: string | null };

function ClaimPolicyReviewContent({
  token,
  policyId,
  onSessionInvalid,
}: {
  token: string;
  policyId: string;
  onSessionInvalid: SessionInvalid;
}) {
  const validId = isUuid(policyId);
  const [view, setView] = useState<LoadState>(() =>
    validId ? { kind: 'loading' } : { kind: 'invalid-id' }
  );
  const [busyAction, setBusyAction] = useState<'submit' | 'approve' | 'reject' | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ActionOutcome | null>(null);

  const [reloadTick, setReloadTick] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!validId) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const session = beginLedgerSession(token);

    fetchClaimPolicyById(policyId, ctrl.signal).then(
      (res) => {
        if (!isCurrentSession(session)) return;
        setView({ kind: 'ready', policy: res.policy, correlationId: res.correlationId });
      },
      (err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof ClaimPolicyReviewError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          if (err.kind === 'forbidden') {
            setView({ kind: 'forbidden', correlationId: err.correlationId });
            return;
          }
          if (err.kind === 'not-found') {
            setView({ kind: 'not-found', correlationId: err.correlationId });
            return;
          }
          setView({ kind: 'error', message: err.message, correlationId: err.correlationId });
          return;
        }
        setView({
          kind: 'error',
          message: 'Hệ thống tạm thời không phản hồi.',
          correlationId: null,
        });
      }
    );

    return () => ctrl.abort();
  }, [onSessionInvalid, policyId, reloadTick, token, validId]);

  const handleReload = useCallback(() => {
    if (!validId) return;
    setOutcome(null);
    setView({ kind: 'loading' });
    setReloadTick((n) => n + 1);
  }, [validId]);

  const runAction = useCallback(
    async (
      action: 'submit' | 'approve' | 'reject',
      runner: (signal: AbortSignal) => ReturnType<typeof submitClaimPolicy>,
      successMessage: string
    ) => {
      if (busyAction) return;
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const session = beginLedgerSession(token);
      setBusyAction(action);
      setOutcome(null);

      try {
        const res = await runner(ctrl.signal);
        if (!isCurrentSession(session)) return;
        setView({ kind: 'ready', policy: res.policy, correlationId: res.correlationId });
        setOutcome({ kind: 'done', message: successMessage, correlationId: res.correlationId });
        if (action === 'reject') setRejectReason('');
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        if (err instanceof ClaimPolicyReviewError) {
          if (err.kind === 'session' || err.kind === 'stale-session') {
            onSessionInvalid(session, err.correlationId);
            return;
          }
          setOutcome({
            kind: 'error',
            code: err.kind,
            message: err.message,
            correlationId: err.correlationId,
          });
          return;
        }
        setOutcome({
          kind: 'error',
          code: 'unavailable',
          message: 'Hệ thống tạm thời không phản hồi. Vui lòng thử lại sau.',
          correlationId: null,
        });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, onSessionInvalid, token]
  );

  const handleRejectSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setReasonError(null);
    const checked = validateRejectReason(rejectReason);
    if ('error' in checked) {
      setReasonError(checked.error);
      return;
    }
    void runAction(
      'reject',
      (signal) => rejectClaimPolicy(policyId, checked.reason, signal),
      'Đã từ chối phiên bản chính sách khiếu nại.'
    );
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <Link
            href="/reconciliation/rates/claims"
            className="font-medium text-sky-700 underline hover:text-sky-900"
          >
            ← Danh sách chính sách khiếu nại
          </Link>
          <Link
            href="/reconciliation/rates/claims/effective"
            className="font-medium text-sky-700 underline hover:text-sky-900"
          >
            Tra cứu chính sách hiệu lực →
          </Link>
        </div>
        {validId ? (
          <button
            type="button"
            onClick={handleReload}
            disabled={view.kind === 'loading' || busyAction !== null}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            Tải lại
          </button>
        ) : null}
      </div>

      {view.kind === 'invalid-id' ? (
        <section
          role="alert"
          data-testid="claim-policy-invalid-id"
          className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"
        >
          <h2 className="font-semibold">Mã phiên bản chính sách không hợp lệ</h2>
          <p className="mt-1">Mã phiên bản phải là UUID gồm 36 ký tự hợp lệ.</p>
        </section>
      ) : null}

      {view.kind === 'loading' ? (
        <LoadingPanel label="Đang tải thông tin phiên bản chính sách khiếu nại..." />
      ) : null}

      {view.kind === 'forbidden' ? (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem biểu giá và chính sách hợp đồng."
          correlationId={view.correlationId}
          links={FORBIDDEN_LINKS}
        />
      ) : null}

      {view.kind === 'not-found' ? (
        <section
          role="alert"
          data-testid="claim-policy-not-found"
          className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950"
        >
          <h2 className="text-base font-semibold">Không tìm thấy phiên bản chính sách</h2>
          <p>Phiên bản không tồn tại hoặc không thuộc cửa hàng hiện tại.</p>
          <CorrelationId value={view.correlationId} />
        </section>
      ) : null}

      {view.kind === 'error' ? (
        <ErrorPanel
          title="Không tải được phiên bản chính sách khiếu nại"
          error={{ message: view.message, correlationId: view.correlationId }}
          onRetry={handleReload}
        />
      ) : null}

      {outcome ? (
        <section
          role={outcome.kind === 'done' ? 'status' : 'alert'}
          data-testid={
            outcome.kind === 'done'
              ? 'claim-policy-action-done'
              : `claim-policy-action-error-${outcome.code}`
          }
          className={`space-y-1 rounded-xl border p-4 text-sm ${
            outcome.kind === 'done'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
              : 'border-rose-200 bg-rose-50 text-rose-950'
          }`}
        >
          <p className="font-medium">{outcome.message}</p>
          <CorrelationId value={outcome.correlationId} />
        </section>
      ) : null}

      {view.kind === 'ready' ? (
        <div className="space-y-6">
          <section
            aria-labelledby="claim-policy-detail-heading"
            data-testid="claim-policy-review-detail"
            className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="claim-policy-detail-heading"
                    className="text-lg font-semibold text-slate-900"
                  >
                    {CARRIER_LABEL[view.policy.carrier_code]} —{' '}
                    {CATEGORY_LABEL[view.policy.claim_category]} (v{view.policy.version})
                  </h2>
                  <span
                    data-testid="claim-policy-status-badge"
                    className={`${STATUS_BADGE[view.policy.status].className} rounded px-2 py-0.5 text-xs`}
                  >
                    {STATUS_BADGE[view.policy.status].label}
                  </span>
                </div>
                <p className="mt-1 font-mono text-xs text-slate-600">{view.policy.id}</p>
              </div>
              <CorrelationId value={view.correlationId} />
            </div>

            <dl className="grid gap-4 sm:grid-cols-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <dt className="text-xs font-medium text-slate-500">Hạn nộp khiếu nại</dt>
                <dd className="mt-1 text-sm font-semibold text-slate-900">
                  {view.policy.deadline_days} ngày lịch sau mốc{' '}
                  {TRIGGER_LABEL[view.policy.trigger_event]}
                </dd>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <dt className="text-xs font-medium text-slate-500">Khoảng hiệu lực (bao gồm)</dt>
                <dd className="mt-1 font-mono text-sm font-semibold text-slate-900">
                  {formatDate(view.policy.effective_from)} –{' '}
                  {view.policy.effective_to
                    ? formatDate(view.policy.effective_to)
                    : 'Không giới hạn'}
                </dd>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                <dt className="text-xs font-medium text-slate-500">Nguồn căn cứ</dt>
                <dd className="mt-1 break-words text-sm text-slate-900">
                  {view.policy.source_reference}
                </dd>
              </div>
            </dl>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">Chứng từ yêu cầu</h3>
              <ul className="flex flex-wrap gap-2">
                {view.policy.evidence_requirements.map((code) => (
                  <li
                    key={code}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-800"
                  >
                    {EVIDENCE_LABEL[code]}
                  </li>
                ))}
              </ul>
            </div>

            <dl className="grid gap-3 border-t border-slate-200 pt-4 text-xs text-slate-700 sm:grid-cols-3">
              <div>
                <dt className="font-medium text-slate-500">Người tạo</dt>
                <dd className="mt-0.5 break-all font-mono text-slate-900">
                  {view.policy.created_by}
                </dd>
                <dd className="text-slate-500">{formatTimestamp(view.policy.created_at)}</dd>
              </div>
              <div>
                <dt className="font-medium text-slate-500">Người gửi duyệt</dt>
                <dd className="mt-0.5 break-all font-mono text-slate-900">
                  {view.policy.submitted_by ?? 'Chưa gửi duyệt'}
                </dd>
                {view.policy.submitted_at ? (
                  <dd className="text-slate-500">{formatTimestamp(view.policy.submitted_at)}</dd>
                ) : null}
              </div>
              <div>
                <dt className="font-medium text-slate-500">Người duyệt / từ chối</dt>
                <dd className="mt-0.5 break-all font-mono text-slate-900">
                  {view.policy.reviewed_by ?? NO_REVIEWER[view.policy.status]}
                </dd>
                {view.policy.reviewed_at ? (
                  <dd className="text-slate-500">{formatTimestamp(view.policy.reviewed_at)}</dd>
                ) : null}
                {view.policy.review_note ? (
                  <dd
                    data-testid="claim-policy-review-note"
                    className="mt-1 font-sans text-rose-800"
                  >
                    Lý do từ chối: {view.policy.review_note}
                  </dd>
                ) : null}
              </div>
            </dl>
          </section>

          {view.policy.status === 'DRAFT' ? (
            <section
              aria-labelledby="claim-policy-submit-heading"
              data-testid="claim-policy-submit-panel"
              className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <h3 id="claim-policy-submit-heading" className="text-sm font-semibold text-slate-900">
                Gửi duyệt bản nháp
              </h3>
              <p className="text-xs text-slate-600">
                Chuyển phiên bản sang trạng thái Chờ duyệt để người có quyền phê duyệt (khác người
                soạn và người gửi duyệt) kiểm tra.
              </p>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction(
                    'submit',
                    (signal) => submitClaimPolicy(policyId, signal),
                    'Đã gửi duyệt phiên bản chính sách khiếu nại.'
                  )
                }
                className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {busyAction === 'submit' ? 'Đang gửi duyệt…' : 'Gửi duyệt phiên bản'}
              </button>
            </section>
          ) : null}

          {view.policy.status === 'PENDING_REVIEW' ? (
            <section
              aria-labelledby="claim-policy-decision-heading"
              data-testid="claim-policy-decision-panel"
              className="space-y-5 rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
            >
              <div>
                <h3
                  id="claim-policy-decision-heading"
                  className="text-sm font-semibold text-slate-900"
                >
                  Phê duyệt hoặc từ chối phiên bản
                </h3>
                <p className="mt-1 text-xs text-slate-600">
                  Cần quyền phê duyệt biểu giá/chính sách và người duyệt phải khác người tạo và
                  người gửi duyệt. Hệ thống kiểm tra không chồng lấn ngày hiệu lực với các bản ĐÃ
                  DUYỆT trước khi kích hoạt.
                </p>
              </div>

              <div>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction(
                      'approve',
                      (signal) => approveClaimPolicy(policyId, signal),
                      'Đã phê duyệt phiên bản chính sách khiếu nại.'
                    )
                  }
                  className="inline-flex items-center justify-center rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                >
                  {busyAction === 'approve' ? 'Đang phê duyệt…' : 'Phê duyệt phiên bản'}
                </button>
              </div>

              <form
                onSubmit={handleRejectSubmit}
                noValidate
                className="space-y-3 border-t border-slate-200 pt-4"
              >
                <label
                  htmlFor="claim-policy-reject-reason"
                  className="block text-sm font-medium text-slate-800"
                >
                  Lý do từ chối (bắt buộc khi từ chối, tối đa {REJECT_REASON_MAX} ký tự)
                </label>
                <textarea
                  id="claim-policy-reject-reason"
                  rows={3}
                  value={rejectReason}
                  disabled={busyAction !== null}
                  onChange={(e) => {
                    setRejectReason(e.target.value);
                    if (reasonError) setReasonError(null);
                  }}
                  className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
                {reasonError ? (
                  <p role="alert" className="text-sm font-medium text-rose-700">
                    {reasonError}
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={busyAction !== null}
                  className="inline-flex items-center justify-center rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-medium text-rose-900 hover:bg-rose-100 disabled:opacity-50"
                >
                  {busyAction === 'reject' ? 'Đang từ chối…' : 'Từ chối phiên bản'}
                </button>
              </form>
            </section>
          ) : null}

          {view.policy.status === 'APPROVED' || view.policy.status === 'REJECTED' ? (
            <section
              data-testid="claim-policy-terminal-note"
              className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700"
            >
              Phiên bản này đã ở trạng thái cuối ({STATUS_BADGE[view.policy.status].label}). Để thay
              đổi quy định, hãy tạo một bản nháp phiên bản mới trong danh sách chính sách khiếu nại.
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ClaimPolicyReviewPanel({ policyId }: { policyId: string }) {
  return (
    <SessionScreen
      title="Xét duyệt phiên bản chính sách khiếu nại"
      intro="Gửi duyệt bản nháp, phê duyệt hoặc từ chối phiên bản chính sách khiếu nại theo nguyên tắc tách bạch nhiệm vụ (SCR-RATE-01)."
    >
      {(token, onSessionInvalid) => (
        <ClaimPolicyReviewContent
          token={token}
          policyId={policyId}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
