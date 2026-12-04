'use client';

import React, { useRef, useState } from 'react';
import { createReplyCommand, REPLY_MAX, replyProblem } from './support-reply';
import { useSupportReply } from './useSupportReply';

const FAILURE: Record<string, string> = {
  forbidden:
    'Bạn không có quyền trả lời yêu cầu hỗ trợ (support:request_reply). Liên hệ chủ shop để được cấp quyền.',
  rejected: 'Máy chủ chưa nhận phản hồi này, chưa có gì được ghi. Kiểm tra nội dung rồi gửi lại.',
  conflict: 'Phản hồi chưa được ghi. Gửi lại để ghi phản hồi với nội dung hiện tại.',
  CONCURRENT_MODIFICATION:
    'Yêu cầu vừa được cập nhật cùng lúc nên phản hồi chưa được ghi. Thử lại.',
  unavailable:
    'Không thể gửi phản hồi. Vui lòng kiểm tra lại kết nối và thử lại. Phản hồi có thể đã được ghi nhận, nên nội dung được giữ nguyên và "Thử lại" gửi đúng phản hồi này, không tạo trùng.',
};

/** SCR-SUP-03 reply box. Success is announced only after the API answers 201. */
export function SupportReplyBox({
  ticketId,
  token,
  resolved,
  onSignedOut,
  onChanged,
}: {
  ticketId: string;
  token: string;
  resolved: boolean;
  onSignedOut: () => void;
  onChanged: () => void;
}) {
  const reply = useSupportReply(token, ticketId, onSignedOut, onChanged);
  // Typed text belongs to the count of accepted replies, so an accepted reply empties the box.
  const [draft, setDraft] = useState({ sent: 0, value: '' });
  const text = draft.sent === reply.sent ? draft.value : '';
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  if (resolved || reply.resolved) {
    return (
      <p role="status" data-testid="support-reply-resolved" className="text-sm">
        Yêu cầu đã được giải quyết nên không nhận thêm phản hồi.
      </p>
    );
  }
  const held = reply.sending || reply.command !== null;
  const error = reply.locked ?? reply.error;
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (held || reply.locked) return;
    const found = replyProblem(text);
    setProblem(found);
    const command = createReplyCommand(text);
    if (command) reply.send(command);
    else box.current?.focus();
  };
  return (
    <form onSubmit={submit} noValidate aria-busy={reply.sending} className="space-y-2">
      <label htmlFor="support-reply" className="block text-sm font-semibold">
        Trả lời
      </label>
      <textarea
        id="support-reply"
        ref={box}
        rows={4}
        value={reply.command?.message ?? text}
        readOnly={held || !!reply.locked}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? 'support-reply-problem' : undefined}
        onChange={(event) => setDraft({ sent: reply.sent, value: event.target.value })}
        className="input w-full"
      />
      {problem && (
        <p id="support-reply-problem" className="text-sm text-[var(--status-risk-text)]">
          {problem}
        </p>
      )}
      {error && (
        <div role="alert" data-testid={`support-reply-${error.kind}`} className="space-y-1 text-sm">
          <p>
            {FAILURE[error.code === 'CONCURRENT_MODIFICATION' ? error.code : error.kind] ??
              FAILURE.unavailable}
          </p>
          {reply.uncertain && error.kind !== 'unavailable' && (
            <p data-testid="support-reply-uncertain">
              Lần gửi trước chưa nhận được phản hồi nên phản hồi có thể đã được ghi nhận.
            </p>
          )}
          <p className="text-xs text-[var(--text-secondary)]">
            Mã tra cứu: <span className="font-mono">{error.correlationId}</span>
          </p>
        </div>
      )}
      <p role="status" aria-live="polite" className="text-sm text-[var(--status-ok-text)]">
        {reply.sent > 0 && !held && !error ? 'Đã gửi phản hồi.' : ''}
      </p>
      <div className="flex gap-2">
        {reply.command && !reply.sending ? (
          <button
            type="button"
            className="btn-primary"
            onClick={reply.retry}
            disabled={!!reply.locked}
          >
            Thử lại
          </button>
        ) : (
          <button type="submit" className="btn-primary" disabled={reply.sending || !!reply.locked}>
            {reply.sending ? 'Đang gửi phản hồi…' : 'Gửi phản hồi'}
          </button>
        )}
      </div>
      <p className="text-xs text-[var(--text-muted)]">Tối đa {REPLY_MAX} ký tự.</p>
    </form>
  );
}
