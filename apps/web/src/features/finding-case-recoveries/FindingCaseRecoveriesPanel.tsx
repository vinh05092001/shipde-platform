'use client';

import {
  ArrowLeft,
  BadgeCheck,
  ClipboardCheck,
  FileText,
  Landmark,
  List,
  RefreshCw,
  Scale,
  Wallet,
  WalletCards,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { StatusBadge, type StatusTone } from '@/components/ui/StatusBadge';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { CASE_STATE_LABEL, formatVnd } from '@/features/finding-cases/case-labels';
import {
  type CaseRecoveriesApiResult,
  type FindingCaseRecoveries,
  type FindingCaseRecovery,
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

const CASE_TONE: Partial<Record<FindingCaseRecoveries['case']['status'], StatusTone>> = {
  NEEDS_DATA: 'warn',
  SUBMITTED: 'info',
  CARRIER_ACCEPTED_FULL: 'ok',
  CARRIER_ACCEPTED_PARTIAL: 'warn',
  CARRIER_REJECTED: 'risk',
  ACCEPTED_UNPAID: 'warn',
  PARTIALLY_RECOVERED: 'info',
  RECOVERED_FULL: 'ok',
  CLOSED_RECOVERED: 'ok',
  CLOSED_UNRECOVERED: 'risk',
};

const dateTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  dateStyle: 'short',
  timeStyle: 'short',
});

function recoveryDate(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'Chưa rõ thời điểm' : dateTime.format(date);
}

