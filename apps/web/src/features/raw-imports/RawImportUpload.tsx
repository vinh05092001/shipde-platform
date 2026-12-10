'use client';

import React, { useState } from 'react';
import type { RawSourceType } from '@shipde/contracts';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { SectionCard } from '@/components/ui/SectionCard';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import {
  RawImportApiError,
  SOURCE_LABEL,
  SOURCE_TYPES,
  formatSize,
  formatTime,
  uploadRawImport,
  type UploadOutcome,
} from './raw-imports-api';

interface Command {
  source: RawSourceType;
  file: File;
}
type Status =
  | { kind: 'idle' }
  | { kind: 'sending'; command: Command }
  | { kind: 'done'; command: Command; outcome: UploadOutcome }
  | { kind: 'failed'; command: Command; error: RawImportApiError };

/** FEAT-IMP-01 Slice B1 upload card (D20): the exact bytes of one statement file. */
export function RawImportUpload({
  token,
  onUploaded,
  onFailure,
}: {
  token: string;
  /** A stored, duplicate or unconfirmed answer: the list reloads from its first page. */
  onUploaded: () => void;
  onFailure: (error: RawImportApiError) => void;
}) {
  const [source, setSource] = useState<RawSourceType>('CARRIER_STATEMENT');
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const sending = status.kind === 'sending';

  const send = (command: Command) => {
    setStatus({ kind: 'sending', command });
    uploadRawImport(token, command.source, command.file, command.file.name).then(
      (outcome) => {
        setStatus({ kind: 'done', command, outcome });
        onUploaded();
      },
      (caught: unknown) => {
        const error =
          caught instanceof RawImportApiError
            ? caught
            : new RawImportApiError('unavailable', clientRequestId());
        setStatus({ kind: 'failed', command, error });
        if (error.kind === 'unconfirmed') onUploaded();
        onFailure(error);
      }
    );
  };

  return (
    <SectionCard
      title="Tải lên tệp gốc"
      description="Ship Dễ giữ nguyên từng byte của tệp kèm mã SHA-256; tệp đã lưu không thể bị sửa hay thay."
    >
      <div className="space-y-4">
        <form
          className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            if (file && !sending) send({ source, file });
          }}
        >
          <label className="flex flex-col gap-1 text-sm font-semibold">
            Loại nguồn
            <select
              className="modern-input"
              value={source}
              disabled={sending}
              onChange={(event) => setSource(event.target.value as RawSourceType)}
            >
              {SOURCE_TYPES.map((type) => (
                <option key={type} value={type}>
                  {SOURCE_LABEL[type]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-semibold">
            Tệp (.csv hoặc .xlsx)
            <input
              type="file"
              accept=".csv,.xlsx"
              className="modern-input"
              disabled={sending}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </label>
          <button type="submit" className="btn-primary" disabled={!file || sending}>
            {sending ? 'Đang tải lên…' : 'Tải lên'}
          </button>
        </form>
        {status.kind === 'sending' && (
          <p role="status" className="text-sm">
            Đang gửi {status.command.file.name}…
          </p>
        )}
        {status.kind === 'done' && <UploadResult outcome={status.outcome} />}
        {status.kind === 'failed' && !status.error.kind.endsWith('session') && (
          <div role="alert" data-testid="upload-failed" className="space-y-2 text-sm">
            <p className="font-semibold">
              {status.error.kind === 'validation' ? 'Tệp chưa được nhận' : status.error.message}
            </p>
            {status.error.kind === 'validation' && (
              <ul className="list-disc pl-5">
                {(status.error.fieldMessages.length
                  ? status.error.fieldMessages
                  : ['Tệp không hợp lệ. Chưa có gì được lưu.']
                ).map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}
            <CorrelationId disclosure value={status.error.correlationId} />
            {status.error.kind === 'unavailable' && (
              <button type="button" className="btn-secondary" onClick={() => send(status.command)}>
                Thử lại với cùng tệp
              </button>
            )}
          </div>
        )}
      </div>
    </SectionCard>
  );
}

function UploadResult({ outcome }: { outcome: UploadOutcome }) {
  const held = outcome.rawImport;
  return (
    <div
      role="status"
      data-testid={outcome.duplicate ? 'upload-duplicate' : 'upload-stored'}
      className="space-y-1 text-sm"
    >
      <p className="font-semibold">
        {outcome.duplicate
          ? `Tệp này đã được lưu trước đó với tên ${held.file_name} lúc ${formatTime(held.created_at)}. Không lưu thêm bản nào.`
          : `Đã lưu ${held.file_name} (${formatSize(held.size_bytes)}).`}
      </p>
      <p>
        SHA-256: <code className="font-mono break-all">{held.sha256}</code>
      </p>
    </div>
  );
}
