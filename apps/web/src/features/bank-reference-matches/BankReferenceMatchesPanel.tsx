'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  FileSearch,
  Landmark,
  Link2,
  LockKeyhole,
  PowerOff,
  Search,
  Unlink2,
} from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { AccountChoiceField, StatementChoice, useStatementChoices } from './StatementChoice';
import { LinkRows, MatchResults, TechnicalReference } from './MatchResults';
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
  const statements = useStatementChoices(token, onSessionInvalid);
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
  const fieldProps = (id: FieldId, errorId: string) => ({
    id,
    'aria-invalid': invalidField === id ? (true as const) : undefined,
    'aria-describedby': invalidField === id ? errorId : undefined,
  });
  function markInvalid(id: FieldId) {
    setInvalidField(id);
    document.getElementById(id)?.focus();
  }
  const [serverError, setServerError] = useState<{
    action: 'run' | 'list';
    message: string;
    correlationId: string | null;
  } | null>(null);

  async function handleRunMatch() {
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
    setRunResult(null);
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
          setRunError('Không tìm thấy bản nhập sao kê ngân hàng trong phạm vi cửa hàng.');
          return;
        }
        if (res.kind === 'conflict') {
          setRunError(
            res.code === 'IMPORT_NOT_STAGED'
              ? 'Sao kê đang bị chặn. Hãy kiểm tra lỗi ở bản nhập trước khi ghép lại.'
              : 'Xung đột đồng thời khi lưu liên kết. Vui lòng thử lại.'
          );
          return;
        }
        setServerError({
          action: 'run',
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
      const accErr = validateUuidInput(carrierAccountId, 'mã tài khoản hãng');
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
    setLinksData(null);
    setUnlinkingId(null);
    setUnlinkResult(null);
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
              : 'Không tìm thấy tài khoản hãng hoặc tài khoản nằm ngoài phạm vi cấp quyền.'
          );
          return;
        }
        setServerError({
          action: 'list',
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
            'Chỉ chủ cửa hàng hoặc nhân viên tài chính có quyền phê duyệt mới được hủy liên kết.'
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

  function clearLookup() {
    setLinksData(null);
    setListError(null);
    setUnlinkingId(null);
    setUnlinkResult(null);
    setInvalidField(null);
    setServerError(null);
  }
  const related = NAV_LINKS.map((link) => (
    <Link key={link.href} href={link.href} className="btn-secondary">
      {link.label}
      <ArrowUpRight size={14} aria-hidden="true" />
    </Link>
  ));
  if (capabilityOff || forbiddenCid !== undefined) {
    return (
      <EmptyState
        testId={capabilityOff ? 'state-capability-off' : 'state-forbidden'}
        icon={capabilityOff ? PowerOff : LockKeyhole}
        title={capabilityOff ? 'Tính năng đang tắt' : 'Bạn chưa có quyền ghép tham chiếu'}
        description={
          capabilityOff
            ? capabilityOffMessage(capabilityOff.capability)
            : 'Liên hệ chủ cửa hàng để được cấp quyền phân bổ tiền ngân hàng.'
        }
        action={<div className="flex flex-wrap justify-center gap-2">{related}</div>}
      >
        <TechnicalReference value={capabilityOff?.correlationId ?? forbiddenCid ?? null} />
      </EmptyState>
    );
  }

  const lookupBusy = loadingLinks || submittingUnlink;
  const noStatements = statements.state === 'ok' && statements.choices.length === 0;
  const selectedLink = linksData?.items.find((link) => link.id === unlinkingId);
  const lookupField = selectorMode === 'import' ? 'bnk01-list-import-id' : 'bnk01-account-id';
  return (
    <>
      <SectionCard
        title="Ghép giao dịch từ sao kê"
        icon={Link2}
        description="Chỉ ghép khi tham chiếu chuyển khoản khớp từng ký tự với một mã đợt duy nhất."
        actions={noStatements ? undefined : related[0]}
      >
        {noStatements ? (
          <EmptyState
            variant="plain"
            icon={Landmark}
            title="Chưa có sao kê để ghép"
            description="Nhập sao kê ngân hàng để đối chiếu các giao dịch tiền vào."
            action={related[0]}
          />
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRunMatch();
            }}
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <StatementChoice
              {...fieldProps('bnk01-run-import-id', 'bnk01-run-error')}
              source={statements}
              label="Sao kê cần ghép"
              disabled={running}
              value={runImportId}
              onChange={(value) => {
                setRunImportId(value);
                setRunError(null);
                setInvalidField(null);
                setRunResult(null);
                setServerError(null);
              }}
            />
            <button type="submit" disabled={running} className="btn-primary">
              <Link2 aria-hidden="true" size={16} />
              {running ? 'Đang ghép…' : 'Chạy ghép tham chiếu chính xác'}
            </button>
          </form>
        )}
        {runError && (
          <p id="bnk01-run-error" role="alert" className="mt-2 text-sm text-(--status-risk-text)">
            {runError}
          </p>
        )}
      </SectionCard>
      {serverError && (
        <EmptyState
          icon={AlertTriangle}
          title="Chưa thể hoàn tất yêu cầu"
          description={serverError.message}
          action={
            <button
              type="button"
              className="btn-secondary"
              disabled={running || lookupBusy}
              onClick={() =>
                void (serverError.action === 'run' ? handleRunMatch() : executeListLinks())
              }
            >
              Thử lại
            </button>
          }
        >
          <TechnicalReference value={serverError.correlationId} />
        </EmptyState>
      )}
      {runResult && (
        <>
          <p className="sr-only" role="status">
            Đã ghép xong. Có {runResult.data.eligible_count} dòng hợp lệ.
          </p>
          <MatchResults
            run={runResult.data}
            correlationId={runResult.correlationId}
            onChoose={() => document.getElementById('bnk01-run-import-id')?.focus()}
          />
        </>
      )}
      <SectionCard
        title="Tra cứu liên kết"
        icon={FileSearch}
        description="Xem các giao dịch đã ghép theo sao kê hoặc theo đợt đối soát."
        actions={related[1]}
        flush
      >
        <form onSubmit={handleListSubmit} className="section-card-body space-y-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Tra cứu theo">
            {(['import', 'batch'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                disabled={lookupBusy}
                aria-pressed={selectorMode === mode}
                className="btn-secondary aria-pressed:bg-(--primary-subtle) aria-pressed:text-(--primary)"
                onClick={() => {
                  if (mode !== selectorMode) {
                    setSelectorMode(mode);
                    clearLookup();
                  }
                }}
              >
                {mode === 'import' ? 'Theo sao kê' : 'Theo đợt đối soát'}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            {selectorMode === 'import' ? (
              <StatementChoice
                {...fieldProps('bnk01-list-import-id', 'bnk01-list-error')}
                source={statements}
                disabled={lookupBusy}
                label="Sao kê cần tra cứu"
                value={listImportId}
                onChange={(value) => {
                  setListImportId(value);
                  clearLookup();
                }}
              />
            ) : (
              <>
                <AccountChoiceField
                  {...fieldProps('bnk01-account-id', 'bnk01-list-error')}
                  token={token}
                  onSessionInvalid={onSessionInvalid}
                  label="Tài khoản hãng"
                  disabled={lookupBusy}
                  value={carrierAccountId}
                  onChange={(value) => {
                    setCarrierAccountId(value);
                    clearLookup();
                  }}
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <label htmlFor="bnk01-batch-ref" className="block text-sm font-medium">
                    Mã đợt đối soát
                  </label>
                  <input
                    {...fieldProps('bnk01-batch-ref', 'bnk01-list-error')}
                    className="modern-input w-full rounded-lg px-3 py-2 font-mono"
                    disabled={lookupBusy}
                    value={batchRef}
                    onChange={(e) => {
                      setBatchRef(e.target.value);
                      clearLookup();
                    }}
                  />
                </div>
              </>
            )}
            <button type="submit" disabled={lookupBusy} className="btn-secondary">
              <Search aria-hidden="true" size={16} />
              {loadingLinks ? 'Đang tra cứu…' : 'Tra cứu liên kết'}
            </button>
          </div>
          {listError && (
            <p id="bnk01-list-error" role="alert" className="text-sm text-(--status-risk-text)">
              {listError}
            </p>
          )}
        </form>
        {unlinkResult && (
          <div className="section-card-body text-sm text-(--status-ok-text)">
            <p role="status" className="flex items-start gap-2">
              <Check aria-hidden="true" size={16} />
              <span className="min-w-0 break-words">
                Đã hủy liên kết giao dịch {unlinkResult.data.transaction_id} khỏi đợt{' '}
                {unlinkResult.data.batch_ref}. {REASON_LABELS[unlinkResult.data.reason_code]}.
              </span>
            </p>
            <TechnicalReference value={unlinkResult.correlationId} />
          </div>
        )}
        {linksData && (
          <>
            {linksData.items.length ? (
              <LinkRows
                links={linksData.items}
                disabled={lookupBusy}
                onUnlink={(id) => {
                  setUnlinkingId(id);
                  setUnlinkError(null);
                  setUnlinkNote('');
                  setReasonCode('WRONG_BATCH');
                }}
              />
            ) : (
              <EmptyState
                variant="plain"
                icon={FileSearch}
                title="Chưa có liên kết"
                description="Không tìm thấy giao dịch đã ghép trong phạm vi tra cứu."
                action={
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => document.getElementById(lookupField)?.focus()}
                  >
                    Đổi điều kiện tra cứu
                  </button>
                }
              />
            )}
            {linksData.hasMore && (
              <p className="px-4 py-2 text-meta">
                Danh sách giới hạn ở 200 liên kết đầu tiên. Tra cứu theo đợt để thu hẹp kết quả.
              </p>
            )}
            <div className="px-4 pb-3">
              <TechnicalReference value={linksData.correlationId} />
            </div>
          </>
        )}
        {selectedLink && (
          <form
            onSubmit={handleUnlinkSubmit}
            className="section-card-body space-y-3 border-t border-(--border-card)"
          >
            <h3 className="console-card-title truncate" title={selectedLink.transaction_id}>
              Hủy liên kết giao dịch{' '}
              <span className="font-mono">{selectedLink.transaction_id}</span>
            </h3>
            <p className="text-sm text-(--text-secondary)">
              Đợt <span className="font-mono break-all">{selectedLink.batch_ref}</span>. Sau khi
              hủy, giao dịch sẽ không được tự động ghép lại.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="bnk01-unlink-reason" className="block text-sm font-medium">
                  Lý do hủy
                </label>
                <select
                  id="bnk01-unlink-reason"
                  className="modern-input mt-1 w-full rounded-lg px-3 py-2"
                  value={reasonCode}
                  disabled={submittingUnlink}
                  onChange={(e) => setReasonCode(e.target.value as BankUnlinkReasonCode)}
                >
                  {UNLINK_REASON_CODES.map((code) => (
                    <option key={code} value={code}>
                      {REASON_LABELS[code]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="bnk01-unlink-note" className="block text-sm font-medium">
                  Ghi chú bắt buộc (1–500 ký tự)
                </label>
                <input
                  id="bnk01-unlink-note"
                  className="modern-input mt-1 w-full rounded-lg px-3 py-2"
                  value={unlinkNote}
                  disabled={submittingUnlink}
                  onChange={(e) => setUnlinkNote(e.target.value)}
                />
              </div>
            </div>
            {unlinkError && (
              <p role="alert" className="text-sm text-(--status-risk-text)">
                {unlinkError}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="btn-danger" disabled={submittingUnlink}>
                <Unlink2 aria-hidden="true" size={16} />
                {submittingUnlink ? 'Đang hủy…' : 'Xác nhận hủy liên kết'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={submittingUnlink}
                onClick={() => setUnlinkingId(null)}
              >
                Đóng
              </button>
            </div>
          </form>
        )}
      </SectionCard>
    </>
  );
}

export function BankReferenceMatchesPanel() {
  return (
    <SessionScreen
      title="Ghép tham chiếu ngân hàng"
      intro="Đối chiếu tiền vào với đợt thanh toán của hãng và kiểm tra các liên kết đã ghép."
      headerIcon={Landmark}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <BankReferenceMatchesWorkspace
          key={token}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