function watchDesktop(listener: () => void) {
  const query = window.matchMedia('(min-width: 768px)');
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
const isDesktop = () => window.matchMedia('(min-width: 768px)').matches;
const initialDesktop = () => false;

function BankLineReference({ value }: { value: string }) {
  return (
    <details className="min-w-0 text-meta text-(--text-muted)">
      <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
      <code className="block truncate" title={value}>
        {value}
      </code>
    </details>
  );
}

function RecoveryHistory({ recoveries }: { recoveries: FindingCaseRecovery[] }) {
  const desktop = useSyncExternalStore(watchDesktop, isDesktop, initialDesktop);
  if (recoveries.length === 0) {
    return (
      <EmptyState variant="plain" kind="first-use" title="Chưa có đợt thu hồi nào được ghi nhận." />
    );
  }

  if (!desktop) {
    return (
      <ul aria-label="Lịch sử các đợt thu hồi" className="divide-y divide-(--border-subtle)">
        {recoveries.map((recovery, index) => {
          const amount = formatVnd(recovery.amount_vnd);
          const received = recoveryDate(recovery.received_at);
          const recorded = recoveryDate(recovery.recorded_at);
          return (
            <li key={recovery.id} className="space-y-2 px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="font-semibold">Đợt {index + 1}</h3>
                <span className="truncate text-right font-semibold tabular-nums" title={amount}>
                  {amount}
                </span>
              </div>
              <dl className="grid gap-1 text-meta">
                <div className="flex justify-between gap-3">
                  <dt className="text-(--text-secondary)">Ngày tiền về</dt>
                  <dd className="truncate tabular-nums" title={received}>
                    {received}
                  </dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-(--text-secondary)">Thời điểm ghi nhận</dt>
                  <dd className="truncate tabular-nums" title={recorded}>
                    {recorded}
                  </dd>
                </div>
              </dl>
              <BankLineReference value={recovery.bank_line_id} />
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div
      role="region"
      aria-label="Bảng lịch sử các đợt thu hồi"
      tabIndex={0}
      className="overflow-x-auto"
    >
      <table
        className="w-full table-fixed border-collapse text-left text-sm"
        aria-label="Các đợt thu hồi"
      >
        <thead>
          <tr className="border-b border-(--border-subtle) text-meta text-(--text-secondary)">
            <th scope="col" className="p-3">
              Dòng sao kê
            </th>
            <th scope="col" className="p-3 text-right">
              Số tiền thu hồi
            </th>
            <th scope="col" className="p-3">
              Ngày tiền về
            </th>
            <th scope="col" className="p-3">
              Thời điểm ghi nhận
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-(--border-subtle)">
          {recoveries.map((recovery, index) => {
            const amount = formatVnd(recovery.amount_vnd);
            const received = recoveryDate(recovery.received_at);
            const recorded = recoveryDate(recovery.recorded_at);
            return (
              <tr key={recovery.id}>
                <th scope="row" className="p-3 font-normal">
                  <span className="block truncate">Đợt {index + 1}</span>
                  <BankLineReference value={recovery.bank_line_id} />
                </th>
                <td className="truncate p-3 text-right font-semibold tabular-nums" title={amount}>
                  {amount}
                </td>
                <td className="truncate p-3 tabular-nums" title={received}>
                  {received}
                </td>
                <td className="truncate p-3 tabular-nums" title={recorded}>
                  {recorded}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function supportReference(value: string | null) {
  return value ? (
    <>
      Mã tra cứu: <code className="break-all">{value}</code>
    </>
  ) : undefined;
}

function describeRecoveryFailure(kind: string, code: string | null): string {
  if (code === 'CASE_NOT_RECOVERABLE') {
    return 'Hồ sơ hiện không ở trạng thái chờ thu hồi.';
  }
  if (code === 'ACCEPTED_AMOUNT_MISSING') {
    return 'Cần ghi nhận số tiền hãng chấp nhận trước khi hạch toán đợt thu hồi.';
  }
  if (code === 'RECOVERY_EXCEEDS_ACCEPTED') {
    return 'Tổng các đợt thu hồi vượt quá số tiền hãng đã chấp nhận.';
  }
  if (code === 'LINE_NOT_ELIGIBLE') {
    return 'Dòng sao kê ngân hàng không đủ điều kiện (cần là khoản tiền vào trong tệp sao kê đã tiếp nhận, không lỗi và không trùng).';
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
      icon: ArrowLeft,
    },
    { href: '/reconciliation/bank-statements', label: 'Sao kê ngân hàng', icon: Landmark },
    { href: '/reconciliation/bank-allocations', label: 'Phân bổ ngân hàng', icon: Scale },
  ];

  const navigation = (
    <nav aria-label="Trang liên quan" className="flex flex-wrap gap-2">
      {navLinks.map(({ href, label, icon: Icon }) => (
        <Link key={href} href={href} className="btn-secondary">
          <Icon aria-hidden="true" size={16} /> {label}
        </Link>
      ))}
    </nav>
  );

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
    return <LoadingPanel label="Đang tải tiến độ thu hồi hồ sơ chênh lệch" />;
  }

  if (state.kind === 'forbidden') {
    return (
      <div role="alert">
        <EmptyState
          kind="forbidden"
          testId="state-forbidden"
          title="Bạn không có quyền xem các đợt thu hồi"
          description="Tài khoản chưa được cấp quyền đối soát hồ sơ chênh lệch. Hãy liên hệ quản trị viên để được hỗ trợ."
          action={navigation}
          details={supportReference(state.correlationId)}
        />
      </div>
    );
  }

  if (state.kind === 'not_found') {
    return (
      <div role="alert">
        <EmptyState
          kind="filtered"
          title={
            state.code === 'CASE_NOT_OPENED'
              ? 'Hồ sơ xử lý chưa được mở'
              : 'Không tìm thấy hồ sơ chênh lệch'
          }
          description={
            state.code === 'CASE_NOT_OPENED'
              ? 'Phát hiện chênh lệch này chưa mở hồ sơ xử lý.'
              : 'Không tìm thấy phát hiện chênh lệch trong phạm vi kho hoặc chi nhánh của bạn.'
          }
          details={supportReference(state.correlationId)}
        />
      </div>
    );
  }

  if (state.kind === 'error') {
    return (
      <EmptyState
        kind="error"
        testId="state-error"
        title="Không thể tải các đợt thu hồi"
        description={state.message}
        details={supportReference(state.correlationId)}
        action={
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setState({ kind: 'loading' });
              setReloadNonce((n) => n + 1);
            }}
          >
            <RefreshCw aria-hidden="true" size={16} /> Thử lại
          </button>
        }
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
      {navigation}
      <SectionCard title="Hồ sơ thu hồi" icon={FileText}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 truncate text-sm" title={findingCase.finding.tracking_code}>
            Vận đơn <span className="font-semibold">{findingCase.finding.tracking_code}</span>
          </p>
          <StatusBadge
            tone={CASE_TONE[findingCase.status] ?? 'neutral'}
            label={CASE_STATE_LABEL[findingCase.status]}
          />
        </div>
      </SectionCard>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Nghi ngờ"
          icon={Scale}
          value={formatVnd(findingCase.suspected_vnd)}
          tone={findingCase.suspected_vnd ? 'warn' : 'neutral'}
        />
        <StatCard
          label="Đã xác minh nội bộ"
          icon={ClipboardCheck}
          value={formatVnd(findingCase.verified_vnd)}
          tone={findingCase.verified_vnd ? 'info' : 'neutral'}
        />
        <StatCard
          label="Hãng chấp nhận"
          icon={BadgeCheck}
          value={formatVnd(findingCase.accepted_vnd)}
          tone={findingCase.accepted_vnd ? 'brand' : 'neutral'}
        />
        <StatCard
          label="Đã thực nhận"
          icon={Wallet}
          value={formatVnd(findingCase.received_vnd ?? 0)}
          tone={findingCase.received_vnd ? 'ok' : 'neutral'}
          hint={remaining === null ? undefined : `Còn lại: ${formatVnd(remaining)}`}
        />
      </div>

      <SectionCard
        title="Ghi nhận đợt thu hồi từ dòng sao kê ngân hàng"
        icon={WalletCards}
        description="Mỗi đợt thu hồi cần gắn với một dòng sao kê làm chứng từ."
      >
        <div className="space-y-4">
          {!canRecord ? (
            <p className="text-sm text-(--text-secondary)">
              Chỉ ghi nhận thêm khi hãng đã chấp nhận nhưng chưa trả tiền, hoặc khi mới thu hồi một
              phần.
            </p>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="cas03-bank-line-id"
                    className="block text-sm font-medium text-(--text-secondary)"
                  >
                    Mã dòng sao kê ngân hàng
                  </label>
                  <input
                    id="cas03-bank-line-id"
                    type="text"
                    value={bankLineId}
                    disabled={submitting || pending !== null || writeForbidden}
                    onChange={(e) => setBankLineId(e.target.value)}
                    className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cas03-amount-vnd"
                    className="block text-sm font-medium text-(--text-secondary)"
                  >
                    Số tiền thu hồi (đồng)
                  </label>
                  <input
                    id="cas03-amount-vnd"
                    type="text"
                    inputMode="numeric"
                    value={amountText}
                    disabled={submitting || pending !== null || writeForbidden}
                    onChange={(e) => setAmountText(e.target.value)}
                    placeholder="Ví dụ: 150000"
                    className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={submitting || pending !== null || writeForbidden}
                className="btn-primary"
              >
                {submitting ? 'Đang ghi nhận đợt thu hồi…' : 'Ghi nhận đợt thu hồi'}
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
                  ? 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
                  : 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
              }`}
            >
              <p className="font-medium">{notice.message}</p>
              {notice.correlationId ? (
                <CorrelationId disclosure value={notice.correlationId} />
              ) : null}
            </div>
          ) : null}
        </div>
      </SectionCard>

      <SectionCard title={`Lịch sử các đợt thu hồi (${recoveries.length})`} icon={List} flush>
        <RecoveryHistory recoveries={recoveries} />
        {state.correlationId && (
          <div className="px-4 py-3">
            <CorrelationId disclosure value={state.correlationId} />
          </div>
        )}
      </SectionCard>
    </div>
  );
}

export function FindingCaseRecoveriesPanel({ findingId }: { findingId: string }) {
  return (
    <SessionScreen
      title="Các đợt thu hồi bồi thường từ hãng vận chuyển"
      intro="Theo dõi tiền hãng đã chấp nhận và ghi nhận từng khoản thực nhận theo sao kê ngân hàng."
      headerIcon={Wallet}
      discloseReference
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
