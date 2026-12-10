'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FileClock, FileInput, Landmark, RotateCw } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar, type FilterField } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { FilePicker } from '@/components/ui/FilePicker';
import { bankIssueLabels, bankLineLabels, bankStatusLabels } from '@/lib/labels/bank-statements';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { ImportTable, IssueLabel, LineTable } from './BankStatementTables';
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
    return 'Dữ liệu chưa hợp lệ. Hãy kiểm tra tệp theo mẫu sao kê hoặc điều chỉnh bộ lọc.';
  }
  if (kind === 'network') {
    return 'Không thể kết nối tới máy chủ. Vui lòng thử lại.';
  }
  return 'Đã xảy ra lỗi hệ thống khi xử lý sao kê ngân hàng.';
}

type LineFilters = {
  status: BankLineStatusFilter;
  direction: BankLineDirectionFilter;
  issueCode: string;
};
const unfiltered: LineFilters = { status: '', direction: '', issueCode: '' };

function RelatedLinks() {
  return (
    <div className="flex flex-wrap gap-2">
      {PAGE_LINKS.map((link) => (
        <Link key={link.href} className="btn-secondary" href={link.href}>
          {link.label}
        </Link>
      ))}
    </div>
  );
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
  const [historyStatus, setHistoryStatus] = useState('');
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<ScreenError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Upload form state
  const [fileName, setFileName] = useState('');
  const [csvContent, setCsvContent] = useState('');
  const [uploading, setUploading] = useState(false);
  const latestFile = useRef<File | null>(null);
  const [readingFile, setReadingFile] = useState(false);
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
  const [filters, setFilters] = useState<LineFilters>(unfiltered);
  const [customIssue, setCustomIssue] = useState(false);
  const [customValue, setCustomValue] = useState('');
  const [appliedFilters, setAppliedFilters] = useState<LineFilters>(unfiltered);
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
    setFilters(unfiltered);
    setCustomIssue(false);
    setCustomValue('');
    setAppliedFilters(unfiltered);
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
                ? 'Không tìm thấy bản nhập sao kê trong cửa hàng này.'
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
    if (readingFile || uploading) return;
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

  function applyFilters(next: LineFilters) {
    if (!selectedImportId) return;
    setFilters(next);
    setFilterError(null);
    void loadLines(selectedImportId, { ...next, cursor: null, append: false });
  }

  function clearFilters() {
    setCustomIssue(false);
    setCustomValue('');
    applyFilters(unfiltered);
  }

  function changeFilter(id: string, value: string) {
    if (id === 'issueCode' || id === 'custom') {
      const other = id === 'issueCode' && value === 'other';
      setCustomIssue(other || id === 'custom');
      const code = other ? '' : value.trim();
      setCustomValue(id === 'custom' ? value : '');
      const error = validateIssueCodeFilter(code);
      if (error) {
        setFilterError(error);
        return;
      }
      if (other && !filters.issueCode) return;
      applyFilters({ ...filters, issueCode: code });
    } else {
      applyFilters({ ...filters, [id]: value });
    }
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

  function refreshHistory() {
    setListError(null);
    setListLoading(true);
    setReloadNonce((nonce) => nonce + 1);
  }

  if (listError?.kind === 'forbidden') {
    return (
      <EmptyState
        kind="forbidden"
        testId="state-forbidden"
        title="Bạn chưa có quyền nhập sao kê"
        description="Tài khoản chưa được cấp quyền nhập hoặc chốt sao kê ngân hàng."
        details={listError.correlationId}
        action={<RelatedLinks />}
      />
    );
  }

  if (listError?.kind === 'capability_off') {
    return (
      <div className="space-y-2">
        <CapabilityOffPanel capability={listError.capability} links={PAGE_LINKS} />
        <CorrelationId disclosure value={listError.correlationId} />
      </div>
    );
  }

  if (listError?.kind === 'error') {
    return (
      <EmptyState
        kind="error"
        title="Không thể tải danh sách sao kê ngân hàng"
        description={listError.message}
        details={listError.correlationId}
        action={
          <button type="button" className="btn-secondary" onClick={refreshHistory}>
            Thử lại
          </button>
        }
      />
    );
  }

  const visibleImports = historyStatus
    ? imports.filter((item) => item.status === historyStatus)
    : imports;
  const hasLineFilters = Object.values(appliedFilters).some(Boolean);
  const lineFields: FilterField[] = selectedImport
    ? [
        {
          id: 'status',
          label: 'Trạng thái dòng',
          kind: 'segments',
          value: filters.status,
          appliedValue: appliedFilters.status,
          options: [
            { value: '', label: 'Tất cả', count: selectedImport.line_count },
            {
              value: 'VALID',
              label: bankLineLabels.VALID,
              count:
                selectedImport.line_count -
                selectedImport.warning_line_count -
                selectedImport.error_line_count,
            },
            {
              value: 'WARNING',
              label: bankLineLabels.WARNING,
              count: selectedImport.warning_line_count,
            },
            { value: 'ERROR', label: bankLineLabels.ERROR, count: selectedImport.error_line_count },
          ],
        },
        {
          id: 'direction',
          label: 'Chiều giao dịch',
          kind: 'select',
          value: filters.direction,
          appliedValue: appliedFilters.direction,
          options: [
            { value: 'CREDIT', label: bankLineLabels.CREDIT },
            { value: 'DEBIT', label: bankLineLabels.DEBIT },
          ],
        },
        {
          id: 'issueCode',
          label: 'Loại vấn đề',
          kind: 'select',
          value: customIssue ? 'other' : filters.issueCode,
          appliedValue: customIssue ? '' : appliedFilters.issueCode,
          options: [
            ...Object.entries(bankIssueLabels).map(([value, label]) => ({ value, label })),
            { value: 'other', label: 'Vấn đề khác' },
          ],
        },
      ]
    : [];
  if (customIssue)
    lineFields.push({
      id: 'custom',
      label: 'Mã vấn đề khác',
      kind: 'text',
      value: customValue,
      appliedValue: appliedFilters.issueCode,
      error: filterError ?? undefined,
      mono: true,
      enterOnly: true,
    });

  return (
    <div className="console-stack">
      <SectionCard
        title="Tải lên tệp sao kê ngân hàng"
        icon={FileInput}
        description="Tên đối tác tiền vào được che. Tên đối tác tiền ra và mô tả giao dịch chỉ nằm trong tệp gốc."
        actions={
          <a
            className="btn-secondary"
            download="mau-sao-ke.csv"
            href="data:text/csv;charset=utf-8,transaction_id,posted_at,amount_vnd,direction%0D%0A"
          >
            Tải mẫu sao kê CSV
          </a>
        }
      >
        <form onSubmit={handleUpload} className="space-y-4">
          <FilePicker
            dropHint="Kéo tệp sao kê CSV vào đây hoặc chọn tệp từ máy."
            label="Chọn tệp CSV từ máy"
            accept=".csv,text/csv"
            disabled={uploading}
            onSelect={async (file) => {
              latestFile.current = file;
              setUploadErrorField(null);
              setUploadNotice(null);
              setReadingFile(true);
              setFileName(file.name);
              setCsvContent('');
              try {
                const content = await file.text();
                if (latestFile.current === file) setCsvContent(content);
              } catch {
                if (latestFile.current === file)
                  setUploadNotice({
                    tone: 'error',
                    message: 'Không đọc được tệp sao kê. Hãy chọn lại tệp hoặc dán nội dung CSV.',
                    correlationId: null,
                  });
              } finally {
                if (latestFile.current === file) setReadingFile(false);
              }
            }}
          />
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="bank-file-name" className="block text-sm font-medium">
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
                className="modern-input mt-1 w-full px-3 py-2"
              />
            </div>
            <div>
              <label htmlFor="bank-csv-content" className="block text-sm font-medium">
                Nội dung CSV
              </label>
              <p id="bank-csv-hint" className="text-meta text-(--text-muted)">
                Bạn cũng có thể dán nội dung theo mẫu sao kê.
              </p>
              <textarea
                ref={csvContentRef}
                aria-describedby="bank-csv-hint"
                {...uploadInvalidProps('csvContent')}
                id="bank-csv-content"
                rows={2}
                value={csvContent}
                onChange={(e) => {
                  latestFile.current = null;
                  setReadingFile(false);
                  setCsvContent(e.target.value);
                  clearUploadMark('csvContent');
                }}
                className="modern-input mt-1 w-full px-3 py-2 font-mono text-sm"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={uploading || readingFile} className="btn-primary">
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
                ? 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
                : uploadNotice.tone === 'info'
                  ? 'border-(--status-info-border) bg-(--status-info-bg) text-(--status-info-text)'
                  : 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
            }`}
          >
            <p className="font-medium">{uploadNotice.message}</p>
            {uploadNotice.correlationId ? (
              <div className="mt-1">
                <CorrelationId disclosure value={uploadNotice.correlationId} />
              </div>
            ) : null}
          </div>
        ) : null}
      </SectionCard>

      <SectionCard
        title="Lịch sử phiên bản sao kê"
        icon={FileClock}
        description="Lọc các phiên bản đã tải và mở một bản nhập để kiểm tra giao dịch."
        actions={
          <button type="button" className="btn-secondary" onClick={refreshHistory}>
            <RotateCw size={16} aria-hidden="true" />
            Làm mới
          </button>
        }
      >
        <div className="space-y-4">
          {imports.length > 0 && (
            <FilterBar
              label="Lọc lịch sử nhập"
              idPrefix="bank-history"
              fields={[
                {
                  id: 'status',
                  label: 'Trạng thái bản nhập',
                  kind: 'segments',
                  value: historyStatus,
                  options: [
                    { value: '', label: 'Tất cả', count: imports.length },
                    ...Object.entries(bankStatusLabels).map(([value, label]) => ({
                      value,
                      label,
                      count: imports.filter((item) => item.status === value).length,
                    })),
                  ],
                },
              ]}
              onChange={(_, value) => setHistoryStatus(value)}
              onClear={() => setHistoryStatus('')}
            />
          )}
          {listLoading ? (
            <p role="status">Đang tải danh sách sao kê...</p>
          ) : imports.length === 0 ? (
            <EmptyState
              variant="plain"
              title="Chưa có bản nhập sao kê ngân hàng nào."
              description="Chọn tệp hoặc dán nội dung CSV để nhập sao kê đầu tiên."
              action={
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => fileNameRef.current?.focus()}
                >
                  Nhập sao kê đầu tiên
                </button>
              }
            />
          ) : visibleImports.length === 0 ? (
            <EmptyState
              variant="plain"
              kind="filtered"
              description="Chọn trạng thái khác để xem các phiên bản đã tải."
              action={
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setHistoryStatus('')}
                >
                  Xem tất cả phiên bản
                </button>
              }
            />
          ) : (
            <ImportTable
              items={visibleImports}
              selectedId={selectedImportId}
              onOpen={openImportDetail}
            />
          )}
          {nextImportsCursor && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => void loadImports(nextImportsCursor, true)}
            >
              Tải thêm phiên bản
            </button>
          )}
        </div>
      </SectionCard>

      {selectedImportId ? (
        <SectionCard
          title={
            selectedImport
              ? `Chi tiết phiên bản #${selectedImport.revision} — ${selectedImport.file_name}`
              : 'Chi tiết bản nhập sao kê'
          }
          className="wrap-anywhere"
          description="Kiểm tra các dòng và vấn đề trước khi chốt giao dịch."
          actions={
            selectedImport && (
              <button
                type="button"
                className="btn-secondary"
                disabled={promotingId !== null || selectedImport.status !== 'STAGED'}
                onClick={() => void handlePromote()}
              >
                {promotingId === selectedImport.id
                  ? 'Đang chốt giao dịch...'
                  : 'Chốt sang giao dịch ngân hàng'}
              </button>
            )
          }
        >
          <div className="space-y-4">
            {detailLoading ? (
              <p role="status" className="text-sm text-(--text-secondary)">
                Đang tải chi tiết bản nhập...
              </p>
            ) : null}

            {detailError ? (
              <EmptyState
                variant="plain"
                kind="error"
                title="Chưa tải được dữ liệu bản nhập"
                description={detailError.message}
                details={detailError.correlationId}
                action={
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      selectedImport
                        ? applyFilters(filters)
                        : void openImportDetail(selectedImportId)
                    }
                  >
                    Thử lại
                  </button>
                }
              />
            ) : null}

            {promotionResult ? (
              <div
                role="status"
                className="rounded-lg border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm text-(--status-ok-text)"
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
                    <CorrelationId disclosure value={promotionResult.correlationId} />
                  </div>
                ) : null}
              </div>
            ) : null}

            {promotionError ? (
              <div
                role="alert"
                className="rounded-lg border border-(--status-risk-border) bg-(--status-risk-bg) p-3 text-sm text-(--status-risk-text)"
              >
                <p className="font-medium">{promotionError.message}</p>
                {promotionError.correlationId ? (
                  <CorrelationId disclosure value={promotionError.correlationId} />
                ) : null}
              </div>
            ) : null}

            {selectedImport && selectedImport.issues.length > 0 ? (
              <div className="rounded-lg border border-(--status-warn-border) bg-(--status-warn-bg) p-4">
                <h3 className="text-sm font-semibold text-(--status-warn-text)">
                  Vấn đề kiểm tra ({selectedImport.issues.length}
                  {selectedImport.issues_truncated ? ', đã cắt bớt' : ''})
                </h3>
                <ul className="mt-2 space-y-1 text-xs text-(--status-warn-text)">
                  {selectedImport.issues.map((issue, idx) => (
                    <li key={`${issue.row_number}-${issue.field}-${issue.code}-${idx}`}>
                      Dòng {issue.row_number} · <IssueLabel kind="field" value={issue.field} /> ·{' '}
                      <IssueLabel kind="code" value={issue.code} /> (
                      {bankLineLabels[issue.severity]})
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {selectedImport ? (
              <div className="space-y-4">
                <FilterBar
                  key={selectedImport.id}
                  label="Lọc dòng sao kê"
                  idPrefix="bank-lines"
                  fields={lineFields}
                  onChange={changeFilter}
                  onClear={clearFilters}
                />
                {linesLoading ? (
                  <p role="status" className="text-sm text-(--text-secondary)">
                    Đang tải dòng giao dịch...
                  </p>
                ) : detailError ? null : lines.length === 0 ? (
                  <EmptyState
                    variant="plain"
                    kind={hasLineFilters ? 'filtered' : 'first-use'}
                    title={
                      hasLineFilters
                        ? 'Không có dòng sao kê phù hợp'
                        : 'Bản nhập chưa có dòng giao dịch'
                    }
                    description={
                      hasLineFilters
                        ? 'Xóa bộ lọc để xem toàn bộ giao dịch trong bản nhập.'
                        : 'Kiểm tra nội dung tệp CSV trước khi nhập lại.'
                    }
                    action={
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={hasLineFilters ? clearFilters : () => fileNameRef.current?.focus()}
                      >
                        {hasLineFilters ? 'Xem tất cả dòng' : 'Nhập sao kê'}
                      </button>
                    }
                  />
                ) : (
                  <LineTable items={lines} />
                )}

                {nextLinesCursor && !detailError ? (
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
                      className="btn-secondary"
                    >
                      Tải thêm dòng
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {selectedImport && (
              <details className="text-meta text-(--text-muted)">
                <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
                <p>
                  Mã kiểm tra tệp: <code className="break-all">{selectedImport.file_sha256}</code>
                </p>
              </details>
            )}
          </div>
        </SectionCard>
      ) : null}
      <nav aria-label="Tác vụ đối soát liên quan">
        <RelatedLinks />
      </nav>
    </div>
  );
}

export function BankStatementsPanel() {
  return (
    <SessionScreen
      headerIcon={Landmark}
      discloseReference
      title="Nhập và chốt sao kê ngân hàng"
      intro="Nhập sao kê CSV, kiểm tra các dòng giao dịch và chốt bản nhập hợp lệ."
    >
      {(token, onSessionInvalid) => (
        <BankStatementsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
