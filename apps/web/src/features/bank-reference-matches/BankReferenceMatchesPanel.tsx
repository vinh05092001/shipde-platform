'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  type BankExactMatchRun,
  type BankReferenceMatchLink,
  type BankReferenceUnlink,
  type BankUnlinkReasonCode,
  buildUnlinkInput,
  listBankReferenceMatches,
  runBankExactMatch,
  UNLINK_REASON_CODES,
  unlinkBankReferenceMatch,
  validateBatchRef,
  validateUuidInput,
} from './bank-reference-matches-api';
import {
  CapabilityOffPanel,
  capabilityOffMessage,
  type CapabilityOff,
} from '@/features/shop-entitlements/capability-off';

const NAV_LINKS = [
  { href: '/reconciliation/bank-statements', label: 'Nhập sao kê ngân hàng' },
  { href: '/reconciliation/bank-allocations', label: 'Phân bổ tiền ngân hàng' },
];

const REASON_LABELS: Record<BankUnlinkReasonCode, string> = {
  WRONG_BATCH: 'Liên kết nhầm đợt đối soát',
  WRONG_REFERENCE: 'Tham chiếu chuyển khoản sai',
  DUPLICATE: 'Bản ghi trùng lặp',
  OTHER: 'Lý do khác',
};

type FieldId =
  | 'bnk01-run-import-id'
  | 'bnk01-list-import-id'
  | 'bnk01-account-id'
  | 'bnk01-batch-ref';

function BankReferenceMatchesWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  // Run exact-reference match state
  const [runImportId, setRunImportId] = useState('');
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<{
    data: BankExactMatchRun;
    correlationId: string | null;
  } | null>(null);

  // List links state
  const [selectorMode, setSelectorMode] = useState<'import' | 'batch'>('import');
  const [listImportId, setListImportId] = useState('');
  const [carrierAccountId, setCarrierAccountId] = useState('');
  const [batchRef, setBatchRef] = useState('');
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [linksData, setLinksData] = useState<{
    items: BankReferenceMatchLink[];
    hasMore: boolean;
    correlationId: string | null;
  } | null>(null);

  // Unlink inline form state
  const [unlinkingId, setUnlinkingId] = useState<string | null>(null);
  const [reasonCode, setReasonCode] = useState<BankUnlinkReasonCode>('WRONG_BATCH');
  const [unlinkNote, setUnlinkNote] = useState('');
  const [submittingUnlink, setSubmittingUnlink] = useState(false);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  const [unlinkResult, setUnlinkResult] = useState<{
    data: BankReferenceUnlink;
    correlationId: string | null;
  } | null>(null);

  const [forbiddenCid, setForbiddenCid] = useState<string | null | undefined>(undefined);
  const [capabilityOff, setCapabilityOff] = useState<{
    capability: CapabilityOff;
    correlationId: string | null;
  } | null>(null);
  // Input id of the field a rejected submit is about (aria-invalid + focus target).
  const [invalidField, setInvalidField] = useState<FieldId | null>(null);
  const fieldRefs: Record<FieldId, React.RefObject<HTMLInputElement | null>> = {
    'bnk01-run-import-id': useRef<HTMLInputElement>(null),
    'bnk01-list-import-id': useRef<HTMLInputElement>(null),
    'bnk01-account-id': useRef<HTMLInputElement>(null),
    'bnk01-batch-ref': useRef<HTMLInputElement>(null),
  };
  const fieldProps = (id: FieldId, errorId: string) => ({
    id,
    ref: fieldRefs[id],
    'aria-invalid': invalidField === id ? (true as const) : undefined,
    'aria-describedby': invalidField === id ? errorId : undefined,
  });
  function markInvalid(id: FieldId) {
    setInvalidField(id);
    fieldRefs[id].current?.focus();
  }
  const [serverError, setServerError] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);

  async function handleRunMatch(event: React.FormEvent) {
    event.preventDefault();
    const err = validateUuidInput(runImportId, 'mã bản nhập sao kê ngân hàng');
    if (err) {
      setRunError(err);
      markInvalid('bnk01-run-import-id');
      return;
    }
    setInvalidField(null);
    const session = beginLedgerSession(token);
    setRunError(null);
    setServerError(null);
    setRunning(true);
    try {
      const res = await runBankExactMatch(token, runImportId);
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
        if (res.kind === 'capability_off') {
          setCapabilityOff({ capability: res.capability, correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'not_found') {
          setRunError('Không tìm thấy bản nhập sao kê ngân hàng trong phạm vi shop.');
          return;
        }
        if (res.kind === 'conflict') {
          setRunError(
            res.code === 'IMPORT_NOT_STAGED'
              ? 'Bản nhập sao kê đang bị chặn (BLOCKED), không thể chạy ghép tham chiếu tự động.'
              : 'Xung đột đồng thời khi lưu liên kết. Vui lòng thử lại.'
          );
          return;
        }
        setServerError({
          message: 'Không thể chạy đối khớp tham chiếu chính xác. Vui lòng thử lại.',
          correlationId: res.correlationId,
        });
        return;
      }
      setRunResult({ data: res.data, correlationId: res.correlationId });
    } finally {
      if (isCurrentSession(session)) setRunning(false);
    }
  }

  async function executeListLinks() {
    if (selectorMode === 'import') {
      const err = validateUuidInput(listImportId, 'mã bản nhập sao kê');
      if (err) {
        setListError(err);
        markInvalid('bnk01-list-import-id');
        return;
      }
    } else {
      const accErr = validateUuidInput(carrierAccountId, 'mã tài khoản HVC');
      if (accErr) {
        setListError(accErr);
        markInvalid('bnk01-account-id');
        return;
      }
      const refErr = validateBatchRef(batchRef);
      if (refErr) {
        setListError(refErr);
        markInvalid('bnk01-batch-ref');
        return;
      }
    }
    setInvalidField(null);

    const session = beginLedgerSession(token);
    setListError(null);
    setServerError(null);
    setLoadingLinks(true);
    try {
      const res = await listBankReferenceMatches(
        token,
        selectorMode === 'import'
          ? { mode: 'import', importId: listImportId }
          : { mode: 'batch', carrierAccountId, batchRef }
      );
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
        if (res.kind === 'capability_off') {
          setCapabilityOff({ capability: res.capability, correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'not_found') {
          setLinksData(null);
          setListError(
            selectorMode === 'import'
              ? 'Không tìm thấy bản nhập sao kê ngân hàng.'
              : 'Không tìm thấy tài khoản HVC hoặc tài khoản nằm ngoài phạm vi cấp quyền.'
          );
          return;
        }
        setServerError({
          message: 'Không thể tải danh sách liên kết tham chiếu ngân hàng.',
          correlationId: res.correlationId,
        });
        return;
      }
      setLinksData({
        items: res.data.items,
        hasMore: res.data.has_more,
        correlationId: res.correlationId,
      });
    } finally {
      if (isCurrentSession(session)) setLoadingLinks(false);
    }
  }

  function handleListSubmit(event: React.FormEvent) {
    event.preventDefault();
    void executeListLinks();
  }

  async function handleUnlinkSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!unlinkingId) return;
    const built = buildUnlinkInput(reasonCode, unlinkNote);
    if (!built.ok) {
      setUnlinkError(built.message);
      return;
    }

    const session = beginLedgerSession(token);
    setUnlinkError(null);
    setSubmittingUnlink(true);
    try {
      const res = await unlinkBankReferenceMatch(token, unlinkingId, built.value);
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'capability_off') {
          setUnlinkError(capabilityOffMessage(res.capability));
          return;
        }
        if (res.kind === 'forbidden') {
          setUnlinkError(
            'Chỉ Chủ shop hoặc Tài chính có quyền phê duyệt (reconciliation:approve_rate_policy) mới được hủy liên kết.'
          );
          return;
        }
        if (res.kind === 'conflict') {
          setUnlinkError(
            res.code === 'MATCH_UNLINKED'
              ? 'Liên kết này đã được hủy trước đó với lý do khác.'
              : 'Xung đột đồng thời khi hủy liên kết. Vui lòng thử lại.'
          );
          return;
        }
        setUnlinkError('Không thể hủy liên kết tham chiếu. Vui lòng kiểm tra lại và thử lại.');
        return;
      }
      setUnlinkResult({ data: res.data, correlationId: res.correlationId });
      setLinksData((prev) =>
        prev ? { ...prev, items: prev.items.filter((item) => item.id !== unlinkingId) } : null
      );
      setUnlinkingId(null);
      setUnlinkNote('');
    } finally {
      if (isCurrentSession(session)) setSubmittingUnlink(false);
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
        message="Tài khoản chưa được cấp quyền phân bổ tiền ngân hàng (reconciliation:allocate_bank_receipt)."
        correlationId={forbiddenCid}
        links={NAV_LINKS}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          BR-BNK-01: Chỉ tự động ghép khi nội dung chuyển khoản khớp <strong>từng ký tự</strong> với
          duy nhất 1 mã đợt đối soát trong shop. Liên kết bị hủy bởi Tài chính sẽ giữ trạng thái{' '}
          <span className="font-mono">UNLINKED</span> và không bao giờ tự ghép lại.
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

      {serverError ? (
        <ErrorPanel
          title="Lỗi hệ thống đối khớp tham chiếu ngân hàng"
          error={serverError}
          onRetry={() => setServerError(null)}
        />
      ) : null}

      {/* Section 1: Run exact-reference match */}
      <section
        aria-labelledby="bnk01-run-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="bnk01-run-heading" className="text-base font-semibold text-slate-900">
          1. Chạy ghép tham chiếu chính xác trên bản nhập sao kê STAGED
        </h2>
        <form onSubmit={handleRunMatch} className="flex flex-wrap items-end gap-3">
          <div className="flex-1">
            <label
              htmlFor="bnk01-run-import-id"
              className="block text-sm font-medium text-slate-700"
            >
              Mã bản nhập sao kê ngân hàng (UUID)
            </label>
            <input
              {...fieldProps('bnk01-run-import-id', 'bnk01-run-error')}
              type="text"
              placeholder="11111111-1111-4111-8111-111111111111"
              value={runImportId}
              onChange={(e) => {
                setRunImportId(e.target.value);
                if (invalidField === 'bnk01-run-import-id') setInvalidField(null);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={running}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {running ? 'Đang ghép tham chiếu...' : 'Chạy ghép tham chiếu chính xác'}
          </button>
        </form>

        {runError ? (
          <p id="bnk01-run-error" role="alert" className="text-sm font-medium text-rose-700">
            {runError}
          </p>
        ) : null}

        {runResult ? (
          <div
            role="status"
            className="space-y-4 rounded-lg border border-emerald-200 bg-emerald-50/40 p-4"
          >
            <dl className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 text-sm">
              <div className="rounded-md bg-white p-2.5 shadow-2xs">
                <dt className="text-xs text-slate-500">Hợp lệ</dt>
                <dd className="font-bold text-slate-900">{runResult.data.eligible_count}</dd>
              </div>
              <div className="rounded-md bg-white p-2.5 shadow-2xs">
                <dt className="text-xs text-emerald-700">Mới ghép</dt>
                <dd className="font-bold text-emerald-900">{runResult.data.matched_count}</dd>
              </div>
              <div className="rounded-md bg-white p-2.5 shadow-2xs">
                <dt className="text-xs text-slate-500">Đã ghép trước</dt>
                <dd className="font-bold text-slate-900">{runResult.data.already_matched_count}</dd>
              </div>
              <div className="rounded-md bg-white p-2.5 shadow-2xs">
                <dt className="text-xs text-amber-700">Đã hủy liên kết</dt>
                <dd className="font-bold text-amber-900">{runResult.data.unlinked_count}</dd>
              </div>
              <div className="rounded-md bg-white p-2.5 shadow-2xs">
                <dt className="text-xs text-rose-700">Mơ hồ (≥2 đợt)</dt>
                <dd className="font-bold text-rose-900">{runResult.data.ambiguous_count}</dd>
              </div>
              <div className="rounded-md bg-white p-2.5 shadow-2xs">
                <dt className="text-xs text-slate-500">Chưa khớp</dt>
                <dd className="font-bold text-slate-900">{runResult.data.no_match_count}</dd>
              </div>
            </dl>

            {runResult.data.outcomes.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 uppercase text-slate-500">
                      <th className="py-1.5 pr-3">Dòng</th>
                      <th className="py-1.5 pr-3">Mã giao dịch</th>
                      <th className="py-1.5 pr-3">Kết quả</th>
                      <th className="py-1.5">Đợt đối soát khớp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {runResult.data.outcomes.map((o) => (
                      <tr key={`${o.row_number}-${o.transaction_id}`}>
                        <td className="py-1.5 pr-3 font-mono">{o.row_number}</td>
                        <td className="py-1.5 pr-3 font-mono font-medium">{o.transaction_id}</td>
                        <td className="py-1.5 pr-3 font-semibold">{o.outcome}</td>
                        <td className="py-1.5 font-mono">{o.batch ? o.batch.batch_ref : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            {runResult.correlationId ? <CorrelationId value={runResult.correlationId} /> : null}
          </div>
        ) : null}
      </section>

      {/* Section 2: List & Unlink */}
      <section
        aria-labelledby="bnk01-list-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="bnk01-list-heading" className="text-base font-semibold text-slate-900">
            2. Tra cứu liên kết tham chiếu & hủy liên kết sai
          </h2>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setSelectorMode('import')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                selectorMode === 'import'
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-300 text-slate-700'
              }`}
            >
              Theo bản nhập sao kê
            </button>
            <button
              type="button"
              onClick={() => setSelectorMode('batch')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                selectorMode === 'batch'
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-300 text-slate-700'
              }`}
            >
              Theo đợt đối soát (Batch)
            </button>
          </div>
        </div>

        <form onSubmit={handleListSubmit} className="grid gap-3 md:grid-cols-3">
          {selectorMode === 'import' ? (
            <div className="md:col-span-2">
              <label
                htmlFor="bnk01-list-import-id"
                className="block text-xs font-medium text-slate-700"
              >
                Mã bản nhập sao kê (import_id)
              </label>
              <input
                {...fieldProps('bnk01-list-import-id', 'bnk01-list-error')}
                type="text"
                placeholder="11111111-1111-4111-8111-111111111111"
                value={listImportId}
                onChange={(e) => {
                  setListImportId(e.target.value);
                  if (invalidField === 'bnk01-list-import-id') setInvalidField(null);
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>
          ) : (
            <>
              <div>
                <label
                  htmlFor="bnk01-account-id"
                  className="block text-xs font-medium text-slate-700"
                >
                  Mã tài khoản HVC (UUID)
                </label>
                <input
                  {...fieldProps('bnk01-account-id', 'bnk01-list-error')}
                  type="text"
                  value={carrierAccountId}
                  onChange={(e) => {
                    setCarrierAccountId(e.target.value);
                    if (invalidField === 'bnk01-account-id') setInvalidField(null);
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                />
              </div>
              <div>
                <label
                  htmlFor="bnk01-batch-ref"
                  className="block text-xs font-medium text-slate-700"
                >
                  Mã đợt đối soát (batch_ref)
                </label>
                <input
                  {...fieldProps('bnk01-batch-ref', 'bnk01-list-error')}
                  type="text"
                  placeholder="GHN-BATCH-01"
                  value={batchRef}
                  onChange={(e) => {
                    setBatchRef(e.target.value);
                    if (invalidField === 'bnk01-batch-ref') setInvalidField(null);
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
                />
              </div>
            </>
          )}
          <div className="flex items-end">
            <button
              type="submit"
              disabled={loadingLinks}
              className="w-full rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {loadingLinks ? 'Đang tải...' : 'Tải danh sách liên kết'}
            </button>
          </div>
        </form>

        {listError ? (
          <p id="bnk01-list-error" role="alert" className="text-sm font-medium text-rose-700">
            {listError}
          </p>
        ) : null}

        {unlinkResult ? (
          <div
            role="status"
            className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950"
          >
            <p className="font-semibold">
              Đã hủy liên kết giao dịch {unlinkResult.data.transaction_id} khỏi đợt{' '}
              {unlinkResult.data.batch_ref} ({unlinkResult.data.reason_code}).
            </p>
            {unlinkResult.correlationId ? (
              <CorrelationId value={unlinkResult.correlationId} />
            ) : null}
          </div>
        ) : null}

        {linksData ? (
          linksData.items.length === 0 ? (
            <p className="text-sm text-slate-600">
              Không có liên kết tham chiếu nào trong phạm vi của bạn.
            </p>
          ) : (
            <div className="space-y-3">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <th className="py-2 pr-3">Dòng</th>
                      <th className="py-2 pr-3">Mã giao dịch</th>
                      <th className="py-2 pr-3">Mã đợt (batch_ref)</th>
                      <th className="py-2 pr-3">Loại ghép</th>
                      <th className="py-2">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {linksData.items.map((link) => (
                      <tr key={link.id}>
                        <td className="py-2 pr-3 font-mono text-xs">{link.row_number}</td>
                        <td className="py-2 pr-3 font-mono text-xs font-medium text-slate-900">
                          {link.transaction_id}
                        </td>
                        <td className="py-2 pr-3 font-mono text-xs text-slate-800">
                          {link.batch_ref}
                        </td>
                        <td className="py-2 pr-3 text-xs font-semibold text-blue-800">
                          {link.match_kind}
                        </td>
                        <td className="py-2">
                          <button
                            type="button"
                            onClick={() => {
                              setUnlinkingId(link.id);
                              setUnlinkError(null);
                            }}
                            className="rounded-md border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
                          >
                            Hủy liên kết
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {linksData.hasMore ? (
                <p className="text-xs text-slate-500">
                  Hiển thị tối đa 200 liên kết đầu tiên; hãy lọc theo từng đợt cụ thể để xem đầy đủ.
                </p>
              ) : null}
              {linksData.correlationId ? <CorrelationId value={linksData.correlationId} /> : null}
            </div>
          )
        ) : null}

        {unlinkingId ? (
          <form
            onSubmit={handleUnlinkSubmit}
            className="rounded-lg border border-rose-200 bg-rose-50/60 p-4 space-y-3"
          >
            <h3 className="text-sm font-semibold text-rose-950">
              Xác nhận hủy liên kết (yêu cầu quyền phê duyệt Tài chính)
            </h3>
            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label
                  htmlFor="bnk01-unlink-reason"
                  className="block text-xs font-medium text-slate-700"
                >
                  Mã lý do
                </label>
                <select
                  id="bnk01-unlink-reason"
                  value={reasonCode}
                  onChange={(e) => setReasonCode(e.target.value as BankUnlinkReasonCode)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                >
                  {UNLINK_REASON_CODES.map((code) => (
                    <option key={code} value={code}>
                      {code} — {REASON_LABELS[code]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="bnk01-unlink-note"
                  className="block text-xs font-medium text-slate-700"
                >
                  Ghi chú bắt buộc (1–500 ký tự)
                </label>
                <input
                  id="bnk01-unlink-note"
                  type="text"
                  value={unlinkNote}
                  onChange={(e) => setUnlinkNote(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                />
              </div>
            </div>
            {unlinkError ? (
              <p role="alert" className="text-xs font-medium text-rose-800">
                {unlinkError}
              </p>
            ) : null}
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={submittingUnlink}
                className="rounded-md bg-rose-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {submittingUnlink ? 'Đang hủy...' : 'Xác nhận hủy liên kết'}
              </button>
              <button
                type="button"
                onClick={() => setUnlinkingId(null)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
              >
                Đóng
              </button>
            </div>
          </form>
        ) : null}
      </section>
    </div>
  );
}

export function BankReferenceMatchesPanel() {
  return (
    <SessionScreen
      title="Ghép tham chiếu chính xác tiền ngân hàng & đợt đối soát"
      intro="Chạy ghép tự động theo mã tham chiếu chính xác (BR-BNK-01), tra cứu các liên kết hiện có theo bản nhập hoặc theo đợt và hủy liên kết sai có kiểm toán."
    >
      {(token, onSessionInvalid) => (
        <BankReferenceMatchesWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
