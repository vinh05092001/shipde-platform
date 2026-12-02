'use client';

import React, { useId, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { asImportRequestError, uploadBranchImport, type StatusListener } from './api';
import {
  arrayBufferToBase64,
  createFrozenUploadCommand,
  newIdempotencyKey,
  settlesUpload,
  uploadErrorMessage,
  uploadMemory,
  validateSelectedCsvFile,
  type FrozenUploadCommand,
  type ImportRequestError,
  type ImportResult,
} from './import-state';
import { FOCUS_RING, Notice } from './ImportFeedback';
import { ImportResultSummary } from './ImportResultSummary';

export function ImportUploadForm({
  locked,
  onStatus,
  onAuthError,
}: {
  locked: boolean;
  onStatus: StatusListener;
  /** Returns true when the error is a 401/403 the screen now shows instead. */
  onAuthError: (error: ImportRequestError) => boolean;
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const readSeqRef = useRef(0);
  const [command, setCommand] = useState<FrozenUploadCommand | null>(() => uploadMemory.command);
  const [reading, setReading] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<ImportRequestError | null>(null);
  const [outcome, setOutcome] = useState<{ result: ImportResult; duplicate: boolean } | null>(null);
  const busy = uploading || reading;

  const keepCommand = (next: FrozenUploadCommand | null, clearInput = next === null) => {
    uploadMemory.command = next;
    setCommand(next);
    if (clearInput && inputRef.current) inputRef.current.value = '';
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (uploadMemory.inFlight || locked) return;
    const file = event.target.files?.[0];
    if (!file) return; // A cancelled chooser keeps the current (possibly unsettled) command.
    const seq = ++readSeqRef.current;
    setClientError(null);
    setUploadError(null);
    setOutcome(null);
    keepCommand(null, false);
    const invalid = validateSelectedCsvFile(file);
    if (invalid) {
      setClientError(invalid);
      return;
    }
    setReading(true);
    try {
      const base64 = arrayBufferToBase64(await file.arrayBuffer());
      if (seq !== readSeqRef.current) return;
      keepCommand(createFrozenUploadCommand(file.name, base64, newIdempotencyKey()));
    } catch {
      if (seq === readSeqRef.current)
        setClientError('Không thể đọc tệp CSV đã chọn. Hãy chọn lại.');
    } finally {
      if (seq === readSeqRef.current) setReading(false);
    }
  };

  const submit = async (frozen: FrozenUploadCommand) => {
    if (uploadMemory.inFlight || locked) return;
    uploadMemory.inFlight = true;
    setUploading(true);
    setUploadError(null);
    try {
      const { duplicate, result } = await uploadBranchImport(frozen, onStatus);
      keepCommand(null);
      setOutcome({ result, duplicate });
    } catch (error) {
      const problem = asImportRequestError(error);
      if (settlesUpload(problem)) keepCommand(null);
      if (!onAuthError(problem)) setUploadError(problem);
    } finally {
      uploadMemory.inFlight = false;
      setUploading(false);
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!busy && !locked && command) void submit(command);
  };

  return (
    <section aria-labelledby="import-upload-heading" className="space-y-4">
      <div>
        <h2 id="import-upload-heading" className="text-base font-semibold">
          Tải lên danh sách chi nhánh (CSV)
        </h2>
        <p className="text-sm text-[var(--text-secondary)]">
          Chỉ hỗ trợ mẫu chi nhánh (<span className="font-mono">branches</span>) với tệp{' '}
          <span className="font-mono">.csv</span>. Tải lên chỉ kiểm tra dữ liệu, chưa thay đổi chi
          nhánh nào.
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
            Chọn tệp CSV chi nhánh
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
              !settlesUpload(uploadError) && command && !busy
                ? () => void submit(command)
                : undefined
            }
          />
        )}
      </div>
      {outcome && !locked && <ImportResultSummary {...outcome} />}
    </section>
  );
}
