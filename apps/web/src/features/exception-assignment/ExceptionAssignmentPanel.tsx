'use client';

import type { ExceptionAssignment } from '@shipde/contracts';
import { AlertTriangle, CheckCircle2, Lock, UserCheck } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  assignExceptionCase,
  ExceptionAssignError,
  type ExceptionAssignFailureKind,
  type ExceptionAssignmentStatus,
  parseCaseVersion,
} from './exception-assignment-api';

const STATUS_LABELS: Record<ExceptionAssignmentStatus, string> = {
  OPEN: 'Mới phát sinh (OPEN)',
  ASSIGNED: 'Đã nhận / phân công (ASSIGNED)',
  CONTACTING: 'Đang liên hệ (CONTACTING)',
  WAITING_CUSTOMER: 'Chờ khách phản hồi (WAITING_CUSTOMER)',
  REATTEMPT_REQUESTED: 'Đã yêu cầu giao lại (REATTEMPT_REQUESTED)',
  WAITING_REATTEMPT: 'Chờ giao lại (WAITING_REATTEMPT)',
  RESCUED: 'Đã cứu thành công (RESCUED)',
  RETURNING: 'Đang hoàn (RETURNING)',
  RETURNED: 'Đã hoàn (RETURNED)',
  UNRESOLVED: 'Không xử lý được (UNRESOLVED)',
};

interface Feedback {
  tone: 'success' | 'warn' | 'error';
  message: string;
  correlationId: string | null;
  currentVersion: number | null;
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

export function ExceptionAssignmentPanel({
  caseId,
  token,
  onSessionInvalid,
  initialVersion = 1,
}: {
  caseId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
  initialVersion?: number;
}) {
  const [assigneeId, setAssigneeId] = useState('');
  const [versionRaw, setVersionRaw] = useState(String(initialVersion));
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [latest, setLatest] = useState<ExceptionAssignment | null>(null);

  const submittingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const trimmedAssignee = assigneeId.trim();
  const parsedVersion = parseCaseVersion(versionRaw);
  const canSubmit = !submitting && isUuid(trimmedAssignee) && parsedVersion !== null;

  async function handleAssign(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || !canSubmit || parsedVersion === null) return;

    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await assignExceptionCase(
        token,
        caseId,
        { assignee_user_id: trimmedAssignee, version: parsedVersion },
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setLatest(res.assignment);
      setVersionRaw(String(res.assignment.version));
      setFeedback({
        tone: 'success',
        message: `Đã cập nhật người phụ trách cho hồ sơ sự cố (trạng thái: ${STATUS_LABELS[res.assignment.status]}, phiên bản v${res.assignment.version}).`,
        correlationId: res.correlationId,
        currentVersion: null,
      });
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof ExceptionAssignError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof ExceptionAssignError
          ? caught
          : new ExceptionAssignError('unavailable', null);
      const warnKinds: ExceptionAssignFailureKind[] = [
        'forbidden',
        'scope-forbidden',
        'not-found',
        'version-conflict',
        'case-closed',
        'assignee-not-eligible',
        'validation',
      ];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
        currentVersion: err.currentVersion,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <Link href="/exceptions" className="text-(--text-secondary) underline">
          Về danh sách ngoại lệ giao hàng
        </Link>
        <Link
          href={`/exceptions/${encodeURIComponent(caseId)}/redelivery`}
          className="text-(--text-secondary) underline"
        >
          Yêu cầu giao lại / checklist thủ công
        </Link>
      </div>

      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`exception-assign-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : feedback.tone === 'warn'
                ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
                : 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          <div className="flex items-start gap-2.5">
            {feedback.tone === 'success' ? (
              <CheckCircle2
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
              />
            ) : feedback.tone === 'warn' ? (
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

          {feedback.currentVersion !== null && (
            <button
              type="button"
              className="btn-secondary shrink-0 text-xs"
              onClick={() => {
                setVersionRaw(String(feedback.currentVersion));
                setFeedback(null);
              }}
            >
              Áp dụng phiên bản v{feedback.currentVersion}
            </button>
          )}
        </section>
      )}

      <form
        onSubmit={handleAssign}
        aria-labelledby="exception-assign-heading"
        className="modern-card space-y-4 p-4 sm:p-5"
      >
        <div>
          <h2 id="exception-assign-heading" className="flex items-center gap-2 font-semibold">
            <UserCheck aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Phân công / nhận xử lý hồ sơ sự cố
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            Mã hồ sơ: <span className="font-mono font-semibold">{caseId}</span>. Kiểm soát đồng thời
            bằng số phiên bản hồ sơ để tránh hai nhân sự ghi đè nhau.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5 sm:col-span-2">
            <label htmlFor="assign-user-id" className="block text-sm font-semibold">
              Mã nhân sự phụ trách (UUID) *
            </label>
            <input
              id="assign-user-id"
              type="text"
              value={assigneeId}
              disabled={submitting}
              autoComplete="off"
              placeholder="xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx"
              onChange={(e) => setAssigneeId(e.target.value)}
              className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 font-mono text-sm focus:border-(--border-focus) focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="assign-case-version" className="block text-sm font-semibold">
              Phiên bản hồ sơ hiện tại *
            </label>
            <input
              id="assign-case-version"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={versionRaw}
              disabled={submitting}
              onChange={(e) => setVersionRaw(e.target.value)}
              className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 font-mono text-sm tabular-nums focus:border-(--border-focus) focus:outline-none"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            className="btn-primary"
            disabled={!canSubmit}
            aria-busy={submitting}
          >
            {submitting ? 'Đang cập nhật…' : 'Xác nhận phân công'}
          </button>
        </div>
      </form>

      {latest && (
        <section
          aria-labelledby="exception-assign-latest-heading"
          data-testid="exception-assign-summary"
          className="modern-card space-y-3 p-4 sm:p-5"
        >
          <h2 id="exception-assign-latest-heading" className="font-semibold">
            Trạng thái hồ sơ sau khi phân công
          </h2>
          <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-(--border-subtle) p-3">
              <dt className="text-xs text-(--text-secondary)">Trạng thái</dt>
              <dd className="mt-1 font-semibold">{STATUS_LABELS[latest.status]}</dd>
            </div>
            <div className="rounded-lg border border-(--border-subtle) p-3">
              <dt className="text-xs text-(--text-secondary)">Người phụ trách</dt>
              <dd className="mt-1 break-all font-mono text-xs font-semibold">
                {latest.assigned_to ?? 'Chưa phân công'}
              </dd>
            </div>
            <div className="rounded-lg border border-(--border-subtle) p-3">
              <dt className="text-xs text-(--text-secondary)">Phiên bản mới</dt>
              <dd className="mt-1 font-mono text-base font-bold">v{latest.version}</dd>
            </div>
            <div className="rounded-lg border border-(--border-subtle) p-3">
              <dt className="text-xs text-(--text-secondary)">Cập nhật lúc</dt>
              <dd className="mt-1 tabular-nums text-xs">{formatDateTime(latest.updated_at)}</dd>
            </div>
          </dl>
        </section>
      )}
    </div>
  );
}
