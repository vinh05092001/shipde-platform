'use client';

import React, { useState } from 'react';
import type { RawImport, RawImportLineageView } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { Command, CommandStatus } from './useRawImportLineage';

/**
 * Replace the current file with an uploaded corrected file (FEAT-IMP-01 B3, D27). Candidates are
 * the loaded list page's files of the same source type outside this chain; the server decides.
 * Mount it with a key per view, so a new history starts with an empty choice.
 */
export function RawImportReplaceForm({
  current,
  view,
  files,
  busy,
  onReplace,
}: {
  current: RawImport;
  view: RawImportLineageView;
  files: readonly RawImport[];
  busy: boolean;
  onReplace: (command: Command) => void;
}) {
  const [choice, setChoice] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const inChain = new Set(view.lineage.revisions.map((r) => r.raw_import_id.toLowerCase()));
  const candidates = files.filter(
    (f) => f.source_type === view.lineage.source_type && !inChain.has(f.id.toLowerCase())
  );
  const replacement = candidates.find((f) => f.id === choice);

  if (candidates.length === 0) {
    return (
      <p className="text-sm" data-testid="replace-no-candidate">
        Chưa có tệp nào cùng loại nguồn để thay thế trên trang danh sách này. Hãy tải tệp đã sửa lên
        trước.
      </p>
    );
  }
  return (
    <form
      className="space-y-3"
      aria-labelledby="replace-title"
      onSubmit={(event) => {
        event.preventDefault();
        if (replacement && confirmed) onReplace({ current, replacement });
      }}
    >
      <h4 id="replace-title" className="font-semibold">
        Thay bằng tệp đã sửa
      </h4>
      <label className="flex flex-col gap-1 text-sm font-semibold">
        Tệp thay thế
        <select
          className="modern-input"
          value={choice}
          disabled={busy}
          onChange={(event) => setChoice(event.target.value)}
        >
          <option value="">Chọn tệp</option>
          {candidates.map((f) => (
            <option key={f.id} value={f.id}>
              {f.file_name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        Tôi hiểu việc thay thế không hoàn tác được; tệp cũ vẫn được giữ làm bằng chứng.
      </label>
      <button type="submit" className="btn-secondary" disabled={busy || !replacement || !confirmed}>
        Thay thế
      </button>
    </form>
  );
}

/** Retry only when nothing is known to be wrong with the command itself (D27). */
const RETRYABLE = new Set(['unavailable', 'lineage-conflict']);

/** The outcome of the last replace command: fixed text, never the server message (D27). */
export function RawImportReplaceNotice({
  status,
  onRetry,
}: {
  status: CommandStatus;
  onRetry: (command: Command) => void;
}) {
  if (status.kind === 'idle') return null;
  const { current, replacement } = status.command;
  if (status.kind === 'running') {
    return (
      <p role="status" className="text-sm" data-testid="replace-running">
        Đang thay {current.file_name} bằng {replacement.file_name}…
      </p>
    );
  }
  if (status.kind === 'done') {
    return (
      <p role="status" className="text-sm font-semibold" data-testid="replace-done">
        {status.replayed
          ? `Việc thay ${current.file_name} bằng ${replacement.file_name} đã được ghi nhận trước đó; không ghi thêm gì.`
          : `Đã thay ${current.file_name} bằng ${replacement.file_name}, nay là phiên bản ${status.revision}. Tệp cũ vẫn được giữ nguyên.`}
      </p>
    );
  }
  const { error } = status;
  // 401 and 403 are shown by the page and the screen, not here.
  if (error.kind.endsWith('session') || error.kind === 'forbidden') return null;
  const retryable = RETRYABLE.has(error.kind);
  let text = error.message;
  if (error.kind === 'unavailable')
    text = 'Chưa ghi nhận được việc thay thế. Chưa thay gì; hãy thử lại.';
  if (error.kind === 'unconfirmed')
    text =
      'Máy chủ trả lời không đúng định dạng. Việc thay thế có thể đã được ghi nhận; lịch sử đã được tải lại để kiểm tra.';
  return (
    <div
      role="alert"
      data-testid="replace-failed"
      className="space-y-2 rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm"
    >
      <p className="font-semibold">Không thay được {current.file_name}</p>
      <p>{text}</p>
      {error.fieldMessages.map((message) => (
        <p key={message}>{message}</p>
      ))}
      <CorrelationId disclosure value={error.correlationId} />
      {retryable && (
        <button type="button" className="btn-secondary" onClick={() => onRetry(status.command)}>
          Thử thay lại
        </button>
      )}
    </div>
  );
}
