'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { FilePicker } from '@/components/ui/FilePicker';
import {
  bankIssueLabel,
  bankIssueLabels,
  bankLineLabels,
  bankStatusLabels,
} from '@/lib/labels/bank-statements';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  type BankLineDirectionFilter,
  type BankLineStatusFilter,
  type BankStatementImport,
  type BankStatementImportSummary,
  type BankStatementLine,
  type BankStatementPromotion,
  encodeUtf8ToBase64,
  getBankStatementImport,
  listBankStatementImportLines,
  listBankStatementImports,
  promoteBankStatementImport,
  uploadBankStatementImport,
  validateBankFileName,
  validateIssueCodeFilter,
} from './bank-statements-api';
import {
  CapabilityOffPanel,
  type CapabilityOff,
} from '@/features/shop-entitlements/capability-off';

const PAGE_LINKS = [
  { href: '/reconciliation/bank-allocations', label: 'Phân bổ tiền ngân hàng' },
  { href: '/reconciliation/data-sources', label: 'Nguồn dữ liệu đối soát' },
];

type ScreenError =
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'capability_off'; capability: CapabilityOff; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

/** A role 403 locks the screen; a capability the platform switched off gets its own state. */
function deniedError(
  res:
    | { kind: 'forbidden'; correlationId: string | null }
    | { kind: 'capability_off'; capability: CapabilityOff; correlationId: string | null }
): ScreenError {
  return res.kind === 'capability_off'
    ? { kind: 'capability_off', capability: res.capability, correlationId: res.correlationId }
    : { kind: 'forbidden', correlationId: res.correlationId };
}

function describeErrorCode(code: string | null, kind: string): string {
  if (kind === 'too_large') {
    return 'Tệp sao kê vượt quá dung lượng cho phép. Vui lòng chia nhỏ tệp và tải lại.';
  }
  if (code === 'IMPORT_NOT_STAGED') {
    return 'Bản nhập đang bị chặn. Hãy sửa các dòng lỗi rồi nhập lại sao kê trước khi chốt.';
  }
  if (code === 'TRANSACTION_ALREADY_PROMOTED') {
    return 'Một hoặc nhiều mã giao dịch trong bản nhập này đã được chốt trước đó.';
  }
  if (code === 'CONFLICT') {
    return 'Xung đột đồng thời khi lưu dữ liệu. Vui lòng thử lại.';
  }
  if (code === 'INVALID_ENCODING') {
    return 'Tệp không đúng mã hóa UTF-8 hợp lệ.';
  }
  if (kind === 'validation') {
    return 'Dữ liệu tệp hoặc bộ lọc chưa đúng định dạng mẫu chuẩn v1.';
  }
  if (kind === 'network') {
    return 'Không thể kết nối tới máy chủ. Vui lòng thử lại.';
  }
  return 'Đã xảy ra lỗi hệ thống khi xử lý sao kê ngân hàng.';
}

function IssueLabel({ kind, value }: { kind: 'field' | 'code'; value: string }) {
  const { text, muted } = bankIssueLabel(kind, value);
  return muted ? <span className="text-slate-600">{text}</span> : <>{text}</>;
}

function BankStatementsWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [imports, setImports] = useState<BankStatementImportSummary[]>([]);
  const [nextImportsCursor, setNextImportsCursor] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<ScreenError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Upload form state
  const [fileName, setFileName] = useState('');
  const [csvContent, setCsvContent] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadErrorField, setUploadErrorField] = useState<'fileName' | 'csvContent' | null>(null);
  const fileNameRef = useRef<HTMLInputElement>(null);
  const csvContentRef = useRef<HTMLTextAreaElement>(null);
  const uploadInvalidProps = (field: 'fileName' | 'csvContent') =>
    uploadErrorField === field
      ? { 'aria-invalid': true as const, 'aria-describedby': 'bank-upload-error' }
      : {};
  const clearUploadMark = (field: 'fileName' | 'csvContent') => {
    if (uploadErrorField !== field) return;
    setUploadErrorField(null);
    setUploadNotice(null);
  };
  const [uploadNotice, setUploadNotice] = useState<{
    tone: 'success' | 'info' | 'error';
    message: string;
    correlationId: string | null;
  } | null>(null);

  // Selected import detail + lines + promotion state
  const activeSelection = useRef<{ id: string } | null>(null);
  const latestLineRequest = useRef(0);
  const [selectedImportId, setSelectedImportId] = useState<string | null>(null);
  const [selectedImport, setSelectedImport] = useState<BankStatementImport | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);

  const [lines, setLines] = useState<BankStatementLine[]>([]);
  const [nextLinesCursor, setNextLinesCursor] = useState<string | null>(null);
  const [linesLoading, setLinesLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState<BankLineStatusFilter>('');
  const [directionFilter, setDirectionFilter] = useState<BankLineDirectionFilter>('');
  const [issueCodeFilter, setIssueCodeFilter] = useState('');
  const [customIssue, setCustomIssue] = useState(false);
  const [appliedFilters, setAppliedFilters] = useState<{
    status: BankLineStatusFilter;
    direction: BankLineDirectionFilter;
    issueCode: string;
  }>({ status: '', direction: '', issueCode: '' });
  const [filterError, setFilterError] = useState<string | null>(null);

  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [promotionResult, setPromotionResult] = useState<{
    data: BankStatementPromotion;
    replayed: boolean;
    correlationId: string | null;
  } | null>(null);
  const [promotionError, setPromotionError] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);

  const fetchImportsPage = useCallback(
    async (cursor: string | null, append: boolean, signal?: AbortSignal) => {
      const session = beginLedgerSession(token);
      try {
        const res = await listBankStatementImports(token, { limit: 20, cursor }, signal);
        if (!isCurrentSession(session)) return;
        if (!res.ok) {
          if (res.kind === 'unauthorized') {
            onSessionInvalid(session, res.correlationId);
            return;
          }
          if (res.kind === 'forbidden' || res.kind === 'capability_off') {
            setListError(deniedError(res));
          } else {
            setListError({
              kind: 'error',
              message: describeErrorCode(res.kind === 'not_found' ? null : res.code, res.kind),
              correlationId: res.correlationId,
            });
          }
          return;
        }
        setImports((prev) => (append ? [...prev, ...res.data.items] : res.data.items));
        setNextImportsCursor(res.data.next_cursor);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        setListError({
          kind: 'error',
          message: 'Không thể tải danh sách sao kê ngân hàng.',
          correlationId: null,
        });
      } finally {
        if (isCurrentSession(session)) setListLoading(false);
      }
    },
    [onSessionInvalid, token]
  );

  const loadImports = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (!append) {
        setListLoading(true);
        setListError(null);
      }
      await fetchImportsPage(cursor, append);
    },
    [fetchImportsPage]
  );

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    void listBankStatementImports(token, { limit: 20, cursor: null }, controller.signal)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        if (!res.ok) {
          if (res.kind === 'unauthorized') {
            onSessionInvalid(session, res.correlationId);
            return;
          }
          if (res.kind === 'forbidden' || res.kind === 'capability_off') {
            setListError(deniedError(res));
          } else {
            setListError({
              kind: 'error',
              message: describeErrorCode(res.kind === 'not_found' ? null : res.code, res.kind),
              correlationId: res.correlationId,
            });
          }
          return;
        }
        setImports(res.data.items);
        setNextImportsCursor(res.data.next_cursor);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        setListError({
          kind: 'error',
          message: 'Không thể tải danh sách sao kê ngân hàng.',
          correlationId: null,
        });
      })
      .finally(() => {
        if (isCurrentSession(session)) setListLoading(false);
      });
    return () => controller.abort();
  }, [onSessionInvalid, reloadNonce, token]);

  const selectImport = useCallback((id: string, detail: BankStatementImport | null) => {
    // A new visit to the same ID also supersedes reads from the previous visit.
    const selection = { id };
    activeSelection.current = selection;
    setSelectedImportId(id);
    setSelectedImport(detail);
    setDetailLoading(detail === null);
    setDetailError(null);
    setLines([]);
    setNextLinesCursor(null);
    setLinesLoading(false);
    setPromotionResult(null);
    setPromotionError(null);
    setStatusFilter('');
    setDirectionFilter('');
    setIssueCodeFilter('');
    setCustomIssue(false);
    setAppliedFilters({ status: '', direction: '', issueCode: '' });
    setFilterError(null);
    return selection;
  }, []);

  const loadLines = useCallback(
    async (
      importId: string,
      opts: {
        status: BankLineStatusFilter;
        direction: BankLineDirectionFilter;
        issueCode: string;
        cursor: string | null;
        append: boolean;
      }
    ) => {
      const selection = activeSelection.current;
      if (selection?.id !== importId) return;
      const request = ++latestLineRequest.current;
      const isLatest = () =>
        activeSelection.current === selection && latestLineRequest.current === request;
      const session = beginLedgerSession(token);
      setLinesLoading(true);
      try {
        const res = await listBankStatementImportLines(token, importId, {
          status: opts.status,
          direction: opts.direction,
          issue_code: opts.issueCode,
          limit: 50,
          cursor: opts.cursor,
        });
        if (!isCurrentSession(session)) return;
        if (!res.ok && res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (!res.ok && (res.kind === 'forbidden' || res.kind === 'capability_off')) {
          setListError(deniedError(res));
          return;
        }
        if (!isLatest()) return;
        if (!res.ok) {
          setDetailError({
            message:
              res.kind === 'not_found'
                ? 'Không tìm thấy bản nhập sao kê yêu cầu.'
                : describeErrorCode(res.code, res.kind),
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.data.import_id !== importId) {
          setDetailError({
            message: 'Các dòng trả về không thuộc bản nhập đã chọn. Vui lòng mở lại chi tiết.',
            correlationId: res.correlationId,
          });
          return;
        }
        setDetailError(null);
        setLines((prev) => (opts.append ? [...prev, ...res.data.items] : res.data.items));
        if (!opts.append) {
          setAppliedFilters({
            status: opts.status,
            direction: opts.direction,
            issueCode: opts.issueCode,
          });
        }
        setNextLinesCursor(res.data.next_cursor);
      } finally {
        if (isCurrentSession(session) && isLatest()) setLinesLoading(false);
      }
    },
    [onSessionInvalid, token]
  );

  const openImportDetail = useCallback(
    async (importId: string) => {
      const session = beginLedgerSession(token);
      const selection = selectImport(importId, null);
      try {
        const res = await getBankStatementImport(token, importId);
        if (!isCurrentSession(session)) return;
        if (!res.ok && res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (!res.ok && (res.kind === 'forbidden' || res.kind === 'capability_off')) {
          setListError(deniedError(res));
          return;
        }
        if (activeSelection.current !== selection) return;
        if (!res.ok) {
          setDetailError({
            message:
              res.kind === 'not_found'
                ? 'Không tìm thấy bản nhập sao kê trong phạm vi shop.'
                : describeErrorCode(res.code, res.kind),
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.data.id !== importId) {
          setDetailError({
            message: 'Chi tiết trả về không thuộc bản nhập đã chọn. Vui lòng mở lại chi tiết.',
            correlationId: res.correlationId,
          });
          return;
        }
        setSelectedImport(res.data);
        await loadLines(importId, {
          status: '',
          direction: '',
          issueCode: '',
          cursor: null,
          append: false,
        });
      } finally {
        if (isCurrentSession(session) && activeSelection.current === selection)
          setDetailLoading(false);
      }
    },
    [loadLines, onSessionInvalid, selectImport, token]
  );

  async function handleUpload(event: React.FormEvent) {
    event.preventDefault();
    const nameError = validateBankFileName(fileName);
    if (nameError) {
      setUploadNotice({ tone: 'error', message: nameError, correlationId: null });
      setUploadErrorField('fileName');
      fileNameRef.current?.focus();
      return;
    }
    if (!csvContent.trim()) {
      setUploadNotice({
        tone: 'error',
        message: 'Nội dung CSV sao kê không được để trống.',
        correlationId: null,
      });
      setUploadErrorField('csvContent');
      csvContentRef.current?.focus();
      return;
    }
    setUploadErrorField(null);

    const session = beginLedgerSession(token);
    const selectionAtUpload = activeSelection.current;
    setUploading(true);
    setUploadNotice(null);
    try {
      const res = await uploadBankStatementImport(token, {
        file_name: fileName.trim(),
        content_base64: encodeUtf8ToBase64(csvContent),
      });
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden' || res.kind === 'capability_off') {
          setListError(deniedError(res));
          return;
        }
        setUploadNotice({
          tone: 'error',
          message: describeErrorCode(res.kind === 'not_found' ? null : res.code, res.kind),
          correlationId: res.correlationId,
        });
        return;
      }

      const duplicateFile = res.status === 200;
      const created = res.data;
      setUploadNotice({
        tone: created.status === 'BLOCKED' ? 'error' : duplicateFile ? 'info' : 'success',
        message: duplicateFile
          ? `Tệp này đã được nhập ở phiên bản #${created.revision} (${bankStatusLabels[created.status]}).`
          : created.status === 'STAGED'
            ? `Đã kiểm tra phiên bản #${created.revision}. Có ${created.candidate_line_count} khoản tiền vào có thể đối soát và ${created.duplicate_line_count} dòng trùng.`
            : `Phiên bản #${created.revision} bị chặn do có ${created.error_line_count} dòng lỗi.`,
        correlationId: res.correlationId,
      });
      if (activeSelection.current === selectionAtUpload) {
        selectImport(created.id, created);
        await Promise.all([
          loadImports(null, false),
          loadLines(created.id, {
            status: '',
            direction: '',
            issueCode: '',
            cursor: null,
            append: false,
          }),
        ]);
      } else {
        await loadImports(null, false);
      }
    } finally {
      if (isCurrentSession(session)) setUploading(false);
    }
  }

  async function handleFilterSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedImportId) return;
    const codeErr = validateIssueCodeFilter(issueCodeFilter);
    if (codeErr) {
      setFilterError(codeErr);
      return;
    }
    setFilterError(null);
    await loadLines(selectedImportId, {
      status: statusFilter,
      direction: directionFilter,
      issueCode: issueCodeFilter,
      cursor: null,
      append: false,
    });
  }

  async function handlePromote() {
    const selection = activeSelection.current;
    if (
      !selection ||
      selection.id !== selectedImportId ||
      selectedImport?.id !== selection.id ||
      selectedImport.status !== 'STAGED' ||
      promotingId !== null
    )
      return;
    const session = beginLedgerSession(token);
    setPromotingId(selection.id);
    setPromotionResult(null);
    setPromotionError(null);
    try {
      const res = await promoteBankStatementImport(token, selection.id);
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden' || res.kind === 'capability_off') {
          setListError(deniedError(res));
          return;
        }
        if (activeSelection.current !== selection) return;
        setPromotionError({
          message:
            res.kind === 'not_found'
              ? 'Không tìm thấy bản nhập sao kê để chốt.'
              : describeErrorCode(res.code, res.kind),
          correlationId: res.correlationId,
        });
        return;
      }
      if (activeSelection.current !== selection) return;
      if (res.data.import_id !== selection.id) {
        setPromotionError({
          message:
            'Chưa xác định được kết quả chốt của bản nhập đã chọn. Vui lòng kiểm tra lại phiên bản.',
          correlationId: res.correlationId,
        });
        return;
      }
      setPromotionResult({
        data: res.data,
        replayed: res.status === 200,
        correlationId: res.correlationId,
      });
    } finally {
      if (isCurrentSession(session)) setPromotingId(null);
    }
  }

  if (listError?.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Tài khoản chưa được cấp quyền nhập hoặc chốt sao kê ngân hàng."
        correlationId={listError.correlationId}
        links={PAGE_LINKS}
      />
    );
  }

  if (listError?.kind === 'capability_off') {
    return (
      <CapabilityOffPanel
        capability={listError.capability}
        correlationId={listError.correlationId}
        links={PAGE_LINKS}
      />
    );
  }

  if (listError?.kind === 'error') {
    return (
      <ErrorPanel
        title="Không thể tải danh sách sao kê ngân hàng"
        error={{ message: listError.message, correlationId: listError.correlationId }}
        onRetry={() => setReloadNonce((n) => n + 1)}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Tên đối tác tiền vào được che tự động, tiền ra và mô tả tự do không rời tệp gốc riêng tư.
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          {PAGE_LINKS.map((link) => (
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

      {/* Upload CSV form */}
      <section
        aria-labelledby="bank-upload-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <h2 id="bank-upload-heading" className="text-base font-semibold text-slate-900">
          Tải lên tệp sao kê ngân hàng
        </h2>
        <form onSubmit={handleUpload} className="mt-4 space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="bank-file-name" className="block text-sm font-medium text-slate-700">
                Tên tệp CSV
              </label>
              <input
                ref={fileNameRef}
                {...uploadInvalidProps('fileName')}
                id="bank-file-name"
                type="text"
                placeholder="Ví dụ: sao-ke.csv"
                value={fileName}
                onChange={(e) => {
                  setFileName(e.target.value);
                  clearUploadMark('fileName');
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <FilePicker
                label="Chọn tệp CSV từ máy"
                accept=".csv,text/csv"
                disabled={uploading}
                onSelect={async (file) => {
                  setFileName(file.name);
                  setCsvContent(await file.text());
                  setUploadErrorField(null);
                }}
              />
            </div>
          </div>

          <div>
            <label htmlFor="bank-csv-content" className="block text-sm font-medium text-slate-700">
              Nội dung CSV
            </label>
            <p className="text-xs text-slate-600">
              Chọn tệp hoặc dán nội dung theo{' '}
              <a
                className="underline"
                download="mau-sao-ke.csv"
                href="data:text/csv;charset=utf-8,transaction_id,posted_at,amount_vnd,direction%0D%0A"
              >
                mẫu sao kê CSV
              </a>
              . Giữ nguyên tên cột trong mẫu.
            </p>
            <textarea
              ref={csvContentRef}
              {...uploadInvalidProps('csvContent')}
              id="bank-csv-content"
              rows={4}
              value={csvContent}
              onChange={(e) => {
                setCsvContent(e.target.value);
                clearUploadMark('csvContent');
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={uploading}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {uploading ? 'Đang kiểm tra và nạp...' : 'Nạp sao kê ngân hàng'}
            </button>
          </div>
        </form>

        {uploadNotice ? (
          <div
            id="bank-upload-error"
            role={uploadNotice.tone === 'error' ? 'alert' : 'status'}
            className={`mt-4 rounded-lg border p-3 text-sm ${
              uploadNotice.tone === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-900'
                : uploadNotice.tone === 'info'
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-900'
            }`}
          >
            <p className="font-medium">{uploadNotice.message}</p>
            {uploadNotice.correlationId ? (
              <div className="mt-1">
                <CorrelationId value={uploadNotice.correlationId} />
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Imports history table */}
      <section
        aria-labelledby="bank-history-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="bank-history-heading" className="text-base font-semibold text-slate-900">
            Lịch sử phiên bản sao kê
          </h2>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Làm mới
          </button>
        </div>

        {listLoading ? (
          <p className="mt-4 text-sm text-slate-600">Đang tải danh sách sao kê...</p>
        ) : imports.length === 0 ? (
          <p className="mt-4 text-sm text-slate-600">Chưa có bản nhập sao kê ngân hàng nào.</p>
        ) : (
          <div
            role="region"
            aria-label="Lịch sử nhập sao kê ngân hàng"
            tabIndex={0}
            className="mt-4 overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
          >
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Phiên bản</th>
                  <th className="py-2 pr-3">Tệp</th>
                  <th className="py-2 pr-3">Trạng thái</th>
                  <th className="py-2 pr-3">Tổng dòng</th>
                  <th className="py-2 pr-3">Khoản tiền vào có thể đối soát</th>
                  <th className="py-2 pr-3">Trùng / Lỗi</th>
                  <th className="py-2 pr-3">Mã kiểm tra tệp</th>
                  <th className="py-2">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {imports.map((item) => (
                  <tr
                    key={item.id}
                    className={selectedImportId === item.id ? 'bg-blue-50/50' : undefined}
                  >
                    <td className="py-2.5 pr-3 font-medium text-slate-900">#{item.revision}</td>
                    <td className="py-2.5 pr-3 text-slate-800">{item.file_name}</td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${
                          item.status === 'STAGED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {bankStatusLabels[item.status]}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 text-slate-700">{item.line_count}</td>
                    <td className="py-2.5 pr-3 font-medium text-slate-900">
                      {item.candidate_line_count}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-700">
                      {item.duplicate_line_count} trùng / {item.error_line_count} lỗi
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-600">
                      {item.file_sha256.slice(0, 12)}…
                    </td>
                    <td className="py-2.5">
                      <button
                        type="button"
                        aria-current={selectedImportId === item.id ? 'true' : undefined}
                        onClick={() => void openImportDetail(item.id)}
                        className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100"
                      >
                        Xem chi tiết
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {nextImportsCursor ? (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => void loadImports(nextImportsCursor, true)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Tải thêm phiên bản
            </button>
          </div>
        ) : null}
      </section>

      {/* Selected import detail + lines + promote */}
      {selectedImportId ? (
        <section
          aria-labelledby="bank-detail-heading"
          className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="bank-detail-heading" className="text-base font-semibold text-slate-900">
              {selectedImport
                ? `Chi tiết phiên bản #${selectedImport.revision} — ${selectedImport.file_name}`
                : 'Chi tiết bản nhập sao kê'}
            </h2>
            {selectedImport ? (
              <button
                type="button"
                disabled={promotingId !== null || selectedImport.status !== 'STAGED'}
                onClick={() => void handlePromote()}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                {promotingId === selectedImport.id
                  ? 'Đang chốt giao dịch...'
                  : 'Chốt sang giao dịch ngân hàng'}
              </button>
            ) : null}
          </div>

          {detailLoading ? (
            <p role="status" className="text-sm text-slate-600">
              Đang tải chi tiết bản nhập...
            </p>
          ) : null}

          {detailError ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900"
            >
              <p className="font-medium">{detailError.message}</p>
              {detailError.correlationId ? (
                <CorrelationId value={detailError.correlationId} />
              ) : null}
            </div>
          ) : null}

          {promotionResult ? (
            <div
              role="status"
              className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950"
            >
              <p className="font-semibold">
                {promotionResult.replayed
                  ? `Phiên bản #${promotionResult.data.revision} đã được chốt trước đó (không ghi trùng).`
                  : `Đã chốt phiên bản #${promotionResult.data.revision} thành ${promotionResult.data.transaction_count} giao dịch ngân hàng.`}
              </p>
              <p className="mt-1 text-xs">
                Tiền vào: {promotionResult.data.credit_transaction_count} · Tiền ra:{' '}
                {promotionResult.data.debit_transaction_count} · Dòng trùng bỏ qua:{' '}
                {promotionResult.data.duplicate_line_count}
              </p>
              {promotionResult.correlationId ? (
                <div className="mt-1">
                  <CorrelationId value={promotionResult.correlationId} />
                </div>
              ) : null}
            </div>
          ) : null}

          {promotionError ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900"
            >
              <p className="font-medium">{promotionError.message}</p>
              {promotionError.correlationId ? (
                <CorrelationId value={promotionError.correlationId} />
              ) : null}
            </div>
          ) : null}

          {selectedImport && selectedImport.issues.length > 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
              <h3 className="text-sm font-semibold text-amber-950">
                Vấn đề kiểm tra ({selectedImport.issues.length}
                {selectedImport.issues_truncated ? ', đã cắt bớt' : ''})
              </h3>
              <ul className="mt-2 space-y-1 text-xs text-amber-950">
                {selectedImport.issues.map((issue, idx) => (
                  <li key={`${issue.row_number}-${issue.field}-${issue.code}-${idx}`}>
                    Dòng {issue.row_number} · <IssueLabel kind="field" value={issue.field} /> ·{' '}
                    <IssueLabel kind="code" value={issue.code} /> ({bankLineLabels[issue.severity]})
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {selectedImport ? (
            <div className="space-y-4">
              <form
                onSubmit={handleFilterSubmit}
                className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 md:grid-cols-4"
              >
                <div>
                  <label
                    htmlFor="bank-line-status"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Trạng thái dòng
                  </label>
                  <select
                    id="bank-line-status"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as BankLineStatusFilter)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                  >
                    <option value="">Tất cả</option>
                    <option value="VALID">{bankLineLabels.VALID}</option>
                    <option value="WARNING">{bankLineLabels.WARNING}</option>
                    <option value="ERROR">{bankLineLabels.ERROR}</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="bank-line-direction"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Chiều giao dịch
                  </label>
                  <select
                    id="bank-line-direction"
                    value={directionFilter}
                    onChange={(e) => setDirectionFilter(e.target.value as BankLineDirectionFilter)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                  >
                    <option value="">Tất cả</option>
                    <option value="CREDIT">{bankLineLabels.CREDIT}</option>
                    <option value="DEBIT">{bankLineLabels.DEBIT}</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="bank-line-issue-code"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Loại vấn đề
                  </label>
                  <select
                    id="bank-line-issue-code"
                    value={customIssue ? 'other' : issueCodeFilter}
                    onChange={(e) => {
                      const other = e.target.value === 'other';
                      setCustomIssue(other);
                      setIssueCodeFilter(other ? '' : e.target.value);
                      setFilterError(null);
                    }}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                  >
                    <option value="">Tất cả</option>
                    {Object.entries(bankIssueLabels).map(([code, label]) => (
                      <option key={code} value={code}>
                        {label}
                      </option>
                    ))}
                    <option value="other">Vấn đề khác</option>
                  </select>
                  {customIssue && (
                    <label className="mt-1 block text-xs font-medium text-slate-700">
                      Mã vấn đề khác
                      <input
                        value={issueCodeFilter}
                        onChange={(e) => setIssueCodeFilter(e.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                      />
                    </label>
                  )}
                </div>

                <div className="flex items-end">
                  <button
                    type="submit"
                    disabled={linesLoading}
                    className="w-full rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    Lọc dòng sao kê
                  </button>
                </div>
              </form>

              {filterError ? (
                <p role="alert" className="text-xs font-medium text-rose-700">
                  {filterError}
                </p>
              ) : null}

              {linesLoading ? (
                <p className="text-sm text-slate-600">Đang tải dòng giao dịch...</p>
              ) : lines.length === 0 ? (
                <p className="text-sm text-slate-600">
                  Không có dòng sao kê phù hợp bộ lọc hiện tại.
                </p>
              ) : (
                <div
                  role="region"
                  aria-label="Các dòng sao kê ngân hàng"
                  tabIndex={0}
                  className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--border-focus)"
                >
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                        <th className="py-2 pr-3">Dòng</th>
                        <th className="py-2 pr-3">Trạng thái</th>
                        <th className="py-2 pr-3">Mã giao dịch</th>
                        <th className="py-2 pr-3">Chiều</th>
                        <th className="py-2 pr-3">Số tiền</th>
                        <th className="py-2 pr-3">Tham chiếu</th>
                        <th className="py-2 pr-3">Đối tác (đã che)</th>
                        <th className="py-2">Vấn đề</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {lines.map((line) => (
                        <tr key={line.row_number}>
                          <td className="py-2 pr-3 font-mono text-xs text-slate-700">
                            {line.row_number}
                          </td>
                          <td className="py-2 pr-3">
                            <span
                              className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${
                                line.status === 'VALID'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : line.status === 'WARNING'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {bankLineLabels[line.status]}
                            </span>
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs text-slate-900">
                            {line.transaction_id ?? '—'}
                          </td>
                          <td className="py-2 pr-3 text-xs font-medium text-slate-800">
                            {line.direction ? bankLineLabels[line.direction] : '—'}
                          </td>
                          <td className="py-2 pr-3 font-medium text-slate-900">
                            {line.amount_vnd !== null ? formatVnd(line.amount_vnd) : '—'}
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs text-slate-700">
                            {line.transfer_reference ?? '—'}
                          </td>
                          <td className="py-2 pr-3 text-xs text-slate-700">
                            {line.counterparty_name_masked ?? '—'}
                          </td>
                          <td className="py-2 text-xs text-slate-700">
                            {line.issues.length === 0
                              ? 'Không có'
                              : line.issues.map((issue, index) => (
                                  <div key={`${issue.field}-${issue.code}-${index}`}>
                                    <IssueLabel kind="field" value={issue.field} />:{' '}
                                    <IssueLabel kind="code" value={issue.code} />
                                  </div>
                                ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {nextLinesCursor ? (
                <div>
                  <button
                    type="button"
                    disabled={linesLoading}
                    onClick={() =>
                      void loadLines(selectedImport.id, {
                        status: appliedFilters.status,
                        direction: appliedFilters.direction,
                        issueCode: appliedFilters.issueCode,
                        cursor: nextLinesCursor,
                        append: true,
                      })
                    }
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Tải thêm dòng
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export function BankStatementsPanel() {
  return (
    <SessionScreen
      title="Nhập và chốt sao kê ngân hàng"
      intro="Tải tệp CSV sao kê ngân hàng, kiểm tra trùng lặp và dòng lỗi, lọc các dòng đã che thông tin đối tác và chốt giao dịch hợp lệ sang sổ giao dịch ngân hàng."
    >
      {(token, onSessionInvalid) => (
        <BankStatementsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
