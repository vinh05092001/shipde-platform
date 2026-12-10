'use client';

import React, { useRef, useState } from 'react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { type IngestSource, SOURCES } from './ingestion-api';
import {
  FileIngestError,
  type FileIngestFailure,
  type FileIngestResult,
  type FileIngestRow,
  parseFileBatch,
  postFileIngestion,
  validateRawImportId,
} from './ingestion-file-api';
import { OrderView } from './OrderView';
import {
  BATCH_PROBLEM_TEXT,
  FILE_FAILURE_TEXT,
  OUTCOME_LABEL,
  OUTCOME_TONE,
  ROW_CODE_LABEL,
  SOURCE_LABEL,
  TONE_CLASS,
} from './labels';

const FILE_FIELD_LABEL: ReadonlyMap<string, string> = new Map([
  ['raw_import_id', 'Mã tệp nguồn'],
  ['source_system', 'Nguồn đơn'],
  ['orders', 'Danh sách dòng đơn'],
  ['source_row', 'Số dòng trong tệp nguồn'],
  ['external_order_id', 'Mã đơn nguồn'],
  ['order', 'Thông tin đơn'],
]);

const FILE_ISSUE_LABEL: ReadonlyMap<string, string> = new Map([
  ['CONFLICT', 'Thông tin bị trùng'],
  ['INVALID_FORMAT', 'Không đúng định dạng'],
  ['REQUIRED', 'Chưa nhập thông tin bắt buộc'],
]);

function fileIssueText(field: string, code: string): string {
  const leaf = field.replace(/^orders\[\d+\]\./, '');
  const label = FILE_FIELD_LABEL.get(leaf) ?? 'Thông tin đơn';
  const issue = FILE_ISSUE_LABEL.get(code) ?? 'Vui lòng kiểm tra lại';
  return `${label}: ${issue}`;
}

/**
 * FEAT-SRC-02 Slice B5: ingest order rows from a stored SOURCE_ORDER raw file
 * over POST /api/v1/orders/ingestions/files (D11–D15), preserving file/row lineage.
 */
