'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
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
  CapabilityOffPanel,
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
  WRONG_BATCH: 'Sai bảng kê đối soát (WRONG_BATCH)',
  WRONG_PAYER: 'Sai đơn vị chuyển tiền (WRONG_PAYER)',
  NOT_A_SETTLEMENT: 'Không phải tiền đối soát hãng (NOT_A_SETTLEMENT)',
  OTHER: 'Lý do khác (OTHER)',
};

const COUNTERPARTY_LABELS: Record<BankMatchSuggestionCandidate['counterparty'], string> = {
  MATCH: 'Khớp viết tắt người chuyển',
  NO_MATCH: 'Không khớp tên người chuyển',
  UNKNOWN: 'Không có tên người chuyển',
};

function describeDecisionFailure(kind: string, code: string | null): string {
  if (code === 'IMPORT_NOT_STAGED') {
    return 'Tệp sao kê đang ở trạng thái BLOCKED, chưa thể xác nhận hay từ chối gợi ý.';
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
            ? `Đã xác nhận ghép giao dịch ${res.data.transaction_id} với bảng kê ${res.data.batch_ref} (loại SUGGESTED${res.data.replayed ? ', phát lại idempotent' : ''}).`
            : `Đã từ chối gợi ý bảng kê ${res.data.batch_ref} cho giao dịch ${res.data.transaction_id} (lý do ${res.data.reason_code}${res.data.replayed ? ', phát lại idempotent' : ''}).`,
        correlationId: res.correlationId,
      });
      setState({ kind: 'loading' });
      setReloadNonce((n) => n + 1);
    } finally {
      inFlight.current = false;
      if (isCurrentSession(session)) setBusy(false);
    }
  }

  if (state.kind === 'loading') {
    return <p className="text-sm text-slate-600">Đang tính gợi ý ghép sao kê — bảng kê...</p>;
  }

  if (state.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Tài khoản chưa được cấp quyền phân bổ tiền ngân hàng (reconciliation:allocate_bank_receipt)."
        correlationId={state.correlationId}
        links={navLinks}
      />
    );
  }

  if (state.kind === 'capability_off') {
    return (
      <CapabilityOffPanel
        capability={state.capability}
        correlationId={state.correlationId}
        links={navLinks}
      />
    );
  }

  if (state.kind === 'not_found') {
    return (
      <div
        role="alert"
        className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950 space-y-2"
      >
        <p className="font-semibold">Không tìm thấy bản nhập sao kê ngân hàng của shop.</p>
        {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
      </div>
    );
  }

  if (state.kind === 'blocked') {
    return (
      <div
        role="alert"
        className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950 space-y-2"
      >
        <p className="font-semibold">
          Bản nhập sao kê đang ở trạng thái BLOCKED (IMPORT_NOT_STAGED) nên chưa tạo được gợi ý
          ghép.
        </p>
        {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
      </div>
    );
  }

  if (state.kind === 'error') {
    return (
      <ErrorPanel
        title="Không thể tải gợi ý ghép sao kê"
        error={{ message: state.message, correlationId: state.correlationId }}
        onRetry={() => {
          setState({ kind: 'loading' });
          setReloadNonce((n) => n + 1);
        }}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Gợi ý dựa trên khớp số tiền VND chính xác, ngày ghi có trong vòng 0–14 ngày sau bảng kê và
          tên người chuyển che một phần. <strong>Mọi gợi ý đều bắt buộc kế toán xác nhận</strong>{' '}
          (BR-BNK-01, không tự động ghép).
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          {navLinks.map((link) => (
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

      {/* Summary metrics */}
      <dl className="grid gap-3 sm:grid-cols-3 text-sm">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <dt className="text-xs font-medium text-slate-500">Dòng tín dụng đủ điều kiện</dt>
          <dd className="mt-1 text-lg font-semibold text-slate-900">
            {state.data.eligible_line_count}
          </dd>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <dt className="text-xs font-medium text-slate-500">Dòng có bảng kê gợi ý</dt>
          <dd className="mt-1 text-lg font-semibold text-slate-900">
            {state.data.suggested_line_count}
          </dd>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 shadow-xs">
          <dt className="text-xs font-medium text-amber-900">Trạng thái xác nhận</dt>
          <dd className="mt-1 text-sm font-semibold text-amber-950">
            Bắt buộc xác nhận thủ công (SUGGESTED)
          </dd>
        </div>
      </dl>

      {notice ? (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`rounded-lg border p-3 text-sm space-y-1 ${
            notice.tone === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-900'
              : 'border-emerald-200 bg-emerald-50 text-emerald-950'
          }`}
        >
          <p className="font-medium">{notice.message}</p>
          {notice.correlationId ? <CorrelationId value={notice.correlationId} /> : null}
        </div>
      ) : null}

      {state.data.lines.length === 0 ? (
        <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <p className="text-sm text-slate-600">
            Không còn dòng giao dịch nào cần xác nhận gợi ý cho bản nhập sao kê này.
          </p>
        </section>
      ) : (
        <div className="space-y-4">
          {state.data.lines.map((line) => (
            <section
              key={line.transaction_id}
              className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Dòng #{line.row_number} · Giao dịch{' '}
                    <span className="font-mono">{line.transaction_id}</span>
                  </h2>
                  <p className="text-xs text-slate-600">
                    Ghi có lúc <span className="font-mono">{line.posted_at}</span> · Người chuyển:{' '}
                    <span className="font-mono">{line.counterparty_name_masked ?? 'Không có'}</span>
                  </p>
                </div>
                <span className="text-sm font-semibold text-slate-900">
                  {formatVnd(line.amount_vnd)}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <th className="py-2 pr-3">Hãng / Mã bảng kê</th>
                      <th className="hidden py-2 pr-3 md:table-cell">Ngày bảng kê</th>
                      <th className="hidden py-2 pr-3 md:table-cell">Tín hiệu đối tác</th>
                      <th className="hidden py-2 pr-3 md:table-cell">Độ tin cậy</th>
                      <th className="py-2">Quyết định</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {line.candidates.map((cand) => {
                      const rowKey = `${line.transaction_id}:${cand.carrier_account_id}:${cand.batch_ref}`;
                      const isRejecting = rejectTarget?.key === rowKey;
                      return (
                        <tr key={rowKey}>
                          <td className="py-2.5 pr-3 font-mono text-xs font-semibold text-slate-900">
                            <span className="block">
                              {cand.carrier_code} · {cand.batch_ref}
                            </span>
                            <span className="mt-1 block font-normal text-(--text-secondary)">
                              Mã tài khoản{' '}
                              <span className="break-all">{cand.carrier_account_id}</span>
                            </span>
                            <span className="mt-1 block space-y-1 font-sans font-normal text-(--text-secondary) md:hidden">
                              <span className="block">
                                Ngày bảng kê {cand.batch_date} (+{cand.days_after_batch} ngày)
                              </span>
                              <span className="block">
                                {COUNTERPARTY_LABELS[cand.counterparty]}
                              </span>
                              <span className="block">
                                Độ tin cậy {cand.confidence === 'HIGH' ? 'cao' : 'trung bình'}
                              </span>
                            </span>
                          </td>
                          <td className="hidden py-2.5 pr-3 text-xs text-slate-700 md:table-cell">
                            <span className="font-mono">{cand.batch_date}</span> (+
                            {cand.days_after_batch} ngày)
                          </td>
                          <td className="hidden py-2.5 pr-3 text-xs text-slate-700 md:table-cell">
                            {COUNTERPARTY_LABELS[cand.counterparty]}
                          </td>
                          <td className="hidden py-2.5 pr-3 text-xs font-semibold md:table-cell">
                            <span
                              className={`rounded-full px-2 py-0.5 ${
                                cand.confidence === 'HIGH'
                                  ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                                  : 'bg-amber-50 text-amber-950 border border-amber-200'
                              }`}
                            >
                              {cand.confidence}
                            </span>
                          </td>
                          <td className="py-2.5 text-xs">
                            <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmTarget({ line, candidate: cand })}
                                className="min-h-10 whitespace-nowrap rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 md:min-h-0"
                              >
                                Kiểm tra ghép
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
                                className="min-h-10 rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 md:min-h-0"
                              >
                                {isRejecting ? 'Đóng' : 'Từ chối'}
                              </button>
                            </div>
                            {isRejecting && rejectTarget ? (
                              <div className="mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
                                <div>
                                  <label
                                    htmlFor={`bnk02-reason-${rowKey}`}
                                    className="block text-xs font-medium text-slate-700"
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
                                    className="mt-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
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
                                  className="rounded-md bg-rose-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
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
            </section>
          ))}
        </div>
      )}

      {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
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
                <dd className="break-all font-mono">{confirmTarget.line.transaction_id}</dd>
              </div>
              <div>
                <dt className="text-(--text-secondary)">Hãng và bảng kê</dt>
                <dd className="break-words font-mono">
                  {confirmTarget.candidate.carrier_code} · {confirmTarget.candidate.batch_ref}
                </dd>
              </div>
              <div>
                <dt className="text-(--text-secondary)">Mã tài khoản hãng</dt>
                <dd className="break-all font-mono">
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
      title="Gợi ý ghép tiền ngân hàng với bảng kê đối soát"
      intro="Xem các bảng kê khớp số tiền, khung ngày và tên người chuyển cho từng dòng sao kê tín dụng chưa có mã tham chiếu chính xác, rồi xác nhận hoặc từ chối có lý do."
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
