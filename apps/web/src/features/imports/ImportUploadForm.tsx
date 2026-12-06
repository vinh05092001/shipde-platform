'use client';

import React, { useId, useRef, useState } from 'react';
import type { ImportTemplateType } from '@shipde/contracts';
import { Upload } from 'lucide-react';
import {
  arrayBufferToBase64,
  createFrozenUploadCommand,
  IMPORT_TEMPLATE_LABEL,
  newIdempotencyKey,
  settlesUpload,
  uploadErrorMessage,
  validateSelectedCsvFile,
} from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { ImportResultSummary } from './ImportResultSummary';
import {
  beginFileRead,
  finishFileRead,
  getUploadSnapshot,
  submitUpload,
  useUploadSnapshot,
} from './upload-store';

export function ImportUploadForm({ templateType }: { templateType: ImportTemplateType }) {
  const label = IMPORT_TEMPLATE_LABEL[templateType];
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const {
    command,
    inFlight: uploading,
    reading,
    outcome,
    error: uploadError,
    lock,
    ownerChanged,
  } = useUploadSnapshot();
  const [clientError, setClientError] = useState<string | null>(null);
  const locked = lock !== null;
  const busy = uploading || reading;

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (uploading || locked) return;
    const file = event.target.files?.[0];
    if (!file) return; // A cancelled chooser keeps the current (possibly unsettled) command.
    // The store captures the session BEFORE any await (the bytes belong to whoever chose the
    // file) and makes any earlier read stale, also one started by an unmounted form.
    const ticket = beginFileRead();
    if (!ticket) return;
    setClientError(null);
    const invalid = validateSelectedCsvFile(file);
    if (invalid) {
      if (finishFileRead(ticket, null)) setClientError(invalid);
      return;
    }
    try {
      const base64 = arrayBufferToBase64(await file.arrayBuffer());
      const key = newIdempotencyKey();
      finishFileRead(
        ticket,
        createFrozenUploadCommand(file.name, base64, key, ticket.owner, templateType)
      );
    } catch {
      if (finishFileRead(ticket, null))
        setClientError('Không thể đọc tệp CSV đã chọn. Hãy chọn lại.');
    }
  };

  const submit = async () => {
    await submitUpload();
    if (!getUploadSnapshot().command && inputRef.current) inputRef.current.value = '';
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!busy && !locked && command) void submit();
  };

  return (
    <section aria-labelledby="import-upload-heading" className="space-y-4">
      <div>
        <h2 id="import-upload-heading" className="text-base font-semibold">
          Tải lên danh sách {label} (CSV)
        </h2>
        <p className="text-sm text-[var(--text-secondary)]">
          Dùng mẫu {label} với tệp <span className="font-mono">.csv</span>. Tải lên chỉ kiểm tra dữ
          liệu, chưa thay đổi {label} nào.
        </p>
      </div>
      <form
        onSubmit={handleSubmit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (busy || locked)) event.preventDefault();
        }}
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <label htmlFor={inputId} className="block text-sm font-medium">
            Chọn tệp CSV {label}
          </label>
          <input
            id={inputId}
            ref={inputRef}
            type="file"
            accept=".csv,text/csv"
            disabled={uploading || locked}
            onChange={(event) => void handleFileChange(event)}
            className="modern-input min-h-10 cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>
        <button
          type="submit"
          data-testid="upload-submit-button"
          className={`btn-primary shrink-0 ${FOCUS_RING}`}
          disabled={busy || locked || !command}
        >
          <Upload aria-hidden="true" className="h-4 w-4" />
          <span>
            {uploading ? 'Đang tải lên…' : reading ? 'Đang đọc tệp…' : 'Tải lên kiểm tra'}
          </span>
        </button>
      </form>
      <div aria-live="polite" className="space-y-2">
        {command && (
          <p data-testid="upload-selected" className="text-sm text-[var(--text-secondary)]">
            Tệp sẵn sàng gửi: <span className="font-mono">{command.body.file_name}</span>
          </p>
        )}
        {ownerChanged && (
          <p role="alert" data-testid="upload-owner-changed" className="text-sm">
            Phiên đăng nhập đã đổi sang tài khoản khác nên tệp đã chọn bị huỷ, không gửi đi. Chọn
            lại tệp để tải lên.
          </p>
        )}
        {clientError && (
          <p role="alert" data-testid="upload-client-error" className="text-sm">
            {clientError}
          </p>
        )}
        {uploadError && !locked && (
          <Notice
            testId="upload-error"
            title={uploadErrorMessage(uploadError)}
            correlationId={uploadError.correlationId}
            onRetry={
              !settlesUpload(uploadError) && command && !busy ? () => void submit() : undefined
            }
          />
        )}
      </div>
      {outcome && !locked && <ImportResultSummary {...outcome} templateType={templateType} />}
    </section>
  );
}
