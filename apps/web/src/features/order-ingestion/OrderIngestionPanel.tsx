'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import {
  IngestError,
  parseBatch,
  postIngestion,
  SOURCES,
  type BatchProblem,
  type IngestResult,
  type IngestSource,
} from './ingestion-api';
import { IngestionResult } from './IngestionResult';
import { isCurrentToken } from './session';
import { BATCH_PROBLEM_TEXT, FAILURE_TEXT, SOURCE_LABEL, TONE_CLASS } from './labels';

type Sent = { source: IngestSource; rows: Record<string, unknown>[] };
type Answer =
  | { result: IngestResult; correlationId: string; error?: undefined }
  | { error: IngestError; result?: undefined };

/**
 * FEAT-SRC-02 Slice B: send one batch over ingestOrders and review it (D20–D23). The batch holds
 * recipient PII, so it lives in component state only (D21).
 */
export function OrderIngestionPanel({
  token,
  onSignedOut,
}: {
  token: string;
  onSignedOut: () => void;
}) {
  const [source, setSource] = useState<IngestSource>('PANCAKE');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileReadFailed, setFileReadFailed] = useState(false);
  const [problem, setProblem] = useState<BatchProblem | null>(null);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [lastSent, setLastSent] = useState<Sent | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const fileRead = useRef(0);
  useEffect(() => () => inFlight.current?.abort(), []);

  const signOut = useCallback(() => {
    if (isCurrentToken(token)) onSignedOut();
  }, [token, onSignedOut]);

  const send = useCallback(
    (batch: Sent) => {
      if (inFlight.current) return;
      const controller = new AbortController();
      inFlight.current = controller;
      setLastSent(batch);
      setBusy(true);
      const settle = (next: Answer) => {
        if (controller.signal.aborted) return;
        setAnswer(next);
        setBusy(false);
        inFlight.current = null;
      };
      postIngestion(token, batch.source, batch.rows, signOut, controller.signal).then(
        settle,
        (caught: unknown) =>
          settle({
            error: caught instanceof IngestError ? caught : new IngestError('unavailable', null),
          })
      );
    },
    [token, signOut]
  );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const parsed = parseBatch(text);
    if ('problem' in parsed) {
      setProblem(parsed.problem);
      return;
    }
    setProblem(null);
    send({ source, rows: parsed.rows });
  };

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    const selected = ++fileRead.current;
    setText('');
    setFileName(null);
    setProblem(null);
    setFileReadFailed(false);
    try {
      const content = await file.text();
      if (selected !== fileRead.current) return;
      setText(content);
      setFileName(file.name);
    } catch {
      if (selected !== fileRead.current) return;
      setFileReadFailed(true);
    }
  };

  const resendable =
    answer?.error &&
    (answer.error.kind === 'unavailable' || answer.error.kind === 'ingestion_conflict');
  return (
    <section
      aria-labelledby="ingest-heading"
      aria-busy={busy}
      className="modern-card space-y-4 p-5"
      data-testid="ingest-panel"
    >
      <h2 id="ingest-heading" className="text-base font-semibold text-(--text-primary)">
        Lô đơn cần nhận
      </h2>
      <form onSubmit={submit} className="space-y-3">
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Nguồn đơn</span>
          <select
            className="modern-input"
            value={source}
            disabled={busy}
            onChange={(e) => setSource(e.target.value as IngestSource)}
          >
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {SOURCE_LABEL[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Tệp JSON xuất từ OMS/POS</span>
          <span className="modern-input relative flex w-full min-w-0 items-center gap-2 focus-within:ring-2">
            <span aria-hidden="true" className="shrink-0 font-medium">
              Chọn tệp
            </span>
            <span aria-hidden="true" className="min-w-0 truncate text-(--text-secondary)">
              {fileName ?? 'Chưa chọn tệp'}
            </span>
            <input
              type="file"
              accept=".json,application/json"
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
              disabled={busy}
              onChange={(event) => void loadFile(event.target.files?.[0])}
            />
          </span>
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">Hoặc dán nội dung lô đơn (JSON, tối đa 100 đơn)</span>
          <textarea
            className="modern-input h-40 w-full font-mono text-xs"
            value={text}
            disabled={busy}
            spellCheck={false}
            onChange={(event) => {
              fileRead.current++;
              setFileName(null);
              setFileReadFailed(false);
              setText(event.target.value);
            }}
          />
        </label>
        {fileReadFailed && (
          <p role="alert" className="text-sm text-(--status-risk-text)">
            Không đọc được tệp JSON. Hãy chọn lại tệp hoặc dán nội dung lô đơn.
          </p>
        )}
        {problem && (
          <p
            role="alert"
            data-testid="ingest-problem"
            className="text-sm text-(--status-risk-text)"
          >
            {BATCH_PROBLEM_TEXT[problem]}
          </p>
        )}
        <button
          type="submit"
          className="btn-primary"
          disabled={busy || !text.trim()}
          data-testid="ingest-send"
        >
          {busy ? 'Đang gửi…' : 'Gửi lô đơn'}
        </button>
      </form>
      <div aria-live="polite" className="space-y-3">
        {busy && (
          <p role="status" data-testid="ingest-sending" className="text-sm text-(--text-muted)">
            Đang gửi lô đơn, mỗi dòng được xử lý riêng…
          </p>
        )}
        {!busy && answer?.result && (
          <IngestionResult
            result={answer.result}
            correlationId={answer.correlationId}
            token={token}
            onExpired={signOut}
          />
        )}
        {!busy && answer?.error && <Problem error={answer.error} onLogin={signOut} />}
        {!busy && resendable && lastSent && (
          <button
            type="button"
            className="btn-secondary"
            data-testid="ingest-resend"
            onClick={() => send(lastSent)}
          >
            Gửi lại
          </button>
        )}
      </div>
    </section>
  );
}

function Problem({ error, onLogin }: { error: IngestError; onLogin: () => void }) {
  const [title, detail] = FAILURE_TEXT[error.kind];
  return (
    <div
      role="alert"
      data-testid={`ingest-${error.kind.replace(/_/g, '-')}`}
      className={`space-y-2 rounded-lg border p-3 text-sm ${TONE_CLASS[error.kind === 'forbidden' ? 'warn' : 'risk']}`}
    >
      <p className="font-semibold">{title}</p>
      <p>{detail}</p>
      {error.fields.length > 0 && (
        <ul className="list-disc pl-5" data-testid="ingest-fields">
          {error.fields.map((f) => (
            <li key={`${f.field}:${f.code}`}>
              <code>{f.field}</code>: {f.code}
            </li>
          ))}
        </ul>
      )}
      <CorrelationId value={error.correlationId} />
      {error.kind === 'expired' && (
        <Link className="btn-secondary" href="/" onClick={onLogin}>
          Đăng nhập lại
        </Link>
      )}
    </div>
  );
}
