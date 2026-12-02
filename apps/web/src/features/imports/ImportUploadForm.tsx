'use client';

import React, { useId, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import {
  downloadBranchTemplate,
  isImportRequestError,
  toImportRequestError,
  triggerCsvDownload,
  uploadBranchImport,
} from './api';
import {
  arrayBufferToBase64,
  canRetryUploadError,
  createFrozenUploadCommand,
  mapRequestErrorMessage,
  mapUploadErrorMessage,
  newIdempotencyKey,
  validateSelectedCsvFile,
  type FrozenUploadCommand,
  type ImportRequestError,
  type SafeImportDetail,
} from './import-state';
import { ErrorNotice, FOCUS_RING } from './ImportFeedback';

export interface ImportUploadFormProps {
  forbidden: boolean;
  unauthorized: boolean;
  onUploaded: (detail: SafeImportDetail, mode: 'created' | 'duplicate') => void;
  onForbidden: (error: ImportRequestError) => void;
  onUnauthorized: (error: ImportRequestError) => void;
  fileInputRef?: React.RefObject<HTMLInputElement | null>;
}

export function ImportUploadForm({
  forbidden,
  unauthorized,
  onUploaded,
  onForbidden,
  onUnauthorized,
  fileInputRef,
}: ImportUploadFormProps) {
  const inputId = useId();
  const internalInputRef = useRef<HTMLInputElement | null>(null);
  const inFlightRef = useRef(false);
  const fileReadSeqRef = useRef(0);

  const [frozenCommand, setFrozenCommand] = useState<FrozenUploadCommand | null>(null);
  const [readingFile, setReadingFile] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<ImportRequestError | null>(null);

  const [downloadingTemplate, setDownloadingTemplate] = useState(false);
  const [templateStatus, setTemplateStatus] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<ImportRequestError | null>(null);

  const locked = forbidden || unauthorized;

  const setMergedInputRef = (element: HTMLInputElement | null) => {
    internalInputRef.current = element;
    if (fileInputRef) fileInputRef.current = element;
  };

  const resetSelection = () => {
    setFrozenCommand(null);
    if (internalInputRef.current) internalInputRef.current.value = '';
  };

  const handleAuthError = (problem: ImportRequestError): boolean => {
    if (problem.status === 403) {
      onForbidden(problem);
      return true;
    }
    if (problem.status === 401) {
      onUnauthorized(problem);
      return true;
    }
    return false;
  };

  const handleDownloadTemplate = async () => {
    if (downloadingTemplate || locked) return;
    setDownloadingTemplate(true);
    setTemplateStatus(null);
    setTemplateError(null);
    try {
      const { blob, fileName } = await downloadBranchTemplate();
      triggerCsvDownload(blob, fileName);
      setTemplateStatus(`Đã tải tệp mẫu ${fileName}.`);
    } catch (error) {
      const problem = isImportRequestError(error) ? error : toImportRequestError(undefined, null);
      if (!handleAuthError(problem)) setTemplateError(problem);
    } finally {
      setDownloadingTemplate(false);
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (uploading || locked) return;
    const file = event.target.files?.[0] ?? null;
    const readSeq = ++fileReadSeqRef.current;
    setClientError(null);
    setUploadError(null);
    setUploadStatus(null);

    if (!file) {
      setFrozenCommand(null);
      setReadingFile(false);
      return;
    }
    const validationMessage = validateSelectedCsvFile(file);
    if (validationMessage) {
      setFrozenCommand(null);
      setReadingFile(false);
      setClientError(validationMessage);
      return;
    }

    setReadingFile(true);
    setFrozenCommand(null);
    try {
      const buffer = await file.arrayBuffer();
      if (readSeq !== fileReadSeqRef.current) return;
      const base64 = arrayBufferToBase64(buffer);
      setFrozenCommand(createFrozenUploadCommand(file.name, base64, newIdempotencyKey()));
    } catch {
      if (readSeq === fileReadSeqRef.current) {
        setClientError('Không thể đọc tệp CSV đã chọn. Hãy chọn lại tệp từ máy tính.');
      }
    } finally {
      if (readSeq === fileReadSeqRef.current) setReadingFile(false);
    }
  };

  const executeUpload = async (command: FrozenUploadCommand) => {
    if (inFlightRef.current || uploading || locked) return;
    inFlightRef.current = true;
    setUploading(true);
    setUploadError(null);
    setUploadStatus(null);
    setClientError(null);
    try {
      const result = await uploadBranchImport(command);
      const mode = result.status === 200 ? 'duplicate' : 'created';
      setUploadStatus(
        mode === 'duplicate'
          ? 'File này đã được tải lên trước đó. Đã mở chi tiết phiên bản hiện có.'
          : 'Đã tiếp nhận tệp CSV chi nhánh và bắt đầu kiểm tra.'
      );
      resetSelection();
      onUploaded(result.detail, mode);
    } catch (error) {
      const problem = isImportRequestError(error) ? error : toImportRequestError(undefined, null);
      if (handleAuthError(problem)) return;
      if (!canRetryUploadError(problem)) resetSelection();
      setUploadError(problem);
    } finally {
      inFlightRef.current = false;
      setUploading(false);
    }
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (uploading || readingFile || locked || !frozenCommand) return;
    void executeUpload(frozenCommand);
  };

  return (
    <section
      aria-labelledby="import-upload-heading"
      className="space-y-4 border-b border-[var(--border-subtle)] pb-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2
            id="import-upload-heading"
            className="text-base font-semibold text-[var(--text-primary)]"
          >
            Tải tệp mẫu và nhập danh sách chi nhánh (CSV)
          </h2>
          <p className="text-sm text-[var(--text-secondary)]">
            Chỉ hỗ trợ mẫu chi nhánh (<span className="font-mono">branches</span>) với tệp định dạng{' '}
            <span className="font-mono">.csv</span>.
          </p>
        </div>
        <button
          type="button"
          data-testid="download-template-button"
          className={`btn-secondary ${FOCUS_RING}`}
          disabled={downloadingTemplate || locked}
          onClick={() => void handleDownloadTemplate()}
        >
          <Download aria-hidden="true" className="h-4 w-4" />
          <span>{downloadingTemplate ? 'Đang tải mẫu…' : 'Tải tệp mẫu chi nhánh (.csv)'}</span>
        </button>
      </div>

      <div aria-live="polite" className="space-y-2">
        {templateStatus && (
          <p
            role="status"
            data-testid="template-download-status"
            className="text-sm text-[var(--status-ok-text)]"
          >
            {templateStatus}
          </p>
        )}
        {templateError && !locked && (
          <ErrorNotice
            testId="template-download-error"
            message={mapRequestErrorMessage(templateError, 'template')}
            correlationId={templateError.correlationId}
            onRetry={() => void handleDownloadTemplate()}
          />
        )}
      </div>

      <form
        onSubmit={handleSubmit}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (uploading || readingFile || locked)) event.preventDefault();
        }}
        className="space-y-4"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1 space-y-1">
            <label
              htmlFor={inputId}
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Chọn tệp CSV chi nhánh
            </label>
            <input
              id={inputId}
              ref={setMergedInputRef}
              type="file"
              accept=".csv,text/csv"
              disabled={uploading || locked}
              onChange={(event) => void handleFileChange(event)}
              className="modern-input min-h-10 cursor-pointer file:mr-3 file:rounded-md file:border file:border-[var(--border-subtle)] file:bg-[var(--bg-subtle)] file:px-3 file:py-1 file:text-sm file:font-medium file:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-60"
            />
          </div>
          <button
            type="submit"
            data-testid="upload-submit-button"
            className={`btn-primary shrink-0 ${FOCUS_RING}`}
            disabled={uploading || readingFile || !frozenCommand || locked}
          >
            <Upload aria-hidden="true" className="h-4 w-4" />
            <span>
              {uploading ? 'Đang tải lên…' : readingFile ? 'Đang đọc tệp…' : 'Tải lên kiểm tra'}
            </span>
          </button>
        </div>

        <div aria-live="polite" className="space-y-2">
          {clientError && (
            <p
              role="alert"
              data-testid="upload-client-error"
              className="text-sm text-[var(--status-risk-text)]"
            >
              {clientError}
            </p>
          )}
          {uploadStatus && (
            <p
              role="status"
              data-testid="upload-status"
              className="text-sm text-[var(--status-ok-text)]"
            >
              {uploadStatus}
            </p>
          )}
          {uploadError && !locked && (
            <ErrorNotice
              testId="upload-error"
              message={mapUploadErrorMessage(uploadError)}
              correlationId={uploadError.correlationId}
              onRetry={
                canRetryUploadError(uploadError) && frozenCommand
                  ? () => void executeUpload(frozenCommand)
                  : undefined
              }
            />
          )}
        </div>
      </form>
    </section>
  );
}
