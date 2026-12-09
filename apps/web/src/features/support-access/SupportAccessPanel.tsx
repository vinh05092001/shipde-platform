'use client';

import type { SupportAccessGrant } from '@shipde/contracts';
import { AlertTriangle, CheckCircle2, Lock, ShieldCheck, ShieldOff } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';
import { ShellPermissions } from '@/components/shell/AppShell';
import { CorrelationId } from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  grantSupportAccess,
  MAX_DURATION_HOURS,
  MIN_DURATION_HOURS,
  parseDurationHours,
  revokeActiveSupportAccess,
  SUPPORT_PURPOSES,
  SUPPORT_SCOPES,
  SupportAccessError,
  type SupportAccessFailureKind,
  type SupportAccessPurpose,
  type SupportAccessScope,
} from './support-access-api';
import { SupportRequestLog } from './SupportRequestLog';

const PURPOSE_LABELS: Record<SupportAccessPurpose, { label: string; description: string }> = {
  SUPPORT_REQUEST: {
    label: 'Xử lý yêu cầu hỗ trợ',
    description: 'Cho phép kỹ thuật Ship Dễ kiểm tra dữ liệu liên quan đến ticket đang mở.',
  },
  ONBOARDING: {
    label: 'Hỗ trợ thiết lập ban đầu',
    description: 'Hỗ trợ cấu hình kho, chi nhánh, phân quyền hoặc quy trình khởi tạo.',
  },
  DATA_CORRECTION: {
    label: 'Kiểm tra & hiệu chỉnh dữ liệu',
    description: 'Điều tra sai lệch đồng bộ, trạng thái vận đơn hoặc dữ liệu đối soát.',
  },
  CARRIER_CONNECTION: {
    label: 'Hỗ trợ kết nối đơn vị vận chuyển',
    description: 'Kiểm tra kết nối tài khoản hãng vận chuyển và năng lực API.',
  },
};

/** FEAT-SEC-02 D9: read-only is the default; writes need the owner's explicit choice. */
const SCOPE_LABELS: Record<SupportAccessScope, { label: string; description: string }> = {
  READ_ONLY: {
    label: 'Chỉ xem (mặc định)',
    description: 'Nhân viên hỗ trợ chỉ xem được dữ liệu; mọi thao tác thay đổi đều bị chặn.',
  },
  READ_WRITE: {
    label: 'Xem và thay đổi',
    description: 'Cho phép nhân viên hỗ trợ thay đổi dữ liệu trong thời hạn cấp quyền.',
  },
};

const STATUS_LABELS: Record<SupportAccessGrant['status'], string> = {
  ACTIVE: 'Đang hiệu lực',
  EXPIRED: 'Đã hết hạn',
  REVOKED: 'Đã thu hồi',
};

const PRESET_HOURS = [4, 12, 24, 48, 72] as const;

interface Feedback {
  tone: 'success' | 'warn' | 'error';
  message: string;
  correlationId: string | null;
}

function formatDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(parsed);
}

