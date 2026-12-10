'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { FileUp, PowerOff } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilePicker } from '@/components/ui/FilePicker';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { sourceOrderFieldLabel } from '@/lib/labels/source-order-imports';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  capabilityOffMessage,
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
  const label = sourceOrderFieldLabel(field);
  return (
    <span className="clamp-2 wrap-anywhere" title={label ?? field}>
      {label ?? <code className="text-(--text-muted)">{field}</code>}
    </span>
  );
}

function ImportLinks() {
  return (
    <div className="flex flex-wrap gap-2">
      {NAV_LINKS.map((link) => (
        <Link key={link.href} href={link.href} className="btn-secondary">
          {link.label}
        </Link>
      ))}
    </div>
  );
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
      <EmptyState
        icon={PowerOff}
        title="Tính năng đang tắt"
        description={capabilityOffMessage(capabilityOff.capability)}
        testId="state-capability-off"
        details={capabilityOff.correlationId}
        action={<ImportLinks />}
      />
    );
  }

  if (forbiddenCid !== undefined) {
    return (
      <div role="alert">
        <EmptyState
          kind="forbidden"
          title="Bạn không có quyền xem nội dung này (403)"
          description="Cần quyền tạo đơn hàng để nhập đơn từ tệp."
          details={forbiddenCid}
          action={<ImportLinks />}
          testId="state-forbidden"
        />
      </div>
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
                  ? 'rounded bg-(--bg-subtle) px-2 py-1 font-semibold text-(--text-primary)'
                  : 'px-2 py-1 text-(--text-secondary)'
              }
            >
              {i + 1}. {label}
            </li>
          ))}
        </ol>
        <ImportLinks />
      </div>

      <SectionCard title="Tệp đơn hàng">
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label
                htmlFor="source-import-filename"
                className="block text-sm font-medium text-(--text-secondary)"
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
                className="modern-input mt-1 w-full px-3 py-2 text-sm"
              />
              {clientError && errorField === 'name' && (
                <p
                  id="import-name-error"
                  role="alert"
                  className="text-sm text-(--status-risk-text)"
                >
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
              <label
                htmlFor="source-import-csv"
                className="block text-sm font-medium text-(--text-secondary)"
              >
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
                className="modern-input mt-1 w-full px-3 py-2 font-mono text-xs"
              />
            </details>
            <button
              type="button"
              onClick={downloadSampleCsv}
              className="mt-1 text-sm font-medium text-(--text-primary) underline underline-offset-2"
            >
              Tải tệp mẫu CSV
            </button>
          </div>

          {clientError && errorField === 'csv' ? (
            <p
              id="import-csv-error"
              role="alert"
              className="text-sm font-medium text-(--status-risk-text)"
            >
              {clientError}
            </p>
          ) : null}

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={busyMode !== 'idle'}
              onClick={() => void runProfile()}
              className="btn-secondary"
            >
              {busyMode === 'profile' ? 'Đang kiểm tra...' : 'Xem trước'}
            </button>
            <button
              type="button"
              disabled={busyMode !== 'idle' || !profileResult || !!revisionResult}
              onClick={() => void runStage()}
              className="btn-primary"
            >
              {busyMode === 'stage' ? 'Đang lưu phiên bản...' : 'Lưu phiên bản'}
            </button>
          </div>
        </div>
      </SectionCard>

      {serverError ? (
        <EmptyState
          kind="error"
          testId="state-error"
          title="Không thể xử lý tệp đơn hàng nguồn"
          description={serverError.message}
          details={serverError.correlationId}
          action={
            <button type="button" className="btn-secondary" onClick={() => void runProfile()}>
              Thử lại
            </button>
          }
        />
      ) : null}

      {revisionResult ? (
        <SectionCard>
          <div role="status" className="flex min-w-0 flex-wrap items-center gap-2">
            <h2
              className="console-card-title clamp-2 break-all"
              title={revisionResult.revision.file_name}
            >
              {revisionResult.replayed
                ? `Tệp đã lưu ở phiên bản #${revisionResult.revision.revision}`
                : `Đã lưu phiên bản #${revisionResult.revision.revision} · ${revisionResult.revision.file_name}`}
            </h2>
            {revisionResult.revision.status === 'BLOCKED' && (
              <StatusBadge tone="risk" label="Bị chặn" />
            )}
          </div>
        </SectionCard>
      ) : null}

      {activeProfile ? (
        <motion.div
          initial={reduceMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
          className="min-w-0 space-y-6"
        >
          <section aria-label="Kết quả đánh giá chất lượng tệp">
            <div className="mb-3">
              <span className="mr-2 text-sm text-(--text-secondary)">Trạng thái kiểm tra</span>
              <StatusBadge
                tone={activeProfile.blocked ? 'risk' : 'ok'}
                label={activeProfile.blocked ? 'Cần sửa lỗi' : 'Hợp lệ'}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <StatCard
                label="Tổng COD"
                value={formatVnd(activeProfile.expected_cod_total_vnd)}
                tone={activeProfile.expected_cod_total_vnd ? 'brand' : 'neutral'}
                hint={`Mẫu v${activeProfile.template_version}`}
              />
              <StatCard
                label="Phân loại dòng"
                value={`${activeProfile.row_count} dòng tổng`}
                tone={activeProfile.row_count ? 'info' : 'neutral'}
                hint={`${activeProfile.valid_row_count} hợp lệ · ${activeProfile.warning_row_count} cảnh báo · ${activeProfile.error_row_count} lỗi`}
              />
              <StatCard
                label="Vấn đề"
                value={activeProfile.issue_count}
                tone={
                  activeProfile.error_row_count
                    ? 'risk'
                    : activeProfile.issue_count
                      ? 'warn'
                      : 'neutral'
                }
              />
            </div>
          </section>

          <FieldCompleteness profile={activeProfile} />

          {activeProfile.issues.length > 0 ? (
            <SectionCard
              title={`Chi tiết lỗi và cảnh báo (${activeProfile.issues.length}/${activeProfile.issue_count}${activeProfile.issues_truncated ? ', hiển thị tối đa 200' : ''})`}
            >
              <ul className="space-y-2">
                {activeProfile.issues.map((issue, idx) => (
                  <li
                    key={`${issue.row}-${issue.field}-${issue.code}-${idx}`}
                    className="flex flex-wrap items-center gap-2 border-b border-(--border-subtle) py-2 text-sm"
                  >
                    <span>Dòng {issue.row}</span>
                    <FieldLabel field={issue.field} />
                    <span className="font-semibold">{ISSUE_LABELS[issue.code]}</span>
                    <StatusBadge
                      tone={issue.severity === 'ERROR' ? 'risk' : 'warn'}
                      label={SEVERITY_LABELS[issue.severity]}
                    />
                  </li>
                ))}
              </ul>
            </SectionCard>
          ) : null}
        </motion.div>
      ) : null}
    </div>
  );
}

const FIELD_COLUMNS = ['Có cột', 'Đã điền hợp lệ', 'Thiếu', 'Sai định dạng', 'Tỷ lệ đầy đủ'];

function FieldCompleteness({ profile }: { profile: SourceOrderImportProfile }) {
  const rows = profile.fields.map((metric) => {
    // The server counts any non-empty cell as filled; invalid cells are not complete.
    const validFilled = Math.max(0, metric.filled - metric.invalid);
    const pct = profile.row_count ? Math.round((validFilled / profile.row_count) * 100) : 0;
    return {
      field: metric.field,
      values: [
        metric.column_present ? 'Có' : 'Không',
        validFilled,
        metric.missing,
        metric.invalid,
        `${pct}%`,
      ],
    };
  });

  return (
    <SectionCard title="Độ đầy đủ từng trường chuẩn">
      {rows.length === 0 ? (
        <EmptyState variant="plain" />
      ) : (
        <>
          <div className="hidden md:block">
            <table className="w-full table-fixed text-left text-sm">
              <thead>
                <tr className="border-b border-(--border-subtle) text-(--text-secondary)">
                  <th scope="col" className="w-1/4 py-2 pr-2">
                    Trường chuẩn
                  </th>
                  {FIELD_COLUMNS.map((label) => (
                    <th key={label} scope="col" className="py-2 text-right">
                      <span className="clamp-2" title={label}>
                        {label}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-(--border-subtle)">
                {rows.map(({ field, values }) => (
                  <tr key={field}>
                    <td className="py-2 pr-2">
                      <FieldLabel field={field} />
                    </td>
                    {values.map((value, index) => (
                      <td key={FIELD_COLUMNS[index]} className="py-2 text-right tabular-nums">
                        <span className="block truncate" title={String(value)}>
                          {value}
                        </span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul
            aria-label="Độ đầy đủ từng trường chuẩn"
            className="divide-y divide-(--border-subtle) md:hidden"
          >
            {rows.map(({ field, values }) => (
              <li key={field} className="space-y-2 py-3">
                <h3 className="console-card-title">
                  <FieldLabel field={field} />
                </h3>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                  {values.map((value, index) => (
                    <div key={FIELD_COLUMNS[index]} className="contents">
                      <dt className="text-(--text-secondary)">{FIELD_COLUMNS[index]}</dt>
                      <dd className="truncate text-right tabular-nums" title={String(value)}>
                        {value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
    </SectionCard>
  );
}

export function SourceOrderImportsPanel() {
  return (
    <SessionScreen title="Nhập đơn CSV" headerIcon={FileUp} discloseReference>
      {(token, onSessionInvalid) => (
        <SourceOrderImportsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
