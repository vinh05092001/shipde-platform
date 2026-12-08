'use client';

import type { RetentionPolicy } from '@shipde/contracts';
import { AlertTriangle, CheckCircle2, Lock, RefreshCw, Shield } from 'lucide-react';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ShellPermissions } from '@/components/shell/AppShell';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  fetchRetentionPolicies,
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  parseRetentionDaysInput,
  type RetentionDataClass,
  type RetentionFailureKind,
  RetentionPolicyError,
  updateRetentionPolicy,
} from './retention-api';

const CLASS_META: Record<RetentionDataClass, { label: string; description: string }> = {
  SOURCE_ORDER_PII: {
    label: 'Thông tin cá nhân người nhận trên đơn nguồn',
    description: 'Tên, số điện thoại và địa chỉ người nhận trên đơn hàng nguồn.',
  },
  IMPORT_RAW_FILES: {
    label: 'Tệp nhập liệu gốc (CSV/XLSX/Bảng kê)',
    description: 'Bản gốc các tệp nhập đơn, chi nhánh, kho hoặc bảng kê tải lên.',
  },
  EXPORT_FILES: {
    label: 'Tệp xuất báo cáo & danh sách',
    description: 'Các tệp CSV/XLSX/PDF đã sinh ra khi người dùng xuất dữ liệu.',
  },
  EVIDENCE_MEDIA: {
    label: 'Ảnh & tệp bằng chứng hoàn hàng / khiếu nại',
    description: 'Tệp bằng chứng đính kèm (bằng chứng gắn với hồ sơ đang mở luôn được giữ lại).',
  },
};

const PRESET_DAYS = [90, 180, 365, 730] as const;

type LoadState =
  | { kind: 'loading' }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null }
  | { kind: 'ready'; policies: RetentionPolicy[]; correlationId: string | null };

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

