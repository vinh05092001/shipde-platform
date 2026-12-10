'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ExceptionRedelivery, ExceptionRedeliveryStepInput } from '@shipde/contracts';
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ClipboardList,
  Lock,
  Send,
  Truck,
} from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { STATUS_LABEL } from '@/features/exceptions/labels';
import { clientRequestId } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  CAPABILITY_REFUSAL_LABELS,
  closeRedeliveryChecklist,
  parsePositiveVersion,
  RedeliveryApiError,
  requestExceptionRedelivery,
  STEP_FALLBACK_LABELS,
  tickRedeliveryStep,
  type RedeliveryFailureKind,
} from './exception-redelivery-api';

interface Feedback {
  tone: 'success' | 'warn' | 'error';
  message: string;
  correlationId: string | null;
  currentVersion: number | null;
}

export function ExceptionRedeliveryPanel({
  caseId,
  initialVersion = 1,
  token,
  onSessionInvalid,
}: {
  caseId: string;
  initialVersion?: number;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [versionRaw, setVersionRaw] = useState(String(initialVersion));
  const [confirmed, setConfirmed] = useState(false);
  const [redelivery, setRedelivery] = useState<ExceptionRedelivery | null>(null);
  const [carrierRef, setCarrierRef] = useState('');
  const [closeConfirmed, setCloseConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const keyRef = useRef<string>(clientRequestId());
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const parsedVersion = parsePositiveVersion(versionRaw);
  const canRequest = !busy && confirmed && parsedVersion !== null;

  function handleError(caught: unknown, session: ReturnType<typeof beginLedgerSession>) {
    if (!isCurrentSession(session)) return;
    if (
      caught instanceof RedeliveryApiError &&
      (caught.kind === 'session' || caught.kind === 'stale-session')
    ) {
      onSessionInvalid(session, caught.correlationId);
      return;
    }
    const err =
      caught instanceof RedeliveryApiError ? caught : new RedeliveryApiError('unavailable', null);
    const warnKinds: RedeliveryFailureKind[] = [
      'forbidden',
      'not-found',
      'already-open',
      'version-conflict',
      'not-applicable',
      'case-closed',
      'checklist-incomplete',
      'step-already-done',
      'version-exhausted',
      'conflict',
    ];
    setFeedback({
      tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
      message: err.message,
      correlationId: err.correlationId,
      currentVersion: err.currentVersion,
    });
  }

  async function handleRequest(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || !canRequest || parsedVersion === null) return;

    busyRef.current = true;
    setBusy(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await requestExceptionRedelivery(
        token,
        caseId,
        { version: parsedVersion, confirmed: true },
        keyRef.current,
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      keyRef.current = clientRequestId();
      setRedelivery(res.redelivery);
      setVersionRaw(String(res.redelivery.case_version));
      setFeedback({
        tone: 'success',
        message:
          res.redelivery.path === 'CARRIER_COMMAND'
            ? 'Đã ghi nhận lệnh giao lại tự động (đang chờ gửi sang hãng vận chuyển).'
            : 'Hãng chưa hỗ trợ lệnh tự động — đã mở danh sách kiểm tra xử lý thủ công.',
        correlationId: res.correlationId,
        currentVersion: null,
      });
    } catch (caught: unknown) {
      if (!controller.signal.aborted) handleError(caught, session);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleTick(step: ExceptionRedeliveryStepInput['step']) {
    if (!redelivery || busyRef.current) return;
    const trimmedRef = carrierRef.trim();
    if (step === 'RECORD_CARRIER_REFERENCE' && (trimmedRef.length < 1 || trimmedRef.length > 64)) {
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const input: ExceptionRedeliveryStepInput =
        step === 'RECORD_CARRIER_REFERENCE'
          ? { version: redelivery.version, step, carrier_reference: trimmedRef }
          : { version: redelivery.version, step };
      const res = await tickRedeliveryStep(token, caseId, redelivery.id, input, controller.signal);
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setRedelivery(res.redelivery);
      setFeedback({
        tone: 'success',
        message: `Đã đánh dấu hoàn tất bước: ${STEP_FALLBACK_LABELS[step]}.`,
        correlationId: res.correlationId,
        currentVersion: null,
      });
    } catch (caught: unknown) {
      if (!controller.signal.aborted) handleError(caught, session);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleClose(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!redelivery || busyRef.current || !closeConfirmed) return;

    busyRef.current = true;
    setBusy(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await closeRedeliveryChecklist(
        token,
        caseId,
        redelivery.id,
        { version: redelivery.version, confirmed: true },
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setRedelivery(res.redelivery);
      setFeedback({
        tone: 'success',
        message: 'Đã hoàn tất danh sách kiểm tra giao lại thủ công và chuyển ca sang chờ phát lại.',
        correlationId: res.correlationId,
        currentVersion: null,
      });
    } catch (caught: unknown) {
      if (!controller.signal.aborted) handleError(caught, session);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      setBusy(false);
    }
  }

  const completedSteps = redelivery?.checklist.filter((step) => step.done).length ?? 0;
  const allStepsDone =
    redelivery !== null &&
    redelivery.checklist.length > 0 &&
    redelivery.checklist.every((item) => item.done);

  const versionAction = feedback && feedback.currentVersion !== null && !redelivery && (
    <button
      type="button"
      className="btn-secondary shrink-0"
      onClick={() => {
        setVersionRaw(String(feedback.currentVersion));
        keyRef.current = clientRequestId();
        setFeedback(null);
      }}
    >
      Cập nhật sang phiên bản {feedback.currentVersion}
    </button>
  );

  return (
    <div className="space-y-6">
      <nav aria-label="Điều hướng xử lý giao lại" className="flex flex-wrap gap-2">
        <Link href="/exceptions" className="btn-secondary">
          <ArrowLeft size={16} aria-hidden="true" />
          Về hộp việc cứu đơn
        </Link>
        <Link href="/reports/exception-outcomes" className="btn-secondary">
          Xem báo cáo hiệu quả cứu đơn
          <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
      </nav>

      {feedback?.tone === 'error' ? (
        <EmptyState
          kind="error"
          testId="redelivery-feedback-error"
          title="Chưa xử lý được yêu cầu giao lại"
          description={feedback.message}
          details={feedback.correlationId}
          action={versionAction}
        />
      ) : feedback ? (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`redelivery-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
          }
        >
          <div className="flex items-start gap-2.5">
            {feedback.tone === 'success' ? (
              <CheckCircle2
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
              />
            ) : (
              <Lock
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
              />
            )}
            <div className="space-y-1">
              <p className="font-semibold">{feedback.message}</p>
              <CorrelationId disclosure value={feedback.correlationId} />
            </div>
          </div>
          {versionAction}
        </section>
      ) : null}

      {!redelivery && (
        <SectionCard
          title="Xác nhận yêu cầu giao lại"
          icon={Truck}
          description="Hệ thống tự động kiểm tra năng lực hãng: gửi lệnh giao lại nếu hãng đã xác nhận hỗ trợ, hoặc mở danh sách xử lý thủ công nếu cần liên hệ tổng đài."
        >
          <form
            onSubmit={handleRequest}
            aria-label="Xác nhận yêu cầu giao lại"
            className="space-y-5"
          >
            <div className="space-y-1.5">
              <label htmlFor="redelivery-case-version" className="block text-sm font-semibold">
                Phiên bản ca ngoại lệ hiện thấy
              </label>
              <input
                id="redelivery-case-version"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                disabled={busy}
                value={versionRaw}
                onChange={(e) => {
                  setVersionRaw(e.target.value);
                  keyRef.current = clientRequestId();
                }}
                className="modern-input w-full max-w-xs tabular-nums"
              />
            </div>
            <details className="text-meta text-(--text-secondary)">
              <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
              <p className="mt-1">
                Mã ca ngoại lệ: <code className="break-all">{caseId}</code>
              </p>
            </details>

            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-(--border-subtle) p-4 text-sm">
              <input
                type="checkbox"
                checked={confirmed}
                disabled={busy}
                onChange={(e) => setConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-(--border-focus)"
              />
              <span>
                Tôi xác nhận muốn yêu cầu giao lại cho đơn giao thất bại này và hiểu rằng hệ thống
                sẽ không tự gửi lại yêu cầu khi chưa xác định kết quả do lỗi kết nối.
              </span>
            </label>

            <div className="flex justify-end border-t border-(--border-subtle) pt-4">
              <button type="submit" className="btn-primary" disabled={!canRequest} aria-busy={busy}>
                <Send aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
                {busy ? 'Đang gửi yêu cầu…' : 'Xác nhận yêu cầu giao lại'}
              </button>
            </div>
          </form>
        </SectionCard>
      )}

      {redelivery && redelivery.path === 'CARRIER_COMMAND' && (
        <SectionCard
          title="Lệnh giao lại tự động"
          icon={Truck}
          testId="redelivery-carrier-command"
          actions={<StatusBadge tone="warn" label="Chờ gửi hãng" icon="auto" />}
        >
          <p className="text-sm text-(--text-secondary)">
            Lệnh giao lại đã được ghi nhận an toàn. Trạng thái ca ngoại lệ:{' '}
            <strong className="font-semibold">
              {STATUS_LABEL[redelivery.case_status] ?? 'Chưa rõ trạng thái'}
            </strong>{' '}
            (phiên bản <span className="tabular-nums">{redelivery.case_version}</span>).
          </p>
        </SectionCard>
      )}

      {redelivery && redelivery.path === 'MANUAL_CHECKLIST' && (
        <>
          <div className="max-w-sm">
            <StatCard
              label="Bước đã hoàn tất"
              value={`${completedSteps}/${redelivery.checklist.length}`}
              tone={allStepsDone ? 'ok' : completedSteps ? 'info' : 'neutral'}
              icon={ClipboardList}
            />
          </div>
          <SectionCard
            title="Danh sách xử lý giao lại thủ công"
            icon={ClipboardList}
            testId="redelivery-manual-checklist"
            description={
              redelivery.capability_outcome
                ? `Lý do chuyển thủ công: ${CAPABILITY_REFUSAL_LABELS[redelivery.capability_outcome]}`
                : undefined
            }
            actions={
              <StatusBadge
                testId="checklist-status-badge"
                tone={redelivery.status === 'CHECKLIST_DONE' ? 'ok' : 'warn'}
                label={
                  redelivery.status === 'CHECKLIST_DONE' ? 'Đã hoàn tất & đóng' : 'Đang thực hiện'
                }
                icon="auto"
              />
            }
          >
            <ol className="divide-y divide-(--border-subtle)">
              {redelivery.checklist.map((step) => {
                const needsRef = step.code === 'RECORD_CARRIER_REFERENCE';
                return (
                  <li
                    key={step.code}
                    data-testid={`checklist-step-${step.code}`}
                    className="flex flex-col items-start gap-3 py-3 text-sm sm:flex-row sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <p
                        className="clamp-2 font-semibold"
                        title={step.label || STEP_FALLBACK_LABELS[step.code]}
                      >
                        {step.label || STEP_FALLBACK_LABELS[step.code]}
                      </p>
                      {needsRef && !step.done && redelivery.status === 'CHECKLIST_OPEN' && (
                        <div className="pt-1">
                          <label
                            htmlFor="carrier-ref-input"
                            className="block text-xs text-(--text-secondary)"
                          >
                            Mã phiếu / tham chiếu hãng (1–64 ký tự)
                          </label>
                          <input
                            id="carrier-ref-input"
                            type="text"
                            value={carrierRef}
                            disabled={busy}
                            maxLength={64}
                            onChange={(e) => setCarrierRef(e.target.value)}
                            placeholder="Ví dụ: CS-20261205-01"
                            className="modern-input mt-1 w-full max-w-xs"
                          />
                        </div>
                      )}
                      {needsRef && redelivery.carrier_reference && (
                        <p className="text-xs text-(--text-secondary)">
                          Mã tham chiếu đã lưu:{' '}
                          <code
                            className="block truncate font-mono"
                            title={redelivery.carrier_reference}
                          >
                            {redelivery.carrier_reference}
                          </code>
                        </p>
                      )}
                    </div>
                    {step.done ? (
                      <StatusBadge tone="ok" label="Đã xong" />
                    ) : (
                      <button
                        type="button"
                        className="btn-secondary shrink-0"
                        disabled={
                          busy ||
                          redelivery.status !== 'CHECKLIST_OPEN' ||
                          (needsRef && carrierRef.trim().length === 0)
                        }
                        onClick={() => handleTick(step.code)}
                      >
                        <Check size={16} aria-hidden="true" />
                        Đánh dấu hoàn tất
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>

            {redelivery.status === 'CHECKLIST_OPEN' && (
              <form
                onSubmit={handleClose}
                className="mt-4 space-y-3 border-t border-(--border-subtle) pt-4"
              >
                <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    checked={closeConfirmed}
                    disabled={busy || !allStepsDone}
                    onChange={(e) => setCloseConfirmed(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-(--border-focus)"
                  />
                  <span>
                    Xác nhận đã hoàn tất cả 4 bước và chuyển ca ngoại lệ sang trạng thái chờ hãng
                    phát lại.
                  </span>
                </label>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={busy || !allStepsDone || !closeConfirmed}
                  aria-busy={busy}
                >
                  {busy ? 'Đang đóng danh sách…' : 'Đóng danh sách kiểm tra'}
                </button>
              </form>
            )}
          </SectionCard>
        </>
      )}
    </div>
  );
}
