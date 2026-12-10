'use client';

import type { ClaimPolicy } from '@shipde/contracts';
import Link from 'next/link';
import { ClipboardCheck } from 'lucide-react';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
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

const POLICY_TONE = {
  DRAFT: 'neutral',
  PENDING_REVIEW: 'warn',
  APPROVED: 'ok',
  REJECTED: 'risk',
} as const;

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
            className="font-medium text-(--text-primary) underline hover:text-(--text-primary)"
          >
            ← Danh sách chính sách khiếu nại
          </Link>
          <Link
            href="/reconciliation/rates/claims/effective"
            className="font-medium text-(--text-primary) underline hover:text-(--text-primary)"
          >
            Tra cứu chính sách hiệu lực →
          </Link>
        </div>
        {validId ? (
          <button
            type="button"
            onClick={handleReload}
            disabled={view.kind === 'loading' || busyAction !== null}
            className="btn-secondary"
          >
            Tải lại
          </button>
        ) : null}
      </div>

      {view.kind === 'invalid-id' ? (
        <section
          role="alert"
          data-testid="claim-policy-invalid-id"
          className="rounded-xl border border-(--status-warn-text) bg-(--bg-subtle) p-5 text-sm text-(--status-warn-text)"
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
          className="space-y-2 rounded-xl border border-(--status-warn-text) bg-(--bg-subtle) p-5 text-sm text-(--status-warn-text)"
        >
          <h2 className="text-base font-semibold">Không tìm thấy phiên bản chính sách</h2>
          <p>Phiên bản không tồn tại hoặc không thuộc cửa hàng hiện tại.</p>
          <CorrelationId disclosure value={view.correlationId} />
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
              ? 'border-(--status-ok-text) bg-(--bg-subtle) text-(--status-ok-text)'
              : 'border-(--status-risk-text) bg-(--bg-subtle) text-(--status-risk-text)'
          }`}
        >
          <p className="font-medium">{outcome.message}</p>
          <CorrelationId disclosure value={outcome.correlationId} />
        </section>
      ) : null}

      {view.kind === 'ready' ? (
        <div className="space-y-6">
          <SectionCard testId="claim-policy-review-detail" flush>
            <div
              role="region"
              aria-labelledby="claim-policy-detail-heading"
              className="space-y-5 p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-(--border-subtle) pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2
                      id="claim-policy-detail-heading"
                      className="text-lg font-semibold text-(--text-primary)"
                    >
                      {CARRIER_LABEL[view.policy.carrier_code]} —{' '}
                      {CATEGORY_LABEL[view.policy.claim_category]} (v{view.policy.version})
                    </h2>
                    <StatusBadge
                      testId="claim-policy-status-badge"
                      tone={POLICY_TONE[view.policy.status]}
                      label={STATUS_BADGE[view.policy.status].label}
                    />
                  </div>
                  <details className="mt-1 text-meta text-(--text-secondary)">
                    <summary className="cursor-pointer">Mã phiên bản (chi tiết kỹ thuật)</summary>
                    <code className="break-all">{view.policy.id}</code>
                  </details>
                </div>
                <CorrelationId disclosure value={view.correlationId} />
              </div>

              <dl className="grid gap-4 sm:grid-cols-3">
                <div className="rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-4">
                  <dt className="text-xs font-medium text-(--text-secondary)">Hạn nộp khiếu nại</dt>
                  <dd className="mt-1 text-sm font-semibold text-(--text-primary)">
                    {view.policy.deadline_days} ngày lịch sau mốc{' '}
                    {TRIGGER_LABEL[view.policy.trigger_event]}
                  </dd>
                </div>

                <div className="rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-4">
                  <dt className="text-xs font-medium text-(--text-secondary)">
                    Khoảng hiệu lực (bao gồm)
                  </dt>
                  <dd className="mt-1 font-mono text-sm font-semibold text-(--text-primary)">
                    {formatDate(view.policy.effective_from)} –{' '}
                    {view.policy.effective_to
                      ? formatDate(view.policy.effective_to)
                      : 'Không giới hạn'}
                  </dd>
                </div>

                <div className="rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-4">
                  <dt className="text-xs font-medium text-(--text-secondary)">Nguồn căn cứ</dt>
                  <dd className="mt-1 break-words text-sm text-(--text-primary)">
                    {view.policy.source_reference}
                  </dd>
                </div>
              </dl>

              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-(--text-primary)">Chứng từ yêu cầu</h3>
                <ul className="flex flex-wrap gap-2">
                  {view.policy.evidence_requirements.map((code) => (
                    <li
                      key={code}
                      className="rounded-md border border-(--border-subtle) bg-(--bg-subtle) px-2.5 py-1 text-xs font-medium text-(--text-primary)"
                    >
                      {EVIDENCE_LABEL[code]}
                    </li>
                  ))}
                </ul>
              </div>

              <dl className="grid gap-3 border-t border-(--border-subtle) pt-4 text-xs text-(--text-secondary) sm:grid-cols-3">
                <div>
                  <dt className="font-medium text-(--text-secondary)">Người tạo</dt>
                  <dd className="mt-0.5 break-all font-mono text-(--text-primary)">
                    {view.policy.created_by ? (
                      <details>
                        <summary className="cursor-pointer">Chi tiết kỹ thuật người tạo</summary>
                        <code className="break-all">{view.policy.created_by}</code>
                      </details>
                    ) : null}
                  </dd>
                  <dd className="text-(--text-secondary)">
                    {formatTimestamp(view.policy.created_at)}
                  </dd>
                </div>
                <div>
                  <dt className="font-medium text-(--text-secondary)">Người gửi duyệt</dt>
                  <dd className="mt-0.5 break-all font-mono text-(--text-primary)">
                    {view.policy.submitted_by ? (
                      <details>
                        <summary className="cursor-pointer">
                          Chi tiết kỹ thuật người gửi duyệt
                        </summary>
                        <code className="break-all">{view.policy.submitted_by}</code>
                      </details>
                    ) : (
                      'Chưa gửi duyệt'
                    )}
                  </dd>
                  {view.policy.submitted_at ? (
                    <dd className="text-(--text-secondary)">
                      {formatTimestamp(view.policy.submitted_at)}
                    </dd>
                  ) : null}
                </div>
                <div>
                  <dt className="font-medium text-(--text-secondary)">Người duyệt / từ chối</dt>
                  <dd className="mt-0.5 break-all font-mono text-(--text-primary)">
                    {view.policy.reviewed_by ? (
                      <details>
                        <summary className="cursor-pointer">Chi tiết kỹ thuật người duyệt</summary>
                        <code className="break-all">{view.policy.reviewed_by}</code>
                      </details>
                    ) : (
                      NO_REVIEWER[view.policy.status]
                    )}
                  </dd>
                  {view.policy.reviewed_at ? (
                    <dd className="text-(--text-secondary)">
                      {formatTimestamp(view.policy.reviewed_at)}
                    </dd>
                  ) : null}
                  {view.policy.review_note ? (
                    <dd
                      data-testid="claim-policy-review-note"
                      className="mt-1 font-sans text-(--status-risk-text)"
                    >
                      Lý do từ chối: {view.policy.review_note}
                    </dd>
                  ) : null}
                </div>
              </dl>
            </div>
          </SectionCard>

          {view.policy.status === 'DRAFT' ? (
            <SectionCard testId="claim-policy-submit-panel" flush>
              <div
                role="region"
                aria-labelledby="claim-policy-submit-heading"
                className="space-y-3 p-5"
              >
                <h3
                  id="claim-policy-submit-heading"
                  className="text-sm font-semibold text-(--text-primary)"
                >
                  Gửi duyệt bản nháp
                </h3>
                <p className="text-xs text-(--text-secondary)">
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
                  className="btn-primary"
                >
                  {busyAction === 'submit' ? 'Đang gửi duyệt…' : 'Gửi duyệt phiên bản'}
                </button>
              </div>
            </SectionCard>
          ) : null}

          {view.policy.status === 'PENDING_REVIEW' ? (
            <SectionCard testId="claim-policy-decision-panel" flush>
              <div
                role="region"
                aria-labelledby="claim-policy-decision-heading"
                className="space-y-3 p-5"
              >
                <div>
                  <h3
                    id="claim-policy-decision-heading"
                    className="text-sm font-semibold text-(--text-primary)"
                  >
                    Phê duyệt hoặc từ chối phiên bản
                  </h3>
                  <p className="mt-1 text-xs text-(--text-secondary)">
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
                    className="btn-primary"
                  >
                    {busyAction === 'approve' ? 'Đang phê duyệt…' : 'Phê duyệt phiên bản'}
                  </button>
                </div>

                <form
                  onSubmit={handleRejectSubmit}
                  noValidate
                  className="space-y-3 border-t border-(--border-subtle) pt-4"
                >
                  <label
                    htmlFor="claim-policy-reject-reason"
                    className="block text-sm font-medium text-(--text-primary)"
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
                    className="modern-input block w-full"
                  />
                  {reasonError ? (
                    <p role="alert" className="text-sm font-medium text-(--status-risk-text)">
                      {reasonError}
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    disabled={busyAction !== null}
                    className="btn-secondary text-(--status-risk-text)"
                  >
                    {busyAction === 'reject' ? 'Đang từ chối…' : 'Từ chối phiên bản'}
                  </button>
                </form>
              </div>
            </SectionCard>
          ) : null}

          {view.policy.status === 'APPROVED' || view.policy.status === 'REJECTED' ? (
            <section
              data-testid="claim-policy-terminal-note"
              className="rounded-xl border border-(--border-subtle) bg-(--bg-subtle) p-4 text-sm text-(--text-secondary)"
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
      headerIcon={ClipboardCheck}
      discloseReference
      intro="Gửi duyệt bản nháp, phê duyệt hoặc từ chối phiên bản chính sách khiếu nại theo nguyên tắc tách bạch nhiệm vụ."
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