export function SupportAccessPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [purpose, setPurpose] = useState<SupportAccessPurpose>('SUPPORT_REQUEST');
  const [durationRaw, setDurationRaw] = useState('24');
  const [scope, setScope] = useState<SupportAccessScope>('READ_ONLY');
  const [busyAction, setBusyAction] = useState<'grant' | 'revoke' | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [history, setHistory] = useState<SupportAccessGrant[]>([]);

  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Grant and revoke need iam:shop_config (shop owner); other roles would only get a 403.
  const canManage = useContext(ShellPermissions)?.includes('iam:shop_config') ?? true;
  const locked = busyAction !== null || !canManage;
  const parsedDuration = parseDurationHours(durationRaw);
  const canGrant = !locked && parsedDuration !== null;

  async function handleGrant(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || !canManage || parsedDuration === null) return;

    busyRef.current = true;
    setBusyAction('grant');
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await grantSupportAccess(
        token,
        { purpose, duration_hours: parsedDuration, scope },
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setHistory((prev) => [res.grant, ...prev.filter((item) => item.id !== res.grant.id)]);
      setScope('READ_ONLY');
      setFeedback({
        tone: 'success',
        message: `Đã cấp quyền truy cập hỗ trợ (${PURPOSE_LABELS[res.grant.purpose].label}) đến ${formatDateTime(res.grant.expires_at)}.`,
        correlationId: res.correlationId,
      });
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof SupportAccessError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof SupportAccessError ? caught : new SupportAccessError('unavailable', null);
      const warnKinds: SupportAccessFailureKind[] = [
        'forbidden',
        'already-active',
        'no-active-grant',
        'validation',
      ];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      setBusyAction(null);
    }
  }

  async function handleRevokeActive() {
    if (busyRef.current) return;

    busyRef.current = true;
    setBusyAction('revoke');
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await revokeActiveSupportAccess(token, controller.signal);
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setHistory((prev) => [res.grant, ...prev.filter((item) => item.id !== res.grant.id)]);
      setFeedback({
        tone: 'success',
        message: `Đã thu hồi quyền truy cập hỗ trợ (${PURPOSE_LABELS[res.grant.purpose].label}) ngay lập tức.`,
        correlationId: res.correlationId,
      });
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof SupportAccessError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof SupportAccessError ? caught : new SupportAccessError('unavailable', null);
      const warnKinds: SupportAccessFailureKind[] = [
        'forbidden',
        'already-active',
        'no-active-grant',
        'validation',
      ];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      setBusyAction(null);
    }
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`support-access-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex items-start gap-2.5 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : feedback.tone === 'warn'
                ? 'flex items-start gap-2.5 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
                : 'flex items-start gap-2.5 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          {feedback.tone === 'success' ? (
            <CheckCircle2
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
            />
          ) : feedback.tone === 'warn' ? (
            <Lock
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
            />
          ) : (
            <AlertTriangle
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-(--status-risk-text)"
            />
          )}
          <div className="space-y-1">
            <p className="font-semibold">{feedback.message}</p>
            <CorrelationId value={feedback.correlationId} />
          </div>
        </section>
      )}

      {!canManage && (
        <p
          data-testid="support-access-owner-only"
          className="flex items-center gap-1.5 text-sm text-(--text-secondary)"
        >
          <Lock aria-hidden="true" className="h-4 w-4" />
          Chỉ Chủ cửa hàng được cấp hoặc thu hồi quyền hỗ trợ.
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <form
          onSubmit={handleGrant}
          aria-labelledby="grant-support-heading"
          className="modern-card space-y-4 p-4 sm:p-5 lg:col-span-2"
        >
          <div>
            <h2 id="grant-support-heading" className="flex items-center gap-2 font-semibold">
              <ShieldCheck aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
              Cấp quyền truy cập hỗ trợ có thời hạn
            </h2>
            <p className="mt-0.5 text-sm text-(--text-secondary)">
              Mỗi cửa hàng chỉ có tối đa một quyền hỗ trợ đang hiệu lực tại một thời điểm. Thời hạn
              do máy chủ tính từ 1 đến 72 giờ và tự động hết hạn khi kết thúc cửa sổ.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="support-access-purpose" className="block text-sm font-semibold">
              Mục đích hỗ trợ
            </label>
            <select
              id="support-access-purpose"
              value={purpose}
              disabled={locked}
              onChange={(event) => setPurpose(event.target.value as SupportAccessPurpose)}
              className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm focus:border-(--border-focus) focus:outline-none"
            >
              {SUPPORT_PURPOSES.map((code) => (
                <option key={code} value={code}>
                  {PURPOSE_LABELS[code].label}
                </option>
              ))}
            </select>
            <p className="text-xs text-(--text-secondary)">{PURPOSE_LABELS[purpose].description}</p>
          </div>

          <div className="space-y-2">
            <label htmlFor="support-access-duration" className="block text-sm font-semibold">
              Thời lượng cấp quyền (giờ, từ {MIN_DURATION_HOURS} đến {MAX_DURATION_HOURS})
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="support-access-duration"
                type="number"
                inputMode="numeric"
                min={MIN_DURATION_HOURS}
                max={MAX_DURATION_HOURS}
                step={1}
                value={durationRaw}
                disabled={locked}
                onChange={(event) => setDurationRaw(event.target.value)}
                className="w-28 rounded-lg border border-(--border-subtle) px-3 py-2 font-mono text-sm tabular-nums focus:border-(--border-focus) focus:outline-none"
              />
              <div className="flex flex-wrap gap-1.5">
                {PRESET_HOURS.map((hours) => (
                  <button
                    key={hours}
                    type="button"
                    disabled={locked}
                    onClick={() => setDurationRaw(String(hours))}
                    className="btn-secondary px-2.5 py-1 text-xs"
                  >
                    {hours} giờ
                  </button>
                ))}
              </div>
            </div>
            {parsedDuration === null && (
              <p role="alert" className="text-xs text-(--status-risk-text)">
                Vui lòng nhập số nguyên từ {MIN_DURATION_HOURS} đến {MAX_DURATION_HOURS} giờ.
              </p>
            )}
          </div>

          <fieldset className="space-y-1.5" disabled={locked}>
            <legend className="text-sm font-semibold">Phạm vi quyền</legend>
            {SUPPORT_SCOPES.map((code) => (
              <label key={code} className="flex items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="support-access-scope"
                  value={code}
                  checked={scope === code}
                  onChange={() => setScope(code)}
                  className="mt-1"
                />
                <span>
                  <span className="font-semibold">{SCOPE_LABELS[code].label}</span>
                  <span className="block text-xs text-(--text-secondary)">
                    {SCOPE_LABELS[code].description}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>

          <div className="flex justify-end">
            <button
              type="submit"
              className="btn-primary"
              disabled={!canGrant}
              aria-busy={busyAction === 'grant'}
            >
              {busyAction === 'grant' ? 'Đang cấp quyền…' : 'Cấp quyền hỗ trợ'}
            </button>
          </div>
        </form>

        <section
          aria-labelledby="revoke-support-heading"
          className="modern-card flex flex-col justify-between space-y-4 p-4 sm:p-5"
        >
          <div className="space-y-2">
            <h2 id="revoke-support-heading" className="flex items-center gap-2 font-semibold">
              <ShieldOff aria-hidden="true" className="h-5 w-5 text-(--status-risk-text)" />
              Thu hồi quyền ngay lập tức
            </h2>
            <p className="text-sm text-(--text-secondary)">
              Chấm dứt ngay quyền truy cập hỗ trợ đang hiệu lực của cửa hàng (kể cả quyền đã cấp
              trong phiên trước) và ghi nhận một dòng vào nhật ký kiểm toán.
            </p>
          </div>

          <button
            type="button"
            className="btn-secondary w-full border-(--status-risk-border) text-(--status-risk-text)"
            disabled={locked}
            aria-busy={busyAction === 'revoke'}
            onClick={handleRevokeActive}
          >
            {busyAction === 'revoke' ? 'Đang thu hồi…' : 'Thu hồi quyền đang hoạt động'}
          </button>
        </section>
      </div>

      <section
        aria-labelledby="support-session-history-heading"
        className="modern-card space-y-3 p-4 sm:p-5"
      >
        <h2 id="support-session-history-heading" className="font-semibold">
          Quyền hỗ trợ đã thao tác trong phiên ({history.length})
        </h2>
        {history.length === 0 ? (
          <p className="text-sm text-(--text-secondary)">
            Chưa có thao tác cấp hoặc thu hồi quyền nào trong phiên làm việc này. Mọi thay đổi đều
            được lưu vĩnh viễn trong nhật ký kiểm toán của cửa hàng.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table
              aria-labelledby="support-session-history-heading"
              className="w-full min-w-max text-sm"
            >
              <thead className="text-(--text-secondary)">
                <tr>
                  <th scope="col" className="pb-2 pr-3 text-left">
                    Trạng thái
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Mục đích
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Phạm vi
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Cấp lúc
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Hết hạn lúc
                  </th>
                  <th scope="col" className="pb-2 pl-2 text-left">
                    Thu hồi lúc
                  </th>
                </tr>
              </thead>
              <tbody>
                {history.map((grant) => (
                  <tr key={grant.id} className="border-t border-(--border-subtle)">
                    <td className="py-2.5 pr-3">
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${
                          grant.status === 'ACTIVE'
                            ? 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
                            : 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)'
                        }`}
                      >
                        {STATUS_LABELS[grant.status]}
                      </span>
                    </td>
                    <th scope="row" className="py-2.5 px-2 text-left font-semibold">
                      {PURPOSE_LABELS[grant.purpose].label}
                    </th>
                    <td className="py-2.5 px-2">{SCOPE_LABELS[grant.scope].label}</td>
                    <td className="py-2.5 px-2 tabular-nums text-(--text-secondary)">
                      {formatDateTime(grant.granted_at)}
                    </td>
                    <td className="py-2.5 px-2 tabular-nums text-(--text-secondary)">
                      {formatDateTime(grant.expires_at)}
                    </td>
                    <td className="py-2.5 pl-2 tabular-nums text-(--text-secondary)">
                      {grant.revoked_at ? formatDateTime(grant.revoked_at) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <SupportRequestLog token={token} canManage={canManage} onSessionInvalid={onSessionInvalid} />
    </div>
  );
}