export function OrderFileIngestionPanel({
  token,
  onSignedOut,
}: {
  token: string;
  onSignedOut: () => void;
}) {
  const [source, setSource] = useState<IngestSource>('PANCAKE');
  const [rawImportId, setRawImportId] = useState('');
  const [text, setText] = useState('');
  const [clientError, setClientError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<{
    result: FileIngestResult;
    correlationId: string;
  } | null>(null);
  const [failure, setFailure] = useState<{
    kind: FileIngestFailure;
    correlationId: string | null;
    fields: Array<{ field: string; code: string }>;
  } | null>(null);
  const lastPayloadRef = useRef<{
    source: IngestSource;
    rawImportId: string;
    rows: Record<string, unknown>[];
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  async function submitRows(
    targetSource: IngestSource,
    targetRawImportId: string,
    rows: Record<string, unknown>[]
  ) {
    if (sending) return;
    setSending(true);
    setClientError(null);
    setFailure(null);
    setOutcome(null);
    lastPayloadRef.current = { source: targetSource, rawImportId: targetRawImportId, rows };
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const response = await postFileIngestion(
        token,
        targetSource,
        targetRawImportId,
        rows,
        onSignedOut,
        controller.signal
      );
      if (!controller.signal.aborted) {
        setOutcome(response);
      }
    } catch (error: unknown) {
      if (controller.signal.aborted) return;
      if (error instanceof FileIngestError) {
        setFailure({
          kind: error.kind,
          correlationId: error.correlationId,
          fields: error.fields,
        });
      } else {
        setFailure({ kind: 'unavailable', correlationId: null, fields: [] });
      }
    } finally {
      if (!controller.signal.aborted) {
        setSending(false);
      }
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const idError = validateRawImportId(rawImportId);
    if (idError) {
      setClientError(idError);
      setFailure(null);
      setOutcome(null);
      return;
    }
    const parsed = parseFileBatch(text);
    if ('problem' in parsed) {
      setClientError(BATCH_PROBLEM_TEXT[parsed.problem]);
      setFailure(null);
      setOutcome(null);
      return;
    }
    void submitRows(source, rawImportId.trim(), parsed.rows);
  }

  function handleResend() {
    const prev = lastPayloadRef.current;
    if (!prev || sending) return;
    void submitRows(prev.source, prev.rawImportId, prev.rows);
  }

  const canResend = failure?.kind === 'ingestion_conflict' || failure?.kind === 'unavailable';

  return (
    <section
      aria-label="Nhận đơn từ tệp nguồn đã lưu"
      data-testid="file-ingest-panel"
      className="space-y-4"
    >
      <form
        onSubmit={handleSubmit}
        noValidate
        className="modern-card space-y-4 p-5"
        data-testid="file-ingest-form"
      >
        <div>
          <h2 className="text-lg font-semibold">Nhận đơn từ tệp nguồn đã lưu</h2>
          <p className="text-xs text-(--text-secondary)">
            Gắn mỗi đơn với tệp nguồn đã lưu và số dòng tương ứng trong tệp.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="file-ingest-source" className="block text-sm font-medium">
              Nguồn đơn
            </label>
            <select
              id="file-ingest-source"
              value={source}
              onChange={(e) => setSource(e.target.value as IngestSource)}
              className="w-full rounded border border-(--border-subtle) bg-transparent px-3 py-2 text-sm"
            >
              {SOURCES.map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABEL[s]}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label htmlFor="file-ingest-raw-id" className="block text-sm font-medium">
              Mã tệp nguồn
            </label>
            <input
              id="file-ingest-raw-id"
              type="text"
              value={rawImportId}
              onChange={(e) => setRawImportId(e.target.value)}
              placeholder="Nhập mã của tệp nguồn đã lưu"
              className="w-full rounded border border-(--border-subtle) bg-transparent px-3 py-2 font-mono text-sm"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="file-ingest-json" className="block text-sm font-medium">
            Danh sách dòng đơn từ tệp
          </label>
          <textarea
            id="file-ingest-json"
            rows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Dán dữ liệu JSON có từ 1 đến 100 dòng đơn kèm số dòng trong tệp"
            className="w-full rounded border border-(--border-subtle) bg-transparent p-3 font-mono text-xs"
          />
        </div>

        {clientError && (
          <p
            role="alert"
            data-testid="file-ingest-client-error"
            className="rounded border border-(--status-warn-border) bg-(--status-warn-bg) p-3 text-sm text-(--status-warn-text)"
          >
            {clientError}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={sending}
            data-testid="file-ingest-send"
            className="btn-primary text-sm"
          >
            {sending ? 'Đang gửi lô từ tệp...' : 'Gửi lô từ tệp nguồn'}
          </button>
        </div>
      </form>

      {failure && (
        <div
          role="alert"
          data-testid={`file-ingest-error-${failure.kind}`}
          className="space-y-2 rounded border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm text-(--status-risk-text)"
        >
          <p className="font-semibold">{FILE_FAILURE_TEXT[failure.kind][0]}</p>
          <p>{FILE_FAILURE_TEXT[failure.kind][1]}</p>
          {failure.fields.length > 0 && (
            <ul className="list-disc pl-5 text-xs">
              {failure.fields.map((f) => (
                <li key={`${f.field}:${f.code}`}>{fileIssueText(f.field, f.code)}</li>
              ))}
            </ul>
          )}
          {failure.correlationId && <CorrelationId value={failure.correlationId} />}
          {canResend && (
            <div className="pt-1">
              <button
                type="button"
                className="btn-secondary text-xs"
                data-testid="file-ingest-resend"
                onClick={handleResend}
              >
                Gửi lại
              </button>
            </div>
          )}
        </div>
      )}

      {outcome && (
        <div data-testid="file-ingest-result" className="modern-card space-y-3 p-5">
          <p role="status" className="font-semibold">
            Đã xử lý lô từ tệp nguồn {SOURCE_LABEL[outcome.result.source_system]}:{' '}
            {outcome.result.created} đơn mới, {outcome.result.replayed} đơn đã có từ trước,{' '}
            {outcome.result.rejected} dòng bị từ chối.
          </p>
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-(--text-secondary)">Mã lô</dt>
              <dd
                className="font-mono break-all text-(--text-secondary)"
                data-testid="file-ingest-batch-id"
              >
                {outcome.result.batch_id}
              </dd>
            </div>
            <div>
              <dt className="text-(--text-secondary)">Mã tệp nguồn</dt>
              <dd
                className="font-mono break-all text-(--text-secondary)"
                data-testid="file-ingest-raw-import-id"
              >
                {outcome.result.raw_import_id}
              </dd>
            </div>
          </dl>
          <CorrelationId value={outcome.correlationId} />

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="file-ingest-rows">
              <caption className="sr-only">Kết quả từng dòng từ tệp nguồn</caption>
              <thead>
                <tr className="border-b border-(--border-subtle) text-xs text-(--text-secondary)">
                  <th scope="col" className="py-2 pr-3">
                    STT
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Dòng tệp
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Mã đơn nguồn
                  </th>
                  <th scope="col" className="py-2 pr-3">
                    Kết quả
                  </th>
                  <th scope="col" className="py-2">
                    Chi tiết
                  </th>
                </tr>
              </thead>
              <tbody>
                {outcome.result.rows.map((row) => (
                  <FileRow key={row.row_no} row={row} token={token} onExpired={onSignedOut} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}

function FileRow({
  row,
  token,
  onExpired,
}: {
  row: FileIngestRow;
  token: string;
  onExpired: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <tr
      data-testid={`file-ingest-row-${row.row_no}`}
      className="border-t border-(--border-subtle) align-top"
    >
      <td className="py-2 pr-3">{row.row_no}</td>
      <td className="py-2 pr-3 font-mono">{row.source_row ?? '—'}</td>
      <td className="py-2 pr-3 font-mono break-all">{row.external_order_id ?? '—'}</td>
      <td className="py-2 pr-3">
        <span
          className={`rounded border px-2 py-0.5 text-xs ${TONE_CLASS[OUTCOME_TONE[row.outcome]]}`}
        >
          {OUTCOME_LABEL[row.outcome]}
        </span>
      </td>
      <td className="py-2">
        {row.order_id && (
          <div className="space-y-1">
            <button
              type="button"
              className="btn-secondary text-xs"
              aria-expanded={open}
              data-testid={`file-ingest-open-order-${row.row_no}`}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? 'Ẩn đơn' : 'Xem đơn'}
            </button>
            {open && <OrderView token={token} orderId={row.order_id} onExpired={onExpired} />}
          </div>
        )}
        {row.error && (
          <div className="space-y-1">
            <p>
              {ROW_CODE_LABEL[row.error.code] ?? 'Không thể nhận dòng đơn này'} ({row.error.status})
            </p>
            {row.error.fields.length > 0 && (
              <ul className="list-disc pl-5 text-xs">
                {row.error.fields.map((f) => (
                  <li key={`${f.field}:${f.code}`}>{fileIssueText(f.field, f.code)}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </td>
    </tr>
  );
}
