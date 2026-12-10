'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ClipboardCheck, FileSearch, Landmark, ListChecks, X } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { Sheet } from '@/components/ui/sheet';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  type BankMatchSuggestionCandidate,
  type BankMatchSuggestionLine,
  type BankMatchSuggestionList,
  buildDecisionPayload,
  decideBankMatchSuggestion,
  listBankMatchSuggestions,
  REJECT_REASON_CODES,
  type RejectReasonCode,
} from './bank-match-suggestions-api';
import {
  capabilityOffMessage,
  type CapabilityOff,
} from '@/features/shop-entitlements/capability-off';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: BankMatchSuggestionList; correlationId: string | null }
  | { kind: 'blocked'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'capability_off'; capability: CapabilityOff; correlationId: string | null }
  | { kind: 'not_found'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

const REJECT_REASON_LABELS: Record<RejectReasonCode, string> = {
  WRONG_BATCH: 'Sai bảng kê đối soát',
  WRONG_PAYER: 'Sai đơn vị chuyển tiền',
  NOT_A_SETTLEMENT: 'Không phải tiền đối soát hãng',
  OTHER: 'Lý do khác',
};

const COUNTERPARTY_LABELS: Record<BankMatchSuggestionCandidate['counterparty'], string> = {
  MATCH: 'Khớp viết tắt người chuyển',
  NO_MATCH: 'Không khớp tên người chuyển',
  UNKNOWN: 'Không có tên người chuyển',
};

const CARRIER_LABELS: Record<BankMatchSuggestionCandidate['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

const CONFIDENCE_LABELS = { HIGH: 'Cao', MEDIUM: 'Trung bình' } as const;
const CONFIDENCE_OPTIONS = Object.entries(CONFIDENCE_LABELS).map(([value, label]) => ({
  value,
  label,
}));
const COLUMNS = ['Hãng và bảng kê', 'Ngày bảng kê', 'Tên người chuyển', 'Độ tin cậy', 'Thao tác'];
const CELL = 'min-w-0 xl:px-3 xl:py-2';

function describeDecisionFailure(kind: string, code: string | null): string {
  if (code === 'IMPORT_NOT_STAGED') {
    return 'Bản nhập sao kê chưa sẵn sàng để xác nhận hoặc từ chối gợi ý.';
  }
  if (code === 'LINE_ALREADY_LINKED') {
    return 'Giao dịch ngân hàng này đã được liên kết với một bảng kê khác.';
  }
  if (code === 'SUGGESTION_REJECTED') {
    return 'Gợi ý này đã bị từ chối trước đó với quyết định khác.';
  }
  if (code === 'SUGGESTION_NOT_AVAILABLE') {
    return 'Bảng kê không còn khớp điều kiện gợi ý hiện tại (có thể đã cập nhật số tiền hoặc ngoài khung 14 ngày).';
  }
  if (kind === 'conflict') {
    return 'Xung đột dữ liệu đồng thời — vui lòng tải lại danh sách và thử lại.';
  }
  if (kind === 'validation') {
    return 'Dữ liệu quyết định không hợp lệ.';
  }
  if (kind === 'network') {
    return 'Mất kết nối mạng khi gửi quyết định ghép gợi ý.';
  }
  return 'Máy chủ tạm thời không ghi nhận được quyết định ghép gợi ý.';
}

function BankMatchSuggestionsWorkspace({
  importId,
  token,
  onSessionInvalid,
}: {
  importId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [reloadNonce, setReloadNonce] = useState(0);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [confidence, setConfidence] = useState('');
  const [confirmTarget, setConfirmTarget] = useState<{
    line: BankMatchSuggestionLine;
    candidate: BankMatchSuggestionCandidate;
  } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<{
    key: string;
    reasonCode: RejectReasonCode;
  } | null>(null);
  const [notice, setNotice] = useState<{
    tone: 'success' | 'error';
    message: string;
    correlationId: string | null;
  } | null>(null);

  const navLinks = [
    { href: '/reconciliation/bank-statements', label: 'Sao kê ngân hàng đã tải lên' },
    { href: '/reconciliation/bank-reference-matches', label: 'Liên kết sao kê — bảng kê' },
    { href: '/reconciliation/bank-allocations', label: 'Phân bổ tiền ngân hàng' },
  ];

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    void listBankMatchSuggestions(token, importId, controller.signal)
      .then((res) => {
        if (!isCurrentSession(session)) return;
        if (!res.ok) {
          if (res.kind === 'unauthorized') {
            onSessionInvalid(session, res.correlationId);
            return;
          }
          if (res.kind === 'forbidden') {
            setState({ kind: 'forbidden', correlationId: res.correlationId });
            return;
          }
          if (res.kind === 'capability_off') {
            setState({
              kind: 'capability_off',
              capability: res.capability,
              correlationId: res.correlationId,
            });
            return;
          }
          if (res.kind === 'not_found') {
            setState({ kind: 'not_found', correlationId: res.correlationId });
            return;
          }
          if (res.kind === 'conflict' && res.code === 'IMPORT_NOT_STAGED') {
            setState({ kind: 'blocked', correlationId: res.correlationId });
            return;
          }
          setState({
            kind: 'error',
            message:
              res.kind === 'network'
                ? 'Không thể kết nối máy chủ để tải gợi ý ghép sao kê.'
                : 'Không thể tải danh sách gợi ý ghép sao kê cho bản nhập này.',
            correlationId: res.correlationId,
          });
          return;
        }
        setState({ kind: 'ready', data: res.data, correlationId: res.correlationId });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        setState({
          kind: 'error',
          message: 'Không thể tải danh sách gợi ý ghép sao kê.',
          correlationId: null,
        });
      });
    return () => controller.abort();
  }, [importId, onSessionInvalid, reloadNonce, token]);

  async function submitDecision(
    line: BankMatchSuggestionLine,
    candidate: BankMatchSuggestionCandidate,
    decision: 'CONFIRM' | 'REJECT',
    reasonCode?: RejectReasonCode
  ) {
    if (inFlight.current) return;
    const payload = buildDecisionPayload({
      transactionId: line.transaction_id,
      carrierAccountId: candidate.carrier_account_id,
      batchRef: candidate.batch_ref,
      decision,
      reasonCode,
    });
    if ('error' in payload) {
      setNotice({ tone: 'error', message: payload.error, correlationId: null });
      return;
    }

    const session = beginLedgerSession(token);
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const res = await decideBankMatchSuggestion(
        token,
        importId,
        payload,
        candidate.carrier_statement_import_id
      );
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setState({ kind: 'forbidden', correlationId: res.correlationId });
          return;
        }
        if (res.kind === 'capability_off') {
          // The suggestions stay readable (FEAT-ADM-06 D1); only the decision is switched off.
          setConfirmTarget(null);
          setRejectTarget(null);
          setNotice({
            tone: 'error',
            message: capabilityOffMessage(res.capability),
            correlationId: res.correlationId,
          });
          return;
        }
        if (res.kind === 'unknown_outcome') {
          setConfirmTarget(null);
          setRejectTarget(null);
          setNotice({
            tone: 'error',
            message:
              'Chưa xác định quyết định đã được ghi nhận hay chưa. Kiểm tra danh sách đã tải lại trước khi chọn gợi ý.',
            correlationId: res.correlationId,
          });
          setState({ kind: 'loading' });
          setReloadNonce((n) => n + 1);
          return;
        }
        setConfirmTarget(null);
        if (res.kind === 'not_found') {
          setNotice({
            tone: 'error',
            message: 'Không tìm thấy giao dịch hoặc tài khoản hãng thuộc phạm vi của bạn.',
            correlationId: res.correlationId,
          });
          return;
        }
        setNotice({
          tone: 'error',
          message: describeDecisionFailure(res.kind, res.code),
          correlationId: res.correlationId,
        });
        return;
      }
      setConfirmTarget(null);
      setRejectTarget(null);
      setNotice({
        tone: 'success',
        message:
          res.data.decision === 'CONFIRM'
            ? `Đã xác nhận ghép dòng ${line.row_number} với bảng kê ${res.data.batch_ref}.${
                res.data.replayed ? ' Quyết định này đã được ghi nhận trước đó.' : ''
              }`
            : `Đã từ chối gợi ý bảng kê ${res.data.batch_ref} cho dòng ${line.row_number}.${
                res.data.reason_code ? ` Lý do: ${REJECT_REASON_LABELS[res.data.reason_code]}.` : ''
              }${res.data.replayed ? ' Quyết định này đã được ghi nhận trước đó.' : ''}`,
        correlationId: res.correlationId,
      });
      setState({ kind: 'loading' });
      setReloadNonce((n) => n + 1);
    } finally {
      inFlight.current = false;
      if (isCurrentSession(session)) setBusy(false);
    }
  }

  const navigation = (
    <nav aria-label="Đối soát ngân hàng" className="flex flex-wrap gap-2">
      {navLinks.map((link) => (
        <Link key={link.href} href={link.href} className="btn-secondary">
          {link.label}
          <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
      ))}
    </nav>
  );

  if (state.kind === 'loading') {
    return (
      <p role="status" className="text-sm text-(--text-secondary)">
        Đang tính gợi ý ghép sao kê…
      </p>
    );
  }

  if (state.kind === 'capability_off') {
    return (
      <EmptyState
        kind="forbidden"
        testId="state-capability-off"
        title="Tính năng đang tắt"
        description={capabilityOffMessage(state.capability)}
        action={navigation}
        details={state.correlationId}
      />
    );
  }

  if (state.kind === 'forbidden' || state.kind === 'not_found' || state.kind === 'blocked') {
    const blocked = state.kind === 'blocked';
    return (
      <EmptyState
        kind={state.kind === 'forbidden' ? 'forbidden' : 'error'}
        testId={state.kind === 'forbidden' ? 'state-forbidden' : undefined}
        title={
          state.kind === 'forbidden'
            ? 'Bạn chưa có quyền phân bổ tiền ngân hàng'
            : blocked
              ? 'Bản nhập sao kê chưa sẵn sàng'
              : 'Không tìm thấy bản nhập sao kê ngân hàng của shop.'
        }
        description={
          state.kind === 'forbidden'
            ? 'Liên hệ chủ cửa hàng để được cấp quyền.'
            : blocked
              ? 'Chưa thể tạo gợi ý ghép cho bản nhập này.'
              : undefined
        }
        action={navigation}
        details={state.correlationId}
      />
    );
  }

  if (state.kind === 'error') {
    return (
      <EmptyState
        kind="error"
        testId="state-error"
        title="Không thể tải gợi ý ghép sao kê"
        description={state.message}
        details={state.correlationId}
        action={
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              setState({ kind: 'loading' });
              setReloadNonce((n) => n + 1);
            }}
          >
            Thử lại
          </button>
        }
      />
    );
  }

  const lines = confidence
    ? state.data.lines
        .map((line) => ({
          ...line,
          candidates: line.candidates.filter((candidate) => candidate.confidence === confidence),
        }))
        .filter((line) => line.candidates.length)
    : state.data.lines;
  return (
    <div className="space-y-6">
      {navigation}
      <div className="grid gap-3 sm:grid-cols-2">
        <StatCard
          label="Dòng ghi có đủ điều kiện"
          value={state.data.eligible_line_count}
          tone={state.data.eligible_line_count > 0 ? 'info' : 'neutral'}
          icon={ListChecks}
        />
        <StatCard
          label="Dòng có bảng kê gợi ý"
          value={state.data.suggested_line_count}
          tone={state.data.suggested_line_count > 0 ? 'warn' : 'neutral'}
          icon={FileSearch}
          hint="Cần kế toán xác nhận. Không tự động ghép."
        />
      </div>

      {notice ? (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`rounded-lg border p-3 text-sm space-y-1 ${
            notice.tone === 'error'
              ? 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
              : 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
          }`}
        >
          <p className="font-medium">{notice.message}</p>
          {notice.correlationId ? <CorrelationId disclosure value={notice.correlationId} /> : null}
        </div>
      ) : null}

      {state.data.lines.length > 0 && (
        <SectionCard ariaLabel="Lọc gợi ý">
          <FilterBar
            idPrefix="bank-suggestions"
            label="Lọc gợi ý ghép"
            fields={[
              {
                id: 'confidence',
                kind: 'select',
                label: 'Độ tin cậy',
                value: confidence,
                options: CONFIDENCE_OPTIONS,
              },
            ]}
            onChange={(_id, value) => setConfidence(value)}
            onClear={() => setConfidence('')}
          />
        </SectionCard>
      )}
      {lines.length === 0 ? (
        <EmptyState
          kind={state.data.lines.length > 0 ? 'filtered' : 'all-clear'}
          title={
            state.data.lines.length > 0
              ? 'Không có gợi ý với bộ lọc này'
              : 'Không còn dòng giao dịch nào cần xác nhận gợi ý cho bản nhập sao kê này.'
          }
          action={
            state.data.lines.length > 0 ? (
              <button type="button" className="btn-secondary" onClick={() => setConfidence('')}>
                Hiện tất cả gợi ý
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-4">
          {lines.map((line) => (
            <SectionCard
              key={line.transaction_id}
              title={`Dòng ${line.row_number}`}
              description={`Ghi có lúc ${line.posted_at} · Người chuyển: ${line.counterparty_name_masked ?? 'Không có'}`}
              actions={
                <span className="block text-right font-semibold tabular-nums">
                  {formatVnd(line.amount_vnd)}
                </span>
              }
              flush
            >
              <div className="min-w-0">
                <table
                  role="table"
                  aria-label={`Gợi ý cho dòng ${line.row_number}`}
                  className="block w-full table-fixed text-left text-sm xl:table"
                >
                  <thead
                    role="rowgroup"
                    className="sr-only bg-(--bg-subtle) xl:not-sr-only xl:table-header-group"
                  >
                    <tr role="row">
                      {COLUMNS.map((label, index) => (
                        <th
                          role="columnheader"
                          key={label}
                          scope="col"
                          className={
                            index === 0 ? 'w-1/3 px-3 py-2 text-meta' : 'px-3 py-2 text-meta'
                          }
                        >
                          {label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody
                    role="rowgroup"
                    className="block divide-y divide-(--border-subtle) xl:table-row-group"
                  >
                    {line.candidates.map((cand) => {
                      const rowKey = `${line.transaction_id}:${cand.carrier_account_id}:${cand.batch_ref}`;
                      const isRejecting = rejectTarget?.key === rowKey;
                      return (
                        <tr role="row" key={rowKey} className="grid gap-2 p-3 xl:table-row">
                          <td role="cell" className={CELL}>
                            <span className="block truncate font-semibold" title={cand.batch_ref}>
                              {CARRIER_LABELS[cand.carrier_code]} · {cand.batch_ref}
                            </span>
                            {/* D18: the full account reference distinguishes otherwise identical candidates. */}
                            <span
                              className="block truncate font-mono text-meta text-(--text-muted)"
                              title={cand.carrier_account_id}
                            >
                              <span className="sr-only">Mã tài khoản: </span>
                              {cand.carrier_account_id}
                            </span>
                          </td>
                          <td role="cell" className={CELL}>
                            <span className="xl:hidden" aria-hidden="true">
                              Ngày bảng kê:{' '}
                            </span>
                            <span className="tabular-nums">{cand.batch_date}</span> (+
                            {cand.days_after_batch} ngày)
                          </td>
                          <td role="cell" className={CELL}>
                            <span
                              className="block truncate"
                              title={COUNTERPARTY_LABELS[cand.counterparty]}
                            >
                              {COUNTERPARTY_LABELS[cand.counterparty]}
                            </span>
                          </td>
                          <td role="cell" className={CELL}>
                            <span className="mr-2 xl:hidden" aria-hidden="true">
                              Độ tin cậy
                            </span>
                            <StatusBadge
                              tone={cand.confidence === 'HIGH' ? 'ok' : 'warn'}
                              label={CONFIDENCE_LABELS[cand.confidence]}
                            />
                          </td>
                          <td role="cell" className={CELL}>
                            <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmTarget({ line, candidate: cand })}
                                className="btn-secondary"
                                aria-label="Kiểm tra ghép"
                                title="Kiểm tra ghép"
                              >
                                <ClipboardCheck size={16} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  setRejectTarget(
                                    isRejecting
                                      ? null
                                      : {
                                          key: rowKey,
                                          reasonCode: 'WRONG_BATCH',
                                        }
                                  )
                                }
                                className="btn-secondary"
                                aria-label={isRejecting ? 'Đóng' : 'Từ chối'}
                                title={isRejecting ? 'Đóng' : 'Từ chối'}
                              >
                                <X size={16} aria-hidden="true" />
                              </button>
                            </div>
                            {isRejecting && rejectTarget ? (
                              <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-2">
                                <div>
                                  <label
                                    htmlFor={`bnk02-reason-${rowKey}`}
                                    className="block text-xs font-medium text-(--text-secondary)"
                                  >
                                    Lý do từ chối
                                  </label>
                                  <select
                                    id={`bnk02-reason-${rowKey}`}
                                    value={rejectTarget.reasonCode}
                                    disabled={busy}
                                    onChange={(e) =>
                                      setRejectTarget({
                                        ...rejectTarget,
                                        reasonCode: e.target.value as RejectReasonCode,
                                      })
                                    }
                                    className="modern-input mt-1 w-full"
                                  >
                                    {REJECT_REASON_CODES.map((code) => (
                                      <option key={code} value={code}>
                                        {REJECT_REASON_LABELS[code]}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    void submitDecision(
                                      line,
                                      cand,
                                      'REJECT',
                                      rejectTarget.reasonCode
                                    )
                                  }
                                  className="btn-secondary"
                                >
                                  Gửi từ chối
                                </button>
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </SectionCard>
          ))}
        </div>
      )}

      {state.correlationId ? <CorrelationId disclosure value={state.correlationId} /> : null}
      {confirmTarget ? (
        <Sheet
          open
          variant="command"
          title="Xác nhận ghép giao dịch"
          onOpenChange={(open) => {
            if (!open && !busy) setConfirmTarget(null);
          }}
        >
          <div className="space-y-4 p-4">
            <dl className="space-y-2 text-sm">
              <div>
                <dt className="text-(--text-secondary)">Giao dịch ngân hàng</dt>
                <dd className="break-all font-mono text-meta text-(--text-muted)">
                  {confirmTarget.line.transaction_id}
                </dd>
              </div>
              <div>
                <dt className="text-(--text-secondary)">Hãng và bảng kê</dt>
                <dd className="break-words font-mono">
                  {CARRIER_LABELS[confirmTarget.candidate.carrier_code]} ·{' '}
                  {confirmTarget.candidate.batch_ref}
                </dd>
              </div>
              <div>
                <dt className="text-(--text-secondary)">Mã tài khoản hãng</dt>
                <dd className="break-all font-mono text-meta text-(--text-muted)">
                  {confirmTarget.candidate.carrier_account_id}
                </dd>
              </div>
              <div>
                <dt className="text-(--text-secondary)">Số tiền ghi có</dt>
                <dd className="tabular-nums">{formatVnd(confirmTarget.line.amount_vnd)}</dd>
              </div>
            </dl>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => setConfirmTarget(null)}
              >
                Quay lại
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() =>
                  void submitDecision(confirmTarget.line, confirmTarget.candidate, 'CONFIRM')
                }
              >
                {busy ? 'Đang ghép giao dịch…' : 'Xác nhận ghép'}
              </button>
            </div>
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}

export function BankMatchSuggestionsPanel({ importId }: { importId: string }) {
  return (
    <SessionScreen
      headerIcon={Landmark}
      discloseReference
      title="Gợi ý ghép tiền ngân hàng với bảng kê đối soát"
      intro="Gợi ý dựa trên số tiền khớp chính xác, ngày ghi có trong 14 ngày sau bảng kê và tên người chuyển đã che một phần. Kế toán xác nhận hoặc từ chối từng gợi ý."
    >
      {(token, onSessionInvalid) => (
        <BankMatchSuggestionsWorkspace
          key={importId + ':' + token}
          importId={importId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
