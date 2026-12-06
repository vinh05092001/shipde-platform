'use client';

import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, TriangleAlert } from 'lucide-react';
import type { ExportJobItem } from '@shipde/contracts';
import { downloadExport, isExportRequestError } from './api';
import {
  downloadProblem,
  exportFileName,
  jobOutcome,
  type ExportDialogResource,
} from './export-state';

const RESULT_COPY: Record<
  ExportDialogResource,
  {
    failed: string;
    empty: string;
    unit: string;
    outOfScopeSuffix: string;
  }
> = {
  warehouses: {
    failed: 'Không tạo được tệp xuất, danh sách kho không bị thay đổi. Bấm Xuất CSV để tạo lại.',
    empty:
      'Không có kho nào khớp bộ lọc nên không có tệp để tải. Đổi bộ lọc trạng thái rồi xuất lại.',
    unit: 'kho',
    outOfScopeSuffix: 'ngoài phạm vi kho của bạn không có trong tệp.',
  },
  users: {
    failed:
      'Không tạo được tệp xuất, danh sách người dùng không bị thay đổi. Bấm Xuất CSV để tạo lại.',
    empty:
      'Không có người dùng nào khớp bộ lọc nên không có tệp để tải. Đổi bộ lọc vai trò hoặc trạng thái rồi xuất lại.',
    unit: 'người dùng',
    outOfScopeSuffix: 'ngoài phạm vi của bạn không có trong tệp.',
  },
};

interface ExportResultProps {
  job: ExportJobItem;
  /** Set once any export call answered 403; download stays locked from then on. */
  forbidden: boolean;
  onForbidden: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  /** The last status check failed; the job is kept and the check can be repeated. */
  checkFailed: boolean;
  /** Owned by the dialog so a new export cannot start (and unmount this) mid-download. */
  downloading: boolean;
  onDownloading: (busy: boolean) => void;
}

function formatTime(iso: string): string {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? iso : time.toLocaleString('vi-VN');
}

/** Outcome of one export job: counts from the job, metadata, and the authorized download. */
export function ExportResult({
  job,
  forbidden,
  onForbidden,
  onRefresh,
  refreshing,
  checkFailed,
  downloading,
  onDownloading,
}: ExportResultProps) {
  const resource: ExportDialogResource = job.resource === 'users' ? 'users' : 'warehouses';
  const copy = RESULT_COPY[resource];
  const outcome = jobOutcome(job);
  const [problem, setProblem] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => () => controller.current?.abort(), []);

  const download = async () => {
    if (downloading || forbidden) return;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    onDownloading(true);
    setProblem(null);
    try {
      const blob = await downloadExport(job.id, { signal: current.signal, onForbidden });
      if (current.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = exportFileName(job);
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (error) {
      if (current.signal.aborted || !isExportRequestError(error)) return;
      setProblem(downloadProblem(error, resource).message);
    } finally {
      if (controller.current === current) onDownloading(false);
    }
  };

  if (outcome.kind === 'pending')
    return (
      <div data-testid="export-pending" className="space-y-2 text-sm">
        <p role="status" className="text-[var(--text-secondary)]">
          Tệp đang được tạo. Kiểm tra lại sau vài giây để tải về.
        </p>
        {checkFailed && (
          <p
            role="alert"
            data-testid="export-check-problem"
            className="text-[var(--status-risk-text)]"
          >
            Chưa kiểm tra được trạng thái tệp. Tệp xuất vẫn được giữ; bấm Kiểm tra lại để thử lại.
          </p>
        )}
        <button
          type="button"
          className="btn-secondary"
          disabled={refreshing || forbidden}
          onClick={onRefresh}
        >
          {refreshing ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
        </button>
      </div>
    );

  if (outcome.kind === 'failed')
    return (
      <div
        role="alert"
        data-testid="export-failed"
        className="space-y-1 rounded-lg border border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] p-3 text-sm text-[var(--status-risk-text)]"
      >
        <p>{copy.failed}</p>
        {outcome.code && <p className="font-mono text-xs">{outcome.code}</p>}
      </div>
    );

  if (outcome.kind === 'empty')
    return (
      <p data-testid="export-empty" role="status" className="text-sm text-[var(--text-secondary)]">
        {copy.empty}
      </p>
    );

  const partial = outcome.kind === 'partial';
  return (
    <div data-testid={partial ? 'export-partial' : 'export-success'} className="space-y-3 text-sm">
      <div className="flex items-start gap-2">
        {partial ? (
          <TriangleAlert
            aria-hidden="true"
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-warn-text)]"
          />
        ) : (
          <CheckCircle2
            aria-hidden="true"
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--status-ok-text)]"
          />
        )}
        <div className="space-y-1">
          <p className="font-medium text-[var(--text-primary)]">
            Đã xuất <span className="tabular-nums">{outcome.exported}</span> {copy.unit} vào tệp
            CSV.
          </p>
          {outcome.outOfScope > 0 && (
            <p className="text-[var(--status-warn-text)]">
              <span className="tabular-nums">{outcome.outOfScope}</span> {copy.unit}{' '}
              {copy.outOfScopeSuffix}
            </p>
          )}
          {outcome.otherFailed > 0 && (
            <p className="text-[var(--status-warn-text)]">
              <span className="tabular-nums">{outcome.otherFailed}</span> {copy.unit} không xuất
              được.
            </p>
          )}
          {outcome.truncated && (
            <p className="text-[var(--status-warn-text)]">
              Danh sách vượt giới hạn xuất nên tệp chỉ gồm phần đầu danh sách.
            </p>
          )}
        </div>
      </div>
      <dl className="grid grid-cols-3 gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
        <dt>Mã tệp xuất</dt>
        <dd className="col-span-2 font-mono break-all">{job.id}</dd>
        <dt>Tạo lúc</dt>
        <dd className="col-span-2 tabular-nums">
          {formatTime(job.metadata?.generated_at ?? job.completed_at ?? job.created_at)}
        </dd>
        {job.rule_version && (
          <>
            <dt>Phiên bản quy tắc</dt>
            <dd className="col-span-2 font-mono">{job.rule_version}</dd>
          </>
        )}
      </dl>
      {outcome.exported > 0 && (
        <button
          type="button"
          className="btn-primary inline-flex items-center gap-2"
          disabled={downloading || forbidden}
          onClick={() => void download()}
        >
          <Download aria-hidden="true" className="h-4 w-4" />
          {downloading ? 'Đang tải tệp…' : 'Tải tệp CSV'}
        </button>
      )}
      {problem && (
        <p
          role="alert"
          data-testid="export-download-problem"
          className="text-[var(--status-risk-text)]"
        >
          {problem}
        </p>
      )}
    </div>
  );
}
