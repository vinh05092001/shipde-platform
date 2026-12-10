'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { CASE_STATE_LABEL, formatVnd } from '@/features/finding-cases/case-labels';
import {
  type CaseRecoveriesApiResult,
  type FindingCaseRecoveries,
  type FindingCaseRecoveryRequest,
  includesRecovery,
  listFindingCaseRecoveries,
  recordFindingCaseRecovery,
  validateRecoveryInput,
} from './finding-case-recoveries-api';

type RecoveryCommand = { caseId: string; body: FindingCaseRecoveryRequest };

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: FindingCaseRecoveries; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not_found'; code: string | null; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

function describeRecoveryFailure(kind: string, code: string | null): string {
  if (code === 'CASE_NOT_RECOVERABLE') {
    return 'Chỉ ghi nhận đợt thu hồi khi hãng đã chấp nhận nhưng chưa trả, hoặc đã thu hồi một phần.';
  }
  if (code === 'ACCEPTED_AMOUNT_MISSING') {
    return 'Cần ghi nhận số tiền dương mà hãng đã chấp nhận trước khi hạch toán đợt thu hồi.';
  }
  if (code === 'RECOVERY_EXCEEDS_ACCEPTED') {
    return 'Tổng các đợt thu hồi vượt quá số tiền hãng đã chấp nhận.';
  }
  if (code === 'LINE_NOT_ELIGIBLE') {
    return 'Chọn dòng tiền vào từ tệp sao kê đã nhập, không có lỗi và không bị trùng.';
  }
  if (code === 'LINE_AMOUNT_EXCEEDED') {
    return 'Số tiền vượt quá hạn mức còn lại của dòng sao kê ngân hàng (tính gộp phân bổ và các đợt thu hồi khác).';
  }
  if (code === 'RECOVERY_EXISTS') {
    return 'Dòng sao kê này đã được ghi nhận cho hồ sơ với số tiền khác.';
  }
  if (kind === 'not_found') {
    return 'Không tìm thấy dòng sao kê ngân hàng thuộc cửa hàng của bạn.';
  }
  if (kind === 'validation') {
    return 'Dữ liệu đợt thu hồi không hợp lệ.';
  }
  return 'Không thể ghi nhận đợt thu hồi. Hồ sơ không thay đổi. Kiểm tra dòng sao kê và số tiền.';
}

