'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  profileSourceOrderImport,
  type SourceOrderImportProfile,
  type SourceOrderImportRevision,
  stageSourceOrderImport,
  validateSourceOrderCsv,
  validateSourceOrderFileName,
} from './source-order-imports-api';

const NAV_LINKS = [
  { href: '/orders/ingestions', label: 'Lịch sử nạp đơn OMS' },
  { href: '/reconciliation/data-sources', label: 'Nguồn dữ liệu đối soát' },
];

const SAMPLE_CSV = [
  'source_order_id,expected_cod_vnd,carrier_code,waybill,delivery_status,status_as_of,delivered_on',
  'DH-2026-001,350000,GHN,GHN000111,DELIVERED,2026-12-05T10:00:00+07:00,2026-12-05',
  'DH-2026-002,200000,GHTK,GHTK000222,DELIVERED,2026-12-05T11:30:00+07:00,',
].join('\n');

function describeFailure(kind: string, code: string | null): string {
  if (kind === 'too_large') {
    return 'Tệp vượt quá dung lượng tối đa cho phép. Vui lòng tách tệp nhỏ hơn.';
  }
  if (kind === 'unsupported_media') {
    return 'Máy chủ chỉ chấp nhận định dạng text/csv (UTF-8, không nén).';
  }
  if (kind === 'conflict') {
    return 'Xung đột ghi đồng thời khi lưu phiên bản. Vui lòng thử lại.';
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
  const [fileName, setFileName] = useState('orders-2026-12.csv');
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [busyMode, setBusyMode] = useState<'idle' | 'profile' | 'stage'>('idle');
  const [clientError, setClientError] = useState<string | null>(null);
  const [forbiddenCid, setForbiddenCid] = useState<string | null | undefined>(undefined);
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

  async function runProfile() {
    const csvErr = validateSourceOrderCsv(csvText);
    if (csvErr) {
      setClientError(csvErr);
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
    const nameErr = validateSourceOrderFileName(fileName);
    if (nameErr) {
      setClientError(nameErr);
      return;
    }
    const csvErr = validateSourceOrderCsv(csvText);
    if (csvErr) {
      setClientError(csvErr);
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

  if (forbiddenCid !== undefined) {
    return (
      <ForbiddenPanel
        message="Tài khoản chưa được cấp quyền xem/tạo đơn hàng nguồn (order:view_create) hoặc phiên không thuộc shop."
        correlationId={forbiddenCid}
        links={NAV_LINKS}
      />
    );
  }

  const activeProfile = revisionResult?.revision.profile ?? profileResult?.profile ?? null;
  const activeCid = revisionResult?.correlationId ?? profileResult?.correlationId ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Mẫu chuẩn v1 bắt buộc cột <span className="font-mono">source_order_id</span> và{' '}
          <span className="font-mono">expected_cod_vnd</span> (số nguyên VND, không làm tròn).
        </p>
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
          Kiểm tra chất lượng & lưu phiên bản CSV đơn hàng nguồn
        </h2>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label
              htmlFor="source-import-filename"
              className="block text-sm font-medium text-slate-700"
            >
              Tên tệp CSV (khi lưu phiên bản)
            </label>
            <input
              id="source-import-filename"
              type="text"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label
              htmlFor="source-import-filepicker"
              className="block text-sm font-medium text-slate-700"
            >
              Chọn tệp .csv từ máy (tùy chọn)
            </label>
            <input
              id="source-import-filepicker"
              type="file"
              accept=".csv,text/csv"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setFileName(file.name);
                setCsvText(await file.text());
              }}
              className="mt-1 block w-full text-sm text-slate-700"
            />
          </div>
        </div>

        <div>
          <label htmlFor="source-import-csv" className="block text-sm font-medium text-slate-700">
            Nội dung CSV (UTF-8, gửi trực tiếp dưới dạng text/csv)
          </label>
          <textarea
            id="source-import-csv"
            rows={5}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
          />
        </div>

        {clientError ? (
          <p role="alert" className="text-sm font-medium text-rose-700">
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
            {busyMode === 'profile' ? 'Đang kiểm tra...' : 'Kiểm tra chất lượng (không lưu)'}
          </button>
          <button
            type="button"
            disabled={busyMode !== 'idle'}
            onClick={() => void runStage()}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busyMode === 'stage' ? 'Đang lưu phiên bản...' : 'Lưu phiên bản nhập (Stage)'}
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
              ? `Tệp trùng SHA-256 đã lưu ở phiên bản #${revisionResult.revision.revision} (${revisionResult.revision.status})`
              : `Đã lưu phiên bản #${revisionResult.revision.revision} — ${revisionResult.revision.status} (${revisionResult.revision.file_name})`}
          </h2>
          <p className="mt-1 text-xs">
            Mã phiên bản: <span className="font-mono">{revisionResult.revision.id}</span> · Quy tắc
            ánh xạ v{revisionResult.revision.mapping_version} / chuẩn hóa v
            {revisionResult.revision.normalization_version}
          </p>
        </section>
      ) : null}

      {activeProfile ? (
        <div className="space-y-6">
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
                  {activeProfile.blocked ? 'BLOCKED (Có dòng lỗi)' : 'Hợp lệ (Không bị chặn)'}
                </span>
              </p>
              <p className="mt-1 font-mono text-xs text-slate-600">
                SHA-256: {activeProfile.file_sha256.slice(0, 12)}… ({activeProfile.file_bytes} B)
              </p>
            </div>

            <div>
              <p className="text-xs uppercase text-slate-500">Tổng COD dự kiến</p>
              <p className="mt-1 text-xl font-bold text-slate-900">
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
              <p className="text-xs uppercase text-slate-500">Tổng vấn đề phát hiện</p>
              <p className="mt-1 text-xl font-bold text-slate-900">{activeProfile.issue_count}</p>
              {activeCid ? <CorrelationId value={activeCid} /> : null}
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
            <div className="mt-3 overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <th className="py-2 pr-3">Trường chuẩn</th>
                    <th className="py-2 pr-3">Có cột</th>
                    <th className="py-2 pr-3">Đã điền</th>
                    <th className="py-2 pr-3">Thiếu</th>
                    <th className="py-2 pr-3">Sai định dạng</th>
                    <th className="py-2 text-right">Tỷ lệ đầy đủ</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeProfile.fields.map((metric) => {
                    const pct = Math.round((metric.filled / activeProfile.row_count) * 100);
                    return (
                      <tr key={metric.field}>
                        <td className="py-2 pr-3 font-mono text-xs font-medium text-slate-900">
                          {metric.field}
                        </td>
                        <td className="py-2 pr-3 text-xs text-slate-700">
                          {metric.column_present ? 'Có' : 'Không'}
                        </td>
                        <td className="py-2 pr-3 text-slate-800">{metric.filled}</td>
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
                    Dòng {issue.row} · <span className="font-mono">{issue.field}</span> ·{' '}
                    <span className="font-mono font-semibold">{issue.code}</span> ({issue.severity})
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function SourceOrderImportsPanel() {
  return (
    <SessionScreen
      title="Nhập và đánh giá tệp đơn hàng nguồn"
      intro="Kiểm tra độ đầy đủ từng trường chuẩn, tổng COD dự kiến theo số nguyên VND và lưu phiên bản CSV đơn hàng nguồn cho đối soát."
    >
      {(token, onSessionInvalid) => (
        <SourceOrderImportsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