export function RetentionPoliciesPanel({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [drafts, setDrafts] = useState<Record<RetentionDataClass, string>>({
    SOURCE_ORDER_PII: '',
    IMPORT_RAW_FILES: '',
    EXPORT_FILES: '',
    EVIDENCE_MEDIA: '',
  });
  const [savingClass, setSavingClass] = useState<RetentionDataClass | null>(null);
  // PUT needs iam:shop_config; a view-only role (iam:shop_view) would only get a 403.
  const canEdit = useContext(ShellPermissions)?.includes('iam:shop_config') ?? true;
  const locked = savingClass !== null || !canEdit;
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const savingRef = useRef(false);
  const saveAbortRef = useRef<AbortController | null>(null);

  useEffect(() => () => saveAbortRef.current?.abort(), []);

  const triggerReload = useCallback(() => {
    setState({ kind: 'loading' });
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const session = beginLedgerSession(token);
    const controller = new AbortController();

    fetchRetentionPolicies(token, controller.signal)
      .then((res) => {
        if (controller.signal.aborted || !isCurrentSession(session)) return;
        const nextDrafts: Record<RetentionDataClass, string> = {
          SOURCE_ORDER_PII: '',
          IMPORT_RAW_FILES: '',
          EXPORT_FILES: '',
          EVIDENCE_MEDIA: '',
        };
        for (const p of res.policies) {
          nextDrafts[p.data_class] = p.retention_days === null ? '' : String(p.retention_days);
        }
        setDrafts(nextDrafts);
        setState({ kind: 'ready', policies: res.policies, correlationId: res.correlationId });
      })
      .catch((caught: unknown) => {
        if (!isCurrentSession(session)) return;
        if (
          caught instanceof RetentionPolicyError &&
          (caught.kind === 'session' || caught.kind === 'stale-session')
        ) {
          onSessionInvalid(session, caught.correlationId);
          return;
        }
        if (controller.signal.aborted) return;
        if (caught instanceof RetentionPolicyError && caught.kind === 'forbidden') {
          setState({ kind: 'forbidden', correlationId: caught.correlationId });
          return;
        }
        const err =
          caught instanceof RetentionPolicyError
            ? caught
            : new RetentionPolicyError('unavailable', null);
        setState({ kind: 'error', message: err.message, correlationId: err.correlationId });
      });

    return () => controller.abort();
  }, [token, reloadNonce, onSessionInvalid]);

  async function handleSave(dataClass: RetentionDataClass, overrideValue?: number | null) {
    if (savingRef.current) return;
    let parsedValue: number | null;
    if (overrideValue !== undefined) {
      parsedValue = overrideValue;
    } else {
      const parsed = parseRetentionDaysInput(drafts[dataClass]);
      if (!parsed.ok) return;
      parsedValue = parsed.value;
    }

    savingRef.current = true;
    setSavingClass(dataClass);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    saveAbortRef.current = controller;

    try {
      const res = await updateRetentionPolicy(
        token,
        { data_class: dataClass, retention_days: parsedValue },
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;

      setDrafts((prev) => ({
        ...prev,
        [dataClass]: res.policy.retention_days === null ? '' : String(res.policy.retention_days),
      }));
      setState((prev) => {
        if (prev.kind !== 'ready') return prev;
        return {
          ...prev,
          policies: prev.policies.map((p) => (p.data_class === dataClass ? res.policy : p)),
        };
      });
      setFeedback({
        tone: 'success',
        message:
          res.policy.retention_days === null
            ? `Đã tắt tự động xóa cho “${CLASS_META[dataClass].label}”.`
            : `Đã lưu thời hạn ${res.policy.retention_days} ngày cho “${CLASS_META[dataClass].label}”.`,
        correlationId: res.correlationId,
      });
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof RetentionPolicyError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof RetentionPolicyError
          ? caught
          : new RetentionPolicyError('unavailable', null);
      const warnKinds: RetentionFailureKind[] = ['forbidden', 'conflict', 'validation'];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
      });
    } finally {
      if (saveAbortRef.current === controller) saveAbortRef.current = null;
      savingRef.current = false;
      setSavingClass(null);
    }
  }

  return (
    <div className="space-y-6">
      <section className="modern-card flex items-start gap-3 p-4 text-sm sm:p-5">
        <Shield aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)" />
        <div className="space-y-1">
          <p className="font-semibold">
            Nhật ký kiểm toán (Audit log) luôn bất biến và không nằm trong danh sách tự động xóa.
          </p>
          <p className="text-(--text-secondary)">
            Mỗi lớp dữ liệu chấp nhận số nguyên từ {MIN_RETENTION_DAYS} đến {MAX_RETENTION_DAYS}{' '}
            ngày hoặc để trống để tắt tự động xóa. Mọi thay đổi của Chủ cửa hàng đều được ghi nhật
            ký kiểm toán.
          </p>
        </div>
      </section>

      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`retention-feedback-${feedback.tone}`}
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

      {state.kind === 'loading' && <LoadingPanel label="Đang tải chính sách lưu giữ dữ liệu…" />}
      {state.kind === 'forbidden' && (
        <ForbiddenPanel
          message="Bạn chưa được cấp quyền xem cấu hình lưu giữ dữ liệu của cửa hàng."
          correlationId={state.correlationId}
          links={[{ href: '/settings/shop', label: 'Về cài đặt cửa hàng' }]}
        />
      )}
      {state.kind === 'error' && (
        <ErrorPanel
          title="Không tải được chính sách lưu giữ"
          error={{ message: state.message, correlationId: state.correlationId ?? '' }}
          onRetry={triggerReload}
        />
      )}

      {state.kind === 'ready' && (
        <section aria-labelledby="retention-list-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="retention-list-heading" className="font-semibold">
              Thời hạn lưu giữ theo từng nhóm dữ liệu ({state.policies.length})
            </h2>
            <div className="flex items-center gap-2">
              <CorrelationId value={state.correlationId} />
              <button
                type="button"
                className="btn-secondary inline-flex items-center gap-1.5 text-xs"
                onClick={triggerReload}
              >
                <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
                Tải lại
              </button>
            </div>
          </div>

          {!canEdit && (
            <p
              data-testid="retention-read-only"
              className="flex items-center gap-1.5 text-xs text-(--text-secondary)"
            >
              <Lock aria-hidden="true" className="h-3.5 w-3.5" />
              Chỉ xem. Cần quyền cấu hình cửa hàng để đổi thời hạn.
            </p>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            {state.policies.map((policy) => {
              const meta = CLASS_META[policy.data_class];
              const raw = drafts[policy.data_class] ?? '';
              const parsed = parseRetentionDaysInput(raw);
              const isSaving = savingClass === policy.data_class;
              const inputId = `retention-days-${policy.data_class}`;

              return (
                <article
                  key={policy.data_class}
                  data-testid={`retention-card-${policy.data_class}`}
                  className="modern-card flex flex-col justify-between space-y-4 p-4 sm:p-5"
                >
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h3 className="font-semibold">{meta.label}</h3>
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${
                          policy.retention_days === null
                            ? 'border-(--border-subtle) text-(--text-secondary)'
                            : 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
                        }`}
                      >
                        {policy.retention_days === null
                          ? 'Không tự động xóa'
                          : `${policy.retention_days} ngày`}
                      </span>
                    </div>
                    <p className="text-xs text-(--text-secondary)">{meta.description}</p>
                    <p className="text-xs text-(--text-secondary)">
                      Cập nhật gần nhất:{' '}
                      <span className="tabular-nums">
                        {policy.updated_at ? formatDateTime(policy.updated_at) : 'Chưa thiết lập'}
                      </span>
                    </p>
                  </div>

                  <div className="space-y-2.5 border-t border-(--border-subtle) pt-3">
                    <label htmlFor={inputId} className="block text-xs font-semibold">
                      Số ngày lưu giữ (30–3650, để trống = tắt tự động xóa)
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        id={inputId}
                        type="number"
                        inputMode="numeric"
                        min={MIN_RETENTION_DAYS}
                        max={MAX_RETENTION_DAYS}
                        step={1}
                        value={raw}
                        disabled={locked}
                        placeholder="Không giới hạn"
                        onChange={(e) =>
                          setDrafts((prev) => ({ ...prev, [policy.data_class]: e.target.value }))
                        }
                        className="w-36 rounded-lg border border-(--border-subtle) px-2.5 py-1.5 font-mono text-sm tabular-nums"
                      />
                      <div className="flex flex-wrap gap-1">
                        {PRESET_DAYS.map((days) => (
                          <button
                            key={days}
                            type="button"
                            disabled={locked}
                            onClick={() =>
                              setDrafts((prev) => ({
                                ...prev,
                                [policy.data_class]: String(days),
                              }))
                            }
                            className="btn-secondary px-2 py-1 text-xs"
                          >
                            {days}d
                          </button>
                        ))}
                      </div>
                    </div>

                    {!parsed.ok && (
                      <p role="alert" className="text-xs text-(--status-risk-text)">
                        Chỉ chấp nhận số nguyên từ {MIN_RETENTION_DAYS} đến {MAX_RETENTION_DAYS}{' '}
                        ngày, hoặc để trống.
                      </p>
                    )}

                    <div className="flex flex-wrap justify-end gap-2">
                      {policy.retention_days !== null && (
                        <button
                          type="button"
                          className="btn-secondary text-xs"
                          disabled={locked}
                          onClick={() => handleSave(policy.data_class, null)}
                        >
                          Tắt tự động xóa
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-primary text-xs"
                        disabled={locked || !parsed.ok}
                        aria-busy={isSaving}
                        onClick={() => handleSave(policy.data_class)}
                      >
                        {isSaving ? 'Đang lưu…' : 'Lưu thời hạn'}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