function FindingCaseRecoveriesWorkspace({
  findingId,
  token,
  onSessionInvalid,
}: {
  findingId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [reloadNonce, setReloadNonce] = useState(0);
  const [bankLineId, setBankLineId] = useState('');
  const [amountText, setAmountText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pending, setPending] = useState<RecoveryCommand | null>(null);
  const [writeForbidden, setWriteForbidden] = useState(false);
  const action = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState<{
    tone: 'success' | 'error';
    message: string;
    correlationId: string | null;
  } | null>(null);

  const navLinks = [
    {
      href: `/reconciliation/findings/${encodeURIComponent(findingId)}`,
      label: 'Hồ sơ chênh lệch',
    },
    { href: '/reconciliation/bank-statements', label: 'Sao kê ngân hàng' },
    { href: '/reconciliation/bank-allocations', label: 'Phân bổ ngân hàng' },
  ];

  useEffect(() => () => action.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    void listFindingCaseRecoveries(token, findingId, controller.signal)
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
          if (res.kind === 'not_found') {
            setState({ kind: 'not_found', code: res.code, correlationId: res.correlationId });
            return;
          }
          setState({
            kind: 'error',
            message:
              res.kind === 'network'
                ? 'Không thể kết nối máy chủ để tải danh sách đợt thu hồi.'
                : 'Không thể tải danh sách các đợt thu hồi của hồ sơ chênh lệch.',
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
          message: 'Không thể tải danh sách các đợt thu hồi.',
          correlationId: null,
        });
      });
    return () => controller.abort();
  }, [findingId, onSessionInvalid, reloadNonce, token]);

  async function performRecovery(command: RecoveryCommand, checkOnly = false) {
    if (action.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const session = beginLedgerSession(token);
    action.current = controller;
    setSubmitting(true);
    setNotice(null);
    try {
      if (!checkOnly) {
        const result = await recordFindingCaseRecovery(
          token,
          findingId,
          command.caseId,
          command.body,
          signal
        );
        if (signal.aborted || !isCurrentSession(session)) return;
        if (result.ok) {
          showRecorded(
            result,
            result.replayed
              ? `Đợt thu hồi ${formatVnd(command.body.amount_vnd)} từ dòng sao kê này đã được ghi nhận trước đó.`
              : `Đã ghi nhận đợt thu hồi ${formatVnd(command.body.amount_vnd)}.`
          );
          return;
        }
        if (result.kind === 'unauthorized') {
          onSessionInvalid(session, result.correlationId);
          return;
        }
        if (result.kind === 'forbidden') {
          setWriteForbidden(true);
          setNotice({
            tone: 'error',
            message:
              'Tài khoản thiếu quyền ghi nhận đợt thu hồi. Hồ sơ không thay đổi. Liên hệ quản trị viên để kiểm tra quyền.',
            correlationId: result.correlationId,
          });
          return;
        }
        if (result.kind !== 'network' && result.kind !== 'server') {
          setNotice({
            tone: 'error',
            message: describeRecoveryFailure(result.kind, result.code),
            correlationId: result.correlationId,
          });
          return;
        }
        setPending(command);
      }

      const read = await listFindingCaseRecoveries(token, findingId, signal);
      if (signal.aborted || !isCurrentSession(session)) return;
      if (!read.ok && read.kind === 'unauthorized') {
        onSessionInvalid(session, read.correlationId);
        return;
      }
      if (!read.ok && read.kind === 'forbidden') {
        setState({ kind: 'forbidden', correlationId: read.correlationId });
        return;
      }
      if (!read.ok || read.data.case.id.toLowerCase() !== command.caseId.toLowerCase()) {
        setNotice({
          tone: 'error',
          message: 'Chưa xác minh được đợt thu hồi. Hãy kiểm tra lại lịch sử trước khi gửi thêm.',
          correlationId: read.correlationId,
        });
        return;
      }
      if (includesRecovery(read.data, command.body)) {
        showRecorded(
          read,
          `Đã kiểm tra và thấy đợt thu hồi ${formatVnd(command.body.amount_vnd)} trong lịch sử.`
        );
        return;
      }
      setState({ kind: 'ready', data: read.data, correlationId: read.correlationId });
      setPending(null);
      setNotice({
        tone: 'error',
        message:
          'Chưa thấy đợt thu hồi này trong lịch sử vừa tải. Đối chiếu dòng sao kê và số tiền trước khi gửi lại.',
        correlationId: read.correlationId,
      });
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      action.current = null;
      if (!signal.aborted && isCurrentSession(session)) setSubmitting(false);
    }
  }

  function showRecorded(result: Extract<CaseRecoveriesApiResult, { ok: true }>, message: string) {
    setState({ kind: 'ready', data: result.data, correlationId: result.correlationId });
    setPending(null);
    setBankLineId('');
    setAmountText('');
    setNotice({
      tone: 'success',
      message: `${message} Trạng thái hồ sơ: ${CASE_STATE_LABEL[result.data.case.status]}.`,
      correlationId: result.correlationId,
    });
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action.current || pending || writeForbidden || state.kind !== 'ready') return;
    const validated = validateRecoveryInput({ bankLineId, amountText });
    if (!validated.ok) {
      setNotice({ tone: 'error', message: validated.error, correlationId: null });
      return;
    }
    void performRecovery({ caseId: state.data.case.id, body: validated.body });
  }

  if (state.kind === 'loading') {
    return <p className="text-sm text-slate-600">Đang tải tiến độ thu hồi hồ sơ chênh lệch...</p>;
  }

  if (state.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Tài khoản chưa được cấp quyền xem hoặc đối soát hồ sơ chênh lệch."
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
        <p className="font-semibold">
          {state.code === 'CASE_NOT_OPENED'
            ? 'Phát hiện chênh lệch này chưa mở hồ sơ xử lý.'
            : 'Không tìm thấy phát hiện chênh lệch trong phạm vi kho/chi nhánh của bạn.'}
        </p>
        {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
      </div>
    );
  }

  if (state.kind === 'error') {
    return (
      <ErrorPanel
        title="Không thể tải các đợt thu hồi"
        error={{ message: state.message, correlationId: state.correlationId }}
        onRetry={() => {
          setState({ kind: 'loading' });
          setReloadNonce((n) => n + 1);
        }}
      />
    );
  }

  const { case: findingCase, recoveries } = state.data;
  const canRecord =
    findingCase.status === 'ACCEPTED_UNPAID' || findingCase.status === 'PARTIALLY_RECOVERED';
  const remaining =
    findingCase.accepted_vnd !== null
      ? Math.max(0, findingCase.accepted_vnd - (findingCase.received_vnd ?? 0))
      : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Vận đơn{' '}
          <span className="font-mono font-semibold text-slate-900">
            {findingCase.finding.tracking_code}
          </span>{' '}
          · Trạng thái hồ sơ:{' '}
          <span className="font-semibold text-slate-900">
            {CASE_STATE_LABEL[findingCase.status]}
          </span>
          . Mỗi đợt thu hồi phải gắn với dòng sao kê ngân hàng làm chứng từ.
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

      {/* Four separate money levels (BR-CAS-02) */}
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <dt className="text-xs font-medium text-slate-500">Nghi ngờ (Suspected)</dt>
          <dd className="mt-1 font-semibold text-slate-900">
            {formatVnd(findingCase.suspected_vnd)}
          </dd>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <dt className="text-xs font-medium text-slate-500">Đã xác minh nội bộ (Verified)</dt>
          <dd className="mt-1 font-semibold text-slate-900">
            {findingCase.verified_vnd !== null ? formatVnd(findingCase.verified_vnd) : 'Chưa ghi'}
          </dd>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
          <dt className="text-xs font-medium text-slate-500">Hãng chấp nhận (Accepted)</dt>
          <dd className="mt-1 font-semibold text-slate-900">
            {findingCase.accepted_vnd !== null ? formatVnd(findingCase.accepted_vnd) : 'Chưa ghi'}
          </dd>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 shadow-xs">
          <dt className="text-xs font-medium text-emerald-900">Đã thực nhận</dt>
          <dd className="mt-1 font-semibold text-emerald-950">
            {findingCase.received_vnd !== null ? formatVnd(findingCase.received_vnd) : '0 ₫'}
          </dd>
          {remaining !== null ? (
            <dd className="mt-1 text-xs text-emerald-800">Còn lại: {formatVnd(remaining)}</dd>
          ) : null}
        </div>
      </dl>

      {/* Record installment form */}
      <section
        aria-labelledby="cas03-record-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="cas03-record-heading" className="text-base font-semibold text-slate-900">
          Ghi nhận đợt thu hồi từ dòng sao kê ngân hàng
        </h2>

        {!canRecord ? (
          <p className="text-sm text-slate-600">
            Hồ sơ đang ở trạng thái{' '}
            <span className="font-semibold">{CASE_STATE_LABEL[findingCase.status]}</span>. Chỉ ghi
            nhận đợt thu hồi mới khi hãng đã chấp nhận nhưng chưa trả, hoặc đã thu hồi một phần.
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="cas03-bank-line-id"
                  className="block text-xs font-medium text-slate-700"
                >
                  Mã dòng sao kê ngân hàng
                </label>
                <input
                  id="cas03-bank-line-id"
                  type="text"
                  value={bankLineId}
                  disabled={submitting || pending !== null || writeForbidden}
                  onChange={(e) => setBankLineId(e.target.value)}
                  placeholder="xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
                />
              </div>
              <div>
                <label
                  htmlFor="cas03-amount-vnd"
                  className="block text-xs font-medium text-slate-700"
                >
                  Số tiền thu hồi (VND nguyên dương)
                </label>
                <input
                  id="cas03-amount-vnd"
                  type="text"
                  inputMode="numeric"
                  value={amountText}
                  disabled={submitting || pending !== null || writeForbidden}
                  onChange={(e) => setAmountText(e.target.value)}
                  placeholder="VD: 150000"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={submitting || pending !== null || writeForbidden}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {submitting ? 'Đang ghi nhận đợt thu hồi...' : 'Ghi nhận đợt thu hồi'}
            </button>
          </form>
        )}

        {pending ? (
          <button
            type="button"
            className="btn-secondary"
            disabled={submitting}
            onClick={() => void performRecovery(pending, true)}
          >
            {submitting ? 'Đang kiểm tra lịch sử…' : 'Kiểm tra lại đợt thu hồi'}
          </button>
        ) : null}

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
      </section>

      {/* Installments table */}
      <section
        aria-labelledby="cas03-list-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="cas03-list-heading" className="text-base font-semibold text-slate-900">
          Lịch sử các đợt thu hồi ({recoveries.length})
        </h2>
        {recoveries.length === 0 ? (
          <p className="text-sm text-slate-600">Chưa có đợt thu hồi nào được ghi nhận.</p>
        ) : (
          <div
            role="region"
            aria-label="Lịch sử các đợt thu hồi"
            tabIndex={0}
            className="overflow-x-auto"
          >
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Dòng sao kê</th>
                  <th className="py-2 pr-3">Số tiền thu hồi</th>
                  <th className="py-2 pr-3">Ngày tiền về (sao kê)</th>
                  <th className="py-2">Thời điểm ghi nhận</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recoveries.map((rec) => (
                  <tr key={rec.id}>
                    <td className="py-2.5 pr-3">
                      <span className="block">Dòng sao kê ngân hàng</span>
                      <span
                        className="block truncate font-mono text-xs text-(--text-secondary)"
                        title={rec.bank_line_id}
                      >
                        {rec.bank_line_id}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 font-semibold text-slate-900">
                      {formatVnd(rec.amount_vnd)}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-700">
                      {rec.received_at}
                    </td>
                    <td className="py-2.5 font-mono text-xs text-slate-600">{rec.recorded_at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {state.correlationId ? <CorrelationId value={state.correlationId} /> : null}
      </section>
    </div>
  );
}

export function FindingCaseRecoveriesPanel({ findingId }: { findingId: string }) {
  return (
    <SessionScreen
      title="Các đợt thu hồi bồi thường từ hãng vận chuyển"
      intro="Ghi nhận từng đợt tiền bồi thường gắn chứng từ dòng sao kê ngân hàng để tự động cập nhật số tiền thực nhận và trạng thái thu hồi của hồ sơ chênh lệch."
    >
      {(token, onSessionInvalid) => (
        <FindingCaseRecoveriesWorkspace
          key={JSON.stringify([findingId, token])}
          findingId={findingId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
