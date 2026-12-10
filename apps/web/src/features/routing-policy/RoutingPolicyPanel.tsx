'use client';

import React, { useContext, useEffect, useRef, useState } from 'react';
import type { RoutingPolicy } from '@shipde/contracts';
import { AlertTriangle, CheckCircle2, Lock, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { ShellPermissions } from '@/components/shell/AppShell';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import {
  loadRoutingPolicy,
  RoutingPolicySaveError,
  saveRoutingPolicy,
  STRATEGY_LABELS,
  STRATEGY_OPTIONS,
  type RoutingStrategy,
  type SaveFailureKind,
} from './routing-policy-api';

/** POST /shipping-options/routing-policy needs iam:shop_config (POLICY_EDIT_PERMISSION). */
export const ROUTING_POLICY_EDIT_PERMISSION = 'iam:shop_config';

const updatedFormat = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function formatUpdatedAt(iso: string | null): string {
  if (!iso) return 'Chưa có phiên bản lưu riêng';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'Chưa rõ thời điểm' : updatedFormat.format(date);
}

interface SaveFeedback {
  tone: 'success' | 'conflict' | 'forbidden' | 'error';
  message: string;
  correlationId: string | null;
}

function PolicyEditor({
  token,
  initial,
  onReload,
  onSessionInvalid,
}: {
  token: string;
  initial: RoutingPolicy;
  onReload: () => void;
  onSessionInvalid: SessionInvalid;
}) {
  const [policy, setPolicy] = useState<RoutingPolicy>(initial);
  const [enabled, setEnabled] = useState<boolean>(initial.enabled);
  const [strategy, setStrategy] = useState<RoutingStrategy>(initial.strategy);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<SaveFeedback | null>(null);
  const savingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  // QA 10/12 N-4: a role without the edit permission reads the policy; outside the shell the API decides.
  const canEdit = useContext(ShellPermissions)?.includes(ROUTING_POLICY_EDIT_PERMISSION) ?? true;
  const locked = saving || !canEdit;

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const isDirty = enabled !== policy.enabled || strategy !== policy.strategy;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || !isDirty || !canEdit) return;

    savingRef.current = true;
    setSaving(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const saved = await saveRoutingPolicy(
        token,
        { expected_version: policy.version, enabled, strategy },
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      setPolicy(saved.policy);
      setEnabled(saved.policy.enabled);
      setStrategy(saved.policy.strategy);
      setFeedback({
        tone: 'success',
        message: `Đã lưu chính sách phiên bản ${saved.policy.version} (${saved.policy.enabled ? 'Đang bật' : 'Đang tắt'} · ${STRATEGY_LABELS[saved.policy.strategy]}).`,
        correlationId: saved.correlationId,
      });
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof RoutingPolicySaveError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        void caught.details.then((correlationId) => {
          if (isCurrentSession(session)) onSessionInvalid(session, correlationId);
        });
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof RoutingPolicySaveError
          ? caught
          : new RoutingPolicySaveError('unavailable', null);
      const toneByKind: Record<
        Exclude<SaveFailureKind, 'session' | 'stale-session'>,
        SaveFeedback['tone']
      > = {
        conflict: 'conflict',
        forbidden: 'forbidden',
        validation: 'error',
        unavailable: 'error',
      };
      const tone =
        err.kind === 'session' || err.kind === 'stale-session' ? 'error' : toneByKind[err.kind];
      setFeedback({ tone, message: err.message, correlationId: err.correlationId });
      void err.details.then((correlationId) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        setFeedback((now) => (now ? { ...now, correlationId } : now));
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      savingRef.current = false;
      setSaving(false);
    }
  }

  function handleReset() {
    if (saving) return;
    setEnabled(policy.enabled);
    setStrategy(policy.strategy);
    setFeedback(null);
  }

  return (
    <div className="space-y-6">
      <section aria-labelledby="policy-status-heading" className="modern-card p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="policy-status-heading" className="font-semibold">
              Trạng thái chính sách hiện hành
            </h2>
            <p className="mt-0.5 text-sm text-(--text-secondary)">
              Phiên bản được áp dụng khi tạo vận đơn không chọn thủ công chiến lược.
            </p>
          </div>
          <span
            data-testid="policy-active-badge"
            className={
              policy.enabled
                ? 'inline-flex items-center rounded-full border border-(--status-ok-border) bg-(--status-ok-bg) px-3 py-1 text-xs font-semibold text-(--status-ok-text)'
                : 'inline-flex items-center rounded-full border border-(--status-info-border) bg-(--status-info-bg) px-3 py-1 text-xs font-semibold text-(--status-info-text)'
            }
          >
            {policy.enabled ? 'Đang bật tự động chọn hãng' : 'Đang tắt tự động chọn hãng'}
          </span>
        </div>

        <dl className="mt-4 grid gap-3 border-t border-(--border-subtle) pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Nguồn cấu hình</dt>
            <dd className="mt-1 text-sm font-semibold">
              {policy.source === 'SHOP' ? 'Cấu hình cửa hàng' : 'Mặc định hệ thống'}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Phiên bản</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums" data-testid="policy-version">
              Phiên bản {policy.version}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Chiến lược hiện tại</dt>
            <dd className="mt-1 text-sm font-semibold">{STRATEGY_LABELS[policy.strategy]}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-(--text-secondary)">Cập nhật gần nhất</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">
              {formatUpdatedAt(policy.created_at)}
            </dd>
          </div>
        </dl>
      </section>

      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`policy-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : feedback.tone === 'conflict' || feedback.tone === 'forbidden'
                ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
                : 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          <div className="flex min-w-0 items-start gap-3">
            {feedback.tone === 'success' ? (
              <CheckCircle2
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
              />
            ) : feedback.tone === 'forbidden' ? (
              <Lock
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
              />
            ) : (
              <AlertTriangle
                aria-hidden="true"
                className={
                  feedback.tone === 'conflict'
                    ? 'mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)'
                    : 'mt-0.5 h-5 w-5 shrink-0 text-(--status-risk-text)'
                }
              />
            )}
            <div className="space-y-1">
              <p className="font-semibold">{feedback.message}</p>
              <CorrelationId value={feedback.correlationId} />
            </div>
          </div>
          {feedback.tone === 'conflict' && (
            <button type="button" className="btn-secondary shrink-0" onClick={onReload}>
              Tải lại chính sách mới nhất
            </button>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <form
          onSubmit={handleSubmit}
          aria-labelledby="policy-form-heading"
          className="modern-card space-y-5 p-4 sm:p-5 lg:col-span-2"
        >
          <div>
            <h2 id="policy-form-heading" className="font-semibold">
              Thiết lập chính sách chọn hãng
            </h2>
            <p className="mt-0.5 text-sm text-(--text-secondary)">
              Mỗi lần lưu sẽ tạo một phiên bản mới và ghi nhật ký kiểm toán cửa hàng.
            </p>
          </div>

          <div className="flex items-start justify-between gap-4 rounded-xl border border-(--border-subtle) p-4">
            <div className="space-y-1">
              <label htmlFor="routing-policy-enabled" className="text-sm font-semibold">
                Bật tự động chọn hãng cho cửa hàng
              </label>
              <p className="text-xs text-(--text-secondary)">
                Khi bật, hệ thống tự chọn phương án phù hợp nhất nếu nhân viên không chỉ định chiến
                lược riêng. Nhân viên vẫn luôn có quyền đổi sang hãng khả dụng khác.
              </p>
            </div>
            <input
              id="routing-policy-enabled"
              type="checkbox"
              checked={enabled}
              disabled={locked}
              onChange={(event) => setEnabled(event.target.checked)}
              className="mt-1 h-5 w-5 shrink-0 accent-(--border-focus)"
            />
          </div>

          <fieldset className="space-y-3" disabled={locked}>
            <legend className="text-sm font-semibold">Chiến lược ưu tiên</legend>
            <div className="space-y-2.5">
              {STRATEGY_OPTIONS.map((option) => {
                const selected = strategy === option.value;
                return (
                  <label
                    key={option.value}
                    className={
                      selected
                        ? 'flex cursor-pointer items-start gap-3 rounded-xl border border-(--border-focus) bg-(--status-info-bg) p-4 transition-colors'
                        : 'flex cursor-pointer items-start gap-3 rounded-xl border border-(--border-subtle) p-4 transition-colors hover:border-(--border-strong)'
                    }
                  >
                    <input
                      type="radio"
                      name="routing-strategy"
                      value={option.value}
                      checked={selected}
                      onChange={() => setStrategy(option.value)}
                      className="mt-1 h-4 w-4 shrink-0 accent-(--border-focus)"
                    />
                    <span className="min-w-0 space-y-1">
                      <span className="block text-sm font-semibold">{option.label}</span>
                      <span className="block text-xs text-(--text-secondary)">
                        {option.summary}
                      </span>
                      <span className="block text-xs text-(--text-muted)">
                        {option.fallbackNote}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border-subtle) pt-4">
            {canEdit ? (
              <p className="text-xs text-(--text-secondary)">
                {isDirty ? 'Có thay đổi chưa lưu.' : 'Đang khớp với phiên bản hiện hành.'}
              </p>
            ) : (
              <p
                data-testid="policy-read-only"
                className="flex items-center gap-1.5 text-xs text-(--text-secondary)"
              >
                <Lock aria-hidden="true" className="h-3.5 w-3.5" />
                Chỉ xem. Cần quyền cấu hình cửa hàng để đổi chính sách.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-secondary" disabled={saving} onClick={onReload}>
                <RefreshCw aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
                Tải lại
              </button>
              {canEdit && (
                <>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={saving || !isDirty}
                    onClick={handleReset}
                  >
                    Đặt lại
                  </button>
                  <button
                    type="submit"
                    className="btn-primary"
                    disabled={saving || !isDirty}
                    aria-busy={saving}
                  >
                    {saving ? 'Đang lưu…' : 'Lưu chính sách'}
                  </button>
                </>
              )}
            </div>
          </div>
        </form>

        <aside aria-labelledby="policy-rules-heading" className="modern-card space-y-3 p-4 sm:p-5">
          <h2 id="policy-rules-heading" className="flex items-center gap-2 font-semibold">
            <ShieldCheck aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Quy tắc an toàn &amp; dự phòng
          </h2>
          <ul className="space-y-2.5 text-sm text-(--text-secondary)">
            <li>
              Chỉ chọn các phương án đang khả dụng và còn hiệu lực báo giá; phương án hết hạn hoặc
              lỗi hãng không bao giờ được chọn.
            </li>
            <li>
              Mọi phương án khả dụng còn lại được sắp xếp sẵn theo thứ tự dự phòng xác định nếu hãng
              ưu tiên không tạo được đơn.
            </li>
            <li>
              Nhân viên tạo đơn luôn có thể chọn thủ công hoặc ghi đè bằng bất kỳ phương án khả dụng
              nào khác.
            </li>
            <li>
              Chỉ Chủ cửa hàng hoặc Quản lý vận hành có quyền lưu thay đổi; mọi phiên bản mới đều
              được kiểm tra xung đột phiên bản trước khi ghi.
            </li>
          </ul>
        </aside>
      </div>
    </div>
  );
}

export function RoutingPolicyPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [attempt, setAttempt] = useState(0);
  const { loading, data, failure } = useSessionRequest(
    token,
    attempt,
    loadRoutingPolicy,
    onSessionInvalid
  );

  if (loading) return <LoadingPanel label="Đang tải chính sách tự động chọn hãng…" />;
  if (data) {
    return (
      <PolicyEditor
        key={`${attempt}-${data.policy.version}-${data.policy.enabled}-${data.policy.strategy}`}
        token={token}
        initial={data.policy}
        onReload={() => setAttempt((current) => current + 1)}
        onSessionInvalid={onSessionInvalid}
      />
    );
  }
  if (!failure) return null;
  if (failure.error.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Vai trò của bạn chưa được cấp quyền xem chính sách tự động chọn hãng."
        correlationId={failure.correlationId}
        links={[{ href: '/', label: 'Về bảng điều khiển' }]}
      />
    );
  }
  return (
    <ErrorPanel
      title="Chưa tải được chính sách tự động chọn hãng"
      error={{
        message: 'Hãy thử tải lại chính sách của cửa hàng.',
        correlationId: failure.correlationId,
      }}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  );
}
