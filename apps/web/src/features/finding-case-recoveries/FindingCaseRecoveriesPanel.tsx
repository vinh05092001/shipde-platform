'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { formatVnd } from '@/features/finding-cases/case-labels';
import {
  type FindingCaseRecoveries,
  listFindingCaseRecoveries,
  recordFindingCaseRecovery,
  validateRecoveryInput,
} from './finding-case-recoveries-api';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: FindingCaseRecoveries; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'not_found'; code: string | null; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

function describeRecoveryFailure(kind: string, code: string | null): string {
  if (code === 'CASE_NOT_RECOVERABLE') {
    return 'Hồ sơ hiện không ở trạng thái chờ thu hồi (ACCEPTED_UNPAID hoặc PARTIALLY_RECOVERED).';
  }
  if (code === 'ACCEPTED_AMOUNT_MISSING') {
    return 'Cần ghi nhận số tiền hãng chấp nhận (accepted_vnd > 0) trước khi hạch toán đợt thu hồi.';
  }
  if (code === 'RECOVERY_EXCEEDS_ACCEPTED') {
    return 'Tổng các đợt thu hồi vượt quá số tiền hãng đã chấp nhận (accepted_vnd).';
  }
  if (code === 'LINE_NOT_ELIGIBLE') {
    return 'Dòng sao kê ngân hàng không đủ điều kiện (phải là dòng CREDIT thuộc tệp STAGED, không lỗi, không trùng).';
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
  if (kind === 'network') {
    return 'Mất kết nối mạng khi gửi đợt thu hồi — gửi lại cùng dòng sao kê và số tiền sẽ phát lại an toàn.';
  }
  return 'Máy chủ tạm thời không ghi nhận được đợt thu hồi.';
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

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validated = validateRecoveryInput({ bankLineId, amountText });
    if (!validated.ok) {
      setNotice({ tone: 'error', message: validated.error, correlationId: null });
      return;
    }

    const session = beginLedgerSession(token);
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await recordFindingCaseRecovery(token, findingId, validated.body);
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setNotice({
            tone: 'error',
            message:
              'Ghi nhận đợt thu hồi yêu cầu đủ 3 quyền: reconciliation:run_review_audit, claim:verify_submit và reconciliation:allocate_bank_receipt.',
            correlationId: res.correlationId,
          });
          return;
        }
        setNotice({
          tone: 'error',
          message: describeRecoveryFailure(res.kind, res.code),
          correlationId: res.correlationId,
        });
        return;
      }
      setState({ kind: 'ready', data: res.data, correlationId: res.correlationId });
      setBankLineId('');
      setAmountText('');
      setNotice({
        tone: 'success',
        message: res.replayed
          ? `Đợt thu hồi ${formatVnd(validated.body.amount_vnd)} từ dòng sao kê này đã được ghi nhận trước đó (phát lại idempotent). Trạng thái hồ sơ: ${res.data.case.status}.`
          : `Đã ghi nhận đợt thu hồi ${formatVnd(validated.body.amount_vnd)}. Tổng đã nhận: ${formatVnd(res.data.case.received_vnd ?? 0)} · Trạng thái hồ sơ: ${res.data.case.status}.`,
        correlationId: res.correlationId,
      });
    } finally {
      if (isCurrentSession(session)) setSubmitting(false);
    }
  }

  if (state.kind === 'loading') {
    return <p className="text-sm text-slate-600">Đang tải tiến độ thu hồi hồ sơ chênh lệch...</p>;
  }

  if (state.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Tài khoản chưa được cấp quyền xem/đối soát hồ sơ chênh lệch (reconciliation:run_review_audit)."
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
          <span className="font-mono font-semibold text-slate-900">{findingCase.status}</span>. Mỗi
          đợt thu hồi bắt buộc gắn chứng từ dòng sao kê ngân hàng (BR-BNK-04).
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
          <dt className="text-xs font-medium text-emerald-900">
            Đã thực nhận (Received · BR-BNK-04)
          </dt>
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
            <span className="font-mono font-semibold">{findingCase.status}</span> — chỉ ghi nhận đợt
            thu hồi mới khi hồ sơ ở trạng thái <span className="font-mono">ACCEPTED_UNPAID</span>{' '}
            hoặc <span className="font-mono">PARTIALLY_RECOVERED</span>.
          </p>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="cas03-bank-line-id"
                  className="block text-xs font-medium text-slate-700"
                >
                  Mã dòng sao kê ngân hàng (bank_line_id UUID)
                </label>
                <input
                  id="cas03-bank-line-id"
                  type="text"
                  value={bankLineId}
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
                  onChange={(e) => setAmountText(e.target.value)}
                  placeholder="VD: 150000"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {submitting ? 'Đang ghi nhận đợt thu hồi...' : 'Ghi nhận đợt thu hồi'}
            </button>
          </form>
        )}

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
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-3">Dòng sao kê (UUID)</th>
                  <th className="py-2 pr-3">Số tiền thu hồi</th>
                  <th className="py-2 pr-3">Ngày tiền về (sao kê)</th>
                  <th className="py-2">Thời điểm ghi nhận</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recoveries.map((rec) => (
                  <tr key={rec.id}>
                    <td className="py-2.5 pr-3 font-mono text-xs text-slate-900">
                      {rec.bank_line_id}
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
          findingId={findingId}
          token={token}
          onSessionInvalid={onSessionInvalid}
        />
      )}
    </SessionScreen>
  );
}
