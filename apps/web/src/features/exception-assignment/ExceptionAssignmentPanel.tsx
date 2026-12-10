'use client';

import type { ExceptionAssignment } from '@shipde/contracts';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  GitBranch,
  Truck,
  UserCheck,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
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

const ASSIGNMENT_STATUS: Record<ExceptionAssignmentStatus, { label: string; tone: StatusTone }> = {
  OPEN: { label: 'Mới phát sinh', tone: 'neutral' },
  ASSIGNED: { label: 'Đã phân công', tone: 'info' },
  CONTACTING: { label: 'Đang liên hệ', tone: 'info' },
  WAITING_CUSTOMER: { label: 'Chờ khách phản hồi', tone: 'warn' },
  REATTEMPT_REQUESTED: { label: 'Đã yêu cầu giao lại', tone: 'brand' },
  WAITING_REATTEMPT: { label: 'Chờ giao lại', tone: 'warn' },
  RESCUED: { label: 'Đã xử lý thành công', tone: 'ok' },
  RETURNING: { label: 'Đang hoàn', tone: 'warn' },
  RETURNED: { label: 'Đã hoàn', tone: 'neutral' },
  UNRESOLVED: { label: 'Không xử lý được', tone: 'risk' },
};

interface Feedback {
  tone: 'success' | 'warn' | 'error';
  message: string;
  correlationId: string | null;
  currentVersion: number | null;
  kind?: ExceptionAssignFailureKind;
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Không rõ thời điểm';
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
        message: `Đã cập nhật người phụ trách cho hồ sơ sự cố (trạng thái: ${ASSIGNMENT_STATUS[res.assignment.status].label}, phiên bản v${res.assignment.version}).`,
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
        message:
          err.kind === 'validation'
            ? 'Mã nhân sự hoặc số phiên bản hồ sơ không hợp lệ.'
            : err.message,
        kind: err.kind,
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
      <nav aria-label="Thao tác hồ sơ" className="flex flex-wrap gap-2">
        <Link href="/exceptions" className="btn-secondary">
          <ArrowLeft aria-hidden="true" size={16} /> Danh sách sự cố
        </Link>
        <Link
          href={`/exceptions/${encodeURIComponent(caseId)}/redelivery`}
          className="btn-secondary"
        >
          <Truck aria-hidden="true" size={16} /> Yêu cầu giao lại
        </Link>
      </nav>

      {feedback &&
      (feedback.tone === 'error' ||
        feedback.kind === 'forbidden' ||
        feedback.kind === 'scope-forbidden' ||
        feedback.kind === 'not-found') ? (
        <div role={feedback.tone === 'error' ? undefined : 'alert'}>
          <EmptyState
            testId={`exception-assign-feedback-${feedback.tone}`}
            kind={
              feedback.tone === 'error'
                ? 'error'
                : feedback.kind === 'not-found'
                  ? 'filtered'
                  : 'forbidden'
            }
            title={
              feedback.tone === 'error'
                ? 'Chưa cập nhật được phân công'
                : feedback.kind === 'not-found'
                  ? 'Không tìm thấy hồ sơ'
                  : 'Bạn không thể phân công hồ sơ này'
            }
            description={feedback.message}
            details={
              feedback.correlationId ? (
                <>
                  Mã tra cứu: <code className="break-all">{feedback.correlationId}</code>
                </>
              ) : undefined
            }
          />
        </div>
      ) : (
        feedback && (
          <section
            role={feedback.tone === 'success' ? 'status' : 'alert'}
            data-testid={`exception-assign-feedback-${feedback.tone}`}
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
                <AlertTriangle
                  aria-hidden="true"
                  className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
                />
              )}
              <div className="space-y-1">
                <p className="font-semibold">{feedback.message}</p>
                <CorrelationId disclosure value={feedback.correlationId} />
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
        )
      )}

      <SectionCard
        title="Phân công người xử lý"
        icon={UserCheck}
        description="Dùng phiên bản hiện tại để không ghi đè cập nhật của người khác."
      >
        <form onSubmit={handleAssign} aria-label="Phân công người xử lý" className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor="assign-user-id" className="block text-sm font-semibold">
                Mã nhân sự phụ trách *
              </label>
              <input
                id="assign-user-id"
                type="text"
                value={assigneeId}
                disabled={submitting}
                autoComplete="off"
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
      </SectionCard>

      {latest && (
        <SectionCard title="Trạng thái hồ sơ sau khi phân công" testId="exception-assign-summary">
          <dl className="grid gap-4 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="mb-1 text-(--text-secondary)">Trạng thái</dt>
              <dd>
                <StatusBadge {...ASSIGNMENT_STATUS[latest.status]} />
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="mb-1 text-(--text-secondary)">Người phụ trách</dt>
              <dd>{latest.assigned_to ? 'Đã có người phụ trách' : 'Chưa phân công'}</dd>
            </div>
          </dl>
          {latest.assigned_to && (
            <details className="mt-4 text-meta text-(--text-muted)">
              <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
              <p>
                Mã nhân sự phụ trách: <code className="break-all">{latest.assigned_to}</code>
              </p>
            </details>
          )}
        </SectionCard>
      )}
      {latest && (
        <div className="grid gap-3 sm:grid-cols-2">
          <StatCard
            label="Phiên bản mới"
            value={`v${latest.version}`}
            tone="info"
            icon={GitBranch}
          />
          <StatCard
            label="Cập nhật lúc"
            value={formatDateTime(latest.updated_at)}
            icon={CalendarClock}
          />
        </div>
      )}
    </div>
  );
}
