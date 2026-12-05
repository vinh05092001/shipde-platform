'use client';

import type { ClaimDeadline, ClaimDeadlineRecord } from '@shipde/contracts';
import { AlertTriangle, CalendarClock, CheckCircle2, FileCheck2, Lock } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  CLAIM_CARRIERS,
  CLAIM_CATEGORIES,
  CLAIM_TRIGGERS,
  type ClaimCarrier,
  type ClaimCategory,
  ClaimDeadlineError,
  type ClaimDeadlineFailureKind,
  type ClaimEvidence,
  type ClaimTrigger,
  type ClaimTriggerSource,
  calculateClaimDeadline,
  localDateTimeToVietnamRfc3339,
  recordClaimDeadline,
} from './claim-deadline-api';

const CARRIER_LABELS: Record<ClaimCarrier, string> = {
  GHN: 'Giao Hàng Nhanh (GHN)',
  GHTK: 'Giao Hàng Tiết Kiệm (GHTK)',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

const CATEGORY_LABELS: Record<ClaimCategory, string> = {
  LOST: 'Thất lạc hàng hóa',
  DAMAGED: 'Hư hỏng / bể vỡ',
  FEE: 'Sai lệch cước phí',
  COD: 'Sai lệch tiền thu hộ (COD)',
};

const TRIGGER_LABELS: Record<ClaimTrigger, string> = {
  PICKED_UP: 'Đã bàn giao lấy hàng (PICKED_UP)',
  DELIVERED: 'Đã giao hàng (DELIVERED)',
  RETURN_RECEIVED: 'Kho nhận lại hàng hoàn (RETURN_RECEIVED)',
  STATEMENT_RECEIVED: 'Nhận bảng kê đối soát (STATEMENT_RECEIVED)',
};

const EVIDENCE_LABELS: Record<ClaimEvidence, string> = {
  PACKING_PHOTO: 'Ảnh đóng gói hàng hóa',
  PACKING_VIDEO: 'Video đóng gói / mở kiện',
  INVOICE: 'Hóa đơn giá trị hàng hóa',
  DELIVERY_PROOF: 'Biên bản giao / nhận hàng',
  RETURN_RECEIPT_PHOTO: 'Ảnh phiếu nhận hàng hoàn',
  CARRIER_STATEMENT: 'Bảng kê đối soát từ hãng',
  CORRESPONDENCE: 'Lịch sử trao đổi / xác nhận với hãng',
};

const TRIGGER_SOURCE_LABELS: Record<ClaimTriggerSource, string> = {
  SHIPMENT_EVENT: 'Sự kiện hành trình vận đơn',
  RETURN_RECORD: 'Phiếu nhận hàng hoàn tại kho',
  STATEMENT_IMPORT: 'Lần nhập bảng kê đối soát',
};

interface Feedback {
  tone: 'warn' | 'error';
  kind: ClaimDeadlineFailureKind;
  message: string;
  correlationId: string | null;
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(parsed);
}

function DeadlineSummaryCard({
  deadline,
  correlationId,
  recordMeta,
}: {
  deadline: ClaimDeadline;
  correlationId: string | null;
  recordMeta?: {
    record: ClaimDeadlineRecord;
    changed: boolean;
  };
}) {
  return (
    <section
      aria-labelledby="deadline-result-heading"
      data-testid="claim-deadline-result"
      className="modern-card space-y-4 border-(--status-ok-border) p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="deadline-result-heading" className="flex items-center gap-2 font-semibold">
            <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Hạn nộp khiếu nại theo chính sách đã phê duyệt
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            {CARRIER_LABELS[deadline.carrier_code]} · {CATEGORY_LABELS[deadline.claim_category]} ·{' '}
            {TRIGGER_LABELS[deadline.trigger_event]}
          </p>
        </div>

        {recordMeta && (
          <span
            data-testid="claim-deadline-expiry-badge"
            className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${
              recordMeta.record.expired
                ? 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
                : 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
            }`}
          >
            {recordMeta.record.expired ? 'Đã quá hạn nộp khiếu nại' : 'Còn hạn nộp khiếu nại'}
          </span>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-(--border-subtle) p-3">
          <p className="text-xs text-(--text-secondary)">Ngày mốc (VN)</p>
          <p className="mt-1 font-mono text-base font-semibold">{deadline.trigger_local_date}</p>
        </div>
        <div className="rounded-lg border border-(--border-subtle) p-3">
          <p className="text-xs text-(--text-secondary)">Thời hạn quy định</p>
          <p className="mt-1 text-base font-semibold tabular-nums">
            {deadline.deadline_days} ngày lịch
          </p>
        </div>
        <div className="rounded-lg border border-(--border-subtle) p-3">
          <p className="text-xs text-(--text-secondary)">Ngày cuối được nộp (VN)</p>
          <p
            data-testid="claim-deadline-local-date"
            className="mt-1 font-mono text-base font-bold text-(--status-ok-text)"
          >
            {deadline.deadline_local_date}
          </p>
        </div>
        <div className="rounded-lg border border-(--border-subtle) p-3">
          <p className="text-xs text-(--text-secondary)">Chính sách áp dụng</p>
          <p className="mt-1 text-sm font-semibold">Phiên bản v{deadline.policy.version}</p>
          <p className="text-xs text-(--text-secondary)">
            {deadline.policy.effective_from} → {deadline.policy.effective_to ?? 'Không giới hạn'}
          </p>
        </div>
      </div>

      <div className="text-xs text-(--text-secondary)">
        Hạn chót chính xác (23:59:59.999 giờ Việt Nam):{' '}
        <span className="font-mono font-semibold">{formatDateTime(deadline.deadline_at)}</span>{' '}
        (UTC: <span className="font-mono">{deadline.deadline_at}</span>)
      </div>

      {recordMeta && (
        <div className="rounded-lg border border-(--border-subtle) p-3 text-xs text-(--text-secondary)">
          Nguồn xác định mốc thời gian:{' '}
          <span className="font-semibold">
            {TRIGGER_SOURCE_LABELS[recordMeta.record.trigger_source]}
          </span>{' '}
          · Đánh giá lúc{' '}
          <span className="font-mono">{formatDateTime(recordMeta.record.evaluated_at)}</span> ·{' '}
          {recordMeta.changed
            ? 'Đã lưu hạn mới vào hồ sơ khiếu nại.'
            : 'Hạn trên hồ sơ khiếu nại không thay đổi.'}
        </div>
      )}

      <div className="space-y-2">
        <h3 className="text-sm font-semibold">
          Danh mục chứng từ bắt buộc ({deadline.evidence_requirements.length})
        </h3>
        {deadline.evidence_requirements.length === 0 ? (
          <p className="text-sm text-(--text-secondary)">
            Chính sách không yêu cầu thêm chứng từ đính kèm cố định.
          </p>
        ) : (
          <ul className="grid gap-1.5 sm:grid-cols-2">
            {deadline.evidence_requirements.map((item) => (
              <li
                key={item}
                className="flex items-center gap-2 rounded-lg border border-(--border-subtle) px-3 py-2 text-sm"
              >
                <FileCheck2
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-(--status-ok-text)"
                />
                <span>{EVIDENCE_LABELS[item]}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <CorrelationId value={correlationId} />
    </section>
  );
}

export function ClaimDeadlinePanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [carrier, setCarrier] = useState<ClaimCarrier>('GHN');
  const [category, setCategory] = useState<ClaimCategory>('LOST');
  const [trigger, setTrigger] = useState<ClaimTrigger>('DELIVERED');
  const [triggerLocal, setTriggerLocal] = useState('2026-12-01T10:00');
  const [claimIdInput, setClaimIdInput] = useState('');

  const [busyAction, setBusyAction] = useState<'calc' | 'record' | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [calcResult, setCalcResult] = useState<{
    deadline: ClaimDeadline;
    correlationId: string | null;
  } | null>(null);
  const [recordResult, setRecordResult] = useState<{
    record: ClaimDeadlineRecord;
    changed: boolean;
    correlationId: string | null;
  } | null>(null);

  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const triggerRfc3339 = localDateTimeToVietnamRfc3339(triggerLocal);
  const trimmedClaimId = claimIdInput.trim();
  const claimIdValid = isUuid(trimmedClaimId);

  async function handleCalculate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || !triggerRfc3339) return;

    busyRef.current = true;
    setBusyAction('calc');
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await calculateClaimDeadline(
        token,
        {
          carrier_code: carrier,
          claim_category: category,
          trigger_event: trigger,
          trigger_occurred_at: triggerRfc3339,
        },
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setRecordResult(null);
      setCalcResult(res);
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof ClaimDeadlineError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof ClaimDeadlineError ? caught : new ClaimDeadlineError('unavailable', null);
      const warnKinds: ClaimDeadlineFailureKind[] = [
        'forbidden',
        'not-found',
        'rule-not-approved',
        'trigger-mismatch',
        'trigger-not-recorded',
        'invalid-state',
        'conflict',
        'validation',
      ];
      setCalcResult(null);
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        kind: err.kind,
        message: err.message,
        correlationId: err.correlationId,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      setBusyAction(null);
    }
  }

  async function handleRecord(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || !claimIdValid) return;

    busyRef.current = true;
    setBusyAction('record');
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await recordClaimDeadline(token, trimmedClaimId, controller.signal);
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setCalcResult(null);
      setRecordResult(res);
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof ClaimDeadlineError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof ClaimDeadlineError ? caught : new ClaimDeadlineError('unavailable', null);
      const warnKinds: ClaimDeadlineFailureKind[] = [
        'forbidden',
        'not-found',
        'rule-not-approved',
        'trigger-mismatch',
        'trigger-not-recorded',
        'invalid-state',
        'conflict',
        'validation',
      ];
      setRecordResult(null);
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        kind: err.kind,
        message: err.message,
        correlationId: err.correlationId,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      setBusyAction(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <Link href="/reconciliation/rates/claims" className="text-(--text-secondary) underline">
          Quản lý chính sách khiếu nại đã phê duyệt
        </Link>
      </div>

      {feedback && (
        <section
          role="alert"
          data-testid={`claim-deadline-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'warn'
              ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
              : 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          <div className="flex items-start gap-2.5">
            {feedback.tone === 'warn' ? (
              <Lock
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
              />
            ) : (
              <AlertTriangle
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-risk-text)"
              />
            )}
            <div className="space-y-1">
              <p className="font-semibold">{feedback.message}</p>
              <CorrelationId value={feedback.correlationId} />
            </div>
          </div>
          {feedback.kind === 'rule-not-approved' && (
            <Link href="/reconciliation/rates/claims" className="btn-secondary shrink-0 text-xs">
              Mở chính sách khiếu nại
            </Link>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <form
          onSubmit={handleCalculate}
          aria-labelledby="calc-deadline-heading"
          className="modern-card space-y-4 p-4 sm:p-5 lg:col-span-2"
        >
          <div>
            <h2 id="calc-deadline-heading" className="flex items-center gap-2 font-semibold">
              <CalendarClock aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
              Tra cứu hạn khiếu nại từ chính sách đã phê duyệt
            </h2>
            <p className="mt-0.5 text-sm text-(--text-secondary)">
              Chỉ dùng phiên bản chính sách APPROVED có hiệu lực vào ngày sự kiện theo lịch Việt Nam
              (UTC+07:00). Không bao giờ tự đoán hạn mặc định.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="deadline-carrier" className="block text-sm font-semibold">
                Hãng vận chuyển
              </label>
              <select
                id="deadline-carrier"
                value={carrier}
                disabled={busyAction !== null}
                onChange={(event) => setCarrier(event.target.value as ClaimCarrier)}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm focus:border-(--border-focus) focus:outline-none"
              >
                {CLAIM_CARRIERS.map((code) => (
                  <option key={code} value={code}>
                    {CARRIER_LABELS[code]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="deadline-category" className="block text-sm font-semibold">
                Loại khiếu nại
              </label>
              <select
                id="deadline-category"
                value={category}
                disabled={busyAction !== null}
                onChange={(event) => setCategory(event.target.value as ClaimCategory)}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm focus:border-(--border-focus) focus:outline-none"
              >
                {CLAIM_CATEGORIES.map((code) => (
                  <option key={code} value={code}>
                    {CATEGORY_LABELS[code]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="deadline-trigger" className="block text-sm font-semibold">
                Sự kiện mốc tính hạn
              </label>
              <select
                id="deadline-trigger"
                value={trigger}
                disabled={busyAction !== null}
                onChange={(event) => setTrigger(event.target.value as ClaimTrigger)}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm focus:border-(--border-focus) focus:outline-none"
              >
                {CLAIM_TRIGGERS.map((code) => (
                  <option key={code} value={code}>
                    {TRIGGER_LABELS[code]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="deadline-occurred-at" className="block text-sm font-semibold">
                Thời điểm sự kiện (giờ Việt Nam)
              </label>
              <input
                id="deadline-occurred-at"
                type="datetime-local"
                value={triggerLocal}
                disabled={busyAction !== null}
                onChange={(event) => setTriggerLocal(event.target.value)}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 font-mono text-sm focus:border-(--border-focus) focus:outline-none"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              className="btn-primary"
              disabled={busyAction !== null || !triggerRfc3339}
              aria-busy={busyAction === 'calc'}
            >
              {busyAction === 'calc' ? 'Đang tính hạn…' : 'Tính hạn khiếu nại'}
            </button>
          </div>
        </form>

        <form
          onSubmit={handleRecord}
          aria-labelledby="record-deadline-heading"
          className="modern-card flex flex-col justify-between space-y-4 p-4 sm:p-5"
        >
          <div className="space-y-3">
            <div>
              <h2 id="record-deadline-heading" className="font-semibold">
                Ghi nhận hạn lên hồ sơ DRAFT
              </h2>
              <p className="mt-0.5 text-sm text-(--text-secondary)">
                Tự lấy mốc thời gian từ hành trình vận đơn, phiếu hoàn hoặc bảng kê và gắn phiên bản
                chính sách vào hồ sơ khiếu nại.
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="record-claim-id" className="block text-sm font-semibold">
                Mã hồ sơ khiếu nại (UUID)
              </label>
              <input
                id="record-claim-id"
                type="text"
                value={claimIdInput}
                disabled={busyAction !== null}
                autoComplete="off"
                placeholder="xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx"
                onChange={(event) => setClaimIdInput(event.target.value)}
                className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 font-mono text-sm focus:border-(--border-focus) focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            className="btn-secondary w-full"
            disabled={busyAction !== null || !claimIdValid}
            aria-busy={busyAction === 'record'}
          >
            {busyAction === 'record' ? 'Đang ghi nhận…' : 'Tính & lưu vào hồ sơ'}
          </button>
        </form>
      </div>

      {calcResult && (
        <DeadlineSummaryCard
          deadline={calcResult.deadline}
          correlationId={calcResult.correlationId}
        />
      )}

      {recordResult && (
        <DeadlineSummaryCard
          deadline={recordResult.record.deadline}
          correlationId={recordResult.correlationId}
          recordMeta={{ record: recordResult.record, changed: recordResult.changed }}
        />
      )}
    </div>
  );
}
