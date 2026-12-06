'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { isStoredToken } from './draft-store';
import { SupportRequestError } from './support-api';
import {
  createReopenCommand,
  patchReopenSupportRequest,
  REOPEN_REASON_MAX,
  reopenReasonProblem,
  type SupportReopenCommand,
} from './support-reopen-api';

const REOPEN_FAILURE: Record<string, string> = {
  forbidden:
    'Bạn không có quyền mở lại yêu cầu hỗ trợ (support:request_transition). Liên hệ chủ shop để được cấp quyền.',
  rejected:
    'Không thể mở lại yêu cầu này (trạng thái hoặc lý do không hợp lệ). Chưa có gì được thay đổi.',
  not_found: 'Yêu cầu hỗ trợ không tồn tại hoặc không thuộc cửa hàng hiện tại.',
  SUPPORT_REOPEN_WINDOW_EXPIRED:
    'Yêu cầu đã quá thời hạn 14 ngày kể từ lúc giải quyết nên không thể mở lại.',
  CONCURRENT_MODIFICATION:
    'Yêu cầu vừa được cập nhật (phiên bản thay đổi). Hệ thống đang tải lại trạng thái mới nhất.',
  IDEMPOTENCY_CONFLICT:
    'Phiên bản này đã được mở lại trước đó với lý do khác. Hệ thống đang tải lại trạng thái mới nhất.',
  conflict: 'Không thể mở lại yêu cầu do xung đột trạng thái. Vui lòng kiểm tra lại.',
  unavailable:
    'Chưa nhận được xác nhận mở lại yêu cầu. Yêu cầu có thể đã được mở lại; bấm "Thử lại" sẽ gửi lại đúng phiên bản và lý do này mà không tạo trùng.',
};

function failureMessage(error: SupportRequestError): string {
  if (error.code && Object.hasOwn(REOPEN_FAILURE, error.code)) {
    return REOPEN_FAILURE[error.code];
  }
  return REOPEN_FAILURE[error.kind] ?? REOPEN_FAILURE.unavailable;
}

/**
 * FEAT-SUP-01 Slice B3: Reopen form for a RESOLVED support request (PATCH /support/requests/{id}/status).
 * Sends `{ status: "OPEN", version, reason }` and relies on A3 D-A3-5 version-bound replay on retry.
 */
export function SupportReopenBox({
  ticketId,
  version,
  token,
  onSignedOut,
  onReopened,
}: {
  ticketId: string;
  version: number;
  token: string;
  onSignedOut: () => void;
  onReopened: () => void;
}) {
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [heldCommand, setHeldCommand] = useState<SupportReopenCommand | null>(null);
  const [locked, setLocked] = useState<SupportRequestError | null>(null);
  const [error, setError] = useState<SupportRequestError | null>(null);
  const [reopenedMsg, setReopenedMsg] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const execute = useCallback(
    async (command: SupportReopenCommand) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      setSending(true);
      setError(null);
      setReopenedMsg(null);
      setHeldCommand(command);

      try {
        await patchReopenSupportRequest(token, ticketId, command, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setHeldCommand(null);
        setReason('');
        setReopenedMsg('Đã mở lại yêu cầu hỗ trợ.');
        onReopened();
      } catch (caught: unknown) {
        if (ctrl.signal.aborted) return;
        const err =
          caught instanceof SupportRequestError
            ? caught
            : new SupportRequestError('unavailable', command.requestId);
        if (err.kind === 'unauthenticated') {
          setHeldCommand(null);
          setError(err);
          if (isStoredToken(token)) onSignedOut();
          return;
        }
        if (err.kind === 'forbidden' || err.code === 'SUPPORT_REOPEN_WINDOW_EXPIRED') {
          setHeldCommand(null);
          setLocked(err);
          return;
        }
        if (
          err.kind === 'rejected' ||
          err.kind === 'not_found' ||
          err.code === 'CONCURRENT_MODIFICATION' ||
          err.code === 'IDEMPOTENCY_CONFLICT'
        ) {
          setHeldCommand(null);
          setError(err);
          if (err.code === 'CONCURRENT_MODIFICATION' || err.code === 'IDEMPOTENCY_CONFLICT') {
            onReopened();
          }
          return;
        }
        // Uncertain outcome (5xx / network / malformed 200): keep frozen command so retry replays safely (D-A3-5).
        setError(err);
      } finally {
        inFlightRef.current = false;
        setSending(false);
      }
    },
    [onReopened, onSignedOut, ticketId, token]
  );

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (sending || locked || heldCommand) return;
    const found = reopenReasonProblem(reason);
    setProblem(found);
    const command = createReopenCommand(version, reason);
    if (!command) {
      textareaRef.current?.focus();
      return;
    }
    void execute(command);
  };

  const handleRetry = () => {
    if (!heldCommand || sending || locked) return;
    void execute(heldCommand);
  };

  const activeError = locked ?? error;
  const frozen = sending || heldCommand !== null || locked !== null;

  return (
    <section
      aria-labelledby="support-reopen-heading"
      data-testid="support-reopen-section"
      className="space-y-3 rounded-lg border border-(--border-subtle) bg-(--bg-card) p-4"
    >
      <div>
        <h3 id="support-reopen-heading" className="text-sm font-semibold text-(--text-primary)">
          Mở lại yêu cầu hỗ trợ
        </h3>
        <p className="mt-0.5 text-xs text-(--text-secondary)">
          Shop có thể mở lại yêu cầu đã giải quyết trong vòng 14 ngày. Lý do mở lại sẽ được lưu
          thành một phản hồi trong luồng trao đổi.
        </p>
      </div>

      <form onSubmit={handleSubmit} noValidate aria-busy={sending} className="space-y-2">
        <label htmlFor="support-reopen-reason" className="block text-sm font-medium">
          Lý do mở lại yêu cầu
        </label>
        <textarea
          id="support-reopen-reason"
          ref={textareaRef}
          rows={3}
          value={heldCommand?.reason ?? reason}
          readOnly={frozen}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? 'support-reopen-problem' : undefined}
          onChange={(event) => {
            setReason(event.target.value);
            if (problem) setProblem(null);
          }}
          className="input w-full"
        />
        {problem && (
          <p id="support-reopen-problem" className="text-sm text-(--status-risk-text)">
            {problem}
          </p>
        )}

        {activeError && (
          <div
            role="alert"
            data-testid={`support-reopen-${
              activeError.code && Object.hasOwn(REOPEN_FAILURE, activeError.code)
                ? activeError.code
                : activeError.kind
            }`}
            className="space-y-1 text-sm"
          >
            <p>{failureMessage(activeError)}</p>
            <p className="text-xs text-(--text-secondary)">
              Mã tra cứu: <span className="font-mono">{activeError.correlationId}</span>
            </p>
          </div>
        )}

        {reopenedMsg && (
          <p role="status" aria-live="polite" className="text-sm text-(--status-ok-text)">
            {reopenedMsg}
          </p>
        )}

        <div className="flex gap-2">
          {heldCommand && !sending ? (
            <button
              type="button"
              className="btn-primary"
              onClick={handleRetry}
              disabled={locked !== null}
            >
              Thử lại mở lại yêu cầu
            </button>
          ) : (
            <button type="submit" className="btn-primary" disabled={sending || locked !== null}>
              {sending ? 'Đang mở lại yêu cầu…' : 'Mở lại yêu cầu'}
            </button>
          )}
        </div>
        <p className="text-xs text-(--text-muted)">Tối đa {REOPEN_REASON_MAX} ký tự.</p>
      </form>
    </section>
  );
}
