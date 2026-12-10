'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { FilePicker } from '@/components/ui/FilePicker';
import { sourceOrderFieldLabel } from '@/lib/labels/source-order-imports';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  CapabilityOffPanel,
  type CapabilityOff,
} from '@/features/shop-entitlements/capability-off';
import {
  profileSourceOrderImport,
  REQUIRED_SOURCE_ORDER_COLUMNS,
  type SourceOrderImportIssue,
  TEMPLATE_FIELDS,
  type SourceOrderImportProfile,
  type SourceOrderImportRevision,
  stageSourceOrderImport,
  validateSourceOrderCsv,
  validateSourceOrderFileName,
} from './source-order-imports-api';

const NAV_LINKS = [
  { href: '/orders/ingestions?tab=history', label: 'Mở lịch sử' },
  { href: '/reconciliation/data-sources', label: 'Xem nguồn' },
];

const SAMPLE_CSV = [
  'source_order_id,expected_cod_vnd,carrier_code,waybill,delivery_status,status_as_of,delivered_on',
  'DH-2026-001,350000,GHN,GHN000111,DELIVERED,2026-12-05T10:00:00+07:00,2026-12-05',
  'DH-2026-002,200000,GHTK,GHTK000222,DELIVERED,2026-12-05T11:30:00+07:00,',
].join('\n');

const ISSUE_LABELS: Record<SourceOrderImportIssue['code'], string> = {
  REQUIRED: 'Thiếu giá trị bắt buộc',
  INVALID: 'Sai định dạng',
  DUPLICATE: 'Trùng mã đơn nguồn',
  EXTRA_CELLS: 'Thừa ô dữ liệu',
  DATA_INCOMPLETE: 'Dữ liệu chưa đầy đủ',
};
const SEVERITY_LABELS: Record<SourceOrderImportIssue['severity'], string> = {
  ERROR: 'Lỗi',
  WARNING: 'Cảnh báo',
};

function downloadSampleCsv() {
  const url = URL.createObjectURL(new Blob([SAMPLE_CSV], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'mau-don-nguon-v1.csv';
  link.click();
  URL.revokeObjectURL(url);
}

function FieldLabel({ field }: { field: string }) {
  return sourceOrderFieldLabel(field) ?? <span className="text-(--text-secondary)">{field}</span>;
}

const REQUIRED_TEXT = `Cột bắt buộc: ${REQUIRED_SOURCE_ORDER_COLUMNS.map(sourceOrderFieldLabel).join(', ')}.`;

function describeFailure(kind: string, code: string | null): string {
  if (code === 'MISSING_COLUMN') {
    return `Tệp thiếu cột. ${REQUIRED_TEXT} Tải tệp mẫu để đối chiếu tiêu đề cột.`;
  }
  if (code === 'UNKNOWN_COLUMN') {
    return `Tệp có cột ngoài mẫu. Các cột được hỗ trợ: ${[...TEMPLATE_FIELDS].map(sourceOrderFieldLabel).join(', ')}. ${REQUIRED_TEXT} Tải tệp mẫu để đối chiếu tiêu đề cột.`;
  }
  if (code === 'DUPLICATE_COLUMN') {
    return 'Tệp có hai cột trùng tên. Mỗi cột của mẫu v1 chỉ xuất hiện một lần.';
  }
  if (kind === 'too_large') {
    return 'Tệp vượt quá dung lượng tối đa cho phép. Vui lòng tách tệp nhỏ hơn.';
  }
  if (kind === 'unsupported_media') {
    return 'Hãy lưu tệp dưới dạng CSV dùng bảng mã UTF-8 và gửi tệp chưa nén.';
  }
  if (kind === 'conflict') {
    return 'Một phiên bản khác đang được lưu. Vui lòng thử lại.';
  }
  if (code === 'INVALID_ENCODING') {
    return 'Tệp không đúng chuẩn UTF-8 hợp lệ.';
  }
  if (kind === 'validation') {
    return 'Tệp CSV không đúng mẫu chuẩn v1 (cột bắt buộc thiếu, cột lạ, trùng tiêu đề hoặc lỗi dấu ngoặc).';
  }
  if (kind === 'network') {
    return 'Không thể kết nối tới máy chủ. Vui lòng thử lại.';
  }
  return 'Đã xảy ra lỗi hệ thống khi xử lý tệp đơn hàng nguồn.';
}

function SourceOrderImportsWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [fileName, setFileName] = useState('orders.csv');
  const [csvText, setCsvText] = useState('');
  const [busyMode, setBusyMode] = useState<'idle' | 'file' | 'profile' | 'stage'>('idle');
  const [clientError, setClientError] = useState<string | null>(null);
  const [forbiddenCid, setForbiddenCid] = useState<string | null | undefined>(undefined);
  const [capabilityOff, setCapabilityOff] = useState<{
    capability: CapabilityOff;
    correlationId: string | null;
  } | null>(null);
  const [serverError, setServerError] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);

  const [profileResult, setProfileResult] = useState<{
    profile: SourceOrderImportProfile;
    correlationId: string | null;
  } | null>(null);
  const [revisionResult, setRevisionResult] = useState<{
    revision: SourceOrderImportRevision;
    replayed: boolean;
    correlationId: string | null;
  } | null>(null);

  const csvRef = useRef<HTMLTextAreaElement>(null);
  const pasteDetails = useRef<HTMLDetailsElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const reduceMotion = useReducedMotion();
  const [errorField, setErrorField] = useState<'csv' | 'name'>('csv');
  function resetPreview() {
    setProfileResult(null);
    setRevisionResult(null);
    setClientError(null);
    setServerError(null);
  }

  function showCsvError(message: string) {
    setErrorField('csv');
    setClientError(message);
    if (pasteDetails.current) pasteDetails.current.open = true;
    csvRef.current?.focus();
  }

  async function runProfile() {
    const csvErr = validateSourceOrderCsv(csvText);
    if (csvErr) {
      showCsvError(csvErr);
      return;
    }
    const session = beginLedgerSession(token);
    setClientError(null);
    setServerError(null);
    setBusyMode('profile');
    try {
      const res = await profileSourceOrderImport(token, csvText);
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'capability_off') {
          setCapabilityOff({ capability: res.capability, correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'forbidden') {
          setForbiddenCid(res.correlationId);
          return;
        }
        setServerError({
          message: describeFailure(res.kind, res.code),
          correlationId: res.correlationId,
        });
        return;
      }
      setProfileResult({ profile: res.data, correlationId: res.correlationId });
      setRevisionResult(null);
    } finally {
      if (isCurrentSession(session)) setBusyMode('idle');
    }
  }

  async function runStage() {
    if (!profileResult || busyMode !== 'idle') return;
    const nameErr = validateSourceOrderFileName(fileName);
    if (nameErr) {
      setErrorField('name');
      setClientError(nameErr);
      nameRef.current?.focus();
      return;
    }
    const csvErr = validateSourceOrderCsv(csvText);
    if (csvErr) {
      showCsvError(csvErr);
      return;
    }
    const session = beginLedgerSession(token);
    setClientError(null);
    setServerError(null);
    setBusyMode('stage');
    try {
      const res = await stageSourceOrderImport(token, fileName, csvText);
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'capability_off') {
          setCapabilityOff({ capability: res.capability, correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'forbidden') {
          setForbiddenCid(res.correlationId);
          return;
        }
        setServerError({
          message: describeFailure(res.kind, res.code),
          correlationId: res.correlationId,
        });
        return;
      }
      setRevisionResult({
        revision: res.data,
        replayed: res.status === 200,
        correlationId: res.correlationId,
      });
      setProfileResult({ profile: res.data.profile, correlationId: res.correlationId });
    } finally {
      if (isCurrentSession(session)) setBusyMode('idle');
    }
  }

  if (capabilityOff) {
    return (
      <CapabilityOffPanel
        capability={capabilityOff.capability}
        correlationId={capabilityOff.correlationId}
        links={NAV_LINKS}
      />
    );
  }

  if (forbiddenCid !== undefined) {
    return (
      <ForbiddenPanel
        message="Cần quyền tạo đơn hàng để nhập đơn từ tệp."
        correlationId={forbiddenCid}
        links={NAV_LINKS}
      />
    );
  }

  const activeProfile = revisionResult?.revision.profile ?? profileResult?.profile ?? null;
  const step = activeProfile ? (activeProfile.blocked ? 2 : 3) : csvText.trim() ? 1 : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ol aria-label="Các bước nhập" className="flex flex-wrap gap-2 text-sm">
          {['Chọn tệp', 'Xem trước', 'Sửa lỗi', 'Xác nhận'].map((label, i) => (
            <li
              key={label}
              aria-current={i === step ? 'step' : undefined}
              className={
                i === step
                  ? 'rounded bg-(--primary) px-2 py-1 text-white'
                  : 'px-2 py-1 text-(--text-secondary)'
              }
            >
              {i + 1}. {label}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-3 text-sm">
          {NAV_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="font-medium text-blue-700 underline-offset-2 hover:underline"
            >
              {link.label}
            </Link>
          ))}
        </div>
      </div>

      {/* Upload & profile/stage form */}
      <section
        aria-labelledby="source-import-form-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="source-import-form-heading" className="text-base font-semibold text-slate-900">
          Tệp đơn hàng
        </h2>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label
              htmlFor="source-import-filename"
              className="block text-sm font-medium text-slate-700"
            >
              Tên tệp CSV
            </label>
            <input
              id="source-import-filename"
              type="text"
              ref={nameRef}
              disabled={busyMode !== 'idle'}
              aria-invalid={!!clientError && errorField === 'name'}
              aria-describedby={
                clientError && errorField === 'name' ? 'import-name-error' : undefined
              }
              value={fileName}
              onChange={(e) => {
                setFileName(e.target.value);
                setRevisionResult(null);
                setClientError(null);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            {clientError && errorField === 'name' && (
              <p id="import-name-error" role="alert" className="text-sm text-(--status-risk-text)">
                {clientError}
              </p>
            )}
          </div>
          <FilePicker
            label="Chọn tệp CSV"
            disabled={busyMode !== 'idle'}
            accept=".csv,text/csv"
            onSelect={async (file) => {
              resetPreview();
              setCsvText('');
              setBusyMode('file');
              try {
                setCsvText(await file.text());
                setFileName(file.name);
              } catch {
                setErrorField('csv');
                setClientError('Không đọc được tệp. Chọn lại tệp CSV.');
              } finally {
                setBusyMode('idle');
              }
            }}
          />
        </div>

        <div>
          <details ref={pasteDetails}>
            <summary className="cursor-pointer text-sm font-medium">Dán nội dung</summary>
            <label htmlFor="source-import-csv" className="block text-sm font-medium text-slate-700">
              Nội dung CSV
            </label>
            <textarea
              id="source-import-csv"
              rows={5}
              ref={csvRef}
              disabled={busyMode !== 'idle'}
              placeholder="Dán các dòng từ tệp CSV, gồm cả dòng tiêu đề."
              aria-invalid={!!clientError && errorField === 'csv'}
              aria-describedby={
                clientError && errorField === 'csv' ? 'import-csv-error' : undefined
              }
              value={csvText}
              onChange={(e) => {
                resetPreview();
                setCsvText(e.target.value);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </details>
          <button
            type="button"
            onClick={downloadSampleCsv}
            className="mt-1 text-sm font-medium text-blue-700 underline-offset-2 hover:underline"
          >
            Tải tệp mẫu CSV
          </button>
        </div>

        {clientError && errorField === 'csv' ? (
          <p id="import-csv-error" role="alert" className="text-sm font-medium text-rose-700">
            {clientError}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            disabled={busyMode !== 'idle'}
            onClick={() => void runProfile()}
            className="rounded-lg border border-slate-900 bg-white px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
          >
            {busyMode === 'profile' ? 'Đang kiểm tra...' : 'Xem trước'}
          </button>
          <button
            type="button"
            disabled={busyMode !== 'idle' || !profileResult || !!revisionResult}
            onClick={() => void runStage()}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busyMode === 'stage' ? 'Đang lưu phiên bản...' : 'Lưu phiên bản'}
          </button>
        </div>
      </section>

      {serverError ? (
        <ErrorPanel
          title="Không thể xử lý tệp đơn hàng nguồn"
          error={serverError}
          onRetry={() => void runProfile()}
        />
      ) : null}

      {revisionResult ? (
        <section
          role="status"
          aria-labelledby="source-import-revision-heading"
          className={`rounded-xl border p-4 text-sm ${
            revisionResult.revision.status === 'STAGED'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
              : 'border-rose-200 bg-rose-50 text-rose-950'
          }`}
        >
          <h2 id="source-import-revision-heading" className="font-semibold">
            {revisionResult.replayed
              ? `Tệp đã lưu ở phiên bản #${revisionResult.revision.revision}`
              : `Đã lưu phiên bản #${revisionResult.revision.revision} · ${revisionResult.revision.file_name}`}
            {revisionResult.revision.status === 'BLOCKED' ? ' · Bị chặn' : ''}
          </h2>
        </section>
      ) : null}

      {activeProfile ? (
        <motion.div
          initial={reduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
          className="min-w-0 space-y-6"
        >
          {/* Summary KPI cards */}
          <section
            aria-labelledby="source-import-summary-heading"
            className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs sm:grid-cols-2 lg:grid-cols-4"
          >
            <h2 id="source-import-summary-heading" className="sr-only">
              Kết quả đánh giá chất lượng tệp
            </h2>
            <div>
              <p className="text-xs uppercase text-slate-500">Trạng thái kiểm tra</p>
              <p className="mt-1">
                <span
                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    activeProfile.blocked
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  {activeProfile.blocked ? 'Cần sửa lỗi' : 'Hợp lệ'}
                </span>
              </p>
            </div>

            <div>
              <p className="text-xs uppercase text-slate-500">Tổng COD</p>
              <p className="mt-1 text-3xl tabular-nums font-bold text-slate-900">
                {formatVnd(activeProfile.expected_cod_total_vnd)}
              </p>
              <p className="mt-1 text-xs text-slate-600">Mẫu v{activeProfile.template_version}</p>
            </div>

            <div>
              <p className="text-xs uppercase text-slate-500">Phân loại dòng</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {activeProfile.row_count} dòng tổng
              </p>
              <p className="mt-1 text-xs text-slate-600">
                {activeProfile.valid_row_count} hợp lệ · {activeProfile.warning_row_count} cảnh báo
                · {activeProfile.error_row_count} lỗi
              </p>
            </div>

            <div>
              <p className="text-xs uppercase text-slate-500">Vấn đề</p>
              <p className="mt-1 text-3xl tabular-nums font-bold text-slate-900">
                {activeProfile.issue_count}
              </p>
            </div>
          </section>

          {/* Field completeness table */}
          <section
            aria-labelledby="source-import-fields-heading"
            className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
          >
            <h2
              id="source-import-fields-heading"
              className="text-base font-semibold text-slate-900"
            >
              Độ đầy đủ từng trường chuẩn
            </h2>
            <div className="mt-3 max-w-full overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <th className="py-2 pr-3">Trường chuẩn</th>
                    <th className="py-2 pr-3">Có cột</th>
                    <th className="py-2 pr-3">Đã điền hợp lệ</th>
                    <th className="py-2 pr-3">Thiếu</th>
                    <th className="py-2 pr-3">Sai định dạng</th>
                    <th className="py-2 text-right">Tỷ lệ đầy đủ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeProfile.fields.map((metric) => {
                    // The server counts any non-empty cell as filled; invalid cells are not complete.
                    const validFilled = Math.max(0, metric.filled - metric.invalid);
                    const pct = Math.round((validFilled / activeProfile.row_count) * 100);
                    return (
                      <tr key={metric.field}>
                        <td className="py-2 pr-3 text-xs font-medium text-slate-900">
                          <FieldLabel field={metric.field} />
                        </td>
                        <td className="py-2 pr-3 text-xs text-slate-700">
                          {metric.column_present ? 'Có' : 'Không'}
                        </td>
                        <td className="py-2 pr-3 text-slate-800">{validFilled}</td>
                        <td className="py-2 pr-3 text-slate-700">{metric.missing}</td>
                        <td className="py-2 pr-3 text-rose-700">{metric.invalid}</td>
                        <td className="py-2 text-right font-medium text-slate-900">{pct}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Issues table */}
          {activeProfile.issues.length > 0 ? (
            <section
              aria-labelledby="source-import-issues-heading"
              className="rounded-xl border border-amber-200 bg-amber-50 p-5"
            >
              <h2
                id="source-import-issues-heading"
                className="text-base font-semibold text-amber-950"
              >
                Chi tiết lỗi và cảnh báo ({activeProfile.issues.length}/{activeProfile.issue_count}
                {activeProfile.issues_truncated ? ', hiển thị tối đa 200' : ''})
              </h2>
              <ul className="mt-3 space-y-1 text-xs text-amber-950">
                {activeProfile.issues.map((issue, idx) => (
                  <li key={`${issue.row}-${issue.field}-${issue.code}-${idx}`}>
                    Dòng {issue.row} · <FieldLabel field={issue.field} /> ·{' '}
                    <span className="font-semibold">{ISSUE_LABELS[issue.code]}</span> (
                    {SEVERITY_LABELS[issue.severity]})
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </motion.div>
      ) : null}
    </div>
  );
}

export function SourceOrderImportsPanel() {
  return (
    <SessionScreen title="Nhập đơn CSV">
      {(token, onSessionInvalid) => (
        <SourceOrderImportsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
